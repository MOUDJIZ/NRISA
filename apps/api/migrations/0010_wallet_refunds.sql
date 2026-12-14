-- NRISA - Migration 0010 (Étape 5.7 : Remboursements dans le portefeuille en cas d'annulation ou de litige)

CREATE TABLE IF NOT EXISTS wallet_refunds (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id),
  wallet_id TEXT NOT NULL REFERENCES wallets(id),
  source_type TEXT NOT NULL CHECK (
    source_type IN ('order_cancellation', 'dispute', 'payment_adjustment', 'subscription_cancellation')
  ),
  source_id TEXT NOT NULL,
  original_ledger_entry_id TEXT REFERENCES ledger_entries(id),
  amount INTEGER NOT NULL CHECK (amount > 0),
  currency TEXT NOT NULL DEFAULT 'XOF',
  reason TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'completed' CHECK (status IN ('completed')),
  refund_ledger_entry_id TEXT NOT NULL UNIQUE REFERENCES ledger_entries(id),
  issued_by TEXT REFERENCES users(id),
  idempotency_key TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_wallet_refunds_user_created
  ON wallet_refunds(user_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_wallet_refunds_source
  ON wallet_refunds(source_type, source_id);

CREATE INDEX IF NOT EXISTS idx_wallet_refunds_original_ledger
  ON wallet_refunds(original_ledger_entry_id);
