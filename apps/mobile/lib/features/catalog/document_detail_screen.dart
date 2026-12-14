import 'package:flutter/cupertino.dart';

import '../../components/nrisa_button.dart';
import '../../components/nrisa_state_view.dart';
import '../../components/nrisa_text_field.dart';
import '../../theme/nrisa_theme.dart';
import '../auth/auth_controller.dart';
import '../auth/auth_models.dart';
import '../auth/visitor_auth_prompt.dart';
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

class DocumentDetailScreen extends StatefulWidget {
  const DocumentDetailScreen({
    super.key,
    required this.documentId,
    required this.catalogController,
    required this.authController,
    this.initialSummary,
    this.apiBaseUrl,
    this.reportApiClient,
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

  late final DocumentReportApiClient _reportApiClient =
      widget.reportApiClient ?? HttpDocumentReportApiClient(baseUrl: widget.apiBaseUrl);

  @override
  void initState() {
    super.initState();
    Future.microtask(_loadDetail);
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
      setState(() {
        _detail = detail;
        _isLoading = false;
      });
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

    return CupertinoPageScaffold(
      navigationBar: const CupertinoNavigationBar(
        middle: Text('Fiche document'),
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
                        const SizedBox(height: 20),
                        NrisaButton(
                          label: detail.docType == CatalogDocumentType.physical
                              ? (detail.inStock
                                  ? 'Commander ce document'
                                  : 'Indisponible en stock')
                              : 'Lire avec un abonnement',
                          onPressed: (detail.docType == CatalogDocumentType.physical &&
                                  !detail.inStock)
                              ? null
                              : () => _showActionSheet(context, detail),
                        ),
                      ],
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
