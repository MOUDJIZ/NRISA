enum CatalogDocumentType {
  physical('physical', 'Physique'),
  digital('digital', 'Numérique');

  const CatalogDocumentType(this.wireValue, this.label);
  final String wireValue;
  final String label;

  static CatalogDocumentType fromWire(String? raw) {
    return CatalogDocumentType.values.firstWhere(
      (t) => t.wireValue == raw,
      orElse: () => CatalogDocumentType.digital,
    );
  }
}

enum CatalogSortOption {
  recent('recent', 'Par défaut'),
  priceAsc('price_asc', 'Prix croissant'),
  priceDesc('price_desc', 'Prix décroissant'),
  ratingDesc('rating_desc', 'Mieux notés'),
  titleAsc('title_asc', 'Titre (A-Z)');

  const CatalogSortOption(this.wireValue, this.label);
  final String wireValue;
  final String label;
}

class CatalogCategory {
  const CatalogCategory({
    required this.id,
    required this.slug,
    required this.name,
    required this.description,
    required this.iconName,
    required this.displayOrder,
    required this.documentCount,
  });

  factory CatalogCategory.fromJson(Map<String, dynamic> json) {
    return CatalogCategory(
      id: (json['id'] as String?) ?? '',
      slug: (json['slug'] as String?) ?? '',
      name: (json['name'] as String?) ?? '',
      description: (json['description'] as String?) ?? '',
      iconName: (json['iconName'] as String?) ?? 'book-open',
      displayOrder: (json['displayOrder'] as num?)?.toInt() ?? 0,
      documentCount: (json['documentCount'] as num?)?.toInt() ?? 0,
    );
  }

  final String id;
  final String slug;
  final String name;
  final String description;
  final String iconName;
  final int displayOrder;
  final int documentCount;
}

class CatalogDocumentCategoryRef {
  const CatalogDocumentCategoryRef({
    this.id,
    required this.slug,
    required this.name,
  });

  factory CatalogDocumentCategoryRef.fromJson(Map<String, dynamic> json) {
    return CatalogDocumentCategoryRef(
      id: json['id'] as String?,
      slug: (json['slug'] as String?) ?? '',
      name: (json['name'] as String?) ?? '',
    );
  }

  final String? id;
  final String slug;
  final String name;
}

class CatalogDocumentSummary {
  const CatalogDocumentSummary({
    required this.id,
    required this.title,
    required this.shortSummary,
    required this.summaryTruncated,
    required this.category,
    required this.docType,
    required this.priceAmount,
    required this.currency,
    required this.countryCode,
    required this.hasCover,
    this.coverUrl,
    required this.inStock,
    this.pageCount,
    required this.sellerName,
    this.ratingAverage = 0.0,
    this.ratingCount = 0,
    this.favoritesCount = 0,
    this.isFavorite = false,
    required this.createdAt,
  });

  factory CatalogDocumentSummary.fromJson(Map<String, dynamic> json) {
    final categoryMap = json['category'] is Map<String, dynamic>
        ? json['category'] as Map<String, dynamic>
        : const <String, dynamic>{};

    return CatalogDocumentSummary(
      id: (json['id'] as String?) ?? '',
      title: (json['title'] as String?) ?? '',
      shortSummary: (json['shortSummary'] as String?) ?? '',
      summaryTruncated: json['summaryTruncated'] == true,
      category: CatalogDocumentCategoryRef.fromJson(categoryMap),
      docType: CatalogDocumentType.fromWire(json['docType'] as String?),
      priceAmount: (json['priceAmount'] as num?)?.toInt() ?? 0,
      currency: (json['currency'] as String?) ?? 'XOF',
      countryCode: (json['countryCode'] as String?) ?? 'BF',
      hasCover: json['hasCover'] == true,
      coverUrl: json['coverUrl'] as String?,
      inStock: json['inStock'] != false,
      pageCount: (json['pageCount'] as num?)?.toInt(),
      sellerName: (json['sellerName'] as String?) ?? '',
      ratingAverage: (json['ratingAverage'] as num?)?.toDouble() ?? 0.0,
      ratingCount: (json['ratingCount'] as num?)?.toInt() ?? 0,
      favoritesCount: (json['favoritesCount'] as num?)?.toInt() ?? 0,
      isFavorite: json['isFavorite'] == true,
      createdAt: (json['createdAt'] as String?) ?? '',
    );
  }

