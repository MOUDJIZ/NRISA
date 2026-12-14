-- NRISA - Bloc C : Personnalisation visuelle (Apparence : logo, entête et barre de pied de page)
-- Permet au Super-admin de gérer le logo en haut à gauche, l'affichage et les couleurs de l'entête,
-- ainsi que la couleur de la barre de pied de page et de ses icônes dans l'application Flutter.

PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS app_branding_configs (
  id TEXT PRIMARY KEY,
  app_title TEXT NOT NULL DEFAULT 'NRISA',
  show_logo INTEGER NOT NULL DEFAULT 1 CHECK (show_logo IN (0, 1)),
  logo_r2_key TEXT,
  logo_mime_type TEXT,
  logo_version INTEGER NOT NULL DEFAULT 0,
  show_header INTEGER NOT NULL DEFAULT 1 CHECK (show_header IN (0, 1)),
  header_bg_color TEXT,
  header_text_color TEXT,
  footer_bg_color TEXT,
  footer_active_icon_color TEXT,
  footer_inactive_icon_color TEXT,
  updated_by TEXT REFERENCES users(id),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
