import 'package:flutter/cupertino.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:nrisa_mobile/features/auth/app_integrity_service.dart';
import 'package:nrisa_mobile/features/auth/auth_api_client.dart';
import 'package:nrisa_mobile/features/auth/auth_controller.dart';
import 'package:nrisa_mobile/features/auth/auth_models.dart';
import 'package:nrisa_mobile/features/auth/biometric_auth_service.dart';
import 'package:nrisa_mobile/features/auth/secure_token_storage.dart';
import 'package:nrisa_mobile/features/orders/delivery_address_models.dart';
import 'package:nrisa_mobile/features/orders/order_api_client.dart';
import 'package:nrisa_mobile/features/orders/order_checkout_screen.dart';
import 'package:nrisa_mobile/features/orders/order_models.dart';

class _NoopBiometric implements BiometricAuthService {
  @override
  Future<BiometricAuthResult> authenticate({
    required String reason,
    bool biometricOnly = false,
  }) async =>
      const BiometricAuthResult(authenticated: true);

  @override
  Future<BiometricKind> getPrimaryBiometricKind() async => BiometricKind.none;

  @override
  Future<bool> isSupported() async => false;
}

class _OrderAuthClient implements AuthApiClient {
  static const _session = AuthSession(
    accessToken: 'jwt-order-72',
    refreshToken: 'refresh-order-72',
    expiresIn: 900,
    user: AuthUser(
      id: 'usr_ord_72',
      fullName: 'Binta Acheteuse',
      phone: '+22670007202',
      email: 'binta.ord72@nrisa.bf',
      roles: ['client'],
      countryCode: 'BF',
      preferredLocale: 'fr',
    ),
  );

  @override
  Future<AuthSession> login({
    required String identifier,
    required String password,
    String? deviceLabel,
    String? deviceId,
  }) async =>
      _session;

  @override
  Future<AuthSession> refresh({
    required String refreshToken,
    String? deviceLabel,
    String? deviceId,
  }) async =>
      _session;

  @override
  Future<void> logout({String? refreshToken}) async {}

  @override
  Future<void> reportDeviceIntegrity(DeviceIntegrityReport report) async {}

  @override
  Future<RegisterChallenge> register({
    required String fullName,
    required String phone,
    String? email,
    required String password,
    required bool acceptTerms,
    String? turnstileToken,
    String? deviceId,
  }) =>
      throw UnimplementedError();

  @override
  Future<AuthSession> verifyPhone({
    required String phone,
    required String code,
    String? deviceLabel,
    String? deviceId,
  }) =>
      throw UnimplementedError();

  @override
  Future<RegisterChallenge> resendOtp({
    required String phone,
    String purpose = 'register',
    String? deviceId,
  }) =>
      throw UnimplementedError();

  @override
  Future<ForgotPasswordChallenge> forgotPassword({
    required String identifier,
    String? turnstileToken,
    String? deviceId,
  }) =>
      throw UnimplementedError();

  @override
  Future<void> resetPassword({
    required String identifier,
    required String code,
    required String newPassword,
    String? deviceId,
  }) =>
      throw UnimplementedError();

  @override
  Future<void> changePassword({
    required String accessToken,
    required String currentPassword,
    required String newPassword,
    String? deviceId,
  }) =>
      throw UnimplementedError();

  @override
  Future<List<ConnectedDevice>> listDevices({required String accessToken}) async => const [];

  @override
  Future<void> revokeDevice({required String accessToken, required String family}) async {}

  @override
  Future<int> logoutOtherDevices({required String accessToken}) async => 0;

  @override
  Future<List<SecurityAlert>> listSecurityAlerts({required String accessToken}) async => const [];
}

class _FakeOrderApiClient implements OrderApiClient {
  int lastQuantity = 1;
  String? lastPaymentMethod;
  String? lastPin;

  @override
  Future<OrderQuote> quoteOrder({
    required String accessToken,
    required String documentId,
    required int quantity,
    required String deliveryAddressId,
  }) async {
    lastQuantity = quantity;
    final subtotal = 3500 * quantity;
    const deliveryFee = 1550;
    final total = subtotal + deliveryFee;
    return OrderQuote(
      documentId: documentId,
      documentTitle: 'Manuel Droit OHADA',
      sellerName: 'Librairie Faso',
      unitPrice: 3500,
      quantity: quantity,
      stockQuantity: 5,
      subtotalAmount: subtotal,
      distanceKm: 6.7,
      pricingMode: 'distance',
      withinSearchRadius: true,
      deliveryFee: deliveryFee,
      orderTotalAmount: total,
      currency: 'XOF',
      paymentMethods: [
        OrderPaymentMethodOption(
          method: 'wallet',
          enabled: true,
          feePercent: 0,
          feeAmount: 0,
          totalCharged: total,
        ),
        OrderPaymentMethodOption(
          method: 'mobile_money',
          enabled: true,
          feePercent: 1.5,
          feeAmount: (total * 0.015).round(),
          totalCharged: total + (total * 0.015).round(),
        ),
      ],
    );
  }

