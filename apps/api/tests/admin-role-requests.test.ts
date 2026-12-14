import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { Miniflare } from 'miniflare';
import { resolve } from 'node:path';
import { createApp } from '../src/app';
import { hashPassword } from '../src/lib/crypto';
import type { SmsMessage, SmsProvider } from '../src/lib/sms';
import { computeTotpCode, encryptTotpSecret, generateTotpSecret } from '../src/lib/totp';
import { requireAuth, requireRole } from '../src/middleware/auth';
import type { EnvBindings } from '../src/types/env';
import { applyAllMigrations, applySqlFile } from './helpers/d1';

class CapturingSmsProvider implements SmsProvider {
  public readonly sent: SmsMessage[] = [];
  async send(message: SmsMessage): Promise<void> {
    this.sent.push(message);
  }
}

const SAMPLE_JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46]);
const SAMPLE_PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x01, 0x02]);

describe('API Admin Demandes Vendeur & Livreur — Étape 2.4', () => {
  let mf: Miniflare;
  let db: D1Database;
  let bucket: R2Bucket;
  let kv: KVNamespace;
  let smsProvider: CapturingSmsProvider;
  let app: ReturnType<typeof createApp>;

  const jwtSecret = 'test-nrisa-jwt-access-secret-minimum-32-chars';
  const totpKey = 'test-nrisa-totp-secret-minimum-32-chars';
  const docsKey = 'test-nrisa-docs-encryption-secret-32-chars';
  let modSecret = '';
  let finSecret = '';

  function createEnv(): EnvBindings {
    return {
      DB: db,
      DOCS_BUCKET: bucket,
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
      DOCS_ENCRYPTION_SECRET: docsKey,
      OTP_PEPPER: 'test-nrisa-otp-pepper-32-chars',
    };
  }

  async function loginUser(email: string, ip: string): Promise<string> {
    const res = await app.request(
      '/v1/auth/login',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': ip },
        body: JSON.stringify({ identifier: email, password: 'NrisaAdminReq#2026!' }),
      },
      createEnv(),
    );
    expect(res.status).toBe(200);
    return ((await res.json()) as { accessToken: string }).accessToken;
  }

  async function loginAdmin(email: string, secret: string, ip: string): Promise<string> {
    const loginRes = await app.request(
      '/v1/admin/auth/login',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': ip },
        body: JSON.stringify({ identifier: email, password: 'NrisaAdminReq#2026!' }),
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

  async function uploadKyc(token: string, docType: string, name: string, mime: string, bytes: Uint8Array) {
    const form = new FormData();
    form.append('docType', docType);
    const copy = new Uint8Array(bytes.byteLength);
    copy.set(bytes);
    form.append('file', new File([copy.buffer], name, { type: mime }));
    const res = await app.request(
      '/v1/role-requests/attachments',
      { method: 'POST', headers: { Authorization: `Bearer ${token}` }, body: form },
      createEnv(),
    );
    expect(res.status).toBe(201);
    return ((await res.json()) as { attachment: { id: string; docType: string; fileName: string } })
      .attachment;
  }

  beforeAll(async () => {
    mf = new Miniflare({
      modules: true,
      script: 'export default { fetch() { return new Response("ok"); } }',
      d1Databases: { DB: 'test-admin-role-req-db' },
      kvNamespaces: ['SETTINGS_KV'],
      r2Buckets: ['DOCS_BUCKET'],
    });
    db = await mf.getD1Database('DB');
    bucket = (await mf.getR2Bucket('DOCS_BUCKET')) as unknown as R2Bucket;
    kv = (await mf.getKVNamespace('SETTINGS_KV')) as unknown as KVNamespace;
    await applyAllMigrations(db, resolve(__dirname, '../migrations'));
    await applySqlFile(db, resolve(__dirname, '../seeds/0001_dev_seed.sql'));
  });

  afterAll(async () => {
    await mf.dispose();
  });

  beforeEach(async () => {
    smsProvider = new CapturingSmsProvider();
    app = createApp({ smsProvider });
    app.get('/v1/probe/seller-area', requireAuth, requireRole('seller'), (c) =>
      c.json({ ok: true }),
    );

    await db.exec(
      'DELETE FROM role_requests; DELETE FROM notifications; DELETE FROM admin_sessions; DELETE FROM admin_mfa_challenges; DELETE FROM admin_audit_logs; DELETE FROM rate_limit_buckets; DELETE FROM security_logs; DELETE FROM refresh_tokens; DELETE FROM users;',
    );
    await kv.delete('settings:v1:onboarding.rules');

    const pwHash = await hashPassword('NrisaAdminReq#2026!');
    modSecret = generateTotpSecret();
    finSecret = generateTotpSecret();
    const modEnc = await encryptTotpSecret(modSecret, totpKey);
    const finEnc = await encryptTotpSecret(finSecret, totpKey);

    await db
      .prepare(
        `INSERT INTO users (id, phone, email, password_hash, full_name, roles_json, admin_internal_role, country_code, preferred_locale, status, phone_verified_at, totp_secret_enc, totp_enabled, terms_accepted_at, terms_version)
         VALUES
         ('adm_mod', '+22670005001', 'mod@nrisa.bf', ?, 'Moderateur', '["client","admin"]', 'moderator', 'BF', 'fr', 'active', datetime('now'), ?, 1, datetime('now'), '2026.1'),
         ('adm_fin', '+22670005002', 'fin@nrisa.bf', ?, 'Finance', '["client","admin"]', 'finance', 'BF', 'fr', 'active', datetime('now'), ?, 1, datetime('now'), '2026.1'),
         ('usr_cand', '+22670005003', 'candidat@nrisa.bf', ?, 'Oumar Sawadogo', '["client"]', NULL, 'BF', 'fr', 'active', datetime('now'), NULL, 0, datetime('now'), '2026.1')`,
      )
      .bind(pwHash, modEnc, pwHash, finEnc, pwHash)
      .run();
  });

  it('liste, déchiffre les pièces jointes, accepte, suspend et réactive un rôle avec effet RBAC immédiat', async () => {
    const userTok = await loginUser('candidat@nrisa.bf', '196.28.50.1');

    // Candidat soumet vendeur + livreur (avec pièces chiffrées)
    const sellerCreate = await app.request(
      '/v1/role-requests',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${userTok}` },
        body: JSON.stringify({
          requestedRole: 'seller',
          payload: {
            displayName: 'Librairie Faso',
            activityDescription: 'Livres scolaires et documents universitaires.',
            payoutPhone: '+22670005003',
          },
          attachments: [],
        }),
      },
      createEnv(),
    );
    expect(sellerCreate.status).toBe(201);
    const sellerReqId = ((await sellerCreate.json()) as { request: { id: string } }).request.id;

    const idAtt = await uploadKyc(userTok, 'id_card', 'cnib.jpg', 'image/jpeg', SAMPLE_JPEG);
    const licAtt = await uploadKyc(userTok, 'driver_license', 'permis.png', 'image/png', SAMPLE_PNG);

    const courierCreate = await app.request(
      '/v1/role-requests',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${userTok}` },
        body: JSON.stringify({
          requestedRole: 'courier',
          payload: {
            fullLegalName: 'Oumar Sawadogo',
            vehicleType: 'moto',
            zone: 'Ouagadougou',
            idNumber: 'B77665544',
            payoutPhone: '+22670005003',
          },
          attachments: [
            { id: idAtt.id, docType: 'id_card', fileName: 'cnib.jpg' },
            { id: licAtt.id, docType: 'driver_license', fileName: 'permis.png' },
          ],
        }),
      },
      createEnv(),
    );
    expect(courierCreate.status).toBe(201);
    const courierReqId = ((await courierCreate.json()) as { request: { id: string } }).request.id;

    // Finance est refusé (403) ; client est refusé (401)
    const finTok = await loginAdmin('fin@nrisa.bf', finSecret, '196.28.50.2');
    expect(
      (
        await app.request(
          '/v1/admin/role-requests',
          { method: 'GET', headers: { Authorization: `Bearer ${finTok}` } },
          createEnv(),
        )
      ).status,
    ).toBe(403);
    expect(
      (
        await app.request(
          '/v1/admin/role-requests',
          { method: 'GET', headers: { Authorization: `Bearer ${userTok}` } },
          createEnv(),
        )
      ).status,
    ).toBe(401);

    // Modérateur liste et déchiffre la pièce d'identité
    const modTok = await loginAdmin('mod@nrisa.bf', modSecret, '196.28.50.3');
    const listRes = await app.request(
      '/v1/admin/role-requests?status=pending',
      { method: 'GET', headers: { Authorization: `Bearer ${modTok}` } },
      createEnv(),
    );
    expect(listRes.status).toBe(200);
    const listBody = (await listRes.json()) as {
      total: number;
      countsByStatus: { pending: number };
    };
    expect(listBody.total).toBe(2);
    expect(listBody.countsByStatus.pending).toBe(2);

    const attRes = await app.request(
      `/v1/admin/role-requests/${courierReqId}/attachments/${idAtt.id}`,
      { method: 'GET', headers: { Authorization: `Bearer ${modTok}` } },
      createEnv(),
    );
    expect(attRes.status).toBe(200);
    expect(attRes.headers.get('content-type')).toBe('image/jpeg');
    const decryptedBytes = new Uint8Array(await attRes.arrayBuffer());
    expect(Array.from(decryptedBytes)).toEqual(Array.from(SAMPLE_JPEG));

    // Avant validation -> vendeur bloqué 403
    expect(
      (
        await app.request(
          '/v1/probe/seller-area',
          { method: 'GET', headers: { Authorization: `Bearer ${userTok}` } },
          createEnv(),
        )
      ).status,
    ).toBe(403);

    // Modérateur accepte la demande vendeur -> vendeur immédiatement actif !
    const approveRes = await app.request(
      `/v1/admin/role-requests/${sellerReqId}/approve`,
      { method: 'POST', headers: { Authorization: `Bearer ${modTok}` } },
      createEnv(),
    );
    expect(approveRes.status).toBe(200);
    expect(((await approveRes.json()) as { request: { status: string } }).request.status).toBe(
      'approved',
    );

    expect(
      (
        await app.request(
          '/v1/probe/seller-area',
          { method: 'GET', headers: { Authorization: `Bearer ${userTok}` } },
          createEnv(),
        )
      ).status,
    ).toBe(200);

    // Refus livreur sans motif -> 400, puis refus avec motif -> 200 rejected
    const badReject = await app.request(
      `/v1/admin/role-requests/${courierReqId}/reject`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${modTok}` },
        body: JSON.stringify({ reason: 'non' }),
      },
      createEnv(),
    );
    expect(badReject.status).toBe(400);

    const okReject = await app.request(
      `/v1/admin/role-requests/${courierReqId}/reject`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${modTok}` },
        body: JSON.stringify({ reason: 'Photo de permis floue, merci de renvoyer.' }),
      },
      createEnv(),
    );
    expect(okReject.status).toBe(200);
    expect(
      ((await okReject.json()) as { request: { status: string; rejectionReason: string } })
        .request,
    ).toMatchObject({
      status: 'rejected',
      rejectionReason: 'Photo de permis floue, merci de renvoyer.',
    });

    // Suspension du vendeur -> rôle retiré immédiatement !
    const suspendRes = await app.request(
      `/v1/admin/role-requests/${sellerReqId}/suspend`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${modTok}` },
        body: JSON.stringify({ reason: 'Vérification complémentaire requise.' }),
      },
      createEnv(),
    );
    expect(suspendRes.status).toBe(200);

    expect(
      (
        await app.request(
          '/v1/probe/seller-area',
          { method: 'GET', headers: { Authorization: `Bearer ${userTok}` } },
          createEnv(),
        )
      ).status,
    ).toBe(403);

    // Réactivation du vendeur suspendu -> repasse à approved + 200
    const reactivateRes = await app.request(
      `/v1/admin/role-requests/${sellerReqId}/approve`,
      { method: 'POST', headers: { Authorization: `Bearer ${modTok}` } },
      createEnv(),
    );
    expect(reactivateRes.status).toBe(200);
    expect(
      (
        await app.request(
          '/v1/probe/seller-area',
          { method: 'GET', headers: { Authorization: `Bearer ${userTok}` } },
          createEnv(),
        )
      ).status,
    ).toBe(200);

    // Filtres invalides, filtres combinés, 404 et transitions invalides (409)
    expect(
      (
        await app.request(
          '/v1/admin/role-requests?status=unknown',
          { method: 'GET', headers: { Authorization: `Bearer ${modTok}` } },
          createEnv(),
        )
      ).status,
    ).toBe(400);
    expect(
      (
        await app.request(
          '/v1/admin/role-requests?role=admin',
          { method: 'GET', headers: { Authorization: `Bearer ${modTok}` } },
          createEnv(),
        )
      ).status,
    ).toBe(400);
    expect(
      (
        await app.request(
          '/v1/admin/role-requests?limit=abc',
          { method: 'GET', headers: { Authorization: `Bearer ${modTok}` } },
          createEnv(),
        )
      ).status,
    ).toBe(400);

    const filteredRes = await app.request(
      '/v1/admin/role-requests?status=approved&role=seller&limit=5&offset=0',
      { method: 'GET', headers: { Authorization: `Bearer ${modTok}` } },
      createEnv(),
    );
    expect(filteredRes.status).toBe(200);
    expect(((await filteredRes.json()) as { total: number }).total).toBe(1);

    expect(
      (
        await app.request(
          '/v1/admin/role-requests/missing-req/attachments/missing-att',
          { method: 'GET', headers: { Authorization: `Bearer ${modTok}` } },
          createEnv(),
        )
      ).status,
    ).toBe(404);
    expect(
      (
        await app.request(
          `/v1/admin/role-requests/${courierReqId}/attachments/missing-att`,
          { method: 'GET', headers: { Authorization: `Bearer ${modTok}` } },
          createEnv(),
        )
      ).status,
    ).toBe(404);

    // Re-accepter une demande déjà approuvée ou accepter une demande refusée -> 409
    expect(
      (
        await app.request(
          `/v1/admin/role-requests/${sellerReqId}/approve`,
          { method: 'POST', headers: { Authorization: `Bearer ${modTok}` } },
          createEnv(),
        )
      ).status,
    ).toBe(409);
    expect(
      (
        await app.request(
          `/v1/admin/role-requests/${courierReqId}/approve`,
          { method: 'POST', headers: { Authorization: `Bearer ${modTok}` } },
          createEnv(),
        )
      ).status,
    ).toBe(409);

    // Refuser/suspendre dans un état invalide ou JSON malformé -> 409 / 400 / 404
    expect(
      (
        await app.request(
          `/v1/admin/role-requests/${sellerReqId}/reject`,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${modTok}` },
            body: '{invalid-json',
          },
          createEnv(),
        )
      ).status,
    ).toBe(400);
    expect(
      (
        await app.request(
          `/v1/admin/role-requests/${sellerReqId}/reject`,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${modTok}` },
            body: JSON.stringify({ reason: 'Demande déjà validée précédemment.' }),
          },
          createEnv(),
        )
      ).status,
    ).toBe(409);
    expect(
      (
        await app.request(
          `/v1/admin/role-requests/${courierReqId}/suspend`,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${modTok}` },
            body: JSON.stringify({ reason: 'Impossible de suspendre un refus.' }),
          },
          createEnv(),
        )
      ).status,
    ).toBe(409);
    expect(
      (
        await app.request(
          '/v1/admin/role-requests/missing-req/approve',
          { method: 'POST', headers: { Authorization: `Bearer ${modTok}` } },
          createEnv(),
        )
      ).status,
    ).toBe(404);

    // Reauth périmée bloque les décisions sensibles (403 ADMIN_REAUTH_REQUIRED)
    await db
      .prepare('UPDATE admin_sessions SET last_reauth_at = ? WHERE user_id = ?')
      .bind(new Date(Date.now() - 10 * 60 * 1000).toISOString(), 'adm_mod')
      .run();

    const staleSuspend = await app.request(
      `/v1/admin/role-requests/${sellerReqId}/suspend`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${modTok}` },
        body: JSON.stringify({ reason: 'Test reauth expirée.' }),
      },
      createEnv(),
    );
    expect(staleSuspend.status).toBe(403);
    expect(((await staleSuspend.json()) as { error: { code: string } }).error.code).toBe(
      'ADMIN_REAUTH_REQUIRED',
    );
  });
});
