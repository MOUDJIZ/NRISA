import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { Miniflare } from 'miniflare';
import { resolve } from 'node:path';
import { createApp } from '../src/app';
import { hashPassword } from '../src/lib/crypto';
import { appendLedgerEntry, ensureUserWallet } from '../src/lib/ledger';
import {
  advanceOrderStatusWithNotification,
  buildClientTrackingSteps,
} from '../src/lib/order-lifecycle';
import type { SmsMessage, SmsProvider } from '../src/lib/sms';
import type { EnvBindings } from '../src/types/env';
import { applyAllMigrations, applySqlFile } from './helpers/d1';

describe('Suivi de commande côté client et notifications à chaque étape (Étape 7.4)', () => {
  describe('Construction pure des étapes de suivi client', () => {
    it('calcule exactement completed, current et reachedAt sur les 6 étapes', () => {
      const steps = buildClientTrackingSteps('in_transit', [
        {
          id: 'e1',
          orderId: 'o1',
          fromStatus: null,
          toStatus: 'paid',
          actorId: 'u1',
          actorRole: 'buyer',
          note: null,
          createdAt: '2026-12-07 10:00:00',
        },
        {
          id: 'e2',
          orderId: 'o1',
          fromStatus: 'paid',
          toStatus: 'awaiting_courier',
          actorId: 's1',
          actorRole: 'seller',
          note: null,
          createdAt: '2026-12-07 10:05:00',
        },
        {
          id: 'e3',
          orderId: 'o1',
          fromStatus: 'awaiting_courier',
          toStatus: 'in_transit',
          actorId: 'c1',
          actorRole: 'courier',
          note: null,
          createdAt: '2026-12-07 10:20:00',
        },
      ]);

      expect(steps).toHaveLength(6);
      expect(steps[0]).toMatchObject({ code: 'paid', completed: true, current: false });
      expect(steps[4]).toMatchObject({
        code: 'in_transit',
        completed: false,
        current: true,
        reachedAt: '2026-12-07 10:20:00',
      });
      expect(steps[5]).toMatchObject({ code: 'delivered', completed: false, current: false });
    });
  });

  describe('Intégration API — suivi /v1/orders/:id et centre /v1/notifications', () => {
    let mf: Miniflare;
    let db: D1Database;
    let kv: KVNamespace;
    let app: ReturnType<typeof createApp>;
    let suffix = '';
    const sentSms: SmsMessage[] = [];
    const spySmsProvider: SmsProvider = {
      async send(msg) {
        sentSms.push(msg);
      },
    };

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
          body: JSON.stringify({ identifier: email, password: 'NrisaTrk#2026!' }),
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
        d1Databases: { DB: 'test-order-tracking-db' },
        kvNamespaces: ['SETTINGS_KV'],
      });
      db = await mf.getD1Database('DB');
      kv = (await mf.getKVNamespace('SETTINGS_KV')) as unknown as KVNamespace;

      await applyAllMigrations(db, resolve(process.cwd(), 'migrations'));
      await applySqlFile(db, resolve(process.cwd(), 'seeds/0001_dev_seed.sql'));

      const pwHash = await hashPassword('NrisaTrk#2026!');
      await db
        .prepare(
          `INSERT INTO users (id, full_name, phone, email, password_hash, roles_json, country_code, phone_verified_at, terms_accepted_at, terms_version, status)
           VALUES
             ('usr_trk_seller', 'Éditions Centre', '+22670007401', 'seller.trk@nrisa.bf', ?, '["client","seller"]', 'BF', datetime('now'), datetime('now'), '2026.1', 'active'),
             ('usr_trk_buyer', 'Mariam Cliente', '+22670007402', 'buyer.trk@nrisa.bf', ?, '["client"]', 'BF', datetime('now'), datetime('now'), '2026.1', 'active'),
             ('usr_trk_courier', 'Seydou Livreur', '+22670007403', 'courier.trk@nrisa.bf', ?, '["client","courier"]', 'BF', datetime('now'), datetime('now'), '2026.1', 'active'),
             ('usr_trk_other', 'Autre Client', '+22670007404', 'other.trk@nrisa.bf', ?, '["client"]', 'BF', datetime('now'), datetime('now'), '2026.1', 'active')`,
        )
        .bind(pwHash, pwHash, pwHash, pwHash)
        .run();

      await db
        .prepare(
          `INSERT INTO documents (id, seller_id, title, short_summary, full_description, category, doc_type, price_amount, currency, country_code, stock_quantity, validation_status, rights_certified)
           VALUES ('doc_trk_phys', 'usr_trk_seller', 'Annales Comptabilité', 'Résumé', 'Desc', 'droit-fiscalite', 'physical', 4000, 'XOF', 'BF', 10, 'approved', 1)`,
        )
        .run();

      await db
        .prepare(
          `INSERT INTO delivery_addresses (id, user_id, label, recipient_name, recipient_phone, address_line, city, country_code, latitude, longitude, is_default)
           VALUES ('addr_trk_buyer', 'usr_trk_buyer', 'Maison', 'Mariam Cliente', '+22670007402', 'Gounghin Secteur 8', 'Ouagadougou', 'BF', 12.3629, -1.5535, 1)`,
        )
        .run();

      app = createApp({ smsProvider: spySmsProvider });
    });

    afterAll(async () => {
      await mf.dispose();
    });

    beforeEach(async () => {
      suffix = crypto.randomUUID().replace(/-/g, '').slice(0, 8);
      sentSms.length = 0;
      await db.exec(
        'DELETE FROM order_status_events; DELETE FROM document_stock_movements; DELETE FROM deliveries; DELETE FROM orders; DELETE FROM notifications;',
      );
      await db.prepare(`UPDATE documents SET stock_quantity = 10 WHERE id = 'doc_trk_phys'`).run();
    });

    it('suit toutes les étapes de la commande avec notifications client, SMS clés et gestion des notifications lues/non lues', async () => {
      const buyerToken = await loginUser('buyer.trk@nrisa.bf', '10.74.0.1');
      const sellerToken = await loginUser('seller.trk@nrisa.bf', '10.74.0.2');
      const otherToken = await loginUser('other.trk@nrisa.bf', '10.74.0.3');

      const wallet = await ensureUserWallet(createEnv(), 'usr_trk_buyer');
      await appendLedgerEntry(db, {
        walletId: wallet.id,
        entryType: 'topup',
        direction: 'credit',
        amount: 20_000,
        currency: 'XOF',
        referenceType: 'test_topup',
        referenceId: `trk_${suffix}`,
        idempotencyKey: `top_trk_${suffix}`,
      });
      await app.request(
        '/v1/wallet/pin',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${buyerToken}` },
          body: JSON.stringify({
            currentPassword: 'NrisaTrk#2026!',
            pin: '8426',
            confirmPin: '8426',
          }),
        },
        createEnv(),
      );

      // 1. Création et paiement commande
      const orderRes = await app.request(
        '/v1/orders',
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${buyerToken}`,
            'Idempotency-Key': `trk_ord_${suffix}`,
          },
          body: JSON.stringify({
            documentId: 'doc_trk_phys',
            quantity: 1,
            deliveryAddressId: 'addr_trk_buyer',
            paymentMethod: 'wallet',
            pin: '8426',
          }),
        },
        createEnv(),
      );
      expect(orderRes.status).toBe(201);
      const orderId = ((await orderRes.json()) as { order: { id: string } }).order.id;

      // 2. Vendeur prépare -> awaiting_courier
      expect(
        (
          await app.request(
            `/v1/seller/dashboard/orders/${orderId}/ready`,
            { method: 'POST', headers: { Authorization: `Bearer ${sellerToken}` } },
            createEnv(),
          )
        ).status,
      ).toBe(200);

      // 3. Progression livraison : courier_assigned -> picked_up -> in_transit -> delivered
      await db
        .prepare(`UPDATE deliveries SET courier_id = 'usr_trk_courier', status = 'accepted', accepted_at = datetime('now') WHERE order_id = ?`)
        .bind(orderId)
        .run();

      for (const nextStatus of ['courier_assigned', 'picked_up', 'in_transit', 'delivered'] as const) {
        await advanceOrderStatusWithNotification(createEnv(), {
          orderId,
          toStatus: nextStatus,
          actorId: 'usr_trk_courier',
          actorRole: 'courier',
          smsProvider: spySmsProvider,
        });
      }

      // Vérifier que les SMS ont bien été déclenchés sur in_transit et delivered
      const notifSms = sentSms.filter((m) => m.purpose === 'notification');
      expect(notifSms).toHaveLength(2);
      expect(notifSms[0]?.to).toBe('+22670007402');

      // 4. Vérifier GET /v1/orders/:id complet (6 étapes toutes complétées, livreur visible, canCancel = false)
      const detailRes = await app.request(
        `/v1/orders/${orderId}`,
        { method: 'GET', headers: { Authorization: `Bearer ${buyerToken}` } },
        createEnv(),
      );
      expect(detailRes.status).toBe(200);
      const detail = (await detailRes.json()) as {
        order: { status: string };
        steps: Array<{ code: string; completed: boolean }>;
        delivery: { courierName: string; courierPhone: string } | null;
        canCancel: boolean;
      };
      expect(detail.order.status).toBe('delivered');
      expect(detail.steps.every((s) => s.completed)).toBe(true);
      expect(detail.delivery?.courierName).toBe('Seydou Livreur');
      expect(detail.delivery?.courierPhone).toBe('+22670007403');
      expect(detail.canCancel).toBe(false);

      // 5. Vérifier /v1/notifications côté cliente (6 notifications reçues pour chaque étape)
      const notifsRes = await app.request(
        '/v1/notifications?unreadOnly=true',
        { method: 'GET', headers: { Authorization: `Bearer ${buyerToken}` } },
        createEnv(),
      );
      expect(notifsRes.status).toBe(200);
      const notifsData = (await notifsRes.json()) as {
        unreadCount: number;
        notifications: Array<{ id: string; title: string; read: boolean }>;
      };
      expect(notifsData.unreadCount).toBeGreaterThanOrEqual(6);
      expect(notifsData.notifications.some((n) => n.title === 'Document livré')).toBe(true);

      // Isolation : un autre client ne peut pas marquer la notification de Mariam comme lue -> 404
      const firstNotifId = notifsData.notifications[0]!.id;
      expect(
        (
          await app.request(
            `/v1/notifications/${firstNotifId}/read`,
            { method: 'PATCH', headers: { Authorization: `Bearer ${otherToken}` } },
            createEnv(),
          )
        ).status,
      ).toBe(404);

      // Marquer 1 notification lue puis toutes lues -> unreadCount = 0
      const markOneRes = await app.request(
        `/v1/notifications/${firstNotifId}/read`,
        { method: 'PATCH', headers: { Authorization: `Bearer ${buyerToken}` } },
        createEnv(),
      );
      expect(markOneRes.status).toBe(200);
      expect(((await markOneRes.json()) as { notification: { read: boolean } }).notification.read).toBe(
        true,
      );

      const markAllRes = await app.request(
        '/v1/notifications/read-all',
        { method: 'POST', headers: { Authorization: `Bearer ${buyerToken}` } },
        createEnv(),
      );
      expect(markAllRes.status).toBe(200);

      const afterReadAll = await app.request(
        '/v1/notifications?unreadOnly=true',
        { method: 'GET', headers: { Authorization: `Bearer ${buyerToken}` } },
        createEnv(),
      );
      expect(((await afterReadAll.json()) as { unreadCount: number }).unreadCount).toBe(0);
    });
  });
});
