import 'dart:async';
import 'dart:convert';
import 'dart:typed_data';

import '../../core/config/app_config.dart';
import '../../core/network/nrisa_http.dart';
import '../auth/auth_models.dart';
import 'reader_models.dart';

abstract class ReaderApiClient {
  Future<ReaderSession> openSession({
    required String accessToken,
    required String documentId,
  });

  Future<ReaderTemporaryLink> refreshTemporaryLink({
    required String accessToken,
    required String documentId,
    String? sessionId,
  });

  Future<void> revokeTemporaryLink({
    required String accessToken,
    required String linkId,
  });

  Future<void> recordReadingProgress({
    required String accessToken,
    required String documentId,
    required String sessionId,
    required List<int> pageNumbers,
    int durationSeconds = 0,
    int? lastPageNumber,
  });

  Future<Uint8List> fetchDocumentContent({
    required String accessToken,
    required String contentPath,
  });
}

class HttpReaderApiClient implements ReaderApiClient {
  HttpReaderApiClient({
    String? baseUrl,
    NrisaHttpTransport? transport,
    Duration? timeout,
  })  : _baseUrl = (baseUrl ?? AppConfig.apiBaseUrl).replaceAll(RegExp(r'/+$'), ''),
        _transport = transport ?? NrisaHttpTransport(),
        _timeout = timeout ?? const Duration(seconds: 25);

  final String _baseUrl;
  final NrisaHttpTransport _transport;
  final Duration _timeout;

  Uri _resolveUri(String pathOrUrl) {
    if (pathOrUrl.startsWith('http://') || pathOrUrl.startsWith('https://')) {
      return Uri.parse(pathOrUrl);
    }
    final normalizedPath = pathOrUrl.startsWith('/') ? pathOrUrl : '/$pathOrUrl';
    return Uri.parse('$_baseUrl$normalizedPath');
  }

  AuthApiException _parseError(int statusCode, String rawBody) {
    if (rawBody.trim().isNotEmpty) {
      try {
        final decoded = jsonDecode(rawBody);
        if (decoded is Map<String, dynamic>) {
          final error = decoded['error'];
          if (error is Map<String, dynamic>) {
            return AuthApiException(
              code: (error['code'] as String?) ?? 'HTTP_$statusCode',
              message: (error['message'] as String?) ?? 'Accès au document impossible.',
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
      message: statusCode == 403
          ? 'Un abonnement actif est requis pour lire ce document.'
          : 'Impossible d’ouvrir ce document pour le moment.',
      statusCode: statusCode,
    );
  }

  @override
  Future<ReaderSession> openSession({
    required String accessToken,
    required String documentId,
  }) async {
    try {
      final uri = _resolveUri('/v1/reader/documents/${Uri.encodeComponent(documentId)}/session');
      final response = await _transport.send(
        method: 'POST',
        uri: uri,
        headers: {
          'Authorization': 'Bearer $accessToken',
          'Cache-Control': 'no-store',
        },
        timeout: _timeout,
      );

      if (response.statusCode < 200 || response.statusCode >= 300) {
        throw _parseError(response.statusCode, response.body);
      }

      final decoded = response.decodeJsonMap();
      final sessionJson = (decoded['session'] as Map<String, dynamic>?) ?? decoded;
      return ReaderSession.fromJson(sessionJson);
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
  Future<ReaderTemporaryLink> refreshTemporaryLink({
    required String accessToken,
    required String documentId,
    String? sessionId,
  }) async {
    try {
      final uri = _resolveUri(
        '/v1/reader/documents/${Uri.encodeComponent(documentId)}/temporary-link',
      );
      final response = await _transport.send(
        method: 'POST',
        uri: uri,
        headers: {
          'Authorization': 'Bearer $accessToken',
          'Cache-Control': 'no-store',
        },
        jsonBody: sessionId != null && sessionId.isNotEmpty
            ? {'sessionId': sessionId}
            : <String, dynamic>{},
        timeout: _timeout,
      );

      if (response.statusCode < 200 || response.statusCode >= 300) {
        throw _parseError(response.statusCode, response.body);
      }

      final decoded = response.decodeJsonMap();
      final linkJson = (decoded['temporaryLink'] as Map<String, dynamic>?) ?? decoded;
      return ReaderTemporaryLink.fromJson(linkJson);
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
  Future<void> revokeTemporaryLink({
    required String accessToken,
    required String linkId,
  }) async {
    try {
      final uri = _resolveUri('/v1/reader/links/${Uri.encodeComponent(linkId)}');
      await _transport.send(
        method: 'DELETE',
        uri: uri,
        headers: {
          'Authorization': 'Bearer $accessToken',
          'Cache-Control': 'no-store',
        },
        timeout: _timeout,
      );
    } catch (_) {
      // Révocation best-effort lors de la fermeture de l'écran
    }
  }

  @override
  Future<void> recordReadingProgress({
    required String accessToken,
    required String documentId,
    required String sessionId,
    required List<int> pageNumbers,
    int durationSeconds = 0,
    int? lastPageNumber,
  }) async {
    if (pageNumbers.isEmpty || sessionId.isEmpty) return;
    try {
      final uri = _resolveUri(
        '/v1/reader/documents/${Uri.encodeComponent(documentId)}/reading-events',
      );
      await _transport.send(
        method: 'POST',
        uri: uri,
        headers: {
          'Authorization': 'Bearer $accessToken',
          'Cache-Control': 'no-store',
        },
        jsonBody: {
          'sessionId': sessionId,
          'pageNumbers': pageNumbers,
          'durationSeconds': durationSeconds,
          'lastPageNumber': ?lastPageNumber,
        },
        timeout: _timeout,
      );
    } catch (_) {
      // Suivi de lecture best-effort pour ne jamais bloquer la lecture hors-ligne/instable
    }
  }

  @override
  Future<Uint8List> fetchDocumentContent({
    required String accessToken,
    required String contentPath,
  }) async {
    try {
      final uri = _resolveUri(contentPath);
      final response = await _transport.send(
        method: 'GET',
        uri: uri,
        headers: {
          'Accept': 'application/pdf',
          'Authorization': 'Bearer $accessToken',
          'Cache-Control': 'no-store',
        },
        timeout: _timeout,
      );

      if (response.statusCode < 200 || response.statusCode >= 300) {
        throw _parseError(response.statusCode, response.body);
      }

      if (response.bodyBytes.isEmpty) {
        throw const AuthApiException(
          code: 'EMPTY_DOCUMENT',
          message: 'Le contenu du document PDF est vide.',
        );
      }

      return response.bodyBytes;
    } on AuthApiException {
      rethrow;
    } on NrisaNetworkException catch (e) {
      throw AuthApiException(
        code: e.isTimeout ? 'REQUEST_TIMEOUT' : 'NETWORK_UNAVAILABLE',
        message: e.message,
      );
    }
  }
}
