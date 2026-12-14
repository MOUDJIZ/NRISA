import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { Miniflare } from 'miniflare';
import { resolve } from 'node:path';
import { createApp } from '../src/app';
import { hashPassword } from '../src/lib/crypto';
import { computeTotpCode, encryptTotpSecret, generateTotpSecret } from '../src/lib/totp';
import { requireAuth, requireRole } from '../src/middleware/auth';
import type { EnvBindings } from '../src/types/env';
import { applyAllMigrations } from './helpers/d1';

type ActorKey =
  | 'visitor'
  | 'client'
  | 'seller'
  | 'courier'
  | 'multi'
  | 'moderator'
  | 'finance'
  | 'super_admin';

interface EndpointCheck {
  label: string;
  method: 'GET' | 'POST' | 'PUT';
  path: string;
  body?: unknown;
  expected: Record<ActorKey, number>;
}

describe('Matrice complète des droits entre tous les rôles — Étape 2.5', () => {
  let mf: Miniflare;
  let db: D1Database;
  let kv: KVNamespace;
  let r2: R2Bucket;
  let app: ReturnType<typeof createApp>;

  const jwtSecret = 'test-nrisa-jwt-access-secret-minimum-32-chars';
  const totpKey = 'test-nrisa-totp-secret-minimum-32-chars';
  const docsKey = 'test-nrisa-docs-enc-secret-minimum-32-chars';
  const adminSecrets: Record<'super_admin' | 'moderator' | 'finance', string> = {
    super_admin: '',
    moderator: '',
    finance: '',
  };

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

  async function loginUser(email: string, ip: string): Promise<string> {
    const res = await app.request(
      '/v1/auth/login',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': ip },
        body: JSON.stringify({ identifier: email, password: 'NrisaMatrix#2026!' }),
      },
      createEnv(),
    );
    expect(res.status).toBe(200);
    return ((await res.json()) as { accessToken: string }).accessToken;
  }

  async function loginAdmin(
    email: string,
    secret: string,
    ip: string,
  ): Promise<string> {
    const loginRes = await app.request(
      '/v1/admin/auth/login',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': ip },
        body: JSON.stringify({ identifier: email, password: 'NrisaMatrix#2026!' }),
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
      d1Databases: { DB: 'test-cross-role-matrix-db' },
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

    // Routes métier d'épreuve pour valider l'étanchéité seller / courier / cumul
    app.get('/v1/probe/seller-space', requireAuth, requireRole('seller'), (c) =>
      c.json({ ok: true }),
    );
    app.get('/v1/probe/courier-space', requireAuth, requireRole('courier'), (c) =>
      c.json({ ok: true }),
    );

    await db.exec(
      'DELETE FROM notifications; DELETE FROM role_requests; DELETE FROM admin_sessions; DELETE FROM admin_mfa_challenges; DELETE FROM admin_audit_logs; DELETE FROM rate_limit_buckets; DELETE FROM security_logs; DELETE FROM refresh_tokens; DELETE FROM settings_history; DELETE FROM settings; DELETE FROM users;',
    );

    const pwHash = await hashPassword('NrisaMatrix#2026!');

    await db
      .prepare(
        `INSERT INTO users (id, phone, email, password_hash, full_name, roles_json, country_code, preferred_locale, status, phone_verified_at, terms_accepted_at, terms_version)
         VALUES
         ('u_client', '+22670010001', 'client@nrisa.bf', ?, 'Client', '["client"]', 'BF', 'fr', 'active', datetime('now'), datetime('now'), '2026.1'),
         ('u_seller', '+22670010002', 'seller@nrisa.bf', ?, 'Vendeur', '["client","seller"]', 'BF', 'fr', 'active', datetime('now'), datetime('now'), '2026.1'),
         ('u_courier', '+22670010003', 'courier@nrisa.bf', ?, 'Livreur', '["client","courier"]', 'BF', 'fr', 'active', datetime('now'), datetime('now'), '2026.1'),
         ('u_multi', '+22670010004', 'multi@nrisa.bf', ?, 'Cumul', '["client","seller","courier"]', 'BF', 'fr', 'active', datetime('now'), datetime('now'), '2026.1')`,
      )
      .bind(pwHash, pwHash, pwHash, pwHash)
      .run();

    for (const [id, email, phone, role] of [
      ['adm_super', 'super@nrisa.bf', '+22670020001', 'super_admin'],
      ['adm_mod', 'mod@nrisa.bf', '+22670020002', 'moderator'],
      ['adm_fin', 'fin@nrisa.bf', '+22670020003', 'finance'],
    ] as const) {
      const secret = generateTotpSecret();
      adminSecrets[role] = secret;
      const enc = await encryptTotpSecret(secret, totpKey);
      await db
        .prepare(
          `INSERT INTO users (id, phone, email, password_hash, full_name, roles_json, admin_internal_role, country_code, preferred_locale, status, phone_verified_at, totp_secret_enc, totp_enabled, terms_accepted_at, terms_version)
           VALUES (?, ?, ?, ?, ?, '["client","admin"]', ?, 'BF', 'fr', 'active', datetime('now'), ?, 1, datetime('now'), '2026.1')`,
        )
        .bind(id, phone, email, pwHash, `Admin ${role}`, role, enc)
        .run();
    }

    await db
      .prepare(
        `INSERT INTO role_requests (id, user_id, requested_role, payload_json, attachments_json, status)
         VALUES ('req_mat_1', 'u_client', 'seller', '{"displayName":"Librairie Faso"}', '[]', 'pending')`,
      )
      .run();
  });

  it('applique la matrice complète des droits sur toutes les routes API entre les 8 profils (visiteur à super_admin)', async () => {
    const tokens: Record<ActorKey, string | null> = {
      visitor: null,
      client: await loginUser('client@nrisa.bf', '196.28.70.1'),
      seller: await loginUser('seller@nrisa.bf', '196.28.70.2'),
      courier: await loginUser('courier@nrisa.bf', '196.28.70.3'),
      multi: await loginUser('multi@nrisa.bf', '196.28.70.4'),
      moderator: await loginAdmin('mod@nrisa.bf', adminSecrets.moderator, '196.28.70.5'),
      finance: await loginAdmin('fin@nrisa.bf', adminSecrets.finance, '196.28.70.6'),
      super_admin: await loginAdmin('super@nrisa.bf', adminSecrets.super_admin, '196.28.70.7'),
    };

    // Vérifie l'isolation stricte : JWT admin rejeté (401) sur les routes utilisateur,
    // JWT utilisateur rejeté (401) sur toutes les routes admin, et cloisonnement des rôles métier & internes.
    const matrix: EndpointCheck[] = [
      {
        label: 'Public /v1/meta',
        method: 'GET',
        path: '/v1/meta',
        expected: {
          visitor: 200,
          client: 200,
          seller: 200,
          courier: 200,
          multi: 200,
          moderator: 200,
          finance: 200,
          super_admin: 200,
        },
      },
      {
        label: 'Contexte RBAC /v1/rbac/context (visiteur vs users, JWT admin rejeté 401)',
        method: 'GET',
        path: '/v1/rbac/context',
        expected: {
          visitor: 200,
          client: 200,
          seller: 200,
          courier: 200,
          multi: 200,
          moderator: 401,
          finance: 401,
          super_admin: 401,
        },
      },
      {
        label: 'Profil mobile /v1/auth/me',
        method: 'GET',
        path: '/v1/auth/me',
        expected: {
          visitor: 401,
          client: 200,
          seller: 200,
          courier: 200,
          multi: 200,
          moderator: 401,
          finance: 401,
          super_admin: 401,
        },
      },
      {
        label: 'Demandes mobile /v1/role-requests',
        method: 'GET',
        path: '/v1/role-requests',
        expected: {
          visitor: 401,
          client: 200,
          seller: 200,
          courier: 200,
          multi: 200,
          moderator: 401,
          finance: 401,
          super_admin: 401,
        },
      },
      {
        label: 'Espace vendeur',
        method: 'GET',
        path: '/v1/probe/seller-space',
        expected: {
          visitor: 401,
          client: 403,
          seller: 200,
          courier: 403,
          multi: 200,
          moderator: 401,
          finance: 401,
          super_admin: 401,
        },
      },
      {
        label: 'Espace livreur',
        method: 'GET',
        path: '/v1/probe/courier-space',
        expected: {
          visitor: 401,
          client: 403,
          seller: 403,
          courier: 200,
          multi: 200,
          moderator: 401,
          finance: 401,
          super_admin: 401,
        },
      },
      {
        label: 'Session admin /v1/admin/auth/me',
        method: 'GET',
        path: '/v1/admin/auth/me',
        expected: {
          visitor: 401,
          client: 401,
          seller: 401,
          courier: 401,
          multi: 401,
          moderator: 200,
          finance: 200,
          super_admin: 200,
        },
      },
      {
        label: 'Admin liste demandes /v1/admin/role-requests',
        method: 'GET',
        path: '/v1/admin/role-requests',
        expected: {
          visitor: 401,
          client: 401,
          seller: 401,
          courier: 401,
          multi: 401,
          moderator: 200,
          finance: 403,
          super_admin: 200,
        },
      },
      {
        label: 'Admin paramètres GET /v1/admin/settings',
        method: 'GET',
        path: '/v1/admin/settings',
        expected: {
          visitor: 401,
          client: 401,
          seller: 401,
          courier: 401,
          multi: 401,
          moderator: 403,
          finance: 403,
          super_admin: 200,
        },
      },
      {
        label: 'Admin modification paramètre PUT /v1/admin/settings/catalog.visitor_rules',
        method: 'PUT',
        path: '/v1/admin/settings/catalog.visitor_rules',
        body: { value: { summaryMaxChars: 180, maxPublicDocuments: 15 } },
        expected: {
          visitor: 401,
          client: 401,
          seller: 401,
          courier: 401,
          multi: 401,
          moderator: 403,
          finance: 403,
          super_admin: 200,
        },
      },
      {
        label: 'Admin journal de sécurité GET /v1/admin/security-logs',
        method: 'GET',
        path: '/v1/admin/security-logs',
        expected: {
          visitor: 401,
          client: 401,
          seller: 401,
          courier: 401,
          multi: 401,
          moderator: 403,
          finance: 403,
          super_admin: 200,
        },
      },
      {
        label: 'Admin journal des actions admin GET /v1/admin/audit-logs',
        method: 'GET',
        path: '/v1/admin/audit-logs',
        expected: {
          visitor: 401,
          client: 401,
          seller: 401,
          courier: 401,
          multi: 401,
          moderator: 403,
          finance: 403,
          super_admin: 200,
        },
      },
      {
        label: 'Admin export journal admin GET /v1/admin/audit-logs/export',
        method: 'GET',
        path: '/v1/admin/audit-logs/export?format=csv',
        expected: {
          visitor: 401,
          client: 401,
          seller: 401,
          courier: 401,
          multi: 401,
          moderator: 403,
          finance: 403,
          super_admin: 200,
        },
      },
    ];

    const actors = Object.keys(tokens) as ActorKey[];
    for (const check of matrix) {
      for (const actor of actors) {
        const tok = tokens[actor];
        const headers: Record<string, string> = {};
        if (tok) headers.Authorization = `Bearer ${tok}`;
        if (check.body !== undefined) headers['Content-Type'] = 'application/json';

        const res = await app.request(
          check.path,
          {
            method: check.method,
            headers,
            ...(check.body !== undefined ? { body: JSON.stringify(check.body) } : {}),
          },
          createEnv(),
        );
        expect(res.status, `${check.label} par [${actor}]`).toBe(check.expected[actor]);
      }
    }
  });

  it('garantit l’isolation horizontale entre clients et la traçabilité complète dans le journal admin après promotion/suspension', async () => {
    const clientTok = await loginUser('client@nrisa.bf', '196.28.71.1');
    const sellerTok = await loginUser('seller@nrisa.bf', '196.28.71.2');
    const modTok = await loginAdmin('mod@nrisa.bf', adminSecrets.moderator, '196.28.71.3');
    const superTok = await loginAdmin('super@nrisa.bf', adminSecrets.super_admin, '196.28.71.4');

    // Isolation horizontale : seller@nrisa.bf ne voit pas les demandes de client@nrisa.bf
    const sellerRequestsRes = await app.request(
      '/v1/role-requests',
      { method: 'GET', headers: { Authorization: `Bearer ${sellerTok}` } },
      createEnv(),
    );
    expect(sellerRequestsRes.status).toBe(200);
    const sellerReqBody = (await sellerRequestsRes.json()) as {
      requests: Array<{ id: string }>;
    };
    expect(sellerReqBody.requests.some((r) => r.id === 'req_mat_1')).toBe(false);

    // Client promu vendeur par le modérateur -> accès immédiat sans reconnexion
    expect(
      (
        await app.request(
          '/v1/probe/seller-space',
          { method: 'GET', headers: { Authorization: `Bearer ${clientTok}` } },
          createEnv(),
        )
      ).status,
    ).toBe(403);

    expect(
      (
        await app.request(
          '/v1/admin/role-requests/req_mat_1/approve',
          { method: 'POST', headers: { Authorization: `Bearer ${modTok}` } },
          createEnv(),
        )
      ).status,
    ).toBe(200);

    expect(
      (
        await app.request(
          '/v1/probe/seller-space',
          { method: 'GET', headers: { Authorization: `Bearer ${clientTok}` } },
          createEnv(),
        )
      ).status,
    ).toBe(200);

    // Suspension par le modérateur -> révocation immédiate
    expect(
      (
        await app.request(
          '/v1/admin/role-requests/req_mat_1/suspend',
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${modTok}` },
            body: JSON.stringify({ reason: 'Suspension pour vérification dossier.' }),
          },
          createEnv(),
        )
      ).status,
    ).toBe(200);

    expect(
      (
        await app.request(
          '/v1/probe/seller-space',
          { method: 'GET', headers: { Authorization: `Bearer ${clientTok}` } },
          createEnv(),
        )
      ).status,
    ).toBe(403);

    // Le super_admin retrouve toute la trace dans le journal des actions admin
    const auditRes = await app.request(
      '/v1/admin/audit-logs?adminId=adm_mod',
      { method: 'GET', headers: { Authorization: `Bearer ${superTok}` } },
      createEnv(),
    );
    expect(auditRes.status).toBe(200);
    const auditBody = (await auditRes.json()) as {
      total: number;
      logs: Array<{ action: string; targetId: string }>;
    };
    expect(auditBody.total).toBe(2);
    expect(auditBody.logs.map((l) => l.action)).toEqual([
      'role_request_suspended',
      'role_request_approved',
    ]);
  });
});
