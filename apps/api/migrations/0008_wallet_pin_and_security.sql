-- NRISA - Migration 0008 (Étape 5.4 : Code PIN de paiement, verrouillage progressif et alertes)

ALTER TABLE wallets ADD COLUMN pin_failed_attempts INTEGER NOT NULL DEFAULT 0;
ALTER TABLE wallets ADD COLUMN pin_locked_until TEXT;
ALTER TABLE wallets ADD COLUMN pin_updated_at TEXT;
