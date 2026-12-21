import { AppError } from './errors';
import { validatePasswordStrength } from './password-policy';

export interface LoginInput {
  kind: 'email' | 'phone';
  normalizedIdentifier: string;
  password: string;
  deviceLabel: string;
}

export interface RegisterInput {
  fullName: string;
  phone: string | null;
  email: string | null;
  otpChannel?: 'email' | 'sms';
  password: string;
  turnstileToken?: string;
}

export interface VerifyPhoneInput {
  kind: 'email' | 'phone';
  target: string;
  phone: string | null;
  email: string | null;
  code: string;
  deviceLabel: string;
}

export interface ResendOtpInput {
  kind: 'email' | 'phone';
  target: string;
  phone: string | null;
  email: string | null;
  purpose: 'register';
}

export interface RefreshInput {
  refreshToken: string;
  deviceLabel: string;
}

export interface LogoutInput {
  refreshToken?: string;
}

export interface ForgotPasswordInput {
  kind: 'email' | 'phone';
  normalizedIdentifier: string;
  turnstileToken?: string;
}

export interface ResetPasswordInput {
  kind: 'email' | 'phone';
  normalizedIdentifier: string;
  code: string;
  newPassword: string;
}

export interface ChangePasswordInput {
  currentPassword: string;
  newPassword: string;
}

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const PHONE_REGEX = /^\+?[0-9]{8,15}$/;
const SIX_DIGIT_OTP_REGEX = /^\d{6}$/;

export function normalizeIdentifier(raw: string): { kind: 'email' | 'phone'; value: string } | null {
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 160) {
    return null;
  }

  if (trimmed.includes('@')) {
    const email = trimmed.toLowerCase();
    if (!EMAIL_REGEX.test(email)) {
      return null;
    }
    return { kind: 'email', value: email };
  }

  const compactPhone = trimmed.replace(/[\s\-().]/g, '');
  if (!PHONE_REGEX.test(compactPhone)) {
    return null;
  }

  // Si numéro local burkinabé à 8 chiffres sans indicatif, préfixer +226 par défaut
  const normalizedPhone =
    compactPhone.startsWith('+')
      ? compactPhone
      : compactPhone.length === 8
        ? `+226${compactPhone}`
        : `+${compactPhone}`;

  return { kind: 'phone', value: normalizedPhone };
}

export function validateLoginPayload(body: unknown): LoginInput {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw new AppError(400, 'VALIDATION_ERROR', 'Corps de requête invalide.');
  }

  const record = body as Record<string, unknown>;
  const rawIdentifier = record.identifier;
  const rawPassword = record.password;
  const rawDeviceLabel = record.deviceLabel;

  if (typeof rawIdentifier !== 'string' || typeof rawPassword !== 'string') {
    throw new AppError(400, 'VALIDATION_ERROR', 'Identifiant et mot de passe requis.');
  }

  const parsedIdentifier = normalizeIdentifier(rawIdentifier);
  if (!parsedIdentifier) {
    throw new AppError(
      400,
      'VALIDATION_ERROR',
      'Veuillez saisir un numéro de téléphone ou une adresse e-mail valide.',
    );
  }

  if (rawPassword.length === 0 || rawPassword.length > 256) {
    throw new AppError(400, 'VALIDATION_ERROR', 'Mot de passe invalide.');
  }

  const deviceLabel =
    typeof rawDeviceLabel === 'string' && rawDeviceLabel.trim().length > 0
      ? rawDeviceLabel.trim().slice(0, 120)
      : 'Appareil inconnu';

  return {
    kind: parsedIdentifier.kind,
    normalizedIdentifier: parsedIdentifier.value,
    password: rawPassword,
    deviceLabel,
  };
}

export function normalizePhoneOnly(rawPhone: unknown): string {
  if (typeof rawPhone !== 'string') {
    throw new AppError(400, 'VALIDATION_ERROR', 'Numéro de téléphone invalide.');
  }
  const trimmed = rawPhone.trim();
  if (!trimmed || trimmed.includes('@')) {
    throw new AppError(400, 'VALIDATION_ERROR', 'Veuillez saisir un numéro de téléphone valide.');
  }
  const parsed = normalizeIdentifier(trimmed);
  if (!parsed || parsed.kind !== 'phone') {
    throw new AppError(400, 'VALIDATION_ERROR', 'Veuillez saisir un numéro de téléphone valide.');
  }
  return parsed.value;
}

