import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { Miniflare } from 'miniflare';
import { resolve } from 'node:path';
import { createApp } from '../src/app';
import { hashPassword } from '../src/lib/crypto';
import { appendLedgerEntry, ensureUserWallet } from '../src/lib/ledger';
import { computePhysicalOrderPricing } from '../src/lib/orders';
import { signPaymentWebhookPayload } from '../src/lib/payment-aggregator';
import { updateSettingValue } from '../src/lib/settings';
import type { EnvBindings } from '../src/types/env';
import { applyAllMigrations, applySqlFile } from './helpers/d1';

describe('Commandes physiques — Calcul du prix, frais de livraison et paiement portefeuille/direct (Étape 7.2)', () => {
  describe('Calculs purs prix, frais de livraison, commission et frais de paiement', () => {
    it('calcule exactement sous-total, livraison distance/forfait, commission vendeur et frais agrégateur', () => {
      const distanceQuote = computePhysicalOrderPricing({
        unitPrice: 4000,
        quantity: 2,
        distanceKm: 3.4,
        deliveryRules: {
          pricingMode: 'distance',
          flatFeeXof: 1000,
          baseFeeXof: 500,
          perKmXof: 150,
          searchRadiusKm: 8,
          acceptTimeoutSec: 60,
          gpsIntervalSec: 10,
          courierSharePercent: 85,
        },
        commissions: {
          physicalPercent: 10,
          subscriptionPercent: 20,
          deliveryPercent: 15,
        },
        paymentFeePercent: 2.0,
      });

      // Sous-total = 8000, livraison = 500 + ceil(3.4)*150 = 1100, total commande = 9100
      // Commission 10% sur 8000 = 800, net vendeur = 7200
      // Frais paiement 2% sur 9100 = 182, total facturé = 9282
      expect(distanceQuote.subtotalAmount).toBe(8000);
      expect(distanceQuote.deliveryFee).toBe(1100);
      expect(distanceQuote.commissionAmount).toBe(800);
      expect(distanceQuote.sellerNetAmount).toBe(7200);
      expect(distanceQuote.orderTotalAmount).toBe(9100);
      expect(distanceQuote.paymentFeeAmount).toBe(182);
      expect(distanceQuote.totalCharged).toBe(9282);
      expect(distanceQuote.courierPayoutAmount).toBe(935);
    });
  });

  describe('Intégration API /v1/orders et webhooks signés', () => {
    let mf: Miniflare;
    let db: D1Database;
    let kv: KVNamespace;
    let app: ReturnType<typeof createApp>;
    let suffix = '';

    const jwtSecret = 'test-nrisa-jwt-access-secret-minimum-32-chars';
    const webhookSecret = 'test-nrisa-order-webhook-secret-32-chars';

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
        PAYMENT_WEBHOOK_SECRET: webhookSecret,
        ADMIN_TOTP_SECRET: 'test-nrisa-totp-secret-minimum-32-chars',
        OTP_PEPPER: 'test-nrisa-otp-pepper-32-chars',
      };
    }

    async function loginUser(email: string, ip: string): Promise<string> {
      const res = await app.request(
        '/v1/auth/login',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': ip },
          body: JSON.stringify({ identifier: email, password: 'NrisaOrd#2026!' }),
        },
        createEnv(),
      );
      expect(res.status).toBe(200);
      return ((await res.json()) as { accessToken: string }).accessToken;
    }

    async function sendSignedWebhook(payload: Record<string, unknown>) {
      const rawBody = JSON.stringify(payload);
      const { timestamp, signature } = await signPaymentWebhookPayload(
        rawBody,
        webhookSecret,
        Math.floor(Date.now() / 1000),
      );
      return app.request(
        '/v1/webhooks/payments',
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-nrisa-signature': signature,
            'x-nrisa-timestamp': timestamp,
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
        d1Databases: { DB: 'test-orders-checkout-db' },
        kvNamespaces: ['SETTINGS_KV'],
      });
      db = await mf.getD1Database('DB');
      kv = (await mf.getKVNamespace('SETTINGS_KV')) as unknown as KVNamespace;

      await applyAllMigrations(db, resolve(process.cwd(), 'migrations'));
      await applySqlFile(db, resolve(process.cwd(), 'seeds/0001_dev_seed.sql'));

      const pwHash = await hashPassword('NrisaOrd#2026!');
      await db
        .prepare(
          `INSERT INTO users (id, full_name, phone, email, password_hash, roles_json, country_code, phone_verified_at, terms_accepted_at, terms_version, status)
           VALUES
             ('usr_ord_seller', 'Librairie Faso', '+22670007201', 'seller.ord@nrisa.bf', ?, '["client","seller"]', 'BF', datetime('now'), datetime('now'), '2026.1', 'active'),
             ('usr_ord_buyer', 'Binta Acheteuse', '+22670007202', 'buyer.ord@nrisa.bf', ?, '["client"]', 'BF', datetime('now'), datetime('now'), '2026.1', 'active'),
             ('usr_ord_other', 'Oumar Autre', '+22670007203', 'other.ord@nrisa.bf', ?, '["client"]', 'BF', datetime('now'), datetime('now'), '2026.1', 'active')`,
        )
        .bind(pwHash, pwHash, pwHash)
        .run();

      await db
        .prepare(
          `INSERT INTO documents (id, seller_id, title, short_summary, full_description, category, doc_type, price_amount, currency, country_code, stock_quantity, validation_status, rights_certified)
           VALUES
             ('doc_ord_phys', 'usr_ord_seller', 'Manuel Droit OHADA', 'Résumé', 'Description complète', 'droit-fiscalite', 'physical', 3500, 'XOF', 'BF', 5, 'approved', 1),
             ('doc_ord_dig', 'usr_ord_seller', 'PDF Numérique', 'Résumé', 'Desc', 'droit-fiscalite', 'digital', 2000, 'XOF', 'BF', 0, 'approved', 1)`,
        )
        .run();

      // Adresse enregistrée pour l'acheteuse (Ouaga 2000)
      await db
        .prepare(
          `INSERT INTO delivery_addresses (id, user_id, label, recipient_name, recipient_phone, address_line, landmark, city, country_code, latitude, longitude, is_default)
           VALUES ('addr_buyer_ouaga2000', 'usr_ord_buyer', 'Maison', 'Binta Acheteuse', '+22670007202', 'Ouaga 2000, Secteur 52', 'Face pharmacie', 'Ouagadougou', 'BF', 12.3137, -1.5034, 1)`,
        )
        .run();

      app = createApp();
    });

    afterAll(async () => {
      await mf.dispose();
    });

    beforeEach(async () => {
      suffix = crypto.randomUUID().replace(/-/g, '').slice(0, 8);
      await db.exec(
        'DELETE FROM order_status_events; DELETE FROM document_stock_movements; DELETE FROM orders; DELETE FROM payment_webhook_events; DELETE FROM payment_transactions; DELETE FROM notifications;',
      );
      await db
        .prepare(`UPDATE documents SET stock_quantity = 5, validation_status = 'approved' WHERE id = 'doc_ord_phys'`)
        .run();
      await updateSettingValue(createEnv(), {
        key: 'delivery.rules',
        rawValue: {
          pricingMode: 'distance',
          flatFeeXof: 1000,
          baseFeeXof: 500,
          perKmXof: 150,
          searchRadiusKm: 10,
          acceptTimeoutSec: 60,
          gpsIntervalSec: 10,
          courierSharePercent: 85,
        },
        adminId: 'usr_ord_seller',
      });
    });

    it('calcule le devis, paie par portefeuille avec code PIN, décrémente le stock et respecte l’idempotence', async () => {
      const buyerToken = await loginUser('buyer.ord@nrisa.bf', '10.72.0.1');
      const otherToken = await loginUser('other.ord@nrisa.bf', '10.72.0.2');

      // Rejet sur document numérique (400)
      const digQuote = await app.request(
        '/v1/orders/quote',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${buyerToken}` },
          body: JSON.stringify({
            documentId: 'doc_ord_dig',
            quantity: 1,
            deliveryAddressId: 'addr_buyer_ouaga2000',
          }),
        },
        createEnv(),
      );
      expect(digQuote.status).toBe(400);

      // Devis sur document physique (2 x 3500 = 7000 + frais distance ~6.65km => 500 + 7*150 = 1550 => 8550 XOF)
      const quoteRes = await app.request(
        '/v1/orders/quote',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${buyerToken}` },
          body: JSON.stringify({
            documentId: 'doc_ord_phys',
            quantity: 2,
            deliveryAddressId: 'addr_buyer_ouaga2000',
          }),
        },
        createEnv(),
      );
      expect(quoteRes.status).toBe(200);
      const { quote } = (await quoteRes.json()) as {
        quote: {
          pricing: { subtotalAmount: number; deliveryFee: number; orderTotalAmount: number };
        };
      };
      expect(quote.pricing.subtotalAmount).toBe(7000);
      expect(quote.pricing.deliveryFee).toBe(1550);
      expect(quote.pricing.orderTotalAmount).toBe(8550);

      // Alimenter portefeuille + définir code PIN
      const wallet = await ensureUserWallet(createEnv(), 'usr_ord_buyer');
      await appendLedgerEntry(db, {
        walletId: wallet.id,
        entryType: 'topup',
        direction: 'credit',
        amount: 20_000,
        currency: 'XOF',
        referenceType: 'test_topup',
        referenceId: `top_${suffix}`,
        idempotencyKey: `top_ord_${suffix}`,
      });
      await app.request(
        '/v1/wallet/pin',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${buyerToken}` },
          body: JSON.stringify({
            currentPassword: 'NrisaOrd#2026!',
            pin: '7391',
            confirmPin: '7391',
          }),
        },
        createEnv(),
      );

      // Mauvais code PIN -> échec sans perte de stock !
      const wrongPinRes = await app.request(
        '/v1/orders',
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${buyerToken}`,
            'Idempotency-Key': `wrong_pin_${suffix}`,
          },
          body: JSON.stringify({
            documentId: 'doc_ord_phys',
            quantity: 2,
            deliveryAddressId: 'addr_buyer_ouaga2000',
            paymentMethod: 'wallet',
            pin: '0000',
          }),
        },
        createEnv(),
      );
      expect(wrongPinRes.status).toBe(401);
      const stockAfterWrongPin = await db
        .prepare(`SELECT stock_quantity FROM documents WHERE id = 'doc_ord_phys'`)
        .first<{ stock_quantity: number }>();
      expect(stockAfterWrongPin?.stock_quantity).toBe(5);

      // Paiement portefeuille valide -> 201, stock 5 -> 3, code de remise à 4 chiffres généré
      const orderRes = await app.request(
        '/v1/orders',
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${buyerToken}`,
            'Idempotency-Key': `ord_wallet_${suffix}`,
          },
          body: JSON.stringify({
            documentId: 'doc_ord_phys',
            quantity: 2,
            deliveryAddressId: 'addr_buyer_ouaga2000',
            paymentMethod: 'wallet',
            pin: '7391',
          }),
        },
        createEnv(),
      );
      expect(orderRes.status).toBe(201);
      const orderJson = (await orderRes.json()) as {
        paid: boolean;
        order: { id: string; status: string; totalAmount: number; handoffCode: string };
      };
      expect(orderJson.paid).toBe(true);
      expect(orderJson.order.status).toBe('paid');
      expect(orderJson.order.totalAmount).toBe(8550);
      expect(orderJson.order.handoffCode).toMatch(/^\d{4}$/);

      const stockAfterPaid = await db
        .prepare(`SELECT stock_quantity FROM documents WHERE id = 'doc_ord_phys'`)
        .first<{ stock_quantity: number }>();
      expect(stockAfterPaid?.stock_quantity).toBe(3);

      // Rejeu idempotent -> 200 même commande, stock inchangé (3)
      const replayRes = await app.request(
        '/v1/orders',
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${buyerToken}`,
            'Idempotency-Key': `ord_wallet_${suffix}`,
          },
          body: JSON.stringify({
            documentId: 'doc_ord_phys',
            quantity: 2,
            deliveryAddressId: 'addr_buyer_ouaga2000',
            paymentMethod: 'wallet',
            pin: '7391',
          }),
        },
        createEnv(),
      );
      expect(replayRes.status).toBe(200);
      expect(((await replayRes.json()) as { idempotentReplay: boolean }).idempotentReplay).toBe(true);

      // Isolation : un autre utilisateur ne peut pas voir la commande de Binta -> 404
      expect(
        (
          await app.request(
            `/v1/orders/${orderJson.order.id}`,
            { method: 'GET', headers: { Authorization: `Bearer ${otherToken}` } },
            createEnv(),
          )
        ).status,
      ).toBe(404);
    });

    it('paie une commande en direct Mobile Money via agrégateur, confirme par webhook signé et gère l’échec de paiement', async () => {
      const buyerToken = await loginUser('buyer.ord@nrisa.bf', '10.72.0.3');

      // Passer en mode forfait (1000 XOF)
      await updateSettingValue(createEnv(), {
        key: 'delivery.rules',
        rawValue: {
          pricingMode: 'flat',
          flatFeeXof: 1000,
          baseFeeXof: 500,
          perKmXof: 150,
          searchRadiusKm: 10,
          acceptTimeoutSec: 60,
          gpsIntervalSec: 10,
          courierSharePercent: 85,
        },
        adminId: 'usr_ord_seller',
      });

      // 1. Initiation paiement direct Mobile Money : 3500 + 1000 = 4500 XOF
      const initRes = await app.request(
        '/v1/orders',
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${buyerToken}`,
            'Idempotency-Key': `ord_momo_${suffix}`,
          },
          body: JSON.stringify({
            documentId: 'doc_ord_phys',
            quantity: 1,
            deliveryAddressId: 'addr_buyer_ouaga2000',
            paymentMethod: 'mobile_money',
            phone: '+22670007202',
          }),
        },
        createEnv(),
      );
      expect(initRes.status).toBe(201);
      const initData = (await initRes.json()) as {
        paid: boolean;
        order: { id: string; status: string; totalAmount: number; handoffCode: string | null };
        payment: { transactionId: string; providerReference: string; totalCharged: number };
      };
      expect(initData.paid).toBe(false);
      expect(initData.order.status).toBe('pending_payment');
      expect(initData.order.totalAmount).toBe(4500);
      expect(initData.order.handoffCode).toBeNull();

      // 2. Webhook signé payment.succeeded -> commande passe à paid, stock 5 -> 4, code de remise révélé
      const whRes = await sendSignedWebhook({
        eventId: `evt_ord_ok_${suffix}`,
        eventType: 'payment.succeeded',
        providerName: 'nrisa_sandbox_aggregator',
        providerReference: initData.payment.providerReference,
        amount: initData.payment.totalCharged,
        currency: 'XOF',
      });
      expect(whRes.status).toBe(200);
      const whData = (await whRes.json()) as { orderId: string; orderStatus: string };
      expect(whData.orderId).toBe(initData.order.id);
      expect(whData.orderStatus).toBe('paid');

      // Vérifier via GET /v1/orders/payments/:txId
      const statusRes = await app.request(
        `/v1/orders/payments/${initData.payment.transactionId}`,
        { method: 'GET', headers: { Authorization: `Bearer ${buyerToken}` } },
        createEnv(),
      );
      expect(statusRes.status).toBe(200);
      const statusData = (await statusRes.json()) as {
        order: { status: string; handoffCode: string };
      };
      expect(statusData.order.status).toBe('paid');
      expect(statusData.order.handoffCode).toMatch(/^\d{4}$/);

      // 3. Paiement direct échoué -> commande passe à cancelled sans décrémenter le stock
      const failInitRes = await app.request(
        '/v1/orders',
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${buyerToken}`,
            'Idempotency-Key': `ord_momo_fail_${suffix}`,
          },
          body: JSON.stringify({
            documentId: 'doc_ord_phys',
            quantity: 1,
            deliveryAddressId: 'addr_buyer_ouaga2000',
            paymentMethod: 'mobile_money',
            phone: '+22670007202',
          }),
        },
        createEnv(),
      );
      const failInit = (await failInitRes.json()) as {
        order: { id: string };
        payment: { providerReference: string; totalCharged: number };
      };

      const failWhRes = await sendSignedWebhook({
        eventId: `evt_ord_fail_${suffix}`,
        eventType: 'payment.failed',
        providerName: 'nrisa_sandbox_aggregator',
        providerReference: failInit.payment.providerReference,
        amount: failInit.payment.totalCharged,
        currency: 'XOF',
        failureReason: 'Solde Mobile Money insuffisant',
      });
      expect(failWhRes.status).toBe(200);

      const cancelledRow = await db
        .prepare('SELECT status FROM orders WHERE id = ?')
        .bind(failInit.order.id)
        .first<{ status: string }>();
      expect(cancelledRow?.status).toBe('cancelled');
    });
  });
});
