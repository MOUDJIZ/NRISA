-- NRISA - Migration 0007 (Étape 5.2 : Recharges portefeuille via agrégateur et webhooks signés)

CREATE TABLE IF NOT EXISTS payment_transactions (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id),
  wallet_id TEXT NOT NULL REFERENCES wallets(id),
  purpose TEXT NOT NULL CHECK (purpose IN ('wallet_topup', 'order_payment', 'subscription_payment')),
  payment_method TEXT NOT NULL CHECK (payment_method IN ('mobile_money', 'card')),
  provider_name TEXT NOT NULL DEFAULT 'nrisa_aggregator',
  provider_reference TEXT UNIQUE,
  country_code TEXT NOT NULL DEFAULT 'BF',
  currency TEXT NOT NULL DEFAULT 'XOF',
  amount INTEGER NOT NULL CHECK (amount > 0),
  fee_amount INTEGER NOT NULL DEFAULT 0 CHECK (fee_amount >= 0),
  total_charged INTEGER NOT NULL CHECK (total_charged > 0),
  customer_phone TEXT,
  checkout_url TEXT,
  instructions TEXT,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'succeeded', 'failed', 'cancelled', 'expired')),
  failure_reason TEXT,
  ledger_entry_id TEXT REFERENCES ledger_entries(id),
  client_idempotency_key TEXT UNIQUE,
  expires_at TEXT NOT NULL,
  completed_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_payment_tx_user_created
  ON payment_transactions(user_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_payment_tx_status_created
  ON payment_transactions(status, created_at DESC);

CREATE TABLE IF NOT EXISTS payment_webhook_events (
  id TEXT PRIMARY KEY,
  provider_name TEXT NOT NULL,
  provider_event_id TEXT NOT NULL UNIQUE,
  payment_transaction_id TEXT REFERENCES payment_transactions(id),
  event_type TEXT NOT NULL,
  signature_valid INTEGER NOT NULL,
  payload_sha256 TEXT NOT NULL,
  processing_status TEXT NOT NULL CHECK (processing_status IN ('processed', 'duplicate', 'ignored', 'rejected')),
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_payment_webhook_tx
  ON payment_webhook_events(payment_transaction_id, created_at DESC);
