import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import App from '../src/App';
import type { AdminAuthClient, AdminAuthSession } from '../src/api/adminAuth';
import { COOKIE_SESSION_TOKEN } from '../src/api/adminHttp';
import type { AdminDisputesClient } from '../src/api/adminDisputes';
import type { AdminReportsClient } from '../src/api/adminReports';

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

function makeSession(internalRole: 'moderator' | 'super_admin'): AdminAuthSession {
  return {
    accessToken: COOKIE_SESSION_TOKEN,
    expiresIn: 7200,
    sessionExpiresAt: new Date(Date.now() + 7200_000).toISOString(),
    inactivityTimeoutSeconds: 900,
    lastReauthAt: new Date().toISOString(),
    reauthMaxAgeSeconds: 300,
    user: {
      id: `adm_${internalRole}_93`,
      email: `${internalRole}@nrisa.bf`,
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
        id: 'sess_93',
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

describe('Panneau Admin Litiges — Historique et Décisions UI (Étape 9.3)', () => {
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

  it('affiche les litiges commandes/livraisons, ouvre l’historique + chat et enregistre une décision d’arbitrage', async () => {
    const session = makeSession('moderator');
    sessionStorage.setItem('nrisa_admin_session_meta_v2', JSON.stringify(session));

    const reportsClient: AdminReportsClient = {
      list: vi.fn().mockResolvedValue({
        reports: [],
        total: 0,
        limit: 30,
        offset: 0,
        countsByStatus: { open: 0, in_review: 0, resolved: 0, dismissed: 0 },
      }),
      resolve: vi.fn(),
      dismiss: vi.fn(),
    };

    const disputeItem = {
      id: 'dsp_93_1',
      scope: 'order' as const,
      orderId: 'ord_d_1',
      deliveryId: 'del_d_1',
      documentId: 'doc_d_1',
      documentTitle: 'Guide Juridique OHADA',
      category: 'damaged_document',
      reason: 'Couverture déchirée à la réception',
      details: null,
      status: 'open' as const,
      decisionOutcome: null,
      refundId: null,
      resolutionNote: null,
      resolvedBy: null,
      reporter: { id: 'u1', fullName: 'Sali Acheteuse', phone: '+22670330001', role: 'buyer' },
      order: {
        id: 'ord_d_1',
        status: 'disputed',
        totalAmount: 9000,
        currency: 'XOF',
        buyer: { id: 'u1', fullName: 'Sali Acheteuse', phone: '+22670330001' },
        seller: { id: 'u2', fullName: 'Ibrahim Vendeur', phone: '+22670330002' },
      },
      delivery: {
        id: 'del_d_1',
        status: 'arrived',
        courierId: 'u3',
        courierName: 'Issa Livreur',
        incidentNote: 'Couverture abîmée',
      },
      eventsCount: 1,
      createdAt: '2026-12-07 18:00:00',
      updatedAt: '2026-12-07 18:05:00',
    };

    const disputesClient: AdminDisputesClient = {
      list: vi.fn().mockResolvedValue({
        disputes: [disputeItem],
        total: 1,
        limit: 30,
        offset: 0,
        countsByStatus: { open: 1, in_review: 0, resolved: 0, dismissed: 0 },
      }),
      getDetail: vi.fn().mockResolvedValue({
        dispute: disputeItem,
        history: [
          {
            id: 'opened_dsp_93_1',
            eventType: 'opened',
            fromStatus: null,
            toStatus: 'open',
            actorId: 'u1',
            actorName: 'Sali Acheteuse',
            actorRole: 'buyer',
            decisionOutcome: null,
            refundAmount: null,
            note: 'Couverture déchirée à la réception',
            createdAt: '2026-12-07 18:00:00',
          },
        ],
        deliveryMessages: [
          {
            id: 'dmsg_1',
            senderRole: 'buyer',
            senderName: 'Sali Acheteuse',
            messageType: 'text',
            body: 'Le livre est arrivé abîmé',
            createdAt: '2026-12-07 17:58:00',
          },
        ],
      }),
      markInReview: vi.fn().mockResolvedValue({
        dispute: { ...disputeItem, status: 'in_review' },
      }),
      addNote: vi.fn().mockResolvedValue({
        eventId: 'dev_1',
        disputeId: 'dsp_93_1',
        note: 'Photos vérifiées par le modérateur',
      }),
      decide: vi.fn().mockResolvedValue({
        dispute: {
          ...disputeItem,
          status: 'resolved',
          decisionOutcome: 'refund_buyer_full',
          resolutionNote: 'Remboursement intégral confirmé',
        },
        decision: {
          outcome: 'refund_buyer_full',
          finalStatus: 'resolved',
          refundAmount: 9000,
          refundId: 'ref_93_1',
        },
      }),
    };

    await act(async () => {
      root.render(
        <App
          authClient={makeAuthClient(session)}
          reportsClient={reportsClient}
          disputesClient={disputesClient}
        />,
      );
    });

    // Ouvrir Signalements & Litiges puis basculer sur l'onglet Litiges
    const navReports = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Signalements'),
    );
    await act(async () => {
      navReports!.click();
    });

    const disputesTab = Array.from(container.querySelectorAll('[role="tab"]')).find((b) =>
      b.textContent?.includes('Litiges commandes'),
    ) as HTMLButtonElement;
    expect(disputesTab).toBeDefined();
    await act(async () => {
      disputesTab.click();
    });

    expect(container.textContent).toContain('Guide Juridique OHADA');
    expect(container.textContent).toContain('Couverture déchirée à la réception');

    // Ouvrir l'historique + échanges livraison + ajouter une note
    const historyBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Historique'),
    );
    await act(async () => {
      historyBtn!.click();
    });
    expect(container.textContent).toContain('Le livre est arrivé abîmé');

    const noteInput = container.querySelector('[role="dialog"] input') as HTMLInputElement;
    await act(async () => {
      setNativeInputValue(noteInput, 'Photos vérifiées par le modérateur');
    });
    const addNoteBtn = container.querySelector('[role="dialog"] button[type="submit"]') as HTMLButtonElement;
    await act(async () => {
      addNoteBtn.click();
    });
    expect(disputesClient.addNote).toHaveBeenCalledWith(
      session.accessToken,
      'dsp_93_1',
      'Photos vérifiées par le modérateur',
    );

    const closeBtn = Array.from(container.querySelectorAll('[role="dialog"] button')).find(
      (b) => b.textContent?.trim() === 'Fermer',
    ) as HTMLButtonElement;
    await act(async () => {
      closeBtn.click();
    });

    // Arbitrer le litige
    const decideBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Arbitrer'),
    );
    await act(async () => {
      decideBtn!.click();
    });
    const decideInput = container.querySelector('[role="dialog"] input') as HTMLInputElement;
    await act(async () => {
      setNativeInputValue(decideInput, 'Remboursement intégral confirmé');
    });
    const confirmBtn = container.querySelector('[role="dialog"] button[type="submit"]') as HTMLButtonElement;
    await act(async () => {
      confirmBtn.click();
    });

    expect(disputesClient.decide).toHaveBeenCalledWith(session.accessToken, 'dsp_93_1', {
      outcome: 'refund_buyer_full',
      note: 'Remboursement intégral confirmé',
    });
  });
});
