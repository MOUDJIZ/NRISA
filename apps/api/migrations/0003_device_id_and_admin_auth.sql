-- NRISA - Migration 0003 (Correctif 1.6 device_id_hash + Étape 1.7 Auth Admin 2FA & sessions courtes)

ALTER TABLE refresh_tokens ADD COLUMN device_id_hash TEXT;
CREATE INDEX IF NOT EXISTS idx_refresh_tokens_device_id ON refresh_tokens(user_id, device_id_hash);

ALTER TABLE users ADD COLUMN totp_last_step INTEGER;

-- Défis éphémères de double authentification admin (usage unique, durée 5 min)
CREATE TABLE IF NOT EXISTS admin_mfa_challenges (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  purpose TEXT NOT NULL CHECK (purpose IN ('enroll', 'verify')),
  pending_secret_enc TEXT,
  attempts INTEGER NOT NULL DEFAULT 0,
  expires_at TEXT NOT NULL,
  consumed_at TEXT,
  ip_address TEXT,
  user_agent TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_admin_mfa_challenges_user ON admin_mfa_challenges(user_id);

-- Sessions courtes administrateur avec suivi d'inactivité et date de dernière re-confirmation sensible
CREATE TABLE IF NOT EXISTS admin_sessions (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  ip_address TEXT,
  user_agent TEXT,
  mfa_verified_at TEXT NOT NULL,
  last_activity_at TEXT NOT NULL,
  last_reauth_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  revoked_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_admin_sessions_user ON admin_sessions(user_id, revoked_at);
