import { adminFetch } from './adminHttp';
import { AdminApiError } from './adminAuth';

export type RoleRequestStatus = 'pending' | 'approved' | 'rejected' | 'suspended';
export type RequestedRole = 'seller' | 'courier';

export interface AdminRoleAttachment {
  id: string;
  docType: string;
  fileName: string;
  mimeType: string;
  sizeBytes: number;
  encrypted: boolean;
  uploadedAt: string;
}

export interface AdminRoleRequestItem {
  id: string;
  userId: string;
  userEmail: string | null;
  userPhone: string | null;
  userFullName: string;
  userRoles: string[];
  requestedRole: RequestedRole;
  status: RoleRequestStatus;
  rejectionReason: string | null;
  payload: Record<string, unknown>;
  attachments: AdminRoleAttachment[];
  reviewedBy: string | null;
  reviewedAt: string | null;
  createdAt: string;
}

export interface AdminRoleRequestsResponse {
  requests: AdminRoleRequestItem[];
  total: number;
  limit: number;
  offset: number;
  countsByStatus: Record<RoleRequestStatus, number>;
}

export interface AdminRoleRequestsQuery {
  status?: RoleRequestStatus | '';
  role?: RequestedRole | '';
  limit?: number;
  offset?: number;
}

export interface AdminRoleRequestsClient {
  list(accessToken: string, query?: AdminRoleRequestsQuery): Promise<AdminRoleRequestsResponse>;
  fetchAttachmentBlob(
    accessToken: string,
    requestId: string,
    attachmentId: string,
  ): Promise<Blob>;
  approve(accessToken: string, requestId: string): Promise<AdminRoleRequestItem>;
  reject(accessToken: string, requestId: string, reason: string): Promise<AdminRoleRequestItem>;
  suspend(accessToken: string, requestId: string, reason: string): Promise<AdminRoleRequestItem>;
}

export class HttpAdminRoleRequestsClient implements AdminRoleRequestsClient {
  constructor(
    private readonly baseUrl: string =
      import.meta.env.VITE_API_URL || 'http://127.0.0.1:8787',
  ) {}

  private async requestJson<T>(
    method: string,
    path: string,
    accessToken: string,
    body?: unknown,
  ): Promise<T> {
    let response: Response;
    try {
      response = await adminFetch(`${this.baseUrl}${path}`, {
        method,
        headers: {
          Authorization: `Bearer ${accessToken}`,
          ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
        },
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      });
    } catch {
      throw new AdminApiError('NETWORK_ERROR', 'Impossible de joindre le serveur.');
    }

    const data = (await response.json().catch(() => null)) as
      | T
      | { error?: { code?: string; message?: string } }
      | null;

    if (!response.ok) {
      const errObj =
        data && typeof data === 'object' && 'error' in data ? data.error : undefined;
      throw new AdminApiError(
        errObj?.code ?? 'ROLE_REQUESTS_ERROR',
        errObj?.message ?? 'Erreur lors du traitement de la demande.',
        response.status,
      );
    }

    return data as T;
  }

  list(
    accessToken: string,
    query: AdminRoleRequestsQuery = {},
  ): Promise<AdminRoleRequestsResponse> {
    const params = new URLSearchParams();
    if (query.status) params.set('status', query.status);
    if (query.role) params.set('role', query.role);
    if (query.limit !== undefined) params.set('limit', String(query.limit));
    if (query.offset !== undefined) params.set('offset', String(query.offset));
    const qs = params.toString();
    return this.requestJson<AdminRoleRequestsResponse>(
      'GET',
      `/v1/admin/role-requests${qs ? `?${qs}` : ''}`,
      accessToken,
    );
  }

  async fetchAttachmentBlob(
    accessToken: string,
    requestId: string,
    attachmentId: string,
  ): Promise<Blob> {
    let response: Response;
    try {
      response = await adminFetch(
        `${this.baseUrl}/v1/admin/role-requests/${encodeURIComponent(requestId)}/attachments/${encodeURIComponent(attachmentId)}`,
        {
          method: 'GET',
          headers: { Authorization: `Bearer ${accessToken}` },
        },
      );
    } catch {
      throw new AdminApiError('NETWORK_ERROR', 'Impossible de charger la piÃ¨ce justificative.');
    }

    if (!response.ok) {
      const errData = (await response.json().catch(() => null)) as {
        error?: { code?: string; message?: string };
      } | null;
      throw new AdminApiError(
        errData?.error?.code ?? 'ATTACHMENT_ERROR',
        errData?.error?.message ?? 'Impossible de dÃ©chiffrer la piÃ¨ce.',
        response.status,
      );
    }

    return response.blob();
  }

  async approve(accessToken: string, requestId: string): Promise<AdminRoleRequestItem> {
    const res = await this.requestJson<{ request: AdminRoleRequestItem }>(
      'POST',
      `/v1/admin/role-requests/${encodeURIComponent(requestId)}/approve`,
      accessToken,
      {},
    );
    return res.request;
  }

  async reject(
    accessToken: string,
    requestId: string,
    reason: string,
  ): Promise<AdminRoleRequestItem> {
    const res = await this.requestJson<{ request: AdminRoleRequestItem }>(
      'POST',
      `/v1/admin/role-requests/${encodeURIComponent(requestId)}/reject`,
      accessToken,
      { reason },
    );
    return res.request;
  }

  async suspend(
    accessToken: string,
    requestId: string,
    reason: string,
  ): Promise<AdminRoleRequestItem> {
    const res = await this.requestJson<{ request: AdminRoleRequestItem }>(
      'POST',
      `/v1/admin/role-requests/${encodeURIComponent(requestId)}/suspend`,
      accessToken,
      { reason },
    );
    return res.request;
  }
}
