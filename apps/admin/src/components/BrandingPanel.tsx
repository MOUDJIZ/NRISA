import { useCallback, useEffect, useState, type ChangeEvent } from 'react';
import {
  ArrowDown,
  ArrowUp,
  BookOpen,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  CreditCard,
  Image as ImageIcon,
  Plus,
  RotateCcw,
  Search,
  ShoppingCart,
  SlidersHorizontal,
  Trash2,
  Upload,
  User,
} from 'lucide-react';
import type { AdminInternalRole } from '../api/adminAuth';
import {
  AdminApiError,
  DEFAULT_HOME_LAYOUT_VIEW,
  type AdminBrandingClient,
  type AdminBrandingConfigView,
  type AdminBrandingHomeOptions,
  type CatalogLayoutMode,
  type HeroActionType,
  type HeroVisualMode,
  type HomeHeroSlideView,
  type HomeLayoutConfigView,
  type HomeQuickPillView,
  type QuickPillFilterType,
} from '../api/adminBranding';
import { GroupedList, HigButton, StateView } from './HigComponents';

interface BrandingPanelProps {
  brandingClient: AdminBrandingClient;
  accessToken: string;
  internalRole: AdminInternalRole;
  onSessionExpired: (message: string) => void;
  onRequireReauth: (retryAction: () => void) => void;
}

interface ColorControlProps {
  label: string;
  value: string;
  fallbackPreview: string;
  onChange: (next: string) => void;
}

function ColorControl({ label, value, fallbackPreview, onChange }: ColorControlProps) {
  const pickerValue = /^#[0-9A-Fa-f]{6}$/.test(value) ? value : fallbackPreview;
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 6, fontSize: 14 }}>
      <span style={{ fontWeight: 600 }}>{label}</span>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
        <input
          type="color"
          aria-label={`Sélecteur ${label}`}
          value={pickerValue}
          onChange={(e) => onChange(e.target.value.toUpperCase())}
          style={{
            width: 42,
            height: 36,
            padding: 2,
            borderRadius: 'var(--radius-sm)',
            border: '1px solid var(--color-separator)',
            background: 'var(--color-surface)',
            cursor: 'pointer',
          }}
        />
        <input
          type="text"
          aria-label={label}
          value={value}
          onChange={(e) => onChange(e.target.value.toUpperCase())}
          placeholder="Par défaut (Apple HIG)"
          maxLength={7}
          style={{
            flex: 1,
            padding: '8px 10px',
            borderRadius: 'var(--radius-sm)',
            border: '1px solid var(--color-separator)',
            background: 'var(--color-surface)',
            color: 'var(--color-text-primary)',
            fontFamily: 'monospace',
          }}
        />
        {value && (
          <HigButton variant="secondary" onClick={() => onChange('')}>
            Défaut
          </HigButton>
        )}
      </div>
    </div>
  );
}

const INPUT_STYLE = {
  padding: '8px 10px',
  borderRadius: 'var(--radius-sm)',
  border: '1px solid var(--color-separator)',
  background: 'var(--color-surface)',
  color: 'var(--color-text-primary)',
  fontSize: 13,
  width: '100%',
  boxSizing: 'border-box' as const,
};

function cloneHomeLayout(raw?: HomeLayoutConfigView | null): HomeLayoutConfigView {
  const src = raw ?? DEFAULT_HOME_LAYOUT_VIEW;
  return {
    showGreeting: src.showGreeting,
    greetingTemplate: src.greetingTemplate,
    guestGreetingText: src.guestGreetingText,
    showHero: src.showHero,
    heroAutoPlay: src.heroAutoPlay,
    heroSlides: src.heroSlides.map((s) => ({
      ...s,
      featuredDocumentIds: [...s.featuredDocumentIds],
      featuredDocuments: [...(s.featuredDocuments ?? [])],
    })),
    showQuickPills: src.showQuickPills,
    quickPills: src.quickPills.map((p) => ({ ...p })),
    showCategoryBar: src.showCategoryBar,
    catalogLayout: src.catalogLayout,
    showCardAuthor: src.showCardAuthor,
    showCardRating: src.showCardRating,
    showCardDocType: src.showCardDocType,
  };
}

