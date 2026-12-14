import { recordAdminAuditLog } from './admin-audit';
import { AppError } from './errors';
import type { EnvBindings } from '../types/env';

export type SettingDomain =
  | 'countries_currencies'
  | 'payment_methods'
  | 'commissions'
  | 'sales_types'
  | 'subscriptions'
  | 'subscription_revenue_share'
  | 'delivery'
  | 'wallet'
  | 'seller_courier_onboarding'
  | 'visitor_catalog'
  | 'content_notifications';

export interface CountrySetting {
  code: string;
  name: string;
  currency: string;
  dialCode: string;
  locales: string[];
  taxRate: number;
  active: boolean;
}

export interface PaymentMethodCountryConfig {
  mobile_money: { enabled: boolean; feePercent: number };
  card: { enabled: boolean; feePercent: number };
  wallet: { enabled: boolean; feePercent: number };
}

export interface CommissionsRatesSetting {
  physicalPercent: number;
  subscriptionPercent: number;
  deliveryPercent: number;
  categoryOverrides?: Record<string, number>;
  sellerOverrides?: Record<string, number>;
}

export interface SalesRulesSetting {
  allowPhysical: boolean;
  allowDigital: boolean;
  requireDocumentApproval: boolean;
}

export interface SubscriptionsRulesSetting {
  gracePeriodDays: number;
  autoRenewDefault: boolean;
  reminderDaysBefore: number;
  tempLinkTtlSeconds?: number;
  freeTrialDays?: number;
}

export interface SubscriptionRevenueShareSetting {
  mode: 'pages_read' | 'reads' | 'flat';
  payoutCycle: 'weekly' | 'monthly';
}

export interface DeliveryRulesSetting {
  pricingMode: 'flat' | 'distance';
  flatFeeXof: number;
  baseFeeXof: number;
  perKmXof: number;
  searchRadiusKm: number;
  acceptTimeoutSec: number;
  gpsIntervalSec: number;
  courierSharePercent: number;
  allowClientCancelBeforePickup?: boolean;
  freeCancelWindowMinutes?: number;
  refundDeliveryFeeAfterCourierAssigned?: boolean;
  cancellationPenaltyPercent?: number;
  maxDispatchAttempts?: number;
  radiusExpansionFactor?: number;
}

export interface WalletRulesSetting {
  minTopupXof: number;
  minWithdrawalXof: number;
  dailyLimitXof: number;
  withdrawalDelayHours: number;
  withdrawalApproval: 'manual' | 'auto';
}

export interface OnboardingRulesSetting {
  sellerApproval: 'manual' | 'auto';
  courierApproval: 'manual' | 'auto';
  requiredCourierDocs: string[];
  requiredSellerFields?: string[];
}

export interface VisitorCatalogRulesSetting {
  summaryMaxChars: number;
  maxPublicDocuments: number;
}

export interface ContentNotificationsSetting {
  termsVersion: string;
  defaultLocale: string;
  termsSummary?: string;
  welcomeSmsTemplate?: string;
  orderConfirmedSmsTemplate?: string;
  deliveryArrivedSmsTemplate?: string;
}

export interface SettingValueMap {
  'countries.enabled': CountrySetting[];
  'payments.methods': Record<string, PaymentMethodCountryConfig>;
  'commissions.rates': CommissionsRatesSetting;
  'sales.rules': SalesRulesSetting;
  'subscriptions.rules': SubscriptionsRulesSetting;
  'subscriptions.revenue_share': SubscriptionRevenueShareSetting;
  'delivery.rules': DeliveryRulesSetting;
  'wallet.rules': WalletRulesSetting;
  'onboarding.rules': OnboardingRulesSetting;
  'catalog.visitor_rules': VisitorCatalogRulesSetting;
  'content.notifications': ContentNotificationsSetting;
}

export type SettingKey = keyof SettingValueMap;

interface SettingDefinition<K extends SettingKey> {
  key: K;
  domain: SettingDomain;
  label: string;
  defaultValue: SettingValueMap[K];
  validate: (raw: unknown) => SettingValueMap[K];
}

function assertRecord(raw: unknown, label: string): Record<string, unknown> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new AppError(400, 'VALIDATION_ERROR', `${label} doit être un objet JSON valide.`);
  }
  return raw as Record<string, unknown>;
}

function assertBoolean(val: unknown, field: string): boolean {
  if (typeof val !== 'boolean') {
    throw new AppError(400, 'VALIDATION_ERROR', `Le champ "${field}" doit être un booléen.`);
  }
  return val;
}

