import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { Miniflare } from 'miniflare';
import { resolve } from 'node:path';
import { createApp } from '../src/app';
import { hashPassword } from '../src/lib/crypto';
import {
  DeliveryTrackerCore,
  MAX_TRAIL_POINTS,
  type TrackerSocketAdapter,
} from '../src/lib/delivery-tracker-core';
import {
  closeDeliveryTracker,
  estimateDeliveryEtaMinutes,
} from '../src/lib/delivery-tracking';
import type { EnvBindings } from '../src/types/env';
import { applyAllMigrations, applySqlFile } from './helpers/d1';

interface MockSocketRecord extends TrackerSocketAdapter {
  sent: string[];
  closed: boolean;
  closeCode?: number;
}

function createInMemoryTrackerNamespace() {
  const instances = new Map<
    string,
    {
      core: DeliveryTrackerCore;
      sockets: MockSocketRecord[];
      storage: Map<string, unknown>;
    }
  >();

  function getOrCreate(name: string) {
    let entry = instances.get(name);
    if (!entry) {
      const storage = new Map<string, unknown>();
      const sockets: MockSocketRecord[] = [];
      const core = new DeliveryTrackerCore({
        storage: {
          async get<T>(key: string) {
            return storage.get(key) as T | undefined;
          },
          async put<T>(key: string, value: T) {
            storage.set(key, value);
          },
        },
        getWebSockets: () => sockets.filter((s) => !s.closed),
        acceptUpgrade: () => {
          const sock: MockSocketRecord = {
            sent: [],
            closed: false,
            send(data: string) {
              this.sent.push(data);
            },
            close(code?: number) {
              this.closed = true;
              this.closeCode = code;
            },
          };
          sockets.push(sock);
          return {
            response: new Response(JSON.stringify({ upgraded: true }), { status: 200 }),
            serverSocket: sock,
          };
        },
      });
      entry = { core, sockets, storage };
      instances.set(name, entry);
    }
    return entry;
  }

  const namespace = {
    idFromName(name: string) {
      return { name } as unknown as DurableObjectId;
    },
    get(id: DurableObjectId) {
      const name = (id as unknown as { name: string }).name;
      const entry = getOrCreate(name);
      return {
        fetch(input: RequestInfo | URL, init?: RequestInit) {
          const req = input instanceof Request ? input : new Request(input, init);
          return entry.core.handleFetch(req);
        },
      } as unknown as DurableObjectStub;
    },
  } as unknown as DurableObjectNamespace;

  return { namespace, instances, getOrCreate };
}

