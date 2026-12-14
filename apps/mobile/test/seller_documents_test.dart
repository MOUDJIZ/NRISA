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
import 'package:nrisa_mobile/features/seller/seller_document_api_client.dart';
import 'package:nrisa_mobile/features/seller/seller_document_models.dart';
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
    accessToken: 'jwt-seller-41',
    refreshToken: 'refresh-seller-41',
    expiresIn: 900,
    user: AuthUser(
      id: 'usr_seller_41',
      fullName: 'Librairie Ouaga',
      phone: '+22670000002',
      email: 'vendeur@nrisa.bf',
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
        phone: '+22670000002',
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

class _FakeCoverPicker implements CoverImagePicker {
  @override
  Future<PickedCoverImage?> pickCoverImage() async {
    return PickedCoverImage(
      fileName: 'couverture_ohada.jpg',
      mimeType: 'image/jpeg',
      bytes: Uint8List.fromList([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]),
    );
  }
}

class _FakeDigitalFilePicker implements DigitalFilePicker {
  _FakeDigitalFilePicker({this.nextFile});

  PickedDigitalFile? nextFile;

  @override
  Future<PickedDigitalFile?> pickPdfFile() async {
    return nextFile ??
        PickedDigitalFile(
          fileName: 'manuel_flutter.pdf',
          mimeType: 'application/pdf',
          bytes: Uint8List.fromList('%PDF-1.7\n1 0 obj << /Type /Page >> endobj\n%%EOF\n'.codeUnits),
        );
  }
}

class _FakeSellerDocumentClient implements SellerDocumentApiClient {
  final List<SellerDocumentItem> _docs = [];
  int coverUploadCount = 0;
  int pdfUploadCount = 0;
  int pdfDeleteCount = 0;

  static const _config = SellerPublishingConfig(
    allowPhysical: true,
    allowDigital: true,
    requireDocumentApproval: true,
    maxCoverSizeBytes: 3 * 1024 * 1024,
    countries: [SellerCountryOption(code: 'BF', currency: 'XOF')],
    categories: [
      CatalogCategory(
        id: 'cat_droit',
        slug: 'droit-fiscalite',
        name: 'Droit & Fiscalité',
        description: 'Codes et textes OHADA',
        iconName: 'scale',
        displayOrder: 1,
        documentCount: 0,
      ),
      CatalogCategory(
        id: 'cat_tech',
        slug: 'informatique-tech',
        name: 'Informatique & Tech',
        description: 'Développement et cloud',
        iconName: 'laptop',
        displayOrder: 2,
        documentCount: 0,
      ),
    ],
  );

  @override
  Future<SellerPublishingConfig> fetchConfig({required String accessToken}) async => _config;

  @override
  Future<SellerDocumentsPage> listDocuments({
    required String accessToken,
    SellerDocumentStatus? status,
  }) async {
    final filtered = status == null
        ? _docs
        : _docs.where((d) => d.validationStatus == status).toList();
    return SellerDocumentsPage(
      documents: List<SellerDocumentItem>.from(filtered),
      total: filtered.length,
      hasMore: false,
      countsByStatus: {
        'pending': _docs.where((d) => d.validationStatus == SellerDocumentStatus.pending).length,
        'approved': _docs.where((d) => d.validationStatus == SellerDocumentStatus.approved).length,
        'rejected': _docs.where((d) => d.validationStatus == SellerDocumentStatus.rejected).length,
        'withdrawn': 0,
      },
    );
  }

  @override
  Future<SellerDocumentItem> createDocument({
    required String accessToken,
    required SellerDocumentDraft draft,
  }) async {
    final cat = _config.categories.firstWhere((c) => c.id == draft.categoryId);
    final created = SellerDocumentItem(
      id: 'doc_${_docs.length + 1}',
      title: draft.title,
      shortSummary: draft.shortSummary,
      fullDescription: draft.fullDescription,
      category: CatalogDocumentCategoryRef(id: cat.id, slug: cat.slug, name: cat.name),
      docType: draft.docType,
      priceAmount: draft.priceAmount,
      currency: 'XOF',
      countryCode: draft.countryCode,
      hasCover: false,
      stockQuantity: draft.stockQuantity,
      validationStatus: SellerDocumentStatus.pending,
      rightsCertified: draft.rightsCertified,
      createdAt: '2026-12-03T03:00:00Z',
      updatedAt: '2026-12-03T03:00:00Z',
    );
    _docs.add(created);
    return created;
  }

  @override
  Future<SellerDocumentItem> updateDocument({
    required String accessToken,
    required String documentId,
    required SellerDocumentDraft draft,
  }) async {
    final idx = _docs.indexWhere((d) => d.id == documentId);
    final cat = _config.categories.firstWhere((c) => c.id == draft.categoryId);
    final updated = SellerDocumentItem(
      id: documentId,
      title: draft.title,
      shortSummary: draft.shortSummary,
      fullDescription: draft.fullDescription,
      category: CatalogDocumentCategoryRef(id: cat.id, slug: cat.slug, name: cat.name),
      docType: draft.docType,
      priceAmount: draft.priceAmount,
      currency: 'XOF',
      countryCode: draft.countryCode,
      hasCover: _docs[idx].hasCover,
      coverUrl: _docs[idx].coverUrl,
      stockQuantity: draft.stockQuantity,
      validationStatus: _docs[idx].validationStatus,
      rightsCertified: draft.rightsCertified,
      createdAt: _docs[idx].createdAt,
      updatedAt: '2026-12-03T03:05:00Z',
    );
    _docs[idx] = updated;
    return updated;
  }

  @override
  Future<SellerDocumentItem> uploadCover({
    required String accessToken,
    required String documentId,
    required PickedCoverImage image,
  }) async {
    coverUploadCount += 1;
    final idx = _docs.indexWhere((d) => d.id == documentId);
    final prev = _docs[idx];
    final withCover = SellerDocumentItem(
      id: prev.id,
      title: prev.title,
      shortSummary: prev.shortSummary,
      fullDescription: prev.fullDescription,
      category: prev.category,
      docType: prev.docType,
      priceAmount: prev.priceAmount,
      currency: prev.currency,
      countryCode: prev.countryCode,
      hasCover: true,
      coverUrl: '/v1/seller/documents/$documentId/cover',
      stockQuantity: prev.stockQuantity,
      validationStatus: prev.validationStatus,
      rightsCertified: prev.rightsCertified,
      createdAt: prev.createdAt,
      updatedAt: '2026-12-03T03:02:00Z',
    );
    _docs[idx] = withCover;
    return withCover;
  }

  @override
  Future<SellerDocumentItem> uploadDigitalFile({
    required String accessToken,
    required String documentId,
    required PickedDigitalFile file,
    int? pageCount,
  }) async {
    pdfUploadCount += 1;
    final idx = _docs.indexWhere((d) => d.id == documentId);
    final prev = _docs[idx];
    final withFile = SellerDocumentItem(
      id: prev.id,
      title: prev.title,
      shortSummary: prev.shortSummary,
      fullDescription: prev.fullDescription,
      category: prev.category,
      docType: prev.docType,
      priceAmount: prev.priceAmount,
      currency: prev.currency,
      countryCode: prev.countryCode,
      hasCover: prev.hasCover,
      coverUrl: prev.coverUrl,
      stockQuantity: prev.stockQuantity,
      validationStatus: prev.validationStatus,
      rightsCertified: prev.rightsCertified,
      digitalFile: SellerDigitalFileInfo(
        id: 'file_1',
        mimeType: 'application/pdf',
        fileSizeBytes: file.bytes.length,
        pageCount: pageCount ?? 24,
        sha256Checksum: 'a' * 64,
        uploadedAt: '2026-12-03T04:00:00Z',
      ),
      createdAt: prev.createdAt,
      updatedAt: '2026-12-03T04:00:00Z',
    );
    _docs[idx] = withFile;
    return withFile;
  }

  @override
  Future<SellerDocumentItem> deleteDigitalFile({
    required String accessToken,
    required String documentId,
  }) async {
    pdfDeleteCount += 1;
    final idx = _docs.indexWhere((d) => d.id == documentId);
    final prev = _docs[idx];
    final withoutFile = SellerDocumentItem(
      id: prev.id,
      title: prev.title,
      shortSummary: prev.shortSummary,
      fullDescription: prev.fullDescription,
      category: prev.category,
      docType: prev.docType,
      priceAmount: prev.priceAmount,
      currency: prev.currency,
      countryCode: prev.countryCode,
      hasCover: prev.hasCover,
      coverUrl: prev.coverUrl,
      stockQuantity: prev.stockQuantity,
      validationStatus: SellerDocumentStatus.pending,
      rightsCertified: prev.rightsCertified,
      digitalFile: null,
      createdAt: prev.createdAt,
      updatedAt: '2026-12-03T04:01:00Z',
    );
    _docs[idx] = withoutFile;
    return withoutFile;
  }
}

void main() {
  testWidgets(
    'Étape 4.1 : vendeur ajoute un document avec couverture puis le modifie depuis Espace vendeur',
    (tester) async {
      final sellerClient = _FakeSellerDocumentClient();
      final authController = AuthController(
        apiClient: _SellerAuthClient(),
        tokenStorage: InMemorySecureTokenStorage(),
        biometricService: _NoopBiometric(),
      );
      addTearDown(authController.dispose);

      await authController.login(identifier: 'vendeur@nrisa.bf', password: 'NrisaSeller#2026!');

      await tester.pumpWidget(
        NrisaApp(
          authController: authController,
          autoPromptBiometrics: false,
          catalogClient: _EmptyCatalogClient(),
          sellerDocumentClient: sellerClient,
          coverImagePicker: _FakeCoverPicker(),
        ),
      );
      await tester.pumpAndSettle();

      // Ouvrir Profil -> Espace vendeur · Mes documents
      await tester.tap(find.text('Profil'));
      await tester.pumpAndSettle();
      expect(find.text('Espace vendeur · Mes documents'), findsOneWidget);

      await tester.tap(find.text('Espace vendeur · Mes documents'));
      await tester.pumpAndSettle();

      expect(find.text('Mes documents'), findsOneWidget);
      expect(find.text('Ajouter un document'), findsOneWidget);

      // 1. Créer un nouveau document physique avec couverture
      await tester.tap(find.text('Ajouter un document'));
      await tester.pumpAndSettle();

      expect(find.text('Nouveau document'), findsOneWidget);

      await tester.tap(find.text('Choisir une couverture'));
      await tester.pumpAndSettle();
      expect(find.text('couverture_ohada.jpg'), findsOneWidget);

      final fields = find.byType(CupertinoTextField);
      await tester.enterText(fields.at(0), 'Guide OHADA Complet');
      await tester.enterText(
        fields.at(1),
        'Résumé court clair et structuré sur les actes uniformes OHADA.',
      );
      await tester.enterText(
        fields.at(2),
        'Description complète détaillée avec cas pratiques et jurisprudence commentée.',
      );

      final editorScrollable = find
          .descendant(
            of: find.byType(ListView),
            matching: find.byType(Scrollable),
          )
          .first;

      await tester.scrollUntilVisible(
        find.text('Publier le document'),
        250,
        scrollable: editorScrollable,
      );
      await tester.pumpAndSettle();

      final bottomFields = find.byType(CupertinoTextField);
      await tester.enterText(bottomFields.at(bottomFields.evaluate().length - 2), '5500');
      await tester.enterText(bottomFields.at(bottomFields.evaluate().length - 1), '12');

      // Certifier les droits d'auteur
      await tester.tap(find.byType(CupertinoSwitch));
      await tester.pumpAndSettle();

      await tester.tap(find.text('Publier le document'));
      await tester.pumpAndSettle();

      expect(sellerClient.coverUploadCount, 1);
      expect(find.text('Guide OHADA Complet'), findsOneWidget);
      expect(find.text('5 500 XOF'), findsOneWidget);
      expect(find.text('Physique · Stock : 12'), findsOneWidget);
      expect(find.text('En attente'), findsOneWidget);

      // 2. Modifier le document existant (prix + stock)
      await tester.tap(find.text('Guide OHADA Complet'));
      await tester.pumpAndSettle();
      expect(find.text('Modifier le document'), findsOneWidget);

      await tester.scrollUntilVisible(
        find.text('Enregistrer les modifications'),
        250,
        scrollable: find
            .descendant(
              of: find.byType(ListView),
              matching: find.byType(Scrollable),
            )
            .first,
      );
      await tester.pumpAndSettle();

      final editFields = find.byType(CupertinoTextField);
      await tester.enterText(editFields.at(editFields.evaluate().length - 2), '6000');
      await tester.enterText(editFields.at(editFields.evaluate().length - 1), '20');

      await tester.tap(find.text('Enregistrer les modifications'));
      await tester.pumpAndSettle();

      expect(find.text('6 000 XOF'), findsOneWidget);
      expect(find.text('Physique · Stock : 20'), findsOneWidget);
    },
  );

  testWidgets(
    'Étape 4.2 : vendeur téléverse un fichier PDF sécurisé, rejette un faux format et peut le supprimer',
    (tester) async {
      final sellerClient = _FakeSellerDocumentClient();
      final pdfPicker = _FakeDigitalFilePicker(
        nextFile: PickedDigitalFile(
          fileName: 'faux.txt',
          mimeType: 'text/plain',
          bytes: Uint8List.fromList('pas un pdf'.codeUnits),
        ),
      );
      final authController = AuthController(
        apiClient: _SellerAuthClient(),
        tokenStorage: InMemorySecureTokenStorage(),
        biometricService: _NoopBiometric(),
      );
      addTearDown(authController.dispose);

      await authController.login(identifier: 'vendeur@nrisa.bf', password: 'NrisaSeller#2026!');

      await tester.pumpWidget(
        NrisaApp(
          authController: authController,
          autoPromptBiometrics: false,
          catalogClient: _EmptyCatalogClient(),
          sellerDocumentClient: sellerClient,
          coverImagePicker: _FakeCoverPicker(),
          digitalFilePicker: pdfPicker,
        ),
      );
      await tester.pumpAndSettle();

      await tester.tap(find.text('Profil'));
      await tester.pumpAndSettle();
      await tester.tap(find.text('Espace vendeur · Mes documents'));
      await tester.pumpAndSettle();
      await tester.tap(find.text('Ajouter un document'));
      await tester.pumpAndSettle();

      // Basculer sur Numérique
      await tester.tap(find.text('Numérique'));
      await tester.pumpAndSettle();

      final fields = find.byType(CupertinoTextField);
      await tester.enterText(fields.at(0), 'Manuel Flutter PDF');
      await tester.enterText(fields.at(1), 'Cours complet numérique sur Flutter Cupertino.');
      await tester.enterText(
        fields.at(2),
        'Guide approfondi avec architecture, tests automatisés et sécurité mobile.',
      );

      final editorScrollable = find
          .descendant(of: find.byType(ListView), matching: find.byType(Scrollable))
          .first;

      await tester.scrollUntilVisible(
        find.text('Publier le document'),
        250,
        scrollable: editorScrollable,
      );
      await tester.pumpAndSettle();

      // Saisir le prix
      final priceField = find.byType(CupertinoTextField).last;
      await tester.enterText(priceField, '3500');

      // 1. Tentative avec faux fichier non-PDF -> rejet immédiat côté client
      await tester.tap(find.text('Choisir un fichier PDF'));
      await tester.pumpAndSettle();

      await tester.scrollUntilVisible(
        find.text('Seuls les fichiers PDF valides sont acceptés.'),
        -300,
        scrollable: editorScrollable,
      );
      await tester.pumpAndSettle();
      expect(find.text('Seuls les fichiers PDF valides sont acceptés.'), findsOneWidget);

      // 2. Sélection d'un vrai PDF -> envoi lors de la publication
      pdfPicker.nextFile = null;
      await tester.scrollUntilVisible(
        find.text('Publier le document'),
        300,
        scrollable: editorScrollable,
      );
      await tester.pumpAndSettle();

      await tester.tap(find.text('Choisir un fichier PDF'));
      await tester.pumpAndSettle();
      expect(find.textContaining('manuel_flutter.pdf'), findsOneWidget);

      await tester.tap(find.byType(CupertinoSwitch));
      await tester.pumpAndSettle();
      await tester.tap(find.text('Publier le document'));
      await tester.pumpAndSettle();

      expect(sellerClient.pdfUploadCount, 1);
      expect(find.text('Manuel Flutter PDF'), findsOneWidget);
      expect(find.text('Numérique · 24 p.'), findsOneWidget);

      // 3. Ouvrir le document et supprimer le PDF enregistré
      await tester.tap(find.text('Manuel Flutter PDF'));
      await tester.pumpAndSettle();
      await tester.scrollUntilVisible(
        find.text('Supprimer'),
        250,
        scrollable: find
            .descendant(of: find.byType(ListView), matching: find.byType(Scrollable))
            .first,
      );
      await tester.pumpAndSettle();
      await tester.tap(find.text('Supprimer'));
      await tester.pumpAndSettle();

      expect(sellerClient.pdfDeleteCount, 1);
      expect(find.text('Choisir un fichier PDF'), findsOneWidget);
    },
  );
}