export function validateRegisterPayload(body: unknown): RegisterInput {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw new AppError(400, 'VALIDATION_ERROR', 'Corps de requête invalide.');
  }

  const record = body as Record<string, unknown>;
  const rawName = record.fullName;
  const rawEmail = record.email;
  const rawPassword = record.password;
  const rawAcceptTerms = record.acceptTerms;

  if (typeof rawName !== 'string' || rawName.trim().length < 2 || rawName.trim().length > 100) {
    throw new AppError(
      400,
      'VALIDATION_ERROR',
      'Veuillez saisir votre nom complet (2 caractères minimum).',
    );
  }

  const rawChannel = record.otpChannel;
  let otpChannel: 'email' | 'sms' | undefined;
  if (typeof rawChannel === 'string' && rawChannel.trim().length > 0) {
    const cleanChannel = rawChannel.trim().toLowerCase();
    if (cleanChannel !== 'email' && cleanChannel !== 'sms') {
      throw new AppError(
        400,
        'VALIDATION_ERROR',
        'Canal de vérification invalide (email ou sms).',
      );
    }
    otpChannel = cleanChannel;
  }

  let phone: string | null = null;
  if (typeof record.phone === 'string' && record.phone.trim().length > 0) {
    phone = normalizePhoneOnly(record.phone);
  }

  let email: string | null = null;
  if (typeof rawEmail === 'string' && rawEmail.trim().length > 0) {
    const parsedEmail = normalizeIdentifier(rawEmail);
    if (!parsedEmail || parsedEmail.kind !== 'email') {
      throw new AppError(400, 'VALIDATION_ERROR', 'Veuillez saisir une adresse e-mail valide.');
    }
    email = parsedEmail.value;
  }

  if (otpChannel === 'email') {
    if (!email) {
      throw new AppError(
        400,
        'VALIDATION_ERROR',
        'Veuillez saisir une adresse e-mail valide pour recevoir le code de vérification.',
      );
    }
  } else if (otpChannel === 'sms') {
    if (!phone) {
      throw new AppError(
        400,
        'VALIDATION_ERROR',
        'Veuillez saisir un numéro de téléphone valide pour recevoir le code SMS.',
      );
    }
  } else if (!phone && !email) {
    throw new AppError(
      400,
      'VALIDATION_ERROR',
      'Veuillez saisir un numéro de téléphone ou une adresse e-mail valide.',
    );
  }

  if (typeof rawPassword !== 'string') {
    throw new AppError(400, 'VALIDATION_ERROR', 'Mot de passe requis.');
  }
  const pwCheck = validatePasswordStrength(rawPassword);
  if (!pwCheck.valid) {
    throw new AppError(
      400,
      'WEAK_PASSWORD',
      pwCheck.reason ?? 'Mot de passe non conforme aux règles de sécurité.',
    );
  }

  if (rawAcceptTerms !== true) {
    throw new AppError(
      400,
      'TERMS_NOT_ACCEPTED',
      "Vous devez accepter les conditions d'utilisation pour créer un compte.",
    );
  }

  const rawTurnstile = record.turnstileToken;
  const turnstileToken =
    typeof rawTurnstile === 'string' && rawTurnstile.trim().length > 0
      ? rawTurnstile.trim().slice(0, 4096)
      : undefined;

  return {
    fullName: rawName.trim(),
    phone,
    email,
    otpChannel,
    password: rawPassword,
    turnstileToken,
  };
}