describe('Suivi GPS en direct du livreur via Durable Objects (Étape 8.3)', () => {
  describe('Moteur DeliveryTrackerCore & calcul ETA', () => {
    it('diffuse snapshot et mises à jour GPS aux abonnés WebSocket, plafonne la trace et purge à la clôture', async () => {
      expect(estimateDeliveryEtaMinutes(0.05, 25)).toBe(0);
      expect(estimateDeliveryEtaMinutes(5, 30)).toBe(10);
      expect(estimateDeliveryEtaMinutes(5, null)).toBe(12); // fallback 25 km/h

      const harness = createInMemoryTrackerNamespace();
      const entry = harness.getOrCreate('del_unit_1');

      // 1. Connexion WebSocket initiale -> reçoit snapshot vide
      const wsRes = await entry.core.handleFetch(
        new Request('https://do.internal/ws', { headers: { Upgrade: 'websocket' } }),
      );
      expect(wsRes.status).toBe(200);
      expect(entry.sockets).toHaveLength(1);
      const sock = entry.sockets[0]!;
      expect(JSON.parse(sock.sent[0]!)).toMatchObject({
        type: 'snapshot',
        active: true,
        position: null,
        trail: [],
      });

      // Ping/Pong WebSocket Hibernation
      entry.core.handleWebSocketMessage(sock, 'ping');
      expect(JSON.parse(sock.sent[1]!)).toMatchObject({ type: 'pong' });

      // 2. Pousser 35 points GPS -> trace plafonnée à MAX_TRAIL_POINTS (30) et diffusion live
      for (let i = 0; i < MAX_TRAIL_POINTS + 5; i += 1) {
        const pushRes = await entry.core.handleFetch(
          new Request('https://do.internal/position', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              deliveryId: 'del_unit_1',
              courierId: 'usr_c1',
              latitude: 12.37 + i * 0.0002,
              longitude: -1.52 - i * 0.0002,
              speedKmh: 28,
              remainingDistanceKm: 2.1,
              etaMinutes: 5,
            }),
          }),
        );
        expect(pushRes.status).toBe(200);
      }

      const lastWsMsg = JSON.parse(sock.sent[sock.sent.length - 1]!) as {
        type: string;
        position: { etaMinutes: number };
      };
      expect(lastWsMsg).toMatchObject({ type: 'location_update', position: { etaMinutes: 5 } });

      const posRes = await entry.core.handleFetch(new Request('https://do.internal/position'));
      const posBody = (await posRes.json()) as {
        active: boolean;
        trail: unknown[];
        subscribers: number;
      };
      expect(posBody.active).toBe(true);
      expect(posBody.trail).toHaveLength(MAX_TRAIL_POINTS);
      expect(posBody.subscribers).toBe(1);

      // 3. Clôture du tracker -> notifie et ferme le WebSocket, efface position/trace et rejette tout nouveau push
      const closeRes = await entry.core.handleFetch(
        new Request('https://do.internal/close', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ reason: 'delivered' }),
        }),
      );
      expect(closeRes.status).toBe(200);
      expect(sock.closed).toBe(true);
      expect(sock.closeCode).toBe(1000);
      expect(JSON.parse(sock.sent[sock.sent.length - 1]!)).toMatchObject({
        type: 'delivery_closed',
        reason: 'delivered',
      });

      const afterClosePos = (await (
        await entry.core.handleFetch(new Request('https://do.internal/position'))
      ).json()) as { active: boolean; position: unknown; trail: unknown[] };
      expect(afterClosePos).toMatchObject({ active: false, position: null, trail: [] });

      const rejectedPush = await entry.core.handleFetch(
        new Request('https://do.internal/position', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            deliveryId: 'del_unit_1',
            courierId: 'usr_c1',
            latitude: 12.38,
            longitude: -1.53,
          }),
        }),
      );
      expect(rejectedPush.status).toBe(409);
    });
  });

  describe('Intégration API — push livreur, lecture client/vendeur, WebSocket et vie privée', () => {
    let mf: Miniflare;
    let db: D1Database;
    let kv: KVNamespace;
    let app: ReturnType<typeof createApp>;
    let trackerHarness: ReturnType<typeof createInMemoryTrackerNamespace>;

    const jwtSecret = 'test-nrisa-jwt-access-secret-minimum-32-chars';

    function createEnv(): EnvBindings {
      return {
        DB: db,
        DOCS_BUCKET: {} as R2Bucket,
        SETTINGS_KV: kv,
        DELIVERY_TRACKER: trackerHarness.namespace,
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
          body: JSON.stringify({ identifier: email, password: 'NrisaGps#2026!' }),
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
        d1Databases: { DB: 'test-delivery-tracking-db' },
        kvNamespaces: ['SETTINGS_KV'],
      });
      db = await mf.getD1Database('DB');
      kv = (await mf.getKVNamespace('SETTINGS_KV')) as unknown as KVNamespace;

      await applyAllMigrations(db, resolve(process.cwd(), 'migrations'));
      await applySqlFile(db, resolve(process.cwd(), 'seeds/0001_dev_seed.sql'));

      const pwHash = await hashPassword('NrisaGps#2026!');
      await db
        .prepare(
          `INSERT INTO users (id, full_name, phone, email, password_hash, roles_json, country_code, phone_verified_at, terms_accepted_at, terms_version, status)
           VALUES
             ('usr_g83_seller',   'Librairie GPS',  '+22670008301', 'seller.g83@nrisa.bf',   ?, '["client","seller"]', 'BF', datetime('now'), datetime('now'), '2026.1', 'active'),
             ('usr_g83_buyer',    'Amina Cliente',  '+22670008302', 'buyer.g83@nrisa.bf',    ?, '["client"]',          'BF', datetime('now'), datetime('now'), '2026.1', 'active'),
             ('usr_g83_stranger', 'Curieux Externe','+22670008303', 'stranger.g83@nrisa.bf', ?, '["client"]',          'BF', datetime('now'), datetime('now'), '2026.1', 'active'),
             ('usr_g83_courier1', 'Seydou Moto',    '+22670008304', 'courier1.g83@nrisa.bf', ?, '["client","courier"]','BF', datetime('now'), datetime('now'), '2026.1', 'active'),
             ('usr_g83_courier2', 'Autre Livreur',  '+22670008305', 'courier2.g83@nrisa.bf', ?, '["client","courier"]','BF', datetime('now'), datetime('now'), '2026.1', 'active')`,
        )
        .bind(pwHash, pwHash, pwHash, pwHash, pwHash)
        .run();

      await db
        .prepare(
          `INSERT INTO delivery_addresses (id, user_id, label, recipient_name, recipient_phone, address_line, city, country_code, latitude, longitude, is_default)
           VALUES ('addr_g83_seller', 'usr_g83_seller', 'Boutique', 'Librairie GPS', '+22670008301', 'Avenue Kwame Nkrumah', 'Ouagadougou', 'BF', 12.3714, -1.5197, 1)`,
        )
        .run();

      await db
        .prepare(
          `INSERT INTO documents (id, seller_id, title, short_summary, full_description, category, doc_type, price_amount, currency, country_code, stock_quantity, validation_status, rights_certified)
           VALUES ('doc_g83_phys', 'usr_g83_seller', 'Droit Commercial OHADA', 'Résumé', 'Desc', 'droit-fiscalite', 'physical', 5500, 'XOF', 'BF', 10, 'approved', 1)`,
        )
        .run();

      app = createApp();
    });

    afterAll(async () => {
      await mf.dispose();
    });

    beforeEach(async () => {
      trackerHarness = createInMemoryTrackerNamespace();
      await db.exec(
        'DELETE FROM courier_profiles; DELETE FROM order_status_events; DELETE FROM deliveries; DELETE FROM orders; DELETE FROM notifications;',
      );
      await db
        .prepare(
          `INSERT INTO courier_profiles (user_id, is_online, current_lat, current_lng, vehicle_type)
           VALUES ('usr_g83_courier1', 1, 12.3720, -1.5200, 'moto'), ('usr_g83_courier2', 1, 12.3720, -1.5200, 'moto')`,
        )
        .run();

      await db
        .prepare(
          `INSERT INTO orders (id, buyer_id, seller_id, document_id, quantity, unit_price, delivery_fee, total_amount, currency, status, delivery_address, delivery_city, delivery_lat, delivery_lng, payment_method, handoff_code_hash)
           VALUES ('ord_g83_live', 'usr_g83_buyer', 'usr_g83_seller', 'doc_g83_phys', 1, 5500, 1200, 6700, 'XOF', 'in_transit', 'Gounghin Secteur 8', 'Ouagadougou', 12.3629, -1.5535, 'wallet', 'hash_g83')`,
        )
        .run();

      await db
        .prepare(
          `INSERT INTO deliveries (id, order_id, courier_id, status, delivery_fee, courier_payout, currency)
           VALUES ('del_g83_live', 'ord_g83_live', 'usr_g83_courier1', 'en_route', 1200, 1020, 'XOF')`,
        )
        .run();
    });

    it('autorise le livreur attribué à pousser le GPS, diffuse au client/vendeur et bloque les tiers (403)', async () => {
      const buyerToken = await loginUser('buyer.g83@nrisa.bf', '10.83.0.1');
      const sellerToken = await loginUser('seller.g83@nrisa.bf', '10.83.0.2');
      const strangerToken = await loginUser('stranger.g83@nrisa.bf', '10.83.0.3');
      const c1Token = await loginUser('courier1.g83@nrisa.bf', '10.83.0.4');
      const c2Token = await loginUser('courier2.g83@nrisa.bf', '10.83.0.5');

      // Un tiers ne peut ni lire le suivi ni se connecter au WebSocket
      const strangerGet = await app.request(
        '/v1/deliveries/del_g83_live/tracking',
        { headers: { Authorization: `Bearer ${strangerToken}` } },
        createEnv(),
      );
      expect(strangerGet.status).toBe(403);

      const strangerWs = await app.request(
        '/v1/deliveries/del_g83_live/tracking/ws',
        { headers: { Authorization: `Bearer ${strangerToken}`, Upgrade: 'websocket' } },
        createEnv(),
      );
      expect(strangerWs.status).toBe(403);

      // Un autre livreur ne peut pas usurper le push GPS de la course
      const wrongCourierPush = await app.request(
        '/v1/courier/deliveries/del_g83_live/location',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${c2Token}` },
          body: JSON.stringify({ latitude: 12.37, longitude: -1.53 }),
        },
        createEnv(),
      );
      expect(wrongCourierPush.status).toBe(403);

      // Le client ouvre le flux WebSocket en direct
      const buyerWs = await app.request(
        '/v1/deliveries/del_g83_live/tracking/ws',
        { headers: { Authorization: `Bearer ${buyerToken}`, Upgrade: 'websocket' } },
        createEnv(),
      );
      expect(buyerWs.status).toBe(200);

      // Le livreur attribué pousse sa position GPS -> diffusée immédiatement au client
      const pushRes = await app.request(
        '/v1/courier/deliveries/del_g83_live/location',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${c1Token}` },
          body: JSON.stringify({
            latitude: 12.368,
            longitude: -1.535,
            speedKmh: 24,
            heading: 250,
            accuracyMeters: 12,
          }),
        },
        createEnv(),
      );
      expect(pushRes.status).toBe(200);
      const pushBody = (await pushRes.json()) as {
        position: { latitude: number; remainingDistanceKm: number; etaMinutes: number };
        gpsIntervalSec: number;
        subscribers: number;
      };
      expect(pushBody.position.latitude).toBeCloseTo(12.368, 4);
      expect(pushBody.position.remainingDistanceKm).toBeGreaterThan(0);
      expect(pushBody.position.etaMinutes).toBeGreaterThanOrEqual(1);
      expect(pushBody.gpsIntervalSec).toBe(10);
      expect(pushBody.subscribers).toBe(1);

      // Vérifier que la socket client a bien reçu la trame location_update
      const tracker = trackerHarness.instances.get('del_g83_live')!;
      expect(tracker.sockets[0]!.sent).toHaveLength(2); // snapshot + location_update
      expect(JSON.parse(tracker.sockets[0]!.sent[1]!)).toMatchObject({
        type: 'location_update',
        position: { latitude: 12.368, longitude: -1.535 },
      });

      // Le client et le vendeur lisent la dernière position et la trace via GET /v1/deliveries/:id/tracking
      for (const token of [buyerToken, sellerToken]) {
        const trackRes = await app.request(
          '/v1/deliveries/del_g83_live/tracking',
          { headers: { Authorization: `Bearer ${token}` } },
          createEnv(),
        );
        expect(trackRes.status).toBe(200);
        const trackBody = (await trackRes.json()) as {
          tracking: {
            trackingActive: boolean;
            position: { latitude: number; etaMinutes: number } | null;
            trail: unknown[];
            courier: { fullName: string };
          };
        };
        expect(trackBody.tracking.trackingActive).toBe(true);
        expect(trackBody.tracking.position?.latitude).toBeCloseTo(12.368, 4);
        expect(trackBody.tracking.trail).toHaveLength(1);
        expect(trackBody.tracking.courier.fullName).toBe('Seydou Moto');
      }

      // Clôture en fin de course (vie privée) -> plus aucune position exposée, push rejeté (409)
      await db.prepare(`UPDATE deliveries SET status = 'delivered' WHERE id = 'del_g83_live'`).run();
      await closeDeliveryTracker(createEnv(), 'del_g83_live', 'delivered');

      const afterDelivered = await app.request(
        '/v1/deliveries/del_g83_live/tracking',
        { headers: { Authorization: `Bearer ${buyerToken}` } },
        createEnv(),
      );
      expect(afterDelivered.status).toBe(200);
      const afterBody = (await afterDelivered.json()) as {
        tracking: { trackingActive: boolean; position: unknown; trail: unknown[] };
      };
      expect(afterBody.tracking).toMatchObject({
        trackingActive: false,
        position: null,
        trail: [],
      });

      const latePush = await app.request(
        '/v1/courier/deliveries/del_g83_live/location',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${c1Token}` },
          body: JSON.stringify({ latitude: 12.3629, longitude: -1.5535 }),
        },
        createEnv(),
      );
      expect(latePush.status).toBe(409);
    });
  });
});
