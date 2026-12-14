import 'package:flutter/services.dart';

import 'delivery_address_models.dart';

class DeviceLocationResult {
  const DeviceLocationResult({
    this.coordinates,
    this.errorMessage,
  });

  final MapCoordinates? coordinates;
  final String? errorMessage;

  bool get hasLocation => coordinates != null;
}

abstract class DeviceLocationService {
  Future<DeviceLocationResult> getCurrentPosition();
}

/// Service GPS natif via MethodChannel avec repli propre si la localisation
/// n'est pas autorisée ou indisponible sur l'appareil.
class MethodChannelDeviceLocationService implements DeviceLocationService {
  static const MethodChannel _channel = MethodChannel('app.nrisa/device_location');

  @override
  Future<DeviceLocationResult> getCurrentPosition() async {
    try {
      final result = await _channel.invokeMapMethod<String, dynamic>('getCurrentPosition');
      if (result == null) {
        return const DeviceLocationResult(
          errorMessage: 'Position GPS indisponible. Déplacez le repère directement sur la carte.',
        );
      }
      final lat = (result['latitude'] as num?)?.toDouble();
      final lng = (result['longitude'] as num?)?.toDouble();
      if (lat == null || lng == null) {
        return const DeviceLocationResult(
          errorMessage: 'Coordonnées GPS invalides. Placez le repère manuellement sur la carte.',
        );
      }
      return DeviceLocationResult(
        coordinates: MapCoordinates(latitude: lat, longitude: lng),
      );
    } on PlatformException catch (e) {
      return DeviceLocationResult(
        errorMessage: e.message ??
            'Autorisation de localisation refusée. Placez votre repère sur la carte.',
      );
    } on MissingPluginException {
      return const DeviceLocationResult(
        errorMessage: 'GPS non disponible sur cet appareil. Touchez la carte pour choisir votre position.',
      );
    } catch (_) {
      return const DeviceLocationResult(
        errorMessage: 'Impossible de récupérer votre position. Choisissez un point sur la carte.',
      );
    }
  }
}
