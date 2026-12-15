import { AppError } from './errors';
import type { EnvBindings } from '../types/env';

interface CloudflareAccessJwk extends JsonWebKey {
  kid?: string;
}

interface CachedJwksEntry {
  keys: CloudflareAccessJwk[];
  fetchedAtMs: number;
}

const JWKS_CACHE_TTL_MS = 10 * 60 * 1000;
const JWKS_MIN_REFRESH_INTERVAL_MS = 60 * 1000;
const CLOCK_SKEW_SECONDS = 30;
const TEXT_ENCODER = new TextEncoder();
const TEXT_DECODER = new TextDecoder();

const jwksCache = new Map<string, CachedJwksEntry>();

export function clearCloudflareAccessJwksCache(): void {
  jwksCache.clear();
}

function base64UrlDecode(input: string): Uint8Array | null {
  try {
    const padded = input.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((input.length + 3) % 4);
    const binary = atob(padded);
    const out = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
      out[i] = binary.charCodeAt(i);
    }
    return out;
  } catch {
    return null;
  }
}

function normalizeTeamDomain(raw: string): string {
  const trimmed = raw.trim().replace(/^https?:\/\//i, '').replace(/\/+$/, '').toLowerCase();
  if (
    !trimmed ||
    trimmed.includes('/') ||
    trimmed.includes('@') ||
    !/^[a-z0-9][a-z0-9.-]{2,250}$/.test(trimmed) ||
    trimmed === 'localhost' ||
    /^127\./.test(trimmed) ||
    /^10\./.test(trimmed) ||
    /^192\.168\./.test(trimmed) ||
    /^169\.254\./.test(trimmed)
  ) {
    throw new AppError(
      500,
      'SERVER_MISCONFIGURED',
      'Domaine Cloudflare Access invalide dans la configuration serveur.',
    );
  }
  return trimmed;
}

async function fetchJwksForTeam(teamHost: string, forceRefresh = false): Promise<CloudflareAccessJwk[]> {
  const nowMs = Date.now();
  const cached = jwksCache.get(teamHost);
  if (cached && !forceRefresh && nowMs - cached.fetchedAtMs < JWKS_CACHE_TTL_MS) {
    return cached.keys;
  }
  if (cached && forceRefresh && nowMs - cached.fetchedAtMs < JWKS_MIN_REFRESH_INTERVAL_MS) {
    return cached.keys;
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 5000);
  try {
    const res = await fetch(`https://${teamHost}/cdn-cgi/access/certs`, {
      method: 'GET',
      headers: { Accept: 'application/json' },
      signal: controller.signal,
    });
    if (!res.ok) {
      throw new AppError(
        503,
        'CLOUDFLARE_ACCESS_UNAVAILABLE',
        'Impossible de vérifier les clés Cloudflare Access.',
      );
    }
    const body = (await res.json()) as { keys?: unknown };
    if (!Array.isArray(body.keys)) {
      throw new AppError(
        503,
        'CLOUDFLARE_ACCESS_UNAVAILABLE',
        'Réponse JWKS Cloudflare Access invalide.',
      );
    }
    const keys = body.keys.filter(
      (k): k is CloudflareAccessJwk =>
        Boolean(k) &&
        typeof k === 'object' &&
        (k as CloudflareAccessJwk).kty === 'RSA' &&
        typeof (k as CloudflareAccessJwk).kid === 'string',
    );
    jwksCache.set(teamHost, { keys, fetchedAtMs: nowMs });
    return keys;
  } catch (err) {
    if (err instanceof AppError) throw err;
    throw new AppError(
      503,
      'CLOUDFLARE_ACCESS_UNAVAILABLE',
      'Impossible de contacter Cloudflare Access pour la vérification.',
    );
  } finally {
    clearTimeout(timer);
  }
}

export async function verifyCloudflareAccessAssertion(params: {
  env: EnvBindings;
  headers: Headers;
  expectedEmail: string | null;
}): Promise<void> {
  if (params.env.CLOUDFLARE_ACCESS_REQUIRED !== 'true') {
    return;
  }

  const rawTeamDomain = params.env.CLOUDFLARE_ACCESS_TEAM_DOMAIN?.trim();
  const expectedAud = params.env.CLOUDFLARE_ACCESS_AUD?.trim();
  if (!rawTeamDomain || !expectedAud) {
    throw new AppError(
      500,
      'SERVER_MISCONFIGURED',
      'Configuration JWKS Cloudflare Access manquante (CLOUDFLARE_ACCESS_TEAM_DOMAIN / CLOUDFLARE_ACCESS_AUD).',
    );
  }

  const cfJwt = params.headers.get('cf-access-jwt-assertion')?.trim();
  const cfEmailHeader = params.headers.get('cf-access-authenticated-user-email')?.trim().toLowerCase();
  if (!cfJwt || !cfEmailHeader) {
    throw new AppError(
      403,
      'CLOUDFLARE_ACCESS_REQUIRED',
      'Accès restreint via Cloudflare Access requis.',
    );
  }

  const parts = cfJwt.split('.');
  if (parts.length !== 3) {
    throw new AppError(403, 'CLOUDFLARE_ACCESS_INVALID', 'Jeton Cloudflare Access invalide.');
  }
  const [headerB64, payloadB64, sigB64] = parts;
  const headerBytes = base64UrlDecode(headerB64 ?? '');
  const payloadBytes = base64UrlDecode(payloadB64 ?? '');
  const sigBytes = base64UrlDecode(sigB64 ?? '');
  if (!headerBytes || !payloadBytes || !sigBytes) {
    throw new AppError(403, 'CLOUDFLARE_ACCESS_INVALID', 'Jeton Cloudflare Access malformé.');
  }

  let header: { alg?: unknown; kid?: unknown };
  let payload: {
    aud?: unknown;
    iss?: unknown;
    exp?: unknown;
    nbf?: unknown;
    email?: unknown;
  };
  try {
    header = JSON.parse(TEXT_DECODER.decode(headerBytes)) as { alg?: unknown; kid?: unknown };
    payload = JSON.parse(TEXT_DECODER.decode(payloadBytes)) as typeof payload;
  } catch {
    throw new AppError(403, 'CLOUDFLARE_ACCESS_INVALID', 'Jeton Cloudflare Access illisible.');
  }

  if (header.alg !== 'RS256' || typeof header.kid !== 'string' || header.kid.trim().length === 0) {
    throw new AppError(
      403,
      'CLOUDFLARE_ACCESS_INVALID',
      'Algorithme ou identifiant de clé Cloudflare Access non autorisé.',
    );
  }

  const teamHost = normalizeTeamDomain(rawTeamDomain);
  let keys = await fetchJwksForTeam(teamHost, false);
  let jwk = keys.find((k) => k.kid === header.kid);
  if (!jwk) {
    keys = await fetchJwksForTeam(teamHost, true);
    jwk = keys.find((k) => k.kid === header.kid);
  }
  if (!jwk) {
    throw new AppError(
      403,
      'CLOUDFLARE_ACCESS_INVALID',
      'Clé de signature Cloudflare Access introuvable.',
    );
  }

  let signatureValid = false;
  try {
    const publicKey = await crypto.subtle.importKey(
      'jwk',
      jwk,
      { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
      false,
      ['verify'],
    );
    signatureValid = await crypto.subtle.verify(
      'RSASSA-PKCS1-v1_5',
      publicKey,
      sigBytes.slice().buffer,
      TEXT_ENCODER.encode(`${headerB64}.${payloadB64}`),
    );
  } catch {
    signatureValid = false;
  }

  if (!signatureValid) {
    throw new AppError(
      403,
      'CLOUDFLARE_ACCESS_INVALID',
      'Signature du jeton Cloudflare Access invalide.',
    );
  }

  const nowSec = Math.floor(Date.now() / 1000);
  if (typeof payload.exp !== 'number' || !Number.isFinite(payload.exp) || payload.exp <= nowSec - CLOCK_SKEW_SECONDS) {
    throw new AppError(403, 'CLOUDFLARE_ACCESS_EXPIRED', 'Jeton Cloudflare Access expiré.');
  }
  if (
    payload.nbf !== undefined &&
    (typeof payload.nbf !== 'number' || !Number.isFinite(payload.nbf) || payload.nbf > nowSec + CLOCK_SKEW_SECONDS)
  ) {
    throw new AppError(403, 'CLOUDFLARE_ACCESS_INVALID', 'Jeton Cloudflare Access pas encore valide.');
  }

  const expectedIssuer = `https://${teamHost}`;
  const actualIssuer = typeof payload.iss === 'string' ? payload.iss.trim().replace(/\/+$/, '').toLowerCase() : '';
  if (actualIssuer !== expectedIssuer) {
    throw new AppError(403, 'CLOUDFLARE_ACCESS_INVALID', 'Émetteur Cloudflare Access non autorisé.');
  }

  const audiences = Array.isArray(payload.aud)
    ? payload.aud.filter((a): a is string => typeof a === 'string')
    : typeof payload.aud === 'string'
      ? [payload.aud]
      : [];
  if (!audiences.includes(expectedAud)) {
    throw new AppError(403, 'CLOUDFLARE_ACCESS_INVALID', 'Audience Cloudflare Access invalide.');
  }

  const jwtEmail = typeof payload.email === 'string' ? payload.email.trim().toLowerCase() : '';
  if (!jwtEmail || jwtEmail !== cfEmailHeader) {
    throw new AppError(
      403,
      'CLOUDFLARE_ACCESS_MISMATCH',
      'Identité Cloudflare Access incohérente.',
    );
  }
  if (params.expectedEmail && jwtEmail !== params.expectedEmail.trim().toLowerCase()) {
    throw new AppError(
      403,
      'CLOUDFLARE_ACCESS_MISMATCH',
      'Identité Cloudflare Access non autorisée pour ce compte.',
    );
  }
}
