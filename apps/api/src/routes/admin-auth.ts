import { Hono } from 'hono';
import type { AdminInternalRole, AppContext, EnvBindings } from '../types/env';
import { AppError } from '../lib/errors';
import {
  DUMMY_PASSWORD_HASH,
  generateOpaqueToken,
  hashPassword,
  signAccessToken,
  verifyAccessToken,
  verifyPassword,
} from '../lib/crypto';
import {
  assertRateLimitAllowed,
  buildAuthRateLimitKeys,
  checkRateLimitBuckets,
  clearRateLimitBuckets,
  computeAccountLockUntil,
  LOGIN_SCOPE_POLICY,
  recordRateLimitHit,
} from '../lib/rate-limit';
import { recordAdminAuditLog } from '../lib/admin-audit';
import { recordSecurityEvent } from '../lib/security-alerts';
import {
  buildOtpAuthUri,
  decryptTotpSecret,
  encryptTotpSecret,
  generateTotpSecret,
  verifyTotpCode,
} from '../lib/totp';
import {
  CloudflareTurnstileVerifier,
  verifyTurnstileProtection,
  type TurnstileVerifier,
} from '../lib/turnstile';
import {
  validateAdminChangePasswordPayload,
  validateAdminLoginPayload,
  validateAdminMfaCodePayload,
  validateAdminReauthPayload,
} from '../lib/validation';
import {
  assertCloudflareAccessIfRequired,
  buildAdminCsrfCookieHeader,
  buildAdminSessionCookieHeader,
  clearAdminCookiesHeaders,
  DEFAULT_ADMIN_REAUTH_MAX_AGE_SECONDS,
  isValidAdminInternalRole,
  parseAdminRoles,
  requireAdminAuth,
  resolveAdminSessionLimits,
  resolveJwtSecret,
  resolveTotpEncryptionKey,
} from '../middleware/auth';

interface AdminUserRow {
  id: string;
  phone: string | null;
  email: string | null;
  password_hash: string;
  full_name: string;
  roles_json: string;
  admin_internal_role: string | null;
  status: string;
  totp_secret_enc: string | null;
  totp_enabled: number;
  totp_last_step: number | null;
  failed_login_attempts: number;
  locked_until: string | null;
}

interface AdminChallengeRow {
  id: string;
  user_id: string;
  purpose: 'enroll' | 'verify';
  pending_secret_enc: string | null;
  attempts: number;
  expires_at: string;
  consumed_at: string | null;
}

export interface AdminAuthRoutesOptions {
  turnstileVerifier?: TurnstileVerifier;
}

const UNIFORM_ADMIN_LOGIN_ERROR = 'Identifiant ou mot de passe incorrect.';
const MFA_CHALLENGE_TTL_SECONDS = 5 * 60;
const MFA_MAX_ATTEMPTS = 5;

async function parseJsonBody(req: Request): Promise<unknown> {
  try {
    return await req.json();
  } catch {
    throw new AppError(400, 'INVALID_JSON', 'Corps JSON invalide.');
  }
}

