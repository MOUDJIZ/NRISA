import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import App from '../src/App';
import { AdminApiError, type AdminAuthClient, type AdminAuthSession } from '../src/api/adminAuth';
import { COOKIE_SESSION_TOKEN } from '../src/api/adminHttp';
import type {
  AdminSettingHistoryEntry,
  AdminSettingRecord,
  AdminSettingsClient,
  SettingKey,
} from '../src/api/adminSettings';

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

function makeSuperAdminSession(): AdminAuthSession {
  return {
    accessToken: COOKIE_SESSION_TOKEN,
    expiresIn: 7200,
    sessionExpiresAt: new Date(Date.now() + 7200_000).toISOString(),
    inactivityTimeoutSeconds: 900,
    lastReauthAt: new Date().toISOString(),
    reauthMaxAgeSeconds: 300,
    user: {
      id: 'adm_super_105',
      email: 'super105@nrisa.bf',
      fullName: 'Aminata Super-Admin',
      internalRole: 'super_admin',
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
        id: 'sess_105',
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

function makeDefaultSettings(): AdminSettingRecord[] {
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
    entry('commissions.rates', 'commissions', 'Taux de commission plateforme', {
      physicalPercent: 14,
      subscriptionPercent: 20,
      deliveryPercent: 15,
    }),
  ];
}

function setNativeInputValue(input: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')?.set;
  setter?.call(input, value);
  input.dispatchEvent(new Event('input', { bubbles: true }));
  input.dispatchEvent(new Event('change', { bubbles: true }));
}

describe('Historique, date d’effet et retour en arrière Admin UI (Étape 10.5)', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    window.sessionStorage.clear();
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

  it('planifie une date d’effet future, affiche le bandeau planifié, liste l’historique et exécute un rollback avec 2FA', async () => {
    const session = makeSuperAdminSession();
    window.sessionStorage.setItem('nrisa_admin_session_meta_v2', JSON.stringify(session));

    const records = makeDefaultSettings();
    const commHistory: AdminSettingHistoryEntry[] = [
      {
        id: 'hist_comm_2',
        settingKey: 'commissions.rates',
        previousValue: { physicalPercent: 10, subscriptionPercent: 20, deliveryPercent: 15 },
        newValue: { physicalPercent: 14, subscriptionPercent: 20, deliveryPercent: 15 },
        effectiveAt: '2026-12-08T10:00:00.000Z',
        changedBy: 'adm_super_105',
        changedByEmail: 'super105@nrisa.bf',
        changedByName: 'Aminata Super-Admin',
        changedAt: '2026-12-08T10:00:00.000Z',
      },
    ];

    let rollbackAttempt = 0;

    const settingsClient: AdminSettingsClient = {
      listSettings: vi.fn().mockResolvedValue({ settings: records }),
      getSetting: vi.fn().mockImplementation(async (_token, key) => {
        const rec = records.find((r) => r.key === key) ?? records[0]!;
        return {
          setting: rec,
          history: key === 'commissions.rates' ? [...commHistory] : [],
        };
      }),
      updateSetting: vi.fn().mockImplementation(async (_token, key, value, effectiveAt) => {
        const current = records.find((r) => r.key === key)!;
        const updated: AdminSettingRecord = {
          ...current,
          value,
          effectiveValue: current.effectiveValue,
          effectiveAt: effectiveAt ?? new Date().toISOString(),
          updatedAt: new Date().toISOString(),
          isDefault: false,
        };
        commHistory.unshift({
          id: 'hist_comm_3',
          settingKey: 'commissions.rates',
          previousValue: current.value,
          newValue: value,
          effectiveAt: updated.effectiveAt,
          changedBy: 'adm_super_105',
          changedByEmail: 'super105@nrisa.bf',
          changedByName: 'Aminata Super-Admin',
          changedAt: updated.updatedAt!,
        });
        return { ok: true as const, historyId: 'hist_comm_3', setting: updated };
      }),
      resetSetting: vi.fn(),
      rollbackSetting: vi.fn().mockImplementation(async (_token, key, _historyId, options) => {
        rollbackAttempt += 1;
        if (rollbackAttempt === 1) {
          throw new AdminApiError(
            'ADMIN_REAUTH_REQUIRED',
            'Confirmation 2FA requise pour le retour en arrière.',
            403,
          );
        }
        const current = records.find((r) => r.key === key)!;
        const restoredVal =
          options?.target === 'previous'
            ? { physicalPercent: 10, subscriptionPercent: 20, deliveryPercent: 15 }
            : { physicalPercent: 14, subscriptionPercent: 20, deliveryPercent: 15 };
        const updated: AdminSettingRecord = {
          ...current,
          value: restoredVal,
          effectiveValue: options?.effectiveAt ? current.effectiveValue : restoredVal,
          effectiveAt: options?.effectiveAt ?? new Date().toISOString(),
          updatedAt: new Date().toISOString(),
          isDefault: false,
        };
        return { ok: true as const, historyId: `hist_rb_${rollbackAttempt}`, setting: updated };
      }),
    };

    const authClient = makeAuthClient(session);

    await act(async () => {
      root.render(<App authClient={authClient} settingsClient={settingsClient} />);
    });

    // Ouvrir Paramètres -> Commissions
    const settingsNavBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Paramètres'),
    )!;
    await act(async () => {
      settingsNavBtn.click();
    });

    const domainNav = container.querySelector('nav[aria-label="Domaines de paramètres"]')!;
    const commBtn = Array.from(domainNav.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Commissions'),
    )!;
    await act(async () => {
      commBtn.click();
    });

    // Vérifier que l'historique détaillé est affiché avec l'auteur et le diff
    expect(container.textContent).toContain('Historique et retour en arrière (1)');
    expect(container.textContent).toContain('Aminata Super-Admin');
    expect(container.textContent).toContain('physicalPercent');

    // Activer le mode planifié sans saisir de date -> erreur de validation locale
    const scheduleRadio = container.querySelector(
      'input[aria-label="Planifier une date d’effet"]',
    ) as HTMLInputElement;
    await act(async () => {
      scheduleRadio.click();
    });

    const planBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.trim() === 'Planifier',
    )!;
    await act(async () => {
      planBtn.click();
    });
    expect(container.textContent).toContain('Veuillez choisir une date et heure d’effet planifiée');
    expect(settingsClient.updateSetting).not.toHaveBeenCalled();

    // Saisir une date future valide et modifier le taux physique à 18%
    const physInput = container.querySelector(
      'input[aria-label="Commission ventes physiques (%)"]',
    ) as HTMLInputElement;
    const dtInput = container.querySelector(
      'input[aria-label="Date d’effet planifiée"]',
    ) as HTMLInputElement;
    expect(dtInput).toBeTruthy();

    await act(async () => {
      setNativeInputValue(physInput, '18');
      setNativeInputValue(dtInput, '2027-01-15T09:00');
    });

    await act(async () => {
      planBtn.click();
    });

    expect(settingsClient.updateSetting).toHaveBeenCalledWith(
      session.accessToken,
      'commissions.rates',
      expect.objectContaining({ physicalPercent: 18 }),
      new Date('2027-01-15T09:00').toISOString(),
    );
    expect(container.textContent).toContain('Modification planifiée pour le');
    expect(container.textContent).toContain('Valeur actuellement active');

    // Cliquer sur "Restaurer cette version" -> déclenche 2FA -> confirme -> applique le rollback
    const restoreButtons = Array.from(container.querySelectorAll('button')).filter((b) =>
      b.textContent?.includes('Restaurer cette version'),
    );
    expect(restoreButtons.length).toBeGreaterThanOrEqual(2);
    await act(async () => {
      restoreButtons[1]!.click();
    });

    const totpInput = container.querySelector('input[inputmode="numeric"]') as HTMLInputElement;
    expect(totpInput).toBeTruthy();
    await act(async () => {
      setNativeInputValue(totpInput, '654321');
    });
    const confirmBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Confirmer'),
    )!;
    await act(async () => {
      confirmBtn.click();
    });

    expect(settingsClient.rollbackSetting).toHaveBeenCalledTimes(2);
    expect(settingsClient.rollbackSetting).toHaveBeenLastCalledWith(
      session.accessToken,
      'commissions.rates',
      'hist_comm_2',
      { target: 'new' },
    );
    expect(container.textContent).toContain('Retour en arrière appliqué');

    // Rollback planifié avec "Revenir avant cette modif"
    await act(async () => {
      scheduleRadio.click();
    });
    const dtInput2 = container.querySelector(
      'input[aria-label="Date d’effet planifiée"]',
    ) as HTMLInputElement;
    await act(async () => {
      setNativeInputValue(dtInput2, '2027-02-01T08:30');
    });
    const revertPrevBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Revenir avant cette modif'),
    )!;
    await act(async () => {
      revertPrevBtn.click();
    });

    expect(settingsClient.rollbackSetting).toHaveBeenLastCalledWith(
      session.accessToken,
      'commissions.rates',
      'hist_comm_3',
      {
        target: 'previous',
        effectiveAt: new Date('2027-02-01T08:30').toISOString(),
      },
    );
    expect(container.textContent).toContain('Retour en arrière sur');
    expect(container.textContent).toContain('planifié pour le');
  });
});
