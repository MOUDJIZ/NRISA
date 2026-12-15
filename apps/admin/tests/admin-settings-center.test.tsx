import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import App from '../src/App';
import { AdminApiError, type AdminAuthClient, type AdminAuthSession } from '../src/api/adminAuth';
import { COOKIE_SESSION_TOKEN } from '../src/api/adminHttp';
import type { AdminSettingRecord, AdminSettingsClient, SettingKey } from '../src/api/adminSettings';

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
      id: `adm_${internalRole}_104`,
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
        id: 'sess_104',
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

function makeAllDefaultSettings(): AdminSettingRecord[] {
  const now = '2026-12-08T10:00:00.000Z';
  const entry = <K extends SettingKey>(
    key: K,
    domain: AdminSettingRecord<K>['domain'],
    label: string,
    value: AdminSettingRecord<K>['value'],
  ): AdminSettingRecord<K> => ({
    key,
    domain,
    label,
    value,
    effectiveValue: value,
    defaultValue: value,
    effectiveAt: now,
    updatedBy: null,
    updatedAt: null,
    isDefault: true,
  });

  return [
    entry('countries.enabled', 'countries_currencies', 'Pays et devises actifs', [
      { code: 'BF', name: 'Burkina Faso', currency: 'XOF', dialCode: '+226', locales: ['fr'], taxRate: 0.18, active: true },
    ]),
    entry('payments.methods', 'payment_methods', 'Moyens de paiement par pays', {
      BF: {
        mobile_money: { enabled: true, feePercent: 1.5 },
        card: { enabled: true, feePercent: 2.5 },
        wallet: { enabled: true, feePercent: 0 },
      },
    }),
    entry('commissions.rates', 'commissions', 'Taux de commission plateforme', {
      physicalPercent: 10,
      subscriptionPercent: 20,
      deliveryPercent: 15,
    }),
    entry('sales.rules', 'sales_types', 'Types de vente', {
      allowPhysical: true,
      allowDigital: true,
      requireDocumentApproval: true,
    }),
    entry('subscriptions.rules', 'subscriptions', 'Règles des abonnements', {
      gracePeriodDays: 3,
      autoRenewDefault: true,
      reminderDaysBefore: 3,
    }),
    entry('subscriptions.revenue_share', 'subscription_revenue_share', 'Répartition des revenus', {
      mode: 'pages_read',
      payoutCycle: 'monthly',
    }),
    entry('delivery.rules', 'delivery', 'Règles de livraison', {
      pricingMode: 'distance',
      flatFeeXof: 1000,
      baseFeeXof: 500,
      perKmXof: 150,
      searchRadiusKm: 8,
      acceptTimeoutSec: 60,
      gpsIntervalSec: 10,
      courierSharePercent: 85,
    }),
    entry('wallet.rules', 'wallet', 'Règles portefeuille', {
      minTopupXof: 500,
      minWithdrawalXof: 2000,
      dailyLimitXof: 500000,
      withdrawalDelayHours: 24,
      withdrawalApproval: 'manual',
    }),
    entry('onboarding.rules', 'seller_courier_onboarding', 'Validation vendeurs et livreurs', {
      sellerApproval: 'manual',
      courierApproval: 'manual',
      requiredCourierDocs: ['id_card', 'driver_license'],
    }),
    entry('catalog.visitor_rules', 'visitor_catalog', 'Catalogue visiteurs', {
      summaryMaxChars: 180,
      maxPublicDocuments: 24,
    }),
    entry('content.notifications', 'content_notifications', 'Contenu et notifications', {
      termsVersion: '2026.1',
      defaultLocale: 'fr',
    }),
  ];
}

function setNativeInputValue(input: HTMLInputElement | HTMLTextAreaElement, value: string) {
  const proto =
    input instanceof HTMLTextAreaElement
      ? window.HTMLTextAreaElement.prototype
      : window.HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
  setter?.call(input, value);
  input.dispatchEvent(new Event('input', { bubbles: true }));
}

