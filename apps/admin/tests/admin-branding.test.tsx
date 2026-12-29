import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BrandingPanel } from '../src/components/BrandingPanel';
import type { AdminBrandingClient, AdminBrandingConfigView } from '../src/api/adminBranding';

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

function setInputValue(el: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
  setter?.call(el, value);
  el.dispatchEvent(new Event('input', { bubbles: true }));
  el.dispatchEvent(new Event('change', { bubbles: true }));
}

const DEFAULT_VIEW: AdminBrandingConfigView = {
  configured: false,
  appTitle: 'NRISA',
  showLogo: true,
  hasLogo: false,
  logoUrl: null,
  logoVersion: 0,
  logoMimeType: null,
  showHeader: true,
  headerBgColor: null,
  headerTextColor: null,
  footerBgColor: null,
  footerActiveIconColor: null,
  footerInactiveIconColor: null,
  updatedBy: null,
  updatedAt: null,
};

describe('Panneau Admin Apparence (Logo, Entête & Pied de page) — Bloc C', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => {
      root.unmount();
    });
    container.remove();
  });

  it('met à jour l’aperçu en direct (entête masqué + couleurs) et sauvegarde via API', async () => {
    const client: AdminBrandingClient = {
      getBranding: vi.fn().mockResolvedValue(DEFAULT_VIEW),
      updateBranding: vi.fn().mockResolvedValue({
        ...DEFAULT_VIEW,
        configured: true,
        showHeader: false,
        headerBgColor: '#004488',
        footerBgColor: '#111827',
        footerActiveIconColor: '#22C55E',
      }),
      uploadLogo: vi.fn(),
      deleteLogo: vi.fn(),
      resetBranding: vi.fn().mockResolvedValue(DEFAULT_VIEW),
      resolveLogoUrl: (u) => u,
    };

    await act(async () => {
      root.render(
        <BrandingPanel
          brandingClient={client}
          accessToken="admin-token"
          internalRole="super_admin"
          onSessionExpired={vi.fn()}
          onRequireReauth={vi.fn()}
        />,
      );
    });

    expect(container.querySelector('[data-testid="preview-header"]')).not.toBeNull();

    // Décocher "Afficher l’entête" -> aperçu bascule sur "Entête masqué"
    const checkboxes = Array.from(container.querySelectorAll<HTMLInputElement>('input[type="checkbox"]'));
    const showHeaderCheckbox = checkboxes[1]!;
    await act(async () => {
      showHeaderCheckbox.click();
    });
    expect(container.querySelector('[data-testid="preview-header-hidden"]')).not.toBeNull();

    // Modifier couleurs entête et pied de page
    const headerBgInput = container.querySelector<HTMLInputElement>(
      'input[aria-label="Couleur de fond de l’entête"]',
    )!;
    const footerBgInput = container.querySelector<HTMLInputElement>(
      'input[aria-label="Couleur de fond du pied de page"]',
    )!;
    const footerActiveInput = container.querySelector<HTMLInputElement>(
      'input[aria-label="Couleur de l’icône active"]',
    )!;

    await act(async () => {
      setInputValue(headerBgInput, '#004488');
      setInputValue(footerBgInput, '#111827');
      setInputValue(footerActiveInput, '#22C55E');
    });

    const saveBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Enregistrer l’apparence'),
    )!;
    await act(async () => {
      saveBtn.click();
    });

    expect(client.updateBranding).toHaveBeenCalledWith(
      'admin-token',
      expect.objectContaining({
        showHeader: false,
        headerBgColor: '#004488',
        footerBgColor: '#111827',
        footerActiveIconColor: '#22C55E',
      }),
    );
    expect(container.textContent).toContain('Apparence enregistrée');
  });

  it('bloque l’accès aux modérateurs (RBAC)', async () => {
    const client: AdminBrandingClient = {
      getBranding: vi.fn(),
      updateBranding: vi.fn(),
      uploadLogo: vi.fn(),
      deleteLogo: vi.fn(),
      resetBranding: vi.fn(),
      resolveLogoUrl: (u) => u,
    };

    await act(async () => {
      root.render(
        <BrandingPanel
          brandingClient={client}
          accessToken="mod-token"
          internalRole="moderator"
          onSessionExpired={vi.fn()}
          onRequireReauth={vi.fn()}
        />,
      );
    });

    expect(container.textContent).toContain('Accès réservé au Super-admin');
    expect(client.getBranding).not.toHaveBeenCalled();
  });

  it('permet de personnaliser la vitrine d’accueil (salutation, slides Hero, 3 pilules, grille 2 colonnes)', async () => {
    const client: AdminBrandingClient = {
      getBranding: vi.fn().mockResolvedValue(DEFAULT_VIEW),
      getHomeOptions: vi.fn().mockResolvedValue({
        categories: [{ id: 'cat_1', slug: 'droit', name: 'Droit' }],
        documents: [
          {
            id: 'doc_1',
            title: 'Manuel OHADA',
            docType: 'physical',
            hasCover: true,
            coverUrl: '/v1/catalog/documents/doc_1/cover',
            priceAmount: 5000,
            currency: 'XOF',
          },
        ],
      }),
      updateBranding: vi.fn().mockResolvedValue({ ...DEFAULT_VIEW, configured: true }),
      uploadLogo: vi.fn(),
      deleteLogo: vi.fn(),
      uploadHeroSlideImage: vi.fn(),
      deleteHeroSlideImage: vi.fn(),
      resetBranding: vi.fn().mockResolvedValue(DEFAULT_VIEW),
      resolveLogoUrl: (u) => u,
    };

    await act(async () => {
      root.render(
        <BrandingPanel
          brandingClient={client}
          accessToken="admin-token"
          internalRole="super_admin"
          onSessionExpired={vi.fn()}
          onRequireReauth={vi.fn()}
        />,
      );
    });

    expect(container.querySelector('[data-testid="preview-greeting"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="preview-hero"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="preview-quick-pills"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="preview-catalog-grid"]')).not.toBeNull();

    // Modifier le badge droite du slide 1 et le libellé de la pilule 1
    const badgeRightInput = container.querySelector<HTMLInputElement>(
      'input[aria-label="Badge droite slide 1"]',
    )!;
    const pill1Input = container.querySelector<HTMLInputElement>(
      'input[aria-label="Libellé pilule 1"]',
    )!;

    await act(async () => {
      setInputValue(badgeRightInput, 'RÉDUCTION 30%');
      setInputValue(pill1Input, 'Nouveautés');
    });

    expect(container.querySelector('[data-testid="preview-hero"]')?.textContent).toContain(
      'RÉDUCTION 30%',
    );
    expect(container.querySelector('[data-testid="preview-quick-pills"]')?.textContent).toContain(
      'Nouveautés',
    );

    const saveBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Enregistrer l’apparence'),
    )!;
    await act(async () => {
      saveBtn.click();
    });

    expect(client.updateBranding).toHaveBeenCalledWith(
      'admin-token',
      expect.objectContaining({
        homeLayout: expect.objectContaining({
          catalogLayout: 'grid',
          heroSlides: expect.arrayContaining([
            expect.objectContaining({ badgeRight: 'RÉDUCTION 30%' }),
          ]),
          quickPills: expect.arrayContaining([
            expect.objectContaining({ label: 'Nouveautés' }),
          ]),
        }),
      }),
    );
  });

  it('permet de masquer le nom de l’application et d’ajuster la taille du logo et des icônes', async () => {
    const client: AdminBrandingClient = {
      getBranding: vi.fn().mockResolvedValue(DEFAULT_VIEW),
      updateBranding: vi.fn().mockResolvedValue({
        ...DEFAULT_VIEW,
        configured: true,
        showAppTitle: false,
        logoSize: 42,
        headerIconSize: 28,
        footerIconSize: 34,
      }),
      uploadLogo: vi.fn(),
      deleteLogo: vi.fn(),
      resetBranding: vi.fn().mockResolvedValue(DEFAULT_VIEW),
      resolveLogoUrl: (u) => u,
    };

    await act(async () => {
      root.render(
        <BrandingPanel
          brandingClient={client}
          accessToken="admin-token"
          internalRole="super_admin"
          onSessionExpired={vi.fn()}
          onRequireReauth={vi.fn()}
        />,
      );
    });

    expect(container.querySelector('[data-testid="preview-app-title"]')).not.toBeNull();

    const showAppTitleCheckbox = container.querySelector<HTMLInputElement>(
      'input[aria-label="Afficher le nom de l’application dans l’entête"]',
    )!;
    const logoSizeInput = container.querySelector<HTMLInputElement>(
      'input[aria-label="Taille du logo"]',
    )!;
    const headerIconInput = container.querySelector<HTMLInputElement>(
      'input[aria-label="Taille des icônes d\'entête"]',
    )!;
    const footerIconInput = container.querySelector<HTMLInputElement>(
      'input[aria-label="Taille des icônes du pied de page"]',
    )!;

    await act(async () => {
      showAppTitleCheckbox.click();
      setInputValue(logoSizeInput, '42');
      setInputValue(headerIconInput, '28');
      setInputValue(footerIconInput, '34');
    });

    expect(container.querySelector('[data-testid="preview-app-title"]')).toBeNull();

    const saveBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Enregistrer l’apparence'),
    )!;
    await act(async () => {
      saveBtn.click();
    });

    expect(client.updateBranding).toHaveBeenCalledWith(
      'admin-token',
      expect.objectContaining({
        showAppTitle: false,
        logoSize: 42,
        headerIconSize: 28,
        footerIconSize: 34,
      }),
    );
  });
});
