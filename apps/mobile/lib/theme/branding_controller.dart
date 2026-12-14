import 'dart:convert';

import 'package:flutter/cupertino.dart';

import '../core/config/app_config.dart';
import '../core/network/nrisa_http.dart';

class BrandingConfig {
  const BrandingConfig({
    this.appTitle = 'NRISA',
    this.showLogo = true,
    this.hasLogo = false,
    this.logoUrl,
    this.logoVersion = 0,
    this.showHeader = true,
    this.headerBgColor,
    this.headerTextColor,
    this.footerBgColor,
    this.footerActiveIconColor,
    this.footerInactiveIconColor,
  });

  static const BrandingConfig defaults = BrandingConfig();

  factory BrandingConfig.fromMetaJson(Map<String, dynamic> metaJson) {
    final raw = metaJson['branding'];
    if (raw is! Map<String, dynamic>) {
      return BrandingConfig.defaults;
    }
    return BrandingConfig.fromJson(raw);
  }

  factory BrandingConfig.fromJson(Map<String, dynamic> json) {
    return BrandingConfig(
      appTitle: (json['appTitle'] as String?)?.trim().isNotEmpty == true
          ? (json['appTitle'] as String).trim()
          : 'NRISA',
      showLogo: json['showLogo'] != false,
      hasLogo: json['hasLogo'] == true,
      logoUrl: json['logoUrl'] as String?,
      logoVersion: (json['logoVersion'] as num?)?.toInt() ?? 0,
      showHeader: json['showHeader'] != false,
      headerBgColor: json['headerBgColor'] as String?,
      headerTextColor: json['headerTextColor'] as String?,
      footerBgColor: json['footerBgColor'] as String?,
      footerActiveIconColor: json['footerActiveIconColor'] as String?,
      footerInactiveIconColor: json['footerInactiveIconColor'] as String?,
    );
  }

  final String appTitle;
  final bool showLogo;
  final bool hasLogo;
  final String? logoUrl;
  final int logoVersion;
  final bool showHeader;
  final String? headerBgColor;
  final String? headerTextColor;
  final String? footerBgColor;
  final String? footerActiveIconColor;
  final String? footerInactiveIconColor;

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
    this.size = 28,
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
              color: branding.footerActiveIconColorValue ?? CupertinoColors.activeBlue,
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
  final showBrandTitle = brandTitle.isNotEmpty;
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
                  size: 30,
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
