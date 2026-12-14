import 'dart:convert';

import '../../core/config/app_config.dart';
import '../../core/network/nrisa_http.dart';
import '../auth/auth_models.dart';
import 'cart_models.dart';

abstract class CartApiClient {
  Future<CartView> fetchCart({
    required String accessToken,
    String? deliveryAddressId,
  });

  Future<CartView> upsertItem({
    required String accessToken,
    required String documentId,
    required int quantity,
  });

  Future<CartView> removeItem({
    required String accessToken,
    required String documentId,
  });

  Future<CartView> clearCart({
    required String accessToken,
  });

  Future<CartCheckoutResult> checkout({
    required String accessToken,
    required String paymentMethod,
    required String deliveryAddressId,
    required String idempotencyKey,
    String? pin,
    String? phone,
  });
}

class HttpCartApiClient implements CartApiClient {
  HttpCartApiClient({String? baseUrl, NrisaHttpTransport? transport})
      : _baseUrl = (baseUrl ?? AppConfig.apiBaseUrl).replaceAll(RegExp(r'/+$'), ''),
        _transport = transport ?? NrisaHttpTransport();

  final String _baseUrl;
  final NrisaHttpTransport _transport;

  Future<Map<String, dynamic>> _requestJson({
    required String method,
    required Uri uri,
    required String accessToken,
    Map<String, dynamic>? jsonBody,
    Map<String, String>? extraHeaders,
  }) async {
    try {
      final headers = <String, String>{
        'Authorization': 'Bearer $accessToken',
        ...?extraHeaders,
      };
      final response = await _transport.send(
        method: method,
        uri: uri,
        headers: headers,
        jsonBody: jsonBody,
        timeout: const Duration(seconds: 20),
      );
      final dynamic decoded =
          response.body.trim().isEmpty ? null : jsonDecode(response.body);

      if (response.statusCode >= 200 && response.statusCode < 300) {
        if (decoded is Map<String, dynamic>) {
          return decoded;
        }
        return const <String, dynamic>{};
      }

      if (decoded is Map<String, dynamic> && decoded['error'] is Map<String, dynamic>) {
        final err = decoded['error'] as Map<String, dynamic>;
        throw AuthApiException(
          code: (err['code'] as String?) ?? 'CART_ERROR',
          message: (err['message'] as String?) ?? 'Impossible de mettre à jour le panier.',
          statusCode: response.statusCode,
        );
      }

      throw AuthApiException(
        code: 'CART_ERROR',
        message: 'Impossible de mettre à jour le panier.',
        statusCode: response.statusCode,
      );
    } on AuthApiException {
      rethrow;
    } on NrisaNetworkException catch (e) {
      throw AuthApiException(
        code: e.isTimeout ? 'NETWORK_TIMEOUT' : 'NETWORK_UNAVAILABLE',
        message: e.message,
      );
    } on FormatException {
      throw const AuthApiException(
        code: 'INVALID_RESPONSE',
        message: 'Réponse serveur inattendue.',
      );
    }
  }

  CartView _extractCart(Map<String, dynamic> data) {
    final cartMap = data['cart'] is Map<String, dynamic>
        ? data['cart'] as Map<String, dynamic>
        : const <String, dynamic>{};
    return CartView.fromJson(cartMap);
  }

  @override
  Future<CartView> fetchCart({
    required String accessToken,
    String? deliveryAddressId,
  }) async {
    final base = Uri.parse('$_baseUrl/v1/cart');
    final uri = deliveryAddressId != null && deliveryAddressId.trim().isNotEmpty
        ? base.replace(queryParameters: {'deliveryAddressId': deliveryAddressId.trim()})
        : base;
    final data = await _requestJson(method: 'GET', uri: uri, accessToken: accessToken);
    return _extractCart(data);
  }

  @override
  Future<CartView> upsertItem({
    required String accessToken,
    required String documentId,
    required int quantity,
  }) async {
    final uri = Uri.parse('$_baseUrl/v1/cart/items/${Uri.encodeComponent(documentId)}');
    final data = await _requestJson(
      method: 'PUT',
      uri: uri,
      accessToken: accessToken,
      jsonBody: {'quantity': quantity},
    );
    return _extractCart(data);
  }

  @override
  Future<CartView> removeItem({
    required String accessToken,
    required String documentId,
  }) async {
    final uri = Uri.parse('$_baseUrl/v1/cart/items/${Uri.encodeComponent(documentId)}');
    final data = await _requestJson(method: 'DELETE', uri: uri, accessToken: accessToken);
    return _extractCart(data);
  }

  @override
  Future<CartView> clearCart({required String accessToken}) async {
    final uri = Uri.parse('$_baseUrl/v1/cart');
    final data = await _requestJson(method: 'DELETE', uri: uri, accessToken: accessToken);
    return _extractCart(data);
  }

  @override
  Future<CartCheckoutResult> checkout({
    required String accessToken,
    required String paymentMethod,
    required String deliveryAddressId,
    required String idempotencyKey,
    String? pin,
    String? phone,
  }) async {
    final uri = Uri.parse('$_baseUrl/v1/cart/checkout');
    final payload = <String, dynamic>{
      'paymentMethod': paymentMethod,
      'deliveryAddressId': deliveryAddressId,
      if (pin != null && pin.trim().isNotEmpty) 'pin': pin.trim(),
      if (phone != null && phone.trim().isNotEmpty) 'phone': phone.trim(),
    };
    final data = await _requestJson(
      method: 'POST',
      uri: uri,
      accessToken: accessToken,
      jsonBody: payload,
      extraHeaders: {'Idempotency-Key': idempotencyKey},
    );
    return CartCheckoutResult.fromJson(data);
  }
}
