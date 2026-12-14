import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Miniflare } from 'miniflare';
import { resolve } from 'node:path';
import { createApp } from '../src/app';
import { hashPassword } from '../src/lib/crypto';
import type { EmailOtpMessage, EmailOtpProvider } from '../src/lib/otp-providers';
import type { SmsMessage, SmsProvider } from '../src/lib/sms';
import { computeTotpCode, encryptTotpSecret, generateTotpSecret } from '../src/lib/totp';
import type { EnvBindings } from '../src/types/env';
import { applyAllMigrations } from './helpers/d1';

class CaptureSmsProvider implements SmsProvider {
  public readonly messages: SmsMessage[] = [];
  async send(message: SmsMessage): Promise<void> {
    this.messages.push(message);
  }
}

class CaptureEmailProvider implements EmailOtpProvider {
  public readonly messages: EmailOtpMessage[] = [];
  async send(message: EmailOtpMessage): Promise<void> {
    this.messages.push(message);
  }
}

function extractSixDigitCode(text: string): string {
  const match = text.match(/\b(\d{6})\b/);
  if (!match) {
    throw new Error(`Code OTP 6 chiffres introuvable dans : ${text}`);
  }
  return match[1]!;
}

describe('Bloc B — Configuration OTP (Email & SMS) & Inscription par E-mail', () => {
  let mf: Miniflare;
  let db: D1Database;
  let kv: KVNamespace;
  let smsCapture: CaptureSmsProvider;
  let emailCapture: CaptureEmailProvider;
  let app: ReturnType<typeof createApp>;

  const jwtSecret = 'test-nrisa-bloc-b-jwt-secret-minimum-32-chars!';
  const totpKey = 'test-nrisa-bloc-b-totp-secret-minimum-32-chars!';
  const docsKey = 'test-nrisa-bloc-b-docs-secret-minimum-32-chars!';
  const superTotpSecret = generateTotpSecret();
  const modTotpSecret = generateTotpSecret();

  let superAdminToken = '';
  let moderatorToken = '';

  function createEnv(): EnvBindings {
    return {
      DB: db,
      DOCS_BUCKET: {} as R2Bucket,
      SETTINGS_KV: kv,
      DELIVERY_TRACKER: {} as DurableObjectNamespace,
      APP_NAME: 'NRISA',
      ENVIRONMENT: 'test',
      DEFAULT_COUNTRY: 'BF',
      DEFAULT_CURRENCY: 'XOF',
      DEFAULT_LOCALE: 'fr',
      CORS_ALLOWED_ORIGINS: 'http://localhost:5173',
      JWT_ACCESS_SECRET: jwtSecret,
      ADMIN_TOTP_SECRET: totpKey,
      DOCS_ENCRYPTION_SECRET: docsKey,
      OTP_PEPPER: 'test-nrisa-bloc-b-otp-pepper-32chars!',
    };
  }

  async function loginAdmin(email: string, totpSecret: string, ip: string): Promise<string> {
    const loginRes = await app.request(
      '/v1/admin/auth/login',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': ip },
        body: JSON.stringify({ identifier: email, password: 'AdminSuper#2026!Secure' }),
      },
      createEnv(),
    );
    expect(loginRes.status).toBe(200);
    const { challengeToken } = (await loginRes.json()) as { challengeToken: string };
    const code = await computeTotpCode(totpSecret, Math.floor(Date.now() / 1000 / 30));
    const verifyRes = await app.request(
      '/v1/admin/auth/mfa/verify',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': ip },
        body: JSON.stringify({ challengeToken, code }),
      },
      createEnv(),
    );
    expect(verifyRes.status).toBe(200);
    const data = (await verifyRes.json()) as { accessToken: string };
    return data.accessToken;
  }

  beforeAll(async () => {
    mf = new Miniflare({
      modules: true,
      script: 'export default { fetch() { return new Response("ok"); } }',
      d1Databases: { DB: 'bloc-b-otp-test-db' },
      kvNamespaces: ['SETTINGS_KV'],
    });
    db = await mf.getD1Database('DB');
    kv = (await mf.getKVNamespace('SETTINGS_KV')) as unknown as KVNamespace;
    await applyAllMigrations(db, resolve(__dirname, '..', 'migrations'));

    smsCapture = new CaptureSmsProvider();
    emailCapture = new CaptureEmailProvider();
    app = createApp({
      smsProvider: smsCapture,
      emailProvider: emailCapture,
      turnstileVerifier: { verify: async () => ({ success: true, errorCodes: [] }) },
    });

    const pwHash = await hashPassword('AdminSuper#2026!Secure');
    const superEnc = await encryptTotpSecret(superTotpSecret, totpKey);
    const modEnc = await encryptTotpSecret(modTotpSecret, totpKey);

    await db
      .prepare(
        `INSERT INTO users (id, phone, email, password_hash, full_name, roles_json, admin_internal_role, country_code, preferred_locale, status, phone_verified_at, totp_secret_enc, totp_enabled, terms_accepted_at, terms_version)
         VALUES
         ('bb_super', '+22670660001', 'super.bb@nrisa.bf', ?, 'Super BB', '["admin"]', 'super_admin', 'BF', 'fr', 'active', datetime('now'), ?, 1, datetime('now'), '2026.1'),
         ('bb_mod',   '+22670660002', 'mod.bb@nrisa.bf',   ?, 'Mod BB',   '["admin"]', 'moderator',   'BF', 'fr', 'active', datetime('now'), ?, 1, datetime('now'), '2026.1')`,
      )
      .bind(pwHash, superEnc, pwHash, modEnc)
      .run();

    superAdminToken = await loginAdmin('super.bb@nrisa.bf', superTotpSecret, '198.51.100.11');
    moderatorToken = await loginAdmin('mod.bb@nrisa.bf', modTotpSecret, '198.51.100.12');
  }, 120_000);

  afterAll(async () => {
    await mf.dispose();
  });

  it('1. RBAC + chiffrement AES-256-GCM des secrets Gmail/Twilio + exposition /v1/meta + tests d’envoi OTP', async () => {
    const forbidden = await app.request(
      '/v1/admin/otp-providers/config',
      { method: 'GET', headers: { Authorization: `Bearer ${moderatorToken}` } },
      createEnv(),
    );
    expect(forbidden.status).toBe(403);

    const putRes = await app.request(
      '/v1/admin/otp-providers/config',
      {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${superAdminToken}`,
        },
        body: JSON.stringify({
          registrationChannelMode: 'both',
          defaultChannel: 'email',
          emailEnabled: true,
          emailProvider: 'gmail_apps_script',
          emailFromName: 'NRISA Officiel',
          emailApiUrl: 'https://script.google.com/macros/s/AKfycbTestDemo/exec',
          emailApiKey: 'nrisa-gmail-secret-2026-xyz',
          smsEnabled: true,
          smsProvider: 'twilio',
          smsSenderId: 'NRISA',
          smsAccountId: 'AC1234567890abcdef',
          smsApiKey: 'twilio-auth-secret-998877',
        }),
      },
      createEnv(),
    );
    expect(putRes.status).toBe(200);
    const { config } = (await putRes.json()) as {
      config: {
        configured: boolean;
        defaultChannel: string;
        email: { hasApiKey: boolean; apiKeyHint: string };
        sms: { hasApiKey: boolean; apiKeyHint: string };
      };
    };
    expect(config.configured).toBe(true);
    expect(config.defaultChannel).toBe('email');
    expect(config.email.hasApiKey).toBe(true);
    expect(config.email.apiKeyHint).toBe('••••-xyz');
    expect(config.sms.hasApiKey).toBe(true);
    expect(config.sms.apiKeyHint).toBe('••••8877');

    // Vérifie qu'aucun secret en clair n'est stocké en base D1
    const rawRow = await db
      .prepare('SELECT email_api_key_enc, sms_api_key_enc FROM otp_delivery_configs WHERE id = ?')
      .bind('default')
      .first<{ email_api_key_enc: string; sms_api_key_enc: string }>();
    expect(rawRow!.email_api_key_enc).not.toContain('nrisa-gmail-secret');
    expect(rawRow!.sms_api_key_enc).not.toContain('twilio-auth-secret');

    // /v1/meta expose la politique OTP sans aucune clé secrète
    const metaRes = await app.request('/v1/meta', { method: 'GET' }, createEnv());
    expect(metaRes.status).toBe(200);
    const meta = (await metaRes.json()) as {
      otp: { registrationChannelMode: string; defaultChannel: string; emailEnabled: boolean; smsEnabled: boolean };
    };
    expect(meta.otp).toEqual({
      registrationChannelMode: 'both',
      defaultChannel: 'email',
      emailEnabled: true,
      smsEnabled: true,
    });

    // Test d'envoi E-mail OTP + SMS OTP depuis l'Admin
    const testEmailRes = await app.request(
      '/v1/admin/otp-providers/test',
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${superAdminToken}`,
        },
        body: JSON.stringify({ channel: 'email', destination: 'admin.test@gmail.com' }),
      },
      createEnv(),
    );
    expect(testEmailRes.status).toBe(200);
    const { result: emailTest } = (await testEmailRes.json()) as {
      result: { ok: boolean; channel: string; status: string };
    };
    expect(emailTest.ok).toBe(true);
    expect(emailTest.channel).toBe('email');
    expect(emailCapture.messages.some((m) => m.to === 'admin.test@gmail.com')).toBe(true);

    const testSmsRes = await app.request(
      '/v1/admin/otp-providers/test',
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${superAdminToken}`,
        },
        body: JSON.stringify({ channel: 'sms', destination: '+22670998877' }),
      },
      createEnv(),
    );
    expect(testSmsRes.status).toBe(200);
    expect(smsCapture.messages.some((m) => m.to === '+22670998877')).toBe(true);
  });

  it('2. Inscription complète par E-mail uniquement (sans téléphone) + vérification /verify-otp + /me + login + reset password par e-mail', async () => {
    const regRes = await app.request(
      '/v1/auth/register',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '198.51.100.21' },
        body: JSON.stringify({
          fullName: 'Salimata Kaboré',
          email: 'salimata.kabore@gmail.com',
          otpChannel: 'email',
          password: 'MonMotDePasse#2026!',
          acceptTerms: true,
        }),
      },
      createEnv(),
    );
    expect(regRes.status).toBe(201);
    const regJson = (await regRes.json()) as {
      otpChannel: string;
      otpTarget: string;
      email: string;
      phone: string | null;
    };
    expect(regJson.otpChannel).toBe('email');
    expect(regJson.otpTarget).toBe('salimata.kabore@gmail.com');
    expect(regJson.phone).toBeNull();

    const sentEmail = emailCapture.messages.find(
      (m) => m.to === 'salimata.kabore@gmail.com' && m.purpose === 'register',
    );
    expect(sentEmail).toBeDefined();
    const code = extractSixDigitCode(sentEmail!.text);

    const verifyRes = await app.request(
      '/v1/auth/verify-otp',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '198.51.100.21' },
        body: JSON.stringify({
          target: 'salimata.kabore@gmail.com',
          otpChannel: 'email',
          code,
          deviceLabel: 'Chrome Web',
        }),
      },
      createEnv(),
    );
    expect(verifyRes.status).toBe(200);
    const session = (await verifyRes.json()) as {
      accessToken: string;
      user: { email: string; phone: string | null };
    };
    expect(session.user.email).toBe('salimata.kabore@gmail.com');
    expect(session.user.phone).toBeNull();

    // Accès authentifié /v1/auth/me avec un compte vérifié par E-mail
    const meRes = await app.request(
      '/v1/auth/me',
      { method: 'GET', headers: { Authorization: `Bearer ${session.accessToken}` } },
      createEnv(),
    );
    expect(meRes.status).toBe(200);

    // Login par E-mail fonctionne
    const loginRes = await app.request(
      '/v1/auth/login',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '198.51.100.22' },
        body: JSON.stringify({
          identifier: 'salimata.kabore@gmail.com',
          password: 'MonMotDePasse#2026!',
        }),
      },
      createEnv(),
    );
    expect(loginRes.status).toBe(200);

    // Mot de passe oublié + réinitialisation par E-mail
    const forgotRes = await app.request(
      '/v1/auth/password/forgot',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '198.51.100.23' },
        body: JSON.stringify({ identifier: 'salimata.kabore@gmail.com' }),
      },
      createEnv(),
    );
    expect(forgotRes.status).toBe(200);
    const resetEmail = emailCapture.messages.find(
      (m) => m.to === 'salimata.kabore@gmail.com' && m.purpose === 'reset_password',
    );
    expect(resetEmail).toBeDefined();
    const resetCode = extractSixDigitCode(resetEmail!.text);

    const resetRes = await app.request(
      '/v1/auth/password/reset',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '198.51.100.23' },
        body: JSON.stringify({
          identifier: 'salimata.kabore@gmail.com',
          code: resetCode,
          newPassword: 'NouveauMotDePasse#2026!',
        }),
      },
      createEnv(),
    );
    expect(resetRes.status).toBe(200);
  });

  it('3. Mode E-mail uniquement configuré dans l’Admin bloque une inscription par SMS (403 OTP_CHANNEL_DISABLED)', async () => {
    const putEmailOnly = await app.request(
      '/v1/admin/otp-providers/config',
      {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${superAdminToken}`,
        },
        body: JSON.stringify({
          registrationChannelMode: 'email',
          defaultChannel: 'email',
          emailEnabled: true,
          emailProvider: 'gmail_apps_script',
          emailFromName: 'NRISA',
          emailApiUrl: 'https://script.google.com/macros/s/AKfycbTestDemo/exec',
          smsEnabled: false,
          smsProvider: 'mock',
          smsSenderId: 'NRISA',
        }),
      },
      createEnv(),
    );
    expect(putEmailOnly.status).toBe(200);

    const blockedSmsReg = await app.request(
      '/v1/auth/register',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '198.51.100.24' },
        body: JSON.stringify({
          fullName: 'Moussa Traoré',
          phone: '+22670778899',
          otpChannel: 'sms',
          password: 'MonMotDePasse#2026!',
          acceptTerms: true,
        }),
      },
      createEnv(),
    );
    expect(blockedSmsReg.status).toBe(403);
    const errJson = (await blockedSmsReg.json()) as { error: { code: string } };
    expect(errJson.error.code).toBe('OTP_CHANNEL_DISABLED');
  });
});
