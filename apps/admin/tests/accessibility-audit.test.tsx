import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import App from '../src/App';
import type { AdminAuthClient, AdminAuthSession } from '../src/api/adminAuth';
import { AdminReauthModal } from '../src/components/AdminReauthModal';

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

function parseHexToRgb(hex: string): [number, number, number] {
  const clean = hex.trim().replace(/^#/, '');
  const full =
    clean.length === 3
      ? clean
          .split('')
          .map((ch) => ch + ch)
          .join('')
      : clean;
  return [
    Number.parseInt(full.slice(0, 2), 16),
    Number.parseInt(full.slice(2, 4), 16),
    Number.parseInt(full.slice(4, 6), 16),
  ];
}

function relativeLuminance(hex: string): number {
  const [r, g, b] = parseHexToRgb(hex).map((channel) => {
    const s = channel / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
}

function contrastRatio(fgHex: string, bgHex: string): number {
  const l1 = relativeLuminance(fgHex);
  const l2 = relativeLuminance(bgHex);
  const lighter = Math.max(l1, l2);
  const darker = Math.min(l1, l2);
  return (lighter + 0.05) / (darker + 0.05);
}

function extractCssVars(cssBlock: string): Record<string, string> {
  const out: Record<string, string> = {};
  const regex = /(--nrisa-[a-z0-9-]+)\s*:\s*([^;]+);/gi;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(cssBlock)) !== null) {
    out[match[1]!] = match[2]!.trim();
  }
  return out;
}

function makeSession(): AdminAuthSession {
  return {
    accessToken: 'admin-jwt-a11y-114',
    expiresIn: 7200,
    sessionExpiresAt: new Date(Date.now() + 7200_000).toISOString(),
    inactivityTimeoutSeconds: 900,
    lastReauthAt: new Date().toISOString(),
    reauthMaxAgeSeconds: 300,
    user: {
      id: 'adm_a11y_1',
      email: 'a11y@nrisa.bf',
      fullName: 'Admin Accessibilité',
      internalRole: 'super_admin',
      totpEnabled: true,
    },
  };
}

function makeAuthClient(session: AdminAuthSession): AdminAuthClient {
  return {
    login: vi.fn(),
    enrollMfa: vi.fn(),
    verifyMfa: vi.fn(),
    me: vi.fn().mockResolvedValue({
      user: session.user,
      session: {
        id: 'sess_a11y',
        expiresAt: session.sessionExpiresAt,
        lastActivityAt: new Date().toISOString(),
        lastReauthAt: session.lastReauthAt,
        inactivityTimeoutSeconds: 900,
        reauthMaxAgeSeconds: 300,
      },
    }),
    reauth: vi.fn().mockResolvedValue({
      ok: true,
      lastReauthAt: new Date().toISOString(),
      reauthMaxAgeSeconds: 300,
    }),
    logout: vi.fn().mockResolvedValue(undefined),
  };
}

describe("Étape 11.4 — Audit d'accessibilité Web Admin (WCAG 2.1 AA)", () => {
  let container: HTMLDivElement;
  let root: Root | null = null;

  beforeEach(() => {
    window.sessionStorage.clear();
    container = document.createElement('div');
    document.body.appendChild(container);
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(
        JSON.stringify({
          app: 'NRISA',
          defaultCountry: 'BF',
          defaultCurrency: 'XOF',
          defaultLocale: 'fr',
          apiVersion: 'v1',
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      ),
    );
  });

  afterEach(async () => {
    if (root) {
      await act(async () => {
        root?.unmount();
      });
      root = null;
    }
    container.remove();
    vi.restoreAllMocks();
  });

  it('1. Vérifie les contrastes WCAG 2.1 AA (>= 4.5:1), focus-visible, cibles 44px et prefers-reduced-motion dans tokens.css et index.html', () => {
    const html = readFileSync(resolve(process.cwd(), 'index.html'), 'utf-8');
    expect(html).toContain('<html lang="fr">');

    const css = readFileSync(resolve(process.cwd(), 'src/styles/tokens.css'), 'utf-8');
    const rootMatch = /:root\s*\{([\s\S]*?)\}/.exec(css);
    const darkMatch = /\[data-theme='dark'\]\s*\{([\s\S]*?)\}/.exec(css);
    expect(rootMatch).toBeTruthy();
    expect(darkMatch).toBeTruthy();

    const lightVars = extractCssVars(rootMatch![1]!);
    const darkVars = { ...lightVars, ...extractCssVars(darkMatch![1]!) };

    // Cible tactile minimale HIG / WCAG >= 44px
    expect(lightVars['--nrisa-touch-min']).toBe('44px');

    // Mode clair — tous les couples texte/fond >= 4.5:1 (WCAG 2.1 AA)
    expect(contrastRatio(lightVars['--nrisa-text-primary']!, lightVars['--nrisa-bg-elevated']!)).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(lightVars['--nrisa-text-primary']!, lightVars['--nrisa-bg-primary']!)).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(lightVars['--nrisa-text-secondary']!, lightVars['--nrisa-bg-elevated']!)).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(lightVars['--nrisa-text-secondary']!, lightVars['--nrisa-bg-primary']!)).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(lightVars['--nrisa-accent']!, lightVars['--nrisa-bg-elevated']!)).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(lightVars['--nrisa-accent-contrast']!, lightVars['--nrisa-accent-bg']!)).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(lightVars['--nrisa-danger']!, lightVars['--nrisa-bg-elevated']!)).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(lightVars['--nrisa-success']!, lightVars['--nrisa-bg-elevated']!)).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(lightVars['--nrisa-warning']!, lightVars['--nrisa-bg-elevated']!)).toBeGreaterThanOrEqual(4.5);

    // Mode sombre — tous les couples texte/fond >= 4.5:1 (WCAG 2.1 AA)
    expect(contrastRatio(darkVars['--nrisa-text-primary']!, darkVars['--nrisa-bg-elevated']!)).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(darkVars['--nrisa-text-primary']!, darkVars['--nrisa-bg-primary']!)).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(darkVars['--nrisa-text-secondary']!, darkVars['--nrisa-bg-elevated']!)).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(darkVars['--nrisa-accent']!, darkVars['--nrisa-bg-elevated']!)).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(darkVars['--nrisa-accent-contrast']!, darkVars['--nrisa-accent-bg']!)).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(darkVars['--nrisa-danger']!, darkVars['--nrisa-bg-elevated']!)).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(darkVars['--nrisa-success']!, darkVars['--nrisa-bg-elevated']!)).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(darkVars['--nrisa-warning']!, darkVars['--nrisa-bg-elevated']!)).toBeGreaterThanOrEqual(4.5);

    // Présence des règles clavier et réduction d'animations
    expect(css).toContain(':focus-visible');
    expect(css).toContain('.nrisa-skip-link');
    expect(css).toContain('@media (prefers-reduced-motion: reduce)');
  });

  it('2. Vérifie les landmarks ARIA, lien d’évitement, titres et libellés sur le tableau de bord connecté', async () => {
    const session = makeSession();
    window.sessionStorage.setItem('nrisa_admin_session_meta_v2', JSON.stringify(session));

    root = createRoot(container);
    await act(async () => {
      root!.render(<App authClient={makeAuthClient(session)} />);
    });
    await act(async () => {
      await Promise.resolve();
    });

    const skipLink = container.querySelector<HTMLAnchorElement>('a.nrisa-skip-link[href="#main-content"]');
    expect(skipLink).not.toBeNull();

    const aside = container.querySelector('aside[aria-label="Navigation principale"]');
    expect(aside).not.toBeNull();

    const nav = container.querySelector('nav[aria-label]');
    expect(nav).not.toBeNull();

    const main = container.querySelector('main#main-content[tabindex="-1"]');
    expect(main).not.toBeNull();

    const activeNav = container.querySelector('button.nrisa-nav-item[aria-current="page"]');
    expect(activeNav?.textContent).toContain('Tableau de bord');

    const h1 = main!.querySelector('h1');
    expect(h1?.textContent).toContain('Tableau de bord');

    // Toutes les icônes décoratives SVG de la navigation portent aria-hidden="true"
    const navSvgs = Array.from(nav!.querySelectorAll('svg'));
    expect(navSvgs.length).toBeGreaterThan(0);
    for (const svg of navSvgs) {
      expect(svg.getAttribute('aria-hidden')).toBe('true');
    }

    // Aucun bouton sans nom accessible
    const buttons = Array.from(container.querySelectorAll('button'));
    for (const btn of buttons) {
      const accessibleName = (btn.getAttribute('aria-label') || btn.textContent || '').trim();
      expect(accessibleName.length).toBeGreaterThan(0);
    }
  });

  it('3. Vérifie l’accessibilité clavier et ARIA de AdminReauthModal (role=dialog, aria-pressed, Escape)', async () => {
    const session = makeSession();
    const onCancel = vi.fn();
    const onConfirmed = vi.fn();

    root = createRoot(container);
    await act(async () => {
      root!.render(
        <AdminReauthModal
          authClient={makeAuthClient(session)}
          accessToken={session.accessToken}
          onConfirmed={onConfirmed}
          onCancel={onCancel}
        />,
      );
    });

    const dialog = container.querySelector('[role="dialog"][aria-modal="true"]');
    expect(dialog).not.toBeNull();
    expect(dialog!.getAttribute('aria-labelledby')).toBe('reauth-title');
    expect(dialog!.getAttribute('aria-describedby')).toBe('reauth-desc');

    // Chaque champ input a un label associé via htmlFor
    const inputs = Array.from(dialog!.querySelectorAll('input'));
    expect(inputs.length).toBeGreaterThan(0);
    for (const input of inputs) {
      expect(input.id).toBeTruthy();
      const label = dialog!.querySelector(`label[for="${input.id}"]`);
      expect(label).not.toBeNull();
    }

    // Boutons bascule mode portent aria-pressed
    const pressedBtn = dialog!.querySelector('button[aria-pressed="true"]');
    expect(pressedBtn?.textContent).toContain('Code 2FA');

    // La touche Échap ferme proprement la boîte de dialogue
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    });
    expect(onCancel).toHaveBeenCalledTimes(1);
  });
});
