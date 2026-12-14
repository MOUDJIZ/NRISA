import { useCallback, useEffect, useState, type ChangeEvent } from 'react';
import {
  BookOpen,
  CheckCircle2,
  CreditCard,
  Image as ImageIcon,
  RotateCcw,
  Search,
  Trash2,
  Upload,
  User,
} from 'lucide-react';
import type { AdminInternalRole } from '../api/adminAuth';
import {
  AdminApiError,
  type AdminBrandingClient,
  type AdminBrandingConfigView,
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
  const [error, setError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);

  const [branding, setBranding] = useState<AdminBrandingConfigView | null>(null);
  const [appTitle, setAppTitle] = useState('NRISA');
  const [showLogo, setShowLogo] = useState(true);
  const [showHeader, setShowHeader] = useState(true);
  const [headerBgColor, setHeaderBgColor] = useState('');
  const [headerTextColor, setHeaderTextColor] = useState('');
  const [footerBgColor, setFooterBgColor] = useState('');
  const [footerActiveIconColor, setFooterActiveIconColor] = useState('');
  const [footerInactiveIconColor, setFooterInactiveIconColor] = useState('');

  const hydrate = useCallback((data: AdminBrandingConfigView) => {
    setBranding(data);
    setAppTitle(data.appTitle);
    setShowLogo(data.showLogo);
    setShowHeader(data.showHeader);
    setHeaderBgColor(data.headerBgColor ?? '');
    setHeaderTextColor(data.headerTextColor ?? '');
    setFooterBgColor(data.footerBgColor ?? '');
    setFooterActiveIconColor(data.footerActiveIconColor ?? '');
    setFooterInactiveIconColor(data.footerInactiveIconColor ?? '');
  }, []);

  const loadBranding = useCallback(async () => {
    if (!canManage) {
      setLoading(false);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const data = await brandingClient.getBranding(accessToken);
      hydrate(data);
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
        showLogo,
        showHeader,
        headerBgColor: headerBgColor.trim() || null,
        headerTextColor: headerTextColor.trim() || null,
        footerBgColor: footerBgColor.trim() || null,
        footerActiveIconColor: footerActiveIconColor.trim() || null,
        footerInactiveIconColor: footerInactiveIconColor.trim() || null,
      });
      hydrate(updated);
      setFeedback(
        "Apparence enregistrée ! L'application Flutter synchronisera automatiquement le logo, l'entête et le pied de page.",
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

  const handleReset = async () => {
    setSaving(true);
    setError(null);
    setFeedback(null);
    try {
      const updated = await brandingClient.resetBranding(accessToken);
      hydrate(updated);
      setFeedback('Apparence réinitialisée aux couleurs Apple HIG par défaut.');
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

  if (!canManage) {
    return (
      <StateView
        title="Accès réservé au Super-admin"
        description="La personnalisation visuelle (logo, entête, barre de pied de page et couleurs) est réservée au Super-admin."
      />
    );
  }

  if (loading) {
    return (
      <StateView
        title="Chargement de l’apparence…"
        description="Récupération du logo et des couleurs actives."
      />
    );
  }

  const resolvedLogoSrc = brandingClient.resolveLogoUrl(branding?.logoUrl ?? null);
  const previewHeaderBg = headerBgColor || '#F9F9FB';
  const previewHeaderText = headerTextColor || '#1D1D1F';
  const previewFooterBg = footerBgColor || '#F9F9FB';
  const previewFooterActive = footerActiveIconColor || '#0066CC';
  const previewFooterInactive = footerInactiveIconColor || '#59595E';

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-5)' }}>
      <div>
        <h2 style={{ margin: 0, fontSize: 'var(--font-title-2)' }}>
          Apparence de l’application (Logo, Entête & Pied de page)
        </h2>
        <p style={{ margin: '4px 0 0', color: 'var(--color-text-secondary)', fontSize: 14 }}>
          Personnalisez le logo en haut à gauche, l’affichage et la couleur de l’entête ainsi que
          la couleur de la barre de pied de page et de ses icônes dans l’application Flutter.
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
          gridTemplateColumns: 'repeat(auto-fit, minmax(320px, 1fr))',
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

              <label style={{ display: 'flex', flexDirection: 'column', gap: 6, fontSize: 14 }}>
                <span style={{ fontWeight: 600 }}>Nom affiché dans l’entête</span>
                <input
                  type="text"
                  aria-label="Nom affiché dans l'entête"
                  value={appTitle}
                  onChange={(e) => setAppTitle(e.target.value)}
                  maxLength={40}
                  placeholder="NRISA"
                  style={{
                    padding: '9px 12px',
                    borderRadius: 'var(--radius-sm)',
                    border: '1px solid var(--color-separator)',
                    background: 'var(--color-surface)',
                    color: 'var(--color-text-primary)',
                  }}
                />
              </label>

              <ColorControl
                label="Couleur de fond de l’entête"
                value={headerBgColor}
                fallbackPreview="#0066CC"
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
              <ColorControl
                label="Couleur de fond du pied de page"
                value={footerBgColor}
                fallbackPreview="#1C1C1E"
                onChange={setFooterBgColor}
              />

              <ColorControl
                label="Couleur de l’icône active"
                value={footerActiveIconColor}
                fallbackPreview="#0066CC"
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
        <GroupedList title="Aperçu en direct (Application Flutter)">
          <div style={{ padding: 20, display: 'flex', justifyContent: 'center' }}>
            <div
              aria-label="Aperçu mobile en direct"
              style={{
                width: 280,
                height: 500,
                borderRadius: 32,
                border: '6px solid #1d1d1f',
                background: '#f5f5f7',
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
                    padding: '14px 14px 12px',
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
                        width: 28,
                        height: 28,
                        borderRadius: 7,
                        background: resolvedLogoSrc ? 'transparent' : previewFooterActive,
                        color: '#ffffff',
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        fontSize: 11,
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
                  <span style={{ fontWeight: 700, fontSize: 16 }}>
                    {appTitle.trim() || 'NRISA'}
                  </span>
                </div>
              ) : (
                <div
                  data-testid="preview-header-hidden"
                  style={{
                    padding: '10px 14px 4px',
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
                        width: 24,
                        height: 24,
                        borderRadius: 6,
                        background: resolvedLogoSrc ? 'transparent' : previewFooterActive,
                        color: '#ffffff',
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        fontSize: 10,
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
                </div>
              )}

              {/* Corps simulé */}
              <div style={{ flex: 1, padding: 14, display: 'flex', flexDirection: 'column', gap: 10 }}>
                <div
                  style={{
                    background: '#ffffff',
                    borderRadius: 12,
                    padding: 12,
                    boxShadow: '0 1px 4px rgba(0,0,0,0.06)',
                  }}
                >
                  <div style={{ fontWeight: 600, fontSize: 13, color: '#1d1d1f' }}>
                    Catalogue des documents
                  </div>
                  <div style={{ fontSize: 11, color: '#6e6e73', marginTop: 4 }}>
                    Documents physiques & numériques vérifiés
                  </div>
                </div>
                <div
                  style={{
                    background: '#ffffff',
                    borderRadius: 12,
                    padding: 12,
                    height: 90,
                    boxShadow: '0 1px 4px rgba(0,0,0,0.06)',
                  }}
                >
                  <div style={{ width: '60%', height: 10, borderRadius: 5, background: '#e5e5ea' }} />
                  <div
                    style={{
                      width: '85%',
                      height: 8,
                      borderRadius: 4,
                      background: '#f2f2f7',
                      marginTop: 10,
                    }}
                  />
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
                <div style={{ color: previewFooterActive, display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 3, fontWeight: 600 }}>
                  <BookOpen size={16} />
                  <span>Catalogue</span>
                </div>
                <div style={{ color: previewFooterInactive, display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 3 }}>
                  <Search size={16} />
                  <span>Recherche</span>
                </div>
                <div style={{ color: previewFooterInactive, display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 3 }}>
                  <CreditCard size={16} />
                  <span>Portefeuille</span>
                </div>
                <div style={{ color: previewFooterInactive, display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 3 }}>
                  <User size={16} />
                  <span>Profil</span>
                </div>
              </div>
            </div>
          </div>
        </GroupedList>
      </div>
    </div>
  );
}
