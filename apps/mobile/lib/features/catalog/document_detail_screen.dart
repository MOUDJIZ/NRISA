import 'package:flutter/cupertino.dart';

import '../../components/nrisa_button.dart';
import '../../components/nrisa_state_view.dart';
import '../../components/nrisa_text_field.dart';
import '../../theme/nrisa_theme.dart';
import '../auth/auth_controller.dart';
import '../auth/auth_models.dart';
import '../auth/visitor_auth_prompt.dart';
import '../cart/cart_controller.dart';
import '../cart/cart_screen.dart';
import '../orders/delivery_address_api_client.dart';
import '../orders/delivery_address_models.dart';
import '../orders/delivery_address_screen.dart';
import '../orders/device_location_service.dart';
import '../orders/order_api_client.dart';
import '../orders/order_checkout_screen.dart';
import '../reader/document_reader_screen.dart';
import '../reader/pdf_page_renderer.dart';
import '../reader/reader_api_client.dart';
import '../reader/screen_security_service.dart';
import '../subscriptions/subscription_api_client.dart';
import 'catalog_controller.dart';
import 'catalog_models.dart';
import 'catalog_widgets.dart';
import 'document_report_api_client.dart';
import 'document_social_api_client.dart';

class DocumentDetailScreen extends StatefulWidget {
  const DocumentDetailScreen({
    super.key,
    required this.documentId,
    required this.catalogController,
    required this.authController,
    this.initialSummary,
    this.apiBaseUrl,
    this.reportApiClient,
    this.socialApiClient,
    this.readerClient,
    this.subscriptionClient,
    this.screenSecurityService,
    this.pdfPageRenderer,
    this.deliveryAddressClient,
    this.locationService,
    this.orderClient,
  });

  final String documentId;
  final CatalogController catalogController;
  final AuthController authController;
  final CatalogDocumentSummary? initialSummary;
  final String? apiBaseUrl;
  final DocumentReportApiClient? reportApiClient;
  final DocumentSocialApiClient? socialApiClient;
  final ReaderApiClient? readerClient;
  final SubscriptionApiClient? subscriptionClient;
  final ScreenSecurityService? screenSecurityService;
  final PdfPageRenderer? pdfPageRenderer;
  final DeliveryAddressApiClient? deliveryAddressClient;
  final DeviceLocationService? locationService;
  final OrderApiClient? orderClient;

  @override
  State<DocumentDetailScreen> createState() => _DocumentDetailScreenState();
}

class _DocumentDetailScreenState extends State<DocumentDetailScreen> {
  CatalogDocumentDetail? _detail;
  bool _isLoading = true;
  String? _errorMessage;
  bool _reportSubmitted = false;
  int _selectedQuantity = 1;
  bool _isFavoriteBusy = false;
  bool _isAddingToCart = false;
  String? _cartFeedback;
  String? _cartError;

  DocumentReviewsPage? _reviewsPage;
  bool _isLoadingReviews = false;

  late final DocumentReportApiClient _reportApiClient =
      widget.reportApiClient ?? HttpDocumentReportApiClient(baseUrl: widget.apiBaseUrl);

  late final DocumentSocialApiClient _socialApiClient =
      widget.socialApiClient ??
      (widget.apiBaseUrl != null
          ? HttpDocumentSocialApiClient(baseUrl: widget.apiBaseUrl)
          : widget.catalogController.socialApiClient);

  @override
  void initState() {
    super.initState();
    Future.microtask(_loadDetail);
  }

  Future<void> _loadReviews() async {
    if (!mounted) return;
    setState(() => _isLoadingReviews = true);
    try {
      final page = widget.authController.mode == AuthMode.authenticated
          ? await widget.authController.runAuthenticated(
              (token) => _socialApiClient.fetchReviews(
                documentId: widget.documentId,
                accessToken: token,
              ),
            )
          : await _socialApiClient.fetchReviews(documentId: widget.documentId);
      if (!mounted) return;
      setState(() {
        _reviewsPage = page;
        _isLoadingReviews = false;
      });
    } catch (_) {
      if (!mounted) return;
      setState(() => _isLoadingReviews = false);
    }
  }

  Future<void> _loadDetail() async {
    if (!mounted) return;
    setState(() {
      _isLoading = true;
      _errorMessage = null;
    });

    try {
      final detail = await widget.catalogController.loadDocumentDetail(widget.documentId);
      if (!mounted) return;
      final maxStock = (detail.stockQuantity ?? 20).clamp(1, 20);
      setState(() {
        _detail = detail;
        _selectedQuantity = _selectedQuantity.clamp(1, maxStock);
        _isLoading = false;
      });
      _loadReviews();
    } on AuthApiException catch (e) {
      if (!mounted) return;
      setState(() {
        _errorMessage = e.message;
        _isLoading = false;
      });
    } catch (_) {
      if (!mounted) return;
      setState(() {
        _errorMessage = 'Impossible de charger la fiche du document.';
        _isLoading = false;
      });
    }
  }

  void _changeQuantity(int delta, CatalogDocumentDetail detail) {
    final maxStock = (detail.stockQuantity ?? 20).clamp(1, 20);
    final next = (_selectedQuantity + delta).clamp(1, maxStock);
    if (next == _selectedQuantity) return;
    setState(() => _selectedQuantity = next);
  }