function assertNumberRange(val: unknown, field: string, min: number, max: number): number {
  if (typeof val !== 'number' || !Number.isFinite(val) || val < min || val > max) {
    throw new AppError(
      400,
      'VALIDATION_ERROR',
      `Le champ "${field}" doit être un nombre entre ${min} et ${max}.`,
    );
  }
  return val;
}

function assertIntRange(val: unknown, field: string, min: number, max: number): number {
  const num = assertNumberRange(val, field, min, max);
  if (!Number.isInteger(num)) {
    throw new AppError(400, 'VALIDATION_ERROR', `Le champ "${field}" doit être un entier.`);
  }
  return num;
}

function assertNonEmptyString(val: unknown, field: string, maxLen = 120): string {
  if (typeof val !== 'string' || val.trim().length === 0 || val.trim().length > maxLen) {
    throw new AppError(
      400,
      'VALIDATION_ERROR',
      `Le champ "${field}" doit être une chaîne non vide (${maxLen} car. max).`,
    );
  }
  return val.trim();
}

export const SETTING_DEFINITIONS: { [K in SettingKey]: SettingDefinition<K> } = {
  'countries.enabled': {
    key: 'countries.enabled',
    domain: 'countries_currencies',
    label: 'Pays et devises actifs',
    defaultValue: [
      {
        code: 'BF',
        name: 'Burkina Faso',
        currency: 'XOF',
        dialCode: '+226',
        locales: ['fr'],
        taxRate: 0.18,
        active: true,
      },
    ],
    validate: (raw) => {
      if (!Array.isArray(raw) || raw.length === 0) {
        throw new AppError(400, 'VALIDATION_ERROR', 'Au moins un pays doit être configuré.');
      }
      const parsed = raw.map((item, idx) => {
        const obj = assertRecord(item, `countries.enabled[${idx}]`);
        const code = assertNonEmptyString(obj.code, 'code', 4).toUpperCase();
        const name = assertNonEmptyString(obj.name, 'name', 80);
        const currency = assertNonEmptyString(obj.currency, 'currency', 6).toUpperCase();
        const dialCode = assertNonEmptyString(obj.dialCode, 'dialCode', 8);
        if (!Array.isArray(obj.locales) || obj.locales.length === 0) {
          throw new AppError(400, 'VALIDATION_ERROR', 'locales doit contenir au moins une langue.');
        }
        const locales = obj.locales.map((l) => assertNonEmptyString(l, 'locales[]', 10).toLowerCase());
        const taxRate = assertNumberRange(obj.taxRate, 'taxRate', 0, 1);
        const active = assertBoolean(obj.active, 'active');
        return { code, name, currency, dialCode, locales, taxRate, active };
      });
      if (!parsed.some((c) => c.active)) {
        throw new AppError(400, 'VALIDATION_ERROR', 'Au moins un pays doit rester actif.');
      }
      return parsed;
    },
  },

  'payments.methods': {
    key: 'payments.methods',
    domain: 'payment_methods',
    label: 'Moyens de paiement par pays',
    defaultValue: {
      BF: {
        mobile_money: { enabled: true, feePercent: 1.5 },
        card: { enabled: true, feePercent: 2.5 },
        wallet: { enabled: true, feePercent: 0 },
      },
    },
    validate: (raw) => {
      const root = assertRecord(raw, 'payments.methods');
      const entries = Object.entries(root);
      if (entries.length === 0) {
        throw new AppError(400, 'VALIDATION_ERROR', 'Au moins un pays doit être configuré.');
      }
      const out: Record<string, PaymentMethodCountryConfig> = {};
      for (const [country, cfgRaw] of entries) {
        const cleanCountry = assertNonEmptyString(country, 'country', 4).toUpperCase();
        const cfg = assertRecord(cfgRaw, `payments.methods.${cleanCountry}`);
        const parseMethod = (mName: 'mobile_money' | 'card' | 'wallet') => {
          const m = assertRecord(cfg[mName], mName);
          return {
            enabled: assertBoolean(m.enabled, `${mName}.enabled`),
            feePercent: assertNumberRange(m.feePercent, `${mName}.feePercent`, 0, 50),
          };
        };
        out[cleanCountry] = {
          mobile_money: parseMethod('mobile_money'),
          card: parseMethod('card'),
          wallet: parseMethod('wallet'),
        };
      }
      return out;
    },
  },

  'commissions.rates': {
    key: 'commissions.rates',
    domain: 'commissions',
    label: 'Taux de commission plateforme',
    defaultValue: {
      physicalPercent: 10,
      subscriptionPercent: 20,
      deliveryPercent: 15,
    },
    validate: (raw) => {
      const obj = assertRecord(raw, 'commissions.rates');
      const result: CommissionsRatesSetting = {
        physicalPercent: assertNumberRange(obj.physicalPercent, 'physicalPercent', 0, 100),
        subscriptionPercent: assertNumberRange(
          obj.subscriptionPercent,
          'subscriptionPercent',
          0,
          100,
        ),
        deliveryPercent: assertNumberRange(obj.deliveryPercent, 'deliveryPercent', 0, 100),
      };
      const parseOverrideMap = (
        rawMap: unknown,
        fieldName: string,
      ): Record<string, number> | undefined => {
        if (rawMap === undefined) return undefined;
        const rec = assertRecord(rawMap, fieldName);
        const out: Record<string, number> = {};
        for (const [k, v] of Object.entries(rec)) {
          const cleanKey = assertNonEmptyString(k, `${fieldName}.key`, 80);
          out[cleanKey] = assertNumberRange(v, `${fieldName}.${cleanKey}`, 0, 100);
        }
        return out;
      };
      const catOverrides = parseOverrideMap(obj.categoryOverrides, 'categoryOverrides');
      if (catOverrides !== undefined) result.categoryOverrides = catOverrides;
      const sellerOverrides = parseOverrideMap(obj.sellerOverrides, 'sellerOverrides');
      if (sellerOverrides !== undefined) result.sellerOverrides = sellerOverrides;
      return result;
    },
  },

  'sales.rules': {
    key: 'sales.rules',
    domain: 'sales_types',
    label: 'Types de vente et validation documents',
    defaultValue: {
      allowPhysical: true,
      allowDigital: true,
      requireDocumentApproval: true,
    },
    validate: (raw) => {
      const obj = assertRecord(raw, 'sales.rules');
      const allowPhysical = assertBoolean(obj.allowPhysical, 'allowPhysical');
      const allowDigital = assertBoolean(obj.allowDigital, 'allowDigital');
      if (!allowPhysical && !allowDigital) {
        throw new AppError(
          400,
          'VALIDATION_ERROR',
          'Au moins un type de vente (physique ou numérique) doit être autorisé.',
        );
      }
      return {
        allowPhysical,
        allowDigital,
        requireDocumentApproval: assertBoolean(
          obj.requireDocumentApproval,
          'requireDocumentApproval',
        ),
      };
    },
  },

  'subscriptions.rules': {
    key: 'subscriptions.rules',
    domain: 'subscriptions',
    label: 'Règles des abonnements',
    defaultValue: {
      gracePeriodDays: 3,
      autoRenewDefault: true,
      reminderDaysBefore: 3,
    },
    validate: (raw) => {
      const obj = assertRecord(raw, 'subscriptions.rules');
      const result: SubscriptionsRulesSetting = {
        gracePeriodDays: assertIntRange(obj.gracePeriodDays, 'gracePeriodDays', 0, 60),
        autoRenewDefault: assertBoolean(obj.autoRenewDefault, 'autoRenewDefault'),
        reminderDaysBefore: assertIntRange(obj.reminderDaysBefore, 'reminderDaysBefore', 0, 30),
      };
      if (obj.tempLinkTtlSeconds !== undefined) {
        result.tempLinkTtlSeconds = assertIntRange(
          obj.tempLinkTtlSeconds,
          'tempLinkTtlSeconds',
          30,
          600,
        );
      }
      if (obj.freeTrialDays !== undefined) {
        result.freeTrialDays = assertIntRange(obj.freeTrialDays, 'freeTrialDays', 0, 90);
      }
      return result;
    },
  },

  'subscriptions.revenue_share': {
    key: 'subscriptions.revenue_share',
    domain: 'subscription_revenue_share',
    label: "Répartition des revenus d'abonnement",
    defaultValue: {
      mode: 'pages_read',
      payoutCycle: 'monthly',
    },
    validate: (raw) => {
      const obj = assertRecord(raw, 'subscriptions.revenue_share');
      if (obj.mode !== 'pages_read' && obj.mode !== 'reads' && obj.mode !== 'flat') {
        throw new AppError(400, 'VALIDATION_ERROR', 'mode doit être pages_read, reads ou flat.');
      }
      if (obj.payoutCycle !== 'weekly' && obj.payoutCycle !== 'monthly') {
        throw new AppError(400, 'VALIDATION_ERROR', 'payoutCycle doit être weekly ou monthly.');
      }
      return { mode: obj.mode, payoutCycle: obj.payoutCycle };
    },
  },

  'delivery.rules': {
    key: 'delivery.rules',
    domain: 'delivery',
    label: 'Règles de livraison et suivi GPS',
    defaultValue: {
      pricingMode: 'distance',
      flatFeeXof: 1000,
      baseFeeXof: 500,
      perKmXof: 150,
      searchRadiusKm: 8,
      acceptTimeoutSec: 60,
      gpsIntervalSec: 10,
      courierSharePercent: 85,
    },
    validate: (raw) => {
      const obj = assertRecord(raw, 'delivery.rules');
      if (obj.pricingMode !== 'flat' && obj.pricingMode !== 'distance') {
        throw new AppError(400, 'VALIDATION_ERROR', 'pricingMode doit être flat ou distance.');
      }
      const result: DeliveryRulesSetting = {
        pricingMode: obj.pricingMode,
        flatFeeXof: assertIntRange(obj.flatFeeXof, 'flatFeeXof', 0, 1_000_000),
        baseFeeXof: assertIntRange(obj.baseFeeXof, 'baseFeeXof', 0, 1_000_000),
        perKmXof: assertIntRange(obj.perKmXof, 'perKmXof', 0, 100_000),
        searchRadiusKm: assertNumberRange(obj.searchRadiusKm, 'searchRadiusKm', 0.5, 200),
        acceptTimeoutSec: assertIntRange(obj.acceptTimeoutSec, 'acceptTimeoutSec', 10, 600),
        gpsIntervalSec: assertIntRange(obj.gpsIntervalSec, 'gpsIntervalSec', 3, 120),
        courierSharePercent: assertNumberRange(obj.courierSharePercent, 'courierSharePercent', 0, 100),
      };
      if (obj.allowClientCancelBeforePickup !== undefined) {
        result.allowClientCancelBeforePickup = assertBoolean(
          obj.allowClientCancelBeforePickup,
          'allowClientCancelBeforePickup',
        );
      }
      if (obj.freeCancelWindowMinutes !== undefined) {
        result.freeCancelWindowMinutes = assertIntRange(
          obj.freeCancelWindowMinutes,
          'freeCancelWindowMinutes',
          0,
          1440,
        );
      }
      if (obj.refundDeliveryFeeAfterCourierAssigned !== undefined) {
        result.refundDeliveryFeeAfterCourierAssigned = assertBoolean(
          obj.refundDeliveryFeeAfterCourierAssigned,
          'refundDeliveryFeeAfterCourierAssigned',
        );
      }
      if (obj.cancellationPenaltyPercent !== undefined) {
        result.cancellationPenaltyPercent = assertNumberRange(
          obj.cancellationPenaltyPercent,
          'cancellationPenaltyPercent',
          0,
          50,
        );
      }
      if (obj.maxDispatchAttempts !== undefined) {
        result.maxDispatchAttempts = assertIntRange(
          obj.maxDispatchAttempts,
          'maxDispatchAttempts',
          1,
          5,
        );
      }
      if (obj.radiusExpansionFactor !== undefined) {
        result.radiusExpansionFactor = assertNumberRange(
          obj.radiusExpansionFactor,
          'radiusExpansionFactor',
          1,
          3,
        );
      }
      return result;
    },
  },

  'wallet.rules': {
    key: 'wallet.rules',
    domain: 'wallet',
    label: 'Règles du portefeuille et retraits',
    defaultValue: {
      minTopupXof: 500,
      minWithdrawalXof: 2000,
      dailyLimitXof: 500000,
      withdrawalDelayHours: 24,
      withdrawalApproval: 'manual',
    },
    validate: (raw) => {
      const obj = assertRecord(raw, 'wallet.rules');
      if (obj.withdrawalApproval !== 'manual' && obj.withdrawalApproval !== 'auto') {
        throw new AppError(400, 'VALIDATION_ERROR', 'withdrawalApproval doit être manual ou auto.');
      }
      return {
        minTopupXof: assertIntRange(obj.minTopupXof, 'minTopupXof', 100, 10_000_000),
        minWithdrawalXof: assertIntRange(obj.minWithdrawalXof, 'minWithdrawalXof', 100, 10_000_000),
        dailyLimitXof: assertIntRange(obj.dailyLimitXof, 'dailyLimitXof', 1000, 100_000_000),
        withdrawalDelayHours: assertIntRange(obj.withdrawalDelayHours, 'withdrawalDelayHours', 0, 720),
        withdrawalApproval: obj.withdrawalApproval,
      };
    },
  },

  'onboarding.rules': {
    key: 'onboarding.rules',
    domain: 'seller_courier_onboarding',
    label: 'Validation des vendeurs et livreurs',
    defaultValue: {
      sellerApproval: 'manual',
      courierApproval: 'manual',
      requiredCourierDocs: ['id_card', 'driver_license'],
    },
    validate: (raw) => {
      const obj = assertRecord(raw, 'onboarding.rules');
      if (obj.sellerApproval !== 'manual' && obj.sellerApproval !== 'auto') {
        throw new AppError(400, 'VALIDATION_ERROR', 'sellerApproval doit être manual ou auto.');
      }
      if (obj.courierApproval !== 'manual' && obj.courierApproval !== 'auto') {
        throw new AppError(400, 'VALIDATION_ERROR', 'courierApproval doit être manual ou auto.');
      }
      if (!Array.isArray(obj.requiredCourierDocs)) {
        throw new AppError(400, 'VALIDATION_ERROR', 'requiredCourierDocs doit être une liste.');
      }
      const requiredCourierDocs = obj.requiredCourierDocs.map((d) =>
        assertNonEmptyString(d, 'requiredCourierDocs[]', 40),
      );
      const out: OnboardingRulesSetting = {
        sellerApproval: obj.sellerApproval,
        courierApproval: obj.courierApproval,
        requiredCourierDocs,
      };
      if (obj.requiredSellerFields !== undefined) {
        if (!Array.isArray(obj.requiredSellerFields)) {
          throw new AppError(400, 'VALIDATION_ERROR', 'requiredSellerFields doit être une liste.');
        }
        out.requiredSellerFields = obj.requiredSellerFields.map((f) =>
          assertNonEmptyString(f, 'requiredSellerFields[]', 40),
        );
      }
      return out;
    },
  },

  'catalog.visitor_rules': {
    key: 'catalog.visitor_rules',
    domain: 'visitor_catalog',
    label: 'Catalogue visible aux visiteurs',
    defaultValue: {
      summaryMaxChars: 180,
      maxPublicDocuments: 24,
    },
    validate: (raw) => {
      const obj = assertRecord(raw, 'catalog.visitor_rules');
      return {
        summaryMaxChars: assertIntRange(obj.summaryMaxChars, 'summaryMaxChars', 40, 1000),
        maxPublicDocuments: assertIntRange(obj.maxPublicDocuments, 'maxPublicDocuments', 1, 200),
      };
    },
  },

  'content.notifications': {
    key: 'content.notifications',
    domain: 'content_notifications',
    label: 'Contenu, CGU et langue par défaut',
    defaultValue: {
      termsVersion: '2026.1',
      defaultLocale: 'fr',
    },
    validate: (raw) => {
      const obj = assertRecord(raw, 'content.notifications');
      const out: ContentNotificationsSetting = {
        termsVersion: assertNonEmptyString(obj.termsVersion, 'termsVersion', 32),
        defaultLocale: assertNonEmptyString(obj.defaultLocale, 'defaultLocale', 10).toLowerCase(),
      };
      if (obj.termsSummary !== undefined && obj.termsSummary !== '') {
        out.termsSummary = assertNonEmptyString(obj.termsSummary, 'termsSummary', 1000);
      }
      if (obj.welcomeSmsTemplate !== undefined && obj.welcomeSmsTemplate !== '') {
        out.welcomeSmsTemplate = assertNonEmptyString(
          obj.welcomeSmsTemplate,
          'welcomeSmsTemplate',
          320,
        );
      }
      if (obj.orderConfirmedSmsTemplate !== undefined && obj.orderConfirmedSmsTemplate !== '') {
        out.orderConfirmedSmsTemplate = assertNonEmptyString(
          obj.orderConfirmedSmsTemplate,
          'orderConfirmedSmsTemplate',
          320,
        );
      }
      if (obj.deliveryArrivedSmsTemplate !== undefined && obj.deliveryArrivedSmsTemplate !== '') {
        out.deliveryArrivedSmsTemplate = assertNonEmptyString(
          obj.deliveryArrivedSmsTemplate,
          'deliveryArrivedSmsTemplate',
          320,
        );
      }
      return out;
    },
  },
};

