import type { EnvBindings } from '../types/env';
import { recordAdminAuditLog } from './admin-audit';
import { AppError } from './errors';
import { appendLedgerEntry } from './ledger';
import {
  cancelPendingOrderFromPaymentFailure,
  confirmOrderFromPaymentWebhook,
} from './orders';
import {
  SandboxPaymentAggregator,
  type InitiateTopupRequest,
  type InitiateTopupResponse,
  type PaymentAggregator,
  type TopupPaymentMethod,
} from './payment-aggregator';
import { recordSecurityEvent } from './security-alerts';
import { activateSubscriptionFromPaymentWebhook } from './subscriptions';
import { decryptTotpSecret, encryptTotpSecret } from './totp';
import { resolveDocsEncryptionKey } from '../middleware/auth';

export type PaymentProviderCode =
  | 'sandbox'
  | 'ligdicash'
  | 'cinetpay'
  | 'fedapay'
  | 'paydunya'
  | 'paystack'
  | 'custom_http';

export type PaymentProviderMode = 'sandbox' | 'live';

export interface PaymentProviderCatalogEntry {
  code: PaymentProviderCode;
  name: string;
  region: string;
  defaultBaseUrl: string;
  supportedMethods: TopupPaymentMethod[];
  setupSummary: string;
}

export const PAYMENT_PROVIDER_CATALOG: readonly PaymentProviderCatalogEntry[] = [
  {
    code: 'ligdicash',
    name: 'LigdiCash',
    region: 'Burkina Faso & UEMOA (Orange Money, Moov Money, Carte)',
    defaultBaseUrl: 'https://app.ligdicash.com/pay/v01',
    supportedMethods: ['mobile_money', 'card'],
    setupSummary: 'Saisissez votre clé API (publicKey), jeton API secret et secret webhook LigdiCash.',
  },
  {
    code: 'cinetpay',
    name: 'CinetPay',
    region: 'Afrique de l’Ouest & Centrale (Mobile Money, Visa/Mastercard)',
    defaultBaseUrl: 'https://api-checkout.cinetpay.com/v2',
    supportedMethods: ['mobile_money', 'card'],
    setupSummary: 'Renseignez votre Site ID (clé publique), API Key secrète et secret de notification.',
  },
  {
    code: 'fedapay',
    name: 'FedaPay',
    region: 'UEMOA (Mobile Money & Carte)',
    defaultBaseUrl: 'https://api.fedapay.com/v1',
    supportedMethods: ['mobile_money', 'card'],
    setupSummary: 'Utilisez votre clé publique FedaPay, votre clé secrète et le secret webhook.',
  },
  {
    code: 'paydunya',
    name: 'PayDunya',
    region: 'UEMOA (Orange Money, Moov, Wave, Carte)',
    defaultBaseUrl: 'https://app.paydunya.com/api/v1',
    supportedMethods: ['mobile_money', 'card'],
    setupSummary: 'Renseignez la Master Key (clé publique), Private Key (secret API) et le secret de hachage.',
  },
  {
    code: 'paystack',
    name: 'Paystack',
    region: 'Afrique (Carte bancaire & Mobile Money)',
    defaultBaseUrl: 'https://api.paystack.co',
    supportedMethods: ['card', 'mobile_money'],
    setupSummary: 'Saisissez la Public Key, la Secret Key (chiffrée) et le secret webhook.',
  },
  {
    code: 'custom_http',
    name: 'API HTTP personnalisée',
    region: 'Tout agrégateur compatible HTTPS JSON',
    defaultBaseUrl: '',
    supportedMethods: ['mobile_money', 'card'],
    setupSummary: 'Indiquez l’URL HTTPS de votre agrégateur, la clé publique/identifiant marchand et les secrets.',
  },
  {
    code: 'sandbox',
    name: 'Bac à sable NRISA (Tests)',
    region: 'Développement & préproduction',
    defaultBaseUrl: 'https://checkout.sandbox.nrisa.app',
    supportedMethods: ['mobile_money', 'card'],
    setupSummary: 'Mode simulateur intégré sans appel externe réel.',
  },
];

const VALID_PROVIDER_CODES = new Set<PaymentProviderCode>(
  PAYMENT_PROVIDER_CATALOG.map((p) => p.code),
);
const DEFAULT_CONFIG_ID = 'pp_default';

interface PaymentProviderConfigRow {
  id: string;
  provider_code: PaymentProviderCode;
  display_name: string;
  mode: PaymentProviderMode;
  is_active: number;
  base_url: string | null;
  public_key: string | null;
  api_secret_enc: string | null;
  api_secret_hint: string | null;
  webhook_secret_enc: string | null;
  webhook_secret_hint: string | null;
  callback_url: string | null;
  supported_methods_json: string;
  require_manual_payment_approval: number;
  enforce_manual_withdrawals: number;
  disable_auto_renew_subscriptions: number;
  last_tested_at: string | null;
  last_test_status: 'ok' | 'error' | null;
  last_test_message: string | null;
  updated_by: string | null;
  created_at: string;
  updated_at: string;
}

