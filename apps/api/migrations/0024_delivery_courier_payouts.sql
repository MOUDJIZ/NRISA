-- Phase 8 - Étape 8.7 : Versement idempotent des gains livreur dans son portefeuille après livraison validée

ALTER TABLE deliveries ADD COLUMN platform_delivery_commission INTEGER NOT NULL DEFAULT 0 CHECK (platform_delivery_commission >= 0);
ALTER TABLE deliveries ADD COLUMN payout_ledger_entry_id TEXT REFERENCES ledger_entries(id);
ALTER TABLE deliveries ADD COLUMN payout_credited_at TEXT;

CREATE INDEX IF NOT EXISTS idx_deliveries_courier_delivered
  ON deliveries(courier_id, status, delivered_at);
