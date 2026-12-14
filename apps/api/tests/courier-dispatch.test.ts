import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { Miniflare } from 'miniflare';
import { resolve } from 'node:path';
import { createApp } from '../src/app';
import { processExpiredDeliveryOffers } from '../src/lib/courier';
import { hashPassword } from '../src/lib/crypto';
import { updateSettingValue } from '../src/lib/settings';
import type { EnvBindings } from '../src/types/env';
import { applyAllMigrations, applySqlFile } from './helpers/d1';

describe('Attribution des courses : premier livreur qui accepte, délai et rayon réglables (Étape 8.2)', () => {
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
        body: JSON.stringify({ identifier: email, password: 'NrisaDisp#2026!' }),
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
      d1Databases: { DB: 'test-courier-dispatch-db' },
      kvNamespaces: ['SETTINGS_KV'],
    });
    db = await mf.getD1Database('DB');
    kv = (await mf.getKVNamespace('SETTINGS_KV')) as unknown as KVNamespace;

    await applyAllMigrations(db, resolve(process.cwd(), 'migrations'));
    await applySqlFile(db, resolve(process.cwd(), 'seeds/0001_dev_seed.sql'));

    const pwHash = await hashPassword('NrisaDisp#2026!');
    await db
      .prepare(
        `INSERT INTO users (id, full_name, phone, email, password_hash, roles_json, country_code, phone_verified_at, terms_accepted_at, terms_version, status)
         VALUES
           ('usr_d82_admin',    'Admin 82',       '+22670008200', 'admin.d82@nrisa.bf',    ?, '["admin"]',           'BF', datetime('now'), datetime('now'), '2026.1', 'active'),
           ('usr_d82_seller',   'Librairie Faso', '+22670008201', 'seller.d82@nrisa.bf',   ?, '["client","seller"]', 'BF', datetime('now'), datetime('now'), '2026.1', 'active'),
           ('usr_d82_buyer',    'Fatou Cliente',  '+22670008202', 'buyer.d82@nrisa.bf',    ?, '["client"]',          'BF', datetime('now'), datetime('now'), '2026.1', 'active'),
           ('usr_d82_courier1', 'Seydou Moto',    '+22670008203', 'courier1.d82@nrisa.bf', ?, '["client","courier"]','BF', datetime('now'), datetime('now'), '2026.1', 'active'),
           ('usr_d82_courier2', 'Moussa Moto',    '+22670008204', 'courier2.d82@nrisa.bf', ?, '["client","courier"]','BF', datetime('now'), datetime('now'), '2026.1', 'active'),
           ('usr_d82_courier3', 'Bintou Loin',    '+22670008205', 'courier3.d82@nrisa.bf', ?, '["client","courier"]','BF', datetime('now'), datetime('now'), '2026.1', 'active')`,
      )
      .bind(pwHash, pwHash, pwHash, pwHash, pwHash, pwHash)
      .run();

    // Vendeur au centre de Ouagadougou : (12.3714, -1.5197)
    await db
      .prepare(
        `INSERT INTO delivery_addresses (id, user_id, label, recipient_name, recipient_phone, address_line, city, country_code, latitude, longitude, is_default)
         VALUES ('addr_d82_seller', 'usr_d82_seller', 'Boutique', 'Librairie Faso', '+22670008201', 'Avenue Kwame Nkrumah', 'Ouagadougou', 'BF', 12.3714, -1.5197, 1)`,
      )
      .run();

    await db
      .prepare(
        `INSERT INTO documents (id, seller_id, title, short_summary, full_description, category, doc_type, price_amount, currency, country_code, stock_quantity, validation_status, rights_certified)
         VALUES ('doc_d82_phys', 'usr_d82_seller', 'Code du Travail BF', 'Résumé', 'Desc', 'droit-fiscalite', 'physical', 5000, 'XOF', 'BF', 15, 'approved', 1)`,
      )
      .run();

    app = createApp();
  });

  afterAll(async () => {
    await mf.dispose();
  });

  beforeEach(async () => {
    await db.exec(
      'DELETE FROM delivery_declines; DELETE FROM courier_profiles; DELETE FROM order_status_events; DELETE FROM deliveries; DELETE FROM orders; DELETE FROM notifications;',
    );
    await updateSettingValue(createEnv(), {
      key: 'delivery.rules',
      adminId: 'usr_d82_admin',
      rawValue: {
        pricingMode: 'distance',
        flatFeeXof: 1000,
        baseFeeXof: 500,
        perKmXof: 150,
        searchRadiusKm: 8,
        acceptTimeoutSec: 60,
        gpsIntervalSec: 10,
        courierSharePercent: 85,
        maxDispatchAttempts: 2,
        radiusExpansionFactor: 1.5,
      },
    });
  });

  async function seedPaidOrderAndReady(orderId: string, sellerToken: string): Promise<string> {
    await db
      .prepare(
        `INSERT INTO orders (id, buyer_id, seller_id, document_id, quantity, unit_price, delivery_fee, total_amount, currency, status, delivery_address, delivery_city, delivery_lat, delivery_lng, payment_method, handoff_code_hash)
         VALUES (?, 'usr_d82_buyer', 'usr_d82_seller', 'doc_d82_phys', 1, 5000, 1200, 6200, 'XOF', 'paid', 'Gounghin Secteur 8', 'Ouagadougou', 12.3629, -1.5535, 'wallet', 'hash_82')`,
      )
      .bind(orderId)
      .run();

    const readyRes = await app.request(
      `/v1/seller/dashboard/orders/${orderId}/ready`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${sellerToken}` },
        body: JSON.stringify({ note: 'Colis emballé' }),
      },
      createEnv(),
    );
    expect(readyRes.status).toBe(200);
    const body = (await readyRes.json()) as { delivery: { id: string } };
    return body.delivery.id;
  }

  it('attribue atomiquement la course au premier livreur qui accepte et rejette les suivants (409)', async () => {
    const sellerToken = await loginUser('seller.d82@nrisa.bf', '10.82.0.1');
    const c1Token = await loginUser('courier1.d82@nrisa.bf', '10.82.0.2');
    const c2Token = await loginUser('courier2.d82@nrisa.bf', '10.82.0.3');

    const deliveryId = await seedPaidOrderAndReady('ord_d82_race_1', sellerToken);
    const deliveryId2 = await seedPaidOrderAndReady('ord_d82_race_2', sellerToken);

    // Les deux livreurs passent en ligne à ~1 km du vendeur
    for (const token of [c1Token, c2Token]) {
      const res = await app.request(
        '/v1/courier/availability',
        {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
          body: JSON.stringify({ isOnline: true, latitude: 12.379, longitude: -1.521 }),
        },
        createEnv(),
      );
      expect(res.status).toBe(200);
    }

    // Course concurrente sur la même livraison
    const [r1, r2] = await Promise.all([
      app.request(
        `/v1/courier/deliveries/${deliveryId}/accept`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${c1Token}` },
          body: JSON.stringify({}),
        },
        createEnv(),
      ),
      app.request(
        `/v1/courier/deliveries/${deliveryId}/accept`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${c2Token}` },
          body: JSON.stringify({}),
        },
        createEnv(),
      ),
    ]);

    const statuses = [r1.status, r2.status].sort((a, b) => a - b);
    expect(statuses).toEqual([200, 409]);

    const winnerToken = r1.status === 200 ? c1Token : c2Token;
    const loserRes = r1.status === 409 ? r1 : r2;
    const loserErr = (await loserRes.json()) as { error: { code: string } };
    expect(loserErr.error.code).toBe('DELIVERY_ALREADY_TAKEN');

    // Le gagnant voit la course dans GET /v1/courier/deliveries/active
    const activeRes = await app.request(
      '/v1/courier/deliveries/active',
      { headers: { Authorization: `Bearer ${winnerToken}` } },
      createEnv(),
    );
    expect(activeRes.status).toBe(200);
    const activeBody = (await activeRes.json()) as {
      delivery: { deliveryId: string; status: string; orderStatus: string } | null;
    };
    expect(activeBody.delivery).toMatchObject({
      deliveryId,
      status: 'accepted',
      orderStatus: 'courier_assigned',
    });

    // Le gagnant ne peut pas accepter une 2e course tant que la 1re est active
    const secondAccept = await app.request(
      `/v1/courier/deliveries/${deliveryId2}/accept`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${winnerToken}` },
        body: JSON.stringify({}),
      },
      createEnv(),
    );
    expect(secondAccept.status).toBe(409);
    expect(((await secondAccept.json()) as { error: { code: string } }).error.code).toBe(
      'COURIER_ALREADY_HAS_ACTIVE_DELIVERY',
    );

    // L'acheteur et le vendeur ont été notifiés de l'attribution
    const notifCount = await db
      .prepare(
        `SELECT COUNT(*) AS cnt FROM notifications WHERE user_id IN ('usr_d82_buyer', 'usr_d82_seller') AND title LIKE '%livreur%'`,
      )
      .first<{ cnt: number }>();
    expect((notifCount?.cnt ?? 0) >= 2).toBe(true);
  });

  it('gère le refus explicite (decline), le statut hors ligne et la limite de rayon', async () => {
    const sellerToken = await loginUser('seller.d82@nrisa.bf', '10.82.0.4');
    const c1Token = await loginUser('courier1.d82@nrisa.bf', '10.82.0.5');
    const c2Token = await loginUser('courier2.d82@nrisa.bf', '10.82.0.6');
    const c3Token = await loginUser('courier3.d82@nrisa.bf', '10.82.0.7');

    const deliveryId = await seedPaidOrderAndReady('ord_d82_decline', sellerToken);

    // Livreur hors ligne ne peut pas accepter
    const offRes = await app.request(
      `/v1/courier/deliveries/${deliveryId}/accept`,
      { method: 'POST', headers: { Authorization: `Bearer ${c1Token}` } },
      createEnv(),
    );
    expect(offRes.status).toBe(409);
    expect(((await offRes.json()) as { error: { code: string } }).error.code).toBe(
      'COURIER_MUST_BE_ONLINE',
    );

    // Livreur 3 en ligne à Bobo-Dioulasso (~330 km) -> hors rayon
    await app.request(
      '/v1/courier/availability',
      {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${c3Token}` },
        body: JSON.stringify({ isOnline: true, latitude: 11.1771, longitude: -4.2979 }),
      },
      createEnv(),
    );
    const farRes = await app.request(
      `/v1/courier/deliveries/${deliveryId}/accept`,
      { method: 'POST', headers: { Authorization: `Bearer ${c3Token}` } },
      createEnv(),
    );
    expect(farRes.status).toBe(409);
    expect(((await farRes.json()) as { error: { code: string } }).error.code).toBe(
      'COURIER_OUT_OF_RANGE',
    );

    // Livreur 1 et 2 en ligne à proximité
    for (const token of [c1Token, c2Token]) {
      await app.request(
        '/v1/courier/availability',
        {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
          body: JSON.stringify({ isOnline: true, latitude: 12.375, longitude: -1.522 }),
        },
        createEnv(),
      );
    }

    // Livreur 1 refuse explicitement la course
    const decRes = await app.request(
      `/v1/courier/deliveries/${deliveryId}/decline`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${c1Token}` },
        body: JSON.stringify({ reason: 'Pause déjeuner' }),
      },
      createEnv(),
    );
    expect(decRes.status).toBe(200);

    // Elle disparaît chez livreur 1 mais reste visible chez livreur 2
    const near1 = (await (
      await app.request(
        '/v1/courier/deliveries/nearby',
        { headers: { Authorization: `Bearer ${c1Token}` } },
        createEnv(),
      )
    ).json()) as { deliveries: Array<{ deliveryId: string }> };
    expect(near1.deliveries.map((d) => d.deliveryId)).not.toContain(deliveryId);

    const near2 = (await (
      await app.request(
        '/v1/courier/deliveries/nearby',
        { headers: { Authorization: `Bearer ${c2Token}` } },
        createEnv(),
      )
    ).json()) as { deliveries: Array<{ deliveryId: string }> };
    expect(near2.deliveries.map((d) => d.deliveryId)).toContain(deliveryId);
  });

  it('élargit le rayon après expiration du délai (vague 2) puis passe en no_courier après le nombre max de vagues', async () => {
    const sellerToken = await loginUser('seller.d82@nrisa.bf', '10.82.0.8');
    const c3Token = await loginUser('courier3.d82@nrisa.bf', '10.82.0.9');

    // Admin configure : rayon initial 3 km, délai 30 s, 2 vagues max, facteur x2 (= 6 km en vague 2)
    await updateSettingValue(createEnv(), {
      key: 'delivery.rules',
      adminId: 'usr_d82_admin',
      rawValue: {
        pricingMode: 'distance',
        flatFeeXof: 1000,
        baseFeeXof: 500,
        perKmXof: 150,
        searchRadiusKm: 3,
        acceptTimeoutSec: 30,
        gpsIntervalSec: 10,
        courierSharePercent: 85,
        maxDispatchAttempts: 2,
        radiusExpansionFactor: 2.0,
      },
    });

    const delExpandId = await seedPaidOrderAndReady('ord_d82_expand', sellerToken);
    const delExpireId = await seedPaidOrderAndReady('ord_d82_expire', sellerToken);

    // Livreur 3 placé à ~4.4 km du vendeur (12.3629, -1.5590) : hors vague 1 (3 km), mais dans vague 2 (6 km)
    await app.request(
      '/v1/courier/availability',
      {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${c3Token}` },
        body: JSON.stringify({ isOnline: true, latitude: 12.3629, longitude: -1.559 }),
      },
      createEnv(),
    );

    // En vague 1 (rayon 3 km), livreur 3 ne voit aucune des deux courses
    const wave1Res = (await (
      await app.request(
        '/v1/courier/deliveries/nearby',
        { headers: { Authorization: `Bearer ${c3Token}` } },
        createEnv(),
      )
    ).json()) as { deliveries: Array<{ deliveryId: string }> };
    expect(wave1Res.deliveries).toHaveLength(0);

    // On simule l'expiration du délai de 30s -> passage en vague 2 (rayon élargi à 6 km)
    const afterWave1 = Date.now() + 45_000;
    const sweep1 = await processExpiredDeliveryOffers(createEnv(), { nowMs: afterWave1 });
    expect(sweep1.expandedCount).toBe(2);
    expect(sweep1.expiredNoCourierCount).toBe(0);

    // Livreur 3 voit maintenant les 2 courses en vague 2 (rayon 6 km) et accepte delExpandId
    const wave2Res = (await (
      await app.request(
        '/v1/courier/deliveries/nearby',
        { headers: { Authorization: `Bearer ${c3Token}` } },
        createEnv(),
      )
    ).json()) as {
      deliveries: Array<{ deliveryId: string; dispatchAttempt: number; searchRadiusKm: number }>;
    };
    expect(wave2Res.deliveries.map((d) => d.deliveryId)).toContain(delExpandId);
    const offer = wave2Res.deliveries.find((d) => d.deliveryId === delExpandId)!;
    expect(offer.dispatchAttempt).toBe(2);
    expect(offer.searchRadiusKm).toBe(6);

    const accWave2 = await app.request(
      `/v1/courier/deliveries/${delExpandId}/accept`,
      { method: 'POST', headers: { Authorization: `Bearer ${c3Token}` } },
      createEnv(),
    );
    expect(accWave2.status).toBe(200);

    // On simule l'expiration de la vague 2 pour delExpireId -> passe en no_courier
    const afterWave2 = afterWave1 + 45_000;
    const sweep2 = await processExpiredDeliveryOffers(createEnv(), { nowMs: afterWave2 });
    expect(sweep2.expiredNoCourierCount).toBe(1);

    const expiredRow = await db
      .prepare('SELECT status FROM deliveries WHERE id = ?')
      .bind(delExpireId)
      .first<{ status: string }>();
    expect(expiredRow?.status).toBe('no_courier');
  });
});
