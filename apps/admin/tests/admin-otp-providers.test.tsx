import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { OtpProvidersPanel } from '../src/components/OtpProvidersPanel';
import type {
  AdminOtpProvidersClient,
  OtpProviderConfigResponse,
  OtpProviderConfigView,
} from '../src/api/adminOtpProviders';

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

function setInputValue(el: HTMLInputElement | HTMLSelectElement, value: string) {
  const proto =
    el instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
  setter?.call(el, value);
  el.dispatchEvent(new Event('input', { bubbles: true }));
  el.dispatchEvent(new Event('change', { bubbles: true }));
}

const BASE_CONFIG: OtpProviderConfigView = {
  configured: false,
  registrationChannelMode: 'both',
  defaultChannel: 'email',
  email: {
    enabled: true,
    provider: 'gmail_apps_script',
    fromName: 'NRISA',
    fromAddress: '',
    apiUrl: '',
    hasApiKey: false,
    apiKeyHint: null,
    lastTestAt: null,
    lastTestStatus: null,
    lastTestMessage: null,
  },
  sms: {
    enabled: true,
    provider: 'mock',
    senderId: 'NRISA',
    apiUrl: '',
    accountId: '',
    hasApiKey: false,
    apiKeyHint: null,
    lastTestAt: null,
    lastTestStatus: null,
    lastTestMessage: null,
  },
  updatedBy: null,
  updatedAt: null,
};

const BASE_RESPONSE: OtpProviderConfigResponse = {
  config: BASE_CONFIG,
  emailCatalog: [
    {
      code: 'gmail_apps_script',
      name: 'Gmail (Google Apps Script)',
      description: 'Le plus simple et 100 % gratuit.',
      defaultApiUrl: '',
      recommended: true,
      requiresApiUrl: true,
      requiresApiKey: true,
      requiresFromAddress: false,
      apiKeyLabel: 'Secret partagé (EXPECTED_SECRET)',
    },
    {
      code: 'mock',
      name: 'Mode simulation',
      description: 'Simulation locale.',
      defaultApiUrl: '',
      requiresApiUrl: false,
      requiresApiKey: false,
      requiresFromAddress: false,
      apiKeyLabel: 'Non requis',
    },
  ],
  smsCatalog: [
    {
      code: 'mock',
      name: 'Mode simulation',
      description: 'Simulation locale.',
      defaultApiUrl: '',
      requiresApiUrl: false,
      requiresAccountId: false,
      requiresApiKey: false,
      apiKeyLabel: 'Non requis',
    },
  ],
  gmailAppsScriptTemplate: 'function doPost(e) { /* test template */ }',
};

describe('Panneau Admin Codes OTP (E-mail & SMS) — Bloc B', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => {
      root.unmount();
    });
    container.remove();
  });

  it('permet au Super-admin de configurer Gmail Apps Script et envoyer un e-mail de test', async () => {
    const client: AdminOtpProvidersClient = {
      getConfig: vi.fn().mockResolvedValue(BASE_RESPONSE),
      updateConfig: vi.fn().mockResolvedValue({
        ...BASE_CONFIG,
        configured: true,
        registrationChannelMode: 'email',
        email: {
          ...BASE_CONFIG.email,
          apiUrl: 'https://script.google.com/macros/s/demo/exec',
          hasApiKey: true,
          apiKeyHint: '••••2026',
        },
      }),
      testDispatch: vi.fn().mockResolvedValue({
        ok: true,
        channel: 'email',
        provider: 'gmail_apps_script',
        destination: 'test@gmail.com',
        status: 'ok',
        message: 'E-mail de test OTP envoyé avec succès vers test@gmail.com.',
        testedAt: '2026-12-08T20:30:00.000Z',
      }),
    };

    await act(async () => {
      root.render(
        <OtpProvidersPanel
          otpProvidersClient={client}
          accessToken="admin-token"
          internalRole="super_admin"
          onSessionExpired={vi.fn()}
          onRequireReauth={vi.fn()}
        />,
      );
    });

    expect(container.textContent).toContain('Codes OTP d’inscription');
    expect(container.textContent).toContain('Mise en place Gmail en 3 étapes');

    const modeSelect = container.querySelector<HTMLSelectElement>(
      'select[aria-label="Mode de canal d\'inscription"]',
    )!;
    const urlInput = container.querySelector<HTMLInputElement>(
      'input[placeholder*="script.google.com"]',
    )!;
    const secretInput = container.querySelector<HTMLInputElement>(
      'input[placeholder*="Collez votre clé API ou secret partagé"]',
    )!;

    await act(async () => {
      setInputValue(modeSelect, 'email');
      setInputValue(urlInput, 'https://script.google.com/macros/s/demo/exec');
      setInputValue(secretInput, 'secret-gmail-2026');
    });

    const saveBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Enregistrer la configuration OTP'),
    )!;
    await act(async () => {
      saveBtn.click();
    });

    expect(client.updateConfig).toHaveBeenCalledTimes(1);
    expect(container.textContent).toContain('enregistrée et chiffrée avec succès');

    const testEmailInput = container.querySelector<HTMLInputElement>(
      'input[aria-label="Adresse e-mail de test"]',
    )!;
    await act(async () => {
      setInputValue(testEmailInput, 'test@gmail.com');
    });

    const testBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Envoyer un e-mail de test'),
    )!;
    await act(async () => {
      testBtn.click();
    });

    expect(client.testDispatch).toHaveBeenCalledWith('admin-token', 'email', 'test@gmail.com');
    expect(container.textContent).toContain('E-mail de test OTP envoyé avec succès');
  });

  it('bloque l’accès aux modérateurs (RBAC)', async () => {
    const client: AdminOtpProvidersClient = {
      getConfig: vi.fn(),
      updateConfig: vi.fn(),
      testDispatch: vi.fn(),
    };

    await act(async () => {
      root.render(
        <OtpProvidersPanel
          otpProvidersClient={client}
          accessToken="mod-token"
          internalRole="moderator"
          onSessionExpired={vi.fn()}
          onRequireReauth={vi.fn()}
        />,
      );
    });

    expect(container.textContent).toContain('Accès réservé au Super-admin');
    expect(client.getConfig).not.toHaveBeenCalled();
  });
});
