import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { Miniflare } from 'miniflare';
import { resolve } from 'node:path';
import { createApp } from '../src/app';
import { hashPassword } from '../src/lib/crypto';
import {
  computeHaversineDistanceKm,
  estimateDeliveryFee,
  validateCoordinates,
} from '../src/lib/delivery-addresses';
import type { EnvBindings } from '../src/types/env';
import { applyAllMigrations, applySqlFile } from './helpers/d1';

describe('Adresses de livraison et choix de la position sur la carte (Étape 7.1)', () => {
  describe('Fonctions géospatiales pures et estimation des frais', () => {
    it('valide les coordonnées GPS, rejette (0,0) et calcule la distance Haversine', () => {
      expect(validateCoordinates(12.3714123, -1.5197123)).toEqual({
        latitude: 12.371412,
        longitude: -1.519712,
      });
      expect(() => validateCoordinates(95, -1.5)).toThrow();
      expect(() => validateCoordinates(12.3, 185)).toThrow();
      expect(() => validateCoordinates(0, 0)).toThrow();

      // Ouagadougou Centre -> Ouaga 2000 (~6.65 km)
      const distKm = computeHaversineDistanceKm(
        { latitude: 12.3714, longitude: -1.5197 },
        { latitude: 12.3137, longitude: -1.5034 },
      );
      expect(distKm).toBeGreaterThan(5.5);
      expect(distKm).toBeLessThan(8.0);
    });

    it('calcule correctement l’estimation des frais au forfait et à la distance', () => {
      const distanceRes = estimateDeliveryFee({
        distanceKm: 3.2,
        rules: {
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
      // ceil(3.2) = 4 km => 500 + 4 * 150 = 1100 XOF
      expect(distanceRes.feeAmount).toBe(1100);
      expect(distanceRes.withinSearchRadius).toBe(true);

      const flatRes = estimateDeliveryFee({
        distanceKm: 12,
        rules: {
          pricingMode: 'flat',
          flatFeeXof: 1250,
          baseFeeXof: 500,
          perKmXof: 150,
          searchRadiusKm: 8,
          acceptTimeoutSec: 60,
          gpsIntervalSec: 10,
          courierSharePercent: 85,
        },
      });
      expect(flatRes.feeAmount).toBe(1250);
      expect(flatRes.withinSearchRadius).toBe(false);
    });
  });

  describe('API /v1/delivery-addresses (D1, isolation stricte et résolution carte)', () => {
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
          body: JSON.stringify({ identifier: email, password: 'NrisaAddr#2026!' }),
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
        d1Databases: { DB: 'test-delivery-addresses-db' },
        kvNamespaces: ['SETTINGS_KV'],
      });
      db = await mf.getD1Database('DB');
      kv = (await mf.getKVNamespace('SETTINGS_KV')) as unknown as KVNamespace;

      await applyAllMigrations(db, resolve(process.cwd(), 'migrations'));
      await applySqlFile(db, resolve(process.cwd(), 'seeds/0001_dev_seed.sql'));

      const pwHash = await hashPassword('NrisaAddr#2026!');
      await db
        .prepare(
          `INSERT INTO users (id, full_name, phone, email, password_hash, roles_json, country_code, phone_verified_at, terms_accepted_at, terms_version, status)
           VALUES
             ('usr_addr_1', 'Awa Client', '+22679001001', 'awa.addr@nrisa.bf', ?, '["client"]', 'BF', datetime('now'), datetime('now'), '2026.1', 'active'),
             ('usr_addr_2', 'Issa Autre', '+22679001002', 'issa.addr@nrisa.bf', ?, '["client"]', 'BF', datetime('now'), datetime('now'), '2026.1', 'active')`,
        )
        .bind(pwHash, pwHash)
        .run();

      app = createApp();
    });

    afterAll(async () => {
      await mf.dispose();
    });

    beforeEach(async () => {
      await db.exec('DELETE FROM delivery_addresses;');
    });

    it('gère le cycle complet des adresses (création, défaut, modification, résolution carte, suppression, isolation)', async () => {
      // Visiteur non authentifié -> 401
      expect((await app.request('/v1/delivery-addresses', { method: 'GET' }, createEnv())).status).toBe(
        401,
      );

      const awaToken = await loginUser('awa.addr@nrisa.bf', '10.71.0.1');
      const issaToken = await loginUser('issa.addr@nrisa.bf', '10.71.0.2');

      // 1. Liste initiale avec configuration carte BF (Ouagadougou + zones)
      const initialRes = await app.request(
        '/v1/delivery-addresses',
        { method: 'GET', headers: { Authorization: `Bearer ${awaToken}` } },
        createEnv(),
      );
      expect(initialRes.status).toBe(200);
      const initialData = (await initialRes.json()) as {
        addresses: unknown[];
        mapConfig: {
          defaultCountryCode: string;
          defaultCity: string;
          presetZones: Array<{ name: string }>;
        };
      };
      expect(initialData.addresses).toHaveLength(0);
      expect(initialData.mapConfig.defaultCountryCode).toBe('BF');
      expect(initialData.mapConfig.defaultCity).toBe('Ouagadougou');
      expect(initialData.mapConfig.presetZones.length).toBeGreaterThanOrEqual(4);

      // 2. Résolution d'un repère sur la carte (Ouaga 2000)
      const pinRes = await app.request(
        '/v1/delivery-addresses/resolve-pin',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${awaToken}` },
          body: JSON.stringify({ latitude: 12.314, longitude: -1.503, countryCode: 'BF' }),
        },
        createEnv(),
      );
      expect(pinRes.status).toBe(200);
      const { resolved } = (await pinRes.json()) as {
        resolved: {
          suggestedCity: string;
          nearestZone: { name: string } | null;
          estimatedDelivery: { feeAmount: number };
        };
      };
      expect(resolved.suggestedCity).toBe('Ouagadougou');
      expect(resolved.nearestZone?.name).toContain('Ouaga 2000');
      expect(resolved.estimatedDelivery.feeAmount).toBeGreaterThan(0);

      // Rejet des coordonnées nulles (0, 0) et pays non ouvert
      const badCoordsRes = await app.request(
        '/v1/delivery-addresses',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${awaToken}` },
          body: JSON.stringify({
            label: 'Maison',
            recipientName: 'Awa Client',
            recipientPhone: '+22679001001',
            addressLine: 'Secteur 15, Rue 12',
            city: 'Ouagadougou',
            countryCode: 'BF',
            latitude: 0,
            longitude: 0,
          }),
        },
        createEnv(),
      );
      expect(badCoordsRes.status).toBe(400);

      const badCountryRes = await app.request(
        '/v1/delivery-addresses',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${awaToken}` },
          body: JSON.stringify({
            label: 'Maison',
            recipientName: 'Awa Client',
            recipientPhone: '+22679001001',
            addressLine: 'Rue Test 12',
            city: 'Paris',
            countryCode: 'FR',
            latitude: 48.8566,
            longitude: 2.3522,
          }),
        },
        createEnv(),
      );
      expect(badCountryRes.status).toBe(400);

      // 3. Création 1re adresse -> automatiquement définie par défaut
      const create1Res = await app.request(
        '/v1/delivery-addresses',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${awaToken}` },
          body: JSON.stringify({
            label: 'Maison',
            recipientName: 'Awa Client',
            recipientPhone: '+22679001001',
            addressLine: 'Ouaga 2000, Secteur 52',
            landmark: 'Face pharmacie du Soleil',
            city: 'Ouagadougou',
            countryCode: 'BF',
            latitude: 12.3137,
            longitude: -1.5034,
            instructions: 'Appeler au portail bleu',
          }),
        },
        createEnv(),
      );
      expect(create1Res.status).toBe(201);
      const addr1 = ((await create1Res.json()) as { address: { id: string; isDefault: boolean } })
        .address;
      expect(addr1.isDefault).toBe(true);

      // 4. Création 2e adresse + bascule par défaut
      const create2Res = await app.request(
        '/v1/delivery-addresses',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${awaToken}` },
          body: JSON.stringify({
            label: 'Bureau',
            recipientName: 'Awa Client',
            recipientPhone: '+22679001001',
            addressLine: 'Avenue Kwame Nkrumah, Immeuble K',
            city: 'Ouagadougou',
            countryCode: 'BF',
            latitude: 12.3714,
            longitude: -1.5197,
            isDefault: false,
          }),
        },
        createEnv(),
      );
      expect(create2Res.status).toBe(201);
      const addr2 = ((await create2Res.json()) as { address: { id: string; isDefault: boolean } })
        .address;
      expect(addr2.isDefault).toBe(false);

      // 5. Isolation stricte : Issa ne peut ni modifier, ni passer par défaut, ni supprimer l'adresse d'Awa
      expect(
        (
          await app.request(
            `/v1/delivery-addresses/${addr1.id}/default`,
            { method: 'PATCH', headers: { Authorization: `Bearer ${issaToken}` } },
            createEnv(),
          )
        ).status,
      ).toBe(404);
      expect(
        (
          await app.request(
            `/v1/delivery-addresses/${addr1.id}`,
            { method: 'DELETE', headers: { Authorization: `Bearer ${issaToken}` } },
            createEnv(),
          )
        ).status,
      ).toBe(404);

      // 6. Mise à jour de l'adresse 2 et définition par défaut
      const updateRes = await app.request(
        `/v1/delivery-addresses/${addr2.id}`,
        {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${awaToken}` },
          body: JSON.stringify({
            label: 'Bureau Principal',
            recipientName: 'Awa Client',
            recipientPhone: '+22679001001',
            addressLine: 'Avenue Kwame Nkrumah, 3e étage',
            city: 'Ouagadougou',
            countryCode: 'BF',
            latitude: 12.3719,
            longitude: -1.5191,
            isDefault: true,
          }),
        },
        createEnv(),
      );
      expect(updateRes.status).toBe(200);
      expect(((await updateRes.json()) as { address: { isDefault: boolean } }).address.isDefault).toBe(
        true,
      );

      // 7. Suppression de l'adresse par défaut -> promotion automatique de l'adresse restante
      const deleteRes = await app.request(
        `/v1/delivery-addresses/${addr2.id}`,
        { method: 'DELETE', headers: { Authorization: `Bearer ${awaToken}` } },
        createEnv(),
      );
      expect(deleteRes.status).toBe(200);
      expect(
        ((await deleteRes.json()) as { promotedDefaultId: string | null }).promotedDefaultId,
      ).toBe(addr1.id);
    });
  });
});
