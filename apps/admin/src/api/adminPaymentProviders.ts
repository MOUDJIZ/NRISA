import { adminFetch } from './adminHttp';
import { AdminApiError } from './adminAuth';

export type PaymentProviderCode =
  | 'sandbox'
  | 'ligdicash'
  | 'cinetpay'
  | 'fedapay'
  | 'paydunya'
  | 'paystack'
  | 'custom_http';

export type PaymentProviderMode = 'sandbox' | 'live';
export type TopupPaymentMethod = 'mobile_money' | 'card';

export interface PaymentProviderCatalogEntry {
  code: PaymentProviderCode;
  name: string;
  region: string;
  defaultBaseUrl: string;
  supportedMethods: TopupPaymentMethod[];
  setupSummary: string;
}

export interface ManualMoneyPolicy {
  requireManualPaymentApproval: boolean;
  enforceManualWithdrawals: boolean;
  disableAutoRenewSubscriptions: boolean;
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

export interface UpdatePaymentProviderPayload {
  providerCode: PaymentProviderCode;
  displayName?: string;
  mode: PaymentProviderMode;
  isActive: boolean;
  baseUrl: string;
  publicKey: string;
  apiSecret?: string;
  clearApiSecret?: boolean;
  webhookSecret?: string;
  clearWebhookSecret?: boolean;
  callbackUrl: string;
  supportedMethods: TopupPaymentMethod[];
  requireManualPaymentApproval: boolean;
  enforceManualWithdrawals: boolean;
  disableAutoRenewSubscriptions: boolean;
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

export interface PaymentProviderTestResult {
  ok: boolean;
  status: 'ok' | 'error';
  message: string;
  testedAt: string;
}

export interface AdminPaymentProvidersClient {
  getConfig(accessToken: string): Promise<{
    config: PaymentProviderConfigView;
    catalog: PaymentProviderCatalogEntry[];
  }>;
  updateConfig(
    accessToken: string,
    payload: UpdatePaymentProviderPayload,
  ): Promise<{ config: PaymentProviderConfigView }>;
  testConnection(accessToken: string): Promise<{ result: PaymentProviderTestResult }>;
  listPendingPayments(accessToken: string): Promise<{ payments: PendingManualPaymentView[] }>;
  approvePendingPayment(
    accessToken: string,
    transactionId: string,
    note?: string,
  ): Promise<{ approval: { transactionId: string; status: string; balanceAfter?: number } }>;
  rejectPendingPayment(
    accessToken: string,
    transactionId: string,
    reason: string,
  ): Promise<{ rejection: { transactionId: string; status: string } }>;
}

const DEFAULT_API_BASE = import.meta.env.VITE_API_BASE_URL || 'http://127.0.0.1:8787';

export class HttpAdminPaymentProvidersClient implements AdminPaymentProvidersClient {
  constructor(private readonly baseUrl = DEFAULT_API_BASE) {}

  private async request<T>(
    path: string,
    accessToken: string,
    init: RequestInit = {},
  ): Promise<T> {
    const res = await adminFetch(`${this.baseUrl.replace(/\/+$/, '')}${path}`, {
      ...init,
      headers: {
        Authorization: `Bearer ${accessToken}`,
        ...(init.body ? { 'Content-Type': 'application/json' } : {}),
        ...(init.headers ?? {}),
      },
    });
    const text = await res.text();
    let parsed: Record<string, unknown> | null = null;
    if (text) {
      try {
        parsed = JSON.parse(text) as Record<string, unknown>;
      } catch {
        parsed = null;
      }
    }
    if (!res.ok) {
      const errObj = (parsed?.error ?? {}) as { code?: string; message?: string };
      throw new AdminApiError(
        errObj.code || `HTTP_${res.status}`,
        errObj.message || 'Erreur API passerelle de paiement.',
        res.status,
      );
    }
    return (parsed ?? {}) as T;
  }

  getConfig(accessToken: string) {
    return this.request<{
      config: PaymentProviderConfigView;
      catalog: PaymentProviderCatalogEntry[];
    }>('/v1/admin/payment-providers/config', accessToken);
  }

  updateConfig(accessToken: string, payload: UpdatePaymentProviderPayload) {
    return this.request<{ config: PaymentProviderConfigView }>(
      '/v1/admin/payment-providers/config',
      accessToken,
      {
        method: 'PUT',
        body: JSON.stringify(payload),
      },
    );
  }

  testConnection(accessToken: string) {
    return this.request<{ result: PaymentProviderTestResult }>(
      '/v1/admin/payment-providers/config/test',
      accessToken,
      { method: 'POST' },
    );
  }

  listPendingPayments(accessToken: string) {
    return this.request<{ payments: PendingManualPaymentView[] }>(
      '/v1/admin/payment-providers/pending-payments',
      accessToken,
    );
  }

  approvePendingPayment(accessToken: string, transactionId: string, note?: string) {
    return this.request<{ approval: { transactionId: string; status: string; balanceAfter?: number } }>(
      `/v1/admin/payment-providers/pending-payments/${encodeURIComponent(transactionId)}/approve`,
      accessToken,
      {
        method: 'POST',
        body: JSON.stringify(note ? { note } : {}),
      },
    );
  }

  rejectPendingPayment(accessToken: string, transactionId: string, reason: string) {
    return this.request<{ rejection: { transactionId: string; status: string } }>(
      `/v1/admin/payment-providers/pending-payments/${encodeURIComponent(transactionId)}/reject`,
      accessToken,
      {
        method: 'POST',
        body: JSON.stringify({ reason }),
      },
    );
  }
}
