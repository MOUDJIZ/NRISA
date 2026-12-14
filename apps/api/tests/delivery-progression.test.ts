import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { Miniflare } from 'miniflare';
import { resolve } from 'node:path';
import { createApp } from '../src/app';
import { hashPassword, sha256Hex } from '../src/lib/crypto';
import { DeliveryTrackerCore } from '../src/lib/delivery-tracker-core';
import { appendLedgerEntry, ensureUserWallet } from '../src/lib/ledger';
import type { SmsMessage, SmsProvider } from '../src/lib/sms';
import type { EnvBindings } from '../src/types/env';
import { applyAllMigrations, applySqlFile } from './helpers/d1';

function createTrackerStubHarness() {
  const closedReasons = new Map<string, string>();
  const storages = new Map<string, Map<string, unknown>>();
  const cores = new Map<string, DeliveryTrackerCore>();

  function getCore(name: string): DeliveryTrackerCore {
    let core = cores.get(name);
    if (!core) {
      const store = new Map<string, unknown>();
      storages.set(name, store);
      core = new DeliveryTrackerCore({
        storage: {
          async get<T>(key: string) {
            return store.get(key) as T | undefined;
          },
          async put<T>(key: string, value: T) {
            store.set(key, value);
          },
        },
        getWebSockets: () => [],
      });
      cores.set(name, core);
    }
    return core;
  }

  const namespace = {
    idFromName(name: string) {
      return { name } as unknown as DurableObjectId;
    },
    get(id: DurableObjectId) {
      const name = (id as unknown as { name: string }).name;
      const core = getCore(name);
      return {
        async fetch(input: RequestInfo | URL, init?: RequestInit) {
          const req = input instanceof Request ? input : new Request(input, init);
          const res = await core.handleFetch(req);
          if (new URL(req.url).pathname === '/close' && res.ok) {
            closedReasons.set(name, 'closed');
          }
          return res;
        },
      } as unknown as DurableObjectStub;
    },
  } as unknown as DurableObjectNamespace;

  return { namespace, closedReasons };
}

