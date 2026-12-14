import 'dart:async';
import 'dart:convert';

import '../../core/config/app_config.dart';
import '../../core/network/nrisa_http.dart';
import '../auth/auth_models.dart';
import 'order_models.dart';

abstract class OrderApiClient {
  Future<OrderQuote> quoteOrder({
    required String accessToken,
    required String documentId,
    required int quantity,
    required String deliveryAddressId,
  });

  Future<CreateOrderResult> createOrder({
    required String accessToken,
    required String documentId,
    required int quantity,
    required String deliveryAddressId,
    required String paymentMethod,
    String? pin,
    String? phone,
    String? idempotencyKey,
  });

  Future<PhysicalOrder?> checkOrderPayment({
    required String accessToken,
    required String transactionId,
  });

  Future<List<PhysicalOrder>> listOrders({required String accessToken});

  Future<OrderTrackingDetail> getOrderDetail({
    required String accessToken,
    required String orderId,
  });

  Future<OrderCancellationResult> cancelOrder({
    required String accessToken,
    required String orderId,
    required String reason,
  });
}

class HttpOrderApiClient implements OrderApiClient {
  HttpOrderApiClient({
    String? baseUrl,
    NrisaHttpTransport? transport,
    Duration? timeout,
  })  : _baseUrl = (baseUrl ?? AppConfig.apiBaseUrl).replaceAll(RegExp(r'/+$'), ''),
        _transport = transport ?? NrisaHttpTransport(),
        _timeout = timeout ?? const Duration(seconds: 25);

  final String _baseUrl;
  final NrisaHttpTransport _transport;
  final Duration _timeout;

  Uri _uri(String path) => Uri.parse('$_baseUrl$path');

  AuthApiException _parseError(int statusCode, String rawBody) {
    if (rawBody.trim().isNotEmpty) {
      try {
        final decoded = jsonDecode(rawBody);
        if (decoded is Map<String, dynamic>) {
          final error = decoded['error'];
          if (error is Map<String, dynamic>) {
            return AuthApiException(
              code: (error['code'] as String?) ?? 'HTTP_$statusCode',
              message: (error['message'] as String?) ?? 'Erreur lors de la commande.',
              statusCode: statusCode,
            );
          }
        }
      } catch (_) {
        // Corps non JSON
      }
    }
    return AuthApiException(
      code: 'HTTP_$statusCode',
      message: 'Impossible de finaliser cette commande pour le moment.',
      statusCode: statusCode,
    );
  }

  Future<Map<String, dynamic>> _sendJson({
    required String method,
    required String path,
    required String accessToken,
    Map<String, dynamic>? body,
    String? idempotencyKey,
  }) async {
    try {
      final headers = <String, String>{
        'Authorization': 'Bearer $accessToken',
        if (idempotencyKey != null && idempotencyKey.isNotEmpty)
          'Idempotency-Key': idempotencyKey,
      };
      final response = await _transport.send(
        method: method,
        uri: _uri(path),
        headers: headers,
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
  Future<OrderQuote> quoteOrder({
    required String accessToken,
    required String documentId,
    required int quantity,
    required String deliveryAddressId,
  }) async {
    final json = await _sendJson(
      method: 'POST',
      path: '/v1/orders/quote',
      accessToken: accessToken,
      body: {
        'documentId': documentId,
        'quantity': quantity,
        'deliveryAddressId': deliveryAddressId,
      },
    );
    return OrderQuote.fromJson((json['quote'] as Map<String, dynamic>?) ?? json);
  }

  @override
  Future<CreateOrderResult> createOrder({
    required String accessToken,
    required String documentId,
    required int quantity,
    required String deliveryAddressId,
    required String paymentMethod,
    String? pin,
    String? phone,
    String? idempotencyKey,
  }) async {
    final json = await _sendJson(
      method: 'POST',
      path: '/v1/orders',
      accessToken: accessToken,
      idempotencyKey: idempotencyKey,
      body: {
        'documentId': documentId,
        'quantity': quantity,
        'deliveryAddressId': deliveryAddressId,
        'paymentMethod': paymentMethod,
        if (pin != null && pin.isNotEmpty) 'pin': pin,
        if (phone != null && phone.isNotEmpty) 'phone': phone,
      },
    );
    return CreateOrderResult.fromJson(json);
  }

  @override
  Future<PhysicalOrder?> checkOrderPayment({
    required String accessToken,
    required String transactionId,
  }) async {
    final json = await _sendJson(
      method: 'GET',
      path: '/v1/orders/payments/${Uri.encodeComponent(transactionId)}',
      accessToken: accessToken,
    );
    final orderJson = json['order'];
    if (orderJson is Map<String, dynamic>) {
      return PhysicalOrder.fromJson(orderJson);
    }
    return null;
  }

  @override
  Future<List<PhysicalOrder>> listOrders({required String accessToken}) async {
    final json = await _sendJson(
      method: 'GET',
      path: '/v1/orders',
      accessToken: accessToken,
    );
    final list = (json['orders'] as List<dynamic>?) ?? const [];
    return list.whereType<Map<String, dynamic>>().map(PhysicalOrder.fromJson).toList();
  }

  @override
  Future<OrderTrackingDetail> getOrderDetail({
    required String accessToken,
    required String orderId,
  }) async {
    final json = await _sendJson(
      method: 'GET',
      path: '/v1/orders/${Uri.encodeComponent(orderId)}',
      accessToken: accessToken,
    );
    return OrderTrackingDetail.fromJson(json);
  }

  @override
  Future<OrderCancellationResult> cancelOrder({
    required String accessToken,
    required String orderId,
    required String reason,
  }) async {
    final json = await _sendJson(
      method: 'POST',
      path: '/v1/orders/${Uri.encodeComponent(orderId)}/cancel',
      accessToken: accessToken,
      body: {'reason': reason},
    );
    return OrderCancellationResult.fromJson(
      (json['cancellation'] as Map<String, dynamic>?) ?? json,
    );
  }
}
