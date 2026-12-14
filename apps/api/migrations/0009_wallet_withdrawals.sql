-- NRISA - Migration 0009 (Étape 5.6 : Demandes de retrait vendeurs et livreurs vers Mobile Money)

CREATE TABLE IF NOT EXISTS withdrawal_requests (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id),
  wallet_id TEXT NOT NULL REFERENCES wallets(id),
  requester_role TEXT NOT NULL CHECK (requester_role IN ('seller', 'courier')),
  amount INTEGER NOT NULL CHECK (amount > 0),
  currency TEXT NOT NULL DEFAULT 'XOF',
  destination_phone TEXT NOT NULL,
  operator_name TEXT,
  approval_mode TEXT NOT NULL CHECK (approval_mode IN ('manual', 'auto')),
  delay_hours INTEGER NOT NULL DEFAULT 24 CHECK (delay_hours >= 0),
  eligible_at TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected', 'cancelled', 'completed')),
  debit_ledger_entry_id TEXT NOT NULL UNIQUE REFERENCES ledger_entries(id),
  refund_ledger_entry_id TEXT UNIQUE REFERENCES ledger_entries(id),
  payout_reference TEXT,
  rejection_reason TEXT,
  reviewed_by TEXT REFERENCES users(id),
  reviewed_at TEXT,
  completed_at TEXT,
  client_idempotency_key TEXT UNIQUE,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_withdrawals_user_created
  ON withdrawal_requests(user_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_withdrawals_status_created
  ON withdrawal_requests(status, created_at DESC);
