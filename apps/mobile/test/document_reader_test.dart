import 'dart:async';
import 'dart:convert';
import 'dart:typed_data';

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
import 'package:nrisa_mobile/features/reader/document_reader_screen.dart';
import 'package:nrisa_mobile/features/reader/pdf_page_renderer.dart';
import 'package:nrisa_mobile/features/reader/reader_api_client.dart';
import 'package:nrisa_mobile/features/reader/reader_models.dart';
import 'package:nrisa_mobile/features/reader/reader_watermark_overlay.dart';
import 'package:nrisa_mobile/features/reader/screen_security_service.dart';
import 'package:nrisa_mobile/features/subscriptions/subscription_api_client.dart';
import 'package:nrisa_mobile/features/subscriptions/subscription_models.dart';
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

class _ReaderAuthClient implements AuthApiClient {
  static const _session = AuthSession(
    accessToken: 'jwt-reader-64',
    refreshToken: 'refresh-reader-64',
    expiresIn: 900,
    user: AuthUser(
      id: 'usr_reader_64',
      fullName: 'Awa Diallo',
      phone: '+22670000064',
      email: 'awa.reader@nrisa.bf',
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
  }) =>
      throw UnimplementedError();

  @override
  Future<AuthSession> verifyPhone({
    required String phone,
    required String code,
    String? deviceLabel,
    String? deviceId,
  }) =>
      throw UnimplementedError();

  @override
  Future<RegisterChallenge> resendOtp({
    required String phone,
    String purpose = 'register',
    String? deviceId,
  }) =>
      throw UnimplementedError();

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
  }) =>
      throw UnimplementedError();

  @override
  Future<void> resetPassword({
    required String identifier,
    required String code,
    required String newPassword,
    String? deviceId,
  }) =>
      throw UnimplementedError();

  @override
  Future<void> changePassword({
    required String accessToken,
    required String currentPassword,
    required String newPassword,
    String? deviceId,
  }) =>
      throw UnimplementedError();

  @override
  Future<List<ConnectedDevice>> listDevices({required String accessToken}) async => const [];

  @override
  Future<void> revokeDevice({required String accessToken, required String family}) async {}

  @override
  Future<int> logoutOtherDevices({required String accessToken}) async => 0;

  @override
  Future<List<SecurityAlert>> listSecurityAlerts({required String accessToken}) async => const [];
}

class _DigitalCatalogClient implements CatalogApiClient {
  static const _doc = CatalogDocumentSummary(
    id: 'doc_ohada_pdf',
    title: 'Guide OHADA Numérique',
    shortSummary: 'Manuel pratique complet pour les juristes.',
    summaryTruncated: false,
    category: CatalogDocumentCategoryRef(
      id: 'cat_droit',
      slug: 'droit-fiscalite',
      name: 'Droit & Fiscalité',
    ),
    docType: CatalogDocumentType.digital,
    priceAmount: 2500,
    currency: 'XOF',
    countryCode: 'BF',
    hasCover: false,
    inStock: true,
    pageCount: 3,
    sellerName: 'Éditions Juridiques BF',
    createdAt: '2026-12-01T10:00:00Z',
  );

  @override
  Future<List<CatalogCategory>> fetchCategories({String? country, String? accessToken}) async =>
      const [];

  @override
  Future<CatalogPageResult> searchDocuments({
    CatalogSearchFilter filter = const CatalogSearchFilter(),
    String? accessToken,
  }) async =>
      const CatalogPageResult(
        documents: [_doc],
        total: 1,
        visibleTotal: 1,
        limit: 20,
        offset: 0,
        actor: 'user',
        visitorLimited: false,
        summaryMaxChars: 180,
        maxPublicDocuments: 24,
      );

  @override
  Future<CatalogDocumentDetail> fetchDocumentDetail({
    required String documentId,
    String? accessToken,
  }) async =>
      CatalogDocumentDetail(
        id: _doc.id,
        accessLevel: 'authenticated_full',
        title: _doc.title,
        shortSummary: _doc.shortSummary,
        fullDescription: 'Description détaillée du guide numérique OHADA.',
        category: _doc.category,
        docType: _doc.docType,
        priceAmount: _doc.priceAmount,
        currency: _doc.currency,
        countryCode: _doc.countryCode,
        hasCover: false,
        inStock: true,
        pageCount: 3,
        sellerId: 'usr_seller_01',
        sellerName: _doc.sellerName,
        rightsCertified: true,
        requiresAuthForFullText: false,
        requiresAuthForPurchase: false,
        createdAt: _doc.createdAt,
        updatedAt: _doc.createdAt,
      );
}

