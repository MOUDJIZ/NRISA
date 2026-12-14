-- NRISA - Bloc B : Configuration des fournisseurs d'envoi de codes OTP (Email & SMS)
-- Permet au Super-admin de configurer Gmail (Apps Script), Brevo, Resend, Twilio, Infobip,
-- Orange SMS, Africa's Talking ou passerelle HTTP personnalisée, avec secrets chiffrés AES-256-GCM.

PRAGMA foreign_keys = ON;

-- 1. Ajout du suivi de vérification par e-mail sur les utilisateurs (nullable pour rétrocompatibilité)
ALTER TABLE users ADD COLUMN email_verified_at TEXT;

-- 2. Configuration active des canaux OTP (ligne singleton 'default')
CREATE TABLE IF NOT EXISTS otp_delivery_configs (
  id TEXT PRIMARY KEY,
  registration_channel_mode TEXT NOT NULL DEFAULT 'both'
    CHECK (registration_channel_mode IN ('email', 'sms', 'both')),
  default_channel TEXT NOT NULL DEFAULT 'email'
    CHECK (default_channel IN ('email', 'sms')),

  -- Configuration E-mail (Gmail Apps Script, Brevo, Resend, Custom HTTP, Mock)
  email_enabled INTEGER NOT NULL DEFAULT 1 CHECK (email_enabled IN (0, 1)),
  email_provider TEXT NOT NULL DEFAULT 'mock'
    CHECK (email_provider IN ('mock', 'gmail_apps_script', 'brevo', 'resend', 'custom_http')),
  email_from_name TEXT NOT NULL DEFAULT 'NRISA',
  email_from_address TEXT,
  email_api_url TEXT,
  email_api_key_enc TEXT,
  email_api_key_hint TEXT,

  -- Configuration SMS (Twilio, Infobip, Orange SMS, Africa's Talking, Custom HTTP, Mock)
  sms_enabled INTEGER NOT NULL DEFAULT 1 CHECK (sms_enabled IN (0, 1)),
  sms_provider TEXT NOT NULL DEFAULT 'mock'
    CHECK (sms_provider IN ('mock', 'twilio', 'infobip', 'orange_sms', 'africastalking', 'custom_http')),
  sms_sender_id TEXT NOT NULL DEFAULT 'NRISA',
  sms_api_url TEXT,
  sms_account_id TEXT,
  sms_api_key_enc TEXT,
  sms_api_key_hint TEXT,

  -- Derniers tests d'envoi audités depuis l'Admin
  last_email_test_at TEXT,
  last_email_test_status TEXT,
  last_email_test_message TEXT,
  last_sms_test_at TEXT,
  last_sms_test_status TEXT,
  last_sms_test_message TEXT,

  updated_by TEXT REFERENCES users(id),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
