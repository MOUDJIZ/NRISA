-- NRISA - Migration 0016 (Étape 7.1 : Adresses de livraison et position sur la carte)

CREATE TABLE IF NOT EXISTS delivery_addresses (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  label TEXT NOT NULL,
  recipient_name TEXT NOT NULL,
  recipient_phone TEXT NOT NULL,
  address_line TEXT NOT NULL,
  landmark TEXT,
  city TEXT NOT NULL,
  country_code TEXT NOT NULL DEFAULT 'BF',
  latitude REAL NOT NULL CHECK (latitude >= -90 AND latitude <= 90),
  longitude REAL NOT NULL CHECK (longitude >= -180 AND longitude <= 180),
  instructions TEXT,
  is_default INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_delivery_addresses_user
  ON delivery_addresses(user_id, is_default DESC, updated_at DESC);