class _FakeScreenSecurityService implements ScreenSecurityService {
  int enableCalls = 0;
  int disableCalls = 0;
  bool captured = false;

  final StreamController<bool> captureController = StreamController<bool>.broadcast();
  final StreamController<void> screenshotController = StreamController<void>.broadcast();

  void dispose() {
    captureController.close();
    screenshotController.close();
  }

  @override
  Future<bool> enableProtection() async {
    enableCalls += 1;
    return true;
  }

  @override
  Future<void> disableProtection() async {
    disableCalls += 1;
  }

  @override
  Future<bool> isScreenCaptured() async => captured;

  @override
  Stream<bool> get onScreenCaptureChanged => captureController.stream;

  @override
  Stream<void> get onScreenshotDetected => screenshotController.stream;
}

class _FakePdfHandle implements PdfDocumentHandle {
  _FakePdfHandle({required this.pageCount});

  @override
  final int pageCount;

  bool closed = false;
  final List<int> renderedPageIndices = [];

  @override
  Future<RenderedPdfPage> renderPage(int pageIndex, {int targetWidth = 1080}) async {
    renderedPageIndices.add(pageIndex);
    return RenderedPdfPage(
      pageIndex: pageIndex,
      width: 600,
      height: 850,
      fallbackText: 'Contenu protégé de la page ${pageIndex + 1}',
    );
  }

  @override
  Future<void> close() async {
    closed = true;
  }
}

class _FakePdfPageRenderer implements PdfPageRenderer {
  _FakePdfHandle? lastHandle;

  @override
  Future<PdfDocumentHandle> open(Uint8List pdfBytes, {int? expectedPageCount}) async {
    final handle = _FakePdfHandle(pageCount: expectedPageCount ?? 3);
    lastHandle = handle;
    return handle;
  }
}

class _FakeReaderApiClient implements ReaderApiClient {
  _FakeReaderApiClient({
    this.errorOnOpen,
    this.errorsOnContent = const [],
    this.inGracePeriod = false,
  });

  AuthApiException? errorOnOpen;
  final List<AuthApiException> errorsOnContent;
  final bool inGracePeriod;
  int openCalls = 0;
  int refreshCalls = 0;
  int revokeCalls = 0;
  int contentCalls = 0;
  final List<String> fetchedPaths = <String>[];
  final List<List<int>> reportedPageBatches = <List<int>>[];

  @override
  Future<ReaderSession> openSession({
    required String accessToken,
    required String documentId,
  }) async {
    openCalls += 1;
    if (errorOnOpen != null) {
      throw errorOnOpen!;
    }
    const link = ReaderTemporaryLink(
      linkId: 'rlk_00112233445566778899aabb',
      path:
          '/v1/reader/links/rlk_00112233445566778899aabb/content?exp=1893456000&sig=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
      expiresAt: '2030-01-01T00:00:00Z',
      expiresInSeconds: 120,
      maxUses: 1,
      singleSubscriberBound: true,
    );
    return ReaderSession(
      sessionId: 'rd_test_64',
      document: ReaderDocumentMeta(
        id: documentId,
        title: 'Guide OHADA Numérique',
        categorySlug: 'droit-fiscalite',
        categoryName: 'Droit & Fiscalité',
        sellerName: 'Éditions Juridiques BF',
        pageCount: 3,
        mimeType: 'application/pdf',
        fileSizeBytes: 1200,
        sha256Checksum: 'sha256-test',
      ),
      subscription: ReaderSubscriptionInfo(
        id: 'sub_active_64',
        status: inGracePeriod ? 'grace_period' : 'active',
        inGracePeriod: inGracePeriod,
        daysRemaining: inGracePeriod ? 2 : 25,
        endsAt: '2027-01-03 10:00:00',
        graceEndsAt: '2027-01-06 10:00:00',
      ),
      watermark: const ReaderWatermark(
        readerName: 'Awa Diallo',
        readerPhone: '+22670000064',
        maskedPhone: '+226••••64',
        text: 'Awa Diallo · +22670000064 · #A1B2C3',
        sessionCode: 'A1B2C3',
        issuedAt: '2026-12-04T17:45:00Z',
      ),
      security: const ReaderSecurityPolicy(
        allowDownload: false,
        allowShare: false,
        allowCopy: false,
        blockScreenshots: true,
        watermarkRequired: true,
      ),
      temporaryLink: link,
      contentPath: link.path,
    );
  }