  Future<void> _toggleFavorite(CatalogDocumentDetail detail) async {
    if (_isFavoriteBusy) return;
    if (widget.authController.mode != AuthMode.authenticated) {
      await showVisitorAuthPromptSheet(
        context: context,
        authController: widget.authController,
        action: PendingAuthAction(
          reason: VisitorAuthReason.viewFullDocument,
          documentId: detail.id,
          documentTitle: detail.title,
        ),
      );
      return;
    }

    final prevFav = detail.isFavorite;
    final prevCount = detail.favoritesCount;
    final nextFav = !prevFav;
    final nextCount = nextFav ? prevCount + 1 : (prevCount > 0 ? prevCount - 1 : 0);

    setState(() {
      _isFavoriteBusy = true;
      _detail = detail.copyWith(isFavorite: nextFav, favoritesCount: nextCount);
    });
    widget.catalogController.applyFavoriteState(
      detail.id,
      isFavorite: nextFav,
      favoritesCount: nextCount,
    );

    try {
      final result = await widget.authController.runAuthenticated(
        (token) => nextFav
            ? _socialApiClient.addFavorite(documentId: detail.id, accessToken: token)
            : _socialApiClient.removeFavorite(documentId: detail.id, accessToken: token),
      );
      if (!mounted) return;
      setState(() {
        _detail = (_detail ?? detail).copyWith(
          isFavorite: result.isFavorite,
          favoritesCount: result.favoritesCount,
        );
      });
      widget.catalogController.applyFavoriteState(
        detail.id,
        isFavorite: result.isFavorite,
        favoritesCount: result.favoritesCount,
      );
    } catch (_) {
      if (!mounted) return;
      setState(() {
        _detail = (_detail ?? detail).copyWith(isFavorite: prevFav, favoritesCount: prevCount);
      });
      widget.catalogController.applyFavoriteState(
        detail.id,
        isFavorite: prevFav,
        favoritesCount: prevCount,
      );
    } finally {
      if (mounted) {
        setState(() => _isFavoriteBusy = false);
      }
    }
  }

  Future<void> _openReviewSheet(BuildContext context, CatalogDocumentDetail detail) async {
    if (widget.authController.mode != AuthMode.authenticated) {
      await showVisitorAuthPromptSheet(
        context: context,
        authController: widget.authController,
        action: PendingAuthAction(
          reason: VisitorAuthReason.viewFullDocument,
          documentId: detail.id,
          documentTitle: detail.title,
        ),
      );
      return;
    }

    final existing = _reviewsPage?.myReview;
    final updatedSummary = await showNrisaSheet<DocumentReviewsSummary>(
      context: context,
      title: existing != null ? 'Modifier mon avis' : 'Donner mon avis',
      child: _DocumentReviewSheet(
        documentId: detail.id,
        existingReview: existing,
        authController: widget.authController,
        socialApiClient: _socialApiClient,
      ),
    );

    if (updatedSummary != null && mounted) {
      setState(() {
        _detail = (_detail ?? detail).copyWith(
          ratingAverage: updatedSummary.average,
          ratingCount: updatedSummary.count,
        );
      });
      widget.catalogController.applyRatingSummary(
        detail.id,
        average: updatedSummary.average,
        count: updatedSummary.count,
      );
      await _loadReviews();
    }
  }

  void _openCart(CartController? cartController) {
    if (cartController == null) return;
    Navigator.of(context).push(
      CupertinoPageRoute<void>(
        builder: (_) => CartScreen(
          cartController: cartController,
          authController: widget.authController,
          addressClient: widget.deliveryAddressClient,
          locationService: widget.locationService,
          orderClient: widget.orderClient,
          apiBaseUrl: widget.apiBaseUrl,
        ),
      ),
    );
  }

  Future<void> _addToCart(CatalogDocumentDetail detail, CartController? cartController) async {
    if (cartController == null || _isAddingToCart) return;
    if (widget.authController.mode != AuthMode.authenticated) {
      await showVisitorAuthPromptSheet(
        context: context,
        authController: widget.authController,
        action: PendingAuthAction(
          reason: VisitorAuthReason.purchasePhysical,
          documentId: detail.id,
          documentTitle: detail.title,
        ),
      );
      return;
    }

    setState(() {
      _isAddingToCart = true;
      _cartFeedback = null;
      _cartError = null;
    });
    try {
      await cartController.addOrIncrementItem(
        documentId: detail.id,
        delta: _selectedQuantity,
        maxStock: detail.stockQuantity ?? 20,
      );
      if (!mounted) return;
      setState(() {
        _cartFeedback = '$_selectedQuantity exemplaire(s) ajouté(s) au panier.';
        _isAddingToCart = false;
      });
    } on AuthApiException catch (e) {
      if (!mounted) return;
      setState(() {
        _cartError = e.message;
        _isAddingToCart = false;
      });
    } catch (_) {
      if (!mounted) return;
      setState(() {
        _cartError = "Impossible d'ajouter ce document au panier.";
        _isAddingToCart = false;
      });
    }
  }

  void _openDigitalReader(BuildContext context, CatalogDocumentDetail detail) {
    Navigator.of(context).push(
      CupertinoPageRoute<void>(
        builder: (_) => DocumentReaderScreen(
          documentId: detail.id,
          documentTitle: detail.title,
          authController: widget.authController,
          readerClient: widget.readerClient,
          subscriptionClient: widget.subscriptionClient,
          screenSecurityService: widget.screenSecurityService,
          pdfPageRenderer: widget.pdfPageRenderer,
          apiBaseUrl: widget.apiBaseUrl,
        ),
      ),
    );
  }

