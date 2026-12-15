import type { EnvBindings } from '../types/env';
import { recordAdminAuditLog } from './admin-audit';
import { AppError } from './errors';
import { Logger } from './logger';
import {
  generateSixDigitOtp,
  MockSmsProvider,
  type OtpPurpose,
  type SmsMessage,
  type SmsProvider,
} from './sms';
import { decryptTotpSecret, encryptTotpSecret } from './totp';
import { resolveDocsEncryptionKey } from '../middleware/auth';

export type OtpChannel = 'email' | 'sms';
export type RegistrationChannelMode = 'email' | 'sms' | 'both';

export type EmailOtpProviderCode =
  | 'mock'
  | 'gmail_apps_script'
  | 'brevo'
  | 'resend'
  | 'custom_http';

export type SmsOtpProviderCode =
  | 'mock'
  | 'twilio'
  | 'infobip'
  | 'orange_sms'
  | 'africastalking'
  | 'custom_http';

export interface EmailOtpMessage {
  to: string;
  subject: string;
  text: string;
  html: string;
  purpose: OtpPurpose | 'test';
}

export interface EmailOtpProvider {
  send(message: EmailOtpMessage): Promise<void>;
}

export interface EmailOtpCatalogEntry {
  code: EmailOtpProviderCode;
  name: string;
  description: string;
  defaultApiUrl: string;
  recommended?: boolean;
  requiresApiUrl: boolean;
  requiresApiKey: boolean;
  requiresFromAddress: boolean;
  apiKeyLabel: string;
}

export interface SmsOtpCatalogEntry {
  code: SmsOtpProviderCode;
  name: string;
  description: string;
  defaultApiUrl: string;
  requiresApiUrl: boolean;
  requiresAccountId: boolean;
  requiresApiKey: boolean;
  accountIdLabel?: string;
  apiKeyLabel: string;
}

export const GMAIL_APPS_SCRIPT_TEMPLATE = `function doPost(e) {
  var data = JSON.parse(e.postData.contents);
  var EXPECTED_SECRET = "REMPLACER_PAR_VOTRE_SECRET_NRISA";
  if (data.secret !== EXPECTED_SECRET) {
    return ContentService.createTextOutput(JSON.stringify({ ok: false, error: "unauthorized" }))
      .setMimeType(ContentService.MimeType.JSON);
  }
  MailApp.sendEmail({
    to: data.to,
    subject: data.subject,
    body: data.text,
    htmlBody: data.html,
    name: data.fromName || "NRISA"
  });
  return ContentService.createTextOutput(JSON.stringify({ ok: true }))
    .setMimeType(ContentService.MimeType.JSON);
}`;

export const EMAIL_OTP_PROVIDER_CATALOG: readonly EmailOtpCatalogEntry[] = [
  {
    code: 'gmail_apps_script',
    name: 'Gmail (Google Apps Script)',
    description:
      'Le plus simple et 100 % gratuit : collez un mini-script de 15 lignes dans script.google.com connecté à votre compte Gmail, sans carte bancaire ni configuration DNS.',
    defaultApiUrl: '',
    recommended: true,
    requiresApiUrl: true,
    requiresApiKey: true,
    requiresFromAddress: false,
    apiKeyLabel: 'Secret partagé (EXPECTED_SECRET)',
  },
  {
    code: 'brevo',
    name: 'Brevo (ex-Sendinblue)',
    description:
      'API transactionnelle professionnelle (jusqu’à 300 e-mails gratuits / jour), idéale pour la production avec votre adresse expéditrice vérifiée.',
    defaultApiUrl: 'https://api.brevo.com/v3/smtp/email',
    requiresApiUrl: false,
    requiresApiKey: true,
    requiresFromAddress: true,
    apiKeyLabel: 'Clé API Brevo (xkeysib-...)',
  },
  {
    code: 'resend',
    name: 'Resend',
    description:
      'API e-mail moderne (jusqu’à 3 000 e-mails gratuits / mois), configuration en une seule clé API.',
    defaultApiUrl: 'https://api.resend.com/emails',
    requiresApiUrl: false,
    requiresApiKey: true,
    requiresFromAddress: true,
    apiKeyLabel: 'Clé API Resend (re_...)',
  },
  {
    code: 'custom_http',
    name: 'Passerelle E-mail HTTP personnalisée',
    description:
      'Envoie une requête POST HTTPS JSON { to, subject, text, html, fromName, fromAddress } vers votre propre serveur ou relais SMTP.',
    defaultApiUrl: '',
    requiresApiUrl: true,
    requiresApiKey: false,
    requiresFromAddress: false,
    apiKeyLabel: 'Jeton Bearer (optionnel)',
  },
  {
    code: 'mock',
    name: 'Mode simulation / développement',
    description:
      'Aucun e-mail externe n’est envoyé ; utile pour les tests locaux sans connexion internet.',
    defaultApiUrl: '',
    requiresApiUrl: false,
    requiresApiKey: false,
    requiresFromAddress: false,
    apiKeyLabel: 'Non requis',
  },
];

