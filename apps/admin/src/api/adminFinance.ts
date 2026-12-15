import { adminFetch } from './adminHttp';
import { AdminApiError } from './adminAuth';

export type LedgerEntryTypeFilter =
  | 'topup'
  | 'payment'
  | 'earning'
  | 'withdrawal'
  | 'refund'
  | 'commission';

export interface AdminFinanceSummaryResponse {
  currency: string;
  period: { from: string | null; to: string | null };
  commissionRates: {
    physicalPercent: number;
    subscriptionPercent: number;
    deliveryPercent: number;
  };
  commissions: {
    physicalSalesAmount: number;
    physicalOrdersCount: number;
    physicalGrossVolume: number;
    deliveryAmount: number;
    deliveriesCount: number;
    deliveryFeesTotal: number;
    courierPayoutsTotal: number;
    subscriptionAmount: number;
    subscriptionCyclesCount: number;
    subscriptionGrossPool: number;
    subscriptionDistributedToSellers: number;
    totalCommissions: number;
  };
  ledgerByType: Record<LedgerEntryTypeFilter, { count: number; amount: number }>;
  aggregator: {
    succeededCount: number;
    succeededAmount: number;
    succeededFees: number;
    pendingCount: number;
    failedCount: number;
  };
  withdrawals: {
    pendingCount: number;
    pendingAmount: number;
    completedCount: number;
    completedAmount: number;
    rejectedCount: number;
  };
  refunds: {
    totalCount: number;
    totalAmount: number;
  };
  ledgerHealth: {
    valid: boolean;
    walletsChecked: number;
    invalidWallets: number;
    totalNetBalance: number;
    totalCredits: number;
    totalDebits: number;
    entriesCount: number;
    withdrawalsConsistent: boolean;
    refundsConsistent: boolean;
    issues: string[];
  };
}

export interface AdminLedgerTransactionItem {
  id: string;
  walletId: string;
  user: {
    id: string;
    fullName: string;
    phone: string | null;
    email: string | null;
  };
  entryType: LedgerEntryTypeFilter;
  direction: 'credit' | 'debit';
  amount: number;
  currency: string;
  referenceType: string;
  referenceId: string;
  metadata: Record<string, unknown>;
  createdAt: string;
}

export interface AdminFinanceTransactionsResponse {
  transactions: AdminLedgerTransactionItem[];
  total: number;
  limit: number;
  offset: number;
}

export interface AdminPaymentTransactionItem {
  id: string;
  user: {
    id: string;
    fullName: string;
    phone: string | null;
  };
  purpose: string;
  paymentMethod: string;
  providerName: string;
  providerReference: string | null;
  countryCode: string;
  currency: string;
  amount: number;
  feeAmount: number;
  totalCharged: number;
  status: string;
  failureReason: string | null;
  ledgerEntryId: string | null;
  completedAt: string | null;
  createdAt: string;
}

export interface AdminPaymentTransactionsResponse {
  paymentTransactions: AdminPaymentTransactionItem[];
  total: number;
  limit: number;
  offset: number;
  countsByStatus: {
    pending: number;
    succeeded: number;
    failed: number;
    cancelled: number;
    expired: number;
  };
}

export interface AdminCommissionsResponse {
  currency: string;
  rates: {
    physicalPercent: number;
    subscriptionPercent: number;
    deliveryPercent: number;
  };
  totals: {
    physicalSales: number;
    deliveries: number;
    subscriptions: number;
    grandTotal: number;
  };
  recentPhysicalCommissions: Array<{
    orderId: string;
    status: string;
    documentTitle: string;
    sellerName: string;
    subtotalAmount: number;
    totalAmount: number;
    commissionAmount: number;
    currency: string;
    createdAt: string;
  }>;
  recentDeliveryCommissions: Array<{
    deliveryId: string;
    orderId: string;
    courierName: string;
    deliveryFee: number;
    courierPayout: number;
    commissionAmount: number;
    currency: string;
    deliveredAt: string | null;
  }>;
  recentSubscriptionCycles: Array<{
    id: string;
    periodKey: string;
    payoutCycle: string;
    allocationMode: string;
    currency: string;
    grossPoolAmount: number;
    commissionPercent: number;
    commissionAmount: number;
    distributedAmount: number;
    eligibleSellersCount: number;
    status: string;
    createdAt: string;
  }>;
}

