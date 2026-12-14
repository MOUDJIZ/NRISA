-- NRISA - Migration 0029 (Étape 10.2 : Paramètres vendeur — informations de paiement et préférences de vente)

CREATE TABLE IF NOT EXISTS seller_settings (
  user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  payout_method TEXT NOT NULL DEFAULT 'mobile_money' CHECK (payout_method IN ('mobile_money', 'bank_transfer')),
  payout_operator TEXT,
  payout_phone TEXT,
  payout_account_name TEXT,
  payout_bank_iban TEXT,
  auto_withdraw_enabled INTEGER NOT NULL DEFAULT 0 CHECK (auto_withdraw_enabled IN (0, 1)),
  auto_withdraw_threshold INTEGER CHECK (auto_withdraw_threshold IS NULL OR auto_withdraw_threshold > 0),
  shop_display_name TEXT,
  pickup_address TEXT,
  pickup_city TEXT,
  pickup_instructions TEXT,
  accept_physical_orders INTEGER NOT NULL DEFAULT 1 CHECK (accept_physical_orders IN (0, 1)),
  vacation_mode INTEGER NOT NULL DEFAULT 0 CHECK (vacation_mode IN (0, 1)),
  vacation_message TEXT,
  preparation_lead_hours INTEGER NOT NULL DEFAULT 2 CHECK (preparation_lead_hours >= 1 AND preparation_lead_hours <= 168),
  low_stock_alert_threshold INTEGER NOT NULL DEFAULT 3 CHECK (low_stock_alert_threshold >= 0 AND low_stock_alert_threshold <= 500),
  notify_new_order_sms INTEGER NOT NULL DEFAULT 1 CHECK (notify_new_order_sms IN (0, 1)),
  notify_low_stock_push INTEGER NOT NULL DEFAULT 1 CHECK (notify_low_stock_push IN (0, 1)),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
