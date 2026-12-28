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
import 'package:nrisa_mobile/features/roles/role_request_api_client.dart';
import 'package:nrisa_mobile/features/roles/role_request_models.dart';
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

class _StubAuthClient implements AuthApiClient {
  static const _session = AuthSession(
    accessToken: 'jwt-visitor-upgrade',
    refreshToken: 'refresh-visitor-upgrade',
    expiresIn: 900,
    user: AuthUser(
      id: 'usr_33',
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

class _StubCatalogClient implements CatalogApiClient {
  static const _docs = <CatalogDocumentSummary>[
    CatalogDocumentSummary(
      id: 'doc_ohada',
      title: 'Droit OHADA Pratique',
      shortSummary: 'Résumé court OHADA.',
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
      title: 'Guide Flutter Numérique',
      shortSummary: 'Résumé court Flutter.',
      summaryTruncated: true,
      category: CatalogDocumentCategoryRef(
        id: 'cat_tech',
        slug: 'informatique-tech',
        name: 'Informatique & Tech',
      ),
      docType: CatalogDocumentType.digital,
      priceAmount: 3000,
      currency: 'XOF',
      countryCode: 'BF',
      hasCover: false,
      inStock: true,
      pageCount: 120,
      sellerName: 'Éditions Tech',
      createdAt: '2026-12-02T10:00:00Z',
    ),
  ];

  @override
  Future<List<CatalogCategory>> fetchCategories({
    String? country,
    String? accessToken,
  }) async =>
      const [
        CatalogCategory(
          id: 'cat_droit',
          slug: 'droit-fiscalite',
          name: 'Droit & Fiscalité',
          description: 'Droit',
          iconName: 'scale',
          displayOrder: 1,
          documentCount: 1,
        ),
      ];

  @override
  Future<CatalogPageResult> searchDocuments({
    CatalogSearchFilter filter = const CatalogSearchFilter(),
    String? accessToken,
  }) async {
    final isVisitor = accessToken == null || accessToken.isEmpty;
    return CatalogPageResult(
      documents: _docs,
      total: isVisitor ? 20 : _docs.length,
      visibleTotal: _docs.length,
      limit: filter.limit,
      offset: filter.offset,
      actor: isVisitor ? 'visitor' : 'user',
      visitorLimited: isVisitor,
      summaryMaxChars: 180,
      maxPublicDocuments: 24,
    );
  }

  @override
  Future<CatalogDocumentDetail> fetchDocumentDetail({
    required String documentId,
    String? accessToken,
  }) async {
    final doc = _docs.firstWhere((d) => d.id == documentId);
    final isVisitor = accessToken == null || accessToken.isEmpty;
    return CatalogDocumentDetail(
      id: doc.id,
      accessLevel: isVisitor ? 'visitor_preview' : 'authenticated_full',
      title: doc.title,
      shortSummary: doc.shortSummary,
      fullDescription: isVisitor
          ? null
          : 'Contenu complet débloqué après connexion pour ${doc.title}.',
      category: doc.category,
      docType: doc.docType,
      priceAmount: doc.priceAmount,
      currency: doc.currency,
      countryCode: doc.countryCode,
      hasCover: false,
      inStock: true,
      stockQuantity: isVisitor ? null : 8,
      pageCount: isVisitor ? null : doc.pageCount,
      rightsCertified: true,
      sellerId: 'seller_1',
      sellerName: doc.sellerName,
      requiresAuthForFullText: isVisitor,
      requiresAuthForPurchase: isVisitor,
      createdAt: doc.createdAt,
      updatedAt: doc.createdAt,
    );
  }
}

class _StubRoleClient implements RoleRequestApiClient {
  @override
  Future<RoleRequirementsSnapshot> fetchRequirements({required String accessToken}) async {
    return const RoleRequirementsSnapshot(
      rules: OnboardingRules(
        sellerApproval: 'manual',
        courierApproval: 'manual',
        requiredCourierDocs: ['id_card'],
        maxAttachmentSizeBytes: 5 * 1024 * 1024,
      ),
      activeRoles: ['client'],
      requests: [],
    );
  }

  @override
  Future<RoleRequestAttachment> uploadAttachment({
    required String accessToken,
    required String docType,
    required PickedAttachmentFile file,
  }) async {
    return RoleRequestAttachment(
      id: 'att_1',
      docType: docType,
      fileName: file.fileName,
      mimeType: file.mimeType,
      sizeBytes: file.bytes.length,
    );
  }

  @override
  Future<RoleRequestItem> submitRoleRequest({
    required String accessToken,
    required RoleRequestType role,
    required Map<String, dynamic> payload,
    required List<RoleRequestAttachment> attachments,
  }) async {
    return RoleRequestItem(
      id: 'req_1',
      requestedRole: role,
      status: RoleRequestStatus.pending,
      payload: payload,
      attachments: attachments,
      createdAt: '2026-12-02T20:00:00Z',
    );
  }
}

class _StubPicker implements AttachmentPicker {
  @override
  Future<PickedAttachmentFile?> pickDocument({required String docType}) async {
    return PickedAttachmentFile(
      fileName: 'id.jpg',
      mimeType: 'image/jpeg',
      bytes: Uint8List.fromList([0xff, 0xd8, 0xff]),
    );
  }
}

class _StubWalletClient implements WalletApiClient {
  @override
  Future<WalletOverview> fetchWallet({required String accessToken}) async {
    return const WalletOverview(
      id: 'wlt_stub_1',
      currency: 'XOF',
      status: 'active',
      hasPin: false,
      dailyLimit: 500000,
      dailySpent: 0,
      dailyRemaining: 500000,
      balance: 0,
      totalCredits: 0,
      totalDebits: 0,
      entriesCount: 0,
      minTopup: 500,
      minWithdrawal: 2000,
      recentEntries: [],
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
    return const WalletLedgerPage(
      balance: 0,
      currency: 'XOF',
      entries: [],
      total: 0,
      hasMore: false,
    );
  }

  @override
  Future<WalletPaymentMethodsSnapshot> fetchPaymentMethods({required String accessToken}) async {
    return const WalletPaymentMethodsSnapshot(
      countryCode: 'BF',
      currency: 'XOF',
      minTopupAmount: 500,
      methods: [],
    );
  }

  @override
  Future<WalletTopupTransaction> initiateTopup({
    required String accessToken,
    required String method,
    required int amount,
    String? phone,
    String? idempotencyKey,
  }) {
    throw UnimplementedError();
  }

  @override
  Future<WalletTopupTransaction> fetchTopup({
    required String accessToken,
    required String topupId,
  }) {
    throw UnimplementedError();
  }

  @override
  Future<void> setPin({
    required String accessToken,
    required String currentPassword,
    required String pin,
    required String confirmPin,
  }) async {}

  @override
  Future<void> changePin({
    required String accessToken,
    required String currentPin,
    required String newPin,
    required String confirmPin,
  }) async {}

  @override
  Future<int> updateDailyLimit({
    required String accessToken,
    required int dailyLimit,
    required String pin,
  }) async =>
      dailyLimit;

  @override
  Future<List<WalletSecurityAlert>> fetchSecurityAlerts({
    required String accessToken,
    int limit = 20,
  }) async =>
      const [];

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
    return const WalletOperationsPage(
      walletId: 'wlt_stub_1',
      currency: 'XOF',
      operations: [],
      total: 0,
      hasMore: false,
    );
  }

  @override
  Future<WalletReceipt> fetchReceipt({
    required String accessToken,
    required String operationId,
  }) {
    throw UnimplementedError();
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
  }) {
    throw UnimplementedError();
  }

  @override
  Future<WalletWithdrawalRequest> cancelWithdrawal({
    required String accessToken,
    required String withdrawalId,
  }) {
    throw UnimplementedError();
  }
}

void main() {
  testWidgets(
    'Étape 3.3 : visiteur clique Commander -> feuille modale -> connexion -> reprise automatique sur la fiche complète',
    (tester) async {
      final authController = AuthController(
        apiClient: _StubAuthClient(),
        tokenStorage: InMemorySecureTokenStorage(),
        biometricService: _NoopBiometric(),
      );
      addTearDown(authController.dispose);
      authController.continueAsGuest();

      await tester.pumpWidget(
        NrisaApp(
          authController: authController,
          autoPromptBiometrics: false,
          catalogClient: _StubCatalogClient(),
        ),
      );
      await tester.pumpAndSettle();

      // Ouvrir la fiche du document physique
      await tester.scrollUntilVisible(
        find.text('Droit OHADA Pratique'),
        200,
        scrollable: find.byType(Scrollable).first,
      );
      await tester.pumpAndSettle();
      await tester.tap(find.text('Droit OHADA Pratique'));
      await tester.pumpAndSettle();

      await tester.scrollUntilVisible(
        find.text('Commander ce document'),
        200,
        scrollable: find.byType(Scrollable).last,
      );
      await tester.pumpAndSettle();
      await tester.tap(find.text('Commander ce document'));
      await tester.pumpAndSettle();

      // Feuille modale d'invitation affichée
      expect(find.textContaining('pour commander « Droit OHADA Pratique »'), findsOneWidget);

      // Rester visiteur ferme la feuille et conserve la fiche
      await tester.tap(find.text('Continuer en visiteur'));
      await tester.pumpAndSettle();
      expect(find.text('Fiche document'), findsOneWidget);

      // Ré-ouvrir l'invitation et choisir Se connecter
      await tester.tap(find.text('Commander ce document'));
      await tester.pumpAndSettle();
      await tester.tap(find.text('Se connecter'));
      await tester.pumpAndSettle();

      // Écran Connexion avec bandeau contextuel
      expect(find.text('Connexion'), findsOneWidget);
      expect(
        find.text('Connectez-vous pour commander « Droit OHADA Pratique ».'),
        findsOneWidget,
      );

      // Connexion réussie -> reprise automatique sur la fiche complète du même document !
      final fields = find.byType(CupertinoTextField);
      await tester.enterText(fields.at(0), '+22670000001');
      await tester.enterText(fields.at(1), 'NrisaClient#2026');
      await tester.tap(find.text('Se connecter'));
      await tester.pumpAndSettle();

      expect(find.text('Fiche document'), findsOneWidget);
      expect(find.text('Description complète'), findsOneWidget);
      expect(
        find.textContaining('Contenu complet débloqué après connexion pour Droit OHADA Pratique.'),
        findsOneWidget,
      );
    },
  );

  testWidgets(
    'Étape 3.3 : visiteur clique Lire avec un abonnement -> Créer un compte -> ouvre directement Inscription',
    (tester) async {
      final authController = AuthController(
        apiClient: _StubAuthClient(),
        tokenStorage: InMemorySecureTokenStorage(),
        biometricService: _NoopBiometric(),
      );
      addTearDown(authController.dispose);
      authController.continueAsGuest();

      await tester.pumpWidget(
        NrisaApp(
          authController: authController,
          autoPromptBiometrics: false,
          catalogClient: _StubCatalogClient(),
        ),
      );
      await tester.pumpAndSettle();

      await tester.scrollUntilVisible(
        find.text('Guide Flutter Numérique'),
        200,
        scrollable: find.byType(Scrollable).first,
      );
      await tester.pumpAndSettle();
      await tester.tap(find.text('Guide Flutter Numérique'));
      await tester.pumpAndSettle();

      await tester.scrollUntilVisible(
        find.text('Lire avec un abonnement'),
        200,
        scrollable: find.byType(Scrollable).last,
      );
      await tester.pumpAndSettle();
      await tester.tap(find.text('Lire avec un abonnement'));
      await tester.pumpAndSettle();

      expect(find.textContaining('souscrire un abonnement'), findsOneWidget);
      await tester.tap(find.text('Créer un compte'));
      await tester.pumpAndSettle();

      expect(find.text('Inscription'), findsOneWidget);
    },
  );

  testWidgets(
    'Étape 3.3 : Portefeuille visiteur invite à se connecter puis reprend directement sur Portefeuille',
    (tester) async {
      final authController = AuthController(
        apiClient: _StubAuthClient(),
        tokenStorage: InMemorySecureTokenStorage(),
        biometricService: _NoopBiometric(),
      );
      addTearDown(authController.dispose);
      authController.continueAsGuest();

      await tester.pumpWidget(
        NrisaApp(
          authController: authController,
          autoPromptBiometrics: false,
          catalogClient: _StubCatalogClient(),
          walletClient: _StubWalletClient(),
        ),
      );
      await tester.pumpAndSettle();

      await tester.tap(find.text('Portefeuille'));
      await tester.pumpAndSettle();

      expect(find.text('Portefeuille réservé aux comptes connectés'), findsOneWidget);
      await tester.tap(find.text('Se connecter'));
      await tester.pumpAndSettle();

      expect(find.text('Connectez-vous pour ouvrir votre portefeuille.'), findsOneWidget);

      final fields = find.byType(CupertinoTextField);
      await tester.enterText(fields.at(0), '+22670000001');
      await tester.enterText(fields.at(1), 'NrisaClient#2026');
      await tester.tap(find.text('Se connecter'));
      await tester.pumpAndSettle();

      expect(find.text('Solde disponible'), findsOneWidget);
      expect(find.text('Historique des opérations'), findsOneWidget);
    },
  );

  testWidgets(
    'Étape 3.3 : Profil visiteur -> Devenir vendeur -> invitation -> connexion -> ouvre la demande vendeur',
    (tester) async {
      final authController = AuthController(
        apiClient: _StubAuthClient(),
        tokenStorage: InMemorySecureTokenStorage(),
        biometricService: _NoopBiometric(),
      );
      addTearDown(authController.dispose);
      authController.continueAsGuest();

      await tester.pumpWidget(
        NrisaApp(
          authController: authController,
          autoPromptBiometrics: false,
          catalogClient: _StubCatalogClient(),
          roleRequestClient: _StubRoleClient(),
          attachmentPicker: _StubPicker(),
        ),
      );
      await tester.pumpAndSettle();

      await tester.tap(find.text('Profil'));
      await tester.pumpAndSettle();

      await tester.tap(find.text('Devenir vendeur'));
      await tester.pumpAndSettle();

      expect(find.textContaining('soumettre votre demande de vendeur'), findsOneWidget);
      await tester.tap(find.text('Se connecter').last);
      await tester.pumpAndSettle();

      expect(
        find.text('Connectez-vous pour envoyer votre demande « Devenir vendeur ».'),
        findsOneWidget,
      );

      final fields = find.byType(CupertinoTextField);
      await tester.enterText(fields.at(0), '+22670000001');
      await tester.enterText(fields.at(1), 'NrisaClient#2026');
      await tester.tap(find.text('Se connecter'));
      await tester.pumpAndSettle();

      expect(find.text('Envoyer ma demande'), findsOneWidget);
    },
  );
}