describe('Étapes de la course : récupéré, en route, arrivé et code à 4 chiffres (Étape 8.4)', () => {
  let mf: Miniflare;
  let db: D1Database;
  let kv: KVNamespace;
  let app: ReturnType<typeof createApp>;
  let trackerHarness: ReturnType<typeof createTrackerStubHarness>;
  const sentSms: SmsMessage[] = [];
  const spySmsProvider: SmsProvider = {
    async send(msg) {
      sentSms.push(msg);
    },
  };

  const jwtSecret = 'test-nrisa-jwt-access-secret-minimum-32-chars';
  const otpPepper = 'test-nrisa-otp-pepper-32-chars';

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
      OTP_PEPPER: otpPepper,
    };
  }

  async function loginUser(email: string, ip: string): Promise<string> {
    const res = await app.request(
      '/v1/auth/login',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': ip },
        body: JSON.stringify({ identifier: email, password: 'NrisaStep#2026!' }),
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
      d1Databases: { DB: 'test-delivery-progression-db' },
      kvNamespaces: ['SETTINGS_KV'],
    });
    db = await mf.getD1Database('DB');
    kv = (await mf.getKVNamespace('SETTINGS_KV')) as unknown as KVNamespace;

    await applyAllMigrations(db, resolve(process.cwd(), 'migrations'));
    await applySqlFile(db, resolve(process.cwd(), 'seeds/0001_dev_seed.sql'));

    const pwHash = await hashPassword('NrisaStep#2026!');
    await db
      .prepare(
        `INSERT INTO users (id, full_name, phone, email, password_hash, roles_json, country_code, phone_verified_at, terms_accepted_at, terms_version, status)
         VALUES
           ('usr_p84_seller',   'Éditions Faso',  '+22670008401', 'seller.p84@nrisa.bf',   ?, '["client","seller"]', 'BF', datetime('now'), datetime('now'), '2026.1', 'active'),
           ('usr_p84_buyer',    'Kadi Cliente',   '+22670008402', 'buyer.p84@nrisa.bf',    ?, '["client"]',          'BF', datetime('now'), datetime('now'), '2026.1', 'active'),
           ('usr_p84_courier1', 'Boubacar Moto',  '+22670008403', 'courier1.p84@nrisa.bf', ?, '["client","courier"]','BF', datetime('now'), datetime('now'), '2026.1', 'active'),
           ('usr_p84_courier2', 'Autre Livreur',  '+22670008404', 'courier2.p84@nrisa.bf', ?, '["client","courier"]','BF', datetime('now'), datetime('now'), '2026.1', 'active')`,
      )
      .bind(pwHash, pwHash, pwHash, pwHash)
      .run();

    await db
      .prepare(
        `INSERT INTO delivery_addresses (id, user_id, label, recipient_name, recipient_phone, address_line, city, country_code, latitude, longitude, is_default)
         VALUES
           ('addr_p84_seller', 'usr_p84_seller', 'Boutique', 'Éditions Faso', '+22670008401', 'Avenue Kwame Nkrumah', 'Ouagadougou', 'BF', 12.3714, -1.5197, 1),
           ('addr_p84_buyer',  'usr_p84_buyer',  'Maison',   'Kadi Cliente',  '+22670008402', 'Gounghin Secteur 8',   'Ouagadougou', 'BF', 12.3629, -1.5535, 1)`,
      )
      .run();

    await db
      .prepare(
        `INSERT INTO documents (id, seller_id, title, short_summary, full_description, category, doc_type, price_amount, currency, country_code, stock_quantity, validation_status, rights_certified)
         VALUES ('doc_p84_phys', 'usr_p84_seller', 'Guide Fiscalité BF', 'Résumé', 'Desc', 'droit-fiscalite', 'physical', 4000, 'XOF', 'BF', 20, 'approved', 1)`,
      )
      .run();

    app = createApp({ smsProvider: spySmsProvider });
  });

  afterAll(async () => {
    await mf.dispose();
  });

  beforeEach(async () => {
    sentSms.length = 0;
    trackerHarness = createTrackerStubHarness();
    await db.exec(
      'DELETE FROM delivery_declines; DELETE FROM courier_profiles; DELETE FROM order_status_events; DELETE FROM document_stock_movements; DELETE FROM deliveries; DELETE FROM orders; DELETE FROM notifications; DELETE FROM security_logs;',
    );
    await db.prepare(`UPDATE documents SET stock_quantity = 20 WHERE id = 'doc_p84_phys'`).run();
  });

  it('enchaîne strictement accept -> pickup -> en-route -> arrived -> validation du code à 4 chiffres et clôture du tracker', async () => {
    const buyerToken = await loginUser('buyer.p84@nrisa.bf', '10.84.0.1');
    const sellerToken = await loginUser('seller.p84@nrisa.bf', '10.84.0.2');
    const c1Token = await loginUser('courier1.p84@nrisa.bf', '10.84.0.3');
    const c2Token = await loginUser('courier2.p84@nrisa.bf', '10.84.0.4');

    // Créditer le portefeuille client et configurer PIN
    const wallet = await ensureUserWallet(createEnv(), 'usr_p84_buyer');
    const idem = crypto.randomUUID().slice(0, 8);
    await appendLedgerEntry(db, {
      walletId: wallet.id,
      entryType: 'topup',
      direction: 'credit',
      amount: 25_000,
      currency: 'XOF',
      referenceType: 'test_topup',
      referenceId: `p84_${idem}`,
      idempotencyKey: `top_p84_${idem}`,
    });
    await app.request(
      '/v1/wallet/pin',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${buyerToken}` },
        body: JSON.stringify({
          currentPassword: 'NrisaStep#2026!',
          pin: '7391',
          confirmPin: '7391',
        }),
      },
      createEnv(),
    );

    // 1. Commande payée -> récupérer le code de remise à 4 chiffres du client
    const createRes = await app.request(
      '/v1/orders',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${buyerToken}` },
        body: JSON.stringify({
          documentId: 'doc_p84_phys',
          quantity: 1,
          deliveryAddressId: 'addr_p84_buyer',
          paymentMethod: 'wallet',
          pin: '7391',
        }),
      },
      createEnv(),
    );
    expect(createRes.status).toBe(201);
    const created = (await createRes.json()) as {
      order: { id: string; handoffCode: string };
    };
    const orderId = created.order.id;
    const realCode = created.order.handoffCode;
    expect(realCode).toMatch(/^\d{4}$/);

    // 2. Vendeur marque prête -> livreur 1 passe en ligne et accepte
    const readyRes = await app.request(
      `/v1/seller/dashboard/orders/${orderId}/ready`,
      { method: 'POST', headers: { Authorization: `Bearer ${sellerToken}` } },
      createEnv(),
    );
    expect(readyRes.status).toBe(200);
    const deliveryId = ((await readyRes.json()) as { delivery: { id: string } }).delivery.id;

    await app.request(
      '/v1/courier/availability',
      {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${c1Token}` },
        body: JSON.stringify({ isOnline: true, latitude: 12.375, longitude: -1.522 }),
      },
      createEnv(),
    );
    const acceptRes = await app.request(
      `/v1/courier/deliveries/${deliveryId}/accept`,
      { method: 'POST', headers: { Authorization: `Bearer ${c1Token}` } },
      createEnv(),
    );
    expect(acceptRes.status).toBe(200);

    // 3. Impossible de sauter une étape ou d'agir en tant qu'autre livreur
    const skipToRoute = await app.request(
      `/v1/courier/deliveries/${deliveryId}/en-route`,
      { method: 'POST', headers: { Authorization: `Bearer ${c1Token}` } },
      createEnv(),
    );
    expect(skipToRoute.status).toBe(409);

    const wrongCourierPickup = await app.request(
      `/v1/courier/deliveries/${deliveryId}/pickup`,
      { method: 'POST', headers: { Authorization: `Bearer ${c2Token}` } },
      createEnv(),
    );
    expect(wrongCourierPickup.status).toBe(403);

    // 4. Étape 1 : Récupéré chez le vendeur
    const pickupRes = await app.request(
      `/v1/courier/deliveries/${deliveryId}/pickup`,
      { method: 'POST', headers: { Authorization: `Bearer ${c1Token}` } },
      createEnv(),
    );
    expect(pickupRes.status).toBe(200);
    expect(((await pickupRes.json()) as { delivery: { status: string; orderStatus: string } }).delivery).toMatchObject({
      status: 'picked_up',
      orderStatus: 'picked_up',
    });

    // 5. Étape 2 : En route
    const enRouteRes = await app.request(
      `/v1/courier/deliveries/${deliveryId}/en-route`,
      { method: 'POST', headers: { Authorization: `Bearer ${c1Token}` } },
      createEnv(),
    );
    expect(enRouteRes.status).toBe(200);
    expect(((await enRouteRes.json()) as { delivery: { status: string; orderStatus: string } }).delivery).toMatchObject({
      status: 'en_route',
      orderStatus: 'in_transit',
    });

    // 6. Étape 3 : Arrivé
    const arrivedRes = await app.request(
      `/v1/courier/deliveries/${deliveryId}/arrived`,
      { method: 'POST', headers: { Authorization: `Bearer ${c1Token}` } },
      createEnv(),
    );
    expect(arrivedRes.status).toBe(200);
    expect(((await arrivedRes.json()) as { delivery: { status: string } }).delivery.status).toBe(
      'arrived',
    );
    // Vérifier qu'un SMS d'arrivée a été envoyé au client
    expect(sentSms.some((s) => s.to === '+22670008402' && s.body.includes('arrivé'))).toBe(true);

    // 7. Mauvais code à 4 chiffres -> 400 INVALID_HANDOFF_CODE
    const wrongCode = realCode === '0000' ? '9999' : '0000';
    const badCodeRes = await app.request(
      `/v1/courier/deliveries/${deliveryId}/complete`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${c1Token}` },
        body: JSON.stringify({ handoffCode: wrongCode }),
      },
      createEnv(),
    );
    expect(badCodeRes.status).toBe(400);
    expect(((await badCodeRes.json()) as { error: { code: string } }).error.code).toBe(
      'INVALID_HANDOFF_CODE',
    );

    // 8. Bon code à 4 chiffres -> 200 livré + clôture du Durable Object GPS
    const completeRes = await app.request(
      `/v1/courier/deliveries/${deliveryId}/complete`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${c1Token}` },
        body: JSON.stringify({ handoffCode: realCode }),
      },
      createEnv(),
    );
    expect(completeRes.status).toBe(200);
    const completed = (await completeRes.json()) as {
      completion: { status: string; orderStatus: string; courierPayout: number };
    };
    expect(completed.completion).toMatchObject({
      status: 'delivered',
      orderStatus: 'delivered',
    });
    expect(completed.completion.courierPayout).toBeGreaterThan(0);
    expect(trackerHarness.closedReasons.get(deliveryId)).toBe('closed');

    // Le livreur n'a plus de course active et son compteur de livraisons a augmenté
    const statusAfter = (await (
      await app.request(
        '/v1/courier/status',
        { headers: { Authorization: `Bearer ${c1Token}` } },
        createEnv(),
      )
    ).json()) as { courier: { activeDeliveryId: string | null; completedDeliveriesCount: number } };
    expect(statusAfter.courier.activeDeliveryId).toBeNull();
    expect(statusAfter.courier.completedDeliveriesCount).toBe(1);
  });

  it('verrouille la saisie après 5 codes erronés (anti-force-brute 429)', async () => {
    const c1Token = await loginUser('courier1.p84@nrisa.bf', '10.84.0.5');

    const orderId = 'ord_p84_brute';
    const realCode = '5832';
    const hash = await sha256Hex(`${orderId}:${realCode}:${otpPepper}`);

    await db
      .prepare(
        `INSERT INTO orders (id, buyer_id, seller_id, document_id, quantity, unit_price, delivery_fee, total_amount, currency, status, delivery_address, delivery_city, delivery_lat, delivery_lng, payment_method, handoff_code_hash)
         VALUES (?, 'usr_p84_buyer', 'usr_p84_seller', 'doc_p84_phys', 1, 4000, 1000, 5000, 'XOF', 'in_transit', 'Gounghin', 'Ouagadougou', 12.3629, -1.5535, 'wallet', ?)`,
      )
      .bind(orderId, hash)
      .run();

    await db
      .prepare(
        `INSERT INTO deliveries (id, order_id, courier_id, status, delivery_fee, courier_payout, currency)
         VALUES ('del_p84_brute', ?, 'usr_p84_courier1', 'arrived', 1000, 850, 'XOF')`,
      )
      .bind(orderId)
      .run();

    // 4 mauvaises tentatives -> 400
    for (let i = 0; i < 4; i += 1) {
      const res = await app.request(
        '/v1/courier/deliveries/del_p84_brute/complete',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${c1Token}` },
          body: JSON.stringify({ handoffCode: '1111' }),
        },
        createEnv(),
      );
      expect(res.status).toBe(400);
    }

    // 5e mauvaise tentative -> 429 HANDOFF_CODE_LOCKED
    const fifth = await app.request(
      '/v1/courier/deliveries/del_p84_brute/complete',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${c1Token}` },
        body: JSON.stringify({ handoffCode: '2222' }),
      },
      createEnv(),
    );
    expect(fifth.status).toBe(429);
    expect(((await fifth.json()) as { error: { code: string } }).error.code).toBe(
      'HANDOFF_CODE_LOCKED',
    );

    // Même le bon code est refusé tant que le verrouillage est actif
    const lockedGood = await app.request(
      '/v1/courier/deliveries/del_p84_brute/complete',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${c1Token}` },
        body: JSON.stringify({ handoffCode: realCode }),
      },
      createEnv(),
    );
    expect(lockedGood.status).toBe(429);

    const secAlert = await db
      .prepare(
        `SELECT COUNT(*) AS cnt FROM security_logs WHERE event_type = 'courier_handoff_code_bruteforce'`,
      )
      .first<{ cnt: number }>();
    expect(secAlert?.cnt).toBe(1);
  });
});
