import 'package:flutter/cupertino.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:nrisa_mobile/features/auth/app_integrity_service.dart';
import 'package:nrisa_mobile/features/auth/auth_api_client.dart';
import 'package:nrisa_mobile/features/auth/auth_controller.dart';
import 'package:nrisa_mobile/features/auth/auth_models.dart';
import 'package:nrisa_mobile/features/auth/biometric_auth_service.dart';
import 'package:nrisa_mobile/features/auth/secure_token_storage.dart';
import 'package:nrisa_mobile/features/orders/delivery_address_api_client.dart';
import 'package:nrisa_mobile/features/orders/delivery_address_models.dart';
import 'package:nrisa_mobile/features/orders/delivery_address_screen.dart';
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

class _AddrAuthClient implements AuthApiClient {
  static const _session = AuthSession(
    accessToken: 'jwt-addr-71',
    refreshToken: 'refresh-addr-71',
    expiresIn: 900,
    user: AuthUser(
      id: 'usr_addr_71',
      fullName: 'Awa Diallo',
      phone: '+22670007171',
      email: 'awa.addr71@nrisa.bf',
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

class _FakeLocationService implements DeviceLocationService {
  _FakeLocationService(this.result);

  final DeviceLocationResult result;
  int locateCalls = 0;

  @override
  Future<DeviceLocationResult> getCurrentPosition() async {
    locateCalls += 1;
    return result;
  }
}

class _InMemoryDeliveryAddressClient implements DeliveryAddressApiClient {
  final List<DeliveryAddress> _items = <DeliveryAddress>[];
  int resolveCalls = 0;

  static const _mapConfig = DeliveryMapConfig(
    defaultCountryCode: 'BF',
    defaultCity: 'Ouagadougou',
    defaultCenter: MapCoordinates(latitude: 12.3714, longitude: -1.5197),
    presetZones: [
      MapPresetZone(
        id: 'bf_ouaga_centre',
        name: 'Centre-ville',
        city: 'Ouagadougou',
        countryCode: 'BF',
        latitude: 12.3714,
        longitude: -1.5197,
      ),
      MapPresetZone(
        id: 'bf_ouaga_2000',
        name: 'Ouaga 2000',
        city: 'Ouagadougou',
        countryCode: 'BF',
        latitude: 12.3137,
        longitude: -1.5034,
      ),
    ],
    searchRadiusKm: 8,
    pricingMode: 'distance',
    flatFeeXof: 1000,
    baseFeeXof: 500,
    perKmXof: 150,
  );

  @override
  Future<DeliveryAddressesCatalog> listAddresses({required String accessToken}) async {
    return DeliveryAddressesCatalog(
      addresses: List<DeliveryAddress>.from(_items),
      mapConfig: _mapConfig,
    );
  }

  @override
  Future<DeliveryAddress> createAddress({
    required String accessToken,
    required DeliveryAddressDraft draft,
  }) async {
    final created = DeliveryAddress(
      id: 'addr_${_items.length + 1}',
      label: draft.label,
      recipientName: draft.recipientName,
      recipientPhone: draft.recipientPhone,
      addressLine: draft.addressLine,
      landmark: draft.landmark,
      city: draft.city,
      countryCode: draft.countryCode,
      latitude: draft.latitude,
      longitude: draft.longitude,
      instructions: draft.instructions,
      isDefault: draft.isDefault || _items.isEmpty,
    );
    _items.insert(0, created);
    return created;
  }

  @override
  Future<DeliveryAddress> updateAddress({
    required String accessToken,
    required String addressId,
    required DeliveryAddressDraft draft,
  }) async {
    final idx = _items.indexWhere((a) => a.id == addressId);
    final updated = DeliveryAddress(
      id: addressId,
      label: draft.label,
      recipientName: draft.recipientName,
      recipientPhone: draft.recipientPhone,
      addressLine: draft.addressLine,
      landmark: draft.landmark,
      city: draft.city,
      countryCode: draft.countryCode,
      latitude: draft.latitude,
      longitude: draft.longitude,
      instructions: draft.instructions,
      isDefault: draft.isDefault,
    );
    if (idx >= 0) _items[idx] = updated;
    return updated;
  }

  @override
  Future<DeliveryAddress> setDefaultAddress({
    required String accessToken,
    required String addressId,
  }) async {
    for (var i = 0; i < _items.length; i += 1) {
      final item = _items[i];
      _items[i] = DeliveryAddress(
        id: item.id,
        label: item.label,
        recipientName: item.recipientName,
        recipientPhone: item.recipientPhone,
        addressLine: item.addressLine,
        landmark: item.landmark,
        city: item.city,
        countryCode: item.countryCode,
        latitude: item.latitude,
        longitude: item.longitude,
        instructions: item.instructions,
        isDefault: item.id == addressId,
      );
    }
    return _items.firstWhere((a) => a.id == addressId);
  }

  @override
  Future<void> deleteAddress({required String accessToken, required String addressId}) async {
    _items.removeWhere((a) => a.id == addressId);
  }

  @override
  Future<ResolvedMapPin> resolveMapPin({
    required String accessToken,
    required double latitude,
    required double longitude,
    String? countryCode,
  }) async {
    resolveCalls += 1;
    final isOuaga2000 = (latitude - 12.3137).abs() < 0.02;
    return ResolvedMapPin(
      coordinates: MapCoordinates(latitude: latitude, longitude: longitude),
      countryCode: 'BF',
      suggestedCity: 'Ouagadougou',
      suggestedAddressLine:
          isOuaga2000 ? 'Ouaga 2000, Ouagadougou' : 'Centre-ville, Ouagadougou',
      suggestedLandmark: isOuaga2000 ? 'Près de Ouaga 2000' : 'Avenue Kwame Nkrumah',
      nearestZoneName: isOuaga2000 ? 'Ouaga 2000' : 'Centre-ville',
      estimatedFeeAmount: isOuaga2000 ? 1550 : 650,
      distanceKm: isOuaga2000 ? 6.7 : 0.4,
      withinSearchRadius: true,
    );
  }
}

void main() {
  testWidgets(
    'Étape 7.1 : choisit une position sur la carte, utilise le GPS, enregistre et confirme l’adresse de livraison',
    (tester) async {
      final addressClient = _InMemoryDeliveryAddressClient();
      final locationService = _FakeLocationService(
        const DeviceLocationResult(
          coordinates: MapCoordinates(latitude: 12.31400, longitude: -1.50300),
        ),
      );
      final authController = AuthController(
        apiClient: _AddrAuthClient(),
        tokenStorage: InMemorySecureTokenStorage(),
        biometricService: _NoopBiometric(),
      );
      addTearDown(authController.dispose);
      await authController.login(identifier: 'awa.addr71@nrisa.bf', password: 'pw');

      DeliveryAddress? confirmed;

      await tester.pumpWidget(
        CupertinoApp(
          home: Builder(
            builder: (context) => CupertinoPageScaffold(
              child: Center(
                child: CupertinoButton(
                  child: const Text('Ouvrir adresse'),
                  onPressed: () async {
                    confirmed = await Navigator.of(context).push<DeliveryAddress>(
                      CupertinoPageRoute<DeliveryAddress>(
                        builder: (_) => DeliveryAddressScreen(
                          authController: authController,
                          addressClient: addressClient,
                          locationService: locationService,
                          documentTitle: 'Code du Travail (Physique)',
                        ),
                      ),
                    );
                  },
                ),
              ),
            ),
          ),
        ),
      );

      await tester.tap(find.text('Ouvrir adresse'));
      await tester.pumpAndSettle();

      // État vide initial -> bouton "Choisir sur la carte"
      expect(find.text('Aucune adresse enregistrée'), findsOneWidget);
      await tester.tap(find.text('Choisir sur la carte'));
      await tester.pumpAndSettle();

      // Carte interactive visible + bouton GPS "Ma position"
      expect(find.byKey(const Key('nrisa_interactive_map_canvas')), findsOneWidget);
      await tester.tap(find.byKey(const Key('nrisa_map_locate_btn')));
      await tester.pumpAndSettle();

      expect(locationService.locateCalls, 1);
      expect(find.text('12.31400, -1.50300'), findsOneWidget);
      expect(find.textContaining('Frais de livraison estimés : 1550 XOF'), findsOneWidget);

      // Remplir depuis la carte puis enregistrer
      await tester.tap(find.text('Remplir l’adresse depuis la carte'));
      await tester.pumpAndSettle();

      final saveButton = find.text('Enregistrer l’adresse');
      await tester.scrollUntilVisible(
        saveButton,
        250,
        scrollable: find.byType(Scrollable).first,
      );
      await tester.tap(saveButton);
      await tester.pumpAndSettle();

      // L'adresse est listée comme adresse par défaut et prête à être confirmée
      expect(find.text('Maison'), findsOneWidget);
      expect(find.text('Par défaut'), findsOneWidget);
      expect(find.text('Ouaga 2000, Ouagadougou, Ouagadougou'), findsOneWidget);

      await tester.tap(find.text('Confirmer cette adresse'));
      await tester.pumpAndSettle();

      expect(confirmed, isNotNull);
      expect(confirmed!.label, 'Maison');
      expect(confirmed!.latitude, closeTo(12.314, 0.001));
      expect(confirmed!.longitude, closeTo(-1.503, 0.001));
    },
  );
}
