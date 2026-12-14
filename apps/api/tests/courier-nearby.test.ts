import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { Miniflare } from 'miniflare';
import { resolve } from 'node:path';
import { createApp } from '../src/app';
import { hashPassword } from '../src/lib/crypto';
import { updateSettingValue } from '../src/lib/settings';
import type { EnvBindings } from '../src/types/env';
import { applyAllMigrations, applySqlFile } from './helpers/d1';

describe('Espace livreur : en ligne / hors ligne et liste des courses proches (Étape 8.1)', () => {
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
        body: JSON.stringify({ identifier: email, password: 'NrisaCour#2026!' }),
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
      d1Databases: { DB: 'test-courier-nearby-db' },
      kvNamespaces: ['SETTINGS_KV'],
    });
    db = await mf.getD1Database('DB');
    kv = (await mf.getKVNamespace('SETTINGS_KV')) as unknown as KVNamespace;

    await applyAllMigrations(db, resolve(process.cwd(), 'migrations'));
    await applySqlFile(db, resolve(process.cwd(), 'seeds/0001_dev_seed.sql'));

    const pwHash = await hashPassword('NrisaCour#2026!');
    await db
      .prepare(
        `INSERT INTO users (id, full_name, phone, email, password_hash, roles_json, country_code, phone_verified_at, terms_accepted_at, terms_version, status)
         VALUES
           ('usr_c81_admin', 'Admin Test', '+22670008100', 'admin.c81@nrisa.bf', ?, '["admin"]', 'BF', datetime('now'), datetime('now'), '2026.1', 'active'),
           ('usr_c81_courier', 'Seydou Livreur', '+22670008101', 'courier.c81@nrisa.bf', ?, '["client","courier"]', 'BF', datetime('now'), datetime('now'), '2026.1', 'active'),
           ('usr_c81_other_courier', 'Issa Livreur', '+22670008102', 'courier2.c81@nrisa.bf', ?, '["client","courier"]', 'BF', datetime('now'), datetime('now'), '2026.1', 'active'),
           ('usr_c81_client', 'Awa Cliente', '+22670008103', 'client.c81@nrisa.bf', ?, '["client"]', 'BF', datetime('now'), datetime('now'), '2026.1', 'active'),
           ('usr_c81_seller_near', 'Librairie Centrale', '+22670008104', 'seller.near@nrisa.bf', ?, '["client","seller"]', 'BF', datetime('now'), datetime('now'), '2026.1', 'active'),
           ('usr_c81_seller_mid', 'Éditions Gounghin', '+22670008105', 'seller.mid@nrisa.bf', ?, '["client","seller"]', 'BF', datetime('now'), datetime('now'), '2026.1', 'active'),
           ('usr_c81_seller_far', 'Librairie Bobo', '+22670008106', 'seller.far@nrisa.bf', ?, '["client","seller"]', 'BF', datetime('now'), datetime('now'), '2026.1', 'active')`,
      )
      .bind(pwHash, pwHash, pwHash, pwHash, pwHash, pwHash, pwHash)
      .run();

    // Positions de récupération des 3 vendeurs :
    // Livreur en (12.3714, -1.5197) — centre Ouagadougou
    // Near : ~1.1 km (12.3814, -1.5197)
    // Mid  : ~4.4 km (12.3629, -1.5590)
    // Far  : ~330 km (11.1771, -4.2979 — Bobo-Dioulasso)
    await db
      .prepare(
        `INSERT INTO delivery_addresses (id, user_id, label, recipient_name, recipient_phone, address_line, city, country_code, latitude, longitude, is_default)
         VALUES
           ('addr_c81_near', 'usr_c81_seller_near', 'Boutique', 'Librairie Centrale', '+22670008104', 'Avenue Kwame Nkrumah', 'Ouagadougou', 'BF', 12.3814, -1.5197, 1),
           ('addr_c81_mid', 'usr_c81_seller_mid', 'Boutique', 'Éditions Gounghin', '+22670008105', 'Gounghin Secteur 8', 'Ouagadougou', 'BF', 12.3629, -1.5590, 1),
           ('addr_c81_far', 'usr_c81_seller_far', 'Boutique', 'Librairie Bobo', '+22670008106', 'Boulevard de la Révolution', 'Bobo-Dioulasso', 'BF', 11.1771, -4.2979, 1)`,
      )
      .run();

    await db
      .prepare(
        `INSERT INTO documents (id, seller_id, title, short_summary, full_description, category, doc_type, price_amount, currency, country_code, stock_quantity, validation_status, rights_certified)
         VALUES
           ('doc_c81_near', 'usr_c81_seller_near', 'Droit Fiscal 2026', 'Résumé', 'Desc', 'droit-fiscalite', 'physical', 5000, 'XOF', 'BF', 10, 'approved', 1),
           ('doc_c81_mid', 'usr_c81_seller_mid', 'Annales Comptabilité', 'Résumé', 'Desc', 'droit-fiscalite', 'physical', 4500, 'XOF', 'BF', 10, 'approved', 1),
           ('doc_c81_far', 'usr_c81_seller_far', 'Manuel Gestion Bobo', 'Résumé', 'Desc', 'droit-fiscalite', 'physical', 6000, 'XOF', 'BF', 10, 'approved', 1)`,
      )
      .run();

    app = createApp();
  });

  afterAll(async () => {
    await mf.dispose();
  });

  beforeEach(async () => {
    await db.exec(
      'DELETE FROM courier_profiles; DELETE FROM order_status_events; DELETE FROM deliveries; DELETE FROM orders;',
    );
    await updateSettingValue(createEnv(), {
      key: 'delivery.rules',
      adminId: 'usr_c81_admin',
      rawValue: {
        pricingMode: 'distance',
        flatFeeXof: 1000,
        baseFeeXof: 500,
        perKmXof: 150,
        searchRadiusKm: 8,
        acceptTimeoutSec: 60,
        gpsIntervalSec: 10,
        courierSharePercent: 85,
      },
    });
  });

  it('applique RBAC : refuse les requêtes non authentifiées (401) et les comptes non livreurs (403)', async () => {
    const unauth = await app.request('/v1/courier/status', { method: 'GET' }, createEnv());
    expect(unauth.status).toBe(401);

    const clientToken = await loginUser('client.c81@nrisa.bf', '10.81.0.1');
    const sellerToken = await loginUser('seller.near@nrisa.bf', '10.81.0.2');

    for (const token of [clientToken, sellerToken]) {
      const r1 = await app.request(
        '/v1/courier/status',
        { headers: { Authorization: `Bearer ${token}` } },
        createEnv(),
      );
      expect(r1.status).toBe(403);

      const r2 = await app.request(
        '/v1/courier/availability',
        {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
          body: JSON.stringify({ isOnline: true, latitude: 12.3714, longitude: -1.5197 }),
        },
        createEnv(),
      );
      expect(r2.status).toBe(403);

      const r3 = await app.request(
        '/v1/courier/deliveries/nearby',
        { headers: { Authorization: `Bearer ${token}` } },
        createEnv(),
      );
      expect(r3.status).toBe(403);
    }
  });

  it('exige une position GPS pour passer en ligne et masque les courses hors ligne', async () => {
    const courierToken = await loginUser('courier.c81@nrisa.bf', '10.81.0.3');

    const initRes = await app.request(
      '/v1/courier/status',
      { headers: { Authorization: `Bearer ${courierToken}` } },
      createEnv(),
    );
    expect(initRes.status).toBe(200);
    const initBody = (await initRes.json()) as {
      courier: { isOnline: boolean; effectiveRadiusKm: number; currentLocation: unknown };
    };
    expect(initBody.courier.isOnline).toBe(false);
    expect(initBody.courier.effectiveRadiusKm).toBe(8);
    expect(initBody.courier.currentLocation).toBeNull();

    // Passer en ligne sans GPS -> 400 LOCATION_REQUIRED_TO_GO_ONLINE
    const noGpsRes = await app.request(
      '/v1/courier/availability',
      {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${courierToken}` },
        body: JSON.stringify({ isOnline: true }),
      },
      createEnv(),
    );
    expect(noGpsRes.status).toBe(400);
    const noGpsBody = (await noGpsRes.json()) as { error: { code: string } };
    expect(noGpsBody.error.code).toBe('LOCATION_REQUIRED_TO_GO_ONLINE');

    // Hors ligne, la liste des courses proches renvoie vide avec isOnline=false
    const offNearby = await app.request(
      '/v1/courier/deliveries/nearby',
      { headers: { Authorization: `Bearer ${courierToken}` } },
      createEnv(),
    );
    expect(offNearby.status).toBe(200);
    expect(await offNearby.json()).toMatchObject({ isOnline: false, deliveries: [] });

    // Passage en ligne avec position GPS Ouagadougou
    const onRes = await app.request(
      '/v1/courier/availability',
      {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${courierToken}` },
        body: JSON.stringify({
          isOnline: true,
          latitude: 12.3714,
          longitude: -1.5197,
          vehicleType: 'moto',
        }),
      },
      createEnv(),
    );
    expect(onRes.status).toBe(200);
    const onBody = (await onRes.json()) as {
      courier: {
        isOnline: boolean;
        vehicleType: string;
        onlineSince: string | null;
        currentLocation: { latitude: number; longitude: number } | null;
      };
    };
    expect(onBody.courier.isOnline).toBe(true);
    expect(onBody.courier.vehicleType).toBe('moto');
    expect(onBody.courier.onlineSince).toBeTruthy();
    expect(onBody.courier.currentLocation?.latitude).toBeCloseTo(12.3714, 4);

    // Retour hors ligne
    const offRes = await app.request(
      '/v1/courier/availability',
      {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${courierToken}` },
        body: JSON.stringify({ isOnline: false }),
      },
      createEnv(),
    );
    expect(offRes.status).toBe(200);
    const offBody = (await offRes.json()) as {
      courier: { isOnline: boolean; onlineSince: string | null };
    };
    expect(offBody.courier.isOnline).toBe(false);
    expect(offBody.courier.onlineSince).toBeNull();
  });

  it('filtre par rayon, trie par distance au vendeur, exclut les auto-commandes et les courses déjà prises', async () => {
    const courierToken = await loginUser('courier.c81@nrisa.bf', '10.81.0.4');

    // Créer 5 commandes & livraisons :
    // 1. Mid (~4.4 km) — searching
    // 2. Near (~1.1 km) — searching (doit apparaître EN PREMIER malgré une création ultérieure)
    // 3. Far (~330 km) — searching (hors rayon 8 km)
    // 4. Auto-commande (acheteur = livreur) — searching (doit être exclue)
    // 5. Déjà acceptée par un autre livreur — accepted (doit être exclue)
    await db
      .prepare(
        `INSERT INTO orders (id, buyer_id, seller_id, document_id, quantity, unit_price, delivery_fee, total_amount, currency, status, delivery_address, delivery_city, delivery_lat, delivery_lng, payment_method, handoff_code_hash)
         VALUES
           ('ord_c81_mid',  'usr_c81_client',  'usr_c81_seller_mid',  'doc_c81_mid',  1, 4500, 1200, 5700, 'XOF', 'awaiting_courier', 'Pissy Secteur 17', 'Ouagadougou', 12.3500, -1.5700, 'wallet', 'hash_mid'),
           ('ord_c81_near', 'usr_c81_client',  'usr_c81_seller_near', 'doc_c81_near', 2, 5000, 1550, 11550, 'XOF', 'awaiting_courier', 'Koulouba Secteur 4', 'Ouagadougou', 12.3700, -1.5100, 'wallet', 'hash_near'),
           ('ord_c81_far',  'usr_c81_client',  'usr_c81_seller_far',  'doc_c81_far',  1, 6000, 1800, 7800, 'XOF', 'awaiting_courier', 'Accart-Ville', 'Bobo-Dioulasso', 11.1800, -4.2900, 'wallet', 'hash_far'),
           ('ord_c81_self', 'usr_c81_courier', 'usr_c81_seller_near', 'doc_c81_near', 1, 5000, 1000, 6000, 'XOF', 'awaiting_courier', 'Koulouba', 'Ouagadougou', 12.3710, -1.5190, 'wallet', 'hash_self'),
           ('ord_c81_taken','usr_c81_client',  'usr_c81_seller_near', 'doc_c81_near', 1, 5000, 1000, 6000, 'XOF', 'courier_assigned', 'Dapoya', 'Ouagadougou', 12.3800, -1.5250, 'wallet', 'hash_taken')`,
      )
      .run();

    await db
      .prepare(
        `INSERT INTO deliveries (id, order_id, courier_id, status, delivery_fee, courier_payout, currency, created_at)
         VALUES
           ('del_c81_mid',   'ord_c81_mid',   NULL,                    'searching', 1200, 1020, 'XOF', '2026-12-07 10:00:00'),
           ('del_c81_near',  'ord_c81_near',  NULL,                    'searching', 1550, 1318, 'XOF', '2026-12-07 10:05:00'),
           ('del_c81_far',   'ord_c81_far',   NULL,                    'searching', 1800, 1530, 'XOF', '2026-12-07 10:01:00'),
           ('del_c81_self',  'ord_c81_self',  NULL,                    'searching', 1000,  850, 'XOF', '2026-12-07 10:02:00'),
           ('del_c81_taken', 'ord_c81_taken', 'usr_c81_other_courier', 'accepted',  1000,  850, 'XOF', '2026-12-07 10:03:00')`,
      )
      .run();

    // Passer le livreur en ligne au centre de Ouagadougou
    const onRes = await app.request(
      '/v1/courier/availability',
      {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${courierToken}` },
        body: JSON.stringify({ isOnline: true, latitude: 12.3714, longitude: -1.5197 }),
      },
      createEnv(),
    );
    expect(onRes.status).toBe(200);

    // 1. Rayon par défaut (8 km) -> Near puis Mid uniquement
    const res1 = await app.request(
      '/v1/courier/deliveries/nearby',
      { headers: { Authorization: `Bearer ${courierToken}` } },
      createEnv(),
    );
    expect(res1.status).toBe(200);
    const body1 = (await res1.json()) as {
      isOnline: boolean;
      radiusKm: number;
      deliveries: Array<{
        deliveryId: string;
        documentTitle: string;
        courierPayout: number;
        distanceToPickupKm: number;
        deliveryDistanceKm: number;
      }>;
    };
    expect(body1.isOnline).toBe(true);
    expect(body1.radiusKm).toBe(8);
    expect(body1.deliveries.map((d) => d.deliveryId)).toEqual(['del_c81_near', 'del_c81_mid']);
    expect(body1.deliveries[0]?.documentTitle).toBe('Droit Fiscal 2026');
    expect(body1.deliveries[0]?.courierPayout).toBe(1318);
    expect(body1.deliveries[0]!.distanceToPickupKm).toBeLessThan(
      body1.deliveries[1]!.distanceToPickupKm,
    );
    expect(body1.deliveries[0]!.deliveryDistanceKm).toBeGreaterThan(0);

    // 2. Filtre rayon plus petit (?radiusKm=2.5) -> Near uniquement
    const res2 = await app.request(
      '/v1/courier/deliveries/nearby?radiusKm=2.5',
      { headers: { Authorization: `Bearer ${courierToken}` } },
      createEnv(),
    );
    expect(res2.status).toBe(200);
    const body2 = (await res2.json()) as { radiusKm: number; deliveries: Array<{ deliveryId: string }> };
    expect(body2.radiusKm).toBe(2.5);
    expect(body2.deliveries.map((d) => d.deliveryId)).toEqual(['del_c81_near']);

    // 3. Plafond dynamique admin : l'admin abaisse searchRadiusKm à 2 km
    await updateSettingValue(createEnv(), {
      key: 'delivery.rules',
      adminId: 'usr_c81_admin',
      rawValue: {
        pricingMode: 'distance',
        flatFeeXof: 1000,
        baseFeeXof: 500,
        perKmXof: 150,
        searchRadiusKm: 2,
        acceptTimeoutSec: 60,
        gpsIntervalSec: 10,
        courierSharePercent: 85,
      },
    });

    const res3 = await app.request(
      '/v1/courier/deliveries/nearby?radiusKm=10',
      { headers: { Authorization: `Bearer ${courierToken}` } },
      createEnv(),
    );
    expect(res3.status).toBe(200);
    const body3 = (await res3.json()) as { radiusKm: number; deliveries: Array<{ deliveryId: string }> };
    // Le rayon demandé (10 km) est plafonné au réglage admin (2 km)
    expect(body3.radiusKm).toBe(2);
    expect(body3.deliveries.map((d) => d.deliveryId)).toEqual(['del_c81_near']);
  });
});
