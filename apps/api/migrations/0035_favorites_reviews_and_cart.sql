-- NRISA - Migration 0035 : Favoris (coups de cœur), Avis clients (notes étoiles) & Panier

-- 1. Favoris utilisateurs sur les documents publiés
CREATE TABLE IF NOT EXISTS document_favorites (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  document_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (user_id, document_id)
);

CREATE INDEX IF NOT EXISTS idx_document_favorites_doc ON document_favorites(document_id);
CREATE INDEX IF NOT EXISTS idx_document_favorites_user_created ON document_favorites(user_id, created_at DESC);

-- 2. Avis clients et notes en étoiles (1 à 5) — 1 avis par utilisateur et par document
CREATE TABLE IF NOT EXISTS document_reviews (
  id TEXT PRIMARY KEY,
  document_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  rating INTEGER NOT NULL CHECK (rating BETWEEN 1 AND 5),
  comment TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (document_id, user_id)
);

CREATE INDEX IF NOT EXISTS idx_document_reviews_doc_created ON document_reviews(document_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_document_reviews_doc_rating ON document_reviews(document_id, rating);
CREATE INDEX IF NOT EXISTS idx_document_reviews_user ON document_reviews(user_id);

-- 3. Panier persistant par utilisateur (documents physiques, quantité 1..20)
CREATE TABLE IF NOT EXISTS cart_items (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  document_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  quantity INTEGER NOT NULL CHECK (quantity >= 1 AND quantity <= 20),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (user_id, document_id)
);

CREATE INDEX IF NOT EXISTS idx_cart_items_user_updated ON cart_items(user_id, updated_at DESC);
