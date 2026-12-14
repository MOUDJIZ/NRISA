import 'dart:async';
import 'dart:convert';

import '../../core/config/app_config.dart';
import '../../core/network/nrisa_http.dart';
import '../auth/auth_models.dart';
import 'delivery_address_models.dart';

abstract class DeliveryAddressApiClient {
  Future<DeliveryAddressesCatalog> listAddresses({required String accessToken});

  Future<DeliveryAddress> createAddress({
    required String accessToken,
    required DeliveryAddressDraft draft,
  });

  Future<DeliveryAddress> updateAddress({
    required String accessToken,
    required String addressId,
    required DeliveryAddressDraft draft,
  });

  Future<DeliveryAddress> setDefaultAddress({
    required String accessToken,
    required String addressId,
  });

  Future<void> deleteAddress({
    required String accessToken,
    required String addressId,
  });

  Future<ResolvedMapPin> resolveMapPin({
    required String accessToken,
    required double latitude,
    required double longitude,
    String? countryCode,
  });
}

class HttpDeliveryAddressApiClient implements DeliveryAddressApiClient {
  HttpDeliveryAddressApiClient({
    String? baseUrl,
    NrisaHttpTransport? transport,
    Duration? timeout,
  })  : _baseUrl = (baseUrl ?? AppConfig.apiBaseUrl).replaceAll(RegExp(r'/+$'), ''),
        _transport = transport ?? NrisaHttpTransport(),
        _timeout = timeout ?? const Duration(seconds: 20);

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
              message: (error['message'] as String?) ?? 'Impossible de traiter cette adresse.',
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
      message: 'Impossible de traiter votre adresse de livraison pour le moment.',
      statusCode: statusCode,
    );
  }

  Future<Map<String, dynamic>> _sendJson({
    required String method,
    required String path,
    required String accessToken,
    Map<String, dynamic>? body,
  }) async {
    try {
      final response = await _transport.send(
        method: method,
        uri: _uri(path),
        headers: {'Authorization': 'Bearer $accessToken'},
        jsonBody: body,
        timeout: _timeout,
      );

      if (response.statusCode < 200 || response.statusCode >= 300) {
        throw _parseError(response.statusCode, response.body);
      }

      if (response.body.trim().isEmpty) {
        return const {};
      }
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
  Future<DeliveryAddressesCatalog> listAddresses({required String accessToken}) async {
    final json = await _sendJson(
      method: 'GET',
      path: '/v1/delivery-addresses',
      accessToken: accessToken,
    );
    return DeliveryAddressesCatalog.fromJson(json);
  }

  @override
  Future<DeliveryAddress> createAddress({
    required String accessToken,
    required DeliveryAddressDraft draft,
  }) async {
    final json = await _sendJson(
      method: 'POST',
      path: '/v1/delivery-addresses',
      accessToken: accessToken,
      body: draft.toJson(),
    );
    return DeliveryAddress.fromJson(
      (json['address'] as Map<String, dynamic>?) ?? json,
    );
  }

  @override
  Future<DeliveryAddress> updateAddress({
    required String accessToken,
    required String addressId,
    required DeliveryAddressDraft draft,
  }) async {
    final json = await _sendJson(
      method: 'PUT',
      path: '/v1/delivery-addresses/${Uri.encodeComponent(addressId)}',
      accessToken: accessToken,
      body: draft.toJson(),
    );
    return DeliveryAddress.fromJson(
      (json['address'] as Map<String, dynamic>?) ?? json,
    );
  }

  @override
  Future<DeliveryAddress> setDefaultAddress({
    required String accessToken,
    required String addressId,
  }) async {
    final json = await _sendJson(
      method: 'PATCH',
      path: '/v1/delivery-addresses/${Uri.encodeComponent(addressId)}/default',
      accessToken: accessToken,
    );
    return DeliveryAddress.fromJson(
      (json['address'] as Map<String, dynamic>?) ?? json,
    );
  }

  @override
  Future<void> deleteAddress({
    required String accessToken,
    required String addressId,
  }) async {
    await _sendJson(
      method: 'DELETE',
      path: '/v1/delivery-addresses/${Uri.encodeComponent(addressId)}',
      accessToken: accessToken,
    );
  }

  @override
  Future<ResolvedMapPin> resolveMapPin({
    required String accessToken,
    required double latitude,
    required double longitude,
    String? countryCode,
  }) async {
    final json = await _sendJson(
      method: 'POST',
      path: '/v1/delivery-addresses/resolve-pin',
      accessToken: accessToken,
      body: {
        'latitude': latitude,
        'longitude': longitude,
        if (countryCode != null && countryCode.isNotEmpty) 'countryCode': countryCode,
      },
    );
    return ResolvedMapPin.fromJson(
      (json['resolved'] as Map<String, dynamic>?) ?? json,
    );
  }
}