function resolveOtpVerificationTarget(record: Record<string, unknown>): {
  kind: 'email' | 'phone';
  target: string;
  phone: string | null;
  email: string | null;
} {
  const rawChannel =
    typeof record.otpChannel === 'string' ? record.otpChannel.trim().toLowerCase() : '';
  const rawTarget = typeof record.target === 'string' ? record.target.trim() : '';
  const rawEmail = typeof record.email === 'string' ? record.email.trim() : '';
  const rawPhone = typeof record.phone === 'string' ? record.phone.trim() : '';

  if (rawTarget) {
    const parsed = normalizeIdentifier(rawTarget);
    if (!parsed) {
      throw new AppError(
        400,
        'VALIDATION_ERROR',
        'Veuillez indiquer un numéro de téléphone ou une adresse e-mail valide.',
      );
    }
    return {
      kind: parsed.kind,
      target: parsed.value,
      phone: parsed.kind === 'phone' ? parsed.value : rawPhone ? normalizePhoneOnly(rawPhone) : null,
      email: parsed.kind === 'email' ? parsed.value : null,
    };
  }

  if (rawChannel === 'email' || (!rawPhone && rawEmail)) {
    const parsedEmail = normalizeIdentifier(rawEmail);
    if (!parsedEmail || parsedEmail.kind !== 'email') {
      throw new AppError(400, 'VALIDATION_ERROR', 'Veuillez saisir une adresse e-mail valide.');
    }
    return {
      kind: 'email',
      target: parsedEmail.value,
      phone: rawPhone ? normalizePhoneOnly(rawPhone) : null,
      email: parsedEmail.value,
    };
  }

  const phone = normalizePhoneOnly(record.phone);
  return {
    kind: 'phone',
    target: phone,
    phone,
    email: null,
  };
}

export function validateVerifyPhonePayload(body: unknown): VerifyPhoneInput {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw new AppError(400, 'VALIDATION_ERROR', 'Corps de requête invalide.');
  }

  const record = body as Record<string, unknown>;
  const resolved = resolveOtpVerificationTarget(record);
  const rawCode = record.code;
  const rawDeviceLabel = record.deviceLabel;

  if (typeof rawCode !== 'string' || !SIX_DIGIT_OTP_REGEX.test(rawCode.trim())) {
    throw new AppError(
      400,
      'VALIDATION_ERROR',
      'Veuillez saisir le code de vérification à 6 chiffres.',
    );
  }

  const deviceLabel =
    typeof rawDeviceLabel === 'string' && rawDeviceLabel.trim().length > 0
      ? rawDeviceLabel.trim().slice(0, 120)
      : 'Appareil inconnu';

  return {
    ...resolved,
    code: rawCode.trim(),
    deviceLabel,
  };
}

export function validateResendOtpPayload(body: unknown): ResendOtpInput {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw new AppError(400, 'VALIDATION_ERROR', 'Corps de requête invalide.');
  }
  const record = body as Record<string, unknown>;
  const resolved = resolveOtpVerificationTarget(record);
  const purpose = record.purpose;
  if (purpose !== undefined && purpose !== 'register') {
    throw new AppError(400, 'VALIDATION_ERROR', 'Type de vérification non supporté.');
  }
  return {
    ...resolved,
    purpose: 'register',
  };
}

export function validateRefreshPayload(body: unknown): RefreshInput {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw new AppError(400, 'VALIDATION_ERROR', 'Corps de requête invalide.');
  }

  const record = body as Record<string, unknown>;
  const rawToken = record.refreshToken;
  const rawDeviceLabel = record.deviceLabel;

  if (typeof rawToken !== 'string' || rawToken.trim().length < 16 || rawToken.length > 256) {
    throw new AppError(400, 'VALIDATION_ERROR', 'Jeton de renouvellement invalide.');
  }

  const deviceLabel =
    typeof rawDeviceLabel === 'string' && rawDeviceLabel.trim().length > 0
      ? rawDeviceLabel.trim().slice(0, 120)
      : 'Appareil inconnu';

  return {
    refreshToken: rawToken.trim(),
    deviceLabel,
  };
}

export function validateLogoutPayload(body: unknown): LogoutInput {
  if (body === undefined || body === null) {
    return {};
  }
  if (typeof body !== 'object' || Array.isArray(body)) {
    throw new AppError(400, 'VALIDATION_ERROR', 'Corps de requête invalide.');
  }
  const record = body as Record<string, unknown>;
  const rawToken = record.refreshToken;
  if (typeof rawToken === 'string' && rawToken.trim().length > 0) {
    return { refreshToken: rawToken.trim().slice(0, 256) };
  }
  return {};
}

