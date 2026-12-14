import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { Miniflare } from 'miniflare';
import { resolve } from 'node:path';
import { createApp } from '../src/app';
import { hashPassword } from '../src/lib/crypto';
import type { SmsProvider } from '../src/lib/sms';
import { computeTotpCode, encryptTotpSecret, generateTotpSecret } from '../src/lib/totp';
import type { EnvBindings } from '../src/types/env';
import { applyAllMigrations, applySqlFile } from './helpers/d1';

const PNG_MAGIC = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);
const PDF_BYTES = new TextEncoder().encode(
  '%PDF-1.7\n1 0 obj << /Type /Page >> endobj\n2 0 obj << /Type /Page >> endobj\n%%EOF\n',
);

describe('Modération Admin des documents vendeurs — Étape 4.3', () => {
  let mf: Miniflare;
  let db: D1Database;
  let kv: KVNamespace;
  let r2: R2Bucket;
  let app: ReturnType<typeof createApp>;
  let sentSms: Array<{ phone: string; message: string }>;

  const jwtSecret = 'test-nrisa-jwt-access-secret-minimum-32-chars';
  const totpKey = 'test-nrisa-totp-secret-minimum-32-chars';
  let modSecret = '';
  let financeSecret = '';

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

  async function loginAdmin(identifier: string, secret: string, ip: string): Promise<string> {
    const loginRes = await app.request(
      '/v1/admin/auth/login',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': ip },
        body: JSON.stringify({ identifier, password: 'NrisaModDoc#2026!' }),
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
      d1Databases: { DB: 'test-admin-docs-db' },
      kvNamespaces: ['SETTINGS_KV'],
      r2Buckets: ['DOCS_BUCKET'],
    });
    db = await mf.getD1Database('DB');
    kv = (await mf.getKVNamespace('SETTINGS_KV')) as unknown as KVNamespace;
    r2 = (await mf.getR2Bucket('DOCS_BUCKET')) as unknown as R2Bucket;
    await applyAllMigrations(db, resolve(__dirname, '../migrations'));
    await applySqlFile(db, resolve(__dirname, '../seeds/0001_dev_seed.sql'));
  });

  afterAll(async () => {
    await mf.dispose();
  });

  beforeEach(async () => {
    sentSms = [];
    const smsProvider: SmsProvider = {
      async send(message) {
        sentSms.push({ phone: message.to, message: message.body });
      },
    };
    app = createApp({ smsProvider });

    await db.exec(
      'DELETE FROM notifications; DELETE FROM document_files; DELETE FROM documents; DELETE FROM admin_sessions; DELETE FROM admin_mfa_challenges; DELETE FROM admin_audit_logs; DELETE FROM rate_limit_buckets; DELETE FROM security_logs; DELETE FROM refresh_tokens; DELETE FROM settings_history; DELETE FROM settings; DELETE FROM users;',
    );
    await applySqlFile(db, resolve(__dirname, '../seeds/0001_dev_seed.sql'));

    const pwHash = await hashPassword('NrisaModDoc#2026!');
    modSecret = generateTotpSecret();
    financeSecret = generateTotpSecret();
    const modEnc = await encryptTotpSecret(modSecret, totpKey);
    const finEnc = await encryptTotpSecret(financeSecret, totpKey);

    await db
      .prepare(
        `INSERT INTO users (id, phone, email, password_hash, full_name, roles_json, admin_internal_role, totp_secret_enc, totp_enabled, country_code, phone_verified_at, terms_accepted_at, terms_version, status)
         VALUES
           ('adm_mod', '+22670002001', 'mod@nrisa.bf', ?, 'Ousmane Modérateur', '["client","admin"]', 'moderator', ?, 1, 'BF', datetime('now'), datetime('now'), '2026.1', 'active'),
           ('adm_fin', '+22670002002', 'finance@nrisa.bf', ?, 'Fatou Finance', '["client","admin"]', 'finance', ?, 1, 'BF', datetime('now'), datetime('now'), '2026.1', 'active'),
           ('u_seller', '+22670002003', 'seller@nrisa.bf', ?, 'Éditions Faso', '["client","seller"]', NULL, NULL, 0, 'BF', datetime('now'), datetime('now'), '2026.1', 'active')`,
      )
      .bind(pwHash, modEnc, pwHash, finEnc, pwHash)
      .run();

    await r2.put('covers/u_seller/doc_dig_ready/c1.png', PNG_MAGIC, {
      httpMetadata: { contentType: 'image/png' },
    });
    await r2.put('digital/u_seller/doc_dig_ready/f1.pdf', PDF_BYTES, {
      httpMetadata: { contentType: 'application/pdf' },
    });

    await db
      .prepare(
        `INSERT INTO documents (id, seller_id, title, short_summary, full_description, category, category_id, doc_type, price_amount, currency, country_code, cover_r2_key, stock_quantity, validation_status, rights_certified)
         VALUES
           ('doc_dig_ready', 'u_seller', 'Droit Commercial PDF', 'Résumé du manuel PDF complet.', 'Description complète du manuel PDF de droit commercial.', 'droit-fiscalite', 'cat_droit', 'digital', 4000, 'XOF', 'BF', 'covers/u_seller/doc_dig_ready/c1.png', 0, 'pending', 1),
           ('doc_dig_nofile', 'u_seller', 'Cours sans PDF', 'Résumé du document numérique sans fichier.', 'Description complète du document numérique encore sans PDF.', 'informatique-tech', 'cat_tech', 'digital', 3000, 'XOF', 'BF', NULL, 0, 'pending', 1),
           ('doc_phys_pending', 'u_seller', 'Annales Physique', 'Recueil physique prêt à livrer.', 'Description complète du recueil physique pour examens.', 'concours-examens', 'cat_concours', 'physical', 5500, 'XOF', 'BF', NULL, 10, 'pending', 1)`,
      )
      .run();

    await db
      .prepare(
        `INSERT INTO document_files (id, document_id, r2_key, mime_type, file_size_bytes, page_count, sha256_checksum)
         VALUES ('file_1', 'doc_dig_ready', 'digital/u_seller/doc_dig_ready/f1.pdf', 'application/pdf', ?, 2, ?)`,
      )
      .bind(PDF_BYTES.byteLength, 'a'.repeat(64))
      .run();
  });

  it('applique RBAC strict (finance 403, non-admin 401, moderator 200), liste/filtre et inspecte couverture + PDF avec audit', async () => {
    expect(
      (await app.request('/v1/admin/documents', { method: 'GET' }, createEnv())).status,
    ).toBe(401);

    const finTok = await loginAdmin('finance@nrisa.bf', financeSecret, '196.28.91.1');
    expect(
      (
        await app.request(
          '/v1/admin/documents',
          { method: 'GET', headers: { Authorization: `Bearer ${finTok}` } },
          createEnv(),
        )
      ).status,
    ).toBe(403);

    const modTok = await loginAdmin('mod@nrisa.bf', modSecret, '196.28.91.2');
    const listRes = await app.request(
      '/v1/admin/documents?status=pending&q=Commercial',
      { method: 'GET', headers: { Authorization: `Bearer ${modTok}` } },
      createEnv(),
    );
    expect(listRes.status).toBe(200);
    const listBody = (await listRes.json()) as {
      total: number;
      documents: Array<{ id: string; digitalFile: { pageCount: number } | null }>;
      countsByStatus: { pending: number };
      salesRules: { requireDocumentApproval: boolean };
    };
    expect(listBody.total).toBe(1);
    expect(listBody.documents[0]?.id).toBe('doc_dig_ready');
    expect(listBody.documents[0]?.digitalFile?.pageCount).toBe(2);
    expect(listBody.countsByStatus.pending).toBe(3);
    expect(listBody.salesRules.requireDocumentApproval).toBe(true);

    // Détail, couverture et inspection PDF privé (journalisée)
    expect(
      (
        await app.request(
          '/v1/admin/documents/doc_dig_ready',
          { method: 'GET', headers: { Authorization: `Bearer ${modTok}` } },
          createEnv(),
        )
      ).status,
    ).toBe(200);

    const coverRes = await app.request(
      '/v1/admin/documents/doc_dig_ready/cover',
      { method: 'GET', headers: { Authorization: `Bearer ${modTok}` } },
      createEnv(),
    );
    expect(coverRes.status).toBe(200);
    expect(coverRes.headers.get('content-type')).toBe('image/png');

    const pdfRes = await app.request(
      '/v1/admin/documents/doc_dig_ready/file',
      { method: 'GET', headers: { Authorization: `Bearer ${modTok}` } },
      createEnv(),
    );
    expect(pdfRes.status).toBe(200);
    expect(pdfRes.headers.get('content-type')).toBe('application/pdf');

    const auditRow = await db
      .prepare(
        "SELECT action, target_id FROM admin_audit_logs WHERE action = 'document_digital_file_viewed'",
      )
      .first<{ action: string; target_id: string }>();
    expect(auditRow).toEqual({
      action: 'document_digital_file_viewed',
      target_id: 'doc_dig_ready',
    });
  });

  it('approuve et publie dans le catalogue, bloque numérique sans PDF, refuse avec motif obligatoire et vérifie reauth', async () => {
    const modTok = await loginAdmin('mod@nrisa.bf', modSecret, '196.28.91.3');

    // 1. Numérique sans PDF -> 409 DIGITAL_FILE_REQUIRED
    const blockedApprove = await app.request(
      '/v1/admin/documents/doc_dig_nofile/approve',
      { method: 'POST', headers: { Authorization: `Bearer ${modTok}` } },
      createEnv(),
    );
    expect(blockedApprove.status).toBe(409);

    // 2. Approbation d'un document numérique avec PDF -> publié immédiatement dans /v1/catalog/documents
    const approveRes = await app.request(
      '/v1/admin/documents/doc_dig_ready/approve',
      { method: 'POST', headers: { Authorization: `Bearer ${modTok}` } },
      createEnv(),
    );
    expect(approveRes.status).toBe(200);
    expect(
      ((await approveRes.json()) as { document: { validationStatus: string } }).document
        .validationStatus,
    ).toBe('approved');

    const publicCatalog = await app.request('/v1/catalog/documents', { method: 'GET' }, createEnv());
    expect(publicCatalog.status).toBe(200);
    expect(
      ((await publicCatalog.json()) as { documents: Array<{ id: string }> }).documents.map(
        (d) => d.id,
      ),
    ).toEqual(['doc_dig_ready']);

    // Double approbation -> 409
    expect(
      (
        await app.request(
          '/v1/admin/documents/doc_dig_ready/approve',
          { method: 'POST', headers: { Authorization: `Bearer ${modTok}` } },
          createEnv(),
        )
      ).status,
    ).toBe(409);

    // 3. Refus avec motif trop court -> 400
    expect(
      (
        await app.request(
          '/v1/admin/documents/doc_phys_pending/reject',
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${modTok}` },
            body: JSON.stringify({ reason: 'non' }),
          },
          createEnv(),
        )
      ).status,
    ).toBe(400);

    // 4. Refus valide avec motif -> enregistré + notification in-app & SMS + audit
    const rejectRes = await app.request(
      '/v1/admin/documents/doc_phys_pending/reject',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${modTok}` },
        body: JSON.stringify({ reason: 'Résumé incomplet et couverture manquante.' }),
      },
      createEnv(),
    );
    expect(rejectRes.status).toBe(200);
    expect(
      (
        (await rejectRes.json()) as {
          document: { validationStatus: string; rejectionReason: string };
        }
      ).document,
    ).toMatchObject({
      validationStatus: 'rejected',
      rejectionReason: 'Résumé incomplet et couverture manquante.',
    });
    expect(sentSms.length).toBe(2);
    expect(sentSms[1]?.message).toContain('Résumé incomplet');

    // 5. Re-confirmation expirée -> 403 ADMIN_REAUTH_REQUIRED
    await db
      .prepare("UPDATE admin_sessions SET last_reauth_at = datetime('now', '-10 minutes')")
      .run();
    const expiredReauth = await app.request(
      '/v1/admin/documents/doc_phys_pending/approve',
      { method: 'POST', headers: { Authorization: `Bearer ${modTok}` } },
      createEnv(),
    );
    expect(expiredReauth.status).toBe(403);
    expect(
      ((await expiredReauth.json()) as { error: { code: string } }).error.code,
    ).toBe('ADMIN_REAUTH_REQUIRED');
  });
});
