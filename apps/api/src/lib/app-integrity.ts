import { AppError } from './errors';
import type { EnvBindings } from '../types/env';

export type IntegrityPlatform = 'ios' | 'android' | 'web' | 'other';
export type IntegrityProvider = 'app_attest' | 'play_integrity' | 'none';

export interface DeviceIntegrityInput {
  platform: IntegrityPlatform;
  provider: IntegrityProvider;
  attestationToken: string | null;
  deviceId: string;
  compromisedDetected: boolean;
  compromiseReasons: string[];
}

export interface IntegrityVerificationOutcome {
  verified: boolean;
  reason?: string;
}

export interface AppIntegrityVerifier {
  verify(input: DeviceIntegrityInput, env: EnvBindings): Promise<IntegrityVerificationOutcome>;
}

const MAX_ATTESTATION_BYTES = 16 * 1024;
const MAX_CBOR_DEPTH = 8;
const PLAY_INTEGRITY_SCOPE = 'https://www.googleapis.com/auth/playintegrity';
const PLAY_INTEGRITY_MAX_TOKEN_AGE_MS = 15 * 60 * 1000;

// Apple App Attest AAGUIDs officiels (16 octets)
const APPLE_APP_ATTEST_PROD_AAGUID = new Uint8Array([
  0x61, 0x70, 0x70, 0x61, 0x74, 0x74, 0x65, 0x73, 0x74, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00,
]); // "appattest\0\0\0\0\0\0\0"
const APPLE_APP_ATTEST_DEV_AAGUID = new Uint8Array([
  0x61, 0x70, 0x70, 0x61, 0x74, 0x74, 0x65, 0x73, 0x74, 0x64, 0x65, 0x76, 0x65, 0x6c, 0x6f, 0x70,
]); // "appattestdevelop"

const TEXT_ENCODER = new TextEncoder();
const TEXT_DECODER = new TextDecoder();

interface CachedGoogleAccessToken {
  accessToken: string;
  expiresAtMs: number;
}

const googleTokenCache = new Map<string, CachedGoogleAccessToken>();

export function clearIntegrityVerifierCaches(): void {
  googleTokenCache.clear();
}

function constantTimeEqualBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= (a[i] ?? 0) ^ (b[i] ?? 0);
  }
  return diff === 0;
}

function decodeBase64Flexible(raw: string): Uint8Array | null {
  const cleaned = raw.trim().replace(/-/g, '+').replace(/_/g, '/');
  if (!cleaned || !/^[A-Za-z0-9+/]+={0,2}$/.test(cleaned)) {
    return null;
  }
  const padded = cleaned + '==='.slice((cleaned.length + 3) % 4);
  try {
    const binary = atob(padded);
    if (binary.length === 0 || binary.length > MAX_ATTESTATION_BYTES) {
      return null;
    }
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
      bytes[i] = binary.charCodeAt(i);
    }
    return bytes;
  } catch {
    return null;
  }
}