export const SMS_OTP_PROVIDER_CATALOG: readonly SmsOtpCatalogEntry[] = [
  {
    code: 'twilio',
    name: 'Twilio SMS',
    description:
      'Fournisseur SMS international fiable compatible Burkina Faso & UEMOA (Account SID + Auth Token).',
    defaultApiUrl: '',
    requiresApiUrl: false,
    requiresAccountId: true,
    requiresApiKey: true,
    accountIdLabel: 'Account SID (AC...)',
    apiKeyLabel: 'Auth Token Twilio',
  },
  {
    code: 'infobip',
    name: 'Infobip SMS',
    description:
      'Passerelle SMS très utilisée en Afrique de l’Ouest (Burkina Faso, Côte d’Ivoire, Sénégal).',
    defaultApiUrl: 'https://api.infobip.com/sms/2/text/advanced',
    requiresApiUrl: false,
    requiresAccountId: false,
    requiresApiKey: true,
    apiKeyLabel: 'Clé API Infobip',
  },
  {
    code: 'orange_sms',
    name: 'Orange SMS API (Afrique)',
    description:
      'API officielle Orange Developer pour les envois SMS locaux en Afrique de l’Ouest.',
    defaultApiUrl: '',
    requiresApiUrl: true,
    requiresAccountId: false,
    requiresApiKey: true,
    apiKeyLabel: 'Jeton Bearer Orange',
  },
  {
    code: 'africastalking',
    name: "Africa's Talking SMS",
    description:
      'Passerelle SMS dédiée à l’Afrique (nom d’utilisateur + clé API).',
    defaultApiUrl: 'https://api.africastalking.com/version1/messaging',
    requiresApiUrl: false,
    requiresAccountId: true,
    requiresApiKey: true,
    accountIdLabel: "Nom d'utilisateur Africa's Talking",
    apiKeyLabel: "Clé API Africa's Talking",
  },
  {
    code: 'custom_http',
    name: 'Passerelle SMS HTTP personnalisée',
    description:
      'Envoie une requête POST HTTPS JSON { to, body, senderId, purpose } vers l’API de votre opérateur local.',
    defaultApiUrl: '',
    requiresApiUrl: true,
    requiresAccountId: false,
    requiresApiKey: false,
    apiKeyLabel: 'Jeton Bearer (optionnel)',
  },
  {
    code: 'mock',
    name: 'Mode simulation / développement',
    description:
      'Aucun SMS réel n’est facturé ; journalise uniquement la cible en local.',
    defaultApiUrl: '',
    requiresApiUrl: false,
    requiresAccountId: false,
    requiresApiKey: false,
    apiKeyLabel: 'Non requis',
  },
];

const VALID_MODES = new Set<RegistrationChannelMode>(['email', 'sms', 'both']);
const VALID_CHANNELS = new Set<OtpChannel>(['email', 'sms']);
const VALID_EMAIL_PROVIDERS = new Set<EmailOtpProviderCode>(
  EMAIL_OTP_PROVIDER_CATALOG.map((p) => p.code),
);
const VALID_SMS_PROVIDERS = new Set<SmsOtpProviderCode>(
  SMS_OTP_PROVIDER_CATALOG.map((p) => p.code),
);

interface OtpDeliveryConfigRow {
  id: string;
  registration_channel_mode: RegistrationChannelMode;
  default_channel: OtpChannel;
  email_enabled: number;
  email_provider: EmailOtpProviderCode;
  email_from_name: string;
  email_from_address: string | null;
  email_api_url: string | null;
  email_api_key_enc: string | null;
  email_api_key_hint: string | null;
  sms_enabled: number;
  sms_provider: SmsOtpProviderCode;
  sms_sender_id: string;
  sms_api_url: string | null;
  sms_account_id: string | null;
  sms_api_key_enc: string | null;
  sms_api_key_hint: string | null;
  last_email_test_at: string | null;
  last_email_test_status: string | null;
  last_email_test_message: string | null;
  last_sms_test_at: string | null;
  last_sms_test_status: string | null;
  last_sms_test_message: string | null;
  updated_by: string | null;
  updated_at: string;
}

export interface PublicOtpPolicy {
  configured: boolean;
  registrationChannelMode: RegistrationChannelMode;
  defaultChannel: OtpChannel;
  emailEnabled: boolean;
  smsEnabled: boolean;
}

export interface OtpProviderConfigView {
  configured: boolean;
  registrationChannelMode: RegistrationChannelMode;
  defaultChannel: OtpChannel;
  email: {
    enabled: boolean;
    provider: EmailOtpProviderCode;
    fromName: string;
    fromAddress: string;
    apiUrl: string;
    hasApiKey: boolean;
    apiKeyHint: string | null;
    lastTestAt: string | null;
    lastTestStatus: string | null;
    lastTestMessage: string | null;
  };
  sms: {
    enabled: boolean;
    provider: SmsOtpProviderCode;
    senderId: string;
    apiUrl: string;
    accountId: string;
    hasApiKey: boolean;
    apiKeyHint: string | null;
    lastTestAt: string | null;
    lastTestStatus: string | null;
    lastTestMessage: string | null;
  };
  updatedBy: string | null;
  updatedAt: string | null;
}

export interface UpdateOtpProviderInput {
  registrationChannelMode?: unknown;
  defaultChannel?: unknown;
  emailEnabled?: unknown;
  emailProvider?: unknown;
  emailFromName?: unknown;
  emailFromAddress?: unknown;
  emailApiUrl?: unknown;
  emailApiKey?: unknown;
  clearEmailApiKey?: unknown;
  smsEnabled?: unknown;
  smsProvider?: unknown;
  smsSenderId?: unknown;
  smsApiUrl?: unknown;
  smsAccountId?: unknown;
  smsApiKey?: unknown;
  clearSmsApiKey?: unknown;
}

