import { adminFetch } from './adminHttp';
import { AdminApiError } from './adminAuth';

export type AdminWithdrawalStatus =
  | 'pending'
  | 'approved'
  | 'rejected'
  | 'cancelled'
  | 'completed';

export interface AdminWithdrawalItem {
  id: string;
  userId: string;
  walletId: string;
  requesterRole: 'seller' | 'courier';
  amount: number;
  currency: string;
  destinationPhone: string;
  operatorName: string | null;
  approvalMode: 'manual' | 'auto';
  delayHours: number;
  eligibleAt: string;
  status: AdminWithdrawalStatus;
  payoutReference: string | null;
  rejectionReason: string | null;
  reviewedBy: string | null;
  reviewedAt: string | null;
  completedAt: string | null;
  createdAt: string;
  userFullName: string | null;
  userEmail: string | null;
  userPhone: string | null;
}

export interface AdminWithdrawalsResponse {
  withdrawals: AdminWithdrawalItem[];
  total: number;
  limit: number;
  offset: number;
  hasMore: boolean;
  summary: {
    pendingCount: number;
    pendingAmount: number;
    completedCount: number;
    rejectedCount: number;
  };
}

export interface AdminWithdrawalsClient {
  list(
    accessToken: string,
    params?: { status?: AdminWithdrawalStatus; limit?: number; offset?: number },
  ): Promise<AdminWithdrawalsResponse>;
  approve(
    accessToken: string,
    withdrawalId: string,
    options?: { payoutReference?: string; bypassDelay?: boolean },
  ): Promise<{ withdrawal: AdminWithdrawalItem }>;
  reject(
    accessToken: string,
    withdrawalId: string,
    reason: string,
  ): Promise<{ withdrawal: AdminWithdrawalItem; balanceAfter: number }>;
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
      errObj?.message || 'Erreur lors de la gestion des retraits.',
      res.status,
    );
  }
  return data as T;
}

export class HttpAdminWithdrawalsClient implements AdminWithdrawalsClient {
  constructor(private readonly apiBase: string = DEFAULT_API_BASE) {}

  async list(
    accessToken: string,
    params: { status?: AdminWithdrawalStatus; limit?: number; offset?: number } = {},
  ): Promise<AdminWithdrawalsResponse> {
    const qs = new URLSearchParams();
    if (params.status) qs.set('status', params.status);
    if (params.limit !== undefined) qs.set('limit', String(params.limit));
    if (params.offset !== undefined) qs.set('offset', String(params.offset));
    const query = qs.toString();

    const res = await adminFetch(
      `${this.apiBase}/v1/admin/withdrawals${query ? `?${query}` : ''}`,
      {
        method: 'GET',
        headers: {
          Accept: 'application/json',
          Authorization: `Bearer ${accessToken}`,
        },
      },
    );
    return parseJsonOrThrow<AdminWithdrawalsResponse>(res);
  }

  async approve(
    accessToken: string,
    withdrawalId: string,
    options: { payoutReference?: string; bypassDelay?: boolean } = {},
  ): Promise<{ withdrawal: AdminWithdrawalItem }> {
    const res = await adminFetch(
      `${this.apiBase}/v1/admin/withdrawals/${encodeURIComponent(withdrawalId)}/approve`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
          Authorization: `Bearer ${accessToken}`,
        },
        body: JSON.stringify(options),
      },
    );
    return parseJsonOrThrow<{ withdrawal: AdminWithdrawalItem }>(res);
  }

  async reject(
    accessToken: string,
    withdrawalId: string,
    reason: string,
  ): Promise<{ withdrawal: AdminWithdrawalItem; balanceAfter: number }> {
    const res = await adminFetch(
      `${this.apiBase}/v1/admin/withdrawals/${encodeURIComponent(withdrawalId)}/reject`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
          Authorization: `Bearer ${accessToken}`,
        },
        body: JSON.stringify({ reason }),
      },
    );
    return parseJsonOrThrow<{ withdrawal: AdminWithdrawalItem; balanceAfter: number }>(res);
  }
}
