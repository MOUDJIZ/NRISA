import 'package:flutter/cupertino.dart';
import 'package:flutter_test/flutter_test.dart';

import 'package:nrisa_mobile/theme/branding_controller.dart';

void main() {
  test('BrandingConfig.fromMetaJson parse logo, entête et couleurs pied de page', () {
    final config = BrandingConfig.fromMetaJson({
      'branding': {
        'appTitle': 'NRISA BF',
        'showLogo': true,
        'hasLogo': true,
        'logoUrl': '/v1/branding/logo?v=3',
        'logoVersion': 3,
        'showHeader': false,
        'headerBgColor': '#004488',
        'headerTextColor': '#FFFFFF',
        'footerBgColor': '#111827',
        'footerActiveIconColor': '#22C55E',
        'footerInactiveIconColor': '#9CA3AF',
      },
    });

    expect(config.appTitle, 'NRISA BF');
    expect(config.showLogo, isTrue);
    expect(config.hasLogo, isTrue);
    expect(config.showHeader, isFalse);
    expect(config.headerBgColorValue, const Color(0xFF004488));
    expect(config.headerTextColorValue, const Color(0xFFFFFFFF));
    expect(config.footerBgColorValue, const Color(0xFF111827));
    expect(config.footerActiveIconColorValue, const Color(0xFF22C55E));
    expect(config.footerInactiveIconColorValue, const Color(0xFF9CA3AF));
    expect(
      config.resolveFullLogoUrl(apiBaseUrl: 'http://127.0.0.1:8787'),
      'http://127.0.0.1:8787/v1/branding/logo?v=3',
    );
  });

  testWidgets(
    'buildBrandedSliverHeader affiche les couleurs de l’entête puis le masque quand showHeader = false',
    (tester) async {
      final controller = BrandingController(
        initialConfig: const BrandingConfig(
          appTitle: 'NRISA Custom',
          showLogo: false,
          showHeader: true,
          headerBgColor: '#004488',
          headerTextColor: '#FFFFFF',
        ),
      );

      await tester.pumpWidget(
        NrisaBrandingScope(
          controller: controller,
          child: CupertinoApp(
            home: CupertinoPageScaffold(
              child: Builder(
                builder: (context) => CustomScrollView(
                  slivers: [
                    buildBrandedSliverHeader(
                      context: context,
                      title: 'Catalogue',
                    ),
                  ],
                ),
              ),
            ),
          ),
        ),
      );

      final navBar = tester.widget<CupertinoSliverNavigationBar>(
        find.byType(CupertinoSliverNavigationBar),
      );
      expect(navBar.backgroundColor, const Color(0xFF004488));
      expect(navBar.automaticBackgroundVisibility, isFalse);
      expect(navBar.enableBackgroundFilterBlur, isFalse);

      // Vérifie que le nom de l'application (appTitle) s'affiche dans l'entête
      expect(find.text('NRISA Custom'), findsOneWidget);

      // Vérifie que la couleur est effectivement peinte dès scrollOffset = 0
      final coloredBoxes = tester.widgetList<DecoratedBox>(find.byType(DecoratedBox)).where(
        (box) =>
            box.decoration is BoxDecoration &&
            (box.decoration as BoxDecoration).color == const Color(0xFF004488),
      );
      expect(coloredBoxes, isNotEmpty);

      // Masquer l'entête dynamiquement depuis la config Admin
      controller.updateConfig(
        const BrandingConfig(
          appTitle: 'NRISA Custom',
          showLogo: false,
          showHeader: false,
        ),
      );
      await tester.pump();

      expect(find.byType(CupertinoSliverNavigationBar), findsNothing);
    },
  );

  test('BrandingConfig.fromMetaJson parse homeLayout (multi-slides, 3 pilules, grille 2 colonnes)', () {
    final config = BrandingConfig.fromMetaJson({
      'branding': {
        'appTitle': 'NRISA',
        'homeLayout': {
          'showGreeting': true,
          'greetingTemplate': 'Bonjour {nom}',
          'guestGreetingText': 'Bienvenue visiteur',
          'showHero': true,
          'heroAutoPlay': false,
          'heroSlides': [
            {
              'id': 'slide_1',
              'enabled': true,
              'badgeLeft': 'Nouveaux',
              'badgeRight': 'RÉDUCTION 30%',
              'title': 'Sélection du mois',
              'subtitle': 'Offre limitée',
              'visualMode': 'image',
              'hasImage': true,
              'imageUrl': '/v1/branding/hero-image/slide_1?v=2',
              'imageVersion': 2,
              'featuredDocumentIds': [],
              'featuredDocuments': [],
              'actionType': 'subscriptions',
              'actionValue': null,
            },
            {
              'id': 'slide_2',
              'enabled': true,
              'badgeLeft': 'Top',
              'badgeRight': 'OHADA',
              'visualMode': 'documents',
              'hasImage': false,
              'imageUrl': null,
              'imageVersion': 0,
              'featuredDocumentIds': ['doc_1'],
              'featuredDocuments': [
                {
                  'id': 'doc_1',
                  'title': 'Code OHADA',
                  'hasCover': true,
                  'coverUrl': '/v1/catalog/documents/doc_1/cover',
                  'docType': 'physical',
                },
              ],
              'actionType': 'document',
              'actionValue': 'doc_1',
            },
          ],
          'showQuickPills': true,
          'quickPills': [
            {'id': 'p1', 'label': 'Tous', 'filterType': 'all', 'filterValue': null},
            {'id': 'p2', 'label': 'Droit', 'filterType': 'category', 'filterValue': 'droit'},
            {'id': 'p3', 'label': 'Numérique', 'filterType': 'doc_type', 'filterValue': 'digital'},
          ],
          'showCategoryBar': true,
          'catalogLayout': 'grid',
          'showCardAuthor': true,
          'showCardRating': false,
          'showCardDocType': true,
        },
      },
    });

    final home = config.homeLayout;
    expect(home.greetingTemplate, 'Bonjour {nom}');
    expect(home.guestGreetingText, 'Bienvenue visiteur');
    expect(home.heroAutoPlay, isFalse);
    expect(home.enabledSlides, hasLength(2));
    expect(home.enabledSlides[0].badgeRight, 'RÉDUCTION 30%');
    expect(
      home.enabledSlides[0].resolveFullImageUrl(apiBaseUrl: 'http://127.0.0.1:8787'),
      'http://127.0.0.1:8787/v1/branding/hero-image/slide_1?v=2',
    );
    expect(home.enabledSlides[1].featuredDocuments, hasLength(1));
    expect(home.enabledSlides[1].featuredDocuments.first.id, 'doc_1');
    expect(home.quickPills.map((p) => p.label).toList(), ['Tous', 'Droit', 'Numérique']);
    expect(home.catalogLayout, 'grid');
    expect(home.showCardRating, isFalse);
  });
}
