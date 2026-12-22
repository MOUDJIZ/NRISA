import 'package:flutter/foundation.dart';

class AppConfig {
  const AppConfig._();

  static const String appName = 'NRISA';
  static const String defaultCountry = 'BF';
  static const String defaultCurrency = 'XOF';
  static const String defaultLocale = 'fr';
  static const String _envApiBaseUrl = String.fromEnvironment('API_BASE_URL');
  static String get apiBaseUrl {
    if (_envApiBaseUrl.isNotEmpty) return _envApiBaseUrl;
    return kIsWeb ? 'http://127.0.0.1:8787' : 'http://10.0.2.2:8787';
  }

  static const String turnstileSiteKey = String.fromEnvironment(
    'TURNSTILE_SITE_KEY',
    defaultValue: '',
  );

  static const String turnstileBaseUrl = String.fromEnvironment(
    'TURNSTILE_BASE_URL',
    defaultValue: 'https://nrisa-prod.pages.dev/',
  );
}
