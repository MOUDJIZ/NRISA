-- NRISA - Migration 0026 (Étape 9.4 : Campagnes de notifications envoyées à tous ou à un groupe)

CREATE TABLE IF NOT EXISTS notification_campaigns (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  body TEXT NOT NULL,
  channel TEXT NOT NULL CHECK (channel IN ('push', 'in_app', 'sms')),
  target_group TEXT NOT NULL CHECK (
    target_group IN ('all', 'clients', 'sellers', 'couriers', 'subscribers', 'country')
  ),
  target_country TEXT,
  recipients_count INTEGER NOT NULL DEFAULT 0 CHECK (recipients_count >= 0),
  sms_sent_count INTEGER NOT NULL DEFAULT 0 CHECK (sms_sent_count >= 0),
  created_by TEXT NOT NULL REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_notification_campaigns_created
  ON notification_campaigns(created_at DESC);
