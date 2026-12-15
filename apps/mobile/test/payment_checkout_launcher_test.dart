import 'package:flutter_test/flutter_test.dart';
import 'package:nrisa_mobile/core/payment_checkout_launcher.dart';

void main() {
  group('PaymentCheckoutLauncher — Validation anti-phishing / HTTPS stricte', () {
    test('autorise les URLs HTTPS publiques des agrégateurs', () {
      expect(
        PaymentCheckoutLauncher.isSafeCheckoutUrl(
          'https://process.fedapay.com/eyJhbGciOiJIUzI1NiJ9',
        ),
        isTrue,
      );
      expect(
        PaymentCheckoutLauncher.isSafeCheckoutUrl(
          'https://sandbox-process.fedapay.com/tok_123',
        ),
        isTrue,
      );
      expect(
        PaymentCheckoutLauncher.isSafeCheckoutUrl(
          'https://paydunya.com/checkout/invoice/abc123',
        ),
        isTrue,
      );
      expect(
        PaymentCheckoutLauncher.isSafeCheckoutUrl(
          'https://app.ligdicash.com/pay/v01/redirect/xyz',
        ),
        isTrue,
      );
    });

    test('bloque HTTP en clair, javascript:, file://, localhost et IP privées', () {
      expect(PaymentCheckoutLauncher.isSafeCheckoutUrl(null), isFalse);
      expect(PaymentCheckoutLauncher.isSafeCheckoutUrl(''), isFalse);
      expect(
        PaymentCheckoutLauncher.isSafeCheckoutUrl('http://process.fedapay.com/tok'),
        isFalse,
      );
      expect(
        PaymentCheckoutLauncher.isSafeCheckoutUrl('javascript:alert(1)'),
        isFalse,
      );
      expect(
        PaymentCheckoutLauncher.isSafeCheckoutUrl('file:///etc/passwd'),
        isFalse,
      );
      expect(
        PaymentCheckoutLauncher.isSafeCheckoutUrl('https://localhost/pay'),
        isFalse,
      );
      expect(
        PaymentCheckoutLauncher.isSafeCheckoutUrl('https://127.0.0.1/pay'),
        isFalse,
      );
      expect(
        PaymentCheckoutLauncher.isSafeCheckoutUrl('https://192.168.1.1/pay'),
        isFalse,
      );
      expect(
        PaymentCheckoutLauncher.isSafeCheckoutUrl('https://user:pass@process.fedapay.com/pay'),
        isFalse,
      );
    });
  });
}
