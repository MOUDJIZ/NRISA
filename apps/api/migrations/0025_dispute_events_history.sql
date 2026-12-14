-- NRISA - Migration 0025 (Étape 9.3 : Historique des litiges et décisions d'arbitrage admin)

ALTER TABLE disputes ADD COLUMN decision_outcome TEXT;
ALTER TABLE disputes ADD COLUMN refund_id TEXT REFERENCES wallet_refunds(id);

CREATE TABLE IF NOT EXISTS dispute_events (
  id TEXT PRIMARY KEY,
  dispute_id TEXT NOT NULL REFERENCES disputes(id) ON DELETE CASCADE,
  event_type TEXT NOT NULL CHECK (
    event_type IN (
      'opened',
      'status_changed',
      'note_added',
      'resolved',
      'dismissed',
      'refund_issued',
      'order_cancelled',
      'document_withdrawn'
    )
  ),
  from_status TEXT,
  to_status TEXT,
  actor_id TEXT REFERENCES users(id),
  actor_role TEXT NOT NULL,
  decision_outcome TEXT,
  refund_amount INTEGER,
  note TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_dispute_events_dispute_created
  ON dispute_events(dispute_id, created_at ASC);
