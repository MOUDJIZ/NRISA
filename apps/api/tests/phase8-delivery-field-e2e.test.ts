import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { Miniflare } from 'miniflare';
import { resolve } from 'node:path';
import { createApp } from '../src/app';
import { hashPassword } from '../src/lib/crypto';
import {
  DeliveryTrackerCore,
  type TrackerSocketAdapter,
} from '../src/lib/delivery-tracker-core';
import { appendLedgerEntry, ensureUserWallet } from '../src/lib/ledger';
import type { SmsMessage, SmsProvider } from '../src/lib/sms';
import type { EnvBindings } from '../src/types/env';
import { applyAllMigrations, applySqlFile } from './helpers/d1';

interface MockSocket extends TrackerSocketAdapter {
  sent: string[];
  closed: boolean;
}

function createFieldTrackerNamespace() {
  const instances = new Map<
    string,
    { core: DeliveryTrackerCore; sockets: MockSocket[]; storage: Map<string, unknown> }
  >();

  function getOrCreate(name: string) {
    let entry = instances.get(name);
    if (!entry) {
      const storage = new Map<string, unknown>();
      const sockets: MockSocket[] = [];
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
          const sock: MockSocket = {
            sent: [],
            closed: false,
            send(data: string) {
              this.sent.push(data);
            },
            close() {
              this.closed = true;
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

  return { namespace, instances };
}

describe('Recette terrain Phase 8 : parcours complet commande -> livraison, reconnexion, incidents et gains (Étape 8.8)', () => {
  let mf: Miniflare;
  let db: D1Database;
  let kv: KVNamespace;
  let app: ReturnType<typeof createApp>;
  let tracker: ReturnType<typeof createFieldTrackerNamespace>;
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
      DELIVERY_TRACKER: tracker.namespace,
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
        body: JSON.stringify({ identifier: email, password: 'NrisaField#2026!' }),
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
      d1Databases: { DB: 'test-phase8-field-db' },
      kvNamespaces: ['SETTINGS_KV'],
    });
    db = await mf.getD1Database('DB');
    kv = (await mf.getKVNamespace('SETTINGS_KV')) as unknown as KVNamespace;

    await applyAllMigrations(db, resolve(process.cwd(), 'migrations'));
    await applySqlFile(db, resolve(process.cwd(), 'seeds/0001_dev_seed.sql'));

    const pwHash = await hashPassword('NrisaField#2026!');
    await db
      .prepare(
        `INSERT INTO users (id, full_name, phone, email, password_hash, roles_json, country_code, phone_verified_at, terms_accepted_at, terms_version, status)
         VALUES
           ('usr_f88_seller',   'Librairie Ouaga', '+22670008801', 'seller.f88@nrisa.bf',   ?, '["client","seller"]', 'BF', datetime('now'), datetime('now'), '2026.1', 'active'),
           ('usr_f88_buyer',    'Aminata Cliente', '+22670008802', 'buyer.f88@nrisa.bf',    ?, '["client"]',          'BF', datetime('now'), datetime('now'), '2026.1', 'active'),
           ('usr_f88_courier1', 'Souleymane Moto', '+22670008803', 'courier1.f88@nrisa.bf', ?, '["client","courier"]','BF', datetime('now'), datetime('now'), '2026.1', 'active'),
           ('usr_f88_courier2', 'Boureima Moto',   '+22670008804', 'courier2.f88@nrisa.bf', ?, '["client","courier"]','BF', datetime('now'), datetime('now'), '2026.1', 'active')`,
      )
      .bind(pwHash, pwHash, pwHash, pwHash)
      .run();

    await db
      .prepare(
        `INSERT INTO delivery_addresses (id, user_id, label, recipient_name, recipient_phone, address_line, city, country_code, latitude, longitude, is_default)
         VALUES
           ('addr_f88_seller', 'usr_f88_seller', 'Boutique', 'Librairie Ouaga', '+22670008801', 'Avenue Kwame Nkrumah', 'Ouagadougou', 'BF', 12.3714, -1.5197, 1),
           ('addr_f88_buyer',  'usr_f88_buyer',  'Bureau',   'Aminata Cliente', '+22670008802', 'Patte d’Oie Secteur 15', 'Ouagadougou', 'BF', 12.3450, -1.5280, 1)`,
      )
      .run();

    await db
      .prepare(
        `INSERT INTO documents (id, seller_id, title, short_summary, full_description, category, doc_type, price_amount, currency, country_code, stock_quantity, validation_status, rights_certified)
         VALUES ('doc_f88_phys', 'usr_f88_seller', 'Mémoire Procédure Civile', 'Résumé', 'Desc', 'droit-fiscalite', 'physical', 5000, 'XOF', 'BF', 15, 'approved', 1)`,
      )
      .run();

    app = createApp({ smsProvider: spySmsProvider });
  });

  afterAll(async () => {
    await mf.dispose();
  });

  beforeEach(async () => {
    sentSms.length = 0;
    tracker = createFieldTrackerNamespace();
    await db.exec(
      'DELETE FROM disputes; DELETE FROM delivery_messages; DELETE FROM delivery_declines; DELETE FROM courier_profiles; DELETE FROM order_status_events; DELETE FROM document_stock_movements; DELETE FROM deliveries; DELETE FROM orders; DELETE FROM notifications; DELETE FROM security_logs;',
    );
    await db.prepare(`UPDATE documents SET stock_quantity = 15 WHERE id = 'doc_f88_phys'`).run();
  });

  async function fundBuyerAndCreateOrder(buyerToken: string): Promise<{
    orderId: string;
    handoffCode: string;
    deliveryFee: number;
  }> {
    const wallet = await ensureUserWallet(createEnv(), 'usr_f88_buyer');
    const suf = crypto.randomUUID().replace(/-/g, '').slice(0, 8);
    await appendLedgerEntry(db, {
      walletId: wallet.id,
      entryType: 'topup',
      direction: 'credit',
      amount: 30_000,
      currency: 'XOF',
      referenceType: 'test_topup',
      referenceId: `f88_${suf}`,
      idempotencyKey: `top_f88_${suf}`,
    });

    await app.request(
      '/v1/wallet/pin',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${buyerToken}` },
        body: JSON.stringify({
          currentPassword: 'NrisaField#2026!',
          pin: '5294',
          confirmPin: '5294',
        }),
      },
      createEnv(),
    );

    const createRes = await app.request(
      '/v1/orders',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${buyerToken}` },
        body: JSON.stringify({
          documentId: 'doc_f88_phys',
          quantity: 1,
          deliveryAddressId: 'addr_f88_buyer',
          paymentMethod: 'wallet',
          pin: '5294',
        }),
      },
      createEnv(),
    );
    expect(createRes.status).toBe(201);
    const created = (await createRes.json()) as {
      order: { id: string; handoffCode: string; deliveryFee: number };
    };
    return {
      orderId: created.order.id,
      handoffCode: created.order.handoffCode,
      deliveryFee: created.order.deliveryFee,
    };
  }

  it('Scénario 1 : parcours complet commande -> attribution concurrente -> GPS live + coupure/reconnexion WebSocket -> messagerie/appel -> code 4 chiffres -> gains livreur', async () => {
    const buyerToken = await loginUser('buyer.f88@nrisa.bf', '10.88.0.1');
    const sellerToken = await loginUser('seller.f88@nrisa.bf', '10.88.0.2');
    const c1Token = await loginUser('courier1.f88@nrisa.bf', '10.88.0.3');
    const c2Token = await loginUser('courier2.f88@nrisa.bf', '10.88.0.4');

    // 1. Commande physique payée + préparation vendeur
    const { orderId, handoffCode, deliveryFee } = await fundBuyerAndCreateOrder(buyerToken);
    const readyRes = await app.request(
      `/v1/seller/dashboard/orders/${orderId}/ready`,
      { method: 'POST', headers: { Authorization: `Bearer ${sellerToken}` } },
      createEnv(),
    );
    expect(readyRes.status).toBe(200);
    const deliveryId = ((await readyRes.json()) as { delivery: { id: string } }).delivery.id;

    // 2. Deux livreurs passent en ligne et acceptent en concurrence -> 1 seul remporte
    for (const token of [c1Token, c2Token]) {
      expect(
        (
          await app.request(
            '/v1/courier/availability',
            {
              method: 'PATCH',
              headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
              body: JSON.stringify({ isOnline: true, latitude: 12.374, longitude: -1.521 }),
            },
            createEnv(),
          )
        ).status,
      ).toBe(200);
    }

    const [a1, a2] = await Promise.all([
      app.request(
        `/v1/courier/deliveries/${deliveryId}/accept`,
        { method: 'POST', headers: { Authorization: `Bearer ${c1Token}` } },
        createEnv(),
      ),
      app.request(
        `/v1/courier/deliveries/${deliveryId}/accept`,
        { method: 'POST', headers: { Authorization: `Bearer ${c2Token}` } },
        createEnv(),
      ),
    ]);
    expect([a1.status, a2.status].sort((x, y) => x - y)).toEqual([200, 409]);
    const winnerToken = a1.status === 200 ? c1Token : c2Token;

    // 3. Récupération + En route + suivi GPS live avec coupure & reconnexion WebSocket
    expect(
      (
        await app.request(
          `/v1/courier/deliveries/${deliveryId}/pickup`,
          { method: 'POST', headers: { Authorization: `Bearer ${winnerToken}` } },
          createEnv(),
        )
      ).status,
    ).toBe(200);
    expect(
      (
        await app.request(
          `/v1/courier/deliveries/${deliveryId}/en-route`,
          { method: 'POST', headers: { Authorization: `Bearer ${winnerToken}` } },
          createEnv(),
        )
      ).status,
    ).toBe(200);

    // Client ouvre WebSocket, livreur pousse 2 points GPS
    expect(
      (
        await app.request(
          `/v1/deliveries/${deliveryId}/tracking/ws`,
          { headers: { Authorization: `Bearer ${buyerToken}`, Upgrade: 'websocket' } },
          createEnv(),
        )
      ).status,
    ).toBe(200);

    for (const pt of [
      { latitude: 12.365, longitude: -1.523, speedKmh: 28 },
      { latitude: 12.355, longitude: -1.526, speedKmh: 26 },
    ]) {
      expect(
        (
          await app.request(
            `/v1/courier/deliveries/${deliveryId}/location`,
            {
              method: 'POST',
              headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${winnerToken}` },
              body: JSON.stringify(pt),
            },
            createEnv(),
          )
        ).status,
      ).toBe(200);
    }

    // Simulation coupure réseau client (socket fermée) puis reconnexion -> récupère le snapshot complet (2 points)
    const entry = tracker.instances.get(deliveryId)!;
    entry.sockets[0]!.close();
    expect(
      (
        await app.request(
          `/v1/deliveries/${deliveryId}/tracking/ws`,
          { headers: { Authorization: `Bearer ${buyerToken}`, Upgrade: 'websocket' } },
          createEnv(),
        )
      ).status,
    ).toBe(200);
    const reconnectSnapshot = JSON.parse(entry.sockets[1]!.sent[0]!) as {
      type: string;
      position: { latitude: number };
      trail: unknown[];
    };
    expect(reconnectSnapshot.type).toBe('snapshot');
    expect(reconnectSnapshot.position.latitude).toBeCloseTo(12.355, 4);
    expect(reconnectSnapshot.trail).toHaveLength(2);

    // 4. Messagerie + Appel tracé pendant la course
    expect(
      (
        await app.request(
          `/v1/deliveries/${deliveryId}/messages`,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${winnerToken}` },
            body: JSON.stringify({ body: 'J’arrive au portail Patte d’Oie.' }),
          },
          createEnv(),
        )
      ).status,
    ).toBe(201);
    expect(
      (
        await app.request(
          `/v1/deliveries/${deliveryId}/call`,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${winnerToken}` },
            body: JSON.stringify({ targetRole: 'buyer' }),
          },
          createEnv(),
        )
      ).status,
    ).toBe(200);

    // 5. Arrivée + validation code 4 chiffres
    expect(
      (
        await app.request(
          `/v1/courier/deliveries/${deliveryId}/arrived`,
          { method: 'POST', headers: { Authorization: `Bearer ${winnerToken}` } },
          createEnv(),
        )
      ).status,
    ).toBe(200);

    const completeRes = await app.request(
      `/v1/courier/deliveries/${deliveryId}/complete`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${winnerToken}` },
        body: JSON.stringify({ handoffCode }),
      },
      createEnv(),
    );
    expect(completeRes.status).toBe(200);
    const completed = (await completeRes.json()) as {
      completion: {
        payout: { creditedAmount: number; platformCommission: number; walletBalanceAfter: number };
      };
    };
    expect(
      completed.completion.payout.creditedAmount + completed.completion.payout.platformCommission,
    ).toBe(deliveryFee);

    // 6. Vérifications post-livraison : GPS purgé, messagerie/numéros masqués, gains crédités
    const postTrack = (await (
      await app.request(
        `/v1/deliveries/${deliveryId}/tracking`,
        { headers: { Authorization: `Bearer ${buyerToken}` } },
        createEnv(),
      )
    ).json()) as { tracking: { trackingActive: boolean; position: unknown; trail: unknown[] } };
    expect(postTrack.tracking).toMatchObject({ trackingActive: false, position: null, trail: [] });

    const postChat = (await (
      await app.request(
        `/v1/deliveries/${deliveryId}/messages`,
        { headers: { Authorization: `Bearer ${buyerToken}` } },
        createEnv(),
      )
    ).json()) as { messagingActive: boolean; contacts: Array<{ phone: string | null; canCall: boolean }> };
    expect(postChat.messagingActive).toBe(false);
    expect(postChat.contacts.every((c) => c.phone === null && !c.canCall)).toBe(true);

    const earnings = (await (
      await app.request(
        '/v1/courier/earnings',
        { headers: { Authorization: `Bearer ${winnerToken}` } },
        createEnv(),
      )
    ).json()) as { wallet: { balance: number }; summary: { completedDeliveriesCount: number } };
    expect(earnings.wallet.balance).toBe(completed.completion.payout.creditedAmount);
    expect(earnings.summary.completedDeliveriesCount).toBe(1);
  });

  it('Scénario 2 : désistement livreur -> reprise par 2e livreur -> client absent -> litige sans versement de gain indû', async () => {
    const buyerToken = await loginUser('buyer.f88@nrisa.bf', '10.88.0.5');
    const sellerToken = await loginUser('seller.f88@nrisa.bf', '10.88.0.6');
    const c1Token = await loginUser('courier1.f88@nrisa.bf', '10.88.0.7');
    const c2Token = await loginUser('courier2.f88@nrisa.bf', '10.88.0.8');

    const c2EarningsBefore = (await (
      await app.request(
        '/v1/courier/earnings',
        { headers: { Authorization: `Bearer ${c2Token}` } },
        createEnv(),
      )
    ).json()) as { wallet: { balance: number } };
    const balanceBefore = c2EarningsBefore.wallet.balance;

    const { orderId } = await fundBuyerAndCreateOrder(buyerToken);
    const readyRes = await app.request(
      `/v1/seller/dashboard/orders/${orderId}/ready`,
      { method: 'POST', headers: { Authorization: `Bearer ${sellerToken}` } },
      createEnv(),
    );
    const deliveryId = ((await readyRes.json()) as { delivery: { id: string } }).delivery.id;

    for (const token of [c1Token, c2Token]) {
      await app.request(
        '/v1/courier/availability',
        {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
          body: JSON.stringify({ isOnline: true, latitude: 12.374, longitude: -1.521 }),
        },
        createEnv(),
      );
    }

    // Livreur 1 accepte puis se désiste avant récupération
    expect(
      (
        await app.request(
          `/v1/courier/deliveries/${deliveryId}/accept`,
          { method: 'POST', headers: { Authorization: `Bearer ${c1Token}` } },
          createEnv(),
        )
      ).status,
    ).toBe(200);
    expect(
      (
        await app.request(
          `/v1/courier/deliveries/${deliveryId}/cancel`,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${c1Token}` },
            body: JSON.stringify({ reason: 'Problème mécanique' }),
          },
          createEnv(),
        )
      ).status,
    ).toBe(200);

    // Livreur 2 reprend, récupère, roule, arrive, et signale client absent
    expect(
      (
        await app.request(
          `/v1/courier/deliveries/${deliveryId}/accept`,
          { method: 'POST', headers: { Authorization: `Bearer ${c2Token}` } },
          createEnv(),
        )
      ).status,
    ).toBe(200);
    expect(
      (
        await app.request(
          `/v1/courier/deliveries/${deliveryId}/pickup`,
          { method: 'POST', headers: { Authorization: `Bearer ${c2Token}` } },
          createEnv(),
        )
      ).status,
    ).toBe(200);
    expect(
      (
        await app.request(
          `/v1/courier/deliveries/${deliveryId}/en-route`,
          { method: 'POST', headers: { Authorization: `Bearer ${c2Token}` } },
          createEnv(),
        )
      ).status,
    ).toBe(200);
    expect(
      (
        await app.request(
          `/v1/courier/deliveries/${deliveryId}/arrived`,
          { method: 'POST', headers: { Authorization: `Bearer ${c2Token}` } },
          createEnv(),
        )
      ).status,
    ).toBe(200);

    const absentRes = await app.request(
      `/v1/courier/deliveries/${deliveryId}/client-absent`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${c2Token}` },
        body: JSON.stringify({ note: 'Client injoignable 20 minutes' }),
      },
      createEnv(),
    );
    expect(absentRes.status).toBe(200);
    expect(sentSms.some((s) => s.to === '+22670008802' && s.body.includes('absence'))).toBe(true);

    // Aucun gain crédité au livreur tant que la remise n'est pas validée par code 4 chiffres
    const c2Earnings = (await (
      await app.request(
        '/v1/courier/earnings',
        { headers: { Authorization: `Bearer ${c2Token}` } },
        createEnv(),
      )
    ).json()) as { wallet: { balance: number }; summary: { totalEarningsCredited: number } };
    expect(c2Earnings.wallet.balance).toBe(balanceBefore);
    expect(c2Earnings.summary.totalEarningsCredited).toBe(0);
  });
});
