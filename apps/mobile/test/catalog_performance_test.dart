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
import 'package:nrisa_mobile/features/catalog/catalog_widgets.dart';
import 'package:nrisa_mobile/features/catalog/low_bandwidth_controller.dart';
import 'package:nrisa_mobile/main.dart';

class _NoopBiometric implements BiometricAuthService {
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

class _NoopAuthClient implements AuthApiClient {
  static const _session = AuthSession(
    accessToken: 'jwt-34',
    refreshToken: 'refresh-34',
    expiresIn: 900,
    user: AuthUser(
      id: 'usr_34',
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

class _PaginatedCatalogClient implements CatalogApiClient {
  _PaginatedCatalogClient({int totalDocs = 15})
      : _allDocs = List.generate(
          totalDocs,
          (i) => CatalogDocumentSummary(
            id: 'doc_${i + 1}',
            title: 'Document NRISA #${i + 1}',
            shortSummary: 'Résumé du document numéro ${i + 1}.',
            summaryTruncated: false,
            category: const CatalogDocumentCategoryRef(
              id: 'cat_droit',
              slug: 'droit-fiscalite',
              name: 'Droit & Fiscalité',
            ),
            docType: i.isEven ? CatalogDocumentType.physical : CatalogDocumentType.digital,
            priceAmount: 2000 + i * 500,
            currency: 'XOF',
            countryCode: 'BF',
            hasCover: true,
            coverUrl: '/v1/catalog/documents/doc_${i + 1}/cover',
            inStock: true,
            pageCount: i.isOdd ? 80 + i : null,
            sellerName: 'Éditions Faso',
            createdAt: '2026-12-01T10:00:00Z',
          ),
        );

  final List<CatalogDocumentSummary> _allDocs;
  final List<CatalogSearchFilter> recordedFilters = [];
  AuthApiException? nextError;
  AuthApiException? nextDetailError;

  @override
  Future<List<CatalogCategory>> fetchCategories({
    String? country,
    String? accessToken,
  }) async {
    if (nextError != null) {
      throw nextError!;
    }
    return [
      CatalogCategory(
        id: 'cat_droit',
        slug: 'droit-fiscalite',
        name: 'Droit & Fiscalité',
        description: 'Droit',
        iconName: 'scale',
        displayOrder: 1,
        documentCount: _allDocs.length,
      ),
    ];
  }

  @override
  Future<CatalogPageResult> searchDocuments({
    CatalogSearchFilter filter = const CatalogSearchFilter(),
    String? accessToken,
  }) async {
    recordedFilters.add(filter);
    if (nextError != null) {
      throw nextError!;
    }
    final start = filter.offset.clamp(0, _allDocs.length);
    final end = (start + filter.limit).clamp(0, _allDocs.length);
    final slice = _allDocs.sublist(start, end);
    final hasMore = end < _allDocs.length;

    return CatalogPageResult(
      documents: slice,
      total: _allDocs.length,
      visibleTotal: _allDocs.length,
      limit: filter.limit,
      offset: start,
      actor: accessToken == null ? 'visitor' : 'user',
      visitorLimited: false,
      summaryMaxChars: 180,
      maxPublicDocuments: 24,
      hasMore: hasMore,
      nextOffset: hasMore ? end : null,
      compact: filter.compact,
    );
  }

  @override
  Future<CatalogDocumentDetail> fetchDocumentDetail({
    required String documentId,
    String? accessToken,
  }) async {
    if (nextDetailError != null) {
      throw nextDetailError!;
    }
    final doc = _allDocs.firstWhere((d) => d.id == documentId);
    return CatalogDocumentDetail(
      id: doc.id,
      accessLevel: 'authenticated_full',
      title: doc.title,
      shortSummary: doc.shortSummary,
      fullDescription: 'Texte complet de ${doc.title}.',
      category: doc.category,
      docType: doc.docType,
      priceAmount: doc.priceAmount,
      currency: doc.currency,
      countryCode: doc.countryCode,
      hasCover: doc.hasCover,
      coverUrl: doc.coverUrl,
      inStock: doc.inStock,
      stockQuantity: 10,
      pageCount: doc.pageCount,
      rightsCertified: true,
      sellerId: 'seller_1',
      sellerName: doc.sellerName,
      requiresAuthForFullText: false,
      requiresAuthForPurchase: false,
      createdAt: doc.createdAt,
      updatedAt: doc.createdAt,
    );
  }
}

void main() {
  test('Étape 3.4 : resolveCatalogCoverUrl ajoute les paramètres optimisés w et q', () {
    expect(
      resolveCatalogCoverUrl(
        '/v1/catalog/documents/doc_1/cover',
        apiBaseUrl: 'http://127.0.0.1:8787',
        width: 240,
        quality: 75,
      ),
      'http://127.0.0.1:8787/v1/catalog/documents/doc_1/cover?w=240&q=75',
    );
  });

  test('Étape 3.4 : pagination incrémentale, reprise sur erreur et cache de secours hors-ligne', () async {
    final client = _PaginatedCatalogClient(totalDocs: 15);
    final auth = AuthController(
      apiClient: _NoopAuthClient(),
      tokenStorage: InMemorySecureTokenStorage(),
      biometricService: _NoopBiometric(),
    );
    final lowBandwidth = LowBandwidthController(initialEnabled: true);
    final controller = CatalogController(
      apiClient: client,
      authController: auth,
      lowBandwidthController: lowBandwidth,
    );
    addTearDown(() {
      controller.dispose();
      lowBandwidth.dispose();
      auth.dispose();
    });

    auth.continueAsGuest();

    // 1. Chargement page 1 en mode connexion faible (limit=10, compact=true)
    await controller.loadInitial();
    expect(controller.documents.length, 10);
    expect(controller.hasMore, isTrue);
    expect(client.recordedFilters.last.limit, 10);
    expect(client.recordedFilters.last.compact, isTrue);

    // 2. Erreur réseau sur loadMore conserve les 10 premiers documents
    client.nextError = const AuthApiException(
      code: 'NETWORK_TIMEOUT',
      message: 'Délai dépassé.',
    );
    await controller.loadMore();
    expect(controller.documents.length, 10);
    expect(controller.loadMoreError, 'Délai dépassé.');

    // 3. Reprise loadMore -> ajoute les 5 documents suivants et termine la pagination
    client.nextError = null;
    await controller.loadMore();
    expect(controller.documents.length, 15);
    expect(controller.hasMore, isFalse);
    expect(controller.loadMoreError, isNull);

    // 4. Perte réseau sur refresh() -> repli automatique sur le cache en mémoire
    client.nextError = const AuthApiException(
      code: 'NETWORK_UNAVAILABLE',
      message: 'Hors ligne.',
    );
    await controller.refresh();
    expect(controller.showingCachedData, isTrue);
    expect(controller.documents.length, 15);
    expect(controller.errorMessage, isNull);

    // 5. Cache détail document utilisable hors-ligne après première ouverture
    client.nextError = null;
    final detail1 = await controller.loadDocumentDetail('doc_1');
    expect(detail1.title, 'Document NRISA #1');

    client.nextDetailError = const AuthApiException(
      code: 'NETWORK_UNAVAILABLE',
      message: 'Hors ligne.',
    );
    final cachedDetail = await controller.loadDocumentDetail('doc_1');
    expect(cachedDetail.title, 'Document NRISA #1');
  });

  testWidgets(
    'Étape 3.4 : mode connexion faible dans Profil, pagination par bouton et images différées',
    (tester) async {
      final client = _PaginatedCatalogClient(totalDocs: 14);
      final auth = AuthController(
        apiClient: _NoopAuthClient(),
        tokenStorage: InMemorySecureTokenStorage(),
        biometricService: _NoopBiometric(),
      );
      final lowBandwidth = LowBandwidthController(initialEnabled: true);
      addTearDown(() {
        lowBandwidth.dispose();
        auth.dispose();
      });

      auth.continueAsGuest();

      await tester.pumpWidget(
        NrisaApp(
          authController: auth,
          autoPromptBiometrics: false,
          catalogClient: client,
          lowBandwidthController: lowBandwidth,
        ),
      );
      await tester.pumpAndSettle();

      // Bandeau mode connexion faible actif et aucune Image.network téléchargée en liste
      expect(find.textContaining('Mode connexion faible actif'), findsOneWidget);
      expect(find.byType(Image), findsNothing);
      expect(client.recordedFilters.last.compact, isTrue);
      expect(client.recordedFilters.last.limit, 10);

      // Bouton Charger plus de documents (10/14) -> charge les 4 restants
      await tester.scrollUntilVisible(
        find.text('Charger plus de documents (10/14)'),
        300,
        scrollable: find.byType(Scrollable).first,
      );
      await tester.pumpAndSettle();
      await tester.tap(find.text('Charger plus de documents (10/14)'));
      await tester.pumpAndSettle();

      await tester.scrollUntilVisible(
        find.text('14 document(s) affiché(s)'),
        300,
        scrollable: find.byType(Scrollable).first,
      );
      await tester.pumpAndSettle();
      expect(find.text('14 document(s) affiché(s)'), findsOneWidget);

      // Sur la fiche document, l'image est différée avec bouton Afficher à la demande
      await tester.scrollUntilVisible(
        find.text('Document NRISA #14'),
        -300,
        scrollable: find.byType(Scrollable).first,
      );
      await tester.pumpAndSettle();
      await tester.tap(find.text('Document NRISA #14'));
      await tester.pumpAndSettle();

      expect(find.text('Afficher'), findsOneWidget);

      // Basculer le mode connexion faible depuis Profil
      await tester.tap(find.text('Profil'));
      await tester.pumpAndSettle();
      expect(find.text('Mode connexion faible'), findsOneWidget);

      await tester.ensureVisible(find.byType(CupertinoSwitch).last);
      await tester.tap(find.byType(CupertinoSwitch).last);
      await tester.pumpAndSettle();

      expect(lowBandwidth.enabled, isFalse);
    },
  );
}
