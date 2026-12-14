import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { Miniflare } from 'miniflare';
import { resolve } from 'node:path';
import { createApp } from '../src/app';
import { hashPassword } from '../src/lib/crypto';
import { ALL_SETTING_KEYS } from '../src/lib/settings';
import { formatPeriodKey } from '../src/lib/revenue-share';
import { computeTotpCode, encryptTotpSecret, generateTotpSecret } from '../src/lib/totp';
import type { EnvBindings } from '../src/types/env';
import { applyAllMigrations } from './helpers/d1';

describe('Impact comportemental de chaque paramètre admin sur l’application — Étape 10.6', () => {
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
        headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '198.51.100.106' },
        body: JSON.stringify({ identifier: 'super106@nrisa.bf', password: 'NrisaImpact106#2026!' }),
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
        headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '198.51.100.106' },
        body: JSON.stringify({ challengeToken, code }),
      },
      createEnv(),
    );
    expect(verifyRes.status).toBe(200);
    return ((await verifyRes.json()) as { accessToken: string }).accessToken;
  }

  async function putSetting(adminToken: string, key: string, value: unknown): Promise<void> {
    const res = await app.request(
      `/v1/admin/settings/${key}`,
      {
        method: 'PUT',
        headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ value }),
      },
      createEnv(),
    );
    expect(res.status, `PUT /v1/admin/settings/${key}`).toBe(200);
  }

  async function loginUser(identifier: string, ip: string): Promise<string> {
    const res = await app.request(
      '/v1/auth/login',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': ip },
        body: JSON.stringify({ identifier, password: 'NrisaImpact106#2026!' }),
      },
      createEnv(),
    );
    expect(res.status, `login ${identifier}`).toBe(200);
    return ((await res.json()) as { accessToken: string }).accessToken;
  }

  beforeAll(async () => {
    mf = new Miniflare({
      modules: true,
      script: 'export default { fetch() { return new Response("ok"); } }',
      d1Databases: { DB: 'test-settings-impact-106-db' },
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
      `DELETE FROM reading_events;
       DELETE FROM subscriptions;
       DELETE FROM plans;
       DELETE FROM payment_transactions;
       DELETE FROM wallets;
       DELETE FROM orders;
       DELETE FROM documents;
       DELETE FROM role_requests;
       DELETE FROM notifications;
       DELETE FROM settings_history;
       DELETE FROM settings;
       DELETE FROM admin_sessions;
       DELETE FROM admin_mfa_challenges;
       DELETE FROM admin_audit_logs;
       DELETE FROM rate_limit_buckets;
       DELETE FROM security_logs;
       DELETE FROM users;`,
    );
    for (const key of ALL_SETTING_KEYS) {
      await kv.delete(`settings:v1:${key}`);
    }

    const pwHash = await hashPassword('NrisaImpact106#2026!');
    superSecret = generateTotpSecret();
    const superEnc = await encryptTotpSecret(superSecret, totpKey);

    await db
      .prepare(
        `INSERT INTO users (id, phone, email, password_hash, full_name, roles_json, admin_internal_role, country_code, preferred_locale, status, phone_verified_at, totp_secret_enc, totp_enabled, terms_accepted_at, terms_version)
         VALUES
         ('adm_106_super', '+22670106001', 'super106@nrisa.bf', ?, 'Super Admin 106', '["client","admin"]', 'super_admin', 'BF', 'fr', 'active', datetime('now'), ?, 1, datetime('now'), '2026.1'),
         ('usr_106_client', '+22670106002', 'client106@nrisa.bf', ?, 'Client 106', '["client"]', NULL, 'BF', 'fr', 'active', datetime('now'), NULL, 0, datetime('now'), '2026.1'),
         ('usr_106_seller_a', '+22670106003', 'sellera106@nrisa.bf', ?, 'Vendeur A', '["client","seller"]', NULL, 'BF', 'fr', 'active', datetime('now'), NULL, 0, datetime('now'), '2026.1'),
         ('usr_106_seller_b', '+22670106004', 'sellerb106@nrisa.bf', ?, 'Vendeur B', '["client","seller"]', NULL, 'BF', 'fr', 'active', datetime('now'), NULL, 0, datetime('now'), '2026.1')`,
      )
      .bind(pwHash, superEnc, pwHash, pwHash, pwHash)
      .run();

    // Catégories de base (la migration 0009 en crée déjà certaines ; on s'assure que 'droit' existe)
    await db
      .prepare(
        `INSERT OR IGNORE INTO categories (id, slug, name, description, display_order, is_active)
         VALUES ('cat_droit_106', 'droit', 'Droit', 'Documents juridiques', 1, 1)`,
      )
      .run();

    // Deux documents approuvés : un physique (Vendeur A) et un numérique (Vendeur B)
    const longSummary =
      'Voici un résumé détaillé de plus de cent caractères pour vérifier que la troncature configurée dans le centre de paramètres admin agit immédiatement sur le catalogue visiteur NRISA.';
    await db
      .prepare(
        `INSERT INTO documents (id, seller_id, title, short_summary, full_description, category, doc_type, price_amount, currency, country_code, stock_quantity, validation_status, rights_certified)
         VALUES
         ('doc_106_phys', 'usr_106_seller_a', 'Code des Affaires OHADA', ?, 'Description complète OHADA', 'droit', 'physical', 10000, 'XOF', 'BF', 10, 'approved', 1),
         ('doc_106_dig', 'usr_106_seller_b', 'Guide Fiscalité Numérique', ?, 'Description complète fiscalité', 'droit', 'digital', 0, 'XOF', 'BF', 0, 'approved', 1)`,
      )
      .bind(longSummary, longSummary)
      .run();

    // Plan d'abonnement actif
    await db
      .prepare(
        `INSERT INTO plans (id, code, name, billing_period, duration_days, price_amount, currency, country_code, is_active)
         VALUES ('plan_106_monthly', 'monthly_bf', 'Mensuel BF', 'monthly', 30, 5000, 'XOF', 'BF', 1)`,
      )
      .run();
  });

  it('1-4: countries.enabled, payments.methods, commissions.rates et delivery.rules modifient immédiatement /v1/meta, /v1/wallet/topups et /v1/orders/quote', async () => {
    const adminToken = await loginSuperAdmin();
    const clientToken = await loginUser('client106@nrisa.bf', '198.51.100.111');
    const env = createEnv();

    // --- 1. countries.enabled ---
    const metaBefore = (await (await app.request('/v1/meta', { method: 'GET' }, env)).json()) as {
      defaultCountry: string;
      supportedLocales: string[];
    };
    expect(metaBefore.defaultCountry).toBe('BF');
    expect(metaBefore.supportedLocales).toEqual(['fr']);

    await putSetting(adminToken, 'countries.enabled', [
      {
        code: 'CI',
        name: "Côte d'Ivoire",
        currency: 'XOF',
        dialCode: '+225',
        locales: ['fr', 'en'],
        taxRate: 0.18,
        active: true,
      },
      {
        code: 'BF',
        name: 'Burkina Faso',
        currency: 'XOF',
        dialCode: '+226',
        locales: ['fr'],
        taxRate: 0.18,
        active: true,
      },
    ]);

    const metaAfterCountries = (await (
      await app.request('/v1/meta', { method: 'GET' }, env)
    ).json()) as {
      defaultCountry: string;
      supportedLocales: string[];
    };
    expect(metaAfterCountries.defaultCountry).toBe('CI');
    expect(metaAfterCountries.supportedLocales).toContain('en');

    // --- 2, 3, 4. quote avant modification (payments.methods + commissions.rates + delivery.rules) ---
    const quotePayload = {
      documentId: 'doc_106_phys',
      quantity: 1,
      recipientName: 'Client 106',
      recipientPhone: '+22670106002',
      addressLine: 'Avenue Kwame Nkrumah, Ouagadougou',
      city: 'Ouagadougou',
      countryCode: 'BF',
      latitude: 12.3714,
      longitude: -1.5197,
    };

    const quoteBeforeRes = await app.request(
      '/v1/orders/quote',
      {
        method: 'POST',
        headers: { Authorization: `Bearer ${clientToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify(quotePayload),
      },
      env,
    );
    expect(quoteBeforeRes.status).toBe(200);
    const quoteBefore = ((await quoteBeforeRes.json()) as {
      quote: {
        pricing: {
          pricingMode: string;
          deliveryFee: number;
          commissionPercent: number;
          commissionAmount: number;
          courierPayoutAmount: number;
        };
        paymentMethods: Array<{ method: string; enabled: boolean; feePercent: number }>;
      };
    }).quote;
    expect(quoteBefore.pricing.pricingMode).toBe('distance');
    expect(quoteBefore.pricing.commissionPercent).toBe(10);
    expect(quoteBefore.pricing.commissionAmount).toBe(1000);
    expect(quoteBefore.paymentMethods.find((m) => m.method === 'card')?.enabled).toBe(true);

    // Modifier payments.methods (désactiver card, mobile_money frais 4%)
    await putSetting(adminToken, 'payments.methods', {
      BF: {
        mobile_money: { enabled: true, feePercent: 4 },
        card: { enabled: false, feePercent: 2.5 },
        wallet: { enabled: true, feePercent: 0 },
      },
    });

    // Modifier commissions.rates (priorité vendeur = 4%, catégorie droit = 8%, global = 15%)
    await putSetting(adminToken, 'commissions.rates', {
      physicalPercent: 15,
      subscriptionPercent: 20,
      deliveryPercent: 15,
      categoryOverrides: { droit: 8 },
      sellerOverrides: { usr_106_seller_a: 4 },
    });

    // Modifier delivery.rules (mode forfaitaire 2000 XOF, part livreur 75%)
    await putSetting(adminToken, 'delivery.rules', {
      pricingMode: 'flat',
      flatFeeXof: 2000,
      baseFeeXof: 500,
      perKmXof: 150,
      searchRadiusKm: 15,
      acceptTimeoutSec: 90,
      gpsIntervalSec: 15,
      courierSharePercent: 75,
    });

    const quoteAfterRes = await app.request(
      '/v1/orders/quote',
      {
        method: 'POST',
        headers: { Authorization: `Bearer ${clientToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify(quotePayload),
      },
      env,
    );
    expect(quoteAfterRes.status).toBe(200);
    const quoteAfter = ((await quoteAfterRes.json()) as { quote: typeof quoteBefore }).quote;
    expect(quoteAfter.pricing.pricingMode).toBe('flat');
    expect(quoteAfter.pricing.deliveryFee).toBe(2000);
    expect(quoteAfter.pricing.courierPayoutAmount).toBe(1500);
    expect(quoteAfter.pricing.commissionPercent).toBe(4);
    expect(quoteAfter.pricing.commissionAmount).toBe(400);
    expect(quoteAfter.paymentMethods.find((m) => m.method === 'card')?.enabled).toBe(false);
    expect(quoteAfter.paymentMethods.find((m) => m.method === 'mobile_money')?.feePercent).toBe(4);

    // Une recharge par carte bancaire désactivée est immédiatement refusée
    const cardTopupRes = await app.request(
      '/v1/wallet/topups',
      {
        method: 'POST',
        headers: { Authorization: `Bearer ${clientToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ method: 'card', amount: 2000 }),
      },
      env,
    );
    expect(cardTopupRes.status).toBe(403);
  });

  it('5-8: sales.rules, catalog.visitor_rules, wallet.rules et onboarding.rules modifient immédiatement catalogue, création doc, portefeuille et demandes de rôle', async () => {
    const adminToken = await loginSuperAdmin();
    const clientToken = await loginUser('client106@nrisa.bf', '198.51.100.112');
    const sellerToken = await loginUser('sellera106@nrisa.bf', '198.51.100.113');
    const env = createEnv();

    // --- 5. catalog.visitor_rules ---
    const visitorBefore = (await (
      await app.request('/v1/catalog/documents', { method: 'GET' }, env)
    ).json()) as {
      documents: Array<{ shortSummary: string; docType: string }>;
      visibleTotal: number;
      visitorLimited: boolean;
    };
    expect(visitorBefore.documents).toHaveLength(2);

    await putSetting(adminToken, 'catalog.visitor_rules', {
      summaryMaxChars: 45,
      maxPublicDocuments: 1,
    });

    const visitorAfter = (await (
      await app.request('/v1/catalog/documents', { method: 'GET' }, env)
    ).json()) as typeof visitorBefore;
    expect(visitorAfter.documents).toHaveLength(1);
    expect(visitorAfter.visitorLimited).toBe(true);
    expect(visitorAfter.documents[0]!.shortSummary.length).toBeLessThanOrEqual(46);

    // --- 6. sales.rules ---
    await putSetting(adminToken, 'sales.rules', {
      allowPhysical: true,
      allowDigital: false,
      requireDocumentApproval: false,
    });

    // Le catalogue masque immédiatement les documents numériques
    const catalogNoDigital = (await (
      await app.request(
        '/v1/catalog/documents',
        { method: 'GET', headers: { Authorization: `Bearer ${clientToken}` } },
        env,
      )
    ).json()) as { documents: Array<{ docType: string }> };
    expect(catalogNoDigital.documents.every((d) => d.docType === 'physical')).toBe(true);

    // La souscription numérique est immédiatement bloquée (403 DIGITAL_SALES_DISABLED)
    const blockedSub = await app.request(
      '/v1/subscriptions/subscribe',
      {
        method: 'POST',
        headers: { Authorization: `Bearer ${clientToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ planId: 'plan_106_monthly', paymentMethod: 'wallet' }),
      },
      env,
    );
    expect(blockedSub.status).toBe(403);
    expect(((await blockedSub.json()) as { error: { code: string } }).error.code).toBe(
      'DIGITAL_SALES_DISABLED',
    );

    // Un nouveau document physique est auto-approuvé (requireDocumentApproval: false)
    const createDocRes = await app.request(
      '/v1/seller/documents',
      {
        method: 'POST',
        headers: { Authorization: `Bearer ${sellerToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title: 'Manuel Physique Auto-Validé',
          shortSummary: 'Résumé suffisamment long pour validation.',
          fullDescription: 'Description détaillée du manuel physique.',
          category: 'droit',
          docType: 'physical',
          priceAmount: 3500,
          stockQuantity: 5,
          rightsCertified: true,
        }),
      },
      env,
    );
    expect(createDocRes.status).toBe(201);
    expect(
      ((await createDocRes.json()) as { document: { validationStatus: string } }).document
        .validationStatus,
    ).toBe('approved');

    // --- 7. wallet.rules ---
    // Avant : minTopupXof = 500 -> 1000 XOF accepté
    const topupOkRes = await app.request(
      '/v1/wallet/topups',
      {
        method: 'POST',
        headers: { Authorization: `Bearer ${clientToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ method: 'mobile_money', amount: 1000 }),
      },
      env,
    );
    expect(topupOkRes.status).toBe(201);

    await putSetting(adminToken, 'wallet.rules', {
      minTopupXof: 5000,
      minWithdrawalXof: 10000,
      dailyLimitXof: 250000,
      withdrawalDelayHours: 48,
      withdrawalApproval: 'auto',
    });

    // Après : 1000 XOF est immédiatement rejeté (< 5000 XOF)
    const topupTooLowRes = await app.request(
      '/v1/wallet/topups',
      {
        method: 'POST',
        headers: { Authorization: `Bearer ${clientToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ method: 'mobile_money', amount: 1000 }),
      },
      env,
    );
    expect(topupTooLowRes.status).toBe(400);

    // --- 8. onboarding.rules ---
    await putSetting(adminToken, 'onboarding.rules', {
      sellerApproval: 'auto',
      courierApproval: 'manual',
      requiredCourierDocs: ['id_card'],
      requiredSellerFields: ['displayName', 'documentTypesNote'],
    });

    // Demande vendeur sans documentTypesNote -> rejetée immédiatement
    const missingFieldReq = await app.request(
      '/v1/role-requests',
      {
        method: 'POST',
        headers: { Authorization: `Bearer ${clientToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          requestedRole: 'seller',
          payload: {
            displayName: 'Librairie 106',
            activityDescription: 'Vente de livres juridiques et manuels scolaires.',
            payoutPhone: '+22670106002',
          },
        }),
      },
      env,
    );
    expect(missingFieldReq.status).toBe(400);
    expect(((await missingFieldReq.json()) as { error: { code: string } }).error.code).toBe(
      'MISSING_REQUIRED_SELLER_FIELDS',
    );

    // Demande vendeur complète -> approuvée automatiquement (sellerApproval: 'auto')
    const validSellerReq = await app.request(
      '/v1/role-requests',
      {
        method: 'POST',
        headers: { Authorization: `Bearer ${clientToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          requestedRole: 'seller',
          payload: {
            displayName: 'Librairie 106',
            activityDescription: 'Vente de livres juridiques et manuels scolaires.',
            payoutPhone: '+22670106002',
            documentTypesNote: 'Manuels OHADA et guides fiscaux',
          },
        }),
      },
      env,
    );
    expect(validSellerReq.status).toBe(201);
    expect(
      ((await validSellerReq.json()) as { request: { status: string } }).request.status,
    ).toBe('approved');
  });

  it('9-11: subscriptions.rules, subscriptions.revenue_share et content.notifications modifient immédiatement abonnements, répartition vendeurs et CGU (+ rollback)', async () => {
    const adminToken = await loginSuperAdmin();
    const env = createEnv();

    // --- 9. subscriptions.rules ---
    await putSetting(adminToken, 'subscriptions.rules', {
      gracePeriodDays: 7,
      autoRenewDefault: false,
      reminderDaysBefore: 5,
      tempLinkTtlSeconds: 240,
      freeTrialDays: 14,
    });

    const plansRes = await app.request('/v1/subscriptions/plans', { method: 'GET' }, env);
    expect(plansRes.status).toBe(200);
    const plansBody = (await plansRes.json()) as {
      rules: { gracePeriodDays: number; autoRenewDefault: boolean; reminderDaysBefore: number };
    };
    expect(plansBody.rules.gracePeriodDays).toBe(7);
    expect(plansBody.rules.autoRenewDefault).toBe(false);
    expect(plansBody.rules.reminderDaysBefore).toBe(5);

    // --- 10. subscriptions.revenue_share ---
    // Créer un abonnement payé ce mois + 2 lectures inégales (Vendeur A : 90 pages, Vendeur B : 10 pages)
    const nowDate = new Date();
    const toSqlUtc = (d: Date) => d.toISOString().slice(0, 19).replace('T', ' ');
    const nowSql = toSqlUtc(nowDate);
    const endsSql = toSqlUtc(new Date(nowDate.getTime() + 30 * 24 * 60 * 60 * 1000));
    const periodKey = formatPeriodKey(nowDate, 'monthly');
    await db
      .prepare(
        `INSERT INTO subscriptions (id, user_id, plan_id, status, price_paid, currency, starts_at, ends_at, auto_renew)
         VALUES ('sub_106_1', 'usr_106_client', 'plan_106_monthly', 'active', 10000, 'XOF', ?, ?, 1)`,
      )
      .bind(nowSql, endsSql)
      .run();

    await db
      .prepare(
        `INSERT INTO reading_events (id, user_id, subscription_id, document_id, seller_id, pages_read, period_key, recorded_at)
         VALUES
         ('re_106_a', 'usr_106_client', 'sub_106_1', 'doc_106_phys', 'usr_106_seller_a', 90, ?, ?),
         ('re_106_b', 'usr_106_client', 'sub_106_1', 'doc_106_dig', 'usr_106_seller_b', 10, ?, ?)`,
      )
      .bind(periodKey, nowSql, periodKey, nowSql)
      .run();

    // Avant (mode: pages_read, payoutCycle: monthly) -> Vendeur A reçoit 90 % du pool net, Vendeur B 10 %
    const previewPagesRes = await app.request(
      '/v1/admin/subscriptions/revenue-share/preview',
      { method: 'GET', headers: { Authorization: `Bearer ${adminToken}` } },
      env,
    );
    expect(previewPagesRes.status).toBe(200);
    const previewPages = (await previewPagesRes.json()) as {
      preview: {
        allocationMode: string;
        payoutCycle: string;
        items: Array<{ sellerId: string; amount: number }>;
      };
    };
    expect(previewPages.preview.allocationMode).toBe('pages_read');
    expect(previewPages.preview.payoutCycle).toBe('monthly');
    const sellerAPages = previewPages.preview.items.find((s) => s.sellerId === 'usr_106_seller_a')!;
    const sellerBPages = previewPages.preview.items.find((s) => s.sellerId === 'usr_106_seller_b')!;
    expect(sellerAPages.amount).toBeGreaterThan(sellerBPages.amount * 5);

    // Après (mode: flat, payoutCycle: weekly) -> partage égal 50 / 50
    await putSetting(adminToken, 'subscriptions.revenue_share', {
      mode: 'flat',
      payoutCycle: 'weekly',
    });

    const previewFlatRes = await app.request(
      '/v1/admin/subscriptions/revenue-share/preview',
      { method: 'GET', headers: { Authorization: `Bearer ${adminToken}` } },
      env,
    );
    expect(previewFlatRes.status).toBe(200);
    const previewFlat = (await previewFlatRes.json()) as typeof previewPages;
    expect(previewFlat.preview.allocationMode).toBe('flat');
    expect(previewFlat.preview.payoutCycle).toBe('weekly');
    const sellerAFlat = previewFlat.preview.items.find((s) => s.sellerId === 'usr_106_seller_a')!;
    const sellerBFlat = previewFlat.preview.items.find((s) => s.sellerId === 'usr_106_seller_b')!;
    expect(sellerAFlat.amount).toBe(sellerBFlat.amount);

    // --- 11. content.notifications (+ rollback vérifie le retour du comportement) ---
    const putContentRes = await app.request(
      '/v1/admin/settings/content.notifications',
      {
        method: 'PUT',
        headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          value: {
            termsVersion: '2026.9',
            defaultLocale: 'en',
            termsSummary: 'CGU NRISA version 2026.9.',
          },
        }),
      },
      env,
    );
    expect(putContentRes.status).toBe(200);
    const { historyId: contentHistId } = (await putContentRes.json()) as { historyId: string };

    const metaUpdated = (await (await app.request('/v1/meta', { method: 'GET' }, env)).json()) as {
      termsVersion: string;
      defaultLocale: string;
      termsSummary?: string;
    };
    expect(metaUpdated.termsVersion).toBe('2026.9');
    expect(metaUpdated.defaultLocale).toBe('en');
    expect(metaUpdated.termsSummary).toBe('CGU NRISA version 2026.9.');

    // Rollback vers l'état précédent -> /v1/meta revient immédiatement à 2026.1 / fr
    const rbRes = await app.request(
      '/v1/admin/settings/content.notifications/rollback',
      {
        method: 'POST',
        headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ historyId: contentHistId, target: 'previous' }),
      },
      env,
    );
    expect(rbRes.status).toBe(200);

    const metaRolledBack = (await (await app.request('/v1/meta', { method: 'GET' }, env)).json()) as {
      termsVersion: string;
      defaultLocale: string;
    };
    expect(metaRolledBack.termsVersion).toBe('2026.1');
    expect(metaRolledBack.defaultLocale).toBe('fr');
  });
});
