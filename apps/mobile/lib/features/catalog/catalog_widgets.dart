import 'package:flutter/cupertino.dart';

import '../../components/nrisa_button.dart';
import '../../components/nrisa_state_view.dart';
import '../../core/config/app_config.dart';
import '../../theme/nrisa_theme.dart';
import 'catalog_models.dart';
import 'low_bandwidth_controller.dart';

String formatCatalogPrice(int amount, String currency) {
  if (amount <= 0) {
    return 'Gratuit';
  }
  final digits = amount.toString();
  final buffer = StringBuffer();
  for (var i = 0; i < digits.length; i++) {
    final remaining = digits.length - i;
    if (i > 0 && remaining % 3 == 0) {
      buffer.write(' ');
    }
    buffer.write(digits[i]);
  }
  return '${buffer.toString()} $currency';
}

String? resolveCatalogCoverUrl(
  String? coverUrl, {
  String? apiBaseUrl,
  int? width,
  int? quality,
}) {
  final raw = coverUrl?.trim();
  if (raw == null || raw.isEmpty) return null;

  final Uri baseUri;
  if (raw.startsWith('http://') || raw.startsWith('https://')) {
    baseUri = Uri.parse(raw);
  } else {
    final base = (apiBaseUrl ?? AppConfig.apiBaseUrl).replaceFirst(RegExp(r'/+$'), '');
    final path = raw.startsWith('/') ? raw : '/$raw';
    baseUri = Uri.parse('$base$path');
  }

  if (width == null && quality == null) {
    return baseUri.toString();
  }

  final nextParams = Map<String, String>.from(baseUri.queryParameters);
  if (width != null) {
    nextParams['w'] = width.clamp(64, 1200).toString();
  }
  if (quality != null) {
    nextParams['q'] = quality.clamp(30, 90).toString();
  }
  return baseUri.replace(queryParameters: nextParams).toString();
}

class CatalogCoverBox extends StatefulWidget {
  const CatalogCoverBox({
    super.key,
    required this.hasCover,
    required this.docType,
    this.coverUrl,
    this.apiBaseUrl,
    this.width = 68,
    this.height = 92,
    this.deferLoad = false,
    this.allowTapToLoad = false,
  });

  final bool hasCover;
  final CatalogDocumentType docType;
  final String? coverUrl;
  final String? apiBaseUrl;
  final double width;
  final double height;
  final bool deferLoad;
  final bool allowTapToLoad;

  @override
  State<CatalogCoverBox> createState() => _CatalogCoverBoxState();
}

class _CatalogCoverBoxState extends State<CatalogCoverBox> {
  bool _forceLoaded = false;

  @override
  void didUpdateWidget(covariant CatalogCoverBox oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (oldWidget.coverUrl != widget.coverUrl) {
      _forceLoaded = false;
    }
  }

