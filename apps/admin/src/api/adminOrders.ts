import { adminFetch } from './adminHttp';
import { AdminApiError } from './adminAuth';

export type AdminOrderStatus =
  | 'pending_payment'
  | 'paid'
  | 'awaiting_courier'
  | 'courier_assigned'
  | 'picked_up'
  | 'in_transit'
  | 'delivered'
  | 'cancelled'
  | 'disputed';

export interface AdminOrderItem {
  id: string;
  status: AdminOrderStatus;
  document: {
    id: string;
    title: string;
    category: string;
  };
  buyer: {
    id: string;
    fullName: string;
    phone: string | null;
    email: string | null;
  };
  seller: {
    id: string;
    fullName: string;
    phone: string | null;
  };
  quantity: number;
  unitPrice: number;
  subtotalAmount: number;
  deliveryFee: number;
  commissionAmount: number;
  paymentFeeAmount: number;
  totalAmount: number;
  currency: string;
  paymentMethod: string;
  deliveryAddress: {
    address: string;
    city: string | null;
    landmark: string | null;
    instructions: string | null;
    recipientName: string | null;
    recipientPhone: string | null;
    latitude: number | null;
    longitude: number | null;
    distanceKm: number | null;
    pricingMode: string | null;
  };
  delivery: {
    id: string;
    status: string;
    courierId: string | null;
    courierName: string | null;
    courierPhone: string | null;
    courierPayout: number;
    incidentType: string | null;
  } | null;
  openDisputesCount: number;
  canCancel: boolean;
  paidAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface AdminOrdersListResponse {
  orders: AdminOrderItem[];
  total: number;
  limit: number;
  offset: number;
  countsByStatus: Record<AdminOrderStatus, number>;
}

export interface AdminOrderDetailResponse {
  order: AdminOrderItem;
  steps: Array<{
    code: AdminOrderStatus;
    label: string;
    completed: boolean;
    current: boolean;
    reachedAt: string | null;
  }>;
  timeline: Array<{
    id: string;
    fromStatus: string | null;
    toStatus: string;
    actorRole: string;
    note: string | null;
    createdAt: string;
  }>;
  disputes: Array<{
    id: string;
    category: string;
    reason: string;
    status: string;
    resolutionNote: string | null;
    reporterRole: string | null;
    createdAt: string;
  }>;
}

export interface AdminOrdersClient {
  list(
    accessToken: string,
    params?: {
      status?: AdminOrderStatus;
      paymentMethod?: string;
      q?: string;
      limit?: number;
      offset?: number;
    },
  ): Promise<AdminOrdersListResponse>;
  getDetail(accessToken: string, orderId: string): Promise<AdminOrderDetailResponse>;
  cancel(
    accessToken: string,
    orderId: string,
    reason: string,
  ): Promise<{
    cancellation: {
      orderId: string;
      status: 'cancelled';
      refundAmount: number;
      currency: string;
      stockRestored: boolean;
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
      errObj?.code || 'ADMIN_API_ERROR',
      errObj?.message || 'Erreur lors de la gestion des commandes.',
      res.status,
    );
  }
  return data as T;
}

export class HttpAdminOrdersClient implements AdminOrdersClient {
  constructor(private readonly apiBase: string = DEFAULT_API_BASE) {}

  async list(
    accessToken: string,
    params: {
      status?: AdminOrderStatus;
      paymentMethod?: string;
      q?: string;
      limit?: number;
      offset?: number;
    } = {},
  ): Promise<AdminOrdersListResponse> {
    const qs = new URLSearchParams();
    if (params.status) qs.set('status', params.status);
    if (params.paymentMethod) qs.set('paymentMethod', params.paymentMethod);
    if (params.q) qs.set('q', params.q);
    if (params.limit !== undefined) qs.set('limit', String(params.limit));
    if (params.offset !== undefined) qs.set('offset', String(params.offset));
    const query = qs.toString();

    const res = await adminFetch(`${this.apiBase}/v1/admin/orders${query ? `?${query}` : ''}`, {
      method: 'GET',
      headers: {
        Accept: 'application/json',
        Authorization: `Bearer ${accessToken}`,
      },
    });
    return parseJsonOrThrow<AdminOrdersListResponse>(res);
  }

  async getDetail(accessToken: string, orderId: string): Promise<AdminOrderDetailResponse> {
    const res = await adminFetch(`${this.apiBase}/v1/admin/orders/${encodeURIComponent(orderId)}`, {
      method: 'GET',
      headers: {
        Accept: 'application/json',
        Authorization: `Bearer ${accessToken}`,
      },
    });
    return parseJsonOrThrow<AdminOrderDetailResponse>(res);
  }

  async cancel(accessToken: string, orderId: string, reason: string) {
    const res = await adminFetch(
      `${this.apiBase}/v1/admin/orders/${encodeURIComponent(orderId)}/cancel`,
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
    return parseJsonOrThrow<{
      cancellation: {
        orderId: string;
        status: 'cancelled';
        refundAmount: number;
        currency: string;
        stockRestored: boolean;
      };
    }>(res);
  }
}
