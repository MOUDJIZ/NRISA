import 'dart:async';
import 'dart:typed_data';

import 'package:flutter/cupertino.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:nrisa_mobile/components/nrisa_button.dart';
import 'package:nrisa_mobile/features/auth/app_integrity_service.dart';
import 'package:nrisa_mobile/features/auth/auth_api_client.dart';
import 'package:nrisa_mobile/features/auth/auth_controller.dart';
import 'package:nrisa_mobile/features/auth/auth_models.dart';
import 'package:nrisa_mobile/features/auth/biometric_auth_service.dart';
import 'package:nrisa_mobile/features/auth/secure_token_storage.dart';
import 'package:nrisa_mobile/features/roles/role_request_api_client.dart';
import 'package:nrisa_mobile/features/roles/role_request_models.dart';
import 'package:nrisa_mobile/main.dart';

class FakeAppIntegrityService implements AppIntegrityService {
  FakeAppIntegrityService({
    this.compromised = false,
    this.reasons = const <String>[],
  });

  final bool compromised;
  final List<String> reasons;

  @override
  Future<DeviceIntegrityReport> evaluate({required String deviceId}) async {
    return DeviceIntegrityReport(
      platform: 'android',
      provider: IntegrityProviderType.playIntegrity,
      deviceId: deviceId,
      compromisedDetected: compromised,
      compromiseReasons: reasons,
    );
  }
}

class FakeBiometricAuthService implements BiometricAuthService {
  FakeBiometricAuthService({
    this.supported = true,
    this.kind = BiometricKind.face,
    this.onAuthenticate,
  });

  final bool supported;
  final BiometricKind kind;
  Future<BiometricAuthResult> Function({required String reason, bool biometricOnly})?
      onAuthenticate;

  @override
  Future<bool> isSupported() async => supported;

  @override
  Future<BiometricKind> getPrimaryBiometricKind() async => kind;

  @override
  Future<BiometricAuthResult> authenticate({
    required String reason,
    bool biometricOnly = false,
  }) {
    if (onAuthenticate != null) {
      return onAuthenticate!(reason: reason, biometricOnly: biometricOnly);
    }
    return Future.value(const BiometricAuthResult(authenticated: true));
  }
}

class FakeAuthApiClient implements AuthApiClient {
  FakeAuthApiClient({
    this.onLogin,
    this.onRegister,
    this.onVerifyPhone,
    this.onRefresh,
    this.onLogout,
    this.onReportDeviceIntegrity,
    this.onForgotPassword,
    this.onResetPassword,
    this.onChangePassword,
    this.onListDevices,
    this.onRevokeDevice,
    this.onLogoutOtherDevices,
    this.onListSecurityAlerts,
  });

  Future<AuthSession> Function({
    required String identifier,
    required String password,
    String? deviceLabel,
    String? deviceId,
  })? onLogin;

  Future<RegisterChallenge> Function({
    required String fullName,
    required String phone,
    String? email,
    required String password,
    required bool acceptTerms,
    String? turnstileToken,
    String? deviceId,
  })? onRegister;

  Future<AuthSession> Function({
    required String phone,
    required String code,
    String? deviceLabel,
    String? deviceId,
  })? onVerifyPhone;

  Future<AuthSession> Function({
    required String refreshToken,
    String? deviceLabel,
    String? deviceId,
  })? onRefresh;

  Future<void> Function({String? refreshToken})? onLogout;

  Future<void> Function(DeviceIntegrityReport report)? onReportDeviceIntegrity;

  Future<ForgotPasswordChallenge> Function({
    required String identifier,
    String? turnstileToken,
    String? deviceId,
  })? onForgotPassword;

  Future<void> Function({
    required String identifier,
    required String code,
    required String newPassword,
    String? deviceId,
  })? onResetPassword;

  Future<void> Function({
    required String accessToken,
    required String currentPassword,
    required String newPassword,
    String? deviceId,
  })? onChangePassword;

  Future<List<ConnectedDevice>> Function({required String accessToken})? onListDevices;

  Future<void> Function({required String accessToken, required String family})? onRevokeDevice;

  Future<int> Function({required String accessToken})? onLogoutOtherDevices;

  Future<List<SecurityAlert>> Function({required String accessToken})? onListSecurityAlerts;

  static const _defaultSession = AuthSession(
    accessToken: 'jwt-test-token',
    refreshToken: 'refresh-test-token',
    expiresIn: 900,
    user: AuthUser(
      id: 'usr_1',
      fullName: 'Aminata Ouedraogo',
      phone: '+22670000001',
      email: 'client@nrisa.bf',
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
  }) {
    if (onLogin != null) {
      return onLogin!(
        identifier: identifier,
        password: password,
        deviceLabel: deviceLabel,
        deviceId: deviceId,
      );
    }
    return Future.value(_defaultSession);
  }

