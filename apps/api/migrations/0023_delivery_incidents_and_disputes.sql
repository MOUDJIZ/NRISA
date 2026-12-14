-- Phase 8 - Étape 8.6 : Cas particuliers (aucun livreur, client absent, annulation en cours de course, litige)

ALTER TABLE deliveries ADD COLUMN incident_type TEXT;
ALTER TABLE deliveries ADD COLUMN incident_note TEXT;
ALTER TABLE deliveries ADD COLUMN client_absent_reported_at TEXT;

ALTER TABLE disputes ADD COLUMN delivery_id TEXT REFERENCES deliveries(id);
ALTER TABLE disputes ADD COLUMN reporter_role TEXT;

CREATE INDEX IF NOT EXISTS idx_disputes_order_status ON disputes(order_id, status);
CREATE INDEX IF NOT EXISTS idx_disputes_delivery ON disputes(delivery_id);
