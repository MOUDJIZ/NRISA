import 'package:flutter/services.dart';

import '../../core/config/app_config.dart';

abstract class TurnstileTokenProvider {
  Future<String?> obtainToken({required String action});
}

/// Fournisseur de jeton Cloudflare Turnstile côté mobile.
/// Retourne null en développement si aucune clé site Turnstile n'est configurée.
class PlatformTurnstileTokenProvider implements TurnstileTokenProvider {
  static const MethodChannel _channel = MethodChannel('app.nrisa.mobile/turnstile');

  @override
  Future<String?> obtainToken({required String action}) async {
    if (AppConfig.turnstileSiteKey.isEmpty) {
      return null;
    }

    try {
      final token = await _channel.invokeMethod<String>('getToken', {
        'siteKey': AppConfig.turnstileSiteKey,
        'action': action,
        'baseUrl': AppConfig.turnstileBaseUrl,
      }).timeout(const Duration(seconds: 60), onTimeout: () => null);
      if (token != null && token.trim().isNotEmpty) {
        return token.trim();
      }
      return null;
    } on PlatformException {
      return null;
    } on MissingPluginException {
      return null;
    }
  }
}
