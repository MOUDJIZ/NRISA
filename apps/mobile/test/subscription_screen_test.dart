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

class _SubAuthClient implements AuthApiClient {
  static const _session = AuthSession(
    accessToken: 'jwt-sub-62',
    refreshToken: 'refresh-sub-62',
    expiresIn: 900,
    user: AuthUser(
      id: 'usr_sub_62',
      fullName: 'Awa Lectrice',
      phone: '+22670000062',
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
  Future<void> revokeDevice({
    required String accessToken,
    required String family,
  }) async {}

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
        actor: 'client',
        visitorLimited: false,
        summaryMaxChars: 180,
        maxPublicDocuments: 24,
        hasMore: false,
      );

  @override
  Future<CatalogDocumentDetail> fetchDocumentDetail({
    required String documentId,
    String? accessToken,
  }) =>
      throw UnimplementedError();
}

class _FakeSubscriptionClient implements SubscriptionApiClient {
  _FakeSubscriptionClient({
    UserSubscription? initialActive,
    UserSubscription? initialExpired,
  })  : _active = initialActive,
        _expired = initialExpired;

  UserSubscription? _active;
  UserSubscription? _expired;
  String? lastMethod;
  String? lastPlanId;
  String? lastRenewedSubId;
  String? lastRenewPin;
  bool? lastAutoRenewUpdate;

  @override
  Future<SubscriptionsCatalog> fetchPlans({String? accessToken}) async {
    return const SubscriptionsCatalog(
      countryCode: 'BF',
      gracePeriodDays: 3,
      autoRenewDefault: true,
      reminderDaysBefore: 3,
      plans: [
        SubscriptionPlan(
          id: 'plan_bf_monthly',
          code: 'NRISA_MONTHLY_BF',
          name: 'Abonnement Mensuel',
          description: 'Lecture illimitée 30 jours',
          billingPeriod: 'monthly',
          durationDays: 30,
          priceAmount: 2500,
          currency: 'XOF',
          countryCode: 'BF',
        ),
      ],
    );
  }

  @override
  Future<SubscriptionsOverview> fetchMySubscriptions({required String accessToken}) async {
    return SubscriptionsOverview(
      hasActiveAccess: _active != null,
      inGracePeriod: _active?.isGracePeriod ?? false,
      activeSubscription: _active,
      latestExpiredSubscription: _active == null ? _expired : null,
      subscriptions: [
        ?_active,
        ?_expired,
      ],
    );
  }

  @override
  Future<SubscribeResult> subscribe({
    required String accessToken,
    required String planId,
    required String paymentMethod,
    String? pin,
    String? phone,
    bool? autoRenew,
    String? idempotencyKey,
  }) async {
    lastPlanId = planId;
    lastMethod = paymentMethod;
    _active = UserSubscription(
      id: 'sub_mob_62',
      planId: planId,
      planCode: 'NRISA_MONTHLY_BF',
      planName: 'Abonnement Mensuel',
      billingPeriod: 'monthly',
      status: 'active',
      autoRenew: autoRenew ?? true,
      paymentMethod: paymentMethod,
      pricePaid: 2500,
      currency: 'XOF',
      startsAt: '2026-12-04 15:00:00',
      endsAt: '2027-01-03 15:00:00',
    );
    return SubscribeResult(activated: true, subscription: _active, balanceAfter: 7500);
  }

  @override
  Future<UserSubscription> updateAutoRenew({
    required String accessToken,
    required String subscriptionId,
    required bool autoRenew,
  }) async {
    lastAutoRenewUpdate = autoRenew;
    _active = UserSubscription(
      id: subscriptionId,
      planId: 'plan_bf_monthly',
      planName: 'Abonnement Mensuel',
      status: 'active',
      autoRenew: autoRenew,
      paymentMethod: 'wallet',
      pricePaid: 2500,
      currency: 'XOF',
      startsAt: '2026-12-04 15:00:00',
      endsAt: '2027-01-03 15:00:00',
    );
    return _active!;
  }

  @override
  Future<SubscribeResult> renewNowWithWallet({
    required String accessToken,
    required String subscriptionId,
    required String pin,
    String? idempotencyKey,
  }) async {
    lastRenewedSubId = subscriptionId;
    lastRenewPin = pin;
    _expired = null;
    _active = UserSubscription(
      id: subscriptionId,
      planId: 'plan_bf_monthly',
      planName: 'Abonnement Mensuel',
      billingPeriod: 'monthly',
      status: 'active',
      autoRenew: true,
      paymentMethod: 'wallet',
      pricePaid: 2500,
      currency: 'XOF',
      startsAt: '2026-12-04 15:00:00',
      endsAt: '2027-02-03 15:00:00',
      daysRemaining: 30,
    );
    return SubscribeResult(activated: true, subscription: _active, balanceAfter: 5000);
  }

