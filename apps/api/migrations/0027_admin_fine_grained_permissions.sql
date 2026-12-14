-- NRISA - Migration 0027 (Étape 9.6 : Droits fins et surcharges de permissions par administrateur)

ALTER TABLE users ADD COLUMN admin_permissions_override_json TEXT;
