-- NRISA - Migration 0012 (Étape 6.2 : Souscription par portefeuille ou paiement direct et activation immédiate)

ALTER TABLE payment_transactions ADD COLUMN metadata_json TEXT NOT NULL DEFAULT '{}';

ALTER TABLE subscriptions ADD COLUMN payment_method TEXT NOT NULL DEFAULT 'wallet';
ALTER TABLE subscriptions ADD COLUMN price_paid INTEGER NOT NULL DEFAULT 0;
ALTER TABLE subscriptions ADD COLUMN currency TEXT NOT NULL DEFAULT 'XOF';
ALTER TABLE subscriptions ADD COLUMN ledger_entry_id TEXT REFERENCES ledger_entries(id);
ALTER TABLE subscriptions ADD COLUMN payment_transaction_id TEXT REFERENCES payment_transactions(id);
ALTER TABLE subscriptions ADD COLUMN client_idempotency_key TEXT;
ALTER TABLE subscriptions ADD COLUMN last_reminder_sent_at TEXT;

CREATE UNIQUE INDEX IF NOT EXISTS idx_subscriptions_client_idem
  ON subscriptions(client_idempotency_key)
  WHERE client_idempotency_key IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS idx_subscriptions_payment_tx
  ON subscriptions(payment_transaction_id)
  WHERE payment_transaction_id IS NOT NULL;
