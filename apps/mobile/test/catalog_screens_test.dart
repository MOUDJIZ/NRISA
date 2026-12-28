import 'package:flutter/cupertino.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:nrisa_mobile/features/auth/app_integrity_service.dart';
import 'package:nrisa_mobile/features/auth/auth_api_client.dart';
import 'package:nrisa_mobile/features/auth/auth_controller.dart';
import 'package:nrisa_mobile/features/auth/auth_models.dart';
import 'package:nrisa_mobile/features/auth/biometric_auth_service.dart';
import 'package:nrisa_mobile/features/auth/secure_token_storage.dart';
import 'package:nrisa_mobile/features/catalog/catalog_api_client.dart';
import 'package:nrisa_mobile/features/catalog/catalog_models.dart';
import 'package:nrisa_mobile/features/catalog/catalog_widgets.dart';
import 'package:nrisa_mobile/main.dart';

class _StubBiometricService implements BiometricAuthService {
  @override
  Future<BiometricAuthResult> authenticate({
    required String reason,
    bool biometricOnly = false,
  }) async =>
      const BiometricAuthResult(authenticated: true);

  @override
  Future<BiometricKind> getPrimaryBiometricKind() async => BiometricKind.none;

  @override
  Future<bool> isSupported() async => false;
}

class _StubAuthApiClient implements AuthApiClient {
  static const _session = AuthSession(
    accessToken: 'jwt-client-32',
    refreshToken: 'refresh-client-32',
    expiresIn: 900,
    user: AuthUser(
      id: 'usr_client_32',
      fullName: 'Aminata Ouedraogo',
      phone: '+22670000001',
      email: 'client@nrisa.bf',
      roles: ['client'],
      countryCode: 'BF',
      preferredLocale: 'fr',
    ),
  );

  @override
  Future<AuthSession> login({
    required String identifier,
    required String password,
    String? deviceLabel,
    String? deviceId,
  }) async =>
      _session;

  @override
  Future<RegisterChallenge> register({
    required String fullName,
    required String phone,
    String? email,
    required String password,
    required bool acceptTerms,
    String? turnstileToken,
    String? deviceId,
  }) async =>
      const RegisterChallenge(
        phone: '+22670000001',
        otpExpiresInSeconds: 300,
        resendCooldownSeconds: 0,
        termsVersion: '2026.1',
      );

  @override
  Future<AuthSession> verifyPhone({
    required String phone,
    required String code,
    String? deviceLabel,
    String? deviceId,
  }) async =>
      _session;

  @override
  Future<RegisterChallenge> resendOtp({
    required String phone,
    String purpose = 'register',
    String? deviceId,
  }) async =>
      RegisterChallenge(
        phone: phone,
        otpExpiresInSeconds: 300,
        resendCooldownSeconds: 60,
        termsVersion: '2026.1',
      );

  @override
  Future<void> reportDeviceIntegrity(DeviceIntegrityReport report) async {}

  @override
  Future<AuthSession> refresh({
    required String refreshToken,
    String? deviceLabel,
    String? deviceId,
  }) async =>
      _session;

  @override
  Future<void> logout({String? refreshToken}) async {}

  @override
  Future<ForgotPasswordChallenge> forgotPassword({
    required String identifier,
    String? turnstileToken,
    String? deviceId,
  }) async =>
      const ForgotPasswordChallenge(
        message: 'Code envoyé.',
        otpExpiresInSeconds: 300,
        resendCooldownSeconds: 0,
      );

  @override
  Future<void> resetPassword({
    required String identifier,
    required String code,
    required String newPassword,
    String? deviceId,
  }) async {}

  @override
  Future<void> changePassword({
    required String accessToken,
    required String currentPassword,
    required String newPassword,
    String? deviceId,
  }) async {}

  @override
  Future<List<ConnectedDevice>> listDevices({required String accessToken}) async => const [];

  @override
  Future<void> revokeDevice({required String accessToken, required String family}) async {}

  @override
  Future<int> logoutOtherDevices({required String accessToken}) async => 0;

  @override
  Future<List<SecurityAlert>> listSecurityAlerts({required String accessToken}) async => const [];
}

class FakeCatalogApiClient implements CatalogApiClient {
  FakeCatalogApiClient({this.failNext = false});

