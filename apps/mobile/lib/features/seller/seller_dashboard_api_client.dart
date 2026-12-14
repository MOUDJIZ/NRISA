import 'dart:async';
import 'dart:convert';

import '../../core/config/app_config.dart';
import '../../core/network/nrisa_http.dart';
import '../auth/auth_models.dart';
import 'seller_dashboard_models.dart';

abstract class SellerDashboardApiClient {
  Future<SellerDashboardSnapshot> fetchDashboard({
    required String accessToken,
    SellerDashboardPeriod period = SellerDashboardPeriod.days30,
  });

  Future<void> markOrderReady({
    required String accessToken,
    required String orderId,
    String? note,
  }) async {}
}

class HttpSellerDashboardApiClient implements SellerDashboardApiClient {
  HttpSellerDashboardApiClient({String? baseUrl, NrisaHttpTransport? transport})
      : _baseUrl = baseUrl ?? AppConfig.apiBaseUrl,
        _transport = transport ?? NrisaHttpTransport();

  final String _baseUrl;
  final NrisaHttpTransport _transport;

  @override
  Future<SellerDashboardSnapshot> fetchDashboard({
    required String accessToken,
    SellerDashboardPeriod period = SellerDashboardPeriod.days30,
  }) async {
    final uri = Uri.parse('$_baseUrl/v1/seller/dashboard').replace(
      queryParameters: {'period': period.wireValue},
    );
    try {
      final response = await _transport.send(
        method: 'GET',
        uri: uri,
        headers: {'Authorization': 'Bearer $accessToken'},
        timeout: const Duration(seconds: 15),
      );
      final dynamic decoded =
          response.body.trim().isEmpty ? null : jsonDecode(response.body);

      if (response.statusCode >= 200 && response.statusCode < 300) {
        if (decoded is Map<String, dynamic>) {
          return SellerDashboardSnapshot.fromJson(decoded);
        }
        throw AuthApiException(
          code: 'INVALID_RESPONSE',
          message: 'Réponse serveur inattendue.',
          statusCode: response.statusCode,
        );
      }

      if (decoded is Map<String, dynamic> && decoded['error'] is Map<String, dynamic>) {
        final err = decoded['error'] as Map<String, dynamic>;
        throw AuthApiException(
          code: (err['code'] as String?) ?? 'SELLER_DASHBOARD_ERROR',
          message: (err['message'] as String?) ?? 'Impossible de charger le tableau de bord.',
          statusCode: response.statusCode,
        );
      }

      throw AuthApiException(
        code: 'SELLER_DASHBOARD_ERROR',
        message: 'Impossible de charger le tableau de bord.',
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

  @override
  Future<void> markOrderReady({
    required String accessToken,
    required String orderId,
    String? note,
  }) async {
    final uri = Uri.parse(
      '$_baseUrl/v1/seller/dashboard/orders/${Uri.encodeComponent(orderId)}/ready',
    );
    try {
      final response = await _transport.send(
        method: 'POST',
        uri: uri,
        headers: {'Authorization': 'Bearer $accessToken'},
        jsonBody: {if (note != null && note.isNotEmpty) 'note': note},
        timeout: const Duration(seconds: 15),
      );
      final dynamic decoded =
          response.body.trim().isEmpty ? null : jsonDecode(response.body);

      if (response.statusCode >= 200 && response.statusCode < 300) {
        return;
      }
      if (decoded is Map<String, dynamic> && decoded['error'] is Map<String, dynamic>) {
        final err = decoded['error'] as Map<String, dynamic>;
        throw AuthApiException(
          code: (err['code'] as String?) ?? 'ORDER_READY_ERROR',
          message: (err['message'] as String?) ?? 'Impossible de préparer cette commande.',
          statusCode: response.statusCode,
        );
      }
      throw AuthApiException(
        code: 'ORDER_READY_ERROR',
        message: 'Impossible de marquer la commande prête.',
        statusCode: response.statusCode,
      );
    } on AuthApiException {
      rethrow;
    } on NrisaNetworkException catch (e) {
      throw AuthApiException(
        code: e.isTimeout ? 'NETWORK_TIMEOUT' : 'NETWORK_UNAVAILABLE',
        message: e.message,
      );
    }
  }
}
