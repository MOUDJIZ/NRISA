import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { Miniflare } from 'miniflare';
import { resolve } from 'node:path';
import { createApp } from '../src/app';
import { hashPassword } from '../src/lib/crypto';
import type { EnvBindings } from '../src/types/env';
import { applyAllMigrations, applySqlFile } from './helpers/d1';

describe('Tableau de bord vendeur — Ventes, gains et commandes en cours (Étape 4.4)', () => {
  let mf: Miniflare;
  let db: D1Database;
  let kv: KVNamespace;
  let r2: R2Bucket;
  let app: ReturnType<typeof createApp>;
  let currentSuffix = '';

  const jwtSecret = 'test-nrisa-jwt-access-secret-minimum-32-chars';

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
      ADMIN_TOTP_SECRET: 'test-nrisa-totp-secret-minimum-32-chars',
      OTP_PEPPER: 'test-nrisa-otp-pepper-32-chars',
    };
  }

  async function loginAs(identifier: string, ip: string): Promise<string> {
    const res = await app.request(
      '/v1/auth/login',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': ip },
        body: JSON.stringify({ identifier, password: 'NrisaDash#2026!' }),
      },
      createEnv(),
    );
    expect(res.status).toBe(200);
    return ((await res.json()) as { accessToken: string }).accessToken;
  }

  beforeAll(async () => {
    mf = new Miniflare({
      modules: true,
      script: 'export default { fetch() { return new Response("ok"); } }',
      d1Databases: { DB: 'test-seller-dash-db' },
      kvNamespaces: ['SETTINGS_KV'],
      r2Buckets: ['DOCS_BUCKET'],
    });
    db = await mf.getD1Database('DB');
    kv = (await mf.getKVNamespace('SETTINGS_KV')) as unknown as KVNamespace;
    r2 = (await mf.getR2Bucket('DOCS_BUCKET')) as unknown as R2Bucket;
    await applyAllMigrations(db, resolve(__dirname, '../migrations'));
    await applySqlFile(db, resolve(__dirname, '../seeds/0001_dev_seed.sql'));
    app = createApp();
  });

  afterAll(async () => {
    await mf.dispose();
  });

  beforeEach(async () => {
    await db.exec(
      'DELETE FROM reading_events; DELETE FROM subscriptions; DELETE FROM deliveries; DELETE FROM orders; DELETE FROM document_files; DELETE FROM documents; DELETE FROM security_logs; DELETE FROM refresh_tokens; DELETE FROM rate_limit_buckets;',
    );
    // ledger_entries est append-only (trigger prevent_ledger_delete), donc on utilise un wallet unique par test
    const suffix = crypto.randomUUID().slice(0, 8);
    const pwHash = await hashPassword('NrisaDash#2026!');

    const buyerId = `u_buyer_${suffix}`;
    const seller1Id = `u_s1_${suffix}`;
    const seller2Id = `u_s2_${suffix}`;
    const w1Id = `w_s1_${suffix}`;
    const w2Id = `w_s2_${suffix}`;

    await db
      .prepare(
        `INSERT INTO users (id, phone, email, password_hash, full_name, roles_json, country_code, phone_verified_at, terms_accepted_at, terms_version, status)
         VALUES
           (?, ?, ?, ?, 'Client Acheteur', '["client"]', 'BF', datetime('now'), datetime('now'), '2026.1', 'active'),
           (?, ?, ?, ?, 'Librairie Faso', '["client","seller"]', 'BF', datetime('now'), datetime('now'), '2026.1', 'active'),
           (?, ?, ?, ?, 'Autre Vendeur', '["client","seller"]', 'BF', datetime('now'), datetime('now'), '2026.1', 'active')`,
      )
      .bind(
        buyerId,
        `+226701${suffix.slice(0, 5).replace(/[^0-9]/g, '1').padEnd(5, '1')}`,
        `buyer-${suffix}@nrisa.bf`,
        pwHash,
        seller1Id,
        `+226702${suffix.slice(0, 5).replace(/[^0-9]/g, '2').padEnd(5, '2')}`,
        `s1-${suffix}@nrisa.bf`,
        pwHash,
        seller2Id,
        `+226703${suffix.slice(0, 5).replace(/[^0-9]/g, '3').padEnd(5, '3')}`,
        `s2-${suffix}@nrisa.bf`,
        pwHash,
      )
      .run();

    await db
      .prepare(
        `INSERT INTO wallets (id, user_id, currency, status)
         VALUES (?, ?, 'XOF', 'active'), (?, ?, 'XOF', 'active')`,
      )
      .bind(w1Id, seller1Id, w2Id, seller2Id)
      .run();

    currentSuffix = suffix;

    // Documents pour seller1 (1 physique stock faible, 1 numérique) et 1 pour seller2
    await db
      .prepare(
        `INSERT INTO documents (id, seller_id, title, short_summary, full_description, category, category_id, doc_type, price_amount, currency, country_code, stock_quantity, validation_status, rights_certified)
         VALUES
           (?, ?, 'Code OHADA Papier', 'Résumé physique.', 'Description complète physique.', 'droit-fiscalite', 'cat_droit', 'physical', 5000, 'XOF', 'BF', 2, 'approved', 1),
           (?, ?, 'Cours Cloud PDF', 'Résumé numérique.', 'Description complète numérique.', 'informatique-tech', 'cat_tech', 'digital', 3000, 'XOF', 'BF', 0, 'pending', 1),
           (?, ?, 'Doc Autre Vendeur', 'Résumé vendeur 2.', 'Description complète vendeur 2.', 'academique', 'cat_academique', 'physical', 9000, 'XOF', 'BF', 10, 'approved', 1)`,
      )
      .bind(`d1_${suffix}`, seller1Id, `d2_${suffix}`, seller1Id, `d3_${suffix}`, seller2Id)
      .run();

    // Commandes : 1 livrée + 1 en cours pour seller1, 1 livrée pour seller2
    await db
      .prepare(
        `INSERT INTO orders (id, buyer_id, seller_id, document_id, quantity, unit_price, delivery_fee, commission_amount, total_amount, currency, delivery_address, handoff_code_hash, status)
         VALUES
           (?, ?, ?, ?, 2, 5000, 1000, 1000, 11000, 'XOF', 'Ouaga 2000', 'hash1', 'delivered'),
           (?, ?, ?, ?, 1, 5000, 1000, 500, 6000, 'XOF', 'Koulouba', 'hash2', 'in_transit'),
           (?, ?, ?, ?, 1, 9000, 1000, 900, 10000, 'XOF', 'Bobo', 'hash3', 'delivered')`,
      )
      .bind(
        `o1_${suffix}`,
        buyerId,
        seller1Id,
        `d1_${suffix}`,
        `o2_${suffix}`,
        buyerId,
        seller1Id,
        `d1_${suffix}`,
        `o3_${suffix}`,
        buyerId,
        seller2Id,
        `d3_${suffix}`,
      )
      .run();

    await db
      .prepare(
        `INSERT INTO deliveries (id, order_id, status, delivery_fee, courier_payout, currency)
         VALUES (?, ?, 'en_route', 1000, 900, 'XOF')`,
      )
      .bind(`del_${suffix}`, `o2_${suffix}`)
      .run();

    // Abonnement + lectures numériques pour seller1
    const planRow = await db.prepare('SELECT id FROM plans LIMIT 1').first<{ id: string }>();
    await db
      .prepare(
        `INSERT INTO subscriptions (id, user_id, plan_id, status, starts_at, ends_at)
         VALUES (?, ?, ?, 'active', datetime('now', '-5 days'), datetime('now', '+25 days'))`,
      )
      .bind(`sub_${suffix}`, buyerId, planRow!.id)
      .run();

    await db
      .prepare(
        `INSERT INTO reading_events (id, subscription_id, user_id, document_id, seller_id, pages_read, period_key)
         VALUES (?, ?, ?, ?, ?, 42, '2026-12')`,
      )
      .bind(`re_${suffix}`, `sub_${suffix}`, buyerId, `d2_${suffix}`, seller1Id)
      .run();

    // Ledger append-only pour seller1 (+9000 earning, -2000 withdrawal -> solde 7000) et seller2 (+8100)
    await db
      .prepare(
        `INSERT INTO ledger_entries (id, wallet_id, entry_type, direction, amount, currency, reference_type, reference_id, idempotency_key)
         VALUES
           (?, ?, 'earning', 'credit', 9000, 'XOF', 'order', ?, ?),
           (?, ?, 'withdrawal', 'debit', 2000, 'XOF', 'withdrawal', ?, ?),
           (?, ?, 'earning', 'credit', 8100, 'XOF', 'order', ?, ?)`,
      )
      .bind(
        `le1_${suffix}`,
        w1Id,
        `o1_${suffix}`,
        `idk_e1_${suffix}`,
        `le2_${suffix}`,
        w1Id,
        `wd1_${suffix}`,
        `idk_w1_${suffix}`,
        `le3_${suffix}`,
        w2Id,
        `o3_${suffix}`,
        `idk_e2_${suffix}`,
      )
      .run();
  });

  it('calcule exactement ventes, gains, solde ledger, lectures et commandes en cours avec isolation stricte entre vendeurs', async () => {
    const suffix = currentSuffix;

    // Visiteur -> 401
    expect(
      (await app.request('/v1/seller/dashboard', { method: 'GET' }, createEnv())).status,
    ).toBe(401);

    // Client sans rôle seller -> 403
    const buyerTok = await loginAs(`buyer-${suffix}@nrisa.bf`, '196.28.95.1');
    expect(
      (
        await app.request(
          '/v1/seller/dashboard',
          { method: 'GET', headers: { Authorization: `Bearer ${buyerTok}` } },
          createEnv(),
        )
      ).status,
    ).toBe(403);

    // Vendeur 1 -> chiffres exacts sans fuite des données de seller2
    const seller1Tok = await loginAs(`s1-${suffix}@nrisa.bf`, '196.28.95.2');
    const dashRes = await app.request(
      '/v1/seller/dashboard?period=30d',
      { method: 'GET', headers: { Authorization: `Bearer ${seller1Tok}` } },
      createEnv(),
    );
    expect(dashRes.status).toBe(200);
    const dash = (await dashRes.json()) as {
      period: string;
      currency: string;
      earnings: {
        walletBalance: number;
        totalEarnings: number;
        periodEarnings: number;
        pendingEarnings: number;
        withdrawnTotal: number;
        canRequestWithdrawal: boolean;
      };
      sales: {
        completedSalesCount: number;
        activeOrdersCount: number;
        grossSalesAmount: number;
        commissionsTotal: number;
        digitalReadsCount: number;
        digitalPagesRead: number;
      };
      documents: {
        total: number;
        approved: number;
        pending: number;
        lowStockCount: number;
      };
      activeOrders: Array<{
        id: string;
        documentTitle: string;
        netSellerAmount: number;
        status: string;
        deliveryStatus: string | null;
      }>;
      recentEarnings: Array<{ entryType: string; amount: number }>;
    };

    expect(dash.period).toBe('30d');
    expect(dash.currency).toBe('XOF');
    expect(dash.earnings).toMatchObject({
      walletBalance: 7000,
      totalEarnings: 9000,
      periodEarnings: 9000,
      pendingEarnings: 4500,
      withdrawnTotal: 2000,
      canRequestWithdrawal: true,
    });
    expect(dash.sales).toMatchObject({
      completedSalesCount: 1,
      activeOrdersCount: 1,
      grossSalesAmount: 10000,
      commissionsTotal: 1000,
      digitalReadsCount: 1,
      digitalPagesRead: 42,
    });
    expect(dash.documents).toMatchObject({
      total: 2,
      approved: 1,
      pending: 1,
      lowStockCount: 1,
    });
    expect(dash.activeOrders).toHaveLength(1);
    expect(dash.activeOrders[0]).toMatchObject({
      id: `o2_${suffix}`,
      documentTitle: 'Code OHADA Papier',
      netSellerAmount: 4500,
      status: 'in_transit',
      deliveryStatus: 'en_route',
    });
    expect(dash.recentEarnings.length).toBe(2);

    // Liste paginée des commandes par scope (active, completed, all)
    const activeOrdersRes = await app.request(
      '/v1/seller/dashboard/orders?scope=active',
      { method: 'GET', headers: { Authorization: `Bearer ${seller1Tok}` } },
      createEnv(),
    );
    expect(activeOrdersRes.status).toBe(200);
    expect(((await activeOrdersRes.json()) as { total: number }).total).toBe(1);

    const allOrdersRes = await app.request(
      '/v1/seller/dashboard/orders?scope=all',
      { method: 'GET', headers: { Authorization: `Bearer ${seller1Tok}` } },
      createEnv(),
    );
    expect(allOrdersRes.status).toBe(200);
    expect(((await allOrdersRes.json()) as { total: number }).total).toBe(2);

    // Validation des paramètres invalides -> 400
    expect(
      (
        await app.request(
          '/v1/seller/dashboard?period=1y',
          { method: 'GET', headers: { Authorization: `Bearer ${seller1Tok}` } },
          createEnv(),
        )
      ).status,
    ).toBe(400);
    expect(
      (
        await app.request(
          '/v1/seller/dashboard/orders?scope=invalid',
          { method: 'GET', headers: { Authorization: `Bearer ${seller1Tok}` } },
          createEnv(),
        )
      ).status,
    ).toBe(400);
  });
});
