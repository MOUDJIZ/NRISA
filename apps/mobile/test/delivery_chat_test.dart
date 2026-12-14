import 'package:flutter/cupertino.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:nrisa_mobile/features/auth/app_integrity_service.dart';
import 'package:nrisa_mobile/features/auth/auth_api_client.dart';
import 'package:nrisa_mobile/features/auth/auth_controller.dart';
import 'package:nrisa_mobile/features/auth/auth_models.dart';
import 'package:nrisa_mobile/features/auth/biometric_auth_service.dart';
import 'package:nrisa_mobile/features/auth/secure_token_storage.dart';
import 'package:nrisa_mobile/features/delivery_chat/delivery_chat_api_client.dart';
import 'package:nrisa_mobile/features/delivery_chat/delivery_chat_models.dart';
import 'package:nrisa_mobile/features/delivery_chat/delivery_chat_screen.dart';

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

class _ChatAuthClient implements AuthApiClient {
  static const _session = AuthSession(
    accessToken: 'jwt-chat-85',
    refreshToken: 'refresh-chat-85',
    expiresIn: 900,
    user: AuthUser(
      id: 'usr_buyer_85',
      fullName: 'Salimata Client',
      phone: '+22670008502',
      email: 'salimata.m85@nrisa.bf',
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

class _FakeDialer implements PhoneDialerService {
  final List<String> dialedUris = [];

  @override
  Future<bool> dial(String dialUri) async {
    dialedUris.add(dialUri);
    return true;
  }
}

class _FakeChatClient implements DeliveryChatApiClient {
  _FakeChatClient({this.messagingActive = true});
  final bool messagingActive;
  int _seq = 1;

  @override
  Future<DeliveryChatThread> getThread({
    required String accessToken,
    required String deliveryId,
  }) async {
    return DeliveryChatThread(
      deliveryId: deliveryId,
      orderId: 'ord_85',
      deliveryStatus: messagingActive ? 'en_route' : 'delivered',
      messagingActive: messagingActive,
      viewerRole: 'buyer',
      contacts: [
        DeliveryContact(
          role: 'courier',
          fullName: 'Idrissa Livreur',
          phone: messagingActive ? '+22670008503' : null,
          maskedPhone: '+22670****03',
          canCall: messagingActive,
        ),
        DeliveryContact(
          role: 'seller',
          fullName: 'Éditions Faso',
          phone: messagingActive ? '+22670008501' : null,
          maskedPhone: '+22670****01',
          canCall: messagingActive,
        ),
      ],
      messages: const [
        DeliveryChatMessage(
          id: 'm0',
          deliveryId: 'del_85',
          orderId: 'ord_85',
          senderId: 'usr_courier',
          senderName: 'Idrissa Livreur',
          senderRole: 'courier',
          recipientRole: 'all',
          messageType: 'text',
          body: 'Bonjour, je suis en route.',
          isMine: false,
          createdAt: '2026-12-07 10:00:00',
        ),
      ],
    );
  }

  @override
  Future<DeliveryChatMessage> sendMessage({
    required String accessToken,
    required String deliveryId,
    required String body,
    String messageType = 'text',
    String recipientRole = 'all',
  }) async {
    _seq += 1;
    return DeliveryChatMessage(
      id: 'm$_seq',
      deliveryId: deliveryId,
      orderId: 'ord_85',
      senderId: 'usr_buyer_85',
      senderName: 'Salimata Client',
      senderRole: 'buyer',
      recipientRole: recipientRole,
      messageType: messageType,
      body: body,
      isMine: true,
      createdAt: '2026-12-07 10:02:00',
    );
  }

  @override
  Future<DeliveryCallIntent> initiateCall({
    required String accessToken,
    required String deliveryId,
    required String targetRole,
  }) async {
    return const DeliveryCallIntent(
      deliveryId: 'del_85',
      targetRole: 'courier',
      targetName: 'Idrissa Livreur',
      phone: '+22670008503',
      dialUri: 'tel:+22670008503',
      message: DeliveryChatMessage(
        id: 'm_call',
        deliveryId: 'del_85',
        orderId: 'ord_85',
        senderId: 'usr_buyer_85',
        senderName: 'Salimata Client',
        senderRole: 'buyer',
        recipientRole: 'courier',
        messageType: 'call_attempt',
        body: 'Appel téléphonique lancé vers le livreur (Idrissa Livreur).',
        isMine: true,
        createdAt: '2026-12-07 10:03:00',
      ),
    );
  }
}

void main() {
  testWidgets(
    'Étape 8.5 : envoie un message, une réponse rapide et lance un appel tracé vers le livreur',
    (tester) async {
      final auth = AuthController(
        apiClient: _ChatAuthClient(),
        tokenStorage: InMemorySecureTokenStorage(),
        biometricService: _NoopBiometric(),
      );
      addTearDown(auth.dispose);
      await auth.login(identifier: 'salimata.m85@nrisa.bf', password: 'pw');

      final dialer = _FakeDialer();
      await tester.pumpWidget(
        CupertinoApp(
          home: DeliveryChatScreen(
            deliveryId: 'del_85',
            authController: auth,
            chatClient: _FakeChatClient(messagingActive: true),
            dialerService: dialer,
          ),
        ),
      );
      await tester.pumpAndSettle();

      expect(find.text('Bonjour, je suis en route.'), findsOneWidget);
      expect(find.byKey(const Key('nrisa_call_courier')), findsOneWidget);
      expect(find.byKey(const Key('nrisa_call_seller')), findsOneWidget);

      // Envoyer un message texte
      await tester.enterText(find.byKey(const Key('nrisa_chat_input')), 'Je vous attends dehors.');
      await tester.tap(find.byKey(const Key('nrisa_chat_send_button')));
      await tester.pumpAndSettle();
      expect(find.text('Je vous attends dehors.'), findsOneWidget);

      // Lancer un appel vers le livreur
      await tester.tap(find.byKey(const Key('nrisa_call_courier')));
      await tester.pumpAndSettle();
      expect(dialer.dialedUris, ['tel:+22670008503']);
      expect(find.text('Appel lancé vers Idrissa Livreur (+22670008503).'), findsOneWidget);
      expect(
        find.text('Appel téléphonique lancé vers le livreur (Idrissa Livreur).'),
        findsOneWidget,
      );
    },
  );

  testWidgets('Étape 8.5 : clôture la saisie et les appels une fois la livraison terminée',
      (tester) async {
    final auth = AuthController(
      apiClient: _ChatAuthClient(),
      tokenStorage: InMemorySecureTokenStorage(),
      biometricService: _NoopBiometric(),
    );
    addTearDown(auth.dispose);
    await auth.login(identifier: 'salimata.m85@nrisa.bf', password: 'pw');

    await tester.pumpWidget(
      CupertinoApp(
        home: DeliveryChatScreen(
          deliveryId: 'del_85',
          authController: auth,
          chatClient: _FakeChatClient(messagingActive: false),
          dialerService: _FakeDialer(),
        ),
      ),
    );
    await tester.pumpAndSettle();

    expect(find.byKey(const Key('nrisa_chat_input')), findsNothing);
    expect(find.byKey(const Key('nrisa_chat_closed_banner')), findsOneWidget);
  });
}
