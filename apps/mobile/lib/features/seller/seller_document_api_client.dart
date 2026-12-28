import 'dart:async';
import 'dart:convert';

import 'package:flutter/services.dart';

import '../../core/config/app_config.dart';
import '../../core/network/nrisa_http.dart';
import '../auth/auth_models.dart';
import 'seller_document_models.dart';

abstract class CoverImagePicker {
  Future<PickedCoverImage?> pickCoverImage();
}

abstract class DigitalFilePicker {
  Future<PickedDigitalFile?> pickPdfFile();
}

class PlatformDigitalFilePicker implements DigitalFilePicker {
  static const MethodChannel _channel = MethodChannel('app.nrisa.mobile/pdf_picker');

  @override
  Future<PickedDigitalFile?> pickPdfFile() async {
    try {
      final result = await _channel.invokeMapMethod<String, dynamic>('pickPdfFile');
      if (result == null) return null;
      final bytes = result['bytes'];
      final fileName = result['fileName'] as String?;
      final mimeType = (result['mimeType'] as String?) ?? 'application/pdf';
      if (bytes is! Uint8List || fileName == null) return null;
      return PickedDigitalFile(fileName: fileName, mimeType: mimeType, bytes: bytes);
    } on PlatformException catch (e) {
      throw AuthApiException(
        code: e.code.isNotEmpty ? e.code : 'PICKER_ERROR',
        message: e.message ?? 'Impossible de sélectionner ce fichier PDF.',
      );
    } on MissingPluginException {
      throw const AuthApiException(
        code: 'PICKER_UNAVAILABLE',
        message: "Le sélecteur de fichiers PDF natif n'est pas configuré sur cet appareil.",
      );
    }
  }
}

class PlatformCoverImagePicker implements CoverImagePicker {
  static const MethodChannel _channel = MethodChannel('app.nrisa.mobile/image_picker');

  @override
  Future<PickedCoverImage?> pickCoverImage() async {
    try {
      final result = await _channel.invokeMapMethod<String, dynamic>('pickCoverImage');
      if (result == null) return null;
      final bytes = result['bytes'];
      final fileName = result['fileName'] as String?;
      final mimeType = result['mimeType'] as String?;
      if (bytes is! Uint8List || fileName == null || mimeType == null) return null;
      return PickedCoverImage(fileName: fileName, mimeType: mimeType, bytes: bytes);
    } on PlatformException catch (e) {
      throw AuthApiException(
        code: e.code.isNotEmpty ? e.code : 'PICKER_ERROR',
        message: e.message ?? "Impossible de sélectionner cette image.",
      );
    } on MissingPluginException {
      throw const AuthApiException(
        code: 'PICKER_UNAVAILABLE',
        message: "Le sélecteur d'images natif n'est pas configuré sur cet appareil.",
      );
    }
  }
}

abstract class SellerDocumentApiClient {
  Future<SellerPublishingConfig> fetchConfig({required String accessToken});

  Future<SellerDocumentsPage> listDocuments({
    required String accessToken,
    SellerDocumentStatus? status,
  });

  Future<SellerDocumentItem> createDocument({
    required String accessToken,
    required SellerDocumentDraft draft,
  });

  Future<SellerDocumentItem> updateDocument({
    required String accessToken,
    required String documentId,
    required SellerDocumentDraft draft,
  });

  Future<SellerDocumentItem> uploadCover({
    required String accessToken,
    required String documentId,
    required PickedCoverImage image,
  });

  Future<SellerDocumentItem> uploadDigitalFile({
    required String accessToken,
    required String documentId,
    required PickedDigitalFile file,
    int? pageCount,
  });

  Future<SellerDocumentItem> deleteDigitalFile({
    required String accessToken,
    required String documentId,
  });
}

class HttpSellerDocumentApiClient implements SellerDocumentApiClient {
  HttpSellerDocumentApiClient({String? baseUrl, NrisaHttpTransport? transport})
      : _baseUrl = baseUrl ?? AppConfig.apiBaseUrl,
        _transport = transport ?? NrisaHttpTransport();

  final String _baseUrl;
  final NrisaHttpTransport _transport;

