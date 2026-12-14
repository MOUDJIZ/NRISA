-- NRISA - Migration 0031 : Index composites de performance (Étape 11.2)
-- Élimine les balayages complets (SCAN) et tris temporaires (TEMP B-TREE)
-- identifiés lors des tests de charge et de l'analyse EXPLAIN QUERY PLAN.

-- Catalogue public : requêtes par statut + pays + date / type
CREATE INDEX IF NOT EXISTS idx_documents_catalog_public
  ON documents(validation_status, country_code, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_documents_catalog_type_created
  ON documents(validation_status, doc_type, created_at DESC);

-- Commandes : listes client/vendeur triées et fenêtres temporelles admin/stats
CREATE INDEX IF NOT EXISTS idx_orders_buyer_created
  ON orders(buyer_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_orders_seller_status_created
  ON orders(seller_id, status, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_orders_created_status
  ON orders(created_at, status);

CREATE INDEX IF NOT EXISTS idx_orders_document
  ON orders(document_id);

-- Livraisons : statistiques temporelles admin
CREATE INDEX IF NOT EXISTS idx_deliveries_created_status
  ON deliveries(created_at, status);

-- Abonnements & lectures : agrégats admin et revenus
CREATE INDEX IF NOT EXISTS idx_subscriptions_created
  ON subscriptions(created_at);

CREATE INDEX IF NOT EXISTS idx_subscriptions_plan_status
  ON subscriptions(plan_id, status);

CREATE INDEX IF NOT EXISTS idx_reading_events_recorded_self
  ON reading_events(recorded_at, is_self_read);

-- Notifications : liste récente et compteur non-lues par utilisateur
CREATE INDEX IF NOT EXISTS idx_notifications_user_created
  ON notifications(user_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_notifications_user_read_created
  ON notifications(user_id, read_at, created_at DESC);

-- Journaux de sécurité & d'audit admin
CREATE INDEX IF NOT EXISTS idx_security_logs_user_created
  ON security_logs(user_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_security_logs_event_created
  ON security_logs(event_type, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_security_logs_created
  ON security_logs(created_at DESC);

CREATE INDEX IF NOT EXISTS idx_admin_audit_logs_created
  ON admin_audit_logs(created_at DESC);

CREATE INDEX IF NOT EXISTS idx_admin_audit_logs_admin_created
  ON admin_audit_logs(admin_id, created_at DESC);

-- OTP, historique des paramètres, familles de refresh tokens et registre portefeuille
CREATE INDEX IF NOT EXISTS idx_otp_codes_target_purpose_created
  ON otp_codes(target, purpose, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_settings_history_key_effective
  ON settings_history(setting_key, effective_at DESC, changed_at DESC);

CREATE INDEX IF NOT EXISTS idx_refresh_tokens_family
  ON refresh_tokens(token_family, revoked_at);

CREATE INDEX IF NOT EXISTS idx_ledger_wallet_dir_type_created
  ON ledger_entries(wallet_id, direction, entry_type, created_at);
