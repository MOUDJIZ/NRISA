import { Hono } from 'hono';
import type { AppContext, EnvBindings } from '../types/env';
import { AppError } from '../lib/errors';
import {
  DUMMY_PASSWORD_HASH,
  generateOpaqueToken,
  hashPassword,
  sha256Hex,
  signAccessToken,
  verifyPassword,
} from '../lib/crypto';
import {
  DefaultAppIntegrityVerifier,
  validateDeviceIntegrityPayload,
  type AppIntegrityVerifier,
} from '../lib/app-integrity';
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
  type OtpChannel,
} from '../lib/otp-providers';
import {
  assertRateLimitAllowed,
  buildAuthRateLimitKeys,
  checkRateLimitBuckets,
  clearRateLimitBuckets,
  computeAccountLockUntil,
  LOGIN_SCOPE_POLICY,
  OTP_IP_POLICY,
  recordRateLimitHit,
} from '../lib/rate-limit';
import {
  dispatchSecurityAlert,
  isNewDeviceForUser,
  recordSecurityEvent,
} from '../lib/security-alerts';
import type { SmsProvider } from '../lib/sms';
import { createAccountSecurityRoutes } from './account-security';
import {
  CloudflareTurnstileVerifier,
  verifyTurnstileProtection,
  type TurnstileVerifier,
} from '../lib/turnstile';
import {
  validateLoginPayload,
  validateLogoutPayload,
  validateRefreshPayload,
  validateRegisterPayload,
  validateResendOtpPayload,
  validateVerifyPhonePayload,
} from '../lib/validation';
import { requireAuth, resolveJwtSecret, resolveOtpPepper } from '../middleware/auth';
import { parseUserRoles } from '../lib/rbac';
import { getSetting } from '../lib/settings';

interface UserRow {
  id: string;
  phone: string | null;
  email: string | null;
  password_hash: string;
  full_name: string;
  roles_json: string;
  country_code: string;
  preferred_locale: string;
  status: string;
  phone_verified_at: string | null;
  email_verified_at: string | null;
  failed_login_attempts: number;
  locked_until: string | null;
}

interface RefreshTokenRow {
  id: string;
  user_id: string;
  token_family: string;
  device_label: string | null;
  device_id_hash: string | null;
  expires_at: string;
  used_at: string | null;
  revoked_at: string | null;
}

const UNIFORM_LOGIN_ERROR = 'Identifiant ou mot de passe incorrect.';
const ACCESS_TOKEN_TTL_SECONDS = 15 * 60;
const REFRESH_TOKEN_TTL_DAYS = 30;

export interface AuthRoutesOptions {
  smsProvider?: SmsProvider;
  emailProvider?: EmailOtpProvider;
  turnstileVerifier?: TurnstileVerifier;
  appIntegrityVerifier?: AppIntegrityVerifier;
}

const parseRoles = parseUserRoles;

function isAccountVerified(user: {
  phone_verified_at: string | null;
  email_verified_at: string | null;
}): boolean {
  return user.phone_verified_at !== null || user.email_verified_at !== null;
}

async function parseJsonBody(req: Request): Promise<unknown> {
  try {
    return await req.json();
  } catch {
    throw new AppError(400, 'INVALID_JSON', 'Corps JSON invalide.');
  }
}

