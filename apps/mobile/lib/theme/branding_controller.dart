import 'dart:convert';

import 'package:flutter/cupertino.dart';

import '../core/config/app_config.dart';
import '../core/network/nrisa_http.dart';
import 'nrisa_theme.dart';

class HomeHeroFeaturedDoc {
  const HomeHeroFeaturedDoc({
    required this.id,
    required this.title,
    required this.hasCover,
    this.coverUrl,
    this.docType = 'digital',
  });

  factory HomeHeroFeaturedDoc.fromJson(Map<String, dynamic> json) {
    return HomeHeroFeaturedDoc(
      id: (json['id'] as String?) ?? '',
      title: (json['title'] as String?) ?? '',
      hasCover: json['hasCover'] == true,
      coverUrl: json['coverUrl'] as String?,
      docType: (json['docType'] as String?) == 'physical' ? 'physical' : 'digital',
    );
  }

  final String id;
  final String title;
  final bool hasCover;
  final String? coverUrl;
  final String docType;
}

class HomeHeroSlide {
  const HomeHeroSlide({
    required this.id,
    this.enabled = true,
    this.badgeLeft,
    this.badgeRight,
    this.title,
    this.subtitle,
    this.visualMode = 'documents',
    this.hasImage = false,
    this.imageUrl,
    this.imageVersion = 0,
    this.featuredDocumentIds = const <String>[],
    this.featuredDocuments = const <HomeHeroFeaturedDoc>[],
    this.actionType = 'none',
    this.actionValue,
  });

  factory HomeHeroSlide.fromJson(Map<String, dynamic> json) {
    final rawDocIds = json['featuredDocumentIds'];
    final docIds = rawDocIds is List
        ? rawDocIds.whereType<String>().where((s) => s.trim().isNotEmpty).toList()
        : const <String>[];

    final rawDocs = json['featuredDocuments'];
    final docs = rawDocs is List
        ? rawDocs
            .whereType<Map<String, dynamic>>()
            .map(HomeHeroFeaturedDoc.fromJson)
            .where((d) => d.id.isNotEmpty)
            .toList()
        : const <HomeHeroFeaturedDoc>[];

    return HomeHeroSlide(
      id: (json['id'] as String?) ?? 'slide',
      enabled: json['enabled'] != false,
      badgeLeft: (json['badgeLeft'] as String?)?.trim().isNotEmpty == true
          ? (json['badgeLeft'] as String).trim()
          : null,
      badgeRight: (json['badgeRight'] as String?)?.trim().isNotEmpty == true
          ? (json['badgeRight'] as String).trim()
          : null,
      title: (json['title'] as String?)?.trim().isNotEmpty == true
          ? (json['title'] as String).trim()
          : null,
      subtitle: (json['subtitle'] as String?)?.trim().isNotEmpty == true
          ? (json['subtitle'] as String).trim()
          : null,
      visualMode: (json['visualMode'] as String?) == 'image' ? 'image' : 'documents',
      hasImage: json['hasImage'] == true,
      imageUrl: json['imageUrl'] as String?,
      imageVersion: (json['imageVersion'] as num?)?.toInt() ?? 0,
      featuredDocumentIds: docIds,
      featuredDocuments: docs,
      actionType: (json['actionType'] as String?) ?? 'none',
      actionValue: (json['actionValue'] as String?)?.trim().isNotEmpty == true
          ? (json['actionValue'] as String).trim()
          : null,
    );
  }

  final String id;
  final bool enabled;
  final String? badgeLeft;
  final String? badgeRight;
  final String? title;
  final String? subtitle;
  final String visualMode;
  final bool hasImage;
  final String? imageUrl;
  final int imageVersion;
  final List<String> featuredDocumentIds;
  final List<HomeHeroFeaturedDoc> featuredDocuments;
  final String actionType;
  final String? actionValue;

  String? resolveFullImageUrl({String? apiBaseUrl}) {
    if (!hasImage || imageUrl == null || imageUrl!.trim().isEmpty) return null;
    final clean = imageUrl!.trim();
    if (clean.startsWith('http://') || clean.startsWith('https://')) {
      return clean;
    }
    final base = (apiBaseUrl ?? AppConfig.apiBaseUrl).replaceAll(RegExp(r'/+$'), '');
    final path = clean.startsWith('/') ? clean : '/$clean';
    return '$base$path';
  }
}

