-- NRISA - Migration 0019 (Étape 8.1 : Disponibilité livreur en ligne/hors ligne et courses proches)

CREATE TABLE IF NOT EXISTS courier_profiles (
  user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  is_online INTEGER NOT NULL DEFAULT 0,
  current_lat REAL,
  current_lng REAL,
  location_updated_at TEXT,
  vehicle_type TEXT NOT NULL DEFAULT 'moto' CHECK (vehicle_type IN ('moto', 'velo', 'voiture', 'pied')),
  max_radius_km REAL,
  online_since TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_courier_profiles_online
  ON courier_profiles(is_online, location_updated_at);
