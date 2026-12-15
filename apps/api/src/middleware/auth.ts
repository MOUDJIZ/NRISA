import type { Context, MiddlewareHandler } from 'hono';
import type { AdminInternalRole, AppContext, EnvBindings } from '../types/env';
import { AppError } from '../lib/errors';
import { verifyAccessToken, timingSafeEqualHex } from '../lib/crypto';
import { verifyCloudflareAccessAssertion } from '../lib/cloudflare-access';
import {
  hasAdminPermission,
  hasAnyUserRole,
  parseAdminPermissionsOverride,
  parseUserRoles,
  resolveEffectiveAdminPermissions,
  type AdminPermission,
  type UserAccountRole,
} from '../lib/rbac';
import { recordSecurityEvent } from '../lib/security-alerts';

export const DEFAULT_ADMIN_SESSION_MAX_SECONDS = 2 * 60 * 60;
export const DEFAULT_ADMIN_INACTIVITY_SECONDS = 15 * 60;
export const DEFAULT_ADMIN_REAUTH_MAX_AGE_SECONDS = 5 * 60;
export const ADMIN_SESSION_COOKIE_NAME = 'nrisa_admin_session';
export const ADMIN_CSRF_COOKIE_NAME = 'nrisa_admin_csrf';

const MUTATING_HTTP_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

export function parseCookieHeader(cookieHeader: string | undefined): Record<string, string> {
  const cookies: Record<string, string> = Object.create(null) as Record<string, string>;
  if (!cookieHeader) return cookies;
  for (const part of cookieHeader.split(';')) {
    const eqIndex = part.indexOf('=');
    if (eqIndex <= 0) continue;
    const key = part.slice(0, eqIndex).trim();
    const val = part.slice(eqIndex + 1).trim();
    if (key && key !== '__proto__' && key !== 'constructor') {
      try {
        cookies[key] = decodeURIComponent(val);
      } catch {
        cookies[key] = val;
      }
    }
  }
  return cookies;
}

