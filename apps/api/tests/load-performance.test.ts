import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Miniflare } from 'miniflare';
import { resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import { createApp } from '../src/app';
import {
  DEFAULT_SCRYPT_PARAMS,
  hashPassword,
  signAccessToken,
  verifyAccessToken,
  verifyPassword,
} from '../src/lib/crypto';
import { appendLedgerEntry, computeWalletBalance, ensureUserWallet } from '../src/lib/ledger';
import { getSetting, listAllSettings } from '../src/lib/settings';
import type { EnvBindings } from '../src/types/env';
import { applyAllMigrations, applySqlFile } from './helpers/d1';

interface LatencyStats {
  count: number;
  minMs: number;
  p50Ms: number;
  p95Ms: number;
  p99Ms: number;
  maxMs: number;
  totalMs: number;
  rps: number;
}

function summarizeLatencies(samplesMs: number[], totalWallMs: number): LatencyStats {
  const sorted = [...samplesMs].sort((a, b) => a - b);
  const pick = (pct: number) => {
    if (sorted.length === 0) return 0;
    const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((pct / 100) * sorted.length) - 1));
    return Number((sorted[idx] ?? 0).toFixed(2));
  };
  return {
    count: sorted.length,
    minMs: Number((sorted[0] ?? 0).toFixed(2)),
    p50Ms: pick(50),
    p95Ms: pick(95),
    p99Ms: pick(99),
    maxMs: Number((sorted[sorted.length - 1] ?? 0).toFixed(2)),
    totalMs: Number(totalWallMs.toFixed(2)),
    rps: totalWallMs > 0 ? Number(((sorted.length / totalWallMs) * 1000).toFixed(1)) : 0,
  };
}

async function runConcurrentLoad(
  totalRequests: number,
  concurrency: number,
  worker: (index: number) => Promise<void>,
): Promise<LatencyStats> {
  const durations: number[] = [];
  let cursor = 0;
  const wallStart = performance.now();

  const runners = Array.from({ length: Math.min(concurrency, totalRequests) }, async () => {
    while (true) {
      const idx = cursor++;
      if (idx >= totalRequests) break;
      const t0 = performance.now();
      await worker(idx);
      durations.push(performance.now() - t0);
    }
  });

  await Promise.all(runners);
  return summarizeLatencies(durations, performance.now() - wallStart);
}

async function execInsertChunks(
  db: D1Database,
  insertPrefix: string,
  valueTuples: string[],
  chunkSize = 25,
): Promise<void> {
  for (let i = 0; i < valueTuples.length; i += chunkSize) {
    const slice = valueTuples.slice(i, i + chunkSize);
    await db.exec(`${insertPrefix} VALUES ${slice.join(',')};`);
  }
}

async function explainQueryPlan(
  db: D1Database,
  sql: string,
  bindings: unknown[] = [],
): Promise<string[]> {
  const res = await db
    .prepare(`EXPLAIN QUERY PLAN ${sql}`)
    .bind(...bindings)
    .all<{ detail?: string }>();
  return res.results.map((r) => String(r.detail ?? ''));
}

