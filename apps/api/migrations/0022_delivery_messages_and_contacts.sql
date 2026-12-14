-- Phase 8 - Étape 8.5 : Messagerie intégrée et appels tracés entre client, livreur et vendeur

CREATE TABLE IF NOT EXISTS delivery_messages (
  id TEXT PRIMARY KEY,
  delivery_id TEXT NOT NULL REFERENCES deliveries(id) ON DELETE CASCADE,
  order_id TEXT NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  sender_id TEXT NOT NULL REFERENCES users(id),
  sender_role TEXT NOT NULL CHECK (sender_role IN ('buyer', 'seller', 'courier', 'admin')),
  recipient_role TEXT NOT NULL DEFAULT 'all' CHECK (recipient_role IN ('all', 'buyer', 'seller', 'courier')),
  message_type TEXT NOT NULL DEFAULT 'text' CHECK (message_type IN ('text', 'quick_reply', 'call_attempt', 'system')),
  body TEXT NOT NULL,
  read_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_delivery_messages_delivery_created
  ON delivery_messages(delivery_id, created_at);