  @override
  Future<RegisterChallenge> register({
    required String fullName,
    required String phone,
    String? email,
    required String password,
    required bool acceptTerms,
    String? turnstileToken,
    String? deviceId,
  }) {
    if (onRegister != null) {
      return onRegister!(
        fullName: fullName,
        phone: phone,
        email: email,
        password: password,
        acceptTerms: acceptTerms,
        turnstileToken: turnstileToken,
        deviceId: deviceId,
      );
    }
    return Future.value(
      const RegisterChallenge(
        phone: '+22670000001',
        otpExpiresInSeconds: 300,
        resendCooldownSeconds: 0,
        termsVersion: '2026.1',
      ),
    );
  }

  @override
  Future<AuthSession> verifyPhone({
    required String phone,
    required String code,
    String? deviceLabel,
    String? deviceId,
  }) {
    if (onVerifyPhone != null) {
      return onVerifyPhone!(
        phone: phone,
        code: code,
        deviceLabel: deviceLabel,
        deviceId: deviceId,
      );
    }
    return Future.value(_defaultSession);
  }

  @override
  Future<RegisterChallenge> resendOtp({
    required String phone,
    String purpose = 'register',
    String? deviceId,
  }) {
    return Future.value(
      RegisterChallenge(
        phone: phone,
        otpExpiresInSeconds: 300,
        resendCooldownSeconds: 60,
        termsVersion: '2026.1',
      ),
    );
  }

  @override
  Future<void> reportDeviceIntegrity(DeviceIntegrityReport report) {
    if (onReportDeviceIntegrity != null) {
      return onReportDeviceIntegrity!(report);
    }
    return Future.value();
  }

  @override
  Future<AuthSession> refresh({
    required String refreshToken,
    String? deviceLabel,
    String? deviceId,
  }) {
    if (onRefresh != null) {
      return onRefresh!(
        refreshToken: refreshToken,
        deviceLabel: deviceLabel,
        deviceId: deviceId,
      );
    }
    return Future.value(
      AuthSession(
        accessToken: 'jwt-rotated-token',
        refreshToken: 'refresh-rotated-token',
        expiresIn: _defaultSession.expiresIn,
        user: _defaultSession.user,
      ),
    );
  }

  @override
  Future<void> logout({String? refreshToken}) {
    if (onLogout != null) {
      return onLogout!(refreshToken: refreshToken);
    }
    return Future.value();
  }

  @override
  Future<ForgotPasswordChallenge> forgotPassword({
    required String identifier,
    String? turnstileToken,
    String? deviceId,
  }) {
    if (onForgotPassword != null) {
      return onForgotPassword!(
        identifier: identifier,
        turnstileToken: turnstileToken,
        deviceId: deviceId,
      );
    }
    return Future.value(
      const ForgotPasswordChallenge(
        message: 'Code envoyé par SMS.',
        otpExpiresInSeconds: 300,
        resendCooldownSeconds: 0,
      ),
    );
  }

  @override
  Future<void> resetPassword({
    required String identifier,
    required String code,
    required String newPassword,
    String? deviceId,
  }) {
    if (onResetPassword != null) {
      return onResetPassword!(
        identifier: identifier,
        code: code,
        newPassword: newPassword,
        deviceId: deviceId,
      );
    }
    return Future.value();
  }

  @override
  Future<void> changePassword({
    required String accessToken,
    required String currentPassword,
    required String newPassword,
    String? deviceId,
  }) {
    if (onChangePassword != null) {
      return onChangePassword!(
        accessToken: accessToken,
        currentPassword: currentPassword,
        newPassword: newPassword,
        deviceId: deviceId,
      );
    }
    return Future.value();
  }

  @override
  Future<List<ConnectedDevice>> listDevices({required String accessToken}) {
    if (onListDevices != null) {
      return onListDevices!(accessToken: accessToken);
    }
    return Future.value(const <ConnectedDevice>[]);
  }

  @override
  Future<void> revokeDevice({required String accessToken, required String family}) {
    if (onRevokeDevice != null) {
      return onRevokeDevice!(accessToken: accessToken, family: family);
    }
    return Future.value();
  }

  @override
  Future<int> logoutOtherDevices({required String accessToken}) {
    if (onLogoutOtherDevices != null) {
      return onLogoutOtherDevices!(accessToken: accessToken);
    }
    return Future.value(0);
  }

  @override
  Future<List<SecurityAlert>> listSecurityAlerts({required String accessToken}) {
    if (onListSecurityAlerts != null) {
      return onListSecurityAlerts!(accessToken: accessToken);
    }
    return Future.value(const <SecurityAlert>[]);
  }
}

