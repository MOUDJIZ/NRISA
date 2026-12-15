-- NRISA - Phase 3 : Canaux d'alertes sécurité temps réel (Telegram, WhatsApp Cloud API, Webhook SOAR HMAC)
-- Secrets chiffrés au repos en AES-256-GCM ; historique des envois et anti-spam (cooldown) stockés en D1.

PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS security_alert_channels (
  id TEXT PRIMARY KEY,

  -- Politique globale de déclenchement et anti-spam
  min_severity TEXT NOT NULL DEFAULT 'high'
    CHECK (min_severity IN ('critical', 'high', 'medium')),
  cooldown_seconds INTEGER NOT NULL DEFAULT 120
    CHECK (cooldown_seconds >= 10 AND cooldown_seconds <= 3600),
  burst_threshold INTEGER NOT NULL DEFAULT 5
    CHECK (burst_threshold >= 2 AND burst_threshold <= 100),
  burst_window_seconds INTEGER NOT NULL DEFAULT 300
    CHECK (burst_window_seconds >= 60 AND burst_window_seconds <= 3600),

  -- Canal Telegram Bot API
  telegram_enabled INTEGER NOT NULL DEFAULT 0 CHECK (telegram_enabled IN (0, 1)),
  telegram_chat_id TEXT,
  telegram_bot_token_enc TEXT,
  telegram_bot_token_hint TEXT,
  last_telegram_test_at TEXT,
  last_telegram_test_status TEXT,
  last_telegram_test_message TEXT,

  -- Canal WhatsApp (Meta Cloud API)
  whatsapp_enabled INTEGER NOT NULL DEFAULT 0 CHECK (whatsapp_enabled IN (0, 1)),
  whatsapp_phone_number_id TEXT,
  whatsapp_recipient_phone TEXT,
  whatsapp_template_name TEXT,
  whatsapp_access_token_enc TEXT,
  whatsapp_access_token_hint TEXT,
  last_whatsapp_test_at TEXT,
  last_whatsapp_test_status TEXT,
  last_whatsapp_test_message TEXT,

  -- Canal Webhook SOAR (signé HMAC-SHA256 pour n8n / Cloudflare WAF en Phase 4)
  webhook_enabled INTEGER NOT NULL DEFAULT 0 CHECK (webhook_enabled IN (0, 1)),
  webhook_url TEXT,
  webhook_secret_enc TEXT,
  webhook_secret_hint TEXT,
  last_webhook_test_at TEXT,
  last_webhook_test_status TEXT,
  last_webhook_test_message TEXT,

  updated_by TEXT REFERENCES users(id),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS security_alert_deliveries (
  id TEXT PRIMARY KEY,
  event_type TEXT NOT NULL,
  severity TEXT NOT NULL CHECK (severity IN ('critical', 'high', 'medium')),
  surface TEXT NOT NULL,
  channel TEXT NOT NULL CHECK (channel IN ('telegram', 'whatsapp', 'webhook')),
  status TEXT NOT NULL CHECK (status IN ('sent', 'failed', 'throttled')),
  ip_address TEXT,
  request_id TEXT,
  occurrences_in_window INTEGER NOT NULL DEFAULT 1,
  summary TEXT NOT NULL,
  http_status INTEGER,
  error_message TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_sec_alert_deliveries_created
  ON security_alert_deliveries(created_at DESC);

CREATE INDEX IF NOT EXISTS idx_sec_alert_deliveries_cooldown
  ON security_alert_deliveries(event_type, ip_address, channel, status, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_security_logs_burst
  ON security_logs(event_type, ip_address, created_at DESC);
