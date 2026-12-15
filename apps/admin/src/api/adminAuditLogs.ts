import { adminFetch } from './adminHttp';
import { AdminApiError, type AdminInternalRole } from './adminAuth';

export interface AuditLogItem {
  id: string;
  adminId: string;
  adminEmail: string | null;
  adminFullName: string | null;
  adminInternalRole: AdminInternalRole | null;
  action: string;
  targetType: string;
  targetId: string;
  details: Record<string, unknown>;
  createdAt: string;
}

export interface AuditLogsSummary24h {
  totalActions: number;
  roleRequestActions: number;
  kycAttachmentViews: number;
  settingChanges: number;
  exports: number;
}

export interface AuditLogsResponse {
  logs: AuditLogItem[];
  total: number;
  limit: number;
  offset: number;
  actions: string[];
  targetTypes: string[];
  summary24h: AuditLogsSummary24h;
}

export interface AuditLogsQuery {
  action?: string;
  targetType?: string;
  adminId?: string;
  limit?: number;
  offset?: number;
}

export interface AdminAuditLogsClient {
  listLogs(accessToken: string, query?: AuditLogsQuery): Promise<AuditLogsResponse>;
  exportCsv(accessToken: string, query?: AuditLogsQuery): Promise<string>;
}

export class HttpAdminAuditLogsClient implements AdminAuditLogsClient {
  constructor(
    private readonly baseUrl: string =
      import.meta.env.VITE_API_URL || 'http://127.0.0.1:8787',
  ) {}

  private buildQueryString(query: AuditLogsQuery = {}): string {
    const params = new URLSearchParams();
    if (query.action) params.set('action', query.action);
    if (query.targetType) params.set('targetType', query.targetType);
    if (query.adminId) params.set('adminId', query.adminId);
    if (query.limit !== undefined) params.set('limit', String(query.limit));
    if (query.offset !== undefined) params.set('offset', String(query.offset));
    const qs = params.toString();
    return qs ? `?${qs}` : '';
  }

  private async requestOrThrow(
    path: string,
    accessToken: string,
    fallbackError: string,
  ): Promise<Response> {
    let response: Response;
    try {
      response = await adminFetch(`${this.baseUrl}${path}`, {
        method: 'GET',
        headers: { Authorization: `Bearer ${accessToken}` },
      });
    } catch {
      throw new AdminApiError('NETWORK_ERROR', fallbackError);
    }

    if (!response.ok) {
      const errData = (await response.json().catch(() => null)) as
        | { error?: { code?: string; message?: string } }
        | null;
      throw new AdminApiError(
        errData?.error?.code ?? 'AUDIT_LOGS_ERROR',
        errData?.error?.message ?? fallbackError,
        response.status,
      );
    }

    return response;
  }

  async listLogs(accessToken: string, query: AuditLogsQuery = {}): Promise<AuditLogsResponse> {
    const res = await this.requestOrThrow(
      `/v1/admin/audit-logs${this.buildQueryString(query)}`,
      accessToken,
      'Impossible de charger le journal des actions administrateur.',
    );
    return (await res.json()) as AuditLogsResponse;
  }

  async exportCsv(accessToken: string, query: AuditLogsQuery = {}): Promise<string> {
    const qs = this.buildQueryString(query);
    const sep = qs ? '&' : '?';
    const res = await this.requestOrThrow(
      `/v1/admin/audit-logs/export${qs}${sep}format=csv`,
      accessToken,
      "Impossible d'exporter le journal des actions administrateur.",
    );
    return res.text();
  }
}
