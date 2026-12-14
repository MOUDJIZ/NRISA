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
  login(params: { identifier: string; password: string }): Promise<AdminLoginChallenge>;
  enrollMfa(params: { challengeToken: string; code: string }): Promise<AdminAuthSession>;
  verifyMfa(params: { challengeToken: string; code: string }): Promise<AdminAuthSession>;
  me(accessToken: string): Promise<AdminMeResponse>;
  reauth(
    accessToken: string,
    params: { password?: string; totpCode?: string },
  ): Promise<AdminReauthResponse>;
  logout(accessToken: string): Promise<void>;
}

const SESSION_STORAGE_KEY = 'nrisa_admin_session_v1';

export function readStoredAdminSession(): AdminAuthSession | null {
  try {
    const raw = window.sessionStorage.getItem(SESSION_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<AdminAuthSession>;
    if (!parsed.accessToken || !parsed.user?.id) return null;
    return parsed as AdminAuthSession;
  } catch {
    return null;
  }
}

export function saveStoredAdminSession(session: AdminAuthSession): void {
  try {
    window.sessionStorage.setItem(SESSION_STORAGE_KEY, JSON.stringify(session));
  } catch {
    // Ignore storage quota issues
  }
}

export function clearStoredAdminSession(): void {
  try {
    window.sessionStorage.removeItem(SESSION_STORAGE_KEY);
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
      response = await fetch(`${this.baseUrl}${path}`, {
        method,
        headers: {
          ...(options.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
          ...(options.accessToken ? { Authorization: `Bearer ${options.accessToken}` } : {}),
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

  login(params: { identifier: string; password: string }): Promise<AdminLoginChallenge> {
    return this.requestJson<AdminLoginChallenge>('POST', '/v1/admin/auth/login', {
      body: params,
    });
  }

  enrollMfa(params: { challengeToken: string; code: string }): Promise<AdminAuthSession> {
    return this.requestJson<AdminAuthSession>('POST', '/v1/admin/auth/mfa/enroll', {
      body: params,
    });
  }

  verifyMfa(params: { challengeToken: string; code: string }): Promise<AdminAuthSession> {
    return this.requestJson<AdminAuthSession>('POST', '/v1/admin/auth/mfa/verify', {
      body: params,
    });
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

  async logout(accessToken: string): Promise<void> {
    await this.requestJson<{ ok: boolean }>('POST', '/v1/admin/auth/logout', {
      accessToken,
      body: {},
    });
  }
}