class HomeQuickPill {
  const HomeQuickPill({
    required this.id,
    required this.label,
    required this.filterType,
    this.filterValue,
  });

  factory HomeQuickPill.fromJson(Map<String, dynamic> json, int index) {
    return HomeQuickPill(
      id: (json['id'] as String?)?.trim().isNotEmpty == true
          ? (json['id'] as String).trim()
          : 'pill_${index + 1}',
      label: (json['label'] as String?)?.trim().isNotEmpty == true
          ? (json['label'] as String).trim()
          : 'Filtre ${index + 1}',
      filterType: (json['filterType'] as String?) ?? 'all',
      filterValue: (json['filterValue'] as String?)?.trim().isNotEmpty == true
          ? (json['filterValue'] as String).trim()
          : null,
    );
  }

  final String id;
  final String label;
  final String filterType; // 'all' | 'category' | 'doc_type' | 'sort' | 'favorites'
  final String? filterValue;
}

class HomeLayoutConfig {
  const HomeLayoutConfig({
    this.showGreeting = true,
    this.greetingTemplate = 'Bienvenue {nom}.',
    this.guestGreetingText = '',
    this.showHero = true,
    this.heroAutoPlay = true,
    this.heroSlides = defaultHeroSlides,
    this.showQuickPills = true,
    this.quickPills = defaultQuickPills,
    this.showCategoryBar = true,
    this.catalogLayout = 'grid',
    this.showCardAuthor = true,
    this.showCardRating = true,
    this.showCardDocType = true,
  });

  static const List<HomeHeroSlide> defaultHeroSlides = [
    HomeHeroSlide(
      id: 'slide_nouveautes',
      enabled: true,
      badgeLeft: 'Nouveaux',
      badgeRight: 'SÉLECTION',
      title: 'Découvrez le catalogue NRISA',
      subtitle: 'Documents physiques et numériques vérifiés',
      visualMode: 'documents',
      actionType: 'none',
    ),
    HomeHeroSlide(
      id: 'slide_abonnements',
      enabled: true,
      badgeLeft: 'Abonnement',
      badgeRight: 'LECTURE',
      title: 'Accédez aux ouvrages numériques',
      subtitle: 'Lisez en illimité depuis votre mobile',
      visualMode: 'documents',
      actionType: 'subscriptions',
    ),
  ];

  static const List<HomeQuickPill> defaultQuickPills = [
    HomeQuickPill(id: 'pill_1', label: 'Tous', filterType: 'all'),
    HomeQuickPill(
      id: 'pill_2',
      label: 'Physique',
      filterType: 'doc_type',
      filterValue: 'physical',
    ),
    HomeQuickPill(
      id: 'pill_3',
      label: 'Numérique',
      filterType: 'doc_type',
      filterValue: 'digital',
    ),
  ];

  static const HomeLayoutConfig defaults = HomeLayoutConfig();

  factory HomeLayoutConfig.fromJson(Map<String, dynamic>? json) {
    if (json == null) return HomeLayoutConfig.defaults;

    final rawSlides = json['heroSlides'];
    final slides = rawSlides is List
        ? rawSlides
            .whereType<Map<String, dynamic>>()
            .map(HomeHeroSlide.fromJson)
            .toList()
        : defaultHeroSlides;

    final rawPills = json['quickPills'];
    final pills = rawPills is List && rawPills.isNotEmpty
        ? [
            for (var i = 0; i < rawPills.length; i++)
              if (rawPills[i] is Map<String, dynamic>)
                HomeQuickPill.fromJson(rawPills[i] as Map<String, dynamic>, i),
          ]
        : defaultQuickPills;

    final rawLayout = (json['catalogLayout'] as String?)?.trim();
    final layout = rawLayout == 'list' ? 'list' : 'grid';

    final rawGreeting = (json['greetingTemplate'] as String?)?.trim();
    final rawGuestGreeting = (json['guestGreetingText'] as String?)?.trim();

    return HomeLayoutConfig(
      showGreeting: json['showGreeting'] != false,
      greetingTemplate:
          rawGreeting != null && rawGreeting.isNotEmpty ? rawGreeting : 'Bienvenue {nom}.',
      guestGreetingText: rawGuestGreeting ?? '',
      showHero: json['showHero'] != false,
      heroAutoPlay: json['heroAutoPlay'] != false,
      heroSlides: slides,
      showQuickPills: json['showQuickPills'] != false,
      quickPills: pills.isNotEmpty ? pills : defaultQuickPills,
      showCategoryBar: json['showCategoryBar'] != false,
      catalogLayout: layout,
      showCardAuthor: json['showCardAuthor'] != false,
      showCardRating: json['showCardRating'] != false,
      showCardDocType: json['showCardDocType'] != false,
    );
  }