export function validateForgotPasswordPayload(body: unknown): ForgotPasswordInput {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw new AppError(400, 'VALIDATION_ERROR', 'Corps de requête invalide.');
  }

  const record = body as Record<string, unknown>;
  const rawIdentifier = record.identifier ?? record.phone;
  if (typeof rawIdentifier !== 'string') {
    throw new AppError(400, 'VALIDATION_ERROR', 'Téléphone ou e-mail requis.');
  }

  const parsedIdentifier = normalizeIdentifier(rawIdentifier);
  if (!parsedIdentifier) {
    throw new AppError(
      400,
      'VALIDATION_ERROR',
      'Veuillez saisir un numéro de téléphone ou une adresse e-mail valide.',
    );
  }

  const rawTurnstile = record.turnstileToken;
  const turnstileToken =
    typeof rawTurnstile === 'string' && rawTurnstile.trim().length > 0
      ? rawTurnstile.trim().slice(0, 4096)
      : undefined;

  return {
    kind: parsedIdentifier.kind,
    normalizedIdentifier: parsedIdentifier.value,
    turnstileToken,
  };
}

export function validateResetPasswordPayload(body: unknown): ResetPasswordInput {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw new AppError(400, 'VALIDATION_ERROR', 'Corps de requête invalide.');
  }

  const record = body as Record<string, unknown>;
  const rawIdentifier = record.identifier ?? record.phone;
  const rawCode = record.code;
  const rawNewPassword = record.newPassword;

  if (typeof rawIdentifier !== 'string') {
    throw new AppError(400, 'VALIDATION_ERROR', 'Téléphone ou e-mail requis.');
  }
  const parsedIdentifier = normalizeIdentifier(rawIdentifier);
  if (!parsedIdentifier) {
    throw new AppError(
      400,
      'VALIDATION_ERROR',
      'Veuillez saisir un numéro de téléphone ou une adresse e-mail valide.',
    );
  }

  if (typeof rawCode !== 'string' || !SIX_DIGIT_OTP_REGEX.test(rawCode.trim())) {
    throw new AppError(
      400,
      'VALIDATION_ERROR',
      'Veuillez saisir le code SMS à 6 chiffres.',
    );
  }

  if (typeof rawNewPassword !== 'string') {
    throw new AppError(400, 'VALIDATION_ERROR', 'Nouveau mot de passe requis.');
  }

  const pwCheck = validatePasswordStrength(rawNewPassword);
  if (!pwCheck.valid) {
    throw new AppError(
      400,
      'WEAK_PASSWORD',
      pwCheck.reason ?? 'Mot de passe non conforme aux règles de sécurité.',
    );
  }

  return {
    kind: parsedIdentifier.kind,
    normalizedIdentifier: parsedIdentifier.value,
    code: rawCode.trim(),
    newPassword: rawNewPassword,
  };
}

export function validateChangePasswordPayload(body: unknown): ChangePasswordInput {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw new AppError(400, 'VALIDATION_ERROR', 'Corps de requête invalide.');
  }

  const record = body as Record<string, unknown>;
  const rawCurrent = record.currentPassword;
  const rawNew = record.newPassword;

  if (typeof rawCurrent !== 'string' || rawCurrent.length === 0 || rawCurrent.length > 256) {
    throw new AppError(400, 'VALIDATION_ERROR', 'Mot de passe actuel requis.');
  }

  if (typeof rawNew !== 'string') {
    throw new AppError(400, 'VALIDATION_ERROR', 'Nouveau mot de passe requis.');
  }

  const pwCheck = validatePasswordStrength(rawNew);
  if (!pwCheck.valid) {
    throw new AppError(
      400,
      'WEAK_PASSWORD',
      pwCheck.reason ?? 'Mot de passe non conforme aux règles de sécurité.',
    );
  }

  if (rawCurrent === rawNew) {
    throw new AppError(
      400,
      'SAME_PASSWORD',
      'Le nouveau mot de passe doit être différent du mot de passe actuel.',
    );
  }

  return {
    currentPassword: rawCurrent,
    newPassword: rawNew,
  };
}

export interface AdminLoginInput {
  kind: 'email' | 'phone';
  normalizedIdentifier: string;
  password: string;
  turnstileToken?: string;
}

export interface AdminMfaCodeInput {
  challengeToken: string;
  code: string;
}

export interface AdminReauthInput {
  password?: string;
  totpCode?: string;
}

export interface AdminChangePasswordInput {
  currentPassword: string;
  newPassword: string;
  totpCode?: string;
}

