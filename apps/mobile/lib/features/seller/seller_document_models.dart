import 'dart:typed_data';

import '../catalog/catalog_models.dart';

enum SellerDocumentStatus {
  pending('pending', 'En attente'),
  approved('approved', 'Publié'),
  rejected('rejected', 'Refusé'),
  withdrawn('withdrawn', 'Retiré');

  const SellerDocumentStatus(this.wireValue, this.label);
  final String wireValue;
  final String label;

  static SellerDocumentStatus fromWire(String? raw) {
    return SellerDocumentStatus.values.firstWhere(
      (s) => s.wireValue == raw,
      orElse: () => SellerDocumentStatus.pending,
    );
  }
}

class SellerDigitalFileInfo {
  const SellerDigitalFileInfo({
    required this.id,
    required this.mimeType,
    required this.fileSizeBytes,
    required this.pageCount,
    this.sha256Checksum = '',
    required this.uploadedAt,
  });

  factory SellerDigitalFileInfo.fromJson(Map<String, dynamic> json) {
    return SellerDigitalFileInfo(
      id: (json['id'] as String?) ?? '',
      mimeType: (json['mimeType'] as String?) ?? 'application/pdf',
      fileSizeBytes: (json['fileSizeBytes'] as num?)?.toInt() ?? 0,
      pageCount: (json['pageCount'] as num?)?.toInt() ?? 0,
      sha256Checksum: (json['sha256Checksum'] as String?) ?? '',
      uploadedAt: (json['uploadedAt'] as String?) ?? '',
    );
  }

  final String id;
  final String mimeType;
  final int fileSizeBytes;
  final int pageCount;
  final String sha256Checksum;
  final String uploadedAt;

  String get formattedSize => formatBytesLabel(fileSizeBytes);
}

String formatBytesLabel(int bytes) {
  if (bytes >= 1024 * 1024) {
    final mb = (bytes / (1024 * 1024)).toStringAsFixed(1).replaceAll('.', ',');
    return '$mb Mo';
  }
  if (bytes >= 1024) {
    final kb = (bytes / 1024).round();
    return '$kb Ko';
  }
  return '$bytes o';
}

class SellerDocumentItem {
  const SellerDocumentItem({
    required this.id,
    required this.title,
    required this.shortSummary,
    required this.fullDescription,
    required this.category,
    required this.docType,
    required this.priceAmount,
    required this.currency,
    required this.countryCode,
    required this.hasCover,
    this.coverUrl,
    required this.stockQuantity,
    required this.validationStatus,
    this.rejectionReason,
    required this.rightsCertified,
    this.digitalFile,
    required this.createdAt,
    required this.updatedAt,
  });

  factory SellerDocumentItem.fromJson(Map<String, dynamic> json) {
    final categoryMap = json['category'] is Map<String, dynamic>
        ? json['category'] as Map<String, dynamic>
        : const <String, dynamic>{};
    final digitalMap = json['digitalFile'] is Map<String, dynamic>
        ? json['digitalFile'] as Map<String, dynamic>
        : null;

    return SellerDocumentItem(
      id: (json['id'] as String?) ?? '',
      title: (json['title'] as String?) ?? '',
      shortSummary: (json['shortSummary'] as String?) ?? '',
      fullDescription: (json['fullDescription'] as String?) ?? '',
      category: CatalogDocumentCategoryRef.fromJson(categoryMap),
      docType: CatalogDocumentType.fromWire(json['docType'] as String?),
      priceAmount: (json['priceAmount'] as num?)?.toInt() ?? 0,
      currency: (json['currency'] as String?) ?? 'XOF',
      countryCode: (json['countryCode'] as String?) ?? 'BF',
      hasCover: json['hasCover'] == true,
      coverUrl: json['coverUrl'] as String?,
      stockQuantity: (json['stockQuantity'] as num?)?.toInt() ?? 0,
      validationStatus: SellerDocumentStatus.fromWire(json['validationStatus'] as String?),
      rejectionReason: json['rejectionReason'] as String?,
      rightsCertified: json['rightsCertified'] != false,
      digitalFile: digitalMap == null ? null : SellerDigitalFileInfo.fromJson(digitalMap),
      createdAt: (json['createdAt'] as String?) ?? '',
      updatedAt: (json['updatedAt'] as String?) ?? '',
    );
  }

  final String id;
  final String title;
  final String shortSummary;
  final String fullDescription;
  final CatalogDocumentCategoryRef category;
  final CatalogDocumentType docType;
  final int priceAmount;
  final String currency;
  final String countryCode;
  final bool hasCover;
  final String? coverUrl;
  final int stockQuantity;
  final SellerDocumentStatus validationStatus;
  final String? rejectionReason;
  final bool rightsCertified;
  final SellerDigitalFileInfo? digitalFile;
  final String createdAt;
  final String updatedAt;
}

class SellerCountryOption {
  const SellerCountryOption({
    required this.code,
    required this.currency,
  });

