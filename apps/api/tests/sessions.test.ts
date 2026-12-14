import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { Miniflare } from 'miniflare';
import { resolve } from 'node:path';
import { createApp } from '../src/app';
import { hashPassword, sha256Hex } from '../src/lib/crypto';
import type { EnvBindings } from '../src/types/env';
import { applyAllMigrations } from './helpers/d1';

describe('API Sessions & Rotation — Étape 1.3', () => {
  let mf: Miniflare;
  let db: D1Database;
  const app = createApp();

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
      JWT_ACCESS_SECRET: 'test-nrisa-jwt-access-secret-minimum-32-chars',
      OTP_PEPPER: 'test-nrisa-otp-pepper-32-chars',
    };
  }

  beforeAll(async () => {
    mf = new Miniflare({
      modules: true,
      script: 'export default { fetch() { return new Response("ok"); } }',
      d1Databases: { DB: 'test-sessions-db' },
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
    await db.exec('DELETE FROM security_logs; DELETE FROM refresh_tokens; DELETE FROM users;');
    const passwordHash = await hashPassword('NrisaClient#2026');
    await db
      .prepare(
        `INSERT INTO users (id, phone, email, password_hash, full_name, roles_json, country_code, preferred_locale, status, phone_verified_at, terms_accepted_at, terms_version)
         VALUES ('usr_sess', '+22670000010', 'session@nrisa.bf', ?, 'Salimata Traore', '["client"]', 'BF', 'fr', 'active', datetime('now'), datetime('now'), '2026.1')`,
      )
      .bind(passwordHash)
      .run();
  });

  async function loginAndGetTokens() {
    const res = await app.request(
      '/v1/auth/login',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          identifier: 'session@nrisa.bf',
          password: 'NrisaClient#2026',
          deviceLabel: 'iPhone 17 Pro',
        }),
      },
      createEnv(),
    );
    expect(res.status).toBe(200);
    return (await res.json()) as {
      accessToken: string;
      refreshToken: string;
      expiresIn: number;
      user: { id: string };
    };
  }

  it('effectue la rotation du refresh token à usage unique et conserve la famille de session', async () => {
    const first = await loginAndGetTokens();

    const refreshRes = await app.request(
      '/v1/auth/refresh',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ refreshToken: first.refreshToken }),
      },
      createEnv(),
    );

    expect(refreshRes.status).toBe(200);
    const second = (await refreshRes.json()) as {
      accessToken: string;
      refreshToken: string;
      expiresIn: number;
    };

    expect(second.expiresIn).toBe(900);
    expect(second.refreshToken).not.toBe(first.refreshToken);
    expect(second.accessToken).toBeTruthy();

    const firstRow = await db
      .prepare('SELECT token_family, used_at, revoked_at FROM refresh_tokens WHERE token_hash = ?')
      .bind(await sha256Hex(first.refreshToken))
      .first<{ token_family: string; used_at: string | null; revoked_at: string | null }>();

    const secondRow = await db
      .prepare('SELECT token_family, used_at, revoked_at, device_label FROM refresh_tokens WHERE token_hash = ?')
      .bind(await sha256Hex(second.refreshToken))
      .first<{
        token_family: string;
        used_at: string | null;
        revoked_at: string | null;
        device_label: string;
      }>();

    expect(firstRow?.used_at).toBeTruthy();
    expect(firstRow?.revoked_at).toBeNull();
    expect(secondRow?.token_family).toBe(firstRow?.token_family);
    expect(secondRow?.used_at).toBeNull();
    expect(secondRow?.device_label).toBe('iPhone 17 Pro');
  });

  it('détecte la réutilisation d’un ancien refresh token et coupe immédiatement toute la session', async () => {
    const first = await loginAndGetTokens();

    // Rotation légitime -> émet second.refreshToken
    const okRes = await app.request(
      '/v1/auth/refresh',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ refreshToken: first.refreshToken }),
      },
      createEnv(),
    );
    expect(okRes.status).toBe(200);
    const second = (await okRes.json()) as { refreshToken: string };

    // Attaque / rejeu de l'ancien jeton déjà utilisé -> SESSION_REVOKED
    const replayRes = await app.request(
      '/v1/auth/refresh',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ refreshToken: first.refreshToken }),
      },
      createEnv(),
    );
    expect(replayRes.status).toBe(401);
    const replayBody = (await replayRes.json()) as { error: { code: string } };
    expect(replayBody.error.code).toBe('SESSION_REVOKED');

    // Le jeton le plus récent de la même famille doit lui aussi être coupé
    const afterAttackRes = await app.request(
      '/v1/auth/refresh',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ refreshToken: second.refreshToken }),
      },
      createEnv(),
    );
    expect(afterAttackRes.status).toBe(401);
    const afterAttackBody = (await afterAttackRes.json()) as { error: { code: string } };
    expect(afterAttackBody.error.code).toBe('SESSION_REVOKED');

    const alertLog = await db
      .prepare("SELECT event_type FROM security_logs WHERE user_id = 'usr_sess' AND event_type = 'refresh_token_reuse_detected'")
      .first<{ event_type: string }>();
    expect(alertLog?.event_type).toBe('refresh_token_reuse_detected');
  });

  it('rejette les jetons expirés, inconnus ou malformés', async () => {
    const malformed = await app.request(
      '/v1/auth/refresh',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ refreshToken: 'short' }),
      },
      createEnv(),
    );
    expect(malformed.status).toBe(400);

    const unknown = await app.request(
      '/v1/auth/refresh',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ refreshToken: 'a'.repeat(64) }),
      },
      createEnv(),
    );
    expect(unknown.status).toBe(401);

    const first = await loginAndGetTokens();
    await db
      .prepare("UPDATE refresh_tokens SET expires_at = '2020-01-01T00:00:00.000Z' WHERE user_id = 'usr_sess'")
      .run();

    const expired = await app.request(
      '/v1/auth/refresh',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ refreshToken: first.refreshToken }),
      },
      createEnv(),
    );
    expect(expired.status).toBe(401);
    const expiredBody = (await expired.json()) as { error: { code: string } };
    expect(expiredBody.error.code).toBe('REFRESH_TOKEN_EXPIRED');
  });

  it('POST /v1/auth/logout révoque toute la famille de session', async () => {
    const first = await loginAndGetTokens();

    const logoutRes = await app.request(
      '/v1/auth/logout',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ refreshToken: first.refreshToken }),
      },
      createEnv(),
    );
    expect(logoutRes.status).toBe(200);

    const afterLogout = await app.request(
      '/v1/auth/refresh',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ refreshToken: first.refreshToken }),
      },
      createEnv(),
    );
    expect(afterLogout.status).toBe(401);
    const body = (await afterLogout.json()) as { error: { code: string } };
    expect(body.error.code).toBe('SESSION_REVOKED');
  });

  it('révoque la session si le compte est suspendu avant le renouvellement', async () => {
    const first = await loginAndGetTokens();
    await db.prepare("UPDATE users SET status = 'suspended' WHERE id = 'usr_sess'").run();

    const res = await app.request(
      '/v1/auth/refresh',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ refreshToken: first.refreshToken }),
      },
      createEnv(),
    );
    expect(res.status).toBe(401);
  });
});
