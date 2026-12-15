import { adminFetch } from './adminHttp';
import { AdminApiError } from './adminAuth';

export type AdminDisputeStatus = 'open' | 'in_review' | 'resolved' | 'dismissed';
export type AdminDisputeOutcome =
  | 'refund_buyer_full'
  | 'refund_buyer_partial'
  | 'release_to_seller'
  | 'dismissed';

export interface AdminDisputeItem {
  id: string;
  scope: 'order' | 'document';
  orderId: string | null;
  deliveryId: string | null;
  documentId: string | null;
  documentTitle: string;
  category: string;
  reason: string;
  details: string | null;
  status: AdminDisputeStatus;
  decisionOutcome: string | null;
  refundId: string | null;
  resolutionNote: string | null;
  resolvedBy: { id: string; fullName: string } | null;
  reporter: {
    id: string;
    fullName: string;
    phone: string | null;
    role: string | null;
  };
  order: {
    id: string;
    status: string;
    totalAmount: number;
    currency: string;
    buyer: { id: string; fullName: string; phone: string | null } | null;
    seller: { id: string; fullName: string; phone: string | null } | null;
  } | null;
  delivery: {
    id: string | null;
    status: string | null;
    courierId: string | null;
    courierName: string | null;
    incidentNote: string | null;
  } | null;
  eventsCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface AdminDisputesListResponse {
  disputes: AdminDisputeItem[];
  total: number;
  limit: number;
  offset: number;
  countsByStatus: Record<AdminDisputeStatus, number>;
}

export interface AdminDisputeHistoryEvent {
  id: string;
  eventType: string;
  fromStatus: string | null;
  toStatus: string | null;
  actorId: string | null;
  actorName: string;
  actorRole: string;
  decisionOutcome: string | null;
  refundAmount: number | null;
  note: string;
  createdAt: string;
}

export interface AdminDisputeDetailResponse {
  dispute: AdminDisputeItem;
  history: AdminDisputeHistoryEvent[];
  deliveryMessages: Array<{
    id: string;
    senderRole: string;
    senderName: string;
    messageType: string;
    body: string;
    createdAt: string;
  }>;
}

export interface AdminDisputesClient {
  list(
    accessToken: string,
    params?: {
      status?: AdminDisputeStatus;
      category?: string;
      scope?: 'order' | 'document' | 'all';
      q?: string;
      limit?: number;
      offset?: number;
    },
  ): Promise<AdminDisputesListResponse>;
  getDetail(accessToken: string, disputeId: string): Promise<AdminDisputeDetailResponse>;
  markInReview(
    accessToken: string,
    disputeId: string,
    note?: string,
  ): Promise<{ dispute: AdminDisputeItem }>;
  addNote(
    accessToken: string,
    disputeId: string,
    note: string,
  ): Promise<{ eventId: string; disputeId: string; note: string }>;
  decide(
    accessToken: string,
    disputeId: string,
    payload: { outcome: AdminDisputeOutcome; note: string; refundAmount?: number },
  ): Promise<{
    dispute: AdminDisputeItem;
    decision: {
      outcome: AdminDisputeOutcome;
      finalStatus: AdminDisputeStatus;
      refundAmount: number;
      refundId: string | null;
    };
  }>;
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
      errObj?.code || 'ADMIN_DISPUTES_ERROR',
      errObj?.message || 'Erreur lors de la gestion des litiges.',
      res.status,
    );
  }
  return data as T;
}

export class HttpAdminDisputesClient implements AdminDisputesClient {
  constructor(private readonly apiBase: string = DEFAULT_API_BASE) {}

  async list(
    accessToken: string,
    params: {
      status?: AdminDisputeStatus;
      category?: string;
      scope?: 'order' | 'document' | 'all';
      q?: string;
      limit?: number;
      offset?: number;
    } = {},
  ): Promise<AdminDisputesListResponse> {
    const qs = new URLSearchParams();
    if (params.status) qs.set('status', params.status);
    if (params.category) qs.set('category', params.category);
    if (params.scope) qs.set('scope', params.scope);
    if (params.q) qs.set('q', params.q);
    if (params.limit !== undefined) qs.set('limit', String(params.limit));
    if (params.offset !== undefined) qs.set('offset', String(params.offset));
    const query = qs.toString();

    const res = await adminFetch(`${this.apiBase}/v1/admin/disputes${query ? `?${query}` : ''}`, {
      method: 'GET',
      headers: {
        Accept: 'application/json',
        Authorization: `Bearer ${accessToken}`,
      },
    });
    return parseJsonOrThrow<AdminDisputesListResponse>(res);
  }

  async getDetail(accessToken: string, disputeId: string): Promise<AdminDisputeDetailResponse> {
    const res = await adminFetch(`${this.apiBase}/v1/admin/disputes/${encodeURIComponent(disputeId)}`, {
      method: 'GET',
      headers: {
        Accept: 'application/json',
        Authorization: `Bearer ${accessToken}`,
      },
    });
    return parseJsonOrThrow<AdminDisputeDetailResponse>(res);
  }

  async markInReview(
    accessToken: string,
    disputeId: string,
    note?: string,
  ): Promise<{ dispute: AdminDisputeItem }> {
    const res = await adminFetch(
      `${this.apiBase}/v1/admin/disputes/${encodeURIComponent(disputeId)}/review`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
          Authorization: `Bearer ${accessToken}`,
        },
        body: JSON.stringify(note ? { note } : {}),
      },
    );
    return parseJsonOrThrow<{ dispute: AdminDisputeItem }>(res);
  }

  async addNote(accessToken: string, disputeId: string, note: string) {
    const res = await adminFetch(
      `${this.apiBase}/v1/admin/disputes/${encodeURIComponent(disputeId)}/notes`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
          Authorization: `Bearer ${accessToken}`,
        },
        body: JSON.stringify({ note }),
      },
    );
    return parseJsonOrThrow<{ eventId: string; disputeId: string; note: string }>(res);
  }

  async decide(
    accessToken: string,
    disputeId: string,
    payload: { outcome: AdminDisputeOutcome; note: string; refundAmount?: number },
  ) {
    const res = await adminFetch(
      `${this.apiBase}/v1/admin/disputes/${encodeURIComponent(disputeId)}/decide`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
          Authorization: `Bearer ${accessToken}`,
        },
        body: JSON.stringify(payload),
      },
    );
    return parseJsonOrThrow<{
      dispute: AdminDisputeItem;
      decision: {
        outcome: AdminDisputeOutcome;
        finalStatus: AdminDisputeStatus;
        refundAmount: number;
        refundId: string | null;
      };
    }>(res);
  }
}
