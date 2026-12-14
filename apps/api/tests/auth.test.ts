import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { Miniflare } from 'miniflare';
import { resolve } from 'node:path';
import { createApp } from '../src/app';
import { hashPassword, sha256Hex } from '../src/lib/crypto';
import type { EnvBindings } from '../src/types/env';
import { applyAllMigrations } from './helpers/d1';

describe('API Auth — Étape 1.1 Connexion & Sécurité', () => {
  let mf: Miniflare;
  let db: D1Database;
  const app = createApp();
  const jwtSecret = 'test-nrisa-jwt-access-secret-minimum-32-chars';

  function createEnv(overrides: Partial<EnvBindings> = {}): EnvBindings {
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
      ...overrides,
    };
  }

  beforeAll(async () => {
    mf = new Miniflare({
      modules: true,
      script: 'export default { fetch() { return new Response("ok"); } }',
      d1Databases: { DB: 'test-auth-db' },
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
    await db.exec(
      'DELETE FROM rate_limit_buckets; DELETE FROM security_logs; DELETE FROM refresh_tokens; DELETE FROM users;',
    );
    const passwordHash = await hashPassword('NrisaClient#2026');

    await db
      .prepare(
        `INSERT INTO users (id, phone, email, password_hash, full_name, roles_json, country_code, preferred_locale, status, phone_verified_at, failed_login_attempts, terms_accepted_at, terms_version)
         VALUES (?, ?, ?, ?, ?, ?, 'BF', 'fr', 'active', datetime('now'), 2, datetime('now'), '2026.1')`,
      )
      .bind('usr_active', '+22670000001', 'client@nrisa.bf', passwordHash, 'Aminata Ouedraogo', '["client"]')
      .run();

    await db
      .prepare(
        `INSERT INTO users (id, phone, email, password_hash, full_name, roles_json, country_code, preferred_locale, status, phone_verified_at, terms_accepted_at, terms_version)
         VALUES (?, ?, ?, ?, ?, ?, 'BF', 'fr', 'suspended', datetime('now'), datetime('now'), '2026.1')`,
      )
      .bind('usr_suspended', '+22670000002', 'suspendu@nrisa.bf', passwordHash, 'Compte Suspendu', '["client"]')
      .run();

    await db
      .prepare(
        `INSERT INTO users (id, phone, email, password_hash, full_name, roles_json, country_code, preferred_locale, status, phone_verified_at, locked_until, terms_accepted_at, terms_version)
         VALUES (?, ?, ?, ?, ?, ?, 'BF', 'fr', 'active', datetime('now'), ?, datetime('now'), '2026.1')`,
      )
      .bind(
        'usr_locked',
        '+22670000003',
        'verrouille@nrisa.bf',
        passwordHash,
        'Compte Verrouille',
        '["client"]',
        new Date(Date.now() + 600_000).toISOString(),
      )
      .run();

    await db
      .prepare(
        `INSERT INTO users (id, phone, email, password_hash, full_name, roles_json, country_code, preferred_locale, status, phone_verified_at, terms_accepted_at, terms_version)
         VALUES (?, ?, ?, ?, ?, ?, 'BF', 'fr', 'active', NULL, datetime('now'), '2026.1')`,
      )
      .bind('usr_unverified', '+22670000004', 'nonverifie@nrisa.bf', passwordHash, 'Non Verifie', '["client"]')
      .run();
  });

  it('connecte un client par téléphone local BF (normalisé +226) et stocke le refresh token haché', async () => {
    const res = await app.request(
      '/v1/auth/login',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '196.28.240.10' },
        body: JSON.stringify({
          identifier: '70 00 00 01',
          password: 'NrisaClient#2026',
          deviceLabel: 'Pixel 8',
        }),
      },
      createEnv(),
    );

    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      accessToken: string;
      expiresIn: number;
      refreshToken: string;
      user: { id: string; phone: string; email: string; fullName: string; roles: string[] };
    };

    expect(body.expiresIn).toBe(900);
    expect(body.accessToken).toBeTruthy();
    expect(body.refreshToken).toHaveLength(64);
    expect(body.user).toMatchObject({
      id: 'usr_active',
      phone: '+22670000001',
      email: 'client@nrisa.bf',
      fullName: 'Aminata Ouedraogo',
      roles: ['client'],
    });

    // Le refresh token stocké en base doit être haché (jamais en clair)
    const tokenRow = await db
      .prepare('SELECT token_hash, device_label FROM refresh_tokens WHERE user_id = ?')
      .bind('usr_active')
      .first<{ token_hash: string; device_label: string }>();
    expect(tokenRow?.token_hash).toBe(await sha256Hex(body.refreshToken));
    expect(tokenRow?.device_label).toBe('Pixel 8');

    // failed_login_attempts doit être remis à 0
    const userRow = await db
      .prepare('SELECT failed_login_attempts FROM users WHERE id = ?')
      .bind('usr_active')
      .first<{ failed_login_attempts: number }>();
    expect(userRow?.failed_login_attempts).toBe(0);

    // Journal de sécurité enregistré
    const logRow = await db
      .prepare('SELECT event_type FROM security_logs WHERE user_id = ?')
      .bind('usr_active')
      .first<{ event_type: string }>();
    expect(logRow?.event_type).toBe('login_success');
  });

  it('connecte un client par e-mail (insensible à la casse)', async () => {
    const res = await app.request(
      '/v1/auth/login',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          identifier: '  CLIENT@NRISA.BF ',
          password: 'NrisaClient#2026',
        }),
      },
      createEnv(),
    );

    expect(res.status).toBe(200);
    const body = (await res.json()) as { user: { id: string } };
    expect(body.user.id).toBe('usr_active');
  });

  it("retourne un message d'erreur strictement identique pour compte inexistant, mauvais mot de passe, suspendu ou verrouillé", async () => {
    const payloads = [
      { identifier: '+22679999999', password: 'NrisaClient#2026' },
      { identifier: '+22670000001', password: 'WrongPassword!123' },
      { identifier: 'suspendu@nrisa.bf', password: 'NrisaClient#2026' },
      { identifier: 'verrouille@nrisa.bf', password: 'NrisaClient#2026' },
      { identifier: 'nonverifie@nrisa.bf', password: 'NrisaClient#2026' },
    ];

    const responses = [];
    for (const payload of payloads) {
      const res = await app.request(
        '/v1/auth/login',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
        },
        createEnv(),
      );
      expect(res.status).toBe(401);
      const body = (await res.json()) as { error: { code: string; message: string } };
      responses.push({ code: body.error.code, message: body.error.message });
    }

    for (const item of responses) {
      expect(item).toEqual({
        code: 'INVALID_CREDENTIALS',
        message: 'Identifiant ou mot de passe incorrect.',
      });
    }
  });

  it('rejette un JSON invalide avec 400', async () => {
    const res = await app.request(
      '/v1/auth/login',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: '{bad json',
      },
      createEnv(),
    );
    expect(res.status).toBe(400);
  });

  it('GET /v1/auth/me vérifie le JWT Bearer et bloque les accès non authentifiés', async () => {
    const noAuth = await app.request('/v1/auth/me', { method: 'GET' }, createEnv());
    expect(noAuth.status).toBe(401);

    const badAuth = await app.request(
      '/v1/auth/me',
      { method: 'GET', headers: { Authorization: 'Bearer invalid.jwt.token' } },
      createEnv(),
    );
    expect(badAuth.status).toBe(401);

    const emptyBearer = await app.request(
      '/v1/auth/me',
      { method: 'GET', headers: { Authorization: 'Bearer   ' } },
      createEnv(),
    );
    expect(emptyBearer.status).toBe(401);

    const loginRes = await app.request(
      '/v1/auth/login',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ identifier: 'client@nrisa.bf', password: 'NrisaClient#2026' }),
      },
      createEnv(),
    );
    const { accessToken } = (await loginRes.json()) as { accessToken: string };

    const meRes = await app.request(
      '/v1/auth/me',
      { method: 'GET', headers: { Authorization: `Bearer ${accessToken}` } },
      createEnv(),
    );
    expect(meRes.status).toBe(200);
    const meBody = (await meRes.json()) as Record<string, unknown>;
    expect(meBody.user).toMatchObject({
      id: 'usr_active',
      email: 'client@nrisa.bf',
      fullName: 'Aminata Ouedraogo',
    });
    expect(JSON.stringify(meBody)).not.toContain('password');
  });

  it('échoue de manière sûre si JWT_ACCESS_SECRET est absent hors développement', async () => {
    const res = await app.request(
      '/v1/auth/login',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ identifier: 'client@nrisa.bf', password: 'NrisaClient#2026' }),
      },
      createEnv({ ENVIRONMENT: 'production', JWT_ACCESS_SECRET: undefined }),
    );
    expect(res.status).toBe(500);
  });

  it('gère un compte suspendu après émission de jeton, le fallback dev et roles_json corrompu', async () => {
    // Fallback dev quand JWT_ACCESS_SECRET est omis en environnement development
    const devLoginRes = await app.request(
      '/v1/auth/login',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ identifier: 'client@nrisa.bf', password: 'NrisaClient#2026' }),
      },
      createEnv({ ENVIRONMENT: 'development', JWT_ACCESS_SECRET: undefined }),
    );
    expect(devLoginRes.status).toBe(200);
    const { accessToken } = (await devLoginRes.json()) as { accessToken: string };

    // roles_json invalide retombe sur ["client"]
    await db
      .prepare("UPDATE users SET roles_json = 'not-json' WHERE id = 'usr_active'")
      .run();
    const meCorruptRoles = await app.request(
      '/v1/auth/me',
      { method: 'GET', headers: { Authorization: `Bearer ${accessToken}` } },
      createEnv({ ENVIRONMENT: 'development', JWT_ACCESS_SECRET: undefined }),
    );
    expect(meCorruptRoles.status).toBe(200);
    const meBody = (await meCorruptRoles.json()) as { user: { roles: string[] } };
    expect(meBody.user.roles).toEqual(['client']);

    // Compte suspendu après émission du token est bloqué sur /me
    await db
      .prepare("UPDATE users SET status = 'suspended' WHERE id = 'usr_active'")
      .run();
    const meSuspended = await app.request(
      '/v1/auth/me',
      { method: 'GET', headers: { Authorization: `Bearer ${accessToken}` } },
      createEnv({ ENVIRONMENT: 'development', JWT_ACCESS_SECRET: undefined }),
    );
    expect(meSuspended.status).toBe(401);
  });
});
