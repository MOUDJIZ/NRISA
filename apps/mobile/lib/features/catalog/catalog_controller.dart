import 'package:flutter/foundation.dart';

import '../auth/auth_controller.dart';
import '../auth/auth_models.dart';
import 'catalog_api_client.dart';
import 'catalog_models.dart';
import 'document_social_api_client.dart';
import 'low_bandwidth_controller.dart';

class _CachedCatalogSnapshot {
  const _CachedCatalogSnapshot({
    required this.pageResult,
    required this.documents,
  });

  final CatalogPageResult pageResult;
  final List<CatalogDocumentSummary> documents;
}

class CatalogController extends ChangeNotifier {
  CatalogController({
    required this.apiClient,
    required this.authController,
    DocumentSocialApiClient? socialApiClient,
    LowBandwidthController? lowBandwidthController,
    CatalogSearchFilter initialFilter = const CatalogSearchFilter(),
    this.preserveCustomLimit = false,
  })  : socialApiClient = socialApiClient ?? HttpDocumentSocialApiClient(),
        _ownsLowBandwidth = lowBandwidthController == null,
        lowBandwidthController = lowBandwidthController ?? LowBandwidthController(),
        _filter = initialFilter,
        _lastAuthMode = authController.mode {
    authController.addListener(_handleAuthChanged);
    this.lowBandwidthController.addListener(_handleLowBandwidthChanged);
    _lastLowBandwidthEnabled = this.lowBandwidthController.enabled;
  }

  final CatalogApiClient apiClient;
  final AuthController authController;
  final DocumentSocialApiClient socialApiClient;
  final LowBandwidthController lowBandwidthController;
  final bool _ownsLowBandwidth;
  final bool preserveCustomLimit;

  List<CatalogCategory> _categories = const <CatalogCategory>[];
  CatalogPageResult? _pageResult;
  List<CatalogDocumentSummary> _documents = const <CatalogDocumentSummary>[];
  CatalogSearchFilter _filter;
  bool _isLoading = false;
  bool _isRefreshing = false;
  bool _isLoadingMore = false;
  bool _hasLoadedOnce = false;
  bool _showingCachedData = false;
  String? _errorMessage;
  String? _loadMoreError;
  int _requestVersion = 0;
  bool _disposed = false;
  AuthMode _lastAuthMode;
  late bool _lastLowBandwidthEnabled;

  final Map<String, _CachedCatalogSnapshot> _pageCache = {};
  final Map<String, CatalogDocumentDetail> _detailCache = {};
  static const int _maxCacheEntries = 24;

  List<CatalogCategory> get categories => _categories;
  CatalogPageResult? get pageResult => _pageResult;
  List<CatalogDocumentSummary> get documents => _documents;
  CatalogSearchFilter get filter => _filter;
  bool get isLoading => _isLoading;
  bool get isRefreshing => _isRefreshing;
  bool get isLoadingMore => _isLoadingMore;
  bool get hasLoadedOnce => _hasLoadedOnce;
  bool get showingCachedData => _showingCachedData;
  String? get errorMessage => _errorMessage;
  String? get loadMoreError => _loadMoreError;
  bool get isGuest => authController.mode == AuthMode.guest;

  bool get hasMore {
    final page = _pageResult;
    if (page == null) return false;
    return page.hasMore && _documents.length < page.visibleTotal;
  }

  bool get hasActiveFilters {
    return (_filter.category != null && _filter.category!.isNotEmpty) ||
        _filter.type != null ||
        _filter.inStock != null ||
        _filter.favoritesOnly ||
        _filter.minPrice != null ||
        _filter.maxPrice != null ||
        _filter.sort != CatalogSortOption.recent;
  }

  int get activeFilterCount {
    var count = 0;
    if (_filter.category != null && _filter.category!.isNotEmpty) count += 1;
    if (_filter.type != null) count += 1;
    if (_filter.inStock != null) count += 1;
    if (_filter.favoritesOnly) count += 1;
    if (_filter.minPrice != null || _filter.maxPrice != null) count += 1;
    if (_filter.sort != CatalogSortOption.recent) count += 1;
    return count;
  }

  void _safeNotify() {
    if (!_disposed) {
      notifyListeners();
    }
  }

  CatalogSearchFilter _buildEffectiveFilter({required int offset}) {
    final targetLimit =
        preserveCustomLimit ? _filter.limit : lowBandwidthController.defaultPageSize;
    return _filter.copyWith(
      compact: lowBandwidthController.useCompactResponses,
      limit: targetLimit,
      offset: offset,
    );
  }

