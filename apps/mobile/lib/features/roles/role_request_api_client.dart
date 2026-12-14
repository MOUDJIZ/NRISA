import 'dart:async';
import 'dart:convert';

import 'package:flutter/services.dart';

import '../../core/config/app_config.dart';
import '../../core/network/nrisa_http.dart';
import '../auth/auth_models.dart';
import 'role_request_models.dart';

abstract class RoleRequestApiClient {
  Future<RoleRequirementsSnapshot> fetchRequirements({required String accessToken});

  Future<RoleRequestAttachment> uploadAttachment({
    required String accessToken,
    required String docType,
    required PickedAttachmentFile file,
  });

  Future<RoleRequestItem> submitRoleRequest({
    required String accessToken,
    required RoleRequestType role,
    required Map<String, dynamic> payload,
    required List<RoleRequestAttachment> attachments,
  });
}

abstract class AttachmentPicker {
  Future<PickedAttachmentFile?> pickDocument({required String docType});
}

class PlatformAttachmentPicker implements AttachmentPicker {
  static const MethodChannel _channel = MethodChannel('app.nrisa.mobile/file_picker');

  @override
  Future<PickedAttachmentFile?> pickDocument({required String docType}) async {
    try {
      final raw = await _channel
          .invokeMethod<Map<Object?, Object?>>('pickDocument', {'docType': docType})
          .timeout(const Duration(seconds: 60), onTimeout: () => null);
      if (raw == null) return null;

      final fileName = raw['fileName'] as String?;
      final mimeType = raw['mimeType'] as String?;
      final bytes = raw['bytes'] as Uint8List?;
      if (fileName == null || mimeType == null || bytes == null || bytes.isEmpty) {
        return null;
      }
      return PickedAttachmentFile(fileName: fileName, mimeType: mimeType, bytes: bytes);
    } on PlatformException {
      return null;
    } on MissingPluginException {
      return null;
    }
  }
}

class HttpRoleRequestApiClient implements RoleRequestApiClient {
  HttpRoleRequestApiClient({String? baseUrl, NrisaHttpTransport? transport})
      : _baseUrl = baseUrl ?? AppConfig.apiBaseUrl,
        _transport = transport ?? NrisaHttpTransport();

  final String _baseUrl;
  final NrisaHttpTransport _transport;

  Map<String, dynamic> _parseResponse(NrisaHttpResponse response) {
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
        code: (err['code'] as String?) ?? 'ROLE_REQUEST_ERROR',
        message: (err['message'] as String?) ?? 'Une erreur est survenue.',
        statusCode: response.statusCode,
      );
    }

    throw AuthApiException(
      code: 'ROLE_REQUEST_ERROR',
      message: 'Une erreur est survenue.',
      statusCode: response.statusCode,
    );
  }

  @override
  Future<RoleRequirementsSnapshot> fetchRequirements({required String accessToken}) async {
    try {
      final response = await _transport.send(
        method: 'GET',
        uri: Uri.parse('$_baseUrl/v1/role-requests/requirements'),
        headers: {'Authorization': 'Bearer $accessToken'},
        timeout: const Duration(seconds: 15),
      );
      final data = _parseResponse(response);
      return RoleRequirementsSnapshot.fromJson(data);
    } on AuthApiException {
      rethrow;
    } on NrisaNetworkException catch (e) {
      throw AuthApiException(
        code: e.isTimeout ? 'TIMEOUT' : 'NETWORK_ERROR',
        message: e.message,
      );
    }
  }

  @override
  Future<RoleRequestAttachment> uploadAttachment({
    required String accessToken,
    required String docType,
    required PickedAttachmentFile file,
  }) async {
    try {
      final response = await _transport.sendMultipart(
        uri: Uri.parse('$_baseUrl/v1/role-requests/attachments'),
        fileFieldName: 'file',
        fileName: file.fileName,
        mimeType: file.mimeType,
        fileBytes: file.bytes,
        fields: {'docType': docType},
        headers: {'Authorization': 'Bearer $accessToken'},
        timeout: const Duration(seconds: 30),
      );
      final data = _parseResponse(response);
      return RoleRequestAttachment.fromJson(data['attachment'] as Map<String, dynamic>);
    } on AuthApiException {
      rethrow;
    } on NrisaNetworkException catch (e) {
      throw AuthApiException(
        code: e.isTimeout ? 'TIMEOUT' : 'NETWORK_ERROR',
        message: e.message,
      );
    }
  }

  @override
  Future<RoleRequestItem> submitRoleRequest({
    required String accessToken,
    required RoleRequestType role,
    required Map<String, dynamic> payload,
    required List<RoleRequestAttachment> attachments,
  }) async {
    try {
      final response = await _transport.send(
        method: 'POST',
        uri: Uri.parse('$_baseUrl/v1/role-requests'),
        headers: {'Authorization': 'Bearer $accessToken'},
        jsonBody: {
          'requestedRole': role.wireValue,
          'payload': payload,
          'attachments': attachments.map((a) => a.toSubmissionJson()).toList(),
        },
        timeout: const Duration(seconds: 15),
      );
      final data = _parseResponse(response);
      return RoleRequestItem.fromJson(data['request'] as Map<String, dynamic>);
    } on AuthApiException {
      rethrow;
    } on NrisaNetworkException catch (e) {
      throw AuthApiException(
        code: e.isTimeout ? 'TIMEOUT' : 'NETWORK_ERROR',
        message: e.message,
      );
    }
  }
}
