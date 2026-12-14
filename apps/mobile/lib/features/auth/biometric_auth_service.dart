import 'package:flutter/foundation.dart';
import 'package:flutter/services.dart';
import 'package:local_auth/local_auth.dart';

enum BiometricKind { face, fingerprint, deviceCredential, none }

class BiometricAuthResult {
  const BiometricAuthResult({
    required this.authenticated,
    this.errorMessage,
    this.isLockout = false,
  });

  final bool authenticated;
  final String? errorMessage;
  final bool isLockout;
}

abstract class BiometricAuthService {
  Future<bool> isSupported();

  Future<BiometricKind> getPrimaryBiometricKind();

  Future<BiometricAuthResult> authenticate({
    required String reason,
    bool biometricOnly = false,
  });
}

/// Service d'authentification biométrique natif (Face ID, Touch ID, biométrie Android).
class LocalBiometricAuthService implements BiometricAuthService {
  LocalBiometricAuthService({LocalAuthentication? localAuth})
      : _localAuth = localAuth ?? LocalAuthentication();

  final LocalAuthentication _localAuth;

  @override
  Future<bool> isSupported() async {
    if (kIsWeb) return false;
    try {
      final supported = await _localAuth
          .isDeviceSupported()
          .timeout(const Duration(seconds: 2), onTimeout: () => false);
      if (supported) return true;
      return await _localAuth
          .canCheckBiometrics
          .timeout(const Duration(seconds: 2), onTimeout: () => false);
    } on PlatformException {
      return false;
    } on MissingPluginException {
      return false;
    }
  }

  @override
  Future<BiometricKind> getPrimaryBiometricKind() async {
    if (kIsWeb) return BiometricKind.none;
    try {
      final enrolled = await _localAuth
          .getAvailableBiometrics()
          .timeout(const Duration(seconds: 2), onTimeout: () => const <BiometricType>[]);
      if (enrolled.contains(BiometricType.face)) {
        return BiometricKind.face;
      }
      if (enrolled.contains(BiometricType.fingerprint) ||
          enrolled.contains(BiometricType.strong)) {
        return BiometricKind.fingerprint;
      }
      final supported = await isSupported();
      return supported ? BiometricKind.deviceCredential : BiometricKind.none;
    } on PlatformException {
      return BiometricKind.none;
    } on MissingPluginException {
      return BiometricKind.none;
    }
  }

  @override
  Future<BiometricAuthResult> authenticate({
    required String reason,
    bool biometricOnly = false,
  }) async {
    if (kIsWeb) {
      return const BiometricAuthResult(
        authenticated: false,
        errorMessage: 'La biométrie n’est pas disponible sur navigateur Web.',
      );
    }
    try {
      final ok = await _localAuth.authenticate(
        localizedReason: reason,
        biometricOnly: biometricOnly,
        sensitiveTransaction: true,
        persistAcrossBackgrounding: true,
      );

      if (ok) {
        return const BiometricAuthResult(authenticated: true);
      }
      return const BiometricAuthResult(
        authenticated: false,
        errorMessage: "Vérification biométrique non validée. Réessayez.",
      );
    } on LocalAuthException catch (e) {
      return switch (e.code) {
        LocalAuthExceptionCode.userCanceled ||
        LocalAuthExceptionCode.systemCanceled ||
        LocalAuthExceptionCode.timeout =>
          const BiometricAuthResult(
            authenticated: false,
            errorMessage: 'Déverrouillage annulé. Appuyez pour réessayer.',
          ),
        LocalAuthExceptionCode.temporaryLockout ||
        LocalAuthExceptionCode.biometricLockout =>
          const BiometricAuthResult(
            authenticated: false,
            isLockout: true,
            errorMessage:
                'Trop de tentatives biométriques. Utilisez votre mot de passe pour vous reconnecter.',
          ),
        LocalAuthExceptionCode.noBiometricsEnrolled ||
        LocalAuthExceptionCode.noCredentialsSet ||
        LocalAuthExceptionCode.noBiometricHardware =>
          const BiometricAuthResult(
            authenticated: false,
            errorMessage:
                "Aucune méthode biométrique ou de verrouillage n'est configurée sur cet appareil.",
          ),
        _ => const BiometricAuthResult(
            authenticated: false,
            errorMessage: 'Impossible de vérifier votre identité biométrique.',
          ),
      };
    } on PlatformException {
      return const BiometricAuthResult(
        authenticated: false,
        errorMessage: 'Erreur matérielle lors de la vérification biométrique.',
      );
    }
  }
}