  @override
  Future<bool> checkPaymentActivated({
    required String accessToken,
    required String paymentTransactionId,
  }) async =>
      true;
}

void main() {
  testWidgets(
    'Étape 6.2 : client ouvre Abonnement numérique, souscrit par portefeuille avec PIN et active immédiatement son accès',
    (tester) async {
      final subClient = _FakeSubscriptionClient();
      final authController = AuthController(
        apiClient: _SubAuthClient(),
        tokenStorage: InMemorySecureTokenStorage(),
        biometricService: _NoopBiometric(),
      );
      addTearDown(authController.dispose);

      await authController.login(identifier: 'awa@nrisa.bf', password: 'NrisaSub#2026!');

      await tester.pumpWidget(
        NrisaApp(
          authController: authController,
          autoPromptBiometrics: false,
          catalogClient: _EmptyCatalogClient(),
          subscriptionClient: subClient,
        ),
      );
      await tester.pumpAndSettle();

      await tester.tap(find.text('Profil'));
      await tester.pumpAndSettle();

      await tester.tap(find.text('Abonnement numérique'));
      await tester.pumpAndSettle();

      expect(find.text('Aucun abonnement actif'), findsOneWidget);
      expect(find.text('Abonnement Mensuel'), findsOneWidget);

      await tester.tap(find.text('Souscrire'));
      await tester.pumpAndSettle();

      await tester.enterText(find.byType(CupertinoTextField).first, '5831');
      await tester.pumpAndSettle();

      await tester.tap(find.text('Confirmer la souscription'));
      await tester.pumpAndSettle();

      expect(subClient.lastPlanId, 'plan_bf_monthly');
      expect(subClient.lastMethod, 'wallet');
      expect(find.text('Abonnement activé'), findsOneWidget);

      await tester.tap(find.text('Commencer à lire'));
      await tester.pumpAndSettle();

      expect(find.text('Actif'), findsOneWidget);
      expect(find.textContaining('2027-01-03'), findsOneWidget);
    },
  );

  testWidgets(
    'Étape 6.3 : affiche le délai de grâce et permet la régularisation immédiate par code PIN',
    (tester) async {
      final subClient = _FakeSubscriptionClient(
        initialActive: const UserSubscription(
          id: 'sub_grace_63',
          planId: 'plan_bf_monthly',
          planName: 'Abonnement Mensuel',
          billingPeriod: 'monthly',
          status: 'grace_period',
          autoRenew: true,
          paymentMethod: 'wallet',
          pricePaid: 2500,
          currency: 'XOF',
          startsAt: '2026-11-01 10:00:00',
          endsAt: '2026-12-01 10:00:00',
          graceEndsAt: '2026-12-07 10:00:00',
          inGracePeriod: true,
          daysRemaining: 2,
          lastRenewalError: 'INSUFFICIENT_BALANCE',
        ),
      );
      final authController = AuthController(
        apiClient: _SubAuthClient(),
        tokenStorage: InMemorySecureTokenStorage(),
        biometricService: _NoopBiometric(),
      );
      addTearDown(authController.dispose);
      await authController.login(identifier: 'awa@nrisa.bf', password: 'NrisaSub#2026!');

      await tester.pumpWidget(
        NrisaApp(
          authController: authController,
          autoPromptBiometrics: false,
          catalogClient: _EmptyCatalogClient(),
          subscriptionClient: subClient,
        ),
      );
      await tester.pumpAndSettle();

      await tester.tap(find.text('Profil'));
      await tester.pumpAndSettle();
      await tester.tap(find.text('Abonnement numérique'));
      await tester.pumpAndSettle();

      expect(find.text('Délai de grâce'), findsOneWidget);
      expect(find.textContaining('Solde du portefeuille insuffisant'), findsOneWidget);

      await tester.tap(find.text('Renouveler maintenant'));
      await tester.pumpAndSettle();

      await tester.enterText(find.byType(CupertinoTextField).first, '4927');
      await tester.pumpAndSettle();
      await tester.tap(find.text('Confirmer le renouvellement'));
      await tester.pumpAndSettle();

      expect(subClient.lastRenewedSubId, 'sub_grace_63');
      expect(subClient.lastRenewPin, '4927');
      expect(find.text('Actif'), findsOneWidget);
      expect(find.textContaining('2027-02-03'), findsOneWidget);
    },
  );

  testWidgets(
    'Étape 6.3 : affiche la coupure d’accès lorsque l’abonnement est expiré',
    (tester) async {
      final subClient = _FakeSubscriptionClient(
        initialExpired: const UserSubscription(
          id: 'sub_exp_63',
          planId: 'plan_bf_monthly',
          planName: 'Abonnement Mensuel',
          billingPeriod: 'monthly',
          status: 'expired',
          autoRenew: false,
          paymentMethod: 'wallet',
          pricePaid: 2500,
          currency: 'XOF',
          startsAt: '2026-10-01 10:00:00',
          endsAt: '2026-11-01 10:00:00',
          revokedAt: '2026-11-01 10:00:01',
        ),
      );
      final authController = AuthController(
        apiClient: _SubAuthClient(),
        tokenStorage: InMemorySecureTokenStorage(),
        biometricService: _NoopBiometric(),
      );
      addTearDown(authController.dispose);
      await authController.login(identifier: 'awa@nrisa.bf', password: 'NrisaSub#2026!');

      await tester.pumpWidget(
        NrisaApp(
          authController: authController,
          autoPromptBiometrics: false,
          catalogClient: _EmptyCatalogClient(),
          subscriptionClient: subClient,
        ),
      );
      await tester.pumpAndSettle();

      await tester.tap(find.text('Profil'));
      await tester.pumpAndSettle();
      await tester.tap(find.text('Abonnement numérique'));
      await tester.pumpAndSettle();

      expect(find.text('Abonnement expiré — accès coupé'), findsOneWidget);
      expect(find.text('Expiré'), findsOneWidget);
      expect(find.text('Renouveler maintenant'), findsOneWidget);
    },
  );
}