export interface PaymentProviderConfigView {
  configured: boolean;
  id: string;
  providerCode: PaymentProviderCode;
  displayName: string;
  mode: PaymentProviderMode;
  isActive: boolean;
  baseUrl: string;
  publicKey: string;
  hasApiSecret: boolean;
  apiSecretHint: string | null;
  hasWebhookSecret: boolean;
  webhookSecretHint: string | null;
  callbackUrl: string;
  supportedMethods: TopupPaymentMethod[];
  manualMoneyPolicy: ManualMoneyPolicy;
  lastTestedAt: string | null;
  lastTestStatus: 'ok' | 'error' | null;
  lastTestMessage: string | null;
  updatedBy: string | null;
  updatedAt: string | null;
}

export interface ManualMoneyPolicy {
  requireManualPaymentApproval: boolean;
  enforceManualWithdrawals: boolean;
  disableAutoRenewSubscriptions: boolean;
}

export interface UpdatePaymentProviderInput {
  providerCode: unknown;
  displayName?: unknown;
  mode: unknown;
  isActive?: unknown;
  baseUrl?: unknown;
  publicKey?: unknown;
  apiSecret?: unknown;
  clearApiSecret?: unknown;
  webhookSecret?: unknown;
  clearWebhookSecret?: unknown;
  callbackUrl?: unknown;
  supportedMethods?: unknown;
  requireManualPaymentApproval?: unknown;
  enforceManualWithdrawals?: unknown;
  disableAutoRenewSubscriptions?: unknown;
}

export interface PendingManualPaymentView {
  id: string;
  userId: string;
  userFullName: string;
  userPhone: string | null;
  userEmail: string | null;
  purpose: 'wallet_topup' | 'order_payment' | 'subscription_payment';
  paymentMethod: TopupPaymentMethod;
  providerName: string;
  providerReference: string | null;
  amount: number;
  feeAmount: number;
  totalCharged: number;
  currency: string;
  status: string;
  manualApprovalStatus: string | null;
  webhookConfirmedAt: string | null;
  createdAt: string;
  expiresAt: string;
}

function maskSecretHint(secret: string): string {
  const trimmed = secret.trim();
  if (trimmed.length <= 4) return '••••';
  return `••••${trimmed.slice(-4)}`;
}

function parseMethodsJson(raw: string): TopupPaymentMethod[] {
  try {
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) {
      const valid = parsed.filter(
        (m): m is TopupPaymentMethod => m === 'mobile_money' || m === 'card',
      );
      if (valid.length > 0) return Array.from(new Set(valid));
    }
  } catch {
    // fallback défaut
  }
  return ['mobile_money', 'card'];
}

function assertSafeGatewayUrl(rawUrl: string, env: EnvBindings, fieldLabel: string): string {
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

  return clean.replace(/\/+$/, '');
}

async function loadDefaultConfigRow(db: D1Database): Promise<PaymentProviderConfigRow | null> {
  try {
    return await db
      .prepare('SELECT * FROM payment_provider_configs WHERE id = ? LIMIT 1')
      .bind(DEFAULT_CONFIG_ID)
      .first<PaymentProviderConfigRow>();
  } catch {
    // Tolérance si table absente dans un environnement de test minimal
    return null;
  }
}

function formatConfigRow(row: PaymentProviderConfigRow | null): PaymentProviderConfigView {
  if (!row) {
    return {
      configured: false,
      id: DEFAULT_CONFIG_ID,
      providerCode: 'sandbox',
      displayName: 'Bac à sable NRISA (Tests)',
      mode: 'sandbox',
      isActive: true,
      baseUrl: 'https://checkout.sandbox.nrisa.app',
      publicKey: '',
      hasApiSecret: false,
      apiSecretHint: null,
      hasWebhookSecret: false,
      webhookSecretHint: null,
      callbackUrl: '',
      supportedMethods: ['mobile_money', 'card'],
      // Par défaut dans le formulaire Admin : mode manuel strict pré-activé (zéro automatique)
      manualMoneyPolicy: {
        requireManualPaymentApproval: true,
        enforceManualWithdrawals: true,
        disableAutoRenewSubscriptions: true,
      },
      lastTestedAt: null,
      lastTestStatus: null,
      lastTestMessage: null,
      updatedBy: null,
      updatedAt: null,
    };
  }

  return {
    configured: true,
    id: row.id,
    providerCode: row.provider_code,
    displayName: row.display_name,
    mode: row.mode,
    isActive: row.is_active === 1,
    baseUrl: row.base_url ?? '',
    publicKey: row.public_key ?? '',
    hasApiSecret: Boolean(row.api_secret_enc),
    apiSecretHint: row.api_secret_hint,
    hasWebhookSecret: Boolean(row.webhook_secret_enc),
    webhookSecretHint: row.webhook_secret_hint,
    callbackUrl: row.callback_url ?? '',
    supportedMethods: parseMethodsJson(row.supported_methods_json),
    manualMoneyPolicy: {
      requireManualPaymentApproval: row.require_manual_payment_approval === 1,
      enforceManualWithdrawals: row.enforce_manual_withdrawals === 1,
      disableAutoRenewSubscriptions: row.disable_auto_renew_subscriptions === 1,
    },
    lastTestedAt: row.last_tested_at,
    lastTestStatus: row.last_test_status,
    lastTestMessage: row.last_test_message,
    updatedBy: row.updated_by,
    updatedAt: row.updated_at,
  };
}

