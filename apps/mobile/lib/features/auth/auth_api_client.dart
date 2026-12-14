import 'dart:async';
import 'dart:convert';

import '../../core/config/app_config.dart';
import '../../core/network/nrisa_http.dart';
import 'app_integrity_service.dart';
import 'auth_models.dart';

abstract class AuthApiClient {
  Future<AuthSession> login({
    required String identifier,
    required String password,
    String? deviceLabel,
    String? deviceId,
  });

  Future<RegisterChallenge> register({
    required String fullName,
    required String phone,
    String? email,
    required String password,
    required bool acceptTerms,
    String? turnstileToken,
    String? deviceId,
  });

  Future<AuthSession> verifyPhone({
    required String phone,
    required String code,
    String? deviceLabel,
    String? deviceId,
  });

  Future<RegisterChallenge> resendOtp({
    required String phone,
    String purpose = 'register',
    String? deviceId,
  });

  Future<AuthSession> refresh({
    required String refreshToken,
    String? deviceLabel,
    String? deviceId,
  });

  Future<void> logout({String? refreshToken});

  Future<void> reportDeviceIntegrity(DeviceIntegrityReport report);

  Future<ForgotPasswordChallenge> forgotPassword({
    required String identifier,
    String? turnstileToken,
    String? deviceId,
  });

  Future<void> resetPassword({
    required String identifier,
    required String code,
    required String newPassword,
    String? deviceId,
  });

  Future<void> changePassword({
    required String accessToken,
    required String currentPassword,
    required String newPassword,
    String? deviceId,
  });

  Future<List<ConnectedDevice>> listDevices({required String accessToken});

  Future<void> revokeDevice({
    required String accessToken,
    required String family,
  });

  Future<int> logoutOtherDevices({required String accessToken});

  Future<List<SecurityAlert>> listSecurityAlerts({required String accessToken});
}

abstract class OtpChannelAwareAuthClient implements AuthApiClient {
  Future<OtpChannelConfig> fetchOtpChannelConfig();

  Future<RegisterChallenge> registerWithChannel({
    required String fullName,
    String? phone,
    String? email,
    required String otpChannel,
    required String password,
    required bool acceptTerms,
    String? turnstileToken,
    String? deviceId,
  });

  Future<AuthSession> verifyRegistrationOtp({
    required String target,
    required String otpChannel,
    required String code,
    String? deviceLabel,
    String? deviceId,
  });

  Future<RegisterChallenge> resendRegistrationOtp({
    required String target,
    required String otpChannel,
    String purpose = 'register',
    String? deviceId,
  });
}

class HttpAuthApiClient implements AuthApiClient, OtpChannelAwareAuthClient {
  HttpAuthApiClient({String? baseUrl, NrisaHttpTransport? transport})
      : _baseUrl = baseUrl ?? AppConfig.apiBaseUrl,
        _transport = transport ?? NrisaHttpTransport();

  final String _baseUrl;
  final NrisaHttpTransport _transport;

  Future<Map<String, dynamic>> _requestJson(
    String method,
    String path, {
    Map<String, dynamic>? payload,
    String? accessToken,
    String? deviceId,
  }) async {
    try {
      final uri = Uri.parse('$_baseUrl$path');
      final headers = <String, String>{};
      if (accessToken != null && accessToken.isNotEmpty) {
        headers['Authorization'] = 'Bearer $accessToken';
      }
      if (deviceId != null && deviceId.isNotEmpty) {
        headers['X-Device-Id'] = deviceId;
      }

      final response = await _transport.send(
        method: method,
        uri: uri,
        headers: headers,
        jsonBody: payload,
        timeout: const Duration(seconds: 15),
      );
      final dynamic decoded =
          response.body.trim().isEmpty ? null : jsonDecode(response.body);

      if (response.statusCode >= 200 && response.statusCode < 300) {
        if (decoded is Map<String, dynamic>) {
          return decoded;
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
          code: (err['code'] as String?) ?? 'AUTH_ERROR',
          message: (err['message'] as String?) ?? 'Une erreur est survenue.',
          statusCode: response.statusCode,
        );
      }

      throw AuthApiException(
        code: 'AUTH_ERROR',
        message: 'Une erreur est survenue.',
        statusCode: response.statusCode,
      );
    } on AuthApiException {
      rethrow;
    } on NrisaNetworkException catch (e) {
      throw AuthApiException(
        code: e.isTimeout ? 'TIMEOUT' : 'NETWORK_ERROR',
        message: e.message,
      );
    } catch (_) {
      throw const AuthApiException(
        code: 'UNKNOWN_ERROR',
        message: 'Une erreur est survenue lors de la requête.',
      );
    }
  }

