import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { Miniflare } from 'miniflare';
import { resolve } from 'node:path';
import { createApp } from '../src/app';
import { hashPassword } from '../src/lib/crypto';
import { appendLedgerEntry, ensureUserWallet } from '../src/lib/ledger';
import { canTransitionOrderStatus } from '../src/lib/order-lifecycle';
import type { EnvBindings } from '../src/types/env';
import { applyAllMigrations, applySqlFile } from './helpers/d1';

describe('Gestion du stock vendeur et statuts de commande (Étape 7.3)', () => {
  describe('Machine à états pure des commandes', () => {
    it('valide les transitions autorisées et refuse les retours arrière ou sauts illégaux', () => {
      expect(canTransitionOrderStatus('pending_payment', 'paid')).toBe(true);
      expect(canTransitionOrderStatus('paid', 'awaiting_courier')).toBe(true);
      expect(canTransitionOrderStatus('awaiting_courier', 'courier_assigned')).toBe(true);
      expect(canTransitionOrderStatus('courier_assigned', 'picked_up')).toBe(true);
      expect(canTransitionOrderStatus('picked_up', 'in_transit')).toBe(true);
      expect(canTransitionOrderStatus('in_transit', 'delivered')).toBe(true);

      // Transitions interdites
      expect(canTransitionOrderStatus('pending_payment', 'delivered')).toBe(false);
      expect(canTransitionOrderStatus('paid', 'delivered')).toBe(false);
      expect(canTransitionOrderStatus('cancelled', 'paid')).toBe(false);
      expect(canTransitionOrderStatus('delivered', 'cancelled')).toBe(false);
    });
  });

  describe('Intégration API — stock vendeur, mouvements et préparation commande', () => {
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
          body: JSON.stringify({ identifier: email, password: 'NrisaStk#2026!' }),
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
        d1Databases: { DB: 'test-order-stock-status-db' },
        kvNamespaces: ['SETTINGS_KV'],
      });
      db = await mf.getD1Database('DB');
      kv = (await mf.getKVNamespace('SETTINGS_KV')) as unknown as KVNamespace;

      await applyAllMigrations(db, resolve(process.cwd(), 'migrations'));
      await applySqlFile(db, resolve(process.cwd(), 'seeds/0001_dev_seed.sql'));

      const pwHash = await hashPassword('NrisaStk#2026!');
      await db
        .prepare(
          `INSERT INTO users (id, full_name, phone, email, password_hash, roles_json, country_code, phone_verified_at, terms_accepted_at, terms_version, status)
           VALUES
             ('usr_stk_seller1', 'Librairie Ouaga', '+22670007301', 'seller1.stk@nrisa.bf', ?, '["client","seller"]', 'BF', datetime('now'), datetime('now'), '2026.1', 'active'),
             ('usr_stk_seller2', 'Autre Vendeur', '+22670007302', 'seller2.stk@nrisa.bf', ?, '["client","seller"]', 'BF', datetime('now'), datetime('now'), '2026.1', 'active'),
             ('usr_stk_buyer', 'Moussa Client', '+22670007303', 'buyer.stk@nrisa.bf', ?, '["client"]', 'BF', datetime('now'), datetime('now'), '2026.1', 'active')`,
        )
        .bind(pwHash, pwHash, pwHash)
        .run();

      await db
        .prepare(
          `INSERT INTO documents (id, seller_id, title, short_summary, full_description, category, doc_type, price_amount, currency, country_code, stock_quantity, validation_status, rights_certified)
           VALUES
             ('doc_stk_phys', 'usr_stk_seller1', 'Guide Procédure Civile', 'Résumé', 'Desc', 'droit-fiscalite', 'physical', 3000, 'XOF', 'BF', 4, 'approved', 1),
             ('doc_stk_dig', 'usr_stk_seller1', 'Version Numérique', 'Résumé', 'Desc', 'droit-fiscalite', 'digital', 2000, 'XOF', 'BF', 0, 'approved', 1)`,
        )
        .run();

      await db
        .prepare(
          `INSERT INTO delivery_addresses (id, user_id, label, recipient_name, recipient_phone, address_line, city, country_code, latitude, longitude, is_default)
           VALUES ('addr_stk_buyer', 'usr_stk_buyer', 'Bureau', 'Moussa Client', '+22670007303', 'Centre-ville', 'Ouagadougou', 'BF', 12.3714, -1.5197, 1)`,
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
        'DELETE FROM order_status_events; DELETE FROM document_stock_movements; DELETE FROM deliveries; DELETE FROM orders; DELETE FROM notifications;',
      );
      await db
        .prepare(`UPDATE documents SET stock_quantity = 4, validation_status = 'approved' WHERE id = 'doc_stk_phys'`)
        .run();
    });

    it('trace les mouvements de stock vendeur (delta, set, rupture, isolation) et le passage de commande paid -> awaiting_courier', async () => {
      const seller1Token = await loginUser('seller1.stk@nrisa.bf', '10.73.0.1');
      const seller2Token = await loginUser('seller2.stk@nrisa.bf', '10.73.0.2');
      const buyerToken = await loginUser('buyer.stk@nrisa.bf', '10.73.0.3');

      // 1. Refus stock sur document numérique (400) et sur document d'un autre vendeur (404)
      const digRes = await app.request(
        '/v1/seller/documents/doc_stk_dig/stock',
        {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${seller1Token}` },
          body: JSON.stringify({ mode: 'set', quantity: 10 }),
        },
        createEnv(),
      );
      expect(digRes.status).toBe(400);

      const crossSellerRes = await app.request(
        '/v1/seller/documents/doc_stk_phys/stock',
        {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${seller2Token}` },
          body: JSON.stringify({ mode: 'delta', quantity: 5 }),
        },
        createEnv(),
      );
      expect(crossSellerRes.status).toBe(404);

      // 2. Réapprovisionnement vendeur (+6 => 4 -> 10), puis ajustement négatif interdit (-15 => 400)
      const restockRes = await app.request(
        '/v1/seller/documents/doc_stk_phys/stock',
        {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${seller1Token}` },
          body: JSON.stringify({ mode: 'delta', quantity: 6, note: 'Arrivage imprimeur' }),
        },
        createEnv(),
      );
      expect(restockRes.status).toBe(200);
      const restockJson = (await restockRes.json()) as {
        stock: { stockBefore: number; stockAfter: number; delta: number; lowStockWarning: boolean };
      };
      expect(restockJson.stock).toMatchObject({
        stockBefore: 4,
        stockAfter: 10,
        delta: 6,
        lowStockWarning: false,
      });

      const negStockRes = await app.request(
        '/v1/seller/documents/doc_stk_phys/stock',
        {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${seller1Token}` },
          body: JSON.stringify({ mode: 'delta', quantity: -15 }),
        },
        createEnv(),
      );
      expect(negStockRes.status).toBe(400);

      // 3. Commande client (x2) par portefeuille -> stock 10 -> 8 + mouvement order_reserved + événement paid
      const wallet = await ensureUserWallet(createEnv(), 'usr_stk_buyer');
      await appendLedgerEntry(db, {
        walletId: wallet.id,
        entryType: 'topup',
        direction: 'credit',
        amount: 25_000,
        currency: 'XOF',
        referenceType: 'test_topup',
        referenceId: `stk_${suffix}`,
        idempotencyKey: `top_stk_${suffix}`,
      });
      await app.request(
        '/v1/wallet/pin',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${buyerToken}` },
          body: JSON.stringify({
            currentPassword: 'NrisaStk#2026!',
            pin: '6142',
            confirmPin: '6142',
          }),
        },
        createEnv(),
      );

      const orderRes = await app.request(
        '/v1/orders',
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${buyerToken}`,
            'Idempotency-Key': `stk_ord_${suffix}`,
          },
          body: JSON.stringify({
            documentId: 'doc_stk_phys',
            quantity: 2,
            deliveryAddressId: 'addr_stk_buyer',
            paymentMethod: 'wallet',
            pin: '6142',
          }),
        },
        createEnv(),
      );
      expect(orderRes.status).toBe(201);
      const orderId = ((await orderRes.json()) as { order: { id: string } }).order.id;

      // 4. Vérifier l'historique des mouvements de stock (order_reserved + seller_restock)
      const historyRes = await app.request(
        '/v1/seller/documents/doc_stk_phys/stock-movements',
        { method: 'GET', headers: { Authorization: `Bearer ${seller1Token}` } },
        createEnv(),
      );
      expect(historyRes.status).toBe(200);
      const history = (await historyRes.json()) as {
        currentStock: number;
        movements: Array<{ movementType: string; delta: number; stockAfter: number }>;
      };
      expect(history.currentStock).toBe(8);
      expect(history.movements.map((m) => m.movementType)).toContain('order_reserved');
      expect(history.movements.map((m) => m.movementType)).toContain('seller_restock');

      // 5. Un autre vendeur ne peut pas marquer la commande prête (404)
      expect(
        (
          await app.request(
            `/v1/seller/dashboard/orders/${orderId}/ready`,
            { method: 'POST', headers: { Authorization: `Bearer ${seller2Token}` } },
            createEnv(),
          )
        ).status,
      ).toBe(404);

      // 6. Vendeur propriétaire marque la commande prête -> paid -> awaiting_courier + livraison searching créée
      const readyRes = await app.request(
        `/v1/seller/dashboard/orders/${orderId}/ready`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${seller1Token}` },
          body: JSON.stringify({ note: 'Colis scellé à la réception' }),
        },
        createEnv(),
      );
      expect(readyRes.status).toBe(200);
      const readyJson = (await readyRes.json()) as {
        status: string;
        delivery: { status: string; courierPayout: number } | null;
      };
      expect(readyJson.status).toBe('awaiting_courier');
      expect(readyJson.delivery?.status).toBe('searching');

      // Re-tenter /ready sur une commande déjà awaiting_courier -> 409 INVALID_ORDER_TRANSITION
      const doubleReadyRes = await app.request(
        `/v1/seller/dashboard/orders/${orderId}/ready`,
        { method: 'POST', headers: { Authorization: `Bearer ${seller1Token}` } },
        createEnv(),
      );
      expect(doubleReadyRes.status).toBe(409);

      // 7. Vérifier la chronologie des statuts côté acheteur (GET /v1/orders/:id) et côté vendeur
      const buyerDetailRes = await app.request(
        `/v1/orders/${orderId}`,
        { method: 'GET', headers: { Authorization: `Bearer ${buyerToken}` } },
        createEnv(),
      );
      expect(buyerDetailRes.status).toBe(200);
      const buyerDetail = (await buyerDetailRes.json()) as {
        order: { status: string };
        timeline: Array<{ toStatus: string }>;
      };
      expect(buyerDetail.order.status).toBe('awaiting_courier');
      expect(buyerDetail.timeline.map((e) => e.toStatus)).toEqual(['paid', 'awaiting_courier']);

      const sellerDetailRes = await app.request(
        `/v1/seller/dashboard/orders/${orderId}`,
        { method: 'GET', headers: { Authorization: `Bearer ${seller1Token}` } },
        createEnv(),
      );
      expect(sellerDetailRes.status).toBe(200);
      expect(
        ((await sellerDetailRes.json()) as { timeline: Array<{ toStatus: string }> }).timeline.map(
          (e) => e.toStatus,
        ),
      ).toEqual(['paid', 'awaiting_courier']);
    });
  });
});