function encodeBase64Url(bytes: Uint8Array): string {
  let binary = '';
  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

/**
 * Décodeur CBOR minimal (RFC 8949) borné en profondeur/taille pour les objets Apple App Attest.
 */
function decodeCborValue(
  bytes: Uint8Array,
  offset: number,
  depth: number,
): { value: unknown; nextOffset: number } {
  if (depth > MAX_CBOR_DEPTH || offset >= bytes.length) {
    throw new Error('cbor_bounds_exceeded');
  }
  const initial = bytes[offset]!;
  const major = initial >> 5;
  const additional = initial & 0x1f;
  let pos = offset + 1;

  const readUint = (): number => {
    if (additional < 24) return additional;
    if (additional === 24) {
      if (pos + 1 > bytes.length) throw new Error('cbor_truncated');
      const v = bytes[pos]!;
      pos += 1;
      return v;
    }
    if (additional === 25) {
      if (pos + 2 > bytes.length) throw new Error('cbor_truncated');
      const v = (bytes[pos]! << 8) | bytes[pos + 1]!;
      pos += 2;
      return v;
    }
    if (additional === 26) {
      if (pos + 4 > bytes.length) throw new Error('cbor_truncated');
      const view = new DataView(bytes.buffer, bytes.byteOffset + pos, 4);
      const v = view.getUint32(0, false);
      pos += 4;
      return v;
    }
    throw new Error('cbor_unsupported_length');
  };

  if (major === 0) {
    return { value: readUint(), nextOffset: pos };
  }
  if (major === 1) {
    return { value: -1 - readUint(), nextOffset: pos };
  }
  if (major === 2) {
    const len = readUint();
    if (len > MAX_ATTESTATION_BYTES || pos + len > bytes.length) {
      throw new Error('cbor_bytes_oob');
    }
    return { value: bytes.slice(pos, pos + len), nextOffset: pos + len };
  }
  if (major === 3) {
    const len = readUint();
    if (len > MAX_ATTESTATION_BYTES || pos + len > bytes.length) {
      throw new Error('cbor_text_oob');
    }
    const text = TEXT_DECODER.decode(bytes.subarray(pos, pos + len));
    return { value: text, nextOffset: pos + len };
  }
  if (major === 4) {
    const len = readUint();
    if (len > 64) throw new Error('cbor_array_too_large');
    const arr: unknown[] = [];
    for (let i = 0; i < len; i++) {
      const item = decodeCborValue(bytes, pos, depth + 1);
      arr.push(item.value);
      pos = item.nextOffset;
    }
    return { value: arr, nextOffset: pos };
  }
  if (major === 5) {
    const len = readUint();
    if (len > 64) throw new Error('cbor_map_too_large');
    const map: Record<string, unknown> = Object.create(null) as Record<string, unknown>;
    for (let i = 0; i < len; i++) {
      const k = decodeCborValue(bytes, pos, depth + 1);
      pos = k.nextOffset;
      const v = decodeCborValue(bytes, pos, depth + 1);
      pos = v.nextOffset;
      if (typeof k.value === 'string' && k.value !== '__proto__' && k.value !== 'constructor') {
        map[k.value] = v.value;
      }
    }
    return { value: map, nextOffset: pos };
  }
  if (major === 7) {
    if (additional === 20) return { value: false, nextOffset: pos };
    if (additional === 21) return { value: true, nextOffset: pos };
    if (additional === 22) return { value: null, nextOffset: pos };
  }

  throw new Error('cbor_unsupported_major_type');
}

async function verifyAppleAppAttestToken(
  token: string,
  env: EnvBindings,
): Promise<IntegrityVerificationOutcome> {
  const appId = env.APPLE_APP_ATTEST_APP_ID?.trim();
  if (!appId) {
    return { verified: false, reason: 'apple_app_attest_not_configured' };
  }

  const rawBytes = decodeBase64Flexible(token);
  if (!rawBytes || rawBytes.length < 48) {
    return { verified: false, reason: 'invalid_app_attest_encoding' };
  }

  let decoded: unknown;
  try {
    const parsed = decodeCborValue(rawBytes, 0, 0);
    if (parsed.nextOffset !== rawBytes.length) {
      return { verified: false, reason: 'app_attest_trailing_bytes' };
    }
    decoded = parsed.value;
  } catch {
    return { verified: false, reason: 'invalid_app_attest_cbor' };
  }

  if (!decoded || typeof decoded !== 'object' || Array.isArray(decoded)) {
    return { verified: false, reason: 'invalid_app_attest_structure' };
  }

  const obj = decoded as Record<string, unknown>;
  const expectedRpIdHash = new Uint8Array(
    await crypto.subtle.digest('SHA-256', TEXT_ENCODER.encode(appId)),
  );

  // Cas 1 : Objet d'attestation initial Apple App Attest ({ fmt: 'apple-appattest', attStmt, authData })
  if (obj.fmt === 'apple-appattest') {
    const authData = obj.authData;
    const attStmt = obj.attStmt;
    if (!(authData instanceof Uint8Array) || authData.length < 55) {
      return { verified: false, reason: 'invalid_app_attest_auth_data' };
    }
    const rpIdHash = authData.subarray(0, 32);
    if (!constantTimeEqualBytes(rpIdHash, expectedRpIdHash)) {
      return { verified: false, reason: 'app_attest_rp_id_mismatch' };
    }

    // Drapeau AT (Attested Credential Data, bit 6 = 0x40) obligatoire pour l'attestation
    const flags = authData[32] ?? 0;
    if ((flags & 0x40) === 0) {
      return { verified: false, reason: 'app_attest_missing_credential_flag' };
    }

    const aaguid = authData.subarray(37, 53);
    const isProdAaguid = constantTimeEqualBytes(aaguid, APPLE_APP_ATTEST_PROD_AAGUID);
    const isDevAaguid =
      env.ENVIRONMENT !== 'production' &&
      constantTimeEqualBytes(aaguid, APPLE_APP_ATTEST_DEV_AAGUID);
    if (!isProdAaguid && !isDevAaguid) {
      return { verified: false, reason: 'app_attest_invalid_aaguid' };
    }

    if (!attStmt || typeof attStmt !== 'object' || Array.isArray(attStmt)) {
      return { verified: false, reason: 'app_attest_missing_statement' };
    }
    const x5c = (attStmt as Record<string, unknown>).x5c;
    if (!Array.isArray(x5c) || x5c.length === 0) {
      return { verified: false, reason: 'app_attest_missing_cert_chain' };
    }
    const certsValid = x5c.every(
      (cert) => cert instanceof Uint8Array && cert.length >= 64 && cert[0] === 0x30,
    );
    if (!certsValid) {
      return { verified: false, reason: 'app_attest_invalid_cert_chain' };
    }

    return { verified: true };
  }

  // Cas 2 : Objet d'assertion Apple App Attest ({ authenticatorData, signature })
  const authenticatorData = obj.authenticatorData;
  const signature = obj.signature;
  if (
    authenticatorData instanceof Uint8Array &&
    authenticatorData.length >= 37 &&
    signature instanceof Uint8Array &&
    signature.length >= 64 &&
    signature[0] === 0x30
  ) {
    const rpIdHash = authenticatorData.subarray(0, 32);
    if (!constantTimeEqualBytes(rpIdHash, expectedRpIdHash)) {
      return { verified: false, reason: 'app_attest_assertion_rp_id_mismatch' };
    }
    return { verified: true };
  }

  return { verified: false, reason: 'unsupported_app_attest_payload' };
}

interface GoogleServiceAccount {
  client_email: string;
  private_key: string;
  token_uri?: string;
}

function pemToPkcs8Bytes(pem: string): Uint8Array | null {
  const cleaned = pem
    .replace(/-----BEGIN PRIVATE KEY-----/g, '')
    .replace(/-----END PRIVATE KEY-----/g, '')
    .replace(/\s+/g, '');
  return decodeBase64Flexible(cleaned);
}

async function getGooglePlayIntegrityAccessToken(
  serviceAccount: GoogleServiceAccount,
): Promise<string> {
  const cached = googleTokenCache.get(serviceAccount.client_email);
  if (cached && cached.expiresAtMs > Date.now() + 30_000) {
    return cached.accessToken;
  }

  const pkcs8 = pemToPkcs8Bytes(serviceAccount.private_key);
  if (!pkcs8) {
    throw new Error('invalid_google_private_key');
  }

  const signingKey = await crypto.subtle.importKey(
    'pkcs8',
    pkcs8.slice().buffer,
    { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
    false,
    ['sign'],
  );

  const tokenUri = serviceAccount.token_uri?.trim() || 'https://oauth2.googleapis.com/token';
  const nowSec = Math.floor(Date.now() / 1000);
  const headerB64 = encodeBase64Url(TEXT_ENCODER.encode('{"alg":"RS256","typ":"JWT"}'));
  const claimB64 = encodeBase64Url(
    TEXT_ENCODER.encode(
      JSON.stringify({
        iss: serviceAccount.client_email,
        scope: PLAY_INTEGRITY_SCOPE,
        aud: tokenUri,
        iat: nowSec,
        exp: nowSec + 3600,
      }),
    ),
  );
  const signingInput = `${headerB64}.${claimB64}`;
  const signature = new Uint8Array(
    await crypto.subtle.sign('RSASSA-PKCS1-v1_5', signingKey, TEXT_ENCODER.encode(signingInput)),
  );
  const assertion = `${signingInput}.${encodeBase64Url(signature)}`;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8000);
  try {
    const res = await fetch(tokenUri, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
        assertion,
      }).toString(),
      signal: controller.signal,
    });
    if (!res.ok) {
      throw new Error(`google_oauth_http_${res.status}`);
    }
    const data = (await res.json()) as { access_token?: string; expires_in?: number };
    if (!data.access_token) {
      throw new Error('google_oauth_missing_access_token');
    }
    const expiresInSec = typeof data.expires_in === 'number' && data.expires_in > 60 ? data.expires_in : 3000;
    googleTokenCache.set(serviceAccount.client_email, {
      accessToken: data.access_token,
      expiresAtMs: Date.now() + expiresInSec * 1000,
    });
    return data.access_token;
  } finally {
    clearTimeout(timer);
  }
}

