import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { Miniflare } from 'miniflare';
import { resolve } from 'node:path';
import { createApp } from '../src/app';
import { hashPassword } from '../src/lib/crypto';
import { ensureUserWallet, verifyWalletLedgerIntegrity } from '../src/lib/ledger';
import {
  signPaymentWebhookPayload,
  type PaymentAggregator,
} from '../src/lib/payment-aggregator';
import type { EnvBindings } from '../src/types/env';
import { applyAllMigrations, applySqlFile } from './helpers/d1';

describe('Portefeuille — Protection anti-double crédit, paiements en échec et doublons webhook (Étape 5.3)', () => {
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

  async function loginAs(
    targetApp: ReturnType<typeof createApp>,
    identifier: string,
    ip: string,
  ): Promise<string> {
    const res = await targetApp.request(
      '/v1/auth/login',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': ip },
        body: JSON.stringify({ identifier, password: 'NrisaResilience#2026!' }),
      },
      createEnv(),
    );
    expect(res.status).toBe(200);
    return ((await res.json()) as { accessToken: string }).accessToken;
  }

  async function sendSignedWebhook(
    payloadObj: Record<string, unknown>,
    envOverrides: Partial<EnvBindings> = {},
  ): Promise<Response> {
    const rawBody = JSON.stringify(payloadObj);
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
      createEnv(envOverrides),
    );
  }

  beforeAll(async () => {
    mf = new Miniflare({
      modules: true,
      script: 'export default { fetch() { return new Response("ok"); } }',
      d1Databases: { DB: 'test-payment-resilience-db' },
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
    const pwHash = await hashPassword('NrisaResilience#2026!');

    await db
      .prepare(
        `INSERT INTO users (id, phone, email, password_hash, full_name, roles_json, country_code, phone_verified_at, terms_accepted_at, terms_version, status)
         VALUES (?, ?, ?, ?, 'Client Résilience', '["client"]', 'BF', datetime('now'), datetime('now'), '2026.1', 'active')`,
      )
      .bind(
        `u_res_${suffix}`,
        `+226771${suffix.slice(0, 5).replace(/[^0-9]/g, '2').padEnd(5, '2')}`,
        `resilience-${suffix}@nrisa.bf`,
        pwHash,
      )
      .run();
  });

  it('empêche tout double crédit sous rafales concurrentes (même eventId et eventId différents) et détecte un rejeu falsifié', async () => {
    const userId = `u_res_${suffix}`;
    const token = await loginAs(app, `resilience-${suffix}@nrisa.bf`, '196.28.120.1');

    // 1. Rafale concurrente côté client avec même Idempotency-Key -> 1 seule transaction créée
    const clientKey = `burst_client_${suffix}`;
    const initResponses = await Promise.all(
      Array.from({ length: 4 }, () =>
        app.request(
          '/v1/wallet/topups',
          {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Authorization: `Bearer ${token}`,
              'Idempotency-Key': clientKey,
            },
            body: JSON.stringify({ method: 'mobile_money', amount: 7500, phone: '+22670112233' }),
          },
          createEnv(),
        ),
      ),
    );
    for (const res of initResponses) {
      expect([200, 201]).toContain(res.status);
    }
    const initBodies = await Promise.all(
      initResponses.map((r) => r.json() as Promise<{ topup: { id: string; providerReference: string } }>),
    );
    const uniqueTxIds = new Set(initBodies.map((b) => b.topup.id));
    expect(uniqueTxIds.size).toBe(1);
    const topup = initBodies[0]!.topup;

    // Conflit d'idempotence client (montant différent) -> 409 IDEMPOTENCY_CONFLICT
    const conflictInit = await app.request(
      '/v1/wallet/topups',
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
          'Idempotency-Key': clientKey,
        },
        body: JSON.stringify({ method: 'mobile_money', amount: 9000, phone: '+22670112233' }),
      },
      createEnv(),
    );
    expect(conflictInit.status).toBe(409);
    expect(((await conflictInit.json()) as { error: { code: string } }).error.code).toBe(
      'IDEMPOTENCY_CONFLICT',
    );

    // 2. Rafale simultanée de 5 webhooks payment.succeeded avec le MÊME eventId
    const sameEventPayload = {
      eventId: `evt_same_${suffix}`,
      eventType: 'payment.succeeded',
      providerReference: topup.providerReference,
      amount: 7500,
      currency: 'XOF',
    };
    const sameEventResponses = await Promise.all(
      Array.from({ length: 5 }, () => sendSignedWebhook(sameEventPayload)),
    );
    for (const res of sameEventResponses) {
      expect(res.status).toBe(200);
    }
    const sameEventJsons = await Promise.all(
      sameEventResponses.map((r) => r.json() as Promise<{ status: string }>),
    );
    expect(sameEventJsons.filter((j) => j.status === 'processed').length).toBe(1);
    expect(sameEventJsons.filter((j) => j.status === 'duplicate').length).toBe(4);

    // 3. Rafale simultanée de 4 webhooks payment.succeeded avec des eventId DIFFÉRENTS sur la même transaction
    const diffEventResponses = await Promise.all(
      Array.from({ length: 4 }, (_, idx) =>
        sendSignedWebhook({
          eventId: `evt_diff_${idx}_${suffix}`,
          eventType: 'payment.succeeded',
          providerReference: topup.providerReference,
          amount: 7500,
          currency: 'XOF',
        }),
      ),
    );
    for (const res of diffEventResponses) {
      expect(res.status).toBe(200);
      const json = (await res.json()) as { status: string; transactionStatus: string };
      expect(json.status).toBe('duplicate');
      expect(json.transactionStatus).toBe('succeeded');
    }

    // 4. Rejeu du même eventId avec une charge utile différente -> 409 WEBHOOK_EVENT_CONFLICT
    const tamperedReplayRes = await sendSignedWebhook({
      eventId: `evt_same_${suffix}`,
      eventType: 'payment.succeeded',
      providerReference: topup.providerReference,
      amount: 8000,
      currency: 'XOF',
    });
    expect(tamperedReplayRes.status).toBe(409);
    expect(((await tamperedReplayRes.json()) as { error: { code: string } }).error.code).toBe(
      'WEBHOOK_EVENT_CONFLICT',
    );

    // 5. Solde exact = 7 500 XOF, exactement 1 écriture dans ledger_entries et 1 notification
    const wallet = await ensureUserWallet(createEnv(), userId);
    const integrity = await verifyWalletLedgerIntegrity(db, wallet.id);
    expect(integrity.valid).toBe(true);
    expect(integrity.sqlBalance).toBe(7500);
    expect(integrity.entriesCount).toBe(1);

    const notifCount = await db
      .prepare('SELECT COUNT(*) AS count FROM notifications WHERE user_id = ?')
      .bind(userId)
      .first<{ count: number }>();
    expect(notifCount?.count).toBe(1);

    const dupPreventedCount = await db
      .prepare(
        "SELECT COUNT(*) AS count FROM security_logs WHERE user_id = ? AND event_type = 'payment_webhook_duplicate_credit_prevented'",
      )
      .bind(userId)
      .first<{ count: number }>();
    expect(dupPreventedCount?.count).toBeGreaterThanOrEqual(4);
  });

  it('empêche la concurrence sur des eventId différents dès le premier crédit (aucun double crédit, 0 erreur 500)', async () => {
    const userId = `u_res_${suffix}`;
    const token = await loginAs(app, `resilience-${suffix}@nrisa.bf`, '196.28.120.2');

    const initRes = await app.request(
      '/v1/wallet/topups',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ method: 'card', amount: 6000 }),
      },
      createEnv(),
    );
    expect(initRes.status).toBe(201);
    const { topup } = (await initRes.json()) as {
      topup: { id: string; providerReference: string };
    };

    // 5 webhooks simultanés avec des eventId distincts alors que la transaction est encore pending
    const raceResponses = await Promise.all(
      Array.from({ length: 5 }, (_, i) =>
        sendSignedWebhook({
          eventId: `evt_race_${i}_${suffix}`,
          eventType: 'payment.succeeded',
          providerReference: topup.providerReference,
          amount: 6000,
          currency: 'XOF',
        }),
      ),
    );
    for (const res of raceResponses) {
      expect(res.status).toBe(200);
    }
    const raceJsons = await Promise.all(
      raceResponses.map((r) => r.json() as Promise<{ status: string }>),
    );
    expect(raceJsons.filter((j) => j.status === 'processed').length).toBe(1);
    expect(raceJsons.filter((j) => j.status === 'duplicate').length).toBe(4);

    const wallet = await ensureUserWallet(createEnv(), userId);
    const integrity = await verifyWalletLedgerIntegrity(db, wallet.id);
    expect(integrity.valid).toBe(true);
    expect(integrity.sqlBalance).toBe(6000);
    expect(integrity.entriesCount).toBe(1);
  });

  it('protège la machine à états (jamais de rétrogradation après succès, rejet de succès tardif après échec/expiration, réconciliation auto)', async () => {
    const userId = `u_res_${suffix}`;
    const token = await loginAs(app, `resilience-${suffix}@nrisa.bf`, '196.28.120.3');

    // A. Transaction réussie ne peut jamais être rétrogradée par failed / cancelled / expired
    const okInit = await app.request(
      '/v1/wallet/topups',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ method: 'mobile_money', amount: 5000, phone: '+22670112233' }),
      },
      createEnv(),
    );
    const okTopup = ((await okInit.json()) as { topup: { id: string; providerReference: string } })
      .topup;

    const okWebhook = await sendSignedWebhook({
      eventId: `evt_state_ok_${suffix}`,
      eventType: 'payment.succeeded',
      providerReference: okTopup.providerReference,
      amount: 5000,
      currency: 'XOF',
    });
    expect(okWebhook.status).toBe(200);

    for (const badEvent of ['payment.failed', 'payment.cancelled', 'payment.expired'] as const) {
      const downgradeRes = await sendSignedWebhook({
        eventId: `evt_downgrade_${badEvent}_${suffix}`,
        eventType: badEvent,
        providerReference: okTopup.providerReference,
        amount: 5000,
        currency: 'XOF',
      });
      expect(downgradeRes.status).toBe(200);
      expect(await downgradeRes.json()).toMatchObject({
        received: true,
        status: 'ignored',
        transactionStatus: 'succeeded',
      });
    }

    // B. Transaction expirée automatiquement + rejet de payment.succeeded tardif
    const expInit = await app.request(
      '/v1/wallet/topups',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ method: 'card', amount: 3000 }),
      },
      createEnv(),
    );
    const expTopup = ((await expInit.json()) as { topup: { id: string; providerReference: string } })
      .topup;

    // Forcer expires_at dans le passé pour simuler un dépassement de délai
    await db
      .prepare("UPDATE payment_transactions SET expires_at = datetime('now', '-5 minutes') WHERE id = ?")
      .bind(expTopup.id)
      .run();

    const getExpRes = await app.request(
      `/v1/wallet/topups/${expTopup.id}`,
      { method: 'GET', headers: { Authorization: `Bearer ${token}` } },
      createEnv(),
    );
    expect(getExpRes.status).toBe(200);
    const expBody = (await getExpRes.json()) as {
      topup: { status: string; failureReason: string | null };
    };
    expect(expBody.topup.status).toBe('expired');
    expect(expBody.topup.failureReason).toContain('Délai');

    // Filtre GET /v1/wallet/topups?status=expired
    const listExpRes = await app.request(
      '/v1/wallet/topups?status=expired',
      { method: 'GET', headers: { Authorization: `Bearer ${token}` } },
      createEnv(),
    );
    expect(listExpRes.status).toBe(200);
    const listExpJson = (await listExpRes.json()) as { topups: Array<{ id: string }> };
    expect(listExpJson.topups.some((t) => t.id === expTopup.id)).toBe(true);

    // Webhook payment.succeeded tardif sur la transaction expirée -> rejeté, aucun crédit
    const lateSuccessRes = await sendSignedWebhook({
      eventId: `evt_late_ok_${suffix}`,
      eventType: 'payment.succeeded',
      providerReference: expTopup.providerReference,
      amount: 3000,
      currency: 'XOF',
    });
    expect(lateSuccessRes.status).toBe(200);
    expect(await lateSuccessRes.json()).toMatchObject({
      received: true,
      status: 'rejected',
      reason: 'terminal_status_conflict',
      transactionStatus: 'expired',
    });

    const lateConflictLog = await db
      .prepare(
        "SELECT COUNT(*) AS count FROM security_logs WHERE user_id = ? AND event_type = 'payment_webhook_late_success_conflict'",
      )
      .bind(userId)
      .first<{ count: number }>();
    expect(lateConflictLog?.count).toBe(1);

    // Solde toujours strictement égal à 5 000 XOF (uniquement okTopup)
    const wallet = await ensureUserWallet(createEnv(), userId);
    const integrity = await verifyWalletLedgerIntegrity(db, wallet.id);
    expect(integrity.valid).toBe(true);
    expect(integrity.sqlBalance).toBe(5000);
  });

  it('gère les doublons d’échec, déclenche une alerte après échecs répétés, journalise les références inconnues et survit à une panne agrégateur', async () => {
    const userId = `u_res_${suffix}`;
    const token = await loginAs(app, `resilience-${suffix}@nrisa.bf`, '196.28.120.4');

    // 1. Webhook sur référence inconnue -> 404 + journal de sécurité
    const unknownRes = await sendSignedWebhook({
      eventId: `evt_unknown_${suffix}`,
      eventType: 'payment.failed',
      providerReference: `agg_missing_${suffix}`,
      amount: 1000,
      currency: 'XOF',
    });
    expect(unknownRes.status).toBe(404);
    const unknownLog = await db
      .prepare(
        "SELECT COUNT(*) AS count FROM security_logs WHERE event_type = 'payment_webhook_unknown_reference'",
      )
      .first<{ count: number }>();
    expect(unknownLog?.count).toBeGreaterThanOrEqual(1);

    // 2. Trois recharges échouées/annulées consécutives + doublon d'échec sur la 1ère
    const failRefs: string[] = [];
    for (let i = 0; i < 3; i++) {
      const res = await app.request(
        '/v1/wallet/topups',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
          body: JSON.stringify({ method: 'mobile_money', amount: 2000, phone: '+22670112233' }),
        },
        createEnv(),
      );
      expect(res.status).toBe(201);
      const { topup } = (await res.json()) as { topup: { providerReference: string } };
      failRefs.push(topup.providerReference);
    }

    const firstFail = await sendSignedWebhook({
      eventId: `evt_f0_${suffix}`,
      eventType: 'payment.failed',
      providerReference: failRefs[0]!,
      amount: 2000,
      currency: 'XOF',
      failureReason: 'Solde Mobile Money insuffisant',
    });
    expect(firstFail.status).toBe(200);
    expect(await firstFail.json()).toMatchObject({ status: 'processed', transactionStatus: 'failed' });

    // Doublon d'échec avec autre eventId sur la même transaction -> duplicate, pas de nouvelle notification
    const dupFail = await sendSignedWebhook({
      eventId: `evt_f0_dup_${suffix}`,
      eventType: 'payment.failed',
      providerReference: failRefs[0]!,
      amount: 2000,
      currency: 'XOF',
      failureReason: 'Solde Mobile Money insuffisant',
    });
    expect(dupFail.status).toBe(200);
    expect(await dupFail.json()).toMatchObject({ status: 'duplicate', transactionStatus: 'failed' });

    await sendSignedWebhook({
      eventId: `evt_f1_${suffix}`,
      eventType: 'payment.cancelled',
      providerReference: failRefs[1]!,
      amount: 2000,
      currency: 'XOF',
      failureReason: 'Annulé par l’utilisateur',
    });
    await sendSignedWebhook({
      eventId: `evt_f2_${suffix}`,
      eventType: 'payment.expired',
      providerReference: failRefs[2]!,
      amount: 2000,
      currency: 'XOF',
      failureReason: 'Expiration OTP opérateur',
    });

    // Exactement 3 notifications (pas 4 malgré le doublon d'échec)
    const notifCount = await db
      .prepare('SELECT COUNT(*) AS count FROM notifications WHERE user_id = ?')
      .bind(userId)
      .first<{ count: number }>();
    expect(notifCount?.count).toBe(3);

    // Alerte d'échecs répétés déclenchée
    const repeatedAlert = await db
      .prepare(
        "SELECT COUNT(*) AS count FROM security_logs WHERE user_id = ? AND event_type = 'payment_repeated_failures_alert'",
      )
      .bind(userId)
      .first<{ count: number }>();
    expect(repeatedAlert?.count).toBe(1);

    // 3. Panne de l'agrégateur lors de l'initiation -> 502 propre, aucune transaction orpheline, solde 0
    const brokenAggregator: PaymentAggregator = {
      async initiateTopup() {
        throw new Error('upstream gateway timeout 504');
      },
    };
    const brokenApp = createApp({ paymentAggregator: brokenAggregator });
    const brokenRes = await brokenApp.request(
      '/v1/wallet/topups',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ method: 'card', amount: 5000 }),
      },
      createEnv(),
    );
    expect(brokenRes.status).toBe(502);
    expect(((await brokenRes.json()) as { error: { code: string } }).error.code).toBe(
      'PAYMENT_AGGREGATOR_UNAVAILABLE',
    );

    const aggErrLog = await db
      .prepare(
        "SELECT COUNT(*) AS count FROM security_logs WHERE user_id = ? AND event_type = 'wallet_topup_aggregator_error'",
      )
      .bind(userId)
      .first<{ count: number }>();
    expect(aggErrLog?.count).toBe(1);

    const wallet = await ensureUserWallet(createEnv(), userId);
    const integrity = await verifyWalletLedgerIntegrity(db, wallet.id);
    expect(integrity.valid).toBe(true);
    expect(integrity.sqlBalance).toBe(0);
    expect(integrity.entriesCount).toBe(0);
  });
});
