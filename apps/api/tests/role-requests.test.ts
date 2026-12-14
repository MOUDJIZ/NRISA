import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { Miniflare } from 'miniflare';
import { resolve } from 'node:path';
import { createApp } from '../src/app';
import { hashPassword } from '../src/lib/crypto';
import { decryptAttachmentBytes } from '../src/lib/encrypted-attachments';
import type { SmsMessage, SmsProvider } from '../src/lib/sms';
import type { EnvBindings } from '../src/types/env';
import { applyAllMigrations, applySqlFile } from './helpers/d1';

class CapturingSmsProvider implements SmsProvider {
  public readonly sent: SmsMessage[] = [];
  async send(message: SmsMessage): Promise<void> {
    this.sent.push(message);
  }
}

const SAMPLE_JPEG_BYTES = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46]);
const SAMPLE_PNG_BYTES = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x01, 0x02]);

describe('API Demandes Vendeur & Livreur — Étape 2.3', () => {
  let mf: Miniflare;
  let db: D1Database;
  let bucket: R2Bucket;
  let kv: KVNamespace;
  let smsProvider: CapturingSmsProvider;
  let app: ReturnType<typeof createApp>;

  const jwtSecret = 'test-nrisa-jwt-access-secret-minimum-32-chars';
  const docsKey = 'test-nrisa-docs-encryption-secret-32-chars';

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
      DOCS_ENCRYPTION_SECRET: docsKey,
      OTP_PEPPER: 'test-nrisa-otp-pepper-32-chars',
    };
  }

  async function loginAs(email: string, ip: string): Promise<string> {
    const res = await app.request(
      '/v1/auth/login',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': ip },
        body: JSON.stringify({ identifier: email, password: 'NrisaRoleReq#2026!' }),
      },
      createEnv(),
    );
    expect(res.status).toBe(200);
    return ((await res.json()) as { accessToken: string }).accessToken;
  }

  async function uploadKycDoc(
    token: string,
    docType: string,
    fileName: string,
    mimeType: string,
    bytes: Uint8Array,
  ) {
    const form = new FormData();
    form.append('docType', docType);
    const copy = new Uint8Array(bytes.byteLength);
    copy.set(bytes);
    form.append('file', new File([copy.buffer], fileName, { type: mimeType }));

    return app.request(
      '/v1/role-requests/attachments',
      {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}` },
        body: form,
      },
      createEnv(),
    );
  }

  beforeAll(async () => {
    mf = new Miniflare({
      modules: true,
      script: 'export default { fetch() { return new Response("ok"); } }',
      d1Databases: { DB: 'test-role-req-db' },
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
    await db.exec(
      'DELETE FROM role_requests; DELETE FROM notifications; DELETE FROM rate_limit_buckets; DELETE FROM security_logs; DELETE FROM refresh_tokens; DELETE FROM users;',
    );
    await kv.delete('settings:v1:onboarding.rules');
    await db
      .prepare(
        `UPDATE settings SET value_json = default_value_json WHERE setting_key = 'onboarding.rules'`,
      )
      .run();

    const pwHash = await hashPassword('NrisaRoleReq#2026!');
    await db
      .prepare(
        `INSERT INTO users (id, phone, email, password_hash, full_name, roles_json, country_code, preferred_locale, status, phone_verified_at, terms_accepted_at, terms_version)
         VALUES
         ('usr_a', '+22670004001', 'alice@nrisa.bf', ?, 'Alice Zongo', '["client"]', 'BF', 'fr', 'active', datetime('now'), datetime('now'), '2026.1'),
         ('usr_b', '+22670004002', 'bob@nrisa.bf', ?, 'Bob Sanogo', '["client"]', 'BF', 'fr', 'active', datetime('now'), datetime('now'), '2026.1')`,
      )
      .bind(pwHash, pwHash)
      .run();
  });

  it('chiffre les pièces justificatives dans R2 et bloque les faux fichiers ou formats interdits', async () => {
    const token = await loginAs('alice@nrisa.bf', '196.28.40.1');

    // Extension/MIME non autorisé
    const badMime = await uploadKycDoc(
      token,
      'id_card',
      'malware.exe',
      'application/x-msdownload',
      new Uint8Array([0x4d, 0x5a, 0x90, 0x00]),
    );
    expect(badMime.status).toBe(400);

    // Faux JPEG (contenu texte déguisé en image/jpeg)
    const fakeJpeg = await uploadKycDoc(
      token,
      'id_card',
      'fake.jpg',
      'image/jpeg',
      new TextEncoder().encode('<script>alert(1)</script>'),
    );
    expect(fakeJpeg.status).toBe(400);

    // Vrai JPEG -> stocké chiffré dans R2 et déchiffrable exactement
    const okRes = await uploadKycDoc(token, 'id_card', 'cnib.jpg', 'image/jpeg', SAMPLE_JPEG_BYTES);
    expect(okRes.status).toBe(201);
    const { attachment } = (await okRes.json()) as {
      attachment: { id: string; docType: string; encrypted: boolean; sizeBytes: number };
    };
    expect(attachment.encrypted).toBe(true);
    expect(attachment.sizeBytes).toBe(SAMPLE_JPEG_BYTES.byteLength);

    const r2Obj = await bucket.get(`kyc/usr_a/${attachment.id}.enc`);
    expect(r2Obj).not.toBeNull();
    const rawR2Bytes = new Uint8Array(await r2Obj!.arrayBuffer());
    // Les octets en clair ne doivent pas correspondre au binaire brut stocké sur R2
    expect(Array.from(rawR2Bytes)).not.toEqual(Array.from(SAMPLE_JPEG_BYTES));
    const decrypted = await decryptAttachmentBytes(rawR2Bytes, docsKey);
    expect(Array.from(decrypted)).toEqual(Array.from(SAMPLE_JPEG_BYTES));
  });

  it('gère le formulaire vendeur + livreur cumulatif, la protection IDOR et les notifications', async () => {
    const aliceTok = await loginAs('alice@nrisa.bf', '196.28.40.10');
    const bobTok = await loginAs('bob@nrisa.bf', '196.28.40.11');

    const reqRes = await app.request(
      '/v1/role-requests/requirements',
      { method: 'GET', headers: { Authorization: `Bearer ${aliceTok}` } },
      createEnv(),
    );
    expect(reqRes.status).toBe(200);
    const reqBody = (await reqRes.json()) as {
      rules: { sellerApproval: string; courierApproval: string; requiredCourierDocs: string[] };
    };
    expect(reqBody.rules.requiredCourierDocs).toEqual(['id_card', 'driver_license']);

    // 1. Alice soumet une demande vendeur
    const sellerSubmit = await app.request(
      '/v1/role-requests',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${aliceTok}` },
        body: JSON.stringify({
          requestedRole: 'seller',
          payload: {
            displayName: 'Éditions Faso',
            activityDescription: 'Manuels scolaires et guides juridiques du Burkina Faso.',
            payoutPhone: '70 00 40 01',
          },
          attachments: [],
        }),
      },
      createEnv(),
    );
    expect(sellerSubmit.status).toBe(201);
    const sellerBody = (await sellerSubmit.json()) as {
      request: { id: string; requestedRole: string; status: string };
    };
    expect(sellerBody.request.status).toBe('pending');

    // Doublon vendeur bloqué (409)
    const dupSeller = await app.request(
      '/v1/role-requests',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${aliceTok}` },
        body: JSON.stringify({
          requestedRole: 'seller',
          payload: {
            displayName: 'Éditions Faso',
            activityDescription: 'Deuxième demande identique interdite.',
            payoutPhone: '+22670004001',
          },
          attachments: [],
        }),
      },
      createEnv(),
    );
    expect(dupSeller.status).toBe(409);

    // 2. Alice tente de devenir livreur sans pièces obligatoires -> 400
    const courierMissingDocs = await app.request(
      '/v1/role-requests',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${aliceTok}` },
        body: JSON.stringify({
          requestedRole: 'courier',
          payload: {
            fullLegalName: 'Alice Zongo',
            vehicleType: 'moto',
            zone: 'Ouagadougou',
            idNumber: 'B99887766',
            payoutPhone: '+22670004001',
          },
          attachments: [],
        }),
      },
      createEnv(),
    );
    expect(courierMissingDocs.status).toBe(400);

    // Alice upload ses 2 pièces (CNIB + Permis)
    const idUploadJson = (await (
      await uploadKycDoc(aliceTok, 'id_card', 'cnib.jpg', 'image/jpeg', SAMPLE_JPEG_BYTES)
    ).json()) as { attachment: { id: string; docType: string; fileName: string } };
    const idAtt = idUploadJson.attachment;

    const licenseUploadJson = (await (
      await uploadKycDoc(aliceTok, 'driver_license', 'permis.png', 'image/png', SAMPLE_PNG_BYTES)
    ).json()) as { attachment: { id: string; docType: string; fileName: string } };
    const licenseAtt = licenseUploadJson.attachment;

    // Bob tente d'usurper la pièce d'Alice (IDOR) -> 400 ATTACHMENT_NOT_FOUND
    const idorCourier = await app.request(
      '/v1/role-requests',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${bobTok}` },
        body: JSON.stringify({
          requestedRole: 'courier',
          payload: {
            fullLegalName: 'Bob Sanogo',
            vehicleType: 'moto',
            zone: 'Bobo-Dioulasso',
            idNumber: 'B11223344',
            payoutPhone: '+22670004002',
          },
          attachments: [
            { id: idAtt.id, docType: 'id_card', fileName: 'cnib.jpg' },
            { id: licenseAtt.id, docType: 'driver_license', fileName: 'permis.png' },
          ],
        }),
      },
      createEnv(),
    );
    expect(idorCourier.status).toBe(400);

    // Alice soumet sa demande livreur complète (cumul avec demande vendeur en cours) -> 201
    const courierOk = await app.request(
      '/v1/role-requests',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${aliceTok}` },
        body: JSON.stringify({
          requestedRole: 'courier',
          payload: {
            fullLegalName: 'Alice Zongo',
            vehicleType: 'moto',
            zone: 'Ouagadougou',
            idNumber: 'B99887766',
            payoutPhone: '+22670004001',
          },
          attachments: [
            { id: idAtt.id, docType: 'id_card', fileName: 'cnib.jpg' },
            { id: licenseAtt.id, docType: 'driver_license', fileName: 'permis.png' },
          ],
        }),
      },
      createEnv(),
    );
    expect(courierOk.status).toBe(201);

    const listRes = await app.request(
      '/v1/role-requests',
      { method: 'GET', headers: { Authorization: `Bearer ${aliceTok}` } },
      createEnv(),
    );
    expect(listRes.status).toBe(200);
    const listBody = (await listRes.json()) as {
      requests: Array<{ requestedRole: string; attachments: Array<Record<string, unknown>> }>;
    };
    expect(listBody.requests).toHaveLength(2);
    // Aucun r2Key interne exposé au client
    expect(JSON.stringify(listBody)).not.toContain('r2Key');
    expect(smsProvider.sent.filter((m) => m.purpose === 'notification')).toHaveLength(2);
  });

  it("approuve automatiquement et active le rôle lorsque onboarding.rules est réglé sur 'auto'", async () => {
    await db
      .prepare(
        `UPDATE settings
         SET value_json = '{"sellerApproval":"auto","courierApproval":"manual","requiredCourierDocs":["id_card","driver_license"]}'
         WHERE setting_key = 'onboarding.rules'`,
      )
      .run();
    await kv.delete('settings:v1:onboarding.rules');

    const bobTok = await loginAs('bob@nrisa.bf', '196.28.40.20');
    const res = await app.request(
      '/v1/role-requests',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${bobTok}` },
        body: JSON.stringify({
          requestedRole: 'seller',
          payload: {
            displayName: 'Librairie Bob',
            activityDescription: 'Documents techniques et manuels universitaires.',
            payoutPhone: '+22670004002',
          },
          attachments: [],
        }),
      },
      createEnv(),
    );
    expect(res.status).toBe(201);
    const body = (await res.json()) as { request: { status: string } };
    expect(body.request.status).toBe('approved');

    const ctxRes = await app.request(
      '/v1/rbac/context',
      { method: 'GET', headers: { Authorization: `Bearer ${bobTok}` } },
      createEnv(),
    );
    const ctx = (await ctxRes.json()) as { roles: string[]; capabilities: string[] };
    expect(ctx.roles).toEqual(['client', 'seller']);
    expect(ctx.capabilities).toContain('seller:manage_documents');
  });
});
