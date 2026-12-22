import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import App from '../src/App';
import {
  saveStoredAdminSession,
  type AdminAuthClient,
  type AdminAuthSession,
  type AdminLoginChallenge,
  type AdminMeResponse,
  type AdminReauthResponse,
} from '../src/api/adminAuth';
import { adminFetch, COOKIE_SESSION_TOKEN, setAdminCsrfToken } from '../src/api/adminHttp';

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

class FakeAdminAuthClient implements AdminAuthClient {
  public loginMock = vi.fn<AdminAuthClient['login']>();
  public enrollMfaMock = vi.fn<AdminAuthClient['enrollMfa']>();
  public verifyMfaMock = vi.fn<AdminAuthClient['verifyMfa']>();
  public meMock = vi.fn<AdminAuthClient['me']>();
  public reauthMock = vi.fn<AdminAuthClient['reauth']>();
  public changePasswordMock = vi.fn<NonNullable<AdminAuthClient['changePassword']>>();
  public logoutMock = vi.fn<AdminAuthClient['logout']>();

  login(params: {
    identifier: string;
    password: string;
    turnstileToken?: string;
  }): Promise<AdminLoginChallenge> {
    return this.loginMock(params);
  }
  enrollMfa(params: { challengeToken: string; code: string }): Promise<AdminAuthSession> {
    return this.enrollMfaMock(params);
  }
  verifyMfa(params: { challengeToken: string; code: string }): Promise<AdminAuthSession> {
    return this.verifyMfaMock(params);
  }
  me(accessToken: string): Promise<AdminMeResponse> {
    return this.meMock(accessToken);
  }
  reauth(
    accessToken: string,
    params: { password?: string; totpCode?: string },
  ): Promise<AdminReauthResponse> {
    return this.reauthMock(accessToken, params);
  }
  changePassword(
    accessToken: string,
    params: { currentPassword: string; newPassword: string; totpCode?: string },
  ) {
    return this.changePasswordMock(accessToken, params);
  }
  logout(accessToken: string): Promise<void> {
    return this.logoutMock(accessToken);
  }
}

async function setInputValue(input: HTMLInputElement, value: string) {
  const descriptor = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value');
  descriptor?.set?.call(input, value);
  input.dispatchEvent(new Event('input', { bubbles: true }));
  input.dispatchEvent(new Event('change', { bubbles: true }));
}

