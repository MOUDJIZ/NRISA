import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { Miniflare } from 'miniflare';
import { resolve } from 'node:path';
import { createApp } from '../src/app';
import { hashPassword } from '../src/lib/crypto';
import {
  ADMIN_ROLE_PERMISSIONS,
  ROLE_CAPABILITIES,
  ROUTE_ACCESS_MANIFEST,
} from '../src/lib/rbac';
import { computeTotpCode, encryptTotpSecret, generateTotpSecret } from '../src/lib/totp';
import {
  optionalAuth,
  requireAdminAuth,
  requireAdminInternalRole,
  requireAdminPermission,
  requireAuth,
  requireRole,
} from '../src/middleware/auth';
import type { EnvBindings } from '../src/types/env';
import { applyAllMigrations } from './helpers/d1';

describe('RBAC — Rôles, droits cumulés et permissions internes (Étape 2.1)', () => {
  let mf: Miniflare;
  let db: D1Database;
  let app: ReturnType<typeof createApp>;

  const jwtSecret = 'test-nrisa-jwt-access-secret-minimum-32-chars';
  const totpKey = 'test-nrisa-totp-secret-minimum-32-chars';
  const adminSecrets: Record<string, string> = {};

  function createEnv(): EnvBindings {
    return {
      DB: db,
      DOCS_BUCKET: {} as R2Bucket,
      SETTINGS_KV: {} as KVNamespace,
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

  async function loginUser(email: string, ip: string): Promise<string> {
    const res = await app.request(
      '/v1/auth/login',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': ip },
        body: JSON.stringify({ identifier: email, password: 'NrisaRbac#2026!' }),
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
        body: JSON.stringify({ identifier: email, password: 'NrisaRbac#2026!' }),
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
      d1Databases: { DB: 'test-rbac-db' },
      kvNamespaces: ['SETTINGS_KV'],
      r2Buckets: ['DOCS_BUCKET'],
    });
    db = await mf.getD1Database('DB');
    await applyAllMigrations(db, resolve(__dirname, '../migrations'));
  });

  afterAll(async () => {
    await mf.dispose();
  });

  beforeEach(async () => {
    app = createApp();

    // Routes d'épreuve branchées sur les gardes RBAC exacts pour tester chaque rôle
    app.get('/v1/probe/visitor', optionalAuth, (c) =>
      c.json({ actor: c.get('authUser') ? 'user' : 'visitor' }),
    );
    app.get('/v1/probe/client', requireAuth, requireRole('client'), (c) =>
      c.json({ ok: true, roles: c.get('authUser')!.roles }),
    );
    app.get('/v1/probe/seller', requireAuth, requireRole('seller'), (c) =>
      c.json({ ok: true, roles: c.get('authUser')!.roles }),
    );
    app.get('/v1/probe/courier', requireAuth, requireRole('courier'), (c) =>
      c.json({ ok: true, roles: c.get('authUser')!.roles }),
    );
    app.get(
      '/v1/probe/seller-or-courier',
      requireAuth,
      requireRole('seller', 'courier'),
      (c) => c.json({ ok: true, roles: c.get('authUser')!.roles }),
    );
    app.get(
      '/v1/probe/admin/moderate',
      requireAdminAuth,
      requireAdminPermission('role_requests:review'),
      (c) => c.json({ ok: true, role: c.get('adminUser')!.internalRole }),
    );
    app.get(
      '/v1/probe/admin/finance',
      requireAdminAuth,
      requireAdminPermission('finance:withdrawals'),
      (c) => c.json({ ok: true, role: c.get('adminUser')!.internalRole }),
    );
    app.get(
      '/v1/probe/admin/settings',
      requireAdminAuth,
      requireAdminPermission('settings:manage'),
      (c) => c.json({ ok: true, role: c.get('adminUser')!.internalRole }),
    );
    app.get(
      '/v1/probe/admin/internal-role',
      requireAdminAuth,
      requireAdminInternalRole('super_admin', 'finance'),
      (c) => c.json({ ok: true, role: c.get('adminUser')!.internalRole }),
    );

    await db.exec(
      'DELETE FROM admin_sessions; DELETE FROM admin_mfa_challenges; DELETE FROM admin_audit_logs; DELETE FROM rate_limit_buckets; DELETE FROM security_logs; DELETE FROM refresh_tokens; DELETE FROM users;',
    );

    const pwHash = await hashPassword('NrisaRbac#2026!');

    await db
      .prepare(
        `INSERT INTO users (id, phone, email, password_hash, full_name, roles_json, country_code, preferred_locale, status, phone_verified_at, terms_accepted_at, terms_version)
         VALUES
         ('u_client', '+22670001001', 'client@nrisa.bf', ?, 'Client Seul', '["client"]', 'BF', 'fr', 'active', datetime('now'), datetime('now'), '2026.1'),
         ('u_seller', '+22670001002', 'seller@nrisa.bf', ?, 'Client Vendeur', '["client","seller"]', 'BF', 'fr', 'active', datetime('now'), datetime('now'), '2026.1'),
         ('u_courier', '+22670001003', 'courier@nrisa.bf', ?, 'Client Livreur', '["client","courier"]', 'BF', 'fr', 'active', datetime('now'), datetime('now'), '2026.1'),
         ('u_all', '+22670001004', 'multi@nrisa.bf', ?, 'Client Cumul', '["client","seller","courier"]', 'BF', 'fr', 'active', datetime('now'), datetime('now'), '2026.1')`,
      )
      .bind(pwHash, pwHash, pwHash, pwHash)
      .run();

    for (const [id, email, phone, internalRole] of [
      ['adm_super', 'super@nrisa.bf', '+22670002001', 'super_admin'],
      ['adm_mod', 'mod@nrisa.bf', '+22670002002', 'moderator'],
      ['adm_fin', 'fin@nrisa.bf', '+22670002003', 'finance'],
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
  });

  it('couvre 100 % des routes enregistrées sur createApp() dans ROUTE_ACCESS_MANIFEST', () => {
    const prodApp = createApp();
    const manifestKeys = new Set(ROUTE_ACCESS_MANIFEST.map((r) => `${r.method} ${r.path}`));
    const registeredRoutes = prodApp.routes
      .filter((r) => r.method !== 'ALL' && r.path !== '/*')
      .map((r) => `${r.method} ${r.path}`);

    expect(registeredRoutes.length).toBeGreaterThan(0);
    for (const routeKey of registeredRoutes) {
      expect(manifestKeys.has(routeKey)).toBe(true);
    }
    for (const manifestKey of manifestKeys) {
      expect(registeredRoutes).toContain(manifestKey);
    }
  });

  it('retourne les capacités exactes sur GET /v1/rbac/context pour visiteur, client, vendeur, livreur et cumul', async () => {
    const visitorRes = await app.request('/v1/rbac/context', { method: 'GET' }, createEnv());
    expect(visitorRes.status).toBe(200);
    expect(await visitorRes.json()).toEqual({
      actor: 'visitor',
      roles: ['visitor'],
      capabilities: [...ROLE_CAPABILITIES.visitor],
    });

    // Un en-tête Authorization falsifié sur optionalAuth ne retombe jamais en visiteur
    for (const headerVal of ['Basic abc', 'Bearer   ', 'Bearer invalid']) {
      const badAuthVisitor = await app.request(
        '/v1/rbac/context',
        { method: 'GET', headers: { Authorization: headerVal } },
        createEnv(),
      );
      expect(badAuthVisitor.status).toBe(401);
    }

    const clientTok = await loginUser('client@nrisa.bf', '196.28.10.1');
    const clientCtx = (await (
      await app.request(
        '/v1/rbac/context',
        { method: 'GET', headers: { Authorization: `Bearer ${clientTok}` } },
        createEnv(),
      )
    ).json()) as { actor: string; roles: string[]; capabilities: string[] };
    expect(clientCtx.actor).toBe('user');
    expect(clientCtx.roles).toEqual(['client']);
    expect(clientCtx.capabilities).toContain('orders:create');
    expect(clientCtx.capabilities).not.toContain('seller:manage_documents');
    expect(clientCtx.capabilities).not.toContain('courier:accept_delivery');

    const multiTok = await loginUser('multi@nrisa.bf', '196.28.10.2');
    const multiCtx = (await (
      await app.request(
        '/v1/rbac/context',
        { method: 'GET', headers: { Authorization: `Bearer ${multiTok}` } },
        createEnv(),
      )
    ).json()) as { roles: string[]; capabilities: string[] };
    expect(multiCtx.roles).toEqual(['client', 'seller', 'courier']);
    expect(multiCtx.capabilities).toContain('orders:create');
    expect(multiCtx.capabilities).toContain('seller:manage_documents');
    expect(multiCtx.capabilities).toContain('courier:accept_delivery');
  });

  it('applique la matrice complète des droits entre visiteur, client, vendeur, livreur et cumul', async () => {
    const clientTok = await loginUser('client@nrisa.bf', '196.28.10.10');
    const sellerTok = await loginUser('seller@nrisa.bf', '196.28.10.11');
    const courierTok = await loginUser('courier@nrisa.bf', '196.28.10.12');
    const multiTok = await loginUser('multi@nrisa.bf', '196.28.10.13');

    const matrix: Array<{
      label: string;
      token: string | null;
      expectations: Record<string, number>;
    }> = [
      {
        label: 'visiteur',
        token: null,
        expectations: {
          '/v1/probe/visitor': 200,
          '/v1/probe/client': 401,
          '/v1/probe/seller': 401,
          '/v1/probe/courier': 401,
          '/v1/probe/seller-or-courier': 401,
          '/v1/probe/admin/moderate': 401,
        },
      },
      {
        label: 'client seul',
        token: clientTok,
        expectations: {
          '/v1/probe/visitor': 200,
          '/v1/probe/client': 200,
          '/v1/probe/seller': 403,
          '/v1/probe/courier': 403,
          '/v1/probe/seller-or-courier': 403,
          '/v1/probe/admin/moderate': 401,
        },
      },
      {
        label: 'client + vendeur',
        token: sellerTok,
        expectations: {
          '/v1/probe/client': 200,
          '/v1/probe/seller': 200,
          '/v1/probe/courier': 403,
          '/v1/probe/seller-or-courier': 200,
          '/v1/probe/admin/finance': 401,
        },
      },
      {
        label: 'client + livreur',
        token: courierTok,
        expectations: {
          '/v1/probe/client': 200,
          '/v1/probe/seller': 403,
          '/v1/probe/courier': 200,
          '/v1/probe/seller-or-courier': 200,
          '/v1/probe/admin/settings': 401,
        },
      },
      {
        label: 'cumul client + vendeur + livreur',
        token: multiTok,
        expectations: {
          '/v1/probe/client': 200,
          '/v1/probe/seller': 200,
          '/v1/probe/courier': 200,
          '/v1/probe/seller-or-courier': 200,
          '/v1/probe/admin/settings': 401,
        },
      },
    ];

    for (const row of matrix) {
      for (const [path, expectedStatus] of Object.entries(row.expectations)) {
        const res = await app.request(
          path,
          {
            method: 'GET',
            headers: row.token ? { Authorization: `Bearer ${row.token}` } : {},
          },
          createEnv(),
        );
        expect(res.status, `${row.label} -> ${path}`).toBe(expectedStatus);
      }
    }

    // Les refus RBAC (403) sont journalisés dans security_logs
    const deniedCount = await db
      .prepare("SELECT COUNT(*) AS cnt FROM security_logs WHERE event_type = 'rbac_access_denied'")
      .first<{ cnt: number }>();
    expect(deniedCount?.cnt).toBeGreaterThanOrEqual(4);
  });

  it('applique la révocation de rôle ou suspension en base immédiatement malgré un JWT encore valide', async () => {
    const sellerTok = await loginUser('seller@nrisa.bf', '196.28.10.20');

    const beforeRevoke = await app.request(
      '/v1/probe/seller',
      { method: 'GET', headers: { Authorization: `Bearer ${sellerTok}` } },
      createEnv(),
    );
    expect(beforeRevoke.status).toBe(200);

    // L'admin suspend le rôle vendeur en base (revient à ["client"])
    await db
      .prepare("UPDATE users SET roles_json = '[\"client\"]' WHERE id = 'u_seller'")
      .run();

    const afterRoleSuspend = await app.request(
      '/v1/probe/seller',
      { method: 'GET', headers: { Authorization: `Bearer ${sellerTok}` } },
      createEnv(),
    );
    expect(afterRoleSuspend.status).toBe(403);

    // Le rôle client reste actif tant que le compte est actif
    const stillClient = await app.request(
      '/v1/probe/client',
      { method: 'GET', headers: { Authorization: `Bearer ${sellerTok}` } },
      createEnv(),
    );
    expect(stillClient.status).toBe(200);

    // Suspension complète du compte -> 401 immédiat
    await db.prepare("UPDATE users SET status = 'suspended' WHERE id = 'u_seller'").run();
    const afterAccountSuspend = await app.request(
      '/v1/probe/client',
      { method: 'GET', headers: { Authorization: `Bearer ${sellerTok}` } },
      createEnv(),
    );
    expect(afterAccountSuspend.status).toBe(401);
  });

  it('applique les droits fins entre super_admin, moderator et finance', async () => {
    const superTok = await loginAdmin('super@nrisa.bf', adminSecrets.super_admin!, '196.28.20.1');
    const modTok = await loginAdmin('mod@nrisa.bf', adminSecrets.moderator!, '196.28.20.2');
    const finTok = await loginAdmin('fin@nrisa.bf', adminSecrets.finance!, '196.28.20.3');

    // Modérateur : peut modérer, ne peut ni accéder aux retraits finance ni aux paramètres ni aux logs sécurité
    expect(
      (
        await app.request(
          '/v1/probe/admin/moderate',
          { method: 'GET', headers: { Authorization: `Bearer ${modTok}` } },
          createEnv(),
        )
      ).status,
    ).toBe(200);
    expect(
      (
        await app.request(
          '/v1/probe/admin/finance',
          { method: 'GET', headers: { Authorization: `Bearer ${modTok}` } },
          createEnv(),
        )
      ).status,
    ).toBe(403);
    expect(
      (
        await app.request(
          '/v1/probe/admin/settings',
          { method: 'GET', headers: { Authorization: `Bearer ${modTok}` } },
          createEnv(),
        )
      ).status,
    ).toBe(403);
    expect(
      (
        await app.request(
          '/v1/admin/security-logs',
          { method: 'GET', headers: { Authorization: `Bearer ${modTok}` } },
          createEnv(),
        )
      ).status,
    ).toBe(403);

    // Finance : peut gérer finance, ne peut ni modérer les demandes ni accéder aux paramètres ni aux logs sécurité
    expect(
      (
        await app.request(
          '/v1/probe/admin/finance',
          { method: 'GET', headers: { Authorization: `Bearer ${finTok}` } },
          createEnv(),
        )
      ).status,
    ).toBe(200);
    expect(
      (
        await app.request(
          '/v1/probe/admin/moderate',
          { method: 'GET', headers: { Authorization: `Bearer ${finTok}` } },
          createEnv(),
        )
      ).status,
    ).toBe(403);
    expect(
      (
        await app.request(
          '/v1/probe/admin/settings',
          { method: 'GET', headers: { Authorization: `Bearer ${finTok}` } },
          createEnv(),
        )
      ).status,
    ).toBe(403);
    expect(
      (
        await app.request(
          '/v1/admin/security-logs',
          { method: 'GET', headers: { Authorization: `Bearer ${finTok}` } },
          createEnv(),
        )
      ).status,
    ).toBe(403);

    // Super-admin : accès total
    for (const path of [
      '/v1/probe/admin/moderate',
      '/v1/probe/admin/finance',
      '/v1/probe/admin/settings',
      '/v1/admin/security-logs',
    ]) {
      const res = await app.request(
        path,
        { method: 'GET', headers: { Authorization: `Bearer ${superTok}` } },
        createEnv(),
      );
      expect(res.status, `super_admin -> ${path}`).toBe(200);
    }

    expect(ADMIN_ROLE_PERMISSIONS.super_admin.length).toBeGreaterThan(
      ADMIN_ROLE_PERMISSIONS.moderator.length,
    );
    expect(ADMIN_ROLE_PERMISSIONS.super_admin.length).toBeGreaterThan(
      ADMIN_ROLE_PERMISSIONS.finance.length,
    );

    const adminDenied = await db
      .prepare(
        "SELECT COUNT(*) AS cnt FROM security_logs WHERE event_type = 'rbac_admin_permission_denied'",
      )
      .first<{ cnt: number }>();
    expect(adminDenied?.cnt).toBe(6);

    // Vérifier requireAdminInternalRole directement (finance autorisé, modérateur refusé 403)
    expect(
      (
        await app.request(
          '/v1/probe/admin/internal-role',
          { method: 'GET', headers: { Authorization: `Bearer ${finTok}` } },
          createEnv(),
        )
      ).status,
    ).toBe(200);
    expect(
      (
        await app.request(
          '/v1/probe/admin/internal-role',
          { method: 'GET', headers: { Authorization: `Bearer ${modTok}` } },
          createEnv(),
        )
      ).status,
    ).toBe(403);
  });
});