  final String id;
  final String title;
  final String shortSummary;
  final bool summaryTruncated;
  final CatalogDocumentCategoryRef category;
  final CatalogDocumentType docType;
  final int priceAmount;
  final String currency;
  final String countryCode;
  final bool hasCover;
  final String? coverUrl;
  final bool inStock;
  final int? pageCount;
  final String sellerName;
  final double ratingAverage;
  final int ratingCount;
  final int favoritesCount;
  final bool isFavorite;
  final String createdAt;

  CatalogDocumentSummary copyWith({
    double? ratingAverage,
    int? ratingCount,
    int? favoritesCount,
    bool? isFavorite,
  }) {
    return CatalogDocumentSummary(
      id: id,
      title: title,
      shortSummary: shortSummary,
      summaryTruncated: summaryTruncated,
      category: category,
      docType: docType,
      priceAmount: priceAmount,
      currency: currency,
      countryCode: countryCode,
      hasCover: hasCover,
      coverUrl: coverUrl,
      inStock: inStock,
      pageCount: pageCount,
      sellerName: sellerName,
      ratingAverage: ratingAverage ?? this.ratingAverage,
      ratingCount: ratingCount ?? this.ratingCount,
      favoritesCount: favoritesCount ?? this.favoritesCount,
      isFavorite: isFavorite ?? this.isFavorite,
      createdAt: createdAt,
    );
  }
}

class CatalogDocumentDetail {
  const CatalogDocumentDetail({
    required this.id,
    required this.accessLevel,
    required this.title,
    required this.shortSummary,
    this.fullDescription,
    required this.category,
    required this.docType,
    required this.priceAmount,
    required this.currency,
    required this.countryCode,
    required this.hasCover,
    this.coverUrl,
    required this.inStock,
    this.stockQuantity,
    this.pageCount,
    required this.rightsCertified,
    required this.sellerId,
    required this.sellerName,
    required this.requiresAuthForFullText,
    required this.requiresAuthForPurchase,
    this.ratingAverage = 0.0,
    this.ratingCount = 0,
    this.favoritesCount = 0,
    this.isFavorite = false,
    required this.createdAt,
    required this.updatedAt,
  });

  factory CatalogDocumentDetail.fromJson(Map<String, dynamic> json) {
    final categoryMap = json['category'] is Map<String, dynamic>
        ? json['category'] as Map<String, dynamic>
        : const <String, dynamic>{};
    final sellerMap = json['seller'] is Map<String, dynamic>
        ? json['seller'] as Map<String, dynamic>
        : const <String, dynamic>{};

    return CatalogDocumentDetail(
      id: (json['id'] as String?) ?? '',
      accessLevel: (json['accessLevel'] as String?) ?? 'visitor_preview',
      title: (json['title'] as String?) ?? '',
      shortSummary: (json['shortSummary'] as String?) ?? '',
      fullDescription: json['fullDescription'] as String?,
      category: CatalogDocumentCategoryRef.fromJson(categoryMap),
      docType: CatalogDocumentType.fromWire(json['docType'] as String?),
      priceAmount: (json['priceAmount'] as num?)?.toInt() ?? 0,
      currency: (json['currency'] as String?) ?? 'XOF',
      countryCode: (json['countryCode'] as String?) ?? 'BF',
      hasCover: json['hasCover'] == true,
      coverUrl: json['coverUrl'] as String?,
      inStock: json['inStock'] != false,
      stockQuantity: (json['stockQuantity'] as num?)?.toInt(),
      pageCount: (json['pageCount'] as num?)?.toInt(),
      rightsCertified: json['rightsCertified'] == true,
      sellerId: (sellerMap['id'] as String?) ?? '',
      sellerName: (sellerMap['fullName'] as String?) ?? '',
      requiresAuthForFullText: json['requiresAuthForFullText'] != false,
      requiresAuthForPurchase: json['requiresAuthForPurchase'] != false,
      ratingAverage: (json['ratingAverage'] as num?)?.toDouble() ?? 0.0,
      ratingCount: (json['ratingCount'] as num?)?.toInt() ?? 0,
      favoritesCount: (json['favoritesCount'] as num?)?.toInt() ?? 0,
      isFavorite: json['isFavorite'] == true,
      createdAt: (json['createdAt'] as String?) ?? '',
      updatedAt: (json['updatedAt'] as String?) ?? '',
    );
  }

