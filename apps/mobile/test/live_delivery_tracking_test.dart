import 'dart:async';

import 'package:flutter/cupertino.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:nrisa_mobile/features/auth/app_integrity_service.dart';
import 'package:nrisa_mobile/features/auth/auth_api_client.dart';
import 'package:nrisa_mobile/features/auth/auth_controller.dart';
import 'package:nrisa_mobile/features/auth/auth_models.dart';
import 'package:nrisa_mobile/features/auth/biometric_auth_service.dart';
import 'package:nrisa_mobile/features/auth/secure_token_storage.dart';
import 'package:nrisa_mobile/features/courier/courier_models.dart';
import 'package:nrisa_mobile/features/orders/delivery_address_models.dart';
import 'package:nrisa_mobile/features/orders/live_delivery_tracking_client.dart';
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

class _LiveTrackingAuthClient implements AuthApiClient {
  static const _session = AuthSession(
    accessToken: 'jwt-live-83',
    refreshToken: 'refresh-live-83',
    expiresIn: 900,
    user: AuthUser(
      id: 'usr_buyer_83',
      fullName: 'Amina Cliente',
      phone: '+22670008302',
      email: 'amina.g83@nrisa.bf',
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

class _FakeOrderClientForLive implements OrderApiClient {
  @override
  Future<OrderTrackingDetail> getOrderDetail({
    required String accessToken,
    required String orderId,
  }) async {
    return const OrderTrackingDetail(
      order: PhysicalOrder(
        id: 'ord_live_83',
        documentId: 'doc_1',
        documentTitle: 'Droit Commercial OHADA',
        sellerName: 'Librairie GPS',
        quantity: 1,
        unitPrice: 5500,
        subtotalAmount: 5500,
        deliveryFee: 1200,
        totalAmount: 6700,
        paymentMethod: 'wallet',
        paymentFeeAmount: 0,
        totalCharged: 6700,
        currency: 'XOF',
        deliveryAddress: 'Gounghin Secteur 8, Ouagadougou',
        status: 'in_transit',
        handoffCode: '7412',
        createdAt: '2026-12-07 10:00:00',
      ),
      steps: [
        OrderTrackingStep(code: 'paid', label: 'Commande payée', completed: true, current: false),
        OrderTrackingStep(code: 'in_transit', label: 'Livreur en route', completed: false, current: true),
      ],
      timeline: [],
      delivery: OrderDeliverySummary(
        id: 'del_live_83',
        status: 'en_route',
        courierName: 'Seydou Moto',
        courierPhone: '+22670008304',
        deliveryFee: 1200,
      ),
      canCancel: false,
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

class _FakeLiveTrackingClient implements LiveDeliveryTrackingClient {
  final StreamController<LiveGpsPosition> streamController =
      StreamController<LiveGpsPosition>.broadcast();

  @override
  Future<LiveDeliveryTracking> getTracking({
    required String accessToken,
    required String deliveryId,
  }) async {
    return const LiveDeliveryTracking(
      deliveryId: 'del_live_83',
      orderId: 'ord_live_83',
      deliveryStatus: 'en_route',
      orderStatus: 'in_transit',
      trackingActive: true,
      gpsIntervalSec: 10,
      documentTitle: 'Droit Commercial OHADA',
      pickupLocation: MapCoordinates(latitude: 12.3714, longitude: -1.5197),
      dropoffAddress: 'Gounghin Secteur 8',
      dropoffCity: 'Ouagadougou',
      dropoffLocation: MapCoordinates(latitude: 12.3629, longitude: -1.5535),
      courierName: 'Seydou Moto',
      courierVehicle: 'moto',
      position: LiveGpsPosition(
        deliveryId: 'del_live_83',
        courierId: 'usr_courier_83',
        latitude: 12.3690,
        longitude: -1.5300,
        remainingDistanceKm: 2.6,
        etaMinutes: 6,
        recordedAt: '2026-12-07T10:15:00Z',
      ),
      trail: [
        MapCoordinates(latitude: 12.3714, longitude: -1.5197),
        MapCoordinates(latitude: 12.3690, longitude: -1.5300),
      ],
    );
  }

  @override
  Stream<LiveGpsPosition> watchLivePositions({
    required String accessToken,
    required String deliveryId,
  }) =>
      streamController.stream;
}

void main() {
  testWidgets(
    'Étape 8.3 : écran suivi client affiche la carte GPS en direct et met à jour ETA/distance sur trame live',
    (tester) async {
      final auth = AuthController(
        apiClient: _LiveTrackingAuthClient(),
        tokenStorage: InMemorySecureTokenStorage(),
        biometricService: _NoopBiometric(),
      );
      addTearDown(auth.dispose);
      await auth.login(identifier: 'amina.g83@nrisa.bf', password: 'pw');

      final liveClient = _FakeLiveTrackingClient();
      addTearDown(liveClient.streamController.close);

      await tester.pumpWidget(
        CupertinoApp(
          home: OrderTrackingScreen(
            orderId: 'ord_live_83',
            authController: auth,
            orderClient: _FakeOrderClientForLive(),
            trackingClient: liveClient,
          ),
        ),
      );
      await tester.pumpAndSettle();

      expect(find.byKey(const Key('nrisa_live_gps_card')), findsOneWidget);
      expect(find.byKey(const Key('nrisa_live_gps_map_canvas')), findsOneWidget);
      expect(find.text('Arrivée estimée : ~6 min'), findsOneWidget);
      expect(find.text('2.6 km restants'), findsOneWidget);
      expect(find.text('Temps réel'), findsOneWidget);

      // Le livreur avance -> nouvelle trame WebSocket reçue en direct
      liveClient.streamController.add(
        const LiveGpsPosition(
          deliveryId: 'del_live_83',
          courierId: 'usr_courier_83',
          latitude: 12.3640,
          longitude: -1.5490,
          remainingDistanceKm: 0.5,
          etaMinutes: 2,
          recordedAt: '2026-12-07T10:18:00Z',
        ),
      );
      await tester.pumpAndSettle();

      expect(find.text('Arrivée estimée : ~2 min'), findsOneWidget);
      expect(find.text('0.5 km restants'), findsOneWidget);
    },
  );
}
