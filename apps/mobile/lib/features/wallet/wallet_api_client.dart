import 'dart:async';
import 'dart:convert';

import '../../core/config/app_config.dart';
import '../../core/network/nrisa_http.dart';
import '../auth/auth_models.dart';
import 'wallet_models.dart';

abstract class WalletApiClient {
  Future<WalletOverview> fetchWallet({required String accessToken});

  Future<WalletLedgerPage> fetchLedger({
    required String accessToken,
    WalletEntryType? entryType,
    String? direction,
    int limit = 20,
    int offset = 0,
  });

  Future<WalletPaymentMethodsSnapshot> fetchPaymentMethods({required String accessToken});

  Future<WalletTopupTransaction> initiateTopup({
    required String accessToken,
    required String method,
    required int amount,
    String? phone,
    String? idempotencyKey,
  });

  Future<WalletTopupTransaction> fetchTopup({
    required String accessToken,
    required String topupId,
  });

  Future<void> setPin({
    required String accessToken,
    required String currentPassword,
    required String pin,
    required String confirmPin,
  });

  Future<void> changePin({
    required String accessToken,
    required String currentPin,
    required String newPin,
    required String confirmPin,
  });

  Future<int> updateDailyLimit({
    required String accessToken,
    required int dailyLimit,
    required String pin,
  });

  Future<List<WalletSecurityAlert>> fetchSecurityAlerts({
    required String accessToken,
    int limit = 20,
  });

  Future<WalletOperationsPage> fetchOperations({
    required String accessToken,
    WalletEntryType? entryType,
    WalletOperationStatus? status,
    String? direction,
    String? query,
    int limit = 20,
    int offset = 0,
  });

  Future<WalletReceipt> fetchReceipt({
    required String accessToken,
    required String operationId,
  });

  Future<WalletWithdrawalsSnapshot> fetchWithdrawals({
    required String accessToken,
    int limit = 20,
  });

  Future<WalletWithdrawalRequest> requestWithdrawal({
    required String accessToken,
    required int amount,
    required String phone,
    required String pin,
    String? operatorName,
    String? idempotencyKey,
  });

  Future<WalletWithdrawalRequest> cancelWithdrawal({
    required String accessToken,
    required String withdrawalId,
  });
}

class HttpWalletApiClient implements WalletApiClient {
  HttpWalletApiClient({String? baseUrl, NrisaHttpTransport? transport})
      : _baseUrl = baseUrl ?? AppConfig.apiBaseUrl,
        _transport = transport ?? NrisaHttpTransport();

  final String _baseUrl;
  final NrisaHttpTransport _transport;

  Future<Map<String, dynamic>> _requestJson(
    String method,
    Uri uri,
    String accessToken, {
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
        uri: uri,
        headers: headers,
        jsonBody: body,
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
          code: (err['code'] as String?) ?? 'WALLET_ERROR',
          message: (err['message'] as String?) ?? 'Impossible de charger le portefeuille.',
          statusCode: response.statusCode,
        );
      }

