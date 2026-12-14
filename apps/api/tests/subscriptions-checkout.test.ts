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
import { signPaymentWebhookPayload } from '../src/lib/payment-aggregator';
import type { EnvBindings } from '../src/types/env';
import { applyAllMigrations, applySqlFile } from './helpers/d1';

describe('Abonnements — Souscription par portefeuille ou paiement direct et activation immédiate (Étape 6.2)', () => {
  let mf: Miniflare;
  let db: D1Database;
  let kv: KVNamespace;
  let r2: R2Bucket;
  let app: ReturnType<typeof createApp>;
  let suffix = '';

  const jwtSecret = 'test-nrisa-jwt-access-secret-minimum-32-chars';
  const webhookSecret = 'test-nrisa-sub-webhook-hmac-secret-32-chars';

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
        body: JSON.stringify({ identifier, password: 'NrisaSub#2026!' }),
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
      d1Databases: { DB: 'test-subscriptions-checkout-db' },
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
    const pwHash = await hashPassword('NrisaSub#2026!');

    await db
      .prepare(
        `INSERT INTO users (id, phone, email, password_hash, full_name, roles_json, country_code, phone_verified_at, terms_accepted_at, terms_version, status)
         VALUES
           (?, ?, ?, ?, 'Client Abo Portefeuille', '["client"]', 'BF', datetime('now'), datetime('now'), '2026.1', 'active'),
           (?, ?, ?, ?, 'Client Abo Direct', '["client"]', 'BF', datetime('now'), datetime('now'), '2026.1', 'active')`,
      )
      .bind(
        `u_subw_${suffix}`,
        `+226751${suffix.slice(0, 5).replace(/[^0-9]/g, '1').padEnd(5, '1')}`,
        `subw-${suffix}@nrisa.bf`,
        pwHash,
        `u_subd_${suffix}`,
        `+226752${suffix.slice(0, 5).replace(/[^0-9]/g, '2').padEnd(5, '2')}`,
        `subd-${suffix}@nrisa.bf`,
        pwHash,
      )
      .run();
  });

  it('active immédiatement un abonnement payé par portefeuille (protégé par PIN), garantit l’idempotence et permet le réglage du renouvellement auto', async () => {
    const userId = `u_subw_${suffix}`;
    const wallet = await ensureUserWallet(createEnv(), userId);
    await appendLedgerEntry(db, {
      walletId: wallet.id,
      entryType: 'topup',
      direction: 'credit',
      amount: 10_000,
      currency: 'XOF',
      referenceType: 'seed',
      referenceId: `seed_${suffix}`,
      idempotencyKey: `seed_${suffix}`,
    });

    const token = await loginAs(`subw-${suffix}@nrisa.bf`, '196.28.190.1');

    // Définir PIN de paiement
    const pinRes = await app.request(
      '/v1/wallet/pin',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({
          currentPassword: 'NrisaSub#2026!',
          pin: '5831',
          confirmPin: '5831',
        }),
      },
      createEnv(),
    );
    expect(pinRes.status).toBe(201);

    // Souscription formule mensuelle BF (2 500 XOF) par portefeuille -> activation immédiate
    const subRes = await app.request(
      '/v1/subscriptions/subscribe',
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
          'Idempotency-Key': `sub_w_${suffix}`,
        },
        body: JSON.stringify({
          planId: 'plan_bf_monthly',
          paymentMethod: 'wallet',
          pin: '5831',
          autoRenew: true,
        }),
      },
      createEnv(),
    );
    expect(subRes.status).toBe(201);
    const subJson = (await subRes.json()) as {
      activated: boolean;
      balanceAfter: number;
      subscription: { id: string; status: string; autoRenew: boolean; pricePaid: number };
    };
    expect(subJson.activated).toBe(true);
    expect(subJson.balanceAfter).toBe(7500);
    expect(subJson.subscription).toMatchObject({
      status: 'active',
      autoRenew: true,
      pricePaid: 2500,
    });

    // Rejeu idempotent -> 200 même abonnement, solde toujours 7 500
    const replayRes = await app.request(
      '/v1/subscriptions/subscribe',
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
          'Idempotency-Key': `sub_w_${suffix}`,
        },
        body: JSON.stringify({
          planId: 'plan_bf_monthly',
          paymentMethod: 'wallet',
          pin: '5831',
          autoRenew: true,
        }),
      },
      createEnv(),
    );
    expect(replayRes.status).toBe(200);
    expect(((await replayRes.json()) as { subscription: { id: string } }).subscription.id).toBe(
      subJson.subscription.id,
    );

    // Désactivation du renouvellement automatique
    const toggleRes = await app.request(
      `/v1/subscriptions/${subJson.subscription.id}/auto-renew`,
      {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ autoRenew: false }),
      },
      createEnv(),
    );
    expect(toggleRes.status).toBe(200);
    expect(((await toggleRes.json()) as { subscription: { autoRenew: boolean } }).subscription.autoRenew).toBe(
      false,
    );

    // GET /v1/subscriptions/me confirme l'accès actif
    const meRes = await app.request(
      '/v1/subscriptions/me',
      { method: 'GET', headers: { Authorization: `Bearer ${token}` } },
      createEnv(),
    );
    expect(meRes.status).toBe(200);
    expect(await meRes.json()).toMatchObject({
      hasActiveAccess: true,
      activeSubscription: { id: subJson.subscription.id, status: 'active', autoRenew: false },
    });

    const integrity = await verifyWalletLedgerIntegrity(db, wallet.id);
    expect(integrity.valid).toBe(true);
    expect(integrity.sqlBalance).toBe(7500);
  });

  it('gère la souscription directe Mobile Money / Carte (activation immédiate sur webhook signé sans créditer le portefeuille) et l’essai gratuit unique', async () => {
    const token = await loginAs(`subd-${suffix}@nrisa.bf`, '196.28.190.2');

    // 1. Sécurité PCI : refus des données de carte sur souscription directe
    const pciRes = await app.request(
      '/v1/subscriptions/subscribe',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({
          planId: 'plan_bf_monthly',
          paymentMethod: 'card',
          cardNumber: '4242424242424242',
        }),
      },
      createEnv(),
    );
    expect(pciRes.status).toBe(400);
    expect(((await pciRes.json()) as { error: { code: string } }).error.code).toBe(
      'CARD_DATA_FORBIDDEN',
    );

    // 2. Souscription directe Mobile Money (2 500 XOF + 1.5% = 38 XOF -> 2 538 XOF)
    const initRes = await app.request(
      '/v1/subscriptions/subscribe',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({
          planId: 'plan_bf_monthly',
          paymentMethod: 'mobile_money',
          phone: '+22670112233',
          autoRenew: true,
        }),
      },
      createEnv(),
    );
    expect(initRes.status).toBe(201);
    const initJson = (await initRes.json()) as {
      activated: boolean;
      paymentTransaction: { id: string; providerReference: string; totalCharged: number };
    };
    expect(initJson.activated).toBe(false);
    expect(initJson.paymentTransaction.totalCharged).toBe(2538);

    // Avant le webhook : aucun accès actif
    const beforeMe = (await (
      await app.request(
        '/v1/subscriptions/me',
        { method: 'GET', headers: { Authorization: `Bearer ${token}` } },
        createEnv(),
      )
    ).json()) as { hasActiveAccess: boolean };
    expect(beforeMe.hasActiveAccess).toBe(false);

    // 3. Webhook payment.succeeded signé -> active immédiatement l'abonnement (sans créditer le portefeuille)
    const whRes = await sendWebhook({
      eventId: `evt_sub_ok_${suffix}`,
      eventType: 'payment.succeeded',
      providerReference: initJson.paymentTransaction.providerReference,
      amount: 2500,
      currency: 'XOF',
    });
    expect(whRes.status).toBe(200);
    const whJson = (await whRes.json()) as {
      status: string;
      subscriptionId: string;
      subscriptionStatus: string;
    };
    expect(whJson.status).toBe('processed');
    expect(whJson.subscriptionStatus).toBe('active');

    // Doublon webhook avec un autre eventId -> duplicate, 1 seul abonnement créé
    const dupWhRes = await sendWebhook({
      eventId: `evt_sub_dup_${suffix}`,
      eventType: 'payment.succeeded',
      providerReference: initJson.paymentTransaction.providerReference,
      amount: 2500,
      currency: 'XOF',
    });
    expect(dupWhRes.status).toBe(200);
    expect(((await dupWhRes.json()) as { status: string }).status).toBe('duplicate');

    // Vérification via GET /v1/subscriptions/payments/:id
    const checkPayRes = await app.request(
      `/v1/subscriptions/payments/${initJson.paymentTransaction.id}`,
      { method: 'GET', headers: { Authorization: `Bearer ${token}` } },
      createEnv(),
    );
    expect(checkPayRes.status).toBe(200);
    expect(await checkPayRes.json()).toMatchObject({
      activated: true,
      subscriptionId: whJson.subscriptionId,
      subscriptionStatus: 'active',
    });

    // Solde portefeuille reste à 0 (paiement direct ≠ recharge)
    const walletAfter = (await (
      await app.request(
        '/v1/wallet',
        { method: 'GET', headers: { Authorization: `Bearer ${token}` } },
        createEnv(),
      )
    ).json()) as { wallet: { balance: number } };
    expect(walletAfter.wallet.balance).toBe(0);

    // 4. Essai gratuit unique : 1er essai -> 201 active, 2e essai -> 409 TRIAL_ALREADY_USED
    const trialPlanId = `plan_trial_${suffix}`;
    await db
      .prepare(
        `INSERT INTO plans (id, code, name, billing_period, duration_days, price_amount, currency, country_code, is_active)
         VALUES (?, ?, 'Essai 7j', 'trial', 7, 0, 'XOF', 'BF', 1)`,
      )
      .bind(trialPlanId, `TRIAL_${suffix}`.toUpperCase())
      .run();

    const trial1 = await app.request(
      '/v1/subscriptions/subscribe',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ planId: trialPlanId, paymentMethod: 'free_trial' }),
      },
      createEnv(),
    );
    expect(trial1.status).toBe(201);
    expect(((await trial1.json()) as { activated: boolean }).activated).toBe(true);

    const trial2 = await app.request(
      '/v1/subscriptions/subscribe',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ planId: trialPlanId, paymentMethod: 'free_trial' }),
      },
      createEnv(),
    );
    expect(trial2.status).toBe(409);
    expect(((await trial2.json()) as { error: { code: string } }).error.code).toBe(
      'TRIAL_ALREADY_USED',
    );
  });
});
