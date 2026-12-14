-- NRISA - Migration 0032 : Configuration des passerelles API de paiement & mode manuel strict (Bloc A)

CREATE TABLE IF NOT EXISTS payment_provider_configs (
  id TEXT PRIMARY KEY,
  provider_code TEXT NOT NULL CHECK (
    provider_code IN ('sandbox', 'ligdicash', 'cinetpay', 'fedapay', 'paydunya', 'paystack', 'custom_http')
  ),
  display_name TEXT NOT NULL,
  mode TEXT NOT NULL DEFAULT 'sandbox' CHECK (mode IN ('sandbox', 'live')),
  is_active INTEGER NOT NULL DEFAULT 1,
  base_url TEXT,
  public_key TEXT,
  api_secret_enc TEXT,
  api_secret_hint TEXT,
  webhook_secret_enc TEXT,
  webhook_secret_hint TEXT,
  callback_url TEXT,
  supported_methods_json TEXT NOT NULL DEFAULT '["mobile_money","card"]',
  require_manual_payment_approval INTEGER NOT NULL DEFAULT 0,
  enforce_manual_withdrawals INTEGER NOT NULL DEFAULT 1,
  disable_auto_renew_subscriptions INTEGER NOT NULL DEFAULT 1,
  last_tested_at TEXT,
  last_test_status TEXT CHECK (last_test_status IN ('ok', 'error') OR last_test_status IS NULL),
  last_test_message TEXT,
  updated_by TEXT REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

ALTER TABLE payment_transactions ADD COLUMN manual_approval_status TEXT
  CHECK (manual_approval_status IN ('awaiting_admin', 'approved', 'rejected') OR manual_approval_status IS NULL);
ALTER TABLE payment_transactions ADD COLUMN manual_reviewed_by TEXT REFERENCES users(id);
ALTER TABLE payment_transactions ADD COLUMN manual_reviewed_at TEXT;
ALTER TABLE payment_transactions ADD COLUMN manual_review_note TEXT;
ALTER TABLE payment_transactions ADD COLUMN webhook_confirmed_at TEXT;

CREATE INDEX IF NOT EXISTS idx_payment_tx_manual_status
  ON payment_transactions(status, manual_approval_status, created_at DESC);