async function createShortAdminSession(
  env: EnvBindings,
  user: {
    id: string;
    email: string | null;
    fullName: string;
    internalRole: AdminInternalRole;
  },
  ipAddress: string | null,
  userAgent: string | null,
) {
  const { maxSeconds, inactivitySeconds } = resolveAdminSessionLimits(env);
  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const sessionExpiresAt = new Date(nowMs + maxSeconds * 1000).toISOString();
  const sessionId = crypto.randomUUID();

  await env.DB.prepare(
    `INSERT INTO admin_sessions (id, user_id, ip_address, user_agent, mfa_verified_at, last_activity_at, last_reauth_at, expires_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  )
    .bind(sessionId, user.id, ipAddress, userAgent, nowIso, nowIso, nowIso, sessionExpiresAt)
    .run();

  const jwtSecret = resolveJwtSecret(env);
  const access = await signAccessToken(
    user.id,
    ['admin'],
    jwtSecret,
    maxSeconds,
    sessionId,
    { typ: 'admin_access', internalRole: user.internalRole },
  );

  return {
    accessToken: access.token,
    expiresIn: access.expiresIn,
    sessionExpiresAt,
    inactivityTimeoutSeconds: inactivitySeconds,
    lastReauthAt: nowIso,
    reauthMaxAgeSeconds: DEFAULT_ADMIN_REAUTH_MAX_AGE_SECONDS,
    user: {
      id: user.id,
      email: user.email,
      fullName: user.fullName,
      internalRole: user.internalRole,
      totpEnabled: true,
    },
  };
}

export function createAdminAuthRoutes(options: AdminAuthRoutesOptions = {}) {
  const routes = new Hono<AppContext>();
  const turnstileVerifier = options.turnstileVerifier ?? new CloudflareTurnstileVerifier();

  routes.post('/login', async (c) => {
    const rawBody = await parseJsonBody(c.req.raw);
    const input = validateAdminLoginPayload(rawBody);
    const ipAddress =
      c.req.header('cf-connecting-ip') || c.req.header('x-forwarded-for') || null;
    const userAgent = c.req.header('user-agent') || null;
    const deviceIdHeader = c.req.header('x-device-id') || null;

    const rateKeys = await buildAuthRateLimitKeys({
      scope: 'admin_login',
      ipAddress,
      deviceId: deviceIdHeader,
    });
    const rateCheck = await checkRateLimitBuckets(c.env.DB, rateKeys, LOGIN_SCOPE_POLICY);
    if (!rateCheck.allowed) {
      await recordSecurityEvent(c.env.DB, {
        userId: null,
        eventType: 'rate_limit_triggered',
        ipAddress,
        deviceInfo: userAgent,
        details: { scope: 'admin_login', retryAfterSeconds: rateCheck.retryAfterSeconds },
      });
      assertRateLimitAllowed(rateCheck);
    }

    const turnstileToken = input.turnstileToken ?? c.req.header('cf-turnstile-response');
    if (c.env.TURNSTILE_SECRET_KEY) {
      try {
        await verifyTurnstileProtection({
          env: c.env,
          token: turnstileToken,
          remoteIp: ipAddress,
          verifier: turnstileVerifier,
        });
      } catch (err) {
        await recordRateLimitHit(c.env.DB, rateKeys, LOGIN_SCOPE_POLICY);
        await recordSecurityEvent(c.env.DB, {
          userId: null,
          eventType: 'turnstile_failed',
          ipAddress,
          deviceInfo: userAgent,
          details: {
            scope: 'admin_login',
            code: err instanceof AppError ? err.code : 'TURNSTILE_ERROR',
          },
        });
        throw err;
      }
    }

    const query =
      input.kind === 'email'
        ? `SELECT id, phone, email, password_hash, full_name, roles_json, admin_internal_role, status, totp_secret_enc, totp_enabled, totp_last_step, failed_login_attempts, locked_until
           FROM users WHERE lower(email) = ? LIMIT 1`
        : `SELECT id, phone, email, password_hash, full_name, roles_json, admin_internal_role, status, totp_secret_enc, totp_enabled, totp_last_step, failed_login_attempts, locked_until
           FROM users WHERE phone = ? LIMIT 1`;

    const user = await c.env.DB.prepare(query).bind(input.normalizedIdentifier).first<AdminUserRow>();

    if (!user) {
      await verifyPassword(input.password, DUMMY_PASSWORD_HASH);
      await recordRateLimitHit(c.env.DB, rateKeys, LOGIN_SCOPE_POLICY);
      await recordSecurityEvent(c.env.DB, {
        userId: null,
        eventType: 'admin_login_failed_unknown',
        ipAddress,
        deviceInfo: userAgent,
      });
      throw new AppError(401, 'INVALID_CREDENTIALS', UNIFORM_ADMIN_LOGIN_ERROR);
    }

    if (user.locked_until && Date.parse(user.locked_until) > Date.now()) {
      await verifyPassword(input.password, DUMMY_PASSWORD_HASH);
      await recordRateLimitHit(c.env.DB, rateKeys, LOGIN_SCOPE_POLICY);
      await recordSecurityEvent(c.env.DB, {
        userId: user.id,
        eventType: 'admin_login_blocked_locked',
        ipAddress,
        deviceInfo: userAgent,
      });
      throw new AppError(401, 'INVALID_CREDENTIALS', UNIFORM_ADMIN_LOGIN_ERROR);
    }

    const passwordOk = await verifyPassword(input.password, user.password_hash);
    const roles = parseAdminRoles(user.roles_json);
    const isAdmin = roles.includes('admin') && isValidAdminInternalRole(user.admin_internal_role);

    if (!passwordOk || user.status !== 'active' || !isAdmin) {
      await recordRateLimitHit(c.env.DB, rateKeys, LOGIN_SCOPE_POLICY);
      if (!passwordOk && isAdmin) {
        const nextFailedAttempts = (user.failed_login_attempts ?? 0) + 1;
        const nextLockedUntil = computeAccountLockUntil(nextFailedAttempts);
        await c.env.DB.prepare(
          "UPDATE users SET failed_login_attempts = ?, locked_until = ?, updated_at = datetime('now') WHERE id = ?",
        )
          .bind(nextFailedAttempts, nextLockedUntil, user.id)
          .run();
        await recordSecurityEvent(c.env.DB, {
          userId: user.id,
          eventType: nextLockedUntil ? 'admin_account_locked_progressive' : 'admin_login_failed_bad_password',
          ipAddress,
          deviceInfo: userAgent,
          details: { failedAttempts: nextFailedAttempts },
        });
      } else {
        await recordSecurityEvent(c.env.DB, {
          userId: user.id,
          eventType: 'admin_login_denied',
          ipAddress,
          deviceInfo: userAgent,
          details: { isAdmin, status: user.status },
        });
      }
      throw new AppError(401, 'INVALID_CREDENTIALS', UNIFORM_ADMIN_LOGIN_ERROR);
    }

    await assertCloudflareAccessIfRequired(c.env, c.req.raw.headers, user.email);

    if (user.failed_login_attempts > 0 || user.locked_until !== null) {
      await c.env.DB.prepare(
        "UPDATE users SET failed_login_attempts = 0, locked_until = NULL, updated_at = datetime('now') WHERE id = ?",
      )
        .bind(user.id)
        .run();
    }
    await clearRateLimitBuckets(c.env.DB, rateKeys);

    const needsEnrollment = user.totp_enabled !== 1 || !user.totp_secret_enc;
    const challengeId = crypto.randomUUID();
    const challengeExpiresAt = new Date(Date.now() + MFA_CHALLENGE_TTL_SECONDS * 1000).toISOString();

    let plainSecret: string | null = null;
    let pendingSecretEnc: string | null = null;

    if (needsEnrollment) {
      plainSecret = generateTotpSecret();
      pendingSecretEnc = await encryptTotpSecret(plainSecret, resolveTotpEncryptionKey(c.env));
    }

    await c.env.DB.prepare(
      `INSERT INTO admin_mfa_challenges (id, user_id, purpose, pending_secret_enc, attempts, expires_at, ip_address, user_agent)
       VALUES (?, ?, ?, ?, 0, ?, ?, ?)`,
    )
      .bind(
        challengeId,
        user.id,
        needsEnrollment ? 'enroll' : 'verify',
        pendingSecretEnc,
        challengeExpiresAt,
        ipAddress,
        userAgent,
      )
      .run();

    const signedChallenge = await signAccessToken(
      user.id,
      ['admin'],
      resolveJwtSecret(c.env),
      MFA_CHALLENGE_TTL_SECONDS,
      challengeId,
      {
        typ: 'admin_mfa',
        internalRole: user.admin_internal_role as AdminInternalRole,
        jti: challengeId,
      },
    );

    await recordSecurityEvent(c.env.DB, {
      userId: user.id,
      eventType: needsEnrollment ? 'admin_mfa_enroll_initiated' : 'admin_mfa_challenge_issued',
      ipAddress,
      deviceInfo: userAgent,
    });

    if (needsEnrollment && plainSecret) {
      return c.json({
        mfaRequired: true,
        mfaEnrollmentRequired: true,
        challengeToken: signedChallenge.token,
        expiresInSeconds: MFA_CHALLENGE_TTL_SECONDS,
        manualSecret: plainSecret,
        otpauthUri: buildOtpAuthUri({
          issuer: c.env.APP_NAME || 'NRISA Admin',
          accountLabel: user.email || user.phone || user.id,
          secretBase32: plainSecret,
        }),
      });
    }

    return c.json({
      mfaRequired: true,
      mfaEnrollmentRequired: false,
      challengeToken: signedChallenge.token,
      expiresInSeconds: MFA_CHALLENGE_TTL_SECONDS,
    });
  });

  async function resolveValidChallenge(
    db: D1Database,
    env: EnvBindings,
    challengeToken: string,
    expectedPurpose: 'enroll' | 'verify',
  ): Promise<{ challenge: AdminChallengeRow; user: AdminUserRow }> {
    const payload = await verifyAccessToken(challengeToken, resolveJwtSecret(env));
    if (!payload || payload.typ !== 'admin_mfa' || !payload.sid) {
      throw new AppError(401, 'INVALID_MFA_CHALLENGE', 'Défi de double authentification invalide ou expiré.');
    }

    const challenge = await db
      .prepare(
        `SELECT id, user_id, purpose, pending_secret_enc, attempts, expires_at, consumed_at
         FROM admin_mfa_challenges
         WHERE id = ? AND user_id = ?
         LIMIT 1`,
      )
      .bind(payload.sid, payload.sub)
      .first<AdminChallengeRow>();

    if (
      !challenge ||
      challenge.purpose !== expectedPurpose ||
      challenge.consumed_at !== null ||
      Date.parse(challenge.expires_at) <= Date.now()
    ) {
      throw new AppError(401, 'INVALID_MFA_CHALLENGE', 'Défi de double authentification expiré. Reconnectez-vous.');
    }

    if (challenge.attempts >= MFA_MAX_ATTEMPTS) {
      throw new AppError(429, 'MFA_MAX_ATTEMPTS', 'Trop de codes 2FA invalides. Reconnectez-vous.');
    }

    const user = await db
      .prepare(
        `SELECT id, phone, email, password_hash, full_name, roles_json, admin_internal_role, status, totp_secret_enc, totp_enabled, totp_last_step, failed_login_attempts, locked_until
         FROM users WHERE id = ? LIMIT 1`,
      )
      .bind(challenge.user_id)
      .first<AdminUserRow>();

    if (
      !user ||
      user.status !== 'active' ||
      !parseAdminRoles(user.roles_json).includes('admin') ||
      !isValidAdminInternalRole(user.admin_internal_role)
    ) {
      throw new AppError(403, 'FORBIDDEN', 'Accès administrateur non autorisé.');
    }

    return { challenge, user };
  }

  routes.post('/mfa/enroll', async (c) => {
    const rawBody = await parseJsonBody(c.req.raw);
    const input = validateAdminMfaCodePayload(rawBody);
    const ipAddress =
      c.req.header('cf-connecting-ip') || c.req.header('x-forwarded-for') || null;
    const userAgent = c.req.header('user-agent') || null;

    const rateKeys = await buildAuthRateLimitKeys({
      scope: 'admin_mfa',
      ipAddress,
    });
    const rateCheck = await checkRateLimitBuckets(c.env.DB, rateKeys, LOGIN_SCOPE_POLICY);
    if (!rateCheck.allowed) {
      assertRateLimitAllowed(rateCheck);
    }

    const { challenge, user } = await resolveValidChallenge(
      c.env.DB,
      c.env,
      input.challengeToken,
      'enroll',
    );
    await assertCloudflareAccessIfRequired(c.env, c.req.raw.headers, user.email);

    if (!challenge.pending_secret_enc) {
      throw new AppError(400, 'INVALID_MFA_CHALLENGE', "Secret d'enrôlement introuvable.");
    }

    const secretBase32 = await decryptTotpSecret(
      challenge.pending_secret_enc,
      resolveTotpEncryptionKey(c.env),
    );
    if (!secretBase32) {
      throw new AppError(500, 'SERVER_MISCONFIGURED', 'Impossible de déchiffrer la configuration 2FA.');
    }

    const verification = await verifyTotpCode({
      secretBase32,
      code: input.code,
    });

    if (!verification.valid || verification.matchedStep === undefined) {
      await recordRateLimitHit(c.env.DB, rateKeys, LOGIN_SCOPE_POLICY);
      const nextAttempts = challenge.attempts + 1;
      await c.env.DB.prepare(
        `UPDATE admin_mfa_challenges
         SET attempts = ?, consumed_at = CASE WHEN ? >= ? THEN datetime('now') ELSE consumed_at END
         WHERE id = ?`,
      )
        .bind(nextAttempts, nextAttempts, MFA_MAX_ATTEMPTS, challenge.id)
        .run();

      await recordSecurityEvent(c.env.DB, {
        userId: user.id,
        eventType: 'admin_mfa_enroll_failed',
        ipAddress,
        deviceInfo: userAgent,
        details: { attempts: nextAttempts },
      });

      throw new AppError(401, 'INVALID_TOTP', 'Code de double authentification invalide.');
    }

    const nowIso = new Date().toISOString();
    const consumeRes = await c.env.DB.prepare(
      'UPDATE admin_mfa_challenges SET consumed_at = ? WHERE id = ? AND consumed_at IS NULL',
    )
      .bind(nowIso, challenge.id)
      .run();

    if ((consumeRes.meta?.changes ?? 0) === 0) {
      throw new AppError(401, 'INVALID_MFA_CHALLENGE', 'Défi de double authentification déjà utilisé.');
    }

    await c.env.DB.prepare(
      `UPDATE users
       SET totp_secret_enc = ?, totp_enabled = 1, totp_last_step = ?, updated_at = datetime('now')
       WHERE id = ?`,
    )
      .bind(challenge.pending_secret_enc, verification.matchedStep, user.id)
      .run();

    await clearRateLimitBuckets(c.env.DB, rateKeys);

    const session = await createShortAdminSession(
      c.env,
      {
        id: user.id,
        email: user.email,
        fullName: user.full_name,
        internalRole: user.admin_internal_role as AdminInternalRole,
      },
      ipAddress,
      userAgent,
    );

    await recordSecurityEvent(c.env.DB, {
      userId: user.id,
      eventType: 'admin_mfa_enrolled',
      ipAddress,
      deviceInfo: userAgent,
    });
    await recordAdminAuditLog(c.env.DB, {
      adminId: user.id,
      action: 'admin_2fa_enabled',
      targetType: 'user',
      targetId: user.id,
    });

    const csrfToken = generateOpaqueToken();
    c.header(
      'Set-Cookie',
      buildAdminSessionCookieHeader(c.env, session.accessToken, session.expiresIn),
      { append: true },
    );
    c.header(
      'Set-Cookie',
      buildAdminCsrfCookieHeader(c.env, csrfToken, session.expiresIn),
      { append: true },
    );

    return c.json({ ...session, csrfToken });
  });

  routes.post('/mfa/verify', async (c) => {
    const rawBody = await parseJsonBody(c.req.raw);
    const input = validateAdminMfaCodePayload(rawBody);
    const ipAddress =
      c.req.header('cf-connecting-ip') || c.req.header('x-forwarded-for') || null;
    const userAgent = c.req.header('user-agent') || null;

    const rateKeys = await buildAuthRateLimitKeys({
      scope: 'admin_mfa',
      ipAddress,
    });
    const rateCheck = await checkRateLimitBuckets(c.env.DB, rateKeys, LOGIN_SCOPE_POLICY);
    if (!rateCheck.allowed) {
      assertRateLimitAllowed(rateCheck);
    }

    const { challenge, user } = await resolveValidChallenge(
      c.env.DB,
      c.env,
      input.challengeToken,
      'verify',
    );
    await assertCloudflareAccessIfRequired(c.env, c.req.raw.headers, user.email);

    if (user.totp_enabled !== 1 || !user.totp_secret_enc) {
      throw new AppError(400, 'MFA_NOT_ENROLLED', 'Double authentification non configurée.');
    }

    const secretBase32 = await decryptTotpSecret(
      user.totp_secret_enc,
      resolveTotpEncryptionKey(c.env),
    );
    if (!secretBase32) {
      throw new AppError(500, 'SERVER_MISCONFIGURED', 'Impossible de lire le secret 2FA.');
    }

    const verification = await verifyTotpCode({
      secretBase32,
      code: input.code,
      lastUsedStep: user.totp_last_step,
    });

    if (!verification.valid || verification.matchedStep === undefined) {
      await recordRateLimitHit(c.env.DB, rateKeys, LOGIN_SCOPE_POLICY);
      const nextAttempts = challenge.attempts + 1;
      await c.env.DB.prepare(
        `UPDATE admin_mfa_challenges
         SET attempts = ?, consumed_at = CASE WHEN ? >= ? THEN datetime('now') ELSE consumed_at END
         WHERE id = ?`,
      )
        .bind(nextAttempts, nextAttempts, MFA_MAX_ATTEMPTS, challenge.id)
        .run();

      await recordSecurityEvent(c.env.DB, {
        userId: user.id,
        eventType: 'admin_mfa_failed',
        ipAddress,
        deviceInfo: userAgent,
        details: { attempts: nextAttempts },
      });

      throw new AppError(401, 'INVALID_TOTP', 'Code de double authentification invalide.');
    }

    const nowIso = new Date().toISOString();
    const consumeRes = await c.env.DB.prepare(
      'UPDATE admin_mfa_challenges SET consumed_at = ? WHERE id = ? AND consumed_at IS NULL',
    )
      .bind(nowIso, challenge.id)
      .run();

    if ((consumeRes.meta?.changes ?? 0) === 0) {
      throw new AppError(401, 'INVALID_MFA_CHALLENGE', 'Défi de double authentification déjà utilisé.');
    }

    await c.env.DB.prepare(
      "UPDATE users SET totp_last_step = ?, updated_at = datetime('now') WHERE id = ?",
    )
      .bind(verification.matchedStep, user.id)
      .run();

    await clearRateLimitBuckets(c.env.DB, rateKeys);

    const session = await createShortAdminSession(
      c.env,
      {
        id: user.id,
        email: user.email,
        fullName: user.full_name,
        internalRole: user.admin_internal_role as AdminInternalRole,
      },
      ipAddress,
      userAgent,
    );

    await recordSecurityEvent(c.env.DB, {
      userId: user.id,
      eventType: 'admin_login_success',
      ipAddress,
      deviceInfo: userAgent,
      details: { internalRole: user.admin_internal_role },
    });

    const csrfToken = generateOpaqueToken();
    c.header(
      'Set-Cookie',
      buildAdminSessionCookieHeader(c.env, session.accessToken, session.expiresIn),
      { append: true },
    );
    c.header(
      'Set-Cookie',
      buildAdminCsrfCookieHeader(c.env, csrfToken, session.expiresIn),
      { append: true },
    );

    return c.json({ ...session, csrfToken });
  });

  routes.get('/me', requireAdminAuth, async (c) => {
    const adminUser = c.get('adminUser')!;
    const { inactivitySeconds } = resolveAdminSessionLimits(c.env);
    const sessionRow = await c.env.DB.prepare(
      'SELECT expires_at, last_activity_at, last_reauth_at FROM admin_sessions WHERE id = ? LIMIT 1',
    )
      .bind(adminUser.sessionId)
      .first<{ expires_at: string; last_activity_at: string; last_reauth_at: string }>();

    return c.json({
      user: {
        id: adminUser.id,
        email: adminUser.email,
        fullName: adminUser.fullName,
        internalRole: adminUser.internalRole,
        totpEnabled: true,
      },
      session: {
        id: adminUser.sessionId,
        expiresAt: sessionRow?.expires_at ?? null,
        lastActivityAt: sessionRow?.last_activity_at ?? null,
        lastReauthAt: sessionRow?.last_reauth_at ?? adminUser.lastReauthAt,
        inactivityTimeoutSeconds: inactivitySeconds,
        reauthMaxAgeSeconds: DEFAULT_ADMIN_REAUTH_MAX_AGE_SECONDS,
      },
    });
  });

  routes.post('/reauth', requireAdminAuth, async (c) => {
    const adminUser = c.get('adminUser')!;
    const rawBody = await parseJsonBody(c.req.raw);
    const input = validateAdminReauthPayload(rawBody);
    const ipAddress =
      c.req.header('cf-connecting-ip') || c.req.header('x-forwarded-for') || null;
    const userAgent = c.req.header('user-agent') || null;

    const rateKeys = await buildAuthRateLimitKeys({
      scope: 'admin_mfa',
      ipAddress,
      userId: adminUser.id,
    });
    const rateCheck = await checkRateLimitBuckets(c.env.DB, rateKeys, LOGIN_SCOPE_POLICY);
    if (!rateCheck.allowed) {
      assertRateLimitAllowed(rateCheck);
    }

    const user = await c.env.DB.prepare(
      'SELECT password_hash, totp_secret_enc, totp_enabled, totp_last_step FROM users WHERE id = ? LIMIT 1',
    )
      .bind(adminUser.id)
      .first<Pick<AdminUserRow, 'password_hash' | 'totp_secret_enc' | 'totp_enabled' | 'totp_last_step'>>();

    if (!user) {
      throw new AppError(401, 'UNAUTHORIZED', 'Compte administrateur introuvable.');
    }

    if (input.password) {
      const ok = await verifyPassword(input.password, user.password_hash);
      if (!ok) {
        await recordRateLimitHit(c.env.DB, rateKeys, LOGIN_SCOPE_POLICY);
        await recordSecurityEvent(c.env.DB, {
          userId: adminUser.id,
          eventType: 'admin_reauth_failed',
          ipAddress,
          deviceInfo: userAgent,
          details: { method: 'password' },
        });
        throw new AppError(401, 'INVALID_CREDENTIALS', 'Mot de passe incorrect.');
      }
    } else if (input.totpCode) {
      if (user.totp_enabled !== 1 || !user.totp_secret_enc) {
        throw new AppError(400, 'MFA_NOT_ENROLLED', 'Double authentification non configurée.');
      }
      const secretBase32 = await decryptTotpSecret(
        user.totp_secret_enc,
        resolveTotpEncryptionKey(c.env),
      );
      if (!secretBase32) {
        throw new AppError(500, 'SERVER_MISCONFIGURED', 'Impossible de lire le secret 2FA.');
      }
      const verification = await verifyTotpCode({
        secretBase32,
        code: input.totpCode,
        lastUsedStep: user.totp_last_step,
      });
      if (!verification.valid || verification.matchedStep === undefined) {
        await recordRateLimitHit(c.env.DB, rateKeys, LOGIN_SCOPE_POLICY);
        await recordSecurityEvent(c.env.DB, {
          userId: adminUser.id,
          eventType: 'admin_reauth_failed',
          ipAddress,
          deviceInfo: userAgent,
          details: { method: 'totp' },
        });
        throw new AppError(401, 'INVALID_TOTP', 'Code de double authentification invalide.');
      }
      await c.env.DB.prepare(
        "UPDATE users SET totp_last_step = ?, updated_at = datetime('now') WHERE id = ?",
      )
        .bind(verification.matchedStep, adminUser.id)
        .run();
    }

    await clearRateLimitBuckets(c.env.DB, rateKeys);
    const nowIso = new Date().toISOString();

    await c.env.DB.prepare('UPDATE admin_sessions SET last_reauth_at = ? WHERE id = ?')
      .bind(nowIso, adminUser.sessionId)
      .run();

    await recordSecurityEvent(c.env.DB, {
      userId: adminUser.id,
      eventType: 'admin_sensitive_reauth',
      ipAddress,
      deviceInfo: userAgent,
      details: { method: input.password ? 'password' : 'totp' },
    });

    return c.json({
      ok: true,
      lastReauthAt: nowIso,
      reauthMaxAgeSeconds: DEFAULT_ADMIN_REAUTH_MAX_AGE_SECONDS,
    });
  });

  routes.post('/password/change', requireAdminAuth, async (c) => {
    const adminUser = c.get('adminUser')!;
    const rawBody = await parseJsonBody(c.req.raw);
    const input = validateAdminChangePasswordPayload(rawBody);
    const ipAddress =
      c.req.header('cf-connecting-ip') || c.req.header('x-forwarded-for') || null;
    const userAgent = c.req.header('user-agent') || null;

    const rateKeys = await buildAuthRateLimitKeys({
      scope: 'password_change',
      ipAddress,
      userId: adminUser.id,
    });
    const rateCheck = await checkRateLimitBuckets(c.env.DB, rateKeys, LOGIN_SCOPE_POLICY);
    if (!rateCheck.allowed) {
      assertRateLimitAllowed(rateCheck);
    }

    const user = await c.env.DB.prepare(
      'SELECT password_hash, totp_secret_enc, totp_enabled, totp_last_step FROM users WHERE id = ? LIMIT 1',
    )
      .bind(adminUser.id)
      .first<Pick<AdminUserRow, 'password_hash' | 'totp_secret_enc' | 'totp_enabled' | 'totp_last_step'>>();

    if (!user) {
      throw new AppError(401, 'UNAUTHORIZED', 'Compte administrateur introuvable.');
    }

    const currentPasswordOk = await verifyPassword(input.currentPassword, user.password_hash);
    if (!currentPasswordOk) {
      await recordRateLimitHit(c.env.DB, rateKeys, LOGIN_SCOPE_POLICY);
      await recordSecurityEvent(c.env.DB, {
        userId: adminUser.id,
        eventType: 'admin_password_change_failed',
        ipAddress,
        deviceInfo: userAgent,
        details: { reason: 'invalid_current_password' },
      });
      throw new AppError(401, 'INVALID_CREDENTIALS', 'Mot de passe actuel incorrect.');
    }

    let matchedTotpStep: number | undefined;
    if (user.totp_enabled === 1) {
      if (!input.totpCode) {
        throw new AppError(
          400,
          'TOTP_REQUIRED',
          'Veuillez saisir le code 2FA à 6 chiffres pour confirmer le changement de mot de passe.',
        );
      }
      if (!user.totp_secret_enc) {
        throw new AppError(500, 'SERVER_MISCONFIGURED', 'Impossible de lire le secret 2FA.');
      }
      const secretBase32 = await decryptTotpSecret(
        user.totp_secret_enc,
        resolveTotpEncryptionKey(c.env),
      );
      if (!secretBase32) {
        throw new AppError(500, 'SERVER_MISCONFIGURED', 'Impossible de lire le secret 2FA.');
      }
      const verification = await verifyTotpCode({
        secretBase32,
        code: input.totpCode,
        lastUsedStep: user.totp_last_step,
      });
      if (!verification.valid || verification.matchedStep === undefined) {
        await recordRateLimitHit(c.env.DB, rateKeys, LOGIN_SCOPE_POLICY);
        await recordSecurityEvent(c.env.DB, {
          userId: adminUser.id,
          eventType: 'admin_password_change_failed',
          ipAddress,
          deviceInfo: userAgent,
          details: { reason: 'invalid_totp' },
        });
        throw new AppError(401, 'INVALID_TOTP', 'Code de double authentification invalide.');
      }
      matchedTotpStep = verification.matchedStep;
    }

    const newPasswordHash = await hashPassword(input.newPassword);
    const nowIso = new Date().toISOString();

    await c.env.DB.prepare(
      `UPDATE users
       SET password_hash = ?,
           totp_last_step = COALESCE(?, totp_last_step),
           failed_login_attempts = 0,
           locked_until = NULL,
           updated_at = datetime('now')
       WHERE id = ?`,
    )
      .bind(newPasswordHash, matchedTotpStep ?? null, adminUser.id)
      .run();

    const revokeOthers = await c.env.DB.prepare(
      'UPDATE admin_sessions SET revoked_at = ? WHERE user_id = ? AND id != ? AND revoked_at IS NULL',
    )
      .bind(nowIso, adminUser.id, adminUser.sessionId)
      .run();

    await c.env.DB.prepare(
      'UPDATE refresh_tokens SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL',
    )
      .bind(nowIso, adminUser.id)
      .run();

    await c.env.DB.prepare('UPDATE admin_sessions SET last_reauth_at = ? WHERE id = ?')
      .bind(nowIso, adminUser.sessionId)
      .run();

    await clearRateLimitBuckets(c.env.DB, rateKeys);

    const revokedOtherSessions = revokeOthers.meta?.changes ?? 0;

    await recordSecurityEvent(c.env.DB, {
      userId: adminUser.id,
      eventType: 'admin_password_changed',
      ipAddress,
      deviceInfo: userAgent,
      details: {
        sessionId: adminUser.sessionId,
        revokedOtherSessions,
      },
    });

    await recordAdminAuditLog(c.env.DB, {
      adminId: adminUser.id,
      action: 'admin.password_changed',
      targetType: 'admin_account',
      targetId: adminUser.id,
      details: { revokedOtherSessions },
    });

    return c.json({
      ok: true,
      revokedOtherSessions,
      lastReauthAt: nowIso,
    });
  });

  routes.post('/logout', requireAdminAuth, async (c) => {
    const adminUser = c.get('adminUser')!;
    const nowIso = new Date().toISOString();
    await c.env.DB.prepare('UPDATE admin_sessions SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL')
      .bind(nowIso, adminUser.sessionId)
      .run();

    await recordSecurityEvent(c.env.DB, {
      userId: adminUser.id,
      eventType: 'admin_logout',
      ipAddress: c.req.header('cf-connecting-ip') || c.req.header('x-forwarded-for') || null,
      deviceInfo: c.req.header('user-agent') || null,
      details: { sessionId: adminUser.sessionId },
    });

    const [clearSessionCookie, clearCsrfCookie] = clearAdminCookiesHeaders(c.env);
    c.header('Set-Cookie', clearSessionCookie, { append: true });
    c.header('Set-Cookie', clearCsrfCookie, { append: true });

    return c.json({ ok: true });
  });

  return routes;
}
