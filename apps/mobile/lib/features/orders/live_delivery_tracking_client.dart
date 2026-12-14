import 'dart:async';

import '../../core/config/app_config.dart';
import '../../core/network/nrisa_http.dart';
import '../auth/auth_models.dart';
import '../courier/courier_models.dart';
import 'live_delivery_ws_stub.dart' if (dart.library.io) 'live_delivery_ws_io.dart';

abstract class LiveDeliveryTrackingClient {
  Future<LiveDeliveryTracking> getTracking({
    required String accessToken,
    required String deliveryId,
  });

  Stream<LiveGpsPosition> watchLivePositions({
    required String accessToken,
    required String deliveryId,
  });
}

class HttpLiveDeliveryTrackingClient implements LiveDeliveryTrackingClient {
  HttpLiveDeliveryTrackingClient({
    String? baseUrl,
    NrisaHttpTransport? transport,
    Duration? timeout,
  })  : _baseUrl = (baseUrl ?? AppConfig.apiBaseUrl).replaceAll(RegExp(r'/+$'), ''),
        _transport = transport ?? NrisaHttpTransport(),
        _timeout = timeout ?? const Duration(seconds: 20);

  final String _baseUrl;
  final NrisaHttpTransport _transport;
  final Duration _timeout;

  @override
  Future<LiveDeliveryTracking> getTracking({
    required String accessToken,
    required String deliveryId,
  }) async {
    final uri = Uri.parse('$_baseUrl/v1/deliveries/${Uri.encodeComponent(deliveryId)}/tracking');
    try {
      final response = await _transport.send(
        method: 'GET',
        uri: uri,
        headers: {'Authorization': 'Bearer $accessToken'},
        timeout: _timeout,
      );
      if (response.statusCode < 200 || response.statusCode >= 300) {
        throw AuthApiException(
          code: 'HTTP_${response.statusCode}',
          message: 'Impossible de charger le suivi GPS en direct.',
          statusCode: response.statusCode,
        );
      }
      final decoded = response.decodeJsonMap();
      final trackingRaw = decoded['tracking'];
      if (trackingRaw is Map<String, dynamic>) {
        return LiveDeliveryTracking.fromJson(trackingRaw);
      }
      return LiveDeliveryTracking.fromJson(decoded);
    } on AuthApiException {
      rethrow;
    } catch (_) {
      throw const AuthApiException(
        code: 'NETWORK_UNAVAILABLE',
        message: 'Suivi GPS indisponible pour le moment.',
      );
    }
  }

  @override
  Stream<LiveGpsPosition> watchLivePositions({
    required String accessToken,
    required String deliveryId,
  }) {
    return openLiveTrackingSocket(
      baseUrl: _baseUrl,
      accessToken: accessToken,
      deliveryId: deliveryId,
      timeout: _timeout,
      pollFallback: () => getTracking(accessToken: accessToken, deliveryId: deliveryId),
    );
  }
}
