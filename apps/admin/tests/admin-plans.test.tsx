import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import App from '../src/App';
import { type AdminAuthClient, type AdminAuthSession } from '../src/api/adminAuth';
import { COOKIE_SESSION_TOKEN } from '../src/api/adminHttp';
import type {
  AdminPlansClient,
  AdminPlansResponse,
  AdminSubscriptionPlan,
} from '../src/api/adminPlans';

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

function makeSession(internalRole: 'super_admin' | 'moderator'): AdminAuthSession {
  return {
    accessToken: COOKIE_SESSION_TOKEN,
    expiresIn: 7200,
    sessionExpiresAt: new Date(Date.now() + 7200_000).toISOString(),
    inactivityTimeoutSeconds: 900,
    lastReauthAt: new Date().toISOString(),
    reauthMaxAgeSeconds: 300,
    user: {
      id: `adm_${internalRole}_61`,
      email: `${internalRole}@nrisa.bf`,
      fullName: internalRole === 'super_admin' ? 'Kader SuperAdmin' : 'Ousmane Mod',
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
        id: 'sess_61',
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

describe('Panneau Admin — Formules d’abonnement (Étape 6.1)', () => {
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

  it('refuse l’accès aux formules au rôle modérateur', async () => {
    const session = makeSession('moderator');
    sessionStorage.setItem('nrisa_admin_session_meta_v2', JSON.stringify(session));

    const plansClient: AdminPlansClient = {
      list: vi.fn(),
      create: vi.fn(),
      update: vi.fn(),
      setStatus: vi.fn(),
    };

    await act(async () => {
      root.render(<App authClient={makeAuthClient(session)} plansClient={plansClient} />);
    });

    const navBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Abonnements'),
    );
    expect(navBtn).toBeDefined();

    await act(async () => {
      navBtn!.click();
    });

    expect(container.textContent).toContain('Accès réservé Super-admin et Finance');
    expect(plansClient.list).not.toHaveBeenCalled();
  });

  it('permet au Super-admin de créer une formule et de désactiver une formule existante', async () => {
    const session = makeSession('super_admin');
    sessionStorage.setItem('nrisa_admin_session_meta_v2', JSON.stringify(session));

    const existingPlan: AdminSubscriptionPlan = {
      id: 'plan_bf_monthly',
      code: 'NRISA_MONTHLY_BF',
      name: 'Abonnement Mensuel',
      description: 'Accès illimité mensuel',
      billingPeriod: 'monthly',
      durationDays: 30,
      priceAmount: 2500,
      currency: 'XOF',
      countryCode: 'BF',
      categoryFilter: null,
      isActive: true,
      sortOrder: 0,
      activeSubscribersCount: 12,
      createdAt: '2026-12-01 10:00:00',
      updatedAt: '2026-12-01 10:00:00',
    };

    const createdPlan: AdminSubscriptionPlan = {
      ...existingPlan,
      id: 'plan_new_61',
      code: 'NRISA_DROIT_90',
      name: 'Pack Droit',
      durationDays: 30,
      priceAmount: 2500,
    };

    const initialList: AdminPlansResponse = {
      plans: [existingPlan],
      total: 1,
      summary: { activeCount: 1, inactiveCount: 0, activeSubscribersTotal: 12 },
    };

    const afterCreateList: AdminPlansResponse = {
      plans: [existingPlan, createdPlan],
      total: 2,
      summary: { activeCount: 2, inactiveCount: 0, activeSubscribersTotal: 12 },
    };

    const plansClient: AdminPlansClient = {
      list: vi.fn().mockResolvedValueOnce(initialList).mockResolvedValue(afterCreateList),
      create: vi.fn().mockResolvedValue({ plan: createdPlan }),
      update: vi.fn(),
      setStatus: vi.fn().mockResolvedValue({ plan: { ...existingPlan, isActive: false } }),
    };

    await act(async () => {
      root.render(<App authClient={makeAuthClient(session)} plansClient={plansClient} />);
    });

    const navBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Abonnements'),
    );
    await act(async () => {
      navBtn!.click();
    });

    expect(container.textContent).toContain('Abonnement Mensuel');

    const inputs = Array.from(container.querySelectorAll('input'));
    await act(async () => {
      setNativeInputValue(inputs[0]!, 'NRISA_DROIT_90');
      setNativeInputValue(inputs[1]!, 'Pack Droit');
    });

    const submitBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Créer la formule'),
    );
    expect(submitBtn).toBeDefined();

    await act(async () => {
      submitBtn!.click();
    });

    expect(plansClient.create).toHaveBeenCalledWith(
      session.accessToken,
      expect.objectContaining({
        code: 'NRISA_DROIT_90',
        name: 'Pack Droit',
        billingPeriod: 'monthly',
      }),
    );
    expect(container.textContent).toContain('créée avec succès');

    const disableBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Désactiver'),
    );
    expect(disableBtn).toBeDefined();

    await act(async () => {
      disableBtn!.click();
    });

    expect(plansClient.setStatus).toHaveBeenCalledWith(session.accessToken, 'plan_bf_monthly', false);
  });
});
