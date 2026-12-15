import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import App from '../src/App';
import {
  saveStoredAdminSession,
  type AdminAuthClient,
  type AdminAuthSession,
} from '../src/api/adminAuth';
import { COOKIE_SESSION_TOKEN } from '../src/api/adminHttp';
import type { AdminSecurityClient } from '../src/api/adminSecurity';
import type {
  AdminSecurityAlertsClient,
  SecurityAlertConfigView,
} from '../src/api/adminSecurityAlerts';

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

function makeSession(internalRole: 'super_admin' | 'moderator'): AdminAuthSession {
  return {
    accessToken: COOKIE_SESSION_TOKEN,
    expiresIn: 7200,
    sessionExpiresAt: new Date(Date.now() + 7200_000).toISOString(),
    inactivityTimeoutSeconds: 900,
    lastReauthAt: new Date().toISOString(),
    reauthMaxAgeSeconds: 300,
    user: {
      id: `adm_${internalRole}_p3`,
      email: `${internalRole}@nrisa.app`,
      fullName: internalRole === 'super_admin' ? 'Super Admin' : 'Modérateur',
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
        id: 'sess_p3',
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

function makeDefaultConfig(
  overrides: Partial<SecurityAlertConfigView> = {},
): SecurityAlertConfigView {
  return {
    minSeverity: 'high',
    cooldownSeconds: 120,
    burstThreshold: 5,
    burstWindowSeconds: 300,
    telegram: {
      enabled: false,
      chatId: '',
      hasBotToken: false,
      botTokenHint: null,
      lastTestAt: null,
      lastTestStatus: null,
      lastTestMessage: null,
    },
    whatsapp: {
      enabled: false,
      phoneNumberId: '',
      recipientPhone: '',
      templateName: '',
      hasAccessToken: false,
      accessTokenHint: null,
      lastTestAt: null,
      lastTestStatus: null,
      lastTestMessage: null,
    },
    webhook: {
      enabled: false,
      url: '',
      hasSecret: false,
      secretHint: null,
      lastTestAt: null,
      lastTestStatus: null,
      lastTestMessage: null,
    },
    updatedAt: null,
    ...overrides,
  };
}

function setInputValue(input: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
  setter?.call(input, value);
  input.dispatchEvent(new Event('input', { bubbles: true }));
  input.dispatchEvent(new Event('change', { bubbles: true }));
}

describe('Phase 3 — Panneau Admin Alertes Telegram, WhatsApp & SOAR UI', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    window.sessionStorage.clear();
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
          apiVersion: '1.0',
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

  it('permet au Super-admin de configurer Telegram, sauvegarder et lancer un test', async () => {
    const session = makeSession('super_admin');
    saveStoredAdminSession(session);
    const authClient = makeAuthClient(session);

    const securityClient: AdminSecurityClient = {
      listLogs: vi.fn().mockResolvedValue({
        logs: [],
        total: 0,
        limit: 20,
        offset: 0,
        eventTypes: [],
        summary24h: {
          loginSuccess: 1,
          loginFailures: 0,
          rateLimited: 0,
          tokenReuseAlerts: 0,
          compromisedDevices: 0,
        },
      }),
      exportCsv: vi.fn().mockResolvedValue(''),
    };

    const updatedConfig = makeDefaultConfig({
      telegram: {
        enabled: true,
        chatId: '-10099887766',
        hasBotToken: true,
        botTokenHint: '7890…cdef',
        lastTestAt: '2026-12-15T15:00:00.000Z',
        lastTestStatus: 'ok',
        lastTestMessage: 'Alerte test envoyée avec succès sur Telegram.',
      },
    });

    const alertsClient: AdminSecurityAlertsClient = {
      getConfig: vi.fn().mockResolvedValue({ config: makeDefaultConfig() }),
      updateConfig: vi.fn().mockResolvedValue({ config: updatedConfig }),
      testChannel: vi.fn().mockResolvedValue({
        result: {
          channel: 'telegram',
          ok: true,
          httpStatus: 200,
          message: 'Alerte test envoyée avec succès sur Telegram.',
          testedAt: '2026-12-15T15:00:00.000Z',
        },
      }),
      listDeliveries: vi.fn().mockResolvedValue({
        items: [
          {
            id: 'del_1',
            eventType: 'payment_webhook_invalid_signature',
            severity: 'critical',
            surface: 'payments',
            channel: 'telegram',
            status: 'sent',
            ipAddress: '198.51.100.42',
            requestId: 'req_1',
            occurrencesInWindow: 1,
            summary: 'Signature HMAC de webhook paiement invalide ou forgée',
            httpStatus: 200,
            errorMessage: null,
            createdAt: '2026-12-15T15:00:00.000Z',
          },
        ],
        total: 1,
        limit: 20,
        offset: 0,
      }),
    };

    await act(async () => {
      root.render(
        <App
          authClient={authClient}
          securityClient={securityClient}
          securityAlertsClient={alertsClient}
        />,
      );
    });

    const secNav = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.trim() === 'Sécurité',
    );
    expect(secNav).toBeDefined();
    await act(async () => {
      secNav!.click();
    });

    const alertsTab = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Alertes Telegram, WhatsApp & SOAR'),
    );
    expect(alertsTab).toBeDefined();
    await act(async () => {
      alertsTab!.click();
    });

    expect(container.textContent).toContain('Telegram Bot API');
    expect(container.textContent).toContain('WhatsApp (Meta Cloud API)');
    expect(container.textContent).toContain('Webhook SOAR signé HMAC-SHA256');
    expect(container.textContent).toContain('payment_webhook_invalid_signature');

    const tgCheck = container.querySelector(
      'input[aria-label="Activer Telegram"]',
    ) as HTMLInputElement;
    const chatIdInput = container.querySelector('#tg-chat-id') as HTMLInputElement;
    const botTokenInput = container.querySelector('#tg-bot-token') as HTMLInputElement;

    await act(async () => {
      tgCheck.click();
      setInputValue(chatIdInput, '-10099887766');
      setInputValue(botTokenInput, '7890123456:AAH_UiTestToken1234567890abcdef');
    });

    const saveBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Enregistrer les canaux'),
    );
    await act(async () => {
      saveBtn!.click();
    });

    expect(alertsClient.updateConfig).toHaveBeenCalledWith(
      COOKIE_SESSION_TOKEN,
      expect.objectContaining({
        telegram: expect.objectContaining({
          enabled: true,
          chatId: '-10099887766',
          botToken: '7890123456:AAH_UiTestToken1234567890abcdef',
        }),
      }),
    );

    const testTgBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Tester Telegram'),
    );
    await act(async () => {
      testTgBtn!.click();
    });

    expect(alertsClient.testChannel).toHaveBeenCalledWith(COOKIE_SESSION_TOKEN, 'telegram');
    expect(container.textContent).toContain('Alerte test envoyée avec succès sur Telegram.');
  });

  it('bloque le panneau Sécurité & Alertes pour un modérateur (RBAC)', async () => {
    const session = makeSession('moderator');
    saveStoredAdminSession(session);
    const authClient = makeAuthClient(session);

    await act(async () => {
      root.render(<App authClient={authClient} />);
    });

    const secNav = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.trim() === 'Sécurité',
    );
    await act(async () => {
      secNav!.click();
    });

    expect(container.textContent).toContain('Accès réservé au super-administrateur');
  });
});
