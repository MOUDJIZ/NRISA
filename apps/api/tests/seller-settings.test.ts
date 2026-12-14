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

describe('Paramètres Vendeur — Paiement & Préférences de Vente (Étape 10.2)', () => {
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
          'CF-Connecting-IP': '198.51.100.20',
        },
        body: JSON.stringify({ identifier, password, deviceLabel: 'Seller Test Device' }),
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
      d1Databases: { DB: 'test-seller-settings-102-db' },
      kvNamespaces: ['SETTINGS_KV'],
      r2Buckets: ['DOCS_BUCKET'],
    });
    db = (await mf.getD1Database('DB')) as unknown as D1Database;
    kv = (await mf.getKVNamespace('SETTINGS_KV')) as unknown as KVNamespace;
    r2 = (await mf.getR2Bucket('DOCS_BUCKET')) as unknown as R2Bucket;
    await applyAllMigrations(db, resolve(__dirname, '../migrations'));

    // Utilisateurs & solde vendeur créés une fois (ledger_entries est append-only)
    const pwHash = await hashPassword('NrisaSeller102#2026!');
    await db
      .prepare(
        `INSERT INTO users (id, phone, email, password_hash, full_name, roles_json, country_code, preferred_locale, status, phone_verified_at, terms_accepted_at, terms_version)
         VALUES
           ('usr_102_seller', '+22670102001', 'seller102@nrisa.bf', ?, 'Librairie Faso', '["client","seller"]', 'BF', 'fr', 'active', datetime('now'), datetime('now'), '2026.1'),
           ('usr_102_client', '+22670102002', 'client102@nrisa.bf', ?, 'Issa Lecteur', '["client"]', 'BF', 'fr', 'active', datetime('now'), datetime('now'), '2026.1')`,
      )
      .bind(pwHash, pwHash)
      .run();

    await db
      .prepare(
        `INSERT INTO wallets (id, user_id, currency, status) VALUES ('wal_102_seller', 'usr_102_seller', 'XOF', 'active')`,
      )
      .run();
    await db
      .prepare(
        `INSERT INTO ledger_entries (id, wallet_id, entry_type, direction, amount, currency, reference_type, reference_id, idempotency_key)
         VALUES ('led_102_seller_1', 'wal_102_seller', 'earning', 'credit', 25000, 'XOF', 'order', 'ord_seed_102', 'idem_102_seed_1')`,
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
      DELETE FROM seller_settings;
      DELETE FROM withdrawal_requests;
      DELETE FROM orders;
      DELETE FROM documents;
      DELETE FROM delivery_addresses;
      DELETE FROM refresh_tokens;
      DELETE FROM security_logs;
      DELETE FROM rate_limit_buckets;
    `);
  });

  it('restreint /v1/seller/settings aux utilisateurs authentifiés avec rôle seller', async () => {
    const unauth = await app.request('/v1/seller/settings', { method: 'GET' }, createEnv());
    expect(unauth.status).toBe(401);

    const clientToken = await loginUser('+22670102002', 'NrisaSeller102#2026!');
    const forbidden = await app.request(
      '/v1/seller/settings',
      {
        method: 'GET',
        headers: { Authorization: `Bearer ${clientToken}` },
      },
      createEnv(),
    );
    expect(forbidden.status).toBe(403);
  });

  it('retourne les valeurs par défaut, les contraintes plateforme et le compteur de stock faible', async () => {
    await db
      .prepare(
        `INSERT INTO documents (id, seller_id, title, short_summary, full_description, category, doc_type, price_amount, stock_quantity, validation_status)
         VALUES
           ('doc_102_low', 'usr_102_seller', 'Manuel Math', 'Résumé', 'Desc', 'education', 'physical', 3500, 2, 'approved'),
           ('doc_102_ok', 'usr_102_seller', 'Manuel Physique', 'Résumé', 'Desc', 'education', 'physical', 4000, 15, 'approved')`,
      )
      .run();

    const sellerToken = await loginUser('+22670102001', 'NrisaSeller102#2026!');
    const res = await app.request(
      '/v1/seller/settings',
      {
        method: 'GET',
        headers: { Authorization: `Bearer ${sellerToken}` },
      },
      createEnv(),
    );
    expect(res.status).toBe(200);
    const data = (await res.json()) as {
      payout: { method: string; phone: string | null; accountName: string | null; autoWithdrawEnabled: boolean };
      salesPreferences: {
        shopDisplayName: string | null;
        acceptPhysicalOrders: boolean;
        vacationMode: boolean;
        preparationLeadHours: number;
        lowStockAlertThreshold: number;
      };
      lowStockDocumentCount: number;
      platformConstraints: { minWithdrawalAmount: number; currency: string };
    };

    expect(data.payout.method).toBe('mobile_money');
    expect(data.payout.phone).toBe('+22670102001');
    expect(data.payout.accountName).toBe('Librairie Faso');
    expect(data.payout.autoWithdrawEnabled).toBe(false);
    expect(data.salesPreferences.acceptPhysicalOrders).toBe(true);
    expect(data.salesPreferences.vacationMode).toBe(false);
    expect(data.salesPreferences.preparationLeadHours).toBe(2);
    expect(data.salesPreferences.lowStockAlertThreshold).toBe(3);
    expect(data.lowStockDocumentCount).toBe(1);
    expect(data.platformConstraints.minWithdrawalAmount).toBeGreaterThan(0);
    expect(data.platformConstraints.currency).toBe('XOF');
  });

  it('valide, persiste les informations de paiement et préférences de vente et journalise l’audit', async () => {
    await db
      .prepare(
        `INSERT INTO documents (id, seller_id, title, short_summary, full_description, category, doc_type, price_amount, stock_quantity, validation_status)
         VALUES ('doc_102_s', 'usr_102_seller', 'Guide Droit', 'Résumé', 'Desc', 'droit', 'physical', 5000, 6, 'approved')`,
      )
      .run();

    const sellerToken = await loginUser('+22670102001', 'NrisaSeller102#2026!');

    // Virement bancaire sans IBAN -> 400
    const badBank = await app.request(
      '/v1/seller/settings',
      {
        method: 'PATCH',
        headers: { Authorization: `Bearer ${sellerToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ payout: { method: 'bank_transfer', operatorName: 'Coris Bank' } }),
      },
      createEnv(),
    );
    expect(badBank.status).toBe(400);

    // Retrait auto avec seuil trop bas -> 400
    const badThreshold = await app.request(
      '/v1/seller/settings',
      {
        method: 'PATCH',
        headers: { Authorization: `Bearer ${sellerToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          payout: { method: 'mobile_money', autoWithdrawEnabled: true, autoWithdrawThreshold: 100 },
        }),
      },
      createEnv(),
    );
    expect(badThreshold.status).toBe(400);

    // Mise à jour valide complète
    const okRes = await app.request(
      '/v1/seller/settings',
      {
        method: 'PATCH',
        headers: { Authorization: `Bearer ${sellerToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          payout: {
            method: 'mobile_money',
            operatorName: 'Orange Money',
            phone: '+22670554433',
            accountName: 'Librairie Faso SARL',
            autoWithdrawEnabled: true,
            autoWithdrawThreshold: 10000,
          },
          salesPreferences: {
            shopDisplayName: 'Librairie Faso Officielle',
            pickupAddress: 'Avenue Kwame Nkrumah, Porte 12',
            pickupCity: 'Ouagadougou',
            pickupInstructions: 'Sonner à l’accueil 8h-18h',
            preparationLeadHours: 4,
            lowStockAlertThreshold: 10,
            notifyNewOrderSms: false,
            notifyLowStockPush: true,
          },
        }),
      },
      createEnv(),
    );
    expect(okRes.status).toBe(200);
    const updated = (await okRes.json()) as {
      payout: { operatorName: string; phone: string; autoWithdrawEnabled: boolean; autoWithdrawThreshold: number };
      salesPreferences: { shopDisplayName: string; pickupCity: string; preparationLeadHours: number; lowStockAlertThreshold: number; notifyNewOrderSms: boolean };
      lowStockDocumentCount: number;
    };

    expect(updated.payout.operatorName).toBe('Orange Money');
    expect(updated.payout.phone).toBe('+22670554433');
    expect(updated.payout.autoWithdrawEnabled).toBe(true);
    expect(updated.payout.autoWithdrawThreshold).toBe(10000);
    expect(updated.salesPreferences.shopDisplayName).toBe('Librairie Faso Officielle');
    expect(updated.salesPreferences.pickupCity).toBe('Ouagadougou');
    expect(updated.salesPreferences.preparationLeadHours).toBe(4);
    expect(updated.salesPreferences.lowStockAlertThreshold).toBe(10);
    expect(updated.salesPreferences.notifyNewOrderSms).toBe(false);
    // stock = 6 <= 10 -> maintenant 1 document sous le seuil
    expect(updated.lowStockDocumentCount).toBe(1);

    // Audit security_logs
    const audit = await db
      .prepare("SELECT event_type FROM security_logs WHERE user_id = 'usr_102_seller' AND event_type = 'seller_settings_updated'")
      .first<{ event_type: string }>();
    expect(audit?.event_type).toBe('seller_settings_updated');
  });

  it('applique réellement le mode vacances et la pause physique sur les devis/commandes physiques', async () => {
    await db
      .prepare(
        `INSERT INTO documents (id, seller_id, title, short_summary, full_description, category, doc_type, price_amount, stock_quantity, validation_status)
         VALUES ('doc_102_order', 'usr_102_seller', 'Manuel Histoire', 'Résumé', 'Desc', 'histoire', 'physical', 4000, 8, 'approved')`,
      )
      .run();
    await db
      .prepare(
        `INSERT INTO delivery_addresses (id, user_id, label, recipient_name, recipient_phone, address_line, city, country_code, latitude, longitude, is_default)
         VALUES ('addr_102_c', 'usr_102_client', 'Bureau', 'Issa', '+22670102002', 'Zone du Bois', 'Ouagadougou', 'BF', 12.371, -1.519, 1)`,
      )
      .run();

    const sellerToken = await loginUser('+22670102001', 'NrisaSeller102#2026!');
    const clientToken = await loginUser('+22670102002', 'NrisaSeller102#2026!');

    // 1. Activer le mode vacances avec message personnalisé
    const vacRes = await app.request(
      '/v1/seller/settings',
      {
        method: 'PATCH',
        headers: { Authorization: `Bearer ${sellerToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          salesPreferences: {
            vacationMode: true,
            vacationMessage: 'Fermeture annuelle jusqu’au 15 décembre.',
          },
        }),
      },
      createEnv(),
    );
    expect(vacRes.status).toBe(200);

    const quoteWhileVacation = await app.request(
      '/v1/orders/quote',
      {
        method: 'POST',
        headers: { Authorization: `Bearer ${clientToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          documentId: 'doc_102_order',
          quantity: 1,
          deliveryAddressId: 'addr_102_c',
        }),
      },
      createEnv(),
    );
    expect(quoteWhileVacation.status).toBe(409);
    const vacErr = (await quoteWhileVacation.json()) as { error: { code: string; message: string } };
    expect(vacErr.error.code).toBe('SELLER_ON_VACATION');
    expect(vacErr.error.message).toContain('Fermeture annuelle');

    // 2. Désactiver vacances mais désactiver acceptPhysicalOrders -> 409 SELLER_PHYSICAL_PAUSED
    await app.request(
      '/v1/seller/settings',
      {
        method: 'PATCH',
        headers: { Authorization: `Bearer ${sellerToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          salesPreferences: { vacationMode: false, acceptPhysicalOrders: false },
        }),
      },
      createEnv(),
    );
    const quoteWhilePaused = await app.request(
      '/v1/orders/quote',
      {
        method: 'POST',
        headers: { Authorization: `Bearer ${clientToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          documentId: 'doc_102_order',
          quantity: 1,
          deliveryAddressId: 'addr_102_c',
        }),
      },
      createEnv(),
    );
    expect(quoteWhilePaused.status).toBe(409);
    expect(((await quoteWhilePaused.json()) as { error: { code: string } }).error.code).toBe(
      'SELLER_PHYSICAL_PAUSED',
    );

    // 3. Réactiver -> le devis repasse à 200 !
    await app.request(
      '/v1/seller/settings',
      {
        method: 'PATCH',
        headers: { Authorization: `Bearer ${sellerToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          salesPreferences: { acceptPhysicalOrders: true },
        }),
      },
      createEnv(),
    );
    const quoteOk = await app.request(
      '/v1/orders/quote',
      {
        method: 'POST',
        headers: { Authorization: `Bearer ${clientToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          documentId: 'doc_102_order',
          quantity: 1,
          deliveryAddressId: 'addr_102_c',
        }),
      },
      createEnv(),
    );
    expect(quoteOk.status).toBe(200);
  });

  it('utilise automatiquement les coordonnées Mobile Money enregistrées lors d’une demande de retrait vendeur', async () => {
    const sellerToken = await loginUser('+22670102001', 'NrisaSeller102#2026!');

    // Configurer le PIN portefeuille du vendeur
    const pinRes = await app.request(
      '/v1/wallet/pin',
      {
        method: 'POST',
        headers: { Authorization: `Bearer ${sellerToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          currentPassword: 'NrisaSeller102#2026!',
          pin: '2584',
          confirmPin: '2584',
        }),
      },
      createEnv(),
    );
    expect(pinRes.status).toBe(201);

    // Enregistrer les coordonnées de paiement vendeur
    const saveRes = await app.request(
      '/v1/seller/settings',
      {
        method: 'PATCH',
        headers: { Authorization: `Bearer ${sellerToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          payout: {
            method: 'mobile_money',
            operatorName: 'Moov Money',
            phone: '+22670998877',
          },
        }),
      },
      createEnv(),
    );
    expect(saveRes.status).toBe(200);

    // Demander un retrait SANS fournir destinationPhone ni operatorName -> hérite des paramètres vendeur
    const withdrawRes = await app.request(
      '/v1/wallet/withdrawals',
      {
        method: 'POST',
        headers: { Authorization: `Bearer ${sellerToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ amount: 5000, pin: '2584' }),
      },
      createEnv(),
    );
    expect(withdrawRes.status).toBe(201);
    const wd = (await withdrawRes.json()) as {
      withdrawal: { destinationPhone: string; operatorName: string | null; amount: number };
    };
    expect(wd.withdrawal.destinationPhone).toBe('+22670998877');
    expect(wd.withdrawal.operatorName).toBe('Moov Money');
    expect(wd.withdrawal.amount).toBe(5000);
  });
});
