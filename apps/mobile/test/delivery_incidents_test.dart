import 'package:flutter/cupertino.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:nrisa_mobile/features/auth/app_integrity_service.dart';
import 'package:nrisa_mobile/features/auth/auth_api_client.dart';
import 'package:nrisa_mobile/features/auth/auth_controller.dart';
import 'package:nrisa_mobile/features/auth/auth_models.dart';
import 'package:nrisa_mobile/features/auth/biometric_auth_service.dart';
import 'package:nrisa_mobile/features/auth/secure_token_storage.dart';
import 'package:nrisa_mobile/features/orders/delivery_incidents_client.dart';
import 'package:nrisa_mobile/features/orders/order_api_client.dart';
import 'package:nrisa_mobile/features/orders/order_models.dart';
import 'package:nrisa_mobile/features/orders/order_tracking_screen.dart';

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

class _IncidentAuthClient implements AuthApiClient {
  static const _session = AuthSession(
    accessToken: 'jwt-inc-86',
    refreshToken: 'refresh-inc-86',
    expiresIn: 900,
    user: AuthUser(
      id: 'usr_buyer_86',
      fullName: 'Fanta Cliente',
      phone: '+22670008602',
      email: 'fanta.i86@nrisa.bf',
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

class _FakeNoCourierOrderClient implements OrderApiClient {
  String deliveryStatus = 'no_courier';
  String orderStatus = 'awaiting_courier';

  @override
  Future<OrderTrackingDetail> getOrderDetail({
    required String accessToken,
    required String orderId,
  }) async {
    return OrderTrackingDetail(
      order: PhysicalOrder(
        id: 'ord_nc_86',
        documentId: 'doc_1',
        documentTitle: 'Recueil Jurisprudence',
        sellerName: 'Éditions Centre',
        quantity: 1,
        unitPrice: 5000,
        subtotalAmount: 5000,
        deliveryFee: 1000,
        totalAmount: 6000,
        paymentMethod: 'wallet',
        paymentFeeAmount: 0,
        totalCharged: 6000,
        currency: 'XOF',
        deliveryAddress: 'Gounghin Secteur 8',
        status: orderStatus,
        createdAt: '2026-12-07 10:00:00',
      ),
      steps: const [
        OrderTrackingStep(code: 'paid', label: 'Commande payée', completed: true, current: false),
        OrderTrackingStep(
          code: 'awaiting_courier',
          label: 'Recherche de livreur',
          completed: false,
          current: true,
        ),
      ],
      timeline: const [],
      delivery: OrderDeliverySummary(
        id: 'del_nc_86',
        status: deliveryStatus,
        deliveryFee: 1000,
      ),
      canCancel: true,
    );
  }

  @override
  Future<List<PhysicalOrder>> listOrders({required String accessToken}) async => const [];

  @override
  Future<OrderQuote> quoteOrder({
    required String accessToken,
    required String documentId,
    required int quantity,
    required String deliveryAddressId,
  }) =>
      throw UnimplementedError();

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
  }) =>
      throw UnimplementedError();

  @override
  Future<PhysicalOrder?> checkOrderPayment({
    required String accessToken,
    required String transactionId,
  }) async =>
      null;

  @override
  Future<OrderCancellationResult> cancelOrder({
    required String accessToken,
    required String orderId,
    required String reason,
  }) =>
      throw UnimplementedError();
}

class _FakeIncidentsClient implements DeliveryIncidentsClient {
  _FakeIncidentsClient(this.orderClient);
  final _FakeNoCourierOrderClient orderClient;
  int retryCalls = 0;
  String? openedDisputeReason;

  @override
  Future<void> retryDeliverySearch({
    required String accessToken,
    required String deliveryId,
  }) async {
    retryCalls += 1;
    orderClient.deliveryStatus = 'searching';
  }

  @override
  Future<DeliveryDisputeSummary> openDispute({
    required String accessToken,
    required String deliveryId,
    required String category,
    required String reason,
  }) async {
    openedDisputeReason = reason;
    orderClient.orderStatus = 'disputed';
    return DeliveryDisputeSummary(
      id: 'dsp_86',
      orderId: 'ord_nc_86',
      category: category,
      reason: reason,
      status: 'open',
    );
  }
}

void main() {
  testWidgets(
    'Étape 8.6 : client relance la recherche sur no_courier puis ouvre un litige via la feuille modale',
    (tester) async {
      final auth = AuthController(
        apiClient: _IncidentAuthClient(),
        tokenStorage: InMemorySecureTokenStorage(),
        biometricService: _NoopBiometric(),
      );
      addTearDown(auth.dispose);
      await auth.login(identifier: 'fanta.i86@nrisa.bf', password: 'pw');

      final orderClient = _FakeNoCourierOrderClient();
      final incidentsClient = _FakeIncidentsClient(orderClient);

      await tester.pumpWidget(
        CupertinoApp(
          home: OrderTrackingScreen(
            orderId: 'ord_nc_86',
            authController: auth,
            orderClient: orderClient,
            incidentsClient: incidentsClient,
          ),
        ),
      );
      await tester.pumpAndSettle();

      // 1. Carte "Aucun livreur disponible" visible -> relancer la recherche
      await tester.scrollUntilVisible(
        find.byKey(const Key('nrisa_retry_dispatch_button')),
        200,
        scrollable: find.byType(Scrollable).first,
      );
      expect(find.byKey(const Key('nrisa_no_courier_card')), findsOneWidget);

      await tester.tap(find.byKey(const Key('nrisa_retry_dispatch_button')));
      await tester.pumpAndSettle();

      expect(incidentsClient.retryCalls, 1);
      expect(find.text('Recherche d’un nouveau livreur relancée !'), findsOneWidget);
      expect(find.byKey(const Key('nrisa_no_courier_card')), findsNothing);

      // 2. Ouvrir un litige
      await tester.scrollUntilVisible(
        find.byKey(const Key('nrisa_open_dispute_button')),
        200,
        scrollable: find.byType(Scrollable).first,
      );
      await tester.tap(find.byKey(const Key('nrisa_open_dispute_button')));
      await tester.pumpAndSettle();

      await tester.enterText(
        find.descendant(
          of: find.byKey(const Key('nrisa_dispute_reason_input')),
          matching: find.byType(CupertinoTextField),
        ),
        'Retard important sur la livraison.',
      );
      await tester.tap(find.byKey(const Key('nrisa_dispute_submit_button')));
      await tester.pumpAndSettle();

      expect(incidentsClient.openedDisputeReason, 'Retard important sur la livraison.');
      expect(find.text('Litige ouvert et transmis à notre équipe support.'), findsOneWidget);
    },
  );
}
