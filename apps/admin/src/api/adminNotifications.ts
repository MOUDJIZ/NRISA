import { adminFetch } from './adminHttp';
import { AdminApiError } from './adminAuth';

export type AdminBroadcastGroup =
  | 'all'
  | 'clients'
  | 'sellers'
  | 'couriers'
  | 'subscribers'
  | 'country';
export type AdminBroadcastChannel = 'push' | 'in_app' | 'sms';

export interface AdminAudiencePreviewResponse {
  targetGroup: AdminBroadcastGroup;
  countryCode: string | null;
  recipientsCount: number;
  withPhoneCount: number;
}

export interface AdminNotificationCampaignItem {
  id: string;
  title: string;
  body: string;
  channel: AdminBroadcastChannel;
  targetGroup: AdminBroadcastGroup;
  targetCountry: string | null;
  recipientsCount: number;
  smsSentCount: number;
  createdBy: {
    id: string;
    fullName: string;
  };
  createdAt: string;
}

export interface AdminCampaignsListResponse {
  campaigns: AdminNotificationCampaignItem[];
  total: number;
  limit: number;
  offset: number;
  summary: {
    totalCampaigns: number;
    totalRecipientsReached: number;
    totalSmsSent: number;
  };
}

export interface SendBroadcastPayload {
  title: string;
  body: string;
  channel: AdminBroadcastChannel;
  targetGroup: AdminBroadcastGroup;
  countryCode?: string;
}

export interface AdminNotificationsClient {
  previewAudience(
    accessToken: string,
    params: { targetGroup: AdminBroadcastGroup; countryCode?: string },
  ): Promise<AdminAudiencePreviewResponse>;
  listCampaigns(
    accessToken: string,
    params?: { targetGroup?: AdminBroadcastGroup; channel?: AdminBroadcastChannel; limit?: number },
  ): Promise<AdminCampaignsListResponse>;
  sendBroadcast(
    accessToken: string,
    payload: SendBroadcastPayload,
  ): Promise<{ campaign: AdminNotificationCampaignItem }>;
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
      errObj?.code || 'ADMIN_NOTIFICATIONS_ERROR',
      errObj?.message || 'Erreur lors de la gestion des notifications.',
      res.status,
    );
  }
  return data as T;
}

export class HttpAdminNotificationsClient implements AdminNotificationsClient {
  constructor(private readonly apiBase: string = DEFAULT_API_BASE) {}

  async previewAudience(
    accessToken: string,
    params: { targetGroup: AdminBroadcastGroup; countryCode?: string },
  ): Promise<AdminAudiencePreviewResponse> {
    const qs = new URLSearchParams();
    qs.set('targetGroup', params.targetGroup);
    if (params.countryCode) qs.set('countryCode', params.countryCode);

    const res = await adminFetch(
      `${this.apiBase}/v1/admin/notifications/audience-preview?${qs.toString()}`,
      {
        method: 'GET',
        headers: {
          Accept: 'application/json',
          Authorization: `Bearer ${accessToken}`,
        },
      },
    );
    return parseJsonOrThrow<AdminAudiencePreviewResponse>(res);
  }

  async listCampaigns(
    accessToken: string,
    params: {
      targetGroup?: AdminBroadcastGroup;
      channel?: AdminBroadcastChannel;
      limit?: number;
    } = {},
  ): Promise<AdminCampaignsListResponse> {
    const qs = new URLSearchParams();
    if (params.targetGroup) qs.set('targetGroup', params.targetGroup);
    if (params.channel) qs.set('channel', params.channel);
    if (params.limit !== undefined) qs.set('limit', String(params.limit));
    const query = qs.toString();

    const res = await adminFetch(
      `${this.apiBase}/v1/admin/notifications/campaigns${query ? `?${query}` : ''}`,
      {
        method: 'GET',
        headers: {
          Accept: 'application/json',
          Authorization: `Bearer ${accessToken}`,
        },
      },
    );
    return parseJsonOrThrow<AdminCampaignsListResponse>(res);
  }

  async sendBroadcast(
    accessToken: string,
    payload: SendBroadcastPayload,
  ): Promise<{ campaign: AdminNotificationCampaignItem }> {
    const res = await adminFetch(`${this.apiBase}/v1/admin/notifications/broadcast`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
        Authorization: `Bearer ${accessToken}`,
      },
      body: JSON.stringify(payload),
    });
    return parseJsonOrThrow<{ campaign: AdminNotificationCampaignItem }>(res);
  }
}
