import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { Miniflare } from 'miniflare';
import { resolve } from 'node:path';
import { createApp } from '../src/app';
import { hashPassword } from '../src/lib/crypto';
import type { SmsMessage, SmsProvider } from '../src/lib/sms';
import type { EnvBindings } from '../src/types/env';
import { applyAllMigrations } from './helpers/d1';

class CaptureSmsProvider implements SmsProvider {
  public sent: SmsMessage[] = [];
  async send(message: SmsMessage): Promise<void> {
    this.sent.push(message);
  }
}

describe('Paramètres Livreur — Disponibilité, Zone & Paiement (Étape 10.3)', () => {
  let mf: Miniflare;
  let db: D1Database;
  let kv: KVNamespace;
  let r2: R2Bucket;
  let sms: CaptureSmsProvider;
  let app: ReturnType<typeof createApp>;

  const jwtSecret = 'test-nrisa-jwt-access-secret-minimum-32-chars';

  function createEnv(): EnvBindings {
    return {
      DB: db,
      DOCS_BUCKET: r2,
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

  async function loginUser(identifier: string, password: string): Promise<string> {
    const res = await app.request(
      '/v1/auth/login',
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'CF-Connecting-IP': '198.51.100.30',
        },
        body: JSON.stringify({ identifier, password, deviceLabel: 'Courier Test Phone' }),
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
      d1Databases: { DB: 'test-courier-settings-103-db' },
      kvNamespaces: ['SETTINGS_KV'],
      r2Buckets: ['DOCS_BUCKET'],
    });
    db = (await mf.getD1Database('DB')) as unknown as D1Database;
    kv = (await mf.getKVNamespace('SETTINGS_KV')) as unknown as KVNamespace;
    r2 = (await mf.getR2Bucket('DOCS_BUCKET')) as unknown as R2Bucket;
    await applyAllMigrations(db, resolve(__dirname, '../migrations'));

    const pwHash = await hashPassword('NrisaCourier103#2026!');
    await db
      .prepare(
        `INSERT INTO users (id, phone, email, password_hash, full_name, roles_json, country_code, preferred_locale, status, phone_verified_at, terms_accepted_at, terms_version)
         VALUES
           ('usr_103_courier', '+22670103001', 'courier103@nrisa.bf', ?, 'Boukary Livreur', '["client","courier"]', 'BF', 'fr', 'active', datetime('now'), datetime('now'), '2026.1'),
           ('usr_103_client', '+22670103002', 'client103@nrisa.bf', ?, 'Salimata Client', '["client"]', 'BF', 'fr', 'active', datetime('now'), datetime('now'), '2026.1'),
           ('usr_103_seller', '+22670103003', 'seller103@nrisa.bf', ?, 'Librairie Centre', '["client","seller"]', 'BF', 'fr', 'active', datetime('now'), datetime('now'), '2026.1')`,
      )
      .bind(pwHash, pwHash, pwHash)
      .run();

    // Solde portefeuille livreur (ledger_entries est append-only)
    await db
      .prepare(
        `INSERT INTO wallets (id, user_id, currency, status) VALUES ('wal_103_courier', 'usr_103_courier', 'XOF', 'active')`,
      )
      .run();
    await db
      .prepare(
        `INSERT INTO ledger_entries (id, wallet_id, entry_type, direction, amount, currency, reference_type, reference_id, idempotency_key)
         VALUES ('led_103_courier_1', 'wal_103_courier', 'earning', 'credit', 18000, 'XOF', 'delivery', 'del_seed_103', 'idem_103_seed_1')`,
      )
      .run();
  });

  afterAll(async () => {
    await mf.dispose();
  });

  beforeEach(async () => {
    sms = new CaptureSmsProvider();
    app = createApp({ smsProvider: sms });

    await db.exec(`
      DELETE FROM courier_settings;
      DELETE FROM courier_profiles;
      DELETE FROM withdrawal_requests;
      DELETE FROM deliveries;
      DELETE FROM orders;
      DELETE FROM documents;
      DELETE FROM refresh_tokens;
      DELETE FROM security_logs;
      DELETE FROM rate_limit_buckets;
    `);
  });

  it('restreint /v1/courier/settings aux utilisateurs authentifiés avec rôle courier', async () => {
    const unauth = await app.request('/v1/courier/settings', { method: 'GET' }, createEnv());
    expect(unauth.status).toBe(401);

    const clientToken = await loginUser('+22670103002', 'NrisaCourier103#2026!');
    const forbidden = await app.request(
      '/v1/courier/settings',
      {
        method: 'GET',
        headers: { Authorization: `Bearer ${clientToken}` },
      },
      createEnv(),
    );
    expect(forbidden.status).toBe(403);
  });

  it('retourne les valeurs par défaut et les contraintes plateforme livreur', async () => {
    const token = await loginUser('+22670103001', 'NrisaCourier103#2026!');

    const res = await app.request(
      '/v1/courier/settings',
      {
        method: 'GET',
        headers: { Authorization: `Bearer ${token}` },
      },
      createEnv(),
    );
    expect(res.status).toBe(200);
    const data = (await res.json()) as {
      availability: { isOnline: boolean; availableDays: string[]; shiftStartTime: string; shiftEndTime: string };
      zone: { vehicleType: string; maxRadiusKm: number; effectiveRadiusKm: number };
      payout: { method: string; phone: string | null; accountName: string | null };
      platformConstraints: { adminSearchRadiusKm: number; minWithdrawalAmount: number; courierSharePercent: number };
    };

    expect(data.availability.isOnline).toBe(false);
    expect(data.availability.shiftStartTime).toBe('08:00');
    expect(data.availability.shiftEndTime).toBe('20:00');
    expect(data.zone.vehicleType).toBe('moto');
    expect(data.payout.method).toBe('mobile_money');
    expect(data.payout.phone).toBe('+22670103001');
    expect(data.platformConstraints.adminSearchRadiusKm).toBeGreaterThan(0);
    expect(data.platformConstraints.minWithdrawalAmount).toBeGreaterThan(0);
    expect(data.platformConstraints.courierSharePercent).toBeGreaterThan(0);
  });

  it('valide les champs et persiste disponibilité, zone et paiement avec audit', async () => {
    const token = await loginUser('+22670103001', 'NrisaCourier103#2026!');

    // Horaires invalides -> 400
    const badTime = await app.request(
      '/v1/courier/settings',
      {
        method: 'PATCH',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ availability: { shiftStartTime: '26:00' } }),
      },
      createEnv(),
    );
    expect(badTime.status).toBe(400);

    // Virement bancaire sans IBAN -> 400
    const badBank = await app.request(
      '/v1/courier/settings',
      {
        method: 'PATCH',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ payout: { method: 'bank_transfer' } }),
      },
      createEnv(),
    );
    expect(badBank.status).toBe(400);

    // Sauvegarde valide complète
    const okRes = await app.request(
      '/v1/courier/settings',
      {
        method: 'PATCH',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          availability: {
            isOnline: true,
            availableDays: ['mon', 'wed', 'fri', 'sat'],
            shiftStartTime: '07:30',
            shiftEndTime: '19:30',
            notifyNewOfferPush: true,
            notifyNewOfferSms: true,
          },
          zone: {
            vehicleType: 'velo',
            maxRadiusKm: 6,
            preferredCity: 'Ouagadougou',
            preferredZones: ['Ouaga 2000', 'Zone du Bois'],
            baseLat: 12.3714,
            baseLng: -1.5197,
          },
          payout: {
            method: 'mobile_money',
            operatorName: 'Wave',
            phone: '+22670776655',
            accountName: 'Boukary Traoré',
            autoWithdrawEnabled: true,
            autoWithdrawThreshold: 10000,
          },
        }),
      },
      createEnv(),
    );
    expect(okRes.status).toBe(200);
    const updated = (await okRes.json()) as {
      availability: { isOnline: boolean; availableDays: string[]; shiftStartTime: string; notifyNewOfferSms: boolean };
      zone: { vehicleType: string; maxRadiusKm: number; effectiveRadiusKm: number; preferredCity: string; preferredZones: string[] };
      payout: { operatorName: string; phone: string; autoWithdrawEnabled: boolean; autoWithdrawThreshold: number };
    };

    expect(updated.availability.isOnline).toBe(true);
    expect(updated.availability.availableDays).toEqual(['mon', 'wed', 'fri', 'sat']);
    expect(updated.availability.shiftStartTime).toBe('07:30');
    expect(updated.availability.notifyNewOfferSms).toBe(true);
    expect(updated.zone.vehicleType).toBe('velo');
    expect(updated.zone.maxRadiusKm).toBe(6);
    expect(updated.zone.preferredCity).toBe('Ouagadougou');
    expect(updated.zone.preferredZones).toEqual(['Ouaga 2000', 'Zone du Bois']);
    expect(updated.payout.operatorName).toBe('Wave');
    expect(updated.payout.phone).toBe('+22670776655');
    expect(updated.payout.autoWithdrawEnabled).toBe(true);
    expect(updated.payout.autoWithdrawThreshold).toBe(10000);

    const audit = await db
      .prepare("SELECT event_type FROM security_logs WHERE user_id = 'usr_103_courier' AND event_type = 'courier_settings_updated'")
      .first<{ event_type: string }>();
    expect(audit?.event_type).toBe('courier_settings_updated');
  });

  it('synchronise immédiatement courier_profiles, /v1/courier/status et le filtrage /v1/courier/deliveries/nearby', async () => {
    const token = await loginUser('+22670103001', 'NrisaCourier103#2026!');

    // Créer un document + commande + livraison en attente (pickup par défaut au centre Ouaga ~ 12.3714, -1.5197)
    await db
      .prepare(
        `INSERT INTO documents (id, seller_id, title, short_summary, full_description, category, doc_type, price_amount, stock_quantity, validation_status)
         VALUES ('doc_103', 'usr_103_seller', 'Manuel Bio', 'Résumé', 'Desc', 'sciences', 'physical', 3500, 10, 'approved')`,
      )
      .run();
    await db
      .prepare(
        `INSERT INTO orders (id, buyer_id, seller_id, document_id, quantity, unit_price, delivery_fee, commission_amount, total_amount, delivery_address, delivery_lat, delivery_lng, handoff_code_hash, status)
         VALUES ('ord_103', 'usr_103_client', 'usr_103_seller', 'doc_103', 1, 3500, 1000, 350, 4500, 'Ouaga 2000', 12.35, -1.51, 'hash_103', 'awaiting_courier')`,
      )
      .run();
    await db
      .prepare(
        `INSERT INTO deliveries (id, order_id, status, delivery_fee, courier_payout, currency)
         VALUES ('del_103', 'ord_103', 'searching', 1000, 800, 'XOF')`,
      )
      .run();

    // Positionner le livreur à ~5.5 km au nord (12.4214, -1.5197) avec rayon max = 3 km -> course NON visible
    const tightRes = await app.request(
      '/v1/courier/settings',
      {
        method: 'PATCH',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          availability: { isOnline: true },
          zone: {
            vehicleType: 'moto',
            maxRadiusKm: 3,
            baseLat: 12.4214,
            baseLng: -1.5197,
          },
        }),
      },
      createEnv(),
    );
    expect(tightRes.status).toBe(200);

    // Vérifier /v1/courier/status
    const statusRes = await app.request(
      '/v1/courier/status',
      {
        method: 'GET',
        headers: { Authorization: `Bearer ${token}` },
      },
      createEnv(),
    );
    expect(statusRes.status).toBe(200);
    const statusBody = (await statusRes.json()) as {
      courier: { isOnline: boolean; effectiveRadiusKm: number; vehicleType: string };
    };
    expect(statusBody.courier.isOnline).toBe(true);
    expect(statusBody.courier.effectiveRadiusKm).toBe(3);

    // Vérifier /v1/courier/deliveries/nearby avec rayon 3 km -> 0 offre (course à ~5.5 km)
    const nearbyTight = await app.request(
      '/v1/courier/deliveries/nearby',
      {
        method: 'GET',
        headers: { Authorization: `Bearer ${token}` },
      },
      createEnv(),
    );
    expect(nearbyTight.status).toBe(200);
    const tightData = (await nearbyTight.json()) as { deliveries: unknown[] };
    expect(tightData.deliveries).toHaveLength(0);

    // Augmenter le rayon à 10 km -> la course apparaît immédiatement !
    await app.request(
      '/v1/courier/settings',
      {
        method: 'PATCH',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ zone: { maxRadiusKm: 10 } }),
      },
      createEnv(),
    );

    const nearbyWide = await app.request(
      '/v1/courier/deliveries/nearby',
      {
        method: 'GET',
        headers: { Authorization: `Bearer ${token}` },
      },
      createEnv(),
    );
    expect(nearbyWide.status).toBe(200);
    const wideData = (await nearbyWide.json()) as { deliveries: Array<{ deliveryId: string }> };
    expect(wideData.deliveries.some((d) => d.deliveryId === 'del_103')).toBe(true);
  });

  it('réutilise automatiquement les coordonnées Mobile Money livreur lors d’une demande de retrait', async () => {
    const token = await loginUser('+22670103001', 'NrisaCourier103#2026!');

    // Configurer le PIN portefeuille
    const pinRes = await app.request(
      '/v1/wallet/pin',
      {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          currentPassword: 'NrisaCourier103#2026!',
          pin: '3694',
          confirmPin: '3694',
        }),
      },
      createEnv(),
    );
    expect(pinRes.status).toBe(201);

    // Sauvegarder les infos de paiement livreur
    const saveRes = await app.request(
      '/v1/courier/settings',
      {
        method: 'PATCH',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          payout: {
            method: 'mobile_money',
            operatorName: 'Orange Money',
            phone: '+22670887766',
          },
        }),
      },
      createEnv(),
    );
    expect(saveRes.status).toBe(200);

    // Retrait sans destinationPhone ni operatorName -> hérite des paramètres livreur
    const wdRes = await app.request(
      '/v1/wallet/withdrawals',
      {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ amount: 5000, pin: '3694' }),
      },
      createEnv(),
    );
    expect(wdRes.status).toBe(201);
    const wd = (await wdRes.json()) as {
      withdrawal: { destinationPhone: string; operatorName: string | null; amount: number };
    };
    expect(wd.withdrawal.destinationPhone).toBe('+22670887766');
    expect(wd.withdrawal.operatorName).toBe('Orange Money');
    expect(wd.withdrawal.amount).toBe(5000);
  });
});
