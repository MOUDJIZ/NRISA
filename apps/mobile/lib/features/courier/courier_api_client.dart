import 'dart:async';
import 'dart:convert';

import '../../core/config/app_config.dart';
import '../../core/network/nrisa_http.dart';
import '../auth/auth_models.dart';
import 'courier_models.dart';

abstract class CourierApiClient {
  Future<CourierStatus> getStatus({required String accessToken});

  Future<CourierEarningsSummary> getEarnings({required String accessToken});

  Future<CourierStatus> setAvailability({
    required String accessToken,
    required bool isOnline,
    double? latitude,
    double? longitude,
    String? vehicleType,
  });

  Future<NearbyDeliveriesResponse> listNearbyDeliveries({
    required String accessToken,
    double? latitude,
    double? longitude,
  });

  Future<ActiveCourierDelivery?> getActiveDelivery({required String accessToken});

  Future<ActiveCourierDelivery> acceptDelivery({
    required String accessToken,
    required String deliveryId,
    double? latitude,
    double? longitude,
  });

  Future<void> declineDelivery({
    required String accessToken,
    required String deliveryId,
    String? reason,
  });

  Future<LiveGpsPosition> pushDeliveryLocation({
    required String accessToken,
    required String deliveryId,
    required double latitude,
    required double longitude,
    double? heading,
    double? speedKmh,
    double? accuracyMeters,
  });

  Future<ActiveCourierDelivery> markDeliveryPickedUp({
    required String accessToken,
    required String deliveryId,
    String? note,
  });

  Future<ActiveCourierDelivery> markDeliveryEnRoute({
    required String accessToken,
    required String deliveryId,
    String? note,
  });

  Future<ActiveCourierDelivery> markDeliveryArrived({
    required String accessToken,
    required String deliveryId,
  });

  Future<CompletedDeliveryResult> completeDeliveryWithCode({
    required String accessToken,
    required String deliveryId,
    required String handoffCode,
  });

  Future<CourierIncidentOutcome> reportClientAbsent({
    required String accessToken,
    required String deliveryId,
    required String note,
  });

  Future<CourierIncidentOutcome> cancelActiveDelivery({
    required String accessToken,
    required String deliveryId,
    required String reason,
  });
}

class HttpCourierApiClient implements CourierApiClient {
  HttpCourierApiClient({
    String? baseUrl,
    NrisaHttpTransport? transport,
    Duration? timeout,
  })  : _baseUrl = (baseUrl ?? AppConfig.apiBaseUrl).replaceAll(RegExp(r'/+$'), ''),
        _transport = transport ?? NrisaHttpTransport(),
        _timeout = timeout ?? const Duration(seconds: 20);

  final String _baseUrl;
  final NrisaHttpTransport _transport;
  final Duration _timeout;

  Uri _uri(String path, [Map<String, String>? query]) {
    final base = Uri.parse('$_baseUrl$path');
    return query == null || query.isEmpty ? base : base.replace(queryParameters: query);
  }

  AuthApiException _parseError(int statusCode, String rawBody) {
    if (rawBody.trim().isNotEmpty) {
      try {
        final decoded = jsonDecode(rawBody);
        if (decoded is Map<String, dynamic> && decoded['error'] is Map<String, dynamic>) {
          final err = decoded['error'] as Map<String, dynamic>;
          return AuthApiException(
            code: (err['code'] as String?) ?? 'HTTP_$statusCode',
            message: (err['message'] as String?) ?? 'Erreur espace livreur.',
            statusCode: statusCode,
          );
        }
      } catch (_) {
        // Corps non JSON
      }
    }
    return AuthApiException(
      code: 'HTTP_$statusCode',
      message: 'Impossible de contacter le service livreur pour le moment.',
      statusCode: statusCode,
    );
  }

