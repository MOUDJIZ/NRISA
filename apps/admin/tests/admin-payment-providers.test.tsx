import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import App from '../src/App';
import type { AdminAuthClient, AdminAuthSession } from '../src/api/adminAuth';
import { COOKIE_SESSION_TOKEN } from '../src/api/adminHttp';
import type {
  AdminPaymentProvidersClient,
  PaymentProviderConfigView,
  PendingManualPaymentView,
} from '../src/api/adminPaymentProviders';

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
      id: `adm_${internalRole}_ba`,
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
        id: 'sess_ba',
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

function setInputValue(el: HTMLInputElement | HTMLSelectElement, value: string) {
  const proto =
    el instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
  setter?.call(el, value);
  el.dispatchEvent(new Event('input', { bubbles: true }));
  el.dispatchEvent(new Event('change', { bubbles: true }));
}

describe('Panneau Admin API Paiements & Validation Manuelle (Bloc A)', () => {
  let container: HTMLDivElement;
  let root: Root | null = null;

  beforeEach(() => {
    window.sessionStorage.clear();
    container = document.createElement('div');
    document.body.appendChild(container);
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(
        JSON.stringify({
          app: 'NRISA',
          defaultCountry: 'BF',
          defaultCurrency: 'XOF',
          defaultLocale: 'fr',
          apiVersion: 'v1',
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      ),
    );
  });

  afterEach(async () => {
    if (root) {
      await act(async () => {
        root?.unmount();
      });
      root = null;
    }
    container.remove();
    vi.restoreAllMocks();
  });

  it('permet au Super-admin de configurer LigdiCash, tester la connexion et valider un paiement manuel', async () => {
    const session = makeSession('super_admin');
    window.sessionStorage.setItem('nrisa_admin_session_meta_v2', JSON.stringify(session));

    let currentConfig: PaymentProviderConfigView = {
      configured: false,
      id: 'pp_default',
      providerCode: 'sandbox',
      displayName: 'Bac à sable NRISA (Tests)',
      mode: 'sandbox',
      isActive: true,
      baseUrl: 'https://checkout.sandbox.nrisa.app',
      publicKey: '',
      hasApiSecret: false,
      apiSecretHint: null,
      hasWebhookSecret: false,
      webhookSecretHint: null,
      callbackUrl: '',
      supportedMethods: ['mobile_money', 'card'],
      manualMoneyPolicy: {
        requireManualPaymentApproval: true,
        enforceManualWithdrawals: true,
        disableAutoRenewSubscriptions: true,
      },
      lastTestedAt: null,
      lastTestStatus: null,
      lastTestMessage: null,
      updatedBy: null,
      updatedAt: null,
    };

    let pendingList: PendingManualPaymentView[] = [
      {
        id: 'pay_manual_1',
        userId: 'usr_1',
        userFullName: 'Aminata Client',
        userPhone: '+22670001122',
        userEmail: 'aminata@nrisa.bf',
        purpose: 'wallet_topup',
        paymentMethod: 'mobile_money',
        providerName: 'ligdicash',
        providerReference: 'ligdi_ref_1',
        amount: 10000,
        feeAmount: 150,
        totalCharged: 10150,
        currency: 'XOF',
        status: 'pending',
        manualApprovalStatus: 'awaiting_admin',
        webhookConfirmedAt: '2026-12-08T19:00:00Z',
        createdAt: '2026-12-08T18:55:00Z',
        expiresAt: '2026-12-08T19:25:00Z',
      },
    ];

    const paymentProvidersClient: AdminPaymentProvidersClient = {
      getConfig: vi.fn().mockImplementation(async () => ({
        config: currentConfig,
        catalog: [
          {
            code: 'ligdicash',
            name: 'LigdiCash',
            region: 'Burkina Faso & UEMOA',
            defaultBaseUrl: 'https://app.ligdicash.com/pay/v01',
            supportedMethods: ['mobile_money', 'card'],
            setupSummary: 'Clés LigdiCash',
          },
          {
            code: 'sandbox',
            name: 'Bac à sable NRISA (Tests)',
            region: 'Développement',
            defaultBaseUrl: 'https://checkout.sandbox.nrisa.app',
            supportedMethods: ['mobile_money', 'card'],
            setupSummary: 'Simulateur',
          },
        ],
      })),
      updateConfig: vi.fn().mockImplementation(async (_token, payload) => {
        currentConfig = {
          ...currentConfig,
          configured: true,
          providerCode: payload.providerCode,
          displayName: payload.displayName ?? 'LigdiCash',
          baseUrl: payload.baseUrl,
          publicKey: payload.publicKey,
          hasApiSecret: Boolean(payload.apiSecret),
          apiSecretHint: '••••4321',
          hasWebhookSecret: Boolean(payload.webhookSecret),
          webhookSecretHint: '••••026!',
        };
        return { config: currentConfig };
      }),
      testConnection: vi.fn().mockResolvedValue({
        result: {
          ok: true,
          status: 'ok',
          message: 'Configuration LigdiCash valide.',
          testedAt: '2026-12-08T19:30:00Z',
        },
      }),
      listPendingPayments: vi.fn().mockImplementation(async () => ({ payments: pendingList })),
      approvePendingPayment: vi.fn().mockImplementation(async (_token, txId) => {
        pendingList = pendingList.filter((p) => p.id !== txId);
        return { approval: { transactionId: txId, status: 'succeeded', balanceAfter: 10000 } };
      }),
      rejectPendingPayment: vi.fn(),
    };

    root = createRoot(container);
    await act(async () => {
      root!.render(
        <App
          authClient={makeAuthClient(session)}
          paymentProvidersClient={paymentProvidersClient}
        />,
      );
    });
    await act(async () => {
      await Promise.resolve();
    });

    const navBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('API Paiements'),
    );
    expect(navBtn).toBeTruthy();

    await act(async () => {
      navBtn!.click();
    });
    await act(async () => {
      await Promise.resolve();
    });

    expect(container.textContent).toContain('Zéro opération automatique sur l');
    expect(container.textContent).toContain('Aminata Client');

    // Sélectionner LigdiCash et enregistrer
    const providerSelect = container.querySelector('select') as HTMLSelectElement;
    await act(async () => {
      setInputValue(providerSelect, 'ligdicash');
    });

    const saveBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Enregistrer la configuration'),
    );
    await act(async () => {
      saveBtn!.click();
    });
    await act(async () => {
      await Promise.resolve();
    });

    expect(paymentProvidersClient.updateConfig).toHaveBeenCalledWith(
      session.accessToken,
      expect.objectContaining({
        providerCode: 'ligdicash',
        requireManualPaymentApproval: true,
        enforceManualWithdrawals: true,
        disableAutoRenewSubscriptions: true,
      }),
    );

    // Valider manuellement le paiement en attente
    const approveBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Valider et créditer'),
    );
    await act(async () => {
      approveBtn!.click();
    });
    await act(async () => {
      await Promise.resolve();
    });

    expect(paymentProvidersClient.approvePendingPayment).toHaveBeenCalledWith(
      session.accessToken,
      'pay_manual_1',
      undefined,
    );
    expect(container.textContent).toContain('Aucun paiement en attente');
  });

  it('restreint l’accès pour un modérateur (RBAC)', async () => {
    const session = makeSession('moderator');
    window.sessionStorage.setItem('nrisa_admin_session_meta_v2', JSON.stringify(session));

    root = createRoot(container);
    await act(async () => {
      root!.render(<App authClient={makeAuthClient(session)} />);
    });
    await act(async () => {
      await Promise.resolve();
    });

    const navBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('API Paiements'),
    );
    await act(async () => {
      navBtn!.click();
    });

    expect(container.textContent).toContain('Accès restreint');
  });
});
