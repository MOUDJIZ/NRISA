import { adminFetch } from './adminHttp';
import { AdminApiError } from './adminAuth';

export type AdminPlanBillingPeriod = 'monthly' | 'annual' | 'trial' | 'custom';

export interface AdminSubscriptionPlan {
  id: string;
  code: string;
  name: string;
  description: string | null;
  billingPeriod: AdminPlanBillingPeriod;
  durationDays: number;
  priceAmount: number;
  currency: string;
  countryCode: string;
  categoryFilter: string | null;
  isActive: boolean;
  sortOrder: number;
  activeSubscribersCount?: number;
  createdAt: string;
  updatedAt: string;
}

export interface AdminPlansResponse {
  plans: AdminSubscriptionPlan[];
  total: number;
  summary: {
    activeCount: number;
    inactiveCount: number;
    activeSubscribersTotal: number;
  };
}

export interface CreateAdminPlanPayload {
  code: string;
  name: string;
  description?: string;
  billingPeriod: AdminPlanBillingPeriod;
  durationDays: number;
  priceAmount: number;
  countryCode?: string;
  currency?: string;
  categoryFilter?: string;
  sortOrder?: number;
}

export interface UpdateAdminPlanPayload {
  name?: string;
  description?: string;
  billingPeriod?: AdminPlanBillingPeriod;
  durationDays?: number;
  priceAmount?: number;
  categoryFilter?: string | null;
  sortOrder?: number;
}

export interface AdminPlansClient {
  list(
    accessToken: string,
    params?: { countryCode?: string; billingPeriod?: AdminPlanBillingPeriod; isActive?: boolean },
  ): Promise<AdminPlansResponse>;
  create(
    accessToken: string,
    payload: CreateAdminPlanPayload,
  ): Promise<{ plan: AdminSubscriptionPlan }>;
  update(
    accessToken: string,
    planId: string,
    payload: UpdateAdminPlanPayload,
  ): Promise<{ plan: AdminSubscriptionPlan }>;
  setStatus(
    accessToken: string,
    planId: string,
    isActive: boolean,
  ): Promise<{ plan: AdminSubscriptionPlan }>;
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
      errObj?.message || 'Erreur lors de la gestion des formules dâ€™abonnement.',
      res.status,
    );
  }
  return data as T;
}

export class HttpAdminPlansClient implements AdminPlansClient {
  constructor(private readonly apiBase: string = DEFAULT_API_BASE) {}

  async list(
    accessToken: string,
    params: { countryCode?: string; billingPeriod?: AdminPlanBillingPeriod; isActive?: boolean } = {},
  ): Promise<AdminPlansResponse> {
    const qs = new URLSearchParams();
    if (params.countryCode) qs.set('countryCode', params.countryCode);
    if (params.billingPeriod) qs.set('billingPeriod', params.billingPeriod);
    if (params.isActive !== undefined) qs.set('isActive', String(params.isActive));
    const query = qs.toString();

    const res = await adminFetch(`${this.apiBase}/v1/admin/plans${query ? `?${query}` : ''}`, {
      method: 'GET',
      headers: {
        Accept: 'application/json',
        Authorization: `Bearer ${accessToken}`,
      },
    });
    return parseJsonOrThrow<AdminPlansResponse>(res);
  }

  async create(
    accessToken: string,
    payload: CreateAdminPlanPayload,
  ): Promise<{ plan: AdminSubscriptionPlan }> {
    const res = await adminFetch(`${this.apiBase}/v1/admin/plans`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
        Authorization: `Bearer ${accessToken}`,
      },
      body: JSON.stringify(payload),
    });
    return parseJsonOrThrow<{ plan: AdminSubscriptionPlan }>(res);
  }

  async update(
    accessToken: string,
    planId: string,
    payload: UpdateAdminPlanPayload,
  ): Promise<{ plan: AdminSubscriptionPlan }> {
    const res = await adminFetch(`${this.apiBase}/v1/admin/plans/${encodeURIComponent(planId)}`, {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
        Authorization: `Bearer ${accessToken}`,
      },
      body: JSON.stringify(payload),
    });
    return parseJsonOrThrow<{ plan: AdminSubscriptionPlan }>(res);
  }

  async setStatus(
    accessToken: string,
    planId: string,
    isActive: boolean,
  ): Promise<{ plan: AdminSubscriptionPlan }> {
    const res = await adminFetch(
      `${this.apiBase}/v1/admin/plans/${encodeURIComponent(planId)}/status`,
      {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
          Authorization: `Bearer ${accessToken}`,
        },
        body: JSON.stringify({ isActive }),
      },
    );
    return parseJsonOrThrow<{ plan: AdminSubscriptionPlan }>(res);
  }
}