  Future<void> _showActionSheet(BuildContext context, CatalogDocumentDetail detail) async {
    final isPhysical = detail.docType == CatalogDocumentType.physical;
    if (!isPhysical) {
      _openDigitalReader(context, detail);
      return;
    }

    final selectedAddress = await Navigator.of(context).push<DeliveryAddress>(
      CupertinoPageRoute<DeliveryAddress>(
        builder: (_) => DeliveryAddressScreen(
          authController: widget.authController,
          addressClient: widget.deliveryAddressClient,
          locationService: widget.locationService,
          apiBaseUrl: widget.apiBaseUrl,
          documentTitle: detail.title,
        ),
      ),
    );
    if (!context.mounted || selectedAddress == null) return;

    await Navigator.of(context).push<void>(
      CupertinoPageRoute<void>(
        builder: (_) => OrderCheckoutScreen(
          documentId: detail.id,
          documentTitle: detail.title,
          initialAddress: selectedAddress,
          initialQuantity: _selectedQuantity,
          authController: widget.authController,
          orderClient: widget.orderClient,
          addressClient: widget.deliveryAddressClient,
          locationService: widget.locationService,
          apiBaseUrl: widget.apiBaseUrl,
        ),
      ),
    );
  }

  Future<void> _openReportFlow(BuildContext context, CatalogDocumentDetail detail) async {
    if (widget.authController.mode != AuthMode.authenticated) {
      await showVisitorAuthPromptSheet(
        context: context,
        authController: widget.authController,
        action: PendingAuthAction(
          reason: VisitorAuthReason.reportDocument,
          documentId: detail.id,
          documentTitle: detail.title,
        ),
      );
      return;
    }

    final submitted = await showNrisaSheet<bool>(
      context: context,
      title: 'Signaler ce contenu',
      child: _ReportDocumentSheet(
        documentId: detail.id,
        documentTitle: detail.title,
        authController: widget.authController,
        reportApiClient: _reportApiClient,
      ),
    );

    if (submitted == true && mounted) {
      setState(() => _reportSubmitted = true);
    }
  }

