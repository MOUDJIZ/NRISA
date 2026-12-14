import 'package:flutter/cupertino.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:nrisa_mobile/features/auth/app_integrity_service.dart';
import 'package:nrisa_mobile/features/auth/auth_api_client.dart';
import 'package:nrisa_mobile/features/auth/auth_controller.dart';
import 'package:nrisa_mobile/features/auth/auth_models.dart';
import 'package:nrisa_mobile/features/auth/biometric_auth_service.dart';
import 'package:nrisa_mobile/features/auth/secure_token_storage.dart';
import 'package:nrisa_mobile/features/settings/appearance_controller.dart';
import 'package:nrisa_mobile/features/settings/user_settings_api_client.dart';
import 'package:nrisa_mobile/features/settings/user_settings_models.dart';
import 'package:nrisa_mobile/features/settings/user_settings_screen.dart';
import 'package:nrisa_mobile/theme/nrisa_theme.dart';

class _MemoryTokenStorage implements SecureTokenStorage {
  AuthSession? _session;
  bool _bioEnabled = false;

  @override
  Future<void> clearSession() async {
    _session = null;
    _bioEnabled = false;
  }

  @override
  Future<String> getDeviceLabel() async => 'iPhone 15 Test';

  @override
  Future<String> getOrCreateDeviceId() async => 'dev-101';

  @override
  Future<bool> isBiometricLockEnabled() async => _bioEnabled;

  @override
  Future<AuthSession?> readSession() async => _session;

  @override
  Future<void> saveSession(AuthSession session) async {
    _session = session;
  }

  @override
  Future<void> setBiometricLockEnabled(bool enabled) async {
    _bioEnabled = enabled;
  }
}

class _FakeBiometric implements BiometricAuthService {
  @override
  Future<BiometricAuthResult> authenticate({
    required String reason,
    bool biometricOnly = false,
  }) async =>
      const BiometricAuthResult(authenticated: true);

  @override
  Future<BiometricKind> getPrimaryBiometricKind() async => BiometricKind.face;

  @override
  Future<bool> isSupported() async => true;
}

class _FakeIntegrity implements AppIntegrityService {
  @override
  Future<DeviceIntegrityReport> evaluate({required String deviceId}) async =>
      DeviceIntegrityReport(
        platform: 'ios',
        provider: IntegrityProviderType.appAttest,
        deviceId: deviceId,
        compromisedDetected: false,
      );
}