/**
 * Retourne la politique effective « zéro opération automatique sur l'argent ».
 * Si aucune configuration explicite n'a encore été enregistrée en base (ex: tests unitaires historiques),
 * laisse les réglages existants piloter le comportement sans casser la rétrocompatibilité.
 */
export async function getManualMoneyPolicy(env: EnvBindings): Promise<ManualMoneyPolicy> {
  const row = await loadDefaultConfigRow(env.DB);
  if (!row) {
    return {
      requireManualPaymentApproval: false,
      enforceManualWithdrawals: false,
      disableAutoRenewSubscriptions: false,
    };
  }
  return {
    requireManualPaymentApproval: row.require_manual_payment_approval === 1,
    enforceManualWithdrawals: row.enforce_manual_withdrawals === 1,
    disableAutoRenewSubscriptions: row.disable_auto_renew_subscriptions === 1,
  };
}

export async function getAdminPaymentProviderConfig(env: EnvBindings): Promise<{
  config: PaymentProviderConfigView;
  catalog: readonly PaymentProviderCatalogEntry[];
}> {
  const row = await loadDefaultConfigRow(env.DB);
  return {
    config: formatConfigRow(row),
    catalog: PAYMENT_PROVIDER_CATALOG,
  };
}

export async function updateAdminPaymentProviderConfig(
  env: EnvBindings,
  adminId: string,
  input: UpdatePaymentProviderInput,
): Promise<PaymentProviderConfigView> {
  const rawCode =
    typeof input.providerCode === 'string' ? input.providerCode.trim().toLowerCase() : '';
  if (!VALID_PROVIDER_CODES.has(rawCode as PaymentProviderCode)) {
    throw new AppError(400, 'VALIDATION_ERROR', 'Fournisseur de paiement non pris en charge.');
  }
  const providerCode = rawCode as PaymentProviderCode;
  const catalogEntry = PAYMENT_PROVIDER_CATALOG.find((p) => p.code === providerCode)!;

  const rawMode = typeof input.mode === 'string' ? input.mode.trim().toLowerCase() : 'sandbox';
  if (rawMode !== 'sandbox' && rawMode !== 'live') {
    throw new AppError(400, 'VALIDATION_ERROR', 'Le mode doit être "sandbox" ou "live".');
  }
  const mode = rawMode as PaymentProviderMode;

  if (providerCode === 'sandbox' && mode === 'live') {
    throw new AppError(
      400,
      'VALIDATION_ERROR',
      'Le fournisseur Bac à sable ne peut pas être activé en mode Production (live). Sélectionnez un agrégateur réel.',
    );
  }

  const displayName =
    typeof input.displayName === 'string' && input.displayName.trim().length > 0
      ? input.displayName.trim().slice(0, 80)
      : catalogEntry.name;

  const isActive = input.isActive === undefined ? true : Boolean(input.isActive);

  const rawBaseUrl =
    typeof input.baseUrl === 'string' ? input.baseUrl.trim() : catalogEntry.defaultBaseUrl;
  const baseUrl = rawBaseUrl ? assertSafeGatewayUrl(rawBaseUrl, env, "L'URL de l'API") : '';
  if (providerCode !== 'sandbox' && !baseUrl) {
    throw new AppError(
      400,
      'VALIDATION_ERROR',
      "L'URL HTTPS de l'API de paiement est obligatoire pour ce fournisseur.",
    );
  }

  const rawCallbackUrl = typeof input.callbackUrl === 'string' ? input.callbackUrl.trim() : '';
  const callbackUrl = rawCallbackUrl
    ? assertSafeGatewayUrl(rawCallbackUrl, env, "L'URL de retour (callback)")
    : '';

  const publicKey =
    typeof input.publicKey === 'string' ? input.publicKey.trim().slice(0, 200) : '';

  let supportedMethods: TopupPaymentMethod[] = ['mobile_money', 'card'];
  if (Array.isArray(input.supportedMethods)) {
    const filtered = input.supportedMethods.filter(
      (m): m is TopupPaymentMethod => m === 'mobile_money' || m === 'card',
    );
    if (filtered.length === 0) {
      throw new AppError(
        400,
        'VALIDATION_ERROR',
        'Sélectionnez au moins un moyen de paiement pris en charge (mobile_money ou card).',
      );
    }
    supportedMethods = Array.from(new Set(filtered));
  }

  const existing = await loadDefaultConfigRow(env.DB);
  const encKey = resolveDocsEncryptionKey(env);

  let apiSecretEnc = existing?.api_secret_enc ?? null;
  let apiSecretHint = existing?.api_secret_hint ?? null;
  if (input.clearApiSecret === true) {
    apiSecretEnc = null;
    apiSecretHint = null;
  } else if (typeof input.apiSecret === 'string' && input.apiSecret.trim().length > 0) {
    const cleanSecret = input.apiSecret.trim();
    if (cleanSecret.length < 8 || cleanSecret.length > 512) {
      throw new AppError(
        400,
        'VALIDATION_ERROR',
        'La clé secrète API doit contenir entre 8 et 512 caractères.',
      );
    }
    apiSecretEnc = await encryptTotpSecret(cleanSecret, encKey);
    apiSecretHint = maskSecretHint(cleanSecret);
  }

  let webhookSecretEnc = existing?.webhook_secret_enc ?? null;
  let webhookSecretHint = existing?.webhook_secret_hint ?? null;
  if (input.clearWebhookSecret === true) {
    webhookSecretEnc = null;
    webhookSecretHint = null;
  } else if (typeof input.webhookSecret === 'string' && input.webhookSecret.trim().length > 0) {
    const cleanWebhook = input.webhookSecret.trim();
    if (cleanWebhook.length < 12 || cleanWebhook.length > 512) {
      throw new AppError(
        400,
        'VALIDATION_ERROR',
        'Le secret webhook doit contenir au moins 12 caractères.',
      );
    }
    webhookSecretEnc = await encryptTotpSecret(cleanWebhook, encKey);
    webhookSecretHint = maskSecretHint(cleanWebhook);
  }

  if (mode === 'live' && (!apiSecretEnc || !webhookSecretEnc)) {
    throw new AppError(
      400,
      'VALIDATION_ERROR',
      'En mode Production (live), la clé secrète API et le secret webhook sont obligatoires.',
    );
  }

  const requireManualPaymentApproval =
    input.requireManualPaymentApproval === undefined
      ? (existing ? existing.require_manual_payment_approval === 1 : true)
      : Boolean(input.requireManualPaymentApproval);

  const enforceManualWithdrawals =
    input.enforceManualWithdrawals === undefined
      ? (existing ? existing.enforce_manual_withdrawals === 1 : true)
      : Boolean(input.enforceManualWithdrawals);

  const disableAutoRenewSubscriptions =
    input.disableAutoRenewSubscriptions === undefined
      ? (existing ? existing.disable_auto_renew_subscriptions === 1 : true)
      : Boolean(input.disableAutoRenewSubscriptions);

  const nowIso = new Date().toISOString();

  await env.DB.prepare(
    `INSERT INTO payment_provider_configs (
       id, provider_code, display_name, mode, is_active, base_url, public_key,
       api_secret_enc, api_secret_hint, webhook_secret_enc, webhook_secret_hint,
       callback_url, supported_methods_json,
       require_manual_payment_approval, enforce_manual_withdrawals, disable_auto_renew_subscriptions,
       updated_by, updated_at
     )
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET
       provider_code = excluded.provider_code,
       display_name = excluded.display_name,
       mode = excluded.mode,
       is_active = excluded.is_active,
       base_url = excluded.base_url,
       public_key = excluded.public_key,
       api_secret_enc = excluded.api_secret_enc,
       api_secret_hint = excluded.api_secret_hint,
       webhook_secret_enc = excluded.webhook_secret_enc,
       webhook_secret_hint = excluded.webhook_secret_hint,
       callback_url = excluded.callback_url,
       supported_methods_json = excluded.supported_methods_json,
       require_manual_payment_approval = excluded.require_manual_payment_approval,
       enforce_manual_withdrawals = excluded.enforce_manual_withdrawals,
       disable_auto_renew_subscriptions = excluded.disable_auto_renew_subscriptions,
       updated_by = excluded.updated_by,
       updated_at = excluded.updated_at`,
  )
    .bind(
      DEFAULT_CONFIG_ID,
      providerCode,
      displayName,
      mode,
      isActive ? 1 : 0,
      baseUrl || null,
      publicKey || null,
      apiSecretEnc,
      apiSecretHint,
      webhookSecretEnc,
      webhookSecretHint,
      callbackUrl || null,
      JSON.stringify(supportedMethods),
      requireManualPaymentApproval ? 1 : 0,
      enforceManualWithdrawals ? 1 : 0,
      disableAutoRenewSubscriptions ? 1 : 0,
      adminId,
      nowIso,
    )
    .run();

  await recordAdminAuditLog(env.DB, {
    adminId,
    action: 'payment_provider_config_updated',
    targetType: 'payment_provider_config',
    targetId: DEFAULT_CONFIG_ID,
    details: {
      providerCode,
      mode,
      isActive,
      hasApiSecret: Boolean(apiSecretEnc),
      hasWebhookSecret: Boolean(webhookSecretEnc),
      requireManualPaymentApproval,
      enforceManualWithdrawals,
      disableAutoRenewSubscriptions,
    },
  });

  const saved = await loadDefaultConfigRow(env.DB);
  return formatConfigRow(saved);
}