export const ALL_SETTING_KEYS = Object.keys(SETTING_DEFINITIONS) as SettingKey[];

export function isSettingKey(key: string): key is SettingKey {
  return key in SETTING_DEFINITIONS;
}

export function resolvePhysicalCommissionPercent(
  commissions: CommissionsRatesSetting,
  context?: { sellerId?: string | null; category?: string | null },
): number {
  if (context?.sellerId && commissions.sellerOverrides) {
    const sellerRate = commissions.sellerOverrides[context.sellerId];
    if (typeof sellerRate === 'number' && Number.isFinite(sellerRate)) {
      return Math.min(100, Math.max(0, sellerRate));
    }
  }
  if (context?.category && commissions.categoryOverrides) {
    const catKey = context.category.trim();
    const catRate =
      commissions.categoryOverrides[catKey] ??
      commissions.categoryOverrides[catKey.toLowerCase()];
    if (typeof catRate === 'number' && Number.isFinite(catRate)) {
      return Math.min(100, Math.max(0, catRate));
    }
  }
  return Math.min(100, Math.max(0, Number(commissions.physicalPercent) || 0));
}

interface SettingDbRow {
  setting_key: string;
  domain: string;
  value_json: string;
  default_value_json: string;
  effective_at: string;
  updated_by: string | null;
  updated_at: string;
}