  final String id;
  final String accessLevel;
  final String title;
  final String shortSummary;
  final String? fullDescription;
  final CatalogDocumentCategoryRef category;
  final CatalogDocumentType docType;
  final int priceAmount;
  final String currency;
  final String countryCode;
  final bool hasCover;
  final String? coverUrl;
  final bool inStock;
  final int? stockQuantity;
  final int? pageCount;
  final bool rightsCertified;
  final String sellerId;
  final String sellerName;
  final bool requiresAuthForFullText;
  final bool requiresAuthForPurchase;
  final double ratingAverage;
  final int ratingCount;
  final int favoritesCount;
  final bool isFavorite;
  final String createdAt;
  final String updatedAt;

  CatalogDocumentDetail copyWith({
    double? ratingAverage,
    int? ratingCount,
    int? favoritesCount,
    bool? isFavorite,
  }) {
    return CatalogDocumentDetail(
      id: id,
      accessLevel: accessLevel,
      title: title,
      shortSummary: shortSummary,
      fullDescription: fullDescription,
      category: category,
      docType: docType,
      priceAmount: priceAmount,
      currency: currency,
      countryCode: countryCode,
      hasCover: hasCover,
      coverUrl: coverUrl,
      inStock: inStock,
      stockQuantity: stockQuantity,
      pageCount: pageCount,
      rightsCertified: rightsCertified,
      sellerId: sellerId,
      sellerName: sellerName,
      requiresAuthForFullText: requiresAuthForFullText,
      requiresAuthForPurchase: requiresAuthForPurchase,
      ratingAverage: ratingAverage ?? this.ratingAverage,
      ratingCount: ratingCount ?? this.ratingCount,
      favoritesCount: favoritesCount ?? this.favoritesCount,
      isFavorite: isFavorite ?? this.isFavorite,
      createdAt: createdAt,
      updatedAt: updatedAt,
    );
  }
}

class CatalogSearchFilter {
  const CatalogSearchFilter({
    this.query,
    this.category,
    this.type,
    this.country,
    this.minPrice,
    this.maxPrice,
    this.inStock,
    this.favoritesOnly = false,
    this.compact = false,
    this.sort = CatalogSortOption.recent,
    this.limit = 20,
    this.offset = 0,
  });

  final String? query;
  final String? category;
  final CatalogDocumentType? type;
  final String? country;
  final int? minPrice;
  final int? maxPrice;
  final bool? inStock;
  final bool favoritesOnly;
  final bool compact;
  final CatalogSortOption sort;
  final int limit;
  final int offset;

  Map<String, String> toQueryParameters() {
    final params = <String, String>{
      'sort': sort.wireValue,
      'limit': limit.toString(),
      'offset': offset.toString(),
    };
    final q = query?.trim();
    if (q != null && q.isNotEmpty) {
      params['q'] = q;
    }
    final cat = category?.trim();
    if (cat != null && cat.isNotEmpty) {
      params['category'] = cat;
    }
    if (type != null) {
      params['type'] = type!.wireValue;
    }
    final c = country?.trim();
    if (c != null && c.isNotEmpty) {
      params['country'] = c.toUpperCase();
    }
    if (minPrice != null) {
      params['minPrice'] = minPrice.toString();
    }
    if (maxPrice != null) {
      params['maxPrice'] = maxPrice.toString();
    }
    if (inStock != null) {
      params['inStock'] = inStock! ? 'true' : 'false';
    }
    if (favoritesOnly) {
      params['favoritesOnly'] = 'true';
    }
    if (compact) {
      params['compact'] = 'true';
    }
    return params;
  }

