import 'package:flutter/cupertino.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:nrisa_mobile/features/auth/app_integrity_service.dart';
import 'package:nrisa_mobile/features/auth/auth_api_client.dart';
import 'package:nrisa_mobile/features/auth/auth_controller.dart';
import 'package:nrisa_mobile/features/auth/auth_models.dart';
import 'package:nrisa_mobile/features/auth/biometric_auth_service.dart';
import 'package:nrisa_mobile/features/auth/secure_token_storage.dart';
import 'package:nrisa_mobile/features/catalog/catalog_api_client.dart';
import 'package:nrisa_mobile/features/catalog/catalog_controller.dart';
import 'package:nrisa_mobile/features/catalog/catalog_models.dart';
import 'package:nrisa_mobile/features/catalog/catalog_screen.dart';
import 'package:nrisa_mobile/features/catalog/catalog_search_screen.dart';
import 'package:nrisa_mobile/features/catalog/document_detail_screen.dart';
import 'package:nrisa_mobile/features/catalog/document_social_api_client.dart';

class _StubBiometric implements BiometricAuthService {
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

class _StubAuthApi implements AuthApiClient {
  static const _session = AuthSession(
    accessToken: 'jwt-social-test',
    refreshToken: 'refresh-social-test',
    expiresIn: 900,
    user: AuthUser(
      id: 'usr_buyer',
      fullName: 'Issa Traore',
      phone: '+22670000103',
      email: 'issa@nrisa.bf',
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
        phone: '+22670000103',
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

class _FakeCatalogApi implements CatalogApiClient {
  final List<CatalogSearchFilter> recordedFilters = [];

  @override
  Future<List<CatalogCategory>> fetchCategories({String? country, String? accessToken}) async =>
      const [];

  @override
  Future<CatalogPageResult> searchDocuments({
    CatalogSearchFilter filter = const CatalogSearchFilter(),
    String? accessToken,
  }) async {
    recordedFilters.add(filter);
    return const CatalogPageResult(
      documents: [
        CatalogDocumentSummary(
          id: 'doc_ohada',
          title: 'Droit OHADA Pratique',
          shortSummary: 'Manuel pratique complet.',
          summaryTruncated: false,
          category: CatalogDocumentCategoryRef(id: 'c1', slug: 'droit', name: 'Droit'),
          docType: CatalogDocumentType.physical,
          priceAmount: 5000,
          currency: 'XOF',
          countryCode: 'BF',
          hasCover: false,
          inStock: true,
          sellerName: 'Librairie Ouaga',
          ratingAverage: 4.5,
          ratingCount: 2,
          favoritesCount: 3,
          isFavorite: false,
          createdAt: '2026-12-01T10:00:00Z',
        ),
      ],
      total: 1,
      visibleTotal: 1,
      limit: 20,
      offset: 0,
      actor: 'user',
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
    return const CatalogDocumentDetail(
      id: 'doc_ohada',
      accessLevel: 'authenticated_full',
      title: 'Droit OHADA Pratique',
      shortSummary: 'Manuel pratique complet.',
      fullDescription: 'Description complète OHADA.',
      category: CatalogDocumentCategoryRef(id: 'c1', slug: 'droit', name: 'Droit'),
      docType: CatalogDocumentType.physical,
      priceAmount: 5000,
      currency: 'XOF',
      countryCode: 'BF',
      hasCover: false,
      inStock: true,
      stockQuantity: 5,
      rightsCertified: true,
      sellerId: 'usr_seller',
      sellerName: 'Librairie Ouaga',
      requiresAuthForFullText: false,
      requiresAuthForPurchase: false,
      ratingAverage: 4.5,
      ratingCount: 2,
      favoritesCount: 3,
      isFavorite: false,
      createdAt: '2026-12-01T10:00:00Z',
      updatedAt: '2026-12-01T10:00:00Z',
    );
  }
}

class _FakeSocialApi implements DocumentSocialApiClient {
  int addFavCalls = 0;
  int upsertReviewCalls = 0;
  final List<DocumentReviewItem> reviews = [
    const DocumentReviewItem(
      id: 'rev_1',
      documentId: 'doc_ohada',
      userId: 'usr_other',
      authorName: 'Aminata Ouedraogo',
      rating: 4,
      comment: 'Très bon ouvrage de référence.',
      isOwnReview: false,
      createdAt: '2026-12-10 10:00:00',
      updatedAt: '2026-12-10 10:00:00',
    ),
  ];

  @override
  Future<FavoriteToggleResult> addFavorite({
    required String documentId,
    required String accessToken,
  }) async {
    addFavCalls += 1;
    return FavoriteToggleResult(documentId: documentId, isFavorite: true, favoritesCount: 4);
  }

  @override
  Future<FavoriteToggleResult> removeFavorite({
    required String documentId,
    required String accessToken,
  }) async {
    return FavoriteToggleResult(documentId: documentId, isFavorite: false, favoritesCount: 3);
  }

  @override
  Future<DocumentReviewsPage> fetchReviews({
    required String documentId,
    String? accessToken,
    int limit = 20,
    int offset = 0,
  }) async {
    final myRev = reviews.where((r) => r.isOwnReview).firstOrNull;
    final avg = reviews.isEmpty
        ? 0.0
        : reviews.map((r) => r.rating).reduce((a, b) => a + b) / reviews.length;
    return DocumentReviewsPage(
      summary: DocumentReviewsSummary(average: avg, count: reviews.length),
      myReview: myRev,
      reviews: List.of(reviews),
      total: reviews.length,
      limit: limit,
      offset: offset,
      hasMore: false,
    );
  }

  @override
  Future<UpsertReviewResult> upsertMyReview({
    required String documentId,
    required String accessToken,
    required int rating,
    required String comment,
  }) async {
    upsertReviewCalls += 1;
    final item = DocumentReviewItem(
      id: 'rev_me',
      documentId: documentId,
      userId: 'usr_buyer',
      authorName: 'Issa Traore',
      rating: rating,
      comment: comment,
      isOwnReview: true,
      createdAt: '2026-12-14 16:00:00',
      updatedAt: '2026-12-14 16:00:00',
    );
    reviews.removeWhere((r) => r.isOwnReview);
    reviews.insert(0, item);
    final avg = reviews.map((r) => r.rating).reduce((a, b) => a + b) / reviews.length;
    return UpsertReviewResult(
      review: item,
      summary: DocumentReviewsSummary(average: avg, count: reviews.length),
    );
  }

  @override
  Future<DocumentReviewsSummary> deleteMyReview({
    required String documentId,
    required String accessToken,
  }) async {
    reviews.removeWhere((r) => r.isOwnReview);
    return DocumentReviewsSummary(average: 4.0, count: reviews.length);
  }
}

void main() {
  testWidgets('Étape 3 : cartes accueil (cœur + étoiles) et tri rapide Recherche (Mieux notés)',
      (tester) async {
    final auth = AuthController(
      apiClient: _StubAuthApi(),
      tokenStorage: InMemorySecureTokenStorage(),
      biometricService: _StubBiometric(),
    );
    addTearDown(auth.dispose);
    await auth.login(identifier: 'issa@nrisa.bf', password: 'Password#2026');

    final catalogApi = _FakeCatalogApi();
    final socialApi = _FakeSocialApi();
    final controller = CatalogController(
      apiClient: catalogApi,
      authController: auth,
      socialApiClient: socialApi,
    );
    addTearDown(controller.dispose);

    await tester.pumpWidget(
      CupertinoApp(
        home: CatalogScreen(controller: controller, authController: auth),
      ),
    );
    await tester.pumpAndSettle();

    expect(find.text('Documents publiés'), findsOneWidget);
    expect(find.text('4.5'), findsOneWidget);
    expect(find.text('(2)'), findsOneWidget);

    await tester.tap(find.bySemanticsLabel('Ajouter Droit OHADA Pratique aux favoris'));
    await tester.pumpAndSettle();
    expect(socialApi.addFavCalls, 1);

    // Onglet Recherche : tri rapide Mieux notés
    final searchController = CatalogController(
      apiClient: catalogApi,
      authController: auth,
      socialApiClient: socialApi,
    );
    addTearDown(searchController.dispose);

    await tester.pumpWidget(
      CupertinoApp(
        home: CatalogSearchScreen(controller: searchController, authController: auth),
      ),
    );
    await tester.pumpAndSettle();

    expect(find.text('Par défaut'), findsOneWidget);
    expect(find.text('Prix croissant'), findsOneWidget);
    expect(find.text('Prix décroissant'), findsOneWidget);
    expect(find.text('Mieux notés'), findsOneWidget);

    await tester.tap(find.text('Mieux notés'));
    await tester.pumpAndSettle();
    expect(catalogApi.recordedFilters.last.sort, CatalogSortOption.ratingDesc);
  });

  testWidgets('Étape 3 : fiche document affiche quantité, avis clients et permet de publier un avis',
      (tester) async {
    final auth = AuthController(
      apiClient: _StubAuthApi(),
      tokenStorage: InMemorySecureTokenStorage(),
      biometricService: _StubBiometric(),
    );
    addTearDown(auth.dispose);
    await auth.login(identifier: 'issa@nrisa.bf', password: 'Password#2026');

    final catalogApi = _FakeCatalogApi();
    final socialApi = _FakeSocialApi();
    final controller = CatalogController(
      apiClient: catalogApi,
      authController: auth,
      socialApiClient: socialApi,
    );
    addTearDown(controller.dispose);

    await tester.pumpWidget(
      CupertinoApp(
        home: DocumentDetailScreen(
          documentId: 'doc_ohada',
          catalogController: controller,
          authController: auth,
          socialApiClient: socialApi,
        ),
      ),
    );
    await tester.pumpAndSettle();

    // Sélecteur de quantité : 1 -> 2 (5 000 XOF -> 10 000 XOF)
    await tester.scrollUntilVisible(find.text('Quantité souhaitée'), 200);
    expect(find.text('Quantité souhaitée'), findsOneWidget);
    await tester.tap(find.bySemanticsLabel('Augmenter la quantité'));
    await tester.pumpAndSettle();
    expect(find.text('2'), findsOneWidget);
    expect(find.text('10 000 XOF'), findsOneWidget);

    // Section Avis clients
    await tester.scrollUntilVisible(find.text('Avis clients'), 200);
    expect(find.text('Aminata Ouedraogo'), findsOneWidget);
    expect(find.text('Très bon ouvrage de référence.'), findsOneWidget);

    // Publier un avis
    await tester.tap(find.text('Donner mon avis'));
    await tester.pumpAndSettle();
    await tester.enterText(
      find.byType(CupertinoTextField),
      'Super clair et bien structuré !',
    );
    await tester.tap(find.text('Publier mon avis'));
    await tester.pumpAndSettle();

    expect(socialApi.upsertReviewCalls, 1);
    expect(find.text('Super clair et bien structuré !'), findsOneWidget);
  });
}
