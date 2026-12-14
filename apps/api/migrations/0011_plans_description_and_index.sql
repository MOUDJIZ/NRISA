-- NRISA - Migration 0011 (Étape 6.1 : Description, ordre d'affichage et index des formules d'abonnement)

ALTER TABLE plans ADD COLUMN description TEXT;
ALTER TABLE plans ADD COLUMN sort_order INTEGER NOT NULL DEFAULT 0;

CREATE INDEX IF NOT EXISTS idx_plans_country_active_order
  ON plans(country_code, is_active, sort_order, price_amount);
