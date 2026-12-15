import { adminFetch } from './adminHttp';
import { AdminApiError } from './adminAuth';

export type ReportStatus = 'open' | 'in_review' | 'resolved' | 'dismissed';
export type ReportCategory =
  | 'copyright'
  | 'illegal_content'
  | 'misleading'
  | 'inappropriate'
  | 'spam'
  | 'other';

export interface AdminContentReportItem {
  id: string;
  document: {
    id: string;
    title: string;
    docType: string;
    validationStatus: string;
    sellerId: string;
    sellerName: string;
  };
  reporter: {
    id: string;
    fullName: string;
    email: string | null;
    phone: string | null;
  };
  category: ReportCategory;
  reason: string;
  details: string | null;
  status: ReportStatus;
  resolutionNote: string | null;
  resolvedBy: {
    id: string;
    fullName: string;
  } | null;
  createdAt: string;
  updatedAt: string;
}

export interface AdminReportsResponse {
  reports: AdminContentReportItem[];
  total: number;
  limit: number;
  offset: number;
  countsByStatus: Record<ReportStatus, number>;
}

export interface AdminReportsQuery {
  status?: ReportStatus | '';
  category?: ReportCategory | '';
  documentId?: string;
  q?: string;
  limit?: number;
  offset?: number;
}

export interface AdminReportsClient {
  list(accessToken: string, query?: AdminReportsQuery): Promise<AdminReportsResponse>;
  resolve(
    accessToken: string,
    reportId: string,
    params: { note: string; withdrawDocument: boolean },
  ): Promise<{
    report: AdminContentReportItem;
    documentWithdrawn: boolean;
    resolvedReportsCount: number;
  }>;
  dismiss(accessToken: string, reportId: string, note: string): Promise<AdminContentReportItem>;
}

export class HttpAdminReportsClient implements AdminReportsClient {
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
        errObj?.code ?? 'ADMIN_REPORTS_ERROR',
        errObj?.message ?? 'Erreur lors du traitement du signalement.',
        response.status,
      );
    }

    return data as T;
  }

  list(accessToken: string, query: AdminReportsQuery = {}): Promise<AdminReportsResponse> {
    const params = new URLSearchParams();
    if (query.status) params.set('status', query.status);
    if (query.category) params.set('category', query.category);
    if (query.documentId) params.set('documentId', query.documentId);
    if (query.q?.trim()) params.set('q', query.q.trim());
    if (query.limit !== undefined) params.set('limit', String(query.limit));
    if (query.offset !== undefined) params.set('offset', String(query.offset));
    const qs = params.toString();
    return this.requestJson<AdminReportsResponse>(
      'GET',
      `/v1/admin/reports${qs ? `?${qs}` : ''}`,
      accessToken,
    );
  }

  resolve(
    accessToken: string,
    reportId: string,
    params: { note: string; withdrawDocument: boolean },
  ) {
    return this.requestJson<{
      report: AdminContentReportItem;
      documentWithdrawn: boolean;
      resolvedReportsCount: number;
    }>(
      'POST',
      `/v1/admin/reports/${encodeURIComponent(reportId)}/resolve`,
      accessToken,
      params,
    );
  }

  async dismiss(
    accessToken: string,
    reportId: string,
    note: string,
  ): Promise<AdminContentReportItem> {
    const data = await this.requestJson<{ report: AdminContentReportItem }>(
      'POST',
      `/v1/admin/reports/${encodeURIComponent(reportId)}/dismiss`,
      accessToken,
      { note },
    );
    return data.report;
  }
}