  factory SellerCountryOption.fromJson(Map<String, dynamic> json) {
    return SellerCountryOption(
      code: (json['code'] as String?) ?? 'BF',
      currency: (json['currency'] as String?) ?? 'XOF',
    );
  }

  final String code;
  final String currency;
}

class SellerPublishingConfig {
  const SellerPublishingConfig({
    required this.allowPhysical,
    required this.allowDigital,
    required this.requireDocumentApproval,
    required this.maxCoverSizeBytes,
    this.maxDigitalFileSizeBytes = 25 * 1024 * 1024,
    required this.countries,
    required this.categories,
  });

  factory SellerPublishingConfig.fromJson(Map<String, dynamic> json) {
    final salesRules = json['salesRules'] is Map<String, dynamic>
        ? json['salesRules'] as Map<String, dynamic>
        : const <String, dynamic>{};
    final rawCountries = json['countries'];
    final rawCategories = json['categories'];

    return SellerPublishingConfig(
      allowPhysical: salesRules['allowPhysical'] != false,
      allowDigital: salesRules['allowDigital'] != false,
      requireDocumentApproval: salesRules['requireDocumentApproval'] != false,
      maxCoverSizeBytes: (json['maxCoverSizeBytes'] as num?)?.toInt() ?? (3 * 1024 * 1024),
      maxDigitalFileSizeBytes:
          (json['maxDigitalFileSizeBytes'] as num?)?.toInt() ?? (25 * 1024 * 1024),
      countries: rawCountries is List
          ? rawCountries.whereType<Map<String, dynamic>>().map(SellerCountryOption.fromJson).toList()
          : const [SellerCountryOption(code: 'BF', currency: 'XOF')],
      categories: rawCategories is List
          ? rawCategories.whereType<Map<String, dynamic>>().map(CatalogCategory.fromJson).toList()
          : const <CatalogCategory>[],
    );
  }

  final bool allowPhysical;
  final bool allowDigital;
  final bool requireDocumentApproval;
  final int maxCoverSizeBytes;
  final int maxDigitalFileSizeBytes;
  final List<SellerCountryOption> countries;
  final List<CatalogCategory> categories;
}

class SellerDocumentsPage {
  const SellerDocumentsPage({
    required this.documents,
    required this.total,
    required this.hasMore,
    required this.countsByStatus,
  });

  factory SellerDocumentsPage.fromJson(Map<String, dynamic> json) {
    final rawDocs = json['documents'];
    final rawCounts = json['countsByStatus'];
    final counts = <String, int>{};
    if (rawCounts is Map<String, dynamic>) {
      for (final entry in rawCounts.entries) {
        counts[entry.key] = (entry.value as num?)?.toInt() ?? 0;
      }
    }

    return SellerDocumentsPage(
      documents: rawDocs is List
          ? rawDocs.whereType<Map<String, dynamic>>().map(SellerDocumentItem.fromJson).toList()
          : const <SellerDocumentItem>[],
      total: (json['total'] as num?)?.toInt() ?? 0,
      hasMore: json['hasMore'] == true,
      countsByStatus: counts,
    );
  }

  final List<SellerDocumentItem> documents;
  final int total;
  final bool hasMore;
  final Map<String, int> countsByStatus;
}

class SellerDocumentDraft {
  const SellerDocumentDraft({
    required this.title,
    required this.shortSummary,
    required this.fullDescription,
    required this.categoryId,
    required this.docType,
    required this.priceAmount,
    required this.countryCode,
    required this.stockQuantity,
    required this.rightsCertified,
  });

  final String title;
  final String shortSummary;
  final String fullDescription;
  final String categoryId;
  final CatalogDocumentType docType;
  final int priceAmount;
  final String countryCode;
  final int stockQuantity;
  final bool rightsCertified;

  Map<String, dynamic> toJson() {
    return {
      'title': title.trim(),
      'shortSummary': shortSummary.trim(),
      'fullDescription': fullDescription.trim(),
      'categoryId': categoryId,
      'docType': docType.wireValue,
      'priceAmount': priceAmount,
      'countryCode': countryCode.toUpperCase(),
      'stockQuantity': docType == CatalogDocumentType.physical ? stockQuantity : 0,
      'rightsCertified': rightsCertified,
    };
  }
}

class PickedCoverImage {
  const PickedCoverImage({
    required this.fileName,
    required this.mimeType,
    required this.bytes,
  });

  final String fileName;
  final String mimeType;
  final Uint8List bytes;
}

class PickedDigitalFile {
  const PickedDigitalFile({
    required this.fileName,
    required this.mimeType,
    required this.bytes,
  });

  final String fileName;
  final String mimeType;
  final Uint8List bytes;

  bool get hasPdfMagicHeader {
    return bytes.length >= 5 &&
        bytes[0] == 0x25 &&
        bytes[1] == 0x50 &&
        bytes[2] == 0x44 &&
        bytes[3] == 0x46 &&
        bytes[4] == 0x2d;
  }

  String get formattedSize => formatBytesLabel(bytes.length);
}
