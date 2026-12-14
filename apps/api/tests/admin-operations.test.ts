import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { Miniflare } from 'miniflare';
import { resolve } from 'node:path';
import { createApp } from '../src/app';
import { hashPassword } from '../src/lib/crypto';
import type { SmsMessage, SmsProvider } from '../src/lib/sms';
import { computeTotpCode, encryptTotpSecret, generateTotpSecret } from '../src/lib/totp';
import type { EnvBindings } from '../src/types/env';
import { applyAllMigrations } from './helpers/d1';

class CaptureSmsProvider implements SmsProvider {
  public readonly messages: SmsMessage[] = [];
  async send(message: SmsMessage): Promise<void> {
    this.messages.push(message);
  }
}

describe('Admin Opérations Complètes — Utilisateurs, Commandes, Livraisons live & Abonnements (Étape 9.1)', () => {
  let mf: Miniflare;
  let db: D1Database;
  let kv: KVNamespace;
  let r2: R2Bucket;
  let sms: CaptureSmsProvider;
  let app: ReturnType<typeof createApp>;

  const jwtSecret = 'test-nrisa-jwt-access-secret-minimum-32-chars';
  const totpKey = 'test-nrisa-totp-secret-minimum-32-chars';
  const adminSecrets: Record<string, string> = {};
  const trackerClosed: string[] = [];

  function createEnv(): EnvBindings {
    const mockDoNamespace = {
      idFromName: (name: string) => ({ name }) as unknown as DurableObjectId,
      get: (id: DurableObjectId) => {
        const deliveryId = (id as unknown as { name: string }).name;
        return {
          fetch: async (url: string, init?: RequestInit) => {
            if (url.endsWith('/position') && (!init?.method || init.method === 'GET')) {
              return new Response(
                JSON.stringify({
                  active: true,
                  position: {
                    deliveryId,
                    courierId: 'u_courier_1',
                    latitude: 12.3712,
                    longitude: -1.5201,
                    heading: 90,
                    speedKmh: 28,
                    accuracyMeters: 8,
                    remainingDistanceKm: 1.4,
                    etaMinutes: 4,
                    recordedAt: '2026-12-07T20:00:00.000Z',
                  },
                  trail: [
                    { latitude: 12.368, longitude: -1.524, recordedAt: '2026-12-07T19:58:00.000Z' },
                    { latitude: 12.3712, longitude: -1.5201, recordedAt: '2026-12-07T20:00:00.000Z' },
                  ],
                  subscribers: 2,
                }),
                { status: 200, headers: { 'Content-Type': 'application/json' } },
              );
            }
            if (url.endsWith('/close')) {
              trackerClosed.push(deliveryId);
              return new Response(JSON.stringify({ closed: true }), { status: 200 });
            }
            return new Response(JSON.stringify({ ok: true }), { status: 200 });
          },
        } as unknown as DurableObjectStub;
      },
    } as unknown as DurableObjectNamespace;

    return {
      DB: db,
      DOCS_BUCKET: r2,
      SETTINGS_KV: kv,
      DELIVERY_TRACKER: mockDoNamespace,
      APP_NAME: 'NRISA',
      ENVIRONMENT: 'test',
      DEFAULT_COUNTRY: 'BF',
      DEFAULT_CURRENCY: 'XOF',
      DEFAULT_LOCALE: 'fr',
      CORS_ALLOWED_ORIGINS: 'http://localhost:5173',
      JWT_ACCESS_SECRET: jwtSecret,
      ADMIN_TOTP_SECRET: totpKey,
      OTP_PEPPER: 'test-nrisa-otp-pepper-32-chars',
      READER_LINK_SECRET: 'test-reader-link-secret-32-chars-minimum',
    };
  }

  async function loginAdmin(email: string, secret: string, ip: string): Promise<string> {
    const loginRes = await app.request(
      '/v1/admin/auth/login',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': ip },
        body: JSON.stringify({ identifier: email, password: 'NrisaAdmin91#2026!' }),
      },
      createEnv(),
    );
    expect(loginRes.status).toBe(200);
    const { challengeToken } = (await loginRes.json()) as { challengeToken: string };
    const code = await computeTotpCode(secret, Math.floor(Date.now() / 1000 / 30));

    const verifyRes = await app.request(
      '/v1/admin/auth/mfa/verify',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': ip },
        body: JSON.stringify({ challengeToken, code }),
      },
      createEnv(),
    );
    expect(verifyRes.status).toBe(200);
    return ((await verifyRes.json()) as { accessToken: string }).accessToken;
  }

  beforeAll(async () => {
    mf = new Miniflare({
      modules: true,
      script: 'export default { fetch() { return new Response("ok"); } }',
      d1Databases: { DB: 'test-admin-ops-91-db' },
      kvNamespaces: ['SETTINGS_KV'],
      r2Buckets: ['DOCS_BUCKET'],
    });
    db = (await mf.getD1Database('DB')) as unknown as D1Database;
    kv = (await mf.getKVNamespace('SETTINGS_KV')) as unknown as KVNamespace;
    r2 = (await mf.getR2Bucket('DOCS_BUCKET')) as unknown as R2Bucket;
    await applyAllMigrations(db, resolve(__dirname, '../migrations'));
  });

  afterAll(async () => {
    await mf.dispose();
  });

  beforeEach(async () => {
    sms = new CaptureSmsProvider();
    trackerClosed.length = 0;
    app = createApp({ smsProvider: sms });

    await db.exec(`
      DELETE FROM reader_temp_links;
      DELETE FROM subscriptions;
      DELETE FROM plans;
      DELETE FROM delivery_declines;
      DELETE FROM delivery_messages;
      DELETE FROM disputes;
      DELETE FROM order_status_events;
      DELETE FROM document_stock_movements;
      DELETE FROM deliveries;
      DELETE FROM orders;
      DELETE FROM delivery_addresses;
      DELETE FROM documents;
      DELETE FROM courier_profiles;
      DELETE FROM wallet_refunds;
      DELETE FROM notifications;
      DELETE FROM admin_audit_logs;
      DELETE FROM admin_sessions;
      DELETE FROM admin_mfa_challenges;
      DELETE FROM rate_limit_buckets;
      DELETE FROM security_logs;
      DELETE FROM refresh_tokens;
    `);

    const pwHash = await hashPassword('NrisaAdmin91#2026!');

    // Utilisateurs métiers (INSERT OR IGNORE + remise à zéro des champs mutables pour respecter le ledger append-only)
    await db
      .prepare(
        `INSERT OR IGNORE INTO users (id, phone, email, password_hash, full_name, roles_json, country_code, preferred_locale, status, phone_verified_at, terms_accepted_at, terms_version)
         VALUES
         ('u_buyer_1', '+22670110001', 'buyer1@nrisa.bf', ?, 'Aminata Client', '["client"]', 'BF', 'fr', 'active', datetime('now'), datetime('now'), '2026.1'),
         ('u_seller_1', '+22670110002', 'seller1@nrisa.bf', ?, 'Moussa Vendeur', '["client","seller"]', 'BF', 'fr', 'active', datetime('now'), datetime('now'), '2026.1'),
         ('u_courier_1', '+22670110003', 'courier1@nrisa.bf', ?, 'Salif Livreur', '["client","courier"]', 'BF', 'fr', 'active', datetime('now'), datetime('now'), '2026.1')`,
      )
      .bind(pwHash, pwHash, pwHash)
      .run();

    await db.batch([
      db.prepare(`UPDATE users SET status = 'active', roles_json = '["client"]', failed_login_attempts = 0, locked_until = NULL WHERE id = 'u_buyer_1'`),
      db.prepare(`UPDATE users SET status = 'active', roles_json = '["client","seller"]', failed_login_attempts = 0, locked_until = NULL WHERE id = 'u_seller_1'`),
      db.prepare(`UPDATE users SET status = 'active', roles_json = '["client","courier"]', failed_login_attempts = 0, locked_until = NULL WHERE id = 'u_courier_1'`),
    ]);

    // Profil livreur en ligne
    await db
      .prepare(
        `INSERT INTO courier_profiles (user_id, is_online, current_lat, current_lng, location_updated_at, vehicle_type, online_since)
         VALUES ('u_courier_1', 1, 12.3712, -1.5201, datetime('now'), 'moto', datetime('now'))`,
      )
      .run();

    // Portefeuille + solde acheteur (idempotent)
    await db
      .prepare(
        `INSERT OR IGNORE INTO wallets (id, user_id, currency, status) VALUES ('w_buyer_1', 'u_buyer_1', 'XOF', 'active')`,
      )
      .run();
    await db
      .prepare(
        `INSERT OR IGNORE INTO ledger_entries (id, wallet_id, entry_type, direction, amount, currency, reference_type, reference_id, idempotency_key)
         VALUES ('le_topup_1', 'w_buyer_1', 'topup', 'credit', 10000, 'XOF', 'topup', 'tp_1', 'idem_topup_91')`,
      )
      .run();

    // Refresh token + lien temporaire lecteur pour tester révocation à la suspension
    await db
      .prepare(
        `INSERT INTO refresh_tokens (id, user_id, token_family, token_hash, expires_at)
         VALUES ('rt_buyer_1', 'u_buyer_1', 'fam_1', 'hash_rt_91', datetime('now', '+7 days'))`,
      )
      .run();

    // Admins
    for (const [id, email, phone, internalRole] of [
      ['adm_super', 'super91@nrisa.bf', '+22670990001', 'super_admin'],
      ['adm_mod', 'mod91@nrisa.bf', '+22670990002', 'moderator'],
      ['adm_fin', 'fin91@nrisa.bf', '+22670990003', 'finance'],
    ] as const) {
      const secret = generateTotpSecret();
      adminSecrets[internalRole] = secret;
      const enc = await encryptTotpSecret(secret, totpKey);
      await db
        .prepare(
          `INSERT OR IGNORE INTO users (id, phone, email, password_hash, full_name, roles_json, admin_internal_role, country_code, preferred_locale, status, phone_verified_at, totp_secret_enc, totp_enabled, terms_accepted_at, terms_version)
           VALUES (?, ?, ?, ?, ?, '["client","admin"]', ?, 'BF', 'fr', 'active', datetime('now'), ?, 1, datetime('now'), '2026.1')`,
        )
        .bind(id, phone, email, pwHash, `Admin ${internalRole}`, internalRole, enc)
        .run();
      await db
        .prepare(
          `UPDATE users SET password_hash = ?, totp_secret_enc = ?, totp_enabled = 1, totp_last_step = NULL, status = 'active', failed_login_attempts = 0, locked_until = NULL WHERE id = ?`,
        )
        .bind(pwHash, enc, id)
        .run();
    }

    // Document physique + adresse vendeur + commandes + courses
    await db
      .prepare(
        `INSERT INTO documents (id, seller_id, title, short_summary, full_description, category, doc_type, price_amount, currency, country_code, stock_quantity, validation_status)
         VALUES ('doc_phys_1', 'u_seller_1', 'Code Civil Annoté', 'Résumé court', 'Description complète', 'droit', 'physical', 5000, 'XOF', 'BF', 4, 'approved')`,
      )
      .run();

    await db
      .prepare(
        `INSERT INTO delivery_addresses (id, user_id, label, recipient_name, recipient_phone, address_line, city, country_code, latitude, longitude, is_default)
         VALUES ('addr_seller_1', 'u_seller_1', 'Librairie', 'Moussa Vendeur', '+22670110002', 'Avenue Kwame Nkrumah', 'Ouagadougou', 'BF', 12.365, -1.525, 1)`,
      )
      .run();

    await db
      .prepare(
        `INSERT INTO orders (id, buyer_id, seller_id, document_id, quantity, unit_price, subtotal_amount, delivery_fee, commission_amount, total_amount, currency, payment_method, delivery_address, delivery_city, delivery_lat, delivery_lng, handoff_code_hash, status, paid_at)
         VALUES
         ('ord_active_1', 'u_buyer_1', 'u_seller_1', 'doc_phys_1', 1, 5000, 5000, 1000, 500, 6000, 'XOF', 'wallet', 'Secteur 15 Patte d Oie', 'Ouagadougou', 12.352, -1.511, 'hash_1234', 'in_transit', datetime('now')),
         ('ord_nocourier_2', 'u_buyer_1', 'u_seller_1', 'doc_phys_1', 1, 5000, 5000, 1000, 500, 6000, 'XOF', 'mobile_money', 'Ouaga 2000', 'Ouagadougou', 12.33, -1.50, 'hash_5678', 'awaiting_courier', datetime('now'))`,
      )
      .run();

    await db
      .prepare(
        `INSERT INTO order_status_events (id, order_id, from_status, to_status, actor_id, actor_role, note)
         VALUES
         ('ose_1', 'ord_active_1', 'pending_payment', 'paid', 'u_buyer_1', 'buyer', 'Payée'),
         ('ose_2', 'ord_active_1', 'paid', 'in_transit', 'u_courier_1', 'courier', 'En route')`,
      )
      .run();

    await db
      .prepare(
        `INSERT INTO deliveries (id, order_id, courier_id, status, delivery_fee, courier_payout, currency, search_radius_km, dispatch_attempt)
         VALUES
         ('del_live_1', 'ord_active_1', 'u_courier_1', 'en_route', 1000, 850, 'XOF', 8, 1),
         ('del_nocourier_2', 'ord_nocourier_2', NULL, 'no_courier', 1000, 850, 'XOF', 12, 3)`,
      )
      .run();

    // Formule + Abonnement + Lien temporaire lecteur
    await db
      .prepare(
        `INSERT INTO plans (id, code, name, billing_period, duration_days, price_amount, currency, country_code, is_active)
         VALUES ('plan_m1', 'NRISA_M1', 'Mensuel Standard', 'monthly', 30, 2500, 'XOF', 'BF', 1)`,
      )
      .run();

    await db
      .prepare(
        `INSERT INTO subscriptions (id, user_id, plan_id, status, auto_renew, starts_at, ends_at)
         VALUES ('sub_active_1', 'u_buyer_1', 'plan_m1', 'active', 1, datetime('now', '-5 days'), datetime('now', '+25 days'))`,
      )
      .run();

    await db
      .prepare(
        `INSERT INTO reader_temp_links (id, user_id, subscription_id, document_id, r2_key, token_hash, max_uses, use_count, expires_at)
         VALUES ('rlk_abcdef1234567890', 'u_buyer_1', 'sub_active_1', 'doc_phys_1', 'docs/sample.pdf', 'tok_hash_91', 1, 0, datetime('now', '+2 minutes'))`,
      )
      .run();
  });

  it('gère le cycle complet des utilisateurs (liste, détail, rôles, suspension/réactivation) avec RBAC strict', async () => {
    const superTok = await loginAdmin('super91@nrisa.bf', adminSecrets.super_admin!, '196.28.91.1');
    const modTok = await loginAdmin('mod91@nrisa.bf', adminSecrets.moderator!, '196.28.91.2');
    const finTok = await loginAdmin('fin91@nrisa.bf', adminSecrets.finance!, '196.28.91.3');

    // Finance n'a pas users:view -> 403
    const finRes = await app.request(
      '/v1/admin/users',
      { method: 'GET', headers: { Authorization: `Bearer ${finTok}` } },
      createEnv(),
    );
    expect(finRes.status).toBe(403);

    // Modérateur peut lister (200) mais ne peut pas suspendre (403)
    const modListRes = await app.request(
      '/v1/admin/users?role=courier',
      { method: 'GET', headers: { Authorization: `Bearer ${modTok}` } },
      createEnv(),
    );
    expect(modListRes.status).toBe(200);
    const modListBody = (await modListRes.json()) as {
      users: Array<{ id: string; courierOnline: boolean }>;
      countsByRole: { courier: number };
    };
    expect(modListBody.users.length).toBe(1);
    expect(modListBody.users[0]!.id).toBe('u_courier_1');
    expect(modListBody.users[0]!.courierOnline).toBe(true);
    expect(modListBody.countsByRole.courier).toBe(1);

    const modSuspendRes = await app.request(
      '/v1/admin/users/u_buyer_1/suspend',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${modTok}` },
        body: JSON.stringify({ reason: 'Tentative modérateur non autorisée' }),
      },
      createEnv(),
    );
    expect(modSuspendRes.status).toBe(403);

    // Super-admin consulte la fiche détaillée
    const detailRes = await app.request(
      '/v1/admin/users/u_buyer_1',
      { method: 'GET', headers: { Authorization: `Bearer ${superTok}` } },
      createEnv(),
    );
    expect(detailRes.status).toBe(200);
    const detailBody = (await detailRes.json()) as {
      user: { wallet: { balance: number }; activeSubscriptionStatus: string };
      activity: { activeDevicesCount: number; recentOrders: unknown[] };
    };
    expect(detailBody.user.wallet.balance).toBe(10000);
    expect(detailBody.user.activeSubscriptionStatus).toBe('active');
    expect(detailBody.activity.activeDevicesCount).toBe(1);
    expect(detailBody.activity.recentOrders.length).toBe(2);

    // Super-admin ajuste les rôles du client (+seller)
    const rolesRes = await app.request(
      '/v1/admin/users/u_buyer_1/roles',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${superTok}` },
        body: JSON.stringify({ roles: ['client', 'seller'], reason: 'Validation manuelle' }),
      },
      createEnv(),
    );
    expect(rolesRes.status).toBe(200);
    const rolesBody = (await rolesRes.json()) as { user: { roles: string[] } };
    expect(rolesBody.user.roles).toEqual(['client', 'seller']);

    // Super-admin suspend u_buyer_1 -> révoque sessions + liens lecteur + SMS + audit
    const suspendRes = await app.request(
      '/v1/admin/users/u_buyer_1/suspend',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${superTok}` },
        body: JSON.stringify({ reason: 'Suspicion de fraude sur le compte client' }),
      },
      createEnv(),
    );
    expect(suspendRes.status).toBe(200);
    expect(((await suspendRes.json()) as { user: { status: string } }).user.status).toBe(
      'suspended',
    );

    const revokedToken = await db
      .prepare("SELECT revoked_at FROM refresh_tokens WHERE id = 'rt_buyer_1'")
      .first<{ revoked_at: string | null }>();
    expect(revokedToken?.revoked_at).not.toBeNull();

    const revokedLink = await db
      .prepare("SELECT revoked_at, revoked_reason FROM reader_temp_links WHERE id = 'rlk_abcdef1234567890'")
      .first<{ revoked_at: string | null; revoked_reason: string | null }>();
    expect(revokedLink?.revoked_at).not.toBeNull();
    expect(revokedLink?.revoked_reason).toBe('user_suspended');
    expect(sms.messages.some((m) => m.to === '+22670110001')).toBe(true);

    // Réactivation du compte
    const reactivateRes = await app.request(
      '/v1/admin/users/u_buyer_1/reactivate',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${superTok}` },
        body: JSON.stringify({ reason: 'Identité vérifiée par le support' }),
      },
      createEnv(),
    );
    expect(reactivateRes.status).toBe(200);
    expect(((await reactivateRes.json()) as { user: { status: string } }).user.status).toBe(
      'active',
    );

    const auditCount = await db
      .prepare(
        "SELECT COUNT(*) AS cnt FROM admin_audit_logs WHERE action IN ('USER_ROLES_UPDATED', 'USER_SUSPENDED', 'USER_REACTIVATED')",
      )
      .first<{ cnt: number }>();
    expect(auditCount?.cnt).toBe(3);
  });

  it('gère les commandes (liste, détail avec étapes, annulation avec remboursement) et respecte le RBAC', async () => {
    const superTok = await loginAdmin('super91@nrisa.bf', adminSecrets.super_admin!, '196.28.91.10');
    const modTok = await loginAdmin('mod91@nrisa.bf', adminSecrets.moderator!, '196.28.91.11');
    const finTok = await loginAdmin('fin91@nrisa.bf', adminSecrets.finance!, '196.28.91.12');

    // Modérateur et Finance peuvent consulter la liste des commandes
    for (const tok of [modTok, finTok]) {
      const listRes = await app.request(
        '/v1/admin/orders?paymentMethod=wallet',
        { method: 'GET', headers: { Authorization: `Bearer ${tok}` } },
        createEnv(),
      );
      expect(listRes.status).toBe(200);
      const body = (await listRes.json()) as { orders: Array<{ id: string }> };
      expect(body.orders.length).toBe(1);
      expect(body.orders[0]!.id).toBe('ord_active_1');

      // Mais ne peuvent pas annuler (orders:manage réservé au super_admin)
      const cancelDenied = await app.request(
        '/v1/admin/orders/ord_nocourier_2/cancel',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tok}` },
          body: JSON.stringify({ reason: 'Tentative annulation non autorisée' }),
        },
        createEnv(),
      );
      expect(cancelDenied.status).toBe(403);
    }

    // Détail d'une commande avec steps et timeline
    const detailRes = await app.request(
      '/v1/admin/orders/ord_active_1',
      { method: 'GET', headers: { Authorization: `Bearer ${superTok}` } },
      createEnv(),
    );
    expect(detailRes.status).toBe(200);
    const detailBody = (await detailRes.json()) as {
      order: { id: string; delivery: { courierName: string } };
      steps: Array<{ code: string; current: boolean }>;
      timeline: unknown[];
    };
    expect(detailBody.order.delivery.courierName).toBe('Salif Livreur');
    expect(detailBody.steps.some((s) => s.code === 'in_transit' && s.current)).toBe(true);
    expect(detailBody.timeline.length).toBe(2);

    // Super-admin annule ord_nocourier_2 -> remboursement 6000 XOF dans le portefeuille + restitution stock
    const cancelRes = await app.request(
      '/v1/admin/orders/ord_nocourier_2/cancel',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${superTok}` },
        body: JSON.stringify({ reason: 'Aucun livreur trouvé après 3 vagues, client remboursé' }),
      },
      createEnv(),
    );
    expect(cancelRes.status).toBe(200);
    const cancelBody = (await cancelRes.json()) as {
      cancellation: { status: string; refundAmount: number; stockRestored: boolean; walletBalanceAfter: number };
    };
    expect(cancelBody.cancellation.status).toBe('cancelled');
    expect(cancelBody.cancellation.refundAmount).toBe(6000);
    expect(cancelBody.cancellation.stockRestored).toBe(true);
    expect(cancelBody.cancellation.walletBalanceAfter).toBe(16000);
    expect(trackerClosed).toContain('del_nocourier_2');

    const docStock = await db
      .prepare("SELECT stock_quantity FROM documents WHERE id = 'doc_phys_1'")
      .first<{ stock_quantity: number }>();
    expect(docStock?.stock_quantity).toBe(5);
  });

  it('supervise les livraisons en direct sur carte (positions GPS DO, livreurs en ligne, relance no_courier)', async () => {
    const superTok = await loginAdmin('super91@nrisa.bf', adminSecrets.super_admin!, '196.28.91.20');
    const modTok = await loginAdmin('mod91@nrisa.bf', adminSecrets.moderator!, '196.28.91.21');
    const finTok = await loginAdmin('fin91@nrisa.bf', adminSecrets.finance!, '196.28.91.22');

    // Finance refusé (pas deliveries:view)
    expect(
      (
        await app.request(
          '/v1/admin/deliveries/live',
          { method: 'GET', headers: { Authorization: `Bearer ${finTok}` } },
          createEnv(),
        )
      ).status,
    ).toBe(403);

    // Modérateur autorisé en lecture carte live
    const liveRes = await app.request(
      '/v1/admin/deliveries/live',
      { method: 'GET', headers: { Authorization: `Bearer ${modTok}` } },
      createEnv(),
    );
    expect(liveRes.status).toBe(200);
    const liveBody = (await liveRes.json()) as {
      deliveries: Array<{
        deliveryId: string;
        deliveryStatus: string;
        livePosition: { etaMinutes: number; latitude: number } | null;
        trail: unknown[];
      }>;
      onlineCouriers: Array<{ userId: string; activeDeliveryId: string | null }>;
      summary: { inProgressCount: number; noCourierCount: number; onlineCouriersCount: number };
    };

    expect(liveBody.deliveries.length).toBe(2);
    const liveEnRoute = liveBody.deliveries.find((d) => d.deliveryId === 'del_live_1');
    expect(liveEnRoute?.livePosition?.etaMinutes).toBe(4);
    expect(liveEnRoute?.livePosition?.latitude).toBeCloseTo(12.3712, 4);
    expect(liveEnRoute?.trail.length).toBe(2);
    expect(liveBody.onlineCouriers.length).toBe(1);
    expect(liveBody.onlineCouriers[0]!.activeDeliveryId).toBe('del_live_1');
    expect(liveBody.summary.inProgressCount).toBe(1);
    expect(liveBody.summary.noCourierCount).toBe(1);

    // Tracking unitaire admin
    const trackRes = await app.request(
      '/v1/admin/deliveries/del_live_1/tracking',
      { method: 'GET', headers: { Authorization: `Bearer ${modTok}` } },
      createEnv(),
    );
    expect(trackRes.status).toBe(200);

    // Relance no_courier : refusée au modérateur (403), autorisée au super_admin (200)
    const modRetryRes = await app.request(
      '/v1/admin/deliveries/del_nocourier_2/retry-search',
      { method: 'POST', headers: { Authorization: `Bearer ${modTok}` } },
      createEnv(),
    );
    expect(modRetryRes.status).toBe(403);

    const retryRes = await app.request(
      '/v1/admin/deliveries/del_nocourier_2/retry-search',
      { method: 'POST', headers: { Authorization: `Bearer ${superTok}` } },
      createEnv(),
    );
    expect(retryRes.status).toBe(200);
    const retryBody = (await retryRes.json()) as { delivery: { status: string } };
    expect(retryBody.delivery.status).toBe('searching');
  });

  it('permet au Super-admin de prolonger et annuler un abonnement client avec révocation immédiate des liens R2', async () => {
    const superTok = await loginAdmin('super91@nrisa.bf', adminSecrets.super_admin!, '196.28.91.30');
    const finTok = await loginAdmin('fin91@nrisa.bf', adminSecrets.finance!, '196.28.91.31');

    // Finance peut consulter les abonnements mais ne peut ni prolonger ni annuler
    expect(
      (
        await app.request(
          '/v1/admin/subscriptions',
          { method: 'GET', headers: { Authorization: `Bearer ${finTok}` } },
          createEnv(),
        )
      ).status,
    ).toBe(200);
    expect(
      (
        await app.request(
          '/v1/admin/subscriptions/sub_active_1/cancel',
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${finTok}` },
            body: JSON.stringify({ reason: 'Finance non autorisée à annuler' }),
          },
          createEnv(),
        )
      ).status,
    ).toBe(403);

    // Prolongation de 10 jours
    const extendRes = await app.request(
      '/v1/admin/subscriptions/sub_active_1/extend',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${superTok}` },
        body: JSON.stringify({ extraDays: 10, reason: 'Geste commercial suite à incident' }),
      },
      createEnv(),
    );
    expect(extendRes.status).toBe(200);
    const extendBody = (await extendRes.json()) as { subscription: { status: string } };
    expect(extendBody.subscription.status).toBe('active');

    // Annulation par admin -> révoque immédiatement les liens temporaires R2
    const cancelRes = await app.request(
      '/v1/admin/subscriptions/sub_active_1/cancel',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${superTok}` },
        body: JSON.stringify({ reason: 'Résiliation demandée par le support client' }),
      },
      createEnv(),
    );
    expect(cancelRes.status).toBe(200);
    const cancelBody = (await cancelRes.json()) as {
      subscription: { status: string; autoRenew: boolean };
    };
    expect(cancelBody.subscription.status).toBe('cancelled');
    expect(cancelBody.subscription.autoRenew).toBe(false);

    const revokedLink = await db
      .prepare("SELECT revoked_at, revoked_reason FROM reader_temp_links WHERE id = 'rlk_abcdef1234567890'")
      .first<{ revoked_at: string | null; revoked_reason: string | null }>();
    expect(revokedLink?.revoked_at).not.toBeNull();
    expect(revokedLink?.revoked_reason).toBe('admin_cancelled');
  });
});