  @override
  Widget build(BuildContext context) {
    final surface = CupertinoDynamicColor.resolve(NrisaTheme.surfaceElevated, context);
    final primaryText = CupertinoDynamicColor.resolve(NrisaTheme.textPrimary, context);
    final secondaryText = CupertinoDynamicColor.resolve(NrisaTheme.textSecondary, context);
    final accent = CupertinoDynamicColor.resolve(NrisaTheme.accent, context);
    final success = CupertinoDynamicColor.resolve(NrisaTheme.success, context);
    final danger = CupertinoDynamicColor.resolve(NrisaTheme.danger, context);
    final fill = CupertinoDynamicColor.resolve(CupertinoColors.tertiarySystemFill, context);

    final summary = widget.initialSummary;
    final detail = _detail;
    final cartController = NrisaCartScope.maybeOf(context);

    return CupertinoPageScaffold(
      navigationBar: CupertinoNavigationBar(
        middle: const Text('Fiche document'),
        trailing: Row(
          mainAxisSize: MainAxisSize.min,
          children: [
            if (cartController != null)
              CartHeaderButton(
                itemCount: cartController.totalQuantity,
                onPressed: () => _openCart(cartController),
              ),
            if (detail != null)
              Semantics(
                button: true,
                label: detail.isFavorite ? 'Retirer des favoris' : 'Ajouter aux favoris',
                child: CupertinoButton(
                  padding: EdgeInsets.zero,
                  minimumSize: const Size(NrisaTheme.minTouchTarget, NrisaTheme.minTouchTarget),
                  onPressed: _isFavoriteBusy ? null : () => _toggleFavorite(detail),
                  child: Icon(
                    detail.isFavorite ? CupertinoIcons.heart_fill : CupertinoIcons.heart,
                    size: 22,
                    color: detail.isFavorite ? danger : secondaryText,
                  ),
                ),
              ),
          ],
        ),
      ),
      child: SafeArea(
        child: _isLoading
            ? NrisaStateView(
                title: summary?.title ?? 'Chargement…',
                message: 'Récupération des informations du document…',
                isLoading: true,
              )
            : _errorMessage != null || detail == null
                ? NrisaStateView(
                    title: 'Document indisponible',
                    message: _errorMessage ?? 'Ce document est introuvable.',
                    actionLabel: 'Réessayer',
                    onAction: _loadDetail,
                  )
                : ListView(
                    padding: const EdgeInsets.all(20),
                    children: [
                      Container(
                        padding: const EdgeInsets.all(16),
                        decoration: BoxDecoration(
                          color: surface,
                          borderRadius: BorderRadius.circular(NrisaTheme.radiusMd),
                        ),
                        child: Row(
                          crossAxisAlignment: CrossAxisAlignment.start,
                          children: [
                            CatalogCoverBox(
                              hasCover: detail.hasCover,
                              coverUrl: detail.coverUrl,
                              docType: detail.docType,
                              apiBaseUrl: widget.apiBaseUrl,
                              width: 92,
                              height: 124,
                              deferLoad: widget.catalogController.lowBandwidthController.deferCoverImages,
                              allowTapToLoad: true,
                            ),
                            const SizedBox(width: 16),
                            Expanded(
                              child: Column(
                                crossAxisAlignment: CrossAxisAlignment.start,
                                children: [
                                  Wrap(
                                    spacing: 8,
                                    runSpacing: 6,
                                    children: [
                                      if (detail.category.name.isNotEmpty)
                                        Text(
                                          detail.category.name,
                                          style: TextStyle(
                                            fontSize: 13,
                                            fontWeight: FontWeight.w600,
                                            color: accent,
                                          ),
                                        ),
                                      Container(
                                        padding: const EdgeInsets.symmetric(
                                          horizontal: 8,
                                          vertical: 3,
                                        ),
                                        decoration: BoxDecoration(
                                          color: fill,
                                          borderRadius: BorderRadius.circular(6),
                                        ),
                                        child: Text(
                                          detail.docType.label,
                                          style: TextStyle(
                                            fontSize: 11,
                                            fontWeight: FontWeight.w600,
                                            color: secondaryText,
                                          ),
                                        ),
                                      ),
                                    ],
                                  ),
                                  const SizedBox(height: 8),
                                  Text(
                                    detail.title,
                                    style: TextStyle(
                                      fontSize: 20,
                                      fontWeight: FontWeight.w700,
                                      color: primaryText,
                                    ),
                                  ),
                                  const SizedBox(height: 8),
                                  Text(
                                    formatCatalogPrice(detail.priceAmount, detail.currency),
                                    style: TextStyle(
                                      fontSize: 18,
                                      fontWeight: FontWeight.w700,
                                      color: accent,
                                    ),
                                  ),
                                  if (detail.sellerName.isNotEmpty) ...[
                                    const SizedBox(height: 6),
                                    Text(
                                      'Par ${detail.sellerName}',
                                      style: TextStyle(fontSize: 13, color: secondaryText),
                                    ),
                                  ],
                                  const SizedBox(height: 8),
                                  Row(
                                    children: [
                                      StarRatingBadge(
                                        ratingAverage: detail.ratingAverage,
                                        ratingCount: detail.ratingCount,
                                        compact: false,
                                      ),
                                      if (detail.favoritesCount > 0) ...[
                                        const SizedBox(width: 12),
                                        Icon(
                                          CupertinoIcons.heart_fill,
                                          size: 14,
                                          color: detail.isFavorite ? danger : secondaryText,
                                        ),
                                        const SizedBox(width: 4),
                                        Text(
                                          '${detail.favoritesCount}',
                                          style: TextStyle(fontSize: 13, color: secondaryText),
                                        ),
                                      ],
                                    ],
                                  ),
                                ],
                              ),
                            ),
                          ],
                        ),
                      ),
                      const SizedBox(height: 16),
                      _DetailSectionCard(
                        title: 'Résumé',
                        child: Text(
                          detail.shortSummary,
                          style: TextStyle(fontSize: 15, height: 1.45, color: primaryText),
                        ),
                      ),
                      const SizedBox(height: 16),
                      if (detail.requiresAuthForFullText ||
                          detail.accessLevel == 'visitor_preview') ...[
                        _DetailSectionCard(
                          title: 'Aperçu visiteur limité',
                          child: Column(
                            crossAxisAlignment: CrossAxisAlignment.stretch,
                            children: [
                              Text(
                                'Vous consultez un aperçu sans compte. Connectez-vous pour lire la description complète, consulter la disponibilité et acheter ou vous abonner.',
                                style: TextStyle(
                                  fontSize: 14,
                                  height: 1.4,
                                  color: secondaryText,
                                ),
                              ),
                              const SizedBox(height: 16),
                              NrisaButton(
                                label: 'Se connecter pour voir la suite',
                                onPressed: () {
                                  widget.authController.promptSignInFromGuest(
                                    PendingAuthAction(
                                      reason: VisitorAuthReason.viewFullDocument,
                                      documentId: detail.id,
                                      documentTitle: detail.title,
                                    ),
                                  );
                                },
                              ),
                              const SizedBox(height: 10),
                              NrisaButton(
                                label: detail.docType == CatalogDocumentType.physical
                                    ? 'Commander ce document'
                                    : 'Lire avec un abonnement',
                                variant: NrisaButtonVariant.secondary,
                                onPressed: () {
                                  showVisitorAuthPromptSheet(
                                    context: context,
                                    authController: widget.authController,
                                    action: PendingAuthAction(
                                      reason: detail.docType == CatalogDocumentType.physical
                                          ? VisitorAuthReason.purchasePhysical
                                          : VisitorAuthReason.subscribeDigital,
                                      documentId: detail.id,
                                      documentTitle: detail.title,
                                    ),
                                  );
                                },
                              ),
                            ],
                          ),
                        ),
                      ] else ...[
                        if (detail.fullDescription != null &&
                            detail.fullDescription!.trim().isNotEmpty) ...[
                          _DetailSectionCard(
                            title: 'Description complète',
                            child: Text(
                              detail.fullDescription!,
                              style: TextStyle(fontSize: 15, height: 1.5, color: primaryText),
                            ),
                          ),
                          const SizedBox(height: 16),
                        ],
                        _DetailSectionCard(
                          title: 'Informations',
                          child: Column(
                            children: [
                              _DetailInfoRow(
                                label: 'Format',
                                value: detail.docType == CatalogDocumentType.physical
                                    ? 'Physique (livraison)'
                                    : "Numérique (lecture dans l'app)",
                              ),
                              if (detail.docType == CatalogDocumentType.physical)
                                _DetailInfoRow(
                                  label: 'Disponibilité',
                                  value: detail.inStock
                                      ? (detail.stockQuantity != null
                                          ? 'En stock (${detail.stockQuantity})'
                                          : 'En stock')
                                      : 'Rupture de stock',
                                  valueColor: detail.inStock ? success : danger,
                                ),
                              if (detail.docType == CatalogDocumentType.digital &&
                                  detail.pageCount != null)
                                _DetailInfoRow(
                                  label: 'Volume',
                                  value: '${detail.pageCount} pages',
                                ),
                              if (detail.sellerName.isNotEmpty)
                                _DetailInfoRow(
                                  label: 'Vendeur',
                                  value: detail.sellerName,
                                ),
                              _DetailInfoRow(
                                label: 'Pays / Devise',
                                value: '${detail.countryCode} · ${detail.currency}',
                              ),
                              if (detail.rightsCertified)
                                _DetailInfoRow(
                                  label: "Droits d'auteur",
                                  value: 'Certifiés par le vendeur',
                                  valueColor: success,
                                ),
                            ],
                          ),
                        ),
                        const SizedBox(height: 16),
                        if (detail.docType == CatalogDocumentType.physical && detail.inStock) ...[
                          _DetailSectionCard(
                            title: 'Quantité souhaitée',
                            child: Row(
                              children: [
                                Expanded(
                                  child: Column(
                                    crossAxisAlignment: CrossAxisAlignment.start,
                                    children: [
                                      Text(
                                        'Sous-total',
                                        style: TextStyle(fontSize: 12, color: secondaryText),
                                      ),
                                      const SizedBox(height: 2),
                                      Text(
                                        formatCatalogPrice(
                                          detail.priceAmount * _selectedQuantity,
                                          detail.currency,
                                        ),
                                        style: TextStyle(
                                          fontSize: 16,
                                          fontWeight: FontWeight.w700,
                                          color: primaryText,
                                        ),
                                      ),
                                    ],
                                  ),
                                ),
                                Container(
                                  decoration: BoxDecoration(
                                    color: fill,
                                    borderRadius: BorderRadius.circular(10),
                                  ),
                                  child: Row(
                                    mainAxisSize: MainAxisSize.min,
                                    children: [
                                      Semantics(
                                        button: true,
                                        label: 'Diminuer la quantité',
                                        child: CupertinoButton(
                                          padding: EdgeInsets.zero,
                                          minimumSize: const Size(
                                            NrisaTheme.minTouchTarget,
                                            NrisaTheme.minTouchTarget,
                                          ),
                                          onPressed: _selectedQuantity > 1
                                              ? () => _changeQuantity(-1, detail)
                                              : null,
                                          child: const Icon(CupertinoIcons.minus, size: 18),
                                        ),
                                      ),
                                      Padding(
                                        padding: const EdgeInsets.symmetric(horizontal: 10),
                                        child: Text(
                                          '$_selectedQuantity',
                                          style: TextStyle(
                                            fontSize: 16,
                                            fontWeight: FontWeight.w700,
                                            color: primaryText,
                                          ),
                                        ),
                                      ),
                                      Semantics(
                                        button: true,
                                        label: 'Augmenter la quantité',
                                        child: CupertinoButton(
                                          padding: EdgeInsets.zero,
                                          minimumSize: const Size(
                                            NrisaTheme.minTouchTarget,
                                            NrisaTheme.minTouchTarget,
                                          ),
                                          onPressed: _selectedQuantity <
                                                  (detail.stockQuantity ?? 20).clamp(1, 20)
                                              ? () => _changeQuantity(1, detail)
                                              : null,
                                          child: const Icon(CupertinoIcons.plus, size: 18),
                                        ),
                                      ),
                                    ],
                                  ),
                                ),
                              ],
                            ),
                          ),
                          const SizedBox(height: 16),
                          if (_cartFeedback != null) ...[
                            Container(
                              padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 10),
                              margin: const EdgeInsets.only(bottom: 12),
                              decoration: BoxDecoration(
                                color: success.withValues(alpha: 0.12),
                                borderRadius: BorderRadius.circular(NrisaTheme.radiusSm),
                              ),
                              child: Row(
                                children: [
                                  Expanded(
                                    child: Text(
                                      _cartFeedback!,
                                      style: TextStyle(
                                        fontSize: 13.5,
                                        fontWeight: FontWeight.w600,
                                        color: success,
                                      ),
                                    ),
                                  ),
                                  if (cartController != null)
                                    CupertinoButton(
                                      padding: const EdgeInsets.symmetric(horizontal: 8),
                                      minimumSize: const Size(
                                        NrisaTheme.minTouchTarget,
                                        NrisaTheme.minTouchTarget,
                                      ),
                                      onPressed: () => _openCart(cartController),
                                      child: Text(
                                        'Voir le panier',
                                        style: TextStyle(
                                          fontSize: 13.5,
                                          fontWeight: FontWeight.w700,
                                          color: accent,
                                        ),
                                      ),
                                    ),
                                ],
                              ),
                            ),
                          ],
                          if (_cartError != null) ...[
                            Container(
                              padding: const EdgeInsets.all(12),
                              margin: const EdgeInsets.only(bottom: 12),
                              decoration: BoxDecoration(
                                color: danger.withValues(alpha: 0.12),
                                borderRadius: BorderRadius.circular(NrisaTheme.radiusSm),
                              ),
                              child: Text(
                                _cartError!,
                                style: TextStyle(
                                  fontSize: 13.5,
                                  fontWeight: FontWeight.w500,
                                  color: danger,
                                ),
                              ),
                            ),
                          ],
                          if (cartController != null) ...[
                            NrisaButton(
                              label: 'Ajouter au panier',
                              isLoading: _isAddingToCart,
                              onPressed: _isAddingToCart
                                  ? null
                                  : () => _addToCart(detail, cartController),
                            ),
                            const SizedBox(height: 10),
                          ],
                        ],
                        NrisaButton(
                          label: detail.docType == CatalogDocumentType.physical
                              ? (detail.inStock
                                  ? 'Commander ce document'
                                  : 'Indisponible en stock')
                              : 'Lire avec un abonnement',
                          variant: (detail.docType == CatalogDocumentType.physical &&
                                  detail.inStock &&
                                  cartController != null)
                              ? NrisaButtonVariant.secondary
                              : NrisaButtonVariant.primary,
                          onPressed: (detail.docType == CatalogDocumentType.physical &&
                                  !detail.inStock)
                              ? null
                              : () => _showActionSheet(context, detail),
                        ),
                      ],
                      const SizedBox(height: 16),
                      _DocumentReviewsSection(
                        detail: detail,
                        reviewsPage: _reviewsPage,
                        isLoading: _isLoadingReviews,
                        canReview: widget.authController.currentUser?.id != detail.sellerId,
                        onWriteReview: () => _openReviewSheet(context, detail),
                      ),
                      const SizedBox(height: 16),
                      if (_reportSubmitted)
                        Container(
                          padding: const EdgeInsets.all(14),
                          decoration: BoxDecoration(
                            color: surface,
                            borderRadius: BorderRadius.circular(NrisaTheme.radiusMd),
                          ),
                          child: Text(
                            'Signalement envoyé à la modération. Merci pour votre vigilance.',
                            style: TextStyle(
                              fontSize: 14,
                              fontWeight: FontWeight.w500,
                              color: success,
                            ),
                          ),
                        )
                      else
                        ConstrainedBox(
                          constraints: const BoxConstraints(
                            minHeight: NrisaTheme.minTouchTarget,
                          ),
                          child: CupertinoButton(
                            padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 10),
                            onPressed: () => _openReportFlow(context, detail),
                            child: Row(
                              mainAxisAlignment: MainAxisAlignment.center,
                              mainAxisSize: MainAxisSize.min,
                              children: [
                                Icon(CupertinoIcons.flag, size: 17, color: danger),
                                const SizedBox(width: 8),
                                Text(
                                  'Signaler ce contenu',
                                  style: TextStyle(
                                    fontSize: 15,
                                    fontWeight: FontWeight.w500,
                                    color: danger,
                                  ),
                                ),
                              ],
                            ),
                          ),
                        ),
                    ],
                  ),
      ),
    );
  }
}

