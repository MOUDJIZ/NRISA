import { adminFetch } from './adminHttp';
import { AdminApiError } from './adminAuth';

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

export interface AdminSettingRecord<K extends SettingKey = SettingKey> {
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

export interface AdminSettingHistoryEntry {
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

export interface RollbackSettingOptions {
  target?: 'new' | 'previous';
  effectiveAt?: string;
}

export interface AdminSettingsClient {
  listSettings(accessToken: string): Promise<{ settings: AdminSettingRecord[] }>;
  getSetting<K extends SettingKey>(
    accessToken: string,
    key: K,
  ): Promise<{ setting: AdminSettingRecord<K>; history: AdminSettingHistoryEntry[] }>;
  updateSetting<K extends SettingKey>(
    accessToken: string,
    key: K,
    value: SettingValueMap[K],
    effectiveAt?: string,
  ): Promise<{ ok: true; historyId: string; setting: AdminSettingRecord<K> }>;
  resetSetting<K extends SettingKey>(
    accessToken: string,
    key: K,
    effectiveAt?: string,
  ): Promise<{ ok: true; historyId: string; setting: AdminSettingRecord<K> }>;
  rollbackSetting<K extends SettingKey>(
    accessToken: string,
    key: K,
    historyId: string,
    options?: RollbackSettingOptions,
  ): Promise<{ ok: true; historyId: string; setting: AdminSettingRecord<K> }>;
}

const DEFAULT_API_BASE = import.meta.env.VITE_API_URL || 'http://127.0.0.1:8787';

async function parseJsonOrThrow<T>(res: Response): Promise<T> {
  const text = await res.text();
  let data: unknown = null;
  if (text.trim()) {
    try {
      data = JSON.parse(text);
    } catch {
      data = null;
    }
  }
  if (!res.ok) {
    const errObj =
      data && typeof data === 'object' && 'error' in data
        ? (data as { error?: { code?: string; message?: string } }).error
        : undefined;
    throw new AdminApiError(
      errObj?.code || 'ADMIN_SETTINGS_ERROR',
      errObj?.message || 'Erreur lors du traitement des paramÃ¨tres plateforme.',
      res.status,
    );
  }
  return data as T;
}

export class HttpAdminSettingsClient implements AdminSettingsClient {
  constructor(private readonly apiBase: string = DEFAULT_API_BASE) {}

  async listSettings(accessToken: string): Promise<{ settings: AdminSettingRecord[] }> {
    const res = await adminFetch(`${this.apiBase}/v1/admin/settings`, {
      method: 'GET',
      headers: {
        Accept: 'application/json',
        Authorization: `Bearer ${accessToken}`,
      },
    });
    return parseJsonOrThrow<{ settings: AdminSettingRecord[] }>(res);
  }

  async getSetting<K extends SettingKey>(
    accessToken: string,
    key: K,
  ): Promise<{ setting: AdminSettingRecord<K>; history: AdminSettingHistoryEntry[] }> {
    const res = await adminFetch(`${this.apiBase}/v1/admin/settings/${encodeURIComponent(key)}`, {
      method: 'GET',
      headers: {
        Accept: 'application/json',
        Authorization: `Bearer ${accessToken}`,
      },
    });
    return parseJsonOrThrow<{
      setting: AdminSettingRecord<K>;
      history: AdminSettingHistoryEntry[];
    }>(res);
  }

  async updateSetting<K extends SettingKey>(
    accessToken: string,
    key: K,
    value: SettingValueMap[K],
    effectiveAt?: string,
  ): Promise<{ ok: true; historyId: string; setting: AdminSettingRecord<K> }> {
    const res = await adminFetch(`${this.apiBase}/v1/admin/settings/${encodeURIComponent(key)}`, {
      method: 'PUT',
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/json',
        Authorization: `Bearer ${accessToken}`,
      },
      body: JSON.stringify({
        value,
        ...(effectiveAt ? { effectiveAt } : {}),
      }),
    });
    return parseJsonOrThrow<{ ok: true; historyId: string; setting: AdminSettingRecord<K> }>(res);
  }

  async resetSetting<K extends SettingKey>(
    accessToken: string,
    key: K,
    effectiveAt?: string,
  ): Promise<{ ok: true; historyId: string; setting: AdminSettingRecord<K> }> {
    const res = await adminFetch(`${this.apiBase}/v1/admin/settings/${encodeURIComponent(key)}/reset`, {
      method: 'POST',
      headers: {
        Accept: 'application/json',
        ...(effectiveAt ? { 'Content-Type': 'application/json' } : {}),
        Authorization: `Bearer ${accessToken}`,
      },
      ...(effectiveAt ? { body: JSON.stringify({ effectiveAt }) } : {}),
    });
    return parseJsonOrThrow<{ ok: true; historyId: string; setting: AdminSettingRecord<K> }>(res);
  }

  async rollbackSetting<K extends SettingKey>(
    accessToken: string,
    key: K,
    historyId: string,
    options?: RollbackSettingOptions,
  ): Promise<{ ok: true; historyId: string; setting: AdminSettingRecord<K> }> {
    const res = await adminFetch(
      `${this.apiBase}/v1/admin/settings/${encodeURIComponent(key)}/rollback`,
      {
        method: 'POST',
        headers: {
          Accept: 'application/json',
          'Content-Type': 'application/json',
          Authorization: `Bearer ${accessToken}`,
        },
        body: JSON.stringify({
          historyId,
          ...(options?.target ? { target: options.target } : {}),
          ...(options?.effectiveAt ? { effectiveAt: options.effectiveAt } : {}),
        }),
      },
    );
    return parseJsonOrThrow<{ ok: true; historyId: string; setting: AdminSettingRecord<K> }>(res);
  }
}
