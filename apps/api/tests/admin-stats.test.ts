import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { Miniflare } from 'miniflare';
import { resolve } from 'node:path';
import { createApp } from '../src/app';
import { hashPassword } from '../src/lib/crypto';
import { computeTotpCode, encryptTotpSecret, generateTotpSecret } from '../src/lib/totp';
import type { EnvBindings } from '../src/types/env';
import { applyAllMigrations } from './helpers/d1';

describe('Admin Statistiques & Export — Ventes, Abonnés, Livraisons, Revenus (Étape 9.5)', () => {
  let mf: Miniflare;
  let db: D1Database;
  let kv: KVNamespace;
  let r2: R2Bucket;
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
        body: JSON.stringify({ identifier: email, password: 'NrisaStats95#2026!' }),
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
      d1Databases: { DB: 'test-admin-stats-95-db' },
      kvNamespaces: ['SETTINGS_KV'],
      r2Buckets: ['DOCS_BUCKET'],
    });
    db = (await mf.getD1Database('DB')) as unknown as D1Database;
    kv = (await mf.getKVNamespace('SETTINGS_KV')) as unknown as KVNamespace;
    r2 = (await mf.getR2Bucket('DOCS_BUCKET')) as unknown as R2Bucket;
    await applyAllMigrations(db, resolve(__dirname, '../migrations'));

    const pwHash = await hashPassword('NrisaStats95#2026!');

    await db
      .prepare(
        `INSERT INTO users (id, phone, email, password_hash, full_name, roles_json, country_code, preferred_locale, status, phone_verified_at, terms_accepted_at, terms_version)
         VALUES
         ('u_s_buyer', '+22670550001', 'sb1@nrisa.bf', ?, 'Client Stats', '["client"]', 'BF', 'fr', 'active', datetime('now'), datetime('now'), '2026.1'),
         ('u_s_seller', '+22670550002', 'ss1@nrisa.bf', ?, 'Vendeur Stats', '["client","seller"]', 'BF', 'fr', 'active', datetime('now'), datetime('now'), '2026.1'),
         ('u_s_courier', '+22670550003', 'sc1@nrisa.bf', ?, 'Livreur Stats', '["client","courier"]', 'BF', 'fr', 'active', datetime('now'), datetime('now'), '2026.1')`,
      )
      .bind(pwHash, pwHash, pwHash)
      .run();

    await db
      .prepare(
        `INSERT INTO courier_profiles (user_id, is_online, current_lat, current_lng, vehicle_type, online_since)
         VALUES ('u_s_courier', 1, 12.37, -1.52, 'moto', datetime('now'))`,
      )
      .run();

    for (const [id, email, phone, internalRole] of [
      ['adm_s_super', 'super95@nrisa.bf', '+22670950001', 'super_admin'],
      ['adm_s_mod', 'mod95@nrisa.bf', '+22670950002', 'moderator'],
      ['adm_s_fin', 'fin95@nrisa.bf', '+22670950003', 'finance'],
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

    // Documents + commandes + livraisons
    await db
      .prepare(
        `INSERT INTO documents (id, seller_id, title, short_summary, full_description, category, doc_type, price_amount, currency, country_code, stock_quantity, validation_status)
         VALUES
         ('doc_s_phys', 'u_s_seller', 'Code du Travail BF', 'Résumé', 'Desc', 'droit', 'physical', 6000, 'XOF', 'BF', 10, 'approved'),
         ('doc_s_dig', 'u_s_seller', 'Manuel Fiscal Numérique', 'Résumé', 'Desc', 'finance', 'digital', 0, 'XOF', 'BF', 0, 'approved')`,
      )
      .run();

    await db
      .prepare(
        `INSERT INTO orders (id, buyer_id, seller_id, document_id, quantity, unit_price, subtotal_amount, delivery_fee, commission_amount, total_amount, currency, payment_method, delivery_address, handoff_code_hash, status, paid_at)
         VALUES
         ('ord_s_1', 'u_s_buyer', 'u_s_seller', 'doc_s_phys', 2, 6000, 12000, 1000, 1200, 13000, 'XOF', 'wallet', 'Ouaga', 'hs1', 'delivered', datetime('now')),
         ('ord_s_2', 'u_s_buyer', 'u_s_seller', 'doc_s_phys', 1, 6000, 6000, 1000, 600, 7000, 'XOF', 'mobile_money', 'Bobo', 'hs2', 'cancelled', datetime('now'))`,
      )
      .run();

    await db
      .prepare(
        `INSERT INTO deliveries (id, order_id, courier_id, status, delivery_fee, courier_payout, platform_delivery_commission, currency, accepted_at, delivered_at)
         VALUES
         ('del_s_1', 'ord_s_1', 'u_s_courier', 'delivered', 1000, 850, 150, 'XOF', datetime('now', '-30 minutes'), datetime('now')),
         ('del_s_2', 'ord_s_2', NULL, 'cancelled', 1000, 0, 0, 'XOF', NULL, NULL)`,
      )
      .run();

    // Formules + Abonnements + Lectures + Cycle de répartition
    await db
      .prepare(
        `INSERT INTO plans (id, code, name, billing_period, duration_days, price_amount, currency, country_code, is_active)
         VALUES ('plan_s_1', 'NRISA_S1', 'Mensuel Pro', 'monthly', 30, 3000, 'XOF', 'BF', 1)`,
      )
      .run();

    await db
      .prepare(
        `INSERT INTO subscriptions (id, user_id, plan_id, status, auto_renew, starts_at, ends_at)
         VALUES
         ('sub_s_1', 'u_s_buyer', 'plan_s_1', 'active', 1, datetime('now', '-3 days'), datetime('now', '+27 days')),
         ('sub_s_2', 'u_s_seller', 'plan_s_1', 'grace_period', 0, datetime('now', '-31 days'), datetime('now', '-1 days'))`,
      )
      .run();

    await db
      .prepare(
        `INSERT INTO reading_events (id, subscription_id, user_id, document_id, seller_id, pages_read, period_key, is_self_read)
         VALUES ('re_s_1', 'sub_s_1', 'u_s_buyer', 'doc_s_dig', 'u_s_seller', 25, '2026-12', 0)`,
      )
      .run();

    await db
      .prepare(
        `INSERT INTO subscription_payout_cycles (id, period_key, payout_cycle, allocation_mode, currency, gross_pool_amount, commission_percent, commission_amount, distributable_amount, distributed_amount, unallocated_remainder, total_reads, total_pages_read, eligible_sellers_count, status, executed_by, period_start_at, period_end_at)
         VALUES ('cyc_s_1', '2026-12', 'monthly', 'pages_read', 'XOF', 15000, 20, 3000, 12000, 12000, 0, 1, 25, 1, 'completed', 'adm_s_fin', '2026-12-01 00:00:00', '2026-12-31 23:59:59')`,
      )
      .run();
  });

  afterAll(async () => {
    await mf.dispose();
  });

  beforeEach(async () => {
    app = createApp();
    await db.exec(
      "DELETE FROM admin_sessions; DELETE FROM admin_mfa_challenges; DELETE FROM admin_audit_logs; DELETE FROM rate_limit_buckets; UPDATE users SET totp_last_step = NULL WHERE admin_internal_role IS NOT NULL;",
    );
  });

  it('applique RBAC (modérateur 403, finance & super_admin 200) et calcule les KPI ventes, abonnés, livraisons et revenus', async () => {
    const modTok = await loginAdmin('mod95@nrisa.bf', adminSecrets.moderator!, '196.28.95.1');
    const finTok = await loginAdmin('fin95@nrisa.bf', adminSecrets.finance!, '196.28.95.2');

    expect(
      (
        await app.request(
          '/v1/admin/stats/overview?days=30',
          { method: 'GET', headers: { Authorization: `Bearer ${modTok}` } },
          createEnv(),
        )
      ).status,
    ).toBe(403);

    const res = await app.request(
      '/v1/admin/stats/overview?days=30&countryCode=BF',
      { method: 'GET', headers: { Authorization: `Bearer ${finTok}` } },
      createEnv(),
    );
    expect(res.status).toBe(200);
    const stats = (await res.json()) as {
      sales: {
        paidOrdersCount: number;
        cancelledOrdersCount: number;
        unitsSold: number;
        grossSalesAmount: number;
        topDocuments: Array<{ title: string }>;
      };
      subscriptions: {
        activeCount: number;
        gracePeriodCount: number;
        autoRenewRatePercent: number;
        pagesReadInPeriod: number;
      };
      deliveries: {
        totalCount: number;
        deliveredCount: number;
        completionRatePercent: number;
        averageDeliveryMinutes: number;
        activeCouriersOnlineCount: number;
      };
      revenue: {
        physicalCommissions: number;
        deliveryCommissions: number;
        subscriptionCommissions: number;
        totalPlatformRevenue: number;
        totalGrossMerchandiseVolume: number;
      };
      dailySeries: Array<{ date: string; salesAmount: number }>;
    };

    // Ventes : 1 payée (13 000 XOF, 2 ex.), 1 annulée
    expect(stats.sales.paidOrdersCount).toBe(1);
    expect(stats.sales.cancelledOrdersCount).toBe(1);
    expect(stats.sales.unitsSold).toBe(2);
    expect(stats.sales.grossSalesAmount).toBe(13000);
    expect(stats.sales.topDocuments[0]!.title).toBe('Code du Travail BF');

    // Abonnés : 1 actif (auto_renew=1) + 1 en grâce (auto_renew=0) -> taux 50 %, 25 pages lues
    expect(stats.subscriptions.activeCount).toBe(1);
    expect(stats.subscriptions.gracePeriodCount).toBe(1);
    expect(stats.subscriptions.autoRenewRatePercent).toBe(50);
    expect(stats.subscriptions.pagesReadInPeriod).toBe(25);

    // Livraisons : 1 livrée / 2 totales (50 %), ~30 min, 1 livreur en ligne
    expect(stats.deliveries.totalCount).toBe(2);
    expect(stats.deliveries.deliveredCount).toBe(1);
    expect(stats.deliveries.completionRatePercent).toBe(50);
    expect(stats.deliveries.averageDeliveryMinutes).toBeGreaterThanOrEqual(29);
    expect(stats.deliveries.activeCouriersOnlineCount).toBe(1);

    // Revenus : 1200 (physique) + 150 (livraison) + 3000 (abonnement) = 4350 XOF ; GMV = 13000 + 15000 = 28000
    expect(stats.revenue.physicalCommissions).toBe(1200);
    expect(stats.revenue.deliveryCommissions).toBe(150);
    expect(stats.revenue.subscriptionCommissions).toBe(3000);
    expect(stats.revenue.totalPlatformRevenue).toBe(4350);
    expect(stats.revenue.totalGrossMerchandiseVolume).toBe(28000);
    expect(stats.dailySeries.length).toBeGreaterThanOrEqual(1);
  });

  it('exporte les statistiques en CSV et en JSON avec journalisation audit', async () => {
    const superTok = await loginAdmin('super95@nrisa.bf', adminSecrets.super_admin!, '196.28.95.10');

    const csvRes = await app.request(
      '/v1/admin/stats/export?format=csv&days=30',
      { method: 'GET', headers: { Authorization: `Bearer ${superTok}` } },
      createEnv(),
    );
    expect(csvRes.status).toBe(200);
    expect(csvRes.headers.get('content-type')).toContain('text/csv');
    const csvText = await csvRes.text();
    expect(csvText).toContain('section,indicateur,valeur,unite');
    expect(csvText).toContain('"revenus_nets_plateforme","4350","XOF"');
    expect(csvText).toContain('date,commandes,ventes,courses_livrees,nouveaux_abonnes,commissions');

    const jsonRes = await app.request(
      '/v1/admin/stats/export?format=json&days=30',
      { method: 'GET', headers: { Authorization: `Bearer ${superTok}` } },
      createEnv(),
    );
    expect(jsonRes.status).toBe(200);
    expect(jsonRes.headers.get('content-type')).toContain('application/json');
    const parsed = (await jsonRes.json()) as { revenue: { totalPlatformRevenue: number } };
    expect(parsed.revenue.totalPlatformRevenue).toBe(4350);

    const auditCount = await db
      .prepare("SELECT COUNT(*) AS cnt FROM admin_audit_logs WHERE action = 'ADMIN_STATS_EXPORTED'")
      .first<{ cnt: number }>();
    expect(auditCount?.cnt).toBe(2);
  });
});