function isLocalDevHttpOrigin(origin: string): boolean {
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

function isOriginAllowedForAdminCookie(origin: string, env: EnvBindings): boolean {
  const allowedOrigins = (env.CORS_ALLOWED_ORIGINS || '')
    .split(',')
    .map((o) => o.trim())
    .filter(Boolean);
  if (allowedOrigins.includes(origin)) return true;
  if (env.ENVIRONMENT === 'development' && isLocalDevHttpOrigin(origin)) {
    return true;
  }
  return false;
}

export function buildAdminSessionCookieHeader(
  env: EnvBindings,
  token: string,
  maxAgeSeconds: number,
): string {
  const secureFlag = env.ENVIRONMENT === 'development' ? '' : '; Secure';
  return `${ADMIN_SESSION_COOKIE_NAME}=${encodeURIComponent(token)}; Path=/v1/admin; HttpOnly; SameSite=Strict; Max-Age=${Math.max(0, Math.floor(maxAgeSeconds))}${secureFlag}`;
}

export function buildAdminCsrfCookieHeader(
  env: EnvBindings,
  csrfToken: string,
  maxAgeSeconds: number,
): string {
  const secureFlag = env.ENVIRONMENT === 'development' ? '' : '; Secure';
  return `${ADMIN_CSRF_COOKIE_NAME}=${encodeURIComponent(csrfToken)}; Path=/; SameSite=Strict; Max-Age=${Math.max(0, Math.floor(maxAgeSeconds))}${secureFlag}`;
}

export function clearAdminCookiesHeaders(env: EnvBindings): [string, string] {
  const secureFlag = env.ENVIRONMENT === 'development' ? '' : '; Secure';
  return [
    `${ADMIN_SESSION_COOKIE_NAME}=; Path=/v1/admin; HttpOnly; SameSite=Strict; Max-Age=0${secureFlag}`,
    `${ADMIN_CSRF_COOKIE_NAME}=; Path=/; SameSite=Strict; Max-Age=0${secureFlag}`,
  ];
}

const VALID_ADMIN_INTERNAL_ROLES = new Set<AdminInternalRole>([
  'super_admin',
  'moderator',
  'finance',
]);

export function resolveJwtSecret(env: EnvBindings): string {
  if (env.JWT_ACCESS_SECRET && env.JWT_ACCESS_SECRET.length >= 16) {
    return env.JWT_ACCESS_SECRET;
  }
  if (env.ENVIRONMENT === 'development') {
    return 'dev-only-nrisa-fallback-jwt-access-secret-32chars';
  }
  throw new AppError(500, 'SERVER_MISCONFIGURED', 'Configuration de sécurité manquante.');
}

export function resolveOtpPepper(env: EnvBindings): string {
  if (env.OTP_PEPPER && env.OTP_PEPPER.length >= 12) {
    return env.OTP_PEPPER;
  }
  if (env.ENVIRONMENT === 'development') {
    return 'dev-only-nrisa-otp-pepper';
  }
  throw new AppError(500, 'SERVER_MISCONFIGURED', 'Configuration de sécurité manquante.');
}

export function resolveTotpEncryptionKey(env: EnvBindings): string {
  if (env.ADMIN_TOTP_SECRET && env.ADMIN_TOTP_SECRET.length >= 16) {
    return env.ADMIN_TOTP_SECRET;
  }
  if (env.JWT_ACCESS_SECRET && env.JWT_ACCESS_SECRET.length >= 16) {
    return env.JWT_ACCESS_SECRET;
  }
  if (env.ENVIRONMENT === 'development') {
    return 'dev-only-nrisa-totp-encryption-key-32chars';
  }
  throw new AppError(500, 'SERVER_MISCONFIGURED', 'Configuration de sécurité manquante.');
}

export function resolveDocsEncryptionKey(env: EnvBindings): string {
  if (env.DOCS_ENCRYPTION_SECRET && env.DOCS_ENCRYPTION_SECRET.length >= 16) {
    return env.DOCS_ENCRYPTION_SECRET;
  }
  if (env.JWT_ACCESS_SECRET && env.JWT_ACCESS_SECRET.length >= 16) {
    return env.JWT_ACCESS_SECRET;
  }
  if (env.ENVIRONMENT === 'development') {
    return 'dev-only-nrisa-docs-encryption-key-32chars';
  }
  throw new AppError(500, 'SERVER_MISCONFIGURED', 'Configuration de chiffrement manquante.');
}

export function resolveAdminSessionLimits(env: EnvBindings): {
  maxSeconds: number;
  inactivitySeconds: number;
} {
  const parsedMax = Number.parseInt(env.ADMIN_SESSION_MAX_SECONDS ?? '', 10);
  const parsedInactivity = Number.parseInt(env.ADMIN_SESSION_INACTIVITY_SECONDS ?? '', 10);
  return {
    maxSeconds:
      Number.isFinite(parsedMax) && parsedMax > 0 ? parsedMax : DEFAULT_ADMIN_SESSION_MAX_SECONDS,
    inactivitySeconds:
      Number.isFinite(parsedInactivity) && parsedInactivity > 0
        ? parsedInactivity
        : DEFAULT_ADMIN_INACTIVITY_SECONDS,
  };
}

export function isValidAdminInternalRole(role: string | null | undefined): role is AdminInternalRole {
  return Boolean(role && VALID_ADMIN_INTERNAL_ROLES.has(role as AdminInternalRole));
}

export function parseAdminRoles(rolesJson: string): string[] {
  try {
    const parsed = JSON.parse(rolesJson);
    if (Array.isArray(parsed)) {
      return parsed.filter((r): r is string => typeof r === 'string');
    }
  } catch {
    // Fallback vide pour ne jamais accorder de rôle admin par erreur
  }
  return [];
}

export async function assertCloudflareAccessIfRequired(
  env: EnvBindings,
  headers: Headers,
  expectedEmail: string | null,
): Promise<void> {
  await verifyCloudflareAccessAssertion({ env, headers, expectedEmail });
}

interface LiveUserAuthRow {
  id: string;
  roles_json: string;
  status: string;
  phone_verified_at: string | null;
  email_verified_at: string | null;
}

async function resolveLiveUserFromToken(c: Context<AppContext>, token: string) {
  const secret = resolveJwtSecret(c.env);
  const payload = await verifyAccessToken(token, secret);
  if (!payload || (payload.typ && payload.typ !== 'user_access')) {
    throw new AppError(401, 'INVALID_TOKEN', 'Session expirée ou invalide.');
  }

  const user = await c.env.DB.prepare(
    'SELECT id, roles_json, status, phone_verified_at, email_verified_at FROM users WHERE id = ? LIMIT 1',
  )
    .bind(payload.sub)
    .first<LiveUserAuthRow>();

  if (!user || user.status !== 'active' || (user.phone_verified_at === null && user.email_verified_at === null)) {
    throw new AppError(401, 'UNAUTHORIZED', 'Compte introuvable ou inactif.');
  }

  return {
    id: user.id,
    roles: parseUserRoles(user.roles_json),
    tokenId: payload.jti,
    ...(payload.sid ? { tokenFamily: payload.sid } : {}),
  };
}

export const requireAuth: MiddlewareHandler<AppContext> = async (c, next) => {
  const authHeader = c.req.header('authorization') ?? '';
  if (!authHeader.startsWith('Bearer ')) {
    throw new AppError(401, 'UNAUTHORIZED', 'Authentification requise.');
  }

  const token = authHeader.slice('Bearer '.length).trim();
  if (!token) {
    throw new AppError(401, 'UNAUTHORIZED', 'Authentification requise.');
  }

  c.set('authUser', await resolveLiveUserFromToken(c, token));
  await next();
};

export const optionalAuth: MiddlewareHandler<AppContext> = async (c, next) => {
  const authHeader = c.req.header('authorization');
  if (!authHeader) {
    await next();
    return;
  }

  if (!authHeader.startsWith('Bearer ')) {
    throw new AppError(401, 'UNAUTHORIZED', 'En-tête d’authentification invalide.');
  }

  const token = authHeader.slice('Bearer '.length).trim();
  if (!token) {
    throw new AppError(401, 'UNAUTHORIZED', 'En-tête d’authentification invalide.');
  }

  c.set('authUser', await resolveLiveUserFromToken(c, token));
  await next();
};

export function requireRole(
  ...allowedRoles: UserAccountRole[]
): MiddlewareHandler<AppContext> {
  return async (c, next) => {
    const authUser = c.get('authUser');
    if (!authUser) {
      throw new AppError(401, 'UNAUTHORIZED', 'Authentification requise.');
    }

    if (!hasAnyUserRole(authUser.roles, allowedRoles)) {
      await recordSecurityEvent(c.env.DB, {
        userId: authUser.id,
        eventType: 'rbac_access_denied',
        ipAddress: c.req.header('cf-connecting-ip') || c.req.header('x-forwarded-for') || null,
        deviceInfo: c.req.header('x-device-id') || c.req.header('user-agent') || null,
        details: {
          path: c.req.path,
          method: c.req.method,
          requiredRoles: allowedRoles,
          actualRoles: authUser.roles,
        },
      });
      throw new AppError(
        403,
        'ROLE_FORBIDDEN',
        `Accès refusé : rôle ${allowedRoles.join(' ou ')} requis.`,
      );
    }

    await next();
  };
}

interface AdminSessionRow {
  session_id: string;
  user_id: string;
  last_activity_at: string;
  last_reauth_at: string;
  expires_at: string;
  revoked_at: string | null;
  email: string | null;
  full_name: string;
  roles_json: string;
  admin_internal_role: string | null;
  admin_permissions_override_json: string | null;
  status: string;
  totp_enabled: number;
}

export const requireAdminAuth: MiddlewareHandler<AppContext> = async (c, next) => {
  const authHeader = c.req.header('authorization') ?? '';
  let token = '';
  let authenticatedViaCookie = false;

  if (authHeader.startsWith('Bearer ')) {
    token = authHeader.slice('Bearer '.length).trim();
  } else {
    const cookies = parseCookieHeader(c.req.header('cookie'));
    const cookieToken = cookies[ADMIN_SESSION_COOKIE_NAME]?.trim() ?? '';
    if (cookieToken) {
      token = cookieToken;
      authenticatedViaCookie = true;
    }
  }

  if (!token) {
    throw new AppError(401, 'UNAUTHORIZED', 'Authentification administrateur requise.');
  }

  // Protection CSRF stricte (Origin + Double-Submit X-CSRF-Token) pour les sessions par cookie HttpOnly
  if (authenticatedViaCookie && MUTATING_HTTP_METHODS.has(c.req.method.toUpperCase())) {
    const originHeader = c.req.header('origin')?.trim();
    if (originHeader && !isOriginAllowedForAdminCookie(originHeader, c.env)) {
      await recordSecurityEvent(c.env.DB, {
        userId: null,
        eventType: 'admin_csrf_origin_rejected',
        ipAddress: c.req.header('cf-connecting-ip') || c.req.header('x-forwarded-for') || null,
        deviceInfo: c.req.header('user-agent') || null,
        details: { path: c.req.path, method: c.req.method, origin: originHeader },
      });
      throw new AppError(403, 'CSRF_ORIGIN_FORBIDDEN', 'Origine de requête non autorisée.');
    }

    const cookies = parseCookieHeader(c.req.header('cookie'));
    const csrfCookie = cookies[ADMIN_CSRF_COOKIE_NAME]?.trim() ?? '';
    const csrfHeader = c.req.header('x-csrf-token')?.trim() ?? '';
    if (!csrfCookie || !csrfHeader || !timingSafeEqualHex(csrfCookie, csrfHeader)) {
      await recordSecurityEvent(c.env.DB, {
        userId: null,
        eventType: 'admin_csrf_rejected',
        ipAddress: c.req.header('cf-connecting-ip') || c.req.header('x-forwarded-for') || null,
        deviceInfo: c.req.header('user-agent') || null,
        details: { path: c.req.path, method: c.req.method },
      });
      throw new AppError(
        403,
        'CSRF_TOKEN_INVALID',
        'Jeton de sécurité anti-CSRF manquant ou invalide.',
      );
    }
  }

  const secret = resolveJwtSecret(c.env);
  const payload = await verifyAccessToken(token, secret);
  if (!payload || payload.typ !== 'admin_access' || !payload.sid) {
    throw new AppError(401, 'INVALID_TOKEN', 'Session administrateur expirée ou invalide.');
  }

  const row = await c.env.DB.prepare(
    `SELECT
       s.id AS session_id,
       s.user_id,
       s.last_activity_at,
       s.last_reauth_at,
       s.expires_at,
       s.revoked_at,
       u.email,
       u.full_name,
       u.roles_json,
       u.admin_internal_role,
       u.admin_permissions_override_json,
       u.status,
       u.totp_enabled
     FROM admin_sessions s
     INNER JOIN users u ON u.id = s.user_id
     WHERE s.id = ? AND s.user_id = ?
     LIMIT 1`,
  )
    .bind(payload.sid, payload.sub)
    .first<AdminSessionRow>();

  if (!row || row.revoked_at !== null) {
    throw new AppError(401, 'ADMIN_SESSION_REVOKED', 'Session administrateur fermée ou révoquée.');
  }

  const roles = parseAdminRoles(row.roles_json);
  if (
    row.status !== 'active' ||
    !roles.includes('admin') ||
    !isValidAdminInternalRole(row.admin_internal_role) ||
    row.totp_enabled !== 1
  ) {
    throw new AppError(403, 'FORBIDDEN', 'Accès administrateur non autorisé.');
  }

  await assertCloudflareAccessIfRequired(c.env, c.req.raw.headers, row.email);

  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const { inactivitySeconds } = resolveAdminSessionLimits(c.env);

  if (Date.parse(row.expires_at) <= nowMs) {
    await c.env.DB.prepare('UPDATE admin_sessions SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL')
      .bind(nowIso, row.session_id)
      .run();
    throw new AppError(
      401,
      'ADMIN_SESSION_EXPIRED',
      'Session administrateur expirée. Veuillez vous reconnecter.',
    );
  }

  const lastActivityMs = Date.parse(row.last_activity_at);
  if (!Number.isFinite(lastActivityMs) || nowMs - lastActivityMs > inactivitySeconds * 1000) {
    await c.env.DB.prepare('UPDATE admin_sessions SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL')
      .bind(nowIso, row.session_id)
      .run();
    await recordSecurityEvent(c.env.DB, {
      userId: row.user_id,
      eventType: 'admin_session_inactivity_expired',
      ipAddress: c.req.header('cf-connecting-ip') || c.req.header('x-forwarded-for') || null,
      deviceInfo: c.req.header('user-agent') || null,
      details: { sessionId: row.session_id },
    });
    throw new AppError(
      401,
      'ADMIN_SESSION_INACTIVE',
      "Déconnexion automatique après inactivité. Veuillez vous reconnecter.",
    );
  }

  await c.env.DB.prepare('UPDATE admin_sessions SET last_activity_at = ? WHERE id = ?')
    .bind(nowIso, row.session_id)
    .run();

  const permissionsOverride = parseAdminPermissionsOverride(row.admin_permissions_override_json);
  const effectivePermissions = resolveEffectiveAdminPermissions(
    row.admin_internal_role,
    permissionsOverride,
  );

  c.set('adminUser', {
    id: row.user_id,
    email: row.email,
    fullName: row.full_name,
    internalRole: row.admin_internal_role,
    permissions: effectivePermissions,
    sessionId: row.session_id,
    lastReauthAt: row.last_reauth_at,
  });

  await next();
};

export function requireRecentAdminReauth(
  maxAgeSeconds = DEFAULT_ADMIN_REAUTH_MAX_AGE_SECONDS,
): MiddlewareHandler<AppContext> {
  return async (c, next) => {
    const adminUser = c.get('adminUser');
    if (!adminUser) {
      throw new AppError(401, 'UNAUTHORIZED', 'Authentification administrateur requise.');
    }
    const reauthMs = Date.parse(adminUser.lastReauthAt);
    if (!Number.isFinite(reauthMs) || Date.now() - reauthMs > maxAgeSeconds * 1000) {
      throw new AppError(
        403,
        'ADMIN_REAUTH_REQUIRED',
        'Confirmation de votre mot de passe ou code 2FA requise pour cette action sensible.',
      );
    }
    await next();
  };
}

export function requireAdminInternalRole(
  ...allowedRoles: AdminInternalRole[]
): MiddlewareHandler<AppContext> {
  return async (c, next) => {
    const adminUser = c.get('adminUser');
    if (!adminUser) {
      throw new AppError(401, 'UNAUTHORIZED', 'Authentification administrateur requise.');
    }
    if (!allowedRoles.includes(adminUser.internalRole)) {
      await recordSecurityEvent(c.env.DB, {
        userId: adminUser.id,
        eventType: 'rbac_admin_permission_denied',
        ipAddress: c.req.header('cf-connecting-ip') || c.req.header('x-forwarded-for') || null,
        deviceInfo: c.req.header('user-agent') || null,
        details: {
          path: c.req.path,
          method: c.req.method,
          requiredInternalRoles: allowedRoles,
          actualInternalRole: adminUser.internalRole,
        },
      });
      throw new AppError(403, 'FORBIDDEN', 'Permissions administrateur insuffisantes.');
    }
    await next();
  };
}

export function requireAdminPermission(
  permission: AdminPermission,
): MiddlewareHandler<AppContext> {
  return async (c, next) => {
    const adminUser = c.get('adminUser');
    if (!adminUser) {
      throw new AppError(401, 'UNAUTHORIZED', 'Authentification administrateur requise.');
    }
    const allowed = Array.isArray(adminUser.permissions)
      ? adminUser.permissions.includes(permission)
      : hasAdminPermission(adminUser.internalRole, permission);

    if (!allowed) {
      await recordSecurityEvent(c.env.DB, {
        userId: adminUser.id,
        eventType: 'rbac_admin_permission_denied',
        ipAddress: c.req.header('cf-connecting-ip') || c.req.header('x-forwarded-for') || null,
        deviceInfo: c.req.header('user-agent') || null,
        details: {
          path: c.req.path,
          method: c.req.method,
          requiredPermission: permission,
          actualInternalRole: adminUser.internalRole,
        },
      });
      throw new AppError(403, 'FORBIDDEN', 'Permissions administrateur insuffisantes.');
    }
    await next();
  };
}
