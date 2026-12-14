-- NRISA - Migration 0030 (Étape 10.3 : Paramètres livreur — disponibilité, zone et informations de paiement)

CREATE TABLE IF NOT EXISTS courier_settings (
  user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  available_days_json TEXT NOT NULL DEFAULT '["mon","tue","wed","thu","fri","sat"]',
  shift_start_time TEXT NOT NULL DEFAULT '08:00',
  shift_end_time TEXT NOT NULL DEFAULT '20:00',
  notify_new_offer_push INTEGER NOT NULL DEFAULT 1 CHECK (notify_new_offer_push IN (0, 1)),
  notify_new_offer_sms INTEGER NOT NULL DEFAULT 0 CHECK (notify_new_offer_sms IN (0, 1)),
  preferred_city TEXT,
  preferred_zones_json TEXT NOT NULL DEFAULT '[]',
  base_lat REAL CHECK (base_lat IS NULL OR (base_lat >= -90 AND base_lat <= 90)),
  base_lng REAL CHECK (base_lng IS NULL OR (base_lng >= -180 AND base_lng <= 180)),
  payout_method TEXT NOT NULL DEFAULT 'mobile_money' CHECK (payout_method IN ('mobile_money', 'bank_transfer')),
  payout_operator TEXT,
  payout_phone TEXT,
  payout_account_name TEXT,
  payout_bank_iban TEXT,
  auto_withdraw_enabled INTEGER NOT NULL DEFAULT 0 CHECK (auto_withdraw_enabled IN (0, 1)),
  auto_withdraw_threshold INTEGER CHECK (auto_withdraw_threshold IS NULL OR auto_withdraw_threshold > 0),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
