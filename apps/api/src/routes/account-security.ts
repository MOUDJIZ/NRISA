import { Hono } from 'hono';
import type { AppContext } from '../types/env';
import { AppError } from '../lib/errors';
import { hashPassword, verifyPassword } from '../lib/crypto';
import {
  checkOtpSendRateLimit,
  issueAndSendEmailOtp,
  issueAndSendOtp,
  OTP_EXPIRY_SECONDS,
  OTP_RESEND_COOLDOWN_SECONDS,
  verifyAndConsumeOtp,
} from '../lib/otp';
import {
  getPublicOtpPolicy,
  resolveActiveEmailOtpProvider,
  resolveActiveSmsProvider,
  type EmailOtpProvider,
} from '../lib/otp-providers';
import {
  assertRateLimitAllowed,
  buildAuthRateLimitKeys,
  checkRateLimitBuckets,
  clearRateLimitBuckets,
  LOGIN_SCOPE_POLICY,
  OTP_IP_POLICY,
  recordRateLimitHit,
} from '../lib/rate-limit';
import { dispatchSecurityAlert, recordSecurityEvent } from '../lib/security-alerts';
import type { SmsProvider } from '../lib/sms';
import {
  CloudflareTurnstileVerifier,
  verifyTurnstileProtection,
  type TurnstileVerifier,
} from '../lib/turnstile';
import {
  validateChangePasswordPayload,
  validateForgotPasswordPayload,
  validateResetPasswordPayload,
} from '../lib/validation';
import { requireAuth, resolveOtpPepper } from '../middleware/auth';

interface AccountUserRow {
  id: string;
  phone: string | null;
  email: string | null;
  password_hash: string;
  status: string;
  phone_verified_at: string | null;
  email_verified_at: string | null;
}

interface ActiveDeviceRow {
  family: string;
  deviceLabel: string | null;
  ipAddress: string | null;
  expiresAt: string;
  lastActiveAt: string;
  connectedAt: string;
}

interface NotificationRow {
  id: string;
  channel: string;
  title: string;
  body: string;
  read_at: string | null;
  created_at: string;
}

export interface AccountSecurityRoutesOptions {
  smsProvider?: SmsProvider;
  emailProvider?: EmailOtpProvider;
  turnstileVerifier?: TurnstileVerifier;
}

const UNIFORM_FORGOT_MESSAGE =
  'Si un compte vérifié correspond à cet identifiant, un code de réinitialisation a été envoyé.';

function resolveResetTarget(
  user: Pick<AccountUserRow, 'phone' | 'email' | 'phone_verified_at' | 'email_verified_at'>,
  inputKind: 'email' | 'phone',
  policy: { emailEnabled: boolean; smsEnabled: boolean },
): { channel: 'email' | 'sms'; target: string } | null {
  const verified = user.phone_verified_at !== null || user.email_verified_at !== null;
  if (!verified) return null;

  if (inputKind === 'email' && user.email) {
    if (user.phone_verified_at === null || (!policy.smsEnabled && policy.emailEnabled)) {
      return { channel: 'email', target: user.email.toLowerCase() };
    }
  }
  if (user.phone && user.phone_verified_at !== null) {
    return { channel: 'sms', target: user.phone };
  }
  if (user.email && user.email_verified_at !== null) {
    return { channel: 'email', target: user.email.toLowerCase() };
  }
  return null;
}

async function parseJsonBody(req: Request): Promise<unknown> {
  try {
    return await req.json();
  } catch {
    throw new AppError(400, 'INVALID_JSON', 'Corps JSON invalide.');
  }
}