  @override
  Future<ReaderTemporaryLink> refreshTemporaryLink({
    required String accessToken,
    required String documentId,
    String? sessionId,
  }) async {
    refreshCalls += 1;
    return const ReaderTemporaryLink(
      linkId: 'rlk_ffeeddccbbaa998877665544',
      path:
          '/v1/reader/links/rlk_ffeeddccbbaa998877665544/content?exp=1893456120&sig=bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
      expiresAt: '2030-01-01T00:02:00Z',
      expiresInSeconds: 120,
      maxUses: 1,
      singleSubscriberBound: true,
    );
  }

  @override
  Future<void> revokeTemporaryLink({
    required String accessToken,
    required String linkId,
  }) async {
    revokeCalls += 1;
  }

  @override
  Future<void> recordReadingProgress({
    required String accessToken,
    required String documentId,
    required String sessionId,
    required List<int> pageNumbers,
    int durationSeconds = 0,
    int? lastPageNumber,
  }) async {
    reportedPageBatches.add(List<int>.from(pageNumbers));
  }

  @override
  Future<Uint8List> fetchDocumentContent({
    required String accessToken,
    required String contentPath,
  }) async {
    final attemptIndex = contentCalls;
    contentCalls += 1;
    fetchedPaths.add(contentPath);
    if (attemptIndex < errorsOnContent.length) {
      throw errorsOnContent[attemptIndex];
    }
    return Uint8List.fromList(utf8.encode('%PDF-1.4\n%%EOF'));
  }
}

class _StubSubscriptionClient implements SubscriptionApiClient {
  @override
  Future<SubscriptionsCatalog> fetchPlans({String? accessToken}) async =>
      const SubscriptionsCatalog(
        countryCode: 'BF',
        autoRenewDefault: true,
        gracePeriodDays: 3,
        plans: [
          SubscriptionPlan(
            id: 'plan_bf_monthly',
            code: 'MONTHLY_BF',
            name: 'Abonnement Mensuel',
            description: 'Lecture illimitée 30 jours.',
            billingPeriod: 'monthly',
            durationDays: 30,
            priceAmount: 2500,
            currency: 'XOF',
            countryCode: 'BF',
          ),
        ],
      );

  @override
  Future<SubscriptionsOverview> fetchMySubscriptions({required String accessToken}) async =>
      const SubscriptionsOverview(
        hasActiveAccess: false,
        activeSubscription: null,
        subscriptions: [],
      );

  @override
  Future<SubscribeResult> subscribe({
    required String accessToken,
    required String planId,
    required String paymentMethod,
    String? pin,
    String? phone,
    bool? autoRenew,
    String? idempotencyKey,
  }) =>
      throw UnimplementedError();

  @override
  Future<UserSubscription> updateAutoRenew({
    required String accessToken,
    required String subscriptionId,
    required bool autoRenew,
  }) =>
      throw UnimplementedError();

  @override
  Future<SubscribeResult> renewNowWithWallet({
    required String accessToken,
    required String subscriptionId,
    required String pin,
    String? idempotencyKey,
  }) =>
      throw UnimplementedError();

  @override
  Future<bool> checkPaymentActivated({
    required String accessToken,
    required String paymentTransactionId,
  }) async =>
      false;
}

