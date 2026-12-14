import 'package:flutter/foundation.dart';
import 'app_integrity_service.dart';
import 'auth_api_client.dart';
import 'auth_models.dart';
import 'biometric_auth_service.dart';
import 'secure_token_storage.dart';
import 'turnstile_service.dart';
import 'visitor_auth_prompt.dart';

enum AuthMode { unauthenticated, guest, authenticated }

class AuthController extends ChangeNotifier {
  AuthController({
    required this.apiClient,
    SecureTokenStorage? tokenStorage,
    BiometricAuthService? biometricService,
    AppIntegrityService? integrityService,
    TurnstileTokenProvider? turnstileProvider,
  })  : tokenStorage = tokenStorage ?? KeychainKeystoreTokenStorage(),
        biometricService = biometricService ?? LocalBiometricAuthService(),
        integrityService = integrityService ?? PlatformAppIntegrityService(),
        turnstileProvider = turnstileProvider ?? PlatformTurnstileTokenProvider();

  final AuthApiClient apiClient;
  final SecureTokenStorage tokenStorage;
  final BiometricAuthService biometricService;
  final AppIntegrityService integrityService;
  final TurnstileTokenProvider turnstileProvider;

  AuthMode _mode = AuthMode.unauthenticated;
  AuthSession? _session;
  bool _isLoading = false;
  bool _isRestoring = false;
  String? _errorMessage;
  Future<bool>? _inFlightRefresh;

  bool _biometricSupported = false;
  BiometricKind _biometricKind = BiometricKind.none;
  bool _biometricLockEnabled = false;
  bool _isAppLocked = false;
  bool _isBiometricInProgress = false;
  bool _biometricLockout = false;
  String? _lockErrorMessage;
  DeviceIntegrityReport? _integrityReport;
  bool _compromiseWarningDismissed = false;
  PendingAuthAction? _pendingAuthAction;

  AuthMode get mode => _mode;
  AuthSession? get session => _session;
  AuthUser? get currentUser => _session?.user;
  bool get isLoading => _isLoading;
  bool get isRestoring => _isRestoring;
  String? get errorMessage => _errorMessage;
  PendingAuthAction? get pendingAuthAction => _pendingAuthAction;

  bool get biometricSupported => _biometricSupported;
  BiometricKind get biometricKind => _biometricKind;
  bool get biometricLockEnabled => _biometricLockEnabled;
  bool get isAppLocked => _isAppLocked;
  bool get isBiometricInProgress => _isBiometricInProgress;
  bool get biometricLockout => _biometricLockout;
  String? get lockErrorMessage => _lockErrorMessage;
  DeviceIntegrityReport? get integrityReport => _integrityReport;
  bool get hasCompromiseWarning => _integrityReport?.compromisedDetected == true;
  bool get compromiseWarningDismissed => _compromiseWarningDismissed;

  static const int minPasswordLength = 12;
  static final RegExp _emailPattern = RegExp(r'^[^\s@]+@[^\s@]+\.[^\s@]+$');
  static final RegExp _phonePattern = RegExp(r'^\+?[0-9]{8,15}$');
  static final RegExp _otpPattern = RegExp(r'^\d{6}$');

  String? validateIdentifierInput(String identifier) {
    final trimmedId = identifier.trim();
    if (trimmedId.isEmpty) {
      return 'Veuillez saisir votre numéro de téléphone ou votre e-mail.';
    }

    if (trimmedId.contains('@')) {
      if (!_emailPattern.hasMatch(trimmedId)) {
        return 'Veuillez saisir une adresse e-mail valide.';
      }
    } else {
      final compactPhone = trimmedId.replaceAll(RegExp(r'[\s\-().]'), '');
      if (!_phonePattern.hasMatch(compactPhone)) {
        return 'Veuillez saisir un numéro de téléphone valide.';
      }
    }
    return null;
  }

  String? validateNewPasswordInput(String password) {
    if (password.length < minPasswordLength) {
      return 'Le mot de passe doit contenir au moins $minPasswordLength caractères.';
    }
    return null;
  }

