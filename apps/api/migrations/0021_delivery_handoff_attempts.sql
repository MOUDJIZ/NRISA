-- Phase 8 - Étape 8.4 : Protection anti-force-brute sur le code de remise à 4 chiffres

ALTER TABLE deliveries ADD COLUMN handoff_attempts INTEGER NOT NULL DEFAULT 0;
ALTER TABLE deliveries ADD COLUMN handoff_locked_until TEXT;
