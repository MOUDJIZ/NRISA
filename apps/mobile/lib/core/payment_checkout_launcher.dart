import 'package:url_launcher/url_launcher.dart';

/// Service sécurisé d'ouverture des pages de paiement hébergées (FedaPay, PayDunya,
/// LigdiCash, CinetPay, Paystack).
/// N'autorise strictement que les URLs HTTPS publiques (anti open-redirect / anti-phishing).
class PaymentCheckoutLauncher {
  static bool isSafeCheckoutUrl(String? rawUrl) {
    if (rawUrl == null) return false;
    final trimmed = rawUrl.trim();
    if (trimmed.isEmpty || trimmed.length > 2048) return false;
    final uri = Uri.tryParse(trimmed);
    if (uri == null || uri.scheme.toLowerCase() != 'https') return false;
    if (uri.userInfo.isNotEmpty) return false;
    final host = uri.host.toLowerCase();
    if (host.isEmpty ||
        host == 'localhost' ||
        host == '127.0.0.1' ||
        host == '::1' ||
        host.endsWith('.local') ||
        host.startsWith('10.') ||
        host.startsWith('192.168.') ||
        host.startsWith('169.254.')) {
      return false;
    }
    return true;
  }

  static Future<bool> openCheckoutUrl(String? rawUrl) async {
    if (!isSafeCheckoutUrl(rawUrl)) {
      return false;
    }
    final uri = Uri.parse(rawUrl!.trim());
    try {
      final launchedInApp = await launchUrl(
        uri,
        mode: LaunchMode.inAppBrowserView,
      );
      if (launchedInApp) return true;
    } catch (_) {
      // Fallback vers navigateur externe si Custom Tabs / SFSafariViewController indisponible
    }
    try {
      return await launchUrl(
        uri,
        mode: LaunchMode.externalApplication,
      );
    } catch (_) {
      return false;
    }
  }
}