export async function testPaymentProviderConnection(
  env: EnvBindings,
  adminId: string,
): Promise<{ ok: boolean; status: 'ok' | 'error'; message: string; testedAt: string }> {
  const row = await loadDefaultConfigRow(env.DB);
  const testedAt = new Date().toISOString();

  let status: 'ok' | 'error' = 'ok';
  let message = 'Bac à sable NRISA opérationnel (mode test local).';

  if (row && row.provider_code !== 'sandbox') {
    const encKey = resolveDocsEncryptionKey(env);
    let decryptedSecret = '';
    if (row.api_secret_enc) {
      try {
        decryptedSecret = (await decryptTotpSecret(row.api_secret_enc, encKey)) ?? '';
      } catch {
        status = 'error';
        message = 'Impossible de déchiffrer la clé secrète API enregistrée.';
      }
    }

    if (status === 'ok') {
      if (!row.base_url) {
        status = 'error';
        message = "URL de l'API non configurée.";
      } else if (!decryptedSecret) {
        status = 'error';
        message = 'Clé secrète API manquante : saisissez la clé fournie par votre agrégateur.';
      } else if (!row.webhook_secret_enc) {
        status = 'error';
        message = 'Secret webhook manquant : configurez le secret pour vérifier les retours de paiement.';
      } else {
        message = `Configuration ${row.display_name} (${row.mode}) valide : URL HTTPS, clé API chiffrée (${row.api_secret_hint ?? 'ok'}) et secret webhook prêts.`;
      }
    }
  }

  if (row) {
    await env.DB.prepare(
      `UPDATE payment_provider_configs
       SET last_tested_at = ?, last_test_status = ?, last_test_message = ?, updated_at = ?
       WHERE id = ?`,
    )
      .bind(testedAt, status, message, testedAt, DEFAULT_CONFIG_ID)
      .run();
  }

  await recordAdminAuditLog(env.DB, {
    adminId,
    action: 'payment_provider_connection_tested',
    targetType: 'payment_provider_config',
    targetId: DEFAULT_CONFIG_ID,
    details: { status, providerCode: row?.provider_code ?? 'sandbox' },
  });

  return { ok: status === 'ok', status, message, testedAt };
}

