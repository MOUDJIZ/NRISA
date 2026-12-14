import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Miniflare } from 'miniflare';
import { resolve } from 'node:path';
import { createApp } from '../src/app';
import { hashPassword } from '../src/lib/crypto';
import { computeTotpCode, encryptTotpSecret, generateTotpSecret } from '../src/lib/totp';
import type { EnvBindings } from '../src/types/env';
import { applyAllMigrations } from './helpers/d1';

// Minimal valid 1x1 PNG bytes (magic header 89 50 4E 47 0D 0A 1A 0A ...)
const SAMPLE_PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

class InMemoryR2Bucket {
  private readonly store = new Map<string, { data: Uint8Array; contentType?: string }>();

  async put(
    key: string,
    value: ArrayBuffer | Uint8Array | string,
    opts?: { httpMetadata?: { contentType?: string } },
  ) {
    const data =
      value instanceof Uint8Array
        ? value
        : typeof value === 'string'
          ? new TextEncoder().encode(value)
          : new Uint8Array(value);
    this.store.set(key, { data, contentType: opts?.httpMetadata?.contentType });
  }

  async get(key: string) {
    const entry = this.store.get(key);
    if (!entry) return null;
    return {
      body: entry.data.buffer.slice(entry.data.byteOffset, entry.data.byteOffset + entry.data.byteLength),
      httpMetadata: { contentType: entry.contentType },
    };
  }

  async delete(key: string) {
    this.store.delete(key);
  }
}