export interface TestOtpDispatchInput {
  channel: unknown;
  destination: unknown;
}

const SIMPLE_EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const SIMPLE_PHONE_REGEX = /^\+[0-9]{8,15}$/;

function maskSecretHint(secret: string): string {
  const trimmed = secret.trim();
  if (trimmed.length <= 4) return '••••';
  return `••••${trimmed.slice(-4)}`;
}

function assertSafeEndpointUrl(rawUrl: string, env: EnvBindings, fieldLabel: string): string {
  const clean = rawUrl.trim();
  if (!clean) return '';
  let parsed: URL;
  try {
    parsed = new URL(clean);
  } catch {
    throw new AppError(400, 'VALIDATION_ERROR', `${fieldLabel} invalide (URL HTTPS requise).`);
  }

  const host = parsed.hostname.toLowerCase();
  const isLocalHost =
    host === 'localhost' ||
    host === '127.0.0.1' ||
    host === '::1' ||
    host.endsWith('.local') ||
    /^10\./.test(host) ||
    /^192\.168\./.test(host) ||
    /^172\.(1[6-9]|2\d|3[0-1])\./.test(host) ||
    /^169\.254\./.test(host);

  if (env.ENVIRONMENT !== 'development') {
    if (parsed.protocol !== 'https:') {
      throw new AppError(
        400,
        'VALIDATION_ERROR',
        `${fieldLabel} doit obligatoirement utiliser le protocole HTTPS.`,
      );
    }
    if (isLocalHost) {
      throw new AppError(
        400,
        'VALIDATION_ERROR',
        `${fieldLabel} ne peut pas cibler une adresse locale ou privée.`,
      );
    }
  } else if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new AppError(400, 'VALIDATION_ERROR', `${fieldLabel} doit utiliser HTTP ou HTTPS.`);
  }

  return clean;
}

async function loadOtpConfigRow(db: D1Database): Promise<OtpDeliveryConfigRow | null> {
  try {
    return await db
      .prepare('SELECT * FROM otp_delivery_configs WHERE id = ? LIMIT 1')
      .bind('default')
      .first<OtpDeliveryConfigRow>();
  } catch {
    return null;
  }
}

function formatConfigView(row: OtpDeliveryConfigRow | null): OtpProviderConfigView {
  if (!row) {
    return {
      configured: false,
      registrationChannelMode: 'both',
      defaultChannel: 'email',
      email: {
        enabled: true,
        provider: 'gmail_apps_script',
        fromName: 'NRISA',
        fromAddress: '',
        apiUrl: '',
        hasApiKey: false,
        apiKeyHint: null,
        lastTestAt: null,
        lastTestStatus: null,
        lastTestMessage: null,
      },
      sms: {
        enabled: true,
        provider: 'mock',
        senderId: 'NRISA',
        apiUrl: '',
        accountId: '',
        hasApiKey: false,
        apiKeyHint: null,
        lastTestAt: null,
        lastTestStatus: null,
        lastTestMessage: null,
      },
      updatedBy: null,
      updatedAt: null,
    };
  }

  return {
    configured: true,
    registrationChannelMode: row.registration_channel_mode,
    defaultChannel: row.default_channel,
    email: {
      enabled: row.email_enabled === 1,
      provider: row.email_provider,
      fromName: row.email_from_name,
      fromAddress: row.email_from_address ?? '',
      apiUrl: row.email_api_url ?? '',
      hasApiKey: Boolean(row.email_api_key_enc),
      apiKeyHint: row.email_api_key_hint,
      lastTestAt: row.last_email_test_at,
      lastTestStatus: row.last_email_test_status,
      lastTestMessage: row.last_email_test_message,
    },
    sms: {
      enabled: row.sms_enabled === 1,
      provider: row.sms_provider,
      senderId: row.sms_sender_id,
      apiUrl: row.sms_api_url ?? '',
      accountId: row.sms_account_id ?? '',
      hasApiKey: Boolean(row.sms_api_key_enc),
      apiKeyHint: row.sms_api_key_hint,
      lastTestAt: row.last_sms_test_at,
      lastTestStatus: row.last_sms_test_status,
      lastTestMessage: row.last_sms_test_message,
    },
    updatedBy: row.updated_by,
    updatedAt: row.updated_at,
  };
}

/**
 * Politique publique OTP exposée à /v1/meta et aux routes /v1/auth.
 * Sans ligne configurée en base, reste rétrocompatible (SMS par défaut, E-mail aussi accepté).
 */
export async function getPublicOtpPolicy(env: EnvBindings): Promise<PublicOtpPolicy> {
  const row = await loadOtpConfigRow(env.DB);
  if (!row) {
    return {
      configured: false,
      registrationChannelMode: 'both',
      defaultChannel: 'sms',
      emailEnabled: true,
      smsEnabled: true,
    };
  }
  return {
    configured: true,
    registrationChannelMode: row.registration_channel_mode,
    defaultChannel: row.default_channel,
    emailEnabled: row.email_enabled === 1,
    smsEnabled: row.sms_enabled === 1,
  };
}