/**
 * Résout le secret webhook actif : priorité au secret chiffré saisi dans l'Admin,
 * sinon variable d'environnement PAYMENT_WEBHOOK_SECRET.
 */
export async function resolveActiveWebhookSecret(env: EnvBindings): Promise<string | undefined> {
  const row = await loadDefaultConfigRow(env.DB);
  if (row?.webhook_secret_enc) {
    try {
      const dec = await decryptTotpSecret(row.webhook_secret_enc, resolveDocsEncryptionKey(env));
      if (dec && dec.trim().length >= 12) return dec.trim();
    } catch {
      // Fallback variable d'env
    }
  }
  return env.PAYMENT_WEBHOOK_SECRET;
}

/**
 * Adaptateur HTTP générique sécurisé pour les agrégateurs configurés depuis l'Admin.
 */
export class ConfiguredHttpPaymentAggregator implements PaymentAggregator {
  constructor(
    private readonly config: {
      providerCode: PaymentProviderCode;
      displayName: string;
      mode: PaymentProviderMode;
      baseUrl: string;
      publicKey: string;
      apiSecret: string;
      callbackUrl: string;
      requireManualPaymentApproval: boolean;
    },
  ) {}

  async initiateTopup(input: InitiateTopupRequest): Promise<InitiateTopupResponse> {
    const providerReference = `${this.config.providerCode}_${input.method === 'mobile_money' ? 'mm' : 'card'}_${crypto
      .randomUUID()
      .replace(/-/g, '')
      .slice(0, 14)}`;

    if (this.config.mode === 'live' && this.config.baseUrl && this.config.apiSecret) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 12_000);
      try {
        const res = await fetch(`${this.config.baseUrl}/checkout`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${this.config.apiSecret}`,
            ...(this.config.publicKey ? { 'X-Api-Key': this.config.publicKey } : {}),
          },
          body: JSON.stringify({
            reference: providerReference,
            transactionId: input.transactionId,
            amount: input.totalCharged,
            currency: input.currency,
            country: input.countryCode,
            paymentMethod: input.method,
            customerPhone: input.customerPhone,
            ...(this.config.callbackUrl ? { callbackUrl: this.config.callbackUrl } : {}),
          }),
          signal: controller.signal,
        });
        if (res.ok) {
          const data = (await res.json().catch(() => null)) as {
            checkoutUrl?: string;
            payment_url?: string;
            reference?: string;
            instructions?: string;
          } | null;
          const externalUrl = data?.checkoutUrl || data?.payment_url;
          if (externalUrl && /^https:\/\//i.test(externalUrl)) {
            return {
              providerName: this.config.providerCode,
              providerReference: data?.reference || providerReference,
              checkoutUrl: externalUrl,
              instructions:
                data?.instructions ||
                (this.config.requireManualPaymentApproval
                  ? `Paiement ${this.config.displayName} de ${input.totalCharged} ${input.currency} initié. Après votre règlement, l'équipe Finance validera manuellement le crédit.`
                  : `Complétez le paiement ${this.config.displayName} de ${input.totalCharged} ${input.currency}.`),
              expiresInSeconds: 1800,
            };
          }
        }
      } catch {
        throw new AppError(
          502,
          'PAYMENT_PROVIDER_UNAVAILABLE',
          `La passerelle ${this.config.displayName} est momentanément injoignable. Réessayez dans un instant.`,
        );
      } finally {
        clearTimeout(timer);
      }
      throw new AppError(
        502,
        'PAYMENT_PROVIDER_ERROR',
        `La passerelle ${this.config.displayName} n'a pas retourné d'URL de paiement valide.`,
      );
    }

    // Mode test / sandbox du fournisseur sélectionné : aucun prélèvement réel, attente validation/webhook
    const checkoutUrl = `${this.config.baseUrl || 'https://checkout.sandbox.nrisa.app'}/pay/${providerReference}`;
    const instructions = this.config.requireManualPaymentApproval
      ? `Paiement ${this.config.displayName} (${input.totalCharged} ${input.currency}) enregistré en attente de validation manuelle par la Finance NRISA. Aucun crédit automatique n'est effectué.`
      : `Validez le paiement ${this.config.displayName} de ${input.totalCharged} ${input.currency} (mode test).`;

    return {
      providerName: this.config.providerCode,
      providerReference,
      checkoutUrl,
      instructions,
      expiresInSeconds: 1800,
    };
  }
}

