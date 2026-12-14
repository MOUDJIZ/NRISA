-- NRISA - Migration 0018 (Étape 7.3 : Gestion du stock vendeur et historique des statuts de commande)

CREATE TABLE IF NOT EXISTS document_stock_movements (
  id TEXT PRIMARY KEY,
  document_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  seller_id TEXT NOT NULL REFERENCES users(id),
  order_id TEXT REFERENCES orders(id),
  movement_type TEXT NOT NULL CHECK (
    movement_type IN ('order_reserved', 'order_restored', 'seller_restock', 'seller_adjustment')
  ),
  delta INTEGER NOT NULL,
  stock_before INTEGER NOT NULL CHECK (stock_before >= 0),
  stock_after INTEGER NOT NULL CHECK (stock_after >= 0),
  note TEXT,
  actor_id TEXT REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_stock_movements_doc
  ON document_stock_movements(document_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_stock_movements_seller
  ON document_stock_movements(seller_id, created_at DESC);

CREATE TABLE IF NOT EXISTS order_status_events (
  id TEXT PRIMARY KEY,
  order_id TEXT NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  from_status TEXT,
  to_status TEXT NOT NULL,
  actor_id TEXT REFERENCES users(id),
  actor_role TEXT NOT NULL CHECK (actor_role IN ('buyer', 'seller', 'courier', 'admin', 'system')),
  note TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_order_status_events_order
  ON order_status_events(order_id, created_at ASC);
