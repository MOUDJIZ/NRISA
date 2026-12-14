import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { Miniflare } from 'miniflare';
import { resolve } from 'node:path';
import { createApp } from '../src/app';
import { hashPassword } from '../src/lib/crypto';
import { encryptAttachmentBytes } from '../src/lib/encrypted-attachments';
import { computeTotpCode, encryptTotpSecret, generateTotpSecret } from '../src/lib/totp';
import type { EnvBindings } from '../src/types/env';
import { applyAllMigrations } from './helpers/d1';

describe("Journal des actions admin — Étape 2.5", () => {
  let mf: Miniflare;
  let db: D1Database;
  let kv: KVNamespace;
  let r2: R2Bucket;
  let app: ReturnType<typeof createApp>;

  const jwtSecret = 'test-nrisa-jwt-access-secret-minimum-32-chars';
  const totpKey = 'test-nrisa-totp-secret-minimum-32-chars';
  const docsKey = 'test-nrisa-docs-enc-secret-minimum-32-chars';

  let superSecret = '';
  let modSecret = '';
  let finSecret = '';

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
      DOCS_ENCRYPTION_SECRET: docsKey,
      OTP_PEPPER: 'test-nrisa-otp-pepper-32-chars',
    };
  }

  async function loginAdmin(email: string, secret: string, ip: string): Promise<string> {
    const loginRes = await app.request(
      '/v1/admin/auth/login',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': ip },
        body: JSON.stringify({ identifier: email, password: 'NrisaAudit#2026!' }),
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

  async function loginUser(email: string, ip: string): Promise<string> {
    const res = await app.request(
      '/v1/auth/login',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': ip },
        body: JSON.stringify({ identifier: email, password: 'NrisaAudit#2026!' }),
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
      d1Databases: { DB: 'test-audit-logs-db' },
      kvNamespaces: ['SETTINGS_KV'],
      r2Buckets: ['DOCS_BUCKET'],
    });
    db = await mf.getD1Database('DB');
    kv = (await mf.getKVNamespace('SETTINGS_KV')) as unknown as KVNamespace;
    r2 = (await mf.getR2Bucket('DOCS_BUCKET')) as unknown as R2Bucket;
    await applyAllMigrations(db, resolve(__dirname, '../migrations'));
  });

  afterAll(async () => {
    await mf.dispose();
  });

  beforeEach(async () => {
    app = createApp({
      smsProvider: { send: async () => {} },
    });

    await db.exec(
      'DELETE FROM notifications; DELETE FROM role_requests; DELETE FROM admin_sessions; DELETE FROM admin_mfa_challenges; DELETE FROM admin_audit_logs; DELETE FROM rate_limit_buckets; DELETE FROM security_logs; DELETE FROM refresh_tokens; DELETE FROM settings_history; DELETE FROM settings; DELETE FROM users;',
    );

    const pwHash = await hashPassword('NrisaAudit#2026!');

    await db
      .prepare(
        `INSERT INTO users (id, phone, email, password_hash, full_name, roles_json, country_code, preferred_locale, status, phone_verified_at, terms_accepted_at, terms_version)
         VALUES ('u_cand', '+22670003001', 'cand@nrisa.bf', ?, 'Koffi Ouedraogo', '["client"]', 'BF', 'fr', 'active', datetime('now'), datetime('now'), '2026.1')`,
      )
      .bind(pwHash)
      .run();

    superSecret = generateTotpSecret();
    modSecret = generateTotpSecret();
    finSecret = generateTotpSecret();

    for (const [id, email, phone, name, role, secret] of [
      ['adm_super', 'super@nrisa.bf', '+22670004001', 'Super Admin', 'super_admin', superSecret],
      ['adm_mod', 'mod@nrisa.bf', '+22670004002', 'Modératrice Awa', 'moderator', modSecret],
      ['adm_fin', 'fin@nrisa.bf', '+22670004003', 'Comptable Paul', 'finance', finSecret],
    ] as const) {
      const enc = await encryptTotpSecret(secret, totpKey);
      await db
        .prepare(
          `INSERT INTO users (id, phone, email, password_hash, full_name, roles_json, admin_internal_role, country_code, preferred_locale, status, phone_verified_at, totp_secret_enc, totp_enabled, terms_accepted_at, terms_version)
           VALUES (?, ?, ?, ?, ?, '["client","admin"]', ?, 'BF', 'fr', 'active', datetime('now'), ?, 1, datetime('now'), '2026.1')`,
        )
        .bind(id, phone, email, pwHash, name, role, enc)
        .run();
    }
  });

  it('journalise les actions modérateur et super-admin, filtre, résume et exporte en CSV/JSON sécurisé', async () => {
    const userTok = await loginUser('cand@nrisa.bf', '196.28.60.1');
    const modTok = await loginAdmin('mod@nrisa.bf', modSecret, '196.28.60.2');
    const finTok = await loginAdmin('fin@nrisa.bf', finSecret, '196.28.60.3');
    const superTok = await loginAdmin('super@nrisa.bf', superSecret, '196.28.60.4');

    // Créer une demande livreur avec pièce chiffrée R2
    const sampleBytes = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4]);
    const enc = await encryptAttachmentBytes(sampleBytes, docsKey);
    const r2Key = 'role-requests/u_cand/audit-id.jpg.enc';
    await r2.put(r2Key, enc);

    await db
      .prepare(
        `INSERT INTO role_requests (id, user_id, requested_role, payload_json, attachments_json, status)
         VALUES ('req_aud_1', 'u_cand', 'courier', '{"city":"Bobo-Dioulasso"}', ?, 'pending')`,
      )
      .bind(
        JSON.stringify([
          {
            id: 'att_1',
            docType: 'identity_document',
            r2Key,
            fileName: 'cni.jpg',
            mimeType: 'image/jpeg',
            sizeBytes: sampleBytes.byteLength,
            encrypted: true,
            uploadedAt: new Date().toISOString(),
          },
        ]),
      )
      .run();

    // Actions réelles du modérateur -> doivent toutes être journalisées dans admin_audit_logs
    expect(
      (
        await app.request(
          '/v1/admin/role-requests/req_aud_1/attachments/att_1',
          { method: 'GET', headers: { Authorization: `Bearer ${modTok}` } },
          createEnv(),
        )
      ).status,
    ).toBe(200);

    expect(
      (
        await app.request(
          '/v1/admin/role-requests/req_aud_1/approve',
          { method: 'POST', headers: { Authorization: `Bearer ${modTok}` } },
          createEnv(),
        )
      ).status,
    ).toBe(200);

    expect(
      (
        await app.request(
          '/v1/admin/role-requests/req_aud_1/suspend',
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${modTok}` },
            body: JSON.stringify({ reason: 'Contrôle périodique requis.' }),
          },
          createEnv(),
        )
      ).status,
    ).toBe(200);

    // Actions réelles du super_admin : modification paramètre + export sécurité
    const putSetting = await app.request(
      '/v1/admin/settings/catalog.visitor_rules',
      {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${superTok}` },
        body: JSON.stringify({ value: { summaryMaxChars: 200, maxPublicDocuments: 25 } }),
      },
      createEnv(),
    );
    expect(putSetting.status).toBe(200);

    const exportSec = await app.request(
      '/v1/admin/security-logs/export?format=json',
      { method: 'GET', headers: { Authorization: `Bearer ${superTok}` } },
      createEnv(),
    );
    expect(exportSec.status).toBe(200);

    // Injection formule CSV simulée sur une ligne d'audit pour vérifier la protection CSV
    await db
      .prepare(
        `INSERT INTO admin_audit_logs (id, admin_id, action, target_type, target_id, details_json)
         VALUES ('aud_csv_inj', 'adm_super', 'manual_note', 'ticket', '=HYPERLINK("http://evil")', '{"note":"=1+1"}')`,
      )
      .run();

    // Contrôle d'accès strict sur /v1/admin/audit-logs : visiteur/client 401, modérateur/finance 403
    expect(
      (await app.request('/v1/admin/audit-logs', { method: 'GET' }, createEnv())).status,
    ).toBe(401);
    expect(
      (
        await app.request(
          '/v1/admin/audit-logs',
          { method: 'GET', headers: { Authorization: `Bearer ${userTok}` } },
          createEnv(),
        )
      ).status,
    ).toBe(401);
    expect(
      (
        await app.request(
          '/v1/admin/audit-logs',
          { method: 'GET', headers: { Authorization: `Bearer ${modTok}` } },
          createEnv(),
        )
      ).status,
    ).toBe(403);
    expect(
      (
        await app.request(
          '/v1/admin/audit-logs',
          { method: 'GET', headers: { Authorization: `Bearer ${finTok}` } },
          createEnv(),
        )
      ).status,
    ).toBe(403);
    expect(
      (
        await app.request(
          '/v1/admin/audit-logs/export?format=csv',
          { method: 'GET', headers: { Authorization: `Bearer ${modTok}` } },
          createEnv(),
        )
      ).status,
    ).toBe(403);

    // Consultation complète par super_admin + résumé 24h
    const listAll = await app.request(
      '/v1/admin/audit-logs?limit=20&offset=0',
      { method: 'GET', headers: { Authorization: `Bearer ${superTok}` } },
      createEnv(),
    );
    expect(listAll.status).toBe(200);
    const bodyAll = (await listAll.json()) as {
      total: number;
      actions: string[];
      targetTypes: string[];
      summary24h: {
        totalActions: number;
        roleRequestActions: number;
        kycAttachmentViews: number;
        settingChanges: number;
        exports: number;
      };
      logs: Array<{
        adminId: string;
        adminInternalRole: string;
        action: string;
        targetType: string;
        targetId: string;
      }>;
    };

    expect(bodyAll.total).toBe(6);
    expect(bodyAll.summary24h).toMatchObject({
      totalActions: 6,
      roleRequestActions: 2,
      kycAttachmentViews: 1,
      settingChanges: 1,
      exports: 1,
    });
    expect(bodyAll.actions).toEqual(
      expect.arrayContaining([
        'role_request_attachment_viewed',
        'role_request_approved',
        'role_request_suspended',
        'setting_updated',
        'security_logs_exported',
      ]),
    );
    expect(bodyAll.targetTypes).toEqual(
      expect.arrayContaining(['role_request', 'setting', 'security_logs']),
    );

    // Filtres combinés par adminId + targetType + dates valides
    const fromIso = new Date(Date.now() - 60_000).toISOString();
    const toIso = new Date(Date.now() + 60_000).toISOString();
    const modFiltered = await app.request(
      `/v1/admin/audit-logs?adminId=adm_mod&targetType=role_request&action=role_request_approved&from=${encodeURIComponent(fromIso)}&to=${encodeURIComponent(toIso)}`,
      { method: 'GET', headers: { Authorization: `Bearer ${superTok}` } },
      createEnv(),
    );
    expect(modFiltered.status).toBe(200);
    const modFilteredBody = (await modFiltered.json()) as {
      total: number;
      logs: Array<{ adminFullName: string; adminInternalRole: string }>;
    };
    expect(modFilteredBody.total).toBe(1);
    expect(modFilteredBody.logs[0]).toMatchObject({
      adminFullName: 'Modératrice Awa',
      adminInternalRole: 'moderator',
    });

    // Validation des paramètres invalides -> 400
    for (const badPath of [
      '/v1/admin/audit-logs?limit=abc',
      '/v1/admin/audit-logs?action=bad!action',
      '/v1/admin/audit-logs?targetType=bad*type',
      '/v1/admin/audit-logs?adminId=adm$1',
      '/v1/admin/audit-logs?from=not-a-date',
      '/v1/admin/audit-logs/export?format=xml',
    ]) {
      const badRes = await app.request(
        badPath,
        { method: 'GET', headers: { Authorization: `Bearer ${superTok}` } },
        createEnv(),
      );
      expect(badRes.status, badPath).toBe(400);
    }

    // Export CSV avec protection anti-injection de formules + auto-journalisation audit_logs_exported
    const csvRes = await app.request(
      '/v1/admin/audit-logs/export?format=csv',
      { method: 'GET', headers: { Authorization: `Bearer ${superTok}` } },
      createEnv(),
    );
    expect(csvRes.status).toBe(200);
    expect(csvRes.headers.get('content-type')).toContain('text/csv');
    const csvText = await csvRes.text();
    expect(csvText).toContain('"\'=HYPERLINK(""http://evil"")"');

    // Export JSON + vérification que l'export lui-même est journalisé
    const jsonRes = await app.request(
      '/v1/admin/audit-logs/export?format=json&action=audit_logs_exported',
      { method: 'GET', headers: { Authorization: `Bearer ${superTok}` } },
      createEnv(),
    );
    expect(jsonRes.status).toBe(200);
    const jsonBody = (await jsonRes.json()) as {
      count: number;
      logs: Array<{ action: string }>;
    };
    expect(jsonBody.count).toBe(1);
    expect(jsonBody.logs[0]?.action).toBe('audit_logs_exported');

    // Reauth expirée bloque l'export -> 403 ADMIN_REAUTH_REQUIRED
    await db
      .prepare('UPDATE admin_sessions SET last_reauth_at = ? WHERE user_id = ?')
      .bind(new Date(Date.now() - 10 * 60 * 1000).toISOString(), 'adm_super')
      .run();

    const staleExport = await app.request(
      '/v1/admin/audit-logs/export?format=csv',
      { method: 'GET', headers: { Authorization: `Bearer ${superTok}` } },
      createEnv(),
    );
    expect(staleExport.status).toBe(403);
    expect(((await staleExport.json()) as { error: { code: string } }).error.code).toBe(
      'ADMIN_REAUTH_REQUIRED',
    );
  });
});
