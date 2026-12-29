import { adminFetch } from './adminHttp';
import { AdminApiError } from './adminAuth';

export type HeroVisualMode = 'image' | 'documents';
export type HeroActionType = 'none' | 'document' | 'category' | 'subscriptions';
export type QuickPillFilterType = 'all' | 'category' | 'doc_type' | 'sort' | 'favorites';
export type CatalogLayoutMode = 'grid' | 'list';

export interface HomeHeroFeaturedDocView {
  id: string;
  title: string;
  hasCover: boolean;
  coverUrl: string | null;
  docType: 'physical' | 'digital';
}

export interface HomeHeroSlideView {
  id: string;
  enabled: boolean;
  badgeLeft: string | null;
  badgeRight: string | null;
  title: string | null;
  subtitle: string | null;
  visualMode: HeroVisualMode;
  hasImage: boolean;
  imageUrl: string | null;
  imageVersion: number;
  featuredDocumentIds: string[];
  featuredDocuments: HomeHeroFeaturedDocView[];
  actionType: HeroActionType;
  actionValue: string | null;
}

export interface HomeQuickPillView {
  id: string;
  label: string;
  filterType: QuickPillFilterType;
  filterValue: string | null;
}

export interface HomeLayoutConfigView {
  showGreeting: boolean;
  greetingTemplate: string;
  guestGreetingText: string;
  showHero: boolean;
  heroAutoPlay: boolean;
  heroSlides: HomeHeroSlideView[];
  showQuickPills: boolean;
  quickPills: HomeQuickPillView[];
  showCategoryBar: boolean;
  catalogLayout: CatalogLayoutMode;
  showCardAuthor: boolean;
  showCardRating: boolean;
  showCardDocType: boolean;
}

export interface AdminBrandingHomeOptions {
  categories: Array<{ id: string; slug: string; name: string }>;
  documents: Array<{
    id: string;
    title: string;
    docType: 'physical' | 'digital';
    hasCover: boolean;
    coverUrl: string | null;
    priceAmount: number;
    currency: string;
  }>;
}

export const DEFAULT_HOME_LAYOUT_VIEW: HomeLayoutConfigView = {
  showGreeting: true,
  greetingTemplate: 'Bienvenue {nom}.',
  guestGreetingText: '',
  showHero: true,
  heroAutoPlay: true,
  heroSlides: [
    {
      id: 'slide_nouveautes',
      enabled: true,
      badgeLeft: 'Nouveaux',
      badgeRight: 'SÉLECTION',
      title: 'Découvrez le catalogue NRISA',
      subtitle: 'Documents physiques et numériques vérifiés',
      visualMode: 'documents',
      hasImage: false,
      imageUrl: null,
      imageVersion: 0,
      featuredDocumentIds: [],
      featuredDocuments: [],
      actionType: 'none',
      actionValue: null,
    },
    {
      id: 'slide_abonnements',
      enabled: true,
      badgeLeft: 'Abonnement',
      badgeRight: 'LECTURE',
      title: 'Accédez aux ouvrages numériques',
      subtitle: 'Lisez en illimité depuis votre mobile',
      visualMode: 'documents',
      hasImage: false,
      imageUrl: null,
      imageVersion: 0,
      featuredDocumentIds: [],
      featuredDocuments: [],
      actionType: 'subscriptions',
      actionValue: null,
    },
  ],
  showQuickPills: true,
  quickPills: [
    { id: 'pill_1', label: 'Tous', filterType: 'all', filterValue: null },
    { id: 'pill_2', label: 'Physique', filterType: 'doc_type', filterValue: 'physical' },
    { id: 'pill_3', label: 'Numérique', filterType: 'doc_type', filterValue: 'digital' },
  ],
  showCategoryBar: true,
  catalogLayout: 'grid',
  showCardAuthor: true,
  showCardRating: true,
  showCardDocType: true,
};

export interface AdminBrandingConfigView {
  configured: boolean;
  appTitle: string;
  showAppTitle?: boolean;
  showLogo: boolean;
  logoSize?: number;
  hasLogo: boolean;
  logoUrl: string | null;
  logoVersion: number;
  logoMimeType: string | null;
  showHeader: boolean;
  headerIconSize?: number;
  headerBgColor: string | null;
  headerTextColor: string | null;
  footerBgColor: string | null;
  footerActiveIconColor: string | null;
  footerInactiveIconColor: string | null;
  footerIconSize?: number;
  homeLayout?: HomeLayoutConfigView;
  updatedBy: string | null;
  updatedAt: string | null;
}

export interface UpdateBrandingPayload {
  appTitle?: string;
  showAppTitle?: boolean;
  showLogo?: boolean;
  logoSize?: number;
  showHeader?: boolean;
  headerIconSize?: number;
  headerBgColor?: string | null;
  headerTextColor?: string | null;
  footerBgColor?: string | null;
  footerActiveIconColor?: string | null;
  footerInactiveIconColor?: string | null;
  footerIconSize?: number;
  homeLayout?: {
    showGreeting: boolean;
    greetingTemplate: string;
    guestGreetingText: string;
    showHero: boolean;
    heroAutoPlay: boolean;
    heroSlides: Array<{
      id: string;
      enabled: boolean;
      badgeLeft: string | null;
      badgeRight: string | null;
      title: string | null;
      subtitle: string | null;
      visualMode: HeroVisualMode;
      featuredDocumentIds: string[];
      actionType: HeroActionType;
      actionValue: string | null;
    }>;
    showQuickPills: boolean;
    quickPills: HomeQuickPillView[];
    showCategoryBar: boolean;
    catalogLayout: CatalogLayoutMode;
    showCardAuthor: boolean;
    showCardRating: boolean;
    showCardDocType: boolean;
  };
}

export interface AdminBrandingClient {
  getBranding(accessToken: string): Promise<AdminBrandingConfigView>;
  getHomeOptions?(accessToken: string): Promise<AdminBrandingHomeOptions>;
  updateBranding(
    accessToken: string,
    payload: UpdateBrandingPayload,
  ): Promise<AdminBrandingConfigView>;
  uploadLogo(accessToken: string, file: File): Promise<AdminBrandingConfigView>;
  deleteLogo(accessToken: string): Promise<AdminBrandingConfigView>;
  uploadHeroSlideImage?(
    accessToken: string,
    slideId: string,
    file: File,
  ): Promise<AdminBrandingConfigView>;
  deleteHeroSlideImage?(
    accessToken: string,
    slideId: string,
  ): Promise<AdminBrandingConfigView>;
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

  async getHomeOptions(accessToken: string): Promise<AdminBrandingHomeOptions> {
    return this.request<AdminBrandingHomeOptions>('/v1/admin/branding/options', accessToken);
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

  async uploadHeroSlideImage(
    accessToken: string,
    slideId: string,
    file: File,
  ): Promise<AdminBrandingConfigView> {
    const form = new FormData();
    form.append('file', file);
    const res = await this.request<{ branding: AdminBrandingConfigView }>(
      `/v1/admin/branding/hero-slides/${encodeURIComponent(slideId)}/image`,
      accessToken,
      {
        method: 'POST',
        body: form,
      },
    );
    return res.branding;
  }

  async deleteHeroSlideImage(
    accessToken: string,
    slideId: string,
  ): Promise<AdminBrandingConfigView> {
    const res = await this.request<{ branding: AdminBrandingConfigView }>(
      `/v1/admin/branding/hero-slides/${encodeURIComponent(slideId)}/image`,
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
