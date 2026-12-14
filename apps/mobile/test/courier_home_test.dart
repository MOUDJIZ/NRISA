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

class _CourierAuthClient implements AuthApiClient {
  static const _session = AuthSession(
    accessToken: 'jwt-courier-81',
    refreshToken: 'refresh-courier-81',
    expiresIn: 900,
    user: AuthUser(
      id: 'usr_courier_81',
      fullName: 'Seydou Livreur',
      phone: '+22670008101',
      email: 'seydou.livreur@nrisa.bf',
      roles: ['client', 'courier'],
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

class _FakeLocationService implements DeviceLocationService {
  _FakeLocationService(this.result);
  final DeviceLocationResult result;
  int calls = 0;

  @override
  Future<DeviceLocationResult> getCurrentPosition() async {
    calls += 1;
    return result;
  }
}

class _FakeCourierApiClient implements CourierApiClient {
  bool _isOnline = false;
  MapCoordinates? _location;
  int availabilityUpdates = 0;
  int gpsPushes = 0;
  int completedCount = 5;
  int walletBalance = 4500;
  int todayEarnings = 1500;
  ActiveCourierDelivery? _activeDelivery;
  final Set<String> _declinedIds = {};
  bool simulateAlreadyTaken = false;

  final List<NearbyDeliveryOffer> _offers = const [
    NearbyDeliveryOffer(
      deliveryId: 'del_near_1',
      orderId: 'ord_near_1',
      documentTitle: 'Droit Fiscal 2026',
      quantity: 2,
      sellerName: 'Librairie Centrale',
      pickupLocation: MapCoordinates(latitude: 12.3814, longitude: -1.5197),
      dropoffAddress: 'Koulouba Secteur 4',
      dropoffCity: 'Ouagadougou',
      dropoffLocation: MapCoordinates(latitude: 12.3700, longitude: -1.5100),
      distanceToPickupKm: 1.1,
      deliveryDistanceKm: 1.6,
      deliveryFee: 1550,
      courierPayout: 1318,
      currency: 'XOF',
      searchRadiusKm: 8.0,
      dispatchAttempt: 1,
      remainingSeconds: 45,
      createdAt: '2026-12-07 10:05:00',
    ),
    NearbyDeliveryOffer(
      deliveryId: 'del_mid_2',
      orderId: 'ord_mid_2',
      documentTitle: 'Annales Comptabilité',
      quantity: 1,
      sellerName: 'Éditions Gounghin',
      pickupLocation: MapCoordinates(latitude: 12.3629, longitude: -1.5590),
      dropoffAddress: 'Pissy Secteur 17',
      dropoffCity: 'Ouagadougou',
      dropoffLocation: MapCoordinates(latitude: 12.3500, longitude: -1.5700),
      distanceToPickupKm: 4.4,
      deliveryDistanceKm: 1.9,
      deliveryFee: 1200,
      courierPayout: 1020,
      currency: 'XOF',
      searchRadiusKm: 8.0,
      dispatchAttempt: 1,
      remainingSeconds: 30,
      createdAt: '2026-12-07 10:00:00',
    ),
  ];

  CourierStatus _currentStatus() => CourierStatus(
        userId: 'usr_courier_81',
        isOnline: _isOnline,
        vehicleType: 'moto',
        currentLocation: _location,
        onlineSince: _isOnline ? '2026-12-07 10:10:00' : null,
        effectiveRadiusKm: 8.0,
        adminSearchRadiusKm: 8.0,
        gpsIntervalSec: 10,
        acceptTimeoutSec: 60,
        courierSharePercent: 85.0,
        activeDeliveryId: _activeDelivery?.deliveryId,
        completedDeliveriesCount: completedCount,
      );

  @override
  Future<CourierStatus> getStatus({required String accessToken}) async => _currentStatus();

  @override
  Future<CourierEarningsSummary> getEarnings({required String accessToken}) async =>
      CourierEarningsSummary(
        walletBalance: walletBalance,
        currency: 'XOF',
        completedDeliveriesCount: completedCount,
        totalEarningsCredited: walletBalance,
        todayEarnings: todayEarnings,
        todayDeliveriesCount: 2,
        courierSharePercent: 85.0,
        recentPayouts: const [
          CourierPayoutHistoryItem(
            deliveryId: 'del_prev_1',
            orderId: 'ord_prev_1',
            documentTitle: 'Code des Impôts',
            deliveryFee: 1000,
            courierPayout: 850,
            platformCommission: 150,
            currency: 'XOF',
          ),
        ],
      );

  @override
  Future<CourierStatus> setAvailability({
    required String accessToken,
    required bool isOnline,
    double? latitude,
    double? longitude,
    String? vehicleType,
  }) async {
    availabilityUpdates += 1;
    _isOnline = isOnline;
    if (latitude != null && longitude != null) {
      _location = MapCoordinates(latitude: latitude, longitude: longitude);
    }
    return _currentStatus();
  }

  @override
  Future<NearbyDeliveriesResponse> listNearbyDeliveries({
    required String accessToken,
    double? latitude,
    double? longitude,
  }) async {
    return NearbyDeliveriesResponse(
      isOnline: _isOnline,
      radiusKm: 8.0,
      courierLocation: _location,
      deliveries: _isOnline
          ? _offers.where((o) => !_declinedIds.contains(o.deliveryId)).toList()
          : const [],
    );
  }

  @override
  Future<ActiveCourierDelivery?> getActiveDelivery({required String accessToken}) async =>
      _activeDelivery;

  @override
  Future<ActiveCourierDelivery> acceptDelivery({
    required String accessToken,
    required String deliveryId,
    double? latitude,
    double? longitude,
  }) async {
    if (simulateAlreadyTaken) {
      _declinedIds.add(deliveryId);
      throw const AuthApiException(
        code: 'DELIVERY_ALREADY_TAKEN',
        message: 'Cette course vient déjà d’être prise par un autre livreur.',
        statusCode: 409,
      );
    }
    final offer = _offers.firstWhere((o) => o.deliveryId == deliveryId);
    _activeDelivery = ActiveCourierDelivery(
      deliveryId: offer.deliveryId,
      orderId: offer.orderId,
      status: 'accepted',
      orderStatus: 'courier_assigned',
      documentTitle: offer.documentTitle,
      quantity: offer.quantity,
      sellerName: offer.sellerName,
      buyerName: 'Fatou Cliente',
      pickupLocation: offer.pickupLocation,
      dropoffAddress: offer.dropoffAddress,
      dropoffCity: offer.dropoffCity,
      dropoffLocation: offer.dropoffLocation,
      deliveryDistanceKm: offer.deliveryDistanceKm,
      deliveryFee: offer.deliveryFee,
      courierPayout: offer.courierPayout,
      currency: offer.currency,
      acceptedAt: '2026-12-07 10:12:00',
    );
    return _activeDelivery!;
  }

  @override
  Future<void> declineDelivery({
    required String accessToken,
    required String deliveryId,
    String? reason,
  }) async {
    _declinedIds.add(deliveryId);
  }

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
    gpsPushes += 1;
    return LiveGpsPosition(
      deliveryId: deliveryId,
      courierId: 'usr_courier_81',
      latitude: latitude,
      longitude: longitude,
      remainingDistanceKm: 1.4,
      etaMinutes: 4,
      recordedAt: '2026-12-07T10:20:00Z',
    );
  }

  ActiveCourierDelivery _copyActiveStatus(String nextStatus, String nextOrderStatus) {
    final cur = _activeDelivery!;
    _activeDelivery = ActiveCourierDelivery(
      deliveryId: cur.deliveryId,
      orderId: cur.orderId,
      status: nextStatus,
      orderStatus: nextOrderStatus,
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
      acceptedAt: cur.acceptedAt,
    );
    return _activeDelivery!;
  }

  @override
  Future<ActiveCourierDelivery> markDeliveryPickedUp({
    required String accessToken,
    required String deliveryId,
    String? note,
  }) async =>
      _copyActiveStatus('picked_up', 'picked_up');

  @override
  Future<ActiveCourierDelivery> markDeliveryEnRoute({
    required String accessToken,
    required String deliveryId,
    String? note,
  }) async =>
      _copyActiveStatus('en_route', 'in_transit');

  @override
  Future<ActiveCourierDelivery> markDeliveryArrived({
    required String accessToken,
    required String deliveryId,
  }) async =>
      _copyActiveStatus('arrived', 'in_transit');

  @override
  Future<CompletedDeliveryResult> completeDeliveryWithCode({
    required String accessToken,
    required String deliveryId,
    required String handoffCode,
  }) async {
    if (handoffCode != '4829') {
      throw const AuthApiException(
        code: 'INVALID_HANDOFF_CODE',
        message: 'Code de remise incorrect (4 tentative(s) restante(s)).',
        statusCode: 400,
      );
    }
    final cur = _activeDelivery!;
    _activeDelivery = null;
    completedCount += 1;
    walletBalance += cur.courierPayout;
    todayEarnings += cur.courierPayout;
    return CompletedDeliveryResult(
      deliveryId: cur.deliveryId,
      orderId: cur.orderId,
      status: 'delivered',
      orderStatus: 'delivered',
      deliveredAt: '2026-12-07 10:30:00',
      deliveryFee: cur.deliveryFee,
      courierPayout: cur.courierPayout,
      currency: cur.currency,
      walletBalanceAfter: walletBalance,
      ledgerEntryId: 'led_87_test',
    );
  }

  @override
  Future<CourierIncidentOutcome> reportClientAbsent({
    required String accessToken,
    required String deliveryId,
    required String note,
  }) async {
    final cur = _activeDelivery!;
    _activeDelivery = null;
    return CourierIncidentOutcome(
      deliveryId: deliveryId,
      orderId: cur.orderId,
      outcome: 'dispute_opened',
      orderStatus: 'disputed',
    );
  }

  @override
  Future<CourierIncidentOutcome> cancelActiveDelivery({
    required String accessToken,
    required String deliveryId,
    required String reason,
  }) async {
    final cur = _activeDelivery!;
    final beforePickup = cur.status == 'accepted';
    _activeDelivery = null;
    return CourierIncidentOutcome(
      deliveryId: deliveryId,
      orderId: cur.orderId,
      outcome: beforePickup ? 'reassigned_to_search' : 'dispute_opened',
      orderStatus: beforePickup ? 'awaiting_courier' : 'disputed',
    );
  }
}

void main() {
  testWidgets('Bascule hors ligne -> en ligne (GPS) affiche les courses proches puis hors ligne les masque',
      (tester) async {
    final auth = AuthController(
      apiClient: _CourierAuthClient(),
      tokenStorage: InMemorySecureTokenStorage(),
      biometricService: _NoopBiometric(),
    );
    addTearDown(auth.dispose);
    await auth.login(identifier: 'seydou.livreur@nrisa.bf', password: 'secret');

    final courierApi = _FakeCourierApiClient();
    final locationService = _FakeLocationService(
      const DeviceLocationResult(
        coordinates: MapCoordinates(latitude: 12.3714, longitude: -1.5197),
      ),
    );

    await tester.pumpWidget(
      CupertinoApp(
        home: CourierHomeScreen(
          authController: auth,
          courierClient: courierApi,
          locationService: locationService,
        ),
      ),
    );
    await tester.pumpAndSettle();

    // 1. État initial : hors ligne
    expect(find.text('Hors ligne'), findsOneWidget);
    expect(find.text('Vous êtes hors ligne'), findsOneWidget);
    expect(find.text('Droit Fiscal 2026 (x2)'), findsNothing);

    // 2. Passage en ligne via l'interrupteur
    await tester.tap(find.byKey(const Key('nrisa_courier_online_switch')));
    await tester.pumpAndSettle();

    expect(locationService.calls, 1);
    expect(courierApi.availabilityUpdates, 1);
    expect(find.text('En ligne'), findsOneWidget);
    expect(find.text('Droit Fiscal 2026 (x2)'), findsOneWidget);
    expect(find.text('+1318 XOF'), findsOneWidget);
    expect(find.text('Annales Comptabilité (x1)'), findsOneWidget);
    expect(find.text('+1020 XOF'), findsOneWidget);

    // 3. Retour hors ligne
    await tester.tap(find.byKey(const Key('nrisa_courier_online_switch')));
    await tester.pumpAndSettle();

    expect(courierApi.availabilityUpdates, 2);
    expect(find.text('Hors ligne'), findsOneWidget);
    expect(find.text('Vous êtes hors ligne'), findsOneWidget);
    expect(find.text('Droit Fiscal 2026 (x2)'), findsNothing);
  });

  testWidgets('Affiche un message clair si le GPS est refusé au passage en ligne', (tester) async {
    final auth = AuthController(
      apiClient: _CourierAuthClient(),
      tokenStorage: InMemorySecureTokenStorage(),
      biometricService: _NoopBiometric(),
    );
    addTearDown(auth.dispose);
    await auth.login(identifier: 'seydou.livreur@nrisa.bf', password: 'secret');

    final courierApi = _FakeCourierApiClient();
    final locationService = _FakeLocationService(
      const DeviceLocationResult(errorMessage: 'Autorisation GPS refusée.'),
    );

    await tester.pumpWidget(
      CupertinoApp(
        home: CourierHomeScreen(
          authController: auth,
          courierClient: courierApi,
          locationService: locationService,
        ),
      ),
    );
    await tester.pumpAndSettle();

    await tester.tap(find.byKey(const Key('nrisa_courier_online_switch')));
    await tester.pumpAndSettle();

    expect(courierApi.availabilityUpdates, 0);
    expect(find.text('Hors ligne'), findsOneWidget);
    expect(find.text('Autorisation GPS refusée.'), findsOneWidget);
  });

  testWidgets('Étape 8.2 : ignorer une offre puis accepter une course affiche la carte Course en cours',
      (tester) async {
    final auth = AuthController(
      apiClient: _CourierAuthClient(),
      tokenStorage: InMemorySecureTokenStorage(),
      biometricService: _NoopBiometric(),
    );
    addTearDown(auth.dispose);
    await auth.login(identifier: 'seydou.livreur@nrisa.bf', password: 'secret');

    final courierApi = _FakeCourierApiClient();
    final locationService = _FakeLocationService(
      const DeviceLocationResult(
        coordinates: MapCoordinates(latitude: 12.3714, longitude: -1.5197),
      ),
    );

    await tester.pumpWidget(
      CupertinoApp(
        home: CourierHomeScreen(
          authController: auth,
          courierClient: courierApi,
          locationService: locationService,
        ),
      ),
    );
    await tester.pumpAndSettle();

    await tester.tap(find.byKey(const Key('nrisa_courier_online_switch')));
    await tester.pumpAndSettle();

    // Ignorer la première offre
    await tester.tap(find.byKey(const Key('nrisa_decline_delivery_del_near_1')));
    await tester.pumpAndSettle();
    expect(find.text('Droit Fiscal 2026 (x2)'), findsNothing);
    expect(find.text('Annales Comptabilité (x1)'), findsOneWidget);

    // Accepter la seconde offre
    await tester.tap(find.byKey(const Key('nrisa_accept_delivery_del_mid_2')));
    await tester.pumpAndSettle();

    expect(find.byKey(const Key('nrisa_active_delivery_card')), findsOneWidget);
    expect(find.text('COURSE EN COURS'), findsOneWidget);
    expect(find.text('Acceptée · En route vers le vendeur'), findsOneWidget);
    expect(find.text('Annales Comptabilité (x1)'), findsOneWidget);

    // Étape 8.3 : publier la position GPS depuis la course active
    await tester.ensureVisible(find.byKey(const Key('nrisa_courier_push_gps_button')));
    await tester.tap(find.byKey(const Key('nrisa_courier_push_gps_button')));
    await tester.pumpAndSettle();

    expect(courierApi.gpsPushes, 1);
    expect(find.text('Position GPS transmise (~4 min restantes).'), findsOneWidget);

    // Étape 8.4 : enchaîner récupéré -> en route -> arrivé -> mauvais code -> bon code 4 chiffres
    await tester.ensureVisible(find.byKey(const Key('nrisa_delivery_step_pickup')));
    await tester.tap(find.byKey(const Key('nrisa_delivery_step_pickup')));
    await tester.pumpAndSettle();
    expect(find.text('Colis récupéré chez le vendeur'), findsOneWidget);

    await tester.ensureVisible(find.byKey(const Key('nrisa_delivery_step_en_route')));
    await tester.tap(find.byKey(const Key('nrisa_delivery_step_en_route')));
    await tester.pumpAndSettle();
    expect(find.text('En route vers le client'), findsOneWidget);

    await tester.ensureVisible(find.byKey(const Key('nrisa_delivery_step_arrived')));
    await tester.tap(find.byKey(const Key('nrisa_delivery_step_arrived')));
    await tester.pumpAndSettle();
    expect(find.text('Arrivé à destination'), findsOneWidget);

    // Mauvais code -> erreur affichée
    await tester.ensureVisible(find.byKey(const Key('nrisa_delivery_step_complete')));
    await tester.enterText(
      find.descendant(
        of: find.byKey(const Key('nrisa_delivery_handoff_input')),
        matching: find.byType(CupertinoTextField),
      ),
      '1111',
    );
    await tester.tap(find.byKey(const Key('nrisa_delivery_step_complete')));
    await tester.pumpAndSettle();
    expect(find.text('Code de remise incorrect (4 tentative(s) restante(s)).'), findsOneWidget);

    // Bon code à 4 chiffres -> livraison terminée, gain crédité et solde mis à jour
    await tester.ensureVisible(find.byKey(const Key('nrisa_delivery_step_complete')));
    await tester.enterText(
      find.descendant(
        of: find.byKey(const Key('nrisa_delivery_handoff_input')),
        matching: find.byType(CupertinoTextField),
      ),
      '4829',
    );
    await tester.tap(find.byKey(const Key('nrisa_delivery_step_complete')));
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('nrisa_active_delivery_card')), findsNothing);
    expect(find.byKey(const Key('nrisa_courier_earnings_card')), findsOneWidget);
    expect(find.text('5520 XOF'), findsOneWidget);
    expect(
      find.text('Livraison terminée ! +1020 XOF crédités (solde : 5520 XOF).'),
      findsOneWidget,
    );
  });

