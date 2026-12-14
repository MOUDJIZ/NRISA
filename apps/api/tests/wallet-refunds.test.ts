import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { Miniflare } from 'miniflare';
import { resolve } from 'node:path';
import { createApp } from '../src/app';
import { hashPassword } from '../src/lib/crypto';
import {
  appendLedgerEntry,
  ensureUserWallet,
  verifyWalletLedgerIntegrity,
} from '../src/lib/ledger';
import type { SmsMessage, SmsProvider } from '../src/lib/sms';
import { computeTotpCode, encryptTotpSecret, generateTotpSecret } from '../src/lib/totp';
import type { EnvBindings } from '../src/types/env';
import { applyAllMigrations, applySqlFile } from './helpers/d1';

describe('Portefeuille — Remboursements dans le portefeuille (Étape 5.7)', () => {
  let mf: Miniflare;
  let db: D1Database;
  let kv: KVNamespace;
  let r2: R2Bucket;
  let app: ReturnType<typeof createApp>;
  let sentSms: SmsMessage[] = [];
  let suffix = '';

  const jwtSecret = 'test-nrisa-jwt-access-secret-minimum-32-chars';
  const totpKey = 'test-nrisa-totp-secret-minimum-32-chars';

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
      ...overrides,
    };
  }

  async function loginUser(identifier: string, ip: string): Promise<string> {
    const res = await app.request(
      '/v1/auth/login',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': ip },
        body: JSON.stringify({ identifier, password: 'NrisaRefund#2026!' }),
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
        body: JSON.stringify({ identifier: email, password: 'NrisaRefund#2026!' }),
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
      d1Databases: { DB: 'test-wallet-refunds-db' },
      kvNamespaces: ['SETTINGS_KV'],
      r2Buckets: ['DOCS_BUCKET'],
    });
    db = await mf.getD1Database('DB');
    kv = (await mf.getKVNamespace('SETTINGS_KV')) as unknown as KVNamespace;
    r2 = (await mf.getR2Bucket('DOCS_BUCKET')) as unknown as R2Bucket;
    await applyAllMigrations(db, resolve(__dirname, '../migrations'));
    await applySqlFile(db, resolve(__dirname, '../seeds/0001_dev_seed.sql'));

    const smsProvider: SmsProvider = {
      async send(msg) {
        sentSms.push(msg);
      },
    };
    app = createApp({ smsProvider });
  });

  afterAll(async () => {
    await mf.dispose();
  });

  beforeEach(async () => {
    sentSms = [];
    suffix = crypto.randomUUID().slice(0, 8);
    const pwHash = await hashPassword('NrisaRefund#2026!');

    financeTotp = generateTotpSecret();
    modTotp = generateTotpSecret();
    const financeEnc = await encryptTotpSecret(financeTotp, totpKey);
    const modEnc = await encryptTotpSecret(modTotp, totpKey);

    await db
      .prepare(
        `INSERT INTO users (id, phone, email, password_hash, full_name, roles_json, country_code, phone_verified_at, terms_accepted_at, terms_version, status)
         VALUES (?, ?, ?, ?, 'Fatou Cliente', '["client"]', 'BF', datetime('now'), datetime('now'), '2026.1', 'active')`,
      )
      .bind(
        `u_rfd_${suffix}`,
        `+226761${suffix.slice(0, 5).replace(/[^0-9]/g, '6').padEnd(5, '6')}`,
        `rfd-${suffix}@nrisa.bf`,
        pwHash,
      )
      .run();

    await db
      .prepare(
        `INSERT INTO users (id, phone, email, password_hash, full_name, roles_json, admin_internal_role, country_code, phone_verified_at, terms_accepted_at, terms_version, totp_secret_enc, totp_enabled, status)
         VALUES
           (?, ?, ?, ?, 'Finance Refund', '["admin"]', 'finance', 'BF', datetime('now'), datetime('now'), '2026.1', ?, 1, 'active'),
           (?, ?, ?, ?, 'Mod Refund', '["admin"]', 'moderator', 'BF', datetime('now'), datetime('now'), '2026.1', ?, 1, 'active')`,
      )
      .bind(
        `adm_fin_${suffix}`,
        `+226762${suffix.slice(0, 5).replace(/[^0-9]/g, '7').padEnd(5, '7')}`,
        `fin-rfd-${suffix}@nrisa.bf`,
        pwHash,
        financeEnc,
        `adm_mod_${suffix}`,
        `+226763${suffix.slice(0, 5).replace(/[^0-9]/g, '8').padEnd(5, '8')}`,
        `mod-rfd-${suffix}@nrisa.bf`,
        pwHash,
        modEnc,
      )
      .run();
  });

  it('applique RBAC (finance autorisé, modérateur refusé), contrôle anti-sur-remboursement cumulé, idempotence, historique, reçu officiel et audit log', async () => {
    const userId = `u_rfd_${suffix}`;
    const wallet = await ensureUserWallet(createEnv(), userId);

    // Créditer 20 000 puis débiter un paiement de 10 000 (solde = 10 000)
    await appendLedgerEntry(db, {
      walletId: wallet.id,
      entryType: 'topup',
      direction: 'credit',
      amount: 20_000,
      currency: 'XOF',
      referenceType: 'seed_topup',
      referenceId: `top_${suffix}`,
      idempotencyKey: `top_${suffix}`,
    });
    const paymentEntry = await appendLedgerEntry(db, {
      walletId: wallet.id,
      entryType: 'payment',
      direction: 'debit',
      amount: 10_000,
      currency: 'XOF',
      referenceType: 'order',
      referenceId: `ord_${suffix}`,
      idempotencyKey: `pay_${suffix}`,
    });

    const userToken = await loginUser(`rfd-${suffix}@nrisa.bf`, '196.28.160.1');
    const financeToken = await loginAdmin(`fin-rfd-${suffix}@nrisa.bf`, financeTotp, '196.28.160.2');
    const modToken = await loginAdmin(`mod-rfd-${suffix}@nrisa.bf`, modTotp, '196.28.160.3');

    // 1. Modérateur refusé sur /v1/admin/refunds -> 403
    const modDeny = await app.request(
      '/v1/admin/refunds',
      { method: 'GET', headers: { Authorization: `Bearer ${modToken}` } },
      createEnv(),
    );
    expect(modDeny.status).toBe(403);

    // 2. Premier remboursement partiel de 6 000 XOF sur le paiement de 10 000 XOF -> 201, solde 16 000
    const r1Res = await app.request(
      '/v1/admin/refunds',
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${financeToken}`,
          'Idempotency-Key': `rfd_part1_${suffix}`,
        },
        body: JSON.stringify({
          userId,
          amount: 6000,
          sourceType: 'order_cancellation',
          sourceId: `ord_${suffix}`,
          originalLedgerEntryId: paymentEntry.entry.id,
          reason: 'Remboursement partiel pour document endommagé',
        }),
      },
      createEnv(),
    );
    expect(r1Res.status).toBe(201);
    const r1Json = (await r1Res.json()) as {
      refund: { id: string; refundLedgerEntryId: string; amount: number };
      duplicate: boolean;
      balanceAfter: number;
    };
    expect(r1Json).toMatchObject({
      duplicate: false,
      balanceAfter: 16_000,
      refund: { amount: 6000 },
    });
    expect(sentSms.some((m) => m.body.includes('remboursement de 6000'))).toBe(true);

    // 3. Rejeu idempotent avec la même clé -> 200 duplicate: true, aucun double crédit (solde reste 16 000)
    const r1Replay = await app.request(
      '/v1/admin/refunds',
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${financeToken}`,
          'Idempotency-Key': `rfd_part1_${suffix}`,
        },
        body: JSON.stringify({
          userId,
          amount: 6000,
          sourceType: 'order_cancellation',
          sourceId: `ord_${suffix}`,
          originalLedgerEntryId: paymentEntry.entry.id,
          reason: 'Remboursement partiel pour document endommagé',
        }),
      },
      createEnv(),
    );
    expect(r1Replay.status).toBe(200);
    expect(await r1Replay.json()).toMatchObject({
      duplicate: true,
      balanceAfter: 16_000,
    });

    // Conflit d'idempotence (même clé, montant différent) -> 409 IDEMPOTENCY_CONFLICT
    const r1Conflict = await app.request(
      '/v1/admin/refunds',
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${financeToken}`,
          'Idempotency-Key': `rfd_part1_${suffix}`,
        },
        body: JSON.stringify({
          userId,
          amount: 4000,
          sourceType: 'order_cancellation',
          sourceId: `ord_${suffix}`,
          originalLedgerEntryId: paymentEntry.entry.id,
          reason: 'Tentative conflit',
        }),
      },
      createEnv(),
    );
    expect(r1Conflict.status).toBe(409);
    expect(((await r1Conflict.json()) as { error: { code: string } }).error.code).toBe(
      'IDEMPOTENCY_CONFLICT',
    );

    // 4. Tentative de sur-remboursement (5 000 alors qu'il ne reste que 4 000 remboursables) -> 409 REFUND_EXCEEDS_ORIGINAL_AMOUNT
    const overRes = await app.request(
      '/v1/admin/refunds',
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${financeToken}`,
          'Idempotency-Key': `rfd_over_${suffix}`,
        },
        body: JSON.stringify({
          userId,
          amount: 5000,
          sourceType: 'dispute',
          sourceId: `dsp_${suffix}`,
          originalLedgerEntryId: paymentEntry.entry.id,
          reason: 'Tentative de dépassement du montant payé',
        }),
      },
      createEnv(),
    );
    expect(overRes.status).toBe(409);
    expect(((await overRes.json()) as { error: { code: string } }).error.code).toBe(
      'REFUND_EXCEEDS_ORIGINAL_AMOUNT',
    );

    // 5. Complément exact de 4 000 XOF -> 201, solde revient exactement à 20 000 XOF
    const r2Res = await app.request(
      '/v1/admin/refunds',
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${financeToken}`,
          'Idempotency-Key': `rfd_part2_${suffix}`,
        },
        body: JSON.stringify({
          userId,
          amount: 4000,
          sourceType: 'dispute',
          sourceId: `dsp_${suffix}`,
          originalLedgerEntryId: paymentEntry.entry.id,
          reason: 'Clôture du litige en faveur du client',
        }),
      },
      createEnv(),
    );
    expect(r2Res.status).toBe(201);
    expect(((await r2Res.json()) as { balanceAfter: number }).balanceAfter).toBe(20_000);

    // 6. Client consulte ses remboursements via GET /v1/wallet/refunds, son historique et le reçu officiel
    const userRefundsRes = await app.request(
      '/v1/wallet/refunds',
      { method: 'GET', headers: { Authorization: `Bearer ${userToken}` } },
      createEnv(),
    );
    expect(userRefundsRes.status).toBe(200);
    expect(((await userRefundsRes.json()) as { total: number }).total).toBe(2);

    const opsRes = await app.request(
      '/v1/wallet/operations?entryType=refund',
      { method: 'GET', headers: { Authorization: `Bearer ${userToken}` } },
      createEnv(),
    );
    expect(opsRes.status).toBe(200);
    expect(((await opsRes.json()) as { total: number }).total).toBe(2);

    const receiptRes = await app.request(
      `/v1/wallet/operations/${r1Json.refund.refundLedgerEntryId}/receipt`,
      { method: 'GET', headers: { Authorization: `Bearer ${userToken}` } },
      createEnv(),
    );
    expect(receiptRes.status).toBe(200);
    expect(
      ((await receiptRes.json()) as { receipt: { balanceAfter: number; operation: { entryType: string } } })
        .receipt,
    ).toMatchObject({
      balanceAfter: 16_000,
      operation: { entryType: 'refund' },
    });

    // 7. Finance consulte la synthèse + audit log + intégrité complète du registre
    const adminListRes = await app.request(
      `/v1/admin/refunds?userId=${userId}`,
      { method: 'GET', headers: { Authorization: `Bearer ${financeToken}` } },
      createEnv(),
    );
    expect(adminListRes.status).toBe(200);
    expect(((await adminListRes.json()) as { total: number }).total).toBe(2);

    const auditCount = await db
      .prepare(
        "SELECT COUNT(*) AS count FROM admin_audit_logs WHERE admin_id = ? AND action = 'wallet_refund_issued'",
      )
      .bind(`adm_fin_${suffix}`)
      .first<{ count: number }>();
    expect(auditCount?.count).toBe(2);

    const integrity = await verifyWalletLedgerIntegrity(db, wallet.id);
    expect(integrity.valid).toBe(true);
    expect(integrity.sqlBalance).toBe(20_000);
  });
});