class _DetailSectionCard extends StatelessWidget {
  const _DetailSectionCard({required this.title, required this.child});

  final String title;
  final Widget child;

  @override
  Widget build(BuildContext context) {
    final surface = CupertinoDynamicColor.resolve(NrisaTheme.surfaceElevated, context);
    final secondaryText = CupertinoDynamicColor.resolve(NrisaTheme.textSecondary, context);

    return Container(
      padding: const EdgeInsets.all(16),
      decoration: BoxDecoration(
        color: surface,
        borderRadius: BorderRadius.circular(NrisaTheme.radiusMd),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Text(
            title,
            style: TextStyle(
              fontSize: 13,
              fontWeight: FontWeight.w600,
              color: secondaryText,
            ),
          ),
          const SizedBox(height: 10),
          child,
        ],
      ),
    );
  }
}

class _DetailInfoRow extends StatelessWidget {
  const _DetailInfoRow({
    required this.label,
    required this.value,
    this.valueColor,
  });

  final String label;
  final String value;
  final Color? valueColor;

  @override
  Widget build(BuildContext context) {
    final primaryText = CupertinoDynamicColor.resolve(NrisaTheme.textPrimary, context);
    final secondaryText = CupertinoDynamicColor.resolve(NrisaTheme.textSecondary, context);

    return Padding(
      padding: const EdgeInsets.symmetric(vertical: 6),
      child: Row(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Expanded(
            flex: 2,
            child: Text(
              label,
              style: TextStyle(fontSize: 14, color: secondaryText),
            ),
          ),
          const SizedBox(width: 12),
          Expanded(
            flex: 3,
            child: Text(
              value,
              textAlign: TextAlign.right,
              style: TextStyle(
                fontSize: 14,
                fontWeight: FontWeight.w500,
                color: valueColor ?? primaryText,
              ),
            ),
          ),
        ],
      ),
    );
  }
}

