import 'dart:async';
import 'dart:convert';

import '../../core/config/app_config.dart';
import '../../core/network/nrisa_http.dart';
import '../auth/auth_models.dart';
import 'user_settings_models.dart';

abstract class UserSettingsApiClient {
  Future<UserSettingsData> getSettings({required String accessToken});

  Future<UserProfileInfo> updateProfile({
    required String accessToken,
    String? fullName,
    String? email,
    bool clearEmail = false,
    String? preferredLocale,
  });

  Future<UserPreferences> updatePreferences({
    required String accessToken,
    AppearanceMode? appearanceMode,
    UserNotificationPreferences? notifications,
  });

  Future<AccountDeletionResult> deleteAccount({
    required String accessToken,
    required String currentPassword,
    required String confirmation,
    String? reason,
  });
}

class HttpUserSettingsApiClient implements UserSettingsApiClient {
  HttpUserSettingsApiClient({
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
              message: (error['message'] as String?) ?? 'Erreur lors de la mise à jour.',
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
      message: 'Impossible de traiter les paramètres du compte pour le moment.',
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
  Future<UserSettingsData> getSettings({required String accessToken}) async {
    final json = await _sendJson(
      method: 'GET',
      path: '/v1/account/settings',
      accessToken: accessToken,
    );
    return UserSettingsData.fromJson(json);
  }

  @override
  Future<UserProfileInfo> updateProfile({
    required String accessToken,
    String? fullName,
    String? email,
    bool clearEmail = false,
    String? preferredLocale,
  }) async {
    final payload = <String, dynamic>{};
    if (fullName != null) payload['fullName'] = fullName;
    if (clearEmail) {
      payload['email'] = null;
    } else if (email != null) {
      payload['email'] = email;
    }
    if (preferredLocale != null) payload['preferredLocale'] = preferredLocale;

    final json = await _sendJson(
      method: 'PATCH',
      path: '/v1/account/profile',
      accessToken: accessToken,
      body: payload,
    );
    return UserProfileInfo.fromJson(
      (json['profile'] as Map<String, dynamic>?) ?? json,
    );
  }

  @override
  Future<UserPreferences> updatePreferences({
    required String accessToken,
    AppearanceMode? appearanceMode,
    UserNotificationPreferences? notifications,
  }) async {
    final payload = <String, dynamic>{};
    if (appearanceMode != null) payload['appearanceMode'] = appearanceMode.apiValue;
    if (notifications != null) payload['notifications'] = notifications.toJson();

    final json = await _sendJson(
      method: 'PATCH',
      path: '/v1/account/preferences',
      accessToken: accessToken,
      body: payload,
    );
    return UserPreferences.fromJson(
      (json['preferences'] as Map<String, dynamic>?) ?? json,
    );
  }

  @override
  Future<AccountDeletionResult> deleteAccount({
    required String accessToken,
    required String currentPassword,
    required String confirmation,
    String? reason,
  }) async {
    final payload = <String, dynamic>{
      'currentPassword': currentPassword,
      'confirmation': confirmation,
      if (reason != null && reason.trim().isNotEmpty) 'reason': reason.trim(),
    };

    final json = await _sendJson(
      method: 'POST',
      path: '/v1/account/delete',
      accessToken: accessToken,
      body: payload,
    );
    return AccountDeletionResult.fromJson(json);
  }
}
