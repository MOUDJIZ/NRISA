-- Phase 8 - Étape 8.2 : Attribution des courses (délai d'acceptation, rayon par vague, refus explicites)

ALTER TABLE deliveries ADD COLUMN search_radius_km REAL;
ALTER TABLE deliveries ADD COLUMN accept_deadline_at TEXT;
ALTER TABLE deliveries ADD COLUMN dispatch_attempt INTEGER NOT NULL DEFAULT 1;

CREATE TABLE IF NOT EXISTS delivery_declines (
  delivery_id TEXT NOT NULL REFERENCES deliveries(id) ON DELETE CASCADE,
  courier_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  reason TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (delivery_id, courier_id)
);

CREATE INDEX IF NOT EXISTS idx_deliveries_searching_deadline
  ON deliveries(status, accept_deadline_at)
  WHERE status = 'searching';

CREATE INDEX IF NOT EXISTS idx_delivery_declines_courier
  ON delivery_declines(courier_id, delivery_id);
