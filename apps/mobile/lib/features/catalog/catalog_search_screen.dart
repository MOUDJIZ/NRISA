import 'dart:async';

import 'package:flutter/cupertino.dart';

import '../../components/nrisa_state_view.dart';
import '../../theme/branding_controller.dart';
import '../../theme/nrisa_theme.dart';
import '../auth/auth_controller.dart';
import '../auth/visitor_auth_prompt.dart';
import '../cart/cart_controller.dart';
import '../cart/cart_screen.dart';
import '../reader/pdf_page_renderer.dart';
import '../reader/reader_api_client.dart';
import '../reader/screen_security_service.dart';
import '../subscriptions/subscription_api_client.dart';
import 'catalog_controller.dart';
import 'catalog_models.dart';
import 'catalog_widgets.dart';
import 'document_detail_screen.dart';

class CatalogSearchScreen extends StatefulWidget {
  const CatalogSearchScreen({
    super.key,
    required this.controller,
    required this.authController,
    this.apiBaseUrl,
    this.readerClient,
    this.subscriptionClient,
    this.screenSecurityService,
    this.pdfPageRenderer,
  });

  final CatalogController controller;
  final AuthController authController;
  final String? apiBaseUrl;
  final ReaderApiClient? readerClient;
  final SubscriptionApiClient? subscriptionClient;
  final ScreenSecurityService? screenSecurityService;
  final PdfPageRenderer? pdfPageRenderer;

  @override
  State<CatalogSearchScreen> createState() => _CatalogSearchScreenState();
}

class _CatalogSearchScreenState extends State<CatalogSearchScreen> {
  final TextEditingController _searchController = TextEditingController();
  Timer? _debounce;

  @override
  void initState() {
    super.initState();
    Future.microtask(widget.controller.loadInitial);
  }

  @override
  void dispose() {
    _debounce?.cancel();
    _searchController.dispose();
    super.dispose();
  }

  void _onQueryChanged(String value) {
    _debounce?.cancel();
    _debounce = Timer(const Duration(milliseconds: 250), () {
      if (!mounted) return;
      widget.controller.updateSearchQuery(value);
    });
  }

  void _onQuerySubmitted(String value) {
    _debounce?.cancel();
    widget.controller.updateSearchQuery(value);
  }

  Future<void> _openFilterSheet() async {
    final selection = await showCatalogFilterSheet(
      context: context,
      currentFilter: widget.controller.filter,
      lowBandwidthController: widget.controller.lowBandwidthController,
    );
    if (selection == null || !mounted) return;

    if (selection.resetAll) {
      await widget.controller.resetFilters(keepQuery: true);
    } else {
      await widget.controller.applyFilters(
        type: selection.type,
        clearType: selection.type == null,
        inStock: selection.inStock,
        clearInStock: selection.inStock == null,
        sort: selection.sort,
      );
    }
  }

  Future<void> _handleToggleFavorite(CatalogDocumentSummary doc) async {
    if (widget.authController.mode != AuthMode.authenticated) {
      await showVisitorAuthPromptSheet(
        context: context,
        authController: widget.authController,
        action: PendingAuthAction(
          reason: VisitorAuthReason.viewFullDocument,
          documentId: doc.id,
          documentTitle: doc.title,
        ),
      );
      return;
    }
    try {
      await widget.controller.toggleFavorite(doc);
    } catch (_) {
      // L'état est restauré automatiquement par CatalogController
    }
  }

  void _openCart(CartController? cartController) {
    if (cartController == null) return;
    Navigator.of(context).push(
      CupertinoPageRoute<void>(
        builder: (_) => CartScreen(
          cartController: cartController,
          authController: widget.authController,
          apiBaseUrl: widget.apiBaseUrl,
        ),
      ),
    );
  }

  void _openDocument(CatalogDocumentSummary document) {
    Navigator.of(context).push(
      CupertinoPageRoute<void>(
        builder: (_) => DocumentDetailScreen(
          documentId: document.id,
          initialSummary: document,
          catalogController: widget.controller,
          authController: widget.authController,
          apiBaseUrl: widget.apiBaseUrl,
          readerClient: widget.readerClient,
          subscriptionClient: widget.subscriptionClient,
          screenSecurityService: widget.screenSecurityService,
          pdfPageRenderer: widget.pdfPageRenderer,
        ),
      ),
    );
  }