export function BrandingPanel({
  brandingClient,
  accessToken,
  internalRole,
  onSessionExpired,
  onRequireReauth,
}: BrandingPanelProps) {
  const canManage = internalRole === 'super_admin';

  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [uploadingSlideId, setUploadingSlideId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);

  const [branding, setBranding] = useState<AdminBrandingConfigView | null>(null);
  const [options, setOptions] = useState<AdminBrandingHomeOptions>({
    categories: [],
    documents: [],
  });

  const [appTitle, setAppTitle] = useState('NRISA');
  const [showAppTitle, setShowAppTitle] = useState(true);
  const [showLogo, setShowLogo] = useState(true);
  const [logoSize, setLogoSize] = useState(32);
  const [showHeader, setShowHeader] = useState(true);
  const [headerIconSize, setHeaderIconSize] = useState(24);
  const [headerBgColor, setHeaderBgColor] = useState('');
  const [headerTextColor, setHeaderTextColor] = useState('');
  const [footerBgColor, setFooterBgColor] = useState('');
  const [footerActiveIconColor, setFooterActiveIconColor] = useState('');
  const [footerInactiveIconColor, setFooterInactiveIconColor] = useState('');
  const [footerIconSize, setFooterIconSize] = useState(30);
  const [homeLayout, setHomeLayout] = useState<HomeLayoutConfigView>(() => cloneHomeLayout());
  const [previewSlideIdx, setPreviewSlideIdx] = useState(0);

  const hydrate = useCallback((data: AdminBrandingConfigView) => {
    setBranding(data);
    setAppTitle(data.appTitle);
    setShowAppTitle(data.showAppTitle !== false);
    setShowLogo(data.showLogo);
    setLogoSize(typeof data.logoSize === 'number' ? data.logoSize : 32);
    setShowHeader(data.showHeader);
    setHeaderIconSize(typeof data.headerIconSize === 'number' ? data.headerIconSize : 24);
    setHeaderBgColor(data.headerBgColor ?? '');
    setHeaderTextColor(data.headerTextColor ?? '');
    setFooterBgColor(data.footerBgColor ?? '');
    setFooterActiveIconColor(data.footerActiveIconColor ?? '');
    setFooterInactiveIconColor(data.footerInactiveIconColor ?? '');
    setFooterIconSize(typeof data.footerIconSize === 'number' ? data.footerIconSize : 30);
    setHomeLayout(cloneHomeLayout(data.homeLayout));
  }, []);

  const loadBranding = useCallback(async () => {
    if (!canManage) {
      setLoading(false);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const [data, homeOpts] = await Promise.all([
        brandingClient.getBranding(accessToken),
        brandingClient.getHomeOptions
          ? brandingClient.getHomeOptions(accessToken).catch(() => ({ categories: [], documents: [] }))
          : Promise.resolve({ categories: [], documents: [] }),
      ]);
      hydrate(data);
      setOptions(homeOpts);
    } catch (err) {
      if (err instanceof AdminApiError && err.statusCode === 401) {
        onSessionExpired(err.message);
        return;
      }
      setError(err instanceof Error ? err.message : "Impossible de charger l'apparence.");
    } finally {
      setLoading(false);
    }
  }, [accessToken, brandingClient, canManage, hydrate, onSessionExpired]);

  useEffect(() => {
    void loadBranding();
  }, [loadBranding]);

  const handleSave = async () => {
    setSaving(true);
    setError(null);
    setFeedback(null);
    try {
      const updated = await brandingClient.updateBranding(accessToken, {
        appTitle: appTitle.trim() || 'NRISA',
        showAppTitle,
        showLogo,
        logoSize,
        showHeader,
        headerIconSize,
        headerBgColor: headerBgColor.trim() || null,
        headerTextColor: headerTextColor.trim() || null,
        footerBgColor: footerBgColor.trim() || null,
        footerActiveIconColor: footerActiveIconColor.trim() || null,
        footerInactiveIconColor: footerInactiveIconColor.trim() || null,
        footerIconSize,
        homeLayout: {
          showGreeting: homeLayout.showGreeting,
          greetingTemplate: homeLayout.greetingTemplate.trim() || 'Bienvenue {nom}.',
          guestGreetingText: homeLayout.guestGreetingText.trim(),
          showHero: homeLayout.showHero,
          heroAutoPlay: homeLayout.heroAutoPlay,
          heroSlides: homeLayout.heroSlides.map((s) => ({
            id: s.id,
            enabled: s.enabled,
            badgeLeft: s.badgeLeft?.trim() || null,
            badgeRight: s.badgeRight?.trim() || null,
            title: s.title?.trim() || null,
            subtitle: s.subtitle?.trim() || null,
            visualMode: s.visualMode,
            featuredDocumentIds: s.featuredDocumentIds,
            actionType: s.actionType,
            actionValue:
              s.actionType === 'document' || s.actionType === 'category'
                ? s.actionValue?.trim() || null
                : null,
          })),
          showQuickPills: homeLayout.showQuickPills,
          quickPills: homeLayout.quickPills.map((p) => ({
            id: p.id,
            label: p.label.trim() || 'Filtre',
            filterType: p.filterType,
            filterValue:
              p.filterType === 'all' || p.filterType === 'favorites'
                ? null
                : p.filterValue?.trim() || null,
          })),
          showCategoryBar: homeLayout.showCategoryBar,
          catalogLayout: homeLayout.catalogLayout,
          showCardAuthor: homeLayout.showCardAuthor,
          showCardRating: homeLayout.showCardRating,
          showCardDocType: homeLayout.showCardDocType,
        },
      });
      hydrate(updated);
      setFeedback(
        "Apparence enregistrée ! La vitrine d'accueil, le logo, l'entête et le pied de page se synchroniseront automatiquement dans l'application Flutter.",
      );
    } catch (err) {
      if (err instanceof AdminApiError) {
        if (err.statusCode === 401) {
          onSessionExpired(err.message);
          return;
        }
        if (err.code === 'ADMIN_REAUTH_REQUIRED') {
          onRequireReauth(() => void handleSave());
          return;
        }
      }
      setError(err instanceof Error ? err.message : "Erreur lors de l'enregistrement.");
    } finally {
      setSaving(false);
    }
  };

  const performUpload = async (file: File) => {
    setUploading(true);
    setError(null);
    setFeedback(null);
    try {
      const updated = await brandingClient.uploadLogo(accessToken, file);
      hydrate(updated);
      setFeedback('Logo téléversé avec succès et activé en haut à gauche de l’application.');
    } catch (err) {
      if (err instanceof AdminApiError) {
        if (err.statusCode === 401) {
          onSessionExpired(err.message);
          return;
        }
        if (err.code === 'ADMIN_REAUTH_REQUIRED') {
          onRequireReauth(() => void performUpload(file));
          return;
        }
      }
      setError(err instanceof Error ? err.message : 'Erreur lors du téléversement du logo.');
    } finally {
      setUploading(false);
    }
  };

  const handleFileChange = (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    void performUpload(file);
  };

  const handleDeleteLogo = async () => {
    setUploading(true);
    setError(null);
    setFeedback(null);
    try {
      const updated = await brandingClient.deleteLogo(accessToken);
      hydrate(updated);
      setFeedback('Logo supprimé.');
    } catch (err) {
      if (err instanceof AdminApiError) {
        if (err.statusCode === 401) {
          onSessionExpired(err.message);
          return;
        }
        if (err.code === 'ADMIN_REAUTH_REQUIRED') {
          onRequireReauth(() => void handleDeleteLogo());
          return;
        }
      }
      setError(err instanceof Error ? err.message : 'Impossible de supprimer le logo.');
    } finally {
      setUploading(false);
    }
  };

  const performSlideImageUpload = async (slideId: string, file: File) => {
    if (!brandingClient.uploadHeroSlideImage) return;
    setUploadingSlideId(slideId);
    setError(null);
    setFeedback(null);
    try {
      const updated = await brandingClient.uploadHeroSlideImage(accessToken, slideId, file);
      const savedSlide = updated.homeLayout?.heroSlides.find((s) => s.id === slideId);
      setHomeLayout((prev) => ({
        ...prev,
        heroSlides: prev.heroSlides.map((s) =>
          s.id === slideId && savedSlide
            ? {
                ...s,
                visualMode: 'image',
                hasImage: savedSlide.hasImage,
                imageUrl: savedSlide.imageUrl,
                imageVersion: savedSlide.imageVersion,
              }
            : s,
        ),
      }));
      setFeedback('Image de bannière téléversée avec succès sur R2.');
    } catch (err) {
      if (err instanceof AdminApiError) {
        if (err.statusCode === 401) {
          onSessionExpired(err.message);
          return;
        }
        if (err.code === 'ADMIN_REAUTH_REQUIRED') {
          onRequireReauth(() => void performSlideImageUpload(slideId, file));
          return;
        }
      }
      setError(err instanceof Error ? err.message : "Erreur lors de l'envoi de l'image.");
    } finally {
      setUploadingSlideId(null);
    }
  };

  const handleDeleteSlideImage = async (slideId: string) => {
    if (!brandingClient.deleteHeroSlideImage) return;
    setUploadingSlideId(slideId);
    setError(null);
    setFeedback(null);
    try {
      await brandingClient.deleteHeroSlideImage(accessToken, slideId);
      setHomeLayout((prev) => ({
        ...prev,
        heroSlides: prev.heroSlides.map((s) =>
          s.id === slideId ? { ...s, hasImage: false, imageUrl: null } : s,
        ),
      }));
      setFeedback('Image du slide supprimée.');
    } catch (err) {
      if (err instanceof AdminApiError) {
        if (err.statusCode === 401) {
          onSessionExpired(err.message);
          return;
        }
        if (err.code === 'ADMIN_REAUTH_REQUIRED') {
          onRequireReauth(() => void handleDeleteSlideImage(slideId));
          return;
        }
      }
      setError(err instanceof Error ? err.message : "Impossible de supprimer l'image du slide.");
    } finally {
      setUploadingSlideId(null);
    }
  };

  const handleReset = async () => {
    setSaving(true);
    setError(null);
    setFeedback(null);
    try {
      const updated = await brandingClient.resetBranding(accessToken);
      hydrate(updated);
      setFeedback('Apparence et vitrine réinitialisées aux valeurs Apple HIG par défaut.');
    } catch (err) {
      if (err instanceof AdminApiError) {
        if (err.statusCode === 401) {
          onSessionExpired(err.message);
          return;
        }
        if (err.code === 'ADMIN_REAUTH_REQUIRED') {
          onRequireReauth(() => void handleReset());
          return;
        }
      }
      setError(err instanceof Error ? err.message : 'Erreur lors de la réinitialisation.');
    } finally {
      setSaving(false);
    }
  };

  // Helpers slides
  const updateSlide = (slideId: string, patch: Partial<HomeHeroSlideView>) => {
    setHomeLayout((prev) => ({
      ...prev,
      heroSlides: prev.heroSlides.map((s) => (s.id === slideId ? { ...s, ...patch } : s)),
    }));
  };

  const addSlide = () => {
    if (homeLayout.heroSlides.length >= 6) return;
    const id = `slide_${Date.now().toString(36)}`;
    const newSlide: HomeHeroSlideView = {
      id,
      enabled: true,
      badgeLeft: 'Nouveaux',
      badgeRight: 'OFFRE',
      title: 'Nouvelle bannière',
      subtitle: 'Description courte',
      visualMode: 'documents',
      hasImage: false,
      imageUrl: null,
      imageVersion: 0,
      featuredDocumentIds: [],
      featuredDocuments: [],
      actionType: 'none',
      actionValue: null,
    };
    setHomeLayout((prev) => ({ ...prev, heroSlides: [...prev.heroSlides, newSlide] }));
  };

  const removeSlide = (slideId: string) => {
    setHomeLayout((prev) => ({
      ...prev,
      heroSlides: prev.heroSlides.filter((s) => s.id !== slideId),
    }));
    setPreviewSlideIdx(0);
  };

  const moveSlide = (index: number, delta: -1 | 1) => {
    setHomeLayout((prev) => {
      const target = index + delta;
      if (target < 0 || target >= prev.heroSlides.length) return prev;
      const copy = [...prev.heroSlides];
      const [item] = copy.splice(index, 1);
      copy.splice(target, 0, item!);
      return { ...prev, heroSlides: copy };
    });
  };

  const toggleSlideDocument = (slide: HomeHeroSlideView, docId: string) => {
    const exists = slide.featuredDocumentIds.includes(docId);
    let nextIds: string[];
    if (exists) {
      nextIds = slide.featuredDocumentIds.filter((id) => id !== docId);
    } else {
      if (slide.featuredDocumentIds.length >= 3) return;
      nextIds = [...slide.featuredDocumentIds, docId];
    }
    updateSlide(slide.id, { featuredDocumentIds: nextIds });
  };

  const updatePill = (index: number, patch: Partial<HomeQuickPillView>) => {
    setHomeLayout((prev) => ({
      ...prev,
      quickPills: prev.quickPills.map((p, idx) => (idx === index ? { ...p, ...patch } : p)),
    }));
  };

  if (!canManage) {
    return (
      <StateView
        title="Accès réservé au Super-admin"
        description="La personnalisation visuelle (logo, entête, pied de page et vitrine d’accueil) est réservée au Super-admin."
      />
    );
  }

  if (loading) {
    return (
      <StateView
        title="Chargement de l’apparence…"
        description="Récupération du logo, des couleurs et de la vitrine active."
      />
    );
  }

  const resolvedLogoSrc = brandingClient.resolveLogoUrl(branding?.logoUrl ?? null);
  const previewHeaderBg = headerBgColor || '#F9F9FB';
  const previewHeaderText = headerTextColor || '#1D1D1F';
  const previewFooterBg = footerBgColor || '#F9F9FB';
  const previewFooterActive = footerActiveIconColor || '#006D75';
  const previewFooterInactive = footerInactiveIconColor || '#59595E';
  const previewLogoPx = Math.max(20, Math.min(44, Math.round(logoSize * 0.85)));
  const previewHeaderIconPx = Math.max(14, Math.min(26, Math.round(headerIconSize * 0.72)));
  const previewFooterIconPx = Math.max(14, Math.min(26, Math.round(footerIconSize * 0.62)));
  const activeSlides = homeLayout.heroSlides.filter((s) => s.enabled);
  const safePreviewSlideIdx =
    activeSlides.length > 0 ? Math.min(previewSlideIdx, activeSlides.length - 1) : 0;
  const activePreviewSlide = activeSlides[safePreviewSlideIdx] ?? null;
  const previewGreeting = (homeLayout.greetingTemplate || 'Bienvenue {nom}.').replace(
    /\{nom\}/gi,
    'Konate',
  );

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-5)' }}>
      <div>
        <h2 style={{ margin: 0, fontSize: 'var(--font-title-2)' }}>
          Apparence & Vitrine de l’application
        </h2>
        <p style={{ margin: '4px 0 0', color: 'var(--color-text-secondary)', fontSize: 14 }}>
          Personnalisez le logo, l’entête, le pied de page ainsi que la page d’accueil Flutter
          (salutation, carrousel Hero multi-slides, 3 pilules rapides et grille catalogue 2 colonnes).
        </p>
      </div>

      {error && (
        <div
          role="alert"
          style={{
            padding: '12px 14px',
            borderRadius: 'var(--radius-sm)',
            background: 'rgba(215, 0, 21, 0.1)',
            border: '1px solid rgba(215, 0, 21, 0.3)',
            color: 'var(--color-danger)',
            fontSize: 14,
            fontWeight: 500,
          }}
        >
          {error}
        </div>
      )}

      {feedback && (
        <div
          role="status"
          style={{
            padding: '12px 14px',
            borderRadius: 'var(--radius-sm)',
            background: 'rgba(29, 122, 54, 0.1)',
            border: '1px solid rgba(29, 122, 54, 0.3)',
            color: 'var(--color-success)',
            fontSize: 14,
            fontWeight: 500,
            display: 'flex',
            alignItems: 'center',
            gap: 8,
          }}
        >
          <CheckCircle2 size={18} />
          <span>{feedback}</span>
        </div>
      )}

      <div
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fit, minmax(340px, 1fr))',
          gap: 'var(--space-5)',
          alignItems: 'start',
        }}
      >
        {/* Colonne contrôles */}
        <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-4)' }}>
          <GroupedList title="1. Logo en haut à gauche">
            <div style={{ padding: 16, display: 'flex', flexDirection: 'column', gap: 12 }}>
              <label style={{ display: 'flex', alignItems: 'center', gap: 10, fontSize: 14 }}>
                <input
                  type="checkbox"
                  checked={showLogo}
                  onChange={(e) => setShowLogo(e.target.checked)}
                />
                <span style={{ fontWeight: 600 }}>Afficher le logo en haut à gauche</span>
              </label>

              <div style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
                <div
                  style={{
                    width: 56,
                    height: 56,
                    borderRadius: 12,
                    border: '1px solid var(--color-separator)',
                    background: 'var(--color-bg-secondary)',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    overflow: 'hidden',
                  }}
                >
                  {resolvedLogoSrc ? (
                    <img
                      src={resolvedLogoSrc}
                      alt="Logo NRISA"
                      style={{ maxWidth: '100%', maxHeight: '100%', objectFit: 'contain' }}
                    />
                  ) : (
                    <ImageIcon size={22} color="var(--color-text-secondary)" />
                  )}
                </div>

                <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
                  <label
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: 6,
                      padding: '8px 14px',
                      borderRadius: 'var(--radius-sm)',
                      background: 'var(--color-accent)',
                      color: '#ffffff',
                      fontSize: 14,
                      fontWeight: 600,
                      cursor: uploading ? 'not-allowed' : 'pointer',
                    }}
                  >
                    <Upload size={15} />
                    <span>{uploading ? 'Téléversement…' : 'Importer un logo (PNG/JPG/WebP)'}</span>
                    <input
                      type="file"
                      aria-label="Importer un logo"
                      accept="image/png,image/jpeg,image/webp"
                      disabled={uploading}
                      onChange={handleFileChange}
                      style={{ display: 'none' }}
                    />
                  </label>

                  {branding?.hasLogo && (
                    <HigButton
                      variant="secondary"
                      disabled={uploading}
                      onClick={() => void handleDeleteLogo()}
                      style={{ color: 'var(--color-danger)' }}
                    >
                      <Trash2 size={14} />
                      <span>Supprimer</span>
                    </HigButton>
                  )}
                </div>
              </div>
              <span style={{ fontSize: 12, color: 'var(--color-text-secondary)' }}>
                Formats acceptés : PNG, JPEG ou WebP (1 Mo max). Stocké sur Cloudflare R2.
              </span>

              <label style={{ display: 'flex', flexDirection: 'column', gap: 6, fontSize: 14 }}>
                <span style={{ fontWeight: 600 }}>Taille du logo ({logoSize} px)</span>
                <input
                  type="range"
                  aria-label="Taille du logo"
                  min={24}
                  max={56}
                  step={2}
                  value={logoSize}
                  onChange={(e) => setLogoSize(Number(e.target.value))}
                />
                <span style={{ fontSize: 11, color: 'var(--color-text-secondary)' }}>
                  Ajustable de 24 px à 56 px (jusqu’à 42 px dans l’entête standard, jusqu’à 56 px si l’entête standard est masqué).
                </span>
              </label>
            </div>
          </GroupedList>

          <GroupedList title="2. Entête (Ajouter / Enlever et couleurs)">
            <div style={{ padding: 16, display: 'flex', flexDirection: 'column', gap: 14 }}>
              <label style={{ display: 'flex', alignItems: 'center', gap: 10, fontSize: 14 }}>
                <input
                  type="checkbox"
                  checked={showHeader}
                  onChange={(e) => setShowHeader(e.target.checked)}
                />
                <span style={{ fontWeight: 600 }}>Afficher l’entête dans l’application</span>
              </label>

              <label style={{ display: 'flex', alignItems: 'center', gap: 10, fontSize: 14 }}>
                <input
                  type="checkbox"
                  aria-label="Afficher le nom de l’application dans l’entête"
                  checked={showAppTitle}
                  onChange={(e) => setShowAppTitle(e.target.checked)}
                />
                <span style={{ fontWeight: 600 }}>
                  Afficher le nom de l’application en haut à gauche
                </span>
              </label>

              <label style={{ display: 'flex', flexDirection: 'column', gap: 6, fontSize: 14 }}>
                <span style={{ fontWeight: 600 }}>Nom affiché dans l’entête</span>
                <input
                  type="text"
                  aria-label="Nom affiché dans l'entête"
                  value={appTitle}
                  onChange={(e) => setAppTitle(e.target.value)}
                  maxLength={40}
                  placeholder="NRISA"
                  style={INPUT_STYLE}
                />
              </label>

              <label style={{ display: 'flex', flexDirection: 'column', gap: 6, fontSize: 14 }}>
                <span style={{ fontWeight: 600 }}>
                  Taille des icônes d’entête — Panier & Filtre ({headerIconSize} px)
                </span>
                <input
                  type="range"
                  aria-label="Taille des icônes d'entête"
                  min={20}
                  max={36}
                  step={1}
                  value={headerIconSize}
                  onChange={(e) => setHeaderIconSize(Number(e.target.value))}
                />
              </label>

              <ColorControl
                label="Couleur de fond de l’entête"
                value={headerBgColor}
                fallbackPreview="#006D75"
                onChange={setHeaderBgColor}
              />

              <ColorControl
                label="Couleur du texte et des icônes de l’entête"
                value={headerTextColor}
                fallbackPreview="#FFFFFF"
                onChange={setHeaderTextColor}
              />
            </div>
          </GroupedList>

          <GroupedList title="3. Barre de pied de page et ses icônes">
            <div style={{ padding: 16, display: 'flex', flexDirection: 'column', gap: 14 }}>
              <label style={{ display: 'flex', flexDirection: 'column', gap: 6, fontSize: 14 }}>
                <span style={{ fontWeight: 600 }}>
                  Taille des icônes de navigation — Catalogue, Recherche… ({footerIconSize} px)
                </span>
                <input
                  type="range"
                  aria-label="Taille des icônes du pied de page"
                  min={22}
                  max={38}
                  step={1}
                  value={footerIconSize}
                  onChange={(e) => setFooterIconSize(Number(e.target.value))}
                />
              </label>

              <ColorControl
                label="Couleur de fond du pied de page"
                value={footerBgColor}
                fallbackPreview="#1C1C1E"
                onChange={setFooterBgColor}
              />

              <ColorControl
                label="Couleur de l’icône active"
                value={footerActiveIconColor}
                fallbackPreview="#006D75"
                onChange={setFooterActiveIconColor}
              />

              <ColorControl
                label="Couleur des icônes inactives"
                value={footerInactiveIconColor}
                fallbackPreview="#8E8E93"
                onChange={setFooterInactiveIconColor}
              />
            </div>
          </GroupedList>

          {/* 4. Salutation */}
          <GroupedList title="4. Accueil — Salutation (Bienvenue)">
            <div style={{ padding: 16, display: 'flex', flexDirection: 'column', gap: 12 }}>
              <label style={{ display: 'flex', alignItems: 'center', gap: 10, fontSize: 14 }}>
                <input
                  type="checkbox"
                  checked={homeLayout.showGreeting}
                  onChange={(e) =>
                    setHomeLayout((prev) => ({ ...prev, showGreeting: e.target.checked }))
                  }
                />
                <span style={{ fontWeight: 600 }}>Afficher le message de bienvenue</span>
              </label>

              <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 13 }}>
                <span style={{ fontWeight: 600 }}>Modèle de salutation (utilisateur connecté)</span>
                <input
                  type="text"
                  aria-label="Modèle de salutation"
                  value={homeLayout.greetingTemplate}
                  maxLength={80}
                  onChange={(e) =>
                    setHomeLayout((prev) => ({ ...prev, greetingTemplate: e.target.value }))
                  }
                  placeholder="Bienvenue {nom}."
                  style={INPUT_STYLE}
                />
                <span style={{ fontSize: 11, color: 'var(--color-text-secondary)' }}>
                  Utilisez <code>{'{nom}'}</code> pour insérer automatiquement le nom de l’utilisateur.
                </span>
              </label>

              <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 13 }}>
                <span style={{ fontWeight: 600 }}>Texte d’accueil visiteur (optionnel)</span>
                <input
                  type="text"
                  aria-label="Texte d'accueil visiteur"
                  value={homeLayout.guestGreetingText}
                  maxLength={80}
                  onChange={(e) =>
                    setHomeLayout((prev) => ({ ...prev, guestGreetingText: e.target.value }))
                  }
                  placeholder="Laisser vide pour « Mode visiteur (BF / XOF). »"
                  style={INPUT_STYLE}
                />
              </label>
            </div>
          </GroupedList>

          {/* 5. Carrousel Hero multi-slides */}
          <GroupedList title="5. Accueil — Carrousel Hero (multi-slides)">
            <div style={{ padding: 16, display: 'flex', flexDirection: 'column', gap: 14 }}>
              <div style={{ display: 'flex', gap: 16, flexWrap: 'wrap' }}>
                <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 14 }}>
                  <input
                    type="checkbox"
                    checked={homeLayout.showHero}
                    onChange={(e) =>
                      setHomeLayout((prev) => ({ ...prev, showHero: e.target.checked }))
                    }
                  />
                  <span style={{ fontWeight: 600 }}>Afficher le carrousel Hero</span>
                </label>

                <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 14 }}>
                  <input
                    type="checkbox"
                    checked={homeLayout.heroAutoPlay}
                    onChange={(e) =>
                      setHomeLayout((prev) => ({ ...prev, heroAutoPlay: e.target.checked }))
                    }
                  />
                  <span>Défilement automatique</span>
                </label>
              </div>

              {homeLayout.heroSlides.map((slide, idx) => {
                const resolvedSlideImg = brandingClient.resolveLogoUrl(slide.imageUrl);
                return (
                  <div
                    key={slide.id}
                    data-testid={`hero-slide-editor-${slide.id}`}
                    style={{
                      padding: 12,
                      borderRadius: 'var(--radius-sm)',
                      border: '1px solid var(--color-separator)',
                      background: 'var(--color-bg-secondary)',
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 10,
                    }}
                  >
                    <div
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        gap: 8,
                        flexWrap: 'wrap',
                      }}
                    >
                      <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13 }}>
                        <input
                          type="checkbox"
                          checked={slide.enabled}
                          onChange={(e) => updateSlide(slide.id, { enabled: e.target.checked })}
                        />
                        <strong>Slide {idx + 1}</strong>
                      </label>
                      <div style={{ display: 'flex', gap: 4 }}>
                        <HigButton
                          variant="secondary"
                          disabled={idx === 0}
                          onClick={() => moveSlide(idx, -1)}
                          aria-label={`Monter slide ${idx + 1}`}
                        >
                          <ArrowUp size={13} />
                        </HigButton>
                        <HigButton
                          variant="secondary"
                          disabled={idx === homeLayout.heroSlides.length - 1}
                          onClick={() => moveSlide(idx, 1)}
                          aria-label={`Descendre slide ${idx + 1}`}
                        >
                          <ArrowDown size={13} />
                        </HigButton>
                        <HigButton
                          variant="secondary"
                          onClick={() => removeSlide(slide.id)}
                          aria-label={`Supprimer slide ${idx + 1}`}
                          style={{ color: 'var(--color-danger)' }}
                        >
                          <Trash2 size={13} />
                        </HigButton>
                      </div>
                    </div>

                    <div
                      style={{
                        display: 'grid',
                        gridTemplateColumns: '1fr 1fr',
                        gap: 8,
                      }}
                    >
                      <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 12 }}>
                        <span>Badge haut-gauche</span>
                        <input
                          type="text"
                          aria-label={`Badge gauche slide ${idx + 1}`}
                          value={slide.badgeLeft ?? ''}
                          maxLength={28}
                          placeholder="ex. Nouveaux"
                          onChange={(e) => updateSlide(slide.id, { badgeLeft: e.target.value })}
                          style={INPUT_STYLE}
                        />
                      </label>
                      <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 12 }}>
                        <span>Badge haut-droite</span>
                        <input
                          type="text"
                          aria-label={`Badge droite slide ${idx + 1}`}
                          value={slide.badgeRight ?? ''}
                          maxLength={28}
                          placeholder="ex. RÉDUCTION 30%"
                          onChange={(e) => updateSlide(slide.id, { badgeRight: e.target.value })}
                          style={INPUT_STYLE}
                        />
                      </label>
                    </div>

                    <div
                      style={{
                        display: 'grid',
                        gridTemplateColumns: '1fr 1fr',
                        gap: 8,
                      }}
                    >
                      <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 12 }}>
                        <span>Titre (optionnel)</span>
                        <input
                          type="text"
                          aria-label={`Titre slide ${idx + 1}`}
                          value={slide.title ?? ''}
                          maxLength={60}
                          placeholder="ex. Sélection du mois"
                          onChange={(e) => updateSlide(slide.id, { title: e.target.value })}
                          style={INPUT_STYLE}
                        />
                      </label>
                      <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 12 }}>
                        <span>Sous-titre (optionnel)</span>
                        <input
                          type="text"
                          aria-label={`Sous-titre slide ${idx + 1}`}
                          value={slide.subtitle ?? ''}
                          maxLength={100}
                          placeholder="Description courte"
                          onChange={(e) => updateSlide(slide.id, { subtitle: e.target.value })}
                          style={INPUT_STYLE}
                        />
                      </label>
                    </div>

                    <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 12 }}>
                      <span style={{ fontWeight: 600 }}>Visuel central</span>
                      <select
                        aria-label={`Mode visuel slide ${idx + 1}`}
                        value={slide.visualMode}
                        onChange={(e) =>
                          updateSlide(slide.id, {
                            visualMode: e.target.value as HeroVisualMode,
                          })
                        }
                        style={INPUT_STYLE}
                      >
                        <option value="documents">Couvertures de documents en éventail (1 à 3)</option>
                        <option value="image">Image personnalisée importée (R2)</option>
                      </select>
                    </label>

                    {slide.visualMode === 'image' ? (
                      <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
                        {resolvedSlideImg ? (
                          <img
                            src={resolvedSlideImg}
                            alt={`Aperçu slide ${idx + 1}`}
                            style={{
                              width: 72,
                              height: 46,
                              objectFit: 'cover',
                              borderRadius: 8,
                              border: '1px solid var(--color-separator)',
                            }}
                          />
                        ) : (
                          <div
                            style={{
                              width: 72,
                              height: 46,
                              borderRadius: 8,
                              border: '1px dashed var(--color-separator)',
                              display: 'flex',
                              alignItems: 'center',
                              justifyContent: 'center',
                              color: 'var(--color-text-secondary)',
                              fontSize: 11,
                            }}
                          >
                            Aucune
                          </div>
                        )}
                        <label
                          style={{
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: 6,
                            padding: '6px 12px',
                            borderRadius: 'var(--radius-sm)',
                            background: 'var(--color-accent)',
                            color: '#ffffff',
                            fontSize: 12,
                            fontWeight: 600,
                            cursor: uploadingSlideId === slide.id ? 'not-allowed' : 'pointer',
                          }}
                        >
                          <Upload size={13} />
                          <span>
                            {uploadingSlideId === slide.id ? 'Envoi…' : 'Importer image (PNG/JPG/WebP)'}
                          </span>
                          <input
                            type="file"
                            aria-label={`Importer image slide ${idx + 1}`}
                            accept="image/png,image/jpeg,image/webp"
                            disabled={uploadingSlideId === slide.id}
                            onChange={(e) => {
                              const f = e.target.files?.[0];
                              e.target.value = '';
                              if (f) void performSlideImageUpload(slide.id, f);
                            }}
                            style={{ display: 'none' }}
                          />
                        </label>
                        {slide.hasImage && (
                          <HigButton
                            variant="secondary"
                            disabled={uploadingSlideId === slide.id}
                            onClick={() => void handleDeleteSlideImage(slide.id)}
                            style={{ color: 'var(--color-danger)' }}
                          >
                            <Trash2 size={12} />
                            <span>Retirer</span>
                          </HigButton>
                        )}
                      </div>
                    ) : (
                      <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                        <span style={{ fontSize: 11, color: 'var(--color-text-secondary)' }}>
                          Documents en éventail ({slide.featuredDocumentIds.length}/3 — vide = 3
                          premiers documents du catalogue) :
                        </span>
                        {options.documents.length > 0 ? (
                          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, maxHeight: 110, overflowY: 'auto' }}>
                            {options.documents.map((doc) => {
                              const selected = slide.featuredDocumentIds.includes(doc.id);
                              return (
                                <button
                                  key={doc.id}
                                  type="button"
                                  onClick={() => toggleSlideDocument(slide, doc.id)}
                                  style={{
                                    padding: '4px 8px',
                                    borderRadius: 999,
                                    fontSize: 11,
                                    border: selected
                                      ? '1px solid var(--color-accent)'
                                      : '1px solid var(--color-separator)',
                                    background: selected
                                      ? 'var(--color-accent)'
                                      : 'var(--color-surface)',
                                    color: selected ? '#ffffff' : 'var(--color-text-primary)',
                                    cursor: 'pointer',
                                  }}
                                >
                                  {doc.title}
                                </button>
                              );
                            })}
                          </div>
                        ) : (
                          <span style={{ fontSize: 11, color: 'var(--color-text-secondary)' }}>
                            Aucun document publié pour le moment — les premiers documents publiés
                            s’afficheront automatiquement.
                          </span>
                        )}
                      </div>
                    )}

                    <div
                      style={{
                        display: 'grid',
                        gridTemplateColumns: '1fr 1fr',
                        gap: 8,
                      }}
                    >
                      <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 12 }}>
                        <span>Action au clic</span>
                        <select
                          aria-label={`Action slide ${idx + 1}`}
                          value={slide.actionType}
                          onChange={(e) =>
                            updateSlide(slide.id, {
                              actionType: e.target.value as HeroActionType,
                              actionValue: null,
                            })
                          }
                          style={INPUT_STYLE}
                        >
                          <option value="none">Aucune action</option>
                          <option value="subscriptions">Ouvrir les abonnements</option>
                          <option value="category">Filtrer une catégorie</option>
                          <option value="document">Ouvrir un document</option>
                        </select>
                      </label>

                      {slide.actionType === 'category' && (
                        <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 12 }}>
                          <span>Catégorie cible</span>
                          <select
                            aria-label={`Catégorie cible slide ${idx + 1}`}
                            value={slide.actionValue ?? ''}
                            onChange={(e) => updateSlide(slide.id, { actionValue: e.target.value })}
                            style={INPUT_STYLE}
                          >
                            <option value="">— Choisir —</option>
                            {options.categories.map((cat) => (
                              <option key={cat.slug} value={cat.slug}>
                                {cat.name}
                              </option>
                            ))}
                          </select>
                        </label>
                      )}

                      {slide.actionType === 'document' && (
                        <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 12 }}>
                          <span>Document cible</span>
                          <select
                            aria-label={`Document cible slide ${idx + 1}`}
                            value={slide.actionValue ?? ''}
                            onChange={(e) => updateSlide(slide.id, { actionValue: e.target.value })}
                            style={INPUT_STYLE}
                          >
                            <option value="">— Choisir —</option>
                            {options.documents.map((doc) => (
                              <option key={doc.id} value={doc.id}>
                                {doc.title}
                              </option>
                            ))}
                          </select>
                        </label>
                      )}
                    </div>
                  </div>
                );
              })}

              {homeLayout.heroSlides.length < 6 && (
                <div>
                  <HigButton variant="secondary" onClick={addSlide}>
                    <Plus size={14} />
                    <span>Ajouter un slide ({homeLayout.heroSlides.length}/6)</span>
                  </HigButton>
                </div>
              )}
            </div>
          </GroupedList>

          {/* 6. Rangée des 3 pilules */}
          <GroupedList title="6. Accueil — Rangée de 3 pilules (Filtres rapides)">
            <div style={{ padding: 16, display: 'flex', flexDirection: 'column', gap: 12 }}>
              <label style={{ display: 'flex', alignItems: 'center', gap: 10, fontSize: 14 }}>
                <input
                  type="checkbox"
                  checked={homeLayout.showQuickPills}
                  onChange={(e) =>
                    setHomeLayout((prev) => ({ ...prev, showQuickPills: e.target.checked }))
                  }
                />
                <span style={{ fontWeight: 600 }}>Afficher la rangée de 3 pilules</span>
              </label>

              <label style={{ display: 'flex', alignItems: 'center', gap: 10, fontSize: 13 }}>
                <input
                  type="checkbox"
                  checked={homeLayout.showCategoryBar}
                  onChange={(e) =>
                    setHomeLayout((prev) => ({ ...prev, showCategoryBar: e.target.checked }))
                  }
                />
                <span>Afficher la barre complète des catégories en dessous</span>
              </label>

              {homeLayout.quickPills.map((pill, idx) => (
                <div
                  key={pill.id}
                  style={{
                    display: 'grid',
                    gridTemplateColumns: '1fr 1fr 1fr',
                    gap: 8,
                    padding: 10,
                    borderRadius: 'var(--radius-sm)',
                    border: '1px solid var(--color-separator)',
                    background: 'var(--color-bg-secondary)',
                  }}
                >
                  <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 12 }}>
                    <span>Pilule {idx + 1}</span>
                    <input
                      type="text"
                      aria-label={`Libellé pilule ${idx + 1}`}
                      value={pill.label}
                      maxLength={24}
                      onChange={(e) => updatePill(idx, { label: e.target.value })}
                      style={INPUT_STYLE}
                    />
                  </label>
                  <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 12 }}>
                    <span>Filtre</span>
                    <select
                      aria-label={`Type pilule ${idx + 1}`}
                      value={pill.filterType}
                      onChange={(e) => {
                        const nextType = e.target.value as QuickPillFilterType;
                        const defaultVal =
                          nextType === 'doc_type'
                            ? 'physical'
                            : nextType === 'sort'
                              ? 'recent'
                              : nextType === 'category'
                                ? (options.categories[0]?.slug ?? '')
                                : null;
                        updatePill(idx, { filterType: nextType, filterValue: defaultVal });
                      }}
                      style={INPUT_STYLE}
                    >
                      <option value="all">Tous</option>
                      <option value="doc_type">Format</option>
                      <option value="category">Catégorie</option>
                      <option value="sort">Tri</option>
                      <option value="favorites">Favoris</option>
                    </select>
                  </label>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 12 }}>
                    <span>Valeur</span>
                    {pill.filterType === 'doc_type' && (
                      <select
                        aria-label={`Valeur pilule ${idx + 1}`}
                        value={pill.filterValue ?? 'physical'}
                        onChange={(e) => updatePill(idx, { filterValue: e.target.value })}
                        style={INPUT_STYLE}
                      >
                        <option value="physical">Physique</option>
                        <option value="digital">Numérique</option>
                      </select>
                    )}
                    {pill.filterType === 'sort' && (
                      <select
                        aria-label={`Valeur pilule ${idx + 1}`}
                        value={pill.filterValue ?? 'recent'}
                        onChange={(e) => updatePill(idx, { filterValue: e.target.value })}
                        style={INPUT_STYLE}
                      >
                        <option value="recent">Nouveautés</option>
                        <option value="rating_desc">Mieux notés</option>
                        <option value="price_asc">Prix croissant</option>
                        <option value="price_desc">Prix décroissant</option>
                      </select>
                    )}
                    {pill.filterType === 'category' && (
                      <select
                        aria-label={`Valeur pilule ${idx + 1}`}
                        value={pill.filterValue ?? ''}
                        onChange={(e) => updatePill(idx, { filterValue: e.target.value })}
                        style={INPUT_STYLE}
                      >
                        <option value="">— Choisir —</option>
                        {options.categories.map((cat) => (
                          <option key={cat.slug} value={cat.slug}>
                            {cat.name}
                          </option>
                        ))}
                      </select>
                    )}
                    {(pill.filterType === 'all' || pill.filterType === 'favorites') && (
                      <span
                        style={{
                          padding: '8px 6px',
                          color: 'var(--color-text-secondary)',
                          fontSize: 12,
                        }}
                      >
                        Automatique
                      </span>
                    )}
                  </div>
                </div>
              ))}
            </div>
          </GroupedList>

          {/* 7. Grille Catalogue */}
          <GroupedList title="7. Accueil — Grille Catalogue (2 colonnes / Liste)">
            <div style={{ padding: 16, display: 'flex', flexDirection: 'column', gap: 12 }}>
              <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 13 }}>
                <span style={{ fontWeight: 600 }}>Mise en page du catalogue</span>
                <select
                  aria-label="Mise en page du catalogue"
                  value={homeLayout.catalogLayout}
                  onChange={(e) =>
                    setHomeLayout((prev) => ({
                      ...prev,
                      catalogLayout: e.target.value as CatalogLayoutMode,
                    }))
                  }
                  style={INPUT_STYLE}
                >
                  <option value="grid">Grille 2 colonnes (Recommandé)</option>
                  <option value="list">Liste verticale 1 colonne</option>
                </select>
              </label>

              <div style={{ display: 'flex', flexDirection: 'column', gap: 8, fontSize: 13 }}>
                <label style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                  <input
                    type="checkbox"
                    checked={homeLayout.showCardAuthor}
                    onChange={(e) =>
                      setHomeLayout((prev) => ({ ...prev, showCardAuthor: e.target.checked }))
                    }
                  />
                  <span>Afficher l’auteur / vendeur sur chaque carte</span>
                </label>
                <label style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                  <input
                    type="checkbox"
                    checked={homeLayout.showCardRating}
                    onChange={(e) =>
                      setHomeLayout((prev) => ({ ...prev, showCardRating: e.target.checked }))
                    }
                  />
                  <span>Afficher la note étoiles sur chaque carte</span>
                </label>
                <label style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                  <input
                    type="checkbox"
                    checked={homeLayout.showCardDocType}
                    onChange={(e) =>
                      setHomeLayout((prev) => ({ ...prev, showCardDocType: e.target.checked }))
                    }
                  />
                  <span>Afficher le badge format (Physique / Numérique)</span>
                </label>
              </div>
            </div>
          </GroupedList>

          <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
            <HigButton variant="primary" disabled={saving} onClick={() => void handleSave()}>
              {saving ? 'Enregistrement…' : 'Enregistrer l’apparence'}
            </HigButton>
            <HigButton variant="secondary" disabled={saving} onClick={() => void handleReset()}>
              <RotateCcw size={14} />
              <span>Réinitialiser par défaut</span>
            </HigButton>
          </div>
        </div>

        {/* Colonne Aperçu en direct */}
        <div style={{ position: 'sticky', top: 16 }}>
          <GroupedList title="Aperçu en direct (Application Flutter)">
            <div style={{ padding: 20, display: 'flex', justifyContent: 'center' }}>
              <div
                aria-label="Aperçu mobile en direct"
                style={{
                  width: 300,
                  height: 580,
                  borderRadius: 34,
                  border: '6px solid #1d1d1f',
                  background: '#f2f2f7',
                  display: 'flex',
                  flexDirection: 'column',
                  overflow: 'hidden',
                  boxShadow: '0 14px 30px rgba(0,0,0,0.12)',
                }}
              >
                {/* Entête conditionnel */}
                {showHeader ? (
                  <div
                    data-testid="preview-header"
                    style={{
                      background: previewHeaderBg,
                      color: previewHeaderText,
                      padding: '12px 14px 10px',
                      display: 'flex',
                      alignItems: 'center',
                      gap: 10,
                      borderBottom: '1px solid rgba(0,0,0,0.08)',
                    }}
                  >
                    {showLogo && (
                      <div
                        data-testid="preview-logo"
                        style={{
                          width: previewLogoPx,
                          height: previewLogoPx,
                          borderRadius: 7,
                          background: resolvedLogoSrc ? 'transparent' : previewFooterActive,
                          color: '#ffffff',
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'center',
                          fontSize: 10,
                          fontWeight: 700,
                          overflow: 'hidden',
                          flexShrink: 0,
                        }}
                      >
                        {resolvedLogoSrc ? (
                          <img
                            src={resolvedLogoSrc}
                            alt="Aperçu logo"
                            style={{ width: '100%', height: '100%', objectFit: 'contain' }}
                          />
                        ) : (
                          (appTitle || 'N').slice(0, 2).toUpperCase()
                        )}
                      </div>
                    )}
                    {showAppTitle && (
                      <span data-testid="preview-app-title" style={{ fontWeight: 700, fontSize: 15 }}>
                        {appTitle.trim() || 'NRISA'}
                      </span>
                    )}
                    <div
                      style={{
                        marginLeft: 'auto',
                        display: 'flex',
                        alignItems: 'center',
                        gap: 8,
                        color: headerTextColor || previewFooterActive,
                      }}
                    >
                      <ShoppingCart size={previewHeaderIconPx} />
                      <SlidersHorizontal size={previewHeaderIconPx} />
                    </div>
                  </div>
                ) : (
                  <div
                    data-testid="preview-header-hidden"
                    style={{
                      padding: '8px 14px 2px',
                      display: 'flex',
                      alignItems: 'center',
                      gap: 8,
                      fontSize: 11,
                      color: '#6e6e73',
                    }}
                  >
                    {showLogo && (
                      <div
                        data-testid="preview-logo"
                        style={{
                          width: previewLogoPx,
                          height: previewLogoPx,
                          borderRadius: 6,
                          background: resolvedLogoSrc ? 'transparent' : previewFooterActive,
                          color: '#ffffff',
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'center',
                          fontSize: 9,
                          fontWeight: 700,
                          overflow: 'hidden',
                        }}
                      >
                        {resolvedLogoSrc ? (
                          <img
                            src={resolvedLogoSrc}
                            alt="Aperçu logo"
                            style={{ width: '100%', height: '100%', objectFit: 'contain' }}
                          />
                        ) : (
                          (appTitle || 'N').slice(0, 2).toUpperCase()
                        )}
                      </div>
                    )}
                    <span>Entête masqué</span>
                    <div
                      style={{
                        marginLeft: 'auto',
                        display: 'flex',
                        alignItems: 'center',
                        gap: 8,
                        color: previewFooterActive,
                      }}
                    >
                      <ShoppingCart size={previewHeaderIconPx} />
                      <SlidersHorizontal size={previewHeaderIconPx} />
                    </div>
                  </div>
                )}

                {/* Corps simulé 4 sections */}
                <div
                  style={{
                    flex: 1,
                    padding: '10px 12px',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 10,
                    overflowY: 'auto',
                  }}
                >
                  {/* 1. Salutation */}
                  {homeLayout.showGreeting && (
                    <div
                      data-testid="preview-greeting"
                      style={{ fontSize: 13, fontWeight: 600, color: '#1d1d1f' }}
                    >
                      {previewGreeting}
                    </div>
                  )}

                  {/* 2. Carrousel Hero */}
                  {homeLayout.showHero && activePreviewSlide && (
                    <div
                      data-testid="preview-hero"
                      style={{
                        position: 'relative',
                        height: 124,
                        borderRadius: 16,
                        background: `linear-gradient(135deg, ${previewFooterActive}1F 0%, ${previewFooterActive} 100%)`,
                        padding: 10,
                        display: 'flex',
                        flexDirection: 'column',
                        justifyContent: 'space-between',
                        overflow: 'hidden',
                        color: '#ffffff',
                      }}
                    >
                      {activePreviewSlide.visualMode === 'image' &&
                        activePreviewSlide.imageUrl && (
                          <img
                            src={brandingClient.resolveLogoUrl(activePreviewSlide.imageUrl) ?? ''}
                            alt="Hero"
                            style={{
                              position: 'absolute',
                              inset: 0,
                              width: '100%',
                              height: '100%',
                              objectFit: 'cover',
                              opacity: 0.45,
                            }}
                          />
                        )}
                      <div
                        style={{
                          position: 'relative',
                          display: 'flex',
                          justifyContent: 'space-between',
                          alignItems: 'center',
                          gap: 6,
                        }}
                      >
                        {activePreviewSlide.badgeLeft ? (
                          <span
                            style={{
                              fontSize: 9,
                              fontWeight: 600,
                              padding: '3px 8px',
                              borderRadius: 999,
                              background: previewFooterActive,
                              color: '#ffffff',
                            }}
                          >
                            {activePreviewSlide.badgeLeft}
                          </span>
                        ) : (
                          <span />
                        )}
                        {activePreviewSlide.badgeRight && (
                          <span
                            style={{
                              fontSize: 8,
                              fontWeight: 700,
                              padding: '3px 7px',
                              borderRadius: 999,
                              background: 'rgba(255,255,255,0.28)',
                              color: '#ffffff',
                            }}
                          >
                            {activePreviewSlide.badgeRight}
                          </span>
                        )}
                      </div>

                      <div
                        style={{
                          position: 'relative',
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'space-between',
                          gap: 6,
                        }}
                      >
                        <div style={{ flex: 1, minWidth: 0 }}>
                          {activePreviewSlide.title && (
                            <div
                              style={{
                                fontSize: 11,
                                fontWeight: 700,
                                whiteSpace: 'nowrap',
                                overflow: 'hidden',
                                textOverflow: 'ellipsis',
                              }}
                            >
                              {activePreviewSlide.title}
                            </div>
                          )}
                          {activePreviewSlide.subtitle && (
                            <div
                              style={{
                                fontSize: 9,
                                opacity: 0.9,
                                whiteSpace: 'nowrap',
                                overflow: 'hidden',
                                textOverflow: 'ellipsis',
                              }}
                            >
                              {activePreviewSlide.subtitle}
                            </div>
                          )}
                        </div>
                        {activePreviewSlide.visualMode === 'documents' && (
                          <div style={{ display: 'flex', alignItems: 'flex-end', gap: 2 }}>
                            <div
                              style={{
                                width: 22,
                                height: 32,
                                borderRadius: 4,
                                background: '#ffffff',
                                opacity: 0.85,
                                transform: 'rotate(-8deg)',
                              }}
                            />
                            <div
                              style={{
                                width: 26,
                                height: 38,
                                borderRadius: 4,
                                background: '#ffffff',
                                boxShadow: '0 4px 10px rgba(0,0,0,0.25)',
                              }}
                            />
                            <div
                              style={{
                                width: 22,
                                height: 32,
                                borderRadius: 4,
                                background: '#ffffff',
                                opacity: 0.85,
                                transform: 'rotate(8deg)',
                              }}
                            />
                          </div>
                        )}
                      </div>

                      {activeSlides.length > 1 && (
                        <div
                          style={{
                            position: 'relative',
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'center',
                            gap: 6,
                          }}
                        >
                          <button
                            type="button"
                            aria-label="Slide précédent"
                            onClick={() =>
                              setPreviewSlideIdx(
                                (safePreviewSlideIdx - 1 + activeSlides.length) %
                                  activeSlides.length,
                              )
                            }
                            style={{
                              background: 'transparent',
                              border: 'none',
                              color: '#ffffff',
                              padding: 0,
                              cursor: 'pointer',
                              display: 'flex',
                            }}
                          >
                            <ChevronLeft size={12} />
                          </button>
                          {activeSlides.map((s, i) => (
                            <span
                              key={s.id}
                              style={{
                                width: i === safePreviewSlideIdx ? 12 : 5,
                                height: 5,
                                borderRadius: 999,
                                background:
                                  i === safePreviewSlideIdx
                                    ? '#ffffff'
                                    : 'rgba(255,255,255,0.45)',
                              }}
                            />
                          ))}
                          <button
                            type="button"
                            aria-label="Slide suivant"
                            onClick={() =>
                              setPreviewSlideIdx((safePreviewSlideIdx + 1) % activeSlides.length)
                            }
                            style={{
                              background: 'transparent',
                              border: 'none',
                              color: '#ffffff',
                              padding: 0,
                              cursor: 'pointer',
                              display: 'flex',
                            }}
                          >
                            <ChevronRight size={12} />
                          </button>
                        </div>
                      )}
                    </div>
                  )}

                  {/* 3. Rangée 3 pilules */}
                  {homeLayout.showQuickPills && (
                    <div
                      data-testid="preview-quick-pills"
                      style={{
                        display: 'grid',
                        gridTemplateColumns: 'repeat(3, 1fr)',
                        gap: 6,
                      }}
                    >
                      {homeLayout.quickPills.map((pill, i) => (
                        <div
                          key={pill.id}
                          style={{
                            height: 24,
                            borderRadius: 999,
                            background: i === 0 ? previewFooterActive : '#ffffff',
                            color: i === 0 ? '#ffffff' : '#1d1d1f',
                            fontSize: 9,
                            fontWeight: 600,
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'center',
                            padding: '0 6px',
                            whiteSpace: 'nowrap',
                            overflow: 'hidden',
                            textOverflow: 'ellipsis',
                            border: '1px solid rgba(0,0,0,0.06)',
                          }}
                        >
                          {pill.label}
                        </div>
                      ))}
                    </div>
                  )}

                  {/* 4. Catalogue 2 colonnes ou Liste */}
                  <div
                    data-testid="preview-catalog-grid"
                    style={{
                      display: 'grid',
                      gridTemplateColumns:
                        homeLayout.catalogLayout === 'grid' ? 'repeat(2, 1fr)' : '1fr',
                      gap: 8,
                    }}
                  >
                    {[
                      { title: 'Code OHADA', author: 'Éd. Faso', price: '5 000 XOF' },
                      { title: 'Guide Flutter', author: 'Tech BF', price: '3 500 XOF' },
                    ].map((item) => (
                      <div
                        key={item.title}
                        style={{
                          background: '#ffffff',
                          borderRadius: 12,
                          overflow: 'hidden',
                          border: '1px solid rgba(0,0,0,0.06)',
                          display: 'flex',
                          flexDirection: homeLayout.catalogLayout === 'grid' ? 'column' : 'row',
                        }}
                      >
                        <div
                          style={{
                            height: homeLayout.catalogLayout === 'grid' ? 76 : 56,
                            width: homeLayout.catalogLayout === 'grid' ? '100%' : 52,
                            background: '#e5e5ea',
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'center',
                            flexShrink: 0,
                          }}
                        >
                          <div
                            style={{
                              width: 34,
                              height: 48,
                              borderRadius: 4,
                              background: '#ffffff',
                              boxShadow: '0 4px 10px rgba(0,0,0,0.16)',
                              display: 'flex',
                              alignItems: 'center',
                              justifyContent: 'center',
                              color: previewFooterActive,
                            }}
                          >
                            <BookOpen size={14} />
                          </div>
                        </div>
                        <div
                          style={{
                            padding: '7px 8px',
                            flex: 1,
                            minWidth: 0,
                            background: '#006D75',
                            color: '#ffffff',
                          }}
                        >
                          <div
                            style={{
                              fontSize: 10,
                              fontWeight: 700,
                              color: '#ffffff',
                              whiteSpace: 'nowrap',
                              overflow: 'hidden',
                              textOverflow: 'ellipsis',
                            }}
                          >
                            {item.title}
                          </div>
                          {homeLayout.showCardAuthor && (
                            <div style={{ fontSize: 9, color: '#E2F5F7', marginTop: 1 }}>
                              {item.author}
                            </div>
                          )}
                          <div
                            style={{
                              fontSize: 10,
                              fontWeight: 700,
                              color: '#ffffff',
                              marginTop: 3,
                            }}
                          >
                            {item.price}
                          </div>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>

                {/* Barre de pied de page */}
                <div
                  data-testid="preview-footer"
                  style={{
                    background: previewFooterBg,
                    borderTop: '1px solid rgba(0,0,0,0.08)',
                    padding: '8px 6px 10px',
                    display: 'grid',
                    gridTemplateColumns: 'repeat(4, 1fr)',
                    textAlign: 'center',
                    fontSize: 10,
                  }}
                >
                  <div
                    style={{
                      color: previewFooterActive,
                      display: 'flex',
                      flexDirection: 'column',
                      alignItems: 'center',
                      gap: 3,
                      fontWeight: 600,
                    }}
                  >
                    <BookOpen size={previewFooterIconPx} />
                    <span>Catalogue</span>
                  </div>
                  <div
                    style={{
                      color: previewFooterInactive,
                      display: 'flex',
                      flexDirection: 'column',
                      alignItems: 'center',
                      gap: 3,
                    }}
                  >
                    <Search size={previewFooterIconPx} />
                    <span>Recherche</span>
                  </div>
                  <div
                    style={{
                      color: previewFooterInactive,
                      display: 'flex',
                      flexDirection: 'column',
                      alignItems: 'center',
                      gap: 3,
                    }}
                  >
                    <CreditCard size={previewFooterIconPx} />
                    <span>Portefeuille</span>
                  </div>
                  <div
                    style={{
                      color: previewFooterInactive,
                      display: 'flex',
                      flexDirection: 'column',
                      alignItems: 'center',
                      gap: 3,
                    }}
                  >
                    <User size={previewFooterIconPx} />
                    <span>Profil</span>
                  </div>
                </div>
              </div>
            </div>
          </GroupedList>
        </div>
      </div>
    </div>
  );
}
