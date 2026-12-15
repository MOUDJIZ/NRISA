import { adminFetch } from './adminHttp';
import { AdminApiError } from './adminAuth';

export interface SecurityLogItem {
  id: string;
  userId: string | null;
  userEmail: string | null;
  userPhone: string | null;
  userFullName: string | null;
  eventType: string;
  ipAddress: string | null;
  deviceInfo: string | null;
  details: Record<string, unknown>;
  createdAt: string;
}

export interface SecurityLogsSummary24h {
  loginSuccess: number;
  loginFailures: number;
  rateLimited: number;
  tokenReuseAlerts: number;
  compromisedDevices: number;
}

export interface SecurityLogsResponse {
  logs: SecurityLogItem[];
  total: number;
  limit: number;
  offset: number;
  eventTypes: string[];
  summary24h: SecurityLogsSummary24h;
}

export interface SecurityLogsQuery {
  eventType?: string;
  userId?: string;
  limit?: number;
  offset?: number;
}

export interface AdminSecurityClient {
  listLogs(accessToken: string, query?: SecurityLogsQuery): Promise<SecurityLogsResponse>;
  exportCsv(accessToken: string, query?: SecurityLogsQuery): Promise<string>;
}

export class HttpAdminSecurityClient implements AdminSecurityClient {
  constructor(
    private readonly baseUrl: string =
      import.meta.env.VITE_API_URL || 'http://127.0.0.1:8787',
  ) {}

  private buildQueryString(query: SecurityLogsQuery = {}): string {
    const params = new URLSearchParams();
    if (query.eventType) params.set('eventType', query.eventType);
    if (query.userId) params.set('userId', query.userId);
    if (query.limit !== undefined) params.set('limit', String(query.limit));
    if (query.offset !== undefined) params.set('offset', String(query.offset));
    const qs = params.toString();
    return qs ? `?${qs}` : '';
  }

  async listLogs(accessToken: string, query: SecurityLogsQuery = {}): Promise<SecurityLogsResponse> {
    let response: Response;
    try {
      response = await adminFetch(
        `${this.baseUrl}/v1/admin/security-logs${this.buildQueryString(query)}`,
        {
          method: 'GET',
          headers: { Authorization: `Bearer ${accessToken}` },
        },
      );
    } catch {
      throw new AdminApiError('NETWORK_ERROR', 'Impossible de charger le journal de sÃ©curitÃ©.');
    }

    const data = (await response.json().catch(() => null)) as
      | SecurityLogsResponse
      | { error?: { code?: string; message?: string } }
      | null;

    if (!response.ok) {
      const errObj = data && 'error' in data ? data.error : undefined;
      throw new AdminApiError(
        errObj?.code ?? 'SECURITY_LOGS_ERROR',
        errObj?.message ?? 'Erreur lors du chargement du journal de sÃ©curitÃ©.',
        response.status,
      );
    }

    return data as SecurityLogsResponse;
  }

  async exportCsv(accessToken: string, query: SecurityLogsQuery = {}): Promise<string> {
    const qs = this.buildQueryString(query);
    const sep = qs ? '&' : '?';
    let response: Response;
    try {
      response = await adminFetch(
        `${this.baseUrl}/v1/admin/security-logs/export${qs}${sep}format=csv`,
        {
          method: 'GET',
          headers: { Authorization: `Bearer ${accessToken}` },
        },
      );
    } catch {
      throw new AdminApiError('NETWORK_ERROR', "Impossible d'exporter le journal de sÃ©curitÃ©.");
    }

    if (!response.ok) {
      const data = (await response.json().catch(() => null)) as {
        error?: { code?: string; message?: string };
      } | null;
      throw new AdminApiError(
        data?.error?.code ?? 'EXPORT_ERROR',
        data?.error?.message ?? "Erreur lors de l'export du journal de sÃ©curitÃ©.",
        response.status,
      );
    }

    return response.text();
  }
}
