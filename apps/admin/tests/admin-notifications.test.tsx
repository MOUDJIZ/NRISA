import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import App from '../src/App';
import type { AdminAuthClient, AdminAuthSession } from '../src/api/adminAuth';
import { COOKIE_SESSION_TOKEN } from '../src/api/adminHttp';
import type { AdminNotificationsClient } from '../src/api/adminNotifications';

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

function makeSession(internalRole: 'super_admin' | 'moderator' | 'finance'): AdminAuthSession {
  return {
    accessToken: COOKIE_SESSION_TOKEN,
    expiresIn: 7200,
    sessionExpiresAt: new Date(Date.now() + 7200_000).toISOString(),
    inactivityTimeoutSeconds: 900,
    lastReauthAt: new Date().toISOString(),
    reauthMaxAgeSeconds: 300,
    user: {
      id: `adm_${internalRole}_94`,
      email: `${internalRole}@nrisa.bf`,
      fullName: `Admin ${internalRole}`,
      internalRole,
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
        id: 'sess_94',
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

function setNativeInputValue(input: HTMLInputElement, value: string): void {
  const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')?.set;
  setter?.call(input, value);
  input.dispatchEvent(new Event('input', { bubbles: true }));
}

describe('Panneau Admin Notifications Groupées UI (Étape 9.4)', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    sessionStorage.clear();
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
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
  });

  afterEach(async () => {
    await act(async () => {
      root.unmount();
    });
    container.remove();
    vi.unstubAllGlobals();
  });

  it('refuse l’accès Notifications groupées au rôle finance', async () => {
    const finSession = makeSession('finance');
    sessionStorage.setItem('nrisa_admin_session_meta_v2', JSON.stringify(finSession));
    const notificationsClient: AdminNotificationsClient = {
      previewAudience: vi.fn(),
      listCampaigns: vi.fn(),
      sendBroadcast: vi.fn(),
    };

    await act(async () => {
      root.render(
        <App
          authClient={makeAuthClient(finSession)}
          notificationsClient={notificationsClient}
        />,
      );
    });

    const navBtn = Array.from(container.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === 'Notifications',
    );
    expect(navBtn).toBeDefined();
    await act(async () => {
      navBtn!.click();
    });

    expect(container.textContent).toContain('Accès réservé Super-admin et Modérateur');
    expect(notificationsClient.listCampaigns).not.toHaveBeenCalled();
  });

  it('prévisualise l’audience et envoie une campagne groupée pour le Super-admin', async () => {
    const superSession = makeSession('super_admin');
    sessionStorage.setItem('nrisa_admin_session_meta_v2', JSON.stringify(superSession));

    const sentCampaign = {
      id: 'cmp_1',
      title: 'Maintenance programmée',
      body: 'Courte maintenance ce dimanche à 02h00 GMT.',
      channel: 'push' as const,
      targetGroup: 'all' as const,
      targetCountry: null,
      recipientsCount: 42,
      smsSentCount: 0,
      createdBy: { id: 'adm_super_94', fullName: 'Admin super_admin' },
      createdAt: '2026-12-07 20:00:00',
    };

    const notificationsClient: AdminNotificationsClient = {
      previewAudience: vi.fn().mockResolvedValue({
        targetGroup: 'all',
        countryCode: null,
        recipientsCount: 42,
        withPhoneCount: 39,
      }),
      listCampaigns: vi
        .fn()
        .mockResolvedValueOnce({
          campaigns: [],
          total: 0,
          limit: 30,
          offset: 0,
          summary: { totalCampaigns: 0, totalRecipientsReached: 0, totalSmsSent: 0 },
        })
        .mockResolvedValue({
          campaigns: [sentCampaign],
          total: 1,
          limit: 30,
          offset: 0,
          summary: { totalCampaigns: 1, totalRecipientsReached: 42, totalSmsSent: 0 },
        }),
      sendBroadcast: vi.fn().mockResolvedValue({ campaign: sentCampaign }),
    };

    await act(async () => {
      root.render(
        <App
          authClient={makeAuthClient(superSession)}
          notificationsClient={notificationsClient}
        />,
      );
    });

    const navBtn = Array.from(container.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === 'Notifications',
    );
    await act(async () => {
      navBtn!.click();
    });

    expect(container.textContent).toContain('Audience estimée : 42 destinataires actifs');

    const inputs = Array.from(container.querySelectorAll('form input')) as HTMLInputElement[];
    // inputs[0] = filtre pays, inputs[1] = titre, inputs[2] = message
    await act(async () => {
      setNativeInputValue(inputs[1]!, 'Maintenance programmée');
      setNativeInputValue(inputs[2]!, 'Courte maintenance ce dimanche à 02h00 GMT.');
    });

    const submitBtn = container.querySelector('form button[type="submit"]') as HTMLButtonElement;
    await act(async () => {
      submitBtn.click();
    });

    expect(notificationsClient.sendBroadcast).toHaveBeenCalledWith(superSession.accessToken, {
      title: 'Maintenance programmée',
      body: 'Courte maintenance ce dimanche à 02h00 GMT.',
      channel: 'push',
      targetGroup: 'all',
    });
    expect(container.textContent).toContain('envoyée à 42 destinataires');
  });
});