  bool failNext;
  final List<CatalogSearchFilter> recordedFilters = [];
  final List<String?> recordedAccessTokens = [];

  static const _categories = <CatalogCategory>[
    CatalogCategory(
      id: 'cat_droit',
      slug: 'droit-fiscalite',
      name: 'Droit & Fiscalité',
      description: 'Codes OHADA et fiscalité',
      iconName: 'scale',
      displayOrder: 1,
      documentCount: 1,
    ),
    CatalogCategory(
      id: 'cat_tech',
      slug: 'informatique-tech',
      name: 'Informatique & Tech',
      description: 'Développement et cloud',
      iconName: 'laptop',
      displayOrder: 2,
      documentCount: 1,
    ),
  ];

  static const _documents = <CatalogDocumentSummary>[
    CatalogDocumentSummary(
      id: 'doc_ohada',
      title: 'Droit OHADA Pratique',
      shortSummary: 'Résumé court du manuel pratique OHADA pour les entreprises.',
      summaryTruncated: true,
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
      sellerName: 'Librairie Ouaga',
      createdAt: '2026-12-01T10:00:00Z',
    ),
    CatalogDocumentSummary(
      id: 'doc_flutter',
      title: 'Architecture Flutter & Cloudflare',
      shortSummary: 'Guide numérique complet pour concevoir des apps rapides.',
      summaryTruncated: false,
      category: CatalogDocumentCategoryRef(
        id: 'cat_tech',
        slug: 'informatique-tech',
        name: 'Informatique & Tech',
      ),
      docType: CatalogDocumentType.digital,
      priceAmount: 3500,
      currency: 'XOF',
      countryCode: 'BF',
      hasCover: false,
      inStock: true,
      pageCount: 148,
      sellerName: 'Éditions Tech BF',
      createdAt: '2026-12-02T10:00:00Z',
    ),
  ];

  @override
  Future<List<CatalogCategory>> fetchCategories({
    String? country,
    String? accessToken,
  }) async {
    recordedAccessTokens.add(accessToken);
    if (failNext) {
      throw const AuthApiException(
        code: 'NETWORK_UNAVAILABLE',
        message: 'Impossible de joindre le serveur.',
      );
    }
    return _categories;
  }

  @override
  Future<CatalogPageResult> searchDocuments({
    CatalogSearchFilter filter = const CatalogSearchFilter(),
    String? accessToken,
  }) async {
    recordedFilters.add(filter);
    recordedAccessTokens.add(accessToken);
    if (failNext) {
      throw const AuthApiException(
        code: 'NETWORK_UNAVAILABLE',
        message: 'Impossible de joindre le serveur.',
      );
    }

    var filtered = List<CatalogDocumentSummary>.from(_documents);
    if (filter.category != null && filter.category!.isNotEmpty) {
      filtered = filtered
          .where((d) => d.category.slug == filter.category || d.category.id == filter.category)
          .toList();
    }
    if (filter.type != null) {
      filtered = filtered.where((d) => d.docType == filter.type).toList();
    }
    if (filter.query != null && filter.query!.trim().isNotEmpty) {
      final q = filter.query!.trim().toLowerCase();
      filtered = filtered
          .where(
            (d) =>
                d.title.toLowerCase().contains(q) || d.shortSummary.toLowerCase().contains(q),
          )
          .toList();
    }

    final isVisitor = accessToken == null || accessToken.isEmpty;
    return CatalogPageResult(
      documents: filtered,
      total: isVisitor ? 10 : filtered.length,
      visibleTotal: filtered.length,
      limit: filter.limit,
      offset: filter.offset,
      actor: isVisitor ? 'visitor' : 'user',
      visitorLimited: isVisitor && filtered.length == _documents.length,
      summaryMaxChars: 180,
      maxPublicDocuments: 24,
    );
  }

