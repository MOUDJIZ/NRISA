import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import App from '../src/App';
import type { AdminAuthClient, AdminAuthSession } from '../src/api/adminAuth';
import { COOKIE_SESSION_TOKEN } from '../src/api/adminHttp';
import type { AdminStatsClient } from '../src/api/adminStats';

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
      id: `adm_${internalRole}_95`,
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
        id: 'sess_95',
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

function makeStatsClient(): AdminStatsClient {
  return {
    getOverview: vi.fn().mockResolvedValue({
      currency: 'XOF',
      period: {
        days: 30,
        from: '2026-11-07T00:00:00.000Z',
        to: '2026-12-07T00:00:00.000Z',
        countryCode: null,
      },
      sales: {
        totalOrders: 2,
        paidOrdersCount: 1,
        deliveredOrdersCount: 1,
        cancelledOrdersCount: 1,
        unitsSold: 2,
        grossSalesAmount: 13000,
        averageOrderValue: 13000,
        topDocuments: [
          {
            id: 'doc_s_phys',
            title: 'Code du Travail BF',
            category: 'droit',
            ordersCount: 1,
            unitsSold: 2,
            revenueAmount: 13000,
          },
        ],
        topSellers: [
          {
            id: 'u_s_seller',
            fullName: 'Vendeur Stats',
            ordersCount: 1,
            revenueAmount: 13000,
            commissionAmount: 1200,
          },
        ],
      },
      subscriptions: {
        activeCount: 1,
        gracePeriodCount: 1,
        activeTotalWithGrace: 2,
        expiredCount: 0,
        cancelledCount: 0,
        newInPeriodCount: 2,
        autoRenewRatePercent: 50,
        readingEventsCount: 1,
        pagesReadInPeriod: 25,
        plansBreakdown: [
          {
            id: 'plan_s_1',
            code: 'NRISA_S1',
            name: 'Mensuel Pro',
            priceAmount: 3000,
            currency: 'XOF',
            activeCount: 2,
          },
        ],
      },
      deliveries: {
        totalCount: 2,
        deliveredCount: 1,
        inProgressCount: 0,
        noCourierCount: 0,
        cancelledCount: 1,
        completionRatePercent: 50,
        averageDeliveryMinutes: 30,
        activeCouriersOnlineCount: 1,
        deliveryFeesTotal: 1000,
        courierPayoutsTotal: 850,
      },
      revenue: {
        physicalSalesGross: 13000,
        physicalCommissions: 1200,
        deliveryCommissions: 150,
        subscriptionGrossPool: 15000,
        subscriptionCommissions: 3000,
        subscriptionDistributedToSellers: 12000,
        totalPlatformRevenue: 4350,
        totalGrossMerchandiseVolume: 28000,
        refundsCount: 0,
        refundsTotal: 0,
        withdrawalsCompletedCount: 0,
        withdrawalsCompletedTotal: 0,
      },
      dailySeries: [
        {
          date: '2026-12-06',
          ordersCount: 1,
          salesAmount: 6000,
          deliveredCount: 1,
          newSubscriptionsCount: 1,
          commissionsAmount: 750,
        },
        {
          date: '2026-12-07',
          ordersCount: 1,
          salesAmount: 13000,
          deliveredCount: 1,
          newSubscriptionsCount: 1,
          commissionsAmount: 1350,
        },
      ],
    }),
    exportReport: vi.fn().mockResolvedValue('section,indicateur,valeur,unite\n'),
  };
}

describe('Panneau Admin Statistiques & Export UI (Étape 9.5)', () => {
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
      URL.createObjectURL = vi.fn(() => 'blob:stats-export');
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

  it('refuse l’accès Statistiques au rôle modérateur', async () => {
    const modSession = makeSession('moderator');
    sessionStorage.setItem('nrisa_admin_session_meta_v2', JSON.stringify(modSession));
    const statsClient = makeStatsClient();

    await act(async () => {
      root.render(<App authClient={makeAuthClient(modSession)} statsClient={statsClient} />);
    });

    const navBtn = Array.from(container.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === 'Statistiques',
    );
    expect(navBtn).toBeDefined();
    await act(async () => {
      navBtn!.click();
    });

    expect(container.textContent).toContain('Accès réservé Super-admin et Finance');
    expect(statsClient.getOverview).not.toHaveBeenCalled();
  });

  it('affiche les 4 sections de KPI, le graphique SVG et exporte en CSV et JSON pour Finance', async () => {
    const finSession = makeSession('finance');
    sessionStorage.setItem('nrisa_admin_session_meta_v2', JSON.stringify(finSession));
    const statsClient = makeStatsClient();

    await act(async () => {
      root.render(<App authClient={makeAuthClient(finSession)} statsClient={statsClient} />);
    });

    const navBtn = Array.from(container.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === 'Statistiques',
    );
    await act(async () => {
      navBtn!.click();
    });

    expect(container.textContent).toContain('Code du Travail BF');
    expect(container.textContent).toContain('Mensuel Pro');
    expect(container.textContent).toContain('30 min');
    expect(container.querySelector('svg[aria-label="Graphique quotidien des ventes"]')).not.toBeNull();

    const csvBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Exporter CSV'),
    );
    await act(async () => {
      csvBtn!.click();
    });
    expect(statsClient.exportReport).toHaveBeenCalledWith(finSession.accessToken, {
      format: 'csv',
      days: 30,
    });

    const jsonBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Exporter JSON'),
    );
    await act(async () => {
      jsonBtn!.click();
    });
    expect(statsClient.exportReport).toHaveBeenCalledWith(finSession.accessToken, {
      format: 'json',
      days: 30,
    });
  });
});
