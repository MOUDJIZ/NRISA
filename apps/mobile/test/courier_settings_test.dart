import 'package:flutter/cupertino.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:nrisa_mobile/features/auth/app_integrity_service.dart';
import 'package:nrisa_mobile/features/auth/auth_api_client.dart';
import 'package:nrisa_mobile/features/auth/auth_controller.dart';
import 'package:nrisa_mobile/features/auth/auth_models.dart';
import 'package:nrisa_mobile/features/auth/biometric_auth_service.dart';
import 'package:nrisa_mobile/features/auth/secure_token_storage.dart';
import 'package:nrisa_mobile/features/courier/courier_settings_api_client.dart';
import 'package:nrisa_mobile/features/courier/courier_settings_models.dart';
import 'package:nrisa_mobile/features/courier/courier_settings_screen.dart';
import 'package:nrisa_mobile/theme/nrisa_theme.dart';

class _MemoryTokenStorage implements SecureTokenStorage {
  AuthSession? _session;
  @override
  Future<void> clearSession() async => _session = null;
  @override
  Future<String> getDeviceLabel() async => 'Courier iPhone';
  @override
  Future<String> getOrCreateDeviceId() async => 'dev-courier-103';
  @override
  Future<bool> isBiometricLockEnabled() async => false;
  @override
  Future<AuthSession?> readSession() async => _session;
  @override
  Future<void> saveSession(AuthSession session) async => _session = session;
  @override
  Future<void> setBiometricLockEnabled(bool enabled) async {}
}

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

class _NoopIntegrity implements AppIntegrityService {
  @override
  Future<DeviceIntegrityReport> evaluate({required String deviceId}) async =>
      DeviceIntegrityReport(
        platform: 'ios',
        provider: IntegrityProviderType.appAttest,
        deviceId: deviceId,
        compromisedDetected: false,
      );
}

class _FakeCourierAuthClient implements AuthApiClient {
  static const _session = AuthSession(
    accessToken: 'jwt-courier-103',
    refreshToken: 'ref-courier-103',
    expiresIn: 900,
    user: AuthUser(
      id: 'usr_courier_103',
      fullName: 'Boukary Livreur',
      phone: '+22670103001',
      email: 'courier@nrisa.bf',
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
  }) async {}
  @override
  Future<List<ConnectedDevice>> listDevices({required String accessToken}) async => const [];
  @override
  Future<void> revokeDevice({required String accessToken, required String family}) async {}
  @override
  Future<int> logoutOtherDevices({required String accessToken}) async => 0;
  @override
  Future<List<SecurityAlert>> listSecurityAlerts({required String accessToken}) async => const [];
}

class _FakeCourierSettingsClient implements CourierSettingsApiClient {
  _FakeCourierSettingsClient(this._current);

  CourierSettingsData _current;
  CourierAvailabilitySettings? lastAvailability;
  CourierZoneSettings? lastZone;
  CourierPayoutSettings? lastPayout;
  int updateCalls = 0;

  @override
  Future<CourierSettingsData> getSettings({required String accessToken}) async => _current;

  @override
  Future<CourierSettingsData> updateSettings({
    required String accessToken,
    CourierAvailabilitySettings? availability,
    CourierZoneSettings? zone,
    CourierPayoutSettings? payout,
  }) async {
    updateCalls += 1;
    lastAvailability = availability;
    lastZone = zone;
    lastPayout = payout;
    _current = CourierSettingsData(
      availability: availability ?? _current.availability,
      zone: zone ?? _current.zone,
      payout: payout ?? _current.payout,
      platformConstraints: _current.platformConstraints,
    );
    return _current;
  }
}

CourierSettingsData _initialCourierSettings() {
  return const CourierSettingsData(
    availability: CourierAvailabilitySettings(
      isOnline: false,
      availableDays: ['mon', 'tue', 'wed', 'thu', 'fri', 'sat'],
      shiftStartTime: '08:00',
      shiftEndTime: '20:00',
      notifyNewOfferPush: true,
      notifyNewOfferSms: false,
    ),
    zone: CourierZoneSettings(
      vehicleType: CourierVehicleOption.moto,
      maxRadiusKm: 10,
      effectiveRadiusKm: 10,
      preferredCity: 'Ouagadougou',
      preferredZones: ['Centre'],
    ),
    payout: CourierPayoutSettings(
      method: CourierPayoutMethod.mobileMoney,
      operatorName: 'Orange Money',
      phone: '+22670103001',
      accountName: 'Boukary Livreur',
      autoWithdrawEnabled: false,
    ),
    platformConstraints: CourierPlatformConstraints(
      adminSearchRadiusKm: 15,
      minWithdrawalAmount: 2000,
      currency: 'XOF',
      courierSharePercent: 80,
    ),
  );
}

