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
import 'package:nrisa_mobile/features/reader/document_reader_screen.dart';
import 'package:nrisa_mobile/features/reader/pdf_page_renderer.dart';
import 'package:nrisa_mobile/features/reader/reader_api_client.dart';
import 'package:nrisa_mobile/features/reader/reader_models.dart';
import 'package:nrisa_mobile/features/reader/screen_security_service.dart';
import 'package:nrisa_mobile/features/subscriptions/subscription_api_client.dart';
import 'package:nrisa_mobile/features/subscriptions/subscription_models.dart';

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

class _P67AuthClient implements AuthApiClient {
  static const _session = AuthSession(
    accessToken: 'jwt-p67-token',
    refreshToken: 'refresh-p67-token',
    expiresIn: 900,
    user: AuthUser(
      id: 'usr_p67_mobile',
      fullName: 'Salimata Koné',
      phone: '+22678006767',
      email: 'salimata.p67@nrisa.bf',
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
  Future<AuthSession> refresh({
    required String refreshToken,
    String? deviceLabel,
    String? deviceId,
  }) async =>
      _session;

  @override
  Future<void> logout({String? refreshToken}) async {}

  @override
  Future<void> reportDeviceIntegrity(DeviceIntegrityReport report) async {}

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

class _FakeScreenSecurity implements ScreenSecurityService {
  final _captureCtrl = StreamController<bool>.broadcast();
  final _shotCtrl = StreamController<void>.broadcast();

  @override
  Future<bool> enableProtection() async => true;

  @override
  Future<void> disableProtection() async {}

  @override
  Future<bool> isScreenCaptured() async => false;

  @override
  Stream<bool> get onScreenCaptureChanged => _captureCtrl.stream;

  @override
  Stream<void> get onScreenshotDetected => _shotCtrl.stream;

  void dispose() {
    _captureCtrl.close();
    _shotCtrl.close();
  }
}

class _FakePdfHandle implements PdfDocumentHandle {
  @override
  int get pageCount => 2;

  @override
  Future<RenderedPdfPage> renderPage(int pageIndex, {int targetWidth = 1080}) async =>
      RenderedPdfPage(
        pageIndex: pageIndex,
        width: 800,
        height: 1100,
        fallbackText: 'Page protégée ${pageIndex + 1}',
      );

  @override
  Future<void> close() async {}
}

class _FakePdfRenderer implements PdfPageRenderer {
  @override
  Future<PdfDocumentHandle> open(Uint8List bytes, {int? expectedPageCount}) async =>
      _FakePdfHandle();
}

class _ScenarioReaderClient implements ReaderApiClient {
  _ScenarioReaderClient({
    required this.onOpen,
    this.errorOnContent,
  });

  final Future<ReaderSession> Function(int attempt) onOpen;
  final AuthApiException? errorOnContent;
  int openAttempts = 0;
  int contentAttempts = 0;
  int refreshAttempts = 0;

  @override
  Future<ReaderSession> openSession({
    required String accessToken,
    required String documentId,
  }) {
    openAttempts += 1;
    return onOpen(openAttempts);
  }

  @override
  Future<ReaderTemporaryLink> refreshTemporaryLink({
    required String accessToken,
    required String documentId,
    String? sessionId,
  }) async {
    refreshAttempts += 1;
    return const ReaderTemporaryLink(
      linkId: 'rlk_refreshed_p67',
      path: '/v1/reader/links/rlk_refreshed_p67/content?exp=1893456000&sig=aaaa',
      expiresAt: '2030-01-01T00:02:00Z',
      expiresInSeconds: 120,
    );
  }

  @override
  Future<void> revokeTemporaryLink({
    required String accessToken,
    required String linkId,
  }) async {}

  @override
  Future<void> recordReadingProgress({
    required String accessToken,
    required String documentId,
    required String sessionId,
    required List<int> pageNumbers,
    int durationSeconds = 0,
    int? lastPageNumber,
  }) async {}

  @override
  Future<Uint8List> fetchDocumentContent({
    required String accessToken,
    required String contentPath,
  }) async {
    contentAttempts += 1;
    if (errorOnContent != null) {
      throw errorOnContent!;
    }
    return Uint8List.fromList(utf8.encode('%PDF-1.4\n%%EOF'));
  }
}

class _P67SubscriptionClient implements SubscriptionApiClient {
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
            name: 'Pass Mensuel BF',
            description: 'Lecture numérique illimitée.',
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

ReaderSession _buildSession({required bool inGracePeriod}) {
  const link = ReaderTemporaryLink(
    linkId: 'rlk_p67_0011223344556677',
    path:
        '/v1/reader/links/rlk_p67_0011223344556677/content?exp=1893456000&sig=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
    expiresAt: '2030-01-01T00:00:00Z',
    expiresInSeconds: 120,
  );
  return ReaderSession(
    sessionId: 'rd_p67_session',
    document: const ReaderDocumentMeta(
      id: 'doc_p67_pdf',
      title: 'Recueil Jurisprudence',
      categorySlug: 'droit-fiscalite',
      categoryName: 'Droit & Fiscalité',
      sellerName: 'Éditions Complètes BF',
      pageCount: 2,
      mimeType: 'application/pdf',
      fileSizeBytes: 1024,
      sha256Checksum: 'sha256-p67',
    ),
    subscription: ReaderSubscriptionInfo(
      id: 'sub_p67_active',
      status: inGracePeriod ? 'grace_period' : 'active',
      inGracePeriod: inGracePeriod,
      daysRemaining: inGracePeriod ? 1 : 30,
      endsAt: '2027-01-01 00:00:00',
      graceEndsAt: '2027-01-04 00:00:00',
    ),
    watermark: const ReaderWatermark(
      readerName: 'Salimata Koné',
      readerPhone: '+22678006767',
      maskedPhone: '+226••••67',
      text: 'Salimata Koné · +22678006767 · #P67ABC',
      sessionCode: 'P67ABC',
      issuedAt: '2026-12-07T18:00:00Z',
    ),
    security: const ReaderSecurityPolicy(),
    temporaryLink: link,
    contentPath: link.path,
  );
}

void main() {
  testWidgets(
    'Étape 6.7 : affiche le bandeau de délai de grâce après renouvellement échoué puis le retire après régularisation',
    (tester) async {
      final screenSec = _FakeScreenSecurity();
      final readerClient = _ScenarioReaderClient(
        onOpen: (attempt) async => _buildSession(inGracePeriod: attempt == 1),
      );
      final authController = AuthController(
        apiClient: _P67AuthClient(),
        tokenStorage: InMemorySecureTokenStorage(),
        biometricService: _NoopBiometric(),
      );
      addTearDown(() {
        screenSec.dispose();
        authController.dispose();
      });
      await authController.login(identifier: 'salimata.p67@nrisa.bf', password: 'pw');

      await tester.pumpWidget(
        CupertinoApp(
          home: DocumentReaderScreen(
            documentId: 'doc_p67_pdf',
            documentTitle: 'Recueil Jurisprudence',
            authController: authController,
            readerClient: readerClient,
            subscriptionClient: _P67SubscriptionClient(),
            screenSecurityService: screenSec,
            pdfPageRenderer: _FakePdfRenderer(),
          ),
        ),
      );
      await tester.pumpAndSettle();

      // 1re ouverture : délai de grâce actif
      expect(find.textContaining('Délai de grâce actif'), findsOneWidget);
      expect(find.text('Régulariser'), findsOneWidget);

      // Ouvrir les abonnements puis revenir -> le lecteur recharge la session régularisée
      await tester.tap(find.text('Régulariser'));
      await tester.pumpAndSettle();
      expect(find.text('Pass Mensuel BF'), findsOneWidget);

      await tester.pageBack();
      await tester.pumpAndSettle();

      expect(readerClient.openAttempts, 2);
      expect(find.textContaining('Délai de grâce actif'), findsNothing);
      expect(find.text('Page 1 / 2'), findsOneWidget);
    },
  );

  testWidgets(
    'Étape 6.7 : refuse tout accès après coupure d’abonnement et bloque les liens révoqués/partagés',
    (tester) async {
      final screenSec = _FakeScreenSecurity();
      final revokedReaderClient = _ScenarioReaderClient(
        onOpen: (_) async => _buildSession(inGracePeriod: false),
        errorOnContent: const AuthApiException(
          code: 'TEMP_LINK_REVOKED',
          message: 'Ce lien temporaire a été révoqué.',
          statusCode: 403,
        ),
      );
      final authController = AuthController(
        apiClient: _P67AuthClient(),
        tokenStorage: InMemorySecureTokenStorage(),
        biometricService: _NoopBiometric(),
      );
      addTearDown(() {
        screenSec.dispose();
        authController.dispose();
      });
      await authController.login(identifier: 'salimata.p67@nrisa.bf', password: 'pw');

      await tester.pumpWidget(
        CupertinoApp(
          home: DocumentReaderScreen(
            documentId: 'doc_p67_pdf',
            documentTitle: 'Recueil Jurisprudence',
            authController: authController,
            readerClient: revokedReaderClient,
            subscriptionClient: _P67SubscriptionClient(),
            screenSecurityService: screenSec,
            pdfPageRenderer: _FakePdfRenderer(),
          ),
        ),
      );
      await tester.pumpAndSettle();

      expect(revokedReaderClient.refreshAttempts, 0);
      expect(find.text('Accès sécurisé révoqué'), findsOneWidget);
      expect(find.text('Page 1 / 2'), findsNothing);
    },
  );
}
