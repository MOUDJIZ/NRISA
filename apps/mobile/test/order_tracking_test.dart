import 'package:flutter/cupertino.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:nrisa_mobile/features/auth/app_integrity_service.dart';
import 'package:nrisa_mobile/features/auth/auth_api_client.dart';
import 'package:nrisa_mobile/features/auth/auth_controller.dart';
import 'package:nrisa_mobile/features/auth/auth_models.dart';
import 'package:nrisa_mobile/features/auth/biometric_auth_service.dart';
import 'package:nrisa_mobile/features/auth/secure_token_storage.dart';
import 'package:nrisa_mobile/features/orders/client_orders_screen.dart';
import 'package:nrisa_mobile/features/orders/order_api_client.dart';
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

class _TrackingAuthClient implements AuthApiClient {
  static const _session = AuthSession(
    accessToken: 'jwt-track-74',
    refreshToken: 'refresh-track-74',
    expiresIn: 900,
    user: AuthUser(
      id: 'usr_track_74',
      fullName: 'Mariam Cliente',
      phone: '+22670007402',
      email: 'mariam.trk74@nrisa.bf',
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

class _FakeTrackingOrderClient implements OrderApiClient {
  String activeStatus = 'in_transit';
  bool allowCancel = false;
  String? lastCancelledReason;

  PhysicalOrder get _activeOrder => PhysicalOrder(
        id: 'ord_track_1',
        documentId: 'doc_1',
        documentTitle: 'Annales Comptabilité',
        sellerName: 'Éditions Centre',
        quantity: 1,
        unitPrice: 4000,
        subtotalAmount: 4000,
        deliveryFee: 1100,
        totalAmount: 5100,
        paymentMethod: 'wallet',
        paymentFeeAmount: 0,
        totalCharged: 5100,
        currency: 'XOF',
        deliveryAddress: 'Gounghin Secteur 8, Ouagadougou',
        status: activeStatus,
        handoffCode: activeStatus == 'cancelled' ? null : '5914',
        createdAt: '2026-12-07 10:00:00',
      );

  static const _deliveredOrder = PhysicalOrder(
    id: 'ord_track_2',
    documentId: 'doc_2',
    documentTitle: 'Précis Fiscal BF',
    sellerName: 'Éditions Centre',
    quantity: 1,
    unitPrice: 3000,
    subtotalAmount: 3000,
    deliveryFee: 1000,
    totalAmount: 4000,
    paymentMethod: 'wallet',
    paymentFeeAmount: 0,
    totalCharged: 4000,
    currency: 'XOF',
    deliveryAddress: 'Gounghin Secteur 8, Ouagadougou',
    status: 'delivered',
    createdAt: '2026-12-05 15:00:00',
  );

  @override
  Future<List<PhysicalOrder>> listOrders({required String accessToken}) async => [
        _activeOrder,
        _deliveredOrder,
      ];

  @override
  Future<OrderTrackingDetail> getOrderDetail({
    required String accessToken,
    required String orderId,
  }) async {
    return OrderTrackingDetail(
      order: _activeOrder,
      canCancel: allowCancel && activeStatus != 'cancelled',
      delivery: const OrderDeliverySummary(
        id: 'dlv_1',
        status: 'en_route',
        courierName: 'Seydou Livreur',
        courierPhone: '+22670007403',
        deliveryFee: 1100,
      ),
      steps: const [
        OrderTrackingStep(
          code: 'paid',
          label: 'Commande payée',
          completed: true,
          current: false,
          reachedAt: '2026-12-07 10:00:00',
        ),
        OrderTrackingStep(
          code: 'awaiting_courier',
          label: 'Recherche de livreur',
          completed: true,
          current: false,
          reachedAt: '2026-12-07 10:05:00',
        ),
        OrderTrackingStep(
          code: 'courier_assigned',
          label: 'Livreur attribué',
          completed: true,
          current: false,
          reachedAt: '2026-12-07 10:10:00',
        ),
        OrderTrackingStep(
          code: 'picked_up',
          label: 'Colis récupéré chez le vendeur',
          completed: true,
          current: false,
          reachedAt: '2026-12-07 10:15:00',
        ),
        OrderTrackingStep(
          code: 'in_transit',
          label: 'Livreur en route',
          completed: false,
          current: true,
          reachedAt: '2026-12-07 10:20:00',
        ),
        OrderTrackingStep(
          code: 'delivered',
          label: 'Document livré',
          completed: false,
          current: false,
        ),
      ],
      timeline: [],
    );
  }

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
  }) async {
    lastCancelledReason = reason;
    activeStatus = 'cancelled';
    allowCancel = false;
    return OrderCancellationResult(
      orderId: orderId,
      status: 'cancelled',
      reason: reason,
      stockRestored: true,
      refundAmount: 5100,
      retainedAmount: 0,
      currency: 'XOF',
    );
  }
}

void main() {
  testWidgets(
    'Étape 7.4 : client consulte ses commandes, filtre et suit les étapes de livraison avec code de remise et livreur',
    (tester) async {
      final authController = AuthController(
        apiClient: _TrackingAuthClient(),
        tokenStorage: InMemorySecureTokenStorage(),
        biometricService: _NoopBiometric(),
      );
      addTearDown(authController.dispose);
      await authController.login(identifier: 'mariam.trk74@nrisa.bf', password: 'pw');

      await tester.pumpWidget(
        CupertinoApp(
          home: ClientOrdersScreen(
            authController: authController,
            orderClient: _FakeTrackingOrderClient(),
          ),
        ),
      );
      await tester.pumpAndSettle();

      // Filtre En cours : voit Annales Comptabilité, pas Précis Fiscal BF
      expect(find.text('Annales Comptabilité'), findsOneWidget);
      expect(find.text('Précis Fiscal BF'), findsNothing);

      // Filtre Terminées : voit Précis Fiscal BF
      await tester.tap(find.text('Terminées'));
      await tester.pumpAndSettle();
      expect(find.text('Précis Fiscal BF'), findsOneWidget);

      // Revenir sur En cours et ouvrir le suivi détaillé
      await tester.tap(find.text('En cours'));
      await tester.pumpAndSettle();
      await tester.tap(find.text('Annales Comptabilité'));
      await tester.pumpAndSettle();

      expect(find.text('Suivi de commande'), findsOneWidget);
      expect(find.text('En cours de livraison'), findsOneWidget);
      expect(find.byKey(const Key('nrisa_tracking_handoff_code')), findsOneWidget);
      expect(find.text('5914'), findsOneWidget);
      expect(find.text('Seydou Livreur'), findsOneWidget);
      expect(find.text('Livreur en route'), findsOneWidget);
      expect(find.text('Document livré'), findsOneWidget);
    },
  );

  testWidgets(
    'Étape 7.5 : client annule une commande éligible et voit la confirmation de remboursement portefeuille',
    (tester) async {
      final orderClient = _FakeTrackingOrderClient()
        ..activeStatus = 'awaiting_courier'
        ..allowCancel = true;
      final authController = AuthController(
        apiClient: _TrackingAuthClient(),
        tokenStorage: InMemorySecureTokenStorage(),
        biometricService: _NoopBiometric(),
      );
      addTearDown(authController.dispose);
      await authController.login(identifier: 'mariam.trk74@nrisa.bf', password: 'pw');

      await tester.pumpWidget(
        CupertinoApp(
          home: ClientOrdersScreen(
            authController: authController,
            orderClient: orderClient,
          ),
        ),
      );
      await tester.pumpAndSettle();

      await tester.tap(find.text('Annales Comptabilité'));
      await tester.pumpAndSettle();

      final cancelBtn = find.text('Annuler la commande');
      await tester.scrollUntilVisible(
        cancelBtn,
        250,
        scrollable: find.byType(Scrollable).first,
      );
      await tester.tap(cancelBtn);
      await tester.pumpAndSettle();

      await tester.enterText(find.byType(CupertinoTextField).first, 'Erreur d’adresse');
      await tester.pumpAndSettle();
      await tester.tap(find.text('Confirmer l’annulation'));
      await tester.pumpAndSettle();

      expect(orderClient.lastCancelledReason, 'Erreur d’adresse');
      expect(find.textContaining('5100 XOF remboursés'), findsOneWidget);

      await tester.drag(find.byType(ListView).first, const Offset(0, 600));
      await tester.pumpAndSettle();
      expect(find.text('Annulée'), findsOneWidget);
    },
  );
}
