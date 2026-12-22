import { adminFetch, COOKIE_SESSION_TOKEN, setAdminCsrfToken } from './adminHttp';

export type AdminInternalRole = 'super_admin' | 'moderator' | 'finance';

export interface AdminUser {
  id: string;
  email: string | null;
  fullName: string;
  internalRole: AdminInternalRole;
  totpEnabled: boolean;
}

export interface AdminAuthSession {
  accessToken: string;
  csrfToken?: string;
  expiresIn: number;
  sessionExpiresAt: string;
  inactivityTimeoutSeconds: number;
  lastReauthAt: string;
  reauthMaxAgeSeconds: number;
  user: AdminUser;
}

export interface AdminLoginChallenge {
  mfaRequired: boolean;
  mfaEnrollmentRequired: boolean;
  challengeToken: string;
  expiresInSeconds: number;
  manualSecret?: string;
  otpauthUri?: string;
}

export interface AdminMeResponse {
  user: AdminUser;
  session: {
    id: string;
    expiresAt: string | null;
    lastActivityAt: string | null;
    lastReauthAt: string;
    inactivityTimeoutSeconds: number;
    reauthMaxAgeSeconds: number;
  };
}

export interface AdminReauthResponse {
  ok: boolean;
  lastReauthAt: string;
  reauthMaxAgeSeconds: number;
}

export interface AdminChangePasswordResponse {
  ok: boolean;
  revokedOtherSessions: number;
  lastReauthAt: string;
}

export class AdminApiError extends Error {
  constructor(
    public readonly code: string,
    message: string,
    public readonly statusCode?: number,
  ) {
    super(message);
    this.name = 'AdminApiError';
  }
}

export interface AdminAuthClient {
  login(params: {
    identifier: string;
    password: string;
    turnstileToken?: string;
  }): Promise<AdminLoginChallenge>;
  enrollMfa(params: { challengeToken: string; code: string }): Promise<AdminAuthSession>;
  verifyMfa(params: { challengeToken: string; code: string }): Promise<AdminAuthSession>;
  me(accessToken: string): Promise<AdminMeResponse>;
  reauth(
    accessToken: string,
    params: { password?: string; totpCode?: string },
  ): Promise<AdminReauthResponse>;
  changePassword?(
    accessToken: string,
    params: { currentPassword: string; newPassword: string; totpCode?: string },
  ): Promise<AdminChangePasswordResponse>;
  logout(accessToken: string): Promise<void>;
}

const SESSION_STORAGE_KEY = 'nrisa_admin_session_meta_v2';
const LEGACY_SESSION_STORAGE_KEY = 'nrisa_admin_session_v1';

interface StoredAdminSessionMetadata {
  expiresIn: number;
  sessionExpiresAt: string;
  inactivityTimeoutSeconds: number;
  lastReauthAt: string;
  reauthMaxAgeSeconds: number;
  user: AdminUser;
}

