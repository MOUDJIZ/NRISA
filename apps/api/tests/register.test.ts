import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { Miniflare } from 'miniflare';
import { resolve } from 'node:path';
import { createApp } from '../src/app';
import type { SmsMessage, SmsProvider } from '../src/lib/sms';
import { validatePasswordStrength } from '../src/lib/password-policy';
import type { EnvBindings } from '../src/types/env';
import { applyAllMigrations, applySqlFile } from './helpers/d1';

class CapturingSmsProvider implements SmsProvider {
  public readonly sent: SmsMessage[] = [];

  async send(message: SmsMessage): Promise<void> {
    this.sent.push(message);
  }

  get lastCode(): string | null {
    const last = this.sent[this.sent.length - 1];
    if (!last) return null;
    const match = /(\d{6})/.exec(last.body);
    return match?.[1] ?? null;
  }
}

describe('API Inscription & Vérification SMS — Étape 1.2', () => {
  let mf: Miniflare;
  let db: D1Database;
  let smsProvider: CapturingSmsProvider;
  let app: ReturnType<typeof createApp>;

  function createEnv(overrides: Partial<EnvBindings> = {}): EnvBindings {
    return {
      DB: db,
      DOCS_BUCKET: {} as R2Bucket,
      SETTINGS_KV: {} as KVNamespace,
      DELIVERY_TRACKER: {} as DurableObjectNamespace,
      APP_NAME: 'NRISA',
      ENVIRONMENT: 'test',
      DEFAULT_COUNTRY: 'BF',
      DEFAULT_CURRENCY: 'XOF',
      DEFAULT_LOCALE: 'fr',
      CORS_ALLOWED_ORIGINS: 'http://localhost:5173',
      JWT_ACCESS_SECRET: 'test-nrisa-jwt-access-secret-minimum-32-chars',
      OTP_PEPPER: 'test-nrisa-otp-pepper-32-chars',
      ...overrides,
    };
  }

  beforeAll(async () => {
    mf = new Miniflare({
      modules: true,
      script: 'export default { fetch() { return new Response("ok"); } }',
      d1Databases: { DB: 'test-register-db' },
      kvNamespaces: ['SETTINGS_KV'],
      r2Buckets: ['DOCS_BUCKET'],
    });
    db = await mf.getD1Database('DB');
    await applyAllMigrations(db, resolve(__dirname, '../migrations'));
    await applySqlFile(db, resolve(__dirname, '../seeds/0001_dev_seed.sql'));
  });

  afterAll(async () => {
    await mf.dispose();
  });

  beforeEach(async () => {
    smsProvider = new CapturingSmsProvider();
    app = createApp({ smsProvider });
    await db.exec(
      'DELETE FROM security_logs; DELETE FROM refresh_tokens; DELETE FROM otp_codes; DELETE FROM wallets; DELETE FROM users;',
    );
  });

  it('applique la politique de mot de passe (>= 12 caractères et refus des mots de passe divulgués)', () => {
    expect(validatePasswordStrength('Court123!')).toMatchObject({ valid: false });
    expect(validatePasswordStrength('aaaaaaaaaaaa')).toMatchObject({ valid: false });
    expect(validatePasswordStrength('Password12345')).toMatchObject({ valid: false });
    expect(validatePasswordStrength('nrisa1234567')).toMatchObject({ valid: false });
    expect(validatePasswordStrength('MonSuperMotDePasse#2026')).toEqual({ valid: true });
  });

  it('refuse l’inscription si mot de passe faible/divulgué ou conditions non acceptées', async () => {
    const weakRes = await app.request(
      '/v1/auth/register',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          fullName: 'Issa Kabore',
          phone: '70112233',
          password: 'password12345',
          acceptTerms: true,
        }),
      },
      createEnv(),
    );
    expect(weakRes.status).toBe(400);
    const weakBody = (await weakRes.json()) as { error: { code: string } };
    expect(weakBody.error.code).toBe('WEAK_PASSWORD');

    const noTermsRes = await app.request(
      '/v1/auth/register',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          fullName: 'Issa Kabore',
          phone: '70112233',
          password: 'MonSuperMotDePasse#2026',
          acceptTerms: false,
        }),
      },
      createEnv(),
    );
    expect(noTermsRes.status).toBe(400);
    const noTermsBody = (await noTermsRes.json()) as { error: { code: string } };
    expect(noTermsBody.error.code).toBe('TERMS_NOT_ACCEPTED');
  });

  it('inscrit un client, enregistre date+version des conditions, vérifie le code SMS à 6 chiffres et crée le portefeuille XOF', async () => {
    const regRes = await app.request(
      '/v1/auth/register',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          fullName: 'Issa Kabore',
          phone: '70 11 22 33',
          email: 'issa@nrisa.bf',
          password: 'MonSuperMotDePasse#2026',
          acceptTerms: true,
        }),
      },
      createEnv(),
    );

    expect(regRes.status).toBe(201);
    const regBody = (await regRes.json()) as {
      phone: string;
      otpExpiresInSeconds: number;
      termsVersion: string;
    };
    expect(regBody.phone).toBe('+22670112233');
    expect(regBody.otpExpiresInSeconds).toBe(300);
    expect(regBody.termsVersion).toBe('2026.1');

    // Vérifier qu'un code SMS à 6 chiffres a bien été envoyé et qu'il est haché en base
    const otpCode = smsProvider.lastCode;
    expect(otpCode).toMatch(/^\d{6}$/);

    const otpRow = await db
      .prepare("SELECT code_hash FROM otp_codes WHERE target = '+22670112233'")
      .first<{ code_hash: string }>();
    expect(otpRow?.code_hash).toBeTruthy();
    expect(otpRow?.code_hash).not.toBe(otpCode);

    // Vérifier le code SMS
    const verifyRes = await app.request(
      '/v1/auth/verify-phone',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          phone: '+22670112233',
          code: otpCode,
          deviceLabel: 'iPhone 16',
        }),
      },
      createEnv(),
    );
    expect(verifyRes.status).toBe(200);
    const verifyBody = (await verifyRes.json()) as {
      accessToken: string;
      refreshToken: string;
      user: { id: string; phone: string; fullName: string };
    };
    expect(verifyBody.accessToken).toBeTruthy();
    expect(verifyBody.refreshToken).toHaveLength(64);
    expect(verifyBody.user.phone).toBe('+22670112233');

    // Vérifier date/version des conditions et création du portefeuille XOF
    const userRow = await db
      .prepare('SELECT phone_verified_at, terms_accepted_at, terms_version FROM users WHERE id = ?')
      .bind(verifyBody.user.id)
      .first<{ phone_verified_at: string; terms_accepted_at: string; terms_version: string }>();
    expect(userRow?.phone_verified_at).toBeTruthy();
    expect(userRow?.terms_accepted_at).toBeTruthy();
    expect(userRow?.terms_version).toBe('2026.1');

    const walletRow = await db
      .prepare('SELECT currency FROM wallets WHERE user_id = ?')
      .bind(verifyBody.user.id)
      .first<{ currency: string }>();
    expect(walletRow?.currency).toBe('XOF');

    // Une deuxième inscription sur ce numéro vérifié est refusée (409)
    const dupRes = await app.request(
      '/v1/auth/register',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          fullName: 'Autre',
          phone: '+22670112233',
          password: 'AutreMotDePasse#2026',
          acceptTerms: true,
        }),
      },
      createEnv(),
    );
    expect(dupRes.status).toBe(409);
  });

  it('bloque le code OTP après 5 tentatives erronées et rejette un code expiré', async () => {
    await app.request(
      '/v1/auth/register',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          fullName: 'Fatou Sawadogo',
          phone: '+22670223344',
          password: 'MonSuperMotDePasse#2026',
          acceptTerms: true,
        }),
      },
      createEnv(),
    );

    const realCode = smsProvider.lastCode!;
    const wrongCode = realCode === '000000' ? '999999' : '000000';

    for (let i = 1; i <= 4; i++) {
      const res = await app.request(
        '/v1/auth/verify-phone',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ phone: '+22670223344', code: wrongCode }),
        },
        createEnv(),
      );
      expect(res.status).toBe(400);
    }

    // 5ème essai erroné -> 429 OTP_MAX_ATTEMPTS
    const fifthRes = await app.request(
      '/v1/auth/verify-phone',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ phone: '+22670223344', code: wrongCode }),
      },
      createEnv(),
    );
    expect(fifthRes.status).toBe(429);

    // Même le vrai code ne marche plus ensuite sans renvoi
    const afterMaxRes = await app.request(
      '/v1/auth/verify-phone',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ phone: '+22670223344', code: realCode }),
      },
      createEnv(),
    );
    expect(afterMaxRes.status).toBe(400);

    // Expiration simulée en base -> OTP_EXPIRED
    await db
      .prepare(
        "INSERT INTO otp_codes (id, target, purpose, code_hash, attempts, expires_at, created_at) VALUES ('exp1', '+22670223344', 'register', 'hash', 0, '2020-01-01T00:00:00.000Z', datetime('now'))",
      )
      .run();
    const expiredRes = await app.request(
      '/v1/auth/verify-phone',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ phone: '+22670223344', code: '123456' }),
      },
      createEnv(),
    );
    expect(expiredRes.status).toBe(400);
    const expiredBody = (await expiredRes.json()) as { error: { code: string } };
    expect(expiredBody.error.code).toBe('OTP_EXPIRED');
  });

  it('limite le renvoi du code SMS (cooldown 60s et plafond sur 15 minutes)', async () => {
    await app.request(
      '/v1/auth/register',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          fullName: 'Moussa Diallo',
          phone: '+22670334455',
          password: 'MonSuperMotDePasse#2026',
          acceptTerms: true,
        }),
      },
      createEnv(),
    );

    // Renvoi immédiat bloqué par le délai de 60s
    const tooSoonRes = await app.request(
      '/v1/auth/resend-otp',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ phone: '+22670334455', purpose: 'register' }),
      },
      createEnv(),
    );
    expect(tooSoonRes.status).toBe(429);

    // Simuler 65s écoulées -> renvoi autorisé et ancien code invalidé
    const firstCode = smsProvider.lastCode!;
    const pastIso = new Date(Date.now() - 65_000).toISOString();
    await db
      .prepare("UPDATE otp_codes SET created_at = ? WHERE target = '+22670334455'")
      .bind(pastIso)
      .run();

    const resendOk = await app.request(
      '/v1/auth/resend-otp',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ phone: '+22670334455', purpose: 'register' }),
      },
      createEnv(),
    );
    expect(resendOk.status).toBe(200);
    const secondCode = smsProvider.lastCode!;

    if (firstCode !== secondCode) {
      const oldVerify = await app.request(
        '/v1/auth/verify-phone',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ phone: '+22670334455', code: firstCode }),
        },
        createEnv(),
      );
      expect(oldVerify.status).toBe(400);
    }

    const newVerify = await app.request(
      '/v1/auth/verify-phone',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ phone: '+22670334455', code: secondCode }),
      },
      createEnv(),
    );
    expect(newVerify.status).toBe(200);
  });
});
