-- NRISA - Migration 0004 (Étape 3.1 : Catégories du catalogue, lien documents et index de recherche)

CREATE TABLE IF NOT EXISTS categories (
  id TEXT PRIMARY KEY,
  slug TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  icon_name TEXT NOT NULL DEFAULT 'book-open',
  display_order INTEGER NOT NULL DEFAULT 0,
  is_active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_categories_active_order
  ON categories(is_active, display_order, name);

ALTER TABLE documents ADD COLUMN category_id TEXT REFERENCES categories(id);

CREATE INDEX IF NOT EXISTS idx_documents_category_id
  ON documents(category_id);

CREATE INDEX IF NOT EXISTS idx_documents_status_created
  ON documents(validation_status, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_documents_price
  ON documents(validation_status, price_amount);

CREATE INDEX IF NOT EXISTS idx_documents_country
  ON documents(country_code, validation_status);

INSERT OR IGNORE INTO categories (id, slug, name, description, icon_name, display_order, is_active) VALUES
('cat_academique', 'academique', 'Académique & Université', 'Polycopiés, thèses, mémoires et supports de cours universitaires.', 'graduation-cap', 1, 1),
('cat_concours', 'concours-examens', 'Concours & Examens', 'Annales corrigées et préparation aux concours directs et professionnels.', 'award', 2, 1),
('cat_droit', 'droit-fiscalite', 'Droit & Fiscalité', 'Codes, textes juridiques, OHADA, fiscalité et procédures.', 'scale', 3, 1),
('cat_gestion', 'gestion-finance', 'Gestion & Finance', 'Comptabilité SYSCOHADA, entrepreneuriat, gestion de projet.', 'briefcase', 4, 1),
('cat_tech', 'informatique-tech', 'Informatique & Tech', 'Programmation, réseaux, cybersécurité et architecture cloud.', 'laptop', 5, 1),
('cat_guides', 'guides-pratiques', 'Guides pratiques', 'Manuels techniques, agriculture, santé et vie quotidienne.', 'book-open', 6, 1),
('cat_litterature', 'litterature-culture', 'Littérature & Culture', 'Romans, essais, histoire et patrimoine culturel.', 'library', 7, 1);
