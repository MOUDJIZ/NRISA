-- NRISA - Migration 0014 (Étape 6.5 : Liens temporaires R2 pour abonnés actifs seulement)

CREATE TABLE IF NOT EXISTS reader_temp_links (
  id TEXT PRIMARY KEY,
  session_id TEXT,
  user_id TEXT NOT NULL REFERENCES users(id),
  subscription_id TEXT NOT NULL REFERENCES subscriptions(id),
  document_id TEXT NOT NULL REFERENCES documents(id),
  r2_key TEXT NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  max_uses INTEGER NOT NULL DEFAULT 1,
  use_count INTEGER NOT NULL DEFAULT 0,
  expires_at TEXT NOT NULL,
  revoked_at TEXT,
  revoked_reason TEXT,
  issued_ip TEXT,
  issued_device_info TEXT,
  last_used_at TEXT,
  last_used_ip TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_reader_temp_links_user_doc
  ON reader_temp_links(user_id, document_id, revoked_at, expires_at);

CREATE INDEX IF NOT EXISTS idx_reader_temp_links_subscription
  ON reader_temp_links(subscription_id, revoked_at);

CREATE INDEX IF NOT EXISTS idx_reader_temp_links_document
  ON reader_temp_links(document_id, revoked_at);

CREATE INDEX IF NOT EXISTS idx_reader_temp_links_expires
  ON reader_temp_links(expires_at);