  Future<Map<String, dynamic>> _requestJson(
    String method,
    Uri uri, {
    required String accessToken,
    Map<String, dynamic>? body,
  }) async {
    try {
      final response = await _transport.send(
        method: method,
        uri: uri,
        headers: {'Authorization': 'Bearer $accessToken'},
        jsonBody: body,
        timeout: const Duration(seconds: 20),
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
          code: (err['code'] as String?) ?? 'SELLER_DOCUMENT_ERROR',
          message: (err['message'] as String?) ?? "Impossible d'enregistrer le document.",
          statusCode: response.statusCode,
        );
      }

      throw AuthApiException(
        code: 'SELLER_DOCUMENT_ERROR',
        message: "Impossible d'enregistrer le document.",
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
  Future<SellerPublishingConfig> fetchConfig({required String accessToken}) async {
    final data = await _requestJson(
      'GET',
      Uri.parse('$_baseUrl/v1/seller/documents/config'),
      accessToken: accessToken,
    );
    return SellerPublishingConfig.fromJson(data);
  }

  @override
  Future<SellerDocumentsPage> listDocuments({
    required String accessToken,
    SellerDocumentStatus? status,
  }) async {
    final base = Uri.parse('$_baseUrl/v1/seller/documents');
    final uri = status != null
        ? base.replace(queryParameters: {'status': status.wireValue})
        : base;
    final data = await _requestJson('GET', uri, accessToken: accessToken);
    return SellerDocumentsPage.fromJson(data);
  }

  @override
  Future<SellerDocumentItem> createDocument({
    required String accessToken,
    required SellerDocumentDraft draft,
  }) async {
    final data = await _requestJson(
      'POST',
      Uri.parse('$_baseUrl/v1/seller/documents'),
      accessToken: accessToken,
      body: draft.toJson(),
    );
    return SellerDocumentItem.fromJson(data['document'] as Map<String, dynamic>);
  }

  @override
  Future<SellerDocumentItem> updateDocument({
    required String accessToken,
    required String documentId,
    required SellerDocumentDraft draft,
  }) async {
    final data = await _requestJson(
      'PUT',
      Uri.parse('$_baseUrl/v1/seller/documents/${Uri.encodeComponent(documentId)}'),
      accessToken: accessToken,
      body: draft.toJson(),
    );
    return SellerDocumentItem.fromJson(data['document'] as Map<String, dynamic>);
  }

  @override
  Future<SellerDocumentItem> uploadCover({
    required String accessToken,
    required String documentId,
    required PickedCoverImage image,
  }) async {
    final safeName = image.fileName.replaceAll(RegExp(r'["\r\n]'), '_');
    try {
      final uri = Uri.parse(
        '$_baseUrl/v1/seller/documents/${Uri.encodeComponent(documentId)}/cover',
      );
      final response = await _transport.sendMultipart(
        uri: uri,
        fileFieldName: 'file',
        fileName: safeName,
        mimeType: image.mimeType,
        fileBytes: image.bytes,
        headers: {'Authorization': 'Bearer $accessToken'},
        timeout: const Duration(seconds: 30),
      );
      final dynamic decoded =
          response.body.trim().isEmpty ? null : jsonDecode(response.body);

      if (response.statusCode >= 200 && response.statusCode < 300) {
        if (decoded is Map<String, dynamic> && decoded['document'] is Map<String, dynamic>) {
          return SellerDocumentItem.fromJson(decoded['document'] as Map<String, dynamic>);
        }
      }

      if (decoded is Map<String, dynamic> && decoded['error'] is Map<String, dynamic>) {
        final err = decoded['error'] as Map<String, dynamic>;
        throw AuthApiException(
          code: (err['code'] as String?) ?? 'COVER_UPLOAD_ERROR',
          message: (err['message'] as String?) ?? 'Impossible de téléverser la couverture.',
          statusCode: response.statusCode,
        );
      }

      throw AuthApiException(
        code: 'COVER_UPLOAD_ERROR',
        message: 'Impossible de téléverser la couverture.',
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
  Future<SellerDocumentItem> uploadDigitalFile({
    required String accessToken,
    required String documentId,
    required PickedDigitalFile file,
    int? pageCount,
  }) async {
    final safeName = file.fileName.replaceAll(RegExp(r'["\r\n]'), '_');
    try {
      final uri = Uri.parse(
        '$_baseUrl/v1/seller/documents/${Uri.encodeComponent(documentId)}/file',
      );
      final response = await _transport.sendMultipart(
        uri: uri,
        fileFieldName: 'file',
        fileName: safeName,
        mimeType: file.mimeType,
        fileBytes: file.bytes,
        fields: pageCount != null && pageCount > 0 ? {'pageCount': '$pageCount'} : null,
        headers: {'Authorization': 'Bearer $accessToken'},
        timeout: const Duration(seconds: 60),
      );
      final dynamic decoded =
          response.body.trim().isEmpty ? null : jsonDecode(response.body);

      if (response.statusCode >= 200 && response.statusCode < 300) {
        if (decoded is Map<String, dynamic> && decoded['document'] is Map<String, dynamic>) {
          return SellerDocumentItem.fromJson(decoded['document'] as Map<String, dynamic>);
        }
      }

      if (decoded is Map<String, dynamic> && decoded['error'] is Map<String, dynamic>) {
        final err = decoded['error'] as Map<String, dynamic>;
        throw AuthApiException(
          code: (err['code'] as String?) ?? 'DIGITAL_UPLOAD_ERROR',
          message: (err['message'] as String?) ?? 'Impossible de téléverser le fichier PDF.',
          statusCode: response.statusCode,
        );
      }

      throw AuthApiException(
        code: 'DIGITAL_UPLOAD_ERROR',
        message: 'Impossible de téléverser le fichier PDF.',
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
  Future<SellerDocumentItem> deleteDigitalFile({
    required String accessToken,
    required String documentId,
  }) async {
    final data = await _requestJson(
      'DELETE',
      Uri.parse('$_baseUrl/v1/seller/documents/${Uri.encodeComponent(documentId)}/file'),
      accessToken: accessToken,
    );
    return SellerDocumentItem.fromJson(data['document'] as Map<String, dynamic>);
  }
}
