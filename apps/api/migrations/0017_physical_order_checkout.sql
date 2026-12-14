-- NRISA - Migration 0017 (Étape 7.2 : Commande physique, calcul frais de livraison et paiement)

ALTER TABLE orders ADD COLUMN delivery_address_id TEXT REFERENCES delivery_addresses(id);
ALTER TABLE orders ADD COLUMN recipient_name TEXT;
ALTER TABLE orders ADD COLUMN recipient_phone TEXT;
ALTER TABLE orders ADD COLUMN delivery_city TEXT;
ALTER TABLE orders ADD COLUMN delivery_landmark TEXT;
ALTER TABLE orders ADD COLUMN delivery_instructions TEXT;
ALTER TABLE orders ADD COLUMN distance_km REAL;
ALTER TABLE orders ADD COLUMN pricing_mode TEXT;
ALTER TABLE orders ADD COLUMN subtotal_amount INTEGER NOT NULL DEFAULT 0;
ALTER TABLE orders ADD COLUMN payment_method TEXT NOT NULL DEFAULT 'wallet';
ALTER TABLE orders ADD COLUMN payment_fee_amount INTEGER NOT NULL DEFAULT 0;
ALTER TABLE orders ADD COLUMN ledger_entry_id TEXT REFERENCES ledger_entries(id);
ALTER TABLE orders ADD COLUMN payment_transaction_id TEXT REFERENCES payment_transactions(id);
ALTER TABLE orders ADD COLUMN client_idempotency_key TEXT;
ALTER TABLE orders ADD COLUMN handoff_code_enc TEXT;
ALTER TABLE orders ADD COLUMN paid_at TEXT;

CREATE UNIQUE INDEX IF NOT EXISTS idx_orders_client_idem
  ON orders(client_idempotency_key)
  WHERE client_idempotency_key IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS idx_orders_payment_tx
  ON orders(payment_transaction_id)
  WHERE payment_transaction_id IS NOT NULL;