class FakeAttachmentPicker implements AttachmentPicker {
  @override
  Future<PickedAttachmentFile?> pickDocument({required String docType}) async {
    return PickedAttachmentFile(
      fileName: '$docType.jpg',
      mimeType: 'image/jpeg',
      bytes: Uint8List.fromList([0xff, 0xd8, 0xff, 0xe0]),
    );
  }
}

class FakeRoleRequestApiClient implements RoleRequestApiClient {
  final List<RoleRequestItem> _requests = [];
  final List<String> uploadedDocTypes = [];
  RoleRequestType? lastSubmittedRole;

  @override
  Future<RoleRequirementsSnapshot> fetchRequirements({required String accessToken}) async {
    return RoleRequirementsSnapshot(
      rules: const OnboardingRules(
        sellerApproval: 'manual',
        courierApproval: 'manual',
        requiredCourierDocs: ['id_card', 'driver_license'],
        maxAttachmentSizeBytes: 5 * 1024 * 1024,
      ),
      activeRoles: const ['client'],
      requests: List<RoleRequestItem>.from(_requests),
    );
  }

  @override
  Future<RoleRequestAttachment> uploadAttachment({
    required String accessToken,
    required String docType,
    required PickedAttachmentFile file,
  }) async {
    uploadedDocTypes.add(docType);
    return RoleRequestAttachment(
      id: 'att_$docType',
      docType: docType,
      fileName: file.fileName,
      mimeType: file.mimeType,
      sizeBytes: file.bytes.length,
    );
  }

  @override
  Future<RoleRequestItem> submitRoleRequest({
    required String accessToken,
    required RoleRequestType role,
    required Map<String, dynamic> payload,
    required List<RoleRequestAttachment> attachments,
  }) async {
    lastSubmittedRole = role;
    final item = RoleRequestItem(
      id: 'req_${role.wireValue}',
      requestedRole: role,
      status: RoleRequestStatus.pending,
      payload: payload,
      attachments: attachments,
      createdAt: '2026-12-02T20:00:00Z',
    );
    _requests.add(item);
    return item;
  }
}

