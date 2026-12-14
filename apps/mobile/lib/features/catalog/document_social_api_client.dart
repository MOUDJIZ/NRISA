import 'dart:convert';

import '../../core/config/app_config.dart';
import '../../core/network/nrisa_http.dart';
import '../auth/auth_models.dart';

class DocumentReviewItem {
  const DocumentReviewItem({
    required this.id,
    required this.documentId,
    required this.userId,
    required this.authorName,
    required this.rating,
    required this.comment,
    required this.isOwnReview,
    required this.createdAt,
    required this.updatedAt,
  });

  factory DocumentReviewItem.fromJson(Map<String, dynamic> json) {
    return DocumentReviewItem(
      id: (json['id'] as String?) ?? '',
      documentId: (json['documentId'] as String?) ?? '',
      userId: (json['userId'] as String?) ?? '',
      authorName: (json['authorName'] as String?) ?? 'Client NRISA',
      rating: (json['rating'] as num?)?.toInt() ?? 5,
      comment: (json['comment'] as String?) ?? '',
      isOwnReview: json['isOwnReview'] == true,
      createdAt: (json['createdAt'] as String?) ?? '',
      updatedAt: (json['updatedAt'] as String?) ?? '',
    );
  }

  final String id;
  final String documentId;
  final String userId;
  final String authorName;
  final int rating;
  final String comment;
  final bool isOwnReview;
  final String createdAt;
  final String updatedAt;
}

class DocumentReviewsSummary {
  const DocumentReviewsSummary({
    this.average = 0.0,
    this.count = 0,
    this.distribution = const {1: 0, 2: 0, 3: 0, 4: 0, 5: 0},
  });

  factory DocumentReviewsSummary.fromJson(Map<String, dynamic> json) {
    final rawDist = json['distribution'];
    final dist = <int, int>{1: 0, 2: 0, 3: 0, 4: 0, 5: 0};
    if (rawDist is Map) {
      for (var i = 1; i <= 5; i++) {
        final v = rawDist['$i'] ?? rawDist[i];
        dist[i] = (v as num?)?.toInt() ?? 0;
      }
    }
    return DocumentReviewsSummary(
      average: (json['average'] as num?)?.toDouble() ?? 0.0,
      count: (json['count'] as num?)?.toInt() ?? 0,
      distribution: dist,
    );
  }

  final double average;
  final int count;
  final Map<int, int> distribution;
}

class DocumentReviewsPage {
  const DocumentReviewsPage({
    required this.summary,
    this.myReview,
    required this.reviews,
    required this.total,
    required this.limit,
    required this.offset,
    required this.hasMore,
  });

  factory DocumentReviewsPage.fromJson(Map<String, dynamic> json) {
    final summaryMap = json['summary'] is Map<String, dynamic>
        ? json['summary'] as Map<String, dynamic>
        : const <String, dynamic>{};
    final myReviewMap = json['myReview'] is Map<String, dynamic>
        ? json['myReview'] as Map<String, dynamic>
        : null;
    final rawList = json['reviews'];
    final list = rawList is List
        ? rawList.whereType<Map<String, dynamic>>().map(DocumentReviewItem.fromJson).toList()
        : const <DocumentReviewItem>[];

    return DocumentReviewsPage(
      summary: DocumentReviewsSummary.fromJson(summaryMap),
      myReview: myReviewMap != null ? DocumentReviewItem.fromJson(myReviewMap) : null,
      reviews: list,
      total: (json['total'] as num?)?.toInt() ?? list.length,
      limit: (json['limit'] as num?)?.toInt() ?? 20,
      offset: (json['offset'] as num?)?.toInt() ?? 0,
      hasMore: json['hasMore'] == true,
    );
  }

  final DocumentReviewsSummary summary;
  final DocumentReviewItem? myReview;
  final List<DocumentReviewItem> reviews;
  final int total;
  final int limit;
  final int offset;
  final bool hasMore;
}

class FavoriteToggleResult {
  const FavoriteToggleResult({
    required this.documentId,
    required this.isFavorite,
    required this.favoritesCount,
  });

  factory FavoriteToggleResult.fromJson(Map<String, dynamic> json) {
    return FavoriteToggleResult(
      documentId: (json['documentId'] as String?) ?? '',
      isFavorite: json['isFavorite'] == true,
      favoritesCount: (json['favoritesCount'] as num?)?.toInt() ?? 0,
    );
  }

  final String documentId;
  final bool isFavorite;
  final int favoritesCount;
}

class UpsertReviewResult {
  const UpsertReviewResult({
    required this.review,
    required this.summary,
  });

  factory UpsertReviewResult.fromJson(Map<String, dynamic> json) {
    final reviewMap = json['review'] is Map<String, dynamic>
        ? json['review'] as Map<String, dynamic>
        : const <String, dynamic>{};
    final summaryMap = json['summary'] is Map<String, dynamic>
        ? json['summary'] as Map<String, dynamic>
        : const <String, dynamic>{};
    return UpsertReviewResult(
      review: DocumentReviewItem.fromJson(reviewMap),
      summary: DocumentReviewsSummary.fromJson(summaryMap),
    );
  }

