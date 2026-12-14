import 'package:flutter/cupertino.dart';

class NrisaTheme {
  const NrisaTheme._();

  static const double minTouchTarget = 44.0;
  static const double radiusSm = 10.0;
  static const double radiusMd = 12.0;

  /// Couleur d'accent unique conforme aux Apple HIG et aux seuils de contraste WCAG 2.1 AA (>= 4.5:1).
  static const CupertinoDynamicColor accent = CupertinoDynamicColor.withBrightness(
    color: Color(0xFF0066CC),
    darkColor: Color(0xFF409CFF),
  );

  /// Fond des boutons primaires à texte blanc (contraste 5.57:1 en clair et en sombre).
  static const CupertinoDynamicColor accentButtonBg = CupertinoDynamicColor.withBrightness(
    color: Color(0xFF0066CC),
    darkColor: Color(0xFF0066CC),
  );

  static const CupertinoDynamicColor backgroundGrouped = CupertinoColors.systemGroupedBackground;
  static const CupertinoDynamicColor surfaceElevated =
      CupertinoColors.secondarySystemGroupedBackground;
  static const CupertinoDynamicColor textPrimary = CupertinoColors.label;

  /// Texte secondaire conforme WCAG 2.1 AA en mode clair (#59595E -> 7.0:1) et sombre (#AEAEB2 -> 8.1:1).
  static const CupertinoDynamicColor textSecondary = CupertinoDynamicColor.withBrightness(
    color: Color(0xFF59595E),
    darkColor: Color(0xFFAEAEB2),
  );

  static const CupertinoDynamicColor separator = CupertinoColors.separator;

  static const CupertinoDynamicColor danger = CupertinoDynamicColor.withBrightness(
    color: Color(0xFFD70015),
    darkColor: Color(0xFFFF6961),
  );

  static const CupertinoDynamicColor dangerButtonBg = CupertinoDynamicColor.withBrightness(
    color: Color(0xFFD70015),
    darkColor: Color(0xFFD70015),
  );

  static const CupertinoDynamicColor success = CupertinoDynamicColor.withBrightness(
    color: Color(0xFF1D7A36),
    darkColor: Color(0xFF30D158),
  );

  static const CupertinoDynamicColor warning = CupertinoDynamicColor.withBrightness(
    color: Color(0xFFB25000),
    darkColor: Color(0xFFFF9F0A),
  );

  /// Respecte le réglage système « Réduire les animations » (iOS / Android / Web).
  static Duration animationDuration(BuildContext context, Duration normal) {
    return MediaQuery.disableAnimationsOf(context) ? Duration.zero : normal;
  }

  static CupertinoThemeData build({Brightness? brightness}) {
    return CupertinoThemeData(
      brightness: brightness,
      primaryColor: accent,
      scaffoldBackgroundColor: backgroundGrouped,
      barBackgroundColor: CupertinoColors.systemBackground,
    );
  }
}
