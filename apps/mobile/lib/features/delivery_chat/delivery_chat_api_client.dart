import 'dart:async';
import 'dart:convert';

import 'package:flutter/services.dart';

import '../../core/config/app_config.dart';
import '../../core/network/nrisa_http.dart';
import '../auth/auth_models.dart';
import 'delivery_chat_models.dart';

abstract class PhoneDialerService {
  Future<bool> dial(String dialUri);
}

class MethodChannelPhoneDialerService implements PhoneDialerService {
  static const _channel = MethodChannel('nrisa/phone_dialer');

  @override
  Future<bool> dial(String dialUri) async {
    try {
      final launched = await _channel.invokeMethod<bool>('dial', {'uri': dialUri});
      return launched ?? false;
    } catch (_) {
      return false;
    }
  }
}

abstract class DeliveryChatApiClient {
  Future<DeliveryChatThread> getThread({
    required String accessToken,
    required String deliveryId,
  });

  Future<DeliveryChatMessage> sendMessage({
    required String accessToken,
    required String deliveryId,
    required String body,
    String messageType = 'text',
    String recipientRole = 'all',
  });

  Future<DeliveryCallIntent> initiateCall({
    required String accessToken,
    required String deliveryId,
    required String targetRole,
  });
}

class HttpDeliveryChatApiClient implements DeliveryChatApiClient {
  HttpDeliveryChatApiClient({
    String? baseUrl,
    NrisaHttpTransport? transport,
    Duration? timeout,
  })  : _baseUrl = (baseUrl ?? AppConfig.apiBaseUrl).replaceAll(RegExp(r'/+$'), ''),
        _transport = transport ?? NrisaHttpTransport(),
        _timeout = timeout ?? const Duration(seconds: 20);

  final String _baseUrl;
  final NrisaHttpTransport _transport;
  final Duration _timeout;

  AuthApiException _parseError(int statusCode, String rawBody) {
    if (rawBody.trim().isNotEmpty) {
      try {
        final decoded = jsonDecode(rawBody);
        if (decoded is Map<String, dynamic> && decoded['error'] is Map<String, dynamic>) {
          final err = decoded['error'] as Map<String, dynamic>;
          return AuthApiException(
            code: (err['code'] as String?) ?? 'HTTP_$statusCode',
            message: (err['message'] as String?) ?? 'Erreur de messagerie.',
            statusCode: statusCode,
          );
        }
      } catch (_) {
        // Ignorer corps non JSON
      }
    }
    return AuthApiException(
      code: 'HTTP_$statusCode',
      message: 'Impossible de contacter le service de messagerie.',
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
        uri: Uri.parse('$_baseUrl$path'),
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
  Future<DeliveryChatThread> getThread({
    required String accessToken,
    required String deliveryId,
  }) async {
    final json = await _sendJson(
      method: 'GET',
      path: '/v1/deliveries/${Uri.encodeComponent(deliveryId)}/messages',
      accessToken: accessToken,
    );
    return DeliveryChatThread.fromJson(json);
  }

  @override
  Future<DeliveryChatMessage> sendMessage({
    required String accessToken,
    required String deliveryId,
    required String body,
    String messageType = 'text',
    String recipientRole = 'all',
  }) async {
    final json = await _sendJson(
      method: 'POST',
      path: '/v1/deliveries/${Uri.encodeComponent(deliveryId)}/messages',
      accessToken: accessToken,
      body: {
        'body': body,
        'messageType': messageType,
        'recipientRole': recipientRole,
      },
    );
    final raw = json['message'];
    return DeliveryChatMessage.fromJson(raw is Map<String, dynamic> ? raw : json);
  }

  @override
  Future<DeliveryCallIntent> initiateCall({
    required String accessToken,
    required String deliveryId,
    required String targetRole,
  }) async {
    final json = await _sendJson(
      method: 'POST',
      path: '/v1/deliveries/${Uri.encodeComponent(deliveryId)}/call',
      accessToken: accessToken,
      body: {'targetRole': targetRole},
    );
    final raw = json['call'];
    return DeliveryCallIntent.fromJson(raw is Map<String, dynamic> ? raw : json);
  }
}