export async function resolveActivePaymentAggregator(
  env: EnvBindings,
  injected?: PaymentAggregator,
): Promise<PaymentAggregator> {
  if (injected) return injected;
  const row = await loadDefaultConfigRow(env.DB);
  if (!row || !row.is_active || row.provider_code === 'sandbox') {
    return new SandboxPaymentAggregator();
  }

  let apiSecret = '';
  if (row.api_secret_enc) {
    try {
      apiSecret = (await decryptTotpSecret(row.api_secret_enc, resolveDocsEncryptionKey(env))) ?? '';
    } catch {
      apiSecret = '';
    }
  }

  return new ConfiguredHttpPaymentAggregator({
    providerCode: row.provider_code,
    displayName: row.display_name,
    mode: row.mode,
    baseUrl: row.base_url ?? '',
    publicKey: row.public_key ?? '',
    apiSecret,
    callbackUrl: row.callback_url ?? '',
    requireManualPaymentApproval: row.require_manual_payment_approval === 1,
  });
}

export async function listPendingManualPayments(
  db: D1Database,
  limit = 50,
): Promise<PendingManualPaymentView[]> {
  const safeLimit = Math.min(100, Math.max(1, Math.trunc(limit)));
  const rows = await db
    .prepare(
      `SELECT
         pt.id,
         pt.user_id,
         u.full_name AS user_full_name,
         u.phone AS user_phone,
         u.email AS user_email,
         pt.purpose,
         pt.payment_method,
         pt.provider_name,
         pt.provider_reference,
         pt.amount,
         pt.fee_amount,
         pt.total_charged,
         pt.currency,
         pt.status,
         pt.manual_approval_status,
         pt.webhook_confirmed_at,
         pt.created_at,
         pt.expires_at
       FROM payment_transactions pt
       INNER JOIN users u ON u.id = pt.user_id
       WHERE pt.status = 'pending'
       ORDER BY
         CASE WHEN pt.manual_approval_status = 'awaiting_admin' THEN 0 ELSE 1 END,
         pt.created_at DESC
       LIMIT ?`,
    )
    .bind(safeLimit)
    .all<{
      id: string;
      user_id: string;
      user_full_name: string;
      user_phone: string | null;
      user_email: string | null;
      purpose: 'wallet_topup' | 'order_payment' | 'subscription_payment';
      payment_method: TopupPaymentMethod;
      provider_name: string;
      provider_reference: string | null;
      amount: number;
      fee_amount: number;
      total_charged: number;
      currency: string;
      status: string;
      manual_approval_status: string | null;
      webhook_confirmed_at: string | null;
      created_at: string;
      expires_at: string;
    }>();

  return rows.results.map((r) => ({
    id: r.id,
    userId: r.user_id,
    userFullName: r.user_full_name,
    userPhone: r.user_phone,
    userEmail: r.user_email,
    purpose: r.purpose,
    paymentMethod: r.payment_method,
    providerName: r.provider_name,
    providerReference: r.provider_reference,
    amount: r.amount,
    feeAmount: r.fee_amount,
    totalCharged: r.total_charged,
    currency: r.currency,
    status: r.status,
    manualApprovalStatus: r.manual_approval_status,
    webhookConfirmedAt: r.webhook_confirmed_at,
    createdAt: r.created_at,
    expiresAt: r.expires_at,
  }));
}

