import 'package:flutter/cupertino.dart';
import 'package:flutter/foundation.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:nrisa_mobile/components/nrisa_button.dart';
import 'package:nrisa_mobile/features/auth/auth_controller.dart';
import 'package:nrisa_mobile/features/auth/secure_token_storage.dart';
import 'package:nrisa_mobile/features/catalog/catalog_api_client.dart';
import 'package:nrisa_mobile/features/catalog/catalog_models.dart';
import 'package:nrisa_mobile/features/settings/appearance_controller.dart';
import 'package:nrisa_mobile/main.dart';

import 'widget_test.dart' show FakeAuthApiClient;

class _StaticCatalogClient implements CatalogApiClient {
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
          id: 'doc_matrix_1',
          title: 'Code des Affaires OHADA',
          shortSummary: 'Résumé concis du manuel juridique pour vérification multi-écrans.',
          summaryTruncated: true,
          category: CatalogDocumentCategoryRef(
            id: 'cat_droit',
            slug: 'droit-fiscalite',
            name: 'Droit & Fiscalité',
          ),
          docType: CatalogDocumentType.physical,
          priceAmount: 7500,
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

class _DeviceSpec {
  const _DeviceSpec({
    required this.name,
    required this.size,
    required this.platform,
    required this.padding,
    this.brightness = Brightness.light,
    this.textScale = 1.0,
  });

  final String name;
  final Size size;
  final TargetPlatform platform;
  final FakeViewPadding padding;
  final Brightness brightness;
  final double textScale;
}

void main() {
  const devices = <_DeviceSpec>[
    _DeviceSpec(
      name: 'iPhone compact (encoche)',
      size: Size(375, 812),
      platform: TargetPlatform.iOS,
      padding: FakeViewPadding(top: 47, bottom: 34),
    ),
    _DeviceSpec(
      name: 'iPhone Pro Max récent (Dynamic Island, mode sombre)',
      size: Size(430, 932),
      platform: TargetPlatform.iOS,
      padding: FakeViewPadding(top: 59, bottom: 34),
      brightness: Brightness.dark,
    ),
    _DeviceSpec(
      name: 'iPad portrait (Dynamic Type 1.3x)',
      size: Size(820, 1180),
      platform: TargetPlatform.iOS,
      padding: FakeViewPadding(top: 24, bottom: 20),
      textScale: 1.3,
    ),
    _DeviceSpec(
      name: 'iPad paysage',
      size: Size(1180, 820),
      platform: TargetPlatform.iOS,
      padding: FakeViewPadding(top: 24, bottom: 20),
    ),
    _DeviceSpec(
      name: 'Android entrée de gamme (360x740)',
      size: Size(360, 740),
      platform: TargetPlatform.android,
      padding: FakeViewPadding(top: 28, bottom: 16),
    ),
    _DeviceSpec(
      name: 'Android grand écran (412x915, mode sombre)',
      size: Size(412, 915),
      platform: TargetPlatform.android,
      padding: FakeViewPadding(top: 32, bottom: 24),
      brightness: Brightness.dark,
    ),
  ];

  group('Matrice multi-appareils — Étape 11.1 (iPhone, iPad, Android)', () {
    for (final device in devices) {
      testWidgets('rendu sans débordement et cibles >= 44pt sur ${device.name}', (
        tester,
      ) async {
        debugDefaultTargetPlatformOverride = device.platform;
        tester.view.devicePixelRatio = 1.0;
        tester.view.physicalSize = device.size;
        tester.view.viewPadding = device.padding;
        tester.view.padding = device.padding;
        tester.platformDispatcher.platformBrightnessTestValue = device.brightness;
        tester.platformDispatcher.textScaleFactorTestValue = device.textScale;

        final authController = AuthController(
          apiClient: FakeAuthApiClient(),
          tokenStorage: InMemorySecureTokenStorage(),
        );
        final appearanceController = AppearanceController();

        try {
          await tester.pumpWidget(
            NrisaApp(
              authController: authController,
              catalogClient: _StaticCatalogClient(),
              appearanceController: appearanceController,
            ),
          );
          await tester.pumpAndSettle();

          // Écran de connexion sans exception ni débordement
          expect(tester.takeException(), isNull);
          expect(find.text('Connexion'), findsAtLeastNWidgets(1));
          expect(find.text('Se connecter'), findsOneWidget);

          final loginButtonSize = tester.getSize(find.byType(NrisaButton).first);
          expect(loginButtonSize.height, greaterThanOrEqualTo(44.0));

          // Passer en mode visiteur et vérifier le catalogue + barre d'onglets
          await tester.tap(find.text('Continuer en visiteur'));
          await tester.pumpAndSettle();

          expect(tester.takeException(), isNull);
          expect(find.text('Code des Affaires OHADA'), findsOneWidget);
          expect(find.byType(CupertinoTabBar), findsOneWidget);
        } finally {
          debugDefaultTargetPlatformOverride = null;
          tester.view.resetPhysicalSize();
          tester.view.resetDevicePixelRatio();
          tester.view.resetViewPadding();
          tester.view.resetPadding();
          tester.platformDispatcher.clearPlatformBrightnessTestValue();
          tester.platformDispatcher.clearTextScaleFactorTestValue();
          authController.dispose();
          appearanceController.dispose();
        }
      });
    }
  });
}