describe('Admin Auth Web 2FA & Sessions courtes (Étape 1.7)', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    window.sessionStorage.clear();
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => {
      root.unmount();
    });
    container.remove();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('exige login + 2FA, ouvre le tableau de bord, gère la re-confirmation et se déconnecte', async () => {
    const client = new FakeAdminAuthClient();
    client.loginMock.mockResolvedValue({
      mfaRequired: true,
      mfaEnrollmentRequired: true,
      challengeToken: 'challenge-token-12345678901234567890',
      expiresInSeconds: 300,
      manualSecret: 'JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP',
      otpauthUri: 'otpauth://totp/NRISA:admin@nrisa.bf?secret=JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP',
    });

    const session: AdminAuthSession = {
      accessToken: 'admin-jwt-token',
      expiresIn: 7200,
      sessionExpiresAt: new Date(Date.now() + 7200_000).toISOString(),
      inactivityTimeoutSeconds: 900,
      lastReauthAt: new Date().toISOString(),
      reauthMaxAgeSeconds: 300,
      user: {
        id: 'adm_1',
        email: 'admin@nrisa.bf',
        fullName: 'Fatouma Konate',
        internalRole: 'super_admin',
        totpEnabled: true,
      },
    };
    client.enrollMfaMock.mockResolvedValue(session);
    client.reauthMock.mockResolvedValue({
      ok: true,
      lastReauthAt: new Date().toISOString(),
      reauthMaxAgeSeconds: 300,
    });
    client.logoutMock.mockResolvedValue();

    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({
          app: 'NRISA',
          defaultCountry: 'BF',
          defaultCurrency: 'XOF',
          defaultLocale: 'fr',
          apiVersion: 'v1',
        }),
      }),
    );

    await act(async () => {
      root.render(<App authClient={client} />);
    });

    expect(container.textContent).toContain('Connexion administrateur');

    // Étape 1 : identifiant + mot de passe
    const inputs = container.querySelectorAll('input');
    await act(async () => {
      await setInputValue(inputs[0]!, 'admin@nrisa.bf');
      await setInputValue(inputs[1]!, 'NrisaAdmin#2026!');
    });

    await act(async () => {
      container.querySelector('form')?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });

    expect(client.loginMock).toHaveBeenCalledWith({
      identifier: 'admin@nrisa.bf',
      password: 'NrisaAdmin#2026!',
    });
    expect(container.textContent).toContain('Activer la double authentification');
    expect(container.textContent).toContain('JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP');

    // Étape 2 : code TOTP à 6 chiffres
    const otpInput = container.querySelector('input')!;
    await act(async () => {
      await setInputValue(otpInput, '123456');
    });
    await act(async () => {
      container.querySelector('form')?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });

    expect(client.enrollMfaMock).toHaveBeenCalledWith({
      challengeToken: 'challenge-token-12345678901234567890',
      code: '123456',
    });
    expect(container.textContent).toContain('Fatouma Konate');
    expect(container.textContent).toContain('Super-admin');
    expect(container.textContent).toContain('Active (TOTP)');

    // Vérifie qu'aucun JWT sensible n'est jamais stocké dans sessionStorage
    const storedMetaRaw = window.sessionStorage.getItem('nrisa_admin_session_meta_v2') ?? '';
    expect(storedMetaRaw).not.toContain('admin-jwt-token');
    expect(storedMetaRaw).not.toContain('accessToken');
    expect(window.sessionStorage.getItem('nrisa_admin_session_v1')).toBeNull();

    // Re-confirmation action sensible via modale
    const buttons = Array.from(container.querySelectorAll('button'));
    const reauthBtn = buttons.find((b) => b.textContent?.includes('Confirmer mon identité'))!;
    await act(async () => {
      reauthBtn.click();
    });
    expect(container.textContent).toContain('Confirmation de sécurité requise');

    const modalInput = container.querySelector('[role="dialog"] input') as HTMLInputElement;
    await act(async () => {
      await setInputValue(modalInput, '654321');
    });
    await act(async () => {
      container
        .querySelector('[role="dialog"] form')
        ?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });
    expect(client.reauthMock).toHaveBeenCalledWith('admin-jwt-token', { totpCode: '654321' });

    // Déconnexion
    const logoutBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Déconnexion'),
    )!;
    await act(async () => {
      logoutBtn.click();
    });

    expect(client.logoutMock).toHaveBeenCalledWith('admin-jwt-token');
    expect(container.textContent).toContain('Connexion administrateur');
    expect(window.sessionStorage.getItem('nrisa_admin_session_v1')).toBeNull();
    expect(window.sessionStorage.getItem('nrisa_admin_session_meta_v2')).toBeNull();
  });

  it('envoie credentials include + X-CSRF-Token sans fuite de Bearer factice via adminFetch', async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({ ok: true }), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    setAdminCsrfToken('deadbeef01020304');

    await adminFetch('https://api.nrisa.app/v1/admin/auth/reauth', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${COOKIE_SESSION_TOKEN}`,
      },
      body: JSON.stringify({ totpCode: '123456' }),
    });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(init.credentials).toBe('include');
    const headers = new Headers(init.headers);
    expect(headers.get('Authorization')).toBeNull();
    expect(headers.get('X-CSRF-Token')).toBe('deadbeef01020304');
    setAdminCsrfToken(null);
  });

  it("déconnecte automatiquement l'administrateur après le délai d'inactivité", async () => {
    vi.useFakeTimers();
    const client = new FakeAdminAuthClient();
    const session: AdminAuthSession = {
      accessToken: 'admin-short-token',
      expiresIn: 600,
      sessionExpiresAt: new Date(Date.now() + 600_000).toISOString(),
      inactivityTimeoutSeconds: 2,
      lastReauthAt: new Date().toISOString(),
      reauthMaxAgeSeconds: 300,
      user: {
        id: 'adm_1',
        email: 'admin@nrisa.bf',
        fullName: 'Fatouma Konate',
        internalRole: 'finance',
        totpEnabled: true,
      },
    };
    saveStoredAdminSession(session);
    expect(window.sessionStorage.getItem('nrisa_admin_session_meta_v2')).not.toContain('admin-short-token');
    client.meMock.mockResolvedValue({
      user: session.user,
      session: {
        id: 'sess_1',
        expiresAt: session.sessionExpiresAt,
        lastActivityAt: new Date().toISOString(),
        lastReauthAt: session.lastReauthAt,
        inactivityTimeoutSeconds: 2,
        reauthMaxAgeSeconds: 300,
      },
    });
    client.logoutMock.mockResolvedValue();

    vi.stubGlobal(
      'fetch',
      vi.fn().mockRejectedValue(new Error('offline')),
    );

    await act(async () => {
      root.render(<App authClient={client} />);
    });

    expect(container.textContent).toContain('Finance');

    await act(async () => {
      vi.advanceTimersByTime(2500);
    });

    expect(container.textContent).toContain('Connexion administrateur');
    expect(container.textContent).toContain('Déconnexion automatique après inactivité.');
  });

  it("permet de changer le mot de passe administrateur via la modale dédiée", async () => {
    const client = new FakeAdminAuthClient();
    const session: AdminAuthSession = {
      accessToken: 'admin-short-token',
      expiresIn: 600,
      sessionExpiresAt: new Date(Date.now() + 600_000).toISOString(),
      inactivityTimeoutSeconds: 900,
      lastReauthAt: new Date().toISOString(),
      reauthMaxAgeSeconds: 300,
      user: {
        id: 'adm_1',
        email: 'admin@nrisa.bf',
        fullName: 'Super Admin',
        internalRole: 'super_admin',
        totpEnabled: true,
      },
    };
    saveStoredAdminSession(session);
    client.meMock.mockResolvedValue({
      user: session.user,
      session: {
        id: 'sess_1',
        expiresAt: session.sessionExpiresAt,
        lastActivityAt: new Date().toISOString(),
        lastReauthAt: session.lastReauthAt,
        inactivityTimeoutSeconds: 900,
        reauthMaxAgeSeconds: 300,
      },
    });
    client.changePasswordMock.mockResolvedValue({
      ok: true,
      revokedOtherSessions: 2,
      lastReauthAt: new Date().toISOString(),
    });
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('offline')));

    await act(async () => {
      root.render(<App authClient={client} />);
    });

    const openBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Changer mon mot de passe'),
    );
    expect(openBtn).toBeTruthy();

    await act(async () => {
      openBtn!.click();
    });

    const inputs = Array.from(container.querySelectorAll<HTMLInputElement>('form input:not([type="checkbox"])'));
    expect(inputs.length).toBe(4);
    await act(async () => {
      await setInputValue(inputs[0]!, 'AncienPass#2026');
      await setInputValue(inputs[1]!, 'NouveauPass#2027!');
      await setInputValue(inputs[2]!, 'NouveauPass#2027!');
      await setInputValue(inputs[3]!, '654321');
    });

    const submitBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Enregistrer le mot de passe'),
    );
    expect(submitBtn).toBeTruthy();
    await act(async () => {
      submitBtn!.click();
    });

    expect(client.changePasswordMock).toHaveBeenCalledWith('__cookie_session__', {
      currentPassword: 'AncienPass#2026',
      newPassword: 'NouveauPass#2027!',
      totpCode: '654321',
    });
    expect(container.textContent).toContain('Mot de passe administrateur modifié avec succès');
  });

  it('exige et transmet le jeton Cloudflare Turnstile lorsque turnstileSiteKey est configuré', async () => {
    const client = new FakeAdminAuthClient();
    client.loginMock.mockResolvedValue({
      mfaRequired: true,
      mfaEnrollmentRequired: false,
      challengeToken: 'challenge-token-turnstile-1234567890',
      expiresInSeconds: 300,
    });

    let capturedCallback: ((token: string) => void) | undefined;
    const renderMock = vi.fn((_el: HTMLElement, opts: { callback?: (token: string) => void }) => {
      capturedCallback = opts.callback;
      return 'widget-1';
    });
    const resetMock = vi.fn();
    const removeMock = vi.fn();
    window.turnstile = {
      render: renderMock,
      reset: resetMock,
      remove: removeMock,
    };

    try {
      await act(async () => {
        root.render(<App authClient={client} turnstileSiteKey="0x4AAAAAAATestSiteKey" />);
      });

      expect(renderMock).toHaveBeenCalledTimes(1);

      const inputs = container.querySelectorAll('input');
      await act(async () => {
        await setInputValue(inputs[0]!, 'admin@nrisa.bf');
        await setInputValue(inputs[1]!, 'NrisaAdmin#2026!');
      });

      // Sans jeton Turnstile : blocage côté UI avant appel réseau
      await act(async () => {
        container.querySelector('form')?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      });
      expect(client.loginMock).not.toHaveBeenCalled();
      expect(container.textContent).toContain('vérification de sécurité anti-bot');

      // Après validation Turnstile : envoi du turnstileToken au backend
      await act(async () => {
        capturedCallback?.('cf-turnstile-token-valid-xyz');
      });
      await act(async () => {
        container.querySelector('form')?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      });

      expect(client.loginMock).toHaveBeenCalledWith({
        identifier: 'admin@nrisa.bf',
        password: 'NrisaAdmin#2026!',
        turnstileToken: 'cf-turnstile-token-valid-xyz',
      });
      expect(container.textContent).toContain('Vérification en deux étapes');
    } finally {
      delete window.turnstile;
    }
  });
});
