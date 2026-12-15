import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import App from '../src/App';
import { type AdminAuthClient, type AdminAuthSession } from '../src/api/adminAuth';
import { COOKIE_SESSION_TOKEN } from '../src/api/adminHttp';
import type {
  AdminRefundItem,
  AdminRefundsClient,
  AdminRefundsResponse,
} from '../src/api/adminRefunds';

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

function makeSession(internalRole: 'moderator' | 'finance'): AdminAuthSession {
  return {
    accessToken: COOKIE_SESSION_TOKEN,
    expiresIn: 7200,
    sessionExpiresAt: new Date(Date.now() + 7200_000).toISOString(),
    inactivityTimeoutSeconds: 900,
    lastReauthAt: new Date().toISOString(),
    reauthMaxAgeSeconds: 300,
    user: {
      id: `adm_${internalRole}_57`,
      email: `${internalRole}@nrisa.bf`,
      fullName: internalRole === 'finance' ? 'Salimata Finance' : 'Ousmane Mod',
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
        id: 'sess_57',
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

describe('Panneau Admin — Remboursements Finance (Étape 5.7)', () => {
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

  it('refuse l’accès aux remboursements au rôle modérateur', async () => {
    const session = makeSession('moderator');
    sessionStorage.setItem('nrisa_admin_session_meta_v2', JSON.stringify(session));

    const refundsClient: AdminRefundsClient = {
      list: vi.fn(),
      issue: vi.fn(),
    };

    await act(async () => {
      root.render(<App authClient={makeAuthClient(session)} refundsClient={refundsClient} />);
    });

    const navBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Remboursements'),
    );
    expect(navBtn).toBeDefined();

    await act(async () => {
      navBtn!.click();
    });

    expect(container.textContent).toContain("Accès réservé à l'équipe Finance");
    expect(refundsClient.list).not.toHaveBeenCalled();
  });

  it('permet au rôle Finance d’émettre un remboursement dans le portefeuille client', async () => {
    const session = makeSession('finance');
    sessionStorage.setItem('nrisa_admin_session_meta_v2', JSON.stringify(session));

    const refundItem: AdminRefundItem = {
      id: 'rfd_1',
      userId: 'usr_cli_57',
      walletId: 'wlt_cli_57',
      sourceType: 'dispute',
      sourceId: 'dsp_57',
      originalLedgerEntryId: null,
      amount: 5000,
      currency: 'XOF',
      reason: 'Litige résolu en faveur du client',
      status: 'completed',
      refundLedgerEntryId: 'ldg_rfd_1',
      issuedBy: session.user.id,
      createdAt: '2026-12-04 14:30:00',
      userFullName: 'Fatou Cliente',
      userEmail: 'fatou@nrisa.bf',
      userPhone: '+22670000057',
    };

    const emptyRes: AdminRefundsResponse = {
      refunds: [],
      total: 0,
      limit: 30,
      offset: 0,
      hasMore: false,
      summary: { totalCount: 0, totalAmount: 0 },
    };

    const populatedRes: AdminRefundsResponse = {
      refunds: [refundItem],
      total: 1,
      limit: 30,
      offset: 0,
      hasMore: false,
      summary: { totalCount: 1, totalAmount: 5000 },
    };

    const refundsClient: AdminRefundsClient = {
      list: vi.fn().mockResolvedValueOnce(emptyRes).mockResolvedValue(populatedRes),
      issue: vi.fn().mockResolvedValue({
        refund: refundItem,
        duplicate: false,
        balanceAfter: 12000,
      }),
    };

    await act(async () => {
      root.render(<App authClient={makeAuthClient(session)} refundsClient={refundsClient} />);
    });

    const navBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Remboursements'),
    );
    await act(async () => {
      navBtn!.click();
    });

    const inputs = Array.from(container.querySelectorAll('input'));
    await act(async () => {
      setNativeInputValue(inputs[0]!, 'usr_cli_57');
      setNativeInputValue(inputs[1]!, '5000');
      setNativeInputValue(inputs[2]!, 'dsp_57');
      setNativeInputValue(inputs[4]!, 'Litige résolu en faveur du client');
    });

    const submitBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Créditer le remboursement'),
    );
    expect(submitBtn).toBeDefined();

    await act(async () => {
      submitBtn!.click();
    });

    expect(refundsClient.issue).toHaveBeenCalledWith(session.accessToken, {
      userId: 'usr_cli_57',
      amount: 5000,
      sourceType: 'dispute',
      sourceId: 'dsp_57',
      reason: 'Litige résolu en faveur du client',
    });
    expect(container.textContent).toContain('Remboursement de 5000 XOF crédité');
    expect(container.textContent).toContain('Fatou Cliente');
  });
});