Future<AuthController> _createCourierAuth() async {
  final auth = AuthController(
    apiClient: _FakeCourierAuthClient(),
    tokenStorage: _MemoryTokenStorage(),
    biometricService: _NoopBiometric(),
    integrityService: _NoopIntegrity(),
  );
  await auth.login(identifier: '+22670103001', password: 'NrisaCourier103#2026!');
  return auth;
}

void main() {
  testWidgets('Étape 10.3 : met à jour disponibilité, zone et informations de paiement livreur',
      (tester) async {
    final auth = await _createCourierAuth();
    final client = _FakeCourierSettingsClient(_initialCourierSettings());

    await tester.pumpWidget(
      CupertinoApp(
        theme: NrisaTheme.build(),
        home: CourierSettingsScreen(authController: auth, settingsClient: client),
      ),
    );
    await tester.pumpAndSettle();

    // 1. Disponibilité : passer en ligne & ajouter Dimanche
    expect(find.text('DISPONIBILITÉ'), findsOneWidget);
    await tester.tap(find.byKey(const Key('courier_is_online_switch')));
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const Key('courier_day_sun')));
    await tester.pumpAndSettle();

    // 2. Zone : scroller vers Zone, choisir Vélo, rayon 6 km, quartiers
    await tester.drag(find.byType(CustomScrollView), const Offset(0, -450));
    await tester.pumpAndSettle();

    await tester.tap(find.text('Vélo'));
    await tester.pumpAndSettle();
    await tester.enterText(find.byKey(const Key('courier_max_radius_field')), '6');
    await tester.enterText(
      find.byKey(const Key('courier_preferred_zones_field')),
      'Ouaga 2000, Pissy',
    );

    // 3. Paiement : scroller vers Paiement et modifier téléphone
    await tester.drag(find.byType(CustomScrollView), const Offset(0, -550));
    await tester.pumpAndSettle();

    await tester.enterText(find.byKey(const Key('courier_payout_phone_field')), '+22670887766');

    await tester.drag(find.byType(CustomScrollView), const Offset(0, -400));
    await tester.pumpAndSettle();

    await tester.tap(find.byKey(const Key('courier_settings_save_button')));
    await tester.pumpAndSettle();

    expect(client.updateCalls, 1);
    expect(client.lastAvailability?.isOnline, isTrue);
    expect(client.lastAvailability?.availableDays, contains('sun'));
    expect(client.lastZone?.vehicleType, CourierVehicleOption.velo);
    expect(client.lastZone?.maxRadiusKm, 6.0);
    expect(client.lastZone?.preferredZones, ['Ouaga 2000', 'Pissy']);
    expect(client.lastPayout?.phone, '+22670887766');
  });

  testWidgets('Étape 10.3 : valide les horaires HH:MM avant envoi et affiche IBAN pour virement',
      (tester) async {
    final auth = await _createCourierAuth();
    final client = _FakeCourierSettingsClient(_initialCourierSettings());

    await tester.pumpWidget(
      CupertinoApp(
        theme: NrisaTheme.build(),
        home: CourierSettingsScreen(authController: auth, settingsClient: client),
      ),
    );
    await tester.pumpAndSettle();

    // Saisir une heure invalide
    await tester.enterText(find.byKey(const Key('courier_shift_start_field')), '25:99');

    // Scroller vers Paiement et basculer sur Virement bancaire
    await tester.drag(find.byType(CustomScrollView), const Offset(0, -500));
    await tester.pumpAndSettle();
    await tester.drag(find.byType(CustomScrollView), const Offset(0, -500));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Virement bancaire'));
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('courier_payout_iban_field')), findsOneWidget);

    await tester.drag(find.byType(CustomScrollView), const Offset(0, -500));
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const Key('courier_settings_save_button')));
    await tester.pumpAndSettle();

    expect(client.updateCalls, 0);
  });
}
