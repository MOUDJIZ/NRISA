import 'package:flutter/cupertino.dart';

import '../../components/nrisa_state_view.dart';
import '../../theme/nrisa_theme.dart';
import '../auth/auth_controller.dart';
import '../auth/auth_models.dart';
import '../catalog/catalog_models.dart';
import '../catalog/catalog_widgets.dart';
import 'seller_document_api_client.dart';
import 'seller_document_editor_screen.dart';
import 'seller_document_models.dart';

class SellerDocumentsScreen extends StatefulWidget {
  const SellerDocumentsScreen({
    super.key,
    required this.authController,
    required this.sellerClient,
    required this.coverPicker,
    required this.digitalFilePicker,
  });

  final AuthController authController;
  final SellerDocumentApiClient sellerClient;
  final CoverImagePicker coverPicker;
  final DigitalFilePicker digitalFilePicker;

  @override
  State<SellerDocumentsScreen> createState() => _SellerDocumentsScreenState();
}

class _SellerDocumentsScreenState extends State<SellerDocumentsScreen> {
  SellerPublishingConfig? _config;
  SellerDocumentsPage? _page;
  SellerDocumentStatus? _selectedStatus;
  bool _isLoading = true;
  String? _errorMessage;

  @override
  void initState() {
    super.initState();
    Future.microtask(_loadAll);
  }

  Future<void> _loadAll() async {
    if (!mounted) return;
    setState(() {
      _isLoading = true;
      _errorMessage = null;
    });

    try {
      final results = await Future.wait<dynamic>([
        widget.authController.runAuthenticated(
          (token) => widget.sellerClient.fetchConfig(accessToken: token),
        ),
        widget.authController.runAuthenticated(
          (token) => widget.sellerClient.listDocuments(
            accessToken: token,
            status: _selectedStatus,
          ),
        ),
      ]);
      if (!mounted) return;
      setState(() {
        _config = results[0] as SellerPublishingConfig;
        _page = results[1] as SellerDocumentsPage;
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
        _errorMessage = 'Impossible de charger vos documents vendeur.';
        _isLoading = false;
      });
    }
  }

  Future<void> _openEditor({SellerDocumentItem? existing}) async {
    final config = _config;
    if (config == null) return;

    final saved = await Navigator.of(context).push<SellerDocumentItem>(
      CupertinoPageRoute<SellerDocumentItem>(
        builder: (_) => SellerDocumentEditorScreen(
          authController: widget.authController,
          sellerClient: widget.sellerClient,
          coverPicker: widget.coverPicker,
          digitalFilePicker: widget.digitalFilePicker,
          config: config,
          existingDocument: existing,
        ),
      ),
    );
    if (saved != null && mounted) {
      await _loadAll();
    }
  }

  Color _statusColor(BuildContext context, SellerDocumentStatus status) {
    return switch (status) {
      SellerDocumentStatus.approved => CupertinoDynamicColor.resolve(NrisaTheme.success, context),
      SellerDocumentStatus.pending =>
        CupertinoDynamicColor.resolve(CupertinoColors.systemOrange, context),
      SellerDocumentStatus.rejected ||
      SellerDocumentStatus.withdrawn =>
        CupertinoDynamicColor.resolve(NrisaTheme.danger, context),
    };
  }