interface SettingHistoryDbRow {
  id: string;
  setting_key: string;
  previous_value_json: string | null;
  new_value_json: string;
  effective_at: string;
  changed_by: string | null;
  changed_by_email: string | null;
  changed_by_name: string | null;
  changed_at: string;
}

interface KvCachedSetting {
  configuredValue: unknown;
  defaultValue: unknown;
  effectiveAt: string;
  fallbackEffectiveValue: unknown;
}

const KV_CACHE_TTL_SECONDS = 300;

function kvKeyFor(key: SettingKey): string {
  return `settings:v1:${key}`;
}

function hasUsableKv(kv: KVNamespace | undefined): kv is KVNamespace {
  return Boolean(kv && typeof kv.get === 'function' && typeof kv.put === 'function');
}

function safeJsonParse<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function parseDateMs(value: string): number {
  const normalized = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(value)
    ? `${value.replace(' ', 'T')}Z`
    : value;
  const ms = Date.parse(normalized);
  return Number.isFinite(ms) ? ms : 0;
}

async function readFallbackEffectiveValue<K extends SettingKey>(
  db: D1Database,
  key: K,
  defaultValue: SettingValueMap[K],
  nowIso: string,
): Promise<SettingValueMap[K]> {
  try {
    const historyRow = await db
      .prepare(
        `SELECT new_value_json
         FROM settings_history
         WHERE setting_key = ? AND effective_at <= ?
         ORDER BY effective_at DESC, changed_at DESC, rowid DESC
         LIMIT 1`,
      )
      .bind(key, nowIso)
      .first<{ new_value_json: string }>();

    if (historyRow) {
      return safeJsonParse(historyRow.new_value_json, defaultValue);
    }
  } catch {
    // Tolérance si table absente en test minimal
  }
  return defaultValue;
}