  @override
  Future<AuthSession> login({
    required String identifier,
    required String password,
    String? deviceLabel,
    String? deviceId,
  }) async {
    final data = await _requestJson(
      'POST',
      '/v1/auth/login',
      payload: {
        'identifier': identifier,
        'password': password,
        if (deviceLabel != null && deviceLabel.isNotEmpty) 'deviceLabel': deviceLabel,
      },
      deviceId: deviceId,
    );
    return AuthSession.fromJson(data);
  }

  @override
  Future<RegisterChallenge> register({
    required String fullName,
    required String phone,
    String? email,
    required String password,
    required bool acceptTerms,
    String? turnstileToken,
    String? deviceId,
  }) async {
    final data = await _requestJson(
      'POST',
      '/v1/auth/register',
      payload: {
        'fullName': fullName,
        'phone': phone,
        if (email != null && email.trim().isNotEmpty) 'email': email.trim(),
        'password': password,
        'acceptTerms': acceptTerms,
        if (turnstileToken != null && turnstileToken.isNotEmpty) 'turnstileToken': turnstileToken,
      },
      deviceId: deviceId,
    );
    return RegisterChallenge.fromJson(data);
  }

  @override
  Future<AuthSession> verifyPhone({
    required String phone,
    required String code,
    String? deviceLabel,
    String? deviceId,
  }) async {
    final data = await _requestJson(
      'POST',
      '/v1/auth/verify-phone',
      payload: {
        'phone': phone,
        'code': code,
        if (deviceLabel != null && deviceLabel.isNotEmpty) 'deviceLabel': deviceLabel,
      },
      deviceId: deviceId,
    );
    return AuthSession.fromJson(data);
  }

  @override
  Future<OtpChannelConfig> fetchOtpChannelConfig() async {
    try {
      final data = await _requestJson('GET', '/v1/meta');
      return OtpChannelConfig.fromMetaJson(data);
    } catch (_) {
      return const OtpChannelConfig();
    }
  }

  @override
  Future<RegisterChallenge> registerWithChannel({
    required String fullName,
    String? phone,
    String? email,
    required String otpChannel,
    required String password,
    required bool acceptTerms,
    String? turnstileToken,
    String? deviceId,
  }) async {
    final data = await _requestJson(
      'POST',
      '/v1/auth/register',
      payload: {
        'fullName': fullName,
        if (phone != null && phone.trim().isNotEmpty) 'phone': phone.trim(),
        if (email != null && email.trim().isNotEmpty) 'email': email.trim(),
        'otpChannel': otpChannel,
        'password': password,
        'acceptTerms': acceptTerms,
        if (turnstileToken != null && turnstileToken.isNotEmpty) 'turnstileToken': turnstileToken,
      },
      deviceId: deviceId,
    );
    return RegisterChallenge.fromJson(data);
  }

  @override
  Future<AuthSession> verifyRegistrationOtp({
    required String target,
    required String otpChannel,
    required String code,
    String? deviceLabel,
    String? deviceId,
  }) async {
    final data = await _requestJson(
      'POST',
      '/v1/auth/verify-otp',
      payload: {
        'target': target,
        'otpChannel': otpChannel,
        if (otpChannel == 'email') 'email': target else 'phone': target,
        'code': code,
        if (deviceLabel != null && deviceLabel.isNotEmpty) 'deviceLabel': deviceLabel,
      },
      deviceId: deviceId,
    );
    return AuthSession.fromJson(data);
  }

  @override
  Future<RegisterChallenge> resendRegistrationOtp({
    required String target,
    required String otpChannel,
    String purpose = 'register',
    String? deviceId,
  }) async {
    final data = await _requestJson(
      'POST',
      '/v1/auth/resend-otp',
      payload: {
        'target': target,
        'otpChannel': otpChannel,
        if (otpChannel == 'email') 'email': target else 'phone': target,
        'purpose': purpose,
      },
      deviceId: deviceId,
    );
    return RegisterChallenge.fromJson(data);
  }

