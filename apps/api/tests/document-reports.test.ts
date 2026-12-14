import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { Miniflare } from 'miniflare';
import { resolve } from 'node:path';
import { createApp } from '../src/app';
import { hashPassword } from '../src/lib/crypto';
import type { SmsProvider } from '../src/lib/sms';
import { computeTotpCode, encryptTotpSecret, generateTotpSecret } from '../src/lib/totp';
import type { EnvBindings } from '../src/types/env';
import { applyAllMigrations, applySqlFile } from './helpers/d1';

describe('Signalement de contenu et retrait par l’admin (Étape 4.5)', () => {
  let mf: Miniflare;
  let db: D1Database;
  let kv: KVNamespace;
  let r2: R2Bucket;
  let app: ReturnType<typeof createApp>;
  let sentSms: Array<{ phone: string; message: string }>;
  let modSecret = '';
  let financeSecret = '';

  const jwtSecret = 'test-nrisa-jwt-access-secret-minimum-32-chars';
  const totpKey = 'test-nrisa-totp-secret-minimum-32-chars';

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

  async function loginUser(identifier: string, ip: string): Promise<string> {
    const res = await app.request(
      '/v1/auth/login',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': ip },
        body: JSON.stringify({ identifier, password: 'NrisaReport#2026!' }),
      },
      createEnv(),
    );
    expect(res.status).toBe(200);
    return ((await res.json()) as { accessToken: string }).accessToken;
  }

  async function loginAdmin(identifier: string, secret: string, ip: string): Promise<string> {
    const loginRes = await app.request(
      '/v1/admin/auth/login',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': ip },
        body: JSON.stringify({ identifier, password: 'NrisaReport#2026!' }),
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
      d1Databases: { DB: 'test-doc-reports-db' },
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
      'DELETE FROM disputes; DELETE FROM notifications; DELETE FROM admin_audit_logs; DELETE FROM security_logs; DELETE FROM admin_sessions; DELETE FROM admin_mfa_challenges; DELETE FROM refresh_tokens; DELETE FROM rate_limit_buckets; DELETE FROM document_files; DELETE FROM documents; DELETE FROM users;',
    );

    const pwHash = await hashPassword('NrisaReport#2026!');
    modSecret = generateTotpSecret();
    financeSecret = generateTotpSecret();
    const modEnc = await encryptTotpSecret(modSecret, totpKey);
    const finEnc = await encryptTotpSecret(financeSecret, totpKey);

    await db
      .prepare(
        `INSERT INTO users (id, phone, email, password_hash, full_name, roles_json, admin_internal_role, country_code, phone_verified_at, terms_accepted_at, terms_version, totp_secret_enc, totp_enabled, status)
         VALUES
           ('u_client1', '+22670004501', 'client1@nrisa.bf', ?, 'Awa Client', '["client"]', NULL, 'BF', datetime('now'), datetime('now'), '2026.1', NULL, 0, 'active'),
           ('u_client2', '+22670004502', 'client2@nrisa.bf', ?, 'Moussa Client', '["client"]', NULL, 'BF', datetime('now'), datetime('now'), '2026.1', NULL, 0, 'active'),
           ('u_seller', '+22670004503', 'seller@nrisa.bf', ?, 'Éditions Sahel', '["client","seller"]', NULL, 'BF', datetime('now'), datetime('now'), '2026.1', NULL, 0, 'active'),
           ('adm_mod', '+22670004504', 'mod@nrisa.bf', ?, 'Ousmane Mod', '["admin"]', 'moderator', 'BF', datetime('now'), datetime('now'), '2026.1', ?, 1, 'active'),
           ('adm_fin', '+22670004505', 'fin@nrisa.bf', ?, 'Salimata Finance', '["admin"]', 'finance', 'BF', datetime('now'), datetime('now'), '2026.1', ?, 1, 'active')`,
      )
      .bind(pwHash, pwHash, pwHash, pwHash, modEnc, pwHash, finEnc)
      .run();

    await db
      .prepare(
        `INSERT INTO documents (id, seller_id, title, short_summary, full_description, category, category_id, doc_type, price_amount, currency, country_code, stock_quantity, validation_status, rights_certified)
         VALUES
           ('doc_pub_1', 'u_seller', 'Manuel OHADA Contesté', 'Résumé court.', 'Description complète.', 'droit-fiscalite', 'cat_droit', 'physical', 4000, 'XOF', 'BF', 5, 'approved', 1),
           ('doc_pub_2', 'u_seller', 'Guide Fiscalité', 'Résumé court 2.', 'Description complète 2.', 'droit-fiscalite', 'cat_droit', 'physical', 3500, 'XOF', 'BF', 8, 'approved', 1),
           ('doc_pending', 'u_seller', 'Brouillon Non Publié', 'Résumé court 3.', 'Description complète 3.', 'academique', 'cat_academique', 'physical', 2000, 'XOF', 'BF', 2, 'pending', 1)`,
      )
      .run();
  });

  it('gère le signalement client (contrôles, doublons, auto-signalement) et le retrait direct par la modération', async () => {
    // 1. Visiteur -> 401
    expect(
      (
        await app.request(
          '/v1/catalog/documents/doc_pub_1/report',
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ category: 'copyright', reason: 'Contenu copié sans autorisation' }),
          },
          createEnv(),
        )
      ).status,
    ).toBe(401);

    // 2. Vendeur ne peut pas signaler son propre document -> 400
    const sellerTok = await loginUser('seller@nrisa.bf', '196.28.99.1');
    const selfRes = await app.request(
      '/v1/catalog/documents/doc_pub_1/report',
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${sellerTok}`,
        },
        body: JSON.stringify({ category: 'other', reason: 'Test auto-signalement interdit' }),
      },
      createEnv(),
    );
    expect(selfRes.status).toBe(400);
    expect(((await selfRes.json()) as { error: { code: string } }).error.code).toBe(
      'SELF_REPORT_NOT_ALLOWED',
    );

    // 3. Client signale un document non publié -> 404
    const client1Tok = await loginUser('client1@nrisa.bf', '196.28.99.2');
    expect(
      (
        await app.request(
          '/v1/catalog/documents/doc_pending/report',
          {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Authorization: `Bearer ${client1Tok}`,
            },
            body: JSON.stringify({ category: 'copyright', reason: 'Document non publié' }),
          },
          createEnv(),
        )
      ).status,
    ).toBe(404);

    // 4. Client signale le document publié -> 201
    const repRes = await app.request(
      '/v1/catalog/documents/doc_pub_1/report',
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${client1Tok}`,
        },
        body: JSON.stringify({
          category: 'copyright',
          reason: 'Reproduction intégrale d’un ouvrage protégé sans licence',
          details: 'Pages 12 à 48 identiques à l’édition officielle 2025.',
        }),
      },
      createEnv(),
    );
    expect(repRes.status).toBe(201);
    const repData = (await repRes.json()) as {
      report: { id: string; documentId: string; category: string; status: string };
    };
    expect(repData.report).toMatchObject({
      documentId: 'doc_pub_1',
      category: 'copyright',
      status: 'open',
    });

    // 5. Doublon actif par le même utilisateur -> 409
    const dupRes = await app.request(
      '/v1/catalog/documents/doc_pub_1/report',
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${client1Tok}`,
        },
        body: JSON.stringify({
          category: 'copyright',
          reason: 'Deuxième signalement en double',
        }),
      },
      createEnv(),
    );
    expect(dupRes.status).toBe(409);
    expect(((await dupRes.json()) as { error: { code: string } }).error.code).toBe(
      'REPORT_ALREADY_OPEN',
    );

    // 6. Rôle finance refusé sur /v1/admin/reports et /v1/admin/documents/:id/withdraw -> 403
    const finTok = await loginAdmin('fin@nrisa.bf', financeSecret, '196.28.99.3');
    expect(
      (
        await app.request(
          '/v1/admin/reports',
          { method: 'GET', headers: { Authorization: `Bearer ${finTok}` } },
          createEnv(),
        )
      ).status,
    ).toBe(403);
    expect(
      (
        await app.request(
          '/v1/admin/documents/doc_pub_1/withdraw',
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${finTok}` },
            body: JSON.stringify({ reason: 'Tentative finance non autorisée' }),
          },
          createEnv(),
        )
      ).status,
    ).toBe(403);

    // 7. Modérateur voit openReportsCount = 1 sur GET /v1/admin/documents
    const modTok = await loginAdmin('mod@nrisa.bf', modSecret, '196.28.99.4');
    const docsRes = await app.request(
      '/v1/admin/documents',
      { method: 'GET', headers: { Authorization: `Bearer ${modTok}` } },
      createEnv(),
    );
    expect(docsRes.status).toBe(200);
    const docsJson = (await docsRes.json()) as {
      documents: Array<{ id: string; openReportsCount: number }>;
    };
    const flaggedDoc = docsJson.documents.find((d) => d.id === 'doc_pub_1');
    expect(flaggedDoc?.openReportsCount).toBe(1);

    // 8. Reauth expirée -> 403 ADMIN_REAUTH_REQUIRED avant retrait
    await db
      .prepare("UPDATE admin_sessions SET last_reauth_at = datetime('now', '-10 minutes') WHERE user_id = 'adm_mod'")
      .run();
    const expiredReauthRes = await app.request(
      '/v1/admin/documents/doc_pub_1/withdraw',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${modTok}` },
        body: JSON.stringify({ reason: 'Violation de droits d’auteur confirmée' }),
      },
      createEnv(),
    );
    expect(expiredReauthRes.status).toBe(403);
    expect(((await expiredReauthRes.json()) as { error: { code: string } }).error.code).toBe(
      'ADMIN_REAUTH_REQUIRED',
    );

    // Restaurer reauth fraîche et exécuter le retrait
    await db
      .prepare("UPDATE admin_sessions SET last_reauth_at = datetime('now') WHERE user_id = 'adm_mod'")
      .run();

    const withdrawRes = await app.request(
      '/v1/admin/documents/doc_pub_1/withdraw',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${modTok}` },
        body: JSON.stringify({ reason: 'Atteinte aux droits d’auteur confirmée après vérification' }),
      },
      createEnv(),
    );
    expect(withdrawRes.status).toBe(200);
    const withdrawJson = (await withdrawRes.json()) as {
      document: { validationStatus: string; rejectionReason: string; openReportsCount: number };
      resolvedReportsCount: number;
    };
    expect(withdrawJson.document.validationStatus).toBe('withdrawn');
    expect(withdrawJson.document.openReportsCount).toBe(0);
    expect(withdrawJson.resolvedReportsCount).toBe(1);

    // 9. Document immédiatement masqué du catalogue public
    expect(
      (await app.request('/v1/catalog/documents/doc_pub_1', { method: 'GET' }, createEnv())).status,
    ).toBe(404);

    // 10. Vendeur bloqué s’il tente de modifier le document retiré -> 409 DOCUMENT_WITHDRAWN
    const editRes = await app.request(
      '/v1/seller/documents/doc_pub_1',
      {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${sellerTok}` },
        body: JSON.stringify({
          title: 'Nouveau titre',
          shortSummary: 'Résumé',
          fullDescription: 'Description complète suffisante.',
          category: 'droit-fiscalite',
          docType: 'physical',
          priceAmount: 4000,
          stockQuantity: 5,
          rightsCertified: true,
        }),
      },
      createEnv(),
    );
    expect(editRes.status).toBe(409);

    // 11. Notifications vendeur (SMS + in_app), rapporteur (in_app), et audit admin
    expect(sentSms.some((s) => s.phone === '+22670004503' && s.message.includes('retiré'))).toBe(
      true,
    );
    const reporterNotif = await db
      .prepare("SELECT title FROM notifications WHERE user_id = 'u_client1' LIMIT 1")
      .first<{ title: string }>();
    expect(reporterNotif?.title).toBe('Signalement traité');

    const audit = await db
      .prepare("SELECT action, target_id FROM admin_audit_logs WHERE action = 'document_withdrawn'")
      .first<{ action: string; target_id: string }>();
    expect(audit).toEqual({ action: 'document_withdrawn', target_id: 'doc_pub_1' });
  });

  it('permet de traiter la file des signalements (classer sans suite ou résoudre avec retrait du document)', async () => {
    const client1Tok = await loginUser('client1@nrisa.bf', '196.28.99.10');
    const client2Tok = await loginUser('client2@nrisa.bf', '196.28.99.11');
    const modTok = await loginAdmin('mod@nrisa.bf', modSecret, '196.28.99.12');

    // Deux signalements : un sur doc_pub_1 (à classer sans suite) et un sur doc_pub_2 (à résoudre avec retrait)
    const r1 = (await (
      await app.request(
        '/v1/catalog/documents/doc_pub_1/report',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${client1Tok}` },
          body: JSON.stringify({ category: 'misleading', reason: 'Prix estimé trop élevé' }),
        },
        createEnv(),
      )
    ).json()) as { report: { id: string } };

    const r2 = (await (
      await app.request(
        '/v1/catalog/documents/doc_pub_2/report',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${client2Tok}` },
          body: JSON.stringify({
            category: 'illegal_content',
            reason: 'Contenu interdit détecté dans le document',
          }),
        },
        createEnv(),
      )
    ).json()) as { report: { id: string } };

    // Liste admin des signalements ouverts
    const listRes = await app.request(
      '/v1/admin/reports?status=open',
      { method: 'GET', headers: { Authorization: `Bearer ${modTok}` } },
      createEnv(),
    );
    expect(listRes.status).toBe(200);
    const listJson = (await listRes.json()) as {
      total: number;
      countsByStatus: { open: number; resolved: number; dismissed: number };
    };
    expect(listJson.total).toBe(2);
    expect(listJson.countsByStatus.open).toBe(2);

    // 1. Classer sans suite r1 -> doc_pub_1 reste publié
    const dismissRes = await app.request(
      `/v1/admin/reports/${r1.report.id}/dismiss`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${modTok}` },
        body: JSON.stringify({ note: 'Le prix est librement fixé par le vendeur, aucune infraction.' }),
      },
      createEnv(),
    );
    expect(dismissRes.status).toBe(200);
    expect(((await dismissRes.json()) as { report: { status: string } }).report.status).toBe(
      'dismissed',
    );
    expect(
      (await app.request('/v1/catalog/documents/doc_pub_1', { method: 'GET' }, createEnv())).status,
    ).toBe(200);

    // 2. Résoudre r2 avec withdrawDocument: true -> doc_pub_2 retiré du catalogue
    const resolveRes = await app.request(
      `/v1/admin/reports/${r2.report.id}/resolve`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${modTok}` },
        body: JSON.stringify({
          note: 'Contenu illicite avéré — retrait définitif du catalogue.',
          withdrawDocument: true,
        }),
      },
      createEnv(),
    );
    expect(resolveRes.status).toBe(200);
    const resolveJson = (await resolveRes.json()) as {
      report: { status: string; document: { validationStatus: string } };
      documentWithdrawn: boolean;
    };
    expect(resolveJson.documentWithdrawn).toBe(true);
    expect(resolveJson.report.status).toBe('resolved');
    expect(resolveJson.report.document.validationStatus).toBe('withdrawn');

    expect(
      (await app.request('/v1/catalog/documents/doc_pub_2', { method: 'GET' }, createEnv())).status,
    ).toBe(404);
  });
});