async function writeSettingToKv(
  env: EnvBindings,
  key: SettingKey,
  payload: KvCachedSetting,
): Promise<void> {
  if (!hasUsableKv(env.SETTINGS_KV)) return;
  try {
    await env.SETTINGS_KV.put(kvKeyFor(key), JSON.stringify(payload), {
      expirationTtl: KV_CACHE_TTL_SECONDS,
    });
  } catch {
    // Ne jamais bloquer l'écriture métier si le cache KV échoue
  }
}

export async function invalidateSettingCache(env: EnvBindings, key: SettingKey): Promise<void> {
  if (!env.SETTINGS_KV || typeof env.SETTINGS_KV.delete !== 'function') return;
  try {
    await env.SETTINGS_KV.delete(kvKeyFor(key));
  } catch {
    // Ignore cache delete failure
  }
}

export async function getSetting<K extends SettingKey>(
  env: EnvBindings,
  key: K,
  nowMs = Date.now(),
): Promise<SettingValueMap[K]> {
  const def = SETTING_DEFINITIONS[key];

  if (hasUsableKv(env.SETTINGS_KV)) {
    try {
      const cachedRaw = await env.SETTINGS_KV.get(kvKeyFor(key));
      if (cachedRaw) {
        const cached = safeJsonParse<KvCachedSetting | null>(cachedRaw, null);
        if (cached) {
          const isEffective = parseDateMs(cached.effectiveAt) <= nowMs;
          return (isEffective ? cached.configuredValue : cached.fallbackEffectiveValue) as SettingValueMap[K];
        }
      }
    } catch {
      // Fallback vers D1
    }
  }

  let row: SettingDbRow | null = null;
  try {
    row = await env.DB.prepare(
      `SELECT setting_key, domain, value_json, default_value_json, effective_at, updated_by, updated_at
       FROM settings WHERE setting_key = ? LIMIT 1`,
    )
      .bind(key)
      .first<SettingDbRow>();
  } catch {
    return def.defaultValue;
  }

  if (!row) {
    await writeSettingToKv(env, key, {
      configuredValue: def.defaultValue,
      defaultValue: def.defaultValue,
      effectiveAt: '1970-01-01T00:00:00.000Z',
      fallbackEffectiveValue: def.defaultValue,
    });
    return def.defaultValue;
  }

  const configuredValue = safeJsonParse<SettingValueMap[K]>(row.value_json, def.defaultValue);
  const defaultValue = safeJsonParse<SettingValueMap[K]>(row.default_value_json, def.defaultValue);
  const nowIso = new Date(nowMs).toISOString();
  const isEffective = parseDateMs(row.effective_at) <= nowMs;
  const fallbackEffectiveValue = isEffective
    ? configuredValue
    : await readFallbackEffectiveValue(env.DB, key, defaultValue, nowIso);

  await writeSettingToKv(env, key, {
    configuredValue,
    defaultValue,
    effectiveAt: row.effective_at,
    fallbackEffectiveValue,
  });

  return isEffective ? configuredValue : fallbackEffectiveValue;
}