class _ReportDocumentSheet extends StatefulWidget {
  const _ReportDocumentSheet({
    required this.documentId,
    required this.documentTitle,
    required this.authController,
    required this.reportApiClient,
  });

  final String documentId;
  final String documentTitle;
  final AuthController authController;
  final DocumentReportApiClient reportApiClient;

  @override
  State<_ReportDocumentSheet> createState() => _ReportDocumentSheetState();
}

class _ReportDocumentSheetState extends State<_ReportDocumentSheet> {
  DocumentReportCategory _selectedCategory = DocumentReportCategory.copyright;
  final TextEditingController _reasonController = TextEditingController();
  final TextEditingController _detailsController = TextEditingController();
  bool _submitting = false;
  String? _errorMessage;

  @override
  void dispose() {
    _reasonController.dispose();
    _detailsController.dispose();
    super.dispose();
  }

  Future<void> _submit() async {
    final reason = _reasonController.text.trim();
    if (reason.length < 5) {
      setState(() {
        _errorMessage = 'Veuillez préciser le motif du signalement (au moins 5 caractères).';
      });
      return;
    }

    setState(() {
      _submitting = true;
      _errorMessage = null;
    });

    try {
      await widget.authController.runAuthenticated(
        (token) => widget.reportApiClient.reportDocument(
          accessToken: token,
          documentId: widget.documentId,
          category: _selectedCategory,
          reason: reason,
          details: _detailsController.text.trim().isEmpty
              ? null
              : _detailsController.text.trim(),
        ),
      );
      if (!mounted) return;
      Navigator.of(context).pop(true);
    } on AuthApiException catch (e) {
      if (!mounted) return;
      setState(() {
        _submitting = false;
        _errorMessage = e.message;
      });
    } catch (_) {
      if (!mounted) return;
      setState(() {
        _submitting = false;
        _errorMessage = 'Impossible d’envoyer le signalement pour le moment.';
      });
    }
  }