export async function approvePendingManualPayment(
  env: EnvBindings,
  params: {
    transactionId: string;
    adminId: string;
    note?: string;
    ipAddress?: string | null;
    deviceInfo?: string | null;
  },
): Promise<{
  transactionId: string;
  purpose: string;
  status: 'succeeded';
  ledgerEntryId: string | null;
  balanceAfter?: number;
  orderId?: string;
  subscriptionId?: string;
}> {
  const tx = await env.DB.prepare('SELECT * FROM payment_transactions WHERE id = ? LIMIT 1')
    .bind(params.transactionId.trim())
    .first<{
      id: string;
      user_id: string;
      wallet_id: string;
      purpose: string;
      payment_method: string;
      provider_name: string;
      provider_reference: string | null;
      currency: string;
      amount: number;
      fee_amount: number;
      total_charged: number;
      status: string;
      ledger_entry_id: string | null;
      metadata_json?: string | null;
    }>();

  if (!tx) {
    throw new AppError(404, 'PAYMENT_TRANSACTION_NOT_FOUND', 'Transaction de paiement introuvable.');
  }
  if (tx.status !== 'pending') {
    throw new AppError(
      409,
      'PAYMENT_NOT_PENDING',
      `Cette transaction est déjà au statut "${tx.status}" et ne peut plus être validée.`,
    );
  }

  const nowIso = new Date().toISOString();
  const cleanNote = params.note?.trim().slice(0, 300) || 'Validation manuelle Finance';

  if (tx.purpose === 'subscription_payment') {
    const activated = await activateSubscriptionFromPaymentWebhook(env, {
      id: tx.id,
      user_id: tx.user_id,
      payment_method: tx.payment_method,
      amount: tx.amount,
      metadata_json: tx.metadata_json ?? null,
    });
    await env.DB.prepare(
      `UPDATE payment_transactions
       SET status = 'succeeded',
           manual_approval_status = 'approved',
           manual_reviewed_by = ?,
           manual_reviewed_at = ?,
           manual_review_note = ?,
           completed_at = COALESCE(completed_at, ?),
           updated_at = ?
       WHERE id = ?`,
    )
      .bind(params.adminId, nowIso, cleanNote, nowIso, nowIso, tx.id)
      .run();

    await recordAdminAuditLog(env.DB, {
      adminId: params.adminId,
      action: 'payment_manually_approved',
      targetType: 'payment_transaction',
      targetId: tx.id,
      details: {
        purpose: tx.purpose,
        amount: tx.amount,
        currency: tx.currency,
        subscriptionId: activated.subscription.id,
        note: cleanNote,
      },
    });

    return {
      transactionId: tx.id,
      purpose: tx.purpose,
      status: 'succeeded',
      ledgerEntryId: null,
      subscriptionId: activated.subscription.id,
    };
  }

  if (tx.purpose === 'order_payment') {
    const confirmed = await confirmOrderFromPaymentWebhook(env, {
      id: tx.id,
      user_id: tx.user_id,
      wallet_id: tx.wallet_id,
      amount: tx.amount,
      currency: tx.currency,
      payment_method: tx.payment_method,
    });
    await env.DB.prepare(
      `UPDATE payment_transactions
       SET status = 'succeeded',
           manual_approval_status = 'approved',
           manual_reviewed_by = ?,
           manual_reviewed_at = ?,
           manual_review_note = ?,
           completed_at = COALESCE(completed_at, ?),
           updated_at = ?
       WHERE id = ?`,
    )
      .bind(params.adminId, nowIso, cleanNote, nowIso, nowIso, tx.id)
      .run();

    await recordAdminAuditLog(env.DB, {
      adminId: params.adminId,
      action: 'payment_manually_approved',
      targetType: 'payment_transaction',
      targetId: tx.id,
      details: {
        purpose: tx.purpose,
        amount: tx.amount,
        currency: tx.currency,
        orderId: confirmed.order.id,
        note: cleanNote,
      },
    });

    return {
      transactionId: tx.id,
      purpose: tx.purpose,
      status: 'succeeded',
      ledgerEntryId: null,
      orderId: confirmed.order.id,
    };
  }

  // Recharge portefeuille : crédit idempotent dans le registre ledger_entries
  const credit = await appendLedgerEntry(env.DB, {
    walletId: tx.wallet_id,
    entryType: 'topup',
    direction: 'credit',
    amount: tx.amount,
    currency: tx.currency,
    referenceType: 'payment_transaction',
    referenceId: tx.id,
    idempotencyKey: `topup_tx_${tx.id}`,
    metadata: {
      paymentMethod: tx.payment_method,
      providerName: tx.provider_name,
      providerReference: tx.provider_reference,
      approvedByAdminId: params.adminId,
      approvalNote: cleanNote,
      feeAmount: tx.fee_amount,
      totalCharged: tx.total_charged,
    },
  });

  await env.DB.prepare(
    `UPDATE payment_transactions
     SET status = 'succeeded',
         ledger_entry_id = ?,
         manual_approval_status = 'approved',
         manual_reviewed_by = ?,
         manual_reviewed_at = ?,
         manual_review_note = ?,
         completed_at = ?,
         updated_at = ?
     WHERE id = ? AND status = 'pending'`,
  )
    .bind(credit.entry.id, params.adminId, nowIso, cleanNote, nowIso, nowIso, tx.id)
    .run();

  await recordSecurityEvent(env.DB, {
    userId: tx.user_id,
    eventType: 'wallet_topup_manually_approved',
    ipAddress: params.ipAddress ?? null,
    deviceInfo: params.deviceInfo ?? null,
    details: {
      transactionId: tx.id,
      ledgerEntryId: credit.entry.id,
      amount: tx.amount,
      currency: tx.currency,
      adminId: params.adminId,
    },
  });

  await recordAdminAuditLog(env.DB, {
    adminId: params.adminId,
    action: 'payment_manually_approved',
    targetType: 'payment_transaction',
    targetId: tx.id,
    details: {
      purpose: tx.purpose,
      amount: tx.amount,
      currency: tx.currency,
      ledgerEntryId: credit.entry.id,
      note: cleanNote,
    },
  });

  return {
    transactionId: tx.id,
    purpose: tx.purpose,
    status: 'succeeded',
    ledgerEntryId: credit.entry.id,
    balanceAfter: credit.balanceAfter,
  };
}

