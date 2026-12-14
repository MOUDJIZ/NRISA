import 'dart:async';
import 'dart:convert';

import '../../core/config/app_config.dart';
import '../../core/network/nrisa_http.dart';
import '../auth/auth_models.dart';
import 'seller_settings_models.dart';

abstract class SellerSettingsApiClient {
  Future<SellerSettingsData> getSettings({required String accessToken});

  Future<SellerSettingsData> updateSettings({
    required String accessToken,
    SellerPayoutSettings? payout,
    SellerSalesPreferences? salesPreferences,
  });
}

class HttpSellerSettingsApiClient implements SellerSettingsApiClient {
  HttpSellerSettingsApiClient({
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
              message: (error['message'] as String?) ??
                  'Erreur lors de la sauvegarde des paramètres vendeur.',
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
      message: 'Impossible de mettre à jour vos paramètres vendeur pour le moment.',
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
  Future<SellerSettingsData> getSettings({required String accessToken}) async {
    final json = await _sendJson(
      method: 'GET',
      path: '/v1/seller/settings',
      accessToken: accessToken,
    );
    return SellerSettingsData.fromJson(json);
  }

  @override
  Future<SellerSettingsData> updateSettings({
    required String accessToken,
    SellerPayoutSettings? payout,
    SellerSalesPreferences? salesPreferences,
  }) async {
    final payload = <String, dynamic>{};
    if (payout != null) payload['payout'] = payout.toJson();
    if (salesPreferences != null) payload['salesPreferences'] = salesPreferences.toJson();

    final json = await _sendJson(
      method: 'PATCH',
      path: '/v1/seller/settings',
      accessToken: accessToken,
      body: payload,
    );
    return SellerSettingsData.fromJson(json);
  }
}