export interface SettingRecordView<K extends SettingKey = SettingKey> {
  key: K;
  domain: SettingDomain;
  label: string;
  value: SettingValueMap[K];
  effectiveValue: SettingValueMap[K];
  defaultValue: SettingValueMap[K];
  effectiveAt: string;
  updatedBy: string | null;
  updatedAt: string | null;
  isDefault: boolean;
}

export interface SettingHistoryView {
  id: string;
  settingKey: SettingKey;
  previousValue: unknown;
  newValue: unknown;
  effectiveAt: string;
  changedBy: string | null;
  changedByEmail: string | null;
  changedByName: string | null;
  changedAt: string;
}

export async function listAllSettings(
  env: EnvBindings,
  nowMs = Date.now(),
): Promise<SettingRecordView[]> {
  const rows = await env.DB.prepare(
    `SELECT setting_key, domain, value_json, default_value_json, effective_at, updated_by, updated_at
     FROM settings`,
  ).all<SettingDbRow>();

  const rowMap = new Map<string, SettingDbRow>();
  for (const row of rows.results) {
    rowMap.set(row.setting_key, row);
  }

  const nowIso = new Date(nowMs).toISOString();

  // Résoudre en parallèle uniquement les clés planifiées dans le futur (0 requête supplémentaire pour les autres)
  return Promise.all(
    ALL_SETTING_KEYS.map(async (key): Promise<SettingRecordView> => {
      const def = SETTING_DEFINITIONS[key];
      const row = rowMap.get(key);

      if (!row) {
        return {
          key,
          domain: def.domain,
          label: def.label,
          value: def.defaultValue,
          effectiveValue: def.defaultValue,
          defaultValue: def.defaultValue,
          effectiveAt: '1970-01-01T00:00:00.000Z',
          updatedBy: null,
          updatedAt: null,
          isDefault: true,
        };
      }

      const configured = safeJsonParse(row.value_json, def.defaultValue);
      const defaultVal = safeJsonParse(row.default_value_json, def.defaultValue);
      const isEffective = parseDateMs(row.effective_at) <= nowMs;
      const effectiveValue = isEffective
        ? configured
        : await readFallbackEffectiveValue(env.DB, key, defaultVal, nowIso);

      return {
        key,
        domain: def.domain,
        label: def.label,
        value: configured,
        effectiveValue,
        defaultValue: defaultVal,
        effectiveAt: row.effective_at,
        updatedBy: row.updated_by,
        updatedAt: row.updated_at,
        isDefault: JSON.stringify(configured) === JSON.stringify(defaultVal),
      };
    }),
  );
}

