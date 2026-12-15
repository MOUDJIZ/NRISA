import type { EnvBindings } from '../types/env';
import { recordAdminAuditLog } from './admin-audit';
import { AppError } from './errors';
import { decryptTotpSecret, encryptTotpSecret } from './totp';
import { resolveDocsEncryptionKey } from '../middleware/auth';

export type SecurityAlertSeverity = 'critical' | 'high' | 'medium';
export type SecurityAlertChannel = 'telegram' | 'whatsapp' | 'webhook';
export type SecurityAlertSurface =
  | 'auth'
  | 'admin'
  | 'payments'
  | 'mobile'
  | 'reader'
  | 'deliveries'
  | 'system';

export interface SecurityAlertTransportRequest {
  channel: SecurityAlertChannel;
  url: string;
  method: 'POST';
  headers: Record<string, string>;
  body: string;
}

export interface SecurityAlertTransportResponse {
  ok: boolean;
  status: number;
  bodyText: string;
}

export interface SecurityAlertTransport {
  send(req: SecurityAlertTransportRequest): Promise<SecurityAlertTransportResponse>;
}

export interface SecurityIncidentInput {
  eventType: string;
  userId: string | null;
  ipAddress: string | null;
  deviceInfo: string | null;
  requestId?: string | null;
  details?: Record<string, unknown>;
  forceSeverity?: SecurityAlertSeverity;
  customSummary?: string;
}

export interface SecurityAlertConfigView {
  minSeverity: SecurityAlertSeverity;
  cooldownSeconds: number;
  burstThreshold: number;
  burstWindowSeconds: number;
  telegram: {
    enabled: boolean;
    chatId: string;
    hasBotToken: boolean;
    botTokenHint: string | null;
    lastTestAt: string | null;
    lastTestStatus: string | null;
    lastTestMessage: string | null;
  };
  whatsapp: {
    enabled: boolean;
    phoneNumberId: string;
    recipientPhone: string;
    templateName: string;
    hasAccessToken: boolean;
    accessTokenHint: string | null;
    lastTestAt: string | null;
    lastTestStatus: string | null;
    lastTestMessage: string | null;
  };
  webhook: {
    enabled: boolean;
    url: string;
    hasSecret: boolean;
    secretHint: string | null;
    lastTestAt: string | null;
    lastTestStatus: string | null;
    lastTestMessage: string | null;
  };
  updatedAt: string | null;
}

export interface UpdateSecurityAlertConfigInput {
  minSeverity?: SecurityAlertSeverity;
  cooldownSeconds?: number;
  burstThreshold?: number;
  burstWindowSeconds?: number;
  telegram?: {
    enabled?: boolean;
    chatId?: string;
    botToken?: string;
    clearBotToken?: boolean;
  };
  whatsapp?: {
    enabled?: boolean;
    phoneNumberId?: string;
    recipientPhone?: string;
    templateName?: string;
    accessToken?: string;
    clearAccessToken?: boolean;
  };
  webhook?: {
    enabled?: boolean;
    url?: string;
    secret?: string;
    clearSecret?: boolean;
  };
}

export interface SecurityAlertDeliveryItem {
  id: string;
  eventType: string;
  severity: SecurityAlertSeverity;
  surface: string;
  channel: SecurityAlertChannel;
  status: 'sent' | 'failed' | 'throttled';
  ipAddress: string | null;
  requestId: string | null;
  occurrencesInWindow: number;
  summary: string;
  httpStatus: number | null;
  errorMessage: string | null;
  createdAt: string;
}

export interface TestSecurityAlertResult {
  channel: SecurityAlertChannel;
  ok: boolean;
  httpStatus: number | null;
  message: string;
  testedAt: string;
}

interface SecurityAlertChannelsRow {
  id: string;
  min_severity: string;
  cooldown_seconds: number;
  burst_threshold: number;
  burst_window_seconds: number;
  telegram_enabled: number;
  telegram_chat_id: string | null;
  telegram_bot_token_enc: string | null;
  telegram_bot_token_hint: string | null;
  last_telegram_test_at: string | null;
  last_telegram_test_status: string | null;
  last_telegram_test_message: string | null;
  whatsapp_enabled: number;
  whatsapp_phone_number_id: string | null;
  whatsapp_recipient_phone: string | null;
  whatsapp_template_name: string | null;
  whatsapp_access_token_enc: string | null;
  whatsapp_access_token_hint: string | null;
  last_whatsapp_test_at: string | null;
  last_whatsapp_test_status: string | null;
  last_whatsapp_test_message: string | null;
  webhook_enabled: number;
  webhook_url: string | null;
  webhook_secret_enc: string | null;
  webhook_secret_hint: string | null;
  last_webhook_test_at: string | null;
  last_webhook_test_status: string | null;
  last_webhook_test_message: string | null;
  updated_at: string;
}

interface SecurityAlertDeliveryRow {
  id: string;
  event_type: string;
  severity: string;
  surface: string;
  channel: string;
  status: string;
  ip_address: string | null;
  request_id: string | null;
  occurrences_in_window: number;
  summary: string;
  http_status: number | null;
  error_message: string | null;
  created_at: string;
}

interface EventRule {
  severity: SecurityAlertSeverity;
  surface: SecurityAlertSurface;
  title: string;
}

const SEVERITY_RANK: Record<SecurityAlertSeverity, number> = {
  medium: 1,
  high: 2,
  critical: 3,
};

const SURFACE_LABELS: Record<SecurityAlertSurface, string> = {
  auth: 'API / Authentification',
  admin: 'Panneau Admin',
  payments: 'Paiements / Portefeuille',
  mobile: 'Application Mobile',
  reader: 'Lecteur Numérique',
  deliveries: 'Livraisons',
  system: 'Système / Infrastructure',
};