  @override
  Future<CreateOrderResult> createOrder({
    required String accessToken,
    required String documentId,
    required int quantity,
    required String deliveryAddressId,
    required String paymentMethod,
    String? pin,
    String? phone,
    String? idempotencyKey,
  }) async {
    lastPaymentMethod = paymentMethod;
    lastPin = pin;
    final subtotal = 3500 * quantity;
    const deliveryFee = 1550;
    final total = subtotal + deliveryFee;
    return CreateOrderResult(
      paid: paymentMethod == 'wallet',
      idempotentReplay: false,
      balanceAfter: 11450,
      order: PhysicalOrder(
        id: 'ord_test_72',
        documentId: documentId,
        documentTitle: 'Manuel Droit OHADA',
        sellerName: 'Librairie Faso',
        quantity: quantity,
        unitPrice: 3500,
        subtotalAmount: subtotal,
        deliveryFee: deliveryFee,
        totalAmount: total,
        paymentMethod: paymentMethod,
        paymentFeeAmount: 0,
        totalCharged: total,
        currency: 'XOF',
        deliveryAddress: 'Ouaga 2000, Ouagadougou',
        status: paymentMethod == 'wallet' ? 'paid' : 'pending_payment',
        handoffCode: paymentMethod == 'wallet' ? '4829' : null,
        createdAt: '2026-12-07 19:00:00',
      ),
    );
  }

  @override
  Future<PhysicalOrder?> checkOrderPayment({
    required String accessToken,
    required String transactionId,
  }) async =>
      null;

  @override
  Future<List<PhysicalOrder>> listOrders({required String accessToken}) async => const [];

  @override
  Future<OrderTrackingDetail> getOrderDetail({
    required String accessToken,
    required String orderId,
  }) =>
      throw UnimplementedError();

  @override
  Future<OrderCancellationResult> cancelOrder({
    required String accessToken,
    required String orderId,
    required String reason,
  }) =>
      throw UnimplementedError();
}

void main() {
  testWidgets(
    'Étape 7.2 : calcule le prix et les frais de livraison, ajuste la quantité et paie par portefeuille avec code PIN',
    (tester) async {
      final orderClient = _FakeOrderApiClient();
      final authController = AuthController(
        apiClient: _OrderAuthClient(),
        tokenStorage: InMemorySecureTokenStorage(),
        biometricService: _NoopBiometric(),
      );
      addTearDown(authController.dispose);
      await authController.login(identifier: 'binta.ord72@nrisa.bf', password: 'pw');

      const address = DeliveryAddress(
        id: 'addr_ouaga2000',
        label: 'Maison',
        recipientName: 'Binta Acheteuse',
        recipientPhone: '+22670007202',
        addressLine: 'Ouaga 2000, Secteur 52',
        city: 'Ouagadougou',
        countryCode: 'BF',
        latitude: 12.3137,
        longitude: -1.5034,
        isDefault: true,
      );

      await tester.pumpWidget(
        CupertinoApp(
          home: OrderCheckoutScreen(
            documentId: 'doc_ord_phys',
            documentTitle: 'Manuel Droit OHADA',
            initialAddress: address,
            authController: authController,
            orderClient: orderClient,
          ),
        ),
      );
      await tester.pumpAndSettle();

      // Prix initial pour 1 exemplaire : 3500 + 1550 = 5050 XOF
      expect(find.text('Payer 5050 XOF'), findsOneWidget);

      // Augmenter quantité à 2 -> recalcul 7000 + 1550 = 8550 XOF
      await tester.tap(find.byKey(const Key('nrisa_qty_plus')));
      await tester.pumpAndSettle();
      expect(orderClient.lastQuantity, 2);
      expect(find.text('Payer 8550 XOF'), findsOneWidget);

      // Saisir le code PIN et payer par portefeuille
      await tester.enterText(find.byType(CupertinoTextField).first, '7391');
      await tester.pumpAndSettle();
      await tester.tap(find.text('Payer 8550 XOF'));
      await tester.pumpAndSettle();

      expect(orderClient.lastPaymentMethod, 'wallet');
      expect(orderClient.lastPin, '7391');
      expect(find.text('Commande confirmée'), findsOneWidget);
      expect(find.byKey(const Key('nrisa_order_handoff_code')), findsOneWidget);
      expect(find.text('4829'), findsOneWidget);
    },
  );
}
