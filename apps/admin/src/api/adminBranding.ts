import { adminFetch } from './adminHttp';
import { AdminApiError } from './adminAuth';

export interface AdminBrandingConfigView {
  configured: boolean;
  appTitle: string;
  showLogo: boolean;
  hasLogo: boolean;
  logoUrl: string | null;
  logoVersion: number;
  logoMimeType: string | null;
  showHeader: boolean;
  headerBgColor: string | null;
  headerTextColor: string | null;
  footerBgColor: string | null;
  footerActiveIconColor: string | null;
  footerInactiveIconColor: string | null;
  updatedBy: string | null;
  updatedAt: string | null;
}

export interface UpdateBrandingPayload {
  appTitle?: string;
  showLogo?: boolean;
  showHeader?: boolean;
  headerBgColor?: string | null;
  headerTextColor?: string | null;
  footerBgColor?: string | null;
  footerActiveIconColor?: string | null;
  footerInactiveIconColor?: string | null;
}

export interface AdminBrandingClient {
  getBranding(accessToken: string): Promise<AdminBrandingConfigView>;
  updateBranding(
    accessToken: string,
    payload: UpdateBrandingPayload,
  ): Promise<AdminBrandingConfigView>;
  uploadLogo(accessToken: string, file: File): Promise<AdminBrandingConfigView>;
  deleteLogo(accessToken: string): Promise<AdminBrandingConfigView>;
  resetBranding(accessToken: string): Promise<AdminBrandingConfigView>;
  resolveLogoUrl(logoUrl: string | null): string | null;
}

const DEFAULT_API_BASE = import.meta.env.VITE_API_BASE_URL || 'http://127.0.0.1:8787';

export class HttpAdminBrandingClient implements AdminBrandingClient {
  constructor(private readonly baseUrl = DEFAULT_API_BASE) {}

  resolveLogoUrl(logoUrl: string | null): string | null {
    if (!logoUrl) return null;
    if (logoUrl.startsWith('http://') || logoUrl.startsWith('https://') || logoUrl.startsWith('data:')) {
      return logoUrl;
    }
    return `${this.baseUrl.replace(/\/+$/, '')}${logoUrl}`;
  }

  private async request<T>(
    path: string,
    accessToken: string,
    init: RequestInit = {},
  ): Promise<T> {
    const isFormData = typeof FormData !== 'undefined' && init.body instanceof FormData;
    const res = await adminFetch(`${this.baseUrl.replace(/\/+$/, '')}${path}`, {
      ...init,
      headers: {
        Authorization: `Bearer ${accessToken}`,
        ...(!isFormData && init.body ? { 'Content-Type': 'application/json' } : {}),
        ...(init.headers ?? {}),
      },
    });
    const text = await res.text();
    let parsed: Record<string, unknown> | null = null;
    if (text) {
      try {
        parsed = JSON.parse(text) as Record<string, unknown>;
      } catch {
        parsed = null;
      }
    }
    if (!res.ok) {
      const errObj = (parsed?.error ?? {}) as { code?: string; message?: string };
      throw new AdminApiError(
        errObj.code || `HTTP_${res.status}`,
        errObj.message || 'Erreur API Apparence.',
        res.status,
      );
    }
    return (parsed ?? {}) as T;
  }

  async getBranding(accessToken: string): Promise<AdminBrandingConfigView> {
    const res = await this.request<{ branding: AdminBrandingConfigView }>(
      '/v1/admin/branding',
      accessToken,
    );
    return res.branding;
  }

  async updateBranding(
    accessToken: string,
    payload: UpdateBrandingPayload,
  ): Promise<AdminBrandingConfigView> {
    const res = await this.request<{ branding: AdminBrandingConfigView }>(
      '/v1/admin/branding',
      accessToken,
      {
        method: 'PUT',
        body: JSON.stringify(payload),
      },
    );
    return res.branding;
  }

  async uploadLogo(accessToken: string, file: File): Promise<AdminBrandingConfigView> {
    const form = new FormData();
    form.append('file', file);
    const res = await this.request<{ branding: AdminBrandingConfigView }>(
      '/v1/admin/branding/logo',
      accessToken,
      {
        method: 'POST',
        body: form,
      },
    );
    return res.branding;
  }

  async deleteLogo(accessToken: string): Promise<AdminBrandingConfigView> {
    const res = await this.request<{ branding: AdminBrandingConfigView }>(
      '/v1/admin/branding/logo',
      accessToken,
      { method: 'DELETE' },
    );
    return res.branding;
  }

  async resetBranding(accessToken: string): Promise<AdminBrandingConfigView> {
    const res = await this.request<{ branding: AdminBrandingConfigView }>(
      '/v1/admin/branding/reset',
      accessToken,
      { method: 'POST' },
    );
    return res.branding;
  }
}

export { AdminApiError };