const EVENT_RULES: Record<string, EventRule> = {
  // Critiques immédiates
  refresh_token_reuse_detected: {
    severity: 'critical',
    surface: 'auth',
    title: 'Réutilisation suspecte d’un refresh token (vol de session possible)',
  },
  wallet_pin_bruteforce_alert: {
    severity: 'critical',
    surface: 'payments',
    title: 'Attaque par force brute sur le code PIN portefeuille',
  },
  wallet_unusual_operation_alert: {
    severity: 'critical',
    surface: 'payments',
    title: 'Opération portefeuille fortement inhabituelle détectée',
  },
  payment_webhook_invalid_signature: {
    severity: 'critical',
    surface: 'payments',
    title: 'Signature HMAC de webhook paiement invalide ou forgée',
  },
  payment_webhook_replay_payload_mismatch: {
    severity: 'critical',
    surface: 'payments',
    title: 'Tentative de rejeu webhook paiement avec charge modifiée',
  },
  payment_webhook_amount_mismatch: {
    severity: 'critical',
    surface: 'payments',
    title: 'Incohérence montant/devise sur un webhook paiement',
  },
  payment_webhook_late_success_conflict: {
    severity: 'critical',
    surface: 'payments',
    title: 'Conflit d’état critique sur un webhook paiement tardif',
  },
  payment_repeated_failures_alert: {
    severity: 'critical',
    surface: 'payments',
    title: 'Échecs répétés suspects sur les paiements',
  },
  finance_reconciliation_discrepancy: {
    severity: 'critical',
    surface: 'payments',
    title: 'Écart détecté lors de la réconciliation comptable',
  },
  admin_csrf_rejected: {
    severity: 'critical',
    surface: 'admin',
    title: 'Tentative CSRF bloquée sur une route Admin',
  },
  admin_csrf_origin_rejected: {
    severity: 'critical',
    surface: 'admin',
    title: 'Origine non autorisée bloquée sur une requête Admin',
  },
  reader_temp_link_tampered: {
    severity: 'critical',
    surface: 'reader',
    title: 'Tentative de falsification d’un lien signé du lecteur numérique',
  },
  device_integrity_compromised: {
    severity: 'critical',
    surface: 'mobile',
    title: 'Appareil mobile rooté/jailbreaké détecté',
  },
  device_integrity_unverified: {
    severity: 'high',
    surface: 'mobile',
    title: 'Échec de vérification cryptographique App Attest / Play Integrity',
  },
  system_critical_alert: {
    severity: 'critical',
    surface: 'system',
    title: 'Alerte système critique',
  },

  // Élevées
  admin_account_locked_progressive: {
    severity: 'critical',
    surface: 'admin',
    title: 'Compte administrateur verrouillé après échecs répétés (bruteforce)',
  },
  admin_login_failed_bad_password: {
    severity: 'high',
    surface: 'admin',
    title: 'Mot de passe administrateur incorrect',
  },
  admin_login_failed_unknown: {
    severity: 'high',
    surface: 'admin',
    title: 'Tentative de connexion Admin sur un compte inexistant',
  },
  admin_login_blocked_locked: {
    severity: 'high',
    surface: 'admin',
    title: 'Tentative de connexion sur un compte Admin verrouillé',
  },
  admin_login_denied: {
    severity: 'high',
    surface: 'admin',
    title: 'Accès Admin refusé (compte non-admin ou suspendu)',
  },
  admin_mfa_failed: {
    severity: 'high',
    surface: 'admin',
    title: 'Échec de vérification 2FA TOTP administrateur',
  },
  admin_mfa_enroll_failed: {
    severity: 'high',
    surface: 'admin',
    title: 'Échec d’enrôlement 2FA TOTP administrateur',
  },
  admin_reauth_failed: {
    severity: 'high',
    surface: 'admin',
    title: 'Échec de re-confirmation sensible administrateur',
  },
  rbac_access_denied: {
    severity: 'high',
    surface: 'auth',
    title: 'Tentative d’accès non autorisé (RBAC / élévation de privilèges)',
  },
  rbac_admin_permission_denied: {
    severity: 'high',
    surface: 'admin',
    title: 'Tentative d’action Admin sans permission requise',
  },
  account_locked_progressive: {
    severity: 'high',
    surface: 'auth',
    title: 'Verrouillage progressif d’un compte utilisateur (bruteforce)',
  },
  reader_temp_link_sharing_blocked: {
    severity: 'high',
    surface: 'reader',
    title: 'Tentative de partage frauduleux d’un document protégé',
  },
  reader_temp_link_replay_blocked: {
    severity: 'high',
    surface: 'reader',
    title: 'Tentative de rejeu d’un lien temporaire de lecture',
  },
  courier_handoff_code_bruteforce: {
    severity: 'high',
    surface: 'deliveries',
    title: 'Force brute détectée sur un code de remise livraison',
  },
  waf_origin_rejected: {
    severity: 'high',
    surface: 'system',
    title: 'Contournement direct Workers.dev bloqué (X-Origin-Verify manquant)',
  },

  // Moyennes (surveillées pour détection de rafales -> escalade CRITICAL)
  rate_limit_triggered: {
    severity: 'medium',
    surface: 'auth',
    title: 'Limitation de débit (Rate-Limit 429) déclenchée',
  },
  turnstile_failed: {
    severity: 'medium',
    surface: 'auth',
    title: 'Échec de vérification anti-bot Cloudflare Turnstile',
  },
  login_failed_bad_password: {
    severity: 'medium',
    surface: 'auth',
    title: 'Mot de passe incorrect lors d’une connexion',
  },
  login_failed_unknown_identifier: {
    severity: 'medium',
    surface: 'auth',
    title: 'Tentative de connexion sur un identifiant inexistant',
  },
  login_blocked_locked: {
    severity: 'medium',
    surface: 'auth',
    title: 'Tentative de connexion sur un compte déjà verrouillé',
  },
  wallet_pin_failed: {
    severity: 'medium',
    surface: 'payments',
    title: 'Code PIN portefeuille incorrect',
  },
};

const DLP_SENSITIVE_KEYS = new Set([
  'password',
  'passwordhash',
  'currentpassword',
  'newpassword',
  'token',
  'accesstoken',
  'refreshtoken',
  'challengetoken',
  'bottoken',
  'secret',
  'totpsecret',
  'webhooksecret',
  'authorization',
  'cookie',
  'apikey',
  'otp',
  'code',
  'totpcode',
  'handoffcode',
  'pin',
  'confirmpin',
  'cardnumber',
  'cvv',
  'iban',
  'phone',
  'email',
  'recipientphone',
]);

const TEXT_ENCODER = new TextEncoder();

interface DbAlertRuntimeContext {
  env: EnvBindings;
  transport?: SecurityAlertTransport;
  waitUntil?: (promise: Promise<unknown>) => void;
}

const dbRuntimeRegistry = new WeakMap<D1Database, DbAlertRuntimeContext>();

export function registerDbAlertRuntime(
  db: D1Database,
  ctx: DbAlertRuntimeContext,
): void {
  dbRuntimeRegistry.set(db, ctx);
}

export function getDbAlertRuntime(db: D1Database): DbAlertRuntimeContext | undefined {
  return dbRuntimeRegistry.get(db);
}

export function classifySecurityEvent(eventType: string): EventRule | null {
  return EVENT_RULES[eventType] ?? null;
}

export function maskSecretHint(secret: string): string {
  const clean = secret.trim();
  if (clean.length <= 8) {
    return '••••';
  }
  return `${clean.slice(0, 4)}…${clean.slice(-4)}`;
}

/**
 * Sas DLP : masque les données sensibles (e-mails, téléphones, jetons Bearer/hex)
 * avant toute transmission vers Telegram, WhatsApp ou un Webhook SOAR.
 */
export function redactSensitiveText(input: string, maxLen = 240): string {
  let out = input.replace(/[\r\n\t]+/g, ' ').trim();
  // Masquer les adresses e-mail
  out = out.replace(
    /([A-Za-z0-9._%+-])[A-Za-z0-9._%+-]*@([A-Za-z0-9.-]+\.[A-Za-z]{2,})/g,
    '$1***@$2',
  );
  // Masquer les jetons Bearer / JWT
  out = out.replace(/Bearer\s+[A-Za-z0-9._~+/-]+=*/gi, 'Bearer [REDACTED]');
  out = out.replace(/eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/g, '[JWT_REDACTED]');
  // Masquer les numéros de téléphone (8+ chiffres)
  out = out.replace(/\+?\d[\d\s-]{6,14}\d/g, (match) => {
    const digits = match.replace(/\D/g, '');
    if (digits.length < 8) return match;
    return `${digits.slice(0, 3)}****${digits.slice(-2)}`;
  });
  if (out.length > maxLen) {
    out = `${out.slice(0, maxLen - 1)}…`;
  }
  return out;
}

