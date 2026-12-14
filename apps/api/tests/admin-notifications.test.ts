import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { Miniflare } from 'miniflare';
import { resolve } from 'node:path';
import { createApp } from '../src/app';
import { hashPassword } from '../src/lib/crypto';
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

describe('Admin Notifications Groupées — Tous ou par groupe (Étape 9.4)', () => {
  let mf: Miniflare;
  let db: D1Database;
  let kv: KVNamespace;
  let r2: R2Bucket;
  let sms: CaptureSmsProvider;
  let app: ReturnType<typeof createApp>;

  const jwtSecret = 'test-nrisa-jwt-access-secret-minimum-32-chars';
  const totpKey = 'test-nrisa-totp-secret-minimum-32-chars';
  const adminSecrets: Record<string, string> = {};

  function createEnv(): EnvBindings {
    return {
      DB: db,
      DOCS_BUCKET: r2,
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
      OTP_PEPPER: 'test-nrisa-otp-pepper-32-chars',
    };
  }

  async function loginAdmin(email: string, secret: string, ip: string): Promise<string> {
    const loginRes = await app.request(
      '/v1/admin/auth/login',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': ip },
        body: JSON.stringify({ identifier: email, password: 'NrisaNotif94#2026!' }),
      },
      createEnv(),
    );
    expect(loginRes.status).toBe(200);
    const { challengeToken } = (await loginRes.json()) as { challengeToken: string };
    const code = await computeTotpCode(secret, Math.floor(Date.now() / 1000 / 30));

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
    return ((await verifyRes.json()) as { accessToken: string }).accessToken;
  }

  beforeAll(async () => {
    mf = new Miniflare({
      modules: true,
      script: 'export default { fetch() { return new Response("ok"); } }',
      d1Databases: { DB: 'test-admin-notif-94-db' },
      kvNamespaces: ['SETTINGS_KV'],
      r2Buckets: ['DOCS_BUCKET'],
    });
    db = (await mf.getD1Database('DB')) as unknown as D1Database;
    kv = (await mf.getKVNamespace('SETTINGS_KV')) as unknown as KVNamespace;
    r2 = (await mf.getR2Bucket('DOCS_BUCKET')) as unknown as R2Bucket;
    await applyAllMigrations(db, resolve(__dirname, '../migrations'));

    const pwHash = await hashPassword('NrisaNotif94#2026!');

    // 4 utilisateurs actifs + 1 suspendu (exclu automatiquement)
    await db
      .prepare(
        `INSERT INTO users (id, phone, email, password_hash, full_name, roles_json, country_code, preferred_locale, status, phone_verified_at, terms_accepted_at, terms_version)
         VALUES
         ('u_n_client_bf', '+22670440001', 'c1@nrisa.bf', ?, 'Client BF', '["client"]', 'BF', 'fr', 'active', datetime('now'), datetime('now'), '2026.1'),
         ('u_n_seller_bf', '+22670440002', 's1@nrisa.bf', ?, 'Vendeur BF', '["client","seller"]', 'BF', 'fr', 'active', datetime('now'), datetime('now'), '2026.1'),
         ('u_n_courier_bf', '+22670440003', 'l1@nrisa.bf', ?, 'Livreur BF', '["client","courier"]', 'BF', 'fr', 'active', datetime('now'), datetime('now'), '2026.1'),
         ('u_n_client_ci', '+22507000004', 'c2@nrisa.ci', ?, 'Client CI', '["client"]', 'CI', 'fr', 'active', datetime('now'), datetime('now'), '2026.1'),
         ('u_n_suspended', '+22670440005', 'susp@nrisa.bf', ?, 'Suspendu', '["client","seller"]', 'BF', 'fr', 'suspended', datetime('now'), datetime('now'), '2026.1')`,
      )
      .bind(pwHash, pwHash, pwHash, pwHash, pwHash)
      .run();

    // Formule + 1 abonné actif (u_n_client_bf)
    await db
      .prepare(
        `INSERT INTO plans (id, code, name, billing_period, duration_days, price_amount, currency, country_code, is_active)
         VALUES ('plan_n_1', 'NRISA_N1', 'Mensuel', 'monthly', 30, 2500, 'XOF', 'BF', 1)`,
      )
      .run();
    await db
      .prepare(
        `INSERT INTO subscriptions (id, user_id, plan_id, status, auto_renew, starts_at, ends_at)
         VALUES ('sub_n_1', 'u_n_client_bf', 'plan_n_1', 'active', 1, datetime('now', '-2 days'), datetime('now', '+28 days'))`,
      )
      .run();

    for (const [id, email, phone, internalRole] of [
      ['adm_n_super', 'super94@nrisa.bf', '+22670940001', 'super_admin'],
      ['adm_n_mod', 'mod94@nrisa.bf', '+22670940002', 'moderator'],
      ['adm_n_fin', 'fin94@nrisa.bf', '+22670940003', 'finance'],
    ] as const) {
      const secret = generateTotpSecret();
      adminSecrets[internalRole] = secret;
      const enc = await encryptTotpSecret(secret, totpKey);
      await db
        .prepare(
          `INSERT INTO users (id, phone, email, password_hash, full_name, roles_json, admin_internal_role, country_code, preferred_locale, status, phone_verified_at, totp_secret_enc, totp_enabled, terms_accepted_at, terms_version)
           VALUES (?, ?, ?, ?, ?, '["client","admin"]', ?, 'BF', 'fr', 'active', datetime('now'), ?, 1, datetime('now'), '2026.1')`,
        )
        .bind(id, phone, email, pwHash, `Admin ${internalRole}`, internalRole, enc)
        .run();
    }
  });

  afterAll(async () => {
    await mf.dispose();
  });

  beforeEach(async () => {
    sms = new CaptureSmsProvider();
    app = createApp({ smsProvider: sms });
    await db.exec(
      "DELETE FROM notification_campaigns; DELETE FROM notifications; DELETE FROM admin_audit_logs; DELETE FROM admin_sessions; DELETE FROM admin_mfa_challenges; DELETE FROM rate_limit_buckets; UPDATE users SET totp_last_step = NULL WHERE admin_internal_role IS NOT NULL;",
    );
  });

  it('applique RBAC (finance 403, modérateur & super_admin 200) et calcule exactement les audiences cibles', async () => {
    const finTok = await loginAdmin('fin94@nrisa.bf', adminSecrets.finance!, '196.28.94.1');
    const modTok = await loginAdmin('mod94@nrisa.bf', adminSecrets.moderator!, '196.28.94.2');

    expect(
      (
        await app.request(
          '/v1/admin/notifications/audience-preview?targetGroup=all',
          { method: 'GET', headers: { Authorization: `Bearer ${finTok}` } },
          createEnv(),
        )
      ).status,
    ).toBe(403);

    const checks: Array<[string, number]> = [
      ['targetGroup=all', 4], // exclut suspendu et admins
      ['targetGroup=sellers', 1], // u_n_seller_bf uniquement (suspendu exclu)
      ['targetGroup=couriers', 1], // u_n_courier_bf
      ['targetGroup=subscribers', 1], // u_n_client_bf
      ['targetGroup=country&countryCode=CI', 1], // u_n_client_ci
      ['targetGroup=all&countryCode=BF', 3],
    ];

    for (const [query, expected] of checks) {
      const res = await app.request(
        `/v1/admin/notifications/audience-preview?${query}`,
        { method: 'GET', headers: { Authorization: `Bearer ${modTok}` } },
        createEnv(),
      );
      expect(res.status, query).toBe(200);
      const body = (await res.json()) as { recipientsCount: number };
      expect(body.recipientsCount, query).toBe(expected);
    }
  });

  it('diffuse aux groupes ciblés (push vendeurs + SMS abonnés), enregistre les campagnes et journalise dans l’audit', async () => {
    const superTok = await loginAdmin('super94@nrisa.bf', adminSecrets.super_admin!, '196.28.94.10');

    // 1. Diffusion Push aux vendeurs uniquement
    const sellersRes = await app.request(
      '/v1/admin/notifications/broadcast',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${superTok}` },
        body: JSON.stringify({
          title: 'Nouvelle règle commissions',
          body: 'Les versements hebdomadaires vendeurs sont désormais ouverts.',
          channel: 'push',
          targetGroup: 'sellers',
        }),
      },
      createEnv(),
    );
    expect(sellersRes.status).toBe(201);
    const sellersBody = (await sellersRes.json()) as {
      campaign: { recipientsCount: number; smsSentCount: number; targetGroup: string };
    };
    expect(sellersBody.campaign.recipientsCount).toBe(1);
    expect(sellersBody.campaign.smsSentCount).toBe(0);

    const sellerNotifs = await db
      .prepare('SELECT user_id, title FROM notifications')
      .all<{ user_id: string; title: string }>();
    expect(sellerNotifs.results.length).toBe(1);
    expect(sellerNotifs.results[0]!.user_id).toBe('u_n_seller_bf');

    // 2. Diffusion SMS aux abonnés actifs
    const smsRes = await app.request(
      '/v1/admin/notifications/broadcast',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${superTok}` },
        body: JSON.stringify({
          title: 'Nouveautés bibliothèque',
          body: '50 nouveaux documents OHADA ajoutés à votre abonnement NRISA.',
          channel: 'sms',
          targetGroup: 'subscribers',
        }),
      },
      createEnv(),
    );
    expect(smsRes.status).toBe(201);
    const smsBody = (await smsRes.json()) as {
      campaign: { recipientsCount: number; smsSentCount: number };
    };
    expect(smsBody.campaign.recipientsCount).toBe(1);
    expect(smsBody.campaign.smsSentCount).toBe(1);
    expect(sms.messages.length).toBe(1);
    expect(sms.messages[0]!.to).toBe('+22670440001');

    // 3. Audience vide -> 400 NO_RECIPIENTS_MATCHED
    const emptyRes = await app.request(
      '/v1/admin/notifications/broadcast',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${superTok}` },
        body: JSON.stringify({
          title: 'Test pays vide',
          body: 'Message pour un pays sans utilisateur actif.',
          channel: 'in_app',
          targetGroup: 'country',
          countryCode: 'SN',
        }),
      },
      createEnv(),
    );
    expect(emptyRes.status).toBe(400);

    // 4. Historique des campagnes + journal audit
    const listRes = await app.request(
      '/v1/admin/notifications/campaigns',
      { method: 'GET', headers: { Authorization: `Bearer ${superTok}` } },
      createEnv(),
    );
    expect(listRes.status).toBe(200);
    const listBody = (await listRes.json()) as {
      campaigns: unknown[];
      summary: { totalCampaigns: number; totalRecipientsReached: number; totalSmsSent: number };
    };
    expect(listBody.campaigns.length).toBe(2);
    expect(listBody.summary.totalCampaigns).toBe(2);
    expect(listBody.summary.totalRecipientsReached).toBe(2);
    expect(listBody.summary.totalSmsSent).toBe(1);

    const auditCount = await db
      .prepare(
        "SELECT COUNT(*) AS cnt FROM admin_audit_logs WHERE action = 'NOTIFICATION_BROADCAST_SENT'",
      )
      .first<{ cnt: number }>();
    expect(auditCount?.cnt).toBe(2);
  });
});
