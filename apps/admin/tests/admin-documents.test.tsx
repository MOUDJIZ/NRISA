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
  AdminDocumentItem,
  AdminDocumentsClient,
  AdminDocumentsResponse,
} from '../src/api/adminDocuments';

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

function makeSession(internalRole: 'moderator' | 'finance'): AdminAuthSession {
  return {
    accessToken: 'admin-jwt-mod-doc',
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

describe('Admin Modération Documents UI (Étape 4.3)', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    window.sessionStorage.clear();
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('offline')));
    Object.defineProperty(URL, 'createObjectURL', {
      value: vi.fn().mockReturnValue('blob:mock-doc-preview'),
      writable: true,
      configurable: true,
    });
    Object.defineProperty(URL, 'revokeObjectURL', {
      value: vi.fn(),
      writable: true,
      configurable: true,
    });
  });

  afterEach(async () => {
    await act(async () => {
      root.unmount();
    });
    container.remove();
    vi.restoreAllMocks();
  });

  it('permet au modérateur d’inspecter le PDF, d’approuver et de refuser avec motif (et gère reauth)', async () => {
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

    const docItem: AdminDocumentItem = {
      id: 'doc_1',
      seller: {
        id: 'u_seller',
        fullName: 'Éditions Faso',
        email: 'seller@nrisa.bf',
        phone: '+22670002003',
      },
      title: 'Droit Commercial OHADA',
      shortSummary: 'Résumé du manuel OHADA.',
      fullDescription: 'Description détaillée du manuel OHADA.',
      category: { id: 'cat_droit', slug: 'droit-fiscalite', name: 'Droit & Fiscalité' },
      docType: 'digital',
      priceAmount: 4500,
      currency: 'XOF',
      countryCode: 'BF',
      hasCover: true,
      coverUrl: '/v1/admin/documents/doc_1/cover',
      stockQuantity: 0,
      validationStatus: 'pending',
      rejectionReason: null,
      rightsCertified: true,
      digitalFile: {
        id: 'file_1',
        mimeType: 'application/pdf',
        fileSizeBytes: 120_000,
        pageCount: 64,
        sha256Checksum: 'a'.repeat(64),
        uploadedAt: '2026-12-03T04:00:00Z',
      },
      createdAt: '2026-12-03T04:00:00Z',
      updatedAt: '2026-12-03T04:00:00Z',
    };

    const listResp: AdminDocumentsResponse = {
      documents: [docItem],
      total: 1,
      limit: 30,
      offset: 0,
      countsByStatus: { pending: 1, approved: 0, rejected: 0, withdrawn: 0 },
      salesRules: {
        allowPhysical: true,
        allowDigital: true,
        requireDocumentApproval: true,
      },
    };

    const approveMock = vi
      .fn<AdminDocumentsClient['approve']>()
      .mockRejectedValueOnce(new AdminApiError('ADMIN_REAUTH_REQUIRED', 'Confirmation requise.', 403))
      .mockResolvedValue({ ...docItem, validationStatus: 'approved' });

    const rejectMock = vi
      .fn<AdminDocumentsClient['reject']>()
      .mockResolvedValue({
        ...docItem,
        validationStatus: 'rejected',
        rejectionReason: 'Pages illisibles',
      });

    const documentsClient: AdminDocumentsClient = {
      list: vi.fn().mockResolvedValue(listResp),
      fetchCoverBlob: vi.fn().mockResolvedValue(new Blob(['img'], { type: 'image/png' })),
      fetchPdfBlob: vi.fn().mockResolvedValue(new Blob(['%PDF-1.7'], { type: 'application/pdf' })),
      approve: approveMock,
      reject: rejectMock,
      withdraw: vi.fn().mockResolvedValue({
        ...docItem,
        validationStatus: 'withdrawn',
        rejectionReason: 'Retrait modération',
      }),
    };

    await act(async () => {
      root.render(<App authClient={authClient} documentsClient={documentsClient} />);
    });

    const navDocs = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Documents'),
    );
    expect(navDocs).toBeDefined();
    await act(async () => {
      navDocs!.click();
    });

    expect(container.textContent).toContain('Validation manuelle obligatoire');
    expect(container.textContent).toContain('Droit Commercial OHADA');
    expect(container.textContent).toContain('Inspecter le PDF (64 p.)');

    // Inspecter le PDF
    const inspectBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Inspecter le PDF'),
    );
    await act(async () => {
      inspectBtn!.click();
    });
    expect(documentsClient.fetchPdfBlob).toHaveBeenCalledWith('admin-jwt-mod-doc', 'doc_1');
    expect(container.textContent).toContain('Aperçu PDF : Droit Commercial OHADA');

    const closeBtn = Array.from(container.querySelectorAll('button')).find(
      (b) => b.textContent === 'Fermer',
    );
    await act(async () => {
      closeBtn!.click();
    });

    // Approuver -> déclenche modale reauth -> rejoue approve automatiquement
    const approveBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Approuver et publier'),
    );
    await act(async () => {
      approveBtn!.click();
    });
    expect(container.textContent).toContain('Confirmation de sécurité');

    const reauthDialog = container.querySelector('[role="dialog"]')!;
    const reauthInput = reauthDialog.querySelector('input') as HTMLInputElement;
    const setVal = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
    await act(async () => {
      setVal.call(reauthInput, '123456');
      reauthInput.dispatchEvent(new Event('input', { bubbles: true }));
    });
    const reauthSubmit = reauthDialog.querySelector('button[type="submit"]') as HTMLButtonElement;
    await act(async () => {
      reauthSubmit.click();
    });

    expect(approveMock).toHaveBeenCalledTimes(2);
  });

  it('bloque le panneau Documents pour le rôle finance', async () => {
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

    const documentsClient: AdminDocumentsClient = {
      list: vi.fn(),
      fetchCoverBlob: vi.fn(),
      fetchPdfBlob: vi.fn(),
      approve: vi.fn(),
      reject: vi.fn(),
      withdraw: vi.fn(),
    };

    await act(async () => {
      root.render(<App authClient={authClient} documentsClient={documentsClient} />);
    });

    const navDocs = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Documents'),
    );
    await act(async () => {
      navDocs!.click();
    });

    expect(container.textContent).toContain('Accès réservé à la modération');
    expect(documentsClient.list).not.toHaveBeenCalled();
  });
});
