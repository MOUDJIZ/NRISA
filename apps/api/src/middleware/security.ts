import type { MiddlewareHandler } from 'hono';
import { cors } from 'hono/cors';
import type { AppContext } from '../types/env';
import { AppError } from '../lib/errors';
import { timingSafeEqualHex } from '../lib/crypto';
import { Logger } from '../lib/logger';
import { recordSecurityEvent } from '../lib/security-alerts';

export const requestContextMiddleware: MiddlewareHandler<AppContext> = async (c, next) => {
  const requestId = c.req.header('x-request-id') || crypto.randomUUID();
  const startMs = Date.now();
  c.set('requestId', requestId);
  c.set('requestStartMs', startMs);

  await next();

  c.header('X-Request-Id', requestId);
  const durationMs = Date.now() - startMs;
  const logger = new Logger(
    c.env.APP_NAME || 'NRISA',
    c.env.ENVIRONMENT || 'development',
    requestId,
  );

  logger.info('HTTP request completed', {
    method: c.req.method,
    path: c.req.path,
    status: c.res.status,
    durationMs,
  });
};

export const securityHeadersMiddleware: MiddlewareHandler<AppContext> = async (c, next) => {
  await next();
  c.header('Strict-Transport-Security', 'max-age=63072000; includeSubDomains; preload');
  c.header('Content-Security-Policy', "default-src 'none'; frame-ancestors 'none'");
  c.header('X-Content-Type-Options', 'nosniff');
  c.header('X-Frame-Options', 'DENY');
  c.header('Referrer-Policy', 'strict-origin-when-cross-origin');
  c.header('Permissions-Policy', 'camera=(), microphone=(), geolocation=(self)');
  if (!c.res.headers.has('Cache-Control')) {
    c.header('Cache-Control', 'no-store');
  }
};

const MAX_AUTH_PAYLOAD_BYTES = 64 * 1024;
const MAX_WEBHOOK_PAYLOAD_BYTES = 256 * 1024;

export const wafAndPayloadGuardMiddleware: MiddlewareHandler<AppContext> = async (c, next) => {
  const originSecret = c.env.CLOUDFLARE_ORIGIN_SECRET?.trim();
  if (originSecret && c.req.path !== '/health') {
    const provided = c.req.header('x-origin-verify') ?? '';
    const enc = new TextEncoder();
    const aHex = Array.from(enc.encode(provided), (b) => b.toString(16).padStart(2, '0')).join('');
    const bHex = Array.from(enc.encode(originSecret), (b) => b.toString(16).padStart(2, '0')).join('');
    if (!timingSafeEqualHex(aHex, bHex)) {
      if (c.env?.DB) {
        try {
          await recordSecurityEvent(c.env.DB, {
            userId: null,
            eventType: 'waf_origin_rejected',
            ipAddress: c.req.header('cf-connecting-ip') || c.req.header('x-forwarded-for') || null,
            deviceInfo: c.req.header('user-agent') || null,
            details: { path: c.req.path, method: c.req.method },
          });
        } catch {
          // Ne jamais masquer le 403 si la base n'est pas initialisée
        }
      }
      throw new AppError(403, 'WAF_ORIGIN_FORBIDDEN', 'Accès direct non autorisé.');
    }
  }

  const isAuthPath =
    c.req.path.startsWith('/v1/auth') || c.req.path.startsWith('/v1/admin/auth');
  const isWebhookPath = c.req.path.startsWith('/v1/webhooks');

  const contentLengthHeader = c.req.header('content-length');
  if (contentLengthHeader) {
    const bytes = Number.parseInt(contentLengthHeader, 10);
    if (Number.isFinite(bytes)) {
      if (isAuthPath && bytes > MAX_AUTH_PAYLOAD_BYTES) {
        throw new AppError(413, 'PAYLOAD_TOO_LARGE', 'Requête trop volumineuse.');
      }
      if (isWebhookPath && bytes > MAX_WEBHOOK_PAYLOAD_BYTES) {
        throw new AppError(413, 'PAYLOAD_TOO_LARGE', 'Charge utile webhook trop volumineuse.');
      }
    }
  }

  if (
    isAuthPath &&
    (c.req.method === 'POST' || c.req.method === 'PUT' || c.req.method === 'PATCH')
  ) {
    const contentType = c.req.header('content-type')?.toLowerCase() ?? '';
    if (contentType && !contentType.includes('application/json')) {
      throw new AppError(
        415,
        'UNSUPPORTED_MEDIA_TYPE',
        'Type de contenu non pris en charge (application/json requis).',
      );
    }
  }

  await next();
};

function isLocalDevOrigin(origin: string): boolean {
  try {
    const parsed = new URL(origin);
    return (
      parsed.protocol === 'http:' &&
      (parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1') &&
      parsed.pathname === '/' &&
      !parsed.search &&
      !parsed.hash
    );
  } catch {
    return false;
  }
}

export const strictCorsMiddleware: MiddlewareHandler<AppContext> = async (c, next) => {
  const rawOrigins = c.env.CORS_ALLOWED_ORIGINS || '';
  const allowedOrigins = rawOrigins
    .split(',')
    .map((o) => o.trim())
    .filter(Boolean);
  const isLocalDev = c.env.ENVIRONMENT === 'development';

  const handler = cors({
    origin: (origin) => {
      if (!origin) return '';
      if (allowedOrigins.includes(origin)) return origin;
      if (isLocalDev && isLocalDevOrigin(origin)) {
        return origin;
      }
      return '';
    },
    allowMethods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    allowHeaders: [
      'Content-Type',
      'Authorization',
      'Idempotency-Key',
      'X-Request-Id',
      'X-Device-Id',
      'X-CSRF-Token',
      'CF-Turnstile-Response',
    ],
    exposeHeaders: ['X-Request-Id'],
    maxAge: 600,
    credentials: true,
  });

  return handler(c, next);
};
