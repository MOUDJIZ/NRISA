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
import 'package:nrisa_mobile/features/seller/seller_dashboard_api_client.dart';
import 'package:nrisa_mobile/features/seller/seller_dashboard_models.dart';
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

class _SellerAuthClient implements AuthApiClient {
  static const _session = AuthSession(
    accessToken: 'jwt-seller-dash-44',
    refreshToken: 'refresh-seller-dash-44',
    expiresIn: 900,
    user: AuthUser(
      id: 'usr_seller_44',
      fullName: 'Librairie Faso',
      phone: '+22670000044',
      email: 'vendeur44@nrisa.bf',
      roles: ['client', 'seller'],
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
        phone: '+22670000044',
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

class _EmptyCatalogClient implements CatalogApiClient {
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
  }) {
    throw UnimplementedError();
  }
}

class _FakeDashboardClient implements SellerDashboardApiClient {
  final List<SellerDashboardPeriod> requestedPeriods = [];
  final List<String> readyOrderIds = [];
  String orderStatus = 'in_transit';

  @override
  Future<void> markOrderReady({
    required String accessToken,
    required String orderId,
    String? note,
  }) async {
    readyOrderIds.add(orderId);
    orderStatus = 'awaiting_courier';
  }

  @override
  Future<SellerDashboardSnapshot> fetchDashboard({
    required String accessToken,
    SellerDashboardPeriod period = SellerDashboardPeriod.days30,
  }) async {
    requestedPeriods.add(period);
    return SellerDashboardSnapshot(
      period: period.wireValue,
      currency: 'XOF',
      walletBalance: 14500,
      totalEarnings: 22000,
      periodEarnings: period == SellerDashboardPeriod.days7 ? 4500 : 12000,
      pendingEarnings: 4500,
      withdrawnTotal: 7500,
      minWithdrawal: 2000,
      canRequestWithdrawal: true,
      completedSalesCount: 4,
      activeOrdersCount: 1,
      grossSalesAmount: 20000,
      digitalReadsCount: 18,
      digitalPagesRead: 420,
      documentsTotal: 6,
      documentsApproved: 5,
      documentsPending: 1,
      documentsLowStock: 2,
      activeOrders: [
        SellerOrderItem(
          id: 'ord_live_1',
          documentId: 'doc_1',
          documentTitle: 'Code OHADA Papier',
          buyerName: 'Aminata Ouedraogo',
          quantity: 1,
          unitPrice: 5000,
          grossAmount: 5000,
          commissionAmount: 500,
          netSellerAmount: 4500,
          currency: 'XOF',
          status: orderStatus,
          deliveryStatus: orderStatus == 'paid' ? null : 'en_route',
          createdAt: '2026-12-03T05:00:00Z',
        ),
      ],
      topDocuments: const [],
      recentEarnings: const [
        SellerEarningEntry(
          id: 'le_1',
          entryType: 'earning',
          direction: 'credit',
          amount: 9000,
          currency: 'XOF',
          referenceType: 'order',
          referenceId: 'ord_done_1',
          createdAt: '2026-12-02T14:00:00Z',
        ),
      ],
    );
  }
}

void main() {
  testWidgets(
    'Étape 4.4 : vendeur consulte son tableau de bord (solde, gains, commandes en cours et changement de période)',
    (tester) async {
      final dashboardClient = _FakeDashboardClient();
      final authController = AuthController(
        apiClient: _SellerAuthClient(),
        tokenStorage: InMemorySecureTokenStorage(),
        biometricService: _NoopBiometric(),
      );
      addTearDown(authController.dispose);

      await authController.login(identifier: 'vendeur44@nrisa.bf', password: 'NrisaDash#2026!');

      await tester.pumpWidget(
        NrisaApp(
          authController: authController,
          autoPromptBiometrics: false,
          catalogClient: _EmptyCatalogClient(),
          sellerDashboardClient: dashboardClient,
        ),
      );
      await tester.pumpAndSettle();

      await tester.tap(find.text('Profil'));
      await tester.pumpAndSettle();
      expect(find.text('Espace vendeur · Tableau de bord'), findsOneWidget);

      await tester.tap(find.text('Espace vendeur · Tableau de bord'));
      await tester.pumpAndSettle();

      expect(find.text('Tableau de bord vendeur'), findsOneWidget);
      expect(find.text('14 500 XOF'), findsOneWidget);
      expect(find.text('12 000 XOF'), findsOneWidget);
      expect(find.text('Demander un retrait'), findsOneWidget);

      // Changer de période -> 7 jours
      await tester.tap(find.text('7 jours'));
      await tester.pumpAndSettle();
      expect(dashboardClient.requestedPeriods.last, SellerDashboardPeriod.days7);

      // Ouvrir la feuille d'information retrait
      await tester.tap(find.text('Demander un retrait'));
      await tester.pumpAndSettle();
      expect(find.text('Retrait des gains'), findsOneWidget);
      await tester.tap(find.text('Compris'));
      await tester.pumpAndSettle();

      // Défiler pour vérifier commandes en cours et mouvements de gains
      await tester.scrollUntilVisible(
        find.text('Code OHADA Papier'),
        250,
        scrollable: find.byType(Scrollable).last,
      );
      await tester.pumpAndSettle();
      expect(find.text('Code OHADA Papier'), findsOneWidget);
      expect(find.text('En livraison'), findsOneWidget);
      expect(find.textContaining('Aminata Ouedraogo'), findsOneWidget);
    },
  );

  testWidgets(
    'Étape 7.3 : vendeur marque une commande payée comme prête pour le livreur',
    (tester) async {
      final dashboardClient = _FakeDashboardClient()..orderStatus = 'paid';
      final authController = AuthController(
        apiClient: _SellerAuthClient(),
        tokenStorage: InMemorySecureTokenStorage(),
        biometricService: _NoopBiometric(),
      );
      addTearDown(authController.dispose);
      await authController.login(identifier: 'vendeur44@nrisa.bf', password: 'NrisaDash#2026!');

      await tester.pumpWidget(
        NrisaApp(
          authController: authController,
          autoPromptBiometrics: false,
          catalogClient: _EmptyCatalogClient(),
          sellerDashboardClient: dashboardClient,
        ),
      );
      await tester.pumpAndSettle();

      await tester.tap(find.text('Profil'));
      await tester.pumpAndSettle();
      await tester.tap(find.text('Espace vendeur · Tableau de bord'));
      await tester.pumpAndSettle();

      final readyBtn = find.text('Prêt pour le livreur');
      await tester.scrollUntilVisible(
        readyBtn,
        250,
        scrollable: find.byType(Scrollable).last,
      );
      await tester.pumpAndSettle();

      await tester.tap(readyBtn);
      await tester.pumpAndSettle();

      expect(dashboardClient.readyOrderIds, ['ord_live_1']);
      expect(find.text('Prêt pour le livreur'), findsNothing);
    },
  );
}