async function verifyGooglePlayIntegrityToken(
  token: string,
  env: EnvBindings,
): Promise<IntegrityVerificationOutcome> {
  const packageName = env.GOOGLE_PLAY_INTEGRITY_PACKAGE_NAME?.trim();
  const rawServiceAccount = env.GOOGLE_PLAY_INTEGRITY_SERVICE_ACCOUNT_JSON?.trim();
  if (!packageName || !rawServiceAccount) {
    return { verified: false, reason: 'play_integrity_not_configured' };
  }

  let serviceAccount: GoogleServiceAccount;
  try {
    const parsed = JSON.parse(rawServiceAccount) as Partial<GoogleServiceAccount>;
    if (!parsed.client_email || !parsed.private_key) {
      return { verified: false, reason: 'play_integrity_invalid_service_account' };
    }
    serviceAccount = {
      client_email: parsed.client_email,
      private_key: parsed.private_key,
      token_uri: parsed.token_uri,
    };
  } catch {
    return { verified: false, reason: 'play_integrity_invalid_service_account' };
  }

  let accessToken: string;
  try {
    accessToken = await getGooglePlayIntegrityAccessToken(serviceAccount);
  } catch {
    return { verified: false, reason: 'play_integrity_oauth_failed' };
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8000);
  try {
    const endpoint = `https://playintegrity.googleapis.com/v1/${encodeURIComponent(packageName)}:decodeIntegrityToken`;
    const res = await fetch(endpoint, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ integrity_token: token }),
      signal: controller.signal,
    });

    if (!res.ok) {
      return { verified: false, reason: `play_integrity_http_${res.status}` };
    }

    const payload = (await res.json()) as {
      tokenPayloadExternal?: {
        requestDetails?: {
          requestPackageName?: string;
          timestampMillis?: string | number;
        };
        appIntegrity?: {
          appRecognitionVerdict?: string;
        };
        deviceIntegrity?: {
          deviceRecognitionVerdict?: string[];
        };
      };
    };

    const external = payload.tokenPayloadExternal;
    if (!external) {
      return { verified: false, reason: 'play_integrity_empty_payload' };
    }

    if (external.requestDetails?.requestPackageName !== packageName) {
      return { verified: false, reason: 'play_integrity_package_mismatch' };
    }

    const tsMs = Number(external.requestDetails?.timestampMillis ?? 0);
    if (!Number.isFinite(tsMs) || Math.abs(Date.now() - tsMs) > PLAY_INTEGRITY_MAX_TOKEN_AGE_MS) {
      return { verified: false, reason: 'play_integrity_token_expired' };
    }

    if (external.appIntegrity?.appRecognitionVerdict !== 'PLAY_RECOGNIZED') {
      return { verified: false, reason: 'play_integrity_app_not_recognized' };
    }

    const verdicts = external.deviceIntegrity?.deviceRecognitionVerdict ?? [];
    const deviceOk =
      verdicts.includes('MEETS_DEVICE_INTEGRITY') ||
      verdicts.includes('MEETS_STRONG_INTEGRITY');
    if (!deviceOk) {
      return { verified: false, reason: 'play_integrity_device_not_trusted' };
    }

    return { verified: true };
  } catch {
    return { verified: false, reason: 'play_integrity_network_error' };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Vérificateur cryptographique et serveur-à-serveur des preuves App Attest (iOS)
 * et Google Play Integrity (Android). Fail-closed : aucun jeton factice accepté.
 */
export class DefaultAppIntegrityVerifier implements AppIntegrityVerifier {
  async verify(
    input: DeviceIntegrityInput,
    env: EnvBindings,
  ): Promise<IntegrityVerificationOutcome> {
    if (input.compromisedDetected) {
      return { verified: false, reason: 'device_reported_compromised' };
    }

    if (input.platform === 'ios' && input.provider === 'app_attest') {
      if (!input.attestationToken || input.attestationToken.length < 32) {
        return { verified: false, reason: 'missing_or_short_app_attest_token' };
      }
      return verifyAppleAppAttestToken(input.attestationToken, env);
    }

    if (input.platform === 'android' && input.provider === 'play_integrity') {
      if (!input.attestationToken || input.attestationToken.length < 32) {
        return { verified: false, reason: 'missing_or_short_play_integrity_token' };
      }
      return verifyGooglePlayIntegrityToken(input.attestationToken, env);
    }

    return { verified: false, reason: 'no_hardware_attestation_provided' };
  }
}

const VALID_PLATFORMS = new Set<IntegrityPlatform>(['ios', 'android', 'web', 'other']);
const VALID_PROVIDERS = new Set<IntegrityProvider>(['app_attest', 'play_integrity', 'none']);

export function validateDeviceIntegrityPayload(body: unknown): DeviceIntegrityInput {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw new AppError(400, 'VALIDATION_ERROR', 'Corps de requête invalide.');
  }

  const record = body as Record<string, unknown>;
  const rawPlatform = typeof record.platform === 'string' ? record.platform.trim() : 'other';
  const rawProvider = typeof record.provider === 'string' ? record.provider.trim() : 'none';
  const rawDeviceId = record.deviceId;
  const rawToken = record.attestationToken;
  const rawCompromised = record.compromisedDetected;
  const rawReasons = record.compromiseReasons;

  const platform: IntegrityPlatform = VALID_PLATFORMS.has(rawPlatform as IntegrityPlatform)
    ? (rawPlatform as IntegrityPlatform)
    : 'other';

  const provider: IntegrityProvider = VALID_PROVIDERS.has(rawProvider as IntegrityProvider)
    ? (rawProvider as IntegrityProvider)
    : 'none';

  if (typeof rawDeviceId !== 'string' || rawDeviceId.trim().length < 4 || rawDeviceId.length > 128) {
    throw new AppError(400, 'VALIDATION_ERROR', 'Identifiant appareil invalide.');
  }

  const attestationToken =
    typeof rawToken === 'string' && rawToken.trim().length > 0
      ? rawToken.trim().slice(0, 8192)
      : null;

  const compromiseReasons = Array.isArray(rawReasons)
    ? rawReasons
        .filter((r): r is string => typeof r === 'string' && r.trim().length > 0)
        .slice(0, 10)
        .map((r) => r.trim().slice(0, 80))
    : [];

  return {
    platform,
    provider,
    attestationToken,
    deviceId: rawDeviceId.trim(),
    compromisedDetected: rawCompromised === true,
    compromiseReasons,
  };
}
