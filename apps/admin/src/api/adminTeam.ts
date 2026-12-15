import { adminFetch } from './adminHttp';
import { AdminApiError, type AdminInternalRole } from './adminAuth';

export interface AdminPermissionDescriptor {
  key: string;
  label: string;
  domain: string;
}

export interface AdminPermissionsMatrixResponse {
  permissions: AdminPermissionDescriptor[];
  roles: Record<
    AdminInternalRole,
    {
      label: string;
      description: string;
      defaultPermissions: string[];
    }
  >;
}

export interface AdminTeamMemberItem {
  id: string;
  email: string | null;
  phone: string | null;
  fullName: string;
  internalRole: AdminInternalRole;
  status: 'active' | 'suspended' | 'deleted';
  totpEnabled: boolean;
  countryCode: string;
  activeSessionsCount: number;
  permissionsOverride: {
    grant: string[];
    revoke: string[];
  };
  effectivePermissions: string[];
  createdAt: string;
  updatedAt: string;
}

export interface AdminTeamListResponse {
  members: AdminTeamMemberItem[];
  total: number;
  countsByRole: Record<AdminInternalRole, number>;
}

export interface CreateAdminMemberPayload {
  fullName: string;
  email: string;
  phone?: string;
  password: string;
  internalRole: AdminInternalRole;
}

export interface AdminTeamClient {
  getPermissionsMatrix(accessToken: string): Promise<AdminPermissionsMatrixResponse>;
  listMembers(
    accessToken: string,
    params?: { internalRole?: AdminInternalRole },
  ): Promise<AdminTeamListResponse>;
  createMember(
    accessToken: string,
    payload: CreateAdminMemberPayload,
  ): Promise<{ member: AdminTeamMemberItem }>;
  updateRole(
    accessToken: string,
    memberId: string,
    internalRole: AdminInternalRole,
  ): Promise<{ member: AdminTeamMemberItem }>;
  updatePermissions(
    accessToken: string,
    memberId: string,
    override: { grant: string[]; revoke: string[] },
  ): Promise<{ member: AdminTeamMemberItem }>;
  updateStatus(
    accessToken: string,
    memberId: string,
    payload: { status: 'active' | 'suspended'; reason?: string },
  ): Promise<{ member: AdminTeamMemberItem }>;
  resetMfa(accessToken: string, memberId: string): Promise<{ member: AdminTeamMemberItem }>;
}

const DEFAULT_API_BASE = import.meta.env.VITE_API_URL || 'http://127.0.0.1:8787';

async function parseJsonOrThrow<T>(res: Response): Promise<T> {
  const text = await res.text();
  let data: unknown = null;
  if (text.trim()) {
    try {
      data = JSON.parse(text);
    } catch {
      data = null;
    }
  }
  if (!res.ok) {
    const errObj =
      data && typeof data === 'object' && 'error' in data
        ? (data as { error?: { code?: string; message?: string } }).error
        : undefined;
    throw new AdminApiError(
      errObj?.code || 'ADMIN_TEAM_ERROR',
      errObj?.message || 'Erreur lors de la gestion de lâ€™Ã©quipe admin.',
      res.status,
    );
  }
  return data as T;
}

export class HttpAdminTeamClient implements AdminTeamClient {
  constructor(private readonly apiBase: string = DEFAULT_API_BASE) {}

  async getPermissionsMatrix(accessToken: string): Promise<AdminPermissionsMatrixResponse> {
    const res = await adminFetch(`${this.apiBase}/v1/admin/team/permissions-matrix`, {
      method: 'GET',
      headers: {
        Accept: 'application/json',
        Authorization: `Bearer ${accessToken}`,
      },
    });
    return parseJsonOrThrow<AdminPermissionsMatrixResponse>(res);
  }

  async listMembers(
    accessToken: string,
    params: { internalRole?: AdminInternalRole } = {},
  ): Promise<AdminTeamListResponse> {
    const qs = new URLSearchParams();
    if (params.internalRole) qs.set('internalRole', params.internalRole);
    const query = qs.toString();

    const res = await adminFetch(`${this.apiBase}/v1/admin/team${query ? `?${query}` : ''}`, {
      method: 'GET',
      headers: {
        Accept: 'application/json',
        Authorization: `Bearer ${accessToken}`,
      },
    });
    return parseJsonOrThrow<AdminTeamListResponse>(res);
  }

  async createMember(
    accessToken: string,
    payload: CreateAdminMemberPayload,
  ): Promise<{ member: AdminTeamMemberItem }> {
    const res = await adminFetch(`${this.apiBase}/v1/admin/team`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
        Authorization: `Bearer ${accessToken}`,
      },
      body: JSON.stringify(payload),
    });
    return parseJsonOrThrow<{ member: AdminTeamMemberItem }>(res);
  }

  async updateRole(
    accessToken: string,
    memberId: string,
    internalRole: AdminInternalRole,
  ): Promise<{ member: AdminTeamMemberItem }> {
    const res = await adminFetch(`${this.apiBase}/v1/admin/team/${encodeURIComponent(memberId)}/role`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
        Authorization: `Bearer ${accessToken}`,
      },
      body: JSON.stringify({ internalRole }),
    });
    return parseJsonOrThrow<{ member: AdminTeamMemberItem }>(res);
  }

  async updatePermissions(
    accessToken: string,
    memberId: string,
    override: { grant: string[]; revoke: string[] },
  ): Promise<{ member: AdminTeamMemberItem }> {
    const res = await adminFetch(
      `${this.apiBase}/v1/admin/team/${encodeURIComponent(memberId)}/permissions`,
      {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
          Authorization: `Bearer ${accessToken}`,
        },
        body: JSON.stringify(override),
      },
    );
    return parseJsonOrThrow<{ member: AdminTeamMemberItem }>(res);
  }

  async updateStatus(
    accessToken: string,
    memberId: string,
    payload: { status: 'active' | 'suspended'; reason?: string },
  ): Promise<{ member: AdminTeamMemberItem }> {
    const res = await adminFetch(
      `${this.apiBase}/v1/admin/team/${encodeURIComponent(memberId)}/status`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
          Authorization: `Bearer ${accessToken}`,
        },
        body: JSON.stringify(payload),
      },
    );
    return parseJsonOrThrow<{ member: AdminTeamMemberItem }>(res);
  }

  async resetMfa(accessToken: string, memberId: string): Promise<{ member: AdminTeamMemberItem }> {
    const res = await adminFetch(
      `${this.apiBase}/v1/admin/team/${encodeURIComponent(memberId)}/reset-mfa`,
      {
        method: 'POST',
        headers: {
          Accept: 'application/json',
          Authorization: `Bearer ${accessToken}`,
        },
      },
    );
    return parseJsonOrThrow<{ member: AdminTeamMemberItem }>(res);
  }
}
