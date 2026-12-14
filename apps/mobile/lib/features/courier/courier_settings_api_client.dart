import 'dart:async';
import 'dart:convert';

import '../../core/config/app_config.dart';
import '../../core/network/nrisa_http.dart';
import '../auth/auth_models.dart';
import 'courier_settings_models.dart';

abstract class CourierSettingsApiClient {
  Future<CourierSettingsData> getSettings({required String accessToken});

  Future<CourierSettingsData> updateSettings({
    required String accessToken,
    CourierAvailabilitySettings? availability,
    CourierZoneSettings? zone,
    CourierPayoutSettings? payout,
  });
}

class HttpCourierSettingsApiClient implements CourierSettingsApiClient {
  HttpCourierSettingsApiClient({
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
                  'Erreur lors de la sauvegarde des paramètres livreur.',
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
      message: 'Impossible de mettre à jour vos paramètres livreur pour le moment.',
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
  Future<CourierSettingsData> getSettings({required String accessToken}) async {
    final json = await _sendJson(
      method: 'GET',
      path: '/v1/courier/settings',
      accessToken: accessToken,
    );
    return CourierSettingsData.fromJson(json);
  }

  @override
  Future<CourierSettingsData> updateSettings({
    required String accessToken,
    CourierAvailabilitySettings? availability,
    CourierZoneSettings? zone,
    CourierPayoutSettings? payout,
  }) async {
    final payload = <String, dynamic>{};
    if (availability != null) payload['availability'] = availability.toJson();
    if (zone != null) payload['zone'] = zone.toJson();
    if (payout != null) payload['payout'] = payout.toJson();

    final json = await _sendJson(
      method: 'PATCH',
      path: '/v1/courier/settings',
      accessToken: accessToken,
      body: payload,
    );
    return CourierSettingsData.fromJson(json);
  }
}