  @override
  Future<CatalogDocumentDetail> fetchDocumentDetail({
    required String documentId,
    String? accessToken,
  }) async {
    recordedAccessTokens.add(accessToken);
    final summary = _documents.firstWhere((d) => d.id == documentId);
    final isVisitor = accessToken == null || accessToken.isEmpty;

    return CatalogDocumentDetail(
      id: summary.id,
      accessLevel: isVisitor ? 'visitor_preview' : 'authenticated_full',
      title: summary.title,
      shortSummary: summary.shortSummary,
      fullDescription: isVisitor
          ? null
          : 'Description complète et détaillée du document ${summary.title} avec table des matières.',
      category: summary.category,
      docType: summary.docType,
      priceAmount: summary.priceAmount,
      currency: summary.currency,
      countryCode: summary.countryCode,
      hasCover: summary.hasCover,
      coverUrl: summary.coverUrl,
      inStock: summary.inStock,
      stockQuantity: isVisitor ? null : (summary.docType == CatalogDocumentType.physical ? 12 : null),
      pageCount: isVisitor ? null : summary.pageCount,
      rightsCertified: true,
      sellerId: 'seller_1',
      sellerName: summary.sellerName,
      requiresAuthForFullText: isVisitor,
      requiresAuthForPurchase: isVisitor,
      createdAt: summary.createdAt,
      updatedAt: summary.createdAt,
    );
  }
}