export function sanitizeAlertDetails(
  details?: Record<string, unknown>,
): Record<string, string | number | boolean> {
  if (!details) return {};
  const result: Record<string, string | number | boolean> = {};
  let count = 0;
  for (const [key, value] of Object.entries(details)) {
    if (count >= 8) break;
    const normalizedKey = key.toLowerCase();
    if (DLP_SENSITIVE_KEYS.has(normalizedKey)) {
      result[key] = '[REDACTED]';
      count++;
      continue;
    }
    if (typeof value === 'string') {
      result[key] = redactSensitiveText(value, 120);
      count++;
    } else if (typeof value === 'number' && Number.isFinite(value)) {
      result[key] = value;
      count++;
    } else if (typeof value === 'boolean') {
      result[key] = value;
      count++;
    }
  }
  return result;
}

function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

export async function signSoarWebhookPayload(
  secret: string,
  timestampSec: number,
  bodyJson: string,
): Promise<string> {
  const key = await crypto.subtle.importKey(
    'raw',
    TEXT_ENCODER.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const sig = await crypto.subtle.sign(
    'HMAC',
    key,
    TEXT_ENCODER.encode(`${timestampSec}.${bodyJson}`),
  );
  return `v1=${bytesToHex(new Uint8Array(sig))}`;
}

function isPrivateOrBlockedHost(hostname: string): boolean {
  const host = hostname.trim().toLowerCase().replace(/^\[|\]$/g, '');
  if (!host) return true;
  if (
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host.endsWith('.local') ||
    host.endsWith('.internal') ||
    host === '::1' ||
    host === '0.0.0.0'
  ) {
    return true;
  }
  if (/^127\./.test(host) || /^10\./.test(host) || /^192\.168\./.test(host) || /^169\.254\./.test(host)) {
    return true;
  }
  const m172 = /^172\.(\d{1,3})\./.exec(host);
  if (m172) {
    const second = Number.parseInt(m172[1] ?? '', 10);
    if (second >= 16 && second <= 31) return true;
  }
  if (host.startsWith('fc') || host.startsWith('fd') || host.startsWith('fe80:')) {
    return true;
  }
  return false;
}

export function validateSoarWebhookUrl(rawUrl: string): string {
  const trimmed = rawUrl.trim();
  if (!trimmed || trimmed.length > 512) {
    throw new AppError(400, 'VALIDATION_ERROR', 'URL de webhook SOAR invalide.');
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new AppError(400, 'VALIDATION_ERROR', 'URL de webhook SOAR malformée.');
  }
  if (parsed.protocol !== 'https:') {
    throw new AppError(
      400,
      'VALIDATION_ERROR',
      'Le webhook SOAR doit obligatoirement utiliser le protocole HTTPS.',
    );
  }
  if (parsed.username || parsed.password) {
    throw new AppError(
      400,
      'VALIDATION_ERROR',
      'Les identifiants dans l’URL du webhook ne sont pas autorisés.',
    );
  }
  if (isPrivateOrBlockedHost(parsed.hostname)) {
    throw new AppError(
      400,
      'VALIDATION_ERROR',
      'Hôte privé ou local interdit pour le webhook SOAR (protection anti-SSRF).',
    );
  }
  return parsed.toString();
}

function validateTelegramChatId(raw: string): string {
  const clean = raw.trim();
  if (!/^-?\d{5,20}$/.test(clean)) {
    throw new AppError(
      400,
      'VALIDATION_ERROR',
      'Chat ID Telegram invalide (attendu : identifiant numérique, ex. 123456789 ou -1001234567890).',
    );
  }
  return clean;
}

function validateTelegramBotToken(raw: string): string {
  const clean = raw.trim();
  if (!/^\d{6,15}:[A-Za-z0-9_-]{20,80}$/.test(clean)) {
    throw new AppError(
      400,
      'VALIDATION_ERROR',
      'Jeton Bot Telegram invalide (format attendu : 123456789:AA...).',
    );
  }
  return clean;
}

function validateWhatsAppPhoneNumberId(raw: string): string {
  const clean = raw.trim();
  if (!/^\d{8,24}$/.test(clean)) {
    throw new AppError(
      400,
      'VALIDATION_ERROR',
      'Phone Number ID WhatsApp Meta invalide (8 à 24 chiffres attendus).',
    );
  }
  return clean;
}

function validateWhatsAppRecipientPhone(raw: string): string {
  const digits = raw.trim().replace(/[\s+()-]/g, '');
  if (!/^\d{8,16}$/.test(digits)) {
    throw new AppError(
      400,
      'VALIDATION_ERROR',
      'Numéro WhatsApp destinataire invalide (format international sans 00, ex. 22670000000).',
    );
  }
  return digits;
}

function validateWhatsAppTemplateName(raw: string): string {
  const clean = raw.trim();
  if (!clean) return '';
  if (!/^[a-z0-9_]{2,64}$/.test(clean)) {
    throw new AppError(
      400,
      'VALIDATION_ERROR',
      'Nom de modèle WhatsApp invalide (lettres minuscules, chiffres et underscore uniquement).',
    );
  }
  return clean;
}

const defaultHttpTransport: SecurityAlertTransport = {
  async send(req: SecurityAlertTransportRequest): Promise<SecurityAlertTransportResponse> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5000);
    try {
      const res = await fetch(req.url, {
        method: req.method,
        headers: req.headers,
        body: req.body,
        signal: controller.signal,
      });
      const bodyText = await res.text().catch(() => '');
      return { ok: res.ok, status: res.status, bodyText: bodyText.slice(0, 300) };
    } finally {
      clearTimeout(timer);
    }
  },
};

function rowToConfigView(row: SecurityAlertChannelsRow | null): SecurityAlertConfigView {
  return {
    minSeverity:
      row?.min_severity === 'critical' || row?.min_severity === 'medium'
        ? row.min_severity
        : 'high',
    cooldownSeconds: row?.cooldown_seconds ?? 120,
    burstThreshold: row?.burst_threshold ?? 5,
    burstWindowSeconds: row?.burst_window_seconds ?? 300,
    telegram: {
      enabled: row?.telegram_enabled === 1,
      chatId: row?.telegram_chat_id ?? '',
      hasBotToken: Boolean(row?.telegram_bot_token_enc),
      botTokenHint: row?.telegram_bot_token_hint ?? null,
      lastTestAt: row?.last_telegram_test_at ?? null,
      lastTestStatus: row?.last_telegram_test_status ?? null,
      lastTestMessage: row?.last_telegram_test_message ?? null,
    },
    whatsapp: {
      enabled: row?.whatsapp_enabled === 1,
      phoneNumberId: row?.whatsapp_phone_number_id ?? '',
      recipientPhone: row?.whatsapp_recipient_phone ?? '',
      templateName: row?.whatsapp_template_name ?? '',
      hasAccessToken: Boolean(row?.whatsapp_access_token_enc),
      accessTokenHint: row?.whatsapp_access_token_hint ?? null,
      lastTestAt: row?.last_whatsapp_test_at ?? null,
      lastTestStatus: row?.last_whatsapp_test_status ?? null,
      lastTestMessage: row?.last_whatsapp_test_message ?? null,
    },
    webhook: {
      enabled: row?.webhook_enabled === 1,
      url: row?.webhook_url ?? '',
      hasSecret: Boolean(row?.webhook_secret_enc),
      secretHint: row?.webhook_secret_hint ?? null,
      lastTestAt: row?.last_webhook_test_at ?? null,
      lastTestStatus: row?.last_webhook_test_status ?? null,
      lastTestMessage: row?.last_webhook_test_message ?? null,
    },
    updatedAt: row?.updated_at ?? null,
  };
}