  String? validateLoginInputs({required String identifier, required String password}) {
    final idErr = validateIdentifierInput(identifier);
    if (idErr != null) return idErr;

    if (password.isEmpty) {
      return 'Veuillez saisir votre mot de passe.';
    }

    return null;
  }

  String? validateRegisterInputs({
    required String fullName,
    required String phone,
    String? email,
    String otpChannel = 'sms',
    required String password,
    required bool acceptTerms,
  }) {
    if (fullName.trim().length < 2) {
      return 'Veuillez saisir votre nom complet (2 caractères minimum).';
    }

    final compactPhone = phone.trim().replaceAll(RegExp(r'[\s\-().]'), '');
    final trimmedEmail = email?.trim() ?? '';

    if (otpChannel == 'email') {
      if (trimmedEmail.isEmpty || !_emailPattern.hasMatch(trimmedEmail)) {
        return 'Veuillez saisir une adresse e-mail valide pour recevoir votre code.';
      }
      if (compactPhone.isNotEmpty && !_phonePattern.hasMatch(compactPhone)) {
        return 'Veuillez saisir un numéro de téléphone valide.';
      }
    } else {
      if (!_phonePattern.hasMatch(compactPhone)) {
        return 'Veuillez saisir un numéro de téléphone valide.';
      }
      if (trimmedEmail.isNotEmpty && !_emailPattern.hasMatch(trimmedEmail)) {
        return 'Veuillez saisir une adresse e-mail valide.';
      }
    }

    if (password.length < minPasswordLength) {
      return 'Le mot de passe doit contenir au moins $minPasswordLength caractères.';
    }

    if (!acceptTerms) {
      return "Vous devez accepter les conditions d'utilisation.";
    }

    return null;
  }

  Future<OtpChannelConfig> loadOtpChannelConfig() async {
    final client = apiClient;
    if (client is OtpChannelAwareAuthClient) {
      return client.fetchOtpChannelConfig();
    }
    return const OtpChannelConfig();
  }

  Future<void> refreshBiometricCapabilities() async {
    final supported = await biometricService.isSupported();
    final kind = supported ? await biometricService.getPrimaryBiometricKind() : BiometricKind.none;
    final enabled = supported && await tokenStorage.isBiometricLockEnabled();
    _biometricSupported = supported;
    _biometricKind = kind;
    _biometricLockEnabled = enabled;
    notifyListeners();
  }

  Future<void> checkDeviceIntegrity({bool reportToApi = true}) async {
    final deviceId = await tokenStorage.getOrCreateDeviceId();
    final report = await integrityService.evaluate(deviceId: deviceId);
    _integrityReport = report;
    if (report.compromisedDetected) {
      _compromiseWarningDismissed = false;
    }
    notifyListeners();

    if (reportToApi && (report.compromisedDetected || report.attestationToken != null)) {
      try {
        await apiClient.reportDeviceIntegrity(report);
      } catch (_) {
        // Ne jamais bloquer le démarrage si l'API est hors ligne
      }
    }
  }

  void dismissCompromiseWarning() {
    if (_compromiseWarningDismissed) return;
    _compromiseWarningDismissed = true;
    notifyListeners();
  }

  Future<void> restoreSession() async {
    if (_isRestoring) return;
    _isRestoring = true;
    notifyListeners();

    try {
      await refreshBiometricCapabilities();
      await checkDeviceIntegrity();
      final stored = await tokenStorage.readSession();
      if (stored == null) {
        _mode = AuthMode.unauthenticated;
        _isAppLocked = false;
        return;
      }

      _session = stored;
      // Verrouiller avant même l'affichage de l'écran principal si la biométrie est activée.
      _isAppLocked = _biometricLockEnabled;
      final refreshed = await refreshSession();
      if (!refreshed) {
        _isAppLocked = false;
      }
    } finally {
      _isRestoring = false;
      notifyListeners();
    }
  }

  Future<bool> refreshSession() {
    final existing = _inFlightRefresh;
    if (existing != null) return existing;

    final future = _performRefresh();
    _inFlightRefresh = future;
    return future.whenComplete(() {
      _inFlightRefresh = null;
    });
  }