  @override
  Future<RegisterChallenge> resendOtp({
    required String phone,
    String purpose = 'register',
    String? deviceId,
  }) async {
    final data = await _requestJson(
      'POST',
      '/v1/auth/resend-otp',
      payload: {
        'phone': phone,
        'purpose': purpose,
      },
      deviceId: deviceId,
    );
    return RegisterChallenge.fromJson(data);
  }

  @override
  Future<AuthSession> refresh({
    required String refreshToken,
    String? deviceLabel,
    String? deviceId,
  }) async {
    final data = await _requestJson(
      'POST',
      '/v1/auth/refresh',
      payload: {
        'refreshToken': refreshToken,
        if (deviceLabel != null && deviceLabel.isNotEmpty) 'deviceLabel': deviceLabel,
      },
      deviceId: deviceId,
    );
    return AuthSession.fromJson(data);
  }

  @override
  Future<void> logout({String? refreshToken}) async {
    await _requestJson(
      'POST',
      '/v1/auth/logout',
      payload: {
        if (refreshToken != null && refreshToken.isNotEmpty) 'refreshToken': refreshToken,
      },
    );
  }

  @override
  Future<void> reportDeviceIntegrity(DeviceIntegrityReport report) async {
    await _requestJson(
      'POST',
      '/v1/auth/device-integrity',
      payload: report.toJson(),
      deviceId: report.deviceId,
    );
  }

  @override
  Future<ForgotPasswordChallenge> forgotPassword({
    required String identifier,
    String? turnstileToken,
    String? deviceId,
  }) async {
    final data = await _requestJson(
      'POST',
      '/v1/auth/password/forgot',
      payload: {
        'identifier': identifier,
        if (turnstileToken != null && turnstileToken.isNotEmpty) 'turnstileToken': turnstileToken,
      },
      deviceId: deviceId,
    );
    return ForgotPasswordChallenge.fromJson(data);
  }

  @override
  Future<void> resetPassword({
    required String identifier,
    required String code,
    required String newPassword,
    String? deviceId,
  }) async {
    await _requestJson(
      'POST',
      '/v1/auth/password/reset',
      payload: {
        'identifier': identifier,
        'code': code,
        'newPassword': newPassword,
      },
      deviceId: deviceId,
    );
  }

  @override
  Future<void> changePassword({
    required String accessToken,
    required String currentPassword,
    required String newPassword,
    String? deviceId,
  }) async {
    await _requestJson(
      'POST',
      '/v1/auth/password/change',
      payload: {
        'currentPassword': currentPassword,
        'newPassword': newPassword,
      },
      accessToken: accessToken,
      deviceId: deviceId,
    );
  }

  @override
  Future<List<ConnectedDevice>> listDevices({required String accessToken}) async {
    final data = await _requestJson(
      'GET',
      '/v1/auth/devices',
      accessToken: accessToken,
    );
    final rawList = data['devices'];
    if (rawList is! List) return const <ConnectedDevice>[];
    return rawList.whereType<Map<String, dynamic>>().map(ConnectedDevice.fromJson).toList();
  }

  @override
  Future<void> revokeDevice({
    required String accessToken,
    required String family,
  }) async {
    await _requestJson(
      'DELETE',
      '/v1/auth/devices/${Uri.encodeComponent(family)}',
      accessToken: accessToken,
    );
  }

  @override
  Future<int> logoutOtherDevices({required String accessToken}) async {
    final data = await _requestJson(
      'POST',
      '/v1/auth/devices/logout-others',
      accessToken: accessToken,
    );
    return (data['revokedCount'] as num?)?.toInt() ?? 0;
  }

  @override
  Future<List<SecurityAlert>> listSecurityAlerts({required String accessToken}) async {
    final data = await _requestJson(
      'GET',
      '/v1/auth/alerts',
      accessToken: accessToken,
    );
    final rawList = data['alerts'];
    if (rawList is! List) return const <SecurityAlert>[];
    return rawList.whereType<Map<String, dynamic>>().map(SecurityAlert.fromJson).toList();
  }
}
