import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import App from '../src/App';
import {
  AdminApiError,
  type AdminAuthClient,
  type AdminAuthSession,
} from '../src/api/adminAuth';
import type { AdminSecurityClient, SecurityLogsResponse } from '../src/api/adminSecurity';

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

function makeSession(internalRole: 'super_admin' | 'moderator'): AdminAuthSession {
  return {
    accessToken: 'admin-jwt-sec',
    expiresIn: 7200,
    sessionExpiresAt: new Date(Date.now() + 7200_000).toISOString(),
    inactivityTimeoutSeconds: 900,
    lastReauthAt: new Date().toISOString(),
    reauthMaxAgeSeconds: 300,
    user: {
      id: 'adm_sec',
      email: 'super@nrisa.bf',
      fullName: 'Fatouma Konate',
      internalRole,
      totpEnabled: true,
    },
  };
}

describe('Admin Journal de sécurité UI (Étape 1.8)', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    window.sessionStorage.clear();
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    vi.stubGlobal(
      'fetch',
      vi.fn().mockRejectedValue(new Error('offline')),
    );
  });

  afterEach(async () => {
    await act(async () => {
      root.unmount();
    });
    container.remove();
    vi.restoreAllMocks();
  });

  it('affiche le journal de sécurité pour le super-admin et gère la re-confirmation sur export', async () => {
    const session = makeSession('super_admin');
    window.sessionStorage.setItem('nrisa_admin_session_meta_v2', JSON.stringify(session));

    const authClient: AdminAuthClient = {
      login: vi.fn(),
      enrollMfa: vi.fn(),
      verifyMfa: vi.fn(),
      me: vi.fn().mockResolvedValue({
        user: session.user,
        session: {
          id: 'sess_1',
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

    const logsResponse: SecurityLogsResponse = {
      logs: [
        {
          id: 'log_1',
          userId: 'usr_1',
          userEmail: 'client@nrisa.bf',
          userPhone: '+22670000001',
          userFullName: 'Aminata',
          eventType: 'refresh_token_reuse_detected',
          ipAddress: '45.10.20.30',
          deviceInfo: 'iPhone 17',
          details: {},
          createdAt: '2026-12-02 19:00:00',
        },
      ],
      total: 1,
      limit: 20,
      offset: 0,
      eventTypes: ['login_success', 'refresh_token_reuse_detected'],
      summary24h: {
        loginSuccess: 4,
        loginFailures: 2,
        rateLimited: 1,
        tokenReuseAlerts: 1,
        compromisedDevices: 0,
      },
    };

    const exportMock = vi
      .fn<AdminSecurityClient['exportCsv']>()
      .mockRejectedValueOnce(
        new AdminApiError('ADMIN_REAUTH_REQUIRED', 'Confirmation requise.', 403),
      )
      .mockResolvedValueOnce('id,event_type\nlog_1,refresh_token_reuse_detected');

    const securityClient: AdminSecurityClient = {
      listLogs: vi.fn().mockResolvedValue(logsResponse),
      exportCsv: exportMock,
    };

    vi.stubGlobal('URL', {
      createObjectURL: vi.fn(() => 'blob:mock'),
      revokeObjectURL: vi.fn(),
    });
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});

    await act(async () => {
      root.render(<App authClient={authClient} securityClient={securityClient} />);
    });

    const securityNavBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Sécurité'),
    )!;
    await act(async () => {
      securityNavBtn.click();
    });

    expect(container.textContent).toContain('refresh_token_reuse_detected');
    expect(container.textContent).toContain('45.10.20.30');
    expect(container.textContent).toContain('Alertes réutilisation de jeton');

    const exportBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Exporter CSV'),
    )!;
    await act(async () => {
      exportBtn.click();
    });

    // Ouvre la modale de re-confirmation puis relance l'export
    expect(container.textContent).toContain('Confirmation de sécurité requise');
    const modalInput = container.querySelector('[role="dialog"] input') as HTMLInputElement;
    const descriptor = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value');
    await act(async () => {
      descriptor?.set?.call(modalInput, '123456');
      modalInput.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await act(async () => {
      container
        .querySelector('[role="dialog"] form')
        ?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });

    expect(exportMock).toHaveBeenCalledTimes(2);
    expect(container.textContent).toContain('Export CSV généré.');
  });

  it("bloque l'affichage du journal pour un rôle modérateur", async () => {
    const session = makeSession('moderator');
    window.sessionStorage.setItem('nrisa_admin_session_meta_v2', JSON.stringify(session));

    const authClient: AdminAuthClient = {
      login: vi.fn(),
      enrollMfa: vi.fn(),
      verifyMfa: vi.fn(),
      me: vi.fn().mockResolvedValue({
        user: session.user,
        session: {
          id: 'sess_mod',
          expiresAt: session.sessionExpiresAt,
          lastActivityAt: new Date().toISOString(),
          lastReauthAt: session.lastReauthAt,
          inactivityTimeoutSeconds: 900,
          reauthMaxAgeSeconds: 300,
        },
      }),
      reauth: vi.fn(),
      logout: vi.fn(),
    };

    const securityClient: AdminSecurityClient = {
      listLogs: vi.fn(),
      exportCsv: vi.fn(),
    };

    await act(async () => {
      root.render(<App authClient={authClient} securityClient={securityClient} />);
    });

    const securityNavBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Sécurité'),
    )!;
    await act(async () => {
      securityNavBtn.click();
    });

    expect(container.textContent).toContain('Accès réservé au super-administrateur');
    expect(securityClient.listLogs).not.toHaveBeenCalled();
  });
});
