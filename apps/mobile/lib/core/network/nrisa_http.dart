import 'dart:async';
import 'dart:convert';
import 'dart:typed_data';

import 'package:http/http.dart' as http;
import 'package:http_parser/http_parser.dart';

class NrisaNetworkException implements Exception {
  const NrisaNetworkException(this.message, {this.isTimeout = false});

  final String message;
  final bool isTimeout;

  @override
  String toString() => message;
}

class NrisaHttpResponse {
  const NrisaHttpResponse({
    required this.statusCode,
    required this.bodyBytes,
    required this.body,
    required this.headers,
  });

  final int statusCode;
  final Uint8List bodyBytes;
  final String body;
  final Map<String, String> headers;

  Map<String, dynamic> decodeJsonMap() {
    if (body.trim().isEmpty) return <String, dynamic>{};
    try {
      final decoded = jsonDecode(body);
      if (decoded is Map<String, dynamic>) return decoded;
    } catch (_) {
      // Ignore malformed JSON body
    }
    return <String, dynamic>{};
  }
}

/// Transport HTTP cross-plateforme (Android, iOS, Web Chrome/Edge, Desktop)
/// basé sur `package:http` sans dépendance `dart:io`.
class NrisaHttpTransport {
  NrisaHttpTransport({http.Client? client}) : _client = client ?? http.Client();

  final http.Client _client;

  Future<NrisaHttpResponse> send({
    required String method,
    required Uri uri,
    Map<String, String>? headers,
    Object? jsonBody,
    Uint8List? rawBytes,
    Duration timeout = const Duration(seconds: 12),
  }) async {
    final req = http.Request(method.toUpperCase(), uri);
    req.headers['Accept'] = 'application/json';
    if (headers != null) {
      req.headers.addAll(headers);
    }

    if (jsonBody != null) {
      req.headers.putIfAbsent('Content-Type', () => 'application/json; charset=utf-8');
      req.bodyBytes = utf8.encode(jsonEncode(jsonBody));
    } else if (rawBytes != null) {
      req.bodyBytes = rawBytes;
    }

    try {
      final streamed = await _client.send(req).timeout(timeout);
      final bytes = await streamed.stream.toBytes().timeout(timeout);
      final text = utf8.decode(bytes, allowMalformed: true);
      return NrisaHttpResponse(
        statusCode: streamed.statusCode,
        bodyBytes: bytes,
        body: text,
        headers: streamed.headers,
      );
    } on TimeoutException {
      throw const NrisaNetworkException(
        'Le serveur met trop de temps à répondre. Réessayez.',
        isTimeout: true,
      );
    } on http.ClientException {
      throw const NrisaNetworkException(
        'Connexion impossible au serveur NRISA. Vérifiez que l’API est démarrée et accessible.',
      );
    } catch (err) {
      if (err is NrisaNetworkException) rethrow;
      throw const NrisaNetworkException(
        'Connexion impossible au serveur NRISA. Vérifiez votre réseau.',
      );
    }
  }

  Future<NrisaHttpResponse> sendMultipart({
    required Uri uri,
    required String fileFieldName,
    required String fileName,
    required String mimeType,
    required Uint8List fileBytes,
    Map<String, String>? fields,
    Map<String, String>? headers,
    Duration timeout = const Duration(seconds: 20),
  }) async {
    final req = http.MultipartRequest('POST', uri);
    req.headers['Accept'] = 'application/json';
    if (headers != null) {
      req.headers.addAll(headers);
    }
    if (fields != null) {
      req.fields.addAll(fields);
    }
    req.files.add(
      http.MultipartFile.fromBytes(
        fileFieldName,
        fileBytes,
        filename: fileName,
        contentType: MediaType.parse(mimeType),
      ),
    );

    try {
      final streamed = await _client.send(req).timeout(timeout);
      final bytes = await streamed.stream.toBytes().timeout(timeout);
      final text = utf8.decode(bytes, allowMalformed: true);
      return NrisaHttpResponse(
        statusCode: streamed.statusCode,
        bodyBytes: bytes,
        body: text,
        headers: streamed.headers,
      );
    } on TimeoutException {
      throw const NrisaNetworkException(
        'L’envoi du fichier a expiré. Réessayez.',
        isTimeout: true,
      );
    } on http.ClientException {
      throw const NrisaNetworkException(
        'Connexion impossible au serveur NRISA. Vérifiez votre réseau.',
      );
    } catch (err) {
      if (err is NrisaNetworkException) rethrow;
      throw const NrisaNetworkException(
        'Impossible d’envoyer le fichier vers le serveur.',
      );
    }
  }
}
