-- NRISA - Migration 0015 (Étape 6.6 : Suivi des lectures et répartition des revenus d'abonnement)

ALTER TABLE reading_events ADD COLUMN session_id TEXT;
ALTER TABLE reading_events ADD COLUMN duration_seconds INTEGER NOT NULL DEFAULT 0;
ALTER TABLE reading_events ADD COLUMN last_page_number INTEGER;
ALTER TABLE reading_events ADD COLUMN page_numbers_json TEXT NOT NULL DEFAULT '[]';
ALTER TABLE reading_events ADD COLUMN is_self_read INTEGER NOT NULL DEFAULT 0;
ALTER TABLE reading_events ADD COLUMN updated_at TEXT;

CREATE UNIQUE INDEX IF NOT EXISTS idx_reading_events_session_unique
  ON reading_events(session_id)
  WHERE session_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_reading_events_doc_period
  ON reading_events(document_id, period_key);

CREATE INDEX IF NOT EXISTS idx_reading_events_user_doc
  ON reading_events(user_id, document_id, recorded_at);

CREATE TABLE IF NOT EXISTS subscription_payout_cycles (
  id TEXT PRIMARY KEY,
  period_key TEXT NOT NULL,
  payout_cycle TEXT NOT NULL CHECK (payout_cycle IN ('weekly', 'monthly')),
  allocation_mode TEXT NOT NULL CHECK (allocation_mode IN ('pages_read', 'reads', 'flat')),
  currency TEXT NOT NULL DEFAULT 'XOF',
  gross_pool_amount INTEGER NOT NULL DEFAULT 0,
  commission_percent REAL NOT NULL DEFAULT 0,
  commission_amount INTEGER NOT NULL DEFAULT 0,
  distributable_amount INTEGER NOT NULL DEFAULT 0,
  distributed_amount INTEGER NOT NULL DEFAULT 0,
  unallocated_remainder INTEGER NOT NULL DEFAULT 0,
  total_reads INTEGER NOT NULL DEFAULT 0,
  total_pages_read INTEGER NOT NULL DEFAULT 0,
  eligible_sellers_count INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'completed' CHECK (status IN ('completed', 'empty')),
  executed_by TEXT REFERENCES users(id),
  period_start_at TEXT NOT NULL,
  period_end_at TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE(period_key, currency)
);

CREATE INDEX IF NOT EXISTS idx_payout_cycles_created
  ON subscription_payout_cycles(created_at DESC);

CREATE TABLE IF NOT EXISTS subscription_payout_items (
  id TEXT PRIMARY KEY,
  cycle_id TEXT NOT NULL REFERENCES subscription_payout_cycles(id) ON DELETE CASCADE,
  seller_id TEXT NOT NULL REFERENCES users(id),
  wallet_id TEXT NOT NULL REFERENCES wallets(id),
  ledger_entry_id TEXT REFERENCES ledger_entries(id),
  reads_count INTEGER NOT NULL DEFAULT 0,
  pages_read INTEGER NOT NULL DEFAULT 0,
  weight_value INTEGER NOT NULL DEFAULT 0,
  share_ratio REAL NOT NULL DEFAULT 0,
  amount INTEGER NOT NULL DEFAULT 0,
  currency TEXT NOT NULL DEFAULT 'XOF',
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE(cycle_id, seller_id)
);

CREATE INDEX IF NOT EXISTS idx_payout_items_seller
  ON subscription_payout_items(seller_id, created_at DESC);
