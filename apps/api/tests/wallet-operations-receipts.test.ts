import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { Miniflare } from 'miniflare';
import { resolve } from 'node:path';
import { createApp } from '../src/app';
import { hashPassword } from '../src/lib/crypto';
import { signPaymentWebhookPayload } from '../src/lib/payment-aggregator';
import type { EnvBindings } from '../src/types/env';
import { applyAllMigrations, applySqlFile } from './helpers/d1';

describe('Portefeuille — Historique complet des opérations et reçus officiels (Étape 5.5)', () => {
  let mf: Miniflare;
  let db: D1Database;
  let kv: KVNamespace;
  let r2: R2Bucket;
  let app: ReturnType<typeof createApp>;
  let suffix = '';

  const jwtSecret = 'test-nrisa-jwt-access-secret-minimum-32-chars';
  const webhookSecret = 'test-nrisa-payment-webhook-hmac-secret-32-chars';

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
      ADMIN_TOTP_SECRET: 'test-nrisa-totp-secret-minimum-32-chars',
      OTP_PEPPER: 'test-nrisa-otp-pepper-32-chars',
      PAYMENT_WEBHOOK_SECRET: webhookSecret,
      ...overrides,
    };
  }

  async function loginAs(identifier: string, ip: string): Promise<string> {
    const res = await app.request(
      '/v1/auth/login',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': ip },
        body: JSON.stringify({ identifier, password: 'NrisaReceipt#2026!' }),
      },
      createEnv(),
    );
    expect(res.status).toBe(200);
    return ((await res.json()) as { accessToken: string }).accessToken;
  }

  async function sendWebhook(payload: Record<string, unknown>): Promise<Response> {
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
      d1Databases: { DB: 'test-wallet-receipts-db' },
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
    const pwHash = await hashPassword('NrisaReceipt#2026!');

    await db
      .prepare(
        `INSERT INTO users (id, phone, email, password_hash, full_name, roles_json, country_code, phone_verified_at, terms_accepted_at, terms_version, status)
         VALUES (?, ?, ?, ?, 'Issa Historique', '["client"]', 'BF', datetime('now'), datetime('now'), '2026.1', 'active')`,
      )
      .bind(
        `u_his_${suffix}`,
        `+226791${suffix.slice(0, 5).replace(/[^0-9]/g, '4').padEnd(5, '4')}`,
        `hist-${suffix}@nrisa.bf`,
        pwHash,
      )
      .run();

    await db
      .prepare(
        `INSERT INTO users (id, phone, email, password_hash, full_name, roles_json, country_code, phone_verified_at, terms_accepted_at, terms_version, status)
         VALUES (?, ?, ?, ?, 'Autre Client', '["client"]', 'BF', datetime('now'), datetime('now'), '2026.1', 'active')`,
      )
      .bind(
        `u_oth_${suffix}`,
        `+226792${suffix.slice(0, 5).replace(/[^0-9]/g, '5').padEnd(5, '5')}`,
        `other-${suffix}@nrisa.bf`,
        pwHash,
      )
      .run();
  });

  it('retourne l’historique unifié (confirmées, en attente, échouées), supporte les filtres/recherche/pagination et délivre des reçus officiels JSON et texte isolés par utilisateur', async () => {
    const token = await loginAs(`hist-${suffix}@nrisa.bf`, '196.28.140.1');
    const otherToken = await loginAs(`other-${suffix}@nrisa.bf`, '196.28.140.2');

    // 1. Définir un code PIN
    const pinRes = await app.request(
      '/v1/wallet/pin',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({
          currentPassword: 'NrisaReceipt#2026!',
          pin: '6194',
          confirmPin: '6194',
        }),
      },
      createEnv(),
    );
    expect(pinRes.status).toBe(201);

    // 2. Recharge 1 : confirmée (10 000 XOF + 150 frais)
    const topup1Res = await app.request(
      '/v1/wallet/topups',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ method: 'mobile_money', amount: 10_000, phone: '+22670112233' }),
      },
      createEnv(),
    );
    const topup1 = ((await topup1Res.json()) as {
      topup: { id: string; providerReference: string };
    }).topup;
    const wh1 = await sendWebhook({
      eventId: `evt_r1_${suffix}`,
      eventType: 'payment.succeeded',
      providerReference: topup1.providerReference,
      amount: 10_000,
      currency: 'XOF',
    });
    expect(wh1.status).toBe(200);
    const topup1LedgerId = ((await wh1.json()) as { ledgerEntryId: string }).ledgerEntryId;

    // 3. Recharge 2 : échouée (4 000 XOF)
    const topup2Res = await app.request(
      '/v1/wallet/topups',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ method: 'card', amount: 4000 }),
      },
      createEnv(),
    );
    const topup2 = ((await topup2Res.json()) as {
      topup: { id: string; providerReference: string };
    }).topup;
    await sendWebhook({
      eventId: `evt_r2_${suffix}`,
      eventType: 'payment.failed',
      providerReference: topup2.providerReference,
      amount: 4000,
      currency: 'XOF',
      failureReason: 'Carte refusée par la banque',
    });

    // 4. Recharge 3 : restée en attente (2 500 XOF)
    const topup3Res = await app.request(
      '/v1/wallet/topups',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ method: 'mobile_money', amount: 2500, phone: '+22670112233' }),
      },
      createEnv(),
    );
    const topup3 = ((await topup3Res.json()) as { topup: { id: string } }).topup;

    // 5. Paiement portefeuille confirmé (3 500 XOF)
    const payRes = await app.request(
      '/v1/wallet/payments',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({
          amount: 3500,
          pin: '6194',
          referenceType: 'order',
          referenceId: `ord_rec_${suffix}`,
          description: 'Achat manuel de droit constitutionnel',
        }),
      },
      createEnv(),
    );
    expect(payRes.status).toBe(201);
    const payLedgerId = ((await payRes.json()) as { entry: { id: string } }).entry.id;

    // 6. GET /v1/wallet/operations : doit retourner les 4 opérations (2 confirmées + 1 échouée + 1 en attente)
    const allOpsRes = await app.request(
      '/v1/wallet/operations?limit=2&offset=0',
      { method: 'GET', headers: { Authorization: `Bearer ${token}` } },
      createEnv(),
    );
    expect(allOpsRes.status).toBe(200);
    const allOpsJson = (await allOpsRes.json()) as {
      total: number;
      hasMore: boolean;
      operations: Array<{ id: string; status: string; receiptNumber: string }>;
    };
    expect(allOpsJson.total).toBe(4);
    expect(allOpsJson.hasMore).toBe(true);
    expect(allOpsJson.operations.length).toBe(2);
    expect(allOpsJson.operations[0]!.receiptNumber).toMatch(/^NRISA-\d{8}-[A-Z0-9]{8}$/);

    // Filtre par statut = failed
    const failedOpsRes = await app.request(
      '/v1/wallet/operations?status=failed',
      { method: 'GET', headers: { Authorization: `Bearer ${token}` } },
      createEnv(),
    );
    expect(failedOpsRes.status).toBe(200);
    const failedJson = (await failedOpsRes.json()) as {
      total: number;
      operations: Array<{ id: string; status: string; failureReason: string | null }>;
    };
    expect(failedJson.total).toBe(1);
    expect(failedJson.operations[0]).toMatchObject({
      id: topup2.id,
      status: 'failed',
      failureReason: 'Carte refusée par la banque',
    });

    // Filtre par statut = pending
    const pendingOpsRes = await app.request(
      '/v1/wallet/operations?status=pending',
      { method: 'GET', headers: { Authorization: `Bearer ${token}` } },
      createEnv(),
    );
    expect(pendingOpsRes.status).toBe(200);
    expect(((await pendingOpsRes.json()) as { operations: Array<{ id: string }> }).operations[0]?.id).toBe(
      topup3.id,
    );

    // Recherche texte sur description du paiement
    const searchRes = await app.request(
      '/v1/wallet/operations?q=constitutionnel',
      { method: 'GET', headers: { Authorization: `Bearer ${token}` } },
      createEnv(),
    );
    expect(searchRes.status).toBe(200);
    const searchJson = (await searchRes.json()) as {
      total: number;
      operations: Array<{ id: string; entryType: string }>;
    };
    expect(searchJson.total).toBe(1);
    expect(searchJson.operations[0]).toMatchObject({ id: payLedgerId, entryType: 'payment' });

    // 7. Reçu officiel JSON pour le paiement confirmé -> balanceAfter exact = 6 500 XOF
    const payReceiptRes = await app.request(
      `/v1/wallet/operations/${payLedgerId}/receipt`,
      { method: 'GET', headers: { Authorization: `Bearer ${token}` } },
      createEnv(),
    );
    expect(payReceiptRes.status).toBe(200);
    const { receipt: payReceipt } = (await payReceiptRes.json()) as {
      receipt: {
        receiptNumber: string;
        verificationHash: string;
        balanceAfter: number | null;
        accountHolder: { fullName: string };
        operation: { id: string; amount: number; description: string };
        printableText: string;
      };
    };
    expect(payReceipt.receiptNumber).toMatch(/^NRISA-\d{8}-[A-Z0-9]{8}$/);
    expect(payReceipt.verificationHash).toMatch(/^[A-F0-9]{16}$/);
    expect(payReceipt.balanceAfter).toBe(6500);
    expect(payReceipt.accountHolder.fullName).toBe('Issa Historique');
    expect(payReceipt.operation.description).toBe('Achat manuel de droit constitutionnel');
    expect(payReceipt.printableText).toContain(payReceipt.receiptNumber);
    expect(payReceipt.printableText).toContain(payReceipt.verificationHash);

    // Reçu accessible aussi par l'ID de payment_transaction (topup1.id) pour une recharge confirmée -> résout l'entrée ledger (solde après = 10 000)
    const topup1ReceiptRes = await app.request(
      `/v1/wallet/operations/${topup1.id}/receipt`,
      { method: 'GET', headers: { Authorization: `Bearer ${token}` } },
      createEnv(),
    );
    expect(topup1ReceiptRes.status).toBe(200);
    const { receipt: topup1Receipt } = (await topup1ReceiptRes.json()) as {
      receipt: {
        balanceAfter: number | null;
        operation: { id: string; feeAmount: number; totalAmount: number };
      };
    };
    expect(topup1Receipt.operation.id).toBe(topup1LedgerId);
    expect(topup1Receipt.operation.feeAmount).toBe(150);
    expect(topup1Receipt.operation.totalAmount).toBe(10_150);
    expect(topup1Receipt.balanceAfter).toBe(10_000);

    // Reçu texte téléchargeable (?format=text) pour une opération échouée (balanceAfter = null)
    const textReceiptRes = await app.request(
      `/v1/wallet/operations/${topup2.id}/receipt?format=text`,
      { method: 'GET', headers: { Authorization: `Bearer ${token}` } },
      createEnv(),
    );
    expect(textReceiptRes.status).toBe(200);
    expect(textReceiptRes.headers.get('content-type')).toContain('text/plain');
    expect(textReceiptRes.headers.get('content-disposition')).toContain('attachment; filename="recu-NRISA-');
    const textBody = await textReceiptRes.text();
    expect(textBody).toContain('Carte refusée par la banque');
    expect(textBody).toContain('Échouée');

    // 8. Isolation stricte : un autre utilisateur NE PEUT PAS lire le reçu d'Issa -> 404 OPERATION_NOT_FOUND
    const crossUserRes = await app.request(
      `/v1/wallet/operations/${payLedgerId}/receipt`,
      { method: 'GET', headers: { Authorization: `Bearer ${otherToken}` } },
      createEnv(),
    );
    expect(crossUserRes.status).toBe(404);
    expect(((await crossUserRes.json()) as { error: { code: string } }).error.code).toBe(
      'OPERATION_NOT_FOUND',
    );
  });
});
