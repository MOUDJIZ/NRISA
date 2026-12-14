-- NRISA - Migration 0005 (Étape 4.5 : Signalement de contenu et retrait par l'admin)

ALTER TABLE disputes ADD COLUMN category TEXT NOT NULL DEFAULT 'other';
ALTER TABLE disputes ADD COLUMN details TEXT;

CREATE INDEX IF NOT EXISTS idx_disputes_document_status
  ON disputes(document_id, status);

CREATE INDEX IF NOT EXISTS idx_disputes_reporter_document
  ON disputes(reporter_id, document_id, status);

CREATE INDEX IF NOT EXISTS idx_disputes_status_created
  ON disputes(status, created_at DESC);