  Future<bool> _performRefresh() async {
    final current = _session ?? await tokenStorage.readSession();
    if (current == null) {
      _mode = AuthMode.unauthenticated;
      _isAppLocked = false;
      notifyListeners();
      return false;
    }

    try {
      final deviceId = await tokenStorage.getOrCreateDeviceId();
      final deviceLabel = await tokenStorage.getDeviceLabel();
      final rotated = await apiClient.refresh(
        refreshToken: current.refreshToken,
        deviceLabel: deviceLabel,
        deviceId: deviceId,
      );
      await tokenStorage.saveSession(rotated);
      _session = rotated;
      _mode = AuthMode.authenticated;
      _errorMessage = null;
      notifyListeners();
      return true;
    } on AuthApiException catch (e) {
      // Si la session est révoquée ou expirée (401), effacer le Keychain/Keystore
      if (e.statusCode == 401 ||
          e.code == 'SESSION_REVOKED' ||
          e.code == 'INVALID_REFRESH_TOKEN' ||
          e.code == 'REFRESH_TOKEN_EXPIRED') {
        await tokenStorage.clearSession();
        _session = null;
        _mode = AuthMode.unauthenticated;
        _biometricLockEnabled = false;
        _isAppLocked = false;
        _lockErrorMessage = null;
        _biometricLockout = false;
        _errorMessage = e.message;
        notifyListeners();
        return false;
      }

      // Erreur réseau transitoire : conserver la session si déjà authentifiée
      if (_session != null) {
        _mode = AuthMode.authenticated;
        notifyListeners();
        return true;
      }
      return false;
    }
  }

  Future<bool> login({required String identifier, required String password}) async {
    final validationError = validateLoginInputs(identifier: identifier, password: password);
    if (validationError != null) {
      _errorMessage = validationError;
      notifyListeners();
      return false;
    }

    _isLoading = true;
    _errorMessage = null;
    notifyListeners();

    try {
      final deviceId = await tokenStorage.getOrCreateDeviceId();
      final deviceLabel = await tokenStorage.getDeviceLabel();
      final session = await apiClient.login(
        identifier: identifier.trim(),
        password: password,
        deviceLabel: deviceLabel,
        deviceId: deviceId,
      );
      await tokenStorage.saveSession(session);
      _session = session;
      _mode = AuthMode.authenticated;
      _isAppLocked = false;
      _lockErrorMessage = null;
      _biometricLockout = false;
      await refreshBiometricCapabilities();
      _isLoading = false;
      notifyListeners();
      return true;
    } on AuthApiException catch (e) {
      _errorMessage = e.message;
      _isLoading = false;
      notifyListeners();
      return false;
    }
  }

  Future<RegisterChallenge?> register({
    required String fullName,
    required String phone,
    String? email,
    String otpChannel = 'sms',
    required String password,
    required bool acceptTerms,
    String? turnstileToken,
  }) async {
    final validationError = validateRegisterInputs(
      fullName: fullName,
      phone: phone,
      email: email,
      otpChannel: otpChannel,
      password: password,
      acceptTerms: acceptTerms,
    );
    if (validationError != null) {
      _errorMessage = validationError;
      notifyListeners();
      return null;
    }

    _isLoading = true;
    _errorMessage = null;
    notifyListeners();

    try {
      final deviceId = await tokenStorage.getOrCreateDeviceId();
      final resolvedTurnstile =
          turnstileToken ?? await turnstileProvider.obtainToken(action: 'register');
      final client = apiClient;
      final RegisterChallenge challenge;
      if (client is OtpChannelAwareAuthClient) {
        challenge = await client.registerWithChannel(
          fullName: fullName.trim(),
          phone: phone.trim().isEmpty ? null : phone.trim(),
          email: email?.trim(),
          otpChannel: otpChannel,
          password: password,
          acceptTerms: acceptTerms,
          turnstileToken: resolvedTurnstile,
          deviceId: deviceId,
        );
      } else {
        challenge = await apiClient.register(
          fullName: fullName.trim(),
          phone: phone.trim(),
          email: email?.trim(),
          password: password,
          acceptTerms: acceptTerms,
          turnstileToken: resolvedTurnstile,
          deviceId: deviceId,
        );
      }
      _isLoading = false;
      notifyListeners();
      return challenge;
    } on AuthApiException catch (e) {
      _errorMessage = e.message;
      _isLoading = false;
      notifyListeners();
      return null;
    }
  }

