import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { Miniflare } from 'miniflare';
import { resolve } from 'node:path';
import { createApp } from '../src/app';
import { hashPassword } from '../src/lib/crypto';
import { appendLedgerEntry, ensureUserWallet } from '../src/lib/ledger';
import { signPaymentWebhookPayload } from '../src/lib/payment-aggregator';
import type { AggregatorReportEntry } from '../src/lib/payment-reconciliation';
import { computeTotpCode, encryptTotpSecret, generateTotpSecret } from '../src/lib/totp';
import type { EnvBindings } from '../src/types/env';
import { applyAllMigrations, applySqlFile } from './helpers/d1';

describe('Portefeuille — Tests complets en bac à sable et rapprochement agrégateur/registre (Étape 5.8)', () => {
  let mf: Miniflare;
  let db: D1Database;
  let kv: KVNamespace;
  let r2: R2Bucket;
  let app: ReturnType<typeof createApp>;
  let suffix = '';

  const jwtSecret = 'test-nrisa-jwt-access-secret-minimum-32-chars';
  const totpKey = 'test-nrisa-totp-secret-minimum-32-chars';
  const webhookSecret = 'test-nrisa-sandbox-webhook-hmac-secret-32-chars';

  let financeTotp = '';
  let modTotp = '';

  function createEnv(overrides: Partial<EnvBindings> = {}): EnvBindings {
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
      PAYMENT_WEBHOOK_SECRET: webhookSecret,
      ...overrides,
    };
  }

  async function loginUser(identifier: string, ip: string): Promise<string> {
    const res = await app.request(
      '/v1/auth/login',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': ip },
        body: JSON.stringify({ identifier, password: 'NrisaSandbox#2026!' }),
      },
      createEnv(),
    );
    expect(res.status).toBe(200);
    return ((await res.json()) as { accessToken: string }).accessToken;
  }

  async function loginAdmin(email: string, secret: string, ip: string): Promise<string> {
    const loginRes = await app.request(
      '/v1/admin/auth/login',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': ip },
        body: JSON.stringify({ identifier: email, password: 'NrisaSandbox#2026!' }),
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

  async function sendSandboxWebhook(payload: Record<string, unknown>): Promise<Response> {
    const rawBody = JSON.stringify(payload);
    const sig = await signPaymentWebhookPayload(rawBody, webhookSecret);
    return app.request(
      '/v1/webhooks/payments',
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-NRISA-Timestamp': sig.timestamp,
          'X-NRISA-Signature': sig.signature,
        },
        body: rawBody,
      },
      createEnv(),
    );
  }

  beforeAll(async () => {
    mf = new Miniflare({
      modules: true,
      script: 'export default { fetch() { return new Response("ok"); } }',
      d1Databases: { DB: 'test-payment-sandbox-recon-db' },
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
    suffix = crypto.randomUUID().slice(0, 8);
    const pwHash = await hashPassword('NrisaSandbox#2026!');

    financeTotp = generateTotpSecret();
    modTotp = generateTotpSecret();
    const financeEnc = await encryptTotpSecret(financeTotp, totpKey);
    const modEnc = await encryptTotpSecret(modTotp, totpKey);

    await db
      .prepare(
        `INSERT INTO users (id, phone, email, password_hash, full_name, roles_json, country_code, phone_verified_at, terms_accepted_at, terms_version, status)
         VALUES
           (?, ?, ?, ?, 'Client Bac à Sable', '["client"]', 'BF', datetime('now'), datetime('now'), '2026.1', 'active'),
           (?, ?, ?, ?, 'Vendeur Bac à Sable', '["client","seller"]', 'BF', datetime('now'), datetime('now'), '2026.1', 'active')`,
      )
      .bind(
        `u_sbx_cli_${suffix}`,
        `+226781${suffix.slice(0, 5).replace(/[^0-9]/g, '1').padEnd(5, '1')}`,
        `sbx-cli-${suffix}@nrisa.bf`,
        pwHash,
        `u_sbx_sel_${suffix}`,
        `+226782${suffix.slice(0, 5).replace(/[^0-9]/g, '2').padEnd(5, '2')}`,
        `sbx-sel-${suffix}@nrisa.bf`,
        pwHash,
      )
      .run();

    await db
      .prepare(
        `INSERT INTO users (id, phone, email, password_hash, full_name, roles_json, admin_internal_role, country_code, phone_verified_at, terms_accepted_at, terms_version, totp_secret_enc, totp_enabled, status)
         VALUES
           (?, ?, ?, ?, 'Finance Recon', '["admin"]', 'finance', 'BF', datetime('now'), datetime('now'), '2026.1', ?, 1, 'active'),
           (?, ?, ?, ?, 'Mod Recon', '["admin"]', 'moderator', 'BF', datetime('now'), datetime('now'), '2026.1', ?, 1, 'active')`,
      )
      .bind(
        `adm_fin_${suffix}`,
        `+226783${suffix.slice(0, 5).replace(/[^0-9]/g, '3').padEnd(5, '3')}`,
        `sbx-fin-${suffix}@nrisa.bf`,
        pwHash,
        financeEnc,
        `adm_mod_${suffix}`,
        `+226784${suffix.slice(0, 5).replace(/[^0-9]/g, '4').padEnd(5, '4')}`,
        `sbx-mod-${suffix}@nrisa.bf`,
        pwHash,
        modEnc,
      )
      .run();
  });

  it('exécute un cycle complet en bac à sable (recharges, doublons, échecs, paiements PIN, remboursements, retraits) puis valide un rapprochement équilibré et la détection d’écarts', async () => {
    const clientId = `u_sbx_cli_${suffix}`;
    const sellerId = `u_sbx_sel_${suffix}`;

    const clientToken = await loginUser(`sbx-cli-${suffix}@nrisa.bf`, '196.28.170.1');
    const sellerToken = await loginUser(`sbx-sel-${suffix}@nrisa.bf`, '196.28.170.2');
    const financeToken = await loginAdmin(`sbx-fin-${suffix}@nrisa.bf`, financeTotp, '196.28.170.3');
    const modToken = await loginAdmin(`sbx-mod-${suffix}@nrisa.bf`, modTotp, '196.28.170.4');

    // RBAC : Modérateur refusé sur la réconciliation Finance
    const modDeny = await app.request(
      '/v1/admin/reconciliation/ledger-health',
      { method: 'GET', headers: { Authorization: `Bearer ${modToken}` } },
      createEnv(),
    );
    expect(modDeny.status).toBe(403);

    // 1. Activer les codes PIN
    for (const [token, pin] of [
      [clientToken, '3947'],
      [sellerToken, '7284'],
    ] as const) {
      const pinRes = await app.request(
        '/v1/wallet/pin',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
          body: JSON.stringify({
            currentPassword: 'NrisaSandbox#2026!',
            pin,
            confirmPin: pin,
          }),
        },
        createEnv(),
      );
      expect(pinRes.status).toBe(201);
    }

    // 2. Cycle bac à sable des recharges agrégateur
    const sandboxReportEntries: AggregatorReportEntry[] = [];

    // 2a. Recharge Mobile Money réussie (12 000 XOF) + double notification webhook
    const mmInit = await app.request(
      '/v1/wallet/topups',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${clientToken}` },
        body: JSON.stringify({ method: 'mobile_money', amount: 12_000, phone: '+22670112233' }),
      },
      createEnv(),
    );
    const mmTopup = ((await mmInit.json()) as {
      topup: { id: string; providerReference: string; totalCharged: number };
    }).topup;
    expect(
      (
        await sendSandboxWebhook({
          eventId: `evt_sbx_mm_${suffix}`,
          eventType: 'payment.succeeded',
          providerReference: mmTopup.providerReference,
          amount: 12_000,
          currency: 'XOF',
        })
      ).status,
    ).toBe(200);
    // Double notification avec un autre eventId -> ignoré en duplicate
    const mmDupRes = await sendSandboxWebhook({
      eventId: `evt_sbx_mm_dup_${suffix}`,
      eventType: 'payment.succeeded',
      providerReference: mmTopup.providerReference,
      amount: 12_000,
      currency: 'XOF',
    });
    expect(((await mmDupRes.json()) as { status: string }).status).toBe('duplicate');
    sandboxReportEntries.push({
      providerReference: mmTopup.providerReference,
      status: 'succeeded',
      amount: mmTopup.totalCharged,
      currency: 'XOF',
    });

    // 2b. Recharge Carte réussie (8 000 XOF)
    const cardInit = await app.request(
      '/v1/wallet/topups',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${clientToken}` },
        body: JSON.stringify({ method: 'card', amount: 8000 }),
      },
      createEnv(),
    );
    const cardTopup = ((await cardInit.json()) as {
      topup: { id: string; providerReference: string };
    }).topup;
    expect(
      (
        await sendSandboxWebhook({
          eventId: `evt_sbx_card_${suffix}`,
          eventType: 'payment.succeeded',
          providerReference: cardTopup.providerReference,
          amount: 8000,
          currency: 'XOF',
        })
      ).status,
    ).toBe(200);
    sandboxReportEntries.push({
      providerReference: cardTopup.providerReference,
      status: 'succeeded',
      amount: 8000,
      currency: 'XOF',
    });

    // 2c. Recharge échouée (5 000 XOF)
    const failInit = await app.request(
      '/v1/wallet/topups',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${clientToken}` },
        body: JSON.stringify({ method: 'mobile_money', amount: 5000, phone: '+22670112233' }),
      },
      createEnv(),
    );
    const failTopup = ((await failInit.json()) as { topup: { providerReference: string } }).topup;
    await sendSandboxWebhook({
      eventId: `evt_sbx_fail_${suffix}`,
      eventType: 'payment.failed',
      providerReference: failTopup.providerReference,
      amount: 5000,
      currency: 'XOF',
      failureReason: 'Solde insuffisant',
    });
    sandboxReportEntries.push({
      providerReference: failTopup.providerReference,
      status: 'failed',
      amount: 5000,
      currency: 'XOF',
    });

    // 3. Paiement protégé par PIN (10 000 XOF) + remboursement partiel (3 000 XOF) -> solde client = 20 000 - 10 000 + 3 000 = 13 000
    const payRes = await app.request(
      '/v1/wallet/payments',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${clientToken}` },
        body: JSON.stringify({
          amount: 10_000,
          pin: '3947',
          referenceType: 'order',
          referenceId: `ord_sbx_${suffix}`,
        }),
      },
      createEnv(),
    );
    expect(payRes.status).toBe(201);
    const payLedgerId = ((await payRes.json()) as { entry: { id: string } }).entry.id;

    const rfdRes = await app.request(
      '/v1/admin/refunds',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${financeToken}` },
        body: JSON.stringify({
          userId: clientId,
          amount: 3000,
          sourceType: 'order_cancellation',
          sourceId: `ord_sbx_${suffix}`,
          originalLedgerEntryId: payLedgerId,
          reason: 'Ajustement commercial bac à sable',
        }),
      },
      createEnv(),
    );
    expect(rfdRes.status).toBe(201);

    // 4. Gains vendeur (15 000 XOF) + retrait validé (7 000) + retrait refusé recrédité (4 000) -> solde vendeur = 8 000
    const sellerWallet = await ensureUserWallet(createEnv(), sellerId);
    await appendLedgerEntry(db, {
      walletId: sellerWallet.id,
      entryType: 'earning',
      direction: 'credit',
      amount: 15_000,
      currency: 'XOF',
      referenceType: 'order_settlement',
      referenceId: `ord_sbx_${suffix}`,
      idempotencyKey: `earn_sbx_${suffix}`,
    });

    const w1Res = await app.request(
      '/v1/wallet/withdrawals',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${sellerToken}` },
        body: JSON.stringify({ amount: 7000, phone: '+22670556677', pin: '7284' }),
      },
      createEnv(),
    );
    const w1Id = ((await w1Res.json()) as { withdrawal: { id: string } }).withdrawal.id;
    await db
      .prepare("UPDATE withdrawal_requests SET eligible_at = datetime('now', '-1 minute') WHERE id = ?")
      .bind(w1Id)
      .run();
    expect(
      (
        await app.request(
          `/v1/admin/withdrawals/${w1Id}/approve`,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${financeToken}` },
            body: JSON.stringify({ payoutReference: `SBX_OUT_${suffix}` }),
          },
          createEnv(),
        )
      ).status,
    ).toBe(200);

    const w2Res = await app.request(
      '/v1/wallet/withdrawals',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${sellerToken}` },
        body: JSON.stringify({ amount: 4000, phone: '+22670556677', pin: '7284' }),
      },
      createEnv(),
    );
    const w2Id = ((await w2Res.json()) as { withdrawal: { id: string } }).withdrawal.id;
    expect(
      (
        await app.request(
          `/v1/admin/withdrawals/${w2Id}/reject`,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${financeToken}` },
            body: JSON.stringify({ reason: 'Test refus bac à sable' }),
          },
          createEnv(),
        )
      ).status,
    ).toBe(200);

    // 5. Rapprochement équilibré (rapport agrégateur exact vs registre NRISA)
    const reconRes = await app.request(
      '/v1/admin/reconciliation/report',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${financeToken}` },
        body: JSON.stringify({ entries: sandboxReportEntries }),
      },
      createEnv(),
    );
    expect(reconRes.status).toBe(200);
    const { report } = (await reconRes.json()) as {
      report: {
        balanced: boolean;
        summary: {
          aggregatorSucceededCount: number;
          aggregatorSucceededAmount: number;
          ledgerTopupCount: number;
          ledgerTopupAmount: number;
          deltaAmount: number;
          discrepanciesCount: number;
        };
        discrepancies: Array<{ type: string }>;
        ledgerHealth: {
          valid: boolean;
          invalidWallets: number;
          withdrawalsConsistent: boolean;
          refundsConsistent: boolean;
        };
      };
    };

    expect(report.balanced).toBe(true);
    expect(report.summary).toMatchObject({
      aggregatorSucceededCount: 2,
      aggregatorSucceededAmount: 20_000,
      ledgerTopupCount: 2,
      ledgerTopupAmount: 20_000,
      deltaAmount: 0,
      discrepanciesCount: 0,
    });
    expect(report.discrepancies).toEqual([]);
    expect(report.ledgerHealth).toMatchObject({
      valid: true,
      invalidWallets: 0,
      withdrawalsConsistent: true,
      refundsConsistent: true,
    });

    // 6. Rapprochement avec anomalies injectées -> détection exacte + alerte finance_reconciliation_discrepancy
    const tamperedEntries: AggregatorReportEntry[] = [
      // cardTopup manquant -> déclenche missing_in_aggregator
      // mmTopup avec mauvais montant -> déclenche amount_mismatch
      {
        providerReference: mmTopup.providerReference,
        status: 'succeeded',
        amount: 99_999,
        currency: 'XOF',
      },
      // failTopup marqué succeeded chez l'agrégateur -> déclenche status_mismatch
      {
        providerReference: failTopup.providerReference,
        status: 'succeeded',
        amount: 5000,
        currency: 'XOF',
      },
      // Paiement fantôme chez l'agrégateur absent de NRISA -> déclenche missing_in_nrisa
      {
        providerReference: `agg_ghost_${suffix}`,
        status: 'succeeded',
        amount: 4500,
        currency: 'XOF',
      },
    ];

    const mismatchRes = await app.request(
      '/v1/admin/reconciliation/report',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${financeToken}` },
        body: JSON.stringify({ entries: tamperedEntries }),
      },
      createEnv(),
    );
    expect(mismatchRes.status).toBe(200);
    const mismatchJson = (await mismatchRes.json()) as {
      report: {
        balanced: boolean;
        discrepancies: Array<{ type: string }>;
      };
    };

    expect(mismatchJson.report.balanced).toBe(false);
    const detectedTypes = mismatchJson.report.discrepancies.map((d) => d.type);
    expect(detectedTypes).toContain('missing_in_nrisa');
    expect(detectedTypes).toContain('missing_in_aggregator');
    expect(detectedTypes).toContain('amount_mismatch');
    expect(detectedTypes).toContain('status_mismatch');

    const alertLog = await db
      .prepare(
        "SELECT COUNT(*) AS count FROM security_logs WHERE event_type = 'finance_reconciliation_discrepancy'",
      )
      .first<{ count: number }>();
    expect(alertLog?.count).toBe(1);

    // Vérifier aussi GET /v1/admin/reconciliation/ledger-health
    const healthRes = await app.request(
      '/v1/admin/reconciliation/ledger-health',
      { method: 'GET', headers: { Authorization: `Bearer ${financeToken}` } },
      createEnv(),
    );
    expect(healthRes.status).toBe(200);
    expect(((await healthRes.json()) as { ledgerHealth: { valid: boolean } }).ledgerHealth.valid).toBe(
      true,
    );
  });
});
