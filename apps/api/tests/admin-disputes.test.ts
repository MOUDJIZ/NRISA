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

describe('Admin Litiges & Signalements — Historique et Décisions (Étape 9.3)', () => {
  let mf: Miniflare;
  let db: D1Database;
  let kv: KVNamespace;
  let r2: R2Bucket;
  let sms: CaptureSmsProvider;
  let app: ReturnType<typeof createApp>;

  const jwtSecret = 'test-nrisa-jwt-access-secret-minimum-32-chars';
  const totpKey = 'test-nrisa-totp-secret-minimum-32-chars';
  const adminSecrets: Record<string, string> = {};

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
      ADMIN_TOTP_SECRET: totpKey,
      OTP_PEPPER: 'test-nrisa-otp-pepper-32-chars',
    };
  }

  async function loginAdmin(email: string, secret: string, ip: string): Promise<string> {
    const loginRes = await app.request(
      '/v1/admin/auth/login',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': ip },
        body: JSON.stringify({ identifier: email, password: 'NrisaDisp93#2026!' }),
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
      d1Databases: { DB: 'test-admin-disputes-93-db' },
      kvNamespaces: ['SETTINGS_KV'],
      r2Buckets: ['DOCS_BUCKET'],
    });
    db = (await mf.getD1Database('DB')) as unknown as D1Database;
    kv = (await mf.getKVNamespace('SETTINGS_KV')) as unknown as KVNamespace;
    r2 = (await mf.getR2Bucket('DOCS_BUCKET')) as unknown as R2Bucket;
    await applyAllMigrations(db, resolve(__dirname, '../migrations'));

    const pwHash = await hashPassword('NrisaDisp93#2026!');

    await db
      .prepare(
        `INSERT INTO users (id, phone, email, password_hash, full_name, roles_json, country_code, preferred_locale, status, phone_verified_at, terms_accepted_at, terms_version)
         VALUES
         ('u_d_buyer', '+22670330001', 'dbuyer@nrisa.bf', ?, 'Sali Acheteuse', '["client"]', 'BF', 'fr', 'active', datetime('now'), datetime('now'), '2026.1'),
         ('u_d_seller', '+22670330002', 'dseller@nrisa.bf', ?, 'Ibrahim Vendeur', '["client","seller"]', 'BF', 'fr', 'active', datetime('now'), datetime('now'), '2026.1'),
         ('u_d_courier', '+22670330003', 'dcourier@nrisa.bf', ?, 'Issa Livreur', '["client","courier"]', 'BF', 'fr', 'active', datetime('now'), datetime('now'), '2026.1')`,
      )
      .bind(pwHash, pwHash, pwHash)
      .run();

    await db
      .prepare(
        `INSERT INTO wallets (id, user_id, currency, status) VALUES ('w_d_buyer', 'u_d_buyer', 'XOF', 'active')`,
      )
      .run();

    for (const [id, email, phone, internalRole] of [
      ['adm_d_super', 'super93@nrisa.bf', '+22670930001', 'super_admin'],
      ['adm_d_mod', 'mod93@nrisa.bf', '+22670930002', 'moderator'],
      ['adm_d_fin', 'fin93@nrisa.bf', '+22670930003', 'finance'],
    ] as const) {
      const secret = generateTotpSecret();
      adminSecrets[internalRole] = secret;
      const enc = await encryptTotpSecret(secret, totpKey);
      await db
        .prepare(
          `INSERT INTO users (id, phone, email, password_hash, full_name, roles_json, admin_internal_role, country_code, preferred_locale, status, phone_verified_at, totp_secret_enc, totp_enabled, terms_accepted_at, terms_version)
           VALUES (?, ?, ?, ?, ?, '["client","admin"]', ?, 'BF', 'fr', 'active', datetime('now'), ?, 1, datetime('now'), '2026.1')`,
        )
        .bind(id, phone, email, pwHash, `Admin ${internalRole}`, internalRole, enc)
        .run();
    }

    await db
      .prepare(
        `INSERT INTO documents (id, seller_id, title, short_summary, full_description, category, doc_type, price_amount, currency, country_code, stock_quantity, validation_status)
         VALUES ('doc_d_1', 'u_d_seller', 'Guide Juridique OHADA', 'Résumé', 'Description', 'droit', 'physical', 8000, 'XOF', 'BF', 5, 'approved')`,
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
      DELETE FROM dispute_events;
      DELETE FROM delivery_messages;
      DELETE FROM disputes;
      DELETE FROM order_status_events;
      DELETE FROM deliveries;
      DELETE FROM orders;
      DELETE FROM notifications;
      DELETE FROM admin_audit_logs;
      DELETE FROM admin_sessions;
      DELETE FROM admin_mfa_challenges;
      DELETE FROM rate_limit_buckets;
      UPDATE users SET totp_last_step = NULL WHERE admin_internal_role IS NOT NULL;
    `);

    await db
      .prepare(
        `INSERT INTO orders (id, buyer_id, seller_id, document_id, quantity, unit_price, subtotal_amount, delivery_fee, commission_amount, total_amount, currency, payment_method, delivery_address, handoff_code_hash, status, paid_at)
         VALUES
         ('ord_d_1', 'u_d_buyer', 'u_d_seller', 'doc_d_1', 1, 8000, 8000, 1000, 800, 9000, 'XOF', 'wallet', 'Ouaga 2000', 'hash_d1', 'disputed', datetime('now')),
         ('ord_d_2', 'u_d_buyer', 'u_d_seller', 'doc_d_1', 1, 8000, 8000, 1000, 800, 9000, 'XOF', 'wallet', 'Karpala', 'hash_d2', 'disputed', datetime('now')),
         ('ord_d_3', 'u_d_buyer', 'u_d_seller', 'doc_d_1', 1, 8000, 8000, 1000, 800, 9000, 'XOF', 'wallet', 'Pissy', 'hash_d3', 'disputed', datetime('now'))`,
      )
      .run();

    await db
      .prepare(
        `INSERT INTO deliveries (id, order_id, courier_id, status, delivery_fee, courier_payout, currency, incident_type, incident_note)
         VALUES
         ('del_d_1', 'ord_d_1', 'u_d_courier', 'arrived', 1000, 850, 'XOF', 'dispute', 'Couverture abîmée'),
         ('del_d_2', 'ord_d_2', 'u_d_courier', 'arrived', 1000, 850, 'XOF', 'client_absent', 'Injoignable'),
         ('del_d_3', 'ord_d_3', 'u_d_courier', 'delivered', 1000, 850, 'XOF', 'dispute', 'Contestation client')`,
      )
      .run();

    await db
      .prepare(
        `INSERT INTO delivery_messages (id, delivery_id, order_id, sender_id, sender_role, recipient_role, message_type, body)
         VALUES ('dmsg_1', 'del_d_1', 'ord_d_1', 'u_d_buyer', 'buyer', 'courier', 'text', 'Le livre a une page déchirée')`,
      )
      .run();

    await db
      .prepare(
        `INSERT INTO disputes (id, order_id, delivery_id, document_id, reporter_id, reporter_role, category, reason, status)
         VALUES
         ('dsp_1', 'ord_d_1', 'del_d_1', 'doc_d_1', 'u_d_buyer', 'buyer', 'damaged_document', 'Couverture déchirée à la réception', 'open'),
         ('dsp_2', 'ord_d_2', 'del_d_2', 'doc_d_1', 'u_d_courier', 'courier', 'client_absent', 'Client absent après 20 min d attente', 'open'),
         ('dsp_3', 'ord_d_3', 'del_d_3', 'doc_d_1', 'u_d_buyer', 'buyer', 'other', 'Réclamation infondée après remise conforme', 'open')`,
      )
      .run();
  });

  it('applique RBAC strict (finance 403, modérateur 200) et retrace tout l’historique + arbitrage partiel', async () => {
    const finTok = await loginAdmin('fin93@nrisa.bf', adminSecrets.finance!, '196.28.93.1');
    const modTok = await loginAdmin('mod93@nrisa.bf', adminSecrets.moderator!, '196.28.93.2');

    // Finance refusé sur /v1/admin/disputes
    expect(
      (
        await app.request(
          '/v1/admin/disputes',
          { method: 'GET', headers: { Authorization: `Bearer ${finTok}` } },
          createEnv(),
        )
      ).status,
    ).toBe(403);

    // Modérateur liste les litiges commandes
    const listRes = await app.request(
      '/v1/admin/disputes?scope=order&status=open',
      { method: 'GET', headers: { Authorization: `Bearer ${modTok}` } },
      createEnv(),
    );
    expect(listRes.status).toBe(200);
    const listBody = (await listRes.json()) as {
      disputes: Array<{ id: string }>;
      countsByStatus: { open: number };
    };
    expect(listBody.disputes.length).toBe(3);
    expect(listBody.countsByStatus.open).toBe(3);

    // 1. Prise en examen
    const reviewRes = await app.request(
      '/v1/admin/disputes/dsp_1/review',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${modTok}` },
        body: JSON.stringify({ note: 'Analyse des photos envoyées par l’acheteuse' }),
      },
      createEnv(),
    );
    expect(reviewRes.status).toBe(200);
    expect(((await reviewRes.json()) as { dispute: { status: string } }).dispute.status).toBe(
      'in_review',
    );

    // 2. Ajout d'une note d'enquête
    const noteRes = await app.request(
      '/v1/admin/disputes/dsp_1/notes',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${modTok}` },
        body: JSON.stringify({ note: 'Vendeur contacté par téléphone, accord pour remise partielle' }),
      },
      createEnv(),
    );
    expect(noteRes.status).toBe(201);

    // 3. Décision : remboursement partiel de 3000 XOF
    const decideRes = await app.request(
      '/v1/admin/disputes/dsp_1/decide',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${modTok}` },
        body: JSON.stringify({
          outcome: 'refund_buyer_partial',
          refundAmount: 3000,
          note: 'Remboursement partiel de 3000 XOF validé pour défaut de couverture',
        }),
      },
      createEnv(),
    );
    expect(decideRes.status).toBe(200);
    const decideBody = (await decideRes.json()) as {
      dispute: { status: string; decisionOutcome: string; refundId: string | null };
      decision: { refundAmount: number };
    };
    expect(decideBody.dispute.status).toBe('resolved');
    expect(decideBody.dispute.decisionOutcome).toBe('refund_buyer_partial');
    expect(decideBody.dispute.refundId).not.toBeNull();
    expect(decideBody.decision.refundAmount).toBe(3000);
    expect(sms.messages.some((m) => m.to === '+22670330001')).toBe(true);

    // 4. Impossible de décider une 2e fois -> 409
    const doubleDecideRes = await app.request(
      '/v1/admin/disputes/dsp_1/decide',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${modTok}` },
        body: JSON.stringify({
          outcome: 'dismissed',
          note: 'Tentative de modification après clôture',
        }),
      },
      createEnv(),
    );
    expect(doubleDecideRes.status).toBe(409);

    // 5. Consultation du dossier complet avec historique + messages livraison
    const detailRes = await app.request(
      '/v1/admin/disputes/dsp_1',
      { method: 'GET', headers: { Authorization: `Bearer ${modTok}` } },
      createEnv(),
    );
    expect(detailRes.status).toBe(200);
    const detailBody = (await detailRes.json()) as {
      history: Array<{ eventType: string }>;
      deliveryMessages: Array<{ body: string }>;
    };
    expect(detailBody.history.map((h) => h.eventType)).toEqual([
      'opened',
      'status_changed',
      'note_added',
      'refund_issued',
      'resolved',
    ]);
    expect(detailBody.deliveryMessages[0]!.body).toContain('page déchirée');
  });

  it('applique les arbitrages remboursement intégral (annulation commande) et maintien vendeur (livrée)', async () => {
    const superTok = await loginAdmin('super93@nrisa.bf', adminSecrets.super_admin!, '196.28.93.10');

    // Remboursement intégral sur dsp_2 -> commande annulée + 9000 XOF remboursés
    const fullRes = await app.request(
      '/v1/admin/disputes/dsp_2/decide',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${superTok}` },
        body: JSON.stringify({
          outcome: 'refund_buyer_full',
          note: 'Livraison non aboutie — annulation et remboursement intégral portefeuille',
        }),
      },
      createEnv(),
    );
    expect(fullRes.status).toBe(200);
    const fullBody = (await fullRes.json()) as {
      decision: { refundAmount: number; finalStatus: string };
    };
    expect(fullBody.decision.refundAmount).toBe(9000);
    expect(fullBody.decision.finalStatus).toBe('resolved');

    const ord2 = await db
      .prepare("SELECT status FROM orders WHERE id = 'ord_d_2'")
      .first<{ status: string }>();
    expect(ord2?.status).toBe('cancelled');

    // Maintien vendeur sur dsp_3 -> commande passe en delivered
    const releaseRes = await app.request(
      '/v1/admin/disputes/dsp_3/decide',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${superTok}` },
        body: JSON.stringify({
          outcome: 'release_to_seller',
          note: 'Preuve de remise conforme validée, règlement maintenu au vendeur',
        }),
      },
      createEnv(),
    );
    expect(releaseRes.status).toBe(200);

    const ord3 = await db
      .prepare("SELECT status FROM orders WHERE id = 'ord_d_3'")
      .first<{ status: string }>();
    expect(ord3?.status).toBe('delivered');
  });
});
