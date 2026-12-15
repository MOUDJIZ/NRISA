import { adminFetch } from './adminHttp';
import { AdminApiError } from './adminAuth';

export type SecurityAlertSeverity = 'critical' | 'high' | 'medium';
export type SecurityAlertChannel = 'telegram' | 'whatsapp' | 'webhook';

export interface SecurityAlertConfigView {
  minSeverity: SecurityAlertSeverity;
  cooldownSeconds: number;
  burstThreshold: number;
  burstWindowSeconds: number;
  telegram: {
    enabled: boolean;
    chatId: string;
    hasBotToken: boolean;
    botTokenHint: string | null;
    lastTestAt: string | null;
    lastTestStatus: string | null;
    lastTestMessage: string | null;
  };
  whatsapp: {
    enabled: boolean;
    phoneNumberId: string;
    recipientPhone: string;
    templateName: string;
    hasAccessToken: boolean;
    accessTokenHint: string | null;
    lastTestAt: string | null;
    lastTestStatus: string | null;
    lastTestMessage: string | null;
  };
  webhook: {
    enabled: boolean;
    url: string;
    hasSecret: boolean;
    secretHint: string | null;
    lastTestAt: string | null;
    lastTestStatus: string | null;
    lastTestMessage: string | null;
  };
  updatedAt: string | null;
}

export interface UpdateSecurityAlertConfigPayload {
  minSeverity?: SecurityAlertSeverity;
  cooldownSeconds?: number;
  burstThreshold?: number;
  burstWindowSeconds?: number;
  telegram?: {
    enabled?: boolean;
    chatId?: string;
    botToken?: string;
    clearBotToken?: boolean;
  };
  whatsapp?: {
    enabled?: boolean;
    phoneNumberId?: string;
    recipientPhone?: string;
    templateName?: string;
    accessToken?: string;
    clearAccessToken?: boolean;
  };
  webhook?: {
    enabled?: boolean;
    url?: string;
    secret?: string;
    clearSecret?: boolean;
  };
}

export interface SecurityAlertDeliveryItem {
  id: string;
  eventType: string;
  severity: SecurityAlertSeverity;
  surface: string;
  channel: SecurityAlertChannel;
  status: 'sent' | 'failed' | 'throttled';
  ipAddress: string | null;
  requestId: string | null;
  occurrencesInWindow: number;
  summary: string;
  httpStatus: number | null;
  errorMessage: string | null;
  createdAt: string;
}

export interface SecurityAlertDeliveriesResponse {
  items: SecurityAlertDeliveryItem[];
  total: number;
  limit: number;
  offset: number;
}

export interface TestSecurityAlertResult {
  channel: SecurityAlertChannel;
  ok: boolean;
  httpStatus: number | null;
  message: string;
  testedAt: string;
}

export interface AdminSecurityAlertsClient {
  getConfig(accessToken: string): Promise<{ config: SecurityAlertConfigView }>;
  updateConfig(
    accessToken: string,
    payload: UpdateSecurityAlertConfigPayload,
  ): Promise<{ config: SecurityAlertConfigView }>;
  testChannel(
    accessToken: string,
    channel: SecurityAlertChannel,
  ): Promise<{ result: TestSecurityAlertResult }>;
  listDeliveries(
    accessToken: string,
    query?: { channel?: string; status?: string; limit?: number; offset?: number },
  ): Promise<SecurityAlertDeliveriesResponse>;
}

export class HttpAdminSecurityAlertsClient implements AdminSecurityAlertsClient {
  constructor(
    private readonly baseUrl: string =
      import.meta.env.VITE_API_URL || 'http://127.0.0.1:8787',
  ) {}

  private async request<T>(
    accessToken: string,
    path: string,
    init: RequestInit = {},
  ): Promise<T> {
    let response: Response;
    try {
      response = await adminFetch(`${this.baseUrl}${path}`, {
        ...init,
        headers: {
          ...(init.body ? { 'Content-Type': 'application/json' } : {}),
          Authorization: `Bearer ${accessToken}`,
          ...init.headers,
        },
      });
    } catch {
      throw new AdminApiError(
        'NETWORK_ERROR',
        'Impossible de contacter le serveur des alertes de sécurité.',
      );
    }

    const data = (await response.json().catch(() => null)) as
      | T
      | { error?: { code?: string; message?: string } }
      | null;

    if (!response.ok) {
      const errObj = data && typeof data === 'object' && 'error' in data ? data.error : undefined;
      throw new AdminApiError(
        errObj?.code ?? 'SECURITY_ALERTS_ERROR',
        errObj?.message ?? 'Erreur sur les canaux d’alerte sécurité.',
        response.status,
      );
    }

    return data as T;
  }

  getConfig(accessToken: string): Promise<{ config: SecurityAlertConfigView }> {
    return this.request(accessToken, '/v1/admin/security-alerts/config', { method: 'GET' });
  }

  updateConfig(
    accessToken: string,
    payload: UpdateSecurityAlertConfigPayload,
  ): Promise<{ config: SecurityAlertConfigView }> {
    return this.request(accessToken, '/v1/admin/security-alerts/config', {
      method: 'PUT',
      body: JSON.stringify(payload),
    });
  }

  testChannel(
    accessToken: string,
    channel: SecurityAlertChannel,
  ): Promise<{ result: TestSecurityAlertResult }> {
    return this.request(accessToken, '/v1/admin/security-alerts/test', {
      method: 'POST',
      body: JSON.stringify({ channel }),
    });
  }

  listDeliveries(
    accessToken: string,
    query: { channel?: string; status?: string; limit?: number; offset?: number } = {},
  ): Promise<SecurityAlertDeliveriesResponse> {
    const params = new URLSearchParams();
    if (query.channel) params.set('channel', query.channel);
    if (query.status) params.set('status', query.status);
    if (query.limit !== undefined) params.set('limit', String(query.limit));
    if (query.offset !== undefined) params.set('offset', String(query.offset));
    const qs = params.toString();
    return this.request(
      accessToken,
      `/v1/admin/security-alerts/deliveries${qs ? `?${qs}` : ''}`,
      { method: 'GET' },
    );
  }
}
