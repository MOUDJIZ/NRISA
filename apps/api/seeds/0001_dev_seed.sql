-- NRISA - Données initiales de développement (Burkina Faso / XOF par défaut, architecture internationale)

-- Paramètres du centre de configuration (Section 9)
INSERT OR IGNORE INTO settings (setting_key, domain, value_json, default_value_json) VALUES
(
  'countries.enabled',
  'countries_currencies',
  '[{"code":"BF","name":"Burkina Faso","currency":"XOF","dialCode":"+226","locales":["fr"],"taxRate":0.18,"active":true}]',
  '[{"code":"BF","name":"Burkina Faso","currency":"XOF","dialCode":"+226","locales":["fr"],"taxRate":0.18,"active":true}]'
),
(
  'payments.methods',
  'payment_methods',
  '{"BF":{"mobile_money":{"enabled":true,"feePercent":1.5},"card":{"enabled":true,"feePercent":2.5},"wallet":{"enabled":true,"feePercent":0}}}',
  '{"BF":{"mobile_money":{"enabled":true,"feePercent":1.5},"card":{"enabled":true,"feePercent":2.5},"wallet":{"enabled":true,"feePercent":0}}}'
),
(
  'commissions.rates',
  'commissions',
  '{"physicalPercent":10,"subscriptionPercent":20,"deliveryPercent":15}',
  '{"physicalPercent":10,"subscriptionPercent":20,"deliveryPercent":15}'
),
(
  'sales.rules',
  'sales_types',
  '{"allowPhysical":true,"allowDigital":true,"requireDocumentApproval":true}',
  '{"allowPhysical":true,"allowDigital":true,"requireDocumentApproval":true}'
),
(
  'subscriptions.rules',
  'subscriptions',
  '{"gracePeriodDays":3,"autoRenewDefault":true,"reminderDaysBefore":3}',
  '{"gracePeriodDays":3,"autoRenewDefault":true,"reminderDaysBefore":3}'
),
(
  'subscriptions.revenue_share',
  'subscription_revenue_share',
  '{"mode":"pages_read","payoutCycle":"monthly"}',
  '{"mode":"pages_read","payoutCycle":"monthly"}'
),
(
  'delivery.rules',
  'delivery',
  '{"pricingMode":"distance","flatFeeXof":1000,"baseFeeXof":500,"perKmXof":150,"searchRadiusKm":8,"acceptTimeoutSec":60,"gpsIntervalSec":10,"courierSharePercent":85}',
  '{"pricingMode":"distance","flatFeeXof":1000,"baseFeeXof":500,"perKmXof":150,"searchRadiusKm":8,"acceptTimeoutSec":60,"gpsIntervalSec":10,"courierSharePercent":85}'
),
(
  'wallet.rules',
  'wallet',
  '{"minTopupXof":500,"minWithdrawalXof":2000,"dailyLimitXof":500000,"withdrawalDelayHours":24,"withdrawalApproval":"manual"}',
  '{"minTopupXof":500,"minWithdrawalXof":2000,"dailyLimitXof":500000,"withdrawalDelayHours":24,"withdrawalApproval":"manual"}'
),
(
  'onboarding.rules',
  'seller_courier_onboarding',
  '{"sellerApproval":"manual","courierApproval":"manual","requiredCourierDocs":["id_card","driver_license"]}',
  '{"sellerApproval":"manual","courierApproval":"manual","requiredCourierDocs":["id_card","driver_license"]}'
),
(
  'catalog.visitor_rules',
  'visitor_catalog',
  '{"summaryMaxChars":180,"maxPublicDocuments":24}',
  '{"summaryMaxChars":180,"maxPublicDocuments":24}'
),
(
  'content.notifications',
  'content_notifications',
  '{"termsVersion":"2026.1","defaultLocale":"fr"}',
  '{"termsVersion":"2026.1","defaultLocale":"fr"}'
);

-- Formules d'abonnement initiales en XOF (Burkina Faso)
INSERT OR IGNORE INTO plans (id, code, name, billing_period, duration_days, price_amount, currency, country_code, is_active) VALUES
('plan_bf_monthly', 'NRISA_MONTHLY_BF', 'Abonnement Mensuel', 'monthly', 30, 2500, 'XOF', 'BF', 1),
('plan_bf_annual', 'NRISA_ANNUAL_BF', 'Abonnement Annuel', 'annual', 365, 25000, 'XOF', 'BF', 1);
