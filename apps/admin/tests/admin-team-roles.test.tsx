import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import App from '../src/App';
import type { AdminAuthClient, AdminAuthSession } from '../src/api/adminAuth';
import { COOKIE_SESSION_TOKEN } from '../src/api/adminHttp';
import type { AdminTeamClient } from '../src/api/adminTeam';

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
      id: `adm_${internalRole}_96`,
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
        id: 'sess_96',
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

function makeTeamClient(): AdminTeamClient {
  return {
    getPermissionsMatrix: vi.fn().mockResolvedValue({
      permissions: [
        { key: 'disputes:resolve', label: 'Traiter les litiges et signalements', domain: 'Modération' },
        { key: 'finance:reports', label: 'Consulter finances et stats', domain: 'Finances' },
        { key: 'team:manage', label: 'Gérer l’équipe admin', domain: 'Administration' },
      ],
      roles: {
        super_admin: {
          label: 'Super-admin',
          description: 'Accès total',
          defaultPermissions: ['disputes:resolve', 'finance:reports', 'team:manage'],
        },
        moderator: {
          label: 'Modérateur',
          description: 'Modération',
          defaultPermissions: ['disputes:resolve'],
        },
        finance: {
          label: 'Finance',
          description: 'Finance',
          defaultPermissions: ['finance:reports'],
        },
      },
    }),
    listMembers: vi.fn().mockResolvedValue({
      members: [
        {
          id: 'adm_super_admin_96',
          email: 'super_admin@nrisa.bf',
          phone: null,
          fullName: 'Admin super_admin',
          internalRole: 'super_admin',
          status: 'active',
          totpEnabled: true,
          countryCode: 'BF',
          activeSessionsCount: 1,
          permissionsOverride: { grant: [], revoke: [] },
          effectivePermissions: ['disputes:resolve', 'finance:reports', 'team:manage'],
          createdAt: '2026-12-01 10:00:00',
          updatedAt: '2026-12-07 10:00:00',
        },
        {
          id: 'adm_mod_96',
          email: 'mod@nrisa.bf',
          phone: null,
          fullName: 'Ousmane Modérateur',
          internalRole: 'moderator',
          status: 'active',
          totpEnabled: true,
          countryCode: 'BF',
          activeSessionsCount: 1,
          permissionsOverride: { grant: [], revoke: [] },
          effectivePermissions: ['disputes:resolve'],
          createdAt: '2026-12-02 10:00:00',
          updatedAt: '2026-12-07 10:00:00',
        },
      ],
      total: 2,
      countsByRole: { super_admin: 1, moderator: 1, finance: 0 },
    }),
    createMember: vi.fn(),
    updateRole: vi.fn(),
    updatePermissions: vi.fn().mockResolvedValue({
      member: {
        id: 'adm_mod_96',
        fullName: 'Ousmane Modérateur',
        internalRole: 'moderator',
        permissionsOverride: { grant: ['finance:reports'], revoke: [] },
        effectivePermissions: ['disputes:resolve', 'finance:reports'],
      },
    }),
    updateStatus: vi.fn(),
    resetMfa: vi.fn(),
  };
}

describe('Panneau Admin Équipe & Rôles Internes UI (Étape 9.6)', () => {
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

  it('refuse l’accès Équipe & Rôles aux rôles modérateur et finance', async () => {
    const modSession = makeSession('moderator');
    sessionStorage.setItem('nrisa_admin_session_meta_v2', JSON.stringify(modSession));
    const teamClient = makeTeamClient();

    await act(async () => {
      root.render(<App authClient={makeAuthClient(modSession)} teamClient={teamClient} />);
    });

    const navBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Équipe & Rôles'),
    );
    expect(navBtn).toBeDefined();
    await act(async () => {
      navBtn!.click();
    });

    expect(container.textContent).toContain('Accès réservé au Super-admin');
    expect(teamClient.listMembers).not.toHaveBeenCalled();
  });

  it('permet au Super-admin d’afficher la matrice et de modifier les droits fins d’un modérateur', async () => {
    const superSession = makeSession('super_admin');
    sessionStorage.setItem('nrisa_admin_session_meta_v2', JSON.stringify(superSession));
    const teamClient = makeTeamClient();

    await act(async () => {
      root.render(<App authClient={makeAuthClient(superSession)} teamClient={teamClient} />);
    });

    const navBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Équipe & Rôles'),
    );
    await act(async () => {
      navBtn!.click();
    });

    expect(container.textContent).toContain('Ousmane Modérateur');
    expect(container.textContent).toContain('Matrice des permissions par rôle interne');

    // Ouvrir la modale Droits fins pour le 2e membre (Ousmane Modérateur)
    const finePermButtons = Array.from(container.querySelectorAll('button')).filter((b) =>
      b.textContent?.includes('Droits fins'),
    );
    expect(finePermButtons.length).toBe(2);
    await act(async () => {
      finePermButtons[1]!.click();
    });

    const checkboxes = Array.from(
      container.querySelectorAll('[role="dialog"] input[type="checkbox"]'),
    ) as HTMLInputElement[];
    // checkboxes[1] = finance:reports -> cocher pour accorder en surcharge
    await act(async () => {
      checkboxes[1]!.click();
    });

    const saveBtn = Array.from(container.querySelectorAll('[role="dialog"] button')).find((b) =>
      b.textContent?.includes('Enregistrer les droits fins'),
    ) as HTMLButtonElement;
    await act(async () => {
      saveBtn.click();
    });

    expect(teamClient.updatePermissions).toHaveBeenCalledWith(
      superSession.accessToken,
      'adm_mod_96',
      { grant: ['finance:reports'], revoke: [] },
    );
  });
});
