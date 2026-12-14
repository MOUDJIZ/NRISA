import 'package:flutter/cupertino.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:nrisa_mobile/features/auth/app_integrity_service.dart';
import 'package:nrisa_mobile/features/auth/auth_api_client.dart';
import 'package:nrisa_mobile/features/auth/auth_controller.dart';
import 'package:nrisa_mobile/features/auth/auth_models.dart';
import 'package:nrisa_mobile/features/auth/biometric_auth_service.dart';
import 'package:nrisa_mobile/features/auth/secure_token_storage.dart';
import 'package:nrisa_mobile/features/seller/seller_settings_api_client.dart';
import 'package:nrisa_mobile/features/seller/seller_settings_models.dart';
import 'package:nrisa_mobile/features/seller/seller_settings_screen.dart';
import 'package:nrisa_mobile/theme/nrisa_theme.dart';

class _MemoryTokenStorage implements SecureTokenStorage {
  AuthSession? _session;
  @override
  Future<void> clearSession() async => _session = null;
  @override
  Future<String> getDeviceLabel() async => 'Seller iPhone';
  @override
  Future<String> getOrCreateDeviceId() async => 'dev-seller-102';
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

class _FakeSellerAuthClient implements AuthApiClient {
  static const _session = AuthSession(
    accessToken: 'jwt-seller-102',
    refreshToken: 'ref-seller-102',
    expiresIn: 900,
    user: AuthUser(
      id: 'usr_seller_102',
      fullName: 'Librairie Faso',
      phone: '+22670102001',
      email: 'seller@nrisa.bf',
      roles: ['client', 'seller'],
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

class _FakeSellerSettingsClient implements SellerSettingsApiClient {
  _FakeSellerSettingsClient(this._current);

  SellerSettingsData _current;
  SellerPayoutSettings? lastSavedPayout;
  SellerSalesPreferences? lastSavedSales;
  int updateCalls = 0;

  @override
  Future<SellerSettingsData> getSettings({required String accessToken}) async => _current;

  @override
  Future<SellerSettingsData> updateSettings({
    required String accessToken,
    SellerPayoutSettings? payout,
    SellerSalesPreferences? salesPreferences,
  }) async {
    updateCalls += 1;
    lastSavedPayout = payout;
    lastSavedSales = salesPreferences;
    _current = SellerSettingsData(
      payout: payout ?? _current.payout,
      salesPreferences: salesPreferences ?? _current.salesPreferences,
      lowStockDocumentCount: _current.lowStockDocumentCount,
      platformConstraints: _current.platformConstraints,
    );
    return _current;
  }
}

SellerSettingsData _initialSellerSettings() {
  return const SellerSettingsData(
    payout: SellerPayoutSettings(
      method: SellerPayoutMethod.mobileMoney,
      operatorName: 'Orange Money',
      phone: '+22670102001',
      accountName: 'Librairie Faso',
      autoWithdrawEnabled: false,
    ),
    salesPreferences: SellerSalesPreferences(
      shopDisplayName: 'Librairie Faso',
      pickupAddress: 'Secteur 4',
      pickupCity: 'Ouagadougou',
      acceptPhysicalOrders: true,
      vacationMode: false,
      preparationLeadHours: 2,
      lowStockAlertThreshold: 3,
      notifyNewOrderSms: true,
      notifyLowStockPush: true,
    ),
    lowStockDocumentCount: 2,
    platformConstraints: SellerPlatformConstraints(
      minWithdrawalAmount: 2000,
      currency: 'XOF',
      allowPhysicalSales: true,
    ),
  );
}

Future<AuthController> _createSellerAuth() async {
  final auth = AuthController(
    apiClient: _FakeSellerAuthClient(),
    tokenStorage: _MemoryTokenStorage(),
    biometricService: _NoopBiometric(),
    integrityService: _NoopIntegrity(),
  );
  await auth.login(identifier: '+22670102001', password: 'NrisaSeller102#2026!');
  return auth;
}

void main() {
  testWidgets('Étape 10.2 : charge et enregistre paiement Mobile Money et préférences de vente',
      (tester) async {
    final auth = await _createSellerAuth();
    final client = _FakeSellerSettingsClient(_initialSellerSettings());

    await tester.pumpWidget(
      CupertinoApp(
        theme: NrisaTheme.build(),
        home: SellerSettingsScreen(authController: auth, settingsClient: client),
      ),
    );
    await tester.pumpAndSettle();

    expect(find.text('INFORMATIONS DE PAIEMENT'), findsOneWidget);
    await tester.enterText(find.byKey(const Key('seller_payout_operator_field')), 'Wave');
    await tester.enterText(find.byKey(const Key('seller_payout_phone_field')), '+22670998877');

    // Activer le retrait automatique avec un seuil valide
    final autoSwitch = find.byKey(const Key('seller_auto_withdraw_switch'));
    await tester.ensureVisible(autoSwitch);
    await tester.tap(autoSwitch);
    await tester.pumpAndSettle();

    await tester.enterText(
      find.byKey(const Key('seller_auto_withdraw_threshold_field')),
      '10000',
    );

    // Activer mode vacances et saisir un message
    final vacSwitch = find.byKey(const Key('seller_vacation_mode_switch'));
    await tester.ensureVisible(vacSwitch);
    await tester.pumpAndSettle();
    await tester.tap(vacSwitch);
    await tester.pumpAndSettle();

    final vacMsg = find.byKey(const Key('seller_vacation_message_field'));
    await tester.ensureVisible(vacMsg);
    await tester.pumpAndSettle();
    await tester.enterText(vacMsg, 'De retour lundi');

    // Vérifier l'indicateur stock faible visible
    expect(find.textContaining('2 document(s) physique(s)'), findsOneWidget);

    // Enregistrer
    final saveBtn = find.byKey(const Key('seller_settings_save_button'));
    await tester.ensureVisible(saveBtn);
    await tester.pumpAndSettle();
    await tester.tap(saveBtn);
    await tester.pumpAndSettle();

    expect(client.updateCalls, 1);
    expect(client.lastSavedPayout?.operatorName, 'Wave');
    expect(client.lastSavedPayout?.phone, '+22670998877');
    expect(client.lastSavedPayout?.autoWithdrawEnabled, isTrue);
    expect(client.lastSavedPayout?.autoWithdrawThreshold, 10000);
    expect(client.lastSavedSales?.vacationMode, isTrue);
    expect(client.lastSavedSales?.vacationMessage, 'De retour lundi');
  });

  testWidgets('Étape 10.2 : bascule Virement bancaire (IBAN) et valide le seuil automatique minimal',
      (tester) async {
    final auth = await _createSellerAuth();
    final client = _FakeSellerSettingsClient(_initialSellerSettings());

    await tester.pumpWidget(
      CupertinoApp(
        theme: NrisaTheme.build(),
        home: SellerSettingsScreen(authController: auth, settingsClient: client),
      ),
    );
    await tester.pumpAndSettle();

    await tester.tap(find.text('Virement bancaire'));
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('seller_payout_iban_field')), findsOneWidget);

    // Activer retrait auto avec un seuil trop bas (500 < 2000) -> bloque côté UI avant appel API
    final autoSwitch = find.byKey(const Key('seller_auto_withdraw_switch'));
    await tester.ensureVisible(autoSwitch);
    await tester.tap(autoSwitch);
    await tester.pumpAndSettle();

    await tester.enterText(find.byKey(const Key('seller_auto_withdraw_threshold_field')), '500');

    await tester.drag(find.byType(CustomScrollView), const Offset(0, -800));
    await tester.pumpAndSettle();
    await tester.drag(find.byType(CustomScrollView), const Offset(0, -800));
    await tester.pumpAndSettle();

    final saveBtn = find.byKey(const Key('seller_settings_save_button'));
    await tester.tap(saveBtn);
    await tester.pumpAndSettle();

    expect(client.updateCalls, 0);
    expect(find.textContaining('au moins 2000 XOF'), findsOneWidget);
  });
}
