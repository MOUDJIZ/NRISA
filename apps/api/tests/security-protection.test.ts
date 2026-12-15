import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { Miniflare } from 'miniflare';
import { resolve } from 'node:path';
import { createApp } from '../src/app';
import { clearIntegrityVerifierCaches } from '../src/lib/app-integrity';
import { hashPassword } from '../src/lib/crypto';
import { computeAccountLockUntil } from '../src/lib/rate-limit';
import { CloudflareTurnstileVerifier, type TurnstileVerifier } from '../src/lib/turnstile';
import type { EnvBindings } from '../src/types/env';
import { applyAllMigrations } from './helpers/d1';

class FakeTurnstileVerifier implements TurnstileVerifier {
  constructor(private readonly expectedToken = 'valid-turnstile-token') {}

  async verify(params: { token: string; remoteIp: string | null; secretKey: string }) {
    if (params.token === this.expectedToken && params.secretKey.length > 0) {
      return { success: true };
    }
    return { success: false, errorCodes: ['invalid-input-response'] };
  }
}

function cborEncodeUint(major: number, n: number): Uint8Array {
  const prefix = major << 5;
  if (n < 24) return new Uint8Array([prefix | n]);
  if (n < 256) return new Uint8Array([prefix | 24, n]);
  return new Uint8Array([prefix | 25, (n >> 8) & 0xff, n & 0xff]);
}

function cborConcat(parts: Uint8Array[]): Uint8Array {
  const total = parts.reduce((sum, p) => sum + p.length, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const p of parts) {
    out.set(p, offset);
    offset += p.length;
  }
  return out;
}

function cborText(str: string): Uint8Array {
  const bytes = new TextEncoder().encode(str);
  return cborConcat([cborEncodeUint(3, bytes.length), bytes]);
}

function cborBytes(bytes: Uint8Array): Uint8Array {
  return cborConcat([cborEncodeUint(2, bytes.length), bytes]);
}

async function buildMockAppleAppAttestToken(appId: string, prodAaguid = true): Promise<string> {
  const rpIdHash = new Uint8Array(
    await crypto.subtle.digest('SHA-256', new TextEncoder().encode(appId)),
  );
  const authData = new Uint8Array(55);
  authData.set(rpIdHash, 0);
  authData[32] = 0x41; // UP + AT flags
  const aaguid = prodAaguid
    ? new Uint8Array([
        0x61, 0x70, 0x70, 0x61, 0x74, 0x74, 0x65, 0x73, 0x74, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00,
        0x00,
      ])
    : new Uint8Array([
        0x61, 0x70, 0x70, 0x61, 0x74, 0x74, 0x65, 0x73, 0x74, 0x64, 0x65, 0x76, 0x65, 0x6c, 0x6f,
        0x70,
      ]);
  authData.set(aaguid, 37);

  const fakeDerCert = new Uint8Array(80);
  fakeDerCert[0] = 0x30; // ASN.1 SEQUENCE
  fakeDerCert[1] = 0x4e;

  // Map { fmt: "apple-appattest", attStmt: { x5c: [fakeDerCert] }, authData }
  const x5cArray = cborConcat([cborEncodeUint(4, 1), cborBytes(fakeDerCert)]);
  const attStmtMap = cborConcat([cborEncodeUint(5, 1), cborText('x5c'), x5cArray]);
  const rootMap = cborConcat([
    cborEncodeUint(5, 3),
    cborText('fmt'),
    cborText('apple-appattest'),
    cborText('attStmt'),
    attStmtMap,
    cborText('authData'),
    cborBytes(authData),
  ]);
  return Buffer.from(rootMap).toString('base64');
}

