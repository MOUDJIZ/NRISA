import { adminFetch } from './adminHttp';
import { AdminApiError } from './adminAuth';

export type DocumentValidationStatus = 'pending' | 'approved' | 'rejected' | 'withdrawn';
export type DocumentType = 'physical' | 'digital';

export interface AdminDocumentDigitalFile {
  id: string;
  mimeType: string;
  fileSizeBytes: number;
  pageCount: number;
  sha256Checksum: string;
  uploadedAt: string;
}

export interface AdminDocumentItem {
  id: string;
  seller: {
    id: string;
    fullName: string;
    email: string | null;
    phone: string | null;
  };
  title: string;
  shortSummary: string;
  fullDescription: string;
  category: {
    id: string | null;
    slug: string;
    name: string;
  };
  docType: DocumentType;
  priceAmount: number;
  currency: string;
  countryCode: string;
  hasCover: boolean;
  coverUrl: string | null;
  stockQuantity: number;
  validationStatus: DocumentValidationStatus;
  rejectionReason: string | null;
  rightsCertified: boolean;
  openReportsCount?: number;
  digitalFile: AdminDocumentDigitalFile | null;
  createdAt: string;
  updatedAt: string;
}

export interface AdminDocumentsResponse {
  documents: AdminDocumentItem[];
  total: number;
  limit: number;
  offset: number;
  countsByStatus: Record<DocumentValidationStatus, number>;
  salesRules: {
    allowPhysical: boolean;
    allowDigital: boolean;
    requireDocumentApproval: boolean;
  };
}

export interface AdminDocumentsQuery {
  status?: DocumentValidationStatus | '';
  type?: DocumentType | '';
  q?: string;
  limit?: number;
  offset?: number;
}

export interface AdminDocumentsClient {
  list(accessToken: string, query?: AdminDocumentsQuery): Promise<AdminDocumentsResponse>;
  fetchCoverBlob(accessToken: string, documentId: string): Promise<Blob>;
  fetchPdfBlob(accessToken: string, documentId: string): Promise<Blob>;
  approve(accessToken: string, documentId: string): Promise<AdminDocumentItem>;
  reject(accessToken: string, documentId: string, reason: string): Promise<AdminDocumentItem>;
  withdraw(accessToken: string, documentId: string, reason: string): Promise<AdminDocumentItem>;
}

export class HttpAdminDocumentsClient implements AdminDocumentsClient {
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
        errObj?.code ?? 'ADMIN_DOCUMENTS_ERROR',
        errObj?.message ?? 'Erreur lors du traitement du document.',
        response.status,
      );
    }

    return data as T;
  }

  private async requestBlob(path: string, accessToken: string, fallbackError: string): Promise<Blob> {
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
      const errData = (await response.json().catch(() => null)) as {
        error?: { code?: string; message?: string };
      } | null;
      throw new AdminApiError(
        errData?.error?.code ?? 'ADMIN_DOCUMENTS_BLOB_ERROR',
        errData?.error?.message ?? fallbackError,
        response.status,
      );
    }

    return response.blob();
  }

  list(accessToken: string, query: AdminDocumentsQuery = {}): Promise<AdminDocumentsResponse> {
    const params = new URLSearchParams();
    if (query.status) params.set('status', query.status);
    if (query.type) params.set('type', query.type);
    if (query.q?.trim()) params.set('q', query.q.trim());
    if (query.limit !== undefined) params.set('limit', String(query.limit));
    if (query.offset !== undefined) params.set('offset', String(query.offset));
    const qs = params.toString();
    return this.requestJson<AdminDocumentsResponse>(
      'GET',
      `/v1/admin/documents${qs ? `?${qs}` : ''}`,
      accessToken,
    );
  }

  fetchCoverBlob(accessToken: string, documentId: string): Promise<Blob> {
    return this.requestBlob(
      `/v1/admin/documents/${encodeURIComponent(documentId)}/cover`,
      accessToken,
      'Impossible de charger la couverture.',
    );
  }

  fetchPdfBlob(accessToken: string, documentId: string): Promise<Blob> {
    return this.requestBlob(
      `/v1/admin/documents/${encodeURIComponent(documentId)}/file`,
      accessToken,
      'Impossible de charger le fichier PDF.',
    );
  }

  async approve(accessToken: string, documentId: string): Promise<AdminDocumentItem> {
    const data = await this.requestJson<{ document: AdminDocumentItem }>(
      'POST',
      `/v1/admin/documents/${encodeURIComponent(documentId)}/approve`,
      accessToken,
      {},
    );
    return data.document;
  }

  async reject(
    accessToken: string,
    documentId: string,
    reason: string,
  ): Promise<AdminDocumentItem> {
    const data = await this.requestJson<{ document: AdminDocumentItem }>(
      'POST',
      `/v1/admin/documents/${encodeURIComponent(documentId)}/reject`,
      accessToken,
      { reason },
    );
    return data.document;
  }

  async withdraw(
    accessToken: string,
    documentId: string,
    reason: string,
  ): Promise<AdminDocumentItem> {
    const data = await this.requestJson<{ document: AdminDocumentItem }>(
      'POST',
      `/v1/admin/documents/${encodeURIComponent(documentId)}/withdraw`,
      accessToken,
      { reason },
    );
    return data.document;
  }
}