describe('Centre de Paramètres Admin Web (Étape 10.4)', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    window.sessionStorage.clear();
    window.localStorage.clear();
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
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
      ),
    );
  });

  afterEach(async () => {
    await act(async () => {
      root.unmount();
    });
    container.remove();
    vi.unstubAllGlobals();
  });

  it('affiche les 11 domaines, enregistre les commissions avec overrides et gère le reset par défaut', async () => {
    const session = makeSession('super_admin');
    window.sessionStorage.setItem('nrisa_admin_session_meta_v2', JSON.stringify(session));

    const records = makeAllDefaultSettings();
    let updateAttempt = 0;

    const settingsClient: AdminSettingsClient = {
      listSettings: vi.fn().mockResolvedValue({ settings: records }),
      getSetting: vi.fn(),
      updateSetting: vi.fn().mockImplementation(async (_token, key, value) => {
        updateAttempt += 1;
        if (updateAttempt === 1) {
          throw new AdminApiError(
            'ADMIN_REAUTH_REQUIRED',
            'Ré-authentification 2FA requise.',
            428,
          );
        }
        const current = records.find((r) => r.key === key)!;
        const updated: AdminSettingRecord = {
          ...current,
          value,
          effectiveValue: value,
          updatedAt: '2026-12-08T11:30:00.000Z',
          isDefault: false,
        };
        return { ok: true as const, historyId: 'hist_104', setting: updated };
      }),
      resetSetting: vi.fn().mockImplementation(async (_token, key) => {
        const current = records.find((r) => r.key === key)!;
        return {
          ok: true as const,
          historyId: 'hist_104_reset',
          setting: { ...current, value: current.defaultValue, effectiveValue: current.defaultValue, isDefault: true },
        };
      }),
      rollbackSetting: vi.fn(),
    };

    const authClient = makeAuthClient(session);

    await act(async () => {
      root.render(<App authClient={authClient} settingsClient={settingsClient} />);
    });

    // Ouvrir l'onglet Paramètres
    const settingsNavBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Paramètres'),
    );
    expect(settingsNavBtn).toBeTruthy();
    await act(async () => {
      settingsNavBtn!.click();
    });

    expect(container.textContent).toContain('Centre de paramètres plateforme');
    // Vérifier que les 11 domaines de la section 9 sont présents dans la navigation
    const domainNav = container.querySelector('nav[aria-label="Domaines de paramètres"]');
    expect(domainNav?.querySelectorAll('button').length).toBe(11);

    // Sélectionner Commissions (sans recharger toute la liste inutilement)
    const commBtn = Array.from(domainNav!.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Commissions'),
    );
    await act(async () => {
      commBtn!.click();
    });
    expect(settingsClient.listSettings).toHaveBeenCalledTimes(1);

    const physInput = container.querySelector(
      'input[aria-label="Commission ventes physiques (%)"]',
    ) as HTMLInputElement;
    expect(physInput).toBeTruthy();
    await act(async () => {
      setNativeInputValue(physInput, '12');
    });

    const catTextarea = container.querySelector(
      'textarea[placeholder*="education=8"]',
    ) as HTMLTextAreaElement;
    expect(catTextarea).toBeTruthy();
    await act(async () => {
      setNativeInputValue(catTextarea, 'education=7\ndroit=11');
    });

    // Enregistrer -> déclenche ADMIN_REAUTH_REQUIRED -> ouvre la modale 2FA
    const saveBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Enregistrer'),
    );
    await act(async () => {
      saveBtn!.click();
    });

    // Remplir le code TOTP dans la modale de ré-authentification
    const totpInput = container.querySelector('input[inputmode="numeric"]') as HTMLInputElement;
    expect(totpInput).toBeTruthy();
    await act(async () => {
      setNativeInputValue(totpInput, '123456');
    });
    const confirmBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Confirmer'),
    );
    await act(async () => {
      confirmBtn!.click();
    });

    expect(settingsClient.updateSetting).toHaveBeenCalledTimes(2);
    expect(settingsClient.updateSetting).toHaveBeenLastCalledWith(
      session.accessToken,
      'commissions.rates',
      expect.objectContaining({
        physicalPercent: 12,
        categoryOverrides: { education: 7, droit: 11 },
      }),
    );
    expect(container.textContent).toContain('enregistré et propagé au cache KV');

    // Réinitialiser par défaut
    const resetBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Réinitialiser par défaut'),
    );
    await act(async () => {
      resetBtn!.click();
    });
    expect(settingsClient.resetSetting).toHaveBeenCalledWith(
      session.accessToken,
      'commissions.rates',
    );
  });

  it('permet de parcourir chacun des 11 domaines de la section 9 sans erreur de rendu', async () => {
    const session = makeSession('super_admin');
    window.sessionStorage.setItem('nrisa_admin_session_meta_v2', JSON.stringify(session));

    const records = makeAllDefaultSettings();
    const settingsClient: AdminSettingsClient = {
      listSettings: vi.fn().mockResolvedValue({ settings: records }),
      getSetting: vi.fn(),
      updateSetting: vi.fn(),
      resetSetting: vi.fn(),
      rollbackSetting: vi.fn(),
    };

    await act(async () => {
      root.render(<App authClient={makeAuthClient(session)} settingsClient={settingsClient} />);
    });

    const settingsNavBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Paramètres'),
    );
    await act(async () => {
      settingsNavBtn!.click();
    });

    const domainNav = container.querySelector('nav[aria-label="Domaines de paramètres"]')!;
    const domainButtons = Array.from(domainNav.querySelectorAll('button'));
    expect(domainButtons).toHaveLength(11);

    for (const btn of domainButtons) {
      await act(async () => {
        btn.click();
      });
      expect(container.querySelector('form')).toBeTruthy();
    }
    expect(settingsClient.listSettings).toHaveBeenCalledTimes(1);
  });

  it('bloque l’édition du centre de paramètres pour un modérateur et un profil finance (RBAC super_admin)', async () => {
    for (const role of ['moderator', 'finance'] as const) {
      window.sessionStorage.clear();
      const session = makeSession(role);
      window.sessionStorage.setItem('nrisa_admin_session_meta_v2', JSON.stringify(session));

      const settingsClient: AdminSettingsClient = {
        listSettings: vi.fn(),
        getSetting: vi.fn(),
        updateSetting: vi.fn(),
        resetSetting: vi.fn(),
        rollbackSetting: vi.fn(),
      };

      await act(async () => {
        root.render(<App authClient={makeAuthClient(session)} settingsClient={settingsClient} />);
      });

      const settingsNavBtn = Array.from(container.querySelectorAll('button')).find((b) =>
        b.textContent?.includes('Paramètres'),
      );
      expect(settingsNavBtn).toBeTruthy();
      await act(async () => {
        settingsNavBtn!.click();
      });

      expect(container.textContent).toContain('Accès réservé au Super-admin');
      expect(settingsClient.listSettings).not.toHaveBeenCalled();

      await act(async () => {
        root.unmount();
      });
      root = createRoot(container);
    }
  });
});
