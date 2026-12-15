import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import App from '../src/App';
import type { AdminAuthClient, AdminAuthSession } from '../src/api/adminAuth';
import { COOKIE_SESSION_TOKEN } from '../src/api/adminHttp';
import type { AdminDeliveriesClient } from '../src/api/adminDeliveries';
import type { AdminOrdersClient } from '../src/api/adminOrders';
import type { AdminPlansClient } from '../src/api/adminPlans';
import type { AdminSubscriptionsClient } from '../src/api/adminSubscriptions';
import type { AdminUsersClient } from '../src/api/adminUsers';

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
      id: `adm_${internalRole}_91`,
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
        id: 'sess_91',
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

describe('Panneau Admin Complet — Étape 9.1 (Utilisateurs, Commandes, Carte Livraisons, Abonnés)', () => {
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

  it('permet au Super-admin de consulter et suspendre un utilisateur, et bloque Finance', async () => {
    const finSession = makeSession('finance');
    sessionStorage.setItem('nrisa_admin_session_meta_v2', JSON.stringify(finSession));

    const usersClient: AdminUsersClient = {
      list: vi.fn().mockResolvedValue({
        users: [
          {
            id: 'u_buyer_1',
            fullName: 'Aminata Client',
            email: 'buyer1@nrisa.bf',
            phone: '+22670110001',
            roles: ['client'],
            adminInternalRole: null,
            countryCode: 'BF',
            preferredLocale: 'fr',
            status: 'active',
            phoneVerified: true,
            totpEnabled: false,
            failedLoginAttempts: 0,
            lockedUntil: null,
            wallet: { balance: 10000, currency: 'XOF', status: 'active' },
            ordersCount: 2,
            documentsCount: 0,
            activeSubscriptionStatus: 'active',
            courierOnline: false,
            createdAt: '2026-12-01 10:00:00',
            updatedAt: '2026-12-07 10:00:00',
          },
        ],
        total: 1,
        limit: 30,
        offset: 0,
        countsByStatus: { active: 1, suspended: 0, deleted: 0 },
        countsByRole: { client: 1, seller: 0, courier: 0, admin: 0 },
      }),
      getDetail: vi.fn(),
      suspend: vi.fn().mockResolvedValue({ user: { id: 'u_buyer_1', status: 'suspended' } }),
      reactivate: vi.fn(),
      updateRoles: vi.fn(),
    };

    await act(async () => {
      root.render(<App authClient={makeAuthClient(finSession)} usersClient={usersClient} />);
    });

    const usersNav = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Utilisateurs'),
    );
    await act(async () => {
      usersNav!.click();
    });
    expect(container.textContent).toContain('Accès réservé Super-admin et Modérateur');
    expect(usersClient.list).not.toHaveBeenCalled();

    // Bascule en Super-admin
    const superSession = makeSession('super_admin');
    sessionStorage.setItem('nrisa_admin_session_meta_v2', JSON.stringify(superSession));

    await act(async () => {
      root.unmount();
      root = createRoot(container);
      root.render(<App authClient={makeAuthClient(superSession)} usersClient={usersClient} />);
    });

    const usersNavSuper = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Utilisateurs'),
    );
    await act(async () => {
      usersNavSuper!.click();
    });

    expect(container.textContent).toContain('Aminata Client');

    const suspendBtn = Array.from(container.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === 'Suspendre',
    );
    expect(suspendBtn).toBeDefined();
    await act(async () => {
      suspendBtn!.click();
    });

    const dialogInput = container.querySelector('[role="dialog"] input') as HTMLInputElement;
    await act(async () => {
      setNativeInputValue(dialogInput, 'Fraude confirmée sur le compte');
    });

    const confirmBtn = Array.from(container.querySelectorAll('[role="dialog"] button')).find((b) =>
      b.textContent?.includes('Confirmer la suspension'),
    ) as HTMLButtonElement | undefined;
    await act(async () => {
      confirmBtn!.click();
    });

    expect(usersClient.suspend).toHaveBeenCalledWith(
      superSession.accessToken,
      'u_buyer_1',
      'Fraude confirmée sur le compte',
    );
  });

  it('affiche les commandes, la carte des livraisons en direct et les abonnés', async () => {
    const superSession = makeSession('super_admin');
    sessionStorage.setItem('nrisa_admin_session_meta_v2', JSON.stringify(superSession));

    const ordersClient: AdminOrdersClient = {
      list: vi.fn().mockResolvedValue({
        orders: [
          {
            id: 'ord_active_1',
            status: 'in_transit',
            document: { id: 'doc_1', title: 'Code Civil Annoté', category: 'droit' },
            buyer: { id: 'u1', fullName: 'Aminata Client', phone: '+22670110001', email: null },
            seller: { id: 'u2', fullName: 'Moussa Vendeur', phone: '+22670110002' },
            quantity: 1,
            unitPrice: 5000,
            subtotalAmount: 5000,
            deliveryFee: 1000,
            commissionAmount: 500,
            paymentFeeAmount: 0,
            totalAmount: 6000,
            currency: 'XOF',
            paymentMethod: 'wallet',
            deliveryAddress: {
              address: 'Secteur 15',
              city: 'Ouagadougou',
              landmark: null,
              instructions: null,
              recipientName: 'Aminata',
              recipientPhone: '+22670110001',
              latitude: 12.352,
              longitude: -1.511,
              distanceKm: 3.1,
              pricingMode: 'flat',
            },
            delivery: {
              id: 'del_live_1',
              status: 'en_route',
              courierId: 'u3',
              courierName: 'Salif Livreur',
              courierPhone: '+22670110003',
              courierPayout: 850,
              incidentType: null,
            },
            openDisputesCount: 0,
            canCancel: true,
            paidAt: '2026-12-07 18:00:00',
            createdAt: '2026-12-07 18:00:00',
            updatedAt: '2026-12-07 18:10:00',
          },
        ],
        total: 1,
        limit: 30,
        offset: 0,
        countsByStatus: {
          pending_payment: 0,
          paid: 0,
          awaiting_courier: 0,
          courier_assigned: 0,
          picked_up: 0,
          in_transit: 1,
          delivered: 0,
          cancelled: 0,
          disputed: 0,
        },
      }),
      getDetail: vi.fn(),
      cancel: vi.fn(),
    };

    const deliveriesClient: AdminDeliveriesClient = {
      listLive: vi.fn().mockResolvedValue({
        deliveries: [
          {
            deliveryId: 'del_live_1',
            orderId: 'ord_active_1',
            deliveryStatus: 'en_route',
            orderStatus: 'in_transit',
            trackingActive: true,
            documentTitle: 'Code Civil Annoté',
            buyer: { id: 'u1', fullName: 'Aminata Client', phone: '+22670110001' },
            seller: { id: 'u2', fullName: 'Moussa Vendeur' },
            courier: {
              id: 'u3',
              fullName: 'Salif Livreur',
              phone: '+22670110003',
              vehicleType: 'moto',
            },
            deliveryFee: 1000,
            courierPayout: 850,
            currency: 'XOF',
            dropoffAddress: 'Secteur 15',
            dropoffCity: 'Ouagadougou',
            pickupLocation: { latitude: 12.365, longitude: -1.525 },
            dropoffLocation: { latitude: 12.352, longitude: -1.511 },
            livePosition: {
              deliveryId: 'del_live_1',
              courierId: 'u3',
              latitude: 12.36,
              longitude: -1.518,
              heading: 90,
              speedKmh: 28,
              accuracyMeters: 8,
              remainingDistanceKm: 1.4,
              etaMinutes: 4,
              recordedAt: '2026-12-07T20:00:00.000Z',
            },
            trail: [
              { latitude: 12.365, longitude: -1.525, recordedAt: '2026-12-07T19:55:00.000Z' },
              { latitude: 12.36, longitude: -1.518, recordedAt: '2026-12-07T20:00:00.000Z' },
            ],
            subscribers: 1,
            searchRadiusKm: 8,
            dispatchAttempt: 1,
            acceptDeadlineAt: null,
            incidentType: null,
            incidentNote: null,
            acceptedAt: null,
            pickedUpAt: null,
            arrivedAt: null,
            deliveredAt: null,
            createdAt: '2026-12-07 18:00:00',
            updatedAt: '2026-12-07 18:10:00',
          },
          {
            deliveryId: 'del_nocourier_2',
            orderId: 'ord_2',
            deliveryStatus: 'no_courier',
            orderStatus: 'awaiting_courier',
            trackingActive: false,
            documentTitle: 'Manuel Fiscal BF',
            buyer: { id: 'u1', fullName: 'Aminata Client', phone: '+22670110001' },
            seller: { id: 'u2', fullName: 'Moussa Vendeur' },
            courier: null,
            deliveryFee: 1000,
            courierPayout: 850,
            currency: 'XOF',
            dropoffAddress: 'Ouaga 2000',
            dropoffCity: 'Ouagadougou',
            pickupLocation: { latitude: 12.365, longitude: -1.525 },
            dropoffLocation: { latitude: 12.33, longitude: -1.5 },
            livePosition: null,
            trail: [],
            subscribers: 0,
            searchRadiusKm: 12,
            dispatchAttempt: 3,
            acceptDeadlineAt: null,
            incidentType: null,
            incidentNote: null,
            acceptedAt: null,
            pickedUpAt: null,
            arrivedAt: null,
            deliveredAt: null,
            createdAt: '2026-12-07 18:00:00',
            updatedAt: '2026-12-07 18:10:00',
          },
        ],
        onlineCouriers: [
          {
            userId: 'u3',
            fullName: 'Salif Livreur',
            phone: '+22670110003',
            vehicleType: 'moto',
            latitude: 12.36,
            longitude: -1.518,
            locationUpdatedAt: '2026-12-07 18:10:00',
            onlineSince: '2026-12-07 17:00:00',
            activeDeliveryId: 'del_live_1',
          },
        ],
        summary: {
          activeCount: 1,
          searchingCount: 0,
          inProgressCount: 1,
          noCourierCount: 1,
          deliveredTodayCount: 3,
          onlineCouriersCount: 1,
        },
        countsByStatus: { en_route: 1, no_courier: 1 },
        gpsIntervalSec: 10,
        mapCenter: { latitude: 12.3714, longitude: -1.5197 },
      }),
      retrySearch: vi.fn().mockResolvedValue({
        delivery: {
          deliveryId: 'del_nocourier_2',
          orderId: 'ord_2',
          status: 'searching',
          searchRadiusKm: 8,
          acceptDeadlineAt: '2026-12-07 20:10:00',
        },
      }),
    };

    const plansClient: AdminPlansClient = {
      list: vi.fn().mockResolvedValue({
        plans: [],
        total: 0,
        summary: { activeCount: 1, inactiveCount: 0, activeSubscribersTotal: 1 },
      }),
      create: vi.fn(),
      update: vi.fn(),
      setStatus: vi.fn(),
    };

    const subscriptionsClient: AdminSubscriptionsClient = {
      list: vi.fn().mockResolvedValue({
        rules: { graceDays: 3, reminderDaysBefore: 3, autoRenewDefault: true, allowTrial: true },
        counts: { active: 1, grace_period: 0, expired: 0, cancelled: 0 },
        subscriptions: [
          {
            id: 'sub_active_1',
            userId: 'u_buyer_1',
            planId: 'plan_m1',
            planCode: 'NRISA_M1',
            planName: 'Mensuel Standard',
            billingPeriod: 'monthly',
            categoryFilter: null,
            status: 'active',
            autoRenew: true,
            startsAt: '2026-12-01 10:00:00',
            endsAt: '2026-12-31 10:00:00',
            graceEndsAt: null,
            canReadDigital: true,
            inGracePeriod: false,
            userFullName: 'Aminata Client',
            userPhone: '+22670110001',
            userEmail: 'buyer1@nrisa.bf',
          },
        ],
      }),
      runLifecycle: vi.fn(),
      cancel: vi.fn(),
      extend: vi.fn().mockResolvedValue({ subscription: { id: 'sub_active_1', status: 'active' } }),
    };

    await act(async () => {
      root.render(
        <App
          authClient={makeAuthClient(superSession)}
          ordersClient={ordersClient}
          deliveriesClient={deliveriesClient}
          plansClient={plansClient}
          subscriptionsClient={subscriptionsClient}
        />,
      );
    });

    // 1. Section Commandes
    const ordersNav = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Commandes'),
    );
    await act(async () => {
      ordersNav!.click();
    });
    expect(container.textContent).toContain('Code Civil Annoté');
    expect(container.textContent).toContain('Salif Livreur');

    // 2. Section Livraisons en direct sur carte
    const liveNav = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Livraisons en direct'),
    );
    await act(async () => {
      liveNav!.click();
    });
    const svgMap = container.querySelector('svg[aria-label="Carte des livraisons en direct"]');
    expect(svgMap).not.toBeNull();
    expect(container.textContent).toContain('ETA 4 min');

    const retryBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Relancer la recherche'),
    );
    expect(retryBtn).toBeDefined();
    await act(async () => {
      retryBtn!.click();
    });
    expect(deliveriesClient.retrySearch).toHaveBeenCalledWith(
      superSession.accessToken,
      'del_nocourier_2',
    );

    // 3. Section Abonnements -> onglet Abonnés
    const plansNav = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Abonnements'),
    );
    await act(async () => {
      plansNav!.click();
    });

    const subscribersTab = Array.from(container.querySelectorAll('[role="tab"]')).find((b) =>
      b.textContent?.includes('Abonnés'),
    ) as HTMLButtonElement;
    expect(subscribersTab).toBeDefined();
    await act(async () => {
      subscribersTab.click();
    });

    expect(container.textContent).toContain('Aminata Client — Mensuel Standard');
    expect(subscriptionsClient.list).toHaveBeenCalled();
  });
});