  testWidgets('Étape 8.2 : affiche un avertissement et rafraîchit si la course est déjà prise',
      (tester) async {
    final auth = AuthController(
      apiClient: _CourierAuthClient(),
      tokenStorage: InMemorySecureTokenStorage(),
      biometricService: _NoopBiometric(),
    );
    addTearDown(auth.dispose);
    await auth.login(identifier: 'seydou.livreur@nrisa.bf', password: 'secret');

    final courierApi = _FakeCourierApiClient()..simulateAlreadyTaken = true;
    final locationService = _FakeLocationService(
      const DeviceLocationResult(
        coordinates: MapCoordinates(latitude: 12.3714, longitude: -1.5197),
      ),
    );

    await tester.pumpWidget(
      CupertinoApp(
        home: CourierHomeScreen(
          authController: auth,
          courierClient: courierApi,
          locationService: locationService,
        ),
      ),
    );
    await tester.pumpAndSettle();

    await tester.tap(find.byKey(const Key('nrisa_courier_online_switch')));
    await tester.pumpAndSettle();

    await tester.tap(find.byKey(const Key('nrisa_accept_delivery_del_near_1')));
    await tester.pumpAndSettle();

    expect(find.byKey(const Key('nrisa_active_delivery_card')), findsNothing);
    expect(
      find.text('Cette course vient déjà d’être prise par un autre livreur.'),
      findsOneWidget,
    );
    // La course déjà prise a disparu après rafraîchissement
    expect(find.text('Droit Fiscal 2026 (x2)'), findsNothing);
  });
}