export async function getAdminOtpProviderConfig(env: EnvBindings): Promise<{
  config: OtpProviderConfigView;
  emailCatalog: readonly EmailOtpCatalogEntry[];
  smsCatalog: readonly SmsOtpCatalogEntry[];
  gmailAppsScriptTemplate: string;
}> {
  const row = await loadOtpConfigRow(env.DB);
  return {
    config: formatConfigView(row),
    emailCatalog: EMAIL_OTP_PROVIDER_CATALOG,
    smsCatalog: SMS_OTP_PROVIDER_CATALOG,
    gmailAppsScriptTemplate: GMAIL_APPS_SCRIPT_TEMPLATE,
  };
}

export async function updateAdminOtpProviderConfig(
  env: EnvBindings,
  adminId: string,
  input: UpdateOtpProviderInput,
): Promise<OtpProviderConfigView> {
  const rawMode =
    typeof input.registrationChannelMode === 'string'
      ? input.registrationChannelMode.trim().toLowerCase()
      : 'both';
  if (!VALID_MODES.has(rawMode as RegistrationChannelMode)) {
    throw new AppError(
      400,
      'VALIDATION_ERROR',
      'Mode de canal d’inscription invalide (email, sms ou both).',
    );
  }
  const registrationChannelMode = rawMode as RegistrationChannelMode;

  const rawDefault =
    typeof input.defaultChannel === 'string'
      ? input.defaultChannel.trim().toLowerCase()
      : registrationChannelMode === 'sms'
        ? 'sms'
        : 'email';
  if (!VALID_CHANNELS.has(rawDefault as OtpChannel)) {
    throw new AppError(400, 'VALIDATION_ERROR', 'Canal par défaut invalide (email ou sms).');
  }
  const defaultChannel: OtpChannel =
    registrationChannelMode === 'email'
      ? 'email'
      : registrationChannelMode === 'sms'
        ? 'sms'
        : (rawDefault as OtpChannel);

  const emailEnabled =
    registrationChannelMode === 'sms'
      ? Boolean(input.emailEnabled)
      : input.emailEnabled === undefined
        ? true
        : Boolean(input.emailEnabled);
  const smsEnabled =
    registrationChannelMode === 'email'
      ? Boolean(input.smsEnabled)
      : input.smsEnabled === undefined
        ? true
        : Boolean(input.smsEnabled);

  if (registrationChannelMode === 'email' && !emailEnabled) {
    throw new AppError(
      400,
      'VALIDATION_ERROR',
      'Activez le canal E-mail si le mode d’inscription est « E-mail uniquement ».',
    );
  }
  if (registrationChannelMode === 'sms' && !smsEnabled) {
    throw new AppError(
      400,
      'VALIDATION_ERROR',
      'Activez le canal SMS si le mode d’inscription est « SMS uniquement ».',
    );
  }
  if (!emailEnabled && !smsEnabled) {
    throw new AppError(
      400,
      'VALIDATION_ERROR',
      'Au moins un canal OTP (E-mail ou SMS) doit rester activé.',
    );
  }

  const rawEmailProvider =
    typeof input.emailProvider === 'string' ? input.emailProvider.trim().toLowerCase() : 'mock';
  if (!VALID_EMAIL_PROVIDERS.has(rawEmailProvider as EmailOtpProviderCode)) {
    throw new AppError(400, 'VALIDATION_ERROR', 'Fournisseur e-mail OTP non pris en charge.');
  }
  const emailProvider = rawEmailProvider as EmailOtpProviderCode;
  const emailCatalog = EMAIL_OTP_PROVIDER_CATALOG.find((p) => p.code === emailProvider)!;

  const rawSmsProvider =
    typeof input.smsProvider === 'string' ? input.smsProvider.trim().toLowerCase() : 'mock';
  if (!VALID_SMS_PROVIDERS.has(rawSmsProvider as SmsOtpProviderCode)) {
    throw new AppError(400, 'VALIDATION_ERROR', 'Fournisseur SMS OTP non pris en charge.');
  }
  const smsProvider = rawSmsProvider as SmsOtpProviderCode;
  const smsCatalog = SMS_OTP_PROVIDER_CATALOG.find((p) => p.code === smsProvider)!;

  const emailFromName =
    typeof input.emailFromName === 'string' && input.emailFromName.trim().length > 0
      ? input.emailFromName.trim().slice(0, 80)
      : 'NRISA';

  const emailFromAddress =
    typeof input.emailFromAddress === 'string' && input.emailFromAddress.trim().length > 0
      ? input.emailFromAddress.trim().toLowerCase().slice(0, 160)
      : '';
  if (emailFromAddress && !SIMPLE_EMAIL_REGEX.test(emailFromAddress)) {
    throw new AppError(400, 'VALIDATION_ERROR', "Adresse e-mail d'expéditeur invalide.");
  }
  if (emailEnabled && emailCatalog.requiresFromAddress && !emailFromAddress) {
    throw new AppError(
      400,
      'VALIDATION_ERROR',
      `L'adresse e-mail d'expéditeur est requise pour ${emailCatalog.name}.`,
    );
  }

  const rawEmailUrl =
    typeof input.emailApiUrl === 'string' && input.emailApiUrl.trim().length > 0
      ? input.emailApiUrl.trim()
      : emailCatalog.defaultApiUrl;
  const emailApiUrl = rawEmailUrl
    ? assertSafeEndpointUrl(rawEmailUrl, env, "L'URL de l'API E-mail")
    : '';
  if (emailEnabled && emailCatalog.requiresApiUrl && !emailApiUrl) {
    throw new AppError(
      400,
      'VALIDATION_ERROR',
      `L'URL HTTPS est obligatoire pour ${emailCatalog.name}.`,
    );
  }

  const smsSenderId =
    typeof input.smsSenderId === 'string' && input.smsSenderId.trim().length > 0
      ? input.smsSenderId.trim().slice(0, 24)
      : 'NRISA';

  const smsAccountId =
    typeof input.smsAccountId === 'string' && input.smsAccountId.trim().length > 0
      ? input.smsAccountId.trim().slice(0, 128)
      : '';
  if (smsEnabled && smsCatalog.requiresAccountId && !smsAccountId) {
    throw new AppError(
      400,
      'VALIDATION_ERROR',
      `${smsCatalog.accountIdLabel || 'Identifiant compte'} requis pour ${smsCatalog.name}.`,
    );
  }

  const rawSmsUrl =
    typeof input.smsApiUrl === 'string' && input.smsApiUrl.trim().length > 0
      ? input.smsApiUrl.trim()
      : smsCatalog.defaultApiUrl;
  const smsApiUrl = rawSmsUrl
    ? assertSafeEndpointUrl(rawSmsUrl, env, "L'URL de l'API SMS")
    : '';
  if (smsEnabled && smsCatalog.requiresApiUrl && !smsApiUrl) {
    throw new AppError(
      400,
      'VALIDATION_ERROR',
      `L'URL HTTPS est obligatoire pour ${smsCatalog.name}.`,
    );
  }

  const existing = await loadOtpConfigRow(env.DB);
  const encKey = resolveDocsEncryptionKey(env);

  let emailApiKeyEnc = existing?.email_api_key_enc ?? null;
  let emailApiKeyHint = existing?.email_api_key_hint ?? null;
  if (input.clearEmailApiKey === true) {
    emailApiKeyEnc = null;
    emailApiKeyHint = null;
  } else if (typeof input.emailApiKey === 'string' && input.emailApiKey.trim().length > 0) {
    const clean = input.emailApiKey.trim();
    if (clean.length < 6 || clean.length > 512) {
      throw new AppError(
        400,
        'VALIDATION_ERROR',
        'La clé API / secret E-mail doit contenir entre 6 et 512 caractères.',
      );
    }
    emailApiKeyEnc = await encryptTotpSecret(clean, encKey);
    emailApiKeyHint = maskSecretHint(clean);
  }
  if (emailEnabled && emailCatalog.requiresApiKey && !emailApiKeyEnc) {
    throw new AppError(
      400,
      'VALIDATION_ERROR',
      `${emailCatalog.apiKeyLabel} requis pour ${emailCatalog.name}.`,
    );
  }

  let smsApiKeyEnc = existing?.sms_api_key_enc ?? null;
  let smsApiKeyHint = existing?.sms_api_key_hint ?? null;
  if (input.clearSmsApiKey === true) {
    smsApiKeyEnc = null;
    smsApiKeyHint = null;
  } else if (typeof input.smsApiKey === 'string' && input.smsApiKey.trim().length > 0) {
    const clean = input.smsApiKey.trim();
    if (clean.length < 6 || clean.length > 512) {
      throw new AppError(
        400,
        'VALIDATION_ERROR',
        'La clé API / jeton SMS doit contenir entre 6 et 512 caractères.',
      );
    }
    smsApiKeyEnc = await encryptTotpSecret(clean, encKey);
    smsApiKeyHint = maskSecretHint(clean);
  }
  if (smsEnabled && smsCatalog.requiresApiKey && !smsApiKeyEnc) {
    throw new AppError(
      400,
      'VALIDATION_ERROR',
      `${smsCatalog.apiKeyLabel} requis pour ${smsCatalog.name}.`,
    );
  }

  await env.DB.prepare(
    `INSERT INTO otp_delivery_configs (
       id, registration_channel_mode, default_channel,
       email_enabled, email_provider, email_from_name, email_from_address,
       email_api_url, email_api_key_enc, email_api_key_hint,
       sms_enabled, sms_provider, sms_sender_id, sms_api_url,
       sms_account_id, sms_api_key_enc, sms_api_key_hint,
       updated_by, updated_at
     ) VALUES (
       'default', ?, ?,
       ?, ?, ?, ?,
       ?, ?, ?,
       ?, ?, ?, ?,
       ?, ?, ?,
       ?, datetime('now')
     )
     ON CONFLICT(id) DO UPDATE SET
       registration_channel_mode = excluded.registration_channel_mode,
       default_channel = excluded.default_channel,
       email_enabled = excluded.email_enabled,
       email_provider = excluded.email_provider,
       email_from_name = excluded.email_from_name,
       email_from_address = excluded.email_from_address,
       email_api_url = excluded.email_api_url,
       email_api_key_enc = excluded.email_api_key_enc,
       email_api_key_hint = excluded.email_api_key_hint,
       sms_enabled = excluded.sms_enabled,
       sms_provider = excluded.sms_provider,
       sms_sender_id = excluded.sms_sender_id,
       sms_api_url = excluded.sms_api_url,
       sms_account_id = excluded.sms_account_id,
       sms_api_key_enc = excluded.sms_api_key_enc,
       sms_api_key_hint = excluded.sms_api_key_hint,
       updated_by = excluded.updated_by,
       updated_at = datetime('now')`,
  )
    .bind(
      registrationChannelMode,
      defaultChannel,
      emailEnabled ? 1 : 0,
      emailProvider,
      emailFromName,
      emailFromAddress || null,
      emailApiUrl || null,
      emailApiKeyEnc,
      emailApiKeyHint,
      smsEnabled ? 1 : 0,
      smsProvider,
      smsSenderId,
      smsApiUrl || null,
      smsAccountId || null,
      smsApiKeyEnc,
      smsApiKeyHint,
      adminId,
    )
    .run();

  await recordAdminAuditLog(env.DB, {
    adminId,
    action: 'otp_delivery_config.updated',
    targetType: 'otp_delivery_config',
    targetId: 'default',
    details: {
      registrationChannelMode,
      defaultChannel,
      emailEnabled,
      emailProvider,
      smsEnabled,
      smsProvider,
    },
  });

  const saved = await loadOtpConfigRow(env.DB);
  return formatConfigView(saved);
}

