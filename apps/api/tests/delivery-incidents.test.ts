import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { Miniflare } from 'miniflare';
import { resolve } from 'node:path';
import { createApp } from '../src/app';
import { hashPassword } from '../src/lib/crypto';
import type { SmsMessage, SmsProvider } from '../src/lib/sms';
import type { EnvBindings } from '../src/types/env';
import { applyAllMigrations, applySqlFile } from './helpers/d1';

describe('Cas particuliers livraison : aucun livreur, client absent, annulation en course, litige (Étape 8.6)', () => {
  let mf: Miniflare;
  let db: D1Database;
  let kv: KVNamespace;
  let app: ReturnType<typeof createApp>;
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
        body: JSON.stringify({ identifier: email, password: 'NrisaInc#2026!' }),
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
      d1Databases: { DB: 'test-delivery-incidents-db' },
      kvNamespaces: ['SETTINGS_KV'],
    });
    db = await mf.getD1Database('DB');
    kv = (await mf.getKVNamespace('SETTINGS_KV')) as unknown as KVNamespace;

    await applyAllMigrations(db, resolve(process.cwd(), 'migrations'));
    await applySqlFile(db, resolve(process.cwd(), 'seeds/0001_dev_seed.sql'));

    const pwHash = await hashPassword('NrisaInc#2026!');
    await db
      .prepare(
        `INSERT INTO users (id, full_name, phone, email, password_hash, roles_json, country_code, phone_verified_at, terms_accepted_at, terms_version, status)
         VALUES
           ('usr_i86_seller',   'Éditions Centre', '+22670008601', 'seller.i86@nrisa.bf',   ?, '["client","seller"]', 'BF', datetime('now'), datetime('now'), '2026.1', 'active'),
           ('usr_i86_buyer',    'Fanta Cliente',   '+22670008602', 'buyer.i86@nrisa.bf',    ?, '["client"]',          'BF', datetime('now'), datetime('now'), '2026.1', 'active'),
           ('usr_i86_courier1', 'Oumar Livreur',   '+22670008603', 'courier1.i86@nrisa.bf', ?, '["client","courier"]','BF', datetime('now'), datetime('now'), '2026.1', 'active'),
           ('usr_i86_courier2', 'Karim Livreur',   '+22670008604', 'courier2.i86@nrisa.bf', ?, '["client","courier"]','BF', datetime('now'), datetime('now'), '2026.1', 'active'),
           ('usr_i86_stranger', 'Tiers Curieux',   '+22670008605', 'stranger.i86@nrisa.bf', ?, '["client"]',          'BF', datetime('now'), datetime('now'), '2026.1', 'active')`,
      )
      .bind(pwHash, pwHash, pwHash, pwHash, pwHash)
      .run();

    await db
      .prepare(
        `INSERT INTO delivery_addresses (id, user_id, label, recipient_name, recipient_phone, address_line, city, country_code, latitude, longitude, is_default)
         VALUES ('addr_i86_seller', 'usr_i86_seller', 'Boutique', 'Éditions Centre', '+22670008601', 'Avenue Kwame Nkrumah', 'Ouagadougou', 'BF', 12.3714, -1.5197, 1)`,
      )
      .run();

    await db
      .prepare(
        `INSERT INTO documents (id, seller_id, title, short_summary, full_description, category, doc_type, price_amount, currency, country_code, stock_quantity, validation_status, rights_certified)
         VALUES ('doc_i86_phys', 'usr_i86_seller', 'Recueil Jurisprudence', 'Résumé', 'Desc', 'droit-fiscalite', 'physical', 5000, 'XOF', 'BF', 10, 'approved', 1)`,
      )
      .run();

    app = createApp({ smsProvider: spySmsProvider });
  });

  afterAll(async () => {
    await mf.dispose();
  });

  beforeEach(async () => {
    sentSms.length = 0;
    await db.exec(
      'DELETE FROM disputes; DELETE FROM delivery_messages; DELETE FROM delivery_declines; DELETE FROM courier_profiles; DELETE FROM order_status_events; DELETE FROM deliveries; DELETE FROM orders; DELETE FROM notifications; DELETE FROM security_logs;',
    );
  });

  it('Cas 1 : relance la recherche quand aucun livreur n’a été trouvé (no_courier -> searching)', async () => {
    const buyerToken = await loginUser('buyer.i86@nrisa.bf', '10.86.0.1');
    const strangerToken = await loginUser('stranger.i86@nrisa.bf', '10.86.0.2');

    await db
      .prepare(
        `INSERT INTO orders (id, buyer_id, seller_id, document_id, quantity, unit_price, delivery_fee, total_amount, currency, status, delivery_address, delivery_city, delivery_lat, delivery_lng, payment_method, handoff_code_hash)
         VALUES ('ord_i86_nc', 'usr_i86_buyer', 'usr_i86_seller', 'doc_i86_phys', 1, 5000, 1000, 6000, 'XOF', 'awaiting_courier', 'Gounghin', 'Ouagadougou', 12.3629, -1.5535, 'wallet', 'hash_nc')`,
      )
      .run();
    await db
      .prepare(
        `INSERT INTO deliveries (id, order_id, courier_id, status, delivery_fee, courier_payout, currency, dispatch_attempt)
         VALUES ('del_i86_nc', 'ord_i86_nc', NULL, 'no_courier', 1000, 850, 'XOF', 2)`,
      )
      .run();
    await db
      .prepare(`INSERT INTO delivery_declines (delivery_id, courier_id) VALUES ('del_i86_nc', 'usr_i86_courier1')`)
      .run();

    // Un tiers ne peut pas relancer
    const forbidden = await app.request(
      '/v1/deliveries/del_i86_nc/retry-search',
      { method: 'POST', headers: { Authorization: `Bearer ${strangerToken}` } },
      createEnv(),
    );
    expect(forbidden.status).toBe(403);

    // Le client relance la recherche -> repasse à searching + efface anciens refus
    const retryRes = await app.request(
      '/v1/deliveries/del_i86_nc/retry-search',
      { method: 'POST', headers: { Authorization: `Bearer ${buyerToken}` } },
      createEnv(),
    );
    expect(retryRes.status).toBe(200);
    expect(await retryRes.json()).toMatchObject({
      deliveryId: 'del_i86_nc',
      status: 'searching',
    });

    const declines = await db
      .prepare(`SELECT COUNT(*) AS cnt FROM delivery_declines WHERE delivery_id = 'del_i86_nc'`)
      .first<{ cnt: number }>();
    expect(declines?.cnt).toBe(0);
  });

  it('Cas 2 : signale un client absent sur place -> ouvre un litige, passe la commande en disputed et envoie un SMS', async () => {
    const c1Token = await loginUser('courier1.i86@nrisa.bf', '10.86.0.3');

    await db
      .prepare(
        `INSERT INTO orders (id, buyer_id, seller_id, document_id, quantity, unit_price, delivery_fee, total_amount, currency, status, delivery_address, delivery_city, delivery_lat, delivery_lng, payment_method, handoff_code_hash)
         VALUES ('ord_i86_abs', 'usr_i86_buyer', 'usr_i86_seller', 'doc_i86_phys', 1, 5000, 1000, 6000, 'XOF', 'in_transit', 'Gounghin', 'Ouagadougou', 12.3629, -1.5535, 'wallet', 'hash_abs')`,
      )
      .run();
    await db
      .prepare(
        `INSERT INTO deliveries (id, order_id, courier_id, status, delivery_fee, courier_payout, currency)
         VALUES ('del_i86_abs', 'ord_i86_abs', 'usr_i86_courier1', 'en_route', 1000, 850, 'XOF')`,
      )
      .run();

    // Avant arrivée -> 409
    const tooEarly = await app.request(
      '/v1/courier/deliveries/del_i86_abs/client-absent',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${c1Token}` },
        body: JSON.stringify({ note: 'Personne au portail' }),
      },
      createEnv(),
    );
    expect(tooEarly.status).toBe(409);

    // Une fois arrivé -> 200, litige client_absent + SMS envoyé
    await db.prepare(`UPDATE deliveries SET status = 'arrived' WHERE id = 'del_i86_abs'`).run();
    const absRes = await app.request(
      '/v1/courier/deliveries/del_i86_abs/client-absent',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${c1Token}` },
        body: JSON.stringify({ note: 'Client injoignable après 3 appels et 15 min d’attente' }),
      },
      createEnv(),
    );
    expect(absRes.status).toBe(200);
    const body = (await absRes.json()) as {
      orderStatus: string;
      dispute: { category: string; status: string };
    };
    expect(body.orderStatus).toBe('disputed');
    expect(body.dispute).toMatchObject({ category: 'client_absent', status: 'open' });
    expect(sentSms.some((s) => s.to === '+22670008602' && s.body.includes('absence'))).toBe(true);
  });

  it('Cas 3 : annulation livreur avant récupération remet en recherche ; après récupération ouvre un litige prioritaire', async () => {
    const c1Token = await loginUser('courier1.i86@nrisa.bf', '10.86.0.4');
    const c2Token = await loginUser('courier2.i86@nrisa.bf', '10.86.0.5');

    await db
      .prepare(
        `INSERT INTO orders (id, buyer_id, seller_id, document_id, quantity, unit_price, delivery_fee, total_amount, currency, status, delivery_address, delivery_city, delivery_lat, delivery_lng, payment_method, handoff_code_hash)
         VALUES
           ('ord_i86_c_before', 'usr_i86_buyer', 'usr_i86_seller', 'doc_i86_phys', 1, 5000, 1000, 6000, 'XOF', 'courier_assigned', 'Gounghin', 'Ouagadougou', 12.3629, -1.5535, 'wallet', 'hash_cb'),
           ('ord_i86_c_after',  'usr_i86_buyer', 'usr_i86_seller', 'doc_i86_phys', 1, 5000, 1000, 6000, 'XOF', 'in_transit',       'Gounghin', 'Ouagadougou', 12.3629, -1.5535, 'wallet', 'hash_ca')`,
      )
      .run();
    await db
      .prepare(
        `INSERT INTO deliveries (id, order_id, courier_id, status, delivery_fee, courier_payout, currency)
         VALUES
           ('del_i86_c_before', 'ord_i86_c_before', 'usr_i86_courier1', 'accepted', 1000, 850, 'XOF'),
           ('del_i86_c_after',  'ord_i86_c_after',  'usr_i86_courier1', 'en_route', 1000, 850, 'XOF')`,
      )
      .run();

    // Avant récupération -> libération immédiate et reprise par livreur 2
    const cancelBefore = await app.request(
      '/v1/courier/deliveries/del_i86_c_before/cancel',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${c1Token}` },
        body: JSON.stringify({ reason: 'Crevaison avant d’arriver chez le vendeur' }),
      },
      createEnv(),
    );
    expect(cancelBefore.status).toBe(200);
    expect(await cancelBefore.json()).toMatchObject({
      outcome: 'reassigned_to_search',
      deliveryStatus: 'searching',
      orderStatus: 'awaiting_courier',
      dispute: null,
    });

    // Livreur 2 peut immédiatement reprendre la course libérée
    await app.request(
      '/v1/courier/availability',
      {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${c2Token}` },
        body: JSON.stringify({ isOnline: true, latitude: 12.375, longitude: -1.52 }),
      },
      createEnv(),
    );
    const takeOver = await app.request(
      '/v1/courier/deliveries/del_i86_c_before/accept',
      { method: 'POST', headers: { Authorization: `Bearer ${c2Token}` } },
      createEnv(),
    );
    expect(takeOver.status).toBe(200);

    // Après récupération -> colis déjà en main => litige prioritaire
    const cancelAfter = await app.request(
      '/v1/courier/deliveries/del_i86_c_after/cancel',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${c1Token}` },
        body: JSON.stringify({ reason: 'Accident de circulation en route' }),
      },
      createEnv(),
    );
    expect(cancelAfter.status).toBe(200);
    expect(await cancelAfter.json()).toMatchObject({
      outcome: 'dispute_opened',
      orderStatus: 'disputed',
      dispute: { category: 'courier_issue', status: 'open' },
    });
  });

  it('Cas 4 : ouverture et consultation de litige par le client avec protection anti-doublon (409) et RBAC (403)', async () => {
    const buyerToken = await loginUser('buyer.i86@nrisa.bf', '10.86.0.6');
    const sellerToken = await loginUser('seller.i86@nrisa.bf', '10.86.0.7');
    const strangerToken = await loginUser('stranger.i86@nrisa.bf', '10.86.0.8');

    await db
      .prepare(
        `INSERT INTO orders (id, buyer_id, seller_id, document_id, quantity, unit_price, delivery_fee, total_amount, currency, status, delivery_address, delivery_city, delivery_lat, delivery_lng, payment_method, handoff_code_hash)
         VALUES ('ord_i86_dsp', 'usr_i86_buyer', 'usr_i86_seller', 'doc_i86_phys', 1, 5000, 1000, 6000, 'XOF', 'delivered', 'Gounghin', 'Ouagadougou', 12.3629, -1.5535, 'wallet', 'hash_dsp')`,
      )
      .run();
    await db
      .prepare(
        `INSERT INTO deliveries (id, order_id, courier_id, status, delivery_fee, courier_payout, currency)
         VALUES ('del_i86_dsp', 'ord_i86_dsp', 'usr_i86_courier1', 'delivered', 1000, 850, 'XOF')`,
      )
      .run();

    // Ouverture par le client
    const openRes = await app.request(
      '/v1/deliveries/del_i86_dsp/disputes',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${buyerToken}` },
        body: JSON.stringify({
          category: 'damaged_document',
          reason: 'Couverture déchirée et pages mouillées à la réception.',
        }),
      },
      createEnv(),
    );
    expect(openRes.status).toBe(201);

    // Doublon refusé (409)
    const dupRes = await app.request(
      '/v1/deliveries/del_i86_dsp/disputes',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${buyerToken}` },
        body: JSON.stringify({ category: 'other', reason: 'Second litige doublon.' }),
      },
      createEnv(),
    );
    expect(dupRes.status).toBe(409);

    // Vendeur consulte le litige -> OK (1 élément), tiers -> 403
    const sellerList = await app.request(
      '/v1/deliveries/del_i86_dsp/disputes',
      { headers: { Authorization: `Bearer ${sellerToken}` } },
      createEnv(),
    );
    expect(sellerList.status).toBe(200);
    const listBody = (await sellerList.json()) as { disputes: Array<{ category: string }> };
    expect(listBody.disputes).toHaveLength(1);
    expect(listBody.disputes[0]?.category).toBe('damaged_document');

    const strangerList = await app.request(
      '/v1/deliveries/del_i86_dsp/disputes',
      { headers: { Authorization: `Bearer ${strangerToken}` } },
      createEnv(),
    );
    expect(strangerList.status).toBe(403);
  });
});