export async function rejectPendingManualPayment(
  env: EnvBindings,
  params: {
    transactionId: string;
    adminId: string;
    reason: string;
    ipAddress?: string | null;
    deviceInfo?: string | null;
  },
): Promise<{ transactionId: string; status: 'failed' }> {
  const cleanReason = params.reason.trim();
  if (cleanReason.length < 5 || cleanReason.length > 300) {
    throw new AppError(
      400,
      'VALIDATION_ERROR',
      'Veuillez indiquer un motif de refus clair (5 à 300 caractères).',
    );
  }

  const tx = await env.DB.prepare('SELECT id, user_id, purpose, status, amount, currency FROM payment_transactions WHERE id = ? LIMIT 1')
    .bind(params.transactionId.trim())
    .first<{
      id: string;
      user_id: string;
      purpose: string;
      status: string;
      amount: number;
      currency: string;
    }>();

  if (!tx) {
    throw new AppError(404, 'PAYMENT_TRANSACTION_NOT_FOUND', 'Transaction introuvable.');
  }
  if (tx.status !== 'pending') {
    throw new AppError(
      409,
      'PAYMENT_NOT_PENDING',
      `Cette transaction est déjà au statut "${tx.status}".`,
    );
  }

  const nowIso = new Date().toISOString();
  await env.DB.prepare(
    `UPDATE payment_transactions
     SET status = 'failed',
         failure_reason = ?,
         manual_approval_status = 'rejected',
         manual_reviewed_by = ?,
         manual_reviewed_at = ?,
         manual_review_note = ?,
         updated_at = ?
     WHERE id = ? AND status = 'pending'`,
  )
    .bind(cleanReason, params.adminId, nowIso, cleanReason, nowIso, tx.id)
    .run();

  if (tx.purpose === 'order_payment') {
    await cancelPendingOrderFromPaymentFailure(env.DB, tx.id);
  }

  await recordAdminAuditLog(env.DB, {
    adminId: params.adminId,
    action: 'payment_manually_rejected',
    targetType: 'payment_transaction',
    targetId: tx.id,
    details: {
      purpose: tx.purpose,
      amount: tx.amount,
      currency: tx.currency,
      reason: cleanReason,
    },
  });

  return { transactionId: tx.id, status: 'failed' };
}
