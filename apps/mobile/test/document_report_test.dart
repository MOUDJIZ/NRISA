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
import 'package:nrisa_mobile/features/catalog/document_detail_screen.dart';
import 'package:nrisa_mobile/features/catalog/document_report_api_client.dart';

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

class _FakeAuthClient implements AuthApiClient {
  static const _session = AuthSession(
    accessToken: 'jwt-report-45',
    refreshToken: 'refresh-report-45',
    expiresIn: 900,
    user: AuthUser(
      id: 'u_client_45',
      fullName: 'Awa Client',
      phone: '+22670004501',
      email: 'awa@nrisa.bf',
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
        phone: '+22670004501',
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

class _SingleDocCatalogClient implements CatalogApiClient {
  @override
  Future<List<CatalogCategory>> fetchCategories({String? country, String? accessToken}) async =>
      const [];

  @override
  Future<CatalogPageResult> searchDocuments({
    CatalogSearchFilter filter = const CatalogSearchFilter(),
    String? accessToken,
  }) async =>
      const CatalogPageResult(
        documents: [],
        total: 0,
        visibleTotal: 0,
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
  }) async {
    final isVisitor = accessToken == null || accessToken.isEmpty;
    return CatalogDocumentDetail(
      id: documentId,
      title: 'Manuel OHADA Contesté',
      shortSummary: 'Résumé du manuel juridique.',
      fullDescription: isVisitor ? null : 'Description complète du manuel.',
      category: const CatalogDocumentCategoryRef(
        id: 'cat_droit',
        slug: 'droit-fiscalite',
        name: 'Droit & Fiscalité',
      ),
      docType: CatalogDocumentType.physical,
      priceAmount: 4000,
      currency: 'XOF',
      countryCode: 'BF',
      hasCover: false,
      coverUrl: null,
      inStock: true,
      stockQuantity: isVisitor ? null : 5,
      pageCount: null,
      sellerId: 'u_seller_1',
      sellerName: 'Éditions Sahel',
      createdAt: '2026-12-03T04:00:00Z',
      updatedAt: '2026-12-03T04:00:00Z',
      accessLevel: isVisitor ? 'visitor_preview' : 'full',
      requiresAuthForFullText: isVisitor,
      requiresAuthForPurchase: isVisitor,
      rightsCertified: true,
    );
  }
}

class _RecordingReportClient implements DocumentReportApiClient {
  String? lastDocumentId;
  DocumentReportCategory? lastCategory;
  String? lastReason;
  String? lastDetails;

  @override
  Future<DocumentReportResult> reportDocument({
    required String accessToken,
    required String documentId,
    required DocumentReportCategory category,
    required String reason,
    String? details,
  }) async {
    lastDocumentId = documentId;
    lastCategory = category;
    lastReason = reason;
    lastDetails = details;
    return DocumentReportResult(
      id: 'rep_mobile_1',
      documentId: documentId,
      category: category.wireValue,
      reason: reason,
      details: details,
      status: 'open',
      createdAt: '2026-12-03T07:00:00Z',
    );
  }
}

void main() {
  testWidgets(
    'Étape 4.5 : visiteur qui clique sur Signaler ce contenu est invité à se connecter',
    (tester) async {
      final authController = AuthController(
        apiClient: _FakeAuthClient(),
        tokenStorage: InMemorySecureTokenStorage(),
        biometricService: _NoopBiometric(),
      );
      addTearDown(authController.dispose);
      authController.continueAsGuest();

      final catalogController = CatalogController(
        apiClient: _SingleDocCatalogClient(),
        authController: authController,
      );
      addTearDown(catalogController.dispose);

      await tester.pumpWidget(
        CupertinoApp(
          home: DocumentDetailScreen(
            documentId: 'doc_pub_1',
            catalogController: catalogController,
            authController: authController,
            reportApiClient: _RecordingReportClient(),
          ),
        ),
      );
      await tester.pumpAndSettle();

      await tester.scrollUntilVisible(
        find.text('Signaler ce contenu'),
        200,
        scrollable: find.byType(Scrollable).first,
      );
      await tester.tap(find.text('Signaler ce contenu'));
      await tester.pumpAndSettle();

      expect(find.text('Signaler ce document'), findsOneWidget);
      expect(find.textContaining('Connectez-vous pour signaler'), findsOneWidget);
    },
  );

  testWidgets(
    'Étape 4.5 : client connecté signale un document litigieux et reçoit la confirmation',
    (tester) async {
      final authController = AuthController(
        apiClient: _FakeAuthClient(),
        tokenStorage: InMemorySecureTokenStorage(),
        biometricService: _NoopBiometric(),
      );
      addTearDown(authController.dispose);
      await authController.login(identifier: 'awa@nrisa.bf', password: 'NrisaReport#2026!');

      final catalogController = CatalogController(
        apiClient: _SingleDocCatalogClient(),
        authController: authController,
      );
      addTearDown(catalogController.dispose);

      final reportClient = _RecordingReportClient();

      await tester.pumpWidget(
        CupertinoApp(
          home: DocumentDetailScreen(
            documentId: 'doc_pub_1',
            catalogController: catalogController,
            authController: authController,
            reportApiClient: reportClient,
          ),
        ),
      );
      await tester.pumpAndSettle();

      await tester.scrollUntilVisible(
        find.text('Signaler ce contenu'),
        200,
        scrollable: find.byType(Scrollable).first,
      );
      await tester.tap(find.text('Signaler ce contenu'));
      await tester.pumpAndSettle();

      // Choisir une catégorie et saisir le motif + précisions
      await tester.tap(find.text('Contenu illicite'));
      await tester.pumpAndSettle();

      final fields = find.byType(CupertinoTextField);
      await tester.enterText(fields.at(0), 'Copie non autorisée d’un manuel officiel');
      await tester.enterText(fields.at(1), 'Pages 10 à 30 identiques');
      await tester.tap(find.text('Envoyer le signalement'));
      await tester.pumpAndSettle();

      expect(reportClient.lastDocumentId, 'doc_pub_1');
      expect(reportClient.lastCategory, DocumentReportCategory.illegalContent);
      expect(reportClient.lastReason, 'Copie non autorisée d’un manuel officiel');
      expect(reportClient.lastDetails, 'Pages 10 à 30 identiques');
      expect(find.textContaining('Signalement envoyé à la modération'), findsOneWidget);
    },
  );
}