async function readConfigRow(db: D1Database): Promise<SecurityAlertChannelsRow | null> {
  try {
    return await db
      .prepare('SELECT * FROM security_alert_channels WHERE id = ? LIMIT 1')
      .bind('default')
      .first<SecurityAlertChannelsRow>();
  } catch {
    return null;
  }
}

export async function getAdminSecurityAlertConfig(
  env: EnvBindings,
): Promise<{ config: SecurityAlertConfigView }> {
  const row = await readConfigRow(env.DB);
  return { config: rowToConfigView(row) };
}

export async function updateAdminSecurityAlertConfig(
  env: EnvBindings,
  adminUserId: string,
  input: UpdateSecurityAlertConfigInput,
): Promise<SecurityAlertConfigView> {
  const existing = await readConfigRow(env.DB);
  const encKey = resolveDocsEncryptionKey(env);

  const minSeverity: SecurityAlertSeverity =
    input.minSeverity === 'critical' ||
    input.minSeverity === 'high' ||
    input.minSeverity === 'medium'
      ? input.minSeverity
      : existing?.min_severity === 'critical' || existing?.min_severity === 'medium'
        ? existing.min_severity
        : 'high';

  const cooldownSeconds =
    input.cooldownSeconds !== undefined
      ? Math.floor(Number(input.cooldownSeconds))
      : (existing?.cooldown_seconds ?? 120);
  if (!Number.isFinite(cooldownSeconds) || cooldownSeconds < 10 || cooldownSeconds > 3600) {
    throw new AppError(400, 'VALIDATION_ERROR', 'Le délai anti-spam doit être entre 10 et 3600 secondes.');
  }

  const burstThreshold =
    input.burstThreshold !== undefined
      ? Math.floor(Number(input.burstThreshold))
      : (existing?.burst_threshold ?? 5);
  if (!Number.isFinite(burstThreshold) || burstThreshold < 2 || burstThreshold > 100) {
    throw new AppError(400, 'VALIDATION_ERROR', 'Le seuil de rafale doit être entre 2 et 100.');
  }

  const burstWindowSeconds =
    input.burstWindowSeconds !== undefined
      ? Math.floor(Number(input.burstWindowSeconds))
      : (existing?.burst_window_seconds ?? 300);
  if (!Number.isFinite(burstWindowSeconds) || burstWindowSeconds < 60 || burstWindowSeconds > 3600) {
    throw new AppError(
      400,
      'VALIDATION_ERROR',
      'La fenêtre de détection de rafale doit être entre 60 et 3600 secondes.',
    );
  }

  // Telegram
  const telegramEnabled =
    input.telegram?.enabled !== undefined
      ? Boolean(input.telegram.enabled)
      : existing?.telegram_enabled === 1;
  const rawTelegramChatId =
    input.telegram?.chatId !== undefined
      ? input.telegram.chatId.trim()
      : (existing?.telegram_chat_id ?? '');
  const telegramChatId = rawTelegramChatId ? validateTelegramChatId(rawTelegramChatId) : null;

  let telegramBotTokenEnc = existing?.telegram_bot_token_enc ?? null;
  let telegramBotTokenHint = existing?.telegram_bot_token_hint ?? null;
  if (input.telegram?.clearBotToken) {
    telegramBotTokenEnc = null;
    telegramBotTokenHint = null;
  } else if (typeof input.telegram?.botToken === 'string' && input.telegram.botToken.trim().length > 0) {
    const validToken = validateTelegramBotToken(input.telegram.botToken);
    telegramBotTokenEnc = await encryptTotpSecret(validToken, encKey);
    telegramBotTokenHint = maskSecretHint(validToken);
  }
  if (telegramEnabled && (!telegramChatId || !telegramBotTokenEnc)) {
    throw new AppError(
      400,
      'VALIDATION_ERROR',
      'Pour activer Telegram, renseignez le Chat ID et le jeton du bot.',
    );
  }

  // WhatsApp (Meta Cloud API)
  const whatsappEnabled =
    input.whatsapp?.enabled !== undefined
      ? Boolean(input.whatsapp.enabled)
      : existing?.whatsapp_enabled === 1;
  const rawWaPhoneId =
    input.whatsapp?.phoneNumberId !== undefined
      ? input.whatsapp.phoneNumberId.trim()
      : (existing?.whatsapp_phone_number_id ?? '');
  const whatsappPhoneNumberId = rawWaPhoneId ? validateWhatsAppPhoneNumberId(rawWaPhoneId) : null;

  const rawWaRecipient =
    input.whatsapp?.recipientPhone !== undefined
      ? input.whatsapp.recipientPhone.trim()
      : (existing?.whatsapp_recipient_phone ?? '');
  const whatsappRecipientPhone = rawWaRecipient
    ? validateWhatsAppRecipientPhone(rawWaRecipient)
    : null;

  const rawWaTemplate =
    input.whatsapp?.templateName !== undefined
      ? input.whatsapp.templateName.trim()
      : (existing?.whatsapp_template_name ?? '');
  const whatsappTemplateName = rawWaTemplate ? validateWhatsAppTemplateName(rawWaTemplate) : null;

  let whatsappAccessTokenEnc = existing?.whatsapp_access_token_enc ?? null;
  let whatsappAccessTokenHint = existing?.whatsapp_access_token_hint ?? null;
  if (input.whatsapp?.clearAccessToken) {
    whatsappAccessTokenEnc = null;
    whatsappAccessTokenHint = null;
  } else if (
    typeof input.whatsapp?.accessToken === 'string' &&
    input.whatsapp.accessToken.trim().length > 0
  ) {
    const cleanToken = input.whatsapp.accessToken.trim();
    if (cleanToken.length < 20 || cleanToken.length > 512) {
      throw new AppError(400, 'VALIDATION_ERROR', 'Jeton d’accès WhatsApp Cloud API invalide.');
    }
    whatsappAccessTokenEnc = await encryptTotpSecret(cleanToken, encKey);
    whatsappAccessTokenHint = maskSecretHint(cleanToken);
  }
  if (whatsappEnabled && (!whatsappPhoneNumberId || !whatsappRecipientPhone || !whatsappAccessTokenEnc)) {
    throw new AppError(
      400,
      'VALIDATION_ERROR',
      'Pour activer WhatsApp, renseignez le Phone Number ID, le numéro destinataire et le jeton Meta Cloud API.',
    );
  }

  // Webhook SOAR HMAC
  const webhookEnabled =
    input.webhook?.enabled !== undefined
      ? Boolean(input.webhook.enabled)
      : existing?.webhook_enabled === 1;
  const rawWebhookUrl =
    input.webhook?.url !== undefined ? input.webhook.url.trim() : (existing?.webhook_url ?? '');
  const webhookUrl = rawWebhookUrl ? validateSoarWebhookUrl(rawWebhookUrl) : null;

  let webhookSecretEnc = existing?.webhook_secret_enc ?? null;
  let webhookSecretHint = existing?.webhook_secret_hint ?? null;
  if (input.webhook?.clearSecret) {
    webhookSecretEnc = null;
    webhookSecretHint = null;
  } else if (typeof input.webhook?.secret === 'string' && input.webhook.secret.trim().length > 0) {
    const cleanSecret = input.webhook.secret.trim();
    if (cleanSecret.length < 16 || cleanSecret.length > 256) {
      throw new AppError(
        400,
        'VALIDATION_ERROR',
        'Le secret HMAC du webhook SOAR doit contenir au moins 16 caractères.',
      );
    }
    webhookSecretEnc = await encryptTotpSecret(cleanSecret, encKey);
    webhookSecretHint = maskSecretHint(cleanSecret);
  }
  if (webhookEnabled && (!webhookUrl || !webhookSecretEnc)) {
    throw new AppError(
      400,
      'VALIDATION_ERROR',
      'Pour activer le webhook SOAR, renseignez une URL HTTPS publique et un secret HMAC (16+ car.).',
    );
  }

  const nowIso = new Date().toISOString();
  await env.DB.prepare(
    `INSERT INTO security_alert_channels (
       id, min_severity, cooldown_seconds, burst_threshold, burst_window_seconds,
       telegram_enabled, telegram_chat_id, telegram_bot_token_enc, telegram_bot_token_hint,
       whatsapp_enabled, whatsapp_phone_number_id, whatsapp_recipient_phone, whatsapp_template_name,
       whatsapp_access_token_enc, whatsapp_access_token_hint,
       webhook_enabled, webhook_url, webhook_secret_enc, webhook_secret_hint,
       updated_by, updated_at
     )
     VALUES ('default', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET
       min_severity = excluded.min_severity,
       cooldown_seconds = excluded.cooldown_seconds,
       burst_threshold = excluded.burst_threshold,
       burst_window_seconds = excluded.burst_window_seconds,
       telegram_enabled = excluded.telegram_enabled,
       telegram_chat_id = excluded.telegram_chat_id,
       telegram_bot_token_enc = excluded.telegram_bot_token_enc,
       telegram_bot_token_hint = excluded.telegram_bot_token_hint,
       whatsapp_enabled = excluded.whatsapp_enabled,
       whatsapp_phone_number_id = excluded.whatsapp_phone_number_id,
       whatsapp_recipient_phone = excluded.whatsapp_recipient_phone,
       whatsapp_template_name = excluded.whatsapp_template_name,
       whatsapp_access_token_enc = excluded.whatsapp_access_token_enc,
       whatsapp_access_token_hint = excluded.whatsapp_access_token_hint,
       webhook_enabled = excluded.webhook_enabled,
       webhook_url = excluded.webhook_url,
       webhook_secret_enc = excluded.webhook_secret_enc,
       webhook_secret_hint = excluded.webhook_secret_hint,
       updated_by = excluded.updated_by,
       updated_at = excluded.updated_at`,
  )
    .bind(
      minSeverity,
      cooldownSeconds,
      burstThreshold,
      burstWindowSeconds,
      telegramEnabled ? 1 : 0,
      telegramChatId,
      telegramBotTokenEnc,
      telegramBotTokenHint,
      whatsappEnabled ? 1 : 0,
      whatsappPhoneNumberId,
      whatsappRecipientPhone,
      whatsappTemplateName,
      whatsappAccessTokenEnc,
      whatsappAccessTokenHint,
      webhookEnabled ? 1 : 0,
      webhookUrl,
      webhookSecretEnc,
      webhookSecretHint,
      adminUserId,
      nowIso,
    )
    .run();

  await recordAdminAuditLog(env.DB, {
    adminId: adminUserId,
    action: 'security_alert_channels_updated',
    targetType: 'security_alert_channels',
    targetId: 'default',
    details: {
      minSeverity,
      cooldownSeconds,
      burstThreshold,
      telegramEnabled,
      whatsappEnabled,
      webhookEnabled,
    },
  });

  const updated = await readConfigRow(env.DB);
  return rowToConfigView(updated);
}