export class MockEmailOtpProvider implements EmailOtpProvider {
  constructor(private readonly logger: Logger) {}

  async send(message: EmailOtpMessage): Promise<void> {
    this.logger.info('Email OTP dispatched via mock provider', {
      to: message.to,
      purpose: message.purpose,
    });
  }
}

export class ConfiguredHttpEmailOtpProvider implements EmailOtpProvider {
  constructor(
    private readonly config: {
      provider: EmailOtpProviderCode;
      fromName: string;
      fromAddress: string;
      apiUrl: string;
      apiKey: string | null;
    },
    private readonly logger: Logger,
  ) {}

  async send(message: EmailOtpMessage): Promise<void> {
    const { provider, fromName, fromAddress, apiUrl, apiKey } = this.config;
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
    };
    let targetUrl = apiUrl;
    let payload: Record<string, unknown>;

    if (provider === 'gmail_apps_script') {
      payload = {
        secret: apiKey ?? '',
        to: message.to,
        subject: message.subject,
        text: message.text,
        html: message.html,
        fromName,
      };
    } else if (provider === 'brevo') {
      targetUrl = targetUrl || 'https://api.brevo.com/v3/smtp/email';
      if (apiKey) headers['api-key'] = apiKey;
      payload = {
        sender: { name: fromName, email: fromAddress },
        to: [{ email: message.to }],
        subject: message.subject,
        textContent: message.text,
        htmlContent: message.html,
      };
    } else if (provider === 'resend') {
      targetUrl = targetUrl || 'https://api.resend.com/emails';
      if (apiKey) headers.Authorization = `Bearer ${apiKey}`;
      payload = {
        from: `${fromName} <${fromAddress}>`,
        to: [message.to],
        subject: message.subject,
        text: message.text,
        html: message.html,
      };
    } else {
      if (apiKey) headers.Authorization = `Bearer ${apiKey}`;
      payload = {
        to: message.to,
        subject: message.subject,
        text: message.text,
        html: message.html,
        fromName,
        fromAddress,
        purpose: message.purpose,
      };
    }