export function createAccountSecurityRoutes(options: AccountSecurityRoutesOptions = {}) {
  const routes = new Hono<AppContext>();
  const turnstileVerifier = options.turnstileVerifier ?? new CloudflareTurnstileVerifier();

  routes.post('/password/forgot', async (c) => {
    const rawBody = await parseJsonBody(c.req.raw);
    const input = validateForgotPasswordPayload(rawBody);
    const ipAddress =
      c.req.header('cf-connecting-ip') || c.req.header('x-forwarded-for') || null;
    const deviceIdHeader = c.req.header('x-device-id') || null;

    const rateKeys = await buildAuthRateLimitKeys({
      scope: 'otp',
      ipAddress,
      deviceId: deviceIdHeader,
    });
    const rateCheck = await checkRateLimitBuckets(c.env.DB, rateKeys, OTP_IP_POLICY);
    if (!rateCheck.allowed) {
      await recordSecurityEvent(c.env.DB, {
        userId: null,
        eventType: 'rate_limit_triggered',
        ipAddress,
        deviceInfo: deviceIdHeader,
        details: { scope: 'password_forgot', retryAfterSeconds: rateCheck.retryAfterSeconds },
      });
      assertRateLimitAllowed(rateCheck);
    }

    const turnstileToken = input.turnstileToken ?? c.req.header('cf-turnstile-response');
    try {
      await verifyTurnstileProtection({
        env: c.env,
        token: turnstileToken,
        remoteIp: ipAddress,
        verifier: turnstileVerifier,
      });
    } catch (err) {
      await recordRateLimitHit(c.env.DB, rateKeys, OTP_IP_POLICY);
      await recordSecurityEvent(c.env.DB, {
        userId: null,
        eventType: 'turnstile_failed',
        ipAddress,
        deviceInfo: deviceIdHeader,
        details: {
          scope: 'password_forgot',
          code: err instanceof AppError ? err.code : 'TURNSTILE_ERROR',
        },
      });
      throw err;
    }

    await recordRateLimitHit(c.env.DB, rateKeys, OTP_IP_POLICY);

    const query =
      input.kind === 'email'
        ? 'SELECT id, phone, email, status, phone_verified_at, email_verified_at FROM users WHERE lower(email) = ? LIMIT 1'
        : 'SELECT id, phone, email, status, phone_verified_at, email_verified_at FROM users WHERE phone = ? LIMIT 1';

    const user = await c.env.DB.prepare(query)
      .bind(input.normalizedIdentifier)
      .first<Omit<AccountUserRow, 'password_hash'>>();

    const otpPolicy = await getPublicOtpPolicy(c.env);
    const resetTarget =
      user && user.status === 'active' ? resolveResetTarget(user, input.kind, otpPolicy) : null;

    if (user && resetTarget) {
      let cooldownActive = false;
      try {
        await checkOtpSendRateLimit(c.env.DB, resetTarget.target, 'reset_password');
      } catch (err) {
        if (err instanceof AppError && err.code === 'OTP_RESEND_LIMITED') {
          cooldownActive = true;
        } else {
          throw err;
        }
      }

      if (!cooldownActive) {
        if (resetTarget.channel === 'email') {
          const emailProvider = await resolveActiveEmailOtpProvider(
            c.env,
            c.get('requestId'),
            options.emailProvider,
          );
          await issueAndSendEmailOtp({
            env: c.env,
            emailProvider,
            otpPepper: resolveOtpPepper(c.env),
            target: resetTarget.target,
            purpose: 'reset_password',
          });
        } else {
          const smsProvider = await resolveActiveSmsProvider(
            c.env,
            c.get('requestId'),
            options.smsProvider,
          );
          await issueAndSendOtp({
            env: c.env,
            smsProvider,
            otpPepper: resolveOtpPepper(c.env),
            target: resetTarget.target,
            purpose: 'reset_password',
            smsTextBuilder: (code) =>
              `NRISA : votre code de réinitialisation de mot de passe est ${code}. Valable 5 minutes.`,
          });
        }

        await recordSecurityEvent(c.env.DB, {
          userId: user.id,
          eventType: 'password_reset_requested',
          ipAddress,
          deviceInfo: deviceIdHeader,
          details: { otpChannel: resetTarget.channel },
        });
      }
    }

    return c.json({
      message: UNIFORM_FORGOT_MESSAGE,
      otpExpiresInSeconds: OTP_EXPIRY_SECONDS,
      resendCooldownSeconds: OTP_RESEND_COOLDOWN_SECONDS,
    });
  });

  routes.post('/password/reset', async (c) => {
    const rawBody = await parseJsonBody(c.req.raw);
    const input = validateResetPasswordPayload(rawBody);
    const ipAddress =
      c.req.header('cf-connecting-ip') || c.req.header('x-forwarded-for') || null;
    const deviceIdHeader = c.req.header('x-device-id') || null;

    const rateKeys = await buildAuthRateLimitKeys({
      scope: 'otp',
      ipAddress,
      deviceId: deviceIdHeader,
    });
    const rateCheck = await checkRateLimitBuckets(c.env.DB, rateKeys, OTP_IP_POLICY);
    if (!rateCheck.allowed) {
      await recordSecurityEvent(c.env.DB, {
        userId: null,
        eventType: 'rate_limit_triggered',
        ipAddress,
        deviceInfo: deviceIdHeader,
        details: { scope: 'password_reset', retryAfterSeconds: rateCheck.retryAfterSeconds },
      });
      assertRateLimitAllowed(rateCheck);
    }

    const query =
      input.kind === 'email'
        ? 'SELECT id, phone, email, status, phone_verified_at, email_verified_at FROM users WHERE lower(email) = ? LIMIT 1'
        : 'SELECT id, phone, email, status, phone_verified_at, email_verified_at FROM users WHERE phone = ? LIMIT 1';

    const user = await c.env.DB.prepare(query)
      .bind(input.normalizedIdentifier)
      .first<Omit<AccountUserRow, 'password_hash'>>();

    const otpPolicy = await getPublicOtpPolicy(c.env);
    const resetTarget =
      user && user.status === 'active' ? resolveResetTarget(user, input.kind, otpPolicy) : null;

    if (!user || !resetTarget) {
      await recordRateLimitHit(c.env.DB, rateKeys, OTP_IP_POLICY);
      throw new AppError(400, 'INVALID_OTP', 'Code de réinitialisation invalide ou expiré.');
    }

    await verifyAndConsumeOtp({
      db: c.env.DB,
      otpPepper: resolveOtpPepper(c.env),
      target: resetTarget.target,
      purpose: 'reset_password',
      submittedCode: input.code,
      userId: user.id,
      ipAddress,
      deviceInfo: deviceIdHeader,
      failedEventType: 'password_reset_otp_failed',
      uniformErrorMessage: 'Code de réinitialisation invalide ou expiré.',
      onAttemptFailure: () => recordRateLimitHit(c.env.DB, rateKeys, OTP_IP_POLICY).then(() => undefined),
    });

    const newHash = await hashPassword(input.newPassword);
    const nowIso = new Date().toISOString();

    await c.env.DB.prepare(
      `UPDATE users
       SET password_hash = ?, failed_login_attempts = 0, locked_until = NULL, updated_at = datetime('now')
       WHERE id = ?`,
    )
      .bind(newHash, user.id)
      .run();

    await c.env.DB.prepare(
      'UPDATE refresh_tokens SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL',
    )
      .bind(nowIso, user.id)
      .run();

    await clearRateLimitBuckets(c.env.DB, rateKeys);

    const smsProvider = await resolveActiveSmsProvider(
      c.env,
      c.get('requestId'),
      options.smsProvider,
    );
    await dispatchSecurityAlert(c.env, smsProvider, {
      userId: user.id,
      phone: user.phone,
      title: 'Mot de passe réinitialisé',
      body: 'Votre mot de passe NRISA vient d’être réinitialisé. Toutes vos sessions ont été déconnectées.',
      logEventType: 'password_reset_success',
      ipAddress,
      deviceInfo: deviceIdHeader,
    });

    return c.json({
      ok: true,
      message: 'Votre mot de passe a été réinitialisé. Veuillez vous reconnecter.',
    });
  });

  routes.post('/password/change', requireAuth, async (c) => {
    const authUser = c.get('authUser')!;
    const rawBody = await parseJsonBody(c.req.raw);
    const input = validateChangePasswordPayload(rawBody);
    const ipAddress =
      c.req.header('cf-connecting-ip') || c.req.header('x-forwarded-for') || null;
    const deviceIdHeader = c.req.header('x-device-id') || null;

    const rateKeys = await buildAuthRateLimitKeys({
      scope: 'password_change',
      ipAddress,
      deviceId: deviceIdHeader,
      userId: authUser.id,
    });
    const rateCheck = await checkRateLimitBuckets(c.env.DB, rateKeys, LOGIN_SCOPE_POLICY);
    if (!rateCheck.allowed) {
      await recordSecurityEvent(c.env.DB, {
        userId: authUser.id,
        eventType: 'rate_limit_triggered',
        ipAddress,
        deviceInfo: deviceIdHeader,
        details: { scope: 'password_change', retryAfterSeconds: rateCheck.retryAfterSeconds },
      });
      assertRateLimitAllowed(rateCheck);
    }

    const user = await c.env.DB.prepare(
      'SELECT id, phone, password_hash, status FROM users WHERE id = ? LIMIT 1',
    )
      .bind(authUser.id)
      .first<Pick<AccountUserRow, 'id' | 'phone' | 'password_hash' | 'status'>>();

    if (!user || user.status !== 'active') {
      throw new AppError(401, 'UNAUTHORIZED', 'Compte introuvable ou inactif.');
    }

    const passwordOk = await verifyPassword(input.currentPassword, user.password_hash);
    if (!passwordOk) {
      await recordRateLimitHit(c.env.DB, rateKeys, LOGIN_SCOPE_POLICY);
      await recordSecurityEvent(c.env.DB, {
        userId: user.id,
        eventType: 'password_change_failed',
        ipAddress,
        deviceInfo: deviceIdHeader,
      });
      throw new AppError(401, 'INVALID_CREDENTIALS', 'Mot de passe actuel incorrect.');
    }

    await clearRateLimitBuckets(c.env.DB, rateKeys);

    const newHash = await hashPassword(input.newPassword);
    await c.env.DB.prepare(
      "UPDATE users SET password_hash = ?, updated_at = datetime('now') WHERE id = ?",
    )
      .bind(newHash, user.id)
      .run();

    const nowIso = new Date().toISOString();
    let revokedOtherSessions = 0;
    if (authUser.tokenFamily) {
      const res = await c.env.DB.prepare(
        'UPDATE refresh_tokens SET revoked_at = ? WHERE user_id = ? AND token_family != ? AND revoked_at IS NULL',
      )
        .bind(nowIso, user.id, authUser.tokenFamily)
        .run();
      revokedOtherSessions = res.meta?.changes ?? 0;
    } else {
      const res = await c.env.DB.prepare(
        'UPDATE refresh_tokens SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL',
      )
        .bind(nowIso, user.id)
        .run();
      revokedOtherSessions = res.meta?.changes ?? 0;
    }

    const smsProvider = await resolveActiveSmsProvider(
      c.env,
      c.get('requestId'),
      options.smsProvider,
    );
    await dispatchSecurityAlert(c.env, smsProvider, {
      userId: user.id,
      phone: user.phone,
      title: 'Mot de passe modifié',
      body: 'Votre mot de passe NRISA a été modifié. Si vous n’êtes pas à l’origine de cette action, contactez le support immédiatement.',
      logEventType: 'password_changed',
      ipAddress,
      deviceInfo: deviceIdHeader,
      details: { revokedOtherSessions },
    });

    return c.json({
      ok: true,
      message: 'Mot de passe modifié avec succès.',
      revokedOtherSessions,
    });
  });

  routes.get('/devices', requireAuth, async (c) => {
    const authUser = c.get('authUser')!;
    const nowIso = new Date().toISOString();

    const rows = await c.env.DB.prepare(
      `SELECT
         active.token_family AS family,
         active.device_label AS deviceLabel,
         active.ip_address AS ipAddress,
         active.expires_at AS expiresAt,
         active.created_at AS lastActiveAt,
         (
           SELECT MIN(all_t.created_at)
           FROM refresh_tokens all_t
           WHERE all_t.token_family = active.token_family
         ) AS connectedAt
       FROM refresh_tokens active
       WHERE active.user_id = ?
         AND active.used_at IS NULL
         AND active.revoked_at IS NULL
         AND active.expires_at > ?
       ORDER BY active.created_at DESC`,
    )
      .bind(authUser.id, nowIso)
      .all<ActiveDeviceRow>();

    return c.json({
      devices: rows.results.map((row) => ({
        family: row.family,
        deviceLabel: row.deviceLabel ?? 'Appareil inconnu',
        ipAddress: row.ipAddress,
        connectedAt: row.connectedAt,
        lastActiveAt: row.lastActiveAt,
        expiresAt: row.expiresAt,
        isCurrent: Boolean(authUser.tokenFamily && row.family === authUser.tokenFamily),
      })),
    });
  });

  routes.post('/devices/logout-others', requireAuth, async (c) => {
    const authUser = c.get('authUser')!;
    const ipAddress =
      c.req.header('cf-connecting-ip') || c.req.header('x-forwarded-for') || null;
    const nowIso = new Date().toISOString();

    const res = authUser.tokenFamily
      ? await c.env.DB.prepare(
          'UPDATE refresh_tokens SET revoked_at = ? WHERE user_id = ? AND token_family != ? AND revoked_at IS NULL',
        )
          .bind(nowIso, authUser.id, authUser.tokenFamily)
          .run()
      : await c.env.DB.prepare(
          'UPDATE refresh_tokens SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL',
        )
          .bind(nowIso, authUser.id)
          .run();

    const revokedCount = res.meta?.changes ?? 0;

    await recordSecurityEvent(c.env.DB, {
      userId: authUser.id,
      eventType: 'devices_remote_logout_others',
      ipAddress,
      deviceInfo: c.req.header('x-device-id') || null,
      details: { revokedCount },
    });

    return c.json({ ok: true, revokedCount });
  });

  routes.delete('/devices/:family', requireAuth, async (c) => {
    const authUser = c.get('authUser')!;
    const family = c.req.param('family')?.trim() ?? '';
    if (!family || family.length > 100) {
      throw new AppError(400, 'VALIDATION_ERROR', 'Identifiant d’appareil invalide.');
    }

    const nowIso = new Date().toISOString();
    const res = await c.env.DB.prepare(
      'UPDATE refresh_tokens SET revoked_at = ? WHERE user_id = ? AND token_family = ? AND revoked_at IS NULL',
    )
      .bind(nowIso, authUser.id, family)
      .run();

    if ((res.meta?.changes ?? 0) === 0) {
      throw new AppError(404, 'DEVICE_NOT_FOUND', 'Appareil ou session introuvable.');
    }

    const ipAddress =
      c.req.header('cf-connecting-ip') || c.req.header('x-forwarded-for') || null;

    await recordSecurityEvent(c.env.DB, {
      userId: authUser.id,
      eventType: 'device_remote_logout',
      ipAddress,
      deviceInfo: c.req.header('x-device-id') || null,
      details: { tokenFamily: family },
    });

    return c.json({ ok: true, revokedFamily: family });
  });

  routes.get('/alerts', requireAuth, async (c) => {
    const authUser = c.get('authUser')!;
    const rows = await c.env.DB.prepare(
      `SELECT id, channel, title, body, read_at, created_at
       FROM notifications
       WHERE user_id = ?
       ORDER BY created_at DESC
       LIMIT 30`,
    )
      .bind(authUser.id)
      .all<NotificationRow>();

    return c.json({
      alerts: rows.results.map((r) => ({
        id: r.id,
        channel: r.channel,
        title: r.title,
        body: r.body,
        readAt: r.read_at,
        createdAt: r.created_at,
      })),
    });
  });

  return routes;
}