      throw AuthApiException(
        code: 'WALLET_ERROR',
        message: 'Impossible de charger le portefeuille.',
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
  Future<WalletOverview> fetchWallet({required String accessToken}) async {
    final uri = Uri.parse('$_baseUrl/v1/wallet');
    final data = await _requestJson('GET', uri, accessToken);
    return WalletOverview.fromJson(data);
  }

  @override
  Future<WalletLedgerPage> fetchLedger({
    required String accessToken,
    WalletEntryType? entryType,
    String? direction,
    int limit = 20,
    int offset = 0,
  }) async {
    final params = <String, String>{
      'limit': '$limit',
      'offset': '$offset',
      if (entryType != null) 'entryType': entryType.wireValue,
      if (direction != null && direction.isNotEmpty) 'direction': direction,
    };
    final uri = Uri.parse('$_baseUrl/v1/wallet/ledger').replace(queryParameters: params);
    final data = await _requestJson('GET', uri, accessToken);
    return WalletLedgerPage.fromJson(data);
  }

  @override
  Future<WalletPaymentMethodsSnapshot> fetchPaymentMethods({
    required String accessToken,
  }) async {
    final uri = Uri.parse('$_baseUrl/v1/wallet/payment-methods');
    final data = await _requestJson('GET', uri, accessToken);
    return WalletPaymentMethodsSnapshot.fromJson(data);
  }

  @override
  Future<WalletTopupTransaction> initiateTopup({
    required String accessToken,
    required String method,
    required int amount,
    String? phone,
    String? idempotencyKey,
  }) async {
    final uri = Uri.parse('$_baseUrl/v1/wallet/topups');
    final payload = <String, dynamic>{
      'method': method,
      'amount': amount,
      if (phone != null && phone.trim().isNotEmpty) 'phone': phone.trim(),
    };
    final data = await _requestJson(
      'POST',
      uri,
      accessToken,
      body: payload,
      idempotencyKey: idempotencyKey,
    );
    final raw = data['topup'];
    if (raw is! Map<String, dynamic>) {
      throw const AuthApiException(
        code: 'INVALID_RESPONSE',
        message: 'Réponse de recharge inattendue.',
      );
    }
    return WalletTopupTransaction.fromJson(raw);
  }

  @override
  Future<WalletTopupTransaction> fetchTopup({
    required String accessToken,
    required String topupId,
  }) async {
    final uri = Uri.parse('$_baseUrl/v1/wallet/topups/${Uri.encodeComponent(topupId)}');
    final data = await _requestJson('GET', uri, accessToken);
    final raw = data['topup'];
    if (raw is! Map<String, dynamic>) {
      throw const AuthApiException(
        code: 'INVALID_RESPONSE',
        message: 'Réponse de recharge introuvable.',
      );
    }
    return WalletTopupTransaction.fromJson(raw);
  }

  @override
  Future<void> setPin({
    required String accessToken,
    required String currentPassword,
    required String pin,
    required String confirmPin,
  }) async {
    final uri = Uri.parse('$_baseUrl/v1/wallet/pin');
    await _requestJson(
      'POST',
      uri,
      accessToken,
      body: {
        'currentPassword': currentPassword,
        'pin': pin,
        'confirmPin': confirmPin,
      },
    );
  }

  @override
  Future<void> changePin({
    required String accessToken,
    required String currentPin,
    required String newPin,
    required String confirmPin,
  }) async {
    final uri = Uri.parse('$_baseUrl/v1/wallet/pin');
    await _requestJson(
      'PUT',
      uri,
      accessToken,
      body: {
        'currentPin': currentPin,
        'newPin': newPin,
        'confirmPin': confirmPin,
      },
    );
  }

  @override
  Future<int> updateDailyLimit({
    required String accessToken,
    required int dailyLimit,
    required String pin,
  }) async {
    final uri = Uri.parse('$_baseUrl/v1/wallet/limits');
    final data = await _requestJson(
      'PATCH',
      uri,
      accessToken,
      body: {
        'dailyLimit': dailyLimit,
        'pin': pin,
      },
    );
    return (data['effectiveDailyLimit'] as num?)?.toInt() ?? dailyLimit;
  }

  @override
  Future<List<WalletSecurityAlert>> fetchSecurityAlerts({
    required String accessToken,
    int limit = 20,
  }) async {
    final uri = Uri.parse('$_baseUrl/v1/wallet/alerts').replace(
      queryParameters: {'limit': '$limit'},
    );
    final data = await _requestJson('GET', uri, accessToken);
    final rawAlerts = data['alerts'];
    if (rawAlerts is! List) return const [];
    return rawAlerts
        .whereType<Map<String, dynamic>>()
        .map(WalletSecurityAlert.fromJson)
        .toList();
  }

  @override
  Future<WalletOperationsPage> fetchOperations({
    required String accessToken,
    WalletEntryType? entryType,
    WalletOperationStatus? status,
    String? direction,
    String? query,
    int limit = 20,
    int offset = 0,
  }) async {
    final params = <String, String>{
      'limit': '$limit',
      'offset': '$offset',
      if (entryType != null) 'entryType': entryType.wireValue,
      if (status != null) 'status': status.wireValue,
      if (direction != null && direction.isNotEmpty) 'direction': direction,
      if (query != null && query.trim().isNotEmpty) 'q': query.trim(),
    };
    final uri = Uri.parse('$_baseUrl/v1/wallet/operations').replace(queryParameters: params);
    final data = await _requestJson('GET', uri, accessToken);
    return WalletOperationsPage.fromJson(data);
  }

  @override
  Future<WalletReceipt> fetchReceipt({
    required String accessToken,
    required String operationId,
  }) async {
    final uri = Uri.parse(
      '$_baseUrl/v1/wallet/operations/${Uri.encodeComponent(operationId)}/receipt',
    );
    final data = await _requestJson('GET', uri, accessToken);
    final raw = data['receipt'];
    if (raw is! Map<String, dynamic>) {
      throw const AuthApiException(
        code: 'INVALID_RESPONSE',
        message: 'Reçu introuvable.',
      );
    }
    return WalletReceipt.fromJson(raw);
  }

  @override
  Future<WalletWithdrawalsSnapshot> fetchWithdrawals({
    required String accessToken,
    int limit = 20,
  }) async {
    final uri = Uri.parse('$_baseUrl/v1/wallet/withdrawals').replace(
      queryParameters: {'limit': '$limit'},
    );
    final data = await _requestJson('GET', uri, accessToken);
    return WalletWithdrawalsSnapshot.fromJson(data);
  }

  @override
  Future<WalletWithdrawalRequest> requestWithdrawal({
    required String accessToken,
    required int amount,
    required String phone,
    required String pin,
    String? operatorName,
    String? idempotencyKey,
  }) async {
    final uri = Uri.parse('$_baseUrl/v1/wallet/withdrawals');
    final data = await _requestJson(
      'POST',
      uri,
      accessToken,
      body: {
        'amount': amount,
        'phone': phone,
        'pin': pin,
        if (operatorName != null && operatorName.trim().isNotEmpty)
          'operatorName': operatorName.trim(),
      },
      idempotencyKey: idempotencyKey,
    );
    final raw = data['withdrawal'];
    if (raw is! Map<String, dynamic>) {
      throw const AuthApiException(
        code: 'INVALID_RESPONSE',
        message: 'Réponse de retrait inattendue.',
      );
    }
    return WalletWithdrawalRequest.fromJson(raw);
  }

  @override
  Future<WalletWithdrawalRequest> cancelWithdrawal({
    required String accessToken,
    required String withdrawalId,
  }) async {
    final uri = Uri.parse(
      '$_baseUrl/v1/wallet/withdrawals/${Uri.encodeComponent(withdrawalId)}/cancel',
    );
    final data = await _requestJson('POST', uri, accessToken);
    final raw = data['withdrawal'];
    if (raw is! Map<String, dynamic>) {
      throw const AuthApiException(
        code: 'INVALID_RESPONSE',
        message: 'Réponse d’annulation de retrait inattendue.',
      );
    }
    return WalletWithdrawalRequest.fromJson(raw);
  }
}