    const res = await fetch(targetUrl, {
      method: 'POST',
      headers,
      body: JSON.stringify(payload),
    });

    if (!res.ok) {
      this.logger.warn('Échec d’envoi E-mail OTP', {
        provider,
        status: res.status,
      });
      throw new AppError(
        502,
        'OTP_DELIVERY_FAILED',
        `Échec d'envoi de l'e-mail OTP (${provider}, HTTP ${res.status}).`,
      );
    }

    if (provider === 'gmail_apps_script') {
      const bodyText = (await res.text()).trim();
      let parsed: { ok?: boolean; error?: string } | null = null;
      try {
        const raw = JSON.parse(bodyText) as unknown;
        if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
          parsed = raw as { ok?: boolean; error?: string };
        }
      } catch {
        parsed = null;
      }

      if (!parsed || parsed.ok !== true) {
        if (parsed && parsed.ok === false) {
          throw new AppError(
            502,
            'OTP_DELIVERY_FAILED',
            `Le script Gmail Apps Script a refusé la requête (${parsed.error || 'secret invalide'}).`,
          );
        }
        const lower = bodyText.toLowerCase();
        if (lower.includes('dopost')) {
          throw new AppError(
            502,
            'OTP_DELIVERY_FAILED',
            'Google Apps Script signale : fonction doPost introuvable. Enregistrez le code dans script.google.com puis déployez une « Nouvelle version ».',
          );
        }
        if (lower.includes('accounts.google.com') || lower.includes('servicelogin')) {
          throw new AppError(
            502,
            'OTP_DELIVERY_FAILED',
            'Google Apps Script bloque l’accès anonyme : dans Déployer → Gérer les déploiements, réglez « Qui a accès » sur « Tout le monde ».',
          );
        }
        throw new AppError(
          502,
          'OTP_DELIVERY_FAILED',
          'Google Apps Script n’a pas renvoyé la confirmation JSON attendue ({ ok: true }). Vérifiez le script, autorisez MailApp et publiez une Nouvelle version.',
        );
      }
    }
  }
}

export class ConfiguredHttpSmsProvider implements SmsProvider {
  constructor(
    private readonly config: {
      provider: SmsOtpProviderCode;
      senderId: string;
      apiUrl: string;
      accountId: string;
      apiKey: string | null;
    },
    private readonly logger: Logger,
  ) {}

