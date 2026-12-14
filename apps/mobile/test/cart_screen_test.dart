import 'package:flutter/cupertino.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:nrisa_mobile/features/auth/app_integrity_service.dart';
import 'package:nrisa_mobile/features/auth/auth_api_client.dart';
import 'package:nrisa_mobile/features/auth/auth_controller.dart';
import 'package:nrisa_mobile/features/auth/auth_models.dart';
import 'package:nrisa_mobile/features/auth/biometric_auth_service.dart';
import 'package:nrisa_mobile/features/auth/secure_token_storage.dart';
import 'package:nrisa_mobile/features/cart/cart_api_client.dart';
import 'package:nrisa_mobile/features/cart/cart_controller.dart';
import 'package:nrisa_mobile/features/cart/cart_models.dart';
import 'package:nrisa_mobile/features/catalog/catalog_api_client.dart';
import 'package:nrisa_mobile/features/catalog/catalog_controller.dart';
import 'package:nrisa_mobile/features/catalog/catalog_models.dart';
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
    accessToken: 'jwt-cart-test',
    refreshToken: 'refresh-cart-test',
    expiresIn: 900,
    user: AuthUser(
      id: 'usr_buyer_cart',
      fullName: 'Moussa Kabore',
      phone: '+22670000202',
      email: 'moussa@nrisa.bf',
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
        phone: '+22670000202',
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
  }) async =>
      const CatalogDocumentDetail(
        id: 'doc_ohada',
        accessLevel: 'authenticated_full',
        title: 'Droit OHADA Pratique',
        shortSummary: 'Manuel complet OHADA.',
        fullDescription: 'Description détaillée OHADA.',
        category: CatalogDocumentCategoryRef(id: 'c1', slug: 'droit', name: 'Droit'),
        docType: CatalogDocumentType.physical,
        priceAmount: 5000,
        currency: 'XOF',
        countryCode: 'BF',
        hasCover: false,
        inStock: true,
        stockQuantity: 10,
        rightsCertified: true,
        sellerId: 'usr_seller',
        sellerName: 'Librairie Ouaga',
        requiresAuthForFullText: false,
        requiresAuthForPurchase: false,
        createdAt: '2026-12-01T10:00:00Z',
        updatedAt: '2026-12-01T10:00:00Z',
      );
}

class _FakeSocialApi implements DocumentSocialApiClient {
  @override
  Future<FavoriteToggleResult> addFavorite({
    required String documentId,
    required String accessToken,
  }) async =>
      FavoriteToggleResult(documentId: documentId, isFavorite: true, favoritesCount: 1);

  @override
  Future<FavoriteToggleResult> removeFavorite({
    required String documentId,
    required String accessToken,
  }) async =>
      FavoriteToggleResult(documentId: documentId, isFavorite: false, favoritesCount: 0);

  @override
  Future<DocumentReviewsPage> fetchReviews({
    required String documentId,
    String? accessToken,
    int limit = 20,
    int offset = 0,
  }) async =>
      const DocumentReviewsPage(
        summary: DocumentReviewsSummary(),
        reviews: [],
        total: 0,
        limit: 20,
        offset: 0,
        hasMore: false,
      );

  @override
  Future<UpsertReviewResult> upsertMyReview({
    required String documentId,
    required String accessToken,
    required int rating,
    required String comment,
  }) async =>
      throw UnimplementedError();

  @override
  Future<DocumentReviewsSummary> deleteMyReview({
    required String documentId,
    required String accessToken,
  }) async =>
      const DocumentReviewsSummary();
}

class _FakeCartApi implements CartApiClient {
  int _qty = 0;
  int checkoutCalls = 0;

  CartView _buildCart() {
    if (_qty <= 0) {
      return const CartView(deliveryAddressId: 'addr_default');
    }
    final subtotal = 5000 * _qty;
    const delivery = 1000;
    final total = subtotal + delivery;
    return CartView(
      deliveryAddressId: 'addr_default',
      items: [
        CartItem(
          id: 'crt_1',
          documentId: 'doc_ohada',
          title: 'Droit OHADA Pratique',
          sellerId: 'usr_seller',
          sellerName: 'Librairie Ouaga',
          categoryName: 'Droit',
          hasCover: false,
          unitPrice: 5000,
          currency: 'XOF',
          countryCode: 'BF',
          quantity: _qty,
          lineSubtotal: subtotal,
          estimatedLineDeliveryFee: delivery,
          stockQuantity: 10,
          available: true,
          updatedAt: '2026-12-14 16:30:00',
        ),
      ],
      summary: CartSummary(
        distinctDocumentsCount: 1,
        totalQuantity: _qty,
        availableItemsCount: 1,
        hasUnavailableItems: false,
        subtotalAmount: subtotal,
        estimatedDeliveryFee: delivery,
        deliveryFeeEstimatedWithoutAddress: false,
        estimatedTotalAmount: total,
        currency: 'XOF',
      ),
      paymentMethods: [
        CartPaymentMethodOption(
          method: 'wallet',
          enabled: true,
          feePercent: 0,
          feeAmount: 0,
          totalCharged: total,
        ),
      ],
    );
  }

