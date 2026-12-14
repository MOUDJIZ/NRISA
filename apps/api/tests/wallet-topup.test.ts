import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { Miniflare } from 'miniflare';
import { resolve } from 'node:path';
import { createApp } from '../src/app';
import { hashPassword } from '../src/lib/crypto';
import { signPaymentWebhookPayload } from '../src/lib/payment-aggregator';
import { updateSettingValue } from '../src/lib/settings';
import type { EnvBindings } from '../src/types/env';
import { applyAllMigrations, applySqlFile } from './helpers/d1';

describe('Portefeuille — Recharge Mobile Money & Carte + Webhooks signés (Étape 5.2)', () => {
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
        body: JSON.stringify({ identifier, password: 'NrisaTopup#2026!' }),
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
      d1Databases: { DB: 'test-wallet-topup-db' },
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
    const pwHash = await hashPassword('NrisaTopup#2026!');

    await db
      .prepare(
        `INSERT INTO users (id, phone, email, password_hash, full_name, roles_json, country_code, phone_verified_at, terms_accepted_at, terms_version, status)
         VALUES (?, ?, ?, ?, 'Client Recharge', '["client"]', 'BF', datetime('now'), datetime('now'), '2026.1', 'active')`,
      )
      .bind(
        `u_top_${suffix}`,
        `+226761${suffix.slice(0, 5).replace(/[^0-9]/g, '1').padEnd(5, '1')}`,
        `topup-${suffix}@nrisa.bf`,
        pwHash,
      )
      .run();
  });

  it('initie une recharge Mobile Money et Carte, bloque toute donnée de carte, vérifie la signature HMAC et crédite uniquement sur webhook valide', async () => {
    const token = await loginAs(`topup-${suffix}@nrisa.bf`, '196.28.110.1');

    // 1. Récupération des moyens actifs pour BF
    const methodsRes = await app.request(
      '/v1/wallet/payment-methods',
      { method: 'GET', headers: { Authorization: `Bearer ${token}` } },
      createEnv(),
    );
    expect(methodsRes.status).toBe(200);
    const methodsJson = (await methodsRes.json()) as {
      minTopupAmount: number;
      methods: Array<{ id: string; enabled: boolean; feePercent: number }>;
    };
    expect(methodsJson.minTopupAmount).toBe(500);
    expect(methodsJson.methods.find((m) => m.id === 'mobile_money')).toMatchObject({
      enabled: true,
      feePercent: 1.5,
    });
    expect(methodsJson.methods.find((m) => m.id === 'card')).toMatchObject({
      enabled: true,
      feePercent: 2.5,
    });

    // 2. Sécurité PCI : toute tentative d'envoi de données de carte est immédiatement rejetée (400 CARD_DATA_FORBIDDEN)
    const cardLeakRes = await app.request(
      '/v1/wallet/topups',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({
          method: 'card',
          amount: 5000,
          cardNumber: '4242424242424242',
          cvv: '123',
        }),
      },
      createEnv(),
    );
    expect(cardLeakRes.status).toBe(400);
    expect(((await cardLeakRes.json()) as { error: { code: string } }).error.code).toBe(
      'CARD_DATA_FORBIDDEN',
    );

    // 3. Montant inférieur au minimum -> 400 AMOUNT_BELOW_MINIMUM
    const lowRes = await app.request(
      '/v1/wallet/topups',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ method: 'mobile_money', amount: 200, phone: '+22670112233' }),
      },
      createEnv(),
    );
    expect(lowRes.status).toBe(400);
    expect(((await lowRes.json()) as { error: { code: string } }).error.code).toBe(
      'AMOUNT_BELOW_MINIMUM',
    );

    // 4. Initiation Mobile Money (10 000 XOF + 1.5% = 150 XOF frais -> 10 150 XOF total)
    const initRes = await app.request(
      '/v1/wallet/topups',
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
          'Idempotency-Key': `client_idk_${suffix}`,
        },
        body: JSON.stringify({ method: 'mobile_money', amount: 10000, phone: '+22670112233' }),
      },
      createEnv(),
    );
    expect(initRes.status).toBe(201);
    const { topup } = (await initRes.json()) as {
      topup: {
        id: string;
        status: string;
        amount: number;
        feeAmount: number;
        totalCharged: number;
        providerReference: string;
        checkoutUrl: string;
      };
    };
    expect(topup).toMatchObject({
      status: 'pending',
      amount: 10000,
      feeAmount: 150,
      totalCharged: 10150,
    });
    expect(topup.providerReference).toMatch(/^agg_mm_/);

    // Rejeu idempotent côté client -> 200 même transaction
    const replayInitRes = await app.request(
      '/v1/wallet/topups',
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
          'Idempotency-Key': `client_idk_${suffix}`,
        },
        body: JSON.stringify({ method: 'mobile_money', amount: 10000, phone: '+22670112233' }),
      },
      createEnv(),
    );
    expect(replayInitRes.status).toBe(200);
    expect(((await replayInitRes.json()) as { topup: { id: string } }).topup.id).toBe(topup.id);

    // Le portefeuille NE DOIT PAS être crédité avant le webhook
    const beforeWallet = (await (
      await app.request(
        '/v1/wallet',
        { method: 'GET', headers: { Authorization: `Bearer ${token}` } },
        createEnv(),
      )
    ).json()) as { wallet: { balance: number } };
    expect(beforeWallet.wallet.balance).toBe(0);

    // 5. Webhook avec mauvaise signature -> 401 INVALID_WEBHOOK_SIGNATURE
    const webhookPayload = JSON.stringify({
      eventId: `evt_ok_${suffix}`,
      eventType: 'payment.succeeded',
      providerReference: topup.providerReference,
      amount: 10000,
      currency: 'XOF',
    });
    const badSigRes = await app.request(
      '/v1/webhooks/payments',
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-NRISA-Timestamp': String(Math.floor(Date.now() / 1000)),
          'X-NRISA-Signature': `v1=${'0'.repeat(64)}`,
        },
        body: webhookPayload,
      },
      createEnv(),
    );
    expect(badSigRes.status).toBe(401);

    // Webhook avec timestamp trop ancien (> 5 min) -> 401
    const oldTs = Math.floor(Date.now() / 1000) - 600;
    const expiredSig = await signPaymentWebhookPayload(webhookPayload, webhookSecret, oldTs);
    const oldRes = await app.request(
      '/v1/webhooks/payments',
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-NRISA-Timestamp': expiredSig.timestamp,
          'X-NRISA-Signature': expiredSig.signature,
        },
        body: webhookPayload,
      },
      createEnv(),
    );
    expect(oldRes.status).toBe(401);

    // 6. Webhook signé avec montant falsifié -> 400 WEBHOOK_AMOUNT_MISMATCH
    const tamperedPayload = JSON.stringify({
      eventId: `evt_tamper_${suffix}`,
      eventType: 'payment.succeeded',
      providerReference: topup.providerReference,
      amount: 999999,
      currency: 'XOF',
    });
    const tamperSig = await signPaymentWebhookPayload(tamperedPayload, webhookSecret);
    const tamperRes = await app.request(
      '/v1/webhooks/payments',
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-NRISA-Timestamp': tamperSig.timestamp,
          'X-NRISA-Signature': tamperSig.signature,
        },
        body: tamperedPayload,
      },
      createEnv(),
    );
    expect(tamperRes.status).toBe(400);
    expect(((await tamperRes.json()) as { error: { code: string } }).error.code).toBe(
      'WEBHOOK_AMOUNT_MISMATCH',
    );

    // 7. Webhook signé valide -> crédite le portefeuille dans ledger_entries
    const validSig = await signPaymentWebhookPayload(webhookPayload, webhookSecret);
    const okWebhookRes = await app.request(
      '/v1/webhooks/payments',
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-NRISA-Timestamp': validSig.timestamp,
          'X-NRISA-Signature': validSig.signature,
        },
        body: webhookPayload,
      },
      createEnv(),
    );
    expect(okWebhookRes.status).toBe(200);
    const okWebhookJson = (await okWebhookRes.json()) as {
      status: string;
      transactionStatus: string;
      balanceAfter: number;
    };
    expect(okWebhookJson).toMatchObject({
      status: 'processed',
      transactionStatus: 'succeeded',
      balanceAfter: 10000,
    });

    // 8. Rejeu du même webhook -> duplicate, solde toujours 10 000 (aucun double crédit)
    const dupWebhookRes = await app.request(
      '/v1/webhooks/payments',
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-NRISA-Timestamp': validSig.timestamp,
          'X-NRISA-Signature': validSig.signature,
        },
        body: webhookPayload,
      },
      createEnv(),
    );
    expect(dupWebhookRes.status).toBe(200);
    expect(((await dupWebhookRes.json()) as { status: string }).status).toBe('duplicate');

    // Solde portefeuille confirmé = 10 000 XOF et statut topup = succeeded
    const afterWallet = (await (
      await app.request(
        '/v1/wallet',
        { method: 'GET', headers: { Authorization: `Bearer ${token}` } },
        createEnv(),
      )
    ).json()) as { wallet: { balance: number; entriesCount: number } };
    expect(afterWallet.wallet).toMatchObject({ balance: 10000, entriesCount: 1 });

    const topupStatusRes = await app.request(
      `/v1/wallet/topups/${topup.id}`,
      { method: 'GET', headers: { Authorization: `Bearer ${token}` } },
      createEnv(),
    );
    expect(topupStatusRes.status).toBe(200);
    expect(((await topupStatusRes.json()) as { topup: { status: string } }).topup.status).toBe(
      'succeeded',
    );
  });

  it('gère la recharge par carte en échec et respecte la désactivation d’un moyen dans les paramètres admin', async () => {
    const token = await loginAs(`topup-${suffix}@nrisa.bf`, '196.28.110.2');

    // Initiation par carte (4 000 XOF + 2.5% = 100 XOF frais -> 4 100 XOF total)
    const cardInitRes = await app.request(
      '/v1/wallet/topups',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ method: 'card', amount: 4000 }),
      },
      createEnv(),
    );
    expect(cardInitRes.status).toBe(201);
    const { topup } = (await cardInitRes.json()) as {
      topup: { id: string; feeAmount: number; totalCharged: number; providerReference: string };
    };
    expect(topup.feeAmount).toBe(100);
    expect(topup.totalCharged).toBe(4100);

    // Webhook payment.failed signé -> statut failed, solde reste 0
    const failBody = JSON.stringify({
      eventId: `evt_fail_${suffix}`,
      eventType: 'payment.failed',
      providerReference: topup.providerReference,
      amount: 4100,
      currency: 'XOF',
      failureReason: '3DS refusé par la banque émettrice',
    });
    const failSig = await signPaymentWebhookPayload(failBody, webhookSecret);
    const failRes = await app.request(
      '/v1/webhooks/payments',
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-NRISA-Timestamp': failSig.timestamp,
          'X-NRISA-Signature': failSig.signature,
        },
        body: failBody,
      },
      createEnv(),
    );
    expect(failRes.status).toBe(200);
    expect(((await failRes.json()) as { transactionStatus: string }).transactionStatus).toBe(
      'failed',
    );

    const walletAfterFail = (await (
      await app.request(
        '/v1/wallet',
        { method: 'GET', headers: { Authorization: `Bearer ${token}` } },
        createEnv(),
      )
    ).json()) as { wallet: { balance: number } };
    expect(walletAfterFail.wallet.balance).toBe(0);

    // Désactiver card dans payments.methods -> 403 PAYMENT_METHOD_DISABLED
    await updateSettingValue(createEnv(), {
      key: 'payments.methods',
      adminId: `u_top_${suffix}`,
      rawValue: {
        BF: {
          mobile_money: { enabled: true, feePercent: 1.5 },
          card: { enabled: false, feePercent: 2.5 },
          wallet: { enabled: true, feePercent: 0 },
        },
      },
    });
    const disabledRes = await app.request(
      '/v1/wallet/topups',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ method: 'card', amount: 4000 }),
      },
      createEnv(),
    );
    expect(disabledRes.status).toBe(403);
    expect(((await disabledRes.json()) as { error: { code: string } }).error.code).toBe(
      'PAYMENT_METHOD_DISABLED',
    );

    // Restaurer la config par défaut
    await updateSettingValue(createEnv(), {
      key: 'payments.methods',
      adminId: `u_top_${suffix}`,
      rawValue: {
        BF: {
          mobile_money: { enabled: true, feePercent: 1.5 },
          card: { enabled: true, feePercent: 2.5 },
          wallet: { enabled: true, feePercent: 0 },
        },
      },
    });
  });
});
