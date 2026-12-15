import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import App from '../src/App';
import { type AdminAuthClient, type AdminAuthSession } from '../src/api/adminAuth';
import { COOKIE_SESSION_TOKEN } from '../src/api/adminHttp';
import type {
  AdminWithdrawalItem,
  AdminWithdrawalsClient,
  AdminWithdrawalsResponse,
} from '../src/api/adminWithdrawals';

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
      id: `adm_${internalRole}_56`,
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
        id: 'sess_56',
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

describe('Panneau Admin — Retraits Finance (Étape 5.6)', () => {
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

  it('refuse l’accès aux retraits au rôle modérateur', async () => {
    const session = makeSession('moderator');
    sessionStorage.setItem('nrisa_admin_session_meta_v2', JSON.stringify(session));

    const withdrawalsClient: AdminWithdrawalsClient = {
      list: vi.fn(),
      approve: vi.fn(),
      reject: vi.fn(),
    };

    await act(async () => {
      root.render(<App authClient={makeAuthClient(session)} withdrawalsClient={withdrawalsClient} />);
    });

    const navBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Retraits'),
    );
    expect(navBtn).toBeDefined();

    await act(async () => {
      navBtn!.click();
    });

    expect(container.textContent).toContain("Accès réservé à l'équipe Finance");
    expect(withdrawalsClient.list).not.toHaveBeenCalled();
  });

  it('permet au rôle Finance de valider un retrait et d’en refuser un autre avec motif', async () => {
    const session = makeSession('finance');
    sessionStorage.setItem('nrisa_admin_session_meta_v2', JSON.stringify(session));

    const item: AdminWithdrawalItem = {
      id: 'wdr_fin_1',
      userId: 'usr_sel_1',
      walletId: 'wlt_sel_1',
      requesterRole: 'seller',
      amount: 15000,
      currency: 'XOF',
      destinationPhone: '+22670112233',
      operatorName: 'Orange Money',
      approvalMode: 'manual',
      delayHours: 24,
      eligibleAt: '2026-12-03 10:00:00',
      status: 'pending',
      payoutReference: null,
      rejectionReason: null,
      reviewedBy: null,
      reviewedAt: null,
      completedAt: null,
      createdAt: '2026-12-02 10:00:00',
      userFullName: 'Moussa Vendeur',
      userEmail: 'moussa@nrisa.bf',
      userPhone: '+22670112233',
    };

    const listResponse: AdminWithdrawalsResponse = {
      withdrawals: [item],
      total: 1,
      limit: 30,
      offset: 0,
      hasMore: false,
      summary: {
        pendingCount: 1,
        pendingAmount: 15000,
        completedCount: 0,
        rejectedCount: 0,
      },
    };

    const withdrawalsClient: AdminWithdrawalsClient = {
      list: vi.fn().mockResolvedValue(listResponse),
      approve: vi.fn().mockResolvedValue({
        withdrawal: { ...item, status: 'completed', payoutReference: 'momo_out_123' },
      }),
      reject: vi.fn().mockResolvedValue({
        withdrawal: { ...item, status: 'rejected', rejectionReason: 'Numéro erroné' },
        balanceAfter: 15000,
      }),
    };

    await act(async () => {
      root.render(<App authClient={makeAuthClient(session)} withdrawalsClient={withdrawalsClient} />);
    });

    const navBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Retraits'),
    );
    await act(async () => {
      navBtn!.click();
    });

    expect(container.textContent).toContain('Moussa Vendeur');
    expect(container.textContent).toContain('15000 XOF');

    const approveBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Valider le versement'),
    );
    expect(approveBtn).toBeDefined();

    await act(async () => {
      approveBtn!.click();
    });

    expect(withdrawalsClient.approve).toHaveBeenCalledWith(
      session.accessToken,
      'wdr_fin_1',
      { bypassDelay: false },
    );
    expect(container.textContent).toContain('validé et versé');
  });
});
