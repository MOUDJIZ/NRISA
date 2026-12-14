import 'package:flutter/foundation.dart';
import 'package:flutter/services.dart';

enum IntegrityProviderType {
  appAttest('app_attest'),
  playIntegrity('play_integrity'),
  none('none');

  const IntegrityProviderType(this.wireValue);
  final String wireValue;
}

class DeviceIntegrityReport {
  const DeviceIntegrityReport({
    required this.platform,
    required this.provider,
    required this.deviceId,
    required this.compromisedDetected,
    this.compromiseReasons = const <String>[],
    this.attestationToken,
  });

  final String platform;
  final IntegrityProviderType provider;
  final String deviceId;
  final bool compromisedDetected;
  final List<String> compromiseReasons;
  final String? attestationToken;

  Map<String, dynamic> toJson() => {
        'platform': platform,
        'provider': provider.wireValue,
        'deviceId': deviceId,
        'compromisedDetected': compromisedDetected,
        'compromiseReasons': compromiseReasons,
        if (attestationToken != null) 'attestationToken': attestationToken,
      };
}

abstract class AppIntegrityService {
  Future<DeviceIntegrityReport> evaluate({required String deviceId});
}

/// Vérifie l'intégrité de l'appareil (App Attest iOS / Play Integrity Android)
/// et détecte les signaux d'appareil modifié (jailbreak / root).
class PlatformAppIntegrityService implements AppIntegrityService {
  static const MethodChannel _channel = MethodChannel('app.nrisa.mobile/integrity');

  String _currentPlatformName() {
    if (kIsWeb) return 'web';
    return switch (defaultTargetPlatform) {
      TargetPlatform.iOS => 'ios',
      TargetPlatform.android => 'android',
      _ => 'other',
    };
  }

  IntegrityProviderType _defaultProviderFor(String platform) {
    return switch (platform) {
      'ios' => IntegrityProviderType.appAttest,
      'android' => IntegrityProviderType.playIntegrity,
      _ => IntegrityProviderType.none,
    };
  }

  @override
  Future<DeviceIntegrityReport> evaluate({required String deviceId}) async {
    final platform = _currentPlatformName();
    final fallbackProvider = _defaultProviderFor(platform);

    if (kIsWeb) {
      return DeviceIntegrityReport(
        platform: platform,
        provider: fallbackProvider,
        deviceId: deviceId,
        compromisedDetected: false,
      );
    }

    try {
      final raw = await _channel
          .invokeMethod<Map<Object?, Object?>>('checkIntegrity')
          .timeout(const Duration(milliseconds: 1500), onTimeout: () => null);

      if (raw == null) {
        return DeviceIntegrityReport(
          platform: platform,
          provider: fallbackProvider,
          deviceId: deviceId,
          compromisedDetected: false,
        );
      }

      final providerStr = raw['provider'] as String?;
      final provider = switch (providerStr) {
        'app_attest' => IntegrityProviderType.appAttest,
        'play_integrity' => IntegrityProviderType.playIntegrity,
        _ => fallbackProvider,
      };
      final compromised = raw['compromisedDetected'] == true;
      final reasonsRaw = raw['compromiseReasons'];
      final reasons = reasonsRaw is List
          ? reasonsRaw.whereType<String>().toList()
          : const <String>[];
      final token = raw['attestationToken'] as String?;

      return DeviceIntegrityReport(
        platform: (raw['platform'] as String?) ?? platform,
        provider: provider,
        deviceId: deviceId,
        compromisedDetected: compromised,
        compromiseReasons: reasons,
        attestationToken: token,
      );
    } on PlatformException {
      return DeviceIntegrityReport(
        platform: platform,
        provider: fallbackProvider,
        deviceId: deviceId,
        compromisedDetected: false,
      );
    } on MissingPluginException {
      return DeviceIntegrityReport(
        platform: platform,
        provider: fallbackProvider,
        deviceId: deviceId,
        compromisedDetected: false,
      );
    }
  }
}
