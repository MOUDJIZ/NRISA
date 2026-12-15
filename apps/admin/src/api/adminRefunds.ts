import { adminFetch } from './adminHttp';
import { AdminApiError } from './adminAuth';

export type AdminRefundSourceType =
  | 'order_cancellation'
  | 'dispute'
  | 'payment_adjustment'
  | 'subscription_cancellation';

export interface AdminRefundItem {
  id: string;
  userId: string;
  walletId: string;
  sourceType: AdminRefundSourceType;
  sourceId: string;
  originalLedgerEntryId: string | null;
  amount: number;
  currency: string;
  reason: string;
  status: 'completed';
  refundLedgerEntryId: string;
  issuedBy: string | null;
  createdAt: string;
  userFullName: string | null;
  userEmail: string | null;
  userPhone: string | null;
}

export interface AdminRefundsResponse {
  refunds: AdminRefundItem[];
  total: number;
  limit: number;
  offset: number;
  hasMore: boolean;
  summary: {
    totalCount: number;
    totalAmount: number;
  };
}

export interface IssueAdminRefundPayload {
  userId: string;
  amount: number;
  sourceType: AdminRefundSourceType;
  sourceId: string;
  reason: string;
  originalLedgerEntryId?: string;
  idempotencyKey?: string;
}

export interface AdminRefundsClient {
  list(
    accessToken: string,
    params?: { sourceType?: AdminRefundSourceType; userId?: string; limit?: number; offset?: number },
  ): Promise<AdminRefundsResponse>;
  issue(
    accessToken: string,
    payload: IssueAdminRefundPayload,
  ): Promise<{ refund: AdminRefundItem; duplicate: boolean; balanceAfter: number }>;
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
      errObj?.message || 'Erreur lors de la gestion des remboursements.',
      res.status,
    );
  }
  return data as T;
}

export class HttpAdminRefundsClient implements AdminRefundsClient {
  constructor(private readonly apiBase: string = DEFAULT_API_BASE) {}

  async list(
    accessToken: string,
    params: { sourceType?: AdminRefundSourceType; userId?: string; limit?: number; offset?: number } = {},
  ): Promise<AdminRefundsResponse> {
    const qs = new URLSearchParams();
    if (params.sourceType) qs.set('sourceType', params.sourceType);
    if (params.userId) qs.set('userId', params.userId);
    if (params.limit !== undefined) qs.set('limit', String(params.limit));
    if (params.offset !== undefined) qs.set('offset', String(params.offset));
    const query = qs.toString();

    const res = await adminFetch(`${this.apiBase}/v1/admin/refunds${query ? `?${query}` : ''}`, {
      method: 'GET',
      headers: {
        Accept: 'application/json',
        Authorization: `Bearer ${accessToken}`,
      },
    });
    return parseJsonOrThrow<AdminRefundsResponse>(res);
  }

  async issue(
    accessToken: string,
    payload: IssueAdminRefundPayload,
  ): Promise<{ refund: AdminRefundItem; duplicate: boolean; balanceAfter: number }> {
    const res = await adminFetch(`${this.apiBase}/v1/admin/refunds`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
        Authorization: `Bearer ${accessToken}`,
        ...(payload.idempotencyKey ? { 'Idempotency-Key': payload.idempotencyKey } : {}),
      },
      body: JSON.stringify(payload),
    });
    return parseJsonOrThrow<{ refund: AdminRefundItem; duplicate: boolean; balanceAfter: number }>(
      res,
    );
  }
}