  @override
  Widget build(BuildContext context) {
    final bg = CupertinoDynamicColor.resolve(CupertinoColors.tertiarySystemFill, context);
    final iconColor = CupertinoDynamicColor.resolve(NrisaTheme.textSecondary, context);
    final accent = CupertinoDynamicColor.resolve(NrisaTheme.accent, context);
    final borderColor = CupertinoDynamicColor.resolve(NrisaTheme.separator, context);
    final dpr = MediaQuery.maybeDevicePixelRatioOf(context) ?? 2.0;
    final targetWidth = (widget.width * dpr).round().clamp(64, 1200);
    final targetHeight = (widget.height * dpr).round().clamp(64, 1600);

    final resolvedUrl = widget.hasCover
        ? resolveCatalogCoverUrl(
            widget.coverUrl,
            apiBaseUrl: widget.apiBaseUrl,
            width: targetWidth,
            quality: 75,
          )
        : null;

    final shouldDefer = widget.deferLoad && !_forceLoaded && resolvedUrl != null;

    Widget placeholder({bool showDeferredHint = false}) {
      return Container(
        width: widget.width,
        height: widget.height,
        color: bg,
        padding: const EdgeInsets.symmetric(horizontal: 6),
        alignment: Alignment.center,
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            Icon(
              widget.docType == CatalogDocumentType.physical
                  ? CupertinoIcons.book
                  : CupertinoIcons.doc_text,
              size: widget.width * 0.34,
              color: showDeferredHint && widget.allowTapToLoad ? accent : iconColor,
            ),
            if (showDeferredHint && widget.allowTapToLoad) ...[
              const SizedBox(height: 6),
              Text(
                'Afficher',
                textAlign: TextAlign.center,
                style: TextStyle(
                  fontSize: 11,
                  fontWeight: FontWeight.w600,
                  color: accent,
                ),
              ),
            ],
          ],
        ),
      );
    }

    Widget content;
    if (resolvedUrl == null) {
      content = ExcludeSemantics(child: placeholder());
    } else if (shouldDefer) {
      if (widget.allowTapToLoad) {
        content = Semantics(
          button: true,
          label: 'Charger la couverture',
          child: CupertinoButton(
            padding: EdgeInsets.zero,
            minimumSize: Size(widget.width, widget.height),
            onPressed: () => setState(() => _forceLoaded = true),
            child: placeholder(showDeferredHint: true),
          ),
        );
      } else {
        content = ExcludeSemantics(child: placeholder(showDeferredHint: true));
      }
    } else {
      content = Image.network(
        resolvedUrl,
        width: widget.width,
        height: widget.height,
        fit: BoxFit.cover,
        cacheWidth: targetWidth,
        cacheHeight: targetHeight,
        filterQuality: FilterQuality.medium,
        loadingBuilder: (context, child, loadingProgress) {
          if (loadingProgress == null) return child;
          return placeholder();
        },
        errorBuilder: (context, error, stackTrace) => placeholder(),
      );
    }

    return ClipRRect(
      borderRadius: BorderRadius.circular(NrisaTheme.radiusSm),
      child: Container(
        width: widget.width,
        height: widget.height,
        decoration: BoxDecoration(
          color: bg,
          borderRadius: BorderRadius.circular(NrisaTheme.radiusSm),
          border: Border.all(color: borderColor.withValues(alpha: 0.35), width: 0.5),
        ),
        child: content,
      ),
    );
  }
}

class StarRatingBadge extends StatelessWidget {
  const StarRatingBadge({
    super.key,
    required this.ratingAverage,
    required this.ratingCount,
    this.compact = true,
  });

  final double ratingAverage;
  final int ratingCount;
  final bool compact;

  @override
  Widget build(BuildContext context) {
    final starColor = CupertinoDynamicColor.resolve(CupertinoColors.systemOrange, context);
    final secondaryText = CupertinoDynamicColor.resolve(NrisaTheme.textSecondary, context);
    final primaryText = CupertinoDynamicColor.resolve(NrisaTheme.textPrimary, context);

    if (ratingCount <= 0) {
      return Row(
        mainAxisSize: MainAxisSize.min,
        children: [
          Icon(CupertinoIcons.star, size: compact ? 13 : 15, color: secondaryText),
          const SizedBox(width: 3),
          Text(
            'Nouveau',
            style: TextStyle(
              fontSize: compact ? 11.5 : 13,
              fontWeight: FontWeight.w500,
              color: secondaryText,
            ),
          ),
        ],
      );
    }

    return Semantics(
      label: 'Note ${ratingAverage.toStringAsFixed(1)} sur 5 basée sur $ratingCount avis',
      child: Row(
        mainAxisSize: MainAxisSize.min,
        children: [
          Icon(CupertinoIcons.star_fill, size: compact ? 13 : 15, color: starColor),
          const SizedBox(width: 3),
          Text(
            ratingAverage.toStringAsFixed(1),
            style: TextStyle(
              fontSize: compact ? 12 : 14,
              fontWeight: FontWeight.w700,
              color: primaryText,
            ),
          ),
          const SizedBox(width: 3),
          Text(
            '($ratingCount)',
            style: TextStyle(
              fontSize: compact ? 11.5 : 13,
              color: secondaryText,
            ),
          ),
        ],
      ),
    );
  }
}

class CatalogDocumentCard extends StatelessWidget {
  const CatalogDocumentCard({
    super.key,
    required this.document,
    required this.onTap,
    this.onToggleFavorite,
    this.apiBaseUrl,
    this.deferCoverImages = false,
  });

  final CatalogDocumentSummary document;
  final VoidCallback onTap;
  final VoidCallback? onToggleFavorite;
  final String? apiBaseUrl;
  final bool deferCoverImages;

