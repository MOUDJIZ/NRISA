import 'package:flutter/cupertino.dart';

import '../../components/nrisa_state_view.dart';
import '../../core/config/app_config.dart';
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
import '../subscriptions/subscription_screen.dart';
import 'catalog_controller.dart';
import 'catalog_models.dart';
import 'catalog_widgets.dart';
import 'document_detail_screen.dart';

class CatalogScreen extends StatefulWidget {
  const CatalogScreen({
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
  State<CatalogScreen> createState() => _CatalogScreenState();
}

class _CatalogScreenState extends State<CatalogScreen> {
  @override
  void initState() {
    super.initState();
    Future.microtask(widget.controller.loadInitial);
  }

  Future<void> _openFilterSheet() async {
    final selection = await showCatalogFilterSheet(
      context: context,
      currentFilter: widget.controller.filter,
      lowBandwidthController: widget.controller.lowBandwidthController,
    );
    if (selection == null || !mounted) return;

    if (selection.resetAll) {
      await widget.controller.resetFilters();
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

  Future<void> _handleToggleFavoritesFilter() async {
    if (widget.authController.mode != AuthMode.authenticated) {
      await showVisitorAuthPromptSheet(
        context: context,
        authController: widget.authController,
        action: const PendingAuthAction(reason: VisitorAuthReason.fullCatalog),
      );
      return;
    }
    await widget.controller.setFavoritesOnly(!widget.controller.filter.favoritesOnly);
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

  void _openDocumentById(String documentId) {
    CatalogDocumentSummary? initial;
    for (final d in widget.controller.documents) {
      if (d.id == documentId) {
        initial = d;
        break;
      }
    }
    Navigator.of(context).push(
      CupertinoPageRoute<void>(
        builder: (_) => DocumentDetailScreen(
          documentId: documentId,
          initialSummary: initial,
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

  Future<void> _handleHeroSlideTap(HomeHeroSlide slide) async {
    switch (slide.actionType) {
      case 'document':
        final docId = slide.actionValue;
        if (docId != null && docId.isNotEmpty) {
          _openDocumentById(docId);
        }
        return;
      case 'category':
        final slug = slide.actionValue;
        if (slug != null && slug.isNotEmpty) {
          await widget.controller.selectCategory(slug);
        }
        return;
      case 'subscriptions':
        if (widget.authController.mode != AuthMode.authenticated) {
          await showVisitorAuthPromptSheet(
            context: context,
            authController: widget.authController,
            action: const PendingAuthAction(reason: VisitorAuthReason.fullCatalog),
          );
          return;
        }
        if (!mounted) return;
        Navigator.of(context).push(
          CupertinoPageRoute<void>(
            builder: (_) => SubscriptionScreen(
              authController: widget.authController,
              subscriptionClient: widget.subscriptionClient ?? HttpSubscriptionApiClient(),
            ),
          ),
        );
        return;
      default:
        return;
    }
  }

  CatalogSortOption _parseSortOption(String? wire) {
    return CatalogSortOption.values.firstWhere(
      (opt) => opt.wireValue == wire,
      orElse: () => CatalogSortOption.recent,
    );
  }

  bool _isQuickPillSelected(HomeQuickPill pill) {
    final filter = widget.controller.filter;
    return switch (pill.filterType) {
      'all' => !widget.controller.hasActiveFilters,
      'doc_type' => filter.type?.wireValue == pill.filterValue,
      'category' => filter.category != null && filter.category == pill.filterValue,
      'sort' => filter.sort.wireValue == pill.filterValue,
      'favorites' => filter.favoritesOnly,
      _ => false,
    };
  }

  Future<void> _handleQuickPillTap(HomeQuickPill pill) async {
    switch (pill.filterType) {
      case 'all':
        await widget.controller.resetFilters(keepQuery: true);
        return;
      case 'doc_type':
        final target = pill.filterValue == 'physical'
            ? CatalogDocumentType.physical
            : CatalogDocumentType.digital;
        final isSame = widget.controller.filter.type == target;
        await widget.controller.applyFilters(
          type: isSame ? null : target,
          clearType: isSame,
        );
        return;
      case 'category':
        final slug = pill.filterValue;
        if (slug != null && slug.isNotEmpty) {
          final isSame = widget.controller.filter.category == slug;
          await widget.controller.selectCategory(isSame ? null : slug);
        }
        return;
      case 'sort':
        final sort = _parseSortOption(pill.filterValue);
        await widget.controller.selectSort(sort);
        return;
      case 'favorites':
        await _handleToggleFavoritesFilter();
        return;
      default:
        return;
    }
  }

  String _formatGreetingText({
    required bool isGuest,
    required String? userFullName,
    required HomeLayoutConfig homeLayout,
  }) {
    if (isGuest) {
      if (homeLayout.guestGreetingText.trim().isNotEmpty) {
        return homeLayout.guestGreetingText.trim();
      }
      return 'Mode visiteur (${AppConfig.defaultCountry} / ${AppConfig.defaultCurrency}).';
    }
    final displayName =
        (userFullName != null && userFullName.trim().isNotEmpty)
            ? userFullName.trim()
            : AppConfig.appName;
    final template = homeLayout.greetingTemplate.trim().isNotEmpty
        ? homeLayout.greetingTemplate.trim()
        : 'Bienvenue {nom}.';
    if (template.contains(RegExp(r'\{nom\}', caseSensitive: false))) {
      return template.replaceAll(RegExp(r'\{nom\}', caseSensitive: false), displayName);
    }
    return template;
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
    final branding = NrisaBrandingScope.of(context);
    final brandingController = NrisaBrandingScope.controllerOf(context);
    final homeLayout = branding.homeLayout;
    final enabledSlides = homeLayout.enabledSlides;
    final resolvedApiBaseUrl = widget.apiBaseUrl ?? brandingController?.apiBaseUrl;

    return ListenableBuilder(
      listenable: Listenable.merge([widget.controller, widget.authController, lowBandwidth]),
      builder: (context, _) {
        final user = widget.authController.currentUser;
        final isGuest = widget.authController.mode == AuthMode.guest;
        final page = widget.controller.pageResult;
        final docs = widget.controller.documents;
        final categories = widget.controller.categories;
        final activeFilters = widget.controller.activeFilterCount;

        final primaryText = CupertinoDynamicColor.resolve(NrisaTheme.textPrimary, context);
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
                  title: 'Catalogue',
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
                              size: branding.headerIconSize,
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
                CupertinoSliverRefreshControl(
                  onRefresh: widget.controller.refresh,
                ),
                SliverToBoxAdapter(
                  child: Padding(
                    padding: const EdgeInsets.fromLTRB(16, 8, 16, 4),
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.stretch,
                      children: [
                        // Section 1 : Salutation utilisateur
                        if (homeLayout.showGreeting) ...[
                          Text(
                            _formatGreetingText(
                              isGuest: isGuest,
                              userFullName: user?.fullName,
                              homeLayout: homeLayout,
                            ),
                            style: TextStyle(
                              fontSize: isGuest ? 14 : 17,
                              fontWeight: isGuest ? FontWeight.w500 : FontWeight.w600,
                              color: isGuest ? secondaryText : primaryText,
                            ),
                          ),
                          const SizedBox(height: 10),
                        ],
                        // Section 2 : Bannière Hero multi-slides
                        if (homeLayout.showHero && enabledSlides.isNotEmpty) ...[
                          CatalogHeroCarousel(
                            slides: enabledSlides,
                            autoPlay: homeLayout.heroAutoPlay,
                            fallbackDocuments: docs,
                            apiBaseUrl: resolvedApiBaseUrl,
                            deferImages: lowBandwidth.deferCoverImages,
                            onSlideTap: _handleHeroSlideTap,
                          ),
                          const SizedBox(height: 10),
                        ],
                        // Section 3 : Rangée de 3 pilules rapides
                        if (homeLayout.showQuickPills && homeLayout.quickPills.isNotEmpty) ...[
                          CatalogQuickPillsRow(
                            pills: homeLayout.quickPills,
                            isSelected: _isQuickPillSelected,
                            onSelect: _handleQuickPillTap,
                          ),
                          const SizedBox(height: 2),
                        ],
                        if (lowBandwidth.enabled) ...[
                          const SizedBox(height: 8),
                          Container(
                            padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 8),
                            decoration: BoxDecoration(
                              color: surface,
                              borderRadius: BorderRadius.circular(NrisaTheme.radiusMd),
                            ),
                            child: Row(
                              children: [
                                Expanded(
                                  child: Text(
                                    'Mode connexion faible actif · images allégées et pages réduites.',
                                    style: TextStyle(fontSize: 13, color: secondaryText),
                                  ),
                                ),
                                CupertinoButton(
                                  padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 4),
                                  minimumSize: const Size(
                                    NrisaTheme.minTouchTarget,
                                    NrisaTheme.minTouchTarget,
                                  ),
                                  onPressed: () => lowBandwidth.setEnabled(false),
                                  child: Text(
                                    'Désactiver',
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
                        ] else if (lowBandwidth.slowNetworkSuggested) ...[
                          const SizedBox(height: 8),
                          Container(
                            padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 8),
                            decoration: BoxDecoration(
                              color: surface,
                              borderRadius: BorderRadius.circular(NrisaTheme.radiusMd),
                            ),
                            child: Row(
                              children: [
                                Expanded(
                                  child: Text(
                                    'Connexion lente détectée. Activer le mode connexion faible ?',
                                    style: TextStyle(fontSize: 13, color: secondaryText),
                                  ),
                                ),
                                CupertinoButton(
                                  padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 4),
                                  minimumSize: const Size(
                                    NrisaTheme.minTouchTarget,
                                    NrisaTheme.minTouchTarget,
                                  ),
                                  onPressed: () => lowBandwidth.setEnabled(true),
                                  child: Text(
                                    'Activer',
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
                        ],
                        if (widget.controller.showingCachedData) ...[
                          const SizedBox(height: 8),
                          Container(
                            padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 8),
                            decoration: BoxDecoration(
                              color: surface,
                              borderRadius: BorderRadius.circular(NrisaTheme.radiusMd),
                            ),
                            child: Row(
                              children: [
                                Expanded(
                                  child: Text(
                                    'Connexion indisponible · données en cache affichées.',
                                    style: TextStyle(fontSize: 13, color: secondaryText),
                                  ),
                                ),
                                CupertinoButton(
                                  padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 4),
                                  minimumSize: const Size(
                                    NrisaTheme.minTouchTarget,
                                    NrisaTheme.minTouchTarget,
                                  ),
                                  onPressed: widget.controller.refresh,
                                  child: Text(
                                    'Actualiser',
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
                        ],
                        if (isGuest && page != null && page.visitorLimited) ...[
                          const SizedBox(height: 10),
                          Container(
                            padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 10),
                            decoration: BoxDecoration(
                              color: surface,
                              borderRadius: BorderRadius.circular(NrisaTheme.radiusMd),
                            ),
                            child: Row(
                              children: [
                                Expanded(
                                  child: Text(
                                    'Aperçu visiteur limité à ${page.visibleTotal} sur ${page.total} documents. Connectez-vous pour tout consulter.',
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
                                    'Se connecter',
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
                        ],
                      ],
                    ),
                  ),
                ),
                // Barre complète des catégories (configurable par l'Admin)
                if (homeLayout.showCategoryBar && categories.isNotEmpty)
                  SliverToBoxAdapter(
                    child: Padding(
                      padding: const EdgeInsets.only(bottom: 4),
                      child: CatalogCategoryBar(
                        categories: categories,
                        selectedSlug: widget.controller.filter.category,
                        onSelect: widget.controller.selectCategory,
                      ),
                    ),
                  ),
                SliverToBoxAdapter(
                  child: Padding(
                    padding: const EdgeInsets.fromLTRB(16, 2, 16, 4),
                    child: Row(
                      children: [
                        Expanded(
                          child: Text(
                            widget.controller.filter.favoritesOnly
                                ? 'Mes coups de cœur'
                                : 'Documents publiés',
                            style: TextStyle(
                              fontSize: 17,
                              fontWeight: FontWeight.w700,
                              color: primaryText,
                            ),
                          ),
                        ),
                        CupertinoButton(
                          padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 6),
                          minimumSize: const Size(
                            NrisaTheme.minTouchTarget,
                            NrisaTheme.minTouchTarget,
                          ),
                          onPressed: _handleToggleFavoritesFilter,
                          child: Row(
                            mainAxisSize: MainAxisSize.min,
                            children: [
                              Icon(
                                widget.controller.filter.favoritesOnly
                                    ? CupertinoIcons.heart_fill
                                    : CupertinoIcons.heart,
                                size: 16,
                                color: widget.controller.filter.favoritesOnly
                                    ? CupertinoDynamicColor.resolve(NrisaTheme.danger, context)
                                    : accent,
                              ),
                              const SizedBox(width: 5),
                              Text(
                                'Favoris',
                                style: TextStyle(
                                  fontSize: 13,
                                  fontWeight: FontWeight.w600,
                                  color: widget.controller.filter.favoritesOnly
                                      ? CupertinoDynamicColor.resolve(NrisaTheme.danger, context)
                                      : accent,
                                ),
                              ),
                            ],
                          ),
                        ),
                      ],
                    ),
                  ),
                ),
                if (widget.controller.hasActiveFilters)
                  SliverToBoxAdapter(
                    child: Padding(
                      padding: const EdgeInsets.fromLTRB(16, 0, 16, 8),
                      child: Row(
                        children: [
                          Expanded(
                            child: Text(
                              'Tri : ${widget.controller.filter.sort.label}',
                              style: TextStyle(fontSize: 13, color: secondaryText),
                            ),
                          ),
                          CupertinoButton(
                            padding: const EdgeInsets.symmetric(horizontal: 8),
                            minimumSize: const Size(
                              NrisaTheme.minTouchTarget,
                              NrisaTheme.minTouchTarget,
                            ),
                            onPressed: widget.controller.resetFilters,
                            child: const Text('Effacer les filtres', style: TextStyle(fontSize: 13)),
                          ),
                        ],
                      ),
                    ),
                  ),
                if (widget.controller.isLoading && !widget.controller.hasLoadedOnce)
                  const SliverFillRemaining(
                    hasScrollBody: false,
                    child: NrisaStateView(
                      title: 'Chargement du catalogue',
                      message: 'Récupération des documents disponibles…',
                      isLoading: true,
                    ),
                  )
                else if (widget.controller.errorMessage != null && docs.isEmpty)
                  SliverFillRemaining(
                    hasScrollBody: false,
                    child: NrisaStateView(
                      title: 'Catalogue indisponible',
                      message: widget.controller.errorMessage!,
                      actionLabel: 'Réessayer',
                      onAction: widget.controller.refresh,
                    ),
                  )
                else if (docs.isEmpty)
                  SliverFillRemaining(
                    hasScrollBody: false,
                    child: NrisaStateView(
                      title: 'Aucun document trouvé',
                      message: widget.controller.hasActiveFilters
                          ? 'Aucun document ne correspond aux filtres sélectionnés.'
                          : 'Aucun document publié pour le moment.',
                      actionLabel: widget.controller.hasActiveFilters
                          ? 'Réinitialiser les filtres'
                          : 'Actualiser',
                      onAction: widget.controller.hasActiveFilters
                          ? widget.controller.resetFilters
                          : widget.controller.refresh,
                    ),
                  )
                else ...[
                  // Section 4 : Grille 2 colonnes (ou Liste 1 colonne si configuré dans l'Admin)
                  SliverSafeArea(
                    top: false,
                    bottom: false,
                    sliver: SliverPadding(
                      padding: const EdgeInsets.fromLTRB(16, 4, 16, 8),
                      sliver: SliverLayoutBuilder(
                        builder: (context, constraints) {
                          final textScale =
                              (MediaQuery.textScalerOf(context).scale(16) / 16.0).clamp(1.0, 2.2);

                          if (homeLayout.catalogLayout == 'grid') {
                            final crossAxisCount = constraints.crossAxisExtent >= 720 ? 3 : 2;
                            final gridCardExtent =
                                (148 + 30 + (78 * textScale)).ceilToDouble();
                            return SliverGrid(
                              gridDelegate: SliverGridDelegateWithFixedCrossAxisCount(
                                crossAxisCount: crossAxisCount,
                                mainAxisSpacing: 14,
                                crossAxisSpacing: 14,
                                mainAxisExtent: gridCardExtent,
                              ),
                              delegate: SliverChildBuilderDelegate(
                                (context, index) => CatalogDocumentGridCard(
                                  document: docs[index],
                                  apiBaseUrl: resolvedApiBaseUrl,
                                  deferCoverImages: lowBandwidth.deferCoverImages,
                                  showAuthor: homeLayout.showCardAuthor,
                                  showRating: homeLayout.showCardRating,
                                  showDocType: homeLayout.showCardDocType,
                                  onTap: () => _openDocument(docs[index]),
                                  onToggleFavorite: () => _handleToggleFavorite(docs[index]),
                                ),
                                childCount: docs.length,
                              ),
                            );
                          }

                          final isTablet = constraints.crossAxisExtent >= 640;
                          if (isTablet) {
                            final tabletCardExtent = (192 * textScale).ceilToDouble();
                            return SliverGrid(
                              gridDelegate: SliverGridDelegateWithFixedCrossAxisCount(
                                crossAxisCount: 2,
                                mainAxisSpacing: 12,
                                crossAxisSpacing: 12,
                                mainAxisExtent: tabletCardExtent,
                              ),
                              delegate: SliverChildBuilderDelegate(
                                (context, index) => CatalogDocumentCard(
                                  document: docs[index],
                                  apiBaseUrl: resolvedApiBaseUrl,
                                  deferCoverImages: lowBandwidth.deferCoverImages,
                                  onTap: () => _openDocument(docs[index]),
                                  onToggleFavorite: () => _handleToggleFavorite(docs[index]),
                                ),
                                childCount: docs.length,
                              ),
                            );
                          }
                          return SliverList(
                            delegate: SliverChildBuilderDelegate(
                              (context, index) => Padding(
                                padding: const EdgeInsets.only(bottom: 12),
                                child: CatalogDocumentCard(
                                  document: docs[index],
                                  apiBaseUrl: resolvedApiBaseUrl,
                                  deferCoverImages: lowBandwidth.deferCoverImages,
                                  onTap: () => _openDocument(docs[index]),
                                  onToggleFavorite: () => _handleToggleFavorite(docs[index]),
                                ),
                              ),
                              childCount: docs.length,
                            ),
                          );
                        },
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
