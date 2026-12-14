import 'dart:typed_data';

class ReaderWatermark {
  const ReaderWatermark({
    required this.readerName,
    this.readerPhone,
    this.maskedPhone,
    required this.text,
    required this.sessionCode,
    required this.issuedAt,
  });

  final String readerName;
  final String? readerPhone;
  final String? maskedPhone;
  final String text;
  final String sessionCode;
  final String issuedAt;

  factory ReaderWatermark.fromJson(Map<String, dynamic> json) {
    return ReaderWatermark(
      readerName: (json['readerName'] as String?) ?? 'Abonné NRISA',
      readerPhone: json['readerPhone'] as String?,
      maskedPhone: json['maskedPhone'] as String?,
      text: (json['text'] as String?) ?? 'NRISA',
      sessionCode: (json['sessionCode'] as String?) ?? '',
      issuedAt: (json['issuedAt'] as String?) ?? '',
    );
  }
}

class ReaderSecurityPolicy {
  const ReaderSecurityPolicy({
    this.allowDownload = false,
    this.allowShare = false,
    this.allowCopy = false,
    this.blockScreenshots = true,
    this.watermarkRequired = true,
  });

  final bool allowDownload;
  final bool allowShare;
  final bool allowCopy;
  final bool blockScreenshots;
  final bool watermarkRequired;

  factory ReaderSecurityPolicy.fromJson(Map<String, dynamic> json) {
    return ReaderSecurityPolicy(
      allowDownload: (json['allowDownload'] as bool?) ?? false,
      allowShare: (json['allowShare'] as bool?) ?? false,
      allowCopy: (json['allowCopy'] as bool?) ?? false,
      blockScreenshots: (json['blockScreenshots'] as bool?) ?? true,
      watermarkRequired: (json['watermarkRequired'] as bool?) ?? true,
    );
  }
}

class ReaderDocumentMeta {
  const ReaderDocumentMeta({
    required this.id,
    required this.title,
    required this.categorySlug,
    required this.categoryName,
    required this.sellerName,
    required this.pageCount,
    required this.mimeType,
    required this.fileSizeBytes,
    required this.sha256Checksum,
  });

  final String id;
  final String title;
  final String categorySlug;
  final String categoryName;
  final String sellerName;
  final int pageCount;
  final String mimeType;
  final int fileSizeBytes;
  final String sha256Checksum;

  factory ReaderDocumentMeta.fromJson(Map<String, dynamic> json) {
    final category = (json['category'] as Map<String, dynamic>?) ?? const {};
    return ReaderDocumentMeta(
      id: (json['id'] as String?) ?? '',
      title: (json['title'] as String?) ?? 'Document',
      categorySlug: (category['slug'] as String?) ?? '',
      categoryName: (category['name'] as String?) ?? '',
      sellerName: (json['sellerName'] as String?) ?? '',
      pageCount: (json['pageCount'] as num?)?.toInt() ?? 1,
      mimeType: (json['mimeType'] as String?) ?? 'application/pdf',
      fileSizeBytes: (json['fileSizeBytes'] as num?)?.toInt() ?? 0,
      sha256Checksum: (json['sha256Checksum'] as String?) ?? '',
    );
  }
}

class ReaderSubscriptionInfo {
  const ReaderSubscriptionInfo({
    required this.id,
    required this.status,
    required this.inGracePeriod,
    required this.daysRemaining,
    this.endsAt,
    this.graceEndsAt,
  });

  final String id;
  final String status;
  final bool inGracePeriod;
  final int daysRemaining;
  final String? endsAt;
  final String? graceEndsAt;

  factory ReaderSubscriptionInfo.fromJson(Map<String, dynamic> json) {
    return ReaderSubscriptionInfo(
      id: (json['id'] as String?) ?? '',
      status: (json['status'] as String?) ?? 'active',
      inGracePeriod: (json['inGracePeriod'] as bool?) ?? false,
      daysRemaining: (json['daysRemaining'] as num?)?.toInt() ?? 0,
      endsAt: json['endsAt'] as String?,
      graceEndsAt: json['graceEndsAt'] as String?,
    );
  }
}

class ReaderTemporaryLink {
  const ReaderTemporaryLink({
    required this.linkId,
    required this.path,
    required this.expiresAt,
    required this.expiresInSeconds,
    this.maxUses = 1,
    this.singleSubscriberBound = true,
  });

  final String linkId;
  final String path;
  final String expiresAt;
  final int expiresInSeconds;
  final int maxUses;
  final bool singleSubscriberBound;

  factory ReaderTemporaryLink.fromJson(Map<String, dynamic> json) {
    return ReaderTemporaryLink(
      linkId: (json['linkId'] as String?) ?? '',
      path: (json['path'] as String?) ?? '',
      expiresAt: (json['expiresAt'] as String?) ?? '',
      expiresInSeconds: (json['expiresInSeconds'] as num?)?.toInt() ?? 120,
      maxUses: (json['maxUses'] as num?)?.toInt() ?? 1,
      singleSubscriberBound: (json['singleSubscriberBound'] as bool?) ?? true,
    );
  }
}

class ReaderSession {
  const ReaderSession({
    required this.sessionId,
    required this.document,
    required this.subscription,
    required this.watermark,
    required this.security,
    required this.contentPath,
    this.temporaryLink,
  });

  final String sessionId;
  final ReaderDocumentMeta document;
  final ReaderSubscriptionInfo subscription;
  final ReaderWatermark watermark;
  final ReaderSecurityPolicy security;
  final String contentPath;
  final ReaderTemporaryLink? temporaryLink;

  String get effectiveContentPath {
    final linkPath = temporaryLink?.path ?? '';
    return linkPath.isNotEmpty ? linkPath : contentPath;
  }

  factory ReaderSession.fromJson(Map<String, dynamic> json) {
    final rawLink = json['temporaryLink'];
    final temporaryLink = rawLink is Map<String, dynamic>
        ? ReaderTemporaryLink.fromJson(rawLink)
        : null;
    final rawContentPath = (json['contentPath'] as String?) ?? '';
    return ReaderSession(
      sessionId: (json['sessionId'] as String?) ?? '',
      document: ReaderDocumentMeta.fromJson(
        (json['document'] as Map<String, dynamic>?) ?? const {},
      ),
      subscription: ReaderSubscriptionInfo.fromJson(
        (json['subscription'] as Map<String, dynamic>?) ?? const {},
      ),
      watermark: ReaderWatermark.fromJson(
        (json['watermark'] as Map<String, dynamic>?) ?? const {},
      ),
      security: ReaderSecurityPolicy.fromJson(
        (json['security'] as Map<String, dynamic>?) ?? const {},
      ),
      contentPath:
          rawContentPath.isNotEmpty ? rawContentPath : (temporaryLink?.path ?? ''),
      temporaryLink: temporaryLink,
    );
  }
}

class RenderedPdfPage {
  const RenderedPdfPage({
    required this.pageIndex,
    required this.width,
    required this.height,
    this.pngBytes,
    this.fallbackText,
  });

  final int pageIndex;
  final int width;
  final int height;
  final Uint8List? pngBytes;
  final String? fallbackText;

  bool get hasRasterImage => pngBytes != null && pngBytes!.isNotEmpty;
}