void main() {
  testWidgets(
    'Étape 6.4 : ouvre le lecteur protégé depuis la fiche document, affiche page par page avec filigrane et sans téléchargement',
    (tester) async {
      final screenSecurity = _FakeScreenSecurityService();
      final pdfRenderer = _FakePdfPageRenderer();
      final readerClient = _FakeReaderApiClient();
      final authController = AuthController(
        apiClient: _ReaderAuthClient(),
        tokenStorage: InMemorySecureTokenStorage(),
        biometricService: _NoopBiometric(),
      );
      addTearDown(() {
        screenSecurity.dispose();
        authController.dispose();
      });
      await authController.login(identifier: 'awa.reader@nrisa.bf', password: 'NrisaRead#2026!');

      await tester.pumpWidget(
        NrisaApp(
          authController: authController,
          autoPromptBiometrics: false,
          catalogClient: _DigitalCatalogClient(),
          readerClient: readerClient,
          subscriptionClient: _StubSubscriptionClient(),
          screenSecurityService: screenSecurity,
          pdfPageRenderer: pdfRenderer,
        ),
      );
      await tester.pumpAndSettle();

      // Ouvrir la fiche du document numérique
      await tester.scrollUntilVisible(
        find.text('Guide OHADA Numérique'),
        200,
        scrollable: find.byType(Scrollable).first,
      );
      await tester.pumpAndSettle();
      await tester.tap(find.text('Guide OHADA Numérique'));
      await tester.pumpAndSettle();

      await tester.scrollUntilVisible(
        find.text('Lire avec un abonnement'),
        200,
        scrollable: find.byType(Scrollable).last,
      );
      await tester.pumpAndSettle();
      await tester.tap(find.text('Lire avec un abonnement'));
      await tester.pumpAndSettle();

      // Protection anti-capture activée immédiatement
      expect(screenSecurity.enableCalls, 1);
      expect(readerClient.openCalls, 1);
      expect(readerClient.contentCalls, 1);

      // Page 1/3 affichée avec filigrane nominatif contenant le nom et le téléphone du lecteur
      expect(find.text('Page 1 / 3'), findsOneWidget);
      expect(find.text('Contenu protégé de la page 1'), findsOneWidget);
      expect(find.byType(ReaderWatermarkOverlay), findsOneWidget);
      expect(find.text('Awa Diallo · +22670000064 · #A1B2C3'), findsOneWidget);

      // Aucun bouton de téléchargement, partage ou sélection de texte
      expect(find.textContaining('Télécharger'), findsNothing);
      expect(find.textContaining('Partager'), findsNothing);
      expect(find.byIcon(CupertinoIcons.cloud_download), findsNothing);
      expect(find.byIcon(CupertinoIcons.share), findsNothing);
      expect(find.byType(EditableText), findsNothing);

      // Navigation page par page : page suivante -> 2/3
      await tester.tap(find.byIcon(CupertinoIcons.chevron_right));
      await tester.pumpAndSettle();
      expect(find.text('Page 2 / 3'), findsOneWidget);
      expect(find.text('Contenu protégé de la page 2'), findsOneWidget);

      // Saut direct vers la page 3 via la feuille modale
      await tester.tap(find.text('2/3'));
      await tester.pumpAndSettle();
      expect(find.text('Aller à la page'), findsOneWidget);
      await tester.enterText(find.byType(CupertinoTextField).first, '3');
      await tester.pumpAndSettle();
      await tester.tap(find.text('Afficher la page'));
      await tester.pumpAndSettle();
      expect(find.text('Page 3 / 3'), findsOneWidget);
      expect(find.text('Contenu protégé de la page 3'), findsOneWidget);

      // Fermeture du lecteur -> désactivation de la protection et fermeture du handle PDF
      await tester.pageBack();
      await tester.pumpAndSettle();
      expect(screenSecurity.disableCalls, 1);
      expect(pdfRenderer.lastHandle?.closed, isTrue);
    },
  );

  testWidgets(
    'Étape 6.4 : masque le document en cas d’enregistrement d’écran, capture ou passage en arrière-plan',
    (tester) async {
      final screenSecurity = _FakeScreenSecurityService();
      final pdfRenderer = _FakePdfPageRenderer();
      final readerClient = _FakeReaderApiClient(inGracePeriod: true);
      final authController = AuthController(
        apiClient: _ReaderAuthClient(),
        tokenStorage: InMemorySecureTokenStorage(),
        biometricService: _NoopBiometric(),
      );
      addTearDown(() {
        screenSecurity.dispose();
        authController.dispose();
      });
      await authController.login(identifier: 'awa.reader@nrisa.bf', password: 'NrisaRead#2026!');

      await tester.pumpWidget(
        CupertinoApp(
          home: DocumentReaderScreen(
            documentId: 'doc_ohada_pdf',
            documentTitle: 'Guide OHADA Numérique',
            authController: authController,
            readerClient: readerClient,
            subscriptionClient: _StubSubscriptionClient(),
            screenSecurityService: screenSecurity,
            pdfPageRenderer: pdfRenderer,
          ),
        ),
      );
      await tester.pumpAndSettle();

      // Bandeau délai de grâce visible
      expect(find.textContaining('Délai de grâce actif'), findsOneWidget);

      // 1. Capture d'écran détectée (iOS) -> alerte explicite
      screenSecurity.screenshotController.add(null);
      await tester.pumpAndSettle();
      expect(find.textContaining('Capture d’écran bloquée pour protéger'), findsOneWidget);

      // 2. Enregistrement d'écran actif -> voile bloquant complet
      screenSecurity.captureController.add(true);
      await tester.pumpAndSettle();
      expect(find.text('Capture d’écran bloquée'), findsOneWidget);

      // 3. Arrêt de l'enregistrement -> reprise de la lecture
      screenSecurity.captureController.add(false);
      await tester.pumpAndSettle();
      expect(find.text('Capture d’écran bloquée'), findsNothing);
      expect(find.text('Page 1 / 3'), findsOneWidget);

      // 4. Passage en arrière-plan (app switcher) -> voile "Lecture protégée"
      tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.inactive);
      await tester.pumpAndSettle();
      expect(find.text('Lecture protégée'), findsOneWidget);

      tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.resumed);
      await tester.pumpAndSettle();
      expect(find.text('Page 1 / 3'), findsOneWidget);
    },
  );

  testWidgets(
    'Étape 6.4 : bloque la lecture et redirige vers les abonnements si l’abonnement est expiré',
    (tester) async {
      final screenSecurity = _FakeScreenSecurityService();
      final pdfRenderer = _FakePdfPageRenderer();
      final readerClient = _FakeReaderApiClient(
        errorOnOpen: const AuthApiException(
          code: 'SUBSCRIPTION_EXPIRED',
          message: 'Votre abonnement a expiré et votre accès a été coupé.',
          statusCode: 403,
        ),
      );
      final authController = AuthController(
        apiClient: _ReaderAuthClient(),
        tokenStorage: InMemorySecureTokenStorage(),
        biometricService: _NoopBiometric(),
      );
      addTearDown(() {
        screenSecurity.dispose();
        authController.dispose();
      });
      await authController.login(identifier: 'awa.reader@nrisa.bf', password: 'NrisaRead#2026!');

      await tester.pumpWidget(
        CupertinoApp(
          home: DocumentReaderScreen(
            documentId: 'doc_ohada_pdf',
            documentTitle: 'Guide OHADA Numérique',
            authController: authController,
            readerClient: readerClient,
            subscriptionClient: _StubSubscriptionClient(),
            screenSecurityService: screenSecurity,
            pdfPageRenderer: pdfRenderer,
          ),
        ),
      );
      await tester.pumpAndSettle();

      expect(find.text('Abonnement expiré'), findsOneWidget);
      expect(find.text('Voir les abonnements'), findsOneWidget);
      expect(readerClient.contentCalls, 0);

      await tester.tap(find.text('Voir les abonnements'));
      await tester.pumpAndSettle();

      expect(find.text('Abonnement Mensuel'), findsOneWidget);
    },
  );

  testWidgets(
    'Étape 6.5 : renouvelle automatiquement un lien temporaire R2 expiré et ouvre le document',
    (tester) async {
      final screenSecurity = _FakeScreenSecurityService();
      final pdfRenderer = _FakePdfPageRenderer();
      final readerClient = _FakeReaderApiClient(
        errorsOnContent: const [
          AuthApiException(
            code: 'TEMP_LINK_EXPIRED',
            message: 'Ce lien temporaire a expiré.',
            statusCode: 410,
          ),
        ],
      );
      final authController = AuthController(
        apiClient: _ReaderAuthClient(),
        tokenStorage: InMemorySecureTokenStorage(),
        biometricService: _NoopBiometric(),
      );
      addTearDown(() {
        screenSecurity.dispose();
        authController.dispose();
      });
      await authController.login(identifier: 'awa.reader@nrisa.bf', password: 'NrisaRead#2026!');

      await tester.pumpWidget(
        CupertinoApp(
          home: DocumentReaderScreen(
            documentId: 'doc_ohada_pdf',
            documentTitle: 'Guide OHADA Numérique',
            authController: authController,
            readerClient: readerClient,
            subscriptionClient: _StubSubscriptionClient(),
            screenSecurityService: screenSecurity,
            pdfPageRenderer: pdfRenderer,
          ),
        ),
      );
      await tester.pumpAndSettle();

      expect(readerClient.openCalls, 1);
      expect(readerClient.refreshCalls, 1);
      expect(readerClient.contentCalls, 2);
      expect(readerClient.fetchedPaths.first, contains('rlk_00112233445566778899aabb'));
      expect(readerClient.fetchedPaths.last, contains('rlk_ffeeddccbbaa998877665544'));
      expect(find.text('Page 1 / 3'), findsOneWidget);
    },
  );

  testWidgets(
    'Étape 6.5 : affiche un blocage sécurisé si un lien temporaire partagé est révoqué',
    (tester) async {
      final screenSecurity = _FakeScreenSecurityService();
      final pdfRenderer = _FakePdfPageRenderer();
      final readerClient = _FakeReaderApiClient(
        errorsOnContent: const [
          AuthApiException(
            code: 'TEMP_LINK_OWNER_MISMATCH',
            message: 'Ce lien temporaire appartient à un autre abonné et a été révoqué par sécurité.',
            statusCode: 403,
          ),
        ],
      );
      final authController = AuthController(
        apiClient: _ReaderAuthClient(),
        tokenStorage: InMemorySecureTokenStorage(),
        biometricService: _NoopBiometric(),
      );
      addTearDown(() {
        screenSecurity.dispose();
        authController.dispose();
      });
      await authController.login(identifier: 'awa.reader@nrisa.bf', password: 'NrisaRead#2026!');

      await tester.pumpWidget(
        CupertinoApp(
          home: DocumentReaderScreen(
            documentId: 'doc_ohada_pdf',
            documentTitle: 'Guide OHADA Numérique',
            authController: authController,
            readerClient: readerClient,
            subscriptionClient: _StubSubscriptionClient(),
            screenSecurityService: screenSecurity,
            pdfPageRenderer: pdfRenderer,
          ),
        ),
      );
      await tester.pumpAndSettle();

      expect(readerClient.refreshCalls, 0);
      expect(find.text('Accès sécurisé révoqué'), findsOneWidget);
      expect(find.text('Réessayer'), findsOneWidget);
    },
  );

  testWidgets(
    'Étape 6.6 : suit les pages distinctes lues et les transmet à l’API sans doublon',
    (tester) async {
      final screenSecurity = _FakeScreenSecurityService();
      final pdfRenderer = _FakePdfPageRenderer();
      final readerClient = _FakeReaderApiClient();
      final authController = AuthController(
        apiClient: _ReaderAuthClient(),
        tokenStorage: InMemorySecureTokenStorage(),
        biometricService: _NoopBiometric(),
      );
      addTearDown(() {
        screenSecurity.dispose();
        authController.dispose();
      });
      await authController.login(identifier: 'awa.reader@nrisa.bf', password: 'NrisaRead#2026!');

      await tester.pumpWidget(
        CupertinoApp(
          home: DocumentReaderScreen(
            documentId: 'doc_ohada_pdf',
            documentTitle: 'Guide OHADA Numérique',
            authController: authController,
            readerClient: readerClient,
            subscriptionClient: _StubSubscriptionClient(),
            screenSecurityService: screenSecurity,
            pdfPageRenderer: pdfRenderer,
          ),
        ),
      );
      await tester.pumpAndSettle();

      // Page 1 enregistrée automatiquement à l'ouverture
      expect(readerClient.reportedPageBatches, [
        [1],
      ]);

      // Passage à la page 2 -> nouvelle page enregistrée
      await tester.tap(find.byIcon(CupertinoIcons.chevron_right));
      await tester.pumpAndSettle();
      expect(readerClient.reportedPageBatches, [
        [1],
        [2],
      ]);

      // Retour à la page 1 -> déjà lue, aucun envoi redondant
      await tester.tap(find.byIcon(CupertinoIcons.chevron_left));
      await tester.pumpAndSettle();
      expect(readerClient.reportedPageBatches, [
        [1],
        [2],
      ]);
    },
  );
}