  @override
  Future<CartView> fetchCart({
    required String accessToken,
    String? deliveryAddressId,
  }) async =>
      _buildCart();

  @override
  Future<CartView> upsertItem({
    required String accessToken,
    required String documentId,
    required int quantity,
  }) async {
    _qty = quantity;
    return _buildCart();
  }

  @override
  Future<CartView> removeItem({
    required String accessToken,
    required String documentId,
  }) async {
    _qty = 0;
    return _buildCart();
  }

  @override
  Future<CartView> clearCart({required String accessToken}) async {
    _qty = 0;
    return _buildCart();
  }

  @override
  Future<CartCheckoutResult> checkout({
    required String accessToken,
    required String paymentMethod,
    required String deliveryAddressId,
    required String idempotencyKey,
    String? pin,
    String? phone,
  }) async {
    checkoutCalls += 1;
    final subtotal = 5000 * _qty;
    const delivery = 1000;
    final total = subtotal + delivery;
    _qty = 0;
    return CartCheckoutResult(
      orders: [
        CartCheckoutOrderItem(
          orderId: 'ord_cart_1',
          documentTitle: 'Droit OHADA Pratique',
          paid: true,
          status: 'paid',
          totalCharged: total,
          handoffCode: '4829',
        ),
      ],
      paidCount: 1,
      pendingPaymentCount: 0,
      subtotalAmount: subtotal,
      deliveryFeeAmount: delivery,
      totalCharged: total,
      currency: 'XOF',
      cart: _buildCart(),
    );
  }
}

void main() {
  testWidgets(
      'Étape 4 : ajout au panier depuis la fiche, récapitulatif Panier (sous-total, livraison, total) et paiement',
      (tester) async {
    final auth = AuthController(
      apiClient: _StubAuthApi(),
      tokenStorage: InMemorySecureTokenStorage(),
      biometricService: _StubBiometric(),
    );
    addTearDown(auth.dispose);
    await auth.login(identifier: 'moussa@nrisa.bf', password: 'Password#2026');

    final cartApi = _FakeCartApi();
    final cartController = CartController(authController: auth, apiClient: cartApi);
    addTearDown(cartController.dispose);

    final catalogController = CatalogController(
      apiClient: _FakeCatalogApi(),
      authController: auth,
      socialApiClient: _FakeSocialApi(),
    );
    addTearDown(catalogController.dispose);

    await tester.pumpWidget(
      NrisaCartScope(
        controller: cartController,
        child: CupertinoApp(
          home: DocumentDetailScreen(
            documentId: 'doc_ohada',
            catalogController: catalogController,
            authController: auth,
            socialApiClient: _FakeSocialApi(),
          ),
        ),
      ),
    );
    await tester.pumpAndSettle();

    // Sélectionner quantité 2 puis Ajouter au panier
    await tester.scrollUntilVisible(find.text('Ajouter au panier'), 200);
    await tester.tap(find.bySemanticsLabel('Augmenter la quantité'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Ajouter au panier'));
    await tester.pumpAndSettle();

    expect(cartController.totalQuantity, 2);
    expect(find.text('2 exemplaire(s) ajouté(s) au panier.'), findsOneWidget);

    // Ouvrir la page Panier
    await tester.tap(find.text('Voir le panier'));
    await tester.pumpAndSettle();

    expect(find.text('Mon panier'), findsOneWidget);
    expect(find.text('1 doc. (2 ex.)'), findsOneWidget);
    expect(find.text('10 000 XOF'), findsWidgets);
    expect(find.text('1 000 XOF'), findsOneWidget);
    expect(find.text('11 000 XOF'), findsOneWidget);

    // Augmenter quantité à 3 dans le panier
    await tester.tap(find.bySemanticsLabel('Augmenter quantité Droit OHADA Pratique'));
    await tester.pumpAndSettle();
    expect(find.text('1 doc. (3 ex.)'), findsOneWidget);
    expect(find.text('16 000 XOF'), findsOneWidget);

    // Saisir le code PIN et valider la commande
    final cartVerticalScroll = find
        .byWidgetPredicate((w) => w is Scrollable && w.axisDirection == AxisDirection.down)
        .last;
    await tester.scrollUntilVisible(
      find.text('Passer à la commande (16 000 XOF)'),
      200,
      scrollable: cartVerticalScroll,
    );
    await tester.enterText(find.byType(CupertinoTextField), '246810');
    await tester.tap(find.text('Passer à la commande (16 000 XOF)'));
    await tester.pumpAndSettle();

    expect(cartApi.checkoutCalls, 1);
    expect(find.text('Commande confirmée !'), findsOneWidget);
    expect(find.text('Code de remise livreur : 4829'), findsOneWidget);
    expect(cartController.totalQuantity, 0);
  });
}
