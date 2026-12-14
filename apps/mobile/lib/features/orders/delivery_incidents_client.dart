import 'dart:async';
import 'dart:convert';

import '../../core/config/app_config.dart';
import '../../core/network/nrisa_http.dart';
import '../auth/auth_models.dart';

class DeliveryDisputeSummary {
  const DeliveryDisputeSummary({
    required this.id,
    required this.orderId,
    required this.category,
    required this.reason,
    required this.status,
  });

  final String id;
  final String orderId;
  final String category;
  final String reason;
  final String status;

  factory DeliveryDisputeSummary.fromJson(Map<String, dynamic> json) {
    return DeliveryDisputeSummary(
      id: (json['id'] as String?) ?? '',
      orderId: (json['orderId'] as String?) ?? '',
      category: (json['category'] as String?) ?? 'other',
      reason: (json['reason'] as String?) ?? '',
      status: (json['status'] as String?) ?? 'open',
    );
  }
}

abstract class DeliveryIncidentsClient {
  Future<void> retryDeliverySearch({
    required String accessToken,
    required String deliveryId,
  });

  Future<DeliveryDisputeSummary> openDispute({
    required String accessToken,
    required String deliveryId,
    required String category,
    required String reason,
  });
}

class HttpDeliveryIncidentsClient implements DeliveryIncidentsClient {
  HttpDeliveryIncidentsClient({
    String? baseUrl,
    NrisaHttpTransport? transport,
    Duration? timeout,
  })  : _baseUrl = (baseUrl ?? AppConfig.apiBaseUrl).replaceAll(RegExp(r'/+$'), ''),
        _transport = transport ?? NrisaHttpTransport(),
        _timeout = timeout ?? const Duration(seconds: 20);

  final String _baseUrl;
  final NrisaHttpTransport _transport;
  final Duration _timeout;

  Future<Map<String, dynamic>> _postJson({
    required String path,
    required String accessToken,
    Map<String, dynamic>? body,
  }) async {
    try {
      final response = await _transport.send(
        method: 'POST',
        uri: Uri.parse('$_baseUrl$path'),
        headers: {'Authorization': 'Bearer $accessToken'},
        jsonBody: body,
        timeout: _timeout,
      );
      if (response.statusCode < 200 || response.statusCode >= 300) {
        var code = 'HTTP_${response.statusCode}';
        var message = 'Action impossible pour le moment.';
        try {
          final decoded = jsonDecode(response.body);
          if (decoded is Map<String, dynamic> && decoded['error'] is Map<String, dynamic>) {
            final err = decoded['error'] as Map<String, dynamic>;
            code = (err['code'] as String?) ?? code;
            message = (err['message'] as String?) ?? message;
          }
        } catch (_) {}
        throw AuthApiException(code: code, message: message, statusCode: response.statusCode);
      }
      if (response.body.trim().isEmpty) return const {};
      final decoded = jsonDecode(response.body);
      return decoded is Map<String, dynamic> ? decoded : const {};
    } on AuthApiException {
      rethrow;
    } catch (_) {
      throw const AuthApiException(
        code: 'NETWORK_UNAVAILABLE',
        message: 'Connexion réseau indisponible.',
      );
    }
  }

  @override
  Future<void> retryDeliverySearch({
    required String accessToken,
    required String deliveryId,
  }) async {
    await _postJson(
      path: '/v1/deliveries/${Uri.encodeComponent(deliveryId)}/retry-search',
      accessToken: accessToken,
    );
  }

  @override
  Future<DeliveryDisputeSummary> openDispute({
    required String accessToken,
    required String deliveryId,
    required String category,
    required String reason,
  }) async {
    final json = await _postJson(
      path: '/v1/deliveries/${Uri.encodeComponent(deliveryId)}/disputes',
      accessToken: accessToken,
      body: {'category': category, 'reason': reason},
    );
    final raw = json['dispute'];
    return DeliveryDisputeSummary.fromJson(raw is Map<String, dynamic> ? raw : json);
  }
}