  Future<bool> verifyPhone({
    required String phone,
    required String code,
    String otpChannel = 'sms',
  }) async {
    final trimmedCode = code.trim();
    if (!_otpPattern.hasMatch(trimmedCode)) {
      _errorMessage = otpChannel == 'email'
          ? 'Veuillez saisir le code à 6 chiffres reçu par e-mail.'
          : 'Veuillez saisir le code SMS à 6 chiffres.';
      notifyListeners();
      return false;
    }

    _isLoading = true;
    _errorMessage = null;
    notifyListeners();

    try {
      final deviceId = await tokenStorage.getOrCreateDeviceId();
      final deviceLabel = await tokenStorage.getDeviceLabel();
      final client = apiClient;
      final AuthSession session;
      if (client is OtpChannelAwareAuthClient) {
        session = await client.verifyRegistrationOtp(
          target: phone,
          otpChannel: otpChannel,
          code: trimmedCode,
          deviceLabel: deviceLabel,
          deviceId: deviceId,
        );
      } else {
        session = await apiClient.verifyPhone(
          phone: phone,
          code: trimmedCode,
          deviceLabel: deviceLabel,
          deviceId: deviceId,
        );
      }
      await tokenStorage.saveSession(session);
      _session = session;
      _mode = AuthMode.authenticated;
      _isAppLocked = false;
      _lockErrorMessage = null;
      _biometricLockout = false;
      await refreshBiometricCapabilities();
      _isLoading = false;
      notifyListeners();
      return true;
    } on AuthApiException catch (e) {
      _errorMessage = e.message;
      _isLoading = false;
      notifyListeners();
      return false;
    }
  }

  Future<RegisterChallenge?> resendOtp({
    required String phone,
    String otpChannel = 'sms',
  }) async {
    _isLoading = true;
    _errorMessage = null;
    notifyListeners();

    try {
      final deviceId = await tokenStorage.getOrCreateDeviceId();
      final client = apiClient;
      final RegisterChallenge challenge;
      if (client is OtpChannelAwareAuthClient) {
        challenge = await client.resendRegistrationOtp(
          target: phone,
          otpChannel: otpChannel,
          deviceId: deviceId,
        );
      } else {
        challenge = await apiClient.resendOtp(phone: phone, deviceId: deviceId);
      }
      _isLoading = false;
      notifyListeners();
      return challenge;
    } on AuthApiException catch (e) {
      _errorMessage = e.message;
      _isLoading = false;
      notifyListeners();
      return null;
    }
  }

  Future<bool> setBiometricLockEnabled(bool enabled) async {
    if (_mode != AuthMode.authenticated) return false;

    _errorMessage = null;
    if (enabled) {
      final supported = await biometricService.isSupported();
      if (!supported) {
        _biometricSupported = false;
        _errorMessage =
            "La biométrie ou le verrouillage de l'appareil n'est pas disponible.";
        notifyListeners();
        return false;
      }

      _isBiometricInProgress = true;
      notifyListeners();
      final result = await biometricService.authenticate(
        reason: 'Confirmez votre identité pour activer le verrouillage biométrique.',
      );
      _isBiometricInProgress = false;

      if (!result.authenticated) {
        _errorMessage = result.errorMessage;
        notifyListeners();
        return false;
      }
    }

    await tokenStorage.setBiometricLockEnabled(enabled);
    _biometricLockEnabled = enabled;
    if (!enabled) {
      _isAppLocked = false;
      _lockErrorMessage = null;
      _biometricLockout = false;
    }
    notifyListeners();
    return true;
  }

  void lockAppIfEnabled() {
    if (_mode != AuthMode.authenticated || !_biometricLockEnabled) return;
    if (_isBiometricInProgress || _isAppLocked) return;

    _isAppLocked = true;
    _lockErrorMessage = null;
    _biometricLockout = false;
    notifyListeners();
  }