export interface AdminFinanceClient {
  getSummary(
    accessToken: string,
    params?: { from?: string; to?: string },
  ): Promise<AdminFinanceSummaryResponse>;
  listTransactions(
    accessToken: string,
    params?: {
      entryType?: LedgerEntryTypeFilter;
      direction?: 'credit' | 'debit';
      q?: string;
      limit?: number;
      offset?: number;
    },
  ): Promise<AdminFinanceTransactionsResponse>;
  exportTransactionsCsv(
    accessToken: string,
    params?: {
      entryType?: LedgerEntryTypeFilter;
      direction?: 'credit' | 'debit';
      q?: string;
    },
  ): Promise<string>;
  listPaymentTransactions(
    accessToken: string,
    params?: {
      status?: string;
      paymentMethod?: string;
      purpose?: string;
      q?: string;
      limit?: number;
      offset?: number;
    },
  ): Promise<AdminPaymentTransactionsResponse>;
  getCommissions(accessToken: string, limit?: number): Promise<AdminCommissionsResponse>;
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
      errObj?.code || 'ADMIN_API_ERROR',
      errObj?.message || 'Erreur lors du chargement des donnÃ©es financiÃ¨res.',
      res.status,
    );
  }
  return data as T;
}

export class HttpAdminFinanceClient implements AdminFinanceClient {
  constructor(private readonly apiBase: string = DEFAULT_API_BASE) {}

  async getSummary(
    accessToken: string,
    params: { from?: string; to?: string } = {},
  ): Promise<AdminFinanceSummaryResponse> {
    const qs = new URLSearchParams();
    if (params.from) qs.set('from', params.from);
    if (params.to) qs.set('to', params.to);
    const query = qs.toString();

    const res = await adminFetch(`${this.apiBase}/v1/admin/finance/summary${query ? `?${query}` : ''}`, {
      method: 'GET',
      headers: {
        Accept: 'application/json',
        Authorization: `Bearer ${accessToken}`,
      },
    });
    return parseJsonOrThrow<AdminFinanceSummaryResponse>(res);
  }

  async listTransactions(
    accessToken: string,
    params: {
      entryType?: LedgerEntryTypeFilter;
      direction?: 'credit' | 'debit';
      q?: string;
      limit?: number;
      offset?: number;
    } = {},
  ): Promise<AdminFinanceTransactionsResponse> {
    const qs = new URLSearchParams();
    if (params.entryType) qs.set('entryType', params.entryType);
    if (params.direction) qs.set('direction', params.direction);
    if (params.q) qs.set('q', params.q);
    if (params.limit !== undefined) qs.set('limit', String(params.limit));
    if (params.offset !== undefined) qs.set('offset', String(params.offset));
    const query = qs.toString();

    const res = await adminFetch(
      `${this.apiBase}/v1/admin/finance/transactions${query ? `?${query}` : ''}`,
      {
        method: 'GET',
        headers: {
          Accept: 'application/json',
          Authorization: `Bearer ${accessToken}`,
        },
      },
    );
    return parseJsonOrThrow<AdminFinanceTransactionsResponse>(res);
  }

  async exportTransactionsCsv(
    accessToken: string,
    params: {
      entryType?: LedgerEntryTypeFilter;
      direction?: 'credit' | 'debit';
      q?: string;
    } = {},
  ): Promise<string> {
    const qs = new URLSearchParams();
    if (params.entryType) qs.set('entryType', params.entryType);
    if (params.direction) qs.set('direction', params.direction);
    if (params.q) qs.set('q', params.q);
    const query = qs.toString();

    const res = await adminFetch(
      `${this.apiBase}/v1/admin/finance/transactions/export${query ? `?${query}` : ''}`,
      {
        method: 'GET',
        headers: {
          Accept: 'text/csv',
          Authorization: `Bearer ${accessToken}`,
        },
      },
    );
    if (!res.ok) {
      await parseJsonOrThrow(res);
    }
    return res.text();
  }

  async listPaymentTransactions(
    accessToken: string,
    params: {
      status?: string;
      paymentMethod?: string;
      purpose?: string;
      q?: string;
      limit?: number;
      offset?: number;
    } = {},
  ): Promise<AdminPaymentTransactionsResponse> {
    const qs = new URLSearchParams();
    if (params.status) qs.set('status', params.status);
    if (params.paymentMethod) qs.set('paymentMethod', params.paymentMethod);
    if (params.purpose) qs.set('purpose', params.purpose);
    if (params.q) qs.set('q', params.q);
    if (params.limit !== undefined) qs.set('limit', String(params.limit));
    if (params.offset !== undefined) qs.set('offset', String(params.offset));
    const query = qs.toString();

    const res = await adminFetch(
      `${this.apiBase}/v1/admin/finance/payment-transactions${query ? `?${query}` : ''}`,
      {
        method: 'GET',
        headers: {
          Accept: 'application/json',
          Authorization: `Bearer ${accessToken}`,
        },
      },
    );
    return parseJsonOrThrow<AdminPaymentTransactionsResponse>(res);
  }

  async getCommissions(accessToken: string, limit = 20): Promise<AdminCommissionsResponse> {
    const res = await adminFetch(`${this.apiBase}/v1/admin/finance/commissions?limit=${limit}`, {
      method: 'GET',
      headers: {
        Accept: 'application/json',
        Authorization: `Bearer ${accessToken}`,
      },
    });
    return parseJsonOrThrow<AdminCommissionsResponse>(res);
  }
}