class _FakeAuthApiClient implements AuthApiClient {
  static const _session = AuthSession(
    accessToken: 'jwt-101',
    refreshToken: 'refresh-101',
    expiresIn: 900,
    user: AuthUser(
      id: 'usr_101',
      fullName: 'Awa Ouédraogo',
      phone: '+22670101001',
      email: 'awa@nrisa.bf',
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

class _FakeUserSettingsApiClient implements UserSettingsApiClient {
  _FakeUserSettingsApiClient({required UserSettingsData initial}) : _data = initial;

  UserSettingsData _data;
  int deleteCalls = 0;
  String? lastDeletedConfirmation;
  String? lastDeletedPassword;

  @override
  Future<UserSettingsData> getSettings({required String accessToken}) async => _data;

  @override
  Future<UserProfileInfo> updateProfile({
    required String accessToken,
    String? fullName,
    String? email,
    bool clearEmail = false,
    String? preferredLocale,
  }) async {
    final p = _data.profile;
    final next = UserProfileInfo(
      id: p.id,
      fullName: fullName ?? p.fullName,
      email: clearEmail ? null : (email ?? p.email),
      phone: p.phone,
      countryCode: p.countryCode,
      preferredLocale: preferredLocale ?? p.preferredLocale,
      roles: p.roles,
      phoneVerified: p.phoneVerified,
    );
    _data = _data.copyWith(profile: next);
    return next;
  }

  @override
  Future<UserPreferences> updatePreferences({
    required String accessToken,
    AppearanceMode? appearanceMode,
    UserNotificationPreferences? notifications,
  }) async {
    final next = _data.preferences.copyWith(
      appearanceMode: appearanceMode ?? _data.preferences.appearanceMode,
      notifications: notifications ?? _data.preferences.notifications,
    );
    _data = _data.copyWith(preferences: next);
    return next;
  }

  @override
  Future<AccountDeletionResult> deleteAccount({
    required String accessToken,
    required String currentPassword,
    required String confirmation,
    String? reason,
  }) async {
    deleteCalls += 1;
    lastDeletedPassword = currentPassword;
    lastDeletedConfirmation = confirmation;
    return const AccountDeletionResult(
      ok: true,
      deletedAt: '2026-12-08T10:00:00Z',
      message: 'Compte supprimé.',
    );
  }
}

UserSettingsData _makeSettings({bool canDelete = true}) {
  return UserSettingsData(
    profile: const UserProfileInfo(
      id: 'usr_101',
      fullName: 'Awa Ouédraogo',
      email: 'awa@nrisa.bf',
      phone: '+22670101001',
      countryCode: 'BF',
      preferredLocale: 'fr',
      roles: ['client'],
      phoneVerified: true,
    ),
    supportedLocales: const ['fr', 'en'],
    preferences: const UserPreferences(
      appearanceMode: AppearanceMode.system,
      notifications: UserNotificationPreferences(
        pushOrders: true,
        pushSubscriptions: true,
        pushPromotions: true,
        smsSecurity: true,
        smsOrders: true,
      ),
    ),
    deletionEligibility: AccountDeletionEligibility(
      canDelete: canDelete,
      walletBalance: canDelete ? 0 : 3500,
      blockers: canDelete
          ? const []
          : const [
              AccountDeletionBlocker(
                code: 'WALLET_BALANCE_NOT_ZERO',
                message: 'Votre portefeuille contient encore 3500 XOF.',
              ),
            ],
    ),
  );
}

Future<AuthController> _createAuthenticatedController() async {
  final storage = _MemoryTokenStorage();
  final controller = AuthController(
    apiClient: _FakeAuthApiClient(),
    tokenStorage: storage,
    biometricService: _FakeBiometric(),
    integrityService: _FakeIntegrity(),
  );
  await controller.refreshBiometricCapabilities();
  await controller.login(identifier: '+22670101001', password: 'NrisaUser101#2026!');
  return controller;
}

void main() {
  testWidgets('Étape 10.1 : profil, langue, apparence, notifications et sécurité fonctionnent',
      (tester) async {
    final authController = await _createAuthenticatedController();
    final appearanceController = AppearanceController();
    final settingsClient = _FakeUserSettingsApiClient(initial: _makeSettings());

    await tester.pumpWidget(
      ListenableBuilder(
        listenable: appearanceController,
        builder: (context, _) => CupertinoApp(
          theme: NrisaTheme.build(brightness: appearanceController.brightness),
          home: UserSettingsScreen(
            authController: authController,
            appearanceController: appearanceController,
            settingsClient: settingsClient,
          ),
        ),
      ),
    );
    await tester.pumpAndSettle();

    // 1. Mise à jour du profil
    expect(find.text('PROFIL'), findsOneWidget);
    await tester.enterText(find.byKey(const Key('settings_full_name_field')), 'Awa Sawadogo');
    await tester.tap(find.byKey(const Key('settings_save_profile_button')));
    await tester.pumpAndSettle();

    expect(authController.currentUser?.fullName, 'Awa Sawadogo');
    expect(find.text('Profil mis à jour.'), findsOneWidget);

    // 2. Changement de langue
    await tester.ensureVisible(find.byKey(const Key('settings_locale_en')));
    await tester.tap(find.byKey(const Key('settings_locale_en')));
    await tester.pumpAndSettle();
    expect(authController.currentUser?.preferredLocale, 'en');

    // 3. Changement d'apparence (Sombre -> Brightness.dark)
    await tester.ensureVisible(find.text('Sombre'));
    await tester.tap(find.text('Sombre'));
    await tester.pumpAndSettle();
    expect(appearanceController.mode, AppearanceMode.dark);
    expect(appearanceController.brightness, Brightness.dark);

    // 4. Désactivation d'une notification
    final promoSwitch = find.byKey(const Key('settings_notif_push_promotions'));
    await tester.ensureVisible(promoSwitch);
    await tester.tap(promoSwitch);
    await tester.pumpAndSettle();
    final updatedWidget = tester.widget<CupertinoSwitch>(promoSwitch);
    expect(updatedWidget.value, isFalse);

    // 5. Section Sécurité visible
    await tester.ensureVisible(find.byKey(const Key('settings_change_password_row')));
    expect(find.byKey(const Key('settings_change_password_row')), findsOneWidget);
    expect(find.byKey(const Key('settings_connected_devices_row')), findsOneWidget);
  });

  testWidgets('Étape 10.1 : affiche les blocages de suppression si compte non éligible',
      (tester) async {
    final authController = await _createAuthenticatedController();
    final appearanceController = AppearanceController();
    final settingsClient = _FakeUserSettingsApiClient(initial: _makeSettings(canDelete: false));

    await tester.pumpWidget(
      CupertinoApp(
        theme: NrisaTheme.build(),
        home: UserSettingsScreen(
          authController: authController,
          appearanceController: appearanceController,
          settingsClient: settingsClient,
        ),
      ),
    );
    await tester.pumpAndSettle();

    final deleteBtn = find.byKey(const Key('settings_delete_account_button'));
    await tester.scrollUntilVisible(deleteBtn, 300, scrollable: find.byType(Scrollable).first);
    await tester.pumpAndSettle();

    expect(find.textContaining('3500 XOF'), findsOneWidget);
    await tester.tap(deleteBtn);
    await tester.pumpAndSettle();

    // Le dialogue ne doit pas s'ouvrir car le bouton est désactivé
    expect(find.byKey(const Key('delete_account_password_field')), findsNothing);
    expect(settingsClient.deleteCalls, 0);
  });

  testWidgets('Étape 10.1 : suppression confirmée appelle l’API, réinitialise le thème et déconnecte',
      (tester) async {
    final authController = await _createAuthenticatedController();
    final appearanceController = AppearanceController(initialMode: AppearanceMode.dark);
    final settingsClient = _FakeUserSettingsApiClient(
      initial: _makeSettings(canDelete: true).copyWith(
        preferences: const UserPreferences(appearanceMode: AppearanceMode.dark),
      ),
    );

    await tester.pumpWidget(
      CupertinoApp(
        theme: NrisaTheme.build(),
        home: UserSettingsScreen(
          authController: authController,
          appearanceController: appearanceController,
          settingsClient: settingsClient,
        ),
      ),
    );
    await tester.pumpAndSettle();

    final deleteBtn = find.byKey(const Key('settings_delete_account_button'));
    await tester.scrollUntilVisible(deleteBtn, 300, scrollable: find.byType(Scrollable).first);
    await tester.pumpAndSettle();

    await tester.tap(deleteBtn);
    await tester.pumpAndSettle();

    await tester.enterText(
      find.byKey(const Key('delete_account_password_field')),
      'NrisaUser101#2026!',
    );
    await tester.enterText(
      find.byKey(const Key('delete_account_confirm_field')),
      'SUPPRIMER',
    );
    await tester.tap(find.text('Confirmer la suppression'));
    await tester.pumpAndSettle();

    expect(settingsClient.deleteCalls, 1);
    expect(settingsClient.lastDeletedPassword, 'NrisaUser101#2026!');
    expect(settingsClient.lastDeletedConfirmation, 'SUPPRIMER');
    expect(appearanceController.mode, AppearanceMode.system);
    expect(authController.mode, AuthMode.unauthenticated);
  });
}