  final DocumentReviewItem review;
  final DocumentReviewsSummary summary;
}

abstract class DocumentSocialApiClient {
  Future<FavoriteToggleResult> addFavorite({
    required String documentId,
    required String accessToken,
  });

  Future<FavoriteToggleResult> removeFavorite({
    required String documentId,
    required String accessToken,
  });

  Future<DocumentReviewsPage> fetchReviews({
    required String documentId,
    String? accessToken,
    int limit = 20,
    int offset = 0,
  });

  Future<UpsertReviewResult> upsertMyReview({
    required String documentId,
    required String accessToken,
    required int rating,
    required String comment,
  });

  Future<DocumentReviewsSummary> deleteMyReview({
    required String documentId,
    required String accessToken,
  });
}

class HttpDocumentSocialApiClient implements DocumentSocialApiClient {
  HttpDocumentSocialApiClient({String? baseUrl, NrisaHttpTransport? transport})
      : _baseUrl = (baseUrl ?? AppConfig.apiBaseUrl).replaceAll(RegExp(r'/+$'), ''),
        _transport = transport ?? NrisaHttpTransport();

  final String _baseUrl;
  final NrisaHttpTransport _transport;

  Future<Map<String, dynamic>> _requestJson({
    required String method,
    required Uri uri,
    String? accessToken,
    Map<String, dynamic>? body,
  }) async {
    try {
      final headers = <String, String>{};
      if (accessToken != null && accessToken.isNotEmpty) {
        headers['Authorization'] = 'Bearer $accessToken';
      }
      if (body != null) {
        headers['Content-Type'] = 'application/json';
      }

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
        return const <String, dynamic>{};
      }

      if (decoded is Map<String, dynamic> && decoded['error'] is Map<String, dynamic>) {
        final err = decoded['error'] as Map<String, dynamic>;
        throw AuthApiException(
          code: (err['code'] as String?) ?? 'SOCIAL_ERROR',
          message: (err['message'] as String?) ?? 'Opération impossible pour le moment.',
          statusCode: response.statusCode,
        );
      }

      throw AuthApiException(
        code: 'SOCIAL_ERROR',
        message: 'Opération impossible pour le moment.',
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
  Future<FavoriteToggleResult> addFavorite({
    required String documentId,
    required String accessToken,
  }) async {
    final uri = Uri.parse('$_baseUrl/v1/favorites/${Uri.encodeComponent(documentId)}');
    final data = await _requestJson(method: 'POST', uri: uri, accessToken: accessToken);
    return FavoriteToggleResult.fromJson(data);
  }

  @override
  Future<FavoriteToggleResult> removeFavorite({
    required String documentId,
    required String accessToken,
  }) async {
    final uri = Uri.parse('$_baseUrl/v1/favorites/${Uri.encodeComponent(documentId)}');
    final data = await _requestJson(method: 'DELETE', uri: uri, accessToken: accessToken);
    return FavoriteToggleResult.fromJson(data);
  }

  @override
  Future<DocumentReviewsPage> fetchReviews({
    required String documentId,
    String? accessToken,
    int limit = 20,
    int offset = 0,
  }) async {
    final base = Uri.parse(
      '$_baseUrl/v1/catalog/documents/${Uri.encodeComponent(documentId)}/reviews',
    );
    final uri = base.replace(queryParameters: {
      'limit': limit.toString(),
      'offset': offset.toString(),
    });
    final data = await _requestJson(method: 'GET', uri: uri, accessToken: accessToken);
    return DocumentReviewsPage.fromJson(data);
  }

  @override
  Future<UpsertReviewResult> upsertMyReview({
    required String documentId,
    required String accessToken,
    required int rating,
    required String comment,
  }) async {
    final uri = Uri.parse(
      '$_baseUrl/v1/catalog/documents/${Uri.encodeComponent(documentId)}/reviews/me',
    );
    final data = await _requestJson(
      method: 'PUT',
      uri: uri,
      accessToken: accessToken,
      body: {'rating': rating, 'comment': comment},
    );
    return UpsertReviewResult.fromJson(data);
  }

  @override
  Future<DocumentReviewsSummary> deleteMyReview({
    required String documentId,
    required String accessToken,
  }) async {
    final uri = Uri.parse(
      '$_baseUrl/v1/catalog/documents/${Uri.encodeComponent(documentId)}/reviews/me',
    );
    final data = await _requestJson(method: 'DELETE', uri: uri, accessToken: accessToken);
    final summaryMap = data['summary'] is Map<String, dynamic>
        ? data['summary'] as Map<String, dynamic>
        : const <String, dynamic>{};
    return DocumentReviewsSummary.fromJson(summaryMap);
  }
}