  final bool showGreeting;
  final String greetingTemplate;
  final String guestGreetingText;
  final bool showHero;
  final bool heroAutoPlay;
  final List<HomeHeroSlide> heroSlides;
  final bool showQuickPills;
  final List<HomeQuickPill> quickPills;
  final bool showCategoryBar;
  final String catalogLayout; // 'grid' | 'list'
  final bool showCardAuthor;
  final bool showCardRating;
  final bool showCardDocType;

  List<HomeHeroSlide> get enabledSlides =>
      heroSlides.where((slide) => slide.enabled).toList(growable: false);
}

class BrandingConfig {
  const BrandingConfig({
    this.appTitle = 'NRISA',
    this.showAppTitle = true,
    this.showLogo = true,
    this.logoSize = 32.0,
    this.hasLogo = false,
    this.logoUrl,
    this.logoVersion = 0,
    this.showHeader = true,
    this.headerIconSize = 24.0,
    this.headerBgColor,
    this.headerTextColor,
    this.footerBgColor,
    this.footerActiveIconColor,
    this.footerInactiveIconColor,
    this.footerIconSize = 30.0,
    this.homeLayout = HomeLayoutConfig.defaults,
  });

  static const BrandingConfig defaults = BrandingConfig();

  static double _parseBoundedSize(
    Object? raw, {
    required double min,
    required double max,
    required double fallback,
  }) {
    if (raw is num && raw.isFinite) {
      return raw.toDouble().clamp(min, max);
    }
    return fallback;
  }

  factory BrandingConfig.fromMetaJson(Map<String, dynamic> metaJson) {
    final raw = metaJson['branding'];
    if (raw is! Map<String, dynamic>) {
      return BrandingConfig.defaults;
    }
    return BrandingConfig.fromJson(raw);
  }

  factory BrandingConfig.fromJson(Map<String, dynamic> json) {
    final rawHome = json['homeLayout'];
    return BrandingConfig(
      appTitle: (json['appTitle'] as String?)?.trim().isNotEmpty == true
          ? (json['appTitle'] as String).trim()
          : 'NRISA',
      showAppTitle: json['showAppTitle'] != false,
      showLogo: json['showLogo'] != false,
      logoSize: _parseBoundedSize(json['logoSize'], min: 24.0, max: 56.0, fallback: 32.0),
      hasLogo: json['hasLogo'] == true,
      logoUrl: json['logoUrl'] as String?,
      logoVersion: (json['logoVersion'] as num?)?.toInt() ?? 0,
      showHeader: json['showHeader'] != false,
      headerIconSize: _parseBoundedSize(
        json['headerIconSize'],
        min: 20.0,
        max: 36.0,
        fallback: 24.0,
      ),
      headerBgColor: json['headerBgColor'] as String?,
      headerTextColor: json['headerTextColor'] as String?,
      footerBgColor: json['footerBgColor'] as String?,
      footerActiveIconColor: json['footerActiveIconColor'] as String?,
      footerInactiveIconColor: json['footerInactiveIconColor'] as String?,
      footerIconSize: _parseBoundedSize(
        json['footerIconSize'],
        min: 22.0,
        max: 38.0,
        fallback: 30.0,
      ),
      homeLayout: HomeLayoutConfig.fromJson(
        rawHome is Map<String, dynamic> ? rawHome : null,
      ),
    );
  }

  final String appTitle;
  final bool showAppTitle;
  final bool showLogo;
  final double logoSize;
  final bool hasLogo;
  final String? logoUrl;
  final int logoVersion;
  final bool showHeader;
  final double headerIconSize;
  final String? headerBgColor;
  final String? headerTextColor;
  final String? footerBgColor;
  final String? footerActiveIconColor;
  final String? footerInactiveIconColor;
  final double footerIconSize;
  final HomeLayoutConfig homeLayout;

