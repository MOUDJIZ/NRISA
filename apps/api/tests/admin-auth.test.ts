import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { Miniflare } from 'miniflare';
import { resolve } from 'node:path';
import { createApp } from '../src/app';
import { clearCloudflareAccessJwksCache } from '../src/lib/cloudflare-access';
import { hashPassword } from '../src/lib/crypto';
import {
  computeTotpCode,
  decryptTotpSecret,
  encryptTotpSecret,
  generateTotpSecret,
  verifyTotpCode,
} from '../src/lib/totp';
import { requireAdminAuth, requireRecentAdminReauth } from '../src/middleware/auth';
import type { EnvBindings } from '../src/types/env';
import { applyAllMigrations } from './helpers/d1';

function b64Url(input: string | Uint8Array): string {
  const buf = typeof input === 'string' ? Buffer.from(input, 'utf-8') : Buffer.from(input);
  return buf.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

async function createSignedCloudflareAccessJwt(params: {
  privateKey: CryptoKey;
  kid: string;
  teamDomain: string;
  aud: string;
  email: string;
  expOffsetSeconds?: number;
}): Promise<string> {
  const nowSec = Math.floor(Date.now() / 1000);
  const header = b64Url(JSON.stringify({ alg: 'RS256', typ: 'JWT', kid: params.kid }));
  const payload = b64Url(
    JSON.stringify({
      aud: [params.aud],
      iss: `https://${params.teamDomain}`,
      email: params.email,
      iat: nowSec,
      nbf: nowSec - 10,
      exp: nowSec + (params.expOffsetSeconds ?? 600),
    }),
  );
  const signingInput = `${header}.${payload}`;
  const sig = new Uint8Array(
    await crypto.subtle.sign(
      'RSASSA-PKCS1-v1_5',
      params.privateKey,
      new TextEncoder().encode(signingInput),
    ),
  );
  return `${signingInput}.${b64Url(sig)}`;
}

describe('API Auth Admin 2FA & Sessions courtes — Étape 1.7', () => {
  let mf: Miniflare;
  let db: D1Database;
  let app: ReturnType<typeof createApp>;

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
      JWT_ACCESS_SECRET: 'test-nrisa-jwt-access-secret-minimum-32-chars',
      ADMIN_TOTP_SECRET: 'test-nrisa-totp-secret-minimum-32-chars',
      OTP_PEPPER: 'test-nrisa-otp-pepper-32-chars',
      ...overrides,
    };
  }

  beforeAll(async () => {
    mf = new Miniflare({
      modules: true,
      script: 'export default { fetch() { return new Response("ok"); } }',
      d1Databases: { DB: 'test-admin-auth-db' },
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
    // Route factice pour vérifier la garde requireRecentAdminReauth
    app.post(
      '/v1/admin/test-sensitive',
      requireAdminAuth,
      requireRecentAdminReauth(300),
      (c) => c.json({ ok: true, adminId: c.get('adminUser')!.id }),
    );

    await db.exec(
      'DELETE FROM admin_sessions; DELETE FROM admin_mfa_challenges; DELETE FROM admin_audit_logs; DELETE FROM rate_limit_buckets; DELETE FROM security_logs; DELETE FROM refresh_tokens; DELETE FROM users;',
    );

    const pwHash = await hashPassword('NrisaAdmin#2026!');

    await db
      .prepare(
        `INSERT INTO users (id, phone, email, password_hash, full_name, roles_json, admin_internal_role, country_code, preferred_locale, status, phone_verified_at, totp_enabled, terms_accepted_at, terms_version)
         VALUES ('adm_1', '+22670000100', 'admin@nrisa.bf', ?, 'Fatouma Konate', '["client","admin"]', 'super_admin', 'BF', 'fr', 'active', datetime('now'), 0, datetime('now'), '2026.1')`,
      )
      .bind(pwHash)
      .run();

    await db
      .prepare(
        `INSERT INTO users (id, phone, email, password_hash, full_name, roles_json, admin_internal_role, country_code, preferred_locale, status, phone_verified_at, totp_enabled, terms_accepted_at, terms_version)
         VALUES ('usr_client', '+22670000200', 'client@nrisa.bf', ?, 'Client Standard', '["client"]', NULL, 'BF', 'fr', 'active', datetime('now'), 0, datetime('now'), '2026.1')`,
      )
      .bind(pwHash)
      .run();
  });

  it('génère, chiffre, vérifie un secret TOTP RFC 6238 et empêche le rejeu du même pas', async () => {
    const secret = generateTotpSecret();
    expect(secret.length).toBeGreaterThanOrEqual(32);

    const key = 'test-nrisa-totp-secret-minimum-32-chars';
    const encrypted = await encryptTotpSecret(secret, key);
    expect(encrypted).not.toContain(secret);
    expect(await decryptTotpSecret(encrypted, key)).toBe(secret);

    const fixedMs = Date.UTC(2026, 5, 1, 12, 0, 10);
    const step = Math.floor(fixedMs / 1000 / 30);
    const code = await computeTotpCode(secret, step);
    expect(code).toMatch(/^\d{6}$/);

    const first = await verifyTotpCode({ secretBase32: secret, code, nowMs: fixedMs });
    expect(first).toEqual({ valid: true, matchedStep: step });

    const replay = await verifyTotpCode({
      secretBase32: secret,
      code,
      lastUsedStep: first.matchedStep,
      nowMs: fixedMs,
    });
    expect(replay.valid).toBe(false);
  });

  it('refuse un compte client non-admin avec la même erreur uniforme 401', async () => {
    const clientRes = await app.request(
      '/v1/admin/auth/login',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '102.176.50.1' },
        body: JSON.stringify({ identifier: 'client@nrisa.bf', password: 'NrisaAdmin#2026!' }),
      },
      createEnv(),
    );
    const unknownRes = await app.request(
      '/v1/admin/auth/login',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '102.176.50.2' },
        body: JSON.stringify({ identifier: 'nobody@nrisa.bf', password: 'NrisaAdmin#2026!' }),
      },
      createEnv(),
    );

    expect(clientRes.status).toBe(401);
    expect(unknownRes.status).toBe(401);
    const cErr = (await clientRes.json()) as { error: { code: string; message: string } };
    const uErr = (await unknownRes.json()) as { error: { code: string; message: string } };
    expect(cErr.error).toMatchObject({ code: uErr.error.code, message: uErr.error.message });
  });

  it('enrôle la 2FA TOTP obligatoire à la 1re connexion puis exige un code 2FA à la 2e connexion (avec anti-rejeu)', async () => {
    // 1re connexion : exige enrôlement TOTP
    const login1 = await app.request(
      '/v1/admin/auth/login',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '102.176.50.10' },
        body: JSON.stringify({ identifier: 'admin@nrisa.bf', password: 'NrisaAdmin#2026!' }),
      },
      createEnv(),
    );
    expect(login1.status).toBe(200);
    const ch1 = (await login1.json()) as {
      mfaRequired: boolean;
      mfaEnrollmentRequired: boolean;
      challengeToken: string;
      manualSecret: string;
      otpauthUri: string;
    };
    expect(ch1.mfaRequired).toBe(true);
    expect(ch1.mfaEnrollmentRequired).toBe(true);
    expect(ch1.manualSecret).toBeTruthy();
    expect(ch1.otpauthUri).toContain('otpauth://totp/');

    // Mauvais code rejeté
    const badEnroll = await app.request(
      '/v1/admin/auth/mfa/enroll',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '102.176.50.10' },
        body: JSON.stringify({ challengeToken: ch1.challengeToken, code: '000000' }),
      },
      createEnv(),
    );
    expect(badEnroll.status).toBe(401);

    // Code valide basé sur le pas précédent (-1) pour laisser le pas courant disponible ensuite
    const currentStep = Math.floor(Date.now() / 1000 / 30);
    const enrollCode = await computeTotpCode(ch1.manualSecret, currentStep - 1);
    const enrollOk = await app.request(
      '/v1/admin/auth/mfa/enroll',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '102.176.50.10' },
        body: JSON.stringify({ challengeToken: ch1.challengeToken, code: enrollCode }),
      },
      createEnv(),
    );
    expect(enrollOk.status).toBe(200);
    const session1 = (await enrollOk.json()) as {
      accessToken: string;
      inactivityTimeoutSeconds: number;
      user: { internalRole: string; totpEnabled: boolean };
    };
    expect(session1.user.internalRole).toBe('super_admin');
    expect(session1.user.totpEnabled).toBe(true);
    expect(session1.inactivityTimeoutSeconds).toBe(900);

    // Le jeton admin est isolé des routes clients (/v1/auth/me)
    const crossRoute = await app.request(
      '/v1/auth/me',
      { method: 'GET', headers: { Authorization: `Bearer ${session1.accessToken}` } },
      createEnv(),
    );
    expect(crossRoute.status).toBe(401);

    // 2e connexion : demande uniquement le code 2FA (pas de secret en clair renvoyé)
    const login2 = await app.request(
      '/v1/admin/auth/login',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '102.176.50.10' },
        body: JSON.stringify({ identifier: 'admin@nrisa.bf', password: 'NrisaAdmin#2026!' }),
      },
      createEnv(),
    );
    expect(login2.status).toBe(200);
    const ch2 = (await login2.json()) as {
      mfaEnrollmentRequired: boolean;
      challengeToken: string;
      manualSecret?: string;
    };
    expect(ch2.mfaEnrollmentRequired).toBe(false);
    expect(ch2.manualSecret).toBeUndefined();

    // Rejeu du code d'enrôlement (pas précédent) refusé
    const replayEnrollCode = await app.request(
      '/v1/admin/auth/mfa/verify',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '102.176.50.10' },
        body: JSON.stringify({ challengeToken: ch2.challengeToken, code: enrollCode }),
      },
      createEnv(),
    );
    expect(replayEnrollCode.status).toBe(401);

    // Pas courant accepté
    const verifyCode = await computeTotpCode(ch1.manualSecret, currentStep);
    const verifyOk = await app.request(
      '/v1/admin/auth/mfa/verify',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '102.176.50.10' },
        body: JSON.stringify({ challengeToken: ch2.challengeToken, code: verifyCode }),
      },
      createEnv(),
    );
    expect(verifyOk.status).toBe(200);
    const session2 = (await verifyOk.json()) as { accessToken: string };

    // Déconnexion révoque immédiatement la session
    const logoutRes = await app.request(
      '/v1/admin/auth/logout',
      {
        method: 'POST',
        headers: { Authorization: `Bearer ${session2.accessToken}` },
      },
      createEnv(),
    );
    expect(logoutRes.status).toBe(200);

    const meAfterLogout = await app.request(
      '/v1/admin/auth/me',
      { method: 'GET', headers: { Authorization: `Bearer ${session2.accessToken}` } },
      createEnv(),
    );
    expect(meAfterLogout.status).toBe(401);
  });

  it('applique la déconnexion automatique après inactivité, la re-confirmation sensible et Cloudflare Access', async () => {
    // Pré-enrôler la 2FA pour adm_1
    const secret = generateTotpSecret();
    const enc = await encryptTotpSecret(secret, 'test-nrisa-totp-secret-minimum-32-chars');
    await db
      .prepare('UPDATE users SET totp_secret_enc = ?, totp_enabled = 1 WHERE id = ?')
      .bind(enc, 'adm_1')
      .run();

    clearCloudflareAccessJwksCache();
    const cfTeamDomain = 'nrisa-team.cloudflareaccess.com';
    const cfAud = 'nrisa-admin-aud-tag-2026';
    const cfKeyPair = (await crypto.subtle.generateKey(
      {
        name: 'RSASSA-PKCS1-v1_5',
        modulusLength: 2048,
        publicExponent: new Uint8Array([1, 0, 1]),
        hash: 'SHA-256',
      },
      true,
      ['sign', 'verify'],
    )) as CryptoKeyPair;
    const cfPublicJwk = {
      ...((await crypto.subtle.exportKey('jwk', cfKeyPair.publicKey)) as JsonWebKey),
      kid: 'cf-key-1',
      alg: 'RS256',
      use: 'sig',
    };
    let accessToken = '';
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      if (String(input).includes('/cdn-cgi/access/certs')) {
        return new Response(JSON.stringify({ keys: [cfPublicJwk] }), { status: 200 });
      }
      throw new Error(`Unexpected fetch: ${String(input)}`);
    });

    try {
      const cfEnv = createEnv({
        CLOUDFLARE_ACCESS_REQUIRED: 'true',
        CLOUDFLARE_ACCESS_TEAM_DOMAIN: cfTeamDomain,
        CLOUDFLARE_ACCESS_AUD: cfAud,
      });

      // Un en-tête CF-Access-Jwt-Assertion non signé / factice doit être rejeté (403)
      const forgedCfLogin = await app.request(
        '/v1/admin/auth/login',
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'CF-Connecting-IP': '102.176.50.19',
            'CF-Access-Jwt-Assertion': 'cf-jwt-ok',
            'CF-Access-Authenticated-User-Email': 'admin@nrisa.bf',
          },
          body: JSON.stringify({ identifier: 'admin@nrisa.bf', password: 'NrisaAdmin#2026!' }),
        },
        cfEnv,
      );
      expect(forgedCfLogin.status).toBe(403);

      const validCfJwt = await createSignedCloudflareAccessJwt({
        privateKey: cfKeyPair.privateKey,
        kid: 'cf-key-1',
        teamDomain: cfTeamDomain,
        aud: cfAud,
        email: 'admin@nrisa.bf',
      });

      const loginRes = await app.request(
        '/v1/admin/auth/login',
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'CF-Connecting-IP': '102.176.50.20',
            'CF-Access-Jwt-Assertion': validCfJwt,
            'CF-Access-Authenticated-User-Email': 'admin@nrisa.bf',
          },
          body: JSON.stringify({ identifier: 'admin@nrisa.bf', password: 'NrisaAdmin#2026!' }),
        },
        cfEnv,
      );
      expect(loginRes.status).toBe(200);
      const { challengeToken } = (await loginRes.json()) as { challengeToken: string };

      const code = await computeTotpCode(secret, Math.floor(Date.now() / 1000 / 30));
      const mfaRes = await app.request(
        '/v1/admin/auth/mfa/verify',
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'CF-Connecting-IP': '102.176.50.20',
            'CF-Access-Jwt-Assertion': validCfJwt,
            'CF-Access-Authenticated-User-Email': 'admin@nrisa.bf',
          },
          body: JSON.stringify({ challengeToken, code }),
        },
        cfEnv,
      );
      expect(mfaRes.status).toBe(200);
      const mfaData = (await mfaRes.json()) as {
        accessToken: string;
        csrfToken: string;
      };
      accessToken = mfaData.accessToken;
      const { csrfToken } = mfaData;
      const headersWithSetCookie = mfaRes.headers as Headers & { getSetCookie?: () => string[] };
      const setCookies = headersWithSetCookie.getSetCookie?.() ?? [
        mfaRes.headers.get('set-cookie') ?? '',
      ];
      const joinedCookies = setCookies.join('\n');
      expect(joinedCookies).toContain('nrisa_admin_session=');
      expect(joinedCookies).toContain('HttpOnly');
      expect(joinedCookies).toContain('SameSite=Strict');
      expect(joinedCookies).toContain(`nrisa_admin_csrf=${csrfToken}`);

      // Sans en-têtes Cloudflare Access -> 403 lorsque CLOUDFLARE_ACCESS_REQUIRED=true
      const missingCfAccess = await app.request(
        '/v1/admin/auth/me',
        { method: 'GET', headers: { Authorization: `Bearer ${accessToken}` } },
        cfEnv,
      );
      expect(missingCfAccess.status).toBe(403);

      // Authentification par cookie HttpOnly sans en-tête Authorization
      const cookieHeader = `nrisa_admin_session=${encodeURIComponent(accessToken)}; nrisa_admin_csrf=${encodeURIComponent(csrfToken)}`;
      const meViaCookie = await app.request(
        '/v1/admin/auth/me',
        { method: 'GET', headers: { Cookie: cookieHeader } },
        createEnv(),
      );
      expect(meViaCookie.status).toBe(200);

      // Mutation via cookie sans X-CSRF-Token -> rejetée (403 CSRF_TOKEN_INVALID)
      const missingCsrf = await app.request(
        '/v1/admin/auth/reauth',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Cookie: cookieHeader },
          body: JSON.stringify({ password: 'NrisaAdmin#2026!' }),
        },
        createEnv(),
      );
      expect(missingCsrf.status).toBe(403);

      // Mutation via cookie avec origine étrangère -> rejetée (403 CSRF_ORIGIN_FORBIDDEN)
      const evilOriginCsrf = await app.request(
        '/v1/admin/auth/reauth',
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Cookie: cookieHeader,
            'X-CSRF-Token': csrfToken,
            Origin: 'https://evil-attacker.example',
          },
          body: JSON.stringify({ password: 'NrisaAdmin#2026!' }),
        },
        createEnv(),
      );
      expect(evilOriginCsrf.status).toBe(403);

      // Mutation via cookie avec X-CSRF-Token valide -> autorisée (200)
      const validCsrfReauth = await app.request(
        '/v1/admin/auth/reauth',
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Cookie: cookieHeader,
            'X-CSRF-Token': csrfToken,
            Origin: 'http://localhost:5173',
          },
          body: JSON.stringify({ password: 'NrisaAdmin#2026!' }),
        },
        createEnv(),
      );
      expect(validCsrfReauth.status).toBe(200);

      // Simuler une re-confirmation périmée (10 min) -> action sensible bloquée (403)
      const tenMinAgo = new Date(Date.now() - 10 * 60 * 1000).toISOString();
      await db
        .prepare('UPDATE admin_sessions SET last_reauth_at = ? WHERE user_id = ?')
        .bind(tenMinAgo, 'adm_1')
        .run();

      const staleSensitive = await app.request(
        '/v1/admin/test-sensitive',
        { method: 'POST', headers: { Authorization: `Bearer ${accessToken}` } },
        createEnv(),
      );
      expect(staleSensitive.status).toBe(403);

      // Re-confirmation par mot de passe -> action sensible autorisée
      const reauthRes = await app.request(
        '/v1/admin/auth/reauth',
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${accessToken}`,
          },
          body: JSON.stringify({ password: 'NrisaAdmin#2026!' }),
        },
        createEnv(),
      );
      expect(reauthRes.status).toBe(200);

      const allowedSensitive = await app.request(
        '/v1/admin/test-sensitive',
        { method: 'POST', headers: { Authorization: `Bearer ${accessToken}` } },
        createEnv(),
      );
      expect(allowedSensitive.status).toBe(200);
    } finally {
      fetchSpy.mockRestore();
    }

    // Simuler inactivité de 20 min -> /me coupe la session (401 ADMIN_SESSION_INACTIVE)
    const twentyMinAgo = new Date(Date.now() - 20 * 60 * 1000).toISOString();
    await db
      .prepare('UPDATE admin_sessions SET last_activity_at = ? WHERE user_id = ?')
      .bind(twentyMinAgo, 'adm_1')
      .run();

    const inactiveRes = await app.request(
      '/v1/admin/auth/me',
      { method: 'GET', headers: { Authorization: `Bearer ${accessToken}` } },
      createEnv(),
    );
    expect(inactiveRes.status).toBe(401);
    const inactiveErr = (await inactiveRes.json()) as { error: { code: string } };
    expect(inactiveErr.error.code).toBe('ADMIN_SESSION_INACTIVE');
  });

  it('couvre verrouillage progressif, rate-limit, Turnstile, reauth TOTP et expiration absolue', async () => {
    const secret = generateTotpSecret();
    const enc = await encryptTotpSecret(secret, 'test-nrisa-totp-secret-minimum-32-chars');
    await db
      .prepare('UPDATE users SET totp_secret_enc = ?, totp_enabled = 1 WHERE id = ?')
      .bind(enc, 'adm_1')
      .run();

    // Reauth par code TOTP + erreur mauvais TOTP/mot de passe + session expirée par expires_at
    const loginOk = await app.request(
      '/v1/admin/auth/login',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '102.176.50.30' },
        body: JSON.stringify({ identifier: 'admin@nrisa.bf', password: 'NrisaAdmin#2026!' }),
      },
      createEnv(),
    );
    expect(loginOk.status).toBe(200);
    const { challengeToken } = (await loginOk.json()) as { challengeToken: string };
    const step = Math.floor(Date.now() / 1000 / 30);
    const verifyCode = await computeTotpCode(secret, step - 1);

    const mfaRes = await app.request(
      '/v1/admin/auth/mfa/verify',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '102.176.50.30' },
        body: JSON.stringify({ challengeToken, code: verifyCode }),
      },
      createEnv(),
    );
    expect(mfaRes.status).toBe(200);
    const { accessToken } = (await mfaRes.json()) as { accessToken: string };

    // Mauvais mot de passe sur /reauth -> 401
    const badReauthPw = await app.request(
      '/v1/admin/auth/reauth',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${accessToken}` },
        body: JSON.stringify({ password: 'WrongPassword!' }),
      },
      createEnv(),
    );
    expect(badReauthPw.status).toBe(401);

    // Mauvais TOTP sur /reauth -> 401
    const badReauthTotp = await app.request(
      '/v1/admin/auth/reauth',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${accessToken}` },
        body: JSON.stringify({ totpCode: '000000' }),
      },
      createEnv(),
    );
    expect(badReauthTotp.status).toBe(401);

    // Reauth valide par code TOTP
    const reauthTotpCode = await computeTotpCode(secret, step);
    const okReauthTotp = await app.request(
      '/v1/admin/auth/reauth',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${accessToken}` },
        body: JSON.stringify({ totpCode: reauthTotpCode }),
      },
      createEnv(),
    );
    expect(okReauthTotp.status).toBe(200);

    // Simuler expires_at dépassé -> 401 ADMIN_SESSION_EXPIRED
    await db
      .prepare('UPDATE admin_sessions SET expires_at = ? WHERE user_id = ?')
      .bind(new Date(Date.now() - 60_000).toISOString(), 'adm_1')
      .run();

    const expiredRes = await app.request(
      '/v1/admin/auth/me',
      { method: 'GET', headers: { Authorization: `Bearer ${accessToken}` } },
      createEnv(),
    );
    expect(expiredRes.status).toBe(401);
    expect(((await expiredRes.json()) as { error: { code: string } }).error.code).toBe(
      'ADMIN_SESSION_EXPIRED',
    );

    // Turnstile exigé sur /v1/admin/auth/login quand configuré
    const turnstileFail = await app.request(
      '/v1/admin/auth/login',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '102.176.50.31' },
        body: JSON.stringify({ identifier: 'admin@nrisa.bf', password: 'NrisaAdmin#2026!' }),
      },
      createEnv({ TURNSTILE_SECRET_KEY: 'turnstile-secret-key' }),
    );
    expect(turnstileFail.status).toBe(403);

    // Verrouillage progressif et rate-limit 429 sur /v1/admin/auth/login
    for (let i = 0; i < 10; i++) {
      const fail = await app.request(
        '/v1/admin/auth/login',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '102.176.50.99' },
          body: JSON.stringify({ identifier: 'admin@nrisa.bf', password: 'WrongPassword!123' }),
        },
        createEnv(),
      );
      expect(fail.status).toBe(401);
    }

    const rateBlocked = await app.request(
      '/v1/admin/auth/login',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '102.176.50.99' },
        body: JSON.stringify({ identifier: 'admin@nrisa.bf', password: 'NrisaAdmin#2026!' }),
      },
      createEnv(),
    );
    expect(rateBlocked.status).toBe(429);
  }, 30_000);

  it('permet à un admin authentifié de changer son mot de passe avec 2FA et révoque ses autres sessions', async () => {
    const secret = generateTotpSecret();
    const enc = await encryptTotpSecret(secret, 'test-nrisa-totp-secret-minimum-32-chars');
    await db
      .prepare('UPDATE users SET totp_secret_enc = ?, totp_enabled = 1 WHERE id = ?')
      .bind(enc, 'adm_1')
      .run();

    // Connexion session 1
    const login1 = await app.request(
      '/v1/admin/auth/login',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '102.176.60.1' },
        body: JSON.stringify({ identifier: 'admin@nrisa.bf', password: 'NrisaAdmin#2026!' }),
      },
      createEnv(),
    );
    expect(login1.status).toBe(200);
    const ch1 = (await login1.json()) as { challengeToken: string };
    const baseStep = Math.floor(Date.now() / 1000 / 30);
    const code1 = await computeTotpCode(secret, baseStep - 1);
    const mfa1 = await app.request(
      '/v1/admin/auth/mfa/verify',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '102.176.60.1' },
        body: JSON.stringify({ challengeToken: ch1.challengeToken, code: code1 }),
      },
      createEnv(),
    );
    expect(mfa1.status).toBe(200);
    const sess1 = (await mfa1.json()) as { accessToken: string };

    // Connexion session 2 (autre appareil)
    const login2 = await app.request(
      '/v1/admin/auth/login',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '102.176.60.2' },
        body: JSON.stringify({ identifier: 'admin@nrisa.bf', password: 'NrisaAdmin#2026!' }),
      },
      createEnv(),
    );
    expect(login2.status).toBe(200);
    const ch2 = (await login2.json()) as { challengeToken: string };
    const code2 = await computeTotpCode(secret, baseStep);
    const mfa2 = await app.request(
      '/v1/admin/auth/mfa/verify',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '102.176.60.2' },
        body: JSON.stringify({ challengeToken: ch2.challengeToken, code: code2 }),
      },
      createEnv(),
    );
    expect(mfa2.status).toBe(200);
    const sess2 = (await mfa2.json()) as { accessToken: string };

    // Rejette propriété inattendue (validation stricte)
    const extraPropRes = await app.request(
      '/v1/admin/auth/password/change',
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${sess2.accessToken}`,
        },
        body: JSON.stringify({
          currentPassword: 'NrisaAdmin#2026!',
          newPassword: 'NouveauAdmin#2027!',
          totpCode: '123456',
          role: 'super_admin',
        }),
      },
      createEnv(),
    );
    expect(extraPropRes.status).toBe(400);

    // Rejette mauvais mot de passe actuel -> 401
    const badCurrentRes = await app.request(
      '/v1/admin/auth/password/change',
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${sess2.accessToken}`,
        },
        body: JSON.stringify({
          currentPassword: 'WrongPassword#2026!',
          newPassword: 'NouveauAdmin#2027!',
          totpCode: '000000',
        }),
      },
      createEnv(),
    );
    expect(badCurrentRes.status).toBe(401);

    // Rejette absence de code 2FA quand 2FA active -> 400 TOTP_REQUIRED
    const missingTotpRes = await app.request(
      '/v1/admin/auth/password/change',
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${sess2.accessToken}`,
        },
        body: JSON.stringify({
          currentPassword: 'NrisaAdmin#2026!',
          newPassword: 'NouveauAdmin#2027!',
        }),
      },
      createEnv(),
    );
    expect(missingTotpRes.status).toBe(400);

    // Changement valide avec code TOTP étape suivante -> 200 et révocation session 1
    const code3 = await computeTotpCode(secret, baseStep + 1);
    const changeOkRes = await app.request(
      '/v1/admin/auth/password/change',
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${sess2.accessToken}`,
        },
        body: JSON.stringify({
          currentPassword: 'NrisaAdmin#2026!',
          newPassword: 'NouveauAdmin#2027!',
          totpCode: code3,
        }),
      },
      createEnv(),
    );
    expect(changeOkRes.status).toBe(200);
    const changeData = (await changeOkRes.json()) as {
      ok: boolean;
      revokedOtherSessions: number;
    };
    expect(changeData.ok).toBe(true);
    expect(changeData.revokedOtherSessions).toBe(1);

    // Session 1 révoquée -> 401, Session 2 toujours active -> 200
    const s1Me = await app.request(
      '/v1/admin/auth/me',
      { method: 'GET', headers: { Authorization: `Bearer ${sess1.accessToken}` } },
      createEnv(),
    );
    expect(s1Me.status).toBe(401);

    const s2Me = await app.request(
      '/v1/admin/auth/me',
      { method: 'GET', headers: { Authorization: `Bearer ${sess2.accessToken}` } },
      createEnv(),
    );
    expect(s2Me.status).toBe(200);

    // Ancien mot de passe refusé, nouveau mot de passe accepté
    const oldLogin = await app.request(
      '/v1/admin/auth/login',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '102.176.60.3' },
        body: JSON.stringify({ identifier: 'admin@nrisa.bf', password: 'NrisaAdmin#2026!' }),
      },
      createEnv(),
    );
    expect(oldLogin.status).toBe(401);

    const newLogin = await app.request(
      '/v1/admin/auth/login',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '102.176.60.3' },
        body: JSON.stringify({ identifier: 'admin@nrisa.bf', password: 'NouveauAdmin#2027!' }),
      },
      createEnv(),
    );
    expect(newLogin.status).toBe(200);
  }, 30_000);
});