describe('Bloc C — Apparence de l’application (Logo R2, Entête & Pied de page)', () => {
  let mf: Miniflare;
  let db: D1Database;
  let kv: KVNamespace;
  let bucket: InMemoryR2Bucket;
  let app: ReturnType<typeof createApp>;

  const jwtSecret = 'test-nrisa-bloc-c-jwt-secret-minimum-32-chars!';
  const totpKey = 'test-nrisa-bloc-c-totp-secret-minimum-32-chars!';
  const docsKey = 'test-nrisa-bloc-c-docs-secret-minimum-32-chars!';
  const superTotpSecret = generateTotpSecret();
  const modTotpSecret = generateTotpSecret();

  let superAdminToken = '';
  let moderatorToken = '';

  function createEnv(): EnvBindings {
    return {
      DB: db,
      DOCS_BUCKET: bucket as unknown as R2Bucket,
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
      OTP_PEPPER: 'test-nrisa-bloc-c-otp-pepper-32chars!',
    };
  }

  async function loginAdmin(email: string, totpSecret: string, ip: string): Promise<string> {
    const loginRes = await app.request(
      '/v1/admin/auth/login',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': ip },
        body: JSON.stringify({ identifier: email, password: 'AdminSuper#2026!Secure' }),
      },
      createEnv(),
    );
    expect(loginRes.status).toBe(200);
    const { challengeToken } = (await loginRes.json()) as { challengeToken: string };
    const code = await computeTotpCode(totpSecret, Math.floor(Date.now() / 1000 / 30));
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
      d1Databases: { DB: 'bloc-c-branding-test-db' },
      kvNamespaces: ['SETTINGS_KV'],
    });
    db = await mf.getD1Database('DB');
    kv = (await mf.getKVNamespace('SETTINGS_KV')) as unknown as KVNamespace;
    bucket = new InMemoryR2Bucket();
    await applyAllMigrations(db, resolve(__dirname, '..', 'migrations'));

    app = createApp();

    const pwHash = await hashPassword('AdminSuper#2026!Secure');
    const superEnc = await encryptTotpSecret(superTotpSecret, totpKey);
    const modEnc = await encryptTotpSecret(modTotpSecret, totpKey);

    await db
      .prepare(
        `INSERT INTO users (id, phone, email, password_hash, full_name, roles_json, admin_internal_role, country_code, preferred_locale, status, phone_verified_at, totp_secret_enc, totp_enabled, terms_accepted_at, terms_version)
         VALUES
         ('bc_super', '+22670770001', 'super.bc@nrisa.bf', ?, 'Super BC', '["admin"]', 'super_admin', 'BF', 'fr', 'active', datetime('now'), ?, 1, datetime('now'), '2026.1'),
         ('bc_mod',   '+22670770002', 'mod.bc@nrisa.bf',   ?, 'Mod BC',   '["admin"]', 'moderator',   'BF', 'fr', 'active', datetime('now'), ?, 1, datetime('now'), '2026.1')`,
      )
      .bind(pwHash, superEnc, pwHash, modEnc)
      .run();

    superAdminToken = await loginAdmin('super.bc@nrisa.bf', superTotpSecret, '198.51.100.31');
    moderatorToken = await loginAdmin('mod.bc@nrisa.bf', modTotpSecret, '198.51.100.32');
  }, 120_000);

  afterAll(async () => {
    await mf.dispose();
  });

  it('1. RBAC + mise à jour entête/pied de page/couleurs + exposition dans /v1/meta + rejet hex invalide', async () => {
    const forbidden = await app.request(
      '/v1/admin/branding',
      { method: 'GET', headers: { Authorization: `Bearer ${moderatorToken}` } },
      createEnv(),
    );
    expect(forbidden.status).toBe(403);

    const invalidHex = await app.request(
      '/v1/admin/branding',
      {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${superAdminToken}` },
        body: JSON.stringify({ headerBgColor: 'red' }),
      },
      createEnv(),
    );
    expect(invalidHex.status).toBe(400);

    const putRes = await app.request(
      '/v1/admin/branding',
      {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${superAdminToken}` },
        body: JSON.stringify({
          appTitle: 'NRISA Burkina',
          showLogo: true,
          showHeader: false,
          headerBgColor: '#004488',
          headerTextColor: '#ffffff',
          footerBgColor: '#111827',
          footerActiveIconColor: '#22c55e',
          footerInactiveIconColor: '#9ca3af',
        }),
      },
      createEnv(),
    );
    expect(putRes.status).toBe(200);

    const metaRes = await app.request('/v1/meta', { method: 'GET' }, createEnv());
    expect(metaRes.status).toBe(200);
    const meta = (await metaRes.json()) as {
      branding: {
        appTitle: string;
        showLogo: boolean;
        showHeader: boolean;
        headerBgColor: string;
        headerTextColor: string;
        footerBgColor: string;
        footerActiveIconColor: string;
        footerInactiveIconColor: string;
      };
    };
    expect(meta.branding.appTitle).toBe('NRISA Burkina');
    expect(meta.branding.showLogo).toBe(true);
    expect(meta.branding.showHeader).toBe(false);
    expect(meta.branding.headerBgColor).toBe('#004488');
    expect(meta.branding.headerTextColor).toBe('#FFFFFF');
    expect(meta.branding.footerBgColor).toBe('#111827');
    expect(meta.branding.footerActiveIconColor).toBe('#22C55E');
    expect(meta.branding.footerInactiveIconColor).toBe('#9CA3AF');
  });

  it('2. Upload logo PNG dans R2 + service public /v1/branding/logo + rejet SVG + suppression + reset', async () => {
    // Rejet d'un faux fichier / SVG (sécurité anti-XSS)
    const svgBase64 = btoa('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');
    const badLogoRes = await app.request(
      '/v1/admin/branding/logo',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${superAdminToken}` },
        body: JSON.stringify({ dataBase64: svgBase64 }),
      },
      createEnv(),
    );
    expect(badLogoRes.status).toBe(400);

    // Upload d'un PNG valide
    const uploadRes = await app.request(
      '/v1/admin/branding/logo',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${superAdminToken}` },
        body: JSON.stringify({ dataBase64: SAMPLE_PNG_BASE64 }),
      },
      createEnv(),
    );
    expect(uploadRes.status).toBe(200);
    const { branding } = (await uploadRes.json()) as {
      branding: { hasLogo: boolean; logoUrl: string; logoVersion: number };
    };
    expect(branding.hasLogo).toBe(true);
    expect(branding.logoUrl).toBe(`/v1/branding/logo?v=${branding.logoVersion}`);

    // Lecture publique du logo
    const logoAssetRes = await app.request(branding.logoUrl, { method: 'GET' }, createEnv());
    expect(logoAssetRes.status).toBe(200);
    expect(logoAssetRes.headers.get('content-type')).toBe('image/png');
    expect(logoAssetRes.headers.get('x-content-type-options')).toBe('nosniff');

    // Suppression du logo
    const delRes = await app.request(
      '/v1/admin/branding/logo',
      { method: 'DELETE', headers: { Authorization: `Bearer ${superAdminToken}` } },
      createEnv(),
    );
    expect(delRes.status).toBe(200);
    const afterDel = await app.request('/v1/branding/logo', { method: 'GET' }, createEnv());
    expect(afterDel.status).toBe(404);

    // Réinitialisation des couleurs et de l'entête
    const resetRes = await app.request(
      '/v1/admin/branding/reset',
      { method: 'POST', headers: { Authorization: `Bearer ${superAdminToken}` } },
      createEnv(),
    );
    expect(resetRes.status).toBe(200);
    const { branding: resetBranding } = (await resetRes.json()) as {
      branding: { appTitle: string; showHeader: boolean; headerBgColor: string | null; footerBgColor: string | null };
    };
    expect(resetBranding.appTitle).toBe('NRISA');
    expect(resetBranding.showHeader).toBe(true);
    expect(resetBranding.headerBgColor).toBeNull();
    expect(resetBranding.footerBgColor).toBeNull();
  });
});
