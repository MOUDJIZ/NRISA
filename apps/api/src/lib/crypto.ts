import { scrypt, randomBytes, timingSafeEqual } from 'node:crypto';

export interface ScryptParams {
  N: number;
  r: number;
  p: number;
  keyLength: number;
}

/**
 * Paramètres scrypt calibrés pour Cloudflare Workers (CPU limité) tout en restant
 * résistants aux attaques par force brute (N=16384, r=8, p=1 -> 16 MiB).
 */
export const DEFAULT_SCRYPT_PARAMS: ScryptParams = {
  N: 16384,
  r: 8,
  p: 1,
  keyLength: 32,
};

function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

function hexToBytes(hex: string): Uint8Array | null {
  if (hex.length % 2 !== 0 || !/^[0-9a-fA-F]+$/.test(hex)) {
    return null;
  }
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) {
    out[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

function deriveScrypt(
  password: string,
  saltHex: string,
  params: ScryptParams,
): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scrypt(
      password,
      saltHex,
      params.keyLength,
      { N: params.N, r: params.r, p: params.p, maxmem: 32 * 1024 * 1024 },
      (err, derivedKey) => {
        if (err) {
          reject(err);
          return;
        }
        resolve(derivedKey);
      },
    );
  });
}

export async function hashPassword(
  password: string,
  params: ScryptParams = DEFAULT_SCRYPT_PARAMS,
): Promise<string> {
  const saltHex = bytesToHex(randomBytes(16));
  const derived = await deriveScrypt(password, saltHex, params);
  return `scrypt$${params.N}$${params.r}$${params.p}$${saltHex}$${bytesToHex(derived)}`;
}

export async function verifyPassword(password: string, storedHash: string): Promise<boolean> {
  const parts = storedHash.split('$');
  if (parts.length !== 6 || parts[0] !== 'scrypt') {
    return false;
  }

  const N = Number.parseInt(parts[1] ?? '', 10);
  const r = Number.parseInt(parts[2] ?? '', 10);
  const p = Number.parseInt(parts[3] ?? '', 10);
  const saltHex = parts[4] ?? '';
  const hashHex = parts[5] ?? '';

  if (!Number.isFinite(N) || !Number.isFinite(r) || !Number.isFinite(p) || !saltHex) {
    return false;
  }

  const expectedBytes = hexToBytes(hashHex);
  if (!expectedBytes || expectedBytes.length === 0) {
    return false;
  }

  const derived = await deriveScrypt(password, saltHex, {
    N,
    r,
    p,
    keyLength: expectedBytes.length,
  });

  if (derived.length !== expectedBytes.length) {
    return false;
  }

  return timingSafeEqual(derived, expectedBytes);
}

/**
 * Hash factice utilisé lorsque le compte n'existe pas afin d'égaliser le temps de réponse.
 */
export const DUMMY_PASSWORD_HASH =
  'scrypt$16384$8$1$00112233445566778899aabbccddeeff$00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff';

export async function sha256Hex(input: string): Promise<string> {
  const data = new TextEncoder().encode(input);
  const digest = await crypto.subtle.digest('SHA-256', data);
  return bytesToHex(new Uint8Array(digest));
}