describe('API Protection contre les attaques — Étape 1.5', () => {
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
      OTP_PEPPER: 'test-nrisa-otp-pepper-32-chars',
      ...overrides,
    };
  }

  beforeAll(async () => {
    mf = new Miniflare({
      modules: true,
      script: 'export default { fetch() { return new Response("ok"); } }',
      d1Databases: { DB: 'test-sec-protection-db' },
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
    app = createApp({ turnstileVerifier: new FakeTurnstileVerifier() });
    await db.exec(
      'DELETE FROM rate_limit_buckets; DELETE FROM security_logs; DELETE FROM refresh_tokens; DELETE FROM otp_codes; DELETE FROM wallets; DELETE FROM users;',
    );
    const passwordHash = await hashPassword('NrisaClient#2026');
    await db
      .prepare(
        `INSERT INTO users (id, phone, email, password_hash, full_name, roles_json, country_code, preferred_locale, status, phone_verified_at, terms_accepted_at, terms_version)
         VALUES ('usr_sec', '+22670000099', 'sec@nrisa.bf', ?, 'Awa Compaore', '["client"]', 'BF', 'fr', 'active', datetime('now'), datetime('now'), '2026.1')`,
      )
      .bind(passwordHash)
      .run();
  });

  it('calcule le barème de verrouillage progressif du compte', () => {
    const base = Date.UTC(2026, 0, 1, 12, 0, 0);
    expect(computeAccountLockUntil(4, base)).toBeNull();
    expect(Date.parse(computeAccountLockUntil(5, base)!) - base).toBe(300_000);
    expect(Date.parse(computeAccountLockUntil(6, base)!) - base).toBe(900_000);
    expect(Date.parse(computeAccountLockUntil(7, base)!) - base).toBe(1_800_000);
    expect(Date.parse(computeAccountLockUntil(8, base)!) - base).toBe(3_600_000);
  });

  it('applique le verrouillage progressif du compte tout en conservant une erreur uniforme 401', async () => {
    for (let i = 1; i <= 5; i++) {
      const res = await app.request(
        '/v1/auth/login',
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'CF-Connecting-IP': `196.28.240.${i}`, // IP différente pour isoler le verrouillage par compte
          },
          body: JSON.stringify({
            identifier: 'sec@nrisa.bf',
            password: 'WrongPassword!123',
          }),
        },
        createEnv(),
      );
      expect(res.status).toBe(401);
      const body = (await res.json()) as { error: { code: string; message: string } };
      expect(body.error.code).toBe('INVALID_CREDENTIALS');
    }

    const lockedUser = await db
      .prepare('SELECT failed_login_attempts, locked_until FROM users WHERE id = ?')
      .bind('usr_sec')
      .first<{ failed_login_attempts: number; locked_until: string | null }>();
    expect(lockedUser?.failed_login_attempts).toBe(5);
    expect(lockedUser?.locked_until).toBeTruthy();

    // Même avec le bon mot de passe, le compte verrouillé reste bloqué avec erreur uniforme 401
    const evenValidBlocked = await app.request(
      '/v1/auth/login',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '196.28.240.99' },
        body: JSON.stringify({
          identifier: 'sec@nrisa.bf',
          password: 'NrisaClient#2026',
        }),
      },
      createEnv(),
    );
    expect(evenValidBlocked.status).toBe(401);

    const lockLog = await db
      .prepare("SELECT event_type FROM security_logs WHERE user_id = 'usr_sec' AND event_type = 'account_locked_progressive'")
      .first<{ event_type: string }>();
    expect(lockLog?.event_type).toBe('account_locked_progressive');
  });

  it('limite les essais par IP et par appareil (429 + Retry-After) sans bloquer les autres IP', async () => {
    for (let i = 0; i < 10; i++) {
      const res = await app.request(
        '/v1/auth/login',
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'CF-Connecting-IP': '41.203.245.10',
            'X-Device-Id': 'device-attacker-01',
          },
          body: JSON.stringify({
            identifier: `+226700099${String(i).padStart(2, '0')}`,
            password: 'WrongPassword!123',
          }),
        },
        createEnv(),
      );
      expect(res.status).toBe(401);
    }

    // 11e essai depuis la même IP -> 429 RATE_LIMITED avec Retry-After
    const blockedIpRes = await app.request(
      '/v1/auth/login',
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'CF-Connecting-IP': '41.203.245.10',
        },
        body: JSON.stringify({
          identifier: 'sec@nrisa.bf',
          password: 'NrisaClient#2026',
        }),
      },
      createEnv(),
    );
    expect(blockedIpRes.status).toBe(429);
    expect(Number(blockedIpRes.headers.get('Retry-After'))).toBeGreaterThan(0);

    // Même appareil depuis une autre IP -> également bloqué par son deviceId
    const blockedDeviceRes = await app.request(
      '/v1/auth/login',
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'CF-Connecting-IP': '41.203.245.99',
          'X-Device-Id': 'device-attacker-01',
        },
        body: JSON.stringify({
          identifier: 'sec@nrisa.bf',
          password: 'NrisaClient#2026',
        }),
      },
      createEnv(),
    );
    expect(blockedDeviceRes.status).toBe(429);

    // Une IP et un appareil légitimes différents peuvent toujours se connecter
    const cleanRes = await app.request(
      '/v1/auth/login',
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'CF-Connecting-IP': '197.239.10.20',
          'X-Device-Id': 'device-legit-01',
        },
        body: JSON.stringify({
          identifier: 'sec@nrisa.bf',
          password: 'NrisaClient#2026',
        }),
      },
      createEnv(),
    );
    expect(cleanRes.status).toBe(200);
  });

  it('applique Cloudflare Turnstile sur l’inscription lorsque TURNSTILE_SECRET_KEY est configuré', async () => {
    const envWithTurnstile = createEnv({ TURNSTILE_SECRET_KEY: 'turnstile-secret-test' });

    const missingToken = await app.request(
      '/v1/auth/register',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '102.176.1.1' },
        body: JSON.stringify({
          fullName: 'Moussa Diallo',
          phone: '+22670112244',
          password: 'MonSuperMotDePasse#2026',
          acceptTerms: true,
        }),
      },
      envWithTurnstile,
    );
    expect(missingToken.status).toBe(403);
    expect(((await missingToken.json()) as { error: { code: string } }).error.code).toBe(
      'TURNSTILE_REQUIRED',
    );

    const invalidToken = await app.request(
      '/v1/auth/register',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '102.176.1.2' },
        body: JSON.stringify({
          fullName: 'Moussa Diallo',
          phone: '+22670112244',
          password: 'MonSuperMotDePasse#2026',
          acceptTerms: true,
          turnstileToken: 'bad-bot-token',
        }),
      },
      envWithTurnstile,
    );
    expect(invalidToken.status).toBe(403);
    expect(((await invalidToken.json()) as { error: { code: string } }).error.code).toBe(
      'TURNSTILE_FAILED',
    );

    const validToken = await app.request(
      '/v1/auth/register',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '102.176.1.3' },
        body: JSON.stringify({
          fullName: 'Moussa Diallo',
          phone: '+22670112244',
          password: 'MonSuperMotDePasse#2026',
          acceptTerms: true,
          turnstileToken: 'valid-turnstile-token',
        }),
      },
      envWithTurnstile,
    );
    expect(validToken.status).toBe(201);

    // En production sans TURNSTILE_SECRET_KEY -> fail-closed 500
    const prodMisconfigured = await app.request(
      '/v1/auth/register',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '102.176.1.4' },
        body: JSON.stringify({
          fullName: 'Moussa Diallo',
          phone: '+22670112255',
          password: 'MonSuperMotDePasse#2026',
          acceptTerms: true,
        }),
      },
      createEnv({ ENVIRONMENT: 'production', TURNSTILE_SECRET_KEY: undefined }),
    );
    expect(prodMisconfigured.status).toBe(500);
  });

  it('applique les garde-fous WAF (X-Origin-Verify, Content-Type, taille payload et CSP)', async () => {
    const envWithOrigin = createEnv({ CLOUDFLARE_ORIGIN_SECRET: 'cf-origin-secret-123' });
    const directOriginBypass = await app.request(
      '/v1/meta',
      { method: 'GET' },
      envWithOrigin,
    );
    expect(directOriginBypass.status).toBe(403);

    const validOrigin = await app.request(
      '/v1/meta',
      { method: 'GET', headers: { 'X-Origin-Verify': 'cf-origin-secret-123' } },
      envWithOrigin,
    );
    expect(validOrigin.status).toBe(200);
    expect(validOrigin.headers.get('Content-Security-Policy')).toContain("default-src 'none'");

    const wrongMediaType = await app.request(
      '/v1/auth/login',
      {
        method: 'POST',
        headers: { 'Content-Type': 'text/plain' },
        body: 'identifier=a&password=b',
      },
      createEnv(),
    );
    expect(wrongMediaType.status).toBe(415);

    const oversized = await app.request(
      '/v1/auth/login',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Content-Length': '100000' },
        body: '{}',
      },
      createEnv(),
    );
    expect(oversized.status).toBe(413);
  });

  it('vérifie l’intégrité de l’application (App Attest / Play Integrity) et journalise les appareils modifiés', async () => {
    const compromisedRes = await app.request(
      '/v1/auth/device-integrity',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '196.28.240.50' },
        body: JSON.stringify({
          platform: 'android',
          provider: 'play_integrity',
          deviceId: 'dev-rooted-01',
          compromisedDetected: true,
          compromiseReasons: ['su_binary_present', 'test_keys'],
        }),
      },
      createEnv(),
    );
    expect(compromisedRes.status).toBe(200);
    const compromisedBody = (await compromisedRes.json()) as {
      verified: boolean;
      compromised: boolean;
      warningMessage: string | null;
    };
    expect(compromisedBody.compromised).toBe(true);
    expect(compromisedBody.warningMessage).toContain('Appareil potentiellement modifié');

    const logRow = await db
      .prepare("SELECT event_type, device_info FROM security_logs WHERE event_type = 'device_integrity_compromised'")
      .first<{ event_type: string; device_info: string }>();
    expect(logRow?.device_info).toBe('android:dev-rooted-01');

    // En production avec APP_INTEGRITY_ENFORCED=true, une attestation manquante ou factice est rejetée (403)
    const enforcedReject = await app.request(
      '/v1/auth/device-integrity',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          platform: 'ios',
          provider: 'app_attest',
          deviceId: 'dev-ios-02',
          compromisedDetected: false,
        }),
      },
      createEnv({
        ENVIRONMENT: 'production',
        APP_INTEGRITY_ENFORCED: 'true',
        APPLE_APP_ATTEST_APP_ID: 'TEAM123.app.nrisa.mobile',
      }),
    );
    expect(enforcedReject.status).toBe(403);

    // Une chaîne factice non CBOR est désormais rejetée (403)
    const fakeTokenReject = await app.request(
      '/v1/auth/device-integrity',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          platform: 'ios',
          provider: 'app_attest',
          deviceId: 'dev-ios-02',
          attestationToken: 'app-attest-valid-assertion-token-12345',
          compromisedDetected: false,
        }),
      },
      createEnv({
        ENVIRONMENT: 'production',
        APP_INTEGRITY_ENFORCED: 'true',
        APPLE_APP_ATTEST_APP_ID: 'TEAM123.app.nrisa.mobile',
      }),
    );
    expect(fakeTokenReject.status).toBe(403);

    // Un AAGUID dev est rejeté en production (403)
    const devAaguidToken = await buildMockAppleAppAttestToken('TEAM123.app.nrisa.mobile', false);
    const devAaguidReject = await app.request(
      '/v1/auth/device-integrity',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          platform: 'ios',
          provider: 'app_attest',
          deviceId: 'dev-ios-02',
          attestationToken: devAaguidToken,
          compromisedDetected: false,
        }),
      },
      createEnv({
        ENVIRONMENT: 'production',
        APP_INTEGRITY_ENFORCED: 'true',
        APPLE_APP_ATTEST_APP_ID: 'TEAM123.app.nrisa.mobile',
      }),
    );
    expect(devAaguidReject.status).toBe(403);

    // Une attestation CBOR Apple App Attest conforme au rpIdHash + AAGUID prod passe (200)
    const validCborToken = await buildMockAppleAppAttestToken('TEAM123.app.nrisa.mobile', true);
    const enforcedPass = await app.request(
      '/v1/auth/device-integrity',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          platform: 'ios',
          provider: 'app_attest',
          deviceId: 'dev-ios-02',
          attestationToken: validCborToken,
          compromisedDetected: false,
        }),
      },
      createEnv({
        ENVIRONMENT: 'production',
        APP_INTEGRITY_ENFORCED: 'true',
        APPLE_APP_ATTEST_APP_ID: 'TEAM123.app.nrisa.mobile',
      }),
    );
    expect(enforcedPass.status).toBe(200);
    expect(((await enforcedPass.json()) as { verified: boolean }).verified).toBe(true);

    // Vérification Google Play Integrity via OAuth2 RS256 + decodeIntegrityToken
    clearIntegrityVerifierCaches();
    const rsaKeyPair = (await crypto.subtle.generateKey(
      {
        name: 'RSASSA-PKCS1-v1_5',
        modulusLength: 2048,
        publicExponent: new Uint8Array([1, 0, 1]),
        hash: 'SHA-256',
      },
      true,
      ['sign', 'verify'],
    )) as CryptoKeyPair;
    const pkcs8Buf = (await crypto.subtle.exportKey('pkcs8', rsaKeyPair.privateKey)) as ArrayBuffer;
    const pkcs8Pem = `-----BEGIN PRIVATE KEY-----\n${Buffer.from(new Uint8Array(pkcs8Buf)).toString('base64')}\n-----END PRIVATE KEY-----`;
    const serviceAccountJson = JSON.stringify({
      client_email: 'integrity-verifier@nrisa.iam.gserviceaccount.com',
      private_key: pkcs8Pem,
    });

    const playFetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ access_token: 'ya29.mock-token', expires_in: 3600 }), {
          status: 200,
        }),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            tokenPayloadExternal: {
              requestDetails: {
                requestPackageName: 'app.nrisa.nrisa_mobile',
                timestampMillis: String(Date.now()),
              },
              appIntegrity: { appRecognitionVerdict: 'PLAY_RECOGNIZED' },
              deviceIntegrity: { deviceRecognitionVerdict: ['MEETS_DEVICE_INTEGRITY'] },
            },
          }),
          { status: 200 },
        ),
      );

    const playIntegrityPass = await app.request(
      '/v1/auth/device-integrity',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          platform: 'android',
          provider: 'play_integrity',
          deviceId: 'dev-android-03',
          attestationToken: 'eyJhbGciOiJSUzI1NiJ9.real-play-integrity-token-payload.signature',
          compromisedDetected: false,
        }),
      },
      createEnv({
        ENVIRONMENT: 'production',
        APP_INTEGRITY_ENFORCED: 'true',
        GOOGLE_PLAY_INTEGRITY_PACKAGE_NAME: 'app.nrisa.nrisa_mobile',
        GOOGLE_PLAY_INTEGRITY_SERVICE_ACCOUNT_JSON: serviceAccountJson,
      }),
    );
    expect(playIntegrityPass.status).toBe(200);
    expect(((await playIntegrityPass.json()) as { verified: boolean }).verified).toBe(true);
    playFetchSpy.mockRestore();
  });

  it('limite les essais sur /v1/auth/verify-phone par IP et appareil', async () => {
    for (let i = 0; i < 8; i++) {
      const res = await app.request(
        '/v1/auth/verify-phone',
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'CF-Connecting-IP': '41.203.245.55',
            'X-Device-Id': 'device-otp-brute',
          },
          body: JSON.stringify({
            phone: '+22670999999',
            code: '000000',
          }),
        },
        createEnv(),
      );
      expect(res.status).toBe(400);
    }

    const blocked = await app.request(
      '/v1/auth/verify-phone',
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'CF-Connecting-IP': '41.203.245.55',
          'X-Device-Id': 'device-otp-brute',
        },
        body: JSON.stringify({
          phone: '+22670999999',
          code: '000000',
        }),
      },
      createEnv(),
    );
    expect(blocked.status).toBe(429);
    expect(Number(blocked.headers.get('Retry-After'))).toBeGreaterThan(0);
  });

  it('CloudflareTurnstileVerifier gère succès, HTTP non-ok et erreur réseau', async () => {
    const verifier = new CloudflareTurnstileVerifier();
    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ success: true }), { status: 200 }),
      )
      .mockResolvedValueOnce(new Response('bad gateway', { status: 502 }))
      .mockRejectedValueOnce(new Error('network error'));

    const ok = await verifier.verify({
      token: 'tok-ok',
      remoteIp: '1.2.3.4',
      secretKey: 'sec',
    });
    expect(ok).toEqual({ success: true, errorCodes: undefined });

    const httpErr = await verifier.verify({
      token: 'tok-http',
      remoteIp: null,
      secretKey: 'sec',
    });
    expect(httpErr).toEqual({ success: false, errorCodes: ['http-502'] });

    const netErr = await verifier.verify({
      token: 'tok-net',
      remoteIp: null,
      secretKey: 'sec',
    });
    expect(netErr).toEqual({ success: false, errorCodes: ['network-error'] });

    fetchSpy.mockRestore();
  });
});