  CatalogSearchFilter copyWith({
    String? query,
    bool clearQuery = false,
    String? category,
    bool clearCategory = false,
    CatalogDocumentType? type,
    bool clearType = false,
    String? country,
    bool clearCountry = false,
    int? minPrice,
    bool clearMinPrice = false,
    int? maxPrice,
    bool clearMaxPrice = false,
    bool? inStock,
    bool clearInStock = false,
    bool? favoritesOnly,
    bool? compact,
    CatalogSortOption? sort,
    int? limit,
    int? offset,
  }) {
    return CatalogSearchFilter(
      query: clearQuery ? null : (query ?? this.query),
      category: clearCategory ? null : (category ?? this.category),
      type: clearType ? null : (type ?? this.type),
      country: clearCountry ? null : (country ?? this.country),
      minPrice: clearMinPrice ? null : (minPrice ?? this.minPrice),
      maxPrice: clearMaxPrice ? null : (maxPrice ?? this.maxPrice),
      inStock: clearInStock ? null : (inStock ?? this.inStock),
      favoritesOnly: favoritesOnly ?? this.favoritesOnly,
      compact: compact ?? this.compact,
      sort: sort ?? this.sort,
      limit: limit ?? this.limit,
      offset: offset ?? this.offset,
    );
  }
}

class CatalogPageResult {
  const CatalogPageResult({
    required this.documents,
    required this.total,
    required this.visibleTotal,
    required this.limit,
    required this.offset,
    required this.actor,
    required this.visitorLimited,
    required this.summaryMaxChars,
    required this.maxPublicDocuments,
    bool? hasMore,
    this.nextOffset,
    this.compact = false,
  }) : _hasMoreOverride = hasMore;

  factory CatalogPageResult.fromJson(Map<String, dynamic> json) {
    final rawDocs = json['documents'];
    final docs = rawDocs is List
        ? rawDocs.whereType<Map<String, dynamic>>().map(CatalogDocumentSummary.fromJson).toList()
        : const <CatalogDocumentSummary>[];
    final visitorRules = json['visitorRules'] is Map<String, dynamic>
        ? json['visitorRules'] as Map<String, dynamic>
        : const <String, dynamic>{};

    final offset = (json['offset'] as num?)?.toInt() ?? 0;
    final visibleTotal = (json['visibleTotal'] as num?)?.toInt() ?? docs.length;
    final computedHasMore = docs.isNotEmpty && (offset + docs.length) < visibleTotal;
    final hasMore = json['hasMore'] is bool ? json['hasMore'] as bool : computedHasMore;
    final nextOffset = json['nextOffset'] is num
        ? (json['nextOffset'] as num).toInt()
        : (hasMore ? offset + docs.length : null);

    return CatalogPageResult(
      documents: docs,
      total: (json['total'] as num?)?.toInt() ?? docs.length,
      visibleTotal: visibleTotal,
      limit: (json['limit'] as num?)?.toInt() ?? 20,
      offset: offset,
      actor: (json['actor'] as String?) ?? 'visitor',
      visitorLimited: json['visitorLimited'] == true,
      summaryMaxChars: (visitorRules['summaryMaxChars'] as num?)?.toInt() ?? 180,
      maxPublicDocuments: (visitorRules['maxPublicDocuments'] as num?)?.toInt() ?? 24,
      hasMore: hasMore,
      nextOffset: nextOffset,
      compact: json['compact'] == true,
    );
  }

  final List<CatalogDocumentSummary> documents;
  final int total;
  final int visibleTotal;
  final int limit;
  final int offset;
  final String actor;
  final bool visitorLimited;
  final int summaryMaxChars;
  final int maxPublicDocuments;
  final bool? _hasMoreOverride;
  final int? nextOffset;
  final bool compact;

  bool get hasMore =>
      _hasMoreOverride ?? (documents.isNotEmpty && (offset + documents.length) < visibleTotal);
}
