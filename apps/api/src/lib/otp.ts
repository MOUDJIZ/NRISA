import { AppError } from './errors';
import { sha256Hex, timingSafeEqualHex } from './crypto';
import { generateSixDigitOtp, type OtpPurpose, type SmsProvider } from './sms';
import { buildOtpEmailContent, type EmailOtpProvider } from './otp-providers';
import { recordSecurityEvent } from './security-alerts';
import type { EnvBindings } from '../types/env';

export const OTP_EXPIRY_SECONDS = 5 * 60;
export const OTP_MAX_ATTEMPTS = 5;
export const OTP_RESEND_COOLDOWN_SECONDS = 60;
export const OTP_WINDOW_MAX_COUNT = 4;

interface OtpRow {
  id: string;
  code_hash: string;
  attempts: number;
  expires_at: string;
  created_at: string;
}

export async function checkOtpSendRateLimit(
  db: D1Database,
  target: string,
  purpose: OtpPurpose,
): Promise<void> {
  const windowStart = new Date(Date.now() - 15 * 60 * 1000).toISOString();
  const recentRows = await db
    .prepare(
      `SELECT created_at FROM otp_codes
       WHERE target = ? AND purpose = ? AND created_at >= ?
       ORDER BY created_at DESC`,
    )
    .bind(target, purpose, windowStart)
    .all<{ created_at: string }>();

  const rows = recentRows.results;
  if (rows.length >= OTP_WINDOW_MAX_COUNT) {
    throw new AppError(
      429,
      'OTP_RESEND_LIMITED',
      'Trop de demandes de code SMS. Veuillez patienter avant de réessayer.',
    );
  }

  const latest = rows[0];
  if (latest) {
    const elapsedSec = Math.floor((Date.now() - Date.parse(latest.created_at)) / 1000);
    if (elapsedSec < OTP_RESEND_COOLDOWN_SECONDS) {
      const waitSec = Math.max(1, OTP_RESEND_COOLDOWN_SECONDS - elapsedSec);
      throw new AppError(
        429,
        'OTP_RESEND_LIMITED',
        `Veuillez patienter ${waitSec} secondes avant de demander un nouveau code.`,
      );
    }
  }
}

export async function issueAndSendOtp(params: {
  env: EnvBindings;
  smsProvider: SmsProvider;
  otpPepper: string;
  target: string;
  purpose: OtpPurpose;
  smsTextBuilder: (code: string) => string;
}): Promise<void> {
  const nowIso = new Date().toISOString();
  const expiresAtIso = new Date(Date.now() + OTP_EXPIRY_SECONDS * 1000).toISOString();

  await params.env.DB.prepare(
    `UPDATE otp_codes SET consumed_at = ?
     WHERE target = ? AND purpose = ? AND consumed_at IS NULL`,
  )
    .bind(nowIso, params.target, params.purpose)
    .run();

  const code = generateSixDigitOtp();
  const codeHash = await sha256Hex(`${code}:${params.otpPepper}`);

  await params.env.DB.prepare(
    `INSERT INTO otp_codes (id, target, purpose, code_hash, attempts, expires_at, created_at)
     VALUES (?, ?, ?, ?, 0, ?, ?)`,
  )
    .bind(crypto.randomUUID(), params.target, params.purpose, codeHash, expiresAtIso, nowIso)
    .run();

  await params.smsProvider.send({
    to: params.target,
    purpose: params.purpose,
    body: params.smsTextBuilder(code),
  });
}

