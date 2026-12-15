import { adminFetch } from './adminHttp';
import { AdminApiError } from './adminAuth';

export type AdminUserStatus = 'active' | 'suspended' | 'deleted';

export interface AdminUserItem {
  id: string;
  fullName: string;
  email: string | null;
  phone: string | null;
  roles: string[];
  adminInternalRole: string | null;
  countryCode: string;
  preferredLocale: string;
  status: AdminUserStatus;
  phoneVerified: boolean;
  totpEnabled: boolean;
  failedLoginAttempts: number;
  lockedUntil: string | null;
  wallet: {
    balance: number;
    currency: string;
    status: string;
  };
  ordersCount: number;
  documentsCount: number;
  activeSubscriptionStatus: string | null;
  courierOnline: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface AdminUsersListResponse {
  users: AdminUserItem[];
  total: number;
  limit: number;
  offset: number;
  countsByStatus: Record<AdminUserStatus, number>;
  countsByRole: {
    client: number;
    seller: number;
    courier: number;
    admin: number;
  };
}

export interface AdminUserDetailResponse {
  user: AdminUserItem;
  activity: {
    activeDevicesCount: number;
    pendingRoleRequestsCount: number;
    recentOrders: Array<{
      id: string;
      status: string;
      totalAmount: number;
      currency: string;
      documentTitle: string;
      createdAt: string;
    }>;
  };
}

export interface AdminUsersClient {
  list(
    accessToken: string,
    params?: { role?: string; status?: AdminUserStatus; q?: string; limit?: number; offset?: number },
  ): Promise<AdminUsersListResponse>;
  getDetail(accessToken: string, userId: string): Promise<AdminUserDetailResponse>;
  suspend(accessToken: string, userId: string, reason: string): Promise<{ user: AdminUserItem }>;
  reactivate(
    accessToken: string,
    userId: string,
    reason?: string,
  ): Promise<{ user: AdminUserItem }>;
  updateRoles(
    accessToken: string,
    userId: string,
    roles: string[],
    reason?: string,
  ): Promise<{ user: AdminUserItem }>;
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
      errObj?.message || 'Erreur lors de la gestion des utilisateurs.',
      res.status,
    );
  }
  return data as T;
}

export class HttpAdminUsersClient implements AdminUsersClient {
  constructor(private readonly apiBase: string = DEFAULT_API_BASE) {}

  async list(
    accessToken: string,
    params: { role?: string; status?: AdminUserStatus; q?: string; limit?: number; offset?: number } = {},
  ): Promise<AdminUsersListResponse> {
    const qs = new URLSearchParams();
    if (params.role) qs.set('role', params.role);
    if (params.status) qs.set('status', params.status);
    if (params.q) qs.set('q', params.q);
    if (params.limit !== undefined) qs.set('limit', String(params.limit));
    if (params.offset !== undefined) qs.set('offset', String(params.offset));
    const query = qs.toString();

    const res = await adminFetch(`${this.apiBase}/v1/admin/users${query ? `?${query}` : ''}`, {
      method: 'GET',
      headers: {
        Accept: 'application/json',
        Authorization: `Bearer ${accessToken}`,
      },
    });
    return parseJsonOrThrow<AdminUsersListResponse>(res);
  }

  async getDetail(accessToken: string, userId: string): Promise<AdminUserDetailResponse> {
    const res = await adminFetch(`${this.apiBase}/v1/admin/users/${encodeURIComponent(userId)}`, {
      method: 'GET',
      headers: {
        Accept: 'application/json',
        Authorization: `Bearer ${accessToken}`,
      },
    });
    return parseJsonOrThrow<AdminUserDetailResponse>(res);
  }

  async suspend(
    accessToken: string,
    userId: string,
    reason: string,
  ): Promise<{ user: AdminUserItem }> {
    const res = await adminFetch(
      `${this.apiBase}/v1/admin/users/${encodeURIComponent(userId)}/suspend`,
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
    return parseJsonOrThrow<{ user: AdminUserItem }>(res);
  }

  async reactivate(
    accessToken: string,
    userId: string,
    reason?: string,
  ): Promise<{ user: AdminUserItem }> {
    const res = await adminFetch(
      `${this.apiBase}/v1/admin/users/${encodeURIComponent(userId)}/reactivate`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
          Authorization: `Bearer ${accessToken}`,
        },
        body: JSON.stringify(reason ? { reason } : {}),
      },
    );
    return parseJsonOrThrow<{ user: AdminUserItem }>(res);
  }

  async updateRoles(
    accessToken: string,
    userId: string,
    roles: string[],
    reason?: string,
  ): Promise<{ user: AdminUserItem }> {
    const res = await adminFetch(`${this.apiBase}/v1/admin/users/${encodeURIComponent(userId)}/roles`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
        Authorization: `Bearer ${accessToken}`,
      },
      body: JSON.stringify({ roles, ...(reason ? { reason } : {}) }),
    });
    return parseJsonOrThrow<{ user: AdminUserItem }>(res);
  }
}