  Color? get headerBgColorValue => parseHexColor(headerBgColor);
  Color? get headerTextColorValue => parseHexColor(headerTextColor);
  Color? get footerBgColorValue => parseHexColor(footerBgColor);
  Color? get footerActiveIconColorValue => parseHexColor(footerActiveIconColor);
  Color? get footerInactiveIconColorValue => parseHexColor(footerInactiveIconColor);

  String? resolveFullLogoUrl({String? apiBaseUrl}) {
    if (!hasLogo || logoUrl == null || logoUrl!.trim().isEmpty) return null;
    final clean = logoUrl!.trim();
    if (clean.startsWith('http://') || clean.startsWith('https://')) {
      return clean;
    }
    final base = (apiBaseUrl ?? AppConfig.apiBaseUrl).replaceAll(RegExp(r'/+$'), '');
    return '$base$clean';
  }

  static Color? parseHexColor(String? raw) {
    if (raw == null) return null;
    final clean = raw.trim().replaceFirst('#', '');
    if (!RegExp(r'^[0-9A-Fa-f]{6}$').hasMatch(clean)) return null;
    final value = int.tryParse(clean, radix: 16);
    if (value == null) return null;
    return Color(0xFF000000 | value);
  }
}

class BrandingController extends ChangeNotifier {
  BrandingController({
    BrandingConfig initialConfig = BrandingConfig.defaults,
    String? apiBaseUrl,
    NrisaHttpTransport? transport,
  })  : _config = initialConfig,
        _apiBaseUrl = apiBaseUrl ?? AppConfig.apiBaseUrl,
        _transport = transport ?? NrisaHttpTransport();

  BrandingConfig _config;
  final String _apiBaseUrl;
  final NrisaHttpTransport _transport;

  BrandingConfig get config => _config;
  String get apiBaseUrl => _apiBaseUrl;

  void updateConfig(BrandingConfig next) {
    _config = next;
    notifyListeners();
  }

  Future<void> loadFromServer() async {
    try {
      final uri = Uri.parse('${_apiBaseUrl.replaceAll(RegExp(r'/+$'), '')}/v1/meta');
      final response = await _transport.send(
        method: 'GET',
        uri: uri,
        timeout: const Duration(seconds: 8),
      );
      if (response.statusCode >= 200 &&
          response.statusCode < 300 &&
          response.body.trim().isNotEmpty) {
        final decoded = jsonDecode(response.body);
        if (decoded is Map<String, dynamic>) {
          _config = BrandingConfig.fromMetaJson(decoded);
          notifyListeners();
        }
      }
    } catch (_) {
      // Ne jamais bloquer le démarrage de l'application si l'API est hors ligne
    }
  }
}

class NrisaBrandingScope extends InheritedNotifier<BrandingController> {
  const NrisaBrandingScope({
    super.key,
    required BrandingController controller,
    required super.child,
  }) : super(notifier: controller);

  static BrandingConfig of(BuildContext context) {
    final scope = context.dependOnInheritedWidgetOfExactType<NrisaBrandingScope>();
    return scope?.notifier?.config ?? BrandingConfig.defaults;
  }

  static BrandingController? controllerOf(BuildContext context) {
    final scope = context.dependOnInheritedWidgetOfExactType<NrisaBrandingScope>();
    return scope?.notifier;
  }
}

class NrisaBrandLogo extends StatelessWidget {
  const NrisaBrandLogo({
    super.key,
    required this.branding,
    this.apiBaseUrl,
    this.size = 32,
  });

  final BrandingConfig branding;
  final String? apiBaseUrl;
  final double size;

