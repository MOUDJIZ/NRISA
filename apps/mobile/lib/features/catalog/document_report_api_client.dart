import 'dart:async';
import 'dart:convert';

import '../../core/config/app_config.dart';
import '../../core/network/nrisa_http.dart';
import '../auth/auth_models.dart';

enum DocumentReportCategory {
  copyright('copyright', "Droits d'auteur / plagiat"),
  illegalContent('illegal_content', 'Contenu illicite'),
  misleading('misleading', 'Informations trompeuses'),
  inappropriate('inappropriate', 'Contenu inapproprié'),
  spam('spam', 'Spam'),
  other('other', 'Autre');

  const DocumentReportCategory(this.wireValue, this.label);

  final String wireValue;
  final String label;
}

class DocumentReportResult {
  const DocumentReportResult({
    required this.id,
    required this.documentId,
    required this.category,
    required this.reason,
    required this.status,
    required this.createdAt,
    this.details,
  });

  final String id;
  final String documentId;
  final String category;
  final String reason;
  final String? details;
  final String status;
  final String createdAt;

  factory DocumentReportResult.fromJson(Map<String, dynamic> json) {
    return DocumentReportResult(
      id: (json['id'] as String?) ?? '',
      documentId: (json['documentId'] as String?) ?? '',
      category: (json['category'] as String?) ?? 'other',
      reason: (json['reason'] as String?) ?? '',
      details: json['details'] as String?,
      status: (json['status'] as String?) ?? 'open',
      createdAt: (json['createdAt'] as String?) ?? '',
    );
  }
}

abstract class DocumentReportApiClient {
  Future<DocumentReportResult> reportDocument({
    required String accessToken,
    required String documentId,
    required DocumentReportCategory category,
    required String reason,
    String? details,
  });
}

class HttpDocumentReportApiClient implements DocumentReportApiClient {
  HttpDocumentReportApiClient({String? baseUrl, NrisaHttpTransport? transport})
      : _baseUrl = baseUrl ?? AppConfig.apiBaseUrl,
        _transport = transport ?? NrisaHttpTransport();

  final String _baseUrl;
  final NrisaHttpTransport _transport;

  @override
  Future<DocumentReportResult> reportDocument({
    required String accessToken,
    required String documentId,
    required DocumentReportCategory category,
    required String reason,
    String? details,
  }) async {
    final uri = Uri.parse(
      '$_baseUrl/v1/catalog/documents/${Uri.encodeComponent(documentId)}/report',
    );
    try {
      final payload = <String, dynamic>{
        'category': category.wireValue,
        'reason': reason.trim(),
        if (details != null && details.trim().isNotEmpty) 'details': details.trim(),
      };
      final response = await _transport.send(
        method: 'POST',
        uri: uri,
        headers: {'Authorization': 'Bearer $accessToken'},
        jsonBody: payload,
        timeout: const Duration(seconds: 15),
      );
      final dynamic decoded =
          response.body.trim().isEmpty ? null : jsonDecode(response.body);

      if (response.statusCode >= 200 && response.statusCode < 300) {
        if (decoded is Map<String, dynamic> && decoded['report'] is Map<String, dynamic>) {
          return DocumentReportResult.fromJson(decoded['report'] as Map<String, dynamic>);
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
          code: (err['code'] as String?) ?? 'REPORT_ERROR',
          message: (err['message'] as String?) ?? 'Impossible d’envoyer le signalement.',
          statusCode: response.statusCode,
        );
      }

      throw AuthApiException(
        code: 'REPORT_ERROR',
        message: 'Impossible d’envoyer le signalement.',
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
}
