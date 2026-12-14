import 'dart:convert';
import 'dart:math';
import 'package:flutter/foundation.dart';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'auth_models.dart';

abstract class SecureTokenStorage {
  Future<AuthSession?> readSession();
  Future<void> saveSession(AuthSession session);
  Future<void> clearSession();
  Future<bool> isBiometricLockEnabled();
  Future<void> setBiometricLockEnabled(bool enabled);
  Future<String> getOrCreateDeviceId();
  Future<String> getDeviceLabel();
}

String _generateDeviceId() {
  final rng = Random.secure();
  final bytes = List<int>.generate(16, (_) => rng.nextInt(256));
  return bytes.map((b) => b.toRadixString(16).padLeft(2, '0')).join();
}

/// Stockage matériel chiffré des jetons dans le Keychain (iOS) et le Keystore (Android).
class KeychainKeystoreTokenStorage implements SecureTokenStorage {
  KeychainKeystoreTokenStorage({FlutterSecureStorage? storage})
      : _storage = storage ??
            const FlutterSecureStorage(
              aOptions: AndroidOptions(),
              iOptions: IOSOptions(
                accessibility: KeychainAccessibility.first_unlock_this_device,
              ),
            );

  static const String _sessionKey = 'nrisa_auth_session_v1';
  static const String _biometricEnabledKey = 'nrisa_biometric_lock_enabled_v1';
  static const String _deviceIdKey = 'nrisa_device_id_v1';
  final FlutterSecureStorage _storage;
  AuthSession? _webMemoryFallback;

  @override
  Future<AuthSession?> readSession() async {
    try {
      final raw = await _storage.read(key: _sessionKey);
      if (raw == null || raw.isEmpty) return _webMemoryFallback;
      final decoded = jsonDecode(raw);
      if (decoded is Map<String, dynamic>) {
        return AuthSession.fromJson(decoded);
      }
      return _webMemoryFallback;
    } catch (_) {
      return kIsWeb ? _webMemoryFallback : null;
    }
  }

  @override
  Future<void> saveSession(AuthSession session) async {
    if (kIsWeb) {
      _webMemoryFallback = session;
      try {
        await _storage.write(key: _sessionKey, value: jsonEncode(session.toJson()));
      } catch (_) {
        // Fallback mémoire si WebCrypto n'est pas disponible (ex: origine HTTP non-localhost).
      }
      return;
    }
    await _storage.write(key: _sessionKey, value: jsonEncode(session.toJson()));
  }

  @override
  Future<bool> isBiometricLockEnabled() async {
    try {
      return await _storage.read(key: _biometricEnabledKey) == 'true';
    } catch (_) {
      return false;
    }
  }

  @override
  Future<void> setBiometricLockEnabled(bool enabled) async {
    if (enabled) {
      await _storage.write(key: _biometricEnabledKey, value: 'true');
    } else {
      await _storage.delete(key: _biometricEnabledKey);
    }
  }

  @override
  Future<String> getOrCreateDeviceId() async {
    try {
      final existing = await _storage.read(key: _deviceIdKey);
      if (existing != null && existing.trim().length >= 8) {
        return existing;
      }
      final created = _generateDeviceId();
      await _storage.write(key: _deviceIdKey, value: created);
      return created;
    } catch (_) {
      return _generateDeviceId();
    }
  }

  @override
  Future<String> getDeviceLabel() async {
    final deviceId = await getOrCreateDeviceId();
    final shortId = deviceId.length >= 6 ? deviceId.substring(0, 6).toUpperCase() : deviceId;
    if (kIsWeb) return 'Navigateur Web ($shortId)';
    return switch (defaultTargetPlatform) {
      TargetPlatform.iOS => 'iPhone / iPad ($shortId)',
      TargetPlatform.android => 'Android ($shortId)',
      TargetPlatform.macOS => 'macOS ($shortId)',
      TargetPlatform.windows => 'Windows ($shortId)',
      TargetPlatform.linux => 'Linux ($shortId)',
      _ => 'Appareil NRISA ($shortId)',
    };
  }

  @override
  Future<void> clearSession() async {
    _webMemoryFallback = null;
    try {
      await _storage.delete(key: _sessionKey);
      await _storage.delete(key: _biometricEnabledKey);
    } catch (_) {
      if (!kIsWeb) rethrow;
    }
  }
}

class InMemorySecureTokenStorage implements SecureTokenStorage {
  InMemorySecureTokenStorage({this.deviceLabel = 'Appareil Test NRISA'});

  final String deviceLabel;
  AuthSession? _session;
  bool _biometricLockEnabled = false;
  String? _deviceId;

  @override
  Future<AuthSession?> readSession() async => _session;

  @override
  Future<void> saveSession(AuthSession session) async {
    _session = session;
  }

  @override
  Future<bool> isBiometricLockEnabled() async => _biometricLockEnabled;

  @override
  Future<void> setBiometricLockEnabled(bool enabled) async {
    _biometricLockEnabled = enabled;
  }

  @override
  Future<String> getOrCreateDeviceId() async {
    return _deviceId ??= 'test-device-nrisa-001';
  }

  @override
  Future<String> getDeviceLabel() async => deviceLabel;

  @override
  Future<void> clearSession() async {
    _session = null;
    _biometricLockEnabled = false;
  }
}