  @override
  Widget build(BuildContext context) {
    final surface = CupertinoDynamicColor.resolve(NrisaTheme.surfaceElevated, context);
    final primaryText = CupertinoDynamicColor.resolve(NrisaTheme.textPrimary, context);
    final secondaryText = CupertinoDynamicColor.resolve(NrisaTheme.textSecondary, context);
    final accent = CupertinoDynamicColor.resolve(NrisaTheme.accent, context);
    final success = CupertinoDynamicColor.resolve(NrisaTheme.success, context);
    final danger = CupertinoDynamicColor.resolve(NrisaTheme.danger, context);
    final fill = CupertinoDynamicColor.resolve(CupertinoColors.tertiarySystemFill, context);
    final priceLabel = formatCatalogPrice(document.priceAmount, document.currency);

    final String? metaRight = document.docType == CatalogDocumentType.physical
        ? (document.inStock ? 'En stock' : 'Rupture')
        : (document.pageCount != null ? '${document.pageCount} p.' : null);

    final Color metaRightColor = document.docType == CatalogDocumentType.physical
        ? (document.inStock ? success : danger)
        : secondaryText;

    return Container(
      decoration: BoxDecoration(
        color: surface,
        borderRadius: BorderRadius.circular(NrisaTheme.radiusMd),
      ),
      child: Stack(
        children: [
          Semantics(
            button: true,
            label:
                '${document.title}, ${document.category.name}, ${document.docType.label}, $priceLabel',
            child: CupertinoButton(
              padding: const EdgeInsets.all(14),
              minimumSize: const Size(NrisaTheme.minTouchTarget, NrisaTheme.minTouchTarget),
              onPressed: onTap,
              child: Row(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  CatalogCoverBox(
                    hasCover: document.hasCover,
                    coverUrl: document.coverUrl,
                    docType: document.docType,
                    apiBaseUrl: apiBaseUrl,
                    deferLoad: deferCoverImages,
                  ),
                  const SizedBox(width: 14),
                  Expanded(
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        Row(
                          children: [
                            Expanded(
                              child: Text(
                                document.category.name.isNotEmpty
                                    ? document.category.name
                                    : 'Catalogue',
                                maxLines: 1,
                                overflow: TextOverflow.ellipsis,
                                style: TextStyle(
                                  fontSize: 12,
                                  fontWeight: FontWeight.w600,
                                  color: accent,
                                ),
                              ),
                            ),
                            const SizedBox(width: 6),
                            Container(
                              padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 3),
                              decoration: BoxDecoration(
                                color: fill,
                                borderRadius: BorderRadius.circular(6),
                              ),
                              child: Text(
                                document.docType.label,
                                style: TextStyle(
                                  fontSize: 11,
                                  fontWeight: FontWeight.w600,
                                  color: secondaryText,
                                ),
                              ),
                            ),
                            if (onToggleFavorite != null) const SizedBox(width: 34),
                          ],
                        ),
                        const SizedBox(height: 4),
                        Text(
                          document.title,
                          maxLines: 2,
                          overflow: TextOverflow.ellipsis,
                          style: TextStyle(
                            fontSize: 16,
                            fontWeight: FontWeight.w600,
                            color: primaryText,
                          ),
                        ),
                        const SizedBox(height: 4),
                        Text(
                          document.shortSummary,
                          maxLines: 2,
                          overflow: TextOverflow.ellipsis,
                          style: TextStyle(
                            fontSize: 13,
                            height: 1.3,
                            color: secondaryText,
                          ),
                        ),
                        const SizedBox(height: 6),
                        Row(
                          children: [
                            StarRatingBadge(
                              ratingAverage: document.ratingAverage,
                              ratingCount: document.ratingCount,
                            ),
                            if (document.favoritesCount > 0) ...[
                              const SizedBox(width: 10),
                              Icon(
                                CupertinoIcons.heart_fill,
                                size: 12,
                                color: document.isFavorite ? danger : secondaryText,
                              ),
                              const SizedBox(width: 3),
                              Text(
                                '${document.favoritesCount}',
                                style: TextStyle(fontSize: 11.5, color: secondaryText),
                              ),
                            ],
                          ],
                        ),
                        const SizedBox(height: 8),
                        Row(
                          children: [
                            Flexible(
                              flex: 2,
                              fit: FlexFit.loose,
                              child: Text(
                                priceLabel,
                                maxLines: 1,
                                overflow: TextOverflow.ellipsis,
                                style: TextStyle(
                                  fontSize: 15,
                                  fontWeight: FontWeight.w700,
                                  color: primaryText,
                                ),
                              ),
                            ),
                            const SizedBox(width: 6),
                            Expanded(
                              flex: 2,
                              child: Text(
                                document.sellerName.isNotEmpty ? '· ${document.sellerName}' : '',
                                maxLines: 1,
                                overflow: TextOverflow.ellipsis,
                                style: TextStyle(fontSize: 12, color: secondaryText),
                              ),
                            ),
                            if (metaRight != null) ...[
                              const SizedBox(width: 6),
                              Flexible(
                                flex: 2,
                                fit: FlexFit.loose,
                                child: Text(
                                  metaRight,
                                  maxLines: 1,
                                  overflow: TextOverflow.ellipsis,
                                  style: TextStyle(
                                    fontSize: 12,
                                    fontWeight: FontWeight.w600,
                                    color: metaRightColor,
                                  ),
                                ),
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
          ),
          if (onToggleFavorite != null)
            Positioned(
              top: 4,
              right: 4,
              child: Semantics(
                button: true,
                label: document.isFavorite
                    ? 'Retirer ${document.title} des favoris'
                    : 'Ajouter ${document.title} aux favoris',
                child: CupertinoButton(
                  padding: EdgeInsets.zero,
                  minimumSize: const Size(NrisaTheme.minTouchTarget, NrisaTheme.minTouchTarget),
                  onPressed: onToggleFavorite,
                  child: Icon(
                    document.isFavorite ? CupertinoIcons.heart_fill : CupertinoIcons.heart,
                    size: 20,
                    color: document.isFavorite ? danger : secondaryText,
                  ),
                ),
              ),
            ),
        ],
      ),
    );
  }
}

class CatalogPaginationFooter extends StatelessWidget {
  const CatalogPaginationFooter({
    super.key,
    required this.hasMore,
    required this.isLoadingMore,
    required this.loadedCount,
    required this.visibleTotal,
    required this.onLoadMore,
    this.loadMoreError,
  });

  final bool hasMore;
  final bool isLoadingMore;
  final int loadedCount;
  final int visibleTotal;
  final VoidCallback onLoadMore;
  final String? loadMoreError;

  @override
  Widget build(BuildContext context) {
    final secondaryText = CupertinoDynamicColor.resolve(NrisaTheme.textSecondary, context);
    final danger = CupertinoDynamicColor.resolve(NrisaTheme.danger, context);

    if (isLoadingMore) {
      return Padding(
        padding: const EdgeInsets.symmetric(vertical: 16),
        child: Row(
          mainAxisAlignment: MainAxisAlignment.center,
          children: [
            const CupertinoActivityIndicator(radius: 10),
            const SizedBox(width: 10),
            Text(
              'Chargement de la suite…',
              style: TextStyle(fontSize: 13, color: secondaryText),
            ),
          ],
        ),
      );
    }

    if (loadMoreError != null) {
      return Padding(
        padding: const EdgeInsets.symmetric(vertical: 12),
        child: Column(
          children: [
            Text(
              loadMoreError!,
              textAlign: TextAlign.center,
              style: TextStyle(fontSize: 13, color: danger),
            ),
            const SizedBox(height: 8),
            CupertinoButton(
              minimumSize: const Size(NrisaTheme.minTouchTarget, NrisaTheme.minTouchTarget),
              onPressed: onLoadMore,
              child: const Text('Réessayer le chargement'),
            ),
          ],
        ),
      );
    }

    if (hasMore) {
      return Padding(
        padding: const EdgeInsets.fromLTRB(0, 4, 0, 16),
        child: NrisaButton(
          label: 'Charger plus de documents ($loadedCount/$visibleTotal)',
          variant: NrisaButtonVariant.secondary,
          onPressed: onLoadMore,
        ),
      );
    }

    if (loadedCount == 0) {
      return const SizedBox.shrink();
    }

    return Padding(
      padding: const EdgeInsets.symmetric(vertical: 12),
      child: Text(
        '$loadedCount document(s) affiché(s)',
        textAlign: TextAlign.center,
        style: TextStyle(fontSize: 12, color: secondaryText),
      ),
    );
  }
}

class CatalogCategoryBar extends StatelessWidget {
  const CatalogCategoryBar({
    super.key,
    required this.categories,
    required this.selectedSlug,
    required this.onSelect,
  });

  final List<CatalogCategory> categories;
  final String? selectedSlug;
  final ValueChanged<String?> onSelect;

  @override
  Widget build(BuildContext context) {
    if (categories.isEmpty) {
      return const SizedBox.shrink();
    }

    return SingleChildScrollView(
      scrollDirection: Axis.horizontal,
      padding: const EdgeInsets.symmetric(horizontal: 16),
      child: Row(
        children: [
          _CategoryChip(
            label: 'Toutes',
            selected: selectedSlug == null || selectedSlug!.isEmpty,
            onTap: () => onSelect(null),
          ),
          for (final category in categories) ...[
            const SizedBox(width: 8),
            _CategoryChip(
              label: category.documentCount > 0
                  ? '${category.name} (${category.documentCount})'
                  : category.name,
              selected: selectedSlug == category.slug || selectedSlug == category.id,
              onTap: () => onSelect(category.slug),
            ),
          ],
        ],
      ),
    );
  }
}

class _CategoryChip extends StatelessWidget {
  const _CategoryChip({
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
    final primaryText = CupertinoDynamicColor.resolve(NrisaTheme.textPrimary, context);

    return Semantics(
      button: true,
      selected: selected,
      label: label,
      child: CupertinoButton(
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
              fontSize: 14,
              fontWeight: FontWeight.w500,
              color: selected ? CupertinoColors.white : primaryText,
            ),
          ),
        ),
      ),
    );
  }
}

class CatalogQuickSortBar extends StatelessWidget {
  const CatalogQuickSortBar({
    super.key,
    required this.selectedSort,
    required this.onSelectSort,
  });

  final CatalogSortOption selectedSort;
  final ValueChanged<CatalogSortOption> onSelectSort;

  static const List<CatalogSortOption> _quickOptions = [
    CatalogSortOption.recent,
    CatalogSortOption.priceAsc,
    CatalogSortOption.priceDesc,
    CatalogSortOption.ratingDesc,
  ];

  @override
  Widget build(BuildContext context) {
    return SingleChildScrollView(
      scrollDirection: Axis.horizontal,
      padding: const EdgeInsets.symmetric(horizontal: 16),
      child: Row(
        children: [
          for (var i = 0; i < _quickOptions.length; i++) ...[
            if (i > 0) const SizedBox(width: 8),
            _CategoryChip(
              label: _quickOptions[i].label,
              selected: selectedSort == _quickOptions[i],
              onTap: () => onSelectSort(_quickOptions[i]),
            ),
          ],
        ],
      ),
    );
  }
}

class CatalogFilterSelection {
  const CatalogFilterSelection({
    this.type,
    this.inStock,
    required this.sort,
    this.resetAll = false,
  });

  final CatalogDocumentType? type;
  final bool? inStock;
  final CatalogSortOption sort;
  final bool resetAll;
}

Future<CatalogFilterSelection?> showCatalogFilterSheet({
  required BuildContext context,
  required CatalogSearchFilter currentFilter,
  LowBandwidthController? lowBandwidthController,
}) {
  return showNrisaSheet<CatalogFilterSelection>(
    context: context,
    title: 'Filtres et tri',
    child: _CatalogFilterSheetBody(
      currentFilter: currentFilter,
      lowBandwidthController: lowBandwidthController,
    ),
  );
}

class _CatalogFilterSheetBody extends StatefulWidget {
  const _CatalogFilterSheetBody({
    required this.currentFilter,
    this.lowBandwidthController,
  });

  final CatalogSearchFilter currentFilter;
  final LowBandwidthController? lowBandwidthController;

  @override
  State<_CatalogFilterSheetBody> createState() => _CatalogFilterSheetBodyState();
}

class _CatalogFilterSheetBodyState extends State<_CatalogFilterSheetBody> {
  late String _selectedTypeKey;
  late bool _inStockOnly;
  late CatalogSortOption _selectedSort;
  late bool _lowBandwidthEnabled;

  @override
  void initState() {
    super.initState();
    _selectedTypeKey = widget.currentFilter.type?.wireValue ?? 'all';
    _inStockOnly = widget.currentFilter.inStock == true;
    _selectedSort = widget.currentFilter.sort;
    _lowBandwidthEnabled = widget.lowBandwidthController?.enabled ?? false;
  }

  CatalogDocumentType? get _resolvedType {
    return switch (_selectedTypeKey) {
      'physical' => CatalogDocumentType.physical,
      'digital' => CatalogDocumentType.digital,
      _ => null,
    };
  }

  @override
  Widget build(BuildContext context) {
    final primaryText = CupertinoDynamicColor.resolve(NrisaTheme.textPrimary, context);
    final secondaryText = CupertinoDynamicColor.resolve(NrisaTheme.textSecondary, context);
    final accent = CupertinoDynamicColor.resolve(NrisaTheme.accent, context);
    final separator = CupertinoDynamicColor.resolve(NrisaTheme.separator, context);

    return SingleChildScrollView(
      child: Column(
        mainAxisSize: MainAxisSize.min,
        crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        Text(
          'Format',
          style: TextStyle(fontSize: 13, fontWeight: FontWeight.w600, color: secondaryText),
        ),
        const SizedBox(height: 8),
        CupertinoSlidingSegmentedControl<String>(
          groupValue: _selectedTypeKey,
          children: const {
            'all': Padding(
              padding: EdgeInsets.symmetric(horizontal: 8, vertical: 6),
              child: Text('Tous'),
            ),
            'physical': Padding(
              padding: EdgeInsets.symmetric(horizontal: 8, vertical: 6),
              child: Text('Physique'),
            ),
            'digital': Padding(
              padding: EdgeInsets.symmetric(horizontal: 8, vertical: 6),
              child: Text('Numérique'),
            ),
          },
          onValueChanged: (value) {
            if (value != null) {
              setState(() => _selectedTypeKey = value);
            }
          },
        ),
        const SizedBox(height: 16),
        ConstrainedBox(
          constraints: const BoxConstraints(minHeight: NrisaTheme.minTouchTarget),
          child: Row(
            children: [
              Expanded(
                child: Text(
                  'En stock uniquement',
                  style: TextStyle(fontSize: 15, color: primaryText),
                ),
              ),
              CupertinoSwitch(
                value: _inStockOnly,
                onChanged: (value) => setState(() => _inStockOnly = value),
              ),
            ],
          ),
        ),
        if (widget.lowBandwidthController != null) ...[
          const SizedBox(height: 6),
          ConstrainedBox(
            constraints: const BoxConstraints(minHeight: NrisaTheme.minTouchTarget),
            child: Row(
              children: [
                Expanded(
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Text(
                        'Mode connexion faible',
                        style: TextStyle(fontSize: 15, color: primaryText),
                      ),
                      Text(
                        'Images différées et pages réduites',
                        style: TextStyle(fontSize: 12, color: secondaryText),
                      ),
                    ],
                  ),
                ),
                CupertinoSwitch(
                  value: _lowBandwidthEnabled,
                  onChanged: (value) {
                    setState(() => _lowBandwidthEnabled = value);
                    widget.lowBandwidthController!.setEnabled(value);
                  },
                ),
              ],
            ),
          ),
        ],
        const SizedBox(height: 12),
        Text(
          'Trier par',
          style: TextStyle(fontSize: 13, fontWeight: FontWeight.w600, color: secondaryText),
        ),
        const SizedBox(height: 6),
        for (var i = 0; i < CatalogSortOption.values.length; i++) ...[
          if (i > 0)
            Container(
              height: 0.5,
              color: separator.withValues(alpha: 0.3),
            ),
          CupertinoButton(
            padding: const EdgeInsets.symmetric(vertical: 10),
            minimumSize: const Size(NrisaTheme.minTouchTarget, NrisaTheme.minTouchTarget),
            onPressed: () => setState(() => _selectedSort = CatalogSortOption.values[i]),
            child: Row(
              children: [
                Expanded(
                  child: Text(
                    CatalogSortOption.values[i].label,
                    style: TextStyle(fontSize: 15, color: primaryText),
                  ),
                ),
                if (_selectedSort == CatalogSortOption.values[i])
                  Icon(CupertinoIcons.check_mark, size: 18, color: accent),
              ],
            ),
          ),
        ],
        const SizedBox(height: 16),
        NrisaButton(
          label: 'Appliquer les filtres',
          onPressed: () {
            Navigator.of(context).pop(
              CatalogFilterSelection(
                type: _resolvedType,
                inStock: _inStockOnly ? true : null,
                sort: _selectedSort,
              ),
            );
          },
        ),
        const SizedBox(height: 8),
        NrisaButton(
          label: 'Réinitialiser',
          variant: NrisaButtonVariant.secondary,
          onPressed: () {
            Navigator.of(context).pop(
              const CatalogFilterSelection(
                sort: CatalogSortOption.recent,
                resetAll: true,
              ),
            );
          },
        ),
      ],
      ),
    );
  }
}