async function issueSessionTokens(
  env: EnvBindings,
  user: Pick<
    UserRow,
    'id' | 'phone' | 'email' | 'full_name' | 'roles_json' | 'country_code' | 'preferred_locale'
  >,
  deviceLabel: string,
  ipAddress: string | null,
  tokenFamily: string = crypto.randomUUID(),
  deviceIdHash: string | null = null,
) {
  const roles = parseRoles(user.roles_json);
  const jwtSecret = resolveJwtSecret(env);
  const access = await signAccessToken(
    user.id,
    roles,
    jwtSecret,
    ACCESS_TOKEN_TTL_SECONDS,
    tokenFamily,
  );

  const refreshToken = generateOpaqueToken();
  const refreshTokenHash = await sha256Hex(refreshToken);
  const refreshExpiresAt = new Date(
    Date.now() + REFRESH_TOKEN_TTL_DAYS * 24 * 60 * 60 * 1000,
  ).toISOString();

  await env.DB.prepare(
    `INSERT INTO refresh_tokens (id, user_id, token_family, token_hash, device_label, device_id_hash, ip_address, expires_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  )
    .bind(
      crypto.randomUUID(),
      user.id,
      tokenFamily,
      refreshTokenHash,
      deviceLabel,
      deviceIdHash,
      ipAddress,
      refreshExpiresAt,
    )
    .run();

  return {
    accessToken: access.token,
    accessTokenExpiresAt: access.expiresAt,
    expiresIn: access.expiresIn,
    refreshToken,
    refreshTokenExpiresAt: refreshExpiresAt,
    user: {
      id: user.id,
      phone: user.phone,
      email: user.email,
      fullName: user.full_name,
      roles,
      countryCode: user.country_code,
      preferredLocale: user.preferred_locale,
    },
  };
}

export function createAuthRoutes(options: AuthRoutesOptions = {}) {
  const auth = new Hono<AppContext>();
  const turnstileVerifier = options.turnstileVerifier ?? new CloudflareTurnstileVerifier();
  const appIntegrityVerifier = options.appIntegrityVerifier ?? new DefaultAppIntegrityVerifier();

  auth.post('/register', async (c) => {
    const rawBody = await parseJsonBody(c.req.raw);
    const input = validateRegisterPayload(rawBody);
    const ipAddress =
      c.req.header('cf-connecting-ip') || c.req.header('x-forwarded-for') || null;
    const deviceIdHeader = c.req.header('x-device-id') || null;

    const rateKeys = await buildAuthRateLimitKeys({
      scope: 'register',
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
        details: { scope: 'register', retryAfterSeconds: rateCheck.retryAfterSeconds },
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
          scope: 'register',
          code: err instanceof AppError ? err.code : 'TURNSTILE_ERROR',
        },
      });
      throw err;
    }

    await recordRateLimitHit(c.env.DB, rateKeys, OTP_IP_POLICY);

    const otpPolicy = await getPublicOtpPolicy(c.env);
    let effectiveChannel: OtpChannel;
    if (input.otpChannel) {
      effectiveChannel = input.otpChannel;
    } else if (input.phone && !input.email) {
      effectiveChannel = 'sms';
    } else if (input.email && !input.phone) {
      effectiveChannel = 'email';
    } else {
      effectiveChannel = otpPolicy.defaultChannel;
    }

    if (
      effectiveChannel === 'email' &&
      (otpPolicy.registrationChannelMode === 'sms' || !otpPolicy.emailEnabled)
    ) {
      throw new AppError(
        403,
        'OTP_CHANNEL_DISABLED',
        'La vérification par e-mail est actuellement désactivée. Utilisez le canal SMS.',
      );
    }
    if (
      effectiveChannel === 'sms' &&
      (otpPolicy.registrationChannelMode === 'email' || !otpPolicy.smsEnabled)
    ) {
      throw new AppError(
        403,
        'OTP_CHANNEL_DISABLED',
        'La vérification par SMS est actuellement désactivée. Utilisez le canal e-mail.',
      );
    }
    if (effectiveChannel === 'email' && !input.email) {
      throw new AppError(
        400,
        'VALIDATION_ERROR',
        'Veuillez saisir une adresse e-mail valide pour recevoir le code de vérification.',
      );
    }
    if (effectiveChannel === 'sms' && !input.phone) {
      throw new AppError(
        400,
        'VALIDATION_ERROR',
        'Veuillez saisir un numéro de téléphone valide pour recevoir le code SMS.',
      );
    }

    const existingPhoneUser = input.phone
      ? await c.env.DB.prepare(
          'SELECT id, phone_verified_at, email_verified_at FROM users WHERE phone = ? LIMIT 1',
        )
          .bind(input.phone)
          .first<{ id: string; phone_verified_at: string | null; email_verified_at: string | null }>()
      : null;

    if (existingPhoneUser && isAccountVerified(existingPhoneUser)) {
      throw new AppError(
        409,
        'ACCOUNT_ALREADY_EXISTS',
        'Un compte existe déjà avec ce numéro de téléphone.',
      );
    }

    const existingEmailUser = input.email
      ? await c.env.DB.prepare(
          'SELECT id, phone_verified_at, email_verified_at FROM users WHERE lower(email) = ? LIMIT 1',
        )
          .bind(input.email)
          .first<{ id: string; phone_verified_at: string | null; email_verified_at: string | null }>()
      : null;

    if (
      existingEmailUser &&
      (isAccountVerified(existingEmailUser) ||
        (existingPhoneUser && existingEmailUser.id !== existingPhoneUser.id))
    ) {
      throw new AppError(
        409,
        'ACCOUNT_ALREADY_EXISTS',
        'Un compte existe déjà avec cette adresse e-mail.',
      );
    }

    const otpTarget = effectiveChannel === 'email' ? input.email! : input.phone!;
    await checkOtpSendRateLimit(c.env.DB, otpTarget, 'register');

    const passwordHash = await hashPassword(input.password);
    const contentSettings = await getSetting(c.env, 'content.notifications');
    const countriesSettings = await getSetting(c.env, 'countries.enabled');
    const activeCountry = countriesSettings.find((country) => country.active);
    const termsVersion = contentSettings.termsVersion;
    const termsAcceptedAt = new Date().toISOString();
    const countryCode = activeCountry?.code || c.env.DEFAULT_COUNTRY || 'BF';
    const locale = contentSettings.defaultLocale || c.env.DEFAULT_LOCALE || 'fr';

    const existingUnverified = existingPhoneUser ?? existingEmailUser;
    let userId: string;
    if (existingUnverified) {
      userId = existingUnverified.id;
      await c.env.DB.prepare(
        `UPDATE users
         SET phone = ?, email = ?, password_hash = ?, full_name = ?, terms_accepted_at = ?, terms_version = ?, updated_at = datetime('now')
         WHERE id = ?`,
      )
        .bind(
          input.phone,
          input.email,
          passwordHash,
          input.fullName,
          termsAcceptedAt,
          termsVersion,
          userId,
        )
        .run();
    } else {
      userId = crypto.randomUUID();
      await c.env.DB.prepare(
        `INSERT INTO users (id, phone, email, password_hash, full_name, roles_json, country_code, preferred_locale, status, phone_verified_at, email_verified_at, terms_accepted_at, terms_version)
         VALUES (?, ?, ?, ?, ?, '["client"]', ?, ?, 'active', NULL, NULL, ?, ?)`,
      )
        .bind(
          userId,
          input.phone,
          input.email,
          passwordHash,
          input.fullName,
          countryCode,
          locale,
          termsAcceptedAt,
          termsVersion,
        )
        .run();
    }

    if (effectiveChannel === 'email') {
      const emailProvider = await resolveActiveEmailOtpProvider(
        c.env,
        c.get('requestId'),
        options.emailProvider,
      );
      await issueAndSendEmailOtp({
        env: c.env,
        emailProvider,
        otpPepper: resolveOtpPepper(c.env),
        target: otpTarget,
        purpose: 'register',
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
        target: otpTarget,
        purpose: 'register',
        smsTextBuilder: (code) => `NRISA : votre code de vérification est ${code}. Valable 5 minutes.`,
      });
    }

    await recordSecurityEvent(c.env.DB, {
      userId,
      eventType: 'register_initiated',
      ipAddress,
      deviceInfo: null,
      details: { termsVersion, termsAcceptedAt, otpChannel: effectiveChannel },
    });

    return c.json(
      {
        message:
          effectiveChannel === 'email'
            ? 'Code de vérification envoyé par e-mail.'
            : 'Code de vérification envoyé par SMS.',
        phone: input.phone,
        email: input.email,
        otpChannel: effectiveChannel,
        otpTarget,
        otpExpiresInSeconds: OTP_EXPIRY_SECONDS,
        resendCooldownSeconds: OTP_RESEND_COOLDOWN_SECONDS,
        termsVersion,
      },
      201,
    );
  });

  const handleVerifyRegistrationOtp = async (c: import('hono').Context<AppContext>) => {
    const rawBody = await parseJsonBody(c.req.raw);
    const input = validateVerifyPhonePayload(rawBody);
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
        deviceInfo: deviceIdHeader ?? input.deviceLabel,
        details: { scope: 'verify_phone', retryAfterSeconds: rateCheck.retryAfterSeconds },
      });
      assertRateLimitAllowed(rateCheck);
    }

    const userQuery =
      input.kind === 'email'
        ? 'SELECT id, phone, email, full_name, roles_json, country_code, preferred_locale, status, phone_verified_at, email_verified_at FROM users WHERE lower(email) = ? LIMIT 1'
        : 'SELECT id, phone, email, full_name, roles_json, country_code, preferred_locale, status, phone_verified_at, email_verified_at FROM users WHERE phone = ? LIMIT 1';

    const user = await c.env.DB.prepare(userQuery)
      .bind(input.target)
      .first<Omit<UserRow, 'password_hash' | 'failed_login_attempts' | 'locked_until'>>();

    if (!user || user.status !== 'active' || isAccountVerified(user)) {
      await recordRateLimitHit(c.env.DB, rateKeys, OTP_IP_POLICY);
      throw new AppError(400, 'INVALID_OTP', 'Code de vérification invalide ou expiré.');
    }

    await verifyAndConsumeOtp({
      db: c.env.DB,
      otpPepper: resolveOtpPepper(c.env),
      target: input.target,
      purpose: 'register',
      submittedCode: input.code,
      userId: user.id,
      ipAddress,
      deviceInfo: input.deviceLabel,
      failedEventType: 'register_otp_failed',
      onAttemptFailure: () => recordRateLimitHit(c.env.DB, rateKeys, OTP_IP_POLICY).then(() => undefined),
    });

    const nowIso = new Date().toISOString();

    if (input.kind === 'email') {
      await c.env.DB.prepare(
        "UPDATE users SET email_verified_at = ?, updated_at = datetime('now') WHERE id = ?",
      )
        .bind(nowIso, user.id)
        .run();
    } else {
      await c.env.DB.prepare(
        "UPDATE users SET phone_verified_at = ?, updated_at = datetime('now') WHERE id = ?",
      )
        .bind(nowIso, user.id)
        .run();
    }

    // Créer automatiquement le portefeuille associé dans la devise par défaut
    const defaultCurrency = c.env.DEFAULT_CURRENCY || 'XOF';
    await c.env.DB.prepare(
      'INSERT OR IGNORE INTO wallets (id, user_id, currency) VALUES (?, ?, ?)',
    )
      .bind(crypto.randomUUID(), user.id, defaultCurrency)
      .run();

    const deviceIdHash = deviceIdHeader ? await sha256Hex(deviceIdHeader.trim()) : null;
    const session = await issueSessionTokens(
      c.env,
      user,
      input.deviceLabel,
      ipAddress,
      crypto.randomUUID(),
      deviceIdHash,
    );
    await clearRateLimitBuckets(c.env.DB, rateKeys);

    await recordSecurityEvent(c.env.DB, {
      userId: user.id,
      eventType: input.kind === 'email' ? 'register_email_verified' : 'register_phone_verified',
      ipAddress,
      deviceInfo: input.deviceLabel,
    });

    return c.json(session);
  };

  auth.post('/verify-phone', handleVerifyRegistrationOtp);
  auth.post('/verify-otp', handleVerifyRegistrationOtp);

  auth.post('/resend-otp', async (c) => {
    const rawBody = await parseJsonBody(c.req.raw);
    const input = validateResendOtpPayload(rawBody);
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
        details: { scope: 'resend_otp', retryAfterSeconds: rateCheck.retryAfterSeconds },
      });
      assertRateLimitAllowed(rateCheck);
    }
    await recordRateLimitHit(c.env.DB, rateKeys, OTP_IP_POLICY);

    const userQuery =
      input.kind === 'email'
        ? 'SELECT id, phone, email, status, phone_verified_at, email_verified_at FROM users WHERE lower(email) = ? LIMIT 1'
        : 'SELECT id, phone, email, status, phone_verified_at, email_verified_at FROM users WHERE phone = ? LIMIT 1';

    const user = await c.env.DB.prepare(userQuery)
      .bind(input.target)
      .first<{
        id: string;
        phone: string | null;
        email: string | null;
        status: string;
        phone_verified_at: string | null;
        email_verified_at: string | null;
      }>();

    if (!user || user.status !== 'active' || isAccountVerified(user)) {
      throw new AppError(400, 'OTP_RESEND_UNAVAILABLE', 'Renvoi impossible pour cet identifiant.');
    }

    await checkOtpSendRateLimit(c.env.DB, input.target, 'register');

    const channel: OtpChannel = input.kind === 'email' ? 'email' : 'sms';
    if (channel === 'email') {
      const emailProvider = await resolveActiveEmailOtpProvider(
        c.env,
        c.get('requestId'),
        options.emailProvider,
      );
      await issueAndSendEmailOtp({
        env: c.env,
        emailProvider,
        otpPepper: resolveOtpPepper(c.env),
        target: input.target,
        purpose: 'register',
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
        target: input.target,
        purpose: 'register',
        smsTextBuilder: (code) => `NRISA : votre code de vérification est ${code}. Valable 5 minutes.`,
      });
    }

    await recordSecurityEvent(c.env.DB, {
      userId: user.id,
      eventType: 'register_otp_resent',
      ipAddress,
      deviceInfo: null,
      details: { otpChannel: channel },
    });

    return c.json({
      message:
        channel === 'email'
          ? 'Nouveau code de vérification envoyé par e-mail.'
          : 'Nouveau code de vérification envoyé par SMS.',
      phone: user.phone,
      email: user.email,
      otpChannel: channel,
      otpTarget: input.target,
      otpExpiresInSeconds: OTP_EXPIRY_SECONDS,
      resendCooldownSeconds: OTP_RESEND_COOLDOWN_SECONDS,
    });
  });

  auth.post('/login', async (c) => {
    const rawBody = await parseJsonBody(c.req.raw);
    const input = validateLoginPayload(rawBody);
    const ipAddress =
      c.req.header('cf-connecting-ip') || c.req.header('x-forwarded-for') || null;
    const deviceIdHeader = c.req.header('x-device-id') || null;
    const deviceKeySource =
      deviceIdHeader ||
      (input.deviceLabel !== 'Appareil inconnu' ? input.deviceLabel : null);

    const rateKeys = await buildAuthRateLimitKeys({
      scope: 'login',
      ipAddress,
      deviceId: deviceKeySource,
    });
    const rateCheck = await checkRateLimitBuckets(c.env.DB, rateKeys, LOGIN_SCOPE_POLICY);
    if (!rateCheck.allowed) {
      await recordSecurityEvent(c.env.DB, {
        userId: null,
        eventType: 'rate_limit_triggered',
        ipAddress,
        deviceInfo: input.deviceLabel,
        details: { scope: 'login', retryAfterSeconds: rateCheck.retryAfterSeconds },
      });
      assertRateLimitAllowed(rateCheck);
    }

    const query =
      input.kind === 'email'
        ? 'SELECT id, phone, email, password_hash, full_name, roles_json, country_code, preferred_locale, status, phone_verified_at, email_verified_at, failed_login_attempts, locked_until FROM users WHERE lower(email) = ? LIMIT 1'
        : 'SELECT id, phone, email, password_hash, full_name, roles_json, country_code, preferred_locale, status, phone_verified_at, email_verified_at, failed_login_attempts, locked_until FROM users WHERE phone = ? LIMIT 1';

    const user = await c.env.DB.prepare(query).bind(input.normalizedIdentifier).first<UserRow>();

    if (!user) {
      await verifyPassword(input.password, DUMMY_PASSWORD_HASH);
      await recordRateLimitHit(c.env.DB, rateKeys, LOGIN_SCOPE_POLICY);
      await recordSecurityEvent(c.env.DB, {
        userId: null,
        eventType: 'login_failed_unknown_identifier',
        ipAddress,
        deviceInfo: input.deviceLabel,
        details: { kind: input.kind },
      });
      throw new AppError(401, 'INVALID_CREDENTIALS', UNIFORM_LOGIN_ERROR);
    }

    if (user.locked_until && Date.parse(user.locked_until) > Date.now()) {
      await verifyPassword(input.password, DUMMY_PASSWORD_HASH);
      await recordRateLimitHit(c.env.DB, rateKeys, LOGIN_SCOPE_POLICY);
      await recordSecurityEvent(c.env.DB, {
        userId: user.id,
        eventType: 'login_blocked_locked',
        ipAddress,
        deviceInfo: input.deviceLabel,
      });
      throw new AppError(401, 'INVALID_CREDENTIALS', UNIFORM_LOGIN_ERROR);
    }

    const passwordOk = await verifyPassword(input.password, user.password_hash);
    if (!passwordOk || user.status !== 'active' || !isAccountVerified(user)) {
      await recordRateLimitHit(c.env.DB, rateKeys, LOGIN_SCOPE_POLICY);

      if (!passwordOk) {
        const nextFailedAttempts = (user.failed_login_attempts ?? 0) + 1;
        const nextLockedUntil = computeAccountLockUntil(nextFailedAttempts);

        await c.env.DB.prepare(
          "UPDATE users SET failed_login_attempts = ?, locked_until = ?, updated_at = datetime('now') WHERE id = ?",
        )
          .bind(nextFailedAttempts, nextLockedUntil, user.id)
          .run();

        await recordSecurityEvent(c.env.DB, {
          userId: user.id,
          eventType: nextLockedUntil ? 'account_locked_progressive' : 'login_failed_bad_password',
          ipAddress,
          deviceInfo: input.deviceLabel,
          details: {
            failedAttempts: nextFailedAttempts,
            ...(nextLockedUntil ? { lockedUntil: nextLockedUntil } : {}),
          },
        });
      } else {
        const eventType = !isAccountVerified(user)
          ? 'login_failed_unverified_phone'
          : 'login_failed_inactive_account';
        await recordSecurityEvent(c.env.DB, {
          userId: user.id,
          eventType,
          ipAddress,
          deviceInfo: input.deviceLabel,
          details: { status: user.status },
        });
      }
      throw new AppError(401, 'INVALID_CREDENTIALS', UNIFORM_LOGIN_ERROR);
    }

    const deviceIdHash = deviceIdHeader ? await sha256Hex(deviceIdHeader.trim()) : null;
    const newDeviceDetected = await isNewDeviceForUser(
      c.env.DB,
      user.id,
      input.deviceLabel,
      deviceIdHash,
    );
    const session = await issueSessionTokens(
      c.env,
      user,
      input.deviceLabel,
      ipAddress,
      crypto.randomUUID(),
      deviceIdHash,
    );

    if (user.failed_login_attempts > 0 || user.locked_until !== null) {
      await c.env.DB.prepare(
        "UPDATE users SET failed_login_attempts = 0, locked_until = NULL, updated_at = datetime('now') WHERE id = ?",
      )
        .bind(user.id)
        .run();
    }
    await clearRateLimitBuckets(c.env.DB, rateKeys);

    await recordSecurityEvent(c.env.DB, {
      userId: user.id,
      eventType: 'login_success',
      ipAddress,
      deviceInfo: input.deviceLabel,
    });

    if (newDeviceDetected) {
      const smsProvider = await resolveActiveSmsProvider(
        c.env,
        c.get('requestId'),
        options.smsProvider,
      );
      await dispatchSecurityAlert(c.env, smsProvider, {
        userId: user.id,
        phone: user.phone,
        title: 'Nouvelle connexion détectée',
        body: `Une connexion à votre compte NRISA a eu lieu depuis un nouvel appareil (${input.deviceLabel}).`,
        logEventType: 'new_device_login_alert',
        ipAddress,
        deviceInfo: input.deviceLabel,
      });
    }

    return c.json(session);
  });

  auth.post('/device-integrity', async (c) => {
    const rawBody = await parseJsonBody(c.req.raw);
    const input = validateDeviceIntegrityPayload(rawBody);
    const ipAddress =
      c.req.header('cf-connecting-ip') || c.req.header('x-forwarded-for') || null;

    const outcome = await appIntegrityVerifier.verify(input, c.env);
    const eventType = input.compromisedDetected
      ? 'device_integrity_compromised'
      : outcome.verified
        ? 'device_integrity_verified'
        : 'device_integrity_unverified';

    await recordSecurityEvent(c.env.DB, {
      userId: null,
      eventType,
      ipAddress,
      deviceInfo: `${input.platform}:${input.deviceId}`,
      details: {
        provider: input.provider,
        verified: outcome.verified,
        reason: outcome.reason ?? null,
        compromisedDetected: input.compromisedDetected,
        compromiseReasons: input.compromiseReasons,
      },
    });

    if (
      (c.env.ENVIRONMENT === 'production' || c.env.ENVIRONMENT === 'staging') &&
      c.env.APP_INTEGRITY_ENFORCED === 'true' &&
      !outcome.verified
    ) {
      throw new AppError(
        403,
        'APP_INTEGRITY_FAILED',
        "L'intégrité de l'application n'a pas pu être vérifiée.",
      );
    }

    return c.json({
      verified: outcome.verified,
      provider: input.provider,
      compromised: input.compromisedDetected,
      warningMessage: input.compromisedDetected
        ? 'Appareil potentiellement modifié détecté. La sécurité de vos jetons et paiements peut être réduite.'
        : null,
    });
  });

  auth.post('/refresh', async (c) => {
    const rawBody = await parseJsonBody(c.req.raw);
    const input = validateRefreshPayload(rawBody);
    const ipAddress =
      c.req.header('cf-connecting-ip') || c.req.header('x-forwarded-for') || null;
    const deviceIdHeader = c.req.header('x-device-id') || null;

    const tokenHash = await sha256Hex(input.refreshToken);
    const tokenRow = await c.env.DB.prepare(
      `SELECT id, user_id, token_family, device_label, device_id_hash, expires_at, used_at, revoked_at
       FROM refresh_tokens
       WHERE token_hash = ?
       LIMIT 1`,
    )
      .bind(tokenHash)
      .first<RefreshTokenRow>();

    if (!tokenRow) {
      throw new AppError(
        401,
        'INVALID_REFRESH_TOKEN',
        'Session expirée. Veuillez vous reconnecter.',
      );
    }

    const nowIso = new Date().toISOString();

    // Détection de réutilisation d'un ancien jeton (ou jeton déjà révoqué) -> coupe toute la session
    if (tokenRow.used_at !== null || tokenRow.revoked_at !== null) {
      await c.env.DB.prepare(
        'UPDATE refresh_tokens SET revoked_at = ? WHERE token_family = ? AND revoked_at IS NULL',
      )
        .bind(nowIso, tokenRow.token_family)
        .run();

      await recordSecurityEvent(c.env.DB, {
        userId: tokenRow.user_id,
        eventType: 'refresh_token_reuse_detected',
        ipAddress,
        deviceInfo: input.deviceLabel,
        details: {
          tokenFamily: tokenRow.token_family,
          tokenId: tokenRow.id,
        },
      });

      throw new AppError(
        401,
        'SESSION_REVOKED',
        'Session interrompue pour raison de sécurité. Veuillez vous reconnecter.',
      );
    }

    if (Date.parse(tokenRow.expires_at) <= Date.now()) {
      await c.env.DB.prepare('UPDATE refresh_tokens SET revoked_at = ? WHERE id = ?')
        .bind(nowIso, tokenRow.id)
        .run();

      throw new AppError(
        401,
        'REFRESH_TOKEN_EXPIRED',
        'Session expirée. Veuillez vous reconnecter.',
      );
    }

    const user = await c.env.DB.prepare(
      'SELECT id, phone, email, full_name, roles_json, country_code, preferred_locale, status, phone_verified_at, email_verified_at FROM users WHERE id = ? LIMIT 1',
    )
      .bind(tokenRow.user_id)
      .first<Omit<UserRow, 'password_hash' | 'failed_login_attempts' | 'locked_until'>>();

    if (!user || user.status !== 'active' || !isAccountVerified(user)) {
      await c.env.DB.prepare(
        'UPDATE refresh_tokens SET revoked_at = ? WHERE token_family = ? AND revoked_at IS NULL',
      )
        .bind(nowIso, tokenRow.token_family)
        .run();
      throw new AppError(
        401,
        'INVALID_REFRESH_TOKEN',
        'Session expirée. Veuillez vous reconnecter.',
      );
    }

    // Marquer l'ancien jeton comme utilisé de façon atomique (usage unique)
    const markUsedResult = await c.env.DB.prepare(
      'UPDATE refresh_tokens SET used_at = ? WHERE id = ? AND used_at IS NULL AND revoked_at IS NULL',
    )
      .bind(nowIso, tokenRow.id)
      .run();

    if ((markUsedResult.meta?.changes ?? 0) === 0) {
      await c.env.DB.prepare(
        'UPDATE refresh_tokens SET revoked_at = ? WHERE token_family = ? AND revoked_at IS NULL',
      )
        .bind(nowIso, tokenRow.token_family)
        .run();
      throw new AppError(
        401,
        'SESSION_REVOKED',
        'Session interrompue pour raison de sécurité. Veuillez vous reconnecter.',
      );
    }

    const effectiveDeviceLabel =
      input.deviceLabel !== 'Appareil inconnu'
        ? input.deviceLabel
        : (tokenRow.device_label ?? 'Appareil inconnu');

    const effectiveDeviceIdHash =
      tokenRow.device_id_hash ??
      (deviceIdHeader ? await sha256Hex(deviceIdHeader.trim()) : null);

    const session = await issueSessionTokens(
      c.env,
      user,
      effectiveDeviceLabel,
      ipAddress,
      tokenRow.token_family,
      effectiveDeviceIdHash,
    );

    await recordSecurityEvent(c.env.DB, {
      userId: user.id,
      eventType: 'session_refreshed',
      ipAddress,
      deviceInfo: effectiveDeviceLabel,
      details: { tokenFamily: tokenRow.token_family },
    });

    return c.json(session);
  });

  auth.post('/logout', async (c) => {
    let rawBody: unknown = undefined;
    try {
      rawBody = await c.req.json();
    } catch {
      rawBody = undefined;
    }

    const input = validateLogoutPayload(rawBody);
    const ipAddress =
      c.req.header('cf-connecting-ip') || c.req.header('x-forwarded-for') || null;

    if (input.refreshToken) {
      const tokenHash = await sha256Hex(input.refreshToken);
      const tokenRow = await c.env.DB.prepare(
        'SELECT user_id, token_family FROM refresh_tokens WHERE token_hash = ? LIMIT 1',
      )
        .bind(tokenHash)
        .first<{ user_id: string; token_family: string }>();

      if (tokenRow) {
        const nowIso = new Date().toISOString();
        await c.env.DB.prepare(
          'UPDATE refresh_tokens SET revoked_at = ? WHERE token_family = ? AND revoked_at IS NULL',
        )
          .bind(nowIso, tokenRow.token_family)
          .run();

        await recordSecurityEvent(c.env.DB, {
          userId: tokenRow.user_id,
          eventType: 'logout',
          ipAddress,
          deviceInfo: null,
          details: { tokenFamily: tokenRow.token_family },
        });
      }
    }

    return c.json({ ok: true });
  });

  auth.get('/me', requireAuth, async (c) => {
    const authUser = c.get('authUser')!;
    const user = await c.env.DB.prepare(
      'SELECT id, phone, email, full_name, roles_json, country_code, preferred_locale, status FROM users WHERE id = ? LIMIT 1',
    )
      .bind(authUser.id)
      .first<
        Omit<
          UserRow,
          'password_hash' | 'failed_login_attempts' | 'locked_until' | 'phone_verified_at' | 'email_verified_at'
        >
      >();

    if (!user || user.status !== 'active') {
      throw new AppError(401, 'UNAUTHORIZED', 'Compte introuvable ou inactif.');
    }

    return c.json({
      user: {
        id: user.id,
        phone: user.phone,
        email: user.email,
        fullName: user.full_name,
        roles: parseRoles(user.roles_json),
        countryCode: user.country_code,
        preferredLocale: user.preferred_locale,
      },
    });
  });

  auth.route(
    '/',
    createAccountSecurityRoutes({
      smsProvider: options.smsProvider,
      emailProvider: options.emailProvider,
      turnstileVerifier,
    }),
  );

  return auth;
}
