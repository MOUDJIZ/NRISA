import { describe, expect, it, beforeAll, afterAll } from 'vitest';
import { Miniflare } from 'miniflare';
import { resolve } from 'node:path';
import { createApp } from '../src/app';
import type { EnvBindings } from '../src/types/env';
import { applyAllMigrations, applySqlFile } from './helpers/d1';

describe('API NRISA - Socle & D1 Miniflare', () => {
  let mf: Miniflare;
  let db: D1Database;
  const app = createApp();

  beforeAll(async () => {
    mf = new Miniflare({
      modules: true,
      script: 'export default { fetch() { return new Response("ok"); } }',
      d1Databases: { DB: 'test-db' },
      kvNamespaces: ['SETTINGS_KV'],
      r2Buckets: ['DOCS_BUCKET'],
    });

    db = await mf.getD1Database('DB');

    await applyAllMigrations(db, resolve(__dirname, '../migrations'));
    await applySqlFile(db, resolve(__dirname, '../seeds/0001_dev_seed.sql'));
  });

  afterAll(async () => {
    await mf.dispose();
  });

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
    };
  }

  it('GET /health retourne 200 avec la base D1 active et les en-têtes de sécurité', async () => {
    const res = await app.request('/health', { method: 'GET' }, createEnv());
    expect(res.status).toBe(200);

    const body = (await res.json()) as Record<string, unknown>;
    expect(body.status).toBe('ok');
    expect(body.app).toBe('NRISA');
    expect(body.checks).toEqual({ database: 'up' });

    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
    expect(res.headers.get('x-frame-options')).toBe('DENY');
    expect(res.headers.get('x-request-id')).toBeTruthy();
  });

  it('GET /v1/meta retourne les valeurs par défaut Burkina Faso / XOF / fr', async () => {
    const res = await app.request('/v1/meta', { method: 'GET' }, createEnv());
    expect(res.status).toBe(200);

    const body = (await res.json()) as Record<string, unknown>;
    expect(body).toMatchObject({
      app: 'NRISA',
      defaultCountry: 'BF',
      defaultCurrency: 'XOF',
      defaultLocale: 'fr',
      apiVersion: 'v1',
    });
  });

  it('CORS autorise uniquement les origines configurées', async () => {
    const allowedRes = await app.request(
      '/v1/meta',
      { headers: { Origin: 'http://localhost:5173' } },
      createEnv(),
    );
    expect(allowedRes.headers.get('access-control-allow-origin')).toBe('http://localhost:5173');

    const blockedRes = await app.request(
      '/v1/meta',
      { headers: { Origin: 'https://evil.example.com' } },
      createEnv(),
    );
    expect(blockedRes.headers.get('access-control-allow-origin')).toBeNull();
  });

  it('Route inconnue retourne 404 JSON avec requestId', async () => {
    const res = await app.request('/route-inexistante', { method: 'GET' }, createEnv());
    expect(res.status).toBe(404);
    const body = (await res.json()) as { error: { code: string; requestId: string } };
    expect(body.error.code).toBe('NOT_FOUND');
    expect(body.error.requestId).toBeTruthy();
  });

  it('Les données seedées BF/XOF et le registre immuable ledger_entries fonctionnent', async () => {
    const plans = await db.prepare('SELECT id, currency, country_code, price_amount FROM plans').all();
    expect(plans.results.length).toBe(2);
    expect(plans.results[0]).toMatchObject({
      currency: 'XOF',
      country_code: 'BF',
    });

    const settingsCount = await db
      .prepare('SELECT COUNT(*) AS count FROM settings')
      .first<{ count: number }>();
    expect(settingsCount?.count).toBe(11);

    // Vérifier l'immuabilité du registre ledger_entries
    await db
      .prepare(
        "INSERT INTO users (id, phone, password_hash, full_name, terms_accepted_at, terms_version) VALUES ('u1', '+22670000000', 'hash', 'Test User', datetime('now'), '2026.1')",
      )
      .run();
    await db
      .prepare("INSERT INTO wallets (id, user_id, currency) VALUES ('w1', 'u1', 'XOF')")
      .run();
    await db
      .prepare(
        "INSERT INTO ledger_entries (id, wallet_id, entry_type, direction, amount, currency, reference_type, reference_id, idempotency_key) VALUES ('l1', 'w1', 'topup', 'credit', 5000, 'XOF', 'seed', 's1', 'idem-1')",
      )
      .run();

    await expect(
      db.prepare("UPDATE ledger_entries SET amount = 9999 WHERE id = 'l1'").run(),
    ).rejects.toThrow();

    await expect(db.prepare("DELETE FROM ledger_entries WHERE id = 'l1'").run()).rejects.toThrow();
  });
});
