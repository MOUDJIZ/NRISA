import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { Miniflare } from 'miniflare';
import { resolve } from 'node:path';
import { createApp } from '../src/app';
import { hashPassword } from '../src/lib/crypto';
import { computePhysicalOrderPricing } from '../src/lib/orders';
import {
  ALL_SETTING_KEYS,
  SETTING_DEFINITIONS,
  resolvePhysicalCommissionPercent,
} from '../src/lib/settings';
import { computeTotpCode, encryptTotpSecret, generateTotpSecret } from '../src/lib/totp';
import type { EnvBindings } from '../src/types/env';
import { applyAllMigrations } from './helpers/d1';

describe('Centre de Paramètres Admin — Tous les domaines Section 9 (Étape 10.4)', () => {
  let mf: Miniflare;
  let db: D1Database;
  let kv: KVNamespace;
  let r2: R2Bucket;
  let app: ReturnType<typeof createApp>;

  const jwtSecret = 'test-nrisa-jwt-access-secret-minimum-32-chars';
  const totpKey = 'test-nrisa-totp-secret-minimum-32-chars';
  let superSecret = '';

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

  async function loginSuperAdmin(): Promise<string> {
    const loginRes = await app.request(
      '/v1/admin/auth/login',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '198.51.100.40' },
        body: JSON.stringify({ identifier: 'super104@nrisa.bf', password: 'NrisaSettings104#2026!' }),
      },
      createEnv(),
    );
    expect(loginRes.status).toBe(200);
    const { challengeToken } = (await loginRes.json()) as { challengeToken: string };
    const code = await computeTotpCode(superSecret, Math.floor(Date.now() / 1000 / 30));

    const verifyRes = await app.request(
      '/v1/admin/auth/mfa/verify',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '198.51.100.40' },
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
      d1Databases: { DB: 'test-admin-settings-104-db' },
      kvNamespaces: ['SETTINGS_KV'],
      r2Buckets: ['DOCS_BUCKET'],
    });
    db = (await mf.getD1Database('DB')) as unknown as D1Database;
    kv = (await mf.getKVNamespace('SETTINGS_KV')) as unknown as KVNamespace;
    r2 = (await mf.getR2Bucket('DOCS_BUCKET')) as unknown as R2Bucket;
    await applyAllMigrations(db, resolve(__dirname, '../migrations'));
  });

  afterAll(async () => {
    await mf.dispose();
  });

  beforeEach(async () => {
    app = createApp();
    await db.exec(
      'DELETE FROM settings_history; DELETE FROM settings; DELETE FROM admin_sessions; DELETE FROM admin_mfa_challenges; DELETE FROM admin_audit_logs; DELETE FROM rate_limit_buckets; DELETE FROM security_logs; DELETE FROM users;',
    );
    for (const key of ALL_SETTING_KEYS) {
      await kv.delete(`settings:v1:${key}`);
    }

    const pwHash = await hashPassword('NrisaSettings104#2026!');
    superSecret = generateTotpSecret();
    const superEnc = await encryptTotpSecret(superSecret, totpKey);
    await db
      .prepare(
        `INSERT INTO users (id, phone, email, password_hash, full_name, roles_json, admin_internal_role, country_code, preferred_locale, status, phone_verified_at, totp_secret_enc, totp_enabled, terms_accepted_at, terms_version)
         VALUES ('adm_104_super', '+22670104001', 'super104@nrisa.bf', ?, 'Super Admin 104', '["client","admin"]', 'super_admin', 'BF', 'fr', 'active', datetime('now'), ?, 1, datetime('now'), '2026.1')`,
      )
      .bind(pwHash, superEnc)
      .run();
  });

  it('expose les 11 domaines de la section 9 et valide les options avancées (commissions par catégorie/vendeur, essai gratuit, champs vendeur, modèles SMS)', async () => {
    const token = await loginSuperAdmin();

    const listRes = await app.request(
      '/v1/admin/settings',
      { method: 'GET', headers: { Authorization: `Bearer ${token}` } },
      createEnv(),
    );
    expect(listRes.status).toBe(200);
    const { settings } = (await listRes.json()) as {
      settings: Array<{ key: string; domain: string }>;
    };
    expect(settings).toHaveLength(11);
    expect(settings.map((s) => s.key).sort()).toEqual([...ALL_SETTING_KEYS].sort());

    // 1. Commissions avec overrides par catégorie et par vendeur
    const commRes = await app.request(
      '/v1/admin/settings/commissions.rates',
      {
        method: 'PUT',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          value: {
            physicalPercent: 10,
            subscriptionPercent: 20,
            deliveryPercent: 15,
            categoryOverrides: { education: 7, droit: 12 },
            sellerOverrides: { usr_vip_seller: 5 },
          },
        }),
      },
      createEnv(),
    );
    expect(commRes.status).toBe(200);
    const commBody = (await commRes.json()) as {
      setting: { value: { categoryOverrides?: Record<string, number>; sellerOverrides?: Record<string, number> } };
    };
    expect(commBody.setting.value.categoryOverrides).toEqual({ education: 7, droit: 12 });
    expect(commBody.setting.value.sellerOverrides).toEqual({ usr_vip_seller: 5 });

    // 2. Abonnements avec essai gratuit
    const subRes = await app.request(
      '/v1/admin/settings/subscriptions.rules',
      {
        method: 'PUT',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          value: {
            gracePeriodDays: 5,
            autoRenewDefault: true,
            reminderDaysBefore: 2,
            tempLinkTtlSeconds: 180,
            freeTrialDays: 7,
          },
        }),
      },
      createEnv(),
    );
    expect(subRes.status).toBe(200);
    expect(((await subRes.json()) as { setting: { value: { freeTrialDays: number } } }).setting.value.freeTrialDays).toBe(7);

    // 3. Onboarding avec champs vendeur requis
    const onbRes = await app.request(
      '/v1/admin/settings/onboarding.rules',
      {
        method: 'PUT',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          value: {
            sellerApproval: 'manual',
            courierApproval: 'manual',
            requiredCourierDocs: ['id_card', 'driver_license'],
            requiredSellerFields: ['shop_name', 'id_card', 'payout_phone'],
          },
        }),
      },
      createEnv(),
    );
    expect(onbRes.status).toBe(200);
    expect(
      ((await onbRes.json()) as { setting: { value: { requiredSellerFields: string[] } } }).setting.value
        .requiredSellerFields,
    ).toEqual(['shop_name', 'id_card', 'payout_phone']);

    // 4. Contenu & modèles SMS
    const contentRes = await app.request(
      '/v1/admin/settings/content.notifications',
      {
        method: 'PUT',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          value: {
            termsVersion: '2026.2',
            defaultLocale: 'fr',
            termsSummary: 'Conditions mises à jour pour la plateforme NRISA.',
            welcomeSmsTemplate: 'Bienvenue sur NRISA {{fullName}} !',
            orderConfirmedSmsTemplate: 'Commande {{orderId}} confirmée.',
            deliveryArrivedSmsTemplate: 'Livreur arrivé : communiquez votre code.',
          },
        }),
      },
      createEnv(),
    );
    expect(contentRes.status).toBe(200);
    const contentBody = (await contentRes.json()) as {
      setting: { value: { termsVersion: string; welcomeSmsTemplate: string } };
    };
    expect(contentBody.setting.value.termsVersion).toBe('2026.2');
    expect(contentBody.setting.value.welcomeSmsTemplate).toContain('Bienvenue');
  });

  it('applique la priorité de commission (vendeur > catégorie > taux global) dans le calcul de commande physique', () => {
    const commissions = {
      physicalPercent: 10,
      subscriptionPercent: 20,
      deliveryPercent: 15,
      categoryOverrides: { education: 8 },
      sellerOverrides: { usr_vip: 5 },
    };

    expect(resolvePhysicalCommissionPercent(commissions, { sellerId: 'usr_vip', category: 'education' })).toBe(5);
    expect(resolvePhysicalCommissionPercent(commissions, { sellerId: 'usr_std', category: 'education' })).toBe(8);
    expect(resolvePhysicalCommissionPercent(commissions, { sellerId: 'usr_std', category: 'roman' })).toBe(10);

    const vipPricing = computePhysicalOrderPricing({
      unitPrice: 10000,
      quantity: 1,
      distanceKm: 2,
      deliveryRules: SETTING_DEFINITIONS['delivery.rules'].defaultValue,
      commissions,
      paymentFeePercent: 0,
      sellerId: 'usr_vip',
      category: 'education',
    });
    expect(vipPricing.commissionPercent).toBe(5);
    expect(vipPricing.commissionAmount).toBe(500);
    expect(vipPricing.sellerNetAmount).toBe(9500);
  });
});
