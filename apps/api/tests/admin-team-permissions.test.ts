import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { Miniflare } from 'miniflare';
import { resolve } from 'node:path';
import { createApp } from '../src/app';
import { hashPassword } from '../src/lib/crypto';
import { computeTotpCode, encryptTotpSecret, generateTotpSecret } from '../src/lib/totp';
import type { EnvBindings } from '../src/types/env';
import { applyAllMigrations } from './helpers/d1';

describe('Admin Rôles Internes & Droits Fins (Étape 9.6)', () => {
  let mf: Miniflare;
  let db: D1Database;
  let kv: KVNamespace;
  let r2: R2Bucket;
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
        body: JSON.stringify({ identifier: email, password: 'NrisaTeam96#2026!' }),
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
      d1Databases: { DB: 'test-admin-team-96-db' },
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
    app = createApp();
    await db.exec(
      'DELETE FROM admin_sessions; DELETE FROM admin_mfa_challenges; DELETE FROM admin_audit_logs; DELETE FROM rate_limit_buckets; DELETE FROM security_logs; DELETE FROM users;',
    );

    const pwHash = await hashPassword('NrisaTeam96#2026!');

    for (const [id, email, phone, internalRole] of [
      ['adm_t_super', 'super96@nrisa.bf', '+22670960001', 'super_admin'],
      ['adm_t_mod', 'mod96@nrisa.bf', '+22670960002', 'moderator'],
      ['adm_t_fin', 'fin96@nrisa.bf', '+22670960003', 'finance'],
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

  it('réserve /v1/admin/team au Super-admin et applique les droits fins (grant & revoke) immédiatement sur les routes API', async () => {
    const superTok = await loginAdmin('super96@nrisa.bf', adminSecrets.super_admin!, '196.28.96.1');
    const modTok = await loginAdmin('mod96@nrisa.bf', adminSecrets.moderator!, '196.28.96.2');
    const finTok = await loginAdmin('fin96@nrisa.bf', adminSecrets.finance!, '196.28.96.3');

    // Modérateur et Finance refusés sur /v1/admin/team (403)
    for (const tok of [modTok, finTok]) {
      expect(
        (
          await app.request(
            '/v1/admin/team',
            { method: 'GET', headers: { Authorization: `Bearer ${tok}` } },
            createEnv(),
          )
        ).status,
      ).toBe(403);
    }

    // Matrice complète des permissions accessible au Super-admin
    const matrixRes = await app.request(
      '/v1/admin/team/permissions-matrix',
      { method: 'GET', headers: { Authorization: `Bearer ${superTok}` } },
      createEnv(),
    );
    expect(matrixRes.status).toBe(200);
    const matrixBody = (await matrixRes.json()) as {
      permissions: Array<{ key: string }>;
      roles: { super_admin: { defaultPermissions: string[] } };
    };
    expect(matrixBody.permissions.length).toBe(18);
    expect(matrixBody.roles.super_admin.defaultPermissions.length).toBe(18);

    // Par défaut : modérateur n'a PAS finance:reports (403) et A disputes:resolve (200)
    expect(
      (
        await app.request(
          '/v1/admin/stats/overview',
          { method: 'GET', headers: { Authorization: `Bearer ${modTok}` } },
          createEnv(),
        )
      ).status,
    ).toBe(403);
    expect(
      (
        await app.request(
          '/v1/admin/disputes',
          { method: 'GET', headers: { Authorization: `Bearer ${modTok}` } },
          createEnv(),
        )
      ).status,
    ).toBe(200);

    // Super-admin accorde finement finance:reports et révoque disputes:resolve sur adm_t_mod
    const overrideRes = await app.request(
      '/v1/admin/team/adm_t_mod/permissions',
      {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${superTok}` },
        body: JSON.stringify({
          grant: ['finance:reports'],
          revoke: ['disputes:resolve'],
        }),
      },
      createEnv(),
    );
    expect(overrideRes.status).toBe(200);

    // Effet IMMÉDIAT sans reconnexion sur le JWT existant du modérateur !
    expect(
      (
        await app.request(
          '/v1/admin/stats/overview',
          { method: 'GET', headers: { Authorization: `Bearer ${modTok}` } },
          createEnv(),
        )
      ).status,
    ).toBe(200);
    expect(
      (
        await app.request(
          '/v1/admin/disputes',
          { method: 'GET', headers: { Authorization: `Bearer ${modTok}` } },
          createEnv(),
        )
      ).status,
    ).toBe(403);

    // Impossible de retirer team:manage à un super_admin -> 400 PROTECTED_PERMISSION
    const badRevokeRes = await app.request(
      '/v1/admin/team/adm_t_super/permissions',
      {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${superTok}` },
        body: JSON.stringify({ grant: [], revoke: ['team:manage'] }),
      },
      createEnv(),
    );
    expect(badRevokeRes.status).toBe(400);
  });

  it('gère création, changement de rôle, garde-fous dernier super-admin, suspension (révocation session) et réinit 2FA', async () => {
    const superTok = await loginAdmin('super96@nrisa.bf', adminSecrets.super_admin!, '196.28.96.10');
    const finTok = await loginAdmin('fin96@nrisa.bf', adminSecrets.finance!, '196.28.96.11');

    // Création d'un nouveau modérateur (2FA en attente d'enrôlement)
    const createRes = await app.request(
      '/v1/admin/team',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${superTok}` },
        body: JSON.stringify({
          fullName: 'Aïcha Modératrice',
          email: 'aicha.mod@nrisa.bf',
          password: 'AichaStrong#2026!',
          internalRole: 'moderator',
        }),
      },
      createEnv(),
    );
    expect(createRes.status).toBe(201);
    const created = (await createRes.json()) as {
      member: { id: string; totpEnabled: boolean; internalRole: string };
    };
    expect(created.member.totpEnabled).toBe(false);
    expect(created.member.internalRole).toBe('moderator');

    // Garde-fou : impossible de se rétrograder ou de se suspendre soi-même
    expect(
      (
        await app.request(
          '/v1/admin/team/adm_t_super/role',
          {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${superTok}` },
            body: JSON.stringify({ internalRole: 'moderator' }),
          },
          createEnv(),
        )
      ).status,
    ).toBe(400);

    expect(
      (
        await app.request(
          '/v1/admin/team/adm_t_super/status',
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${superTok}` },
            body: JSON.stringify({ status: 'suspended', reason: 'Auto-suspension test' }),
          },
          createEnv(),
        )
      ).status,
    ).toBe(400);

    // Changement de rôle de adm_t_fin -> moderator révoque immédiatement sa session active
    const roleChangeRes = await app.request(
      '/v1/admin/team/adm_t_fin/role',
      {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${superTok}` },
        body: JSON.stringify({ internalRole: 'moderator' }),
      },
      createEnv(),
    );
    expect(roleChangeRes.status).toBe(200);

    expect(
      (
        await app.request(
          '/v1/admin/auth/me',
          { method: 'GET', headers: { Authorization: `Bearer ${finTok}` } },
          createEnv(),
        )
      ).status,
    ).toBe(401);

    // Suspension + réactivation + réinitialisation 2FA sur le nouveau compte
    const suspendRes = await app.request(
      `/v1/admin/team/${created.member.id}/status`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${superTok}` },
        body: JSON.stringify({ status: 'suspended', reason: 'Départ temporaire de l’équipe' }),
      },
      createEnv(),
    );
    expect(suspendRes.status).toBe(200);
    expect(((await suspendRes.json()) as { member: { status: string } }).member.status).toBe(
      'suspended',
    );

    const resetMfaRes = await app.request(
      '/v1/admin/team/adm_t_mod/reset-mfa',
      { method: 'POST', headers: { Authorization: `Bearer ${superTok}` } },
      createEnv(),
    );
    expect(resetMfaRes.status).toBe(200);
    expect(((await resetMfaRes.json()) as { member: { totpEnabled: boolean } }).member.totpEnabled).toBe(
      false,
    );

    const auditCount = await db
      .prepare(
        `SELECT COUNT(*) AS cnt FROM admin_audit_logs
         WHERE action IN ('ADMIN_TEAM_MEMBER_CREATED', 'ADMIN_TEAM_ROLE_UPDATED', 'ADMIN_TEAM_MEMBER_SUSPENDED', 'ADMIN_TEAM_MFA_RESET')`,
      )
      .first<{ cnt: number }>();
    expect(auditCount?.cnt).toBe(4);
  });
});