  @override
  Widget build(BuildContext context) {
    final fullUrl = branding.resolveFullLogoUrl(apiBaseUrl: apiBaseUrl);
    if (!branding.showLogo || fullUrl == null) {
      return const SizedBox.shrink();
    }

    return Semantics(
      label: 'Logo ${branding.appTitle}',
      image: true,
      child: ClipRRect(
        borderRadius: BorderRadius.circular(6),
        child: Image.network(
          fullUrl,
          width: size,
          height: size,
          fit: BoxFit.contain,
          errorBuilder: (_, _, _) => Container(
            width: size,
            height: size,
            alignment: Alignment.center,
            decoration: BoxDecoration(
              color: branding.footerActiveIconColorValue ?? NrisaTheme.brandTeal,
              borderRadius: BorderRadius.circular(6),
            ),
            child: Text(
              branding.appTitle.length >= 2
                  ? branding.appTitle.substring(0, 2).toUpperCase()
                  : branding.appTitle.toUpperCase(),
              style: const TextStyle(
                fontSize: 11,
                fontWeight: FontWeight.w700,
                color: CupertinoColors.white,
              ),
            ),
          ),
        ),
      ),
    );
  }
}

/// Construit un entête Sliver respectant dynamiquement la configuration Admin
/// (afficher/masquer l'entête, logo en haut à gauche, couleur de fond et de texte).
Widget buildBrandedSliverHeader({
  required BuildContext context,
  required String title,
  Widget? trailing,
}) {
  final branding = NrisaBrandingScope.of(context);
  final controller = NrisaBrandingScope.controllerOf(context);
  final hasVisibleLogo = branding.showLogo && branding.hasLogo;

  final headerBgColor = branding.headerBgColorValue;
  final headerTextColor = branding.headerTextColorValue;
  final hasCustomHeaderBg = headerBgColor != null;
  final brandTitle = branding.appTitle.trim();
  final showBrandTitle = branding.showAppTitle && brandTitle.isNotEmpty;
  final navBarLogoSize = branding.logoSize.clamp(24.0, 42.0);
  final resolvedBrandTitleColor =
      headerTextColor ?? CupertinoDynamicColor.resolve(CupertinoColors.label, context);

  final styledTrailing = trailing != null && headerTextColor != null
      ? CupertinoTheme(
          data: CupertinoTheme.of(context).copyWith(primaryColor: headerTextColor),
          child: IconTheme.merge(
            data: IconThemeData(color: headerTextColor),
            child: DefaultTextStyle.merge(
              style: TextStyle(color: headerTextColor),
              child: trailing,
            ),
          ),
        )
      : trailing;

  if (!branding.showHeader) {
    if (!hasVisibleLogo && trailing == null) {
      return const SliverSafeArea(
        bottom: false,
        sliver: SliverToBoxAdapter(child: SizedBox(height: 8)),
      );
    }
    return SliverSafeArea(
      bottom: false,
      sliver: SliverToBoxAdapter(
        child: Padding(
          padding: const EdgeInsets.fromLTRB(16, 8, 16, 4),
          child: Row(
            children: [
              if (hasVisibleLogo)
                NrisaBrandLogo(
                  branding: branding,
                  apiBaseUrl: controller?.apiBaseUrl,
                  size: branding.logoSize,
                ),
              const Spacer(),
              ?trailing,
            ],
          ),
        ),
      ),
    );
  }

  final leadingWidget = (hasVisibleLogo || showBrandTitle)
      ? Row(
          mainAxisSize: MainAxisSize.min,
          children: [
            if (hasVisibleLogo) ...[
              NrisaBrandLogo(
                branding: branding,
                apiBaseUrl: controller?.apiBaseUrl,
                size: navBarLogoSize,
              ),
              if (showBrandTitle) const SizedBox(width: 8),
            ],
            if (showBrandTitle)
              Flexible(
                child: Text(
                  brandTitle,
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis,
                  style: TextStyle(
                    fontSize: 16,
                    fontWeight: FontWeight.w700,
                    color: resolvedBrandTitleColor,
                  ),
                ),
              ),
          ],
        )
      : null;

  return CupertinoSliverNavigationBar(
    backgroundColor: headerBgColor,
    automaticBackgroundVisibility: !hasCustomHeaderBg,
    enableBackgroundFilterBlur: !hasCustomHeaderBg,
    alwaysShowMiddle: false,
    middle: headerTextColor != null
        ? Text(title, style: TextStyle(color: headerTextColor))
        : null,
    leading: leadingWidget,
    largeTitle: Text(
      title,
      style: headerTextColor != null ? TextStyle(color: headerTextColor) : null,
    ),
    trailing: styledTrailing,
  );
}