  Future<Map<String, dynamic>> _sendJson({
    required String method,
    required String path,
    required String accessToken,
    Map<String, String>? query,
    Map<String, dynamic>? body,
  }) async {
    try {
      final response = await _transport.send(
        method: method,
        uri: _uri(path, query),
        headers: {'Authorization': 'Bearer $accessToken'},
        jsonBody: body,
        timeout: _timeout,
      );
      if (response.statusCode < 200 || response.statusCode >= 300) {
        throw _parseError(response.statusCode, response.body);
      }
      if (response.body.trim().isEmpty) return const {};
      final decoded = jsonDecode(response.body);
      return decoded is Map<String, dynamic> ? decoded : const {};
    } on AuthApiException {
      rethrow;
    } on NrisaNetworkException catch (e) {
      throw AuthApiException(
        code: e.isTimeout ? 'REQUEST_TIMEOUT' : 'NETWORK_UNAVAILABLE',
        message: e.message,
      );
    }
  }

  @override
  Future<CourierStatus> getStatus({required String accessToken}) async {
    final json = await _sendJson(
      method: 'GET',
      path: '/v1/courier/status',
      accessToken: accessToken,
    );
    return CourierStatus.fromJson((json['courier'] as Map<String, dynamic>?) ?? json);
  }

  @override
  Future<CourierEarningsSummary> getEarnings({required String accessToken}) async {
    final json = await _sendJson(
      method: 'GET',
      path: '/v1/courier/earnings',
      accessToken: accessToken,
    );
    return CourierEarningsSummary.fromJson(json);
  }

  @override
  Future<CourierStatus> setAvailability({
    required String accessToken,
    required bool isOnline,
    double? latitude,
    double? longitude,
    String? vehicleType,
  }) async {
    final json = await _sendJson(
      method: 'PATCH',
      path: '/v1/courier/availability',
      accessToken: accessToken,
      body: {
        'isOnline': isOnline,
        'latitude': ?latitude,
        'longitude': ?longitude,
        'vehicleType': ?vehicleType,
      },
    );
    return CourierStatus.fromJson((json['courier'] as Map<String, dynamic>?) ?? json);
  }

  @override
  Future<NearbyDeliveriesResponse> listNearbyDeliveries({
    required String accessToken,
    double? latitude,
    double? longitude,
  }) async {
    final query = <String, String>{};
    if (latitude != null) query['lat'] = latitude.toString();
    if (longitude != null) query['lng'] = longitude.toString();

    final json = await _sendJson(
      method: 'GET',
      path: '/v1/courier/deliveries/nearby',
      accessToken: accessToken,
      query: query,
    );
    return NearbyDeliveriesResponse.fromJson(json);
  }

  @override
  Future<ActiveCourierDelivery?> getActiveDelivery({required String accessToken}) async {
    final json = await _sendJson(
      method: 'GET',
      path: '/v1/courier/deliveries/active',
      accessToken: accessToken,
    );
    final raw = json['delivery'];
    if (raw is Map<String, dynamic>) {
      return ActiveCourierDelivery.fromJson(raw);
    }
    return null;
  }

  @override
  Future<ActiveCourierDelivery> acceptDelivery({
    required String accessToken,
    required String deliveryId,
    double? latitude,
    double? longitude,
  }) async {
    final json = await _sendJson(
      method: 'POST',
      path: '/v1/courier/deliveries/${Uri.encodeComponent(deliveryId)}/accept',
      accessToken: accessToken,
      body: {
        'latitude': ?latitude,
        'longitude': ?longitude,
      },
    );
    final raw = json['delivery'];
    if (raw is Map<String, dynamic>) {
      return ActiveCourierDelivery.fromJson(raw);
    }
    return ActiveCourierDelivery.fromJson(json);
  }

  @override
  Future<void> declineDelivery({
    required String accessToken,
    required String deliveryId,
    String? reason,
  }) async {
    await _sendJson(
      method: 'POST',
      path: '/v1/courier/deliveries/${Uri.encodeComponent(deliveryId)}/decline',
      accessToken: accessToken,
      body: {
        'reason': ?reason,
      },
    );
  }

