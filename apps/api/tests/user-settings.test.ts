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

describe('Paramètres Utilisateur & Suppression du Compte (Étape 10.1)', () => {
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
          'CF-Connecting-IP': '198.51.100.10',
        },
        body: JSON.stringify({ identifier, password, deviceLabel: 'iPhone 15 Test' }),
      },
      createEnv(),
    );
    expect(res.status).toBe(200);
    const data = (await res.json()) as { accessToken: string };
    return data.accessToken;
  }

  beforeAll(async () => {
    mf = new Miniflare({
      modules: true,
      script: 'export default { fetch() { return new Response("ok"); } }',
      d1Databases: { DB: 'test-user-settings-101-db' },
      kvNamespaces: ['SETTINGS_KV'],
      r2Buckets: ['DOCS_BUCKET'],
    });
    db = (await mf.getD1Database('DB')) as unknown as D1Database;
    kv = (await mf.getKVNamespace('SETTINGS_KV')) as unknown as KVNamespace;
    r2 = (await mf.getR2Bucket('DOCS_BUCKET')) as unknown as R2Bucket;
    await applyAllMigrations(db, resolve(__dirname, '../migrations'));

    // Ajouter le pays avec locales fr + en pour tester le changement de langue
    const countriesJson = JSON.stringify([
      { code: 'BF', name: 'Burkina Faso', currency: 'XOF', locales: ['fr', 'en'], active: true },
    ]);
    await db
      .prepare(
        `INSERT INTO settings (setting_key, domain, value_json, default_value_json, effective_at, updated_at)
         VALUES ('countries.enabled', 'pays_devises', ?, ?, datetime('now'), datetime('now'))
         ON CONFLICT(setting_key) DO UPDATE SET value_json = excluded.value_json, updated_at = datetime('now')`,
      )
      .bind(countriesJson, countriesJson)
      .run();

    // Créer un utilisateur avec solde positif une seule fois (ledger_entries est append-only)
    const pwHash = await hashPassword('NrisaUser101#2026!');
    await db
      .prepare(
        `INSERT INTO users (id, phone, email, password_hash, full_name, roles_json, country_code, preferred_locale, status, phone_verified_at, terms_accepted_at, terms_version)
         VALUES ('usr_101_rich', '+22670101099', 'rich101@nrisa.bf', ?, 'Amadou Solde', '["client"]', 'BF', 'fr', 'active', datetime('now'), datetime('now'), '2026.1')`,
      )
      .bind(pwHash)
      .run();
    await db
      .prepare(
        `INSERT INTO wallets (id, user_id, currency, status) VALUES ('wal_101_rich', 'usr_101_rich', 'XOF', 'active')`,
      )
      .run();
    await db
      .prepare(
        `INSERT INTO ledger_entries (id, wallet_id, entry_type, direction, amount, currency, reference_type, reference_id, idempotency_key)
         VALUES ('led_101_rich_1', 'wal_101_rich', 'topup', 'credit', 2500, 'XOF', 'topup', 'tx_101', 'idem_101_rich_1')`,
      )
      .run();

    // Créer un plan numérique réutilisable
    await db
      .prepare(
        `INSERT OR IGNORE INTO plans (id, code, name, billing_period, duration_days, price_amount, currency, country_code, is_active)
         VALUES ('plan_101', 'monthly_101', 'Mensuel Test', 'monthly', 30, 3000, 'XOF', 'BF', 1)`,
      )
      .run();
  });

  afterAll(async () => {
    await mf.dispose();
  });

  beforeEach(async () => {
    sms = new CaptureSmsProvider();
    app = createApp({ smsProvider: sms });

    // Nettoyer les données mutables (sans toucher ledger_entries ni usr_101_rich)
    await db.exec(`
      DELETE FROM reader_temp_links;
      DELETE FROM subscriptions;
      DELETE FROM deliveries;
      DELETE FROM orders;
      DELETE FROM documents;
      DELETE FROM delivery_addresses;
      DELETE FROM courier_profiles;
      DELETE FROM user_preferences;
      DELETE FROM refresh_tokens;
      DELETE FROM security_logs;
      DELETE FROM rate_limit_buckets;
      DELETE FROM users WHERE id != 'usr_101_rich';
    `);

    const pwHash = await hashPassword('NrisaUser101#2026!');
    await db
      .prepare(
        `INSERT INTO users (id, phone, email, password_hash, full_name, roles_json, country_code, preferred_locale, status, phone_verified_at, terms_accepted_at, terms_version)
         VALUES
           ('usr_101_main', '+22670101001', 'awa101@nrisa.bf', ?, 'Awa Ouédraogo', '["client","courier"]', 'BF', 'fr', 'active', datetime('now'), datetime('now'), '2026.1'),
           ('usr_101_other', '+22670101002', 'moussa101@nrisa.bf', ?, 'Moussa Kaboré', '["client","seller"]', 'BF', 'fr', 'active', datetime('now'), datetime('now'), '2026.1'),
           ('usr_101_admin', '+22670101003', 'admin101@nrisa.bf', ?, 'Admin NRISA', '["admin"]', 'BF', 'fr', 'active', datetime('now'), datetime('now'), '2026.1')`,
      )
      .bind(pwHash, pwHash, pwHash)
      .run();
  });

  it('exige une authentification sur toutes les routes /v1/account/*', async () => {
    const endpoints: Array<[string, string]> = [
      ['GET', '/v1/account/settings'],
      ['PATCH', '/v1/account/profile'],
      ['PATCH', '/v1/account/preferences'],
      ['POST', '/v1/account/delete'],
    ];

    for (const [method, path] of endpoints) {
      const res = await app.request(path, { method }, createEnv());
      expect(res.status).toBe(401);
    }
  });

  it('retourne le profil, les préférences par défaut, les langues et l’éligibilité de suppression', async () => {
    const token = await loginUser('+22670101001', 'NrisaUser101#2026!');

    const res = await app.request(
      '/v1/account/settings',
      {
        method: 'GET',
        headers: { Authorization: `Bearer ${token}` },
      },
      createEnv(),
    );
    expect(res.status).toBe(200);
    const data = (await res.json()) as {
      profile: { fullName: string; email: string | null; phone: string; preferredLocale: string; phoneVerified: boolean };
      supportedLocales: string[];
      preferences: {
        appearanceMode: string;
        notifications: {
          pushOrders: boolean;
          pushSubscriptions: boolean;
          pushPromotions: boolean;
          smsSecurity: boolean;
          smsOrders: boolean;
        };
      };
      deletionEligibility: { canDelete: boolean; walletBalance: number; blockers: unknown[] };
    };

    expect(data.profile.fullName).toBe('Awa Ouédraogo');
    expect(data.profile.email).toBe('awa101@nrisa.bf');
    expect(data.profile.preferredLocale).toBe('fr');
    expect(data.profile.phoneVerified).toBe(true);
    expect(data.supportedLocales).toEqual(['fr', 'en']);
    expect(data.preferences.appearanceMode).toBe('system');
    expect(data.preferences.notifications.pushOrders).toBe(true);
    expect(data.preferences.notifications.smsSecurity).toBe(true);
    expect(data.deletionEligibility.canDelete).toBe(true);
    expect(data.deletionEligibility.walletBalance).toBe(0);
    expect(data.deletionEligibility.blockers).toHaveLength(0);
  });

  it('met à jour profil et langue avec validations (unicité email & langue supportée) et journalise l’événement', async () => {
    const token = await loginUser('+22670101001', 'NrisaUser101#2026!');

    // Mise à jour valide
    const okRes = await app.request(
      '/v1/account/profile',
      {
        method: 'PATCH',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          fullName: 'Awa Sawadogo',
          email: 'awa.sawadogo@nrisa.bf',
          preferredLocale: 'en',
        }),
      },
      createEnv(),
    );
    expect(okRes.status).toBe(200);
    const updated = (await okRes.json()) as {
      profile: { fullName: string; email: string; preferredLocale: string };
    };
    expect(updated.profile.fullName).toBe('Awa Sawadogo');
    expect(updated.profile.email).toBe('awa.sawadogo@nrisa.bf');
    expect(updated.profile.preferredLocale).toBe('en');

    // Journal de sécurité créé
    const secEvent = await db
      .prepare("SELECT event_type FROM security_logs WHERE user_id = 'usr_101_main' AND event_type = 'user_profile_updated'")
      .first<{ event_type: string }>();
    expect(secEvent?.event_type).toBe('user_profile_updated');

    // Doublon d'email refusé (409)
    const dupRes = await app.request(
      '/v1/account/profile',
      {
        method: 'PATCH',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ email: 'moussa101@nrisa.bf' }),
      },
      createEnv(),
    );
    expect(dupRes.status).toBe(409);

    // Langue non supportée refusée (400)
    const badLocaleRes = await app.request(
      '/v1/account/profile',
      {
        method: 'PATCH',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ preferredLocale: 'ja' }),
      },
      createEnv(),
    );
    expect(badLocaleRes.status).toBe(400);
  });

  it('persiste les préférences d’apparence et de notifications', async () => {
    const token = await loginUser('+22670101001', 'NrisaUser101#2026!');

    const patchRes = await app.request(
      '/v1/account/preferences',
      {
        method: 'PATCH',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          appearanceMode: 'dark',
          notifications: {
            pushPromotions: false,
            smsOrders: false,
          },
        }),
      },
      createEnv(),
    );
    expect(patchRes.status).toBe(200);
    const patched = (await patchRes.json()) as {
      preferences: {
        appearanceMode: string;
        notifications: {
          pushOrders: boolean;
          pushPromotions: boolean;
          smsOrders: boolean;
          smsSecurity: boolean;
        };
      };
    };
    expect(patched.preferences.appearanceMode).toBe('dark');
    expect(patched.preferences.notifications.pushOrders).toBe(true);
    expect(patched.preferences.notifications.pushPromotions).toBe(false);
    expect(patched.preferences.notifications.smsOrders).toBe(false);
    expect(patched.preferences.notifications.smsSecurity).toBe(true);

    // Vérification après rechargement
    const getRes = await app.request(
      '/v1/account/settings',
      {
        method: 'GET',
        headers: { Authorization: `Bearer ${token}` },
      },
      createEnv(),
    );
    expect(getRes.status).toBe(200);
    const reloaded = (await getRes.json()) as {
      preferences: { appearanceMode: string; notifications: { pushPromotions: boolean } };
    };
    expect(reloaded.preferences.appearanceMode).toBe('dark');
    expect(reloaded.preferences.notifications.pushPromotions).toBe(false);

    // Valeur invalide refusée
    const badRes = await app.request(
      '/v1/account/preferences',
      {
        method: 'PATCH',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ appearanceMode: 'neon' }),
      },
      createEnv(),
    );
    expect(badRes.status).toBe(400);
  });

  it('bloque la suppression si mot de passe/confirmation invalides, solde positif, commande active ou rôle admin', async () => {
    const tokenMain = await loginUser('+22670101001', 'NrisaUser101#2026!');

    // Mauvaise confirmation
    const badConfirm = await app.request(
      '/v1/account/delete',
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${tokenMain}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          currentPassword: 'NrisaUser101#2026!',
          confirmation: 'OUI',
        }),
      },
      createEnv(),
    );
    expect(badConfirm.status).toBe(400);

    // Mauvais mot de passe
    const badPwd = await app.request(
      '/v1/account/delete',
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${tokenMain}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          currentPassword: 'WrongPassword#2026!',
          confirmation: 'SUPPRIMER',
        }),
      },
      createEnv(),
    );
    expect(badPwd.status).toBe(401);

    // Utilisateur avec solde positif bloqué (409)
    const tokenRich = await loginUser('+22670101099', 'NrisaUser101#2026!');
    const richSettings = await app.request(
      '/v1/account/settings',
      {
        method: 'GET',
        headers: { Authorization: `Bearer ${tokenRich}` },
      },
      createEnv(),
    );
    const richData = (await richSettings.json()) as {
      deletionEligibility: { canDelete: boolean; walletBalance: number; blockers: Array<{ code: string }> };
    };
    expect(richData.deletionEligibility.canDelete).toBe(false);
    expect(richData.deletionEligibility.walletBalance).toBe(2500);
    expect(richData.deletionEligibility.blockers[0]?.code).toBe('WALLET_BALANCE_NOT_ZERO');

    const richDelete = await app.request(
      '/v1/account/delete',
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${tokenRich}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          currentPassword: 'NrisaUser101#2026!',
          confirmation: 'SUPPRIMER',
        }),
      },
      createEnv(),
    );
    expect(richDelete.status).toBe(409);

    // Commande active en cours bloque la suppression (409)
    await db
      .prepare(
        `INSERT INTO documents (id, seller_id, title, short_summary, full_description, category, doc_type, price_amount, stock_quantity, validation_status)
         VALUES ('doc_101', 'usr_101_other', 'Manuel Physique', 'Résumé', 'Description complète', 'education', 'physical', 4000, 5, 'approved')`,
      )
      .run();
    await db
      .prepare(
        `INSERT INTO orders (id, buyer_id, seller_id, document_id, quantity, unit_price, delivery_fee, commission_amount, total_amount, delivery_address, handoff_code_hash, status)
         VALUES ('ord_101_active', 'usr_101_main', 'usr_101_other', 'doc_101', 1, 4000, 1000, 400, 5000, 'Ouaga 2000', 'hash123', 'in_transit')`,
      )
      .run();

    const activeOrderDelete = await app.request(
      '/v1/account/delete',
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${tokenMain}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          currentPassword: 'NrisaUser101#2026!',
          confirmation: 'SUPPRIMER',
        }),
      },
      createEnv(),
    );
    expect(activeOrderDelete.status).toBe(409);

    // Compte admin bloqué (403)
    const tokenAdmin = await loginUser('+22670101003', 'NrisaUser101#2026!');
    const adminDelete = await app.request(
      '/v1/account/delete',
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${tokenAdmin}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          currentPassword: 'NrisaUser101#2026!',
          confirmation: 'SUPPRIMER',
        }),
      },
      createEnv(),
    );
    expect(adminDelete.status).toBe(403);
  });

  it('supprime et anonymise un compte éligible, révoque sessions/liens/abonnements et envoie un SMS', async () => {
    const token = await loginUser('+22670101001', 'NrisaUser101#2026!');

    // Données liées : adresse, commande livrée (historique), abonnement actif, lien lecteur, profil livreur en ligne
    await db
      .prepare(
        `INSERT INTO documents (id, seller_id, title, short_summary, full_description, category, doc_type, price_amount, stock_quantity, validation_status)
         VALUES ('doc_101_past', 'usr_101_other', 'Ouvrage Passé', 'Résumé', 'Description', 'education', 'digital', 2000, 0, 'approved')`,
      )
      .run();
    await db
      .prepare(
        `INSERT INTO delivery_addresses (id, user_id, label, recipient_name, recipient_phone, address_line, city, country_code, latitude, longitude, is_default)
         VALUES ('addr_101', 'usr_101_main', 'Maison', 'Awa', '+22670101001', 'Secteur 15', 'Ouagadougou', 'BF', 12.37, -1.52, 1)`,
      )
      .run();
    await db
      .prepare(
        `INSERT INTO orders (id, buyer_id, seller_id, document_id, quantity, unit_price, delivery_fee, commission_amount, total_amount, delivery_address, delivery_address_id, handoff_code_hash, status)
         VALUES ('ord_101_done', 'usr_101_main', 'usr_101_other', 'doc_101_past', 1, 2000, 500, 200, 2500, 'Secteur 15', 'addr_101', 'hash_done', 'delivered')`,
      )
      .run();
    await db
      .prepare(
        `INSERT INTO subscriptions (id, user_id, plan_id, status, auto_renew, starts_at, ends_at)
         VALUES ('sub_101', 'usr_101_main', 'plan_101', 'active', 1, datetime('now', '-5 days'), datetime('now', '+25 days'))`,
      )
      .run();
    await db
      .prepare(
        `INSERT INTO reader_temp_links (id, user_id, subscription_id, document_id, r2_key, token_hash, expires_at)
         VALUES ('lnk_101', 'usr_101_main', 'sub_101', 'doc_101_past', 'docs/101.pdf', 'hash_lnk_101', datetime('now', '+10 minutes'))`,
      )
      .run();
    await db
      .prepare(
        `INSERT INTO courier_profiles (user_id, is_online, vehicle_type)
         VALUES ('usr_101_main', 1, 'moto')`,
      )
      .run();

    const delRes = await app.request(
      '/v1/account/delete',
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          currentPassword: 'NrisaUser101#2026!',
          confirmation: 'SUPPRIMER',
          reason: 'Je n’utilise plus le service',
        }),
      },
      createEnv(),
    );
    expect(delRes.status).toBe(200);
    const delBody = (await delRes.json()) as { ok: boolean };
    expect(delBody.ok).toBe(true);

    // Vérifier anonymisation + statut deleted
    const userRow = await db
      .prepare('SELECT status, full_name, email, phone, deleted_at, deletion_reason FROM users WHERE id = ?')
      .bind('usr_101_main')
      .first<{
        status: string;
        full_name: string;
        email: string | null;
        phone: string | null;
        deleted_at: string | null;
        deletion_reason: string | null;
      }>();
    expect(userRow?.status).toBe('deleted');
    expect(userRow?.full_name).toBe('Compte supprimé');
    expect(userRow?.email).toBeNull();
    expect(userRow?.phone).toBeNull();
    expect(userRow?.deleted_at).toBeTruthy();
    expect(userRow?.deletion_reason).toBe('Je n’utilise plus le service');

    // Sessions, liens lecteur, abonnement, profil livreur, adresses
    const activeRefresh = await db
      .prepare("SELECT COUNT(*) AS cnt FROM refresh_tokens WHERE user_id = 'usr_101_main' AND revoked_at IS NULL")
      .first<{ cnt: number }>();
    expect(activeRefresh?.cnt).toBe(0);

    const activeLinks = await db
      .prepare("SELECT COUNT(*) AS cnt FROM reader_temp_links WHERE user_id = 'usr_101_main' AND revoked_at IS NULL")
      .first<{ cnt: number }>();
    expect(activeLinks?.cnt).toBe(0);

    const subRow = await db
      .prepare("SELECT status, auto_renew FROM subscriptions WHERE id = 'sub_101'")
      .first<{ status: string; auto_renew: number }>();
    expect(subRow?.status).toBe('cancelled');
    expect(subRow?.auto_renew).toBe(0);

    const courierRow = await db
      .prepare("SELECT is_online FROM courier_profiles WHERE user_id = 'usr_101_main'")
      .first<{ is_online: number }>();
    expect(courierRow?.is_online).toBe(0);

    const addrCount = await db
      .prepare("SELECT COUNT(*) AS cnt FROM delivery_addresses WHERE user_id = 'usr_101_main'")
      .first<{ cnt: number }>();
    expect(addrCount?.cnt).toBe(0);

    // SMS de confirmation envoyé sur l'ancien numéro
    expect(sms.sent.some((m) => m.to === '+22670101001')).toBe(true);

    // L'ancien JWT est immédiatement refusé (401)
    const afterRes = await app.request(
      '/v1/account/settings',
      {
        method: 'GET',
        headers: { Authorization: `Bearer ${token}` },
      },
      createEnv(),
    );
    expect(afterRes.status).toBe(401);
  });
});
