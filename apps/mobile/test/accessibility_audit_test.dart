import 'dart:math' as math;

import 'package:flutter/cupertino.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:nrisa_mobile/components/nrisa_button.dart';
import 'package:nrisa_mobile/features/auth/auth_controller.dart';
import 'package:nrisa_mobile/features/auth/secure_token_storage.dart';
import 'package:nrisa_mobile/features/catalog/catalog_api_client.dart';
import 'package:nrisa_mobile/features/catalog/catalog_models.dart';
import 'package:nrisa_mobile/features/settings/appearance_controller.dart';
import 'package:nrisa_mobile/main.dart';
import 'package:nrisa_mobile/theme/nrisa_theme.dart';

import 'widget_test.dart' show FakeAuthApiClient;

double _linearChannel(double component) {
  return component <= 0.03928
      ? component / 12.92
      : math.pow((component + 0.055) / 1.055, 2.4).toDouble();
}

double _relativeLuminance(Color color) {
  final r = _linearChannel(color.r);
  final g = _linearChannel(color.g);
  final b = _linearChannel(color.b);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

double _contrastRatio(Color fg, Color bg) {
  final l1 = _relativeLuminance(fg);
  final l2 = _relativeLuminance(bg);
  final lighter = math.max(l1, l2);
  final darker = math.min(l1, l2);
  return (lighter + 0.05) / (darker + 0.05);
}

class _A11yCatalogClient implements CatalogApiClient {
  @override
  Future<List<CatalogCategory>> fetchCategories({
    String? country,
    String? accessToken,
  }) async {
    return const [
      CatalogCategory(
        id: 'cat_droit',
        slug: 'droit-fiscalite',
        name: 'Droit & Fiscalité',
        description: 'Documents juridiques',
        iconName: 'scale',
        displayOrder: 1,
        documentCount: 1,
      ),
    ];
  }

  @override
  Future<CatalogPageResult> searchDocuments({
    CatalogSearchFilter filter = const CatalogSearchFilter(),
    String? accessToken,
  }) async {
    return const CatalogPageResult(
      documents: [
        CatalogDocumentSummary(
          id: 'doc_a11y_1',
          title: 'Manuel Droit des Affaires',
          shortSummary: 'Résumé accessible conforme WCAG 2.1 AA et VoiceOver.',
          summaryTruncated: false,
          category: CatalogDocumentCategoryRef(
            id: 'cat_droit',
            slug: 'droit-fiscalite',
            name: 'Droit & Fiscalité',
          ),
          docType: CatalogDocumentType.physical,
          priceAmount: 5000,
          currency: 'XOF',
          countryCode: 'BF',
          hasCover: false,
          inStock: true,
          sellerName: 'Éditions Faso',
          createdAt: '2026-12-01T10:00:00Z',
        ),
      ],
      total: 1,
      visibleTotal: 1,
      limit: 20,
      offset: 0,
      actor: 'visitor',
      visitorLimited: false,
      summaryMaxChars: 180,
      maxPublicDocuments: 24,
    );
  }

  @override
  Future<CatalogDocumentDetail> fetchDocumentDetail({
    required String documentId,
    String? accessToken,
  }) async {
    throw UnimplementedError();
  }
}

void main() {
  test('1. Contrastes WCAG 2.1 AA (>= 4.5:1) sur toute la palette NrisaTheme (clair et sombre)', () {
    const lightSurface = Color(0xFFFFFFFF);
    const lightGrouped = Color(0xFFF2F2F7);
    const darkSurface = Color(0xFF1C1C1E);
    const darkGrouped = Color(0xFF000000);

    // Mode clair
    expect(_contrastRatio(NrisaTheme.accent.color, lightSurface), greaterThanOrEqualTo(4.5));
    expect(_contrastRatio(NrisaTheme.accent.color, lightGrouped), greaterThanOrEqualTo(4.5));
    expect(
      _contrastRatio(CupertinoColors.white, NrisaTheme.accentButtonBg.color),
      greaterThanOrEqualTo(4.5),
    );
    expect(_contrastRatio(NrisaTheme.textSecondary.color, lightSurface), greaterThanOrEqualTo(4.5));
    expect(_contrastRatio(NrisaTheme.textSecondary.color, lightGrouped), greaterThanOrEqualTo(4.5));
    expect(_contrastRatio(NrisaTheme.danger.color, lightSurface), greaterThanOrEqualTo(4.5));
    expect(
      _contrastRatio(CupertinoColors.white, NrisaTheme.dangerButtonBg.color),
      greaterThanOrEqualTo(4.5),
    );
    expect(_contrastRatio(NrisaTheme.success.color, lightSurface), greaterThanOrEqualTo(4.5));
    expect(_contrastRatio(NrisaTheme.warning.color, lightSurface), greaterThanOrEqualTo(4.5));

    // Mode sombre
    expect(_contrastRatio(NrisaTheme.accent.darkColor, darkSurface), greaterThanOrEqualTo(4.5));
    expect(_contrastRatio(NrisaTheme.accent.darkColor, darkGrouped), greaterThanOrEqualTo(4.5));
    expect(
      _contrastRatio(CupertinoColors.white, NrisaTheme.accentButtonBg.darkColor),
      greaterThanOrEqualTo(4.5),
    );
    expect(
      _contrastRatio(NrisaTheme.textSecondary.darkColor, darkSurface),
      greaterThanOrEqualTo(4.5),
    );
    expect(_contrastRatio(NrisaTheme.danger.darkColor, darkSurface), greaterThanOrEqualTo(4.5));
    expect(
      _contrastRatio(CupertinoColors.white, NrisaTheme.dangerButtonBg.darkColor),
      greaterThanOrEqualTo(4.5),
    );
    expect(_contrastRatio(NrisaTheme.success.darkColor, darkSurface), greaterThanOrEqualTo(4.5));
    expect(_contrastRatio(NrisaTheme.warning.darkColor, darkSurface), greaterThanOrEqualTo(4.5));
  });

  testWidgets('2. Écran Connexion : VoiceOver, cibles >= 44pt, Dynamic Type 1.5x et réduire les animations',
      (tester) async {
    final semanticsHandle = tester.ensureSemantics();
    tester.view.physicalSize = const Size(390, 844);
    tester.view.devicePixelRatio = 1.0;

    final authController = AuthController(
      apiClient: FakeAuthApiClient(),
      tokenStorage: InMemorySecureTokenStorage(),
    );

    try {
      await tester.pumpWidget(
        MediaQuery(
          data: const MediaQueryData(
            size: Size(390, 844),
            textScaler: TextScaler.linear(1.5),
            disableAnimations: true,
          ),
          child: NrisaApp(
            authController: authController,
            catalogClient: _A11yCatalogClient(),
          ),
        ),
      );
      await tester.pumpAndSettle();

      expect(tester.takeException(), isNull);

      // Vérifier les guidelines officielles Flutter : cibles >= 44pt + labels VoiceOver
      await expectLater(tester, meetsGuideline(iOSTapTargetGuideline));
      await expectLater(tester, meetsGuideline(labeledTapTargetGuideline));

      // Vérifier le respect de « Réduire les animations »
      final loginContext = tester.element(find.text('Se connecter'));
      expect(
        NrisaTheme.animationDuration(loginContext, const Duration(milliseconds: 250)),
        Duration.zero,
      );
    } finally {
      semanticsHandle.dispose();
      authController.dispose();
      tester.view.resetPhysicalSize();
      tester.view.resetDevicePixelRatio();
    }
  });

  testWidgets('3. Catalogue et Profil : Dynamic Type 1.4x, mode sombre et sémantique VoiceOver',
      (tester) async {
    final semanticsHandle = tester.ensureSemantics();
    tester.view.physicalSize = const Size(390, 844);
    tester.view.devicePixelRatio = 1.0;

    final authController = AuthController(
      apiClient: FakeAuthApiClient(),
      tokenStorage: InMemorySecureTokenStorage(),
    );
    authController.continueAsGuest();

    final appearance = AppearanceController();
    tester.platformDispatcher.platformBrightnessTestValue = Brightness.dark;

    try {
      await tester.pumpWidget(
        MediaQuery(
          data: const MediaQueryData(
            size: Size(390, 844),
            textScaler: TextScaler.linear(1.4),
            platformBrightness: Brightness.dark,
          ),
          child: NrisaApp(
            authController: authController,
            catalogClient: _A11yCatalogClient(),
            appearanceController: appearance,
          ),
        ),
      );
      await tester.pumpAndSettle();

      expect(tester.takeException(), isNull);
      await expectLater(tester, meetsGuideline(labeledTapTargetGuideline));

      // Onglet Profil : vérifie la sémantique fusionnée du switch « Mode connexion faible »
      await tester.tap(find.text('Profil'));
      await tester.pumpAndSettle();
      expect(tester.takeException(), isNull);
      final switchNode = tester.getSemantics(
        find.ancestor(
          of: find.byType(CupertinoSwitch),
          matching: find.byType(MergeSemantics),
        ),
      );
      expect(switchNode.label, contains('Mode connexion faible'));
    } finally {
      semanticsHandle.dispose();
      authController.dispose();
      appearance.dispose();
      tester.platformDispatcher.clearPlatformBrightnessTestValue();
      tester.view.resetPhysicalSize();
      tester.view.resetDevicePixelRatio();
    }
  });

  testWidgets('4. NrisaButton expose une sémantique claire en état normal et en chargement',
      (tester) async {
    final semanticsHandle = tester.ensureSemantics();
    try {
      await tester.pumpWidget(
        CupertinoApp(
          theme: NrisaTheme.build(brightness: Brightness.light),
          home: const CupertinoPageScaffold(
            child: Center(
              child: NrisaButton(
                label: 'Payer la commande',
                isLoading: true,
                onPressed: null,
              ),
            ),
          ),
        ),
      );

      expect(find.bySemanticsLabel('Payer la commande, chargement en cours'), findsOneWidget);
      final renderBox = tester.renderObject<RenderBox>(find.byType(NrisaButton));
      expect(renderBox.size.height, greaterThanOrEqualTo(NrisaTheme.minTouchTarget));
    } finally {
      semanticsHandle.dispose();
    }
  });
}
