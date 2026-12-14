-- NRISA - Migration 0006 (Étape 5.1 : Intégrité et indexation du registre immuable des mouvements)

CREATE INDEX IF NOT EXISTS idx_ledger_wallet_type_created
  ON ledger_entries(wallet_id, entry_type, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_ledger_wallet_direction
  ON ledger_entries(wallet_id, direction);

CREATE INDEX IF NOT EXISTS idx_ledger_reference
  ON ledger_entries(reference_type, reference_id);

CREATE TRIGGER IF NOT EXISTS prevent_wallet_delete_with_ledger
BEFORE DELETE ON wallets
WHEN EXISTS (SELECT 1 FROM ledger_entries WHERE wallet_id = OLD.id)
BEGIN
  SELECT RAISE(ABORT, 'wallet with ledger_entries cannot be deleted');
END;
