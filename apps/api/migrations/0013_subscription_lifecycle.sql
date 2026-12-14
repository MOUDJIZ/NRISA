-- NRISA - Migration 0013 (Étape 6.3 : Renouvellement automatique, rappels, délai de grâce, expiration)

ALTER TABLE subscriptions ADD COLUMN renewed_count INTEGER NOT NULL DEFAULT 0;
ALTER TABLE subscriptions ADD COLUMN last_renewed_at TEXT;
ALTER TABLE subscriptions ADD COLUMN renewal_attempts INTEGER NOT NULL DEFAULT 0;
ALTER TABLE subscriptions ADD COLUMN last_renewal_attempt_at TEXT;
ALTER TABLE subscriptions ADD COLUMN last_renewal_error TEXT;
ALTER TABLE subscriptions ADD COLUMN grace_notified_at TEXT;
ALTER TABLE subscriptions ADD COLUMN expired_notified_at TEXT;
ALTER TABLE subscriptions ADD COLUMN revoked_at TEXT;

CREATE INDEX IF NOT EXISTS idx_subscriptions_status_ends_at
  ON subscriptions(status, ends_at);

CREATE INDEX IF NOT EXISTS idx_subscriptions_status_grace_ends_at
  ON subscriptions(status, grace_ends_at);