  String _cacheKeyFor(CatalogSearchFilter f) {
    final modeTag = authController.mode.name;
    return '$modeTag|${f.query ?? ''}|${f.category ?? ''}|${f.type?.wireValue ?? ''}|'
        '${f.country ?? ''}|${f.minPrice ?? ''}|${f.maxPrice ?? ''}|'
        '${f.inStock ?? ''}|${f.favoritesOnly}|${f.sort.wireValue}|${f.compact}';
  }

  void _putPageCache(String key, _CachedCatalogSnapshot snapshot) {
    if (_pageCache.length >= _maxCacheEntries && !_pageCache.containsKey(key)) {
      _pageCache.remove(_pageCache.keys.first);
    }
    _pageCache[key] = snapshot;
  }

  void _putDetailCache(String key, CatalogDocumentDetail detail) {
    if (_detailCache.length >= _maxCacheEntries && !_detailCache.containsKey(key)) {
      _detailCache.remove(_detailCache.keys.first);
    }
    _detailCache[key] = detail;
  }

  bool _isRecoverableNetworkError(AuthApiException e) {
    return e.code == 'NETWORK_UNAVAILABLE' ||
        e.code == 'NETWORK_TIMEOUT' ||
        e.code == 'NETWORK_ERROR';
  }

  void _handleAuthChanged() {
    final currentMode = authController.mode;
    if (currentMode == _lastAuthMode) return;
    _lastAuthMode = currentMode;

    if (currentMode == AuthMode.unauthenticated) {
      _hasLoadedOnce = false;
      _pageResult = null;
      _documents = const <CatalogDocumentSummary>[];
      _showingCachedData = false;
      _errorMessage = null;
      _loadMoreError = null;
      _safeNotify();
      return;
    }

    if (_hasLoadedOnce) {
      refresh();
    }
  }

  void _handleLowBandwidthChanged() {
    final nextEnabled = lowBandwidthController.enabled;
    if (nextEnabled == _lastLowBandwidthEnabled) return;
    _lastLowBandwidthEnabled = nextEnabled;

    if (_hasLoadedOnce && authController.mode != AuthMode.unauthenticated) {
      _reloadDocuments();
    }
  }

  Future<T> _runRequest<T>(Future<T> Function(String? accessToken) action) async {
    final stopwatch = Stopwatch()..start();
    try {
      final result = authController.mode == AuthMode.authenticated
          ? await authController.runAuthenticated((token) => action(token))
          : await action(null);
      stopwatch.stop();
      lowBandwidthController.reportRequestDuration(stopwatch.elapsed);
      return result;
    } on AuthApiException catch (e) {
      stopwatch.stop();
      if (e.code == 'NETWORK_TIMEOUT') {
        lowBandwidthController.reportNetworkTimeout();
      }
      rethrow;
    }
  }

  Future<void> loadInitial() async {
    if (_isLoading || _hasLoadedOnce) return;
    await _loadAll(showInitialLoader: true);
  }

  Future<void> refresh() async {
    await _loadAll(showInitialLoader: !_hasLoadedOnce);
  }

  Future<void> _loadAll({required bool showInitialLoader}) async {
    final version = ++_requestVersion;
    final effectiveFilter = _buildEffectiveFilter(offset: 0);
    final cacheKey = _cacheKeyFor(effectiveFilter);

    if (showInitialLoader) {
      _isLoading = true;
    } else {
      _isRefreshing = true;
    }
    _isLoadingMore = false;
    _errorMessage = null;
    _loadMoreError = null;
    _safeNotify();

    try {
      final results = await Future.wait<dynamic>([
        _runRequest((token) => apiClient.fetchCategories(
              country: effectiveFilter.country,
              accessToken: token,
            )),
        _runRequest((token) => apiClient.searchDocuments(
              filter: effectiveFilter,
              accessToken: token,
            )),
      ]);

      if (version != _requestVersion || _disposed) return;

      final page = results[1] as CatalogPageResult;
      _categories = results[0] as List<CatalogCategory>;
      _pageResult = page;
      _documents = List<CatalogDocumentSummary>.unmodifiable(page.documents);
      _hasLoadedOnce = true;
      _showingCachedData = false;
      _errorMessage = null;
      _putPageCache(
        cacheKey,
        _CachedCatalogSnapshot(pageResult: page, documents: _documents),
      );
    } on AuthApiException catch (e) {
      if (version != _requestVersion || _disposed) return;
      final cached = _pageCache[cacheKey];
      if (_isRecoverableNetworkError(e) && cached != null) {
        _pageResult = cached.pageResult;
        _documents = cached.documents;
        _hasLoadedOnce = true;
        _showingCachedData = true;
        _errorMessage = null;
      } else {
        _errorMessage = e.message;
      }
    } catch (_) {
      if (version != _requestVersion || _disposed) return;
      _errorMessage = 'Impossible de charger le catalogue pour le moment.';
    } finally {
      if (version == _requestVersion && !_disposed) {
        _isLoading = false;
        _isRefreshing = false;
        _safeNotify();
      }
    }
  }

