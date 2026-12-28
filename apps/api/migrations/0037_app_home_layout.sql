-- NRISA - Vitrine & mise en page de l'écran d'accueil mobile (Hero multi-slides, 3 pilules, grille catalogue)
-- Stocke la configuration JSON validée côté serveur dans app_branding_configs.

PRAGMA foreign_keys = ON;

ALTER TABLE app_branding_configs ADD COLUMN home_layout_json TEXT;
