import { adminFetch } from './adminHttp';
import { AdminApiError } from './adminAuth';

export type OtpChannel = 'email' | 'sms';
export type RegistrationChannelMode = 'email' | 'sms' | 'both';
export type EmailOtpProviderCode =
  | 'mock'
  | 'gmail_apps_script'
  | 'brevo'
  | 'resend'
  | 'custom_http';
export type SmsOtpProviderCode =
  | 'mock'
  | 'twilio'
  | 'infobip'
  | 'orange_sms'
  | 'africastalking'
  | 'custom_http';

export interface EmailOtpCatalogEntry {
  code: EmailOtpProviderCode;
  name: string;
  description: string;
  defaultApiUrl: string;
  recommended?: boolean;
  requiresApiUrl: boolean;
  requiresApiKey: boolean;
  requiresFromAddress: boolean;
  apiKeyLabel: string;
}

export interface SmsOtpCatalogEntry {
  code: SmsOtpProviderCode;
  name: string;
  description: string;
  defaultApiUrl: string;
  requiresApiUrl: boolean;
  requiresAccountId: boolean;
  requiresApiKey: boolean;
  accountIdLabel?: string;
  apiKeyLabel: string;
}

export interface OtpProviderConfigView {
  configured: boolean;
  registrationChannelMode: RegistrationChannelMode;
  defaultChannel: OtpChannel;
  email: {
    enabled: boolean;
    provider: EmailOtpProviderCode;
    fromName: string;
    fromAddress: string;
    apiUrl: string;
    hasApiKey: boolean;
    apiKeyHint: string | null;
    lastTestAt: string | null;
    lastTestStatus: string | null;
    lastTestMessage: string | null;
  };
  sms: {
    enabled: boolean;
    provider: SmsOtpProviderCode;
    senderId: string;
    apiUrl: string;
    accountId: string;
    hasApiKey: boolean;
    apiKeyHint: string | null;
    lastTestAt: string | null;
    lastTestStatus: string | null;
    lastTestMessage: string | null;
  };
  updatedBy: string | null;
  updatedAt: string | null;
}

export interface OtpProviderConfigResponse {
  config: OtpProviderConfigView;
  emailCatalog: EmailOtpCatalogEntry[];
  smsCatalog: SmsOtpCatalogEntry[];
  gmailAppsScriptTemplate: string;
}

export interface UpdateOtpProviderPayload {
  registrationChannelMode: RegistrationChannelMode;
  defaultChannel: OtpChannel;
  emailEnabled: boolean;
  emailProvider: EmailOtpProviderCode;
  emailFromName: string;
  emailFromAddress?: string;
  emailApiUrl?: string;
  emailApiKey?: string;
  clearEmailApiKey?: boolean;
  smsEnabled: boolean;
  smsProvider: SmsOtpProviderCode;
  smsSenderId: string;
  smsApiUrl?: string;
  smsAccountId?: string;
  smsApiKey?: string;
  clearSmsApiKey?: boolean;
}

export interface TestOtpDispatchResult {
  ok: boolean;
  channel: OtpChannel;
  provider: string;
  destination: string;
  status: 'ok' | 'error';
  message: string;
  testedAt: string;
}

export interface AdminOtpProvidersClient {
  getConfig(accessToken: string): Promise<OtpProviderConfigResponse>;
  updateConfig(
    accessToken: string,
    payload: UpdateOtpProviderPayload,
  ): Promise<OtpProviderConfigView>;
  testDispatch(
    accessToken: string,
    channel: OtpChannel,
    destination: string,
  ): Promise<TestOtpDispatchResult>;
}

const DEFAULT_API_BASE = import.meta.env.VITE_API_BASE_URL || 'http://127.0.0.1:8787';

export class HttpAdminOtpProvidersClient implements AdminOtpProvidersClient {
  constructor(private readonly baseUrl = DEFAULT_API_BASE) {}

  private async request<T>(
    path: string,
    accessToken: string,
    init: RequestInit = {},
  ): Promise<T> {
    const res = await adminFetch(`${this.baseUrl.replace(/\/+$/, '')}${path}`, {
      ...init,
      headers: {
        Authorization: `Bearer ${accessToken}`,
        ...(init.body ? { 'Content-Type': 'application/json' } : {}),
        ...(init.headers ?? {}),
      },
    });
    const text = await res.text();
    let parsed: Record<string, unknown> | null = null;
    if (text) {
      try {
        parsed = JSON.parse(text) as Record<string, unknown>;
      } catch {
        parsed = null;
      }
    }
    if (!res.ok) {
      const errObj = (parsed?.error ?? {}) as { code?: string; message?: string };
      throw new AdminApiError(
        errObj.code || `HTTP_${res.status}`,
        errObj.message || 'Erreur API configuration OTP.',
        res.status,
      );
    }
    return (parsed ?? {}) as T;
  }

  async getConfig(accessToken: string): Promise<OtpProviderConfigResponse> {
    return this.request<OtpProviderConfigResponse>('/v1/admin/otp-providers/config', accessToken);
  }

  async updateConfig(
    accessToken: string,
    payload: UpdateOtpProviderPayload,
  ): Promise<OtpProviderConfigView> {
    const res = await this.request<{ config: OtpProviderConfigView }>(
      '/v1/admin/otp-providers/config',
      accessToken,
      {
        method: 'PUT',
        body: JSON.stringify(payload),
      },
    );
    return res.config;
  }

  async testDispatch(
    accessToken: string,
    channel: OtpChannel,
    destination: string,
  ): Promise<TestOtpDispatchResult> {
    const res = await this.request<{ result: TestOtpDispatchResult }>(
      '/v1/admin/otp-providers/test',
      accessToken,
      {
        method: 'POST',
        body: JSON.stringify({ channel, destination }),
      },
    );
    return res.result;
  }
}

export { AdminApiError };