void main() {
  testWidgets('Écran de connexion est le premier écran et affiche champs + 4 actions', (
    tester,
  ) async {
    final controller = AuthController(
      apiClient: FakeAuthApiClient(),
      tokenStorage: InMemorySecureTokenStorage(),
    );
    addTearDown(controller.dispose);

    await tester.pumpWidget(NrisaApp(authController: controller));

    expect(find.text('Connexion'), findsOneWidget);
    expect(find.text('Téléphone ou e-mail'), findsOneWidget);
    expect(find.text('Mot de passe'), findsOneWidget);
    expect(find.text('Afficher'), findsOneWidget);
    expect(find.text('Se connecter'), findsOneWidget);
    expect(find.text('Mot de passe oublié ?'), findsOneWidget);
    expect(find.text('Créer un compte'), findsOneWidget);
    expect(find.text('Continuer en visiteur'), findsOneWidget);

    final buttonSize = tester.getSize(find.byType(NrisaButton).first);
    expect(buttonSize.height, greaterThanOrEqualTo(44.0));
  });

  testWidgets('Affiche/masque le mot de passe et valide les champs vides', (tester) async {
    final controller = AuthController(
      apiClient: FakeAuthApiClient(),
      tokenStorage: InMemorySecureTokenStorage(),
    );
    addTearDown(controller.dispose);

    await tester.pumpWidget(NrisaApp(authController: controller));

    await tester.tap(find.text('Afficher'));
    await tester.pump();
    expect(find.text('Masquer'), findsOneWidget);

    await tester.tap(find.text('Se connecter'));
    await tester.pump();
    expect(
      find.text('Veuillez saisir votre numéro de téléphone ou votre e-mail.'),
      findsOneWidget,
    );
  });

  testWidgets('Affiche l’état de chargement puis erreur uniforme en cas d’échec API', (
    tester,
  ) async {
    final completer = Completer<AuthSession>();
    final controller = AuthController(
      apiClient: FakeAuthApiClient(
        onLogin: ({required identifier, required password, deviceLabel, deviceId}) =>
            completer.future,
      ),
      tokenStorage: InMemorySecureTokenStorage(),
    );
    addTearDown(controller.dispose);

    await tester.pumpWidget(NrisaApp(authController: controller));

    final fields = find.byType(CupertinoTextField);
    await tester.enterText(fields.at(0), 'client@nrisa.bf');
    await tester.enterText(fields.at(1), 'MauvaisMotDePasse');

    await tester.tap(find.text('Se connecter'));
    await tester.pump();

    expect(find.byType(CupertinoActivityIndicator), findsOneWidget);

    completer.completeError(
      const AuthApiException(
        code: 'INVALID_CREDENTIALS',
        message: 'Identifiant ou mot de passe incorrect.',
      ),
    );
    await tester.pumpAndSettle();

    expect(find.text('Identifiant ou mot de passe incorrect.'), findsOneWidget);
  });

  testWidgets('Connexion réussie navigue vers l’application et permet la déconnexion', (
    tester,
  ) async {
    final storage = InMemorySecureTokenStorage();
    String? loggedOutRefreshToken;
    final controller = AuthController(
      apiClient: FakeAuthApiClient(
        onLogout: ({refreshToken}) async {
          loggedOutRefreshToken = refreshToken;
        },
      ),
      tokenStorage: storage,
      biometricService: FakeBiometricAuthService(),
    );
    addTearDown(controller.dispose);

    await tester.pumpWidget(NrisaApp(authController: controller));

    final fields = find.byType(CupertinoTextField);
    await tester.enterText(fields.at(0), '+22670000001');
    await tester.enterText(fields.at(1), 'NrisaClient#2026');

    await tester.tap(find.text('Se connecter'));
    await tester.pumpAndSettle();

    expect(find.text('Catalogue'), findsWidgets);
    expect(find.text('Bienvenue Aminata Ouedraogo.'), findsOneWidget);
    expect((await storage.readSession())?.refreshToken, 'refresh-test-token');

    await tester.tap(find.text('Profil'));
    await tester.pumpAndSettle();
    await tester.drag(find.byType(CustomScrollView).last, const Offset(0, -250));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Se déconnecter'));
    await tester.pumpAndSettle();

    expect(find.text('Connexion'), findsOneWidget);
    expect(loggedOutRefreshToken, 'refresh-test-token');
    expect(await storage.readSession(), isNull);
  });

  testWidgets('Continuer en visiteur ouvre le mode visiteur (BF / XOF)', (tester) async {
    final controller = AuthController(
      apiClient: FakeAuthApiClient(),
      tokenStorage: InMemorySecureTokenStorage(),
    );
    addTearDown(controller.dispose);

    await tester.pumpWidget(NrisaApp(authController: controller));

    await tester.tap(find.text('Continuer en visiteur'));
    await tester.pumpAndSettle();

    expect(find.text('Catalogue'), findsWidgets);
    expect(find.textContaining('Mode visiteur (BF / XOF)'), findsOneWidget);
  });

  testWidgets('Parcours complet Inscription -> Vérification SMS à 6 chiffres -> Accueil', (
    tester,
  ) async {
    final controller = AuthController(
      apiClient: FakeAuthApiClient(),
      tokenStorage: InMemorySecureTokenStorage(),
      biometricService: FakeBiometricAuthService(),
    );
    addTearDown(controller.dispose);

    await tester.pumpWidget(NrisaApp(authController: controller));

    await tester.tap(find.text('Créer un compte'));
    await tester.pumpAndSettle();

    expect(find.text('Inscription'), findsOneWidget);

    final regFields = find.byType(CupertinoTextField);
    await tester.enterText(regFields.at(0), 'Aminata Ouédraogo');
    await tester.enterText(regFields.at(1), '+22670000001');
    await tester.enterText(regFields.at(2), 'client@nrisa.bf');
    await tester.enterText(regFields.at(3), 'Court123');

    await tester.ensureVisible(find.text('Créer mon compte'));
    await tester.tap(find.text('Créer mon compte'));
    await tester.pump();

    expect(
      find.text('Le mot de passe doit contenir au moins 12 caractères.'),
      findsOneWidget,
    );

    // Mot de passe conforme (>= 12 caractères), mais conditions non acceptées
    await tester.enterText(regFields.at(3), 'MonSuperMotDePasse#2026');
    await tester.ensureVisible(find.text('Créer mon compte'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Créer mon compte'));
    await tester.pumpAndSettle();
    expect(
      find.text("Vous devez accepter les conditions d'utilisation."),
      findsOneWidget,
    );

    // Accepter les conditions d'utilisation et soumettre
    await tester.ensureVisible(find.byType(CupertinoSwitch));
    await tester.pumpAndSettle();
    await tester.tap(find.byType(CupertinoSwitch));
    await tester.pumpAndSettle();

    await tester.ensureVisible(find.text('Créer mon compte'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Créer mon compte'));
    await tester.pumpAndSettle();

    // Écran de vérification du code SMS
    expect(find.text('Vérification'), findsOneWidget);
    expect(find.textContaining('+22670000001'), findsOneWidget);

    await tester.enterText(find.byType(CupertinoTextField), '123456');
    await tester.tap(find.text('Vérifier le code'));
    await tester.pumpAndSettle();

    expect(find.text('Catalogue'), findsWidgets);
    expect(find.text('Bienvenue Aminata Ouedraogo.'), findsOneWidget);
  });

  test('restoreSession renouvelle le jeton en rotation et met à jour le stockage sécurisé', () async {
    final storage = InMemorySecureTokenStorage();
    await storage.saveSession(FakeAuthApiClient._defaultSession);

    String? receivedToken;
    final controller = AuthController(
      apiClient: FakeAuthApiClient(
        onRefresh: ({required refreshToken, deviceLabel, deviceId}) async {
          receivedToken = refreshToken;
          return AuthSession(
            accessToken: 'jwt-rotated-2',
            refreshToken: 'refresh-rotated-2',
            expiresIn: 900,
            user: FakeAuthApiClient._defaultSession.user,
          );
        },
      ),
      tokenStorage: storage,
    );
    addTearDown(controller.dispose);

    await controller.restoreSession();

    expect(receivedToken, 'refresh-test-token');
    expect(controller.mode, AuthMode.authenticated);
    expect(controller.session?.accessToken, 'jwt-rotated-2');
    expect(controller.session?.refreshToken, 'refresh-rotated-2');
    expect((await storage.readSession())?.refreshToken, 'refresh-rotated-2');
  });

  test('restoreSession efface le stockage sécurisé si la session est révoquée (SESSION_REVOKED)', () async {
    final storage = InMemorySecureTokenStorage();
    await storage.saveSession(FakeAuthApiClient._defaultSession);

    final controller = AuthController(
      apiClient: FakeAuthApiClient(
        onRefresh: ({required refreshToken, deviceLabel, deviceId}) async {
          throw const AuthApiException(
            code: 'SESSION_REVOKED',
            message: 'Session interrompue pour raison de sécurité. Veuillez vous reconnecter.',
            statusCode: 401,
          );
        },
      ),
      tokenStorage: storage,
    );
    addTearDown(controller.dispose);

    await controller.restoreSession();

    expect(controller.mode, AuthMode.unauthenticated);
    expect(controller.session, isNull);
    expect(await storage.readSession(), isNull);
    expect(controller.errorMessage, contains('Session interrompue'));
  });

  test('refreshSession déduplique les appels simultanés (single-flight)', () async {
    final storage = InMemorySecureTokenStorage();
    await storage.saveSession(FakeAuthApiClient._defaultSession);

    var refreshCount = 0;
    final completer = Completer<AuthSession>();
    final controller = AuthController(
      apiClient: FakeAuthApiClient(
        onRefresh: ({required refreshToken, deviceLabel, deviceId}) {
          refreshCount += 1;
          return completer.future;
        },
      ),
      tokenStorage: storage,
    );
    addTearDown(controller.dispose);

    final f1 = controller.refreshSession();
    final f2 = controller.refreshSession();
    await Future<void>.delayed(Duration.zero);
    expect(refreshCount, 1);

    completer.complete(
      AuthSession(
        accessToken: 'jwt-single',
        refreshToken: 'refresh-single',
        expiresIn: 900,
        user: FakeAuthApiClient._defaultSession.user,
      ),
    );

    final results = await Future.wait([f1, f2]);
    expect(results, [true, true]);
    expect(refreshCount, 1);
    expect(controller.session?.refreshToken, 'refresh-single');
  });

  testWidgets('Étape 1.4 : active la biométrie dans Profil, verrouille en arrière-plan et déverrouille', (
    tester,
  ) async {
    final storage = InMemorySecureTokenStorage();
    var authCalls = 0;
    final biometric = FakeBiometricAuthService(
      kind: BiometricKind.face,
      onAuthenticate: ({required reason, biometricOnly = false}) async {
        authCalls += 1;
        return const BiometricAuthResult(authenticated: true);
      },
    );

    final controller = AuthController(
      apiClient: FakeAuthApiClient(),
      tokenStorage: storage,
      biometricService: biometric,
      integrityService: FakeAppIntegrityService(),
    );
    addTearDown(controller.dispose);

    await tester.pumpWidget(
      NrisaApp(authController: controller, autoPromptBiometrics: false),
    );

    final fields = find.byType(CupertinoTextField);
    await tester.enterText(fields.at(0), '+22670000001');
    await tester.enterText(fields.at(1), 'NrisaClient#2026');
    await tester.tap(find.text('Se connecter'));
    await tester.pumpAndSettle();

    await tester.tap(find.text('Profil'));
    await tester.pumpAndSettle();
    expect(find.text('Verrouillage Face ID'), findsOneWidget);

    await tester.tap(find.byType(CupertinoSwitch).first);
    await tester.pumpAndSettle();
    expect(authCalls, 1);
    expect(controller.biometricLockEnabled, isTrue);
    expect(await storage.isBiometricLockEnabled(), isTrue);

    // Passage en arrière-plan -> verrouille immédiatement l'application
    tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.paused);
    expect(controller.isAppLocked, isTrue);

    // Retour au premier plan -> affiche immédiatement l'écran de verrouillage
    tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.resumed);
    await tester.pumpAndSettle();

    expect(find.text('Session verrouillée'), findsOneWidget);
    expect(find.text('Déverrouiller avec Face ID'), findsOneWidget);

    await tester.tap(find.text('Déverrouiller avec Face ID'));
    await tester.pumpAndSettle();

    expect(authCalls, 2);
    expect(find.text('Session verrouillée'), findsNothing);
    expect(find.text('Verrouillage Face ID'), findsOneWidget);
  });

  testWidgets('Étape 1.4 : restoreSession verrouille la réouverture et gère le lockout vers mot de passe', (
    tester,
  ) async {
    final storage = InMemorySecureTokenStorage();
    await storage.saveSession(FakeAuthApiClient._defaultSession);
    await storage.setBiometricLockEnabled(true);

    final biometric = FakeBiometricAuthService(
      kind: BiometricKind.fingerprint,
      onAuthenticate: ({required reason, biometricOnly = false}) async {
        return const BiometricAuthResult(
          authenticated: false,
          isLockout: true,
          errorMessage:
              'Trop de tentatives biométriques. Utilisez votre mot de passe pour vous reconnecter.',
        );
      },
    );

    final controller = AuthController(
      apiClient: FakeAuthApiClient(),
      tokenStorage: storage,
      biometricService: biometric,
      integrityService: FakeAppIntegrityService(),
    );
    addTearDown(controller.dispose);

    await controller.restoreSession();
    expect(controller.mode, AuthMode.authenticated);
    expect(controller.isAppLocked, isTrue);

    await tester.pumpWidget(
      NrisaApp(authController: controller, autoPromptBiometrics: false),
    );
    await tester.pumpAndSettle();

    expect(find.text('Session verrouillée'), findsOneWidget);
    expect(find.text('Déverrouiller avec Touch ID'), findsOneWidget);

    await tester.tap(find.text('Déverrouiller avec Touch ID'));
    await tester.pumpAndSettle();

    expect(
      find.textContaining('Trop de tentatives biométriques'),
      findsOneWidget,
    );
    expect(controller.isAppLocked, isTrue);

    // Basculer vers la connexion par mot de passe efface la session et ramène au LoginScreen
    await tester.tap(find.text('Se connecter avec le mot de passe'));
    await tester.pumpAndSettle();

    expect(find.text('Connexion'), findsOneWidget);
    expect(await storage.readSession(), isNull);
    expect(await storage.isBiometricLockEnabled(), isFalse);
  });

  test('Étape 1.4 : annulation biométrique empêche l’activation du verrouillage dans les réglages', () async {
    final storage = InMemorySecureTokenStorage();
    final controller = AuthController(
      apiClient: FakeAuthApiClient(),
      tokenStorage: storage,
      biometricService: FakeBiometricAuthService(
        onAuthenticate: ({required reason, biometricOnly = false}) async {
          return const BiometricAuthResult(
            authenticated: false,
            errorMessage: 'Déverrouillage annulé. Appuyez pour réessayer.',
          );
        },
      ),
    );
    addTearDown(controller.dispose);

    await controller.login(identifier: '+22670000001', password: 'NrisaClient#2026');
    final enabled = await controller.setBiometricLockEnabled(true);

    expect(enabled, isFalse);
    expect(controller.biometricLockEnabled, isFalse);
    expect(await storage.isBiometricLockEnabled(), isFalse);
    expect(controller.errorMessage, contains('annulé'));
  });

  testWidgets('Étape 1.5 : affiche un avertissement sur appareil modifié et signale l’intégrité à l’API', (
    tester,
  ) async {
    DeviceIntegrityReport? reported;
    String? sentDeviceId;
    String? sentDeviceLabel;

    final controller = AuthController(
      apiClient: FakeAuthApiClient(
        onLogin: ({required identifier, required password, deviceLabel, deviceId}) async {
          sentDeviceId = deviceId;
          sentDeviceLabel = deviceLabel;
          return FakeAuthApiClient._defaultSession;
        },
        onReportDeviceIntegrity: (report) async {
          reported = report;
        },
      ),
      tokenStorage: InMemorySecureTokenStorage(),
      biometricService: FakeBiometricAuthService(),
      integrityService: FakeAppIntegrityService(
        compromised: true,
        reasons: const ['su_binary_present'],
      ),
    );
    addTearDown(controller.dispose);

    await controller.restoreSession();

    await tester.pumpWidget(
      NrisaApp(authController: controller, autoPromptBiometrics: false),
    );
    await tester.pumpAndSettle();

    expect(reported?.compromisedDetected, isTrue);
    expect(reported?.compromiseReasons, ['su_binary_present']);
    expect(
      find.textContaining('Appareil potentiellement modifié détecté'),
      findsOneWidget,
    );

    await tester.tap(find.text('Compris'));
    await tester.pumpAndSettle();
    expect(
      find.textContaining('Appareil potentiellement modifié détecté'),
      findsNothing,
    );

    final fields = find.byType(CupertinoTextField);
    await tester.enterText(fields.at(0), '+22670000001');
    await tester.enterText(fields.at(1), 'NrisaClient#2026');
    await tester.tap(find.text('Se connecter'));
    await tester.pumpAndSettle();

    expect(sentDeviceId, 'test-device-nrisa-001');
    expect(sentDeviceLabel, 'Appareil Test NRISA');
  });

  testWidgets('Étape 1.6 : parcours Mot de passe oublié -> code SMS -> réinitialisation', (
    tester,
  ) async {
    String? resetIdentifier;
    String? resetCode;
    String? resetPassword;

    final controller = AuthController(
      apiClient: FakeAuthApiClient(
        onResetPassword: ({
          required identifier,
          required code,
          required newPassword,
          deviceId,
        }) async {
          resetIdentifier = identifier;
          resetCode = code;
          resetPassword = newPassword;
        },
      ),
      tokenStorage: InMemorySecureTokenStorage(),
      biometricService: FakeBiometricAuthService(),
    );
    addTearDown(controller.dispose);

    await tester.pumpWidget(NrisaApp(authController: controller, autoPromptBiometrics: false));

    await tester.tap(find.text('Mot de passe oublié ?'));
    await tester.pumpAndSettle();

    expect(find.text('Mot de passe oublié'), findsOneWidget);
    await tester.enterText(find.byType(CupertinoTextField).first, '+22670000001');
    await tester.tap(find.text('Envoyer le code SMS'));
    await tester.pumpAndSettle();

    final fields = find.byType(CupertinoTextField);
    await tester.enterText(fields.at(1), '654321');
    await tester.enterText(fields.at(2), 'NouveauMotDePasse#2026');

    await tester.ensureVisible(find.text('Réinitialiser le mot de passe'));
    await tester.tap(find.text('Réinitialiser le mot de passe'));
    await tester.pumpAndSettle();

    expect(resetIdentifier, '+22670000001');
    expect(resetCode, '654321');
    expect(resetPassword, 'NouveauMotDePasse#2026');
    expect(find.text('Retour à la connexion'), findsOneWidget);

    await tester.tap(find.text('Retour à la connexion'));
    await tester.pumpAndSettle();
    expect(find.text('Connexion'), findsOneWidget);
  });

  testWidgets('Étape 1.6 : changement de mot de passe et gestion des appareils connectés depuis Profil', (
    tester,
  ) async {
    var devices = [
      const ConnectedDevice(
        family: 'fam_current',
        deviceLabel: 'iPhone 16',
        ipAddress: '196.28.240.10',
        connectedAt: '2026-12-01T10:00:00Z',
        lastActiveAt: '2026-12-02T10:00:00Z',
        expiresAt: '2027-01-01T10:00:00Z',
        isCurrent: true,
      ),
      const ConnectedDevice(
        family: 'fam_other',
        deviceLabel: 'Pixel 8',
        ipAddress: '196.28.240.20',
        connectedAt: '2026-12-01T11:00:00Z',
        lastActiveAt: '2026-12-02T09:00:00Z',
        expiresAt: '2027-01-01T11:00:00Z',
        isCurrent: false,
      ),
    ];
    String? revokedFamily;
    String? changedPassword;

    final controller = AuthController(
      apiClient: FakeAuthApiClient(
        onChangePassword: ({
          required accessToken,
          required currentPassword,
          required newPassword,
          deviceId,
        }) async {
          changedPassword = newPassword;
        },
        onListDevices: ({required accessToken}) async => devices,
        onRevokeDevice: ({required accessToken, required family}) async {
          revokedFamily = family;
          devices = devices.where((d) => d.family != family).toList();
        },
        onListSecurityAlerts: ({required accessToken}) async => const [
          SecurityAlert(
            id: 'alert_1',
            channel: 'in_app',
            title: 'Nouvelle connexion détectée',
            body: 'Connexion depuis Pixel 8',
            createdAt: '2026-12-02T09:00:00Z',
          ),
        ],
      ),
      tokenStorage: InMemorySecureTokenStorage(),
      biometricService: FakeBiometricAuthService(),
    );
    addTearDown(controller.dispose);

    await controller.login(identifier: '+22670000001', password: 'NrisaClient#2026');

    await tester.pumpWidget(NrisaApp(authController: controller, autoPromptBiometrics: false));
    await tester.pumpAndSettle();

    await tester.tap(find.text('Profil'));
    await tester.pumpAndSettle();

    // 1. Changement de mot de passe
    await tester.ensureVisible(find.text('Changer le mot de passe'));
    await tester.tap(find.text('Changer le mot de passe'));
    await tester.pumpAndSettle();

    final pwFields = find.byType(CupertinoTextField);
    await tester.enterText(pwFields.at(0), 'NrisaClient#2026');
    await tester.enterText(pwFields.at(1), 'SuperNouveauMotDePasse#2026');
    await tester.enterText(pwFields.at(2), 'SuperNouveauMotDePasse#2026');
    await tester.ensureVisible(find.text('Mettre à jour le mot de passe'));
    await tester.tap(find.text('Mettre à jour le mot de passe'));
    await tester.pumpAndSettle();

    expect(changedPassword, 'SuperNouveauMotDePasse#2026');
    expect(find.text('Terminer'), findsOneWidget);
    await tester.tap(find.text('Terminer'));
    await tester.pumpAndSettle();

    // 2. Appareils connectés et déconnexion à distance
    await tester.ensureVisible(find.text('Appareils connectés et alertes'));
    await tester.tap(find.text('Appareils connectés et alertes'));
    await tester.pumpAndSettle();

    expect(find.text('iPhone 16'), findsOneWidget);
    expect(find.text('Pixel 8'), findsOneWidget);
    expect(find.text('Nouvelle connexion détectée'), findsOneWidget);

    await tester.tap(find.text('Déconnecter'));
    await tester.pumpAndSettle();

    expect(revokedFamily, 'fam_other');
    expect(find.text('Pixel 8'), findsNothing);
    expect(find.text('iPhone 16'), findsOneWidget);
  });

  testWidgets('Étape 2.3 : parcours Devenir vendeur et Devenir livreur avec pièces chiffrées', (
    tester,
  ) async {
    final roleClient = FakeRoleRequestApiClient();
    final controller = AuthController(
      apiClient: FakeAuthApiClient(),
      tokenStorage: InMemorySecureTokenStorage(),
      biometricService: FakeBiometricAuthService(),
    );
    addTearDown(controller.dispose);

    await controller.login(identifier: '+22670000001', password: 'NrisaClient#2026');

    await tester.pumpWidget(
      NrisaApp(
        authController: controller,
        autoPromptBiometrics: false,
        roleRequestClient: roleClient,
        attachmentPicker: FakeAttachmentPicker(),
      ),
    );
    await tester.pumpAndSettle();

    await tester.tap(find.text('Profil'));
    await tester.pumpAndSettle();

    expect(find.text('Devenir vendeur'), findsOneWidget);
    expect(find.text('Devenir livreur'), findsOneWidget);

    // 1. Parcours Devenir vendeur
    await tester.ensureVisible(find.text('Devenir vendeur'));
    await tester.tap(find.text('Devenir vendeur'));
    await tester.pumpAndSettle();

    final sellerFields = find.byType(CupertinoTextField);
    await tester.enterText(sellerFields.at(0), 'Éditions Ouaga');
    await tester.enterText(sellerFields.at(1), 'Livres techniques et guides juridiques.');
    await tester.ensureVisible(find.text('Envoyer ma demande'));
    await tester.tap(find.text('Envoyer ma demande'));
    await tester.pumpAndSettle();

    expect(roleClient.lastSubmittedRole, RoleRequestType.seller);
    expect(find.text('Demande en attente'), findsOneWidget);

    // Retour Profil puis parcours Devenir livreur
    await tester.pageBack();
    await tester.pumpAndSettle();

    await tester.ensureVisible(find.text('Devenir livreur'));
    await tester.tap(find.text('Devenir livreur'));
    await tester.pumpAndSettle();

    final courierFields = find.byType(CupertinoTextField);
    await tester.enterText(courierFields.at(0), 'Moussa Kaboré');
    await tester.enterText(courierFields.at(1), 'B12345678');
    await tester.enterText(courierFields.at(2), 'Ouagadougou');

    // Joindre les 2 pièces obligatoires (id_card & driver_license)
    final joinButtons = find.text('Joindre');
    expect(joinButtons, findsNWidgets(2));
    await tester.ensureVisible(joinButtons.at(0));
    await tester.tap(joinButtons.at(0));
    await tester.pumpAndSettle();

    await tester.ensureVisible(find.text('Joindre').first);
    await tester.tap(find.text('Joindre').first);
    await tester.pumpAndSettle();

    expect(roleClient.uploadedDocTypes, ['id_card', 'driver_license']);

    await tester.ensureVisible(find.text('Envoyer ma demande'));
    await tester.tap(find.text('Envoyer ma demande'));
    await tester.pumpAndSettle();

    expect(roleClient.lastSubmittedRole, RoleRequestType.courier);
    expect(find.text('Demande en attente'), findsOneWidget);
  });
}
