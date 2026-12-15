import { adminFetch } from './adminHttp';
import { AdminApiError } from './adminAuth';

export type AdminSubscriptionStatus = 'active' | 'grace_period' | 'expired' | 'cancelled';

export interface AdminSubscriberItem {
  id: string;
  userId: string;
  planId: string;
  planCode: string | null;
  planName: string | null;
  billingPeriod: string | null;
  categoryFilter: string | null;
  status: AdminSubscriptionStatus;
  autoRenew: boolean;
  startsAt: string;
  endsAt: string;
  graceEndsAt: string | null;
  canReadDigital: boolean;
  inGracePeriod: boolean;
  userFullName: string | null;
  userPhone: string | null;
  userEmail: string | null;
}

export interface AdminSubscriptionsListResponse {
  rules: {
    graceDays: number;
    reminderDaysBefore: number;
    autoRenewDefault: boolean;
    allowTrial: boolean;
  };
  counts: Record<AdminSubscriptionStatus, number>;
  subscriptions: AdminSubscriberItem[];
}

export interface AdminSubscriptionsClient {
  list(
    accessToken: string,
    params?: { status?: AdminSubscriptionStatus; autoRenew?: boolean; search?: string; limit?: number },
  ): Promise<AdminSubscriptionsListResponse>;
  runLifecycle(
    accessToken: string,
    sendReminders?: boolean,
  ): Promise<{
    report: {
      processed: number;
      remindersSent: number;
      renewed: number;
      movedToGrace: number;
      renewalFailed: number;
      expired: number;
    };
  }>;
  cancel(
    accessToken: string,
    subscriptionId: string,
    reason: string,
  ): Promise<{ subscription: AdminSubscriberItem }>;
  extend(
    accessToken: string,
    subscriptionId: string,
    extraDays: number,
    reason: string,
  ): Promise<{ subscription: AdminSubscriberItem }>;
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
      errObj?.message || 'Erreur lors de la gestion des abonnements.',
      res.status,
    );
  }
  return data as T;
}

export class HttpAdminSubscriptionsClient implements AdminSubscriptionsClient {
  constructor(private readonly apiBase: string = DEFAULT_API_BASE) {}

  async list(
    accessToken: string,
    params: {
      status?: AdminSubscriptionStatus;
      autoRenew?: boolean;
      search?: string;
      limit?: number;
    } = {},
  ): Promise<AdminSubscriptionsListResponse> {
    const qs = new URLSearchParams();
    if (params.status) qs.set('status', params.status);
    if (params.autoRenew !== undefined) qs.set('autoRenew', String(params.autoRenew));
    if (params.search) qs.set('search', params.search);
    if (params.limit !== undefined) qs.set('limit', String(params.limit));
    const query = qs.toString();

    const res = await adminFetch(`${this.apiBase}/v1/admin/subscriptions${query ? `?${query}` : ''}`, {
      method: 'GET',
      headers: {
        Accept: 'application/json',
        Authorization: `Bearer ${accessToken}`,
      },
    });
    return parseJsonOrThrow<AdminSubscriptionsListResponse>(res);
  }

  async runLifecycle(accessToken: string, sendReminders = true) {
    const res = await adminFetch(`${this.apiBase}/v1/admin/subscriptions/lifecycle/run`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
        Authorization: `Bearer ${accessToken}`,
      },
      body: JSON.stringify({ sendReminders }),
    });
    return parseJsonOrThrow<{
      report: {
        processed: number;
        remindersSent: number;
        renewed: number;
        movedToGrace: number;
        renewalFailed: number;
        expired: number;
      };
    }>(res);
  }

  async cancel(
    accessToken: string,
    subscriptionId: string,
    reason: string,
  ): Promise<{ subscription: AdminSubscriberItem }> {
    const res = await adminFetch(
      `${this.apiBase}/v1/admin/subscriptions/${encodeURIComponent(subscriptionId)}/cancel`,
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
    return parseJsonOrThrow<{ subscription: AdminSubscriberItem }>(res);
  }

  async extend(
    accessToken: string,
    subscriptionId: string,
    extraDays: number,
    reason: string,
  ): Promise<{ subscription: AdminSubscriberItem }> {
    const res = await adminFetch(
      `${this.apiBase}/v1/admin/subscriptions/${encodeURIComponent(subscriptionId)}/extend`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
          Authorization: `Bearer ${accessToken}`,
        },
        body: JSON.stringify({ extraDays, reason }),
      },
    );
    return parseJsonOrThrow<{ subscription: AdminSubscriberItem }>(res);
  }
}