  @override
  Widget build(BuildContext context) {
    final primary = CupertinoDynamicColor.resolve(NrisaTheme.textPrimary, context);
    final secondary = CupertinoDynamicColor.resolve(NrisaTheme.textSecondary, context);
    final accent = CupertinoDynamicColor.resolve(NrisaTheme.accent, context);
    final danger = CupertinoDynamicColor.resolve(NrisaTheme.danger, context);
    final fill = CupertinoDynamicColor.resolve(CupertinoColors.tertiarySystemFill, context);

    return SingleChildScrollView(
      child: Column(
        mainAxisSize: MainAxisSize.min,
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Text(
            widget.documentTitle,
            style: TextStyle(fontSize: 15, fontWeight: FontWeight.w600, color: primary),
          ),
          const SizedBox(height: 6),
          Text(
            'Sélectionnez un motif pour alerter l’équipe de modération NRISA.',
            style: TextStyle(fontSize: 13, color: secondary),
          ),
          const SizedBox(height: 12),
          Wrap(
            spacing: 8,
            runSpacing: 8,
            children: DocumentReportCategory.values.map((cat) {
              final selected = cat == _selectedCategory;
              return GestureDetector(
                onTap: _submitting ? null : () => setState(() => _selectedCategory = cat),
                child: Container(
                  padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 9),
                  decoration: BoxDecoration(
                    color: selected ? accent : fill,
                    borderRadius: BorderRadius.circular(18),
                  ),
                  child: Text(
                    cat.label,
                    style: TextStyle(
                      fontSize: 13,
                      fontWeight: FontWeight.w500,
                      color: selected ? CupertinoColors.white : primary,
                    ),
                  ),
                ),
              );
            }).toList(),
          ),
          const SizedBox(height: 14),
          NrisaTextField(
            label: 'Motif du signalement',
            controller: _reasonController,
            placeholder: 'Ex. Document protégé publié sans autorisation',
            enabled: !_submitting,
          ),
          const SizedBox(height: 12),
          NrisaTextField(
            label: 'Précisions (optionnel)',
            controller: _detailsController,
            placeholder: 'Lien, référence ou pages concernées…',
            enabled: !_submitting,
          ),
          if (_errorMessage != null) ...[
            const SizedBox(height: 10),
            Text(
              _errorMessage!,
              style: TextStyle(fontSize: 13, color: danger, fontWeight: FontWeight.w500),
            ),
          ],
          const SizedBox(height: 16),
          NrisaButton(
            label: 'Envoyer le signalement',
            isLoading: _submitting,
            onPressed: _submitting ? null : _submit,
          ),
          const SizedBox(height: 8),
          NrisaButton(
            label: 'Annuler',
            variant: NrisaButtonVariant.secondary,
            onPressed: _submitting ? null : () => Navigator.of(context).pop(false),
          ),
        ],
      ),
    );
  }
}

class _DocumentReviewsSection extends StatelessWidget {
  const _DocumentReviewsSection({
    required this.detail,
    required this.reviewsPage,
    required this.isLoading,
    required this.canReview,
    required this.onWriteReview,
  });

  final CatalogDocumentDetail detail;
  final DocumentReviewsPage? reviewsPage;
  final bool isLoading;
  final bool canReview;
  final VoidCallback onWriteReview;

  String _formatDate(String raw) {
    final trimmed = raw.trim();
    if (trimmed.length >= 10) {
      return trimmed.substring(0, 10);
    }
    return trimmed;
  }

  @override
  Widget build(BuildContext context) {
    final primaryText = CupertinoDynamicColor.resolve(NrisaTheme.textPrimary, context);
    final secondaryText = CupertinoDynamicColor.resolve(NrisaTheme.textSecondary, context);
    final starColor = CupertinoDynamicColor.resolve(CupertinoColors.systemOrange, context);
    final separator = CupertinoDynamicColor.resolve(NrisaTheme.separator, context);

    final summary = reviewsPage?.summary;
    final avg = summary?.average ?? detail.ratingAverage;
    final count = summary?.count ?? detail.ratingCount;
    final reviews = reviewsPage?.reviews ?? const <DocumentReviewItem>[];
    final hasMyReview = reviewsPage?.myReview != null;

    return _DetailSectionCard(
      title: 'Avis clients',
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Row(
            children: [
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    StarRatingBadge(
                      ratingAverage: avg,
                      ratingCount: count,
                      compact: false,
                    ),
                    const SizedBox(height: 2),
                    Text(
                      count > 0
                          ? '$count avis client(s) publié(s)'
                          : 'Aucun avis pour le moment',
                      style: TextStyle(fontSize: 12.5, color: secondaryText),
                    ),
                  ],
                ),
              ),
              if (canReview)
                CupertinoButton(
                  padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 6),
                  minimumSize: const Size(
                    NrisaTheme.minTouchTarget,
                    NrisaTheme.minTouchTarget,
                  ),
                  onPressed: onWriteReview,
                  child: Text(
                    hasMyReview ? 'Modifier mon avis' : 'Donner mon avis',
                    style: TextStyle(
                      fontSize: 13.5,
                      fontWeight: FontWeight.w600,
                      color: CupertinoDynamicColor.resolve(NrisaTheme.accent, context),
                    ),
                  ),
                ),
            ],
          ),
          if (isLoading && reviews.isEmpty) ...[
            const SizedBox(height: 12),
            const Center(child: CupertinoActivityIndicator(radius: 10)),
          ] else if (reviews.isNotEmpty) ...[
            const SizedBox(height: 12),
            for (var i = 0; i < reviews.length; i++) ...[
              if (i > 0)
                Container(
                  height: 0.5,
                  color: separator.withValues(alpha: 0.4),
                  margin: const EdgeInsets.symmetric(vertical: 10),
                ),
              Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Row(
                    children: [
                      Expanded(
                        child: Text(
                          reviews[i].isOwnReview
                              ? '${reviews[i].authorName} (Vous)'
                              : reviews[i].authorName,
                          style: TextStyle(
                            fontSize: 14,
                            fontWeight: FontWeight.w600,
                            color: primaryText,
                          ),
                        ),
                      ),
                      Text(
                        _formatDate(reviews[i].updatedAt),
                        style: TextStyle(fontSize: 12, color: secondaryText),
                      ),
                    ],
                  ),
                  const SizedBox(height: 4),
                  Row(
                    children: [
                      for (var s = 1; s <= 5; s++)
                        Icon(
                          s <= reviews[i].rating ? CupertinoIcons.star_fill : CupertinoIcons.star,
                          size: 13,
                          color: s <= reviews[i].rating ? starColor : secondaryText,
                        ),
                    ],
                  ),
                  if (reviews[i].comment.isNotEmpty) ...[
                    const SizedBox(height: 6),
                    Text(
                      reviews[i].comment,
                      style: TextStyle(fontSize: 14, height: 1.4, color: primaryText),
                    ),
                  ],
                ],
              ),
            ],
          ],
        ],
      ),
    );
  }
}