function buildAlertMessageText(payload: {
  appName: string;
  environment: string;
  severity: SecurityAlertSeverity;
  surface: SecurityAlertSurface;
  eventType: string;
  title: string;
  ipAddress: string | null;
  occurrencesInWindow: number;
  burstEscalated: boolean;
  requestId: string | null;
  details: Record<string, string | number | boolean>;
  timestampIso: string;
}): string {
  const badge =
    payload.severity === 'critical'
      ? '🚨 ALERTE CRITIQUE'
      : payload.severity === 'high'
        ? '⚠️ ALERTE ÉLEVÉE'
        : 'ℹ️ ALERTE SÉCURITÉ';
  const lines = [
    `${badge} — ${payload.appName} (${payload.environment})`,
    `Côté touché : ${SURFACE_LABELS[payload.surface]}`,
    `Incident : ${payload.title}`,
    `Code : ${payload.eventType}`,
    `IP source : ${payload.ipAddress || 'inconnue'}`,
  ];
  if (payload.occurrencesInWindow > 1 || payload.burstEscalated) {
    lines.push(
      `Fréquence : ${payload.occurrencesInWindow} occurrences récentes${payload.burstEscalated ? ' (RAFALE DÉTECTÉE)' : ''}`,
    );
  }
  const detailEntries = Object.entries(payload.details);
  if (detailEntries.length > 0) {
    const compact = detailEntries.map(([k, v]) => `${k}=${String(v)}`).join(', ');
    lines.push(`Détails (DLP) : ${redactSensitiveText(compact, 220)}`);
  }
  if (payload.requestId) {
    lines.push(`Requête : ${payload.requestId}`);
  }
  lines.push(`Date UTC : ${payload.timestampIso}`);
  return lines.join('\n');
}

async function sendViaTelegram(
  transport: SecurityAlertTransport,
  botToken: string,
  chatId: string,
  text: string,
): Promise<SecurityAlertTransportResponse> {
  return transport.send({
    channel: 'telegram',
    url: `https://api.telegram.org/bot${botToken}/sendMessage`,
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      chat_id: chatId,
      text,
      disable_web_page_preview: true,
    }),
  });
}

async function sendViaWhatsApp(
  transport: SecurityAlertTransport,
  phoneNumberId: string,
  accessToken: string,
  recipientPhone: string,
  templateName: string | null,
  text: string,
): Promise<SecurityAlertTransportResponse> {
  const payload = templateName
    ? {
        messaging_product: 'whatsapp',
        to: recipientPhone,
        type: 'template',
        template: {
          name: templateName,
          language: { code: 'fr' },
          components: [
            {
              type: 'body',
              parameters: [{ type: 'text', text: text.slice(0, 900) }],
            },
          ],
        },
      }
    : {
        messaging_product: 'whatsapp',
        to: recipientPhone,
        type: 'text',
        text: {
          preview_url: false,
          body: text.slice(0, 3500),
        },
      };

  return transport.send({
    channel: 'whatsapp',
    url: `https://graph.facebook.com/v21.0/${phoneNumberId}/messages`,
    method: 'POST',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(payload),
  });
}