export function readStoredAdminSession(): AdminAuthSession | null {
  try {
    // Nettoie l'ancienne clé v1 qui stockait le JWT en clair
    window.sessionStorage.removeItem(LEGACY_SESSION_STORAGE_KEY);
    const raw = window.sessionStorage.getItem(SESSION_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<StoredAdminSessionMetadata>;
    if (!parsed.user?.id || !parsed.sessionExpiresAt) return null;
    return {
      accessToken: COOKIE_SESSION_TOKEN,
      expiresIn: parsed.expiresIn ?? 7200,
      sessionExpiresAt: parsed.sessionExpiresAt,
      inactivityTimeoutSeconds: parsed.inactivityTimeoutSeconds ?? 900,
      lastReauthAt: parsed.lastReauthAt ?? new Date().toISOString(),
      reauthMaxAgeSeconds: parsed.reauthMaxAgeSeconds ?? 300,
      user: parsed.user,
    };
  } catch {
    return null;
  }
}

export function saveStoredAdminSession(session: AdminAuthSession): void {
  try {
    window.sessionStorage.removeItem(LEGACY_SESSION_STORAGE_KEY);
    if (session.csrfToken) {
      setAdminCsrfToken(session.csrfToken);
    }
    // Ne jamais stocker le JWT (accessToken) ni le jeton CSRF dans sessionStorage
    const metadata: StoredAdminSessionMetadata = {
      expiresIn: session.expiresIn,
      sessionExpiresAt: session.sessionExpiresAt,
      inactivityTimeoutSeconds: session.inactivityTimeoutSeconds,
      lastReauthAt: session.lastReauthAt,
      reauthMaxAgeSeconds: session.reauthMaxAgeSeconds,
      user: session.user,
    };
    window.sessionStorage.setItem(SESSION_STORAGE_KEY, JSON.stringify(metadata));
  } catch {
    // Ignore storage quota issues
  }
}

export function clearStoredAdminSession(): void {
  setAdminCsrfToken(null);
  try {
    window.sessionStorage.removeItem(SESSION_STORAGE_KEY);
    window.sessionStorage.removeItem(LEGACY_SESSION_STORAGE_KEY);
  } catch {
    // Ignore storage errors
  }
}

export class HttpAdminAuthClient implements AdminAuthClient {
  constructor(
    private readonly baseUrl: string =
      import.meta.env.VITE_API_URL || 'http://127.0.0.1:8787',
  ) {}

  private async requestJson<T>(
    method: string,
    path: string,
    options: { body?: unknown; accessToken?: string } = {},
  ): Promise<T> {
    let response: Response;
    try {
      response = await adminFetch(`${this.baseUrl}${path}`, {
        method,
        headers: {
          ...(options.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
          ...(options.accessToken && options.accessToken !== COOKIE_SESSION_TOKEN
            ? { Authorization: `Bearer ${options.accessToken}` }
            : {}),
        },
        ...(options.body !== undefined ? { body: JSON.stringify(options.body) } : {}),
      });
    } catch {
      throw new AdminApiError(
        'NETWORK_ERROR',
        "Impossible de joindre le serveur d'administration.",
      );
    }

    let data: unknown = null;
    try {
      data = await response.json();
    } catch {
      data = null;
    }

    if (!response.ok) {
      const errObj =
        data && typeof data === 'object' && 'error' in data
          ? (data as { error?: { code?: string; message?: string } }).error
          : undefined;
      throw new AdminApiError(
        errObj?.code ?? 'ADMIN_AUTH_ERROR',
        errObj?.message ?? 'Une erreur est survenue.',
        response.status,
      );
    }

    return data as T;
  }

  login(params: {
    identifier: string;
    password: string;
    turnstileToken?: string;
  }): Promise<AdminLoginChallenge> {
    const body: { identifier: string; password: string; turnstileToken?: string } = {
      identifier: params.identifier,
      password: params.password,
    };
    if (params.turnstileToken && params.turnstileToken.trim().length > 0) {
      body.turnstileToken = params.turnstileToken.trim();
    }
    return this.requestJson<AdminLoginChallenge>('POST', '/v1/admin/auth/login', {
      body,
    });
  }

  async enrollMfa(params: { challengeToken: string; code: string }): Promise<AdminAuthSession> {
    const session = await this.requestJson<AdminAuthSession>('POST', '/v1/admin/auth/mfa/enroll', {
      body: params,
    });
    if (session.csrfToken) {
      setAdminCsrfToken(session.csrfToken);
    }
    return { ...session, accessToken: COOKIE_SESSION_TOKEN };
  }

  async verifyMfa(params: { challengeToken: string; code: string }): Promise<AdminAuthSession> {
    const session = await this.requestJson<AdminAuthSession>('POST', '/v1/admin/auth/mfa/verify', {
      body: params,
    });
    if (session.csrfToken) {
      setAdminCsrfToken(session.csrfToken);
    }
    return { ...session, accessToken: COOKIE_SESSION_TOKEN };
  }

  me(accessToken: string): Promise<AdminMeResponse> {
    return this.requestJson<AdminMeResponse>('GET', '/v1/admin/auth/me', {
      accessToken,
    });
  }

  reauth(
    accessToken: string,
    params: { password?: string; totpCode?: string },
  ): Promise<AdminReauthResponse> {
    return this.requestJson<AdminReauthResponse>('POST', '/v1/admin/auth/reauth', {
      accessToken,
      body: params,
    });
  }

  changePassword(
    accessToken: string,
    params: { currentPassword: string; newPassword: string; totpCode?: string },
  ): Promise<AdminChangePasswordResponse> {
    return this.requestJson<AdminChangePasswordResponse>(
      'POST',
      '/v1/admin/auth/password/change',
      {
        accessToken,
        body: params,
      },
    );
  }

  async logout(accessToken: string): Promise<void> {
    await this.requestJson<{ ok: boolean }>('POST', '/v1/admin/auth/logout', {
      accessToken,
      body: {},
    });
  }
}