class _DocumentReviewSheet extends StatefulWidget {
  const _DocumentReviewSheet({
    required this.documentId,
    required this.authController,
    required this.socialApiClient,
    this.existingReview,
  });

  final String documentId;
  final AuthController authController;
  final DocumentSocialApiClient socialApiClient;
  final DocumentReviewItem? existingReview;

  @override
  State<_DocumentReviewSheet> createState() => _DocumentReviewSheetState();
}

class _DocumentReviewSheetState extends State<_DocumentReviewSheet> {
  late int _rating = widget.existingReview?.rating ?? 5;
  late final _commentController = TextEditingController(
    text: widget.existingReview?.comment ?? '',
  );
  bool _submitting = false;
  String? _errorMessage;

  @override
  void dispose() {
    _commentController.dispose();
    super.dispose();
  }

  Future<void> _submit() async {
    setState(() {
      _submitting = true;
      _errorMessage = null;
    });
    try {
      final result = await widget.authController.runAuthenticated(
        (token) => widget.socialApiClient.upsertMyReview(
          documentId: widget.documentId,
          accessToken: token,
          rating: _rating,
          comment: _commentController.text.trim(),
        ),
      );
      if (!mounted) return;
      Navigator.of(context).pop(result.summary);
    } on AuthApiException catch (e) {
      if (!mounted) return;
      setState(() {
        _errorMessage = e.message;
        _submitting = false;
      });
    } catch (_) {
      if (!mounted) return;
      setState(() {
        _errorMessage = "Impossible d'enregistrer votre avis pour le moment.";
        _submitting = false;
      });
    }
  }

  Future<void> _delete() async {
    setState(() {
      _submitting = true;
      _errorMessage = null;
    });
    try {
      final summary = await widget.authController.runAuthenticated(
        (token) => widget.socialApiClient.deleteMyReview(
          documentId: widget.documentId,
          accessToken: token,
        ),
      );
      if (!mounted) return;
      Navigator.of(context).pop(summary);
    } on AuthApiException catch (e) {
      if (!mounted) return;
      setState(() {
        _errorMessage = e.message;
        _submitting = false;
      });
    } catch (_) {
      if (!mounted) return;
      setState(() {
        _errorMessage = 'Impossible de supprimer votre avis.';
        _submitting = false;
      });
    }
  }

  @override
  Widget build(BuildContext context) {
    final secondaryText = CupertinoDynamicColor.resolve(NrisaTheme.textSecondary, context);
    final starColor = CupertinoDynamicColor.resolve(CupertinoColors.systemOrange, context);
    final danger = CupertinoDynamicColor.resolve(NrisaTheme.danger, context);

    return SingleChildScrollView(
      child: Column(
        mainAxisSize: MainAxisSize.min,
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Text(
            'Votre note',
            style: TextStyle(fontSize: 13, fontWeight: FontWeight.w600, color: secondaryText),
          ),
          const SizedBox(height: 8),
          Row(
            mainAxisAlignment: MainAxisAlignment.center,
            children: [
              for (var s = 1; s <= 5; s++)
                Semantics(
                  button: true,
                  selected: s <= _rating,
                  label: '$s étoile${s > 1 ? 's' : ''}',
                  child: CupertinoButton(
                    padding: const EdgeInsets.symmetric(horizontal: 6),
                    minimumSize: const Size(
                      NrisaTheme.minTouchTarget,
                      NrisaTheme.minTouchTarget,
                    ),
                    onPressed: _submitting ? null : () => setState(() => _rating = s),
                    child: Icon(
                      s <= _rating ? CupertinoIcons.star_fill : CupertinoIcons.star,
                      size: 32,
                      color: s <= _rating ? starColor : secondaryText,
                    ),
                  ),
                ),
            ],
          ),
          const SizedBox(height: 12),
          NrisaTextField(
            label: 'Votre commentaire (optionnel)',
            controller: _commentController,
            placeholder: 'Partagez votre retour sur ce document…',
            enabled: !_submitting,
          ),
          if (_errorMessage != null) ...[
            const SizedBox(height: 10),
            Text(
              _errorMessage!,
              style: TextStyle(fontSize: 13, color: danger, fontWeight: FontWeight.w500),
            ),
          ],
          const SizedBox(height: 16),
          NrisaButton(
            label: widget.existingReview != null ? 'Mettre à jour mon avis' : 'Publier mon avis',
            isLoading: _submitting,
            onPressed: _submitting ? null : _submit,
          ),
          if (widget.existingReview != null) ...[
            const SizedBox(height: 8),
            NrisaButton(
              label: 'Supprimer mon avis',
              variant: NrisaButtonVariant.destructive,
              onPressed: _submitting ? null : _delete,
            ),
          ],
          const SizedBox(height: 8),
          NrisaButton(
            label: 'Annuler',
            variant: NrisaButtonVariant.secondary,
            onPressed: _submitting ? null : () => Navigator.of(context).pop(null),
          ),
        ],
      ),
    );
  }
}
