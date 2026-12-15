import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import App from '../src/App';
import {
  AdminApiError,
  type AdminAuthClient,
  type AdminAuthSession,
} from '../src/api/adminAuth';
import { COOKIE_SESSION_TOKEN } from '../src/api/adminHttp';
import type { AdminAuditLogsClient, AuditLogsResponse } from '../src/api/adminAuditLogs';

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
      id: 'adm_audit_ui',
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
        id: 'sess_audit',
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

describe('Admin Journal des actions admin UI (Étape 2.5)', () => {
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

  it("affiche le journal d'audit pour super_admin, filtre et gère la re-confirmation sur export CSV", async () => {
    const session = makeSession('super_admin');
    window.sessionStorage.setItem('nrisa_admin_session_meta_v2', JSON.stringify(session));

    const auditLogsResponse: AuditLogsResponse = {
      logs: [
        {
          id: 'aud_1',
          adminId: 'adm_mod',
          adminEmail: 'mod@nrisa.bf',
          adminFullName: 'Awa Modératrice',
          adminInternalRole: 'moderator',
          action: 'role_request_approved',
          targetType: 'role_request',
          targetId: 'req_1',
          details: { requestedRole: 'seller' },
          createdAt: '2026-12-02 21:00:00',
        },
      ],
      total: 1,
      limit: 20,
      offset: 0,
      actions: ['role_request_approved', 'setting_updated'],
      targetTypes: ['role_request', 'setting'],
      summary24h: {
        totalActions: 3,
        roleRequestActions: 2,
        kycAttachmentViews: 0,
        settingChanges: 1,
        exports: 0,
      },
    };

    const listMock = vi.fn<AdminAuditLogsClient['listLogs']>().mockResolvedValue(auditLogsResponse);
    const exportMock = vi
      .fn<AdminAuditLogsClient['exportCsv']>()
      .mockRejectedValueOnce(
        new AdminApiError('ADMIN_REAUTH_REQUIRED', 'Confirmation requise.', 403),
      )
      .mockResolvedValueOnce('id,action\naud_1,role_request_approved');

    const auditLogsClient: AdminAuditLogsClient = {
      listLogs: listMock,
      exportCsv: exportMock,
    };

    const createObjectUrlMock = vi.fn(() => 'blob:mock-audit');
    const revokeObjectUrlMock = vi.fn();
    vi.stubGlobal('URL', {
      createObjectURL: createObjectUrlMock,
      revokeObjectURL: revokeObjectUrlMock,
    });
    const anchorClickSpy = vi
      .spyOn(HTMLAnchorElement.prototype, 'click')
      .mockImplementation(() => {});

    await act(async () => {
      root.render(
        <App authClient={makeAuthClient(session)} auditLogsClient={auditLogsClient} />,
      );
    });

    const auditNavBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Journal admin'),
    );
    expect(auditNavBtn).toBeTruthy();

    await act(async () => {
      auditNavBtn?.click();
    });

    expect(container.textContent).toContain('Actions administratives (24 dernières heures)');
    expect(container.textContent).toContain('Validation demande vendeur/livreur');
    expect(container.textContent).toContain('Awa Modératrice (moderator)');

    const actionSelect = container.querySelector('#audit-action-filter') as HTMLSelectElement;
    await act(async () => {
      actionSelect.value = 'role_request_approved';
      actionSelect.dispatchEvent(new Event('change', { bubbles: true }));
    });

    expect(listMock).toHaveBeenLastCalledWith(
      COOKIE_SESSION_TOKEN,
      expect.objectContaining({ action: 'role_request_approved', limit: 20, offset: 0 }),
    );

    const exportBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Exporter CSV'),
    );
    await act(async () => {
      exportBtn?.click();
    });

    // Export bloqué par reauth -> modale affichée
    expect(container.textContent).toContain('Confirmation de sécurité requise');
    const modalInput = container.querySelector('[role="dialog"] input') as HTMLInputElement;
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
    await act(async () => {
      setter?.call(modalInput, '123456');
      modalInput.dispatchEvent(new Event('input', { bubbles: true }));
    });
    const reauthForm = container.querySelector('[role="dialog"] form') as HTMLFormElement;
    await act(async () => {
      reauthForm.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });

    expect(exportMock).toHaveBeenCalledTimes(2);
    expect(anchorClickSpy).toHaveBeenCalledTimes(1);
    expect(createObjectUrlMock).toHaveBeenCalledTimes(1);
    expect(revokeObjectUrlMock).toHaveBeenCalledTimes(1);
    expect(container.textContent).toContain('Export CSV du journal admin généré.');
  });

  it("refuse l'affichage du journal admin aux rôles modérateur et finance", async () => {
    for (const role of ['moderator', 'finance'] as const) {
      const session = makeSession(role);
      window.sessionStorage.setItem('nrisa_admin_session_meta_v2', JSON.stringify(session));

      const auditLogsClient: AdminAuditLogsClient = {
        listLogs: vi.fn(),
        exportCsv: vi.fn(),
      };

      await act(async () => {
        root.render(
          <App authClient={makeAuthClient(session)} auditLogsClient={auditLogsClient} />,
        );
      });
      await act(async () => {
        await Promise.resolve();
      });

      const auditNavBtn = Array.from(container.querySelectorAll('button')).find((b) =>
        b.textContent?.includes('Journal admin'),
      );
      await act(async () => {
        auditNavBtn?.click();
        await Promise.resolve();
      });

      expect(container.textContent).toContain('Accès réservé au super-administrateur');
      expect(auditLogsClient.listLogs).not.toHaveBeenCalled();
    }
  });
});
