import 'dart:async';

import 'package:flutter/cupertino.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:nrisa_mobile/features/auth/app_integrity_service.dart';
import 'package:nrisa_mobile/features/auth/auth_api_client.dart';
import 'package:nrisa_mobile/features/auth/auth_controller.dart';
import 'package:nrisa_mobile/features/auth/auth_models.dart';
import 'package:nrisa_mobile/features/auth/biometric_auth_service.dart';
import 'package:nrisa_mobile/features/auth/secure_token_storage.dart';
import 'package:nrisa_mobile/features/courier/courier_api_client.dart';
import 'package:nrisa_mobile/features/courier/courier_home_screen.dart';
import 'package:nrisa_mobile/features/courier/courier_models.dart';
import 'package:nrisa_mobile/features/orders/delivery_address_models.dart';
import 'package:nrisa_mobile/features/orders/device_location_service.dart';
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

class _FieldAuthClient implements AuthApiClient {
  _FieldAuthClient(this.roles);
  final List<String> roles;

  AuthSession get _session => AuthSession(
        accessToken: 'jwt-field-88',
        refreshToken: 'refresh-field-88',
        expiresIn: 900,
        user: AuthUser(
          id: 'usr_field_88',
          fullName: 'Test Terrain',
          phone: '+22670008899',
          email: 'terrain.f88@nrisa.bf',
          roles: roles,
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

class _FlakyLocationService implements DeviceLocationService {
  bool gpsSignalLost = false;

  @override
  Future<DeviceLocationResult> getCurrentPosition() async {
    if (gpsSignalLost) {
      return const DeviceLocationResult(errorMessage: 'Signal GPS perdu temporairement.');
    }
    return const DeviceLocationResult(
      coordinates: MapCoordinates(latitude: 12.3714, longitude: -1.5197),
    );
  }
}

class _FieldCourierBackend implements CourierApiClient {
  bool failNextStatusWith3gTimeout = true;
  bool isOnline = true;
  int walletBalance = 0;
  ActiveCourierDelivery? activeDelivery = const ActiveCourierDelivery(
    deliveryId: 'del_field_88',
    orderId: 'ord_field_88',
    status: 'en_route',
    orderStatus: 'in_transit',
    documentTitle: 'Mémoire Procédure Civile',
    quantity: 1,
    sellerName: 'Librairie Ouaga',
    buyerName: 'Aminata Cliente',
    pickupLocation: MapCoordinates(latitude: 12.3714, longitude: -1.5197),
    dropoffAddress: 'Patte d’Oie Secteur 15',
    dropoffCity: 'Ouagadougou',
    dropoffLocation: MapCoordinates(latitude: 12.3450, longitude: -1.5280),
    deliveryDistanceKm: 3.1,
    deliveryFee: 1000,
    courierPayout: 850,
    currency: 'XOF',
  );
  int gpsPushCount = 0;

  @override
  Future<CourierStatus> getStatus({required String accessToken}) async {
    if (failNextStatusWith3gTimeout) {
      failNextStatusWith3gTimeout = false;
      throw const AuthApiException(
        code: 'NETWORK_UNAVAILABLE',
        message: 'Réseau 3G indisponible, veuillez réessayer.',
      );
    }
    return CourierStatus(
      userId: 'usr_field_88',
      isOnline: isOnline,
      vehicleType: 'moto',
      currentLocation: null,
      effectiveRadiusKm: 8.0,
      adminSearchRadiusKm: 8.0,
      gpsIntervalSec: 10,
      acceptTimeoutSec: 60,
      courierSharePercent: 85.0,
      activeDeliveryId: activeDelivery?.deliveryId,
      completedDeliveriesCount: walletBalance > 0 ? 1 : 0,
    );
  }

  @override
  Future<CourierEarningsSummary> getEarnings({required String accessToken}) async =>
      CourierEarningsSummary(
        walletBalance: walletBalance,
        currency: 'XOF',
        completedDeliveriesCount: walletBalance > 0 ? 1 : 0,
        totalEarningsCredited: walletBalance,
        todayEarnings: walletBalance,
        todayDeliveriesCount: walletBalance > 0 ? 1 : 0,
        courierSharePercent: 85.0,
      );

  @override
  Future<ActiveCourierDelivery?> getActiveDelivery({required String accessToken}) async =>
      activeDelivery;

  @override
  Future<NearbyDeliveriesResponse> listNearbyDeliveries({
    required String accessToken,
    double? latitude,
    double? longitude,
  }) async =>
      const NearbyDeliveriesResponse(isOnline: true, radiusKm: 8.0, deliveries: []);

  @override
  Future<CourierStatus> setAvailability({
    required String accessToken,
    required bool isOnline,
    double? latitude,
    double? longitude,
    String? vehicleType,
  }) async =>
      getStatus(accessToken: accessToken);

  @override
  Future<ActiveCourierDelivery> acceptDelivery({
    required String accessToken,
    required String deliveryId,
    double? latitude,
    double? longitude,
  }) =>
      throw UnimplementedError();

  @override
  Future<void> declineDelivery({
    required String accessToken,
    required String deliveryId,
    String? reason,
  }) async {}

  @override
  Future<LiveGpsPosition> pushDeliveryLocation({
    required String accessToken,
    required String deliveryId,
    required double latitude,
    required double longitude,
    double? heading,
    double? speedKmh,
    double? accuracyMeters,
  }) async {
    gpsPushCount += 1;
    return LiveGpsPosition(
      deliveryId: deliveryId,
      courierId: 'usr_field_88',
      latitude: latitude,
      longitude: longitude,
      remainingDistanceKm: 1.2,
      etaMinutes: 3,
      recordedAt: '2026-12-07T10:30:00Z',
    );
  }

  @override
  Future<ActiveCourierDelivery> markDeliveryPickedUp({
    required String accessToken,
    required String deliveryId,
    String? note,
  }) =>
      throw UnimplementedError();

  @override
  Future<ActiveCourierDelivery> markDeliveryEnRoute({
    required String accessToken,
    required String deliveryId,
    String? note,
  }) =>
      throw UnimplementedError();

  @override
  Future<ActiveCourierDelivery> markDeliveryArrived({
    required String accessToken,
    required String deliveryId,
  }) async {
    final cur = activeDelivery!;
    activeDelivery = ActiveCourierDelivery(
      deliveryId: cur.deliveryId,
      orderId: cur.orderId,
      status: 'arrived',
      orderStatus: 'in_transit',
      documentTitle: cur.documentTitle,
      quantity: cur.quantity,
      sellerName: cur.sellerName,
      buyerName: cur.buyerName,
      pickupLocation: cur.pickupLocation,
      dropoffAddress: cur.dropoffAddress,
      dropoffCity: cur.dropoffCity,
      dropoffLocation: cur.dropoffLocation,
      deliveryDistanceKm: cur.deliveryDistanceKm,
      deliveryFee: cur.deliveryFee,
      courierPayout: cur.courierPayout,
      currency: cur.currency,
    );
    return activeDelivery!;
  }

  @override
  Future<CompletedDeliveryResult> completeDeliveryWithCode({
    required String accessToken,
    required String deliveryId,
    required String handoffCode,
  }) async {
    final cur = activeDelivery!;
    activeDelivery = null;
    walletBalance += cur.courierPayout;
    return CompletedDeliveryResult(
      deliveryId: cur.deliveryId,
      orderId: cur.orderId,
      status: 'delivered',
      orderStatus: 'delivered',
      deliveredAt: '2026-12-07 10:40:00',
      deliveryFee: cur.deliveryFee,
      courierPayout: cur.courierPayout,
      currency: cur.currency,
      walletBalanceAfter: walletBalance,
      ledgerEntryId: 'led_f88',
    );
  }

  @override
  Future<CourierIncidentOutcome> reportClientAbsent({
    required String accessToken,
    required String deliveryId,
    required String note,
  }) =>
      throw UnimplementedError();

  @override
  Future<CourierIncidentOutcome> cancelActiveDelivery({
    required String accessToken,
    required String deliveryId,
    required String reason,
  }) =>
      throw UnimplementedError();
}

class _ReopenOrderClient implements OrderApiClient {
  @override
  Future<OrderTrackingDetail> getOrderDetail({
    required String accessToken,
    required String orderId,
  }) async {
    return const OrderTrackingDetail(
      order: PhysicalOrder(
        id: 'ord_field_88',
        documentId: 'doc_1',
        documentTitle: 'Mémoire Procédure Civile',
        sellerName: 'Librairie Ouaga',
        quantity: 1,
        unitPrice: 5000,
        subtotalAmount: 5000,
        deliveryFee: 1000,
        totalAmount: 6000,
        paymentMethod: 'wallet',
        paymentFeeAmount: 0,
        totalCharged: 6000,
        currency: 'XOF',
        deliveryAddress: 'Patte d’Oie Secteur 15',
        status: 'in_transit',
        handoffCode: '5294',
        createdAt: '2026-12-07 10:00:00',
      ),
      steps: [
        OrderTrackingStep(code: 'in_transit', label: 'Livreur en route', completed: false, current: true),
      ],
      timeline: [],
      delivery: OrderDeliverySummary(
        id: 'del_field_88',
        status: 'en_route',
        courierName: 'Souleymane Moto',
        deliveryFee: 1000,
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

class _ReopenLiveClient implements LiveDeliveryTrackingClient {
  int subscriptionsCount = 0;
  int cancellationsCount = 0;

  @override
  Future<LiveDeliveryTracking> getTracking({
    required String accessToken,
    required String deliveryId,
  }) async {
    return const LiveDeliveryTracking(
      deliveryId: 'del_field_88',
      orderId: 'ord_field_88',
      deliveryStatus: 'en_route',
      orderStatus: 'in_transit',
      trackingActive: true,
      gpsIntervalSec: 10,
      documentTitle: 'Mémoire Procédure Civile',
      pickupLocation: MapCoordinates(latitude: 12.3714, longitude: -1.5197),
      dropoffAddress: 'Patte d’Oie Secteur 15',
      dropoffLocation: MapCoordinates(latitude: 12.3450, longitude: -1.5280),
      position: LiveGpsPosition(
        deliveryId: 'del_field_88',
        courierId: 'usr_c1',
        latitude: 12.3560,
        longitude: -1.5250,
        remainingDistanceKm: 1.3,
        etaMinutes: 4,
        recordedAt: '2026-12-07T10:30:00Z',
      ),
    );
  }

  @override
  Stream<LiveGpsPosition> watchLivePositions({
    required String accessToken,
    required String deliveryId,
  }) {
    late final StreamController<LiveGpsPosition> ctrl;
    ctrl = StreamController<LiveGpsPosition>(
      onListen: () => subscriptionsCount += 1,
      onCancel: () {
        cancellationsCount += 1;
        ctrl.close();
      },
    );
    return ctrl.stream;
  }
}

void main() {
  testWidgets(
    'Étape 8.8 (livreur) : résilience coupure 3G, perte signal GPS, fermeture/réouverture appli et finalisation',
    (tester) async {
      final auth = AuthController(
        apiClient: _FieldAuthClient(['client', 'courier']),
        tokenStorage: InMemorySecureTokenStorage(),
        biometricService: _NoopBiometric(),
      );
      addTearDown(auth.dispose);
      await auth.login(identifier: 'terrain.f88@nrisa.bf', password: 'pw');

      final backend = _FieldCourierBackend();
      final location = _FlakyLocationService();

      // 1. Démarrage en 3G coupée -> affiche état d'erreur + bouton Réessayer
      await tester.pumpWidget(
        CupertinoApp(
          home: CourierHomeScreen(
            authController: auth,
            courierClient: backend,
            locationService: location,
          ),
        ),
      );
      await tester.pumpAndSettle();
      expect(find.text('Réseau 3G indisponible, veuillez réessayer.'), findsOneWidget);

      // Reprise réseau -> tap Réessayer -> restaure la course en cours
      await tester.tap(find.text('Réessayer'));
      await tester.pumpAndSettle();
      expect(find.byKey(const Key('nrisa_active_delivery_card')), findsOneWidget);
      expect(find.text('En route vers le client'), findsOneWidget);

      // 2. Perte temporaire du signal GPS -> message clair sans crash
      location.gpsSignalLost = true;
      await tester.ensureVisible(find.byKey(const Key('nrisa_courier_push_gps_button')));
      await tester.tap(find.byKey(const Key('nrisa_courier_push_gps_button')));
      await tester.pumpAndSettle();
      expect(find.text('Signal GPS perdu temporairement.'), findsOneWidget);
      expect(backend.gpsPushCount, 0);

      // Retour du signal GPS -> push OK + passage à Arrivé
      location.gpsSignalLost = false;
      await tester.tap(find.byKey(const Key('nrisa_courier_push_gps_button')));
      await tester.pumpAndSettle();
      expect(backend.gpsPushCount, 1);

      await tester.ensureVisible(find.byKey(const Key('nrisa_delivery_step_arrived')));
      await tester.tap(find.byKey(const Key('nrisa_delivery_step_arrived')));
      await tester.pumpAndSettle();
      expect(find.text('Arrivé à destination'), findsOneWidget);

      // 3. Fermeture complète et réouverture de l'application (unmount + remount neuf)
      await tester.pumpWidget(const CupertinoApp(home: SizedBox.shrink()));
      await tester.pumpAndSettle();

      await tester.pumpWidget(
        CupertinoApp(
          home: CourierHomeScreen(
            authController: auth,
            courierClient: backend,
            locationService: location,
          ),
        ),
      );
      await tester.pumpAndSettle();

      // La course active est immédiatement restaurée au statut Arrivé
      expect(find.byKey(const Key('nrisa_active_delivery_card')), findsOneWidget);
      expect(find.text('Arrivé à destination'), findsOneWidget);

      // Finalisation par code à 4 chiffres -> solde crédité
      await tester.ensureVisible(find.byKey(const Key('nrisa_delivery_step_complete')));
      await tester.enterText(
        find.descendant(
          of: find.byKey(const Key('nrisa_delivery_handoff_input')),
          matching: find.byType(CupertinoTextField),
        ),
        '5294',
      );
      await tester.tap(find.byKey(const Key('nrisa_delivery_step_complete')));
      await tester.pumpAndSettle();

      expect(find.byKey(const Key('nrisa_active_delivery_card')), findsNothing);
      expect(find.text('850 XOF'), findsOneWidget);
    },
  );

  testWidgets(
    'Étape 8.8 (client) : fermeture et réouverture propre du suivi GPS WebSocket sans fuite de connexion',
    (tester) async {
      final auth = AuthController(
        apiClient: _FieldAuthClient(['client']),
        tokenStorage: InMemorySecureTokenStorage(),
        biometricService: _NoopBiometric(),
      );
      addTearDown(auth.dispose);
      await auth.login(identifier: 'terrain.f88@nrisa.bf', password: 'pw');

      final liveClient = _ReopenLiveClient();
      final orderClient = _ReopenOrderClient();

      await tester.pumpWidget(
        CupertinoApp(
          home: OrderTrackingScreen(
            orderId: 'ord_field_88',
            authController: auth,
            orderClient: orderClient,
            trackingClient: liveClient,
          ),
        ),
      );
      await tester.pumpAndSettle();

      expect(liveClient.subscriptionsCount, 1);
      expect(find.text('Arrivée estimée : ~4 min'), findsOneWidget);
      expect(find.text('5294'), findsOneWidget);

      // Fermeture de l'écran -> coupe proprement la connexion WebSocket
      await tester.pumpWidget(const CupertinoApp(home: SizedBox.shrink()));
      await tester.pumpAndSettle();
      expect(liveClient.cancellationsCount, 1);

      // Réouverture de l'écran -> reconnecte et restaure immédiatement la carte + code
      await tester.pumpWidget(
        CupertinoApp(
          home: OrderTrackingScreen(
            orderId: 'ord_field_88',
            authController: auth,
            orderClient: orderClient,
            trackingClient: liveClient,
          ),
        ),
      );
      await tester.pumpAndSettle();
      expect(liveClient.subscriptionsCount, 2);
      expect(find.text('Arrivée estimée : ~4 min'), findsOneWidget);
      expect(find.text('5294'), findsOneWidget);
    },
  );
}