  Future<bool> unlockWithBiometrics() async {
    if (_mode != AuthMode.authenticated || !_isAppLocked) return true;
    if (_isBiometricInProgress) return false;

    _isBiometricInProgress = true;
    _lockErrorMessage = null;
    _biometricLockout = false;
    notifyListeners();

    try {
      final result = await biometricService.authenticate(
        reason: 'Déverrouillez NRISA pour accéder à votre compte.',
      );
      if (result.authenticated) {
        _isAppLocked = false;
        _lockErrorMessage = null;
        _biometricLockout = false;
        return true;
      }

      _lockErrorMessage = result.errorMessage;
      _biometricLockout = result.isLockout;
      return false;
    } finally {
      _isBiometricInProgress = false;
      notifyListeners();
    }
  }

  void continueAsGuest() {
    _session = null;
    _errorMessage = null;
    _pendingAuthAction = null;
    _isAppLocked = false;
    _lockErrorMessage = null;
    _biometricLockout = false;
    _mode = AuthMode.guest;
    notifyListeners();
  }

  void promptSignInFromGuest(PendingAuthAction action) {
    _pendingAuthAction = action;
    _errorMessage = null;
    _isAppLocked = false;
    _lockErrorMessage = null;
    _biometricLockout = false;
    _mode = AuthMode.unauthenticated;
    notifyListeners();
  }

  PendingAuthAction? consumePendingAuthAction() {
    final action = _pendingAuthAction;
    if (action == null) return null;
    _pendingAuthAction = null;
    return action;
  }

  void markPendingRegisterHandled() {
    final current = _pendingAuthAction;
    if (current == null || !current.preferRegister) return;
    _pendingAuthAction = current.copyWith(preferRegister: false);
  }

  void clearPendingAuthAction() {
    if (_pendingAuthAction == null) return;
    _pendingAuthAction = null;
    notifyListeners();
  }

  Future<void> logout() async {
    final refreshToken = _session?.refreshToken;
    _session = null;
    _errorMessage = null;
    _pendingAuthAction = null;
    _biometricLockEnabled = false;
    _isAppLocked = false;
    _lockErrorMessage = null;
    _biometricLockout = false;
    _mode = AuthMode.unauthenticated;
    notifyListeners();

    await tokenStorage.clearSession();
    if (refreshToken != null) {
      try {
        await apiClient.logout(refreshToken: refreshToken);
      } catch (_) {
        // La session locale est déjà effacée même en cas d'absence de réseau
      }
    }
  }

  void clearError() {
    if (_errorMessage == null) return;
    _errorMessage = null;
    notifyListeners();
  }

  Future<T> runAuthenticated<T>(Future<T> Function(String accessToken) action) async {
    final session = _session;
    if (session == null || _mode != AuthMode.authenticated) {
      throw const AuthApiException(
        code: 'UNAUTHORIZED',
        message: 'Session expirée. Veuillez vous reconnecter.',
        statusCode: 401,
      );
    }

    try {
      return await action(session.accessToken);
    } on AuthApiException catch (e) {
      if (e.statusCode == 401 && e.code == 'INVALID_TOKEN') {
        final refreshed = await refreshSession();
        final nextToken = _session?.accessToken;
        if (refreshed && nextToken != null) {
          return action(nextToken);
        }
      }
      rethrow;
    }
  }

  Future<ForgotPasswordChallenge?> requestPasswordReset({
    required String identifier,
    String? turnstileToken,
  }) async {
    final idError = validateIdentifierInput(identifier);
    if (idError != null) {
      _errorMessage = idError;
      notifyListeners();
      return null;
    }

    _isLoading = true;
    _errorMessage = null;
    notifyListeners();

    try {
      final deviceId = await tokenStorage.getOrCreateDeviceId();
      final resolvedTurnstile =
          turnstileToken ?? await turnstileProvider.obtainToken(action: 'password_forgot');
      final challenge = await apiClient.forgotPassword(
        identifier: identifier.trim(),
        turnstileToken: resolvedTurnstile,
        deviceId: deviceId,
      );
      _isLoading = false;
      notifyListeners();
      return challenge;
    } on AuthApiException catch (e) {
      _errorMessage = e.message;
      _isLoading = false;
      notifyListeners();
      return null;
    }
  }