  Future<void> _reloadDocuments() async {
    final version = ++_requestVersion;
    final effectiveFilter = _buildEffectiveFilter(offset: 0);
    final cacheKey = _cacheKeyFor(effectiveFilter);

    _isLoading = true;
    _isLoadingMore = false;
    _errorMessage = null;
    _loadMoreError = null;
    _safeNotify();

    try {
      final result = await _runRequest(
        (token) => apiClient.searchDocuments(
          filter: effectiveFilter,
          accessToken: token,
        ),
      );
      if (version != _requestVersion || _disposed) return;

      _pageResult = result;
      _documents = List<CatalogDocumentSummary>.unmodifiable(result.documents);
      _hasLoadedOnce = true;
      _showingCachedData = false;
      _errorMessage = null;
      _putPageCache(
        cacheKey,
        _CachedCatalogSnapshot(pageResult: result, documents: _documents),
      );
    } on AuthApiException catch (e) {
      if (version != _requestVersion || _disposed) return;
      final cached = _pageCache[cacheKey];
      if (_isRecoverableNetworkError(e) && cached != null) {
        _pageResult = cached.pageResult;
        _documents = cached.documents;
        _hasLoadedOnce = true;
        _showingCachedData = true;
        _errorMessage = null;
      } else {
        _errorMessage = e.message;
      }
    } catch (_) {
      if (version != _requestVersion || _disposed) return;
      _errorMessage = 'Impossible de charger les documents pour le moment.';
    } finally {
      if (version == _requestVersion && !_disposed) {
        _isLoading = false;
        _safeNotify();
      }
    }
  }

  Future<void> loadMore() async {
    if (_isLoading || _isRefreshing || _isLoadingMore || !hasMore) return;

    final version = _requestVersion;
    final nextOffset = _pageResult?.nextOffset ?? _documents.length;
    final nextFilter = _buildEffectiveFilter(offset: nextOffset);
    final cacheKey = _cacheKeyFor(_buildEffectiveFilter(offset: 0));

    _isLoadingMore = true;
    _loadMoreError = null;
    _safeNotify();

    try {
      final result = await _runRequest(
        (token) => apiClient.searchDocuments(
          filter: nextFilter,
          accessToken: token,
        ),
      );
      if (version != _requestVersion || _disposed) return;

      final existingIds = _documents.map((d) => d.id).toSet();
      final merged = <CatalogDocumentSummary>[
        ..._documents,
        for (final doc in result.documents)
          if (!existingIds.contains(doc.id)) doc,
      ];

      _pageResult = result;
      _documents = List<CatalogDocumentSummary>.unmodifiable(merged);
      _showingCachedData = false;
      _loadMoreError = null;
      _putPageCache(
        cacheKey,
        _CachedCatalogSnapshot(pageResult: result, documents: _documents),
      );
    } on AuthApiException catch (e) {
      if (version != _requestVersion || _disposed) return;
      _loadMoreError = e.message;
    } catch (_) {
      if (version != _requestVersion || _disposed) return;
      _loadMoreError = 'Impossible de charger la page suivante.';
    } finally {
      if (version == _requestVersion && !_disposed) {
        _isLoadingMore = false;
        _safeNotify();
      }
    }
  }

  Future<void> selectCategory(String? slug) async {
    final normalized = (slug == null || slug.trim().isEmpty) ? null : slug.trim();
    if (_filter.category == normalized && _hasLoadedOnce) return;

    _filter = _filter.copyWith(
      category: normalized,
      clearCategory: normalized == null,
      offset: 0,
    );
    await _reloadDocuments();
  }

  Future<void> updateSearchQuery(String query) async {
    final normalized = query.trim();
    final nextQuery = normalized.isEmpty ? null : normalized;
    if (_filter.query == nextQuery && _hasLoadedOnce) return;

    _filter = _filter.copyWith(
      query: nextQuery,
      clearQuery: nextQuery == null,
      offset: 0,
    );
    await _reloadDocuments();
  }

  Future<void> applyFilters({
    CatalogDocumentType? type,
    bool clearType = false,
    bool? inStock,
    bool clearInStock = false,
    int? minPrice,
    bool clearMinPrice = false,
    int? maxPrice,
    bool clearMaxPrice = false,
    CatalogSortOption? sort,
  }) async {
    _filter = _filter.copyWith(
      type: type,
      clearType: clearType,
      inStock: inStock,
      clearInStock: clearInStock,
      minPrice: minPrice,
      clearMinPrice: clearMinPrice,
      maxPrice: maxPrice,
      clearMaxPrice: clearMaxPrice,
      sort: sort,
      offset: 0,
    );
    await _reloadDocuments();
  }

