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
import type {
  AdminContentReportItem,
  AdminReportsClient,
  AdminReportsResponse,
} from '../src/api/adminReports';

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

function makeSession(internalRole: 'moderator' | 'finance'): AdminAuthSession {
  return {
    accessToken: 'admin-jwt-reports-45',
    expiresIn: 7200,
    sessionExpiresAt: new Date(Date.now() + 7200_000).toISOString(),
    inactivityTimeoutSeconds: 900,
    lastReauthAt: new Date().toISOString(),
    reauthMaxAgeSeconds: 300,
    user: {
      id: 'adm_mod_45',
      email: 'mod@nrisa.bf',
      fullName: 'Ousmane Mod',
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
        id: 'sess_45',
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

describe('Admin Signalements et Retrait de documents UI (Étape 4.5)', () => {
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

  it('permet au modérateur de retirer un document depuis Documents et de résoudre un signalement avec retrait', async () => {
    const session = makeSession('moderator');
    window.sessionStorage.setItem('nrisa_admin_session_v1', JSON.stringify(session));
    const authClient = makeAuthClient(session);

    const docItem: AdminDocumentItem = {
      id: 'doc_flag_1',
      seller: {
        id: 'u_seller',
        fullName: 'Éditions Sahel',
        email: 'seller@nrisa.bf',
        phone: '+22670004503',
      },
      title: 'Manuel OHADA Contesté',
      shortSummary: 'Résumé court.',
      fullDescription: 'Description complète.',
      category: { id: 'cat_droit', slug: 'droit-fiscalite', name: 'Droit & Fiscalité' },
      docType: 'physical',
      priceAmount: 4000,
      currency: 'XOF',
      countryCode: 'BF',
      hasCover: false,
      coverUrl: null,
      stockQuantity: 4,
      validationStatus: 'approved',
      rejectionReason: null,
      rightsCertified: true,
      openReportsCount: 2,
      digitalFile: null,
      createdAt: '2026-12-03T04:00:00Z',
      updatedAt: '2026-12-03T04:00:00Z',
    };

    const listDocsResp: AdminDocumentsResponse = {
      documents: [docItem],
      total: 1,
      limit: 30,
      offset: 0,
      countsByStatus: { pending: 0, approved: 1, rejected: 0, withdrawn: 0 },
      salesRules: { allowPhysical: true, allowDigital: true, requireDocumentApproval: true },
    };

    const withdrawMock = vi
      .fn<AdminDocumentsClient['withdraw']>()
      .mockRejectedValueOnce(new AdminApiError('ADMIN_REAUTH_REQUIRED', 'Confirmation requise.', 403))
      .mockResolvedValue({
        ...docItem,
        validationStatus: 'withdrawn',
        rejectionReason: 'Atteinte aux droits d’auteur confirmée',
        openReportsCount: 0,
      });

    const documentsClient: AdminDocumentsClient = {
      list: vi.fn().mockResolvedValue(listDocsResp),
      fetchCoverBlob: vi.fn(),
      fetchPdfBlob: vi.fn(),
      approve: vi.fn(),
      reject: vi.fn(),
      withdraw: withdrawMock,
    };

    const reportItem: AdminContentReportItem = {
      id: 'rep_1',
      document: {
        id: 'doc_flag_1',
        title: 'Manuel OHADA Contesté',
        docType: 'physical',
        validationStatus: 'approved',
        sellerId: 'u_seller',
        sellerName: 'Éditions Sahel',
      },
      reporter: {
        id: 'u_client1',
        fullName: 'Awa Client',
        email: 'client1@nrisa.bf',
        phone: '+22670004501',
      },
      category: 'copyright',
      reason: 'Contrefaçon manifeste du manuel officiel',
      details: 'Pages 10-30 copiées',
      status: 'open',
      resolutionNote: null,
      resolvedBy: null,
      createdAt: '2026-12-03T06:00:00Z',
      updatedAt: '2026-12-03T06:00:00Z',
    };

    const reportsResp: AdminReportsResponse = {
      reports: [reportItem],
      total: 1,
      limit: 30,
      offset: 0,
      countsByStatus: { open: 1, in_review: 0, resolved: 0, dismissed: 0 },
    };

    const resolveMock = vi.fn<AdminReportsClient['resolve']>().mockResolvedValue({
      report: {
        ...reportItem,
        status: 'resolved',
        resolutionNote: 'Retrait confirmé suite à plagiat',
      },
      documentWithdrawn: true,
      resolvedReportsCount: 1,
    });

    const reportsClient: AdminReportsClient = {
      list: vi.fn().mockResolvedValue(reportsResp),
      resolve: resolveMock,
      dismiss: vi.fn(),
    };

    await act(async () => {
      root.render(
        <App
          authClient={authClient}
          documentsClient={documentsClient}
          reportsClient={reportsClient}
        />,
      );
    });

    // 1. Onglet Documents : badge "2 signalements" + retrait avec reauth
    const navDocs = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Documents'),
    );
    await act(async () => {
      navDocs!.click();
    });
    expect(container.textContent).toContain('2 signalements');

    const withdrawBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Retirer du catalogue'),
    );
    await act(async () => {
      withdrawBtn!.click();
    });
    expect(container.textContent).toContain('Retirer le document du catalogue');

    const setVal = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
    const withdrawDialog = container.querySelector('[role="dialog"]')!;
    const reasonInput = withdrawDialog.querySelector('input') as HTMLInputElement;
    await act(async () => {
      setVal.call(reasonInput, 'Atteinte aux droits d’auteur confirmée');
      reasonInput.dispatchEvent(new Event('input', { bubbles: true }));
    });
    const confirmWithdraw = withdrawDialog.querySelector('button[type="submit"]') as HTMLButtonElement;
    await act(async () => {
      confirmWithdraw.click();
    });

    // Modale reauth ouverte puis rejoue withdraw
    expect(container.textContent).toContain('Confirmation de sécurité');
    const reauthDialog = container.querySelector('[role="dialog"]')!;
    const reauthInput = reauthDialog.querySelector('input') as HTMLInputElement;
    await act(async () => {
      setVal.call(reauthInput, '123456');
      reauthInput.dispatchEvent(new Event('input', { bubbles: true }));
    });
    const reauthSubmit = reauthDialog.querySelector('button[type="submit"]') as HTMLButtonElement;
    await act(async () => {
      reauthSubmit.click();
    });
    expect(withdrawMock).toHaveBeenCalledTimes(2);

    // 2. Onglet Signalements : résoudre en retirant le document
    const navReports = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Signalements'),
    );
    await act(async () => {
      navReports!.click();
    });
    expect(container.textContent).toContain('Contrefaçon manifeste du manuel officiel');

    const resolveBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Retirer le document et résoudre'),
    );
    await act(async () => {
      resolveBtn!.click();
    });
    const decisionDialog = container.querySelector('[role="dialog"]')!;
    const noteInput = decisionDialog.querySelector('input') as HTMLInputElement;
    await act(async () => {
      setVal.call(noteInput, 'Retrait confirmé suite à plagiat');
      noteInput.dispatchEvent(new Event('input', { bubbles: true }));
    });
    const decisionSubmit = decisionDialog.querySelector('button[type="submit"]') as HTMLButtonElement;
    await act(async () => {
      decisionSubmit.click();
    });

    expect(resolveMock).toHaveBeenCalledWith('admin-jwt-reports-45', 'rep_1', {
      note: 'Retrait confirmé suite à plagiat',
      withdrawDocument: true,
    });
  });

  it('bloque le panneau Signalements pour le rôle finance', async () => {
    const session = makeSession('finance');
    window.sessionStorage.setItem('nrisa_admin_session_v1', JSON.stringify(session));
    const authClient = makeAuthClient(session);

    const reportsClient: AdminReportsClient = {
      list: vi.fn(),
      resolve: vi.fn(),
      dismiss: vi.fn(),
    };

    await act(async () => {
      root.render(<App authClient={authClient} reportsClient={reportsClient} />);
    });

    const navReports = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Signalements'),
    );
    await act(async () => {
      navReports!.click();
    });

    expect(container.textContent).toContain('Accès réservé à la modération');
    expect(reportsClient.list).not.toHaveBeenCalled();
  });
});
