import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { Miniflare } from 'miniflare';
import { resolve } from 'node:path';
import { createApp } from '../src/app';
import { hashPassword } from '../src/lib/crypto';
import { appendLedgerEntry, ensureUserWallet } from '../src/lib/ledger';
import { evaluateOrderCancellationPolicy } from '../src/lib/order-cancellation';
import { updateSettingValue } from '../src/lib/settings';
import type { EnvBindings } from '../src/types/env';
import { applyAllMigrations, applySqlFile } from './helpers/d1';

describe('Annulation et remboursement selon les règles admin (Étape 7.5)', () => {
  describe('Moteur pur de règles d’annulation et remboursement', () => {
    const baseRules = {
      pricingMode: 'distance' as const,
      flatFeeXof: 1000,
      baseFeeXof: 500,
      perKmXof: 150,
      searchRadiusKm: 10,
      acceptTimeoutSec: 60,
      gpsIntervalSec: 10,
      courierSharePercent: 85,
      allowClientCancelBeforePickup: true,
      freeCancelWindowMinutes: 15,
      refundDeliveryFeeAfterCourierAssigned: false,
      cancellationPenaltyPercent: 10,
    };

    it('calcule exactement remboursement intégral, partiel hors délai gratuit et refus après récupération', () => {
      const now = Date.now();

      // Avant attribution livreur -> 100 % remboursé
      const beforeCourier = evaluateOrderCancellationPolicy({
        status: 'awaiting_courier',
        subtotalAmount: 4000,
        deliveryFee: 1000,
        totalAmount: 5000,
        paidAtMs: now - 60 * 60_000,
        nowMs: now,
        actorRole: 'buyer',
        deliveryRules: baseRules,
      });
      expect(beforeCourier).toMatchObject({
        allowed: true,
        refundAmount: 5000,
        retainedAmount: 0,
        restoreStock: true,
      });

      // Livreur attribué + hors délai gratuit 15 min -> pénalité 10 % sur 4000 (400) + livraison retenue (1000) => 3600 remboursés
      const afterCourierLate = evaluateOrderCancellationPolicy({
        status: 'courier_assigned',
        subtotalAmount: 4000,
        deliveryFee: 1000,
        totalAmount: 5000,
        paidAtMs: now - 30 * 60_000,
        nowMs: now,
        actorRole: 'buyer',
        deliveryRules: baseRules,
      });
      expect(afterCourierLate).toMatchObject({
        allowed: true,
        refundAmount: 3600,
        retainedAmount: 1400,
        restoreStock: true,
        withinFreeWindow: false,
      });

      // Déjà récupérée -> refusée pour client et vendeur
      const pickedUp = evaluateOrderCancellationPolicy({
        status: 'picked_up',
        subtotalAmount: 4000,
        deliveryFee: 1000,
        totalAmount: 5000,
        paidAtMs: now - 5 * 60_000,
        nowMs: now,
        actorRole: 'buyer',
        deliveryRules: baseRules,
      });
      expect(pickedUp.allowed).toBe(false);
      expect(pickedUp.denyCode).toBe('ORDER_ALREADY_PICKED_UP');
    });
  });

  describe('Intégration API — annulation client/vendeur, restitution stock, remboursement portefeuille et règles admin', () => {
    let mf: Miniflare;
    let db: D1Database;
    let kv: KVNamespace;
    let app: ReturnType<typeof createApp>;
    let suffix = '';

    const jwtSecret = 'test-nrisa-jwt-access-secret-minimum-32-chars';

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
          body: JSON.stringify({ identifier: email, password: 'NrisaCan#2026!' }),
        },
        createEnv(),
      );
      expect(res.status).toBe(200);
      return ((await res.json()) as { accessToken: string }).accessToken;
    }

    async function placePaidOrder(buyerToken: string, tag: string): Promise<{
      orderId: string;
      totalAmount: number;
    }> {
      const res = await app.request(
        '/v1/orders',
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${buyerToken}`,
            'Idempotency-Key': `can_${tag}_${suffix}`,
          },
          body: JSON.stringify({
            documentId: 'doc_can_phys',
            quantity: 1,
            deliveryAddressId: 'addr_can_buyer',
            paymentMethod: 'wallet',
            pin: '3184',
          }),
        },
        createEnv(),
      );
      expect(res.status).toBe(201);
      const data = (await res.json()) as { order: { id: string; totalAmount: number } };
      return { orderId: data.order.id, totalAmount: data.order.totalAmount };
    }

    beforeAll(async () => {
      mf = new Miniflare({
        modules: true,
        script: 'export default { fetch() { return new Response("ok"); } }',
        d1Databases: { DB: 'test-order-cancellation-db' },
        kvNamespaces: ['SETTINGS_KV'],
      });
      db = await mf.getD1Database('DB');
      kv = (await mf.getKVNamespace('SETTINGS_KV')) as unknown as KVNamespace;

      await applyAllMigrations(db, resolve(process.cwd(), 'migrations'));
      await applySqlFile(db, resolve(process.cwd(), 'seeds/0001_dev_seed.sql'));

      const pwHash = await hashPassword('NrisaCan#2026!');
      await db
        .prepare(
          `INSERT INTO users (id, full_name, phone, email, password_hash, roles_json, country_code, phone_verified_at, terms_accepted_at, terms_version, status)
           VALUES
             ('usr_can_seller', 'Librairie Annul', '+22670007501', 'seller.can@nrisa.bf', ?, '["client","seller"]', 'BF', datetime('now'), datetime('now'), '2026.1', 'active'),
             ('usr_can_buyer', 'Aïcha Cliente', '+22670007502', 'buyer.can@nrisa.bf', ?, '["client"]', 'BF', datetime('now'), datetime('now'), '2026.1', 'active')`,
        )
        .bind(pwHash, pwHash)
        .run();

      await db
        .prepare(
          `INSERT INTO documents (id, seller_id, title, short_summary, full_description, category, doc_type, price_amount, currency, country_code, stock_quantity, validation_status, rights_certified)
           VALUES ('doc_can_phys', 'usr_can_seller', 'Traité de Commerce', 'Résumé', 'Desc', 'droit-fiscalite', 'physical', 4000, 'XOF', 'BF', 10, 'approved', 1)`,
        )
        .run();

      await db
        .prepare(
          `INSERT INTO delivery_addresses (id, user_id, label, recipient_name, recipient_phone, address_line, city, country_code, latitude, longitude, is_default)
           VALUES ('addr_can_buyer', 'usr_can_buyer', 'Maison', 'Aïcha Cliente', '+22670007502', 'Centre-ville', 'Ouagadougou', 'BF', 12.3714, -1.5197, 1)`,
        )
        .run();

      const wallet = await ensureUserWallet(createEnv(), 'usr_can_buyer');
      await appendLedgerEntry(db, {
        walletId: wallet.id,
        entryType: 'topup',
        direction: 'credit',
        amount: 50_000,
        currency: 'XOF',
        referenceType: 'test_topup',
        referenceId: 'can_init_topup',
        idempotencyKey: 'top_can_init',
      });

      app = createApp();
      const buyerTok = await loginUser('buyer.can@nrisa.bf', '10.75.0.1');
      await app.request(
        '/v1/wallet/pin',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${buyerTok}` },
          body: JSON.stringify({
            currentPassword: 'NrisaCan#2026!',
            pin: '3184',
            confirmPin: '3184',
          }),
        },
        createEnv(),
      );
    });

    afterAll(async () => {
      await mf.dispose();
    });

    beforeEach(async () => {
      suffix = crypto.randomUUID().replace(/-/g, '').slice(0, 8);
      await db.exec(
        'DELETE FROM order_status_events; DELETE FROM document_stock_movements; DELETE FROM deliveries; DELETE FROM wallet_refunds; DELETE FROM orders; DELETE FROM notifications;',
      );
      await db.prepare(`UPDATE documents SET stock_quantity = 10 WHERE id = 'doc_can_phys'`).run();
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
          allowClientCancelBeforePickup: true,
          freeCancelWindowMinutes: 15,
          refundDeliveryFeeAfterCourierAssigned: false,
          cancellationPenaltyPercent: 10,
        },
        adminId: 'usr_can_seller',
      });
    });

    it('annule une commande en recherche de livreur (100 % remboursé, stock restitué, zéro double remboursement) et applique les règles admin dynamiques', async () => {
      const buyerToken = await loginUser('buyer.can@nrisa.bf', '10.75.0.2');
      const sellerToken = await loginUser('seller.can@nrisa.bf', '10.75.0.3');

      // 1. Commande (4000 + 1000 = 5000 XOF) -> stock 10 -> 9 -> vendeur prêt (awaiting_courier)
      const { orderId, totalAmount } = await placePaidOrder(buyerToken, 'full');
      expect(totalAmount).toBe(5000);
      await app.request(
        `/v1/seller/dashboard/orders/${orderId}/ready`,
        { method: 'POST', headers: { Authorization: `Bearer ${sellerToken}` } },
        createEnv(),
      );

      // Client annule avant attribution livreur -> 5000 XOF remboursés + stock 9 -> 10 + course annulée
      const cancelRes = await app.request(
        `/v1/orders/${orderId}/cancel`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${buyerToken}` },
          body: JSON.stringify({ reason: 'Changement de disponibilité' }),
        },
        createEnv(),
      );
      expect(cancelRes.status).toBe(200);
      const { cancellation } = (await cancelRes.json()) as {
        cancellation: {
          status: string;
          stockRestored: boolean;
          refundAmount: number;
          retainedAmount: number;
          refundId: string;
        };
      };
      expect(cancellation).toMatchObject({
        status: 'cancelled',
        stockRestored: true,
        refundAmount: 5000,
        retainedAmount: 0,
      });
      expect(cancellation.refundId).toMatch(/^ref_/);

      const stockAfter = await db
        .prepare(`SELECT stock_quantity FROM documents WHERE id = 'doc_can_phys'`)
        .first<{ stock_quantity: number }>();
      expect(stockAfter?.stock_quantity).toBe(10);

      // 2e tentative d'annulation -> 409 ORDER_ALREADY_CANCELLED (aucun double remboursement)
      const doubleCancel = await app.request(
        `/v1/orders/${orderId}/cancel`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${buyerToken}` },
          body: JSON.stringify({ reason: 'Doublon' }),
        },
        createEnv(),
      );
      expect(doubleCancel.status).toBe(409);

      // 2. Commande avec livreur attribué hors délai gratuit -> pénalité 10 % + frais livraison retenus = 3600 remboursés
      const { orderId: lateOrderId } = await placePaidOrder(buyerToken, 'late');
      await db
        .prepare(
          `UPDATE orders
           SET status = 'courier_assigned',
               paid_at = datetime('now', '-40 minutes')
           WHERE id = ?`,
        )
        .bind(lateOrderId)
        .run();

      const lateCancelRes = await app.request(
        `/v1/orders/${lateOrderId}/cancel`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${buyerToken}` },
          body: JSON.stringify({ reason: 'Annulation tardive' }),
        },
        createEnv(),
      );
      expect(lateCancelRes.status).toBe(200);
      expect(
        ((await lateCancelRes.json()) as {
          cancellation: { refundAmount: number; retainedAmount: number };
        }).cancellation,
      ).toMatchObject({
        refundAmount: 3600,
        retainedAmount: 1400,
      });

      // 3. Admin désactive allowClientCancelBeforePickup -> client bloqué (403) mais vendeur peut annuler avec 100 % remboursé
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
          allowClientCancelBeforePickup: false,
          freeCancelWindowMinutes: 15,
          refundDeliveryFeeAfterCourierAssigned: false,
          cancellationPenaltyPercent: 10,
        },
        adminId: 'usr_can_seller',
      });

      const { orderId: lockedOrderId } = await placePaidOrder(buyerToken, 'locked');
      const clientDeniedRes = await app.request(
        `/v1/orders/${lockedOrderId}/cancel`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${buyerToken}` },
          body: JSON.stringify({ reason: 'Test bloqué' }),
        },
        createEnv(),
      );
      expect(clientDeniedRes.status).toBe(403);
      expect(((await clientDeniedRes.json()) as { error: { code: string } }).error.code).toBe(
        'CLIENT_CANCELLATION_DISABLED',
      );

      // Annulation par le vendeur -> autorisée avec remboursement intégral (5000 XOF)
      const sellerCancelRes = await app.request(
        `/v1/seller/dashboard/orders/${lockedOrderId}/cancel`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${sellerToken}` },
          body: JSON.stringify({ reason: 'Exemplaire endommagé en rayon' }),
        },
        createEnv(),
      );
      expect(sellerCancelRes.status).toBe(200);
      expect(
        ((await sellerCancelRes.json()) as { cancellation: { refundAmount: number } }).cancellation
          .refundAmount,
      ).toBe(5000);
    });
  });
});