export function validateAdminLoginPayload(body: unknown): AdminLoginInput {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw new AppError(400, 'VALIDATION_ERROR', 'Corps de requête invalide.');
  }

  const record = body as Record<string, unknown>;
  const rawIdentifier = record.identifier ?? record.email;
  const rawPassword = record.password;

  if (typeof rawIdentifier !== 'string' || typeof rawPassword !== 'string') {
    throw new AppError(400, 'VALIDATION_ERROR', 'Identifiant et mot de passe requis.');
  }

  const parsedIdentifier = normalizeIdentifier(rawIdentifier);
  if (!parsedIdentifier) {
    throw new AppError(
      400,
      'VALIDATION_ERROR',
      'Veuillez saisir une adresse e-mail ou un numéro de téléphone valide.',
    );
  }

  if (rawPassword.length === 0 || rawPassword.length > 256) {
    throw new AppError(400, 'VALIDATION_ERROR', 'Mot de passe invalide.');
  }

  const rawTurnstile = record.turnstileToken;
  const turnstileToken =
    typeof rawTurnstile === 'string' && rawTurnstile.trim().length > 0
      ? rawTurnstile.trim().slice(0, 4096)
      : undefined;

  return {
    kind: parsedIdentifier.kind,
    normalizedIdentifier: parsedIdentifier.value,
    password: rawPassword,
    turnstileToken,
  };
}

export function validateAdminMfaCodePayload(body: unknown): AdminMfaCodeInput {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw new AppError(400, 'VALIDATION_ERROR', 'Corps de requête invalide.');
  }

  const record = body as Record<string, unknown>;
  const rawToken = record.challengeToken;
  const rawCode = record.code;

  if (typeof rawToken !== 'string' || rawToken.trim().length < 20 || rawToken.length > 4096) {
    throw new AppError(400, 'VALIDATION_ERROR', 'Jeton de vérification invalide.');
  }

  if (typeof rawCode !== 'string' || !SIX_DIGIT_OTP_REGEX.test(rawCode.trim())) {
    throw new AppError(
      400,
      'VALIDATION_ERROR',
      "Veuillez saisir le code à 6 chiffres de votre application d'authentification.",
    );
  }

  return {
    challengeToken: rawToken.trim(),
    code: rawCode.trim(),
  };
}

export function validateAdminReauthPayload(body: unknown): AdminReauthInput {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw new AppError(400, 'VALIDATION_ERROR', 'Corps de requête invalide.');
  }

  const record = body as Record<string, unknown>;
  const rawPassword = record.password;
  const rawTotpCode = record.totpCode;

  if (typeof rawPassword === 'string' && rawPassword.length > 0 && rawPassword.length <= 256) {
    return { password: rawPassword };
  }

  if (typeof rawTotpCode === 'string' && SIX_DIGIT_OTP_REGEX.test(rawTotpCode.trim())) {
    return { totpCode: rawTotpCode.trim() };
  }

  throw new AppError(
    400,
    'VALIDATION_ERROR',
    'Veuillez confirmer votre mot de passe ou saisir un code 2FA à 6 chiffres.',
  );
}

const ALLOWED_ADMIN_CHANGE_PASSWORD_KEYS = new Set([
  'currentPassword',
  'newPassword',
  'totpCode',
]);

export function validateAdminChangePasswordPayload(body: unknown): AdminChangePasswordInput {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw new AppError(400, 'VALIDATION_ERROR', 'Corps de requête invalide.');
  }

  const record = body as Record<string, unknown>;
  for (const key of Object.keys(record)) {
    if (!ALLOWED_ADMIN_CHANGE_PASSWORD_KEYS.has(key)) {
      throw new AppError(400, 'VALIDATION_ERROR', `Propriété inattendue : ${key}.`);
    }
  }

  const base = validateChangePasswordPayload({
    currentPassword: record.currentPassword,
    newPassword: record.newPassword,
  });

  const rawTotp = record.totpCode;
  if (rawTotp !== undefined && rawTotp !== null && rawTotp !== '') {
    if (typeof rawTotp !== 'string' || !SIX_DIGIT_OTP_REGEX.test(rawTotp.trim())) {
      throw new AppError(
        400,
        'VALIDATION_ERROR',
        'Veuillez saisir un code 2FA à 6 chiffres valide.',
      );
    }
    return {
      ...base,
      totpCode: rawTotp.trim(),
    };
  }

  return base;
}
