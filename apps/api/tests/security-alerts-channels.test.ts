import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { Miniflare } from 'miniflare';
import { resolve } from 'node:path';
import { createApp } from '../src/app';
import { hashPassword, signAccessToken } from '../src/lib/crypto';
import {
  redactSensitiveText,
  signSoarWebhookPayload,
  type SecurityAlertTransport,
  type SecurityAlertTransportRequest,
} from '../src/lib/security-alert-dispatcher';
import { recordSecurityEvent } from '../src/lib/security-alerts';
import { encryptTotpSecret, generateTotpSecret } from '../src/lib/totp';
import type { AdminInternalRole, EnvBindings } from '../src/types/env';
import { applyAllMigrations } from './helpers/d1';

describe('Phase 3 — Alertes temps réel Telegram, WhatsApp & Webhook SOAR HMAC', () => {
  let mf: Miniflare;
  let db: D1Database;
  let sentRequests: SecurityAlertTransportRequest[];
  let mockTransport: SecurityAlertTransport;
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
      ADMIN_TOTP_SECRET: 'test-nrisa-totp-secret-minimum-32-chars',
      DOCS_ENCRYPTION_SECRET: 'test-nrisa-docs-enc-secret-minimum-32-chars',
      OTP_PEPPER: 'test-nrisa-otp-pepper-32-chars',
      PAYMENT_WEBHOOK_SECRET: 'test-payment-webhook-hmac-secret-32chars',
      ...overrides,
    };
  }

  async function seedAdminSession(
    env: EnvBindings,
    role: AdminInternalRole,
    options: { staleReauth?: boolean } = {},
  ): Promise<{ userId: string; token: string }> {
    const userId = `adm_${role}_${crypto.randomUUID().slice(0, 8)}`;
    const sessionId = crypto.randomUUID();
    const passwordHash = await hashPassword('AdminStrong!2026');
    const totpEnc = await encryptTotpSecret(generateTotpSecret(), env.ADMIN_TOTP_SECRET!);
    const nowIso = new Date().toISOString();
    const reauthIso = options.staleReauth
      ? new Date(Date.now() - 10 * 60 * 1000).toISOString()
      : nowIso;
    const expiresIso = new Date(Date.now() + 2 * 3600 * 1000).toISOString();

    await db
      .prepare(
        `INSERT INTO users (
           id, full_name, email, phone, password_hash, roles_json,
           admin_internal_role, country_code, preferred_locale, status,
           phone_verified_at, terms_accepted_at, terms_version,
           totp_enabled, totp_secret_enc
         )
         VALUES (?, ?, ?, ?, ?, '["client","admin"]', ?, 'BF', 'fr', 'active', ?, ?, '2026.1', 1, ?)`,
      )
      .bind(
        userId,
        `Admin ${role}`,
        `${userId}@nrisa.app`,
        `+22670${Math.floor(100000 + Math.random() * 899999)}`,
        passwordHash,
        role,
        nowIso,
        nowIso,
        totpEnc,
      )
      .run();

    await db
      .prepare(
        `INSERT INTO admin_sessions (id, user_id, mfa_verified_at, last_activity_at, last_reauth_at, expires_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .bind(sessionId, userId, nowIso, nowIso, reauthIso, expiresIso)
      .run();

    const signed = await signAccessToken(
      userId,
      ['client', 'admin'],
      env.JWT_ACCESS_SECRET!,
      7200,
      sessionId,
      { typ: 'admin_access', internalRole: role },
    );
    return { userId, token: signed.token };
  }

  beforeAll(async () => {
    mf = new Miniflare({
      modules: true,
      script: 'export default { fetch() { return new Response("ok"); } }',
      d1Databases: { DB: 'test-security-alerts-db' },
      kvNamespaces: ['SETTINGS_KV'],
      r2Buckets: ['DOCS_BUCKET'],
    });
    db = await mf.getD1Database('DB');
    await applyAllMigrations(db, resolve(__dirname, '../migrations'));
  });

  afterAll(async () => {
    await mf.dispose();
  });

  beforeEach(async () => {
    sentRequests = [];
    mockTransport = {
      async send(req) {
        sentRequests.push(req);
        return { ok: true, status: 200, bodyText: '{"ok":true}' };
      },
    };
    app = createApp({ securityAlertTransport: mockTransport });
    await db.prepare('DELETE FROM security_alert_deliveries').run();
    await db.prepare('DELETE FROM security_alert_channels').run();
    await db.prepare('DELETE FROM security_logs').run();
    await db.prepare('DELETE FROM admin_audit_logs').run();
    await db.prepare('DELETE FROM admin_sessions').run();
    await db.prepare('DELETE FROM users').run();
  });

  it('applique RBAC strict, exige 2FA récente, bloque SSRF et chiffre les secrets AES-256-GCM en D1', async () => {
    const env = createEnv();
    const superAdmin = await seedAdminSession(env, 'super_admin');
    const staleSuper = await seedAdminSession(env, 'super_admin', { staleReauth: true });
    const moderator = await seedAdminSession(env, 'moderator');
    const finance = await seedAdminSession(env, 'finance');

    // 1. Modérateur et Finance refusés (403)
    const modRes = await app.fetch(
      new Request('http://localhost/v1/admin/security-alerts/config', {
        headers: { Authorization: `Bearer ${moderator.token}` },
      }),
      env,
    );
    expect(modRes.status).toBe(403);

    const finRes = await app.fetch(
      new Request('http://localhost/v1/admin/security-alerts/deliveries', {
        headers: { Authorization: `Bearer ${finance.token}` },
      }),
      env,
    );
    expect(finRes.status).toBe(403);

    // 2. Super-admin sans reauth récente -> 403 ADMIN_REAUTH_REQUIRED
    const staleRes = await app.fetch(
      new Request('http://localhost/v1/admin/security-alerts/config', {
        method: 'PUT',
        headers: {
          Authorization: `Bearer ${staleSuper.token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ minSeverity: 'critical' }),
      }),
      env,
    );
    expect(staleRes.status).toBe(403);
    const staleBody = (await staleRes.json()) as { error: { code: string } };
    expect(staleBody.error.code).toBe('ADMIN_REAUTH_REQUIRED');

    // 3. Protection anti-SSRF sur le webhook SOAR
    for (const badUrl of [
      'http://n8n.example.com/hook',
      'https://localhost/hook',
      'https://127.0.0.1/hook',
      'https://192.168.1.25/hook',
      'https://169.254.169.254/latest/meta-data',
    ]) {
      const ssrfRes = await app.fetch(
        new Request('http://localhost/v1/admin/security-alerts/config', {
          method: 'PUT',
          headers: {
            Authorization: `Bearer ${superAdmin.token}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            webhook: {
              enabled: true,
              url: badUrl,
              secret: 'soar-super-secret-hmac-key-2026',
            },
          }),
        }),
        env,
      );
      expect(ssrfRes.status).toBe(400);
    }

    // 4. Configuration complète valide (Telegram + WhatsApp + Webhook SOAR)
    const tgToken = '7890123456:AAH_TestSecretToken1234567890abcdef';
    const waToken = 'EAAGm0PX4ZCpsBA_TestWhatsAppAccessToken_2026';
    const whSecret = 'nrisa-soar-hmac-secret-key-2026-secure';

    const saveRes = await app.fetch(
      new Request('http://localhost/v1/admin/security-alerts/config', {
        method: 'PUT',
        headers: {
          Authorization: `Bearer ${superAdmin.token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          minSeverity: 'high',
          cooldownSeconds: 120,
          burstThreshold: 3,
          burstWindowSeconds: 300,
          telegram: {
            enabled: true,
            chatId: '-1001234567890',
            botToken: tgToken,
          },
          whatsapp: {
            enabled: true,
            phoneNumberId: '109876543210987',
            recipientPhone: '+226 70 11 22 33',
            templateName: 'nrisa_security_alert',
            accessToken: waToken,
          },
          webhook: {
            enabled: true,
            url: 'https://soar.nrisa.app/webhook/security',
            secret: whSecret,
          },
        }),
      }),
      env,
    );
    expect(saveRes.status).toBe(200);
    const saveText = await saveRes.text();
    // Aucun secret en clair dans la réponse HTTP
    expect(saveText).not.toContain(tgToken);
    expect(saveText).not.toContain(waToken);
    expect(saveText).not.toContain(whSecret);

    // Aucun secret en clair dans D1 (chiffrement AES-256-GCM vérifié)
    const rawRow = await db
      .prepare('SELECT * FROM security_alert_channels WHERE id = ?')
      .bind('default')
      .first<Record<string, unknown>>();
    expect(rawRow).toBeTruthy();
    expect(String(rawRow?.telegram_bot_token_enc)).not.toContain(tgToken);
    expect(String(rawRow?.whatsapp_access_token_enc)).not.toContain(waToken);
    expect(String(rawRow?.webhook_secret_enc)).not.toContain(whSecret);
    expect(rawRow?.whatsapp_recipient_phone).toBe('22670112233');

    // 5. Tests de livraison réels + vérification de signature HMAC-SHA256
    for (const channel of ['telegram', 'whatsapp', 'webhook'] as const) {
      const testRes = await app.fetch(
        new Request('http://localhost/v1/admin/security-alerts/test', {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${superAdmin.token}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ channel }),
        }),
        env,
      );
      expect(testRes.status).toBe(200);
      const testJson = (await testRes.json()) as { result: { ok: boolean; channel: string } };
      expect(testJson.result.ok).toBe(true);
      expect(testJson.result.channel).toBe(channel);
    }

    expect(sentRequests).toHaveLength(3);
    expect(sentRequests[0]?.url).toBe(`https://api.telegram.org/bot${tgToken}/sendMessage`);
    expect(sentRequests[1]?.url).toBe('https://graph.facebook.com/v21.0/109876543210987/messages');
    expect(sentRequests[1]?.headers.Authorization).toBe(`Bearer ${waToken}`);

    const webhookReq = sentRequests[2]!;
    expect(webhookReq.url).toBe('https://soar.nrisa.app/webhook/security');
    const tsHeader = Number(webhookReq.headers['X-NRISA-Alert-Timestamp']);
    const expectedSig = await signSoarWebhookPayload(whSecret, tsHeader, webhookReq.body);
    expect(webhookReq.headers['X-NRISA-Alert-Signature']).toBe(expectedSig);
  });

  it('déclenche les alertes sur attaque réelle, applique le sas DLP, le cooldown anti-spam et l’escalade de rafale', async () => {
    const env = createEnv();
    const superAdmin = await seedAdminSession(env, 'super_admin');

    const tgToken = '7890123456:AAH_LiveAlertToken1234567890abcdef';
    const whSecret = 'nrisa-live-soar-hmac-secret-2026';

    const saveRes = await app.fetch(
      new Request('http://localhost/v1/admin/security-alerts/config', {
        method: 'PUT',
        headers: {
          Authorization: `Bearer ${superAdmin.token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          minSeverity: 'high',
          cooldownSeconds: 180,
          burstThreshold: 3,
          burstWindowSeconds: 300,
          telegram: { enabled: true, chatId: '123456789', botToken: tgToken },
          webhook: {
            enabled: true,
            url: 'https://soar.nrisa.app/webhook/alerts',
            secret: whSecret,
          },
        }),
      }),
      env,
    );
    expect(saveRes.status).toBe(200);
    sentRequests.length = 0;

    // 1. Simulation d'une attaque réelle : signature webhook paiement forgée
    const attackReq = () =>
      new Request('http://localhost/v1/webhooks/payments', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'CF-Connecting-IP': '198.51.100.42',
          'X-NRISA-Timestamp': String(Math.floor(Date.now() / 1000)),
          'X-NRISA-Signature': 'deadbeef000000000000000000000000',
        },
        body: JSON.stringify({
          eventId: 'evt_forged_1',
          eventType: 'payment.succeeded',
          providerReference: 'ref_fake',
          amount: 50000,
          currency: 'XOF',
        }),
      });

    const attackRes1 = await app.fetch(attackReq(), env);
    expect(attackRes1.status).toBe(401);
    // 1 envoi Telegram + 1 envoi Webhook SOAR
    expect(sentRequests).toHaveLength(2);
    expect(sentRequests[0]?.channel).toBe('telegram');
    expect(sentRequests[0]?.body).toContain('payment_webhook_invalid_signature');
    expect(sentRequests[0]?.body).toContain('198.51.100.42');

    // 2. Même attaque depuis la même IP dans la fenêtre de cooldown -> anti-spam (throttled)
    const attackRes2 = await app.fetch(attackReq(), env);
    expect(attackRes2.status).toBe(401);
    expect(sentRequests).toHaveLength(2); // Aucun doublon envoyé !

    const deliveriesRes = await app.fetch(
      new Request('http://localhost/v1/admin/security-alerts/deliveries?status=throttled', {
        headers: { Authorization: `Bearer ${superAdmin.token}` },
      }),
      env,
    );
    expect(deliveriesRes.status).toBe(200);
    const deliveriesJson = (await deliveriesRes.json()) as {
      items: Array<{ status: string; eventType: string }>;
    };
    expect(deliveriesJson.items.length).toBeGreaterThanOrEqual(2);
    expect(deliveriesJson.items[0]?.status).toBe('throttled');

    // 3. Sas DLP : aucune donnée confidentielle ne sort dans les alertes
    const redacted = redactSensitiveText(
      'Client jean.dupont@gmail.com tel +22670123456 avec Bearer eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.abc1234567890',
    );
    expect(redacted).not.toContain('jean.dupont@gmail.com');
    expect(redacted).not.toContain('70123456');
    expect(redacted).not.toContain('eyJhbGciOiJIUzI1NiJ9');

    // 4. Détection de rafale (burst) : 3 événements medium (rate_limit_triggered) -> escalade CRITICAL
    sentRequests.length = 0;
    for (let i = 0; i < 3; i++) {
      await recordSecurityEvent(db, {
        userId: null,
        eventType: 'rate_limit_triggered',
        ipAddress: '203.0.113.77',
        deviceInfo: 'curl/8.0',
        details: {
          email: 'victime@nrisa.app',
          token: 'secret-token-should-be-redacted',
          attempt: i + 1,
        },
      });
    }
    // Les 2 premiers (medium < high) ne déclenchent rien ; le 3e atteint burstThreshold=3 -> CRITICAL !
    expect(sentRequests).toHaveLength(2);
    expect(sentRequests[0]?.body).toContain('RAFALE DÉTECTÉE');
    expect(sentRequests[0]?.body).not.toContain('victime@nrisa.app');
    expect(sentRequests[0]?.body).not.toContain('secret-token-should-be-redacted');
  });
});