export async function getSettingWithHistory<K extends SettingKey>(
  env: EnvBindings,
  key: K,
  nowMs = Date.now(),
): Promise<{ setting: SettingRecordView<K>; history: SettingHistoryView[] }> {
  const def = SETTING_DEFINITIONS[key];
  const row = await env.DB.prepare(
    `SELECT setting_key, domain, value_json, default_value_json, effective_at, updated_by, updated_at
     FROM settings WHERE setting_key = ? LIMIT 1`,
  )
    .bind(key)
    .first<SettingDbRow>();

  const effectiveValue = await getSetting(env, key, nowMs);
  const configured = row ? safeJsonParse(row.value_json, def.defaultValue) : def.defaultValue;
  const defaultVal = row ? safeJsonParse(row.default_value_json, def.defaultValue) : def.defaultValue;

  const historyRows = await env.DB.prepare(
    `SELECT
       h.id,
       h.setting_key,
       h.previous_value_json,
       h.new_value_json,
       h.effective_at,
       h.changed_by,
       u.email AS changed_by_email,
       u.full_name AS changed_by_name,
       h.changed_at
     FROM settings_history h
     LEFT JOIN users u ON u.id = h.changed_by
     WHERE h.setting_key = ?
     ORDER BY h.changed_at DESC, h.rowid DESC
     LIMIT 50`,
  )
    .bind(key)
    .all<SettingHistoryDbRow>();

  return {
    setting: {
      key,
      domain: def.domain,
      label: def.label,
      value: configured,
      effectiveValue,
      defaultValue: defaultVal,
      effectiveAt: row?.effective_at ?? '1970-01-01T00:00:00.000Z',
      updatedBy: row?.updated_by ?? null,
      updatedAt: row?.updated_at ?? null,
      isDefault: JSON.stringify(configured) === JSON.stringify(defaultVal),
    },
    history: historyRows.results.map((h) => ({
      id: h.id,
      settingKey: key,
      previousValue: h.previous_value_json ? safeJsonParse(h.previous_value_json, null) : null,
      newValue: safeJsonParse(h.new_value_json, null),
      effectiveAt: h.effective_at,
      changedBy: h.changed_by,
      changedByEmail: h.changed_by_email,
      changedByName: h.changed_by_name,
      changedAt: h.changed_at,
    })),
  };
}