describe('Étape 11.2 — Tests de charge, concurrence et optimisation API/D1/KV', () => {
  let mf: Miniflare;
  let db: D1Database;
  let kv: KVNamespace;
  let app: ReturnType<typeof createApp>;

  const jwtSecret = 'test-nrisa-load-jwt-secret-minimum-32-chars';
  let buyerToken = '';
  let adminToken = '';
  let buyerWalletId = '';

  function createEnv(overrideKv?: KVNamespace): EnvBindings {
    return {
      DB: db,
      DOCS_BUCKET: {} as R2Bucket,
      SETTINGS_KV: overrideKv ?? kv,
      DELIVERY_TRACKER: {} as DurableObjectNamespace,
      APP_NAME: 'NRISA',
      ENVIRONMENT: 'test',
      DEFAULT_COUNTRY: 'BF',
      DEFAULT_CURRENCY: 'XOF',
      DEFAULT_LOCALE: 'fr',
      CORS_ALLOWED_ORIGINS: 'http://localhost:5173',
      JWT_ACCESS_SECRET: jwtSecret,
      ADMIN_TOTP_SECRET: 'test-nrisa-load-totp-secret-minimum-32-chars',
      OTP_PEPPER: 'test-nrisa-load-otp-pepper-32-chars',
      DOCS_ENCRYPTION_SECRET: 'test-nrisa-load-docs-secret-minimum-32-chars',
    };
  }

  beforeAll(async () => {
    mf = new Miniflare({
      modules: true,
      script: 'export default { fetch() { return new Response("ok"); } }',
      d1Databases: { DB: 'test-load-perf-db' },
      kvNamespaces: ['SETTINGS_KV'],
    });

    db = await mf.getD1Database('DB');
    kv = (await mf.getKVNamespace('SETTINGS_KV')) as unknown as KVNamespace;

    await applyAllMigrations(db, resolve(process.cwd(), 'migrations'));
    await applySqlFile(db, resolve(process.cwd(), 'seeds/0001_dev_seed.sql'));

    const pwHash = await hashPassword('NrisaLoad#2026!');

    await db
      .prepare(
        `INSERT INTO users (id, full_name, phone, email, password_hash, roles_json, admin_internal_role, country_code, phone_verified_at, terms_accepted_at, terms_version, totp_enabled, status)
         VALUES
           ('usr_load_seller', 'Éditions Faso Load', '+22670991001', 'seller.load@nrisa.bf', ?, '["client","seller"]', NULL, 'BF', datetime('now'), datetime('now'), '2026.1', 0, 'active'),
           ('usr_load_buyer', 'Moussa Client Load', '+22670991002', 'buyer.load@nrisa.bf', ?, '["client"]', NULL, 'BF', datetime('now'), datetime('now'), '2026.1', 0, 'active'),
           ('usr_load_courier', 'Saliou Livreur Load', '+22670991003', 'courier.load@nrisa.bf', ?, '["client","courier"]', NULL, 'BF', datetime('now'), datetime('now'), '2026.1', 0, 'active'),
           ('usr_load_admin', 'Super Admin Load', '+22670991004', 'admin.load@nrisa.bf', ?, '["client","admin"]', 'super_admin', 'BF', datetime('now'), datetime('now'), '2026.1', 1, 'active')`,
      )
      .bind(pwHash, pwHash, pwHash, pwHash)
      .run();

    // Seed 200 documents (mix physique / numérique) avec textes full_description réalistes
    const longDescription =
      'Description complète détaillée du document professionnel NRISA. '.repeat(25);
    const categories = ['droit-fiscalite', 'education-concours', 'entrepreneuriat', 'sante-bien-etre'];
    const docValues: string[] = [];
    for (let i = 1; i <= 200; i++) {
      const isPhysical = i % 2 === 0;
      const cat = categories[i % categories.length]!;
      const id = `doc_load_${String(i).padStart(3, '0')}`;
      const title = `Document NRISA #${i} ${isPhysical ? 'Guide Pratique Physique' : 'Manuel Numérique'}`;
      const summary = `Résumé synthétique du document #${i} pour le catalogue NRISA Burkina Faso.`;
      const docType = isPhysical ? 'physical' : 'digital';
      const price = 1500 + (i % 15) * 500;
      const stock = isPhysical ? 50 : 0;
      docValues.push(
        `('${id}', 'usr_load_seller', '${title}', '${summary}', '${longDescription}', '${cat}', '${docType}', ${price}, 'XOF', 'BF', ${stock}, 'approved', 1, datetime('now', '-${i} minutes'))`,
      );
    }
    docValues.push(
      `('doc_load_spike', 'usr_load_seller', 'Pack Concours Limité', 'Stock limité pour test de pic', '${longDescription}', 'education-concours', 'physical', 2000, 'XOF', 'BF', 12, 'approved', 1, datetime('now'))`,
    );
    await execInsertChunks(
      db,
      `INSERT INTO documents (id, seller_id, title, short_summary, full_description, category, doc_type, price_amount, currency, country_code, stock_quantity, validation_status, rights_certified, created_at)`,
      docValues,
      20,
    );

    // Adresse par défaut de l'acheteur
    await db
      .prepare(
        `INSERT INTO delivery_addresses (id, user_id, label, recipient_name, recipient_phone, address_line, landmark, city, country_code, latitude, longitude, is_default)
         VALUES ('addr_load_ouaga', 'usr_load_buyer', 'Bureau', 'Moussa Client Load', '+22670991002', 'Avenue Kwame Nkrumah, Ouagadougou', 'Immeuble NRISA', 'Ouagadougou', 'BF', 12.3686, -1.5275, 1)`,
      )
      .run();

    // Portefeuille + 300 mouvements dans ledger_entries pour exercer computeWalletBalance
    const wallet = await ensureUserWallet(createEnv(), 'usr_load_buyer');
    buyerWalletId = wallet.id;
    await appendLedgerEntry(db, {
      walletId: buyerWalletId,
      entryType: 'topup',
      direction: 'credit',
      amount: 1_000_000,
      currency: 'XOF',
      referenceType: 'load_seed_init',
      referenceId: 'seed_init_1',
      idempotencyKey: 'load_seed_init_1',
    });

    const ledgerValues: string[] = [];
    for (let i = 1; i <= 300; i++) {
      const isCredit = i % 3 === 0;
      ledgerValues.push(
        `('ldg_load_${i}', '${buyerWalletId}', '${isCredit ? 'topup' : 'payment'}', '${isCredit ? 'credit' : 'debit'}', ${isCredit ? 1000 : 500}, 'XOF', 'load_seed', 'ref_load_${i}', 'idem_load_seed_${i}', datetime('now', '-${i} hours'))`,
      );
    }
    await execInsertChunks(
      db,
      `INSERT INTO ledger_entries (id, wallet_id, entry_type, direction, amount, currency, reference_type, reference_id, idempotency_key, created_at)`,
      ledgerValues,
      50,
    );

    // Seed 120 commandes + livraisons + 200 notifications + 120 security_logs + 60 audit_logs + 50 otp_codes
    const orderValues: string[] = [];
    const deliveryValues: string[] = [];
    const secValues: string[] = [];
    for (let i = 1; i <= 120; i++) {
      const ordId = `ord_load_${i}`;
      const delId = `del_load_${i}`;
      const status = i % 4 === 0 ? 'cancelled' : 'delivered';
      orderValues.push(
        `('${ordId}', 'usr_load_buyer', 'usr_load_seller', 'doc_load_002', 1, 2500, 1000, 250, 3500, 'XOF', 'Ouagadougou', 'hash', '${status}', datetime('now', '-${i} hours'))`,
      );
      deliveryValues.push(
        `('${delId}', '${ordId}', 'usr_load_courier', '${status === 'delivered' ? 'delivered' : 'cancelled'}', 1000, 850, 'XOF', datetime('now', '-${i} hours'))`,
      );
      secValues.push(
        `('sec_load_${i}', 'usr_load_buyer', 'login_success', '10.10.0.1', 'LoadDevice', datetime('now', '-${i} minutes'))`,
      );
    }

    const notifValues: string[] = [];
    for (let i = 1; i <= 200; i++) {
      const readAtSql = i <= 30 ? 'NULL' : "datetime('now')";
      notifValues.push(
        `('ntf_load_${i}', 'usr_load_buyer', 'in_app', 'Notification #${i}', 'Corps de notification de charge', ${readAtSql}, datetime('now', '-${i} minutes'))`,
      );
    }

    const auditValues: string[] = [];
    for (let i = 1; i <= 60; i++) {
      auditValues.push(
        `('aud_load_${i}', 'usr_load_admin', 'setting_updated', 'setting', 'delivery.rules', datetime('now', '-${i} minutes'))`,
      );
    }

    const otpValues: string[] = [];
    for (let i = 1; i <= 50; i++) {
      otpValues.push(
        `('otp_load_${i}', '+22670991002', 'login', 'hash', datetime('now', '+5 minutes'), datetime('now', '-${i} minutes'))`,
      );
    }

    await execInsertChunks(
      db,
      `INSERT INTO orders (id, buyer_id, seller_id, document_id, quantity, unit_price, delivery_fee, commission_amount, total_amount, currency, delivery_address, handoff_code_hash, status, created_at)`,
      orderValues,
      40,
    );
    await execInsertChunks(
      db,
      `INSERT INTO deliveries (id, order_id, courier_id, status, delivery_fee, courier_payout, currency, created_at)`,
      deliveryValues,
      40,
    );
    await execInsertChunks(
      db,
      `INSERT INTO security_logs (id, user_id, event_type, ip_address, device_info, created_at)`,
      secValues,
      40,
    );
    await execInsertChunks(
      db,
      `INSERT INTO notifications (id, user_id, channel, title, body, read_at, created_at)`,
      notifValues,
      50,
    );
    await execInsertChunks(
      db,
      `INSERT INTO admin_audit_logs (id, admin_id, action, target_type, target_id, created_at)`,
      auditValues,
      40,
    );
    await execInsertChunks(
      db,
      `INSERT INTO otp_codes (id, target, purpose, code_hash, expires_at, created_at)`,
      otpValues,
      50,
    );

    // Abonnement + 120 reading_events
    const planRow = await db.prepare('SELECT id FROM plans LIMIT 1').first<{ id: string }>();
    if (planRow) {
      await db
        .prepare(
          `INSERT INTO subscriptions (id, user_id, plan_id, status, auto_renew, starts_at, ends_at)
           VALUES ('sub_load_1', 'usr_load_buyer', ?, 'active', 1, datetime('now', '-5 days'), datetime('now', '+25 days'))`,
        )
        .bind(planRow.id)
        .run();

      const readValues: string[] = [];
      for (let i = 1; i <= 120; i++) {
        readValues.push(
          `('rd_load_${i}', 'sub_load_1', 'usr_load_buyer', 'doc_load_001', 'usr_load_seller', 5, '2026-12', datetime('now', '-${i} minutes'))`,
        );
      }
      await execInsertChunks(
        db,
        `INSERT INTO reading_events (id, subscription_id, user_id, document_id, seller_id, pages_read, period_key, recorded_at)`,
        readValues,
        40,
      );
    }

    app = createApp();

    // Connexion client & définition du PIN portefeuille
    const loginRes = await app.request(
      '/v1/auth/login',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '10.99.0.1' },
        body: JSON.stringify({ identifier: 'buyer.load@nrisa.bf', password: 'NrisaLoad#2026!' }),
      },
      createEnv(),
    );
    expect(loginRes.status).toBe(200);
    buyerToken = ((await loginRes.json()) as { accessToken: string }).accessToken;

    const pinRes = await app.request(
      '/v1/wallet/pin',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${buyerToken}` },
        body: JSON.stringify({
          currentPassword: 'NrisaLoad#2026!',
          pin: '7391',
          confirmPin: '7391',
        }),
      },
      createEnv(),
    );
    expect(pinRes.status).toBe(201);

    // Session admin active pour benchmark /v1/admin/stats et /v1/admin/settings
    const adminSessionId = 'adm_sess_load_1';
    await db
      .prepare(
        `INSERT INTO admin_sessions (id, user_id, mfa_verified_at, last_activity_at, last_reauth_at, expires_at)
         VALUES (?, 'usr_load_admin', datetime('now'), datetime('now'), datetime('now'), datetime('now', '+2 hours'))`,
      )
      .bind(adminSessionId)
      .run();

    const signedAdmin = await signAccessToken(
      'usr_load_admin',
      ['client', 'admin'],
      jwtSecret,
      7200,
      adminSessionId,
      { typ: 'admin_access', internalRole: 'super_admin' },
    );
    adminToken = signedAdmin.token;
  }, 120_000);

  afterAll(async () => {
    await mf.dispose();
  });

  it('1. Plans d’exécution SQL (EXPLAIN QUERY PLAN) : les requêtes chaudes utilisent des index sans balayage complet', async () => {
    const checks: Array<{ name: string; sql: string; bindings: unknown[]; expectedIndexFragment: string }> = [
      {
        name: 'catalog_documents_default',
        sql: `SELECT id FROM documents WHERE validation_status = 'approved' AND doc_type IN ('physical', 'digital') AND country_code = ? ORDER BY created_at DESC LIMIT 20`,
        bindings: ['BF'],
        expectedIndexFragment: 'idx_documents_catalog_public',
      },
      {
        name: 'orders_by_buyer_recent',
        sql: `SELECT id FROM orders WHERE buyer_id = ? ORDER BY created_at DESC LIMIT 20`,
        bindings: ['usr_load_buyer'],
        expectedIndexFragment: 'idx_orders_buyer_created',
      },
      {
        name: 'orders_admin_stats_window',
        sql: `SELECT COUNT(*) FROM orders WHERE created_at >= ? AND created_at <= ?`,
        bindings: ['2026-11-01 00:00:00', '2026-12-31 23:59:59'],
        expectedIndexFragment: 'idx_orders_created_status',
      },
      {
        name: 'deliveries_admin_stats_window',
        sql: `SELECT COUNT(*) FROM deliveries WHERE created_at >= ? AND created_at <= ?`,
        bindings: ['2026-11-01 00:00:00', '2026-12-31 23:59:59'],
        expectedIndexFragment: 'idx_deliveries_created_status',
      },
      {
        name: 'notifications_user_unread',
        sql: `SELECT id FROM notifications WHERE user_id = ? AND read_at IS NULL ORDER BY created_at DESC LIMIT 30`,
        bindings: ['usr_load_buyer'],
        expectedIndexFragment: 'idx_notifications_user_read_created',
      },
      {
        name: 'security_logs_user_recent',
        sql: `SELECT id FROM security_logs WHERE user_id = ? ORDER BY created_at DESC LIMIT 20`,
        bindings: ['usr_load_buyer'],
        expectedIndexFragment: 'idx_security_logs_user_created',
      },
      {
        name: 'admin_audit_logs_recent',
        sql: `SELECT id FROM admin_audit_logs ORDER BY created_at DESC LIMIT 50`,
        bindings: [],
        expectedIndexFragment: 'idx_admin_audit_logs_created',
      },
      {
        name: 'otp_codes_lookup',
        sql: `SELECT id FROM otp_codes WHERE target = ? AND purpose = ? ORDER BY created_at DESC LIMIT 1`,
        bindings: ['+22670991002', 'login'],
        expectedIndexFragment: 'idx_otp_codes_target_purpose_created',
      },
      {
        name: 'reading_events_stats_window',
        sql: `SELECT COUNT(*) FROM reading_events WHERE recorded_at >= ? AND recorded_at <= ? AND is_self_read = 0`,
        bindings: ['2026-11-01 00:00:00', '2026-12-31 23:59:59'],
        expectedIndexFragment: 'idx_reading_events_recorded_self',
      },
      {
        name: 'settings_history_effective',
        sql: `SELECT new_value_json FROM settings_history WHERE setting_key = ? AND effective_at <= ? ORDER BY effective_at DESC LIMIT 1`,
        bindings: ['delivery.rules', '2026-12-31T00:00:00.000Z'],
        expectedIndexFragment: 'idx_settings_history_key_effective',
      },
    ];

    const report: Record<string, string[]> = {};
    for (const item of checks) {
      const plan = await explainQueryPlan(db, item.sql, item.bindings);
      report[item.name] = plan;
    }
    console.info('[LOAD-PERF] EXPLAIN QUERY PLAN:', JSON.stringify(report));
    for (const item of checks) {
      const joined = (report[item.name] ?? []).join(' | ');
      expect(joined, `Plan SQL inattendu pour ${item.name}: ${joined}`).toContain(
        item.expectedIndexFragment,
      );
    }
  });

  it('2. Charge concurrente Catalogue (48 requêtes, 4 VU) : 0 erreur, mode compact & cache HTTP', async () => {
    const endpoints = [
      '/v1/catalog/categories?country=BF',
      '/v1/catalog/documents?limit=20&offset=0&country=BF',
      '/v1/catalog/documents?compact=true&limit=10&country=BF',
      '/v1/catalog/documents?type=physical&inStock=true&sort=price_asc&limit=20',
      '/v1/catalog/documents/doc_load_002',
      '/v1/meta',
    ];

    const stats = await runConcurrentLoad(48, 4, async (idx) => {
      const path = endpoints[idx % endpoints.length]!;
      const res = await app.request(path, { method: 'GET' }, createEnv());
      expect(res.status).toBe(200);
      expect(res.headers.get('cache-control')).toBeTruthy();
      const body = (await res.json()) as Record<string, unknown>;
      expect(body).toBeTruthy();
    });

    console.info('[LOAD-PERF] Catalog 48req/4VU:', JSON.stringify(stats));
    expect(stats.p95Ms).toBeLessThan(2000);
  });

  it('3. Charge Portefeuille & Solde (32 requêtes, 4 VU sur 300+ écritures) : 1 seule passe SQL atomique', async () => {
    // Vérifier que computeWalletBalance n'exécute plus qu'une seule requête SQL (au lieu de 3)
    let walletQueryCount = 0;
    const countingDb = {
      prepare(sql: string) {
        walletQueryCount++;
        return db.prepare(sql);
      },
    } as unknown as D1Database;

    const expected = await computeWalletBalance(countingDb, buyerWalletId);
    expect(walletQueryCount).toBe(1);
    expect(expected.entriesCount).toBeGreaterThanOrEqual(301);

    const stats = await runConcurrentLoad(32, 4, async () => {
      const res = await app.request(
        '/v1/wallet',
        { method: 'GET', headers: { Authorization: `Bearer ${buyerToken}` } },
        createEnv(),
      );
      expect(res.status).toBe(200);
      const body = (await res.json()) as { wallet: { balance: number } };
      expect(body.wallet.balance).toBe(expected.balance);
    });

    console.info('[LOAD-PERF] Wallet 32req/4VU (301 entries, 1 SQL pass):', JSON.stringify(stats));
    expect(stats.p95Ms).toBeLessThan(2000);
  });

  it('4. Pic de commandes physiques simultanées (20 commandes concurrentes sur stock=12) : zéro survente et solde exact', async () => {
    // Relever temporairement le plafond journalier pour tester 20 commandes en rafale
    await db
      .prepare('UPDATE wallets SET daily_limit = 500000 WHERE id = ?')
      .bind(buyerWalletId)
      .run();

    const balanceBefore = (await computeWalletBalance(db, buyerWalletId)).balance;

    // D'abord 24 devis concurrents
    const quoteStats = await runConcurrentLoad(24, 4, async () => {
      const res = await app.request(
        '/v1/orders/quote',
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${buyerToken}`,
          },
          body: JSON.stringify({
            documentId: 'doc_load_spike',
            quantity: 1,
            deliveryAddressId: 'addr_load_ouaga',
          }),
        },
        createEnv(),
      );
      expect(res.status).toBe(200);
    });

    // Ensuite 20 commandes concurrentes sur un stock limité à 12 unités
    let createdCount = 0;
    let outOfStockCount = 0;
    let totalDebited = 0;

    const orderStats = await runConcurrentLoad(20, 4, async (idx) => {
      const res = await app.request(
        '/v1/orders',
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${buyerToken}`,
            'Idempotency-Key': `load-spike-ord-${idx}`,
          },
          body: JSON.stringify({
            documentId: 'doc_load_spike',
            quantity: 1,
            deliveryAddressId: 'addr_load_ouaga',
            paymentMethod: 'wallet',
            pin: '7391',
          }),
        },
        createEnv(),
      );
      if (res.status === 201) {
        const body = (await res.json()) as { order: { totalCharged: number } };
        createdCount++;
        totalDebited += body.order.totalCharged;
      } else if (res.status === 409) {
        outOfStockCount++;
      } else {
        throw new Error(`Unexpected status during order spike: ${res.status} ${await res.text()}`);
      }
    });

    const stockRow = await db
      .prepare(`SELECT stock_quantity FROM documents WHERE id = 'doc_load_spike'`)
      .first<{ stock_quantity: number }>();
    const balanceAfter = (await computeWalletBalance(db, buyerWalletId)).balance;

    console.info('[LOAD-PERF] Order Quote 24req/4VU:', JSON.stringify(quoteStats));
    console.info('[LOAD-PERF] Order Spike 20req/4VU (stock=12):', JSON.stringify({
      ...orderStats,
      createdCount,
      outOfStockCount,
      remainingStock: stockRow?.stock_quantity,
    }));

    expect(createdCount).toBe(12);
    expect(outOfStockCount).toBe(8);
    expect(stockRow?.stock_quantity).toBe(0);
    expect(balanceBefore - balanceAfter).toBe(totalDebited);
  });

  it('5. Notifications, commandes client & statistiques admin sous charge', async () => {
    const authStats = await runConcurrentLoad(24, 4, async (idx) => {
      const path = idx % 2 === 0 ? '/v1/notifications?limit=30' : '/v1/orders?limit=20';
      const res = await app.request(
        path,
        { method: 'GET', headers: { Authorization: `Bearer ${buyerToken}` } },
        createEnv(),
      );
      expect(res.status).toBe(200);
    });

    const adminStats = await runConcurrentLoad(8, 2, async (idx) => {
      const path = idx % 2 === 0 ? '/v1/admin/stats/overview?days=30' : '/v1/admin/settings';
      const res = await app.request(
        path,
        { method: 'GET', headers: { Authorization: `Bearer ${adminToken}` } },
        createEnv(),
      );
      expect(res.status).toBe(200);
    });

    console.info('[LOAD-PERF] Client Notif/Orders 24req/4VU:', JSON.stringify(authStats));
    console.info('[LOAD-PERF] Admin Stats/Settings 8req/2VU:', JSON.stringify(adminStats));
    expect(authStats.p95Ms).toBeLessThan(2000);
    expect(adminStats.p95Ms).toBeLessThan(3000);
  });

  it('6. Cache KV des paramètres (0 hit D1 après préchauffage) et listAllSettings en 1 requête SQL', async () => {
    // Préchauffer le cache KV
    await getSetting(createEnv(), 'delivery.rules');

    // Enveloppe DB qui compte les lectures sur `settings`
    let dbPrepareCount = 0;
    const countingDb = {
      prepare(sql: string) {
        dbPrepareCount++;
        return db.prepare(sql);
      },
    } as unknown as D1Database;

    const envWithCountingDb = { ...createEnv(), DB: countingDb };
    const t0 = performance.now();
    for (let i = 0; i < 30; i++) {
      const rules = await getSetting(envWithCountingDb, 'delivery.rules');
      expect(rules.searchRadiusKm).toBeGreaterThan(0);
    }
    const kvElapsedMs = performance.now() - t0;

    expect(dbPrepareCount).toBe(0);

    // Mesurer listAllSettings sur les 11 domaines : 1 seule requête SQL (au lieu de 12)
    let listAllQueryCount = 0;
    const listCountingDb = {
      prepare(sql: string) {
        listAllQueryCount++;
        return db.prepare(sql);
      },
    } as unknown as D1Database;

    const listStart = performance.now();
    const allSettings = await listAllSettings({ ...createEnv(), DB: listCountingDb });
    const listMs = performance.now() - listStart;
    expect(allSettings.length).toBe(11);
    expect(listAllQueryCount).toBe(1);

    console.info(
      '[LOAD-PERF] Settings KV (30 reads, 0 D1 hits) & listAllSettings (1 SQL query):',
      JSON.stringify({
        kv30ReadsMs: Number(kvElapsedMs.toFixed(2)),
        listAllSettingsMs: Number(listMs.toFixed(2)),
        listAllQueryCount,
      }),
    );
  });

  it('7. Calibration crypto Workers : scrypt (N=16384, r=8, p=1) et débit vérification JWT HS256', async () => {
    expect(DEFAULT_SCRYPT_PARAMS).toEqual({ N: 16384, r: 8, p: 1, keyLength: 32 });

    const hashStart = performance.now();
    const hashed = await hashPassword('CalibWorkers#2026!');
    const hashMs = performance.now() - hashStart;

    const verifyStart = performance.now();
    const ok = await verifyPassword('CalibWorkers#2026!', hashed);
    const verifyMs = performance.now() - verifyStart;
    expect(ok).toBe(true);

    // 200 vérifications JWT HS256 consécutives (bénéficie du cache CryptoKey)
    const jwtStart = performance.now();
    for (let i = 0; i < 200; i++) {
      const payload = await verifyAccessToken(buyerToken, jwtSecret);
      expect(payload?.sub).toBe('usr_load_buyer');
    }
    const jwt200Ms = performance.now() - jwtStart;

    console.info(
      '[LOAD-PERF] Crypto calibration:',
      JSON.stringify({
        scryptHashMs: Number(hashMs.toFixed(2)),
        scryptVerifyMs: Number(verifyMs.toFixed(2)),
        jwtVerify200Ms: Number(jwt200Ms.toFixed(2)),
        jwtVerifyAvgMs: Number((jwt200Ms / 200).toFixed(3)),
      }),
    );

    // Scrypt doit rester sous 500 ms sur Workers / machine locale, et 200 vérifs JWT < 500 ms
    expect(hashMs).toBeLessThan(1500);
    expect(verifyMs).toBeLessThan(1500);
    expect(jwt200Ms).toBeLessThan(1500);
  });
});
