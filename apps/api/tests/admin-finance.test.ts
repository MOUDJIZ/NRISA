import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { Miniflare } from 'miniflare';
import { resolve } from 'node:path';
import { createApp } from '../src/app';
import { hashPassword } from '../src/lib/crypto';
import { computeTotpCode, encryptTotpSecret, generateTotpSecret } from '../src/lib/totp';
import type { EnvBindings } from '../src/types/env';
import { applyAllMigrations } from './helpers/d1';

describe('Admin Finances — Transactions, Retraits, Remboursements & Commissions perçues (Étape 9.2)', () => {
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
        body: JSON.stringify({ identifier: email, password: 'NrisaFin92#2026!' }),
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
      d1Databases: { DB: 'test-admin-finance-92-db' },
      kvNamespaces: ['SETTINGS_KV'],
      r2Buckets: ['DOCS_BUCKET'],
    });
    db = (await mf.getD1Database('DB')) as unknown as D1Database;
    kv = (await mf.getKVNamespace('SETTINGS_KV')) as unknown as KVNamespace;
    r2 = (await mf.getR2Bucket('DOCS_BUCKET')) as unknown as R2Bucket;
    await applyAllMigrations(db, resolve(__dirname, '../migrations'));

    const pwHash = await hashPassword('NrisaFin92#2026!');

    // Utilisateurs métiers + portefeuilles + écritures immuables (semés une seule fois)
    await db
      .prepare(
        `INSERT INTO users (id, phone, email, password_hash, full_name, roles_json, country_code, preferred_locale, status, phone_verified_at, terms_accepted_at, terms_version)
         VALUES
         ('u_f_buyer', '+22670220001', 'fbuyer@nrisa.bf', ?, 'Koffi Client', '["client"]', 'BF', 'fr', 'active', datetime('now'), datetime('now'), '2026.1'),
         ('u_f_seller', '+22670220002', 'fseller@nrisa.bf', ?, 'Fanta Vendeuse', '["client","seller"]', 'BF', 'fr', 'active', datetime('now'), datetime('now'), '2026.1'),
         ('u_f_courier', '+22670220003', 'fcourier@nrisa.bf', ?, 'Benoit Livreur', '["client","courier"]', 'BF', 'fr', 'active', datetime('now'), datetime('now'), '2026.1')`,
      )
      .bind(pwHash, pwHash, pwHash)
      .run();

    for (const [id, email, phone, internalRole] of [
      ['adm_f_super', 'super92@nrisa.bf', '+22670920001', 'super_admin'],
      ['adm_f_mod', 'mod92@nrisa.bf', '+22670920002', 'moderator'],
      ['adm_f_fin', 'fin92@nrisa.bf', '+22670920003', 'finance'],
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

    await db
      .prepare(
        `INSERT INTO wallets (id, user_id, currency, status) VALUES
         ('w_f_buyer', 'u_f_buyer', 'XOF', 'active'),
         ('w_f_seller', 'u_f_seller', 'XOF', 'active'),
         ('w_f_courier', 'u_f_courier', 'XOF', 'active')`,
      )
      .run();

    await db
      .prepare(
        `INSERT INTO ledger_entries (id, wallet_id, entry_type, direction, amount, currency, reference_type, reference_id, idempotency_key)
         VALUES
         ('le_f_1', 'w_f_buyer', 'topup', 'credit', 20000, 'XOF', 'payment_transaction', 'ptx_f_1', 'idem_f_1'),
         ('le_f_2', 'w_f_buyer', 'payment', 'debit', 11000, 'XOF', 'order', 'ord_f_1', 'idem_f_2'),
         ('le_f_3', 'w_f_seller', 'earning', 'credit', 9000, 'XOF', 'order', 'ord_f_1', 'idem_f_3'),
         ('le_f_4', 'w_f_courier', 'earning', 'credit', 850, 'XOF', 'delivery', 'del_f_1', 'idem_f_4'),
         ('le_f_5', 'w_f_seller', 'withdrawal', 'debit', 5000, 'XOF', 'withdrawal', 'wd_f_1', 'idem_f_5'),
         ('le_f_6', 'w_f_buyer', 'refund', 'credit', 2500, 'XOF', 'dispute', 'dsp_f_1', 'idem_f_6')`,
      )
      .run();

    // Document + Commande payée/livrée (commission physique 1000 XOF)
    await db
      .prepare(
        `INSERT INTO documents (id, seller_id, title, short_summary, full_description, category, doc_type, price_amount, currency, country_code, stock_quantity, validation_status)
         VALUES ('doc_f_1', 'u_f_seller', 'Traité de Comptabilité', 'Résumé', 'Description', 'finance', 'physical', 10000, 'XOF', 'BF', 5, 'approved')`,
      )
      .run();

    await db
      .prepare(
        `INSERT INTO orders (id, buyer_id, seller_id, document_id, quantity, unit_price, subtotal_amount, delivery_fee, commission_amount, total_amount, currency, payment_method, delivery_address, handoff_code_hash, status, paid_at)
         VALUES ('ord_f_1', 'u_f_buyer', 'u_f_seller', 'doc_f_1', 1, 10000, 10000, 1000, 1000, 11000, 'XOF', 'wallet', 'Ouagadougou', 'hash_f_1', 'delivered', datetime('now'))`,
      )
      .run();

    // Livraison livrée (commission livraison 150 XOF)
    await db
      .prepare(
        `INSERT INTO deliveries (id, order_id, courier_id, status, delivery_fee, courier_payout, platform_delivery_commission, currency, delivered_at)
         VALUES ('del_f_1', 'ord_f_1', 'u_f_courier', 'delivered', 1000, 850, 150, 'XOF', datetime('now'))`,
      )
      .run();

    // Cycle de répartition d'abonnements (commission abonnement 4000 XOF)
    await db
      .prepare(
        `INSERT INTO subscription_payout_cycles (id, period_key, payout_cycle, allocation_mode, currency, gross_pool_amount, commission_percent, commission_amount, distributable_amount, distributed_amount, unallocated_remainder, total_reads, total_pages_read, eligible_sellers_count, status, executed_by, period_start_at, period_end_at)
         VALUES ('cyc_f_1', '2026-12', 'monthly', 'pages_read', 'XOF', 20000, 20, 4000, 16000, 16000, 0, 50, 420, 3, 'completed', 'adm_f_fin', '2026-12-01 00:00:00', '2026-12-31 23:59:59')`,
      )
      .run();

    // Transactions agrégateur (1 réussie + 1 échouée)
    await db
      .prepare(
        `INSERT INTO payment_transactions (id, user_id, wallet_id, purpose, payment_method, provider_name, provider_reference, country_code, currency, amount, fee_amount, total_charged, status, failure_reason, ledger_entry_id, expires_at, completed_at)
         VALUES
         ('ptx_f_1', 'u_f_buyer', 'w_f_buyer', 'wallet_topup', 'mobile_money', 'nrisa_agg', 'AGG-MM-001', 'BF', 'XOF', 20000, 300, 20300, 'succeeded', NULL, 'le_f_1', datetime('now', '+1 hour'), datetime('now')),
         ('ptx_f_2', 'u_f_buyer', 'w_f_buyer', 'subscription_payment', 'card', 'nrisa_agg', 'AGG-CARD-002', 'BF', 'XOF', 2500, 75, 2575, 'failed', 'INSUFFICIENT_FUNDS', NULL, datetime('now', '+1 hour'), NULL)`,
      )
      .run();

    // Demande de retrait en attente (5000 XOF)
    await db
      .prepare(
        `INSERT INTO withdrawal_requests (id, user_id, wallet_id, requester_role, amount, currency, destination_phone, operator_name, approval_mode, delay_hours, eligible_at, status, debit_ledger_entry_id)
         VALUES ('wd_f_1', 'u_f_seller', 'w_f_seller', 'seller', 5000, 'XOF', '+22670220002', 'Orange Money', 'manual', 24, datetime('now'), 'pending', 'le_f_5')`,
      )
      .run();

    // Remboursement (2500 XOF)
    await db
      .prepare(
        `INSERT INTO wallet_refunds (id, user_id, wallet_id, source_type, source_id, amount, currency, reason, status, refund_ledger_entry_id, issued_by, idempotency_key)
         VALUES ('ref_f_1', 'u_f_buyer', 'w_f_buyer', 'dispute', 'dsp_f_1', 2500, 'XOF', 'Geste litige confirmé', 'completed', 'le_f_6', 'adm_f_fin', 'idem_ref_f_1')`,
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

  it('applique RBAC strict : modérateur refusé (403), finance et super_admin autorisés (200)', async () => {
    const modTok = await loginAdmin('mod92@nrisa.bf', adminSecrets.moderator!, '196.28.92.1');
    const finTok = await loginAdmin('fin92@nrisa.bf', adminSecrets.finance!, '196.28.92.2');

    for (const path of [
      '/v1/admin/finance/summary',
      '/v1/admin/finance/transactions',
      '/v1/admin/finance/transactions/export',
      '/v1/admin/finance/payment-transactions',
      '/v1/admin/finance/commissions',
    ]) {
      const modRes = await app.request(
        path,
        { method: 'GET', headers: { Authorization: `Bearer ${modTok}` } },
        createEnv(),
      );
      expect(modRes.status, `moderator -> ${path}`).toBe(403);

      const finRes = await app.request(
        path,
        { method: 'GET', headers: { Authorization: `Bearer ${finTok}` } },
        createEnv(),
      );
      expect(finRes.status, `finance -> ${path}`).toBe(200);
    }
  });

  it('retourne la synthèse financière consolidée et les commissions perçues par canal', async () => {
    const finTok = await loginAdmin('fin92@nrisa.bf', adminSecrets.finance!, '196.28.92.10');

    const summaryRes = await app.request(
      '/v1/admin/finance/summary',
      { method: 'GET', headers: { Authorization: `Bearer ${finTok}` } },
      createEnv(),
    );
    expect(summaryRes.status).toBe(200);
    const summary = (await summaryRes.json()) as {
      commissions: {
        physicalSalesAmount: number;
        deliveryAmount: number;
        subscriptionAmount: number;
        totalCommissions: number;
      };
      aggregator: { succeededCount: number; succeededAmount: number; succeededFees: number; failedCount: number };
      withdrawals: { pendingCount: number; pendingAmount: number };
      refunds: { totalCount: number; totalAmount: number };
      ledgerHealth: { valid: boolean; walletsChecked: number; totalNetBalance: number };
    };

    // 1000 (physique) + 150 (livraison) + 4000 (abonnement) = 5150 XOF
    expect(summary.commissions.physicalSalesAmount).toBe(1000);
    expect(summary.commissions.deliveryAmount).toBe(150);
    expect(summary.commissions.subscriptionAmount).toBe(4000);
    expect(summary.commissions.totalCommissions).toBe(5150);

    expect(summary.aggregator.succeededCount).toBe(1);
    expect(summary.aggregator.succeededAmount).toBe(20000);
    expect(summary.aggregator.succeededFees).toBe(300);
    expect(summary.aggregator.failedCount).toBe(1);

    expect(summary.withdrawals.pendingCount).toBe(1);
    expect(summary.withdrawals.pendingAmount).toBe(5000);
    expect(summary.refunds.totalCount).toBe(1);
    expect(summary.refunds.totalAmount).toBe(2500);
    expect(summary.ledgerHealth.valid).toBe(true);
    expect(summary.ledgerHealth.walletsChecked).toBe(3);

    // Détail des commissions
    const comRes = await app.request(
      '/v1/admin/finance/commissions',
      { method: 'GET', headers: { Authorization: `Bearer ${finTok}` } },
      createEnv(),
    );
    expect(comRes.status).toBe(200);
    const comBody = (await comRes.json()) as {
      totals: { physicalSales: number; deliveries: number; subscriptions: number; grandTotal: number };
      recentPhysicalCommissions: Array<{ orderId: string; commissionAmount: number }>;
      recentDeliveryCommissions: Array<{ deliveryId: string; commissionAmount: number }>;
      recentSubscriptionCycles: Array<{ periodKey: string; commissionAmount: number }>;
    };
    expect(comBody.totals.grandTotal).toBe(5150);
    expect(comBody.recentPhysicalCommissions[0]!.orderId).toBe('ord_f_1');
    expect(comBody.recentDeliveryCommissions[0]!.deliveryId).toBe('del_f_1');
    expect(comBody.recentSubscriptionCycles[0]!.periodKey).toBe('2026-12');
  });

  it('filtre le registre des transactions, les paiements agrégateur et exporte en CSV avec journalisation audit', async () => {
    const superTok = await loginAdmin('super92@nrisa.bf', adminSecrets.super_admin!, '196.28.92.20');

    // Filtre ledger par type = earning
    const txRes = await app.request(
      '/v1/admin/finance/transactions?entryType=earning&direction=credit',
      { method: 'GET', headers: { Authorization: `Bearer ${superTok}` } },
      createEnv(),
    );
    expect(txRes.status).toBe(200);
    const txBody = (await txRes.json()) as {
      transactions: Array<{ id: string; entryType: string; amount: number }>;
      total: number;
    };
    expect(txBody.total).toBe(2);
    expect(txBody.transactions.every((t) => t.entryType === 'earning')).toBe(true);

    // Filtre agrégateur par status = failed
    const payRes = await app.request(
      '/v1/admin/finance/payment-transactions?status=failed&paymentMethod=card',
      { method: 'GET', headers: { Authorization: `Bearer ${superTok}` } },
      createEnv(),
    );
    expect(payRes.status).toBe(200);
    const payBody = (await payRes.json()) as {
      paymentTransactions: Array<{ id: string; providerReference: string }>;
      countsByStatus: { succeeded: number; failed: number };
    };
    expect(payBody.paymentTransactions.length).toBe(1);
    expect(payBody.paymentTransactions[0]!.providerReference).toBe('AGG-CARD-002');
    expect(payBody.countsByStatus.succeeded).toBe(1);
    expect(payBody.countsByStatus.failed).toBe(1);

    // Export CSV + trace audit
    const csvRes = await app.request(
      '/v1/admin/finance/transactions/export?entryType=topup',
      { method: 'GET', headers: { Authorization: `Bearer ${superTok}` } },
      createEnv(),
    );
    expect(csvRes.status).toBe(200);
    expect(csvRes.headers.get('content-type')).toContain('text/csv');
    const csvText = await csvRes.text();
    expect(csvText).toContain('id,created_at,user_id');
    expect(csvText).toContain('le_f_1');
    expect(csvText).not.toContain('le_f_2');

    const audit = await db
      .prepare(
        "SELECT action FROM admin_audit_logs WHERE action = 'FINANCE_TRANSACTIONS_EXPORTED' LIMIT 1",
      )
      .first<{ action: string }>();
    expect(audit?.action).toBe('FINANCE_TRANSACTIONS_EXPORTED');
  });
});