  @override
  Future<LiveGpsPosition> pushDeliveryLocation({
    required String accessToken,
    required String deliveryId,
    required double latitude,
    required double longitude,
    double? heading,
    double? speedKmh,
    double? accuracyMeters,
  }) async {
    final json = await _sendJson(
      method: 'POST',
      path: '/v1/courier/deliveries/${Uri.encodeComponent(deliveryId)}/location',
      accessToken: accessToken,
      body: {
        'latitude': latitude,
        'longitude': longitude,
        'heading': ?heading,
        'speedKmh': ?speedKmh,
        'accuracyMeters': ?accuracyMeters,
      },
    );
    final raw = json['position'];
    if (raw is Map<String, dynamic>) {
      return LiveGpsPosition.fromJson(raw);
    }
    return LiveGpsPosition.fromJson(json);
  }

  @override
  Future<ActiveCourierDelivery> markDeliveryPickedUp({
    required String accessToken,
    required String deliveryId,
    String? note,
  }) async {
    final json = await _sendJson(
      method: 'POST',
      path: '/v1/courier/deliveries/${Uri.encodeComponent(deliveryId)}/pickup',
      accessToken: accessToken,
      body: {'note': ?note},
    );
    final raw = json['delivery'];
    return ActiveCourierDelivery.fromJson(raw is Map<String, dynamic> ? raw : json);
  }

  @override
  Future<ActiveCourierDelivery> markDeliveryEnRoute({
    required String accessToken,
    required String deliveryId,
    String? note,
  }) async {
    final json = await _sendJson(
      method: 'POST',
      path: '/v1/courier/deliveries/${Uri.encodeComponent(deliveryId)}/en-route',
      accessToken: accessToken,
      body: {'note': ?note},
    );
    final raw = json['delivery'];
    return ActiveCourierDelivery.fromJson(raw is Map<String, dynamic> ? raw : json);
  }

  @override
  Future<ActiveCourierDelivery> markDeliveryArrived({
    required String accessToken,
    required String deliveryId,
  }) async {
    final json = await _sendJson(
      method: 'POST',
      path: '/v1/courier/deliveries/${Uri.encodeComponent(deliveryId)}/arrived',
      accessToken: accessToken,
    );
    final raw = json['delivery'];
    return ActiveCourierDelivery.fromJson(raw is Map<String, dynamic> ? raw : json);
  }

  @override
  Future<CompletedDeliveryResult> completeDeliveryWithCode({
    required String accessToken,
    required String deliveryId,
    required String handoffCode,
  }) async {
    final json = await _sendJson(
      method: 'POST',
      path: '/v1/courier/deliveries/${Uri.encodeComponent(deliveryId)}/complete',
      accessToken: accessToken,
      body: {'handoffCode': handoffCode},
    );
    final raw = json['completion'];
    return CompletedDeliveryResult.fromJson(raw is Map<String, dynamic> ? raw : json);
  }

  @override
  Future<CourierIncidentOutcome> reportClientAbsent({
    required String accessToken,
    required String deliveryId,
    required String note,
  }) async {
    final json = await _sendJson(
      method: 'POST',
      path: '/v1/courier/deliveries/${Uri.encodeComponent(deliveryId)}/client-absent',
      accessToken: accessToken,
      body: {'note': note},
    );
    return CourierIncidentOutcome.fromJson(json);
  }

  @override
  Future<CourierIncidentOutcome> cancelActiveDelivery({
    required String accessToken,
    required String deliveryId,
    required String reason,
  }) async {
    final json = await _sendJson(
      method: 'POST',
      path: '/v1/courier/deliveries/${Uri.encodeComponent(deliveryId)}/cancel',
      accessToken: accessToken,
      body: {'reason': reason},
    );
    return CourierIncidentOutcome.fromJson(json);
  }
}
