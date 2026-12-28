import 'dart:async';

import 'package:flutter/cupertino.dart';

import '../../components/nrisa_button.dart';
import '../../components/nrisa_state_view.dart';
import '../../core/config/app_config.dart';
import '../../theme/branding_controller.dart';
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
              child: CupertinoButton(
                padding: EdgeInsets.zero,
                minimumSize: const Size(NrisaTheme.minTouchTarget, NrisaTheme.minTouchTarget),
                onPressed: onToggleFavorite,
                child: Icon(
                  document.isFavorite ? CupertinoIcons.heart_fill : CupertinoIcons.heart,
                  size: 20,
                  color: document.isFavorite ? danger : secondaryText,
                  semanticLabel: document.isFavorite
                      ? 'Retirer ${document.title} des favoris'
                      : 'Ajouter ${document.title} aux favoris',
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

/// Bannière Hero multi-slides pilotée par l'Admin, utilisant le thème NRISA actif
/// (mode clair & sombre, Apple HIG, sans couleurs codées en dur de 1.txt).
class CatalogHeroCarousel extends StatefulWidget {
  const CatalogHeroCarousel({
    super.key,
    required this.slides,
    required this.onSlideTap,
    this.autoPlay = true,
    this.fallbackDocuments = const <CatalogDocumentSummary>[],
    this.apiBaseUrl,
    this.deferImages = false,
  });

  final List<HomeHeroSlide> slides;
  final ValueChanged<HomeHeroSlide> onSlideTap;
  final bool autoPlay;
  final List<CatalogDocumentSummary> fallbackDocuments;
  final String? apiBaseUrl;
  final bool deferImages;

  @override
  State<CatalogHeroCarousel> createState() => _CatalogHeroCarouselState();
}

class _CatalogHeroCarouselState extends State<CatalogHeroCarousel> {
  late final PageController _pageController;
  Timer? _autoPlayTimer;
  int _currentPage = 0;

  @override
  void initState() {
    super.initState();
    _pageController = PageController();
    _syncAutoPlay();
  }

  @override
  void didUpdateWidget(covariant CatalogHeroCarousel oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (_currentPage >= widget.slides.length && widget.slides.isNotEmpty) {
      _currentPage = 0;
      if (_pageController.hasClients) {
        _pageController.jumpToPage(0);
      }
    }
    if (oldWidget.autoPlay != widget.autoPlay ||
        oldWidget.slides.length != widget.slides.length) {
      _syncAutoPlay();
    }
  }

  void _syncAutoPlay() {
    _autoPlayTimer?.cancel();
    _autoPlayTimer = null;
    if (!widget.autoPlay || widget.slides.length <= 1) return;
    _autoPlayTimer = Timer.periodic(const Duration(seconds: 6), (_) {
      if (!mounted || !_pageController.hasClients || widget.slides.length <= 1) return;
      if (MediaQuery.disableAnimationsOf(context)) return;
      final next = (_currentPage + 1) % widget.slides.length;
      _pageController.animateToPage(
        next,
        duration: const Duration(milliseconds: 350),
        curve: Curves.easeOutCubic,
      );
    });
  }

  @override
  void dispose() {
    _autoPlayTimer?.cancel();
    _pageController.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    if (widget.slides.isEmpty) {
      return const SizedBox.shrink();
    }

    final textScale = (MediaQuery.textScalerOf(context).scale(14) / 14.0).clamp(1.0, 2.0);
    final heroHeight = (168.0 + (textScale - 1.0) * 32.0).ceilToDouble();
    final accent = CupertinoDynamicColor.resolve(NrisaTheme.accentButtonBg, context);
    final separator = CupertinoDynamicColor.resolve(NrisaTheme.separator, context);

    return Column(
      mainAxisSize: MainAxisSize.min,
      children: [
        SizedBox(
          height: heroHeight,
          child: PageView.builder(
            controller: _pageController,
            itemCount: widget.slides.length,
            onPageChanged: (index) {
              if (mounted) {
                setState(() => _currentPage = index);
              }
            },
            itemBuilder: (context, index) {
              final slide = widget.slides[index];
              return _HeroSlideCard(
                slide: slide,
                fallbackDocuments: widget.fallbackDocuments,
                apiBaseUrl: widget.apiBaseUrl,
                deferImages: widget.deferImages,
                onTap: slide.actionType == 'none' ? null : () => widget.onSlideTap(slide),
              );
            },
          ),
        ),
        if (widget.slides.length > 1) ...[
          const SizedBox(height: 10),
          ExcludeSemantics(
            child: Row(
              mainAxisAlignment: MainAxisAlignment.center,
              children: [
                for (var i = 0; i < widget.slides.length; i++) ...[
                  if (i > 0) const SizedBox(width: 6),
                  AnimatedContainer(
                    duration: NrisaTheme.animationDuration(
                      context,
                      const Duration(milliseconds: 220),
                    ),
                    width: i == _currentPage ? 18 : 6,
                    height: 6,
                    decoration: BoxDecoration(
                      color: i == _currentPage ? accent : separator.withValues(alpha: 0.55),
                      borderRadius: BorderRadius.circular(999),
                    ),
                  ),
                ],
              ],
            ),
          ),
        ],
      ],
    );
  }
}

class _HeroSlideCard extends StatelessWidget {
  const _HeroSlideCard({
    required this.slide,
    required this.fallbackDocuments,
    this.apiBaseUrl,
    this.deferImages = false,
    this.onTap,
  });

  final HomeHeroSlide slide;
  final List<CatalogDocumentSummary> fallbackDocuments;
  final String? apiBaseUrl;
  final bool deferImages;
  final VoidCallback? onTap;

  @override
  Widget build(BuildContext context) {
    final branding = NrisaBrandingScope.of(context);
    final isDark = CupertinoTheme.brightnessOf(context) == Brightness.dark;
    final themeAccent = CupertinoDynamicColor.resolve(NrisaTheme.accentButtonBg, context);
    final baseColor = branding.headerBgColorValue ?? themeAccent;
    final startColor = Color.lerp(
      baseColor,
      isDark ? const Color(0xFF1C1C1E) : const Color(0xFF0A2540),
      0.22,
    )!;
    final endColor = Color.lerp(
      baseColor,
      isDark ? const Color(0xFF000000) : const Color(0xFF003A75),
      0.08,
    )!;

    final imageUrl = slide.visualMode == 'image' && !deferImages
        ? slide.resolveFullImageUrl(apiBaseUrl: apiBaseUrl)
        : null;

    final fanItems = <_HeroFanBookItem>[
      if (slide.featuredDocuments.isNotEmpty)
        for (final doc in slide.featuredDocuments.take(3))
          _HeroFanBookItem(
            hasCover: doc.hasCover,
            coverUrl: doc.coverUrl,
            docType: doc.docType == 'physical'
                ? CatalogDocumentType.physical
                : CatalogDocumentType.digital,
          )
      else
        for (final doc in fallbackDocuments.take(3))
          _HeroFanBookItem(
            hasCover: doc.hasCover,
            coverUrl: doc.coverUrl,
            docType: doc.docType,
          ),
    ];

    final semanticParts = <String>[
      if (slide.badgeLeft != null) slide.badgeLeft!,
      if (slide.badgeRight != null) slide.badgeRight!,
      if (slide.title != null) slide.title!,
      if (slide.subtitle != null) slide.subtitle!,
    ];
    final semanticLabel = semanticParts.isNotEmpty
        ? semanticParts.join(', ')
        : 'Bannière promotionnelle';

    final cardContent = ClipRRect(
      borderRadius: BorderRadius.circular(22),
      child: Container(
        decoration: BoxDecoration(
          borderRadius: BorderRadius.circular(22),
          gradient: LinearGradient(
            begin: Alignment.topLeft,
            end: Alignment.bottomRight,
            colors: [startColor, endColor],
          ),
        ),
        child: Stack(
          fit: StackFit.expand,
          children: [
            if (imageUrl != null) ...[
              Image.network(
                imageUrl,
                fit: BoxFit.cover,
                filterQuality: FilterQuality.medium,
                errorBuilder: (_, _, _) => const SizedBox.shrink(),
              ),
              DecoratedBox(
                decoration: BoxDecoration(
                  gradient: LinearGradient(
                    begin: Alignment.topCenter,
                    end: Alignment.bottomCenter,
                    colors: [
                      const Color(0x55000000),
                      const Color(0x22000000),
                      const Color(0x88000000),
                    ],
                  ),
                ),
              ),
            ],
            Padding(
              padding: const EdgeInsets.fromLTRB(16, 14, 16, 14),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.stretch,
                children: [
                  Row(
                    children: [
                      if (slide.badgeLeft != null)
                        Flexible(
                          child: Container(
                            padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 5),
                            decoration: BoxDecoration(
                              color: const Color(0x40000000),
                              borderRadius: BorderRadius.circular(999),
                            ),
                            child: Text(
                              slide.badgeLeft!,
                              maxLines: 1,
                              overflow: TextOverflow.ellipsis,
                              style: const TextStyle(
                                fontSize: 12,
                                fontWeight: FontWeight.w600,
                                color: CupertinoColors.white,
                              ),
                            ),
                          ),
                        )
                      else
                        const SizedBox.shrink(),
                      const Spacer(),
                      if (slide.badgeRight != null)
                        Flexible(
                          child: Container(
                            padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 4),
                            decoration: BoxDecoration(
                              color: const Color(0x45FFFFFF),
                              borderRadius: BorderRadius.circular(999),
                            ),
                            child: Text(
                              slide.badgeRight!.toUpperCase(),
                              maxLines: 1,
                              overflow: TextOverflow.ellipsis,
                              style: const TextStyle(
                                fontSize: 10,
                                fontWeight: FontWeight.w700,
                                letterSpacing: 0.4,
                                color: CupertinoColors.white,
                              ),
                            ),
                          ),
                        ),
                    ],
                  ),
                  const SizedBox(height: 8),
                  Expanded(
                    child: Row(
                      crossAxisAlignment: CrossAxisAlignment.center,
                      children: [
                        if (slide.title != null || slide.subtitle != null)
                          Expanded(
                            child: Column(
                              mainAxisAlignment: MainAxisAlignment.center,
                              crossAxisAlignment: CrossAxisAlignment.start,
                              children: [
                                if (slide.title != null)
                                  Text(
                                    slide.title!,
                                    maxLines: 2,
                                    overflow: TextOverflow.ellipsis,
                                    style: const TextStyle(
                                      fontSize: 16,
                                      fontWeight: FontWeight.w700,
                                      height: 1.2,
                                      color: CupertinoColors.white,
                                    ),
                                  ),
                                if (slide.subtitle != null) ...[
                                  const SizedBox(height: 4),
                                  Text(
                                    slide.subtitle!,
                                    maxLines: 2,
                                    overflow: TextOverflow.ellipsis,
                                    style: TextStyle(
                                      fontSize: 12.5,
                                      height: 1.25,
                                      color: CupertinoColors.white.withValues(alpha: 0.9),
                                    ),
                                  ),
                                ],
                              ],
                            ),
                          ),
                        if (imageUrl == null) ...[
                          if (slide.title != null || slide.subtitle != null)
                            const SizedBox(width: 12),
                          Expanded(
                            flex: (slide.title != null || slide.subtitle != null) ? 0 : 1,
                            child: Center(
                              child: ExcludeSemantics(
                                child: _HeroBookFanVisual(
                                  items: fanItems,
                                  apiBaseUrl: apiBaseUrl,
                                  deferImages: deferImages,
                                ),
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
          ],
        ),
      ),
    );

    if (onTap == null) {
      return Semantics(
        label: semanticLabel,
        child: cardContent,
      );
    }

    return Semantics(
      button: true,
      label: semanticLabel,
      child: CupertinoButton(
        padding: EdgeInsets.zero,
        minimumSize: const Size(NrisaTheme.minTouchTarget, NrisaTheme.minTouchTarget),
        onPressed: onTap,
        child: cardContent,
      ),
    );
  }
}

class _HeroFanBookItem {
  const _HeroFanBookItem({
    required this.hasCover,
    this.coverUrl,
    required this.docType,
  });

  final bool hasCover;
  final String? coverUrl;
  final CatalogDocumentType docType;
}

class _HeroBookFanVisual extends StatelessWidget {
  const _HeroBookFanVisual({
    required this.items,
    this.apiBaseUrl,
    this.deferImages = false,
  });

  final List<_HeroFanBookItem> items;
  final String? apiBaseUrl;
  final bool deferImages;

  Widget _buildBook({
    _HeroFanBookItem? item,
    required double width,
    required double height,
    required double angle,
  }) {
    final child = item != null && item.hasCover && !deferImages
        ? CatalogCoverBox(
            hasCover: item.hasCover,
            coverUrl: item.coverUrl,
            docType: item.docType,
            apiBaseUrl: apiBaseUrl,
            width: width,
            height: height,
            deferLoad: deferImages,
          )
        : Container(
            width: width,
            height: height,
            decoration: BoxDecoration(
              color: CupertinoColors.white.withValues(alpha: 0.94),
              borderRadius: BorderRadius.circular(8),
              border: Border.all(
                color: CupertinoColors.white.withValues(alpha: 0.6),
                width: 1,
              ),
            ),
            child: Center(
              child: Icon(
                item?.docType == CatalogDocumentType.physical
                    ? CupertinoIcons.book_fill
                    : CupertinoIcons.doc_text_fill,
                size: width * 0.42,
                color: const Color(0xFF0066CC),
              ),
            ),
          );

    return Transform.rotate(
      angle: angle,
      child: DecoratedBox(
        decoration: BoxDecoration(
          borderRadius: BorderRadius.circular(8),
          boxShadow: const [
            BoxShadow(
              color: Color(0x40000000),
              blurRadius: 10,
              offset: Offset(0, 6),
            ),
          ],
        ),
        child: child,
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    final left = items.length >= 2 ? items[1] : null;
    final center = items.isNotEmpty ? items[0] : null;
    final right = items.length >= 3 ? items[2] : null;

    return SizedBox(
      width: 118,
      height: 98,
      child: Stack(
        alignment: Alignment.center,
        children: [
          Positioned(
            left: 4,
            bottom: 8,
            child: _buildBook(item: left, width: 48, height: 68, angle: -0.18),
          ),
          Positioned(
            right: 4,
            bottom: 8,
            child: _buildBook(item: right, width: 48, height: 68, angle: 0.18),
          ),
          Positioned(
            bottom: 4,
            child: _buildBook(item: center, width: 58, height: 84, angle: 0),
          ),
        ],
      ),
    );
  }
}

/// Rangée de 3 pilules égales (filtres rapides configurés par l'Admin).
class CatalogQuickPillsRow extends StatelessWidget {
  const CatalogQuickPillsRow({
    super.key,
    required this.pills,
    required this.isSelected,
    required this.onSelect,
  });

  final List<HomeQuickPill> pills;
  final bool Function(HomeQuickPill pill) isSelected;
  final ValueChanged<HomeQuickPill> onSelect;

  @override
  Widget build(BuildContext context) {
    if (pills.isEmpty) return const SizedBox.shrink();

    final accentBg = CupertinoDynamicColor.resolve(NrisaTheme.accentButtonBg, context);
    final surface = CupertinoDynamicColor.resolve(NrisaTheme.surfaceElevated, context);
    final primaryText = CupertinoDynamicColor.resolve(NrisaTheme.textPrimary, context);
    final separator = CupertinoDynamicColor.resolve(NrisaTheme.separator, context);

    return Row(
      children: [
        for (var i = 0; i < pills.length; i++) ...[
          if (i > 0) const SizedBox(width: 10),
          Expanded(
            child: Builder(
              builder: (context) {
                final pill = pills[i];
                final selected = isSelected(pill);
                return Semantics(
                  button: true,
                  selected: selected,
                  label: pill.label,
                  child: CupertinoButton(
                    padding: EdgeInsets.zero,
                    minimumSize: const Size(
                      NrisaTheme.minTouchTarget,
                      NrisaTheme.minTouchTarget,
                    ),
                    onPressed: () => onSelect(pill),
                    child: Container(
                      height: 36,
                      width: double.infinity,
                      padding: const EdgeInsets.symmetric(horizontal: 10),
                      decoration: BoxDecoration(
                        color: selected ? accentBg : surface,
                        borderRadius: BorderRadius.circular(999),
                        border: selected
                            ? null
                            : Border.all(color: separator.withValues(alpha: 0.35), width: 0.6),
                      ),
                      alignment: Alignment.center,
                      child: Text(
                        pill.label,
                        maxLines: 1,
                        overflow: TextOverflow.ellipsis,
                        style: TextStyle(
                          fontSize: 13,
                          fontWeight: FontWeight.w600,
                          color: selected ? CupertinoColors.white : primaryText,
                        ),
                      ),
                    ),
                  ),
                );
              },
            ),
          ),
        ],
      ],
    );
  }
}

/// Carte produit verticale pour la grille catalogue à 2 colonnes :
/// - Zone supérieure : couverture centrée avec ombre portée réaliste + favori + badge format
/// - Zone inférieure : titre, auteur/vendeur, prix et note (thème NRISA clair & sombre).
class CatalogDocumentGridCard extends StatelessWidget {
  const CatalogDocumentGridCard({
    super.key,
    required this.document,
    required this.onTap,
    this.onToggleFavorite,
    this.apiBaseUrl,
    this.deferCoverImages = false,
    this.showAuthor = true,
    this.showRating = true,
    this.showDocType = true,
  });

  final CatalogDocumentSummary document;
  final VoidCallback onTap;
  final VoidCallback? onToggleFavorite;
  final String? apiBaseUrl;
  final bool deferCoverImages;
  final bool showAuthor;
  final bool showRating;
  final bool showDocType;

  @override
  Widget build(BuildContext context) {
    final surface = CupertinoDynamicColor.resolve(NrisaTheme.surfaceElevated, context);
    final coverStage = CupertinoDynamicColor.resolve(CupertinoColors.tertiarySystemFill, context);
    final primaryText = CupertinoDynamicColor.resolve(NrisaTheme.textPrimary, context);
    final secondaryText = CupertinoDynamicColor.resolve(NrisaTheme.textSecondary, context);
    final accent = CupertinoDynamicColor.resolve(NrisaTheme.accent, context);
    final danger = CupertinoDynamicColor.resolve(NrisaTheme.danger, context);
    final separator = CupertinoDynamicColor.resolve(NrisaTheme.separator, context);
    final priceLabel = formatCatalogPrice(document.priceAmount, document.currency);

    return ClipRRect(
      borderRadius: BorderRadius.circular(16),
      child: Container(
        decoration: BoxDecoration(
          color: surface,
          borderRadius: BorderRadius.circular(16),
          border: Border.all(color: separator.withValues(alpha: 0.28), width: 0.6),
        ),
        child: Stack(
          children: [
            Semantics(
              button: true,
              label:
                  '${document.title}, ${document.category.name}, ${document.docType.label}, $priceLabel',
              child: CupertinoButton(
                padding: EdgeInsets.zero,
                minimumSize: const Size(
                  NrisaTheme.minTouchTarget,
                  NrisaTheme.minTouchTarget,
                ),
                onPressed: onTap,
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.stretch,
                  children: [
                    // Zone supérieure : couverture mise en valeur avec ombre portée
                    Container(
                      height: 148,
                      color: coverStage,
                      padding: const EdgeInsets.fromLTRB(12, 18, 12, 14),
                      alignment: Alignment.center,
                      child: DecoratedBox(
                        decoration: BoxDecoration(
                          borderRadius: BorderRadius.circular(NrisaTheme.radiusSm),
                          boxShadow: const [
                            BoxShadow(
                              color: Color(0x2E000000),
                              blurRadius: 12,
                              offset: Offset(0, 6),
                            ),
                          ],
                        ),
                        child: CatalogCoverBox(
                          hasCover: document.hasCover,
                          coverUrl: document.coverUrl,
                          docType: document.docType,
                          apiBaseUrl: apiBaseUrl,
                          width: 82,
                          height: 112,
                          deferLoad: deferCoverImages,
                        ),
                      ),
                    ),
                    Container(
                      height: 0.5,
                      color: separator.withValues(alpha: 0.25),
                    ),
                    // Zone inférieure : titre, auteur, prix & note
                    Expanded(
                      child: Padding(
                        padding: const EdgeInsets.fromLTRB(10, 9, 10, 10),
                        child: Column(
                          crossAxisAlignment: CrossAxisAlignment.start,
                          children: [
                            Text(
                              document.title,
                              maxLines: 2,
                              overflow: TextOverflow.ellipsis,
                              style: TextStyle(
                                fontSize: 13.5,
                                height: 1.2,
                                fontWeight: FontWeight.w600,
                                color: primaryText,
                              ),
                            ),
                            if (showAuthor && document.sellerName.isNotEmpty) ...[
                              const SizedBox(height: 3),
                              Text(
                                document.sellerName,
                                maxLines: 1,
                                overflow: TextOverflow.ellipsis,
                                style: TextStyle(
                                  fontSize: 11.5,
                                  color: secondaryText,
                                ),
                              ),
                            ],
                            const Spacer(),
                            Row(
                              children: [
                                Expanded(
                                  child: Text(
                                    priceLabel,
                                    maxLines: 1,
                                    overflow: TextOverflow.ellipsis,
                                    style: TextStyle(
                                      fontSize: 13.5,
                                      fontWeight: FontWeight.w700,
                                      color: accent,
                                    ),
                                  ),
                                ),
                                if (showRating && document.ratingCount > 0) ...[
                                  const SizedBox(width: 4),
                                  ExcludeSemantics(
                                    child: Row(
                                      mainAxisSize: MainAxisSize.min,
                                      children: [
                                        Icon(
                                          CupertinoIcons.star_fill,
                                          size: 11.5,
                                          color: CupertinoDynamicColor.resolve(
                                            CupertinoColors.systemOrange,
                                            context,
                                          ),
                                        ),
                                        const SizedBox(width: 2),
                                        Text(
                                          document.ratingAverage.toStringAsFixed(1),
                                          style: TextStyle(
                                            fontSize: 11,
                                            fontWeight: FontWeight.w600,
                                            color: secondaryText,
                                          ),
                                        ),
                                        const SizedBox(width: 2),
                                        Text(
                                          '(${document.ratingCount})',
                                          style: TextStyle(
                                            fontSize: 10.5,
                                            color: secondaryText,
                                          ),
                                        ),
                                      ],
                                    ),
                                  ),
                                ],
                              ],
                            ),
                          ],
                        ),
                      ),
                    ),
                  ],
                ),
              ),
            ),
            if (showDocType)
              Positioned(
                top: 8,
                left: 8,
                child: IgnorePointer(
                  child: Container(
                    padding: const EdgeInsets.symmetric(horizontal: 7, vertical: 3),
                    decoration: BoxDecoration(
                      color: surface.withValues(alpha: 0.92),
                      borderRadius: BorderRadius.circular(999),
                    ),
                    child: Text(
                      document.docType.label,
                      style: TextStyle(
                        fontSize: 10,
                        fontWeight: FontWeight.w600,
                        color: primaryText,
                      ),
                    ),
                  ),
                ),
              ),
            if (onToggleFavorite != null)
              Positioned(
                top: 0,
                right: 0,
                child: CupertinoButton(
                  padding: EdgeInsets.zero,
                  minimumSize: const Size(NrisaTheme.minTouchTarget, NrisaTheme.minTouchTarget),
                  onPressed: onToggleFavorite,
                  child: Container(
                    width: 30,
                    height: 30,
                    decoration: BoxDecoration(
                      color: surface.withValues(alpha: 0.88),
                      shape: BoxShape.circle,
                    ),
                    alignment: Alignment.center,
                    child: Icon(
                      document.isFavorite ? CupertinoIcons.heart_fill : CupertinoIcons.heart,
                      size: 16,
                      color: document.isFavorite ? danger : secondaryText,
                      semanticLabel: document.isFavorite
                          ? 'Retirer ${document.title} des favoris'
                          : 'Ajouter ${document.title} aux favoris',
                    ),
                  ),
                ),
              ),
          ],
        ),
      ),
    );
  }
}
