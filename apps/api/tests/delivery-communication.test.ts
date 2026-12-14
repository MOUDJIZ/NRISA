import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { Miniflare } from 'miniflare';
import { resolve } from 'node:path';
import { createApp } from '../src/app';
import { hashPassword } from '../src/lib/crypto';
import { maskPhoneNumber } from '../src/lib/delivery-communication';
import type { EnvBindings } from '../src/types/env';
import { applyAllMigrations, applySqlFile } from './helpers/d1';

describe('Appel et messagerie intégrée entre client, livreur et vendeur (Étape 8.5)', () => {
  let mf: Miniflare;
  let db: D1Database;
  let kv: KVNamespace;
  let app: ReturnType<typeof createApp>;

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
        body: JSON.stringify({ identifier: email, password: 'NrisaChat#2026!' }),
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
      d1Databases: { DB: 'test-delivery-chat-db' },
      kvNamespaces: ['SETTINGS_KV'],
    });
    db = await mf.getD1Database('DB');
    kv = (await mf.getKVNamespace('SETTINGS_KV')) as unknown as KVNamespace;

    await applyAllMigrations(db, resolve(process.cwd(), 'migrations'));
    await applySqlFile(db, resolve(process.cwd(), 'seeds/0001_dev_seed.sql'));

    const pwHash = await hashPassword('NrisaChat#2026!');
    await db
      .prepare(
        `INSERT INTO users (id, full_name, phone, email, password_hash, roles_json, country_code, phone_verified_at, terms_accepted_at, terms_version, status)
         VALUES
           ('usr_m85_seller',   'Éditions Faso',  '+22670008501', 'seller.m85@nrisa.bf',   ?, '["client","seller"]', 'BF', datetime('now'), datetime('now'), '2026.1', 'active'),
           ('usr_m85_buyer',    'Salimata Client','+22670008502', 'buyer.m85@nrisa.bf',    ?, '["client"]',          'BF', datetime('now'), datetime('now'), '2026.1', 'active'),
           ('usr_m85_courier',  'Idrissa Livreur','+22670008503', 'courier.m85@nrisa.bf',  ?, '["client","courier"]','BF', datetime('now'), datetime('now'), '2026.1', 'active'),
           ('usr_m85_stranger', 'Tiers Externe',  '+22670008504', 'stranger.m85@nrisa.bf', ?, '["client"]',          'BF', datetime('now'), datetime('now'), '2026.1', 'active')`,
      )
      .bind(pwHash, pwHash, pwHash, pwHash)
      .run();

    await db
      .prepare(
        `INSERT INTO documents (id, seller_id, title, short_summary, full_description, category, doc_type, price_amount, currency, country_code, stock_quantity, validation_status, rights_certified)
         VALUES ('doc_m85_phys', 'usr_m85_seller', 'Manuel Droit Civil', 'Résumé', 'Desc', 'droit-fiscalite', 'physical', 4500, 'XOF', 'BF', 10, 'approved', 1)`,
      )
      .run();

    app = createApp();
  });

  afterAll(async () => {
    await mf.dispose();
  });

  beforeEach(async () => {
    await db.exec(
      'DELETE FROM delivery_messages; DELETE FROM deliveries; DELETE FROM orders; DELETE FROM notifications;',
    );
    await db
      .prepare(
        `INSERT INTO orders (id, buyer_id, seller_id, document_id, quantity, unit_price, delivery_fee, total_amount, currency, status, delivery_address, delivery_city, delivery_lat, delivery_lng, payment_method, handoff_code_hash)
         VALUES ('ord_m85_1', 'usr_m85_buyer', 'usr_m85_seller', 'doc_m85_phys', 1, 4500, 1000, 5500, 'XOF', 'in_transit', 'Gounghin Secteur 8', 'Ouagadougou', 12.3629, -1.5535, 'wallet', 'hash_m85')`,
      )
      .run();

    await db
      .prepare(
        `INSERT INTO deliveries (id, order_id, courier_id, status, delivery_fee, courier_payout, currency)
         VALUES ('del_m85_1', 'ord_m85_1', 'usr_m85_courier', 'en_route', 1000, 850, 'XOF')`,
      )
      .run();
  });

  it('permet les échanges client/livreur/vendeur, les appels tracés, bloque les tiers (403) et masque les numéros après livraison', async () => {
    expect(maskPhoneNumber('+22670008502')).toBe('+22670****02');

    const buyerToken = await loginUser('buyer.m85@nrisa.bf', '10.85.0.1');
    const sellerToken = await loginUser('seller.m85@nrisa.bf', '10.85.0.2');
    const courierToken = await loginUser('courier.m85@nrisa.bf', '10.85.0.3');
    const strangerToken = await loginUser('stranger.m85@nrisa.bf', '10.85.0.4');

    // 1. Un tiers est strictement refusé (403)
    expect(
      (
        await app.request(
          '/v1/deliveries/del_m85_1/messages',
          { headers: { Authorization: `Bearer ${strangerToken}` } },
          createEnv(),
        )
      ).status,
    ).toBe(403);
    expect(
      (
        await app.request(
          '/v1/deliveries/del_m85_1/messages',
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${strangerToken}` },
            body: JSON.stringify({ body: 'Intrus' }),
          },
          createEnv(),
        )
      ).status,
    ).toBe(403);
    expect(
      (
        await app.request(
          '/v1/deliveries/del_m85_1/call',
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${strangerToken}` },
            body: JSON.stringify({ targetRole: 'buyer' }),
          },
          createEnv(),
        )
      ).status,
    ).toBe(403);

    // 2. Le livreur écrit au client et au vendeur, le vendeur répond
    const msg1 = await app.request(
      '/v1/deliveries/del_m85_1/messages',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${courierToken}` },
        body: JSON.stringify({ body: 'J’arrive dans 5 minutes', messageType: 'quick_reply' }),
      },
      createEnv(),
    );
    expect(msg1.status).toBe(201);

    const msg2 = await app.request(
      '/v1/deliveries/del_m85_1/messages',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${sellerToken}` },
        body: JSON.stringify({ body: 'Merci, le colis est bien protégé.' }),
      },
      createEnv(),
    );
    expect(msg2.status).toBe(201);

    // 3. Le client lance un appel vers le livreur -> dialUri tel: + trace call_attempt
    const callRes = await app.request(
      '/v1/deliveries/del_m85_1/call',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${buyerToken}` },
        body: JSON.stringify({ targetRole: 'courier' }),
      },
      createEnv(),
    );
    expect(callRes.status).toBe(200);
    const callBody = (await callRes.json()) as {
      call: { dialUri: string; phone: string; message: { messageType: string } };
    };
    expect(callBody.call.dialUri).toBe('tel:+22670008503');
    expect(callBody.call.message.messageType).toBe('call_attempt');

    // Auto-appel refusé (400)
    const selfCall = await app.request(
      '/v1/deliveries/del_m85_1/call',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${buyerToken}` },
        body: JSON.stringify({ targetRole: 'buyer' }),
      },
      createEnv(),
    );
    expect(selfCall.status).toBe(400);

    // 4. Lecture du fil par le client : 3 entrées, contacts appelables pendant la course
    const threadRes = await app.request(
      '/v1/deliveries/del_m85_1/messages',
      { headers: { Authorization: `Bearer ${buyerToken}` } },
      createEnv(),
    );
    expect(threadRes.status).toBe(200);
    const thread = (await threadRes.json()) as {
      messagingActive: boolean;
      contacts: Array<{ role: string; phone: string | null; canCall: boolean }>;
      messages: Array<{ body: string; messageType: string }>;
    };
    expect(thread.messagingActive).toBe(true);
    expect(thread.messages).toHaveLength(3);
    expect(thread.contacts.find((c) => c.role === 'courier')).toMatchObject({
      phone: '+22670008503',
      canCall: true,
    });

    // 5. Après livraison -> numéros masqués, envoi et appel bloqués (409), historique lisible
    await db.prepare(`UPDATE deliveries SET status = 'delivered' WHERE id = 'del_m85_1'`).run();

    const closedThread = (await (
      await app.request(
        '/v1/deliveries/del_m85_1/messages',
        { headers: { Authorization: `Bearer ${buyerToken}` } },
        createEnv(),
      )
    ).json()) as {
      messagingActive: boolean;
      contacts: Array<{ role: string; phone: string | null; maskedPhone: string | null; canCall: boolean }>;
      messages: unknown[];
    };
    expect(closedThread.messagingActive).toBe(false);
    expect(closedThread.messages).toHaveLength(3);
    for (const c of closedThread.contacts) {
      expect(c.phone).toBeNull();
      expect(c.canCall).toBe(false);
      expect(c.maskedPhone).toContain('****');
    }

    const blockedSend = await app.request(
      '/v1/deliveries/del_m85_1/messages',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${buyerToken}` },
        body: JSON.stringify({ body: 'Message tardif' }),
      },
      createEnv(),
    );
    expect(blockedSend.status).toBe(409);

    const blockedCall = await app.request(
      '/v1/deliveries/del_m85_1/call',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${buyerToken}` },
        body: JSON.stringify({ targetRole: 'courier' }),
      },
      createEnv(),
    );
    expect(blockedCall.status).toBe(409);
  });
});
