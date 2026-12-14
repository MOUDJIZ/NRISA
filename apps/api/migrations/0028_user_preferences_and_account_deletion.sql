-- NRISA - Migration 0028 (Étape 10.1 : Préférences utilisateur, apparence, notifications et suppression de compte)

ALTER TABLE users ADD COLUMN deleted_at TEXT;
ALTER TABLE users ADD COLUMN deletion_reason TEXT;

CREATE TABLE IF NOT EXISTS user_preferences (
  user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  appearance_mode TEXT NOT NULL DEFAULT 'system' CHECK (appearance_mode IN ('system', 'light', 'dark')),
  notify_push_orders INTEGER NOT NULL DEFAULT 1,
  notify_push_subscriptions INTEGER NOT NULL DEFAULT 1,
  notify_push_promotions INTEGER NOT NULL DEFAULT 1,
  notify_sms_security INTEGER NOT NULL DEFAULT 1,
  notify_sms_orders INTEGER NOT NULL DEFAULT 1,
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