function base64UrlEncode(data: Uint8Array): string {
  let binary = '';
  for (const byte of data) {
    binary += String.fromCharCode(byte);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function base64UrlDecode(str: string): Uint8Array | null {
  try {
    const padded = str.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((str.length + 3) % 4);
    const binary = atob(padded);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
      bytes[i] = binary.charCodeAt(i);
    }
    return bytes;
  } catch {
    return null;
  }
}

export type JwtTokenType = 'user_access' | 'admin_access' | 'admin_mfa';

export interface AccessTokenPayload {
  sub: string;
  roles: string[];
  iat: number;
  exp: number;
  jti: string;
  sid?: string;
  typ?: JwtTokenType;
  internalRole?: string;
}

const TEXT_ENCODER = new TextEncoder();
const TEXT_DECODER = new TextDecoder();
const JWT_HEADER_B64 = base64UrlEncode(TEXT_ENCODER.encode('{"alg":"HS256","typ":"JWT"}'));
const HMAC_KEY_CACHE_MAX = 8;
const hmacKeyCache = new Map<string, Promise<CryptoKey>>();

function importHmacKey(secret: string): Promise<CryptoKey> {
  const cached = hmacKeyCache.get(secret);
  if (cached) return cached;

  if (hmacKeyCache.size >= HMAC_KEY_CACHE_MAX) {
    const oldestKey = hmacKeyCache.keys().next().value;
    if (oldestKey !== undefined) {
      hmacKeyCache.delete(oldestKey);
    }
  }

  const imported = crypto.subtle
    .importKey(
      'raw',
      TEXT_ENCODER.encode(secret),
      { name: 'HMAC', hash: 'SHA-256' },
      false,
      ['sign', 'verify'],
    )
    .catch((err) => {
      hmacKeyCache.delete(secret);
      throw err;
    });
  hmacKeyCache.set(secret, imported);
  return imported;
}

export async function signAccessToken(
  userId: string,
  roles: string[],
  secret: string,
  ttlSeconds = 15 * 60,
  sessionFamily?: string,
  extras?: { typ?: JwtTokenType; internalRole?: string; jti?: string },
): Promise<{ token: string; expiresAt: string; expiresIn: number }> {
  const nowSec = Math.floor(Date.now() / 1000);
  const expSec = nowSec + ttlSeconds;
  const payload: AccessTokenPayload = {
    sub: userId,
    roles,
    iat: nowSec,
    exp: expSec,
    jti: extras?.jti ?? crypto.randomUUID(),
    ...(sessionFamily ? { sid: sessionFamily } : {}),
    ...(extras?.typ ? { typ: extras.typ } : { typ: 'user_access' }),
    ...(extras?.internalRole ? { internalRole: extras.internalRole } : {}),
  };

  const payloadB64 = base64UrlEncode(TEXT_ENCODER.encode(JSON.stringify(payload)));
  const signingInput = `${JWT_HEADER_B64}.${payloadB64}`;

  const key = await importHmacKey(secret);
  const signature = await crypto.subtle.sign('HMAC', key, TEXT_ENCODER.encode(signingInput));
  const sigB64 = base64UrlEncode(new Uint8Array(signature));

  return {
    token: `${signingInput}.${sigB64}`,
    expiresAt: new Date(expSec * 1000).toISOString(),
    expiresIn: ttlSeconds,
  };
}

export async function verifyAccessToken(
  token: string,
  secret: string,
): Promise<AccessTokenPayload | null> {
  const parts = token.split('.');
  if (parts.length !== 3) return null;

  const headerB64 = parts[0] ?? '';
  const payloadB64 = parts[1] ?? '';
  const sigB64 = parts[2] ?? '';

  const headerBytes = base64UrlDecode(headerB64);
  const sigBytes = base64UrlDecode(sigB64);
  const payloadBytes = base64UrlDecode(payloadB64);
  if (!headerBytes || !sigBytes || !payloadBytes) return null;

  // Vérification stricte de l'en-tête JWT (anti confusion d'algorithme / alg=none)
  try {
    const header = JSON.parse(TEXT_DECODER.decode(headerBytes)) as {
      alg?: unknown;
      typ?: unknown;
    };
    if (header.alg !== 'HS256') {
      return null;
    }
    if (header.typ !== undefined && header.typ !== 'JWT') {
      return null;
    }
  } catch {
    return null;
  }

  const key = await importHmacKey(secret);
  const valid = await crypto.subtle.verify(
    'HMAC',
    key,
    sigBytes,
    TEXT_ENCODER.encode(`${headerB64}.${payloadB64}`),
  );
  if (!valid) return null;

  try {
    const payload = JSON.parse(TEXT_DECODER.decode(payloadBytes)) as AccessTokenPayload;
    const nowSec = Math.floor(Date.now() / 1000);
    if (!payload.sub || !Array.isArray(payload.roles) || typeof payload.exp !== 'number') {
      return null;
    }
    if (payload.exp <= nowSec) {
      return null;
    }
    return payload;
  } catch {
    return null;
  }
}

export function generateOpaqueToken(): string {
  return bytesToHex(randomBytes(32));
}

export function timingSafeEqualHex(aHex: string, bHex: string): boolean {
  const aBytes = hexToBytes(aHex);
  const bBytes = hexToBytes(bHex);
  if (!aBytes || !bBytes || aBytes.length !== bBytes.length) {
    return false;
  }
  return timingSafeEqual(aBytes, bBytes);
}
