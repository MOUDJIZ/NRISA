import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Miniflare } from 'miniflare';
import { resolve } from 'node:path';
import { createApp } from '../src/app';
import { hashPassword } from '../src/lib/crypto';
import { appendLedgerEntry, computeWalletBalance, ensureUserWallet } from '../src/lib/ledger';
import { signPaymentWebhookPayload } from '../src/lib/payment-aggregator';
import { updateSettingValue } from '../src/lib/settings';
import { computeTotpCode, encryptTotpSecret, generateTotpSecret } from '../src/lib/totp';
import type { EnvBindings } from '../src/types/env';
import { applyAllMigrations, applySqlFile } from './helpers/d1';

describe('Bloc A — Passerelles API de paiement & verrouillage mode manuel strict', () => {
  let mf: Miniflare;
  let db: D1Database;
  let kv: KVNamespace;
  let app: ReturnType<typeof createApp>;

  const jwtSecret = 'test-nrisa-bloc-a-jwt-secret-minimum-32-chars!';
  const totpKey = 'test-nrisa-bloc-a-totp-secret-minimum-32-chars!';
  const docsKey = 'test-nrisa-bloc-a-docs-secret-minimum-32-chars!';

  let superAdminToken = '';
  let financeToken = '';
  let moderatorToken = '';
  let clientToken = '';
  let sellerToken = '';

  function createEnv(): EnvBindings {
    return {
      DB: db,
      DOCS_BUCKET: {} as R2Bucket,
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
      DOCS_ENCRYPTION_SECRET: docsKey,
      OTP_PEPPER: 'test-nrisa-bloc-a-otp-pepper-32chars!',
    };
  }

  async function loginAdmin(email: string, totpSecret: string, ip: string): Promise<string> {
    const loginRes = await app.request(
      '/v1/admin/auth/login',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': ip },
        body: JSON.stringify({ identifier: email, password: 'NrisaBlocA#2026!' }),
      },
      createEnv(),
    );
    expect(loginRes.status).toBe(200);
    const { challengeToken } = (await loginRes.json()) as { challengeToken: string };
    const code = await computeTotpCode(totpSecret, Math.floor(Date.now() / 1000 / 30));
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

  async function loginUser(email: string, ip: string): Promise<string> {
    const res = await app.request(
      '/v1/auth/login',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': ip },
        body: JSON.stringify({ identifier: email, password: 'NrisaBlocA#2026!' }),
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
      d1Databases: { DB: 'test-bloc-a-db' },
      kvNamespaces: ['SETTINGS_KV'],
    });
    db = await mf.getD1Database('DB');
    kv = (await mf.getKVNamespace('SETTINGS_KV')) as unknown as KVNamespace;

    await applyAllMigrations(db, resolve(process.cwd(), 'migrations'));
    await applySqlFile(db, resolve(process.cwd(), 'seeds/0001_dev_seed.sql'));

    const pwHash = await hashPassword('NrisaBlocA#2026!');
    const superTotp = generateTotpSecret();
    const finTotp = generateTotpSecret();
    const modTotp = generateTotpSecret();

    const [superEnc, finEnc, modEnc] = await Promise.all([
      encryptTotpSecret(superTotp, totpKey),
      encryptTotpSecret(finTotp, totpKey),
      encryptTotpSecret(modTotp, totpKey),
    ]);

    await db
      .prepare(
        `INSERT INTO users (id, full_name, phone, email, password_hash, roles_json, admin_internal_role, country_code, phone_verified_at, terms_accepted_at, terms_version, totp_secret_enc, totp_enabled, status)
         VALUES
           ('ba_super', 'Super Admin BA', '+22670550001', 'super.ba@nrisa.bf', ?, '["client","admin"]', 'super_admin', 'BF', datetime('now'), datetime('now'), '2026.1', ?, 1, 'active'),
           ('ba_fin', 'Finance BA', '+22670550002', 'fin.ba@nrisa.bf', ?, '["client","admin"]', 'finance', 'BF', datetime('now'), datetime('now'), '2026.1', ?, 1, 'active'),
           ('ba_mod', 'Moderateur BA', '+22670550003', 'mod.ba@nrisa.bf', ?, '["client","admin"]', 'moderator', 'BF', datetime('now'), datetime('now'), '2026.1', ?, 1, 'active'),
           ('ba_client', 'Client BA', '+22670550004', 'client.ba@nrisa.bf', ?, '["client"]', NULL, 'BF', datetime('now'), datetime('now'), '2026.1', NULL, 0, 'active'),
           ('ba_seller', 'Vendeur BA', '+22670550005', 'seller.ba@nrisa.bf', ?, '["client","seller"]', NULL, 'BF', datetime('now'), datetime('now'), '2026.1', NULL, 0, 'active')`,
      )
      .bind(pwHash, superEnc, pwHash, finEnc, pwHash, modEnc, pwHash, pwHash)
      .run();

    app = createApp();

    superAdminToken = await loginAdmin('super.ba@nrisa.bf', superTotp, '10.88.0.1');
    financeToken = await loginAdmin('fin.ba@nrisa.bf', finTotp, '10.88.0.2');
    moderatorToken = await loginAdmin('mod.ba@nrisa.bf', modTotp, '10.88.0.3');
    clientToken = await loginUser('client.ba@nrisa.bf', '10.88.0.4');
    sellerToken = await loginUser('seller.ba@nrisa.bf', '10.88.0.5');

    // Définir PIN portefeuille pour client et vendeur
    for (const token of [clientToken, sellerToken]) {
      const pinRes = await app.request(
        '/v1/wallet/pin',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
          body: JSON.stringify({
            currentPassword: 'NrisaBlocA#2026!',
            pin: '4829',
            confirmPin: '4829',
          }),
        },
        createEnv(),
      );
      expect(pinRes.status).toBe(201);
    }
  }, 120_000);

  afterAll(async () => {
    await mf.dispose();
  });

  it('1. Chiffre les clés API/webhook LigdiCash en base, masque les secrets et valide le test de connexion + RBAC', async () => {
    // RBAC : modérateur et finance ne peuvent pas lire/modifier /config (Super-admin seul)
    expect(
      (
        await app.request(
          '/v1/admin/payment-providers/config',
          { method: 'GET', headers: { Authorization: `Bearer ${moderatorToken}` } },
          createEnv(),
        )
      ).status,
    ).toBe(403);
    expect(
      (
        await app.request(
          '/v1/admin/payment-providers/config',
          { method: 'GET', headers: { Authorization: `Bearer ${financeToken}` } },
          createEnv(),
        )
      ).status,
    ).toBe(403);

    // Enregistrer LigdiCash + les 3 verrous manuels stricts
    const rawApiSecret = 'ligdicash-secret-key-987654321';
    const rawWebhookSecret = 'ligdicash-webhook-hmac-secret-2026!';

    const saveRes = await app.request(
      '/v1/admin/payment-providers/config',
      {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${superAdminToken}`,
        },
        body: JSON.stringify({
          providerCode: 'ligdicash',
          displayName: 'LigdiCash Burkina',
          mode: 'sandbox',
          isActive: true,
          baseUrl: 'https://app.ligdicash.com/pay/v01',
          publicKey: 'ligdi_pub_bf_001',
          apiSecret: rawApiSecret,
          webhookSecret: rawWebhookSecret,
          callbackUrl: 'https://api.nrisa.bf/v1/webhooks/payments',
          supportedMethods: ['mobile_money', 'card'],
          requireManualPaymentApproval: true,
          enforceManualWithdrawals: true,
          disableAutoRenewSubscriptions: true,
        }),
      },
      createEnv(),
    );
    expect(saveRes.status).toBe(200);
    const savedText = await saveRes.text();
    // Aucun secret en clair dans la réponse API
    expect(savedText).not.toContain(rawApiSecret);
    expect(savedText).not.toContain(rawWebhookSecret);

    const { config } = JSON.parse(savedText) as {
      config: {
        providerCode: string;
        hasApiSecret: boolean;
        apiSecretHint: string;
        hasWebhookSecret: boolean;
        webhookSecretHint: string;
        manualMoneyPolicy: {
          requireManualPaymentApproval: boolean;
          enforceManualWithdrawals: boolean;
          disableAutoRenewSubscriptions: boolean;
        };
      };
    };
    expect(config.providerCode).toBe('ligdicash');
    expect(config.hasApiSecret).toBe(true);
    expect(config.apiSecretHint).toBe('••••4321');
    expect(config.hasWebhookSecret).toBe(true);
    expect(config.webhookSecretHint).toBe('••••026!');
    expect(config.manualMoneyPolicy).toEqual({
      requireManualPaymentApproval: true,
      enforceManualWithdrawals: true,
      disableAutoRenewSubscriptions: true,
    });

    // Vérifier en base D1 que les clés sont bien chiffrées (pas en clair)
    const dbRow = await db
      .prepare('SELECT api_secret_enc, webhook_secret_enc FROM payment_provider_configs WHERE id = ?')
      .bind('pp_default')
      .first<{ api_secret_enc: string; webhook_secret_enc: string }>();
    expect(dbRow!.api_secret_enc).not.toContain(rawApiSecret);
    expect(dbRow!.webhook_secret_enc).not.toContain(rawWebhookSecret);

    // Tester la connexion
    const testRes = await app.request(
      '/v1/admin/payment-providers/config/test',
      { method: 'POST', headers: { Authorization: `Bearer ${superAdminToken}` } },
      createEnv(),
    );
    expect(testRes.status).toBe(200);
    const { result } = (await testRes.json()) as { result: { ok: boolean; status: string } };
    expect(result.ok).toBe(true);
    expect(result.status).toBe('ok');
  });

  it('2. Mode manuel strict sur recharges : webhook signé met en attente Finance (0 crédit auto) puis validation manuelle crédite le portefeuille', async () => {
    // Initier une recharge Mobile Money (utilise LigdiCash configuré)
    const initRes = await app.request(
      '/v1/wallet/topups',
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${clientToken}`,
          'Idempotency-Key': 'ba-topup-1',
        },
        body: JSON.stringify({
          amount: 10_000,
          method: 'mobile_money',
          phone: '+22670550004',
        }),
      },
      createEnv(),
    );
    expect(initRes.status).toBe(201);
    const { topup: transaction } = (await initRes.json()) as {
      topup: { id: string; providerName: string; providerReference: string; amount: number; totalCharged: number };
    };
    expect(transaction.providerName).toBe('ligdicash');

    // Envoyer un webhook payment.succeeded signé avec le secret configuré dans l'Admin
    const webhookBody = JSON.stringify({
      eventId: 'evt_ba_1',
      eventType: 'payment.succeeded',
      providerName: 'ligdicash',
      providerReference: transaction.providerReference,
      amount: transaction.amount,
      currency: 'XOF',
    });
    const signed = await signPaymentWebhookPayload(
      webhookBody,
      'ligdicash-webhook-hmac-secret-2026!',
      Math.floor(Date.now() / 1000),
    );
    const whRes = await app.request(
      '/v1/webhooks/payments',
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-nrisa-signature': signed.signature,
          'x-nrisa-timestamp': signed.timestamp,
        },
        body: webhookBody,
      },
      createEnv(),
    );
    expect(whRes.status).toBe(200);
    const whJson = (await whRes.json()) as { status: string; manualApprovalStatus: string };
    expect(whJson.status).toBe('awaiting_manual_approval');
    expect(whJson.manualApprovalStatus).toBe('awaiting_admin');

    // Le portefeuille NE DOIT PAS être crédité automatiquement !
    const clientWallet = await ensureUserWallet(createEnv(), 'ba_client');
    expect((await computeWalletBalance(db, clientWallet.id)).balance).toBe(0);

    // Finance consulte la file d'attente et valide manuellement le paiement
    const listRes = await app.request(
      '/v1/admin/payment-providers/pending-payments',
      { method: 'GET', headers: { Authorization: `Bearer ${financeToken}` } },
      createEnv(),
    );
    expect(listRes.status).toBe(200);
    const { payments } = (await listRes.json()) as { payments: Array<{ id: string }> };
    expect(payments.some((p) => p.id === transaction.id)).toBe(true);

    const approveRes = await app.request(
      `/v1/admin/payment-providers/pending-payments/${transaction.id}/approve`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${financeToken}`,
        },
        body: JSON.stringify({ note: 'Reçu LigdiCash vérifié #BF-9021' }),
      },
      createEnv(),
    );
    expect(approveRes.status).toBe(200);
    const { approval } = (await approveRes.json()) as {
      approval: { status: string; balanceAfter: number };
    };
    expect(approval.status).toBe('succeeded');
    expect(approval.balanceAfter).toBe(10_000);
    expect((await computeWalletBalance(db, clientWallet.id)).balance).toBe(10_000);
  });

  it('3. Mode manuel strict sur retraits et abonnements : bloque tout retrait automatique et tout renouvellement automatique', async () => {
    // Même si wallet.rules tente withdrawalApproval = 'auto', enforceManualWithdrawals force 'manual' !
    await updateSettingValue(createEnv(), {
      key: 'wallet.rules',
      rawValue: {
        minTopupXof: 500,
        minWithdrawalXof: 1000,
        dailyLimitXof: 500_000,
        withdrawalDelayHours: 0,
        withdrawalApproval: 'auto',
      },
      adminId: 'ba_super',
    });

    const sellerWallet = await ensureUserWallet(createEnv(), 'ba_seller');
    await appendLedgerEntry(db, {
      walletId: sellerWallet.id,
      entryType: 'earning',
      direction: 'credit',
      amount: 15_000,
      currency: 'XOF',
      referenceType: 'test_earning',
      referenceId: 'ba_earn_1',
      idempotencyKey: 'ba_earn_1',
    });

    const wdrRes = await app.request(
      '/v1/wallet/withdrawals',
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${sellerToken}`,
          'Idempotency-Key': 'ba-wdr-1',
        },
        body: JSON.stringify({
          amount: 5000,
          destinationPhone: '+22670550005',
          operatorName: 'Orange Money',
          pin: '4829',
        }),
      },
      createEnv(),
    );
    expect(wdrRes.status).toBe(201);
    const { withdrawal } = (await wdrRes.json()) as {
      withdrawal: { status: string; approvalMode: string };
    };
    // Jamais complété automatiquement : reste en attente manuelle !
    expect(withdrawal.approvalMode).toBe('manual');
    expect(withdrawal.status).toBe('pending');

    // Abonnement : autoRenew forcé à false même si le client demande true, et activation autoRenew bloquée
    const planRow = await db
      .prepare('SELECT id FROM plans WHERE price_amount > 0 ORDER BY price_amount ASC LIMIT 1')
      .first<{ id: string }>();

    const subRes = await app.request(
      '/v1/subscriptions/subscribe',
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${clientToken}`,
          'Idempotency-Key': 'ba-sub-1',
        },
        body: JSON.stringify({
          planId: planRow!.id,
          paymentMethod: 'wallet',
          pin: '4829',
          autoRenew: true,
        }),
      },
      createEnv(),
    );
    expect(subRes.status).toBe(201);
    const { subscription } = (await subRes.json()) as {
      subscription: { id: string; autoRenew: boolean };
    };
    expect(subscription.autoRenew).toBe(false);

    const toggleRes = await app.request(
      `/v1/subscriptions/${subscription.id}/auto-renew`,
      {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${clientToken}`,
        },
        body: JSON.stringify({ autoRenew: true }),
      },
      createEnv(),
    );
    expect(toggleRes.status).toBe(403);
    expect(((await toggleRes.json()) as { error: { code: string } }).error.code).toBe(
      'AUTO_RENEW_DISABLED_BY_POLICY',
    );
  });
});
