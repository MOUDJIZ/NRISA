import 'dart:async';
import 'dart:convert';

import '../../core/config/app_config.dart';
import '../../core/network/nrisa_http.dart';
import '../auth/auth_models.dart';
import 'catalog_models.dart';

abstract class CatalogApiClient {
  Future<List<CatalogCategory>> fetchCategories({String? country, String? accessToken});

  Future<CatalogPageResult> searchDocuments({
    CatalogSearchFilter filter = const CatalogSearchFilter(),
    String? accessToken,
  });

  Future<CatalogDocumentDetail> fetchDocumentDetail({
    required String documentId,
    String? accessToken,
  });
}

class HttpCatalogApiClient implements CatalogApiClient {
  HttpCatalogApiClient({String? baseUrl, NrisaHttpTransport? transport})
      : _baseUrl = baseUrl ?? AppConfig.apiBaseUrl,
        _transport = transport ?? NrisaHttpTransport();

  final String _baseUrl;
  final NrisaHttpTransport _transport;

  Future<Map<String, dynamic>> _getJson(
    Uri uri, {
    String? accessToken,
  }) async {
    try {
      final headers = <String, String>{};
      if (accessToken != null && accessToken.isNotEmpty) {
        headers['Authorization'] = 'Bearer $accessToken';
      }

      final response = await _transport.send(
        method: 'GET',
        uri: uri,
        headers: headers,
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
          code: (err['code'] as String?) ?? 'CATALOG_ERROR',
          message: (err['message'] as String?) ?? 'Impossible de charger le catalogue.',
          statusCode: response.statusCode,
        );
      }

      throw AuthApiException(
        code: 'CATALOG_ERROR',
        message: 'Impossible de charger le catalogue.',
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
  Future<List<CatalogCategory>> fetchCategories({
    String? country,
    String? accessToken,
  }) async {
    final base = Uri.parse('$_baseUrl/v1/catalog/categories');
    final uri = country != null && country.trim().isNotEmpty
        ? base.replace(queryParameters: {'country': country.trim().toUpperCase()})
        : base;
    final data = await _getJson(uri, accessToken: accessToken);
    final rawList = data['categories'];
    if (rawList is! List) return const <CatalogCategory>[];
    return rawList.whereType<Map<String, dynamic>>().map(CatalogCategory.fromJson).toList();
  }

  @override
  Future<CatalogPageResult> searchDocuments({
    CatalogSearchFilter filter = const CatalogSearchFilter(),
    String? accessToken,
  }) async {
    final base = Uri.parse('$_baseUrl/v1/catalog/documents');
    final uri = base.replace(queryParameters: filter.toQueryParameters());
    final data = await _getJson(uri, accessToken: accessToken);
    return CatalogPageResult.fromJson(data);
  }

  @override
  Future<CatalogDocumentDetail> fetchDocumentDetail({
    required String documentId,
    String? accessToken,
  }) async {
    final uri = Uri.parse('$_baseUrl/v1/catalog/documents/${Uri.encodeComponent(documentId)}');
    final data = await _getJson(uri, accessToken: accessToken);
    final docMap = data['document'];
    if (docMap is! Map<String, dynamic>) {
      throw const AuthApiException(
        code: 'DOCUMENT_NOT_FOUND',
        message: 'Document introuvable.',
        statusCode: 404,
      );
    }
    return CatalogDocumentDetail.fromJson(docMap);
  }
}