void main() {
  test('Utilitaires prix et URL de couverture', () {
    expect(formatCatalogPrice(0, 'XOF'), 'Gratuit');
    expect(formatCatalogPrice(3500, 'XOF'), '3 500 XOF');
    expect(formatCatalogPrice(1250000, 'XOF'), '1 250 000 XOF');
    expect(
      resolveCatalogCoverUrl('/v1/catalog/documents/doc_1/cover', apiBaseUrl: 'http://127.0.0.1:8787/'),
      'http://127.0.0.1:8787/v1/catalog/documents/doc_1/cover',
    );
    expect(
      resolveCatalogCoverUrl('https://cdn.nrisa.bf/cover.jpg'),
      'https://cdn.nrisa.bf/cover.jpg',
    );
    expect(resolveCatalogCoverUrl('   '), isNull);
  });

  testWidgets('Étape 3.2 : visiteur parcourt le catalogue, filtre par catégorie et voit un aperçu limité', (
    tester,
  ) async {
    final catalogClient = FakeCatalogApiClient();
    final authController = AuthController(
      apiClient: _StubAuthApiClient(),
      tokenStorage: InMemorySecureTokenStorage(),
      biometricService: _StubBiometricService(),
    );
    addTearDown(authController.dispose);

    await tester.pumpWidget(
      NrisaApp(
        authController: authController,
        autoPromptBiometrics: false,
        catalogClient: catalogClient,
      ),
    );

    await tester.tap(find.text('Continuer en visiteur'));
    await tester.pumpAndSettle();

    // Catalogue affiché avec bannière d'aperçu visiteur limité et catégories
    expect(find.textContaining('Mode visiteur (BF / XOF)'), findsOneWidget);
    expect(find.textContaining('Aperçu visiteur limité à 2 sur 10 documents'), findsOneWidget);
    await tester.scrollUntilVisible(
      find.text('Droit OHADA Pratique'),
      200,
      scrollable: find.byType(Scrollable).first,
    );
    await tester.pumpAndSettle();
    expect(find.text('Droit OHADA Pratique'), findsOneWidget);
    expect(find.text('Architecture Flutter & Cloudflare'), findsOneWidget);
    expect(find.text('5 000 XOF'), findsOneWidget);
    expect(find.text('3 500 XOF'), findsOneWidget);

    // Filtre par catégorie
    await tester.ensureVisible(find.text('Droit & Fiscalité (1)'));
    await tester.tap(find.text('Droit & Fiscalité (1)'));
    await tester.pumpAndSettle();

    await tester.scrollUntilVisible(
      find.text('Droit OHADA Pratique'),
      200,
      scrollable: find.byType(Scrollable).first,
    );
    await tester.pumpAndSettle();
    expect(find.text('Droit OHADA Pratique'), findsOneWidget);
    expect(find.text('Architecture Flutter & Cloudflare'), findsNothing);
    expect(catalogClient.recordedFilters.last.category, 'droit-fiscalite');

    // Ouverture fiche document en mode aperçu visiteur limité
    await tester.ensureVisible(find.text('Droit OHADA Pratique'));
    await tester.tap(find.text('Droit OHADA Pratique'));
    await tester.pumpAndSettle();

    expect(find.text('Fiche document'), findsOneWidget);
    expect(find.text('Aperçu visiteur limité'), findsOneWidget);
    expect(find.text('Description complète'), findsNothing);
    expect(find.text('Se connecter pour voir la suite'), findsOneWidget);

    // Clic sur Se connecter renvoie vers l'écran de connexion
    await tester.ensureVisible(find.text('Se connecter pour voir la suite'));
    await tester.tap(find.text('Se connecter pour voir la suite'));
    await tester.pumpAndSettle();

    expect(find.text('Connexion'), findsOneWidget);
  });

  testWidgets('Étape 3.2 : client connecté consulte la fiche complète (physique et numérique)', (
    tester,
  ) async {
    final catalogClient = FakeCatalogApiClient();
    final authController = AuthController(
      apiClient: _StubAuthApiClient(),
      tokenStorage: InMemorySecureTokenStorage(),
      biometricService: _StubBiometricService(),
    );
    addTearDown(authController.dispose);

    await authController.login(identifier: '+22670000001', password: 'NrisaClient#2026');

    await tester.pumpWidget(
      NrisaApp(
        authController: authController,
        autoPromptBiometrics: false,
        catalogClient: catalogClient,
      ),
    );
    await tester.pumpAndSettle();

    expect(find.text('Bienvenue Aminata Ouedraogo.'), findsOneWidget);
    expect(find.textContaining('Aperçu visiteur limité'), findsNothing);
    expect(catalogClient.recordedAccessTokens, contains('jwt-client-32'));

    // 1. Document physique -> description complète, stock et action Commander
    await tester.scrollUntilVisible(
      find.text('Droit OHADA Pratique'),
      200,
      scrollable: find.byType(Scrollable).first,
    );
    await tester.pumpAndSettle();
    await tester.tap(find.text('Droit OHADA Pratique'));
    await tester.pumpAndSettle();

    expect(find.text('Description complète'), findsOneWidget);
    expect(find.textContaining('table des matières'), findsOneWidget);
    expect(find.text('En stock (12)'), findsOneWidget);
    expect(find.text('Certifiés par le vendeur'), findsOneWidget);

    await tester.scrollUntilVisible(
      find.text('Commander ce document'),
      200,
      scrollable: find.byType(Scrollable).last,
    );
    await tester.pumpAndSettle();
    expect(find.text('Commander ce document'), findsOneWidget);

    await tester.tap(find.text('Commander ce document'));
    await tester.pumpAndSettle();

    expect(find.text('Adresse de livraison'), findsOneWidget);
    await tester.pageBack();
    await tester.pumpAndSettle();

    // 2. Retour et document numérique -> pages et action Abonnement
    await tester.pageBack();
    await tester.pumpAndSettle();

    await tester.scrollUntilVisible(
      find.text('Architecture Flutter & Cloudflare'),
      200,
      scrollable: find.byType(Scrollable).first,
    );
    await tester.pumpAndSettle();
    await tester.tap(find.text('Architecture Flutter & Cloudflare'));
    await tester.pumpAndSettle();

    expect(find.text('148 pages'), findsOneWidget);
    await tester.scrollUntilVisible(
      find.text('Lire avec un abonnement'),
      200,
      scrollable: find.byType(Scrollable).last,
    );
    await tester.pumpAndSettle();
    expect(find.text('Lire avec un abonnement'), findsOneWidget);
  });

  testWidgets('Étape 3.2 : onglet Recherche et feuille modale Filtres & tri', (tester) async {
    final catalogClient = FakeCatalogApiClient();
    final authController = AuthController(
      apiClient: _StubAuthApiClient(),
      tokenStorage: InMemorySecureTokenStorage(),
      biometricService: _StubBiometricService(),
    );
    addTearDown(authController.dispose);

    authController.continueAsGuest();

    await tester.pumpWidget(
      NrisaApp(
        authController: authController,
        autoPromptBiometrics: false,
        catalogClient: catalogClient,
      ),
    );
    await tester.pumpAndSettle();

    await tester.tap(find.text('Recherche'));
    await tester.pumpAndSettle();

    await tester.enterText(find.byType(CupertinoSearchTextField), 'Flutter');
    await tester.testTextInput.receiveAction(TextInputAction.search);
    await tester.pumpAndSettle();

    expect(find.text('Architecture Flutter & Cloudflare'), findsOneWidget);
    expect(find.text('Droit OHADA Pratique'), findsNothing);
    expect(catalogClient.recordedFilters.last.query, 'Flutter');

    // Ouvrir la feuille modale Filtres et tri
    await tester.tap(find.byIcon(CupertinoIcons.slider_horizontal_3));
    await tester.pumpAndSettle();

    expect(find.text('Filtres et tri'), findsOneWidget);
    await tester.tap(find.text('Numérique').last);
    await tester.pumpAndSettle();
    await tester.tap(find.text('Prix croissant').last);
    await tester.pumpAndSettle();
    await tester.tap(find.text('Appliquer les filtres'));
    await tester.pumpAndSettle();

    expect(catalogClient.recordedFilters.last.type, CatalogDocumentType.digital);
    expect(catalogClient.recordedFilters.last.sort, CatalogSortOption.priceAsc);
  });

  testWidgets('Étape 3.2 : affiche l’état d’erreur et permet de réessayer', (tester) async {
    final catalogClient = FakeCatalogApiClient(failNext: true);
    final authController = AuthController(
      apiClient: _StubAuthApiClient(),
      tokenStorage: InMemorySecureTokenStorage(),
      biometricService: _StubBiometricService(),
    );
    addTearDown(authController.dispose);

    authController.continueAsGuest();

    await tester.pumpWidget(
      NrisaApp(
        authController: authController,
        autoPromptBiometrics: false,
        catalogClient: catalogClient,
      ),
    );
    await tester.pumpAndSettle();

    expect(find.text('Catalogue indisponible'), findsOneWidget);
    expect(find.text('Réessayer'), findsOneWidget);

    catalogClient.failNext = false;
    await tester.scrollUntilVisible(
      find.text('Réessayer'),
      200,
      scrollable: find.byType(Scrollable).first,
    );
    await tester.tap(find.text('Réessayer'));
    await tester.pumpAndSettle();

    await tester.scrollUntilVisible(
      find.text('Droit OHADA Pratique'),
      200,
      scrollable: find.byType(Scrollable).first,
    );
    expect(find.text('Droit OHADA Pratique'), findsOneWidget);
  });

  testWidgets('Vitrine 4 sections : Hero multi-slides, 3 pilules rapides et grille 2 colonnes', (
    tester,
  ) async {
    final catalogClient = FakeCatalogApiClient();
    final authController = AuthController(
      apiClient: _StubAuthApiClient(),
      tokenStorage: InMemorySecureTokenStorage(),
      biometricService: _StubBiometricService(),
    );
    addTearDown(authController.dispose);

    await authController.login(identifier: '+22670000001', password: 'NrisaClient#2026');

    await tester.pumpWidget(
      NrisaApp(
        authController: authController,
        autoPromptBiometrics: false,
        catalogClient: catalogClient,
      ),
    );
    await tester.pumpAndSettle();

    // 1. Salutation + 2. Hero Carrousel + 3. 3 pilules + 4. Grille 2 colonnes
    expect(find.text('Bienvenue Aminata Ouedraogo.'), findsOneWidget);
    expect(find.byType(CatalogHeroCarousel), findsOneWidget);
    expect(find.text('Nouveaux'), findsOneWidget);
    expect(find.byType(CatalogQuickPillsRow), findsOneWidget);
    expect(find.byType(CatalogDocumentGridCard), findsNWidgets(2));

    // Filtrer par la pilule "Numérique"
    await tester.tap(find.descendant(of: find.byType(CatalogQuickPillsRow), matching: find.text('Numérique')));
    await tester.pumpAndSettle();

    expect(find.text('Architecture Flutter & Cloudflare'), findsOneWidget);
    expect(find.text('Droit OHADA Pratique'), findsNothing);
    expect(catalogClient.recordedFilters.last.type, CatalogDocumentType.digital);

    // Réinitialiser via la pilule "Tous"
    await tester.tap(find.descendant(of: find.byType(CatalogQuickPillsRow), matching: find.text('Tous')));
    await tester.pumpAndSettle();

    expect(find.byType(CatalogDocumentGridCard), findsNWidgets(2));
  });
}