  Future<void> setFavoritesOnly(bool enabled) async {
    if (_filter.favoritesOnly == enabled && _hasLoadedOnce) return;
    _filter = _filter.copyWith(favoritesOnly: enabled, offset: 0);
    await _reloadDocuments();
  }

  Future<void> selectSort(CatalogSortOption sort) async {
    if (_filter.sort == sort && _hasLoadedOnce) return;
    _filter = _filter.copyWith(sort: sort, offset: 0);
    await _reloadDocuments();
  }

  void applyFavoriteState(
    String documentId, {
    required bool isFavorite,
    required int favoritesCount,
  }) {
    var changed = false;
    final nextDocs = <CatalogDocumentSummary>[];
    for (final doc in _documents) {
      if (doc.id == documentId) {
        changed = true;
        if (_filter.favoritesOnly && !isFavorite) {
          continue;
        }
        nextDocs.add(doc.copyWith(isFavorite: isFavorite, favoritesCount: favoritesCount));
      } else {
        nextDocs.add(doc);
      }
    }
    if (changed) {
      _documents = List<CatalogDocumentSummary>.unmodifiable(nextDocs);
    }

    for (final key in _detailCache.keys.toList()) {
      final cached = _detailCache[key];
      if (cached != null && cached.id == documentId) {
        _detailCache[key] = cached.copyWith(
          isFavorite: isFavorite,
          favoritesCount: favoritesCount,
        );
      }
    }

    if (changed) {
      _safeNotify();
    }
  }

  void applyRatingSummary(
    String documentId, {
    required double average,
    required int count,
  }) {
    var changed = false;
    final nextDocs = _documents.map((doc) {
      if (doc.id == documentId) {
        changed = true;
        return doc.copyWith(ratingAverage: average, ratingCount: count);
      }
      return doc;
    }).toList();
    if (changed) {
      _documents = List<CatalogDocumentSummary>.unmodifiable(nextDocs);
    }

    for (final key in _detailCache.keys.toList()) {
      final cached = _detailCache[key];
      if (cached != null && cached.id == documentId) {
        _detailCache[key] = cached.copyWith(ratingAverage: average, ratingCount: count);
      }
    }

    if (changed) {
      _safeNotify();
    }
  }

  Future<FavoriteToggleResult?> toggleFavorite(CatalogDocumentSummary doc) async {
    if (authController.mode != AuthMode.authenticated) return null;

    final previousFav = doc.isFavorite;
    final previousCount = doc.favoritesCount;
    final optimisticFav = !previousFav;
    final optimisticCount = optimisticFav
        ? previousCount + 1
        : (previousCount > 0 ? previousCount - 1 : 0);

    applyFavoriteState(
      doc.id,
      isFavorite: optimisticFav,
      favoritesCount: optimisticCount,
    );

    try {
      final result = await authController.runAuthenticated(
        (token) => optimisticFav
            ? socialApiClient.addFavorite(documentId: doc.id, accessToken: token)
            : socialApiClient.removeFavorite(documentId: doc.id, accessToken: token),
      );
      applyFavoriteState(
        doc.id,
        isFavorite: result.isFavorite,
        favoritesCount: result.favoritesCount,
      );
      return result;
    } catch (_) {
      applyFavoriteState(
        doc.id,
        isFavorite: previousFav,
        favoritesCount: previousCount,
      );
      rethrow;
    }
  }

  Future<void> resetFilters({bool keepQuery = false}) async {
    _filter = CatalogSearchFilter(
      query: keepQuery ? _filter.query : null,
      country: _filter.country,
      limit: _filter.limit,
    );
    await _reloadDocuments();
  }

  Future<CatalogDocumentDetail> loadDocumentDetail(String documentId) async {
    final detailKey = '${authController.mode.name}|$documentId';
    try {
      final detail = await _runRequest(
        (token) => apiClient.fetchDocumentDetail(
          documentId: documentId,
          accessToken: token,
        ),
      );
      _putDetailCache(detailKey, detail);
      return detail;
    } on AuthApiException catch (e) {
      final cached = _detailCache[detailKey];
      if (_isRecoverableNetworkError(e) && cached != null) {
        return cached;
      }
      rethrow;
    }
  }

  @override
  void dispose() {
    _disposed = true;
    authController.removeListener(_handleAuthChanged);
    lowBandwidthController.removeListener(_handleLowBandwidthChanged);
    if (_ownsLowBandwidth) {
      lowBandwidthController.dispose();
    }
    super.dispose();
  }
}
