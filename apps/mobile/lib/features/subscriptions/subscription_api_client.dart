import 'dart:async';
import 'dart:convert';

import '../../core/config/app_config.dart';
import '../../core/network/nrisa_http.dart';
import '../auth/auth_models.dart';
import 'subscription_models.dart';

abstract class SubscriptionApiClient {
  Future<SubscriptionsCatalog> fetchPlans({String? accessToken});

  Future<SubscriptionsOverview> fetchMySubscriptions({required String accessToken});

  Future<SubscribeResult> subscribe({
    required String accessToken,
    required String planId,
    required String paymentMethod,
    String? pin,
    String? phone,
    bool? autoRenew,
    String? idempotencyKey,
  });

  Future<UserSubscription> updateAutoRenew({
    required String accessToken,
    required String subscriptionId,
    required bool autoRenew,
  });

  Future<SubscribeResult> renewNowWithWallet({
    required String accessToken,
    required String subscriptionId,
    required String pin,
    String? idempotencyKey,
  });

  Future<bool> checkPaymentActivated({
    required String accessToken,
    required String paymentTransactionId,
  });
}

class HttpSubscriptionApiClient implements SubscriptionApiClient {
  HttpSubscriptionApiClient({String? baseUrl, NrisaHttpTransport? transport})
      : _baseUrl = baseUrl ?? AppConfig.apiBaseUrl,
        _transport = transport ?? NrisaHttpTransport();

  final String _baseUrl;
  final NrisaHttpTransport _transport;

  Future<Map<String, dynamic>> _requestJson(
    String method,
    Uri uri, {
    String? accessToken,
    Map<String, dynamic>? body,
    String? idempotencyKey,
  }) async {
    try {
      final headers = <String, String>{
        if (accessToken != null && accessToken.isNotEmpty)
          'Authorization': 'Bearer $accessToken',
        if (idempotencyKey != null && idempotencyKey.isNotEmpty)
          'Idempotency-Key': idempotencyKey,
      };
      final response = await _transport.send(
        method: method,
        uri: uri,
        headers: headers,
        jsonBody: body,
        timeout: const Duration(seconds: 15),
      );
      final dynamic decoded =
          response.body.trim().isEmpty ? null : jsonDecode(response.body);

      if (response.statusCode >= 200 && response.statusCode < 300) {
        if (decoded is Map<String, dynamic>) return decoded;
        throw AuthApiException(
          code: 'INVALID_RESPONSE',
          message: 'Réponse serveur inattendue.',
          statusCode: response.statusCode,
        );
      }

      if (decoded is Map<String, dynamic> && decoded['error'] is Map<String, dynamic>) {
        final err = decoded['error'] as Map<String, dynamic>;
        throw AuthApiException(
          code: (err['code'] as String?) ?? 'SUBSCRIPTION_ERROR',
          message: (err['message'] as String?) ?? 'Opération d’abonnement impossible.',
          statusCode: response.statusCode,
        );
      }

      throw AuthApiException(
        code: 'SUBSCRIPTION_ERROR',
        message: 'Opération d’abonnement impossible.',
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

  @override
  Future<SubscriptionsCatalog> fetchPlans({String? accessToken}) async {
    final uri = Uri.parse('$_baseUrl/v1/subscriptions/plans');
    final data = await _requestJson('GET', uri, accessToken: accessToken);
    return SubscriptionsCatalog.fromJson(data);
  }

  @override
  Future<SubscriptionsOverview> fetchMySubscriptions({required String accessToken}) async {
    final uri = Uri.parse('$_baseUrl/v1/subscriptions/me');
    final data = await _requestJson('GET', uri, accessToken: accessToken);
    return SubscriptionsOverview.fromJson(data);
  }

  @override
  Future<SubscribeResult> subscribe({
    required String accessToken,
    required String planId,
    required String paymentMethod,
    String? pin,
    String? phone,
    bool? autoRenew,
    String? idempotencyKey,
  }) async {
    final uri = Uri.parse('$_baseUrl/v1/subscriptions/subscribe');
    final data = await _requestJson(
      'POST',
      uri,
      accessToken: accessToken,
      body: {
        'planId': planId,
        'paymentMethod': paymentMethod,
        if (pin != null && pin.isNotEmpty) 'pin': pin,
        if (phone != null && phone.isNotEmpty) 'phone': phone,
        'autoRenew': ?autoRenew,
      },
      idempotencyKey: idempotencyKey,
    );
    return SubscribeResult.fromJson(data);
  }

  @override
  Future<UserSubscription> updateAutoRenew({
    required String accessToken,
    required String subscriptionId,
    required bool autoRenew,
  }) async {
    final uri = Uri.parse(
      '$_baseUrl/v1/subscriptions/${Uri.encodeComponent(subscriptionId)}/auto-renew',
    );
    final data = await _requestJson(
      'PATCH',
      uri,
      accessToken: accessToken,
      body: {'autoRenew': autoRenew},
    );
    final raw = data['subscription'];
    if (raw is! Map<String, dynamic>) {
      throw const AuthApiException(
        code: 'INVALID_RESPONSE',
        message: 'Réponse abonnement inattendue.',
      );
    }
    return UserSubscription.fromJson(raw);
  }

  @override
  Future<SubscribeResult> renewNowWithWallet({
    required String accessToken,
    required String subscriptionId,
    required String pin,
    String? idempotencyKey,
  }) async {
    final uri = Uri.parse(
      '$_baseUrl/v1/subscriptions/${Uri.encodeComponent(subscriptionId)}/renew-now',
    );
    final data = await _requestJson(
      'POST',
      uri,
      accessToken: accessToken,
      body: {'pin': pin},
      idempotencyKey: idempotencyKey,
    );
    final rawSub = data['subscription'];
    return SubscribeResult(
      activated: true,
      subscription: rawSub is Map<String, dynamic> ? UserSubscription.fromJson(rawSub) : null,
      balanceAfter: (data['balanceAfter'] as num?)?.toInt(),
    );
  }

  @override
  Future<bool> checkPaymentActivated({
    required String accessToken,
    required String paymentTransactionId,
  }) async {
    final uri = Uri.parse(
      '$_baseUrl/v1/subscriptions/payments/${Uri.encodeComponent(paymentTransactionId)}',
    );
    final data = await _requestJson('GET', uri, accessToken: accessToken);
    return data['activated'] == true;
  }
}
