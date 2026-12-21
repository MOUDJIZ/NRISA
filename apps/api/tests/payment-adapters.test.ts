import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { Miniflare } from 'miniflare';
import { resolve } from 'node:path';
import { createApp } from '../src/app';
import { hashPassword, signAccessToken } from '../src/lib/crypto';
import {
  computeHmacHex,
  computeSha512Hex,
  initiateProviderCheckout,
  parseAndVerifyProviderWebhook,
  probeProviderConnection,
  type ProviderAdapterConfig,
} from '../src/lib/payment-adapters';
import { encryptTotpSecret, generateTotpSecret } from '../src/lib/totp';
import type { EnvBindings } from '../src/types/env';
import { applyAllMigrations } from './helpers/d1';

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

describe('Phase 1 — Adaptateurs paiements réels (FedaPay, PayDunya, LigdiCash, CinetPay, Paystack)', () => {
  let mf: Miniflare;
  let db: D1Database;

  function createEnv(overrides: Partial<EnvBindings> = {}): EnvBindings {
    return {
      DB: db,
      DOCS_BUCKET: {} as R2Bucket,
      SETTINGS_KV: {} as KVNamespace,
      DELIVERY_TRACKER: {} as DurableObjectNamespace,
      APP_NAME: 'NRISA',
      ENVIRONMENT: 'test',
      DEFAULT_COUNTRY: 'BF',
      DEFAULT_CURRENCY: 'XOF',
      DEFAULT_LOCALE: 'fr',
      CORS_ALLOWED_ORIGINS: 'http://localhost:5173',
      JWT_ACCESS_SECRET: 'test-nrisa-jwt-access-secret-minimum-32-chars',
      ADMIN_TOTP_SECRET: 'test-nrisa-totp-secret-minimum-32-chars',
      DOCS_ENCRYPTION_SECRET: 'test-nrisa-docs-enc-secret-minimum-32-chars',
      OTP_PEPPER: 'test-nrisa-otp-pepper-32-chars',
      ...overrides,
    };
  }

  beforeAll(async () => {
    mf = new Miniflare({
      modules: true,
      script: 'export default { fetch() { return new Response("ok"); } }',
      d1Databases: { DB: 'test-payment-adapters-db' },
      kvNamespaces: ['SETTINGS_KV'],
      r2Buckets: ['DOCS_BUCKET'],
    });
    db = await mf.getD1Database('DB');
    await applyAllMigrations(db, resolve(__dirname, '../migrations'));
  });

  afterAll(async () => {
    await mf.dispose();
  });

  beforeEach(async () => {
    await db.exec(
      'DELETE FROM payment_webhook_events; DELETE FROM payment_transactions; DELETE FROM ledger_entries; DELETE FROM wallets; DELETE FROM payment_provider_configs; DELETE FROM security_logs; DELETE FROM admin_audit_logs; DELETE FROM admin_sessions; DELETE FROM users;',
    );
  });

  it('initie un paiement réel et vérifie les webhooks natifs pour les 5 agrégateurs (FedaPay, PayDunya, LigdiCash, CinetPay, Paystack)', async () => {
    const reqInput = {
      transactionId: 'ptx_phase1_001',
      userId: 'usr_phase1',
      method: 'mobile_money' as const,
      amount: 10_000,
      feeAmount: 250,
      totalCharged: 10_250,
      currency: 'XOF',
      countryCode: 'BF',
      customerPhone: '+22670001122',
    };

    // 1. FedaPay (Sandbox URL auto-résolue + 2 appels /transactions & /token + HMAC X-FEDAPAY-SIGNATURE)
    const fedaCalls: string[] = [];
    const fedaFetch: typeof fetch = async (input) => {
      const url = String(input);
      fedaCalls.push(url);
      if (url.endsWith('/transactions')) {
        return jsonResponse({ 'v1/transaction': { id: 98765, reference: 'feda_ref_98765' } });
      }
      if (url.endsWith('/transactions/98765/token')) {
        return jsonResponse({ token: 'tok_feda_abc', url: 'https://sandbox-process.fedapay.com/tok_feda_abc' });
      }
      if (url.endsWith('/currencies')) {
        return jsonResponse({ 'v1/currencies': [{ iso: 'XOF' }] });
      }
      return jsonResponse({ error: 'unexpected' }, 404);
    };
    const fedaConfig: ProviderAdapterConfig = {
      providerCode: 'fedapay',
      displayName: 'FedaPay',
      mode: 'sandbox',
      baseUrl: 'https://api.fedapay.com/v1',
      publicKey: 'pk_sandbox_nrisa_123',
      apiSecret: 'sk_sandbox_nrisa_secret_123456',
      webhookSecret: 'wh_sandbox_fedapay_secret_123456',
      callbackUrl: 'https://api.nrisa.app/v1/webhooks/payments/fedapay',
      requireManualPaymentApproval: false,
    };
    const fedaInit = await initiateProviderCheckout(fedaConfig, reqInput, fedaFetch);
    expect(fedaCalls[0]).toBe('https://sandbox-api.fedapay.com/v1/transactions');
    expect(fedaInit.providerReference).toBe('feda_ref_98765');
    expect(fedaInit.checkoutUrl).toBe('https://sandbox-process.fedapay.com/tok_feda_abc');

    const fedaProbe = await probeProviderConnection(fedaConfig, fedaFetch);
    expect(fedaProbe.ok).toBe(true);

    const fedaRaw = JSON.stringify({
      id: 'evt_fp_1',
      name: 'transaction.approved',
      entity: { id: 98765, reference: 'feda_ref_98765', status: 'approved', amount: 10250, currency: { iso: 'XOF' } },
    });
    const ts = Math.floor(Date.now() / 1000);
    const fedaSig = await computeHmacHex('SHA-256', fedaConfig.webhookSecret, `${ts}.${fedaRaw}`);
    const fedaWh = await parseAndVerifyProviderWebhook({
      provider: 'fedapay',
      rawBody: fedaRaw,
      contentType: 'application/json',
      headers: new Headers({ 'x-fedapay-signature': `t=${ts},s=${fedaSig}` }),
      config: fedaConfig,
    });
    expect(fedaWh.valid).toBe(true);
    expect(fedaWh.event?.eventType).toBe('payment.succeeded');
    expect(fedaWh.event?.providerReference).toBe('feda_ref_98765');

    // Signature FedaPay forgée -> rejetée
    const badFedaWh = await parseAndVerifyProviderWebhook({
      provider: 'fedapay',
      rawBody: fedaRaw,
      contentType: 'application/json',
      headers: new Headers({ 'x-fedapay-signature': `t=${ts},s=0000` }),
      config: fedaConfig,
    });
    expect(badFedaWh.valid).toBe(false);

    // 2. PayDunya (SHA-512 hash + confirmation serveur /confirm/:token)
    const pdConfig: ProviderAdapterConfig = {
      providerCode: 'paydunya',
      displayName: 'PayDunya',
      mode: 'live',
      baseUrl: 'https://app.paydunya.com/api/v1',
      publicKey: 'pd_master_key_nrisa_2026',
      apiSecret: 'pd_private_key_nrisa_2026',
      webhookSecret: 'pd_token_nrisa_2026',
      callbackUrl: 'https://api.nrisa.app/v1/webhooks/payments/paydunya',
      requireManualPaymentApproval: false,
    };
    const pdFetch: typeof fetch = async (input) => {
      const url = String(input);
      if (url.endsWith('/checkout-invoice/create')) {
        return jsonResponse({ response_code: '00', response_text: 'https://paydunya.com/checkout/pd_tok_1', token: 'pd_tok_1' });
      }
      if (url.endsWith('/checkout-invoice/confirm/pd_tok_1')) {
        return jsonResponse({ status: 'completed', invoice: { total_amount: 10250 } });
      }
      return jsonResponse({}, 404);
    };
    const pdInit = await initiateProviderCheckout(pdConfig, reqInput, pdFetch);
    expect(pdInit.providerReference).toBe('pd_tok_1');
    expect(pdInit.checkoutUrl).toBe('https://paydunya.com/checkout/pd_tok_1');
    const pdHash = await computeSha512Hex(pdConfig.publicKey);
    const pdWh = await parseAndVerifyProviderWebhook({
      provider: 'paydunya',
      rawBody: JSON.stringify({ data: { hash: pdHash, invoice: { token: 'pd_tok_1' } } }),
      contentType: 'application/json',
      headers: new Headers(),
      config: pdConfig,
      fetchImpl: pdFetch,
    });
    expect(pdWh.valid).toBe(true);
    expect(pdWh.event?.verifiedByServerQuery).toBe(true);

    // 3. LigdiCash (re-vérification serveur obligatoire + support form-urlencoded)
    const lcConfig: ProviderAdapterConfig = {
      providerCode: 'ligdicash',
      displayName: 'LigdiCash',
      mode: 'live',
      baseUrl: 'https://app.ligdicash.com/pay/v01',
      publicKey: 'lc_apikey_nrisa',
      apiSecret: 'lc_bearer_token_nrisa_2026',
      webhookSecret: 'lc_internal_secret_2026',
      callbackUrl: 'https://api.nrisa.app/v1/webhooks/payments/ligdicash',
      requireManualPaymentApproval: false,
    };
    const lcFetch: typeof fetch = async (input) => {
      const url = String(input);
      if (url.includes('/redirect/checkout-invoice/create')) {
        return jsonResponse({ response_code: '00', response_text: 'https://app.ligdicash.com/pay/lc_tok_9', token: 'lc_tok_9' });
      }
      if (url.includes('/redirect/checkout-invoice/confirm?invoiceToken=lc_tok_9')) {
        return jsonResponse({ response_code: '00', status: 'completed', montant: 10250, devise: 'XOF' });
      }
      return jsonResponse({}, 404);
    };
    const lcInit = await initiateProviderCheckout(lcConfig, reqInput, lcFetch);
    expect(lcInit.providerReference).toBe('lc_tok_9');
    const lcWh = await parseAndVerifyProviderWebhook({
      provider: 'ligdicash',
      rawBody: 'token=lc_tok_9&status=completed',
      contentType: 'application/x-www-form-urlencoded',
      headers: new Headers(),
      config: lcConfig,
      fetchImpl: lcFetch,
    });
    expect(lcWh.valid).toBe(true);
    expect(lcWh.event?.verifiedByServerQuery).toBe(true);

    // 4. CinetPay (POST /payment + /payment/check)
    const cpConfig: ProviderAdapterConfig = {
      providerCode: 'cinetpay',
      displayName: 'CinetPay',
      mode: 'live',
      baseUrl: 'https://api-checkout.cinetpay.com/v2',
      publicKey: '1058899',
      apiSecret: 'cp_apikey_secret_2026',
      webhookSecret: 'cp_hmac_secret_2026',
      callbackUrl: 'https://api.nrisa.app/v1/webhooks/payments/cinetpay',
      requireManualPaymentApproval: false,
    };
    const cpFetch: typeof fetch = async (input) => {
      const url = String(input);
      if (url.endsWith('/payment')) {
        return jsonResponse({ code: '201', data: { payment_url: 'https://checkout.cinetpay.com/pay/cp_1' } });
      }
      if (url.endsWith('/payment/check')) {
        return jsonResponse({ code: '00', data: { status: 'ACCEPTED', amount: 10250, currency: 'XOF' } });
      }
      return jsonResponse({}, 404);
    };
    const cpInit = await initiateProviderCheckout(cpConfig, reqInput, cpFetch);
    expect(cpInit.checkoutUrl).toBe('https://checkout.cinetpay.com/pay/cp_1');
    const cpWh = await parseAndVerifyProviderWebhook({
      provider: 'cinetpay',
      rawBody: JSON.stringify({ cpm_trans_id: cpInit.providerReference }),
      contentType: 'application/json',
      headers: new Headers(),
      config: cpConfig,
      fetchImpl: cpFetch,
    });
    expect(cpWh.valid).toBe(true);
    expect(cpWh.event?.eventType).toBe('payment.succeeded');

    // 5. Paystack (HMAC-SHA512 x-paystack-signature + XOF zero-decimal)
    const psConfig: ProviderAdapterConfig = {
      providerCode: 'paystack',
      displayName: 'Paystack',
      mode: 'live',
      baseUrl: 'https://api.paystack.co',
      publicKey: 'pk_live_nrisa',
      apiSecret: 'sk_live_nrisa_secret_2026',
      webhookSecret: 'sk_live_nrisa_secret_2026',
      callbackUrl: 'https://api.nrisa.app/v1/webhooks/payments/paystack',
      requireManualPaymentApproval: false,
    };
    const psFetch: typeof fetch = async () =>
      jsonResponse({ status: true, data: { authorization_url: 'https://checkout.paystack.com/ps_1', reference: 'ps_ref_1' } });
    const psInit = await initiateProviderCheckout(psConfig, reqInput, psFetch);
    expect(psInit.providerReference).toBe('ps_ref_1');
    const psRaw = JSON.stringify({
      event: 'charge.success',
      data: { id: 42, reference: 'ps_ref_1', status: 'success', amount: 10250, currency: 'XOF' },
    });
    const psSig = await computeHmacHex('SHA-512', psConfig.webhookSecret, psRaw);
    const psWh = await parseAndVerifyProviderWebhook({
      provider: 'paystack',
      rawBody: psRaw,
      contentType: 'application/json',
      headers: new Headers({ 'x-paystack-signature': psSig }),
      config: psConfig,
    });
    expect(psWh.valid).toBe(true);
    expect(psWh.event?.amount).toBe(10250);
  });

  it('traite un vrai webhook FedaPay sur POST /v1/webhooks/payments/fedapay, crédite le registre et teste la connexion réseau Admin', async () => {
    const env = createEnv();
    const nowIso = new Date().toISOString();
    const pwHash = await hashPassword('AdminStrong!2026');
    const totpEnc = await encryptTotpSecret(generateTotpSecret(), env.ADMIN_TOTP_SECRET!);
    const sessionId = crypto.randomUUID();

    await db
      .prepare(
        `INSERT INTO users (id, full_name, email, phone, password_hash, roles_json, admin_internal_role, country_code, preferred_locale, status, phone_verified_at, terms_accepted_at, terms_version, totp_enabled, totp_secret_enc)
         VALUES ('adm_p1', 'Super Admin', 'adm@nrisa.app', '+22670009999', ?, '["client","admin"]', 'super_admin', 'BF', 'fr', 'active', ?, ?, '2026.1', 1, ?)`,
      )
      .bind(pwHash, nowIso, nowIso, totpEnc)
      .run();
    await db
      .prepare(
        `INSERT INTO admin_sessions (id, user_id, mfa_verified_at, last_activity_at, last_reauth_at, expires_at)
         VALUES (?, 'adm_p1', ?, ?, ?, ?)`,
      )
      .bind(sessionId, nowIso, nowIso, nowIso, new Date(Date.now() + 7200_000).toISOString())
      .run();
    await db
      .prepare(
        `INSERT INTO users (id, full_name, email, phone, password_hash, roles_json, country_code, preferred_locale, status, phone_verified_at, terms_accepted_at, terms_version)
         VALUES ('usr_p1', 'Client BF', 'client@nrisa.app', '+22670001111', ?, '["client"]', 'BF', 'fr', 'active', ?, ?, '2026.1')`,
      )
      .bind(pwHash, nowIso, nowIso)
      .run();
    await db
      .prepare(`INSERT INTO wallets (id, user_id, currency) VALUES ('wal_p1', 'usr_p1', 'XOF')`)
      .run();

    const adminToken = (
      await signAccessToken('adm_p1', ['client', 'admin'], env.JWT_ACCESS_SECRET!, 7200, sessionId, {
        typ: 'admin_access',
        internalRole: 'super_admin',
      })
    ).token;

    let probeShouldFail = false;
    const mockPaymentFetch: typeof fetch = async (input) => {
      const url = String(input);
      if (url.endsWith('/currencies')) {
        return probeShouldFail
          ? jsonResponse({ message: 'Unauthorized' }, 401)
          : jsonResponse({ 'v1/currencies': [{ iso: 'XOF' }] }, 200);
      }
      return jsonResponse({}, 404);
    };
    const app = createApp({ paymentFetch: mockPaymentFetch });

    // Configurer FedaPay (mode automatique pour vérifier le crédit complet)
    const fedaWebhookSecret = 'wh_fedapay_live_secret_nrisa_2026';
    const saveRes = await app.fetch(
      new Request('http://localhost/v1/admin/payment-providers/config', {
        method: 'PUT',
        headers: {
          Authorization: `Bearer ${adminToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          providerCode: 'fedapay',
          displayName: 'FedaPay',
          mode: 'sandbox',
          isActive: true,
          baseUrl: 'https://api.fedapay.com/v1',
          publicKey: 'pk_sandbox_fedapay_nrisa',
          apiSecret: 'sk_sandbox_fedapay_nrisa_2026',
          webhookSecret: fedaWebhookSecret,
          callbackUrl: 'https://api.nrisa.app/v1/webhooks/payments/fedapay',
          supportedMethods: ['mobile_money', 'card'],
          requireManualPaymentApproval: false,
          enforceManualWithdrawals: true,
          disableAutoRenewSubscriptions: false,
        }),
      }),
      env,
    );
    expect(saveRes.status).toBe(200);

    // 1. Test connexion réseau réel OK (HTTP 200)
    const testOk = await app.fetch(
      new Request('http://localhost/v1/admin/payment-providers/config/test', {
        method: 'POST',
        headers: { Authorization: `Bearer ${adminToken}` },
      }),
      env,
    );
    expect(testOk.status).toBe(200);
    const okJson = (await testOk.json()) as { result: { ok: boolean; message: string } };
    expect(okJson.result.ok).toBe(true);
    expect(okJson.result.message).toContain('HTTP 200');

    // 2. Test connexion réseau échoue si clé refusée (HTTP 401)
    probeShouldFail = true;
    const testFail = await app.fetch(
      new Request('http://localhost/v1/admin/payment-providers/config/test', {
        method: 'POST',
        headers: { Authorization: `Bearer ${adminToken}` },
      }),
      env,
    );
    expect(testFail.status).toBe(200);
    const failJson = (await testFail.json()) as { result: { ok: boolean; message: string } };
    expect(failJson.result.ok).toBe(false);
    expect(failJson.result.message).toContain('HTTP 401');

    // 3. Créer une transaction en attente liée à feda_ref_live_1 puis envoyer un vrai webhook FedaPay signé
    await db
      .prepare(
        `INSERT INTO payment_transactions (
           id, user_id, wallet_id, purpose, payment_method, provider_name, provider_reference,
           country_code, currency, amount, fee_amount, total_charged, status, client_idempotency_key, expires_at
         )
         VALUES ('ptx_fp_1', 'usr_p1', 'wal_p1', 'wallet_topup', 'mobile_money', 'fedapay', 'feda_ref_live_1',
                 'BF', 'XOF', 5000, 125, 5125, 'pending', 'idem_fp_1', ?)`,
      )
      .bind(new Date(Date.now() + 1800_000).toISOString())
      .run();

    const rawBody = JSON.stringify({
      id: 'evt_fp_live_1',
      name: 'transaction.approved',
      entity: {
        id: 55501,
        reference: 'feda_ref_live_1',
        status: 'approved',
        amount: 5125,
        currency: { iso: 'XOF' },
      },
    });
    const ts = Math.floor(Date.now() / 1000);
    const sig = await computeHmacHex('SHA-256', fedaWebhookSecret, `${ts}.${rawBody}`);

    const whRes = await app.fetch(
      new Request('http://localhost/v1/webhooks/payments/fedapay', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-FEDAPAY-SIGNATURE': `t=${ts},s=${sig}`,
        },
        body: rawBody,
      }),
      env,
    );
    expect(whRes.status).toBe(200);
    const whJson = (await whRes.json()) as { status: string; transactionStatus: string };
    expect(whJson.status).toBe('processed');
    expect(whJson.transactionStatus).toBe('succeeded');

    // Vérifier que le registre immuable ledger_entries a bien crédité 5000 XOF
    const ledgerRow = await db
      .prepare(`SELECT amount, entry_type FROM ledger_entries WHERE wallet_id = 'wal_p1' LIMIT 1`)
      .first<{ amount: number; entry_type: string }>();
    expect(ledgerRow?.amount).toBe(5000);
    expect(ledgerRow?.entry_type).toBe('topup');

    // Rejet d'un webhook forgé sur /v1/webhooks/payments/fedapay -> 401
    const forgedRes = await app.fetch(
      new Request('http://localhost/v1/webhooks/payments/fedapay', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-FEDAPAY-SIGNATURE': `t=${ts},s=deadbeef`,
        },
        body: rawBody,
      }),
      env,
    );
    expect(forgedRes.status).toBe(401);

    // Événement FedaPay signé non terminal (transaction.created / pending) -> 200 ignored (pas de faux 401)
    const pendingBody = JSON.stringify({
      name: 'transaction.created',
      entity: {
        id: 55502,
        reference: 'feda_ref_live_pending',
        status: 'pending',
        amount: 1015,
        currency: { iso: 'XOF' },
      },
    });
    const pendingSig = await computeHmacHex('SHA-256', fedaWebhookSecret, `${ts}.${pendingBody}`);
    const pendingRes = await app.fetch(
      new Request('http://localhost/v1/webhooks/payments/fedapay', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-FEDAPAY-SIGNATURE': `t=${ts},s=${pendingSig}`,
        },
        body: pendingBody,
      }),
      env,
    );
    expect(pendingRes.status).toBe(200);
    const pendingJson = (await pendingRes.json()) as { status: string };
    expect(pendingJson.status).toBe('ignored');

    // Deux événements FedaPay sans body.id avec updated_at différent sur une même transaction refusée -> 200 (pas de 409)
    await db
      .prepare(
        `INSERT INTO payment_transactions (
           id, user_id, wallet_id, purpose, payment_method, provider_name, provider_reference,
           country_code, currency, amount, fee_amount, total_charged, status, client_idempotency_key, expires_at
         )
         VALUES ('ptx_fp_2', 'usr_p1', 'wal_p1', 'wallet_topup', 'mobile_money', 'fedapay', 'feda_ref_live_2',
                 'BF', 'XOF', 2000, 30, 2030, 'pending', 'idem_fp_2', ?)`,
      )
      .bind(new Date(Date.now() + 1800_000).toISOString())
      .run();

    const declinedBody1 = JSON.stringify({
      name: 'transaction.declined',
      entity: {
        id: 55503,
        reference: 'feda_ref_live_2',
        status: 'declined',
        amount: 2030,
        currency: { iso: 'XOF' },
        updated_at: '2026-12-21T12:00:00Z',
      },
    });
    const declinedBody2 = JSON.stringify({
      name: 'transaction.updated',
      entity: {
        id: 55503,
        reference: 'feda_ref_live_2',
        status: 'declined',
        amount: 2030,
        currency: { iso: 'XOF' },
        updated_at: '2026-12-21T12:00:15Z',
      },
    });
    const sigDeclined1 = await computeHmacHex('SHA-256', fedaWebhookSecret, `${ts}.${declinedBody1}`);
    const sigDeclined2 = await computeHmacHex('SHA-256', fedaWebhookSecret, `${ts}.${declinedBody2}`);

    const dec1 = await app.fetch(
      new Request('http://localhost/v1/webhooks/payments/fedapay', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-FEDAPAY-SIGNATURE': `t=${ts},s=${sigDeclined1}` },
        body: declinedBody1,
      }),
      env,
    );
    expect(dec1.status).toBe(200);
    expect(((await dec1.json()) as { status: string }).status).toBe('processed');

    const dec2 = await app.fetch(
      new Request('http://localhost/v1/webhooks/payments/fedapay', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-FEDAPAY-SIGNATURE': `t=${ts},s=${sigDeclined2}` },
        body: declinedBody2,
      }),
      env,
    );
    expect(dec2.status).toBe(200);
    expect(((await dec2.json()) as { status: string }).status).toBe('duplicate');
  });
});