  @override
  Widget build(BuildContext context) {
    final surface = CupertinoDynamicColor.resolve(NrisaTheme.surfaceElevated, context);
    final primary = CupertinoDynamicColor.resolve(NrisaTheme.textPrimary, context);
    final secondary = CupertinoDynamicColor.resolve(NrisaTheme.textSecondary, context);
    final accent = CupertinoDynamicColor.resolve(NrisaTheme.accent, context);
    final docs = _page?.documents ?? const <SellerDocumentItem>[];

    return CupertinoPageScaffold(
      navigationBar: CupertinoNavigationBar(
        middle: const Text('Mes documents'),
        trailing: Semantics(
          button: true,
          label: 'Ajouter un document',
          child: CupertinoButton(
            padding: EdgeInsets.zero,
            minimumSize: const Size(NrisaTheme.minTouchTarget, NrisaTheme.minTouchTarget),
            onPressed: _config == null ? null : () => _openEditor(),
            child: const Icon(CupertinoIcons.add, size: 24),
          ),
        ),
      ),
      child: SafeArea(
        child: _isLoading
            ? const NrisaStateView(
                title: 'Mes documents',
                message: 'Chargement de votre espace vendeur…',
                isLoading: true,
              )
            : _errorMessage != null
                ? NrisaStateView(
                    title: 'Espace vendeur indisponible',
                    message: _errorMessage!,
                    actionLabel: 'Réessayer',
                    onAction: _loadAll,
                  )
                : Column(
                    children: [
                      SingleChildScrollView(
                        scrollDirection: Axis.horizontal,
                        padding: const EdgeInsets.fromLTRB(16, 12, 16, 8),
                        child: Row(
                          children: [
                            _StatusChip(
                              label: 'Tous',
                              selected: _selectedStatus == null,
                              onTap: () {
                                setState(() => _selectedStatus = null);
                                _loadAll();
                              },
                            ),
                            for (final status in const [
                              SellerDocumentStatus.approved,
                              SellerDocumentStatus.pending,
                              SellerDocumentStatus.rejected,
                            ]) ...[
                              const SizedBox(width: 8),
                              _StatusChip(
                                label:
                                    '${status.label} (${_page?.countsByStatus[status.wireValue] ?? 0})',
                                selected: _selectedStatus == status,
                                onTap: () {
                                  setState(() => _selectedStatus = status);
                                  _loadAll();
                                },
                              ),
                            ],
                          ],
                        ),
                      ),
                      Expanded(
                        child: docs.isEmpty
                            ? NrisaStateView(
                                title: 'Aucun document',
                                message: _selectedStatus == null
                                    ? 'Ajoutez votre premier document physique ou numérique.'
                                    : 'Aucun document avec ce statut.',
                                actionLabel: _selectedStatus == null
                                    ? 'Ajouter un document'
                                    : 'Tout afficher',
                                onAction: _selectedStatus == null
                                    ? () => _openEditor()
                                    : () {
                                        setState(() => _selectedStatus = null);
                                        _loadAll();
                                      },
                              )
                            : ListView.separated(
                                padding: const EdgeInsets.fromLTRB(16, 4, 16, 24),
                                itemCount: docs.length,
                                separatorBuilder: (_, _) => const SizedBox(height: 12),
                                itemBuilder: (context, index) {
                                  final doc = docs[index];
                                  final statusColor = _statusColor(context, doc.validationStatus);
                                  return CupertinoButton(
                                    padding: EdgeInsets.zero,
                                    minimumSize: const Size(
                                      NrisaTheme.minTouchTarget,
                                      NrisaTheme.minTouchTarget,
                                    ),
                                    onPressed: doc.validationStatus ==
                                            SellerDocumentStatus.withdrawn
                                        ? null
                                        : () => _openEditor(existing: doc),
                                    child: Container(
                                      padding: const EdgeInsets.all(14),
                                      decoration: BoxDecoration(
                                        color: surface,
                                        borderRadius: BorderRadius.circular(NrisaTheme.radiusMd),
                                      ),
                                      child: Column(
                                        crossAxisAlignment: CrossAxisAlignment.stretch,
                                        children: [
                                          Row(
                                            children: [
                                              Expanded(
                                                child: Text(
                                                  doc.category.name,
                                                  style: TextStyle(
                                                    fontSize: 12,
                                                    fontWeight: FontWeight.w600,
                                                    color: accent,
                                                  ),
                                                ),
                                              ),
                                              Container(
                                                padding: const EdgeInsets.symmetric(
                                                  horizontal: 8,
                                                  vertical: 3,
                                                ),
                                                decoration: BoxDecoration(
                                                  color: statusColor.withValues(alpha: 0.14),
                                                  borderRadius: BorderRadius.circular(6),
                                                ),
                                                child: Text(
                                                  doc.validationStatus.label,
                                                  style: TextStyle(
                                                    fontSize: 11,
                                                    fontWeight: FontWeight.w600,
                                                    color: statusColor,
                                                  ),
                                                ),
                                              ),
                                            ],
                                          ),
                                          const SizedBox(height: 6),
                                          Text(
                                            doc.title,
                                            style: TextStyle(
                                              fontSize: 16,
                                              fontWeight: FontWeight.w600,
                                              color: primary,
                                            ),
                                          ),
                                          const SizedBox(height: 4),
                                          Text(
                                            doc.shortSummary,
                                            maxLines: 2,
                                            overflow: TextOverflow.ellipsis,
                                            style: TextStyle(fontSize: 13, color: secondary),
                                          ),
                                          const SizedBox(height: 10),
                                          Row(
                                            children: [
                                              Text(
                                                formatCatalogPrice(doc.priceAmount, doc.currency),
                                                style: TextStyle(
                                                  fontSize: 14,
                                                  fontWeight: FontWeight.w700,
                                                  color: primary,
                                                ),
                                              ),
                                              const SizedBox(width: 10),
                                              Expanded(
                                                child: Text(
                                                  doc.docType == CatalogDocumentType.physical
                                                      ? 'Physique · Stock : ${doc.stockQuantity}'
                                                      : (doc.digitalFile != null
                                                          ? 'Numérique · ${doc.digitalFile!.pageCount} p.'
                                                          : 'Numérique · PDF à joindre'),
                                                  style: TextStyle(fontSize: 12, color: secondary),
                                                ),
                                              ),
                                              Icon(
                                                CupertinoIcons.chevron_forward,
                                                size: 16,
                                                color: secondary,
                                              ),
                                            ],
                                          ),
                                          if (doc.rejectionReason != null &&
                                              doc.rejectionReason!.isNotEmpty) ...[
                                            const SizedBox(height: 8),
                                            Text(
                                              'Motif : ${doc.rejectionReason!}',
                                              style: TextStyle(
                                                fontSize: 12,
                                                fontWeight: FontWeight.w500,
                                                color: statusColor,
                                              ),
                                            ),
                                          ],
                                        ],
                                      ),
                                    ),
                                  );
                                },
                              ),
                      ),
                    ],
                  ),
      ),
    );
  }
}

class _StatusChip extends StatelessWidget {
  const _StatusChip({
    required this.label,
    required this.selected,
    required this.onTap,
  });

  final String label;
  final bool selected;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    final accent = CupertinoDynamicColor.resolve(NrisaTheme.accent, context);
    final surface = CupertinoDynamicColor.resolve(NrisaTheme.surfaceElevated, context);
    final primary = CupertinoDynamicColor.resolve(NrisaTheme.textPrimary, context);

    return CupertinoButton(
      padding: EdgeInsets.zero,
      minimumSize: const Size(NrisaTheme.minTouchTarget, NrisaTheme.minTouchTarget),
      onPressed: onTap,
      child: Container(
        constraints: const BoxConstraints(minHeight: 36),
        padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 8),
        decoration: BoxDecoration(
          color: selected ? accent : surface,
          borderRadius: BorderRadius.circular(18),
        ),
        alignment: Alignment.center,
        child: Text(
          label,
          style: TextStyle(
            fontSize: 13,
            fontWeight: FontWeight.w500,
            color: selected ? CupertinoColors.white : primary,
          ),
        ),
      ),
    );
  }
}
