import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { Miniflare } from 'miniflare';
import { resolve } from 'node:path';
import { createApp } from '../src/app';
import { hashPassword } from '../src/lib/crypto';
import {
  ALL_SETTING_KEYS,
  getSetting,
  SETTING_DEFINITIONS,
} from '../src/lib/settings';
import { computeTotpCode, encryptTotpSecret, generateTotpSecret } from '../src/lib/totp';
import type { EnvBindings } from '../src/types/env';
import { applyAllMigrations, applySqlFile } from './helpers/d1';

describe('Moteur de paramètres, cache KV et historique — Étape 2.2', () => {
  let mf: Miniflare;
  let db: D1Database;
  let kv: KVNamespace;
  let app: ReturnType<typeof createApp>;

  const jwtSecret = 'test-nrisa-jwt-access-secret-minimum-32-chars';
  const totpKey = 'test-nrisa-totp-secret-minimum-32-chars';
  let superSecret = '';
  let modSecret = '';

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
      OTP_PEPPER: 'test-nrisa-otp-pepper-32-chars',
    };
  }

  async function loginAdmin(email: string, secret: string, ip: string): Promise<string> {
    const loginRes = await app.request(
      '/v1/admin/auth/login',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': ip },
        body: JSON.stringify({ identifier: email, password: 'NrisaSettings#2026!' }),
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
      d1Databases: { DB: 'test-settings-db' },
      kvNamespaces: ['SETTINGS_KV'],
      r2Buckets: ['DOCS_BUCKET'],
    });
    db = await mf.getD1Database('DB');
    kv = (await mf.getKVNamespace('SETTINGS_KV')) as unknown as KVNamespace;
    await applyAllMigrations(db, resolve(__dirname, '../migrations'));
  });

  afterAll(async () => {
    await mf.dispose();
  });

  beforeEach(async () => {
    app = createApp();
    await db.exec(
      'DELETE FROM settings_history; DELETE FROM settings; DELETE FROM admin_sessions; DELETE FROM admin_mfa_challenges; DELETE FROM admin_audit_logs; DELETE FROM rate_limit_buckets; DELETE FROM security_logs; DELETE FROM otp_codes; DELETE FROM refresh_tokens; DELETE FROM wallets; DELETE FROM users;',
    );
    for (const key of ALL_SETTING_KEYS) {
      await kv.delete(`settings:v1:${key}`);
    }

    const pwHash = await hashPassword('NrisaSettings#2026!');
    superSecret = generateTotpSecret();
    modSecret = generateTotpSecret();
    const superEnc = await encryptTotpSecret(superSecret, totpKey);
    const modEnc = await encryptTotpSecret(modSecret, totpKey);

    await db
      .prepare(
        `INSERT INTO users (id, phone, email, password_hash, full_name, roles_json, admin_internal_role, country_code, preferred_locale, status, phone_verified_at, totp_secret_enc, totp_enabled, terms_accepted_at, terms_version)
         VALUES
         ('adm_super', '+22670003001', 'super@nrisa.bf', ?, 'Super Admin', '["client","admin"]', 'super_admin', 'BF', 'fr', 'active', datetime('now'), ?, 1, datetime('now'), '2026.1'),
         ('adm_mod', '+22670003002', 'mod@nrisa.bf', ?, 'Moderateur', '["client","admin"]', 'moderator', 'BF', 'fr', 'active', datetime('now'), ?, 1, datetime('now'), '2026.1')`,
      )
      .bind(pwHash, superEnc, pwHash, modEnc)
      .run();
  });

  it('retombe sur les valeurs par défaut en code si la table settings est vide, puis met en cache KV', async () => {
    const env = createEnv();
    const commissions = await getSetting(env, 'commissions.rates');
    expect(commissions).toEqual(SETTING_DEFINITIONS['commissions.rates'].defaultValue);

    const cachedRaw = await kv.get('settings:v1:commissions.rates');
    expect(cachedRaw).toBeTruthy();

    const superTok = await loginAdmin('super@nrisa.bf', superSecret, '196.28.30.1');
    const listRes = await app.request(
      '/v1/admin/settings',
      { method: 'GET', headers: { Authorization: `Bearer ${superTok}` } },
      env,
    );
    expect(listRes.status).toBe(200);
    const body = (await listRes.json()) as {
      settings: Array<{ key: string; isDefault: boolean }>;
    };
    expect(body.settings).toHaveLength(ALL_SETTING_KEYS.length);
    expect(body.settings.every((s) => s.isDefault)).toBe(true);
  });

  it('refuse l’accès aux non-super-admins et exige une re-confirmation récente pour modifier', async () => {
    const modTok = await loginAdmin('mod@nrisa.bf', modSecret, '196.28.30.2');
    const modGet = await app.request(
      '/v1/admin/settings',
      { method: 'GET', headers: { Authorization: `Bearer ${modTok}` } },
      createEnv(),
    );
    expect(modGet.status).toBe(403);

    const superTok = await loginAdmin('super@nrisa.bf', superSecret, '196.28.30.3');
    // Simuler une re-confirmation périmée (10 min)
    await db
      .prepare('UPDATE admin_sessions SET last_reauth_at = ? WHERE user_id = ?')
      .bind(new Date(Date.now() - 10 * 60 * 1000).toISOString(), 'adm_super')
      .run();

    const stalePut = await app.request(
      '/v1/admin/settings/commissions.rates',
      {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${superTok}`,
        },
        body: JSON.stringify({
          value: { physicalPercent: 12, subscriptionPercent: 22, deliveryPercent: 15 },
        }),
      },
      createEnv(),
    );
    expect(stalePut.status).toBe(403);
    expect(((await stalePut.json()) as { error: { code: string } }).error.code).toBe(
      'ADMIN_REAUTH_REQUIRED',
    );
  });

  it('met à jour un paramètre, actualise le cache KV immédiatement, trace l’historique et reflète la nouvelle version CGU', async () => {
    await applySqlFile(db, resolve(__dirname, '../seeds/0001_dev_seed.sql'));
    const superTok = await loginAdmin('super@nrisa.bf', superSecret, '196.28.30.10');

    // Mise à jour des commissions
    const putCommRes = await app.request(
      '/v1/admin/settings/commissions.rates',
      {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${superTok}`,
        },
        body: JSON.stringify({
          value: { physicalPercent: 12.5, subscriptionPercent: 25, deliveryPercent: 18 },
        }),
      },
      createEnv(),
    );
    expect(putCommRes.status).toBe(200);
    const putCommBody = (await putCommRes.json()) as {
      historyId: string;
      setting: { value: { physicalPercent: number }; isDefault: boolean };
    };
    expect(putCommBody.setting.value.physicalPercent).toBe(12.5);
    expect(putCommBody.setting.isDefault).toBe(false);

    // Le cache KV est mis à jour immédiatement
    const kvAfterPut = await kv.get('settings:v1:commissions.rates');
    expect(kvAfterPut).toContain('12.5');
    expect(await getSetting(createEnv(), 'commissions.rates')).toEqual({
      physicalPercent: 12.5,
      subscriptionPercent: 25,
      deliveryPercent: 18,
    });

    // Mise à jour de content.notifications -> immédiatement utilisé par /v1/meta et /v1/auth/register
    const putContentRes = await app.request(
      '/v1/admin/settings/content.notifications',
      {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${superTok}`,
        },
        body: JSON.stringify({
          value: { termsVersion: '2026.2', defaultLocale: 'fr' },
        }),
      },
      createEnv(),
    );
    expect(putContentRes.status).toBe(200);

    const metaRes = await app.request('/v1/meta', { method: 'GET' }, createEnv());
    expect(metaRes.status).toBe(200);
    expect(((await metaRes.json()) as { termsVersion: string }).termsVersion).toBe('2026.2');

    const regRes = await app.request(
      '/v1/auth/register',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '196.28.30.11' },
        body: JSON.stringify({
          fullName: 'Issa Ouedraogo',
          phone: '+22670123456',
          password: 'MonSuperMotDePasse#2026',
          acceptTerms: true,
        }),
      },
      createEnv(),
    );
    expect(regRes.status).toBe(201);
    expect(((await regRes.json()) as { termsVersion: string }).termsVersion).toBe('2026.2');

    // Consultation de l'historique détaillé
    const detailRes = await app.request(
      '/v1/admin/settings/commissions.rates',
      { method: 'GET', headers: { Authorization: `Bearer ${superTok}` } },
      createEnv(),
    );
    expect(detailRes.status).toBe(200);
    const detailBody = (await detailRes.json()) as {
      history: Array<{
        id: string;
        previousValue: { physicalPercent: number };
        newValue: { physicalPercent: number };
        changedByEmail: string;
      }>;
    };
    expect(detailBody.history).toHaveLength(1);
    expect(detailBody.history[0]?.previousValue.physicalPercent).toBe(10);
    expect(detailBody.history[0]?.newValue.physicalPercent).toBe(12.5);
    expect(detailBody.history[0]?.changedByEmail).toBe('super@nrisa.bf');

    // Réinitialisation à la valeur par défaut puis rollback vers l'entrée historique
    const resetRes = await app.request(
      '/v1/admin/settings/commissions.rates/reset',
      { method: 'POST', headers: { Authorization: `Bearer ${superTok}` } },
      createEnv(),
    );
    expect(resetRes.status).toBe(200);
    expect((await getSetting(createEnv(), 'commissions.rates')).physicalPercent).toBe(10);

    const rollbackRes = await app.request(
      '/v1/admin/settings/commissions.rates/rollback',
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${superTok}`,
        },
        body: JSON.stringify({ historyId: putCommBody.historyId }),
      },
      createEnv(),
    );
    expect(rollbackRes.status).toBe(200);
    expect((await getSetting(createEnv(), 'commissions.rates')).physicalPercent).toBe(12.5);
  });

  it("respecte la date d'effet future et valide strictement les valeurs des 11 domaines", async () => {
    await applySqlFile(db, resolve(__dirname, '../seeds/0001_dev_seed.sql'));
    const superTok = await loginAdmin('super@nrisa.bf', superSecret, '196.28.30.20');

    // Programmer un changement dans 1 heure -> la valeur effective reste 10 % jusqu'à l'échéance
    const futureIso = new Date(Date.now() + 60 * 60 * 1000).toISOString();
    const futurePut = await app.request(
      '/v1/admin/settings/commissions.rates',
      {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${superTok}`,
        },
        body: JSON.stringify({
          value: { physicalPercent: 18, subscriptionPercent: 20, deliveryPercent: 15 },
          effectiveAt: futureIso,
        }),
      },
      createEnv(),
    );
    expect(futurePut.status).toBe(200);

    // Maintenant -> toujours 10 %
    expect((await getSetting(createEnv(), 'commissions.rates', Date.now())).physicalPercent).toBe(
      10,
    );
    // Après la date d'effet (+2 heures) -> passe à 18 %
    expect(
      (await getSetting(createEnv(), 'commissions.rates', Date.now() + 2 * 60 * 60 * 1000))
        .physicalPercent,
    ).toBe(18);

    // Rejets de validation métier sur les domaines
    const invalidPayloads: Array<{ key: string; value: unknown }> = [
      { key: 'commissions.rates', value: { physicalPercent: -5, subscriptionPercent: 20, deliveryPercent: 15 } },
      { key: 'sales.rules', value: { allowPhysical: false, allowDigital: false, requireDocumentApproval: true } },
      { key: 'countries.enabled', value: [{ code: 'BF', name: 'Burkina', currency: 'XOF', dialCode: '+226', locales: ['fr'], taxRate: 0.18, active: false }] },
      { key: 'subscriptions.revenue_share', value: { mode: 'invalid', payoutCycle: 'monthly' } },
      { key: 'delivery.rules', value: { pricingMode: 'distance', flatFeeXof: 1000, baseFeeXof: 500, perKmXof: 150, searchRadiusKm: 0, acceptTimeoutSec: 60, gpsIntervalSec: 10, courierSharePercent: 85 } },
      { key: 'wallet.rules', value: { minTopupXof: 50, minWithdrawalXof: 2000, dailyLimitXof: 500000, withdrawalDelayHours: 24, withdrawalApproval: 'manual' } },
      { key: 'onboarding.rules', value: { sellerApproval: 'auto', courierApproval: 'invalid', requiredCourierDocs: [] } },
      { key: 'catalog.visitor_rules', value: { summaryMaxChars: 5, maxPublicDocuments: 24 } },
      { key: 'payments.methods', value: {} },
    ];

    for (const item of invalidPayloads) {
      const res = await app.request(
        `/v1/admin/settings/${item.key}`,
        {
          method: 'PUT',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${superTok}`,
          },
          body: JSON.stringify({ value: item.value }),
        },
        createEnv(),
      );
      expect(res.status, `validation ${item.key}`).toBe(400);
    }

    const unknownKeyRes = await app.request(
      '/v1/admin/settings/unknown.key',
      { method: 'GET', headers: { Authorization: `Bearer ${superTok}` } },
      createEnv(),
    );
    expect(unknownKeyRes.status).toBe(404);

    // Mises à jour valides sur les autres domaines + erreurs rollback
    const validUpdates: Array<{ key: string; value: unknown }> = [
      {
        key: 'countries.enabled',
        value: [
          {
            code: 'BF',
            name: 'Burkina Faso',
            currency: 'XOF',
            dialCode: '+226',
            locales: ['fr'],
            taxRate: 0.18,
            active: true,
          },
          {
            code: 'CI',
            name: "Côte d'Ivoire",
            currency: 'XOF',
            dialCode: '+225',
            locales: ['fr'],
            taxRate: 0.18,
            active: true,
          },
        ],
      },
      {
        key: 'payments.methods',
        value: {
          BF: {
            mobile_money: { enabled: true, feePercent: 1.0 },
            card: { enabled: true, feePercent: 2.0 },
            wallet: { enabled: true, feePercent: 0 },
          },
        },
      },
      {
        key: 'sales.rules',
        value: { allowPhysical: true, allowDigital: true, requireDocumentApproval: false },
      },
      {
        key: 'subscriptions.rules',
        value: { gracePeriodDays: 5, autoRenewDefault: false, reminderDaysBefore: 7 },
      },
      {
        key: 'subscriptions.revenue_share',
        value: { mode: 'reads', payoutCycle: 'weekly' },
      },
      {
        key: 'delivery.rules',
        value: {
          pricingMode: 'flat',
          flatFeeXof: 1200,
          baseFeeXof: 500,
          perKmXof: 150,
          searchRadiusKm: 10,
          acceptTimeoutSec: 45,
          gpsIntervalSec: 5,
          courierSharePercent: 80,
        },
      },
      {
        key: 'wallet.rules',
        value: {
          minTopupXof: 1000,
          minWithdrawalXof: 3000,
          dailyLimitXof: 750000,
          withdrawalDelayHours: 12,
          withdrawalApproval: 'auto',
        },
      },
      {
        key: 'onboarding.rules',
        value: {
          sellerApproval: 'auto',
          courierApproval: 'manual',
          requiredCourierDocs: ['id_card'],
        },
      },
      {
        key: 'catalog.visitor_rules',
        value: { summaryMaxChars: 200, maxPublicDocuments: 30 },
      },
    ];

    for (const item of validUpdates) {
      const res = await app.request(
        `/v1/admin/settings/${item.key}`,
        {
          method: 'PUT',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${superTok}`,
          },
          body: JSON.stringify({ value: item.value }),
        },
        createEnv(),
      );
      expect(res.status, `valid update ${item.key}`).toBe(200);
    }

    const missingRollbackId = await app.request(
      '/v1/admin/settings/commissions.rates/rollback',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${superTok}` },
        body: JSON.stringify({ historyId: '' }),
      },
      createEnv(),
    );
    expect(missingRollbackId.status).toBe(400);

    const notFoundRollback = await app.request(
      '/v1/admin/settings/commissions.rates/rollback',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${superTok}` },
        body: JSON.stringify({ historyId: 'missing-id' }),
      },
      createEnv(),
    );
    expect(notFoundRollback.status).toBe(404);
  });
});