  Future<bool> confirmPasswordReset({
    required String identifier,
    required String code,
    required String newPassword,
  }) async {
    final idError = validateIdentifierInput(identifier);
    if (idError != null) {
      _errorMessage = idError;
      notifyListeners();
      return false;
    }

    final trimmedCode = code.trim();
    if (!_otpPattern.hasMatch(trimmedCode)) {
      _errorMessage = 'Veuillez saisir le code SMS à 6 chiffres.';
      notifyListeners();
      return false;
    }

    final pwError = validateNewPasswordInput(newPassword);
    if (pwError != null) {
      _errorMessage = pwError;
      notifyListeners();
      return false;
    }

    _isLoading = true;
    _errorMessage = null;
    notifyListeners();

    try {
      final deviceId = await tokenStorage.getOrCreateDeviceId();
      await apiClient.resetPassword(
        identifier: identifier.trim(),
        code: trimmedCode,
        newPassword: newPassword,
        deviceId: deviceId,
      );
      _isLoading = false;
      notifyListeners();
      return true;
    } on AuthApiException catch (e) {
      _errorMessage = e.message;
      _isLoading = false;
      notifyListeners();
      return false;
    }
  }

  Future<bool> changePassword({
    required String currentPassword,
    required String newPassword,
  }) async {
    if (currentPassword.isEmpty) {
      _errorMessage = 'Veuillez saisir votre mot de passe actuel.';
      notifyListeners();
      return false;
    }

    final pwError = validateNewPasswordInput(newPassword);
    if (pwError != null) {
      _errorMessage = pwError;
      notifyListeners();
      return false;
    }

    if (currentPassword == newPassword) {
      _errorMessage = 'Le nouveau mot de passe doit être différent du mot de passe actuel.';
      notifyListeners();
      return false;
    }

    _isLoading = true;
    _errorMessage = null;
    notifyListeners();

    try {
      final deviceId = await tokenStorage.getOrCreateDeviceId();
      await runAuthenticated(
        (token) => apiClient.changePassword(
          accessToken: token,
          currentPassword: currentPassword,
          newPassword: newPassword,
          deviceId: deviceId,
        ),
      );
      _isLoading = false;
      notifyListeners();
      return true;
    } on AuthApiException catch (e) {
      _errorMessage = e.message;
      _isLoading = false;
      notifyListeners();
      return false;
    }
  }

  Future<List<ConnectedDevice>> loadConnectedDevices() async {
    return runAuthenticated((token) => apiClient.listDevices(accessToken: token));
  }

  Future<void> revokeDevice(String family) async {
    await runAuthenticated((token) => apiClient.revokeDevice(accessToken: token, family: family));
  }

  Future<int> logoutOtherDevices() async {
    return runAuthenticated((token) => apiClient.logoutOtherDevices(accessToken: token));
  }

  Future<List<SecurityAlert>> loadSecurityAlerts() async {
    return runAuthenticated((token) => apiClient.listSecurityAlerts(accessToken: token));
  }

  Future<void> updateLocalUserProfile({
    String? fullName,
    String? email,
    bool clearEmail = false,
    String? preferredLocale,
  }) async {
    final current = _session;
    if (current == null) return;
    final nextUser = AuthUser(
      id: current.user.id,
      fullName: fullName ?? current.user.fullName,
      phone: current.user.phone,
      email: clearEmail ? null : (email ?? current.user.email),
      roles: current.user.roles,
      countryCode: current.user.countryCode,
      preferredLocale: preferredLocale ?? current.user.preferredLocale,
    );
    final nextSession = AuthSession(
      accessToken: current.accessToken,
      refreshToken: current.refreshToken,
      expiresIn: current.expiresIn,
      accessTokenExpiresAt: current.accessTokenExpiresAt,
      user: nextUser,
    );
    _session = nextSession;
    notifyListeners();
    await tokenStorage.saveSession(nextSession);
  }
}
