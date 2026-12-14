import 'package:flutter/cupertino.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:nrisa_mobile/components/nrisa_button.dart';
import 'package:nrisa_mobile/features/auth/app_integrity_service.dart';
import 'package:nrisa_mobile/features/auth/auth_api_client.dart';
import 'package:nrisa_mobile/features/auth/auth_controller.dart';
import 'package:nrisa_mobile/features/auth/auth_models.dart';
import 'package:nrisa_mobile/features/auth/biometric_auth_service.dart';
import 'package:nrisa_mobile/features/auth/secure_token_storage.dart';
import 'package:nrisa_mobile/features/catalog/catalog_api_client.dart';
import 'package:nrisa_mobile/features/catalog/catalog_models.dart';
import 'package:nrisa_mobile/features/wallet/wallet_api_client.dart';
import 'package:nrisa_mobile/features/wallet/wallet_models.dart';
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

class _ClientAuthClient implements AuthApiClient {
  _ClientAuthClient({this.roles = const ['client']});

  final List<String> roles;

  AuthSession get _session => AuthSession(
        accessToken: 'jwt-wallet-51',
        refreshToken: 'refresh-wallet-51',
        expiresIn: 900,
        user: AuthUser(
          id: 'usr_wallet_51',
          fullName: 'Aminata Client',
          phone: '+22670000051',
          email: 'wallet51@nrisa.bf',
          roles: roles,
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
        phone: '+22670000051',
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

class _FakeWalletClient implements WalletApiClient {
  final List<WalletEntryType?> requestedFilters = [];
  String? lastTopupMethod;
  int? lastTopupAmount;
  String? lastTopupPhone;
  final List<String> submittedIdempotencyKeys = [];
  bool failNextInitiate = false;
  String nextFetchedStatus = 'succeeded';
  String? nextFetchedFailureReason;
  int _balance = 8000;
  bool _hasPin = false;
  int _dailyLimit = 500000;
  int _recentAlertsCount = 0;
  String? lastSetPin;
  int? lastUpdatedDailyLimit;
  final List<WalletOperationStatus?> requestedStatusFilters = [];
  String? lastFetchedReceiptId;
  int? lastWithdrawalAmount;
  String? lastWithdrawalPhone;
  String _topupStatus = 'pending';

  static const _allEntries = [
    WalletLedgerEntry(
      id: 'ldg_1',
      entryType: WalletEntryType.topup,
      direction: 'credit',
      amount: 12000,
      currency: 'XOF',
      referenceType: 'mobile_money',
      referenceId: 'top_001',
      createdAt: '2026-12-03T07:00:00Z',
    ),
    WalletLedgerEntry(
      id: 'ldg_2',
      entryType: WalletEntryType.payment,
      direction: 'debit',
      amount: 4000,
      currency: 'XOF',
      referenceType: 'order',
      referenceId: 'ord_001',
      createdAt: '2026-12-03T07:10:00Z',
    ),
  ];

  @override
  Future<WalletOverview> fetchWallet({required String accessToken}) async {
    return WalletOverview(
      id: 'wlt_51',
      currency: 'XOF',
      status: 'active',
      hasPin: _hasPin,
      dailyLimit: _dailyLimit,
      adminDailyLimit: 500000,
      recentAlertsCount: _recentAlertsCount,
      dailySpent: 4000,
      dailyRemaining: _dailyLimit - 4000,
      balance: _balance,
      totalCredits: 12000,
      totalDebits: 4000,
      entriesCount: 2,
      minTopup: 500,
      minWithdrawal: 2000,
      recentEntries: _allEntries,
    );
  }

  @override
  Future<WalletLedgerPage> fetchLedger({
    required String accessToken,
    WalletEntryType? entryType,
    String? direction,
    int limit = 20,
    int offset = 0,
  }) async {
    requestedFilters.add(entryType);
    final filtered = entryType == null
        ? _allEntries
        : _allEntries.where((e) => e.entryType == entryType).toList();
    return WalletLedgerPage(
      balance: _balance,
      currency: 'XOF',
      entries: filtered,
      total: filtered.length,
      hasMore: false,
    );
  }

  @override
  Future<WalletPaymentMethodsSnapshot> fetchPaymentMethods({required String accessToken}) async {
    return const WalletPaymentMethodsSnapshot(
      countryCode: 'BF',
      currency: 'XOF',
      minTopupAmount: 500,
      defaultPhone: '+22670000051',
      methods: [
        WalletPaymentMethodOption(
          id: 'mobile_money',
          label: 'Mobile Money',
          enabled: true,
          feePercent: 1.5,
          requiresPhone: true,
        ),
        WalletPaymentMethodOption(
          id: 'card',
          label: 'Carte bancaire (page agrégateur)',
          enabled: true,
          feePercent: 2.5,
          requiresPhone: false,
        ),
      ],
    );
  }

  @override
  Future<WalletTopupTransaction> initiateTopup({
    required String accessToken,
    required String method,
    required int amount,
    String? phone,
    String? idempotencyKey,
  }) async {
    if (idempotencyKey != null) {
      submittedIdempotencyKeys.add(idempotencyKey);
    }
    if (failNextInitiate) {
      failNextInitiate = false;
      throw const AuthApiException(
        code: 'NETWORK_TIMEOUT',
        message: 'Le serveur met trop de temps à répondre.',
      );
    }
    lastTopupMethod = method;
    lastTopupAmount = amount;
    lastTopupPhone = phone;
    final fee = ((amount * (method == 'mobile_money' ? 1.5 : 2.5)) / 100).round();
    return WalletTopupTransaction(
      id: 'pay_mob_52',
      paymentMethod: method,
      providerName: 'nrisa_sandbox_aggregator',
      providerReference: 'agg_mm_52001',
      currency: 'XOF',
      amount: amount,
      feeAmount: fee,
      totalCharged: amount + fee,
      status: _topupStatus,
      checkoutUrl: 'https://checkout.sandbox.nrisa.app/pay/agg_mm_52001',
      instructions: 'Validez sur votre téléphone pour confirmer.',
      expiresAt: '2026-12-03T09:00:00Z',
      createdAt: '2026-12-03T08:30:00Z',
    );
  }

  @override
  Future<WalletTopupTransaction> fetchTopup({
    required String accessToken,
    required String topupId,
  }) async {
    _topupStatus = nextFetchedStatus;
    if (nextFetchedStatus == 'succeeded') {
      _balance = 13000;
    }
    return WalletTopupTransaction(
      id: 'pay_mob_52',
      paymentMethod: 'mobile_money',
      providerName: 'nrisa_sandbox_aggregator',
      providerReference: 'agg_mm_52001',
      currency: 'XOF',
      amount: 5000,
      feeAmount: 75,
      totalCharged: 5075,
      status: nextFetchedStatus,
      failureReason: nextFetchedFailureReason,
      expiresAt: '2026-12-03T09:00:00Z',
      createdAt: '2026-12-03T08:30:00Z',
    );
  }

  @override
  Future<void> setPin({
    required String accessToken,
    required String currentPassword,
    required String pin,
    required String confirmPin,
  }) async {
    _hasPin = true;
    lastSetPin = pin;
  }

  @override
  Future<void> changePin({
    required String accessToken,
    required String currentPin,
    required String newPin,
    required String confirmPin,
  }) async {
    lastSetPin = newPin;
  }

  @override
  Future<int> updateDailyLimit({
    required String accessToken,
    required int dailyLimit,
    required String pin,
  }) async {
    _dailyLimit = dailyLimit;
    lastUpdatedDailyLimit = dailyLimit;
    return dailyLimit;
  }

  @override
  Future<List<WalletSecurityAlert>> fetchSecurityAlerts({
    required String accessToken,
    int limit = 20,
  }) async {
    return const [
      WalletSecurityAlert(
        id: 'alrt_1',
        eventType: 'wallet_unusual_operation_alert',
        createdAt: '2026-12-04 13:45:00',
        details: {'amount': 60000},
      ),
    ];
  }

  List<WalletOperationItem> get _allOperations => const [
        WalletOperationItem(
          id: 'ldg_1',
          source: 'ledger',
          receiptNumber: 'NRISA-20261203-00000001',
          entryType: WalletEntryType.topup,
          entryTypeLabel: 'Recharge',
          direction: 'credit',
          amount: 12000,
          feeAmount: 180,
          totalAmount: 12180,
          currency: 'XOF',
          status: WalletOperationStatus.completed,
          statusLabel: 'Confirmée',
          referenceType: 'mobile_money',
          referenceId: 'top_001',
          occurredAt: '2026-12-03 07:00:00',
        ),
        WalletOperationItem(
          id: 'ldg_2',
          source: 'ledger',
          receiptNumber: 'NRISA-20261203-00000002',
          entryType: WalletEntryType.payment,
          entryTypeLabel: 'Paiement',
          direction: 'debit',
          amount: 4000,
          feeAmount: 0,
          totalAmount: 4000,
          currency: 'XOF',
          status: WalletOperationStatus.completed,
          statusLabel: 'Confirmée',
          referenceType: 'order',
          referenceId: 'ord_001',
          occurredAt: '2026-12-03 07:10:00',
        ),
        WalletOperationItem(
          id: 'pay_fail_55',
          source: 'payment_transaction',
          receiptNumber: 'NRISA-20261203-FAIL0055',
          entryType: WalletEntryType.topup,
          entryTypeLabel: 'Recharge',
          direction: 'credit',
          amount: 3000,
          feeAmount: 75,
          totalAmount: 3075,
          currency: 'XOF',
          status: WalletOperationStatus.failed,
          statusLabel: 'Échouée',
          referenceType: 'payment_transaction',
          referenceId: 'pay_fail_55',
          failureReason: 'Carte refusée par la banque',
          occurredAt: '2026-12-03 07:20:00',
        ),
      ];

  @override
  Future<WalletOperationsPage> fetchOperations({
    required String accessToken,
    WalletEntryType? entryType,
    WalletOperationStatus? status,
    String? direction,
    String? query,
    int limit = 20,
    int offset = 0,
  }) async {
    requestedFilters.add(entryType);
    requestedStatusFilters.add(status);
    final filtered = _allOperations.where((op) {
      if (entryType != null && op.entryType != entryType) return false;
      if (status != null && op.status != status) return false;
      return true;
    }).toList();
    return WalletOperationsPage(
      walletId: 'wlt_51',
      currency: 'XOF',
      operations: filtered,
      total: filtered.length,
      hasMore: false,
    );
  }

  @override
  Future<WalletReceipt> fetchReceipt({
    required String accessToken,
    required String operationId,
  }) async {
    lastFetchedReceiptId = operationId;
    final op = _allOperations.firstWhere(
      (o) => o.id == operationId,
      orElse: () => _allOperations.first,
    );
    return WalletReceipt(
      receiptNumber: op.receiptNumber,
      verificationHash: 'ABCDEF0123456789',
      issuedAt: '2026-12-04T14:00:00Z',
      issuerName: 'NRISA',
      countryCode: 'BF',
      holderName: 'Aminata Client',
      holderPhone: '+22670000051',
      walletId: 'wlt_51',
      operation: op,
      balanceAfter: op.status == WalletOperationStatus.completed ? _balance : null,
      printableText: 'REÇU OFFICIEL NRISA ${op.receiptNumber} ABCDEF0123456789',
    );
  }

  @override
  Future<WalletWithdrawalsSnapshot> fetchWithdrawals({
    required String accessToken,
    int limit = 20,
  }) async {
    return const WalletWithdrawalsSnapshot(
      withdrawals: [],
      total: 0,
      minWithdrawalXof: 2000,
      withdrawalDelayHours: 24,
      withdrawalApproval: 'manual',
    );
  }

  @override
  Future<WalletWithdrawalRequest> requestWithdrawal({
    required String accessToken,
    required int amount,
    required String phone,
    required String pin,
    String? operatorName,
    String? idempotencyKey,
  }) async {
    lastWithdrawalAmount = amount;
    lastWithdrawalPhone = phone;
    _balance -= amount;
    return WalletWithdrawalRequest(
      id: 'wdr_mob_56',
      requesterRole: 'seller',
      amount: amount,
      currency: 'XOF',
      destinationPhone: phone,
      approvalMode: 'manual',
      delayHours: 24,
      eligibleAt: '2026-12-05 14:00:00',
      status: 'pending',
      createdAt: '2026-12-04 14:00:00',
    );
  }

  @override
  Future<WalletWithdrawalRequest> cancelWithdrawal({
    required String accessToken,
    required String withdrawalId,
  }) async {
    return const WalletWithdrawalRequest(
      id: 'wdr_mob_56',
      requesterRole: 'seller',
      amount: 3000,
      currency: 'XOF',
      destinationPhone: '+22670000051',
      approvalMode: 'manual',
      delayHours: 24,
      eligibleAt: '2026-12-05 14:00:00',
      status: 'cancelled',
      createdAt: '2026-12-04 14:00:00',
    );
  }
}

void main() {
  testWidgets(
    'Étape 5.1 : client consulte son solde calculé depuis le registre et filtre les mouvements',
    (tester) async {
      final walletClient = _FakeWalletClient();
      final authController = AuthController(
        apiClient: _ClientAuthClient(),
        tokenStorage: InMemorySecureTokenStorage(),
        biometricService: _NoopBiometric(),
      );
      addTearDown(authController.dispose);

      await authController.login(identifier: 'wallet51@nrisa.bf', password: 'NrisaWallet#2026!');

      await tester.pumpWidget(
        NrisaApp(
          authController: authController,
          autoPromptBiometrics: false,
          catalogClient: _EmptyCatalogClient(),
          walletClient: walletClient,
        ),
      );
      await tester.pumpAndSettle();

      await tester.tap(find.text('Portefeuille'));
      await tester.pumpAndSettle();

      expect(find.text('Solde disponible'), findsOneWidget);
      expect(find.text('8 000 XOF'), findsOneWidget);
      expect(find.text('12 000 XOF'), findsOneWidget);
      expect(find.text('4 000 XOF'), findsOneWidget);
      expect(find.text('+12 000 XOF'), findsOneWidget);
      expect(find.text('-4 000 XOF'), findsOneWidget);

      // Filtrer par Paiement
      await tester.tap(find.text('Paiement').first);
      await tester.pumpAndSettle();

      expect(walletClient.requestedFilters.last, WalletEntryType.payment);
      expect(find.text('-4 000 XOF'), findsOneWidget);
      expect(find.text('+12 000 XOF'), findsNothing);
    },
  );

  testWidgets(
    'Étape 5.2 : client initie une recharge Mobile Money, voit les frais et vérifie la confirmation agrégateur',
    (tester) async {
      final walletClient = _FakeWalletClient();
      final authController = AuthController(
        apiClient: _ClientAuthClient(),
        tokenStorage: InMemorySecureTokenStorage(),
        biometricService: _NoopBiometric(),
      );
      addTearDown(authController.dispose);

      await authController.login(identifier: 'wallet51@nrisa.bf', password: 'NrisaWallet#2026!');

      await tester.pumpWidget(
        NrisaApp(
          authController: authController,
          autoPromptBiometrics: false,
          catalogClient: _EmptyCatalogClient(),
          walletClient: walletClient,
        ),
      );
      await tester.pumpAndSettle();

      await tester.tap(find.text('Portefeuille'));
      await tester.pumpAndSettle();

      await tester.tap(find.text('Recharger'));
      await tester.pumpAndSettle();

      expect(find.text('Recharger le portefeuille'), findsOneWidget);
      expect(find.textContaining('Mobile Money (1.5%)'), findsOneWidget);

      final fields = find.byType(CupertinoTextField);
      await tester.enterText(fields.at(0), '5000');
      await tester.pumpAndSettle();

      expect(find.textContaining('75 XOF'), findsOneWidget);
      expect(find.textContaining('5 075 XOF'), findsOneWidget);

      await tester.tap(find.text('Continuer vers l’agrégateur'));
      await tester.pumpAndSettle();

      expect(walletClient.lastTopupMethod, 'mobile_money');
      expect(walletClient.lastTopupAmount, 5000);
      expect(walletClient.lastTopupPhone, '+22670000051');
      expect(find.text('En attente de confirmation agrégateur'), findsOneWidget);
      expect(find.textContaining('agg_mm_52001'), findsOneWidget);

      await tester.tap(find.text('Vérifier la confirmation'));
      await tester.pumpAndSettle();

      expect(find.text('Recharge confirmée'), findsOneWidget);
      await tester.tap(find.widgetWithText(NrisaButton, 'Fermer'));
      await tester.pumpAndSettle();

      expect(find.text('13 000 XOF'), findsOneWidget);
    },
  );

  testWidgets(
    'Étape 5.3 : réutilise la clé d’idempotence sur erreur réseau, affiche le motif d’échec et permet une nouvelle tentative avec nouvelle clé',
    (tester) async {
      final walletClient = _FakeWalletClient()
        ..failNextInitiate = true
        ..nextFetchedStatus = 'failed'
        ..nextFetchedFailureReason = 'Solde Mobile Money insuffisant';
      final authController = AuthController(
        apiClient: _ClientAuthClient(),
        tokenStorage: InMemorySecureTokenStorage(),
        biometricService: _NoopBiometric(),
      );
      addTearDown(authController.dispose);

      await authController.login(identifier: 'wallet51@nrisa.bf', password: 'NrisaWallet#2026!');

      await tester.pumpWidget(
        NrisaApp(
          authController: authController,
          autoPromptBiometrics: false,
          catalogClient: _EmptyCatalogClient(),
          walletClient: walletClient,
        ),
      );
      await tester.pumpAndSettle();

      await tester.tap(find.text('Portefeuille'));
      await tester.pumpAndSettle();

      await tester.tap(find.text('Recharger'));
      await tester.pumpAndSettle();

      final fields = find.byType(CupertinoTextField);
      await tester.enterText(fields.at(0), '5000');
      await tester.pumpAndSettle();

      // 1er essai : timeout réseau
      await tester.tap(find.text('Continuer vers l’agrégateur'));
      await tester.pumpAndSettle();
      expect(find.text('Le serveur met trop de temps à répondre.'), findsOneWidget);

      // 2e essai immédiat sans modifier le formulaire : DOIT réutiliser exactement la même clé d'idempotence
      await tester.tap(find.text('Continuer vers l’agrégateur'));
      await tester.pumpAndSettle();
      expect(walletClient.submittedIdempotencyKeys.length, 2);
      expect(
        walletClient.submittedIdempotencyKeys[0],
        walletClient.submittedIdempotencyKeys[1],
      );

      // Vérification -> échec retourné par l'agrégateur
      await tester.tap(find.text('Vérifier la confirmation'));
      await tester.pumpAndSettle();

      expect(find.text('Paiement échoué'), findsOneWidget);
      expect(find.text('Solde Mobile Money insuffisant'), findsOneWidget);
      expect(find.text('Aucun montant n’a été crédité sur votre portefeuille.'), findsOneWidget);

      // Nouvelle tentative propre -> génère une nouvelle clé d'idempotence distincte
      await tester.tap(find.text('Réessayer une recharge'));
      await tester.pumpAndSettle();

      await tester.tap(find.text('Continuer vers l’agrégateur'));
      await tester.pumpAndSettle();

      expect(walletClient.submittedIdempotencyKeys.length, 3);
      expect(
        walletClient.submittedIdempotencyKeys[2],
        isNot(walletClient.submittedIdempotencyKeys[1]),
      );
    },
  );

  testWidgets(
    'Étape 5.4 : client définit son code PIN, ajuste son plafond journalier et consulte ses alertes sécurité',
    (tester) async {
      final walletClient = _FakeWalletClient().._recentAlertsCount = 1;
      final authController = AuthController(
        apiClient: _ClientAuthClient(),
        tokenStorage: InMemorySecureTokenStorage(),
        biometricService: _NoopBiometric(),
      );
      addTearDown(authController.dispose);

      await authController.login(identifier: 'wallet51@nrisa.bf', password: 'NrisaWallet#2026!');

      await tester.pumpWidget(
        NrisaApp(
          authController: authController,
          autoPromptBiometrics: false,
          catalogClient: _EmptyCatalogClient(),
          walletClient: walletClient,
        ),
      );
      await tester.pumpAndSettle();

      await tester.tap(find.text('Portefeuille'));
      await tester.pumpAndSettle();

      expect(find.text('Protection du portefeuille'), findsOneWidget);
      expect(find.text('PIN non défini'), findsOneWidget);

      // 1. Définir le code PIN
      await tester.tap(find.text('Définir le PIN'));
      await tester.pumpAndSettle();

      final pinFields = find.byType(CupertinoTextField);
      await tester.enterText(pinFields.at(0), 'NrisaWallet#2026!');
      await tester.enterText(pinFields.at(1), '4829');
      await tester.enterText(pinFields.at(2), '4829');
      await tester.pumpAndSettle();

      await tester.tap(find.text('Enregistrer le code PIN'));
      await tester.pumpAndSettle();

      expect(walletClient.lastSetPin, '4829');
      expect(find.text('Code PIN actif'), findsOneWidget);

      // 2. Ajuster le plafond journalier
      await tester.tap(find.text('Plafond'));
      await tester.pumpAndSettle();

      final limitFields = find.byType(CupertinoTextField);
      await tester.enterText(limitFields.at(0), '150000');
      await tester.enterText(limitFields.at(1), '4829');
      await tester.pumpAndSettle();

      await tester.tap(find.text('Valider le plafond'));
      await tester.pumpAndSettle();

      expect(walletClient.lastUpdatedDailyLimit, 150000);
      expect(find.textContaining('150 000 XOF'), findsWidgets);

      // 3. Consulter les alertes de sécurité
      await tester.tap(find.text('Voir les alertes sécurité (1)'));
      await tester.pumpAndSettle();

      expect(find.text('Opération inhabituelle détectée'), findsOneWidget);
    },
  );

  testWidgets(
    'Étape 5.5 : client filtre l’historique par statut et consulte puis copie le reçu officiel d’une opération',
    (tester) async {
      final walletClient = _FakeWalletClient();
      final authController = AuthController(
        apiClient: _ClientAuthClient(),
        tokenStorage: InMemorySecureTokenStorage(),
        biometricService: _NoopBiometric(),
      );
      addTearDown(authController.dispose);

      await authController.login(identifier: 'wallet51@nrisa.bf', password: 'NrisaWallet#2026!');

      await tester.pumpWidget(
        NrisaApp(
          authController: authController,
          autoPromptBiometrics: false,
          catalogClient: _EmptyCatalogClient(),
          walletClient: walletClient,
        ),
      );
      await tester.pumpAndSettle();

      await tester.tap(find.text('Portefeuille'));
      await tester.pumpAndSettle();

      expect(find.text('Historique des opérations'), findsOneWidget);

      // Filtrer sur statut Échouée
      await tester.ensureVisible(find.text('Échouée').first);
      await tester.pumpAndSettle();
      await tester.tap(find.text('Échouée').first);
      await tester.pumpAndSettle();

      expect(walletClient.requestedStatusFilters.last, WalletOperationStatus.failed);
      await tester.ensureVisible(find.text('+3 000 XOF'));
      await tester.pumpAndSettle();
      expect(find.text('+3 000 XOF'), findsOneWidget);

      // Ouvrir le reçu officiel de l'opération échouée
      await tester.tap(find.text('+3 000 XOF'));
      await tester.pumpAndSettle();

      expect(walletClient.lastFetchedReceiptId, 'pay_fail_55');
      expect(find.text('Reçu d’opération'), findsOneWidget);
      expect(find.text('NRISA-20261203-FAIL0055'), findsOneWidget);
      expect(find.text('Carte refusée par la banque'), findsOneWidget);
      expect(find.text('ABCDEF0123456789'), findsOneWidget);
      expect(find.text('Copier le reçu'), findsOneWidget);
    },
  );

  testWidgets(
    'Étape 5.6 : un vendeur accède au retrait Mobile Money avec PIN, contrairement à un simple client',
    (tester) async {
      final walletClient = _FakeWalletClient().._hasPin = true;
      final authController = AuthController(
        apiClient: _ClientAuthClient(roles: const ['client', 'seller']),
        tokenStorage: InMemorySecureTokenStorage(),
        biometricService: _NoopBiometric(),
      );
      addTearDown(authController.dispose);

      await authController.login(identifier: 'wallet51@nrisa.bf', password: 'NrisaWallet#2026!');

      await tester.pumpWidget(
        NrisaApp(
          authController: authController,
          autoPromptBiometrics: false,
          catalogClient: _EmptyCatalogClient(),
          walletClient: walletClient,
        ),
      );
      await tester.pumpAndSettle();

      await tester.tap(find.text('Portefeuille'));
      await tester.pumpAndSettle();

      expect(find.text('Retirer'), findsOneWidget);
      await tester.tap(find.text('Retirer'));
      await tester.pumpAndSettle();

      expect(find.text('Retrait Mobile Money'), findsOneWidget);
      expect(find.textContaining('Délai : 24 h'), findsOneWidget);

      final fields = find.byType(CupertinoTextField);
      await tester.enterText(fields.at(0), '3000');
      await tester.enterText(fields.at(2), '4829');
      await tester.pumpAndSettle();

      await tester.tap(find.text('Demander le retrait'));
      await tester.pumpAndSettle();

      expect(walletClient.lastWithdrawalAmount, 3000);
      expect(walletClient.lastWithdrawalPhone, '+22670000051');
      expect(find.text('Demande de retrait enregistrée'), findsOneWidget);
      expect(find.textContaining('En attente de validation'), findsOneWidget);
    },
  );
}
