export type AppEnvironment = 'development' | 'staging' | 'production' | 'test';

export interface EnvBindings {
  DB: D1Database;
  DOCS_BUCKET: R2Bucket;
  SETTINGS_KV: KVNamespace;
  DELIVERY_TRACKER: DurableObjectNamespace;

  APP_NAME: string;
  ENVIRONMENT: AppEnvironment;
  DEFAULT_COUNTRY: string;
  DEFAULT_CURRENCY: string;
  DEFAULT_LOCALE: string;
  CORS_ALLOWED_ORIGINS: string;

  JWT_ACCESS_SECRET?: string;
  JWT_REFRESH_SECRET?: string;
  ADMIN_TOTP_SECRET?: string;
  DOCS_ENCRYPTION_SECRET?: string;
  READER_LINK_SECRET?: string;
  READER_TEMP_LINK_TTL_SECONDS?: string;
  OTP_PEPPER?: string;
  TURNSTILE_SECRET_KEY?: string;
  APP_INTEGRITY_ENFORCED?: string;
  GOOGLE_PLAY_INTEGRITY_PACKAGE_NAME?: string;
  GOOGLE_PLAY_INTEGRITY_SERVICE_ACCOUNT_JSON?: string;
  APPLE_APP_ATTEST_APP_ID?: string;
  CLOUDFLARE_ORIGIN_SECRET?: string;
  CLOUDFLARE_ACCESS_REQUIRED?: string;
  CLOUDFLARE_ACCESS_TEAM_DOMAIN?: string;
  CLOUDFLARE_ACCESS_AUD?: string;
  ADMIN_SESSION_MAX_SECONDS?: string;
  ADMIN_SESSION_INACTIVITY_SECONDS?: string;
  PAYMENT_WEBHOOK_SECRET?: string;
  SMS_PROVIDER_API_KEY?: string;
  ALERT_WEBHOOK_URL?: string;
}

export type AdminInternalRole = 'super_admin' | 'moderator' | 'finance';

export interface AuthUser {
  id: string;
  roles: string[];
  tokenId: string;
  tokenFamily?: string;
}

export interface AdminAuthUser {
  id: string;
  email: string | null;
  fullName: string;
  internalRole: AdminInternalRole;
  permissions?: string[];
  sessionId: string;
  lastReauthAt: string;
}

export interface AppVariables {
  requestId: string;
  requestStartMs: number;
  authUser?: AuthUser;
  adminUser?: AdminAuthUser;
}

export interface AppContext {
  Bindings: EnvBindings;
  Variables: AppVariables;
}
