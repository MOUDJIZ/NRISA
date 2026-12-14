import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import App from '../src/App';
import {
  AdminApiError,
  type AdminAuthClient,
  type AdminAuthSession,
} from '../src/api/adminAuth';
import type {
  AdminRoleRequestItem,
  AdminRoleRequestsClient,
  AdminRoleRequestsResponse,
} from '../src/api/adminRoleRequests';

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

function makeSession(internalRole: 'moderator' | 'finance'): AdminAuthSession {
  return {
    accessToken: 'admin-jwt-mod',
    expiresIn: 7200,
    sessionExpiresAt: new Date(Date.now() + 7200_000).toISOString(),
    inactivityTimeoutSeconds: 900,
    lastReauthAt: new Date().toISOString(),
    reauthMaxAgeSeconds: 300,
    user: {
      id: 'adm_mod',
      email: 'mod@nrisa.bf',
      fullName: 'Ousmane Mod',
      internalRole,
      totpEnabled: true,
    },
  };
}

describe('Admin Demandes Vendeur & Livreur UI (Étape 2.4)', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    window.sessionStorage.clear();
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('offline')));
  });

  afterEach(async () => {
    await act(async () => {
      root.unmount();
    });
    container.remove();
    vi.restoreAllMocks();
  });

  it('permet au modérateur de voir les pièces chiffrées, accepter et refuser avec motif', async () => {
    const session = makeSession('moderator');
    window.sessionStorage.setItem('nrisa_admin_session_v1', JSON.stringify(session));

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
      reauth: vi.fn().mockResolvedValue({
        ok: true,
        lastReauthAt: new Date().toISOString(),
        reauthMaxAgeSeconds: 300,
      }),
      logout: vi.fn().mockResolvedValue(undefined),
    };

    const reqItem: AdminRoleRequestItem = {
      id: 'req_1',
      userId: 'usr_1',
      userEmail: 'oumar@nrisa.bf',
      userPhone: '+22670005003',
      userFullName: 'Oumar Sawadogo',
      userRoles: ['client'],
      requestedRole: 'courier',
      status: 'pending',
      rejectionReason: null,
      payload: { vehicleType: 'moto', zone: 'Ouagadougou' },
      attachments: [
        {
          id: 'att_1',
          docType: 'id_card',
          fileName: 'cnib.jpg',
          mimeType: 'image/jpeg',
          sizeBytes: 1200,
          encrypted: true,
          uploadedAt: '2026-12-02T20:00:00Z',
        },
      ],
      reviewedBy: null,
      reviewedAt: null,
      createdAt: '2026-12-02T20:00:00Z',
    };

    const listResp: AdminRoleRequestsResponse = {
      requests: [reqItem],
      total: 1,
      limit: 30,
      offset: 0,
      countsByStatus: { pending: 1, approved: 0, rejected: 0, suspended: 0 },
    };

    const rejectMock = vi
      .fn<AdminRoleRequestsClient['reject']>()
      .mockRejectedValueOnce(new AdminApiError('ADMIN_REAUTH_REQUIRED', 'Confirmation requise.', 403))
      .mockResolvedValueOnce({ ...reqItem, status: 'rejected', rejectionReason: 'CNIB expirée' });

    const roleRequestsClient: AdminRoleRequestsClient = {
      list: vi.fn().mockResolvedValue(listResp),
      fetchAttachmentBlob: vi.fn().mockResolvedValue(new Blob(['img'], { type: 'image/jpeg' })),
      approve: vi.fn().mockResolvedValue({ ...reqItem, status: 'approved' }),
      reject: rejectMock,
      suspend: vi.fn(),
    };

    vi.stubGlobal('URL', {
      createObjectURL: vi.fn(() => 'blob:att'),
      revokeObjectURL: vi.fn(),
    });

    await act(async () => {
      root.render(<App authClient={authClient} roleRequestsClient={roleRequestsClient} />);
    });

    const navBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Demandes'),
    )!;
    await act(async () => {
      navBtn.click();
    });

    expect(container.textContent).toContain('Oumar Sawadogo');
    expect(container.textContent).toContain('id_card (cnib.jpg)');

    // Consultation pièce jointe chiffrée
    const attBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('id_card (cnib.jpg)'),
    )!;
    await act(async () => {
      attBtn.click();
    });
    expect(roleRequestsClient.fetchAttachmentBlob).toHaveBeenCalledWith('admin-jwt-mod', 'req_1', 'att_1');
    expect(container.textContent).toContain('Pièce justificative : cnib.jpg');

    const closePreviewBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Fermer'),
    )!;
    await act(async () => {
      closePreviewBtn.click();
    });

    // Refuser avec motif -> déclenche reauth puis réessaie
    const rejectBtn = Array.from(container.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === 'Refuser',
    )!;
    await act(async () => {
      rejectBtn.click();
    });

    const reasonInput = container.querySelector('[role="dialog"] input') as HTMLInputElement;
    const descriptor = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value');
    await act(async () => {
      descriptor?.set?.call(reasonInput, 'CNIB expirée');
      reasonInput.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await act(async () => {
      container
        .querySelector('[role="dialog"] form')
        ?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });

    expect(container.textContent).toContain('Confirmation de sécurité requise');
    const reauthInput = container.querySelector('[role="dialog"] input') as HTMLInputElement;
    await act(async () => {
      descriptor?.set?.call(reauthInput, '123456');
      reauthInput.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await act(async () => {
      container
        .querySelector('[role="dialog"] form')
        ?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });

    expect(rejectMock).toHaveBeenCalledTimes(2);
    expect(rejectMock).toHaveBeenLastCalledWith('admin-jwt-mod', 'req_1', 'CNIB expirée');
  });

  it("bloque l'onglet Demandes pour le rôle finance", async () => {
    const session = makeSession('finance');
    window.sessionStorage.setItem('nrisa_admin_session_v1', JSON.stringify(session));

    const authClient: AdminAuthClient = {
      login: vi.fn(),
      enrollMfa: vi.fn(),
      verifyMfa: vi.fn(),
      me: vi.fn().mockResolvedValue({
        user: session.user,
        session: {
          id: 'sess_fin',
          expiresAt: session.sessionExpiresAt,
          lastActivityAt: new Date().toISOString(),
          lastReauthAt: session.lastReauthAt,
          inactivityTimeoutSeconds: 900,
          reauthMaxAgeSeconds: 300,
        },
      }),
      reauth: vi.fn(),
      logout: vi.fn().mockResolvedValue(undefined),
    };

    const roleRequestsClient: AdminRoleRequestsClient = {
      list: vi.fn(),
      fetchAttachmentBlob: vi.fn(),
      approve: vi.fn(),
      reject: vi.fn(),
      suspend: vi.fn(),
    };

    await act(async () => {
      root.render(<App authClient={authClient} roleRequestsClient={roleRequestsClient} />);
    });

    const navBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Demandes'),
    )!;
    await act(async () => {
      navBtn.click();
    });

    expect(container.textContent).toContain('Accès réservé à la modération');
    expect(roleRequestsClient.list).not.toHaveBeenCalled();
  });
});