  bool _handleScroll(ScrollNotification notification) {
    if (widget.controller.lowBandwidthController.enabled) {
      return false;
    }
    if (notification.metrics.pixels >= notification.metrics.maxScrollExtent - 240 &&
        widget.controller.hasMore &&
        !widget.controller.isLoadingMore &&
        widget.controller.loadMoreError == null) {
      widget.controller.loadMore();
    }
    return false;
  }

  @override
  Widget build(BuildContext context) {
    final lowBandwidth = widget.controller.lowBandwidthController;

    return ListenableBuilder(
      listenable: Listenable.merge([widget.controller, widget.authController, lowBandwidth]),
      builder: (context, _) {
        final docs = widget.controller.documents;
        final categories = widget.controller.categories;
        final page = widget.controller.pageResult;
        final isGuest = widget.authController.mode == AuthMode.guest;
        final activeFilters = widget.controller.activeFilterCount;
        final secondaryText = CupertinoDynamicColor.resolve(NrisaTheme.textSecondary, context);
        final surface = CupertinoDynamicColor.resolve(NrisaTheme.surfaceElevated, context);
        final accent = CupertinoDynamicColor.resolve(NrisaTheme.accent, context);
        final cartController = NrisaCartScope.maybeOf(context);

        return CupertinoPageScaffold(
          child: NotificationListener<ScrollNotification>(
            onNotification: _handleScroll,
            child: CustomScrollView(
              slivers: [
                buildBrandedSliverHeader(
                  context: context,
                  title: 'Recherche',
                  trailing: Row(
                    mainAxisSize: MainAxisSize.min,
                    children: [
                      if (cartController != null)
                        CartHeaderButton(
                          itemCount: cartController.totalQuantity,
                          onPressed: () => _openCart(cartController),
                        ),
                      CupertinoButton(
                        padding: EdgeInsets.zero,
                        minimumSize: const Size(
                          NrisaTheme.minTouchTarget,
                          NrisaTheme.minTouchTarget,
                        ),
                        onPressed: _openFilterSheet,
                        child: Row(
                          mainAxisSize: MainAxisSize.min,
                          children: [
                            Icon(
                              CupertinoIcons.slider_horizontal_3,
                              size: NrisaBrandingScope.of(context).headerIconSize,
                              semanticLabel: activeFilters > 0
                                  ? 'Filtres et tri ($activeFilters actifs)'
                                  : 'Filtres et tri',
                            ),
                            if (activeFilters > 0) ...[
                              const SizedBox(width: 4),
                              ExcludeSemantics(
                                child: Text(
                                  '$activeFilters',
                                  style: const TextStyle(
                                    fontSize: 14,
                                    fontWeight: FontWeight.w600,
                                  ),
                                ),
                              ),
                            ],
                          ],
                        ),
                      ),
                    ],
                  ),
                ),
                SliverToBoxAdapter(
                  child: Padding(
                    padding: const EdgeInsets.fromLTRB(16, 12, 16, 10),
                    child: CupertinoSearchTextField(
                      controller: _searchController,
                      placeholder: 'Rechercher un titre, un thème…',
                      onChanged: _onQueryChanged,
                      onSubmitted: _onQuerySubmitted,
                      onSuffixTap: () {
                        _debounce?.cancel();
                        _searchController.clear();
                        widget.controller.updateSearchQuery('');
                      },
                    ),
                  ),
                ),
                if (categories.isNotEmpty)
                  SliverToBoxAdapter(
                    child: Padding(
                      padding: const EdgeInsets.only(bottom: 10),
                      child: CatalogCategoryBar(
                        categories: categories,
                        selectedSlug: widget.controller.filter.category,
                        onSelect: widget.controller.selectCategory,
                      ),
                    ),
                  ),
                SliverToBoxAdapter(
                  child: Padding(
                    padding: const EdgeInsets.only(bottom: 10),
                    child: CatalogQuickSortBar(
                      selectedSort: widget.controller.filter.sort,
                      onSelectSort: widget.controller.selectSort,
                    ),
                  ),
                ),
                if (isGuest && page != null && page.visitorLimited)
                  SliverToBoxAdapter(
                    child: Padding(
                      padding: const EdgeInsets.fromLTRB(16, 0, 16, 10),
                      child: Container(
                        padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 10),
                        decoration: BoxDecoration(
                          color: surface,
                          borderRadius: BorderRadius.circular(NrisaTheme.radiusMd),
                        ),
                        child: Row(
                          children: [
                            Expanded(
                              child: Text(
                                'Aperçu visiteur : ${page.visibleTotal} sur ${page.total} documents visibles.',
                                style: TextStyle(fontSize: 13, color: secondaryText),
                              ),
                            ),
                            const SizedBox(width: 8),
                            CupertinoButton(
                              padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 4),
                              minimumSize: const Size(
                                NrisaTheme.minTouchTarget,
                                NrisaTheme.minTouchTarget,
                              ),
                              onPressed: () {
                                showVisitorAuthPromptSheet(
                                  context: context,
                                  authController: widget.authController,
                                  action: const PendingAuthAction(
                                    reason: VisitorAuthReason.fullCatalog,
                                  ),
                                );
                              },
                              child: Text(
                                'Tout voir',
                                style: TextStyle(
                                  fontSize: 13,
                                  fontWeight: FontWeight.w600,
                                  color: accent,
                                ),
                              ),
                            ),
                          ],
                        ),
                      ),
                    ),
                  ),
                if (page != null && !widget.controller.isLoading)
                  SliverToBoxAdapter(
                    child: Padding(
                      padding: const EdgeInsets.fromLTRB(16, 0, 16, 8),
                      child: Row(
                        children: [
                          Expanded(
                            child: Text(
                              '${docs.length} sur ${page.visibleTotal} résultat(s)',
                              style: TextStyle(fontSize: 13, color: secondaryText),
                            ),
                          ),
                          if (widget.controller.hasActiveFilters)
                            CupertinoButton(
                              padding: const EdgeInsets.symmetric(horizontal: 8),
                              minimumSize: const Size(
                                NrisaTheme.minTouchTarget,
                                NrisaTheme.minTouchTarget,
                              ),
                              onPressed: () => widget.controller.resetFilters(keepQuery: true),
                              child:
                                  const Text('Effacer les filtres', style: TextStyle(fontSize: 13)),
                            ),
                        ],
                      ),
                    ),
                  ),
                if (widget.controller.isLoading)
                  const SliverFillRemaining(
                    hasScrollBody: false,
                    child: NrisaStateView(
                      title: 'Recherche en cours',
                      message: 'Filtrage des documents du catalogue…',
                      isLoading: true,
                    ),
                  )
                else if (widget.controller.errorMessage != null && docs.isEmpty)
                  SliverFillRemaining(
                    hasScrollBody: false,
                    child: NrisaStateView(
                      title: 'Recherche indisponible',
                      message: widget.controller.errorMessage!,
                      actionLabel: 'Réessayer',
                      onAction: widget.controller.refresh,
                    ),
                  )
                else if (docs.isEmpty)
                  SliverFillRemaining(
                    hasScrollBody: false,
                    child: NrisaStateView(
                      title: 'Aucun résultat',
                      message: 'Essayez un autre mot-clé ou élargissez vos filtres.',
                      actionLabel: 'Tout afficher',
                      onAction: () {
                        _debounce?.cancel();
                        _searchController.clear();
                        widget.controller.resetFilters();
                      },
                    ),
                  )
                else ...[
                  SliverSafeArea(
                    top: false,
                    bottom: false,
                    sliver: SliverPadding(
                      padding: const EdgeInsets.fromLTRB(16, 4, 16, 8),
                      sliver: SliverList(
                        delegate: SliverChildBuilderDelegate(
                          (context, index) => Padding(
                            padding: const EdgeInsets.only(bottom: 12),
                            child: CatalogDocumentCard(
                              document: docs[index],
                              apiBaseUrl: widget.apiBaseUrl,
                              deferCoverImages: lowBandwidth.deferCoverImages,
                              onTap: () => _openDocument(docs[index]),
                              onToggleFavorite: () => _handleToggleFavorite(docs[index]),
                            ),
                          ),
                          childCount: docs.length,
                        ),
                      ),
                    ),
                  ),
                  SliverSafeArea(
                    top: false,
                    sliver: SliverPadding(
                      padding: const EdgeInsets.fromLTRB(16, 0, 16, 20),
                      sliver: SliverToBoxAdapter(
                        child: CatalogPaginationFooter(
                          hasMore: widget.controller.hasMore,
                          isLoadingMore: widget.controller.isLoadingMore,
                          loadedCount: docs.length,
                          visibleTotal: page?.visibleTotal ?? docs.length,
                          loadMoreError: widget.controller.loadMoreError,
                          onLoadMore: widget.controller.loadMore,
                        ),
                      ),
                    ),
                  ),
                ],
              ],
            ),
          ),
        );
      },
    );
  }
}