async function sendViaSoarWebhook(
  transport: SecurityAlertTransport,
  webhookUrl: string,
  webhookSecret: string,
  structuredPayload: Record<string, unknown>,
): Promise<SecurityAlertTransportResponse> {
  const timestampSec = Math.floor(Date.now() / 1000);
  const bodyJson = JSON.stringify(structuredPayload);
  const signature = await signSoarWebhookPayload(webhookSecret, timestampSec, bodyJson);

  return transport.send({
    channel: 'webhook',
    url: webhookUrl,
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-NRISA-Alert-Timestamp': String(timestampSec),
      'X-NRISA-Alert-Signature': signature,
    },
    body: bodyJson,
  });
}

async function recordDelivery(
  db: D1Database,
  params: {
    eventType: string;
    severity: SecurityAlertSeverity;
    surface: SecurityAlertSurface;
    channel: SecurityAlertChannel;
    status: 'sent' | 'failed' | 'throttled';
    ipAddress: string | null;
    requestId: string | null;
    occurrencesInWindow: number;
    summary: string;
    httpStatus: number | null;
    errorMessage: string | null;
  },
): Promise<void> {
  await db
    .prepare(
      `INSERT INTO security_alert_deliveries (
         id, event_type, severity, surface, channel, status,
         ip_address, request_id, occurrences_in_window, summary,
         http_status, error_message, created_at
       )
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(
      crypto.randomUUID(),
      params.eventType,
      params.severity,
      params.surface,
      params.channel,
      params.status,
      params.ipAddress,
      params.requestId,
      params.occurrencesInWindow,
      params.summary.slice(0, 300),
      params.httpStatus,
      params.errorMessage ? redactSensitiveText(params.errorMessage, 240) : null,
      new Date().toISOString(),
    )
    .run();
}

async function countRecentOccurrences(
  db: D1Database,
  eventType: string,
  ipAddress: string | null,
  windowSeconds: number,
): Promise<number> {
  if (!ipAddress) return 1;
  const cutoffIso = new Date(Date.now() - windowSeconds * 1000).toISOString();
  const row = await db
    .prepare(
      `SELECT COUNT(*) AS cnt
       FROM security_logs
       WHERE event_type = ? AND ip_address = ? AND datetime(created_at) >= datetime(?)`,
    )
    .bind(eventType, ipAddress, cutoffIso)
    .first<{ cnt: number }>();
  return Math.max(1, Number(row?.cnt ?? 1));
}

async function isChannelThrottled(
  db: D1Database,
  eventType: string,
  ipAddress: string | null,
  channel: SecurityAlertChannel,
  cooldownSeconds: number,
): Promise<boolean> {
  const cutoffIso = new Date(Date.now() - cooldownSeconds * 1000).toISOString();
  const row = ipAddress
    ? await db
        .prepare(
          `SELECT id FROM security_alert_deliveries
           WHERE event_type = ? AND ip_address = ? AND channel = ?
             AND status = 'sent' AND datetime(created_at) >= datetime(?)
           LIMIT 1`,
        )
        .bind(eventType, ipAddress, channel, cutoffIso)
        .first<{ id: string }>()
    : await db
        .prepare(
          `SELECT id FROM security_alert_deliveries
           WHERE event_type = ? AND ip_address IS NULL AND channel = ?
             AND status = 'sent' AND datetime(created_at) >= datetime(?)
           LIMIT 1`,
        )
        .bind(eventType, channel, cutoffIso)
        .first<{ id: string }>();
  return Boolean(row);
}

/**
 * Évalue un événement de sécurité, applique la détection de rafale, le sas DLP,
 * le cooldown anti-spam, puis distribue les alertes sur les canaux activés.
 * Ne lève jamais d'erreur vers l'appelant (fail-safe).
 */
export async function dispatchSecurityIncidentAlert(
  env: EnvBindings,
  incident: SecurityIncidentInput,
  options?: { transport?: SecurityAlertTransport },
): Promise<void> {
  try {
    const rule = classifySecurityEvent(incident.eventType);
    if (!rule && !incident.forceSeverity) {
      return;
    }

    const row = await readConfigRow(env.DB);
    if (!row) return;

    const anyEnabled =
      row.telegram_enabled === 1 || row.whatsapp_enabled === 1 || row.webhook_enabled === 1;
    if (!anyEnabled) return;

    const occurrences = await countRecentOccurrences(
      env.DB,
      incident.eventType,
      incident.ipAddress,
      row.burst_window_seconds,
    );
    const burstEscalated = occurrences >= row.burst_threshold;

    let effectiveSeverity: SecurityAlertSeverity =
      incident.forceSeverity ?? rule?.severity ?? 'medium';
    if (burstEscalated) {
      effectiveSeverity = 'critical';
    }

    const minSeverity: SecurityAlertSeverity =
      row.min_severity === 'critical' || row.min_severity === 'medium'
        ? row.min_severity
        : 'high';
    if (SEVERITY_RANK[effectiveSeverity] < SEVERITY_RANK[minSeverity]) {
      return;
    }

    const surface: SecurityAlertSurface = rule?.surface ?? 'system';
    const title = incident.customSummary || rule?.title || incident.eventType;
    const sanitizedDetails = sanitizeAlertDetails(incident.details);
    const timestampIso = new Date().toISOString();
    const appName = env.APP_NAME || 'NRISA';
    const environment = env.ENVIRONMENT || 'development';
    const messageText = buildAlertMessageText({
      appName,
      environment,
      severity: effectiveSeverity,
      surface,
      eventType: incident.eventType,
      title,
      ipAddress: incident.ipAddress,
      occurrencesInWindow: occurrences,
      burstEscalated,
      requestId: incident.requestId ?? null,
      details: sanitizedDetails,
      timestampIso,
    });

    const structuredSoarPayload = {
      schemaVersion: '1.0',
      service: appName,
      environment,
      eventType: incident.eventType,
      severity: effectiveSeverity,
      surface,
      title,
      ipAddress: incident.ipAddress,
      occurrencesInWindow: occurrences,
      burstEscalated,
      requestId: incident.requestId ?? null,
      details: sanitizedDetails,
      timestamp: timestampIso,
    };

    const transport = options?.transport ?? getDbAlertRuntime(env.DB)?.transport ?? defaultHttpTransport;
    const encKey = resolveDocsEncryptionKey(env);

    const tasks: Array<Promise<void>> = [];

    if (row.telegram_enabled === 1 && row.telegram_chat_id && row.telegram_bot_token_enc) {
      tasks.push(
        (async () => {
          const throttled = await isChannelThrottled(
            env.DB,
            incident.eventType,
            incident.ipAddress,
            'telegram',
            row.cooldown_seconds,
          );
          if (throttled) {
            await recordDelivery(env.DB, {
              eventType: incident.eventType,
              severity: effectiveSeverity,
              surface,
              channel: 'telegram',
              status: 'throttled',
              ipAddress: incident.ipAddress,
              requestId: incident.requestId ?? null,
              occurrencesInWindow: occurrences,
              summary: title,
              httpStatus: null,
              errorMessage: 'Regroupé par la fenêtre anti-spam (cooldown).',
            });
            return;
          }

          try {
            const botToken = await decryptTotpSecret(row.telegram_bot_token_enc!, encKey);
            if (!botToken) {
              throw new Error('Impossible de déchiffrer le jeton Bot Telegram.');
            }
            const res = await sendViaTelegram(transport, botToken, row.telegram_chat_id!, messageText);
            await recordDelivery(env.DB, {
              eventType: incident.eventType,
              severity: effectiveSeverity,
              surface,
              channel: 'telegram',
              status: res.ok ? 'sent' : 'failed',
              ipAddress: incident.ipAddress,
              requestId: incident.requestId ?? null,
              occurrencesInWindow: occurrences,
              summary: title,
              httpStatus: res.status,
              errorMessage: res.ok ? null : `Telegram HTTP ${res.status}`,
            });
          } catch (err) {
            await recordDelivery(env.DB, {
              eventType: incident.eventType,
              severity: effectiveSeverity,
              surface,
              channel: 'telegram',
              status: 'failed',
              ipAddress: incident.ipAddress,
              requestId: incident.requestId ?? null,
              occurrencesInWindow: occurrences,
              summary: title,
              httpStatus: null,
              errorMessage: err instanceof Error ? err.message : 'Erreur réseau Telegram',
            });
          }
        })(),
      );
    }

    if (
      row.whatsapp_enabled === 1 &&
      row.whatsapp_phone_number_id &&
      row.whatsapp_recipient_phone &&
      row.whatsapp_access_token_enc
    ) {
      tasks.push(
        (async () => {
          const throttled = await isChannelThrottled(
            env.DB,
            incident.eventType,
            incident.ipAddress,
            'whatsapp',
            row.cooldown_seconds,
          );
          if (throttled) {
            await recordDelivery(env.DB, {
              eventType: incident.eventType,
              severity: effectiveSeverity,
              surface,
              channel: 'whatsapp',
              status: 'throttled',
              ipAddress: incident.ipAddress,
              requestId: incident.requestId ?? null,
              occurrencesInWindow: occurrences,
              summary: title,
              httpStatus: null,
              errorMessage: 'Regroupé par la fenêtre anti-spam (cooldown).',
            });
            return;
          }

          try {
            const accessToken = await decryptTotpSecret(row.whatsapp_access_token_enc!, encKey);
            if (!accessToken) {
              throw new Error('Impossible de déchiffrer le jeton WhatsApp Meta.');
            }
            const res = await sendViaWhatsApp(
              transport,
              row.whatsapp_phone_number_id!,
              accessToken,
              row.whatsapp_recipient_phone!,
              row.whatsapp_template_name,
              messageText,
            );
            await recordDelivery(env.DB, {
              eventType: incident.eventType,
              severity: effectiveSeverity,
              surface,
              channel: 'whatsapp',
              status: res.ok ? 'sent' : 'failed',
              ipAddress: incident.ipAddress,
              requestId: incident.requestId ?? null,
              occurrencesInWindow: occurrences,
              summary: title,
              httpStatus: res.status,
              errorMessage: res.ok ? null : `WhatsApp Cloud API HTTP ${res.status}`,
            });
          } catch (err) {
            await recordDelivery(env.DB, {
              eventType: incident.eventType,
              severity: effectiveSeverity,
              surface,
              channel: 'whatsapp',
              status: 'failed',
              ipAddress: incident.ipAddress,
              requestId: incident.requestId ?? null,
              occurrencesInWindow: occurrences,
              summary: title,
              httpStatus: null,
              errorMessage: err instanceof Error ? err.message : 'Erreur réseau WhatsApp',
            });
          }
        })(),
      );
    }

    if (row.webhook_enabled === 1 && row.webhook_url && row.webhook_secret_enc) {
      tasks.push(
        (async () => {
          const throttled = await isChannelThrottled(
            env.DB,
            incident.eventType,
            incident.ipAddress,
            'webhook',
            row.cooldown_seconds,
          );
          if (throttled) {
            await recordDelivery(env.DB, {
              eventType: incident.eventType,
              severity: effectiveSeverity,
              surface,
              channel: 'webhook',
              status: 'throttled',
              ipAddress: incident.ipAddress,
              requestId: incident.requestId ?? null,
              occurrencesInWindow: occurrences,
              summary: title,
              httpStatus: null,
              errorMessage: 'Regroupé par la fenêtre anti-spam (cooldown).',
            });
            return;
          }

          try {
            const secret = await decryptTotpSecret(row.webhook_secret_enc!, encKey);
            if (!secret) {
              throw new Error('Impossible de déchiffrer le secret HMAC SOAR.');
            }
            const res = await sendViaSoarWebhook(
              transport,
              row.webhook_url!,
              secret,
              structuredSoarPayload,
            );
            await recordDelivery(env.DB, {
              eventType: incident.eventType,
              severity: effectiveSeverity,
              surface,
              channel: 'webhook',
              status: res.ok ? 'sent' : 'failed',
              ipAddress: incident.ipAddress,
              requestId: incident.requestId ?? null,
              occurrencesInWindow: occurrences,
              summary: title,
              httpStatus: res.status,
              errorMessage: res.ok ? null : `Webhook SOAR HTTP ${res.status}`,
            });
          } catch (err) {
            await recordDelivery(env.DB, {
              eventType: incident.eventType,
              severity: effectiveSeverity,
              surface,
              channel: 'webhook',
              status: 'failed',
              ipAddress: incident.ipAddress,
              requestId: incident.requestId ?? null,
              occurrencesInWindow: occurrences,
              summary: title,
              httpStatus: null,
              errorMessage: err instanceof Error ? err.message : 'Erreur réseau Webhook SOAR',
            });
          }
        })(),
      );
    }

    await Promise.all(tasks);
  } catch {
    // Ne jamais interrompre le flux applicatif principal
  }
}

export async function testSecurityAlertChannel(
  env: EnvBindings,
  adminUserId: string,
  requestId: string,
  channel: SecurityAlertChannel,
  options?: { transport?: SecurityAlertTransport },
): Promise<TestSecurityAlertResult> {
  if (channel !== 'telegram' && channel !== 'whatsapp' && channel !== 'webhook') {
    throw new AppError(400, 'VALIDATION_ERROR', 'Canal d’alerte invalide.');
  }

  const row = await readConfigRow(env.DB);
  if (!row) {
    throw new AppError(
      400,
      'ALERT_CHANNEL_NOT_CONFIGURED',
      'Veuillez d’abord enregistrer la configuration du canal avant de lancer un test.',
    );
  }

  const encKey = resolveDocsEncryptionKey(env);
  const transport = options?.transport ?? getDbAlertRuntime(env.DB)?.transport ?? defaultHttpTransport;
  const testedAt = new Date().toISOString();
  const appName = env.APP_NAME || 'NRISA';
  const environment = env.ENVIRONMENT || 'development';
  const summary = `Alerte test de sécurité (${channel.toUpperCase()})`;
  const testText = buildAlertMessageText({
    appName,
    environment,
    severity: 'high',
    surface: 'admin',
    eventType: 'security_alert_channel_test',
    title: summary,
    ipAddress: null,
    occurrencesInWindow: 1,
    burstEscalated: false,
    requestId,
    details: { triggeredBy: 'super_admin', test: true },
    timestampIso: testedAt,
  });

  let ok = false;
  let httpStatus: number | null = null;
  let message = '';

  try {
    if (channel === 'telegram') {
      if (!row.telegram_chat_id || !row.telegram_bot_token_enc) {
        throw new AppError(
          400,
          'ALERT_CHANNEL_NOT_CONFIGURED',
          'Configurez le Chat ID et le jeton du bot Telegram avant de tester.',
        );
      }
      const token = await decryptTotpSecret(row.telegram_bot_token_enc, encKey);
      if (!token) {
        throw new AppError(500, 'DECRYPT_FAILED', 'Impossible de déchiffrer le jeton Bot Telegram.');
      }
      const res = await sendViaTelegram(transport, token, row.telegram_chat_id, testText);
      ok = res.ok;
      httpStatus = res.status;
      message = res.ok
        ? 'Alerte test envoyée avec succès sur Telegram.'
        : `Échec Telegram (HTTP ${res.status}). Vérifiez le jeton bot et que vous avez démarré une conversation (/start) avec le bot.`;
    } else if (channel === 'whatsapp') {
      if (
        !row.whatsapp_phone_number_id ||
        !row.whatsapp_recipient_phone ||
        !row.whatsapp_access_token_enc
      ) {
        throw new AppError(
          400,
          'ALERT_CHANNEL_NOT_CONFIGURED',
          'Configurez le Phone Number ID, le destinataire et le jeton WhatsApp Meta avant de tester.',
        );
      }
      const token = await decryptTotpSecret(row.whatsapp_access_token_enc, encKey);
      if (!token) {
        throw new AppError(500, 'DECRYPT_FAILED', 'Impossible de déchiffrer le jeton WhatsApp Meta.');
      }
      const res = await sendViaWhatsApp(
        transport,
        row.whatsapp_phone_number_id,
        token,
        row.whatsapp_recipient_phone,
        row.whatsapp_template_name,
        testText,
      );
      ok = res.ok;
      httpStatus = res.status;
      message = res.ok
        ? 'Alerte test envoyée avec succès via WhatsApp Cloud API.'
        : `Échec WhatsApp Cloud API (HTTP ${res.status}). Vérifiez le jeton Meta, le Phone Number ID et le modèle approuvé.`;
    } else {
      if (!row.webhook_url || !row.webhook_secret_enc) {
        throw new AppError(
          400,
          'ALERT_CHANNEL_NOT_CONFIGURED',
          'Configurez l’URL HTTPS et le secret HMAC du webhook SOAR avant de tester.',
        );
      }
      const secret = await decryptTotpSecret(row.webhook_secret_enc, encKey);
      if (!secret) {
        throw new AppError(500, 'DECRYPT_FAILED', 'Impossible de déchiffrer le secret HMAC SOAR.');
      }
      const res = await sendViaSoarWebhook(transport, row.webhook_url, secret, {
        schemaVersion: '1.0',
        service: appName,
        environment,
        eventType: 'security_alert_channel_test',
        severity: 'high',
        surface: 'admin',
        title: summary,
        ipAddress: null,
        occurrencesInWindow: 1,
        burstEscalated: false,
        requestId,
        details: { test: true },
        timestamp: testedAt,
      });
      ok = res.ok;
      httpStatus = res.status;
      message = res.ok
        ? `Webhook SOAR signé HMAC accepté (HTTP ${res.status}).`
        : `Le webhook SOAR a répondu HTTP ${res.status}. Vérifiez l’authentification HMAC côté n8n.`;
    }
  } catch (err) {
    if (err instanceof AppError) throw err;
    ok = false;
    httpStatus = null;
    message = `Erreur réseau lors du test ${channel} : ${err instanceof Error ? err.message : 'inconnue'}`;
  }

  const statusText = ok ? 'ok' : 'failed';
  if (channel === 'telegram') {
    await env.DB.prepare(
      `UPDATE security_alert_channels
       SET last_telegram_test_at = ?, last_telegram_test_status = ?, last_telegram_test_message = ?
       WHERE id = 'default'`,
    )
      .bind(testedAt, statusText, message)
      .run();
  } else if (channel === 'whatsapp') {
    await env.DB.prepare(
      `UPDATE security_alert_channels
       SET last_whatsapp_test_at = ?, last_whatsapp_test_status = ?, last_whatsapp_test_message = ?
       WHERE id = 'default'`,
    )
      .bind(testedAt, statusText, message)
      .run();
  } else {
    await env.DB.prepare(
      `UPDATE security_alert_channels
       SET last_webhook_test_at = ?, last_webhook_test_status = ?, last_webhook_test_message = ?
       WHERE id = 'default'`,
    )
      .bind(testedAt, statusText, message)
      .run();
  }

  await recordDelivery(env.DB, {
    eventType: 'security_alert_channel_test',
    severity: 'high',
    surface: 'admin',
    channel,
    status: ok ? 'sent' : 'failed',
    ipAddress: null,
    requestId,
    occurrencesInWindow: 1,
    summary,
    httpStatus,
    errorMessage: ok ? null : message,
  });

  await recordAdminAuditLog(env.DB, {
    adminId: adminUserId,
    action: 'security_alert_channel_tested',
    targetType: 'security_alert_channels',
    targetId: channel,
    details: { channel, ok, httpStatus },
  });

  return { channel, ok, httpStatus, message, testedAt };
}

export async function listAdminSecurityAlertDeliveries(
  env: EnvBindings,
  query: {
    channel?: string;
    status?: string;
    severity?: string;
    limit?: number;
    offset?: number;
  },
): Promise<{
  items: SecurityAlertDeliveryItem[];
  total: number;
  limit: number;
  offset: number;
}> {
  const limit = Math.min(Math.max(1, Number(query.limit) || 25), 100);
  const offset = Math.max(0, Number(query.offset) || 0);
  const conditions: string[] = [];
  const bindings: unknown[] = [];

  if (query.channel === 'telegram' || query.channel === 'whatsapp' || query.channel === 'webhook') {
    conditions.push('channel = ?');
    bindings.push(query.channel);
  }
  if (query.status === 'sent' || query.status === 'failed' || query.status === 'throttled') {
    conditions.push('status = ?');
    bindings.push(query.status);
  }
  if (query.severity === 'critical' || query.severity === 'high' || query.severity === 'medium') {
    conditions.push('severity = ?');
    bindings.push(query.severity);
  }

  const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
  const countRow = await env.DB.prepare(
    `SELECT COUNT(*) AS total FROM security_alert_deliveries ${whereClause}`,
  )
    .bind(...bindings)
    .first<{ total: number }>();

  const rows = await env.DB.prepare(
    `SELECT * FROM security_alert_deliveries
     ${whereClause}
     ORDER BY created_at DESC
     LIMIT ? OFFSET ?`,
  )
    .bind(...bindings, limit, offset)
    .all<SecurityAlertDeliveryRow>();

  return {
    items: (rows.results ?? []).map((r) => ({
      id: r.id,
      eventType: r.event_type,
      severity:
        r.severity === 'critical' || r.severity === 'medium' ? r.severity : 'high',
      surface: r.surface,
      channel:
        r.channel === 'whatsapp' || r.channel === 'webhook' ? r.channel : 'telegram',
      status:
        r.status === 'failed' || r.status === 'throttled' ? r.status : 'sent',
      ipAddress: r.ip_address,
      requestId: r.request_id,
      occurrencesInWindow: r.occurrences_in_window,
      summary: r.summary,
      httpStatus: r.http_status,
      errorMessage: r.error_message,
      createdAt: r.created_at,
    })),
    total: Number(countRow?.total ?? 0),
    limit,
    offset,
  };
}