export async function updateSettingValue<K extends SettingKey>(
  env: EnvBindings,
  params: {
    key: K;
    rawValue: unknown;
    adminId: string;
    effectiveAt?: string;
    auditAction?: string;
    auditDetails?: Record<string, unknown>;
  },
): Promise<{ setting: SettingRecordView<K>; historyId: string }> {
  const def = SETTING_DEFINITIONS[params.key];
  const validatedValue = def.validate(params.rawValue);

  let effectiveAtIso = new Date().toISOString();
  if (params.effectiveAt !== undefined) {
    const parsedMs = Date.parse(params.effectiveAt);
    if (!Number.isFinite(parsedMs)) {
      throw new AppError(400, 'VALIDATION_ERROR', "Date d'effet invalide (format ISO attendu).");
    }
    effectiveAtIso = new Date(parsedMs).toISOString();
  }

  const existing = await env.DB.prepare(
    'SELECT value_json, default_value_json, effective_at FROM settings WHERE setting_key = ? LIMIT 1',
  )
    .bind(params.key)
    .first<{ value_json: string; default_value_json: string; effective_at: string }>();

  const defaultJson = existing?.default_value_json ?? JSON.stringify(def.defaultValue);
  const previousJson = existing?.value_json ?? defaultJson;
  const newJson = JSON.stringify(validatedValue);
  const nowIso = new Date().toISOString();
  const historyId = crypto.randomUUID();

  await env.DB.prepare(
    `INSERT INTO settings (setting_key, domain, value_json, default_value_json, effective_at, updated_by, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(setting_key) DO UPDATE SET
       value_json = excluded.value_json,
       effective_at = excluded.effective_at,
       updated_by = excluded.updated_by,
       updated_at = excluded.updated_at`,
  )
    .bind(params.key, def.domain, newJson, defaultJson, effectiveAtIso, params.adminId, nowIso)
    .run();

  await env.DB.prepare(
    `INSERT INTO settings_history (id, setting_key, previous_value_json, new_value_json, effective_at, changed_by, changed_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  )
    .bind(historyId, params.key, previousJson, newJson, effectiveAtIso, params.adminId, nowIso)
    .run();

  await recordAdminAuditLog(env.DB, {
    adminId: params.adminId,
    action: params.auditAction ?? 'setting_updated',
    targetType: 'setting',
    targetId: params.key,
    details: { historyId, effectiveAt: effectiveAtIso, ...(params.auditDetails ?? {}) },
  });

  // Mettre à jour le cache KV immédiatement après modification admin
  await invalidateSettingCache(env, params.key);
  const effectiveValue = await getSetting(env, params.key);

  return {
    historyId,
    setting: {
      key: params.key,
      domain: def.domain,
      label: def.label,
      value: validatedValue,
      effectiveValue,
      defaultValue: safeJsonParse(defaultJson, def.defaultValue),
      effectiveAt: effectiveAtIso,
      updatedBy: params.adminId,
      updatedAt: nowIso,
      isDefault: newJson === defaultJson,
    },
  };
}