export async function issueAndSendEmailOtp(params: {
  env: EnvBindings;
  emailProvider: EmailOtpProvider;
  otpPepper: string;
  target: string;
  purpose: OtpPurpose;
}): Promise<void> {
  const nowIso = new Date().toISOString();
  const expiresAtIso = new Date(Date.now() + OTP_EXPIRY_SECONDS * 1000).toISOString();

  await params.env.DB.prepare(
    `UPDATE otp_codes SET consumed_at = ?
     WHERE target = ? AND purpose = ? AND consumed_at IS NULL`,
  )
    .bind(nowIso, params.target, params.purpose)
    .run();

  const code = generateSixDigitOtp();
  const codeHash = await sha256Hex(`${code}:${params.otpPepper}`);

  await params.env.DB.prepare(
    `INSERT INTO otp_codes (id, target, purpose, code_hash, attempts, expires_at, created_at)
     VALUES (?, ?, ?, ?, 0, ?, ?)`,
  )
    .bind(crypto.randomUUID(), params.target, params.purpose, codeHash, expiresAtIso, nowIso)
    .run();

  const emailContent = buildOtpEmailContent({
    appName: params.env.APP_NAME || 'NRISA',
    code,
    purpose: params.purpose,
  });

  await params.emailProvider.send({
    to: params.target,
    subject: emailContent.subject,
    text: emailContent.text,
    html: emailContent.html,
    purpose: params.purpose,
  });
}

export async function verifyAndConsumeOtp(params: {
  db: D1Database;
  otpPepper: string;
  target: string;
  purpose: OtpPurpose;
  submittedCode: string;
  userId: string;
  ipAddress: string | null;
  deviceInfo: string | null;
  failedEventType: string;
  uniformErrorMessage?: string;
  onAttemptFailure?: () => Promise<void>;
}): Promise<void> {
  const otpRow = await params.db
    .prepare(
      `SELECT id, code_hash, attempts, expires_at, created_at FROM otp_codes
       WHERE target = ? AND purpose = ? AND consumed_at IS NULL
       ORDER BY created_at DESC LIMIT 1`,
    )
    .bind(params.target, params.purpose)
    .first<OtpRow>();

  if (!otpRow || Date.parse(otpRow.expires_at) <= Date.now()) {
    if (params.onAttemptFailure) await params.onAttemptFailure();
    throw new AppError(
      400,
      params.uniformErrorMessage ? 'INVALID_OTP' : 'OTP_EXPIRED',
      params.uniformErrorMessage ?? 'Ce code a expiré. Demandez un nouveau code.',
    );
  }

  if (otpRow.attempts >= OTP_MAX_ATTEMPTS) {
    if (params.onAttemptFailure) await params.onAttemptFailure();
    throw new AppError(
      429,
      'OTP_MAX_ATTEMPTS',
      'Nombre maximal de tentatives atteint. Demandez un nouveau code.',
    );
  }

  const submittedHash = await sha256Hex(`${params.submittedCode}:${params.otpPepper}`);
  const matches = timingSafeEqualHex(submittedHash, otpRow.code_hash);

  if (!matches) {
    if (params.onAttemptFailure) await params.onAttemptFailure();
    const nextAttempts = otpRow.attempts + 1;
    const reachedMax = nextAttempts >= OTP_MAX_ATTEMPTS;

    await params.db
      .prepare(
        `UPDATE otp_codes
         SET attempts = ?, consumed_at = CASE WHEN ? THEN ? ELSE consumed_at END
         WHERE id = ?`,
      )
      .bind(nextAttempts, reachedMax ? 1 : 0, new Date().toISOString(), otpRow.id)
      .run();

    await recordSecurityEvent(params.db, {
      userId: params.userId,
      eventType: params.failedEventType,
      ipAddress: params.ipAddress,
      deviceInfo: params.deviceInfo,
      details: { attempts: nextAttempts },
    });

    if (reachedMax) {
      throw new AppError(
        429,
        'OTP_MAX_ATTEMPTS',
        'Nombre maximal de tentatives atteint. Demandez un nouveau code.',
      );
    }

    throw new AppError(
      400,
      'INVALID_OTP',
      params.uniformErrorMessage ??
        `Code incorrect. Il vous reste ${OTP_MAX_ATTEMPTS - nextAttempts} essai(s).`,
    );
  }

  await params.db
    .prepare('UPDATE otp_codes SET consumed_at = ? WHERE id = ?')
    .bind(new Date().toISOString(), otpRow.id)
    .run();
}