  async send(message: SmsMessage): Promise<void> {
    const { provider, senderId, apiUrl, accountId, apiKey } = this.config;
    let res: Response;

    if (provider === 'twilio') {
      const targetUrl =
        apiUrl ||
        `https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(accountId)}/Messages.json`;
      const basicToken = btoa(`${accountId}:${apiKey ?? ''}`);
      const form = new URLSearchParams({
        From: senderId,
        To: message.to,
        Body: message.body,
      });
      res = await fetch(targetUrl, {
        method: 'POST',
        headers: {
          Authorization: `Basic ${basicToken}`,
          'Content-Type': 'application/x-www-form-urlencoded',
        },
        body: form.toString(),
      });
    } else if (provider === 'infobip') {
      const targetUrl = apiUrl || 'https://api.infobip.com/sms/2/text/advanced';
      res = await fetch(targetUrl, {
        method: 'POST',
        headers: {
          Authorization: `App ${apiKey ?? ''}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          messages: [
            {
              from: senderId,
              destinations: [{ to: message.to }],
              text: message.body,
            },
          ],
        }),
      });
    } else if (provider === 'orange_sms') {
      res = await fetch(apiUrl, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${apiKey ?? ''}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          outboundSMSMessageRequest: {
            address: `tel:${message.to}`,
            senderAddress: `tel:${senderId}`,
            outboundSMSTextMessage: { message: message.body },
          },
        }),
      });
    } else if (provider === 'africastalking') {
      const targetUrl = apiUrl || 'https://api.africastalking.com/version1/messaging';
      const form = new URLSearchParams({
        username: accountId,
        to: message.to,
        message: message.body,
        from: senderId,
      });
      res = await fetch(targetUrl, {
        method: 'POST',
        headers: {
          apiKey: apiKey ?? '',
          Accept: 'application/json',
          'Content-Type': 'application/x-www-form-urlencoded',
        },
        body: form.toString(),
      });
    } else {
      const headers: Record<string, string> = { 'Content-Type': 'application/json' };
      if (apiKey) headers.Authorization = `Bearer ${apiKey}`;
      res = await fetch(apiUrl, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          to: message.to,
          body: message.body,
          senderId,
          purpose: message.purpose,
        }),
      });
    }

    if (!res.ok) {
      this.logger.warn('Échec d’envoi SMS OTP', {
        provider,
        status: res.status,
      });
      throw new AppError(
        502,
        'OTP_DELIVERY_FAILED',
        `Échec d'envoi du SMS OTP (${provider}, HTTP ${res.status}).`,
      );
    }
  }
}

export async function resolveActiveSmsProvider(
  env: EnvBindings,
  requestId: string,
  custom?: SmsProvider,
): Promise<SmsProvider> {
  if (custom) return custom;
  const logger = new Logger(env.APP_NAME || 'NRISA', env.ENVIRONMENT || 'development', requestId);
  const row = await loadOtpConfigRow(env.DB);
  if (!row || row.sms_provider === 'mock') {
    return new MockSmsProvider(logger);
  }
  const encKey = resolveDocsEncryptionKey(env);
  const apiKey = row.sms_api_key_enc ? await decryptTotpSecret(row.sms_api_key_enc, encKey) : null;
  return new ConfiguredHttpSmsProvider(
    {
      provider: row.sms_provider,
      senderId: row.sms_sender_id,
      apiUrl: row.sms_api_url ?? '',
      accountId: row.sms_account_id ?? '',
      apiKey,
    },
    logger,
  );
}

export async function resolveActiveEmailOtpProvider(
  env: EnvBindings,
  requestId: string,
  custom?: EmailOtpProvider,
): Promise<EmailOtpProvider> {
  if (custom) return custom;
  const logger = new Logger(env.APP_NAME || 'NRISA', env.ENVIRONMENT || 'development', requestId);
  const row = await loadOtpConfigRow(env.DB);
  if (!row || row.email_provider === 'mock') {
    return new MockEmailOtpProvider(logger);
  }
  const encKey = resolveDocsEncryptionKey(env);
  const apiKey = row.email_api_key_enc
    ? await decryptTotpSecret(row.email_api_key_enc, encKey)
    : null;
  return new ConfiguredHttpEmailOtpProvider(
    {
      provider: row.email_provider,
      fromName: row.email_from_name,
      fromAddress: row.email_from_address ?? '',
      apiUrl: row.email_api_url ?? '',
      apiKey,
    },
    logger,
  );
}

export function buildOtpEmailContent(params: {
  appName: string;
  code: string;
  purpose: OtpPurpose | 'test';
}): { subject: string; text: string; html: string } {
  const { appName, code, purpose } = params;
  const title =
    purpose === 'reset_password'
      ? `Réinitialisation de votre mot de passe ${appName}`
      : purpose === 'test'
        ? `Test d'envoi OTP ${appName}`
        : `Votre code de vérification ${appName}`;

  const intro =
    purpose === 'reset_password'
      ? `Voici votre code à 6 chiffres pour réinitialiser votre mot de passe ${appName} :`
      : purpose === 'test'
        ? `Ceci est un message de test envoyé depuis votre espace administration ${appName}. Votre code de test :`
        : `Bienvenue sur ${appName}. Saisissez ce code à 6 chiffres pour valider votre inscription :`;

  const text = `${intro}\n\n${code}\n\nCe code expire dans 5 minutes. Ne le partagez jamais.`;
  const html = `<!doctype html>
<html lang="fr">
  <body style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;background:#f5f5f7;padding:24px;color:#1d1d1f;">
    <div style="max-width:460px;margin:0 auto;background:#ffffff;border-radius:14px;padding:28px;border:1px solid #e5e5ea;">
      <h2 style="margin:0 0 12px;font-size:18px;">${title}</h2>
      <p style="margin:0 0 20px;font-size:15px;line-height:1.5;color:#48484a;">${intro}</p>
      <div style="text-align:center;font-size:32px;font-weight:700;letter-spacing:8px;padding:16px;background:#f2f2f7;border-radius:10px;color:#0066cc;">${code}</div>
      <p style="margin:20px 0 0;font-size:13px;color:#6e6e73;">Ce code est valable 5 minutes. Si vous n'êtes pas à l'origine de cette demande, ignorez ce message.</p>
    </div>
  </body>
</html>`;

  return { subject: `${appName} : ${code} — ${title}`, text, html };
}

export async function testOtpProviderDispatch(
  env: EnvBindings,
  adminId: string,
  requestId: string,
  input: TestOtpDispatchInput,
  overrides?: { smsProvider?: SmsProvider; emailProvider?: EmailOtpProvider },
): Promise<{
  ok: boolean;
  channel: OtpChannel;
  provider: string;
  destination: string;
  status: 'ok' | 'error';
  message: string;
  testedAt: string;
}> {
  const rawChannel = typeof input.channel === 'string' ? input.channel.trim().toLowerCase() : '';
  if (rawChannel !== 'email' && rawChannel !== 'sms') {
    throw new AppError(400, 'VALIDATION_ERROR', 'Canal de test invalide (email ou sms).');
  }
  const channel = rawChannel as OtpChannel;
  const rawDest = typeof input.destination === 'string' ? input.destination.trim() : '';

  let destination: string;
  if (channel === 'email') {
    const email = rawDest.toLowerCase();
    if (!SIMPLE_EMAIL_REGEX.test(email)) {
      throw new AppError(400, 'VALIDATION_ERROR', 'Adresse e-mail de test invalide.');
    }
    destination = email;
  } else {
    const compact = rawDest.replace(/[\s\-().]/g, '');
    const normalized = compact.startsWith('+')
      ? compact
      : compact.length === 8
        ? `+226${compact}`
        : `+${compact}`;
    if (!SIMPLE_PHONE_REGEX.test(normalized)) {
      throw new AppError(400, 'VALIDATION_ERROR', 'Numéro de téléphone de test invalide.');
    }
    destination = normalized;
  }

  const row = await loadOtpConfigRow(env.DB);
  const testedAt = new Date().toISOString();
  const testCode = generateSixDigitOtp();
  const appName = env.APP_NAME || 'NRISA';

  let providerName = 'mock';
  let status: 'ok' | 'error' = 'ok';
  let message = '';

  try {
    if (channel === 'email') {
      providerName = row?.email_provider ?? 'mock';
      const provider = await resolveActiveEmailOtpProvider(
        env,
        requestId,
        overrides?.emailProvider,
      );
      const emailContent = buildOtpEmailContent({ appName, code: testCode, purpose: 'test' });
      await provider.send({
        to: destination,
        subject: emailContent.subject,
        text: emailContent.text,
        html: emailContent.html,
        purpose: 'test',
      });
      message =
        providerName === 'mock'
          ? `Simulation e-mail OTP réussie vers ${destination} (aucun envoi externe en mode simulation).`
          : `E-mail de test OTP envoyé avec succès vers ${destination} via ${providerName}.`;
    } else {
      providerName = row?.sms_provider ?? 'mock';
      const provider = await resolveActiveSmsProvider(env, requestId, overrides?.smsProvider);
      await provider.send({
        to: destination,
        purpose: 'notification',
        body: `${appName} (TEST Admin) : votre code de test est ${testCode}.`,
      });
      message =
        providerName === 'mock'
          ? `Simulation SMS OTP réussie vers ${destination} (aucun SMS facturé en mode simulation).`
          : `SMS de test OTP envoyé avec succès vers ${destination} via ${providerName}.`;
    }
  } catch (err) {
    status = 'error';
    message =
      err instanceof Error
        ? err.message
        : `Échec du test d'envoi OTP sur le canal ${channel}.`;
  }

  if (row) {
    if (channel === 'email') {
      await env.DB.prepare(
        `UPDATE otp_delivery_configs
         SET last_email_test_at = ?, last_email_test_status = ?, last_email_test_message = ?
         WHERE id = 'default'`,
      )
        .bind(testedAt, status, message)
        .run();
    } else {
      await env.DB.prepare(
        `UPDATE otp_delivery_configs
         SET last_sms_test_at = ?, last_sms_test_status = ?, last_sms_test_message = ?
         WHERE id = 'default'`,
      )
        .bind(testedAt, status, message)
        .run();
    }
  }

  await recordAdminAuditLog(env.DB, {
    adminId,
    action: 'otp_delivery_config.tested',
    targetType: 'otp_delivery_config',
    targetId: 'default',
    details: { channel, provider: providerName, status },
  });

  return {
    ok: status === 'ok',
    channel,
    provider: providerName,
    destination,
    status,
    message,
    testedAt,
  };
}
