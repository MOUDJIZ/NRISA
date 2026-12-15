import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import App from '../src/App';
import type { AdminAuthClient, AdminAuthSession } from '../src/api/adminAuth';
import type { AdminFinanceClient } from '../src/api/adminFinance';

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

function makeSession(internalRole: 'super_admin' | 'moderator' | 'finance'): AdminAuthSession {
  return {
    accessToken: `admin-jwt-92-${internalRole}`,
    expiresIn: 7200,
    sessionExpiresAt: new Date(Date.now() + 7200_000).toISOString(),
    inactivityTimeoutSeconds: 900,
    lastReauthAt: new Date().toISOString(),
    reauthMaxAgeSeconds: 300,
    user: {
      id: `adm_${internalRole}_92`,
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
        id: 'sess_92',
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

function makeFinanceClient(): AdminFinanceClient {
  return {
    getSummary: vi.fn().mockResolvedValue({
      currency: 'XOF',
      period: { from: null, to: null },
      commissionRates: { physicalPercent: 10, subscriptionPercent: 20, deliveryPercent: 15 },
      commissions: {
        physicalSalesAmount: 1000,
        physicalOrdersCount: 1,
        physicalGrossVolume: 11000,
        deliveryAmount: 150,
        deliveriesCount: 1,
        deliveryFeesTotal: 1000,
        courierPayoutsTotal: 850,
        subscriptionAmount: 4000,
        subscriptionCyclesCount: 1,
        subscriptionGrossPool: 20000,
        subscriptionDistributedToSellers: 16000,
        totalCommissions: 5150,
      },
      ledgerByType: {
        topup: { count: 1, amount: 20000 },
        payment: { count: 1, amount: 11000 },
        earning: { count: 2, amount: 9850 },
        withdrawal: { count: 1, amount: 5000 },
        refund: { count: 1, amount: 2500 },
        commission: { count: 0, amount: 0 },
      },
      aggregator: {
        succeededCount: 1,
        succeededAmount: 20000,
        succeededFees: 300,
        pendingCount: 0,
        failedCount: 1,
      },
      withdrawals: {
        pendingCount: 1,
        pendingAmount: 5000,
        completedCount: 0,
        completedAmount: 0,
        rejectedCount: 0,
      },
      refunds: { totalCount: 1, totalAmount: 2500 },
      ledgerHealth: {
        valid: true,
        walletsChecked: 3,
        invalidWallets: 0,
        totalNetBalance: 16350,
        totalCredits: 32350,
        totalDebits: 16000,
        entriesCount: 6,
        withdrawalsConsistent: true,
        refundsConsistent: true,
        issues: [],
      },
    }),
    listTransactions: vi.fn().mockResolvedValue({
      transactions: [
        {
          id: 'le_f_1',
          walletId: 'w_f_buyer',
          user: { id: 'u_f_buyer', fullName: 'Koffi Client', phone: '+22670220001', email: null },
          entryType: 'topup',
          direction: 'credit',
          amount: 20000,
          currency: 'XOF',
          referenceType: 'payment_transaction',
          referenceId: 'ptx_f_1',
          metadata: {},
          createdAt: '2026-12-07 18:00:00',
        },
      ],
      total: 1,
      limit: 30,
      offset: 0,
    }),
    exportTransactionsCsv: vi
      .fn()
      .mockResolvedValue('id,created_at,user_id\nle_f_1,2026-12-07,u_f_buyer\n'),
    listPaymentTransactions: vi.fn().mockResolvedValue({
      paymentTransactions: [
        {
          id: 'ptx_f_1',
          user: { id: 'u_f_buyer', fullName: 'Koffi Client', phone: '+22670220001' },
          purpose: 'wallet_topup',
          paymentMethod: 'mobile_money',
          providerName: 'nrisa_agg',
          providerReference: 'AGG-MM-001',
          countryCode: 'BF',
          currency: 'XOF',
          amount: 20000,
          feeAmount: 300,
          totalCharged: 20300,
          status: 'succeeded',
          failureReason: null,
          ledgerEntryId: 'le_f_1',
          completedAt: '2026-12-07 18:01:00',
          createdAt: '2026-12-07 18:00:00',
        },
      ],
      total: 1,
      limit: 30,
      offset: 0,
      countsByStatus: { pending: 0, succeeded: 1, failed: 1, cancelled: 0, expired: 0 },
    }),
    getCommissions: vi.fn().mockResolvedValue({
      currency: 'XOF',
      rates: { physicalPercent: 10, subscriptionPercent: 20, deliveryPercent: 15 },
      totals: { physicalSales: 1000, deliveries: 150, subscriptions: 4000, grandTotal: 5150 },
      recentPhysicalCommissions: [
        {
          orderId: 'ord_f_1',
          status: 'delivered',
          documentTitle: 'Traité de Comptabilité',
          sellerName: 'Fanta Vendeuse',
          subtotalAmount: 10000,
          totalAmount: 11000,
          commissionAmount: 1000,
          currency: 'XOF',
          createdAt: '2026-12-07 18:00:00',
        },
      ],
      recentDeliveryCommissions: [
        {
          deliveryId: 'del_f_1',
          orderId: 'ord_f_1',
          courierName: 'Benoit Livreur',
          deliveryFee: 1000,
          courierPayout: 850,
          commissionAmount: 150,
          currency: 'XOF',
          deliveredAt: '2026-12-07 18:30:00',
        },
      ],
      recentSubscriptionCycles: [
        {
          id: 'cyc_f_1',
          periodKey: '2026-12',
          payoutCycle: 'monthly',
          allocationMode: 'pages_read',
          currency: 'XOF',
          grossPoolAmount: 20000,
          commissionPercent: 20,
          commissionAmount: 4000,
          distributedAmount: 16000,
          eligibleSellersCount: 3,
          status: 'completed',
          createdAt: '2026-12-07 19:00:00',
        },
      ],
    }),
  };
}

describe('Panneau Admin Finances — Étape 9.2 (Transactions, Commissions, Export CSV)', () => {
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
    if (!URL.createObjectURL) {
      URL.createObjectURL = vi.fn(() => 'blob:test-csv');
    }
    if (!URL.revokeObjectURL) {
      URL.revokeObjectURL = vi.fn();
    }
  });

  afterEach(async () => {
    await act(async () => {
      root.unmount();
    });
    container.remove();
    vi.unstubAllGlobals();
  });

  it('refuse l’accès Finances au rôle modérateur', async () => {
    const modSession = makeSession('moderator');
    sessionStorage.setItem('nrisa_admin_session_meta_v2', JSON.stringify(modSession));
    const financeClient = makeFinanceClient();

    await act(async () => {
      root.render(<App authClient={makeAuthClient(modSession)} financeClient={financeClient} />);
    });

    const financeNav = Array.from(container.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === 'Finances',
    );
    expect(financeNav).toBeDefined();
    await act(async () => {
      financeNav!.click();
    });

    expect(container.textContent).toContain("Accès réservé à l'équipe Finance");
    expect(financeClient.getSummary).not.toHaveBeenCalled();
  });

  it('affiche les commissions, le registre, les paiements agrégateur et permet l’export CSV pour Finance', async () => {
    const finSession = makeSession('finance');
    sessionStorage.setItem('nrisa_admin_session_meta_v2', JSON.stringify(finSession));
    const financeClient = makeFinanceClient();

    await act(async () => {
      root.render(<App authClient={makeAuthClient(finSession)} financeClient={financeClient} />);
    });

    const financeNav = Array.from(container.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === 'Finances',
    );
    await act(async () => {
      financeNav!.click();
    });

    expect(container.textContent).toContain('Commissions perçues par la plateforme');
    expect(container.textContent).toContain('Koffi Client');
    expect(container.textContent).toContain('Sain (3 portefeuilles');

    // Export CSV
    const exportBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Exporter CSV'),
    );
    expect(exportBtn).toBeDefined();
    await act(async () => {
      exportBtn!.click();
    });
    expect(financeClient.exportTransactionsCsv).toHaveBeenCalled();

    // Onglet Paiements agrégateur
    const aggTab = Array.from(container.querySelectorAll('[role="tab"]')).find((b) =>
      b.textContent?.includes('Paiements agrégateur'),
    ) as HTMLButtonElement;
    await act(async () => {
      aggTab.click();
    });
    expect(container.textContent).toContain('AGG-MM-001');

    // Onglet Détail commissions
    const comTab = Array.from(container.querySelectorAll('[role="tab"]')).find((b) =>
      b.textContent?.includes('Détail commissions'),
    ) as HTMLButtonElement;
    await act(async () => {
      comTab.click();
    });
    expect(container.textContent).toContain('Traité de Comptabilité');
    expect(container.textContent).toContain('Benoit Livreur');
    expect(container.textContent).toContain('Période 2026-12');
  });
});
