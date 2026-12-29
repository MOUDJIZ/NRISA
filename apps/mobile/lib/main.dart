import 'package:flutter/cupertino.dart';

import 'components/nrisa_button.dart';
import 'components/nrisa_state_view.dart';
import 'core/config/app_config.dart';
import 'features/auth/app_lock_screen.dart';
import 'features/auth/auth_api_client.dart';
import 'features/auth/auth_controller.dart';
import 'features/auth/biometric_auth_service.dart';
import 'features/auth/change_password_screen.dart';
import 'features/auth/connected_devices_screen.dart';
import 'features/auth/login_screen.dart';
import 'features/auth/visitor_auth_prompt.dart';
import 'features/cart/cart_controller.dart';
import 'features/catalog/catalog_api_client.dart';
import 'features/catalog/catalog_controller.dart';
import 'features/catalog/catalog_screen.dart';
import 'features/catalog/catalog_search_screen.dart';
import 'features/catalog/document_detail_screen.dart';
import 'features/catalog/low_bandwidth_controller.dart';
import 'features/courier/courier_api_client.dart';
import 'features/courier/courier_home_screen.dart';
import 'features/courier/courier_settings_api_client.dart';
import 'features/courier/courier_settings_screen.dart';
import 'features/orders/client_orders_screen.dart';
import 'features/reader/pdf_page_renderer.dart';
import 'features/reader/reader_api_client.dart';
import 'features/reader/screen_security_service.dart';
import 'features/roles/role_request_api_client.dart';
import 'features/roles/role_request_models.dart';
import 'features/roles/role_request_screen.dart';
import 'features/seller/seller_dashboard_api_client.dart';
import 'features/seller/seller_dashboard_screen.dart';
import 'features/seller/seller_document_api_client.dart';
import 'features/seller/seller_documents_screen.dart';
import 'features/seller/seller_settings_api_client.dart';
import 'features/seller/seller_settings_screen.dart';
import 'features/settings/appearance_controller.dart';
import 'features/settings/user_settings_api_client.dart';
import 'features/settings/user_settings_screen.dart';
import 'features/subscriptions/subscription_api_client.dart';
import 'features/subscriptions/subscription_screen.dart';
import 'features/wallet/wallet_api_client.dart';
import 'features/wallet/wallet_screen.dart';
import 'theme/branding_controller.dart';
import 'theme/nrisa_theme.dart';

void main() {
  runApp(const NrisaApp());
}

class NrisaApp extends StatefulWidget {
  const NrisaApp({
    super.key,
    this.authController,
    this.autoPromptBiometrics = true,
    this.roleRequestClient,
    this.attachmentPicker,
    this.catalogClient,
    this.lowBandwidthController,
    this.sellerDocumentClient,
    this.sellerDashboardClient,
    this.sellerSettingsClient,
    this.courierClient,
    this.courierSettingsClient,
    this.walletClient,
    this.subscriptionClient,
    this.readerClient,
    this.screenSecurityService,
    this.pdfPageRenderer,
    this.coverImagePicker,
    this.digitalFilePicker,
    this.appearanceController,
    this.brandingController,
    this.cartController,
    this.userSettingsClient,
  });

  final AuthController? authController;
  final bool autoPromptBiometrics;
  final RoleRequestApiClient? roleRequestClient;
  final AttachmentPicker? attachmentPicker;
  final CatalogApiClient? catalogClient;
  final LowBandwidthController? lowBandwidthController;
  final SellerDocumentApiClient? sellerDocumentClient;
  final SellerDashboardApiClient? sellerDashboardClient;
  final SellerSettingsApiClient? sellerSettingsClient;
  final CourierApiClient? courierClient;
  final CourierSettingsApiClient? courierSettingsClient;
  final WalletApiClient? walletClient;
  final SubscriptionApiClient? subscriptionClient;
  final ReaderApiClient? readerClient;
  final ScreenSecurityService? screenSecurityService;
  final PdfPageRenderer? pdfPageRenderer;
  final CoverImagePicker? coverImagePicker;
  final DigitalFilePicker? digitalFilePicker;
  final AppearanceController? appearanceController;
  final BrandingController? brandingController;
  final CartController? cartController;
  final UserSettingsApiClient? userSettingsClient;

  @override
  State<NrisaApp> createState() => _NrisaAppState();
}

class _NrisaAppState extends State<NrisaApp> with WidgetsBindingObserver {
  late final AuthController _authController;
  late final bool _ownsController;
  late final RoleRequestApiClient _roleRequestClient;
  late final AttachmentPicker _attachmentPicker;
  late final CatalogApiClient _catalogClient;
  late final LowBandwidthController _lowBandwidthController;
  late final bool _ownsLowBandwidthController;
  late final CatalogController _catalogController;
  late final CatalogController _searchCatalogController;
  late final SellerDocumentApiClient _sellerDocumentClient;
  late final SellerDashboardApiClient _sellerDashboardClient;
  late final SellerSettingsApiClient _sellerSettingsClient;
  late final CourierApiClient _courierClient;
  late final CourierSettingsApiClient _courierSettingsClient;
  late final WalletApiClient _walletClient;
  late final SubscriptionApiClient _subscriptionClient;
  late final ReaderApiClient _readerClient;
  late final ScreenSecurityService _screenSecurityService;
  late final PdfPageRenderer _pdfPageRenderer;
  late final CoverImagePicker _coverImagePicker;
  late final DigitalFilePicker _digitalFilePicker;
  late final AppearanceController _appearanceController;
  late final bool _ownsAppearanceController;
  late final BrandingController _brandingController;
  late final bool _ownsBrandingController;
  late final CartController _cartController;
  late final bool _ownsCartController;
  late final UserSettingsApiClient _userSettingsClient;

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
    _ownsController = widget.authController == null;
    _authController = widget.authController ?? AuthController(apiClient: HttpAuthApiClient());
    _roleRequestClient = widget.roleRequestClient ?? HttpRoleRequestApiClient();
    _attachmentPicker = widget.attachmentPicker ?? PlatformAttachmentPicker();
    _catalogClient = widget.catalogClient ?? HttpCatalogApiClient();
    _ownsLowBandwidthController = widget.lowBandwidthController == null;
    _lowBandwidthController = widget.lowBandwidthController ?? LowBandwidthController();
    _sellerDocumentClient = widget.sellerDocumentClient ?? HttpSellerDocumentApiClient();
    _sellerDashboardClient = widget.sellerDashboardClient ?? HttpSellerDashboardApiClient();
    _sellerSettingsClient = widget.sellerSettingsClient ?? HttpSellerSettingsApiClient();
    _courierClient = widget.courierClient ?? HttpCourierApiClient();
    _courierSettingsClient = widget.courierSettingsClient ?? HttpCourierSettingsApiClient();
    _walletClient = widget.walletClient ?? HttpWalletApiClient();
    _subscriptionClient = widget.subscriptionClient ?? HttpSubscriptionApiClient();
    _readerClient = widget.readerClient ?? HttpReaderApiClient();
    _screenSecurityService =
        widget.screenSecurityService ?? MethodChannelScreenSecurityService();
    _pdfPageRenderer = widget.pdfPageRenderer ?? MethodChannelPdfPageRenderer();
    _coverImagePicker = widget.coverImagePicker ?? PlatformCoverImagePicker();
    _digitalFilePicker = widget.digitalFilePicker ?? PlatformDigitalFilePicker();
    _ownsAppearanceController = widget.appearanceController == null;
    _appearanceController = widget.appearanceController ?? AppearanceController();
    _ownsBrandingController = widget.brandingController == null;
    _brandingController = widget.brandingController ?? BrandingController();
    _ownsCartController = widget.cartController == null;
    _cartController = widget.cartController ?? CartController(authController: _authController);
    _userSettingsClient = widget.userSettingsClient ?? HttpUserSettingsApiClient();
    _catalogController = CatalogController(
      apiClient: _catalogClient,
      authController: _authController,
      lowBandwidthController: _lowBandwidthController,
    );
    _searchCatalogController = CatalogController(
      apiClient: _catalogClient,
      authController: _authController,
      lowBandwidthController: _lowBandwidthController,
    );
    if (_ownsController) {
      _authController.restoreSession();
      if (_ownsBrandingController) {
        _brandingController.loadFromServer();
      }
    }
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    if (state == AppLifecycleState.paused || state == AppLifecycleState.hidden) {
      _authController.lockAppIfEnabled();
    } else if (state == AppLifecycleState.resumed && _ownsController && _ownsBrandingController) {
      _brandingController.loadFromServer();
    }
  }

  @override
  void dispose() {
    WidgetsBinding.instance.removeObserver(this);
    _catalogController.dispose();
    _searchCatalogController.dispose();
    if (_ownsLowBandwidthController) {
      _lowBandwidthController.dispose();
    }
    if (_ownsAppearanceController) {
      _appearanceController.dispose();
    }
    if (_ownsBrandingController) {
      _brandingController.dispose();
    }
    if (_ownsCartController) {
      _cartController.dispose();
    }
    if (_ownsController) {
      _authController.dispose();
    }
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    return NrisaCartScope(
      controller: _cartController,
      child: NrisaBrandingScope(
        controller: _brandingController,
        child: ListenableBuilder(
        listenable: Listenable.merge([_appearanceController, _brandingController]),
        builder: (context, _) {
          final branding = _brandingController.config;
          return CupertinoApp(
            title: branding.appTitle,
            debugShowCheckedModeBanner: false,
            theme: NrisaTheme.build(brightness: _appearanceController.brightness),
          home: ListenableBuilder(
            listenable: _authController,
            builder: (context, _) {
              if (_authController.isRestoring) {
                return const CupertinoPageScaffold(
                  child: NrisaStateView(
                    title: AppConfig.appName,
                    message: 'Vérification de votre session…',
                    isLoading: true,
                  ),
                );
              }
              if (_authController.mode == AuthMode.unauthenticated) {
                return LoginScreen(controller: _authController);
              }
              if (_authController.mode == AuthMode.authenticated) {
                final isLocked = _authController.isAppLocked;
                return Stack(
                  children: [
                    ExcludeSemantics(
                      excluding: isLocked,
                      child: Offstage(
                        offstage: isLocked,
                        child: NrisaHomeShell(
                          authController: _authController,
                          roleRequestClient: _roleRequestClient,
                          attachmentPicker: _attachmentPicker,
                          catalogController: _catalogController,
                          searchCatalogController: _searchCatalogController,
                          sellerDocumentClient: _sellerDocumentClient,
                          sellerDashboardClient: _sellerDashboardClient,
                          sellerSettingsClient: _sellerSettingsClient,
                          courierClient: _courierClient,
                          courierSettingsClient: _courierSettingsClient,
                          walletClient: _walletClient,
                          subscriptionClient: _subscriptionClient,
                          readerClient: _readerClient,
                          screenSecurityService: _screenSecurityService,
                          pdfPageRenderer: _pdfPageRenderer,
                          coverImagePicker: _coverImagePicker,
                          digitalFilePicker: _digitalFilePicker,
                          appearanceController: _appearanceController,
                          userSettingsClient: _userSettingsClient,
                        ),
                      ),
                    ),
                    if (isLocked)
                      AppLockScreen(
                        controller: _authController,
                        autoPromptOnMount: widget.autoPromptBiometrics,
                      ),
                  ],
                );
              }
              return NrisaHomeShell(
                authController: _authController,
                roleRequestClient: _roleRequestClient,
                attachmentPicker: _attachmentPicker,
                catalogController: _catalogController,
                searchCatalogController: _searchCatalogController,
                sellerDocumentClient: _sellerDocumentClient,
                sellerDashboardClient: _sellerDashboardClient,
                sellerSettingsClient: _sellerSettingsClient,
                courierClient: _courierClient,
                courierSettingsClient: _courierSettingsClient,
                walletClient: _walletClient,
                subscriptionClient: _subscriptionClient,
                readerClient: _readerClient,
                screenSecurityService: _screenSecurityService,
                pdfPageRenderer: _pdfPageRenderer,
                coverImagePicker: _coverImagePicker,
                digitalFilePicker: _digitalFilePicker,
                appearanceController: _appearanceController,
                userSettingsClient: _userSettingsClient,
              );
            },
          ),
        );
      },
    ),
    ),
    );
  }
}

class NrisaHomeShell extends StatefulWidget {
  const NrisaHomeShell({
    super.key,
    required this.authController,
    required this.roleRequestClient,
    required this.attachmentPicker,
    required this.catalogController,
    required this.searchCatalogController,
    required this.sellerDocumentClient,
    required this.sellerDashboardClient,
    this.sellerSettingsClient,
    this.courierClient,
    this.courierSettingsClient,
    required this.walletClient,
    required this.subscriptionClient,
    required this.readerClient,
    required this.screenSecurityService,
    required this.pdfPageRenderer,
    required this.coverImagePicker,
    required this.digitalFilePicker,
    this.appearanceController,
    this.brandingController,
    this.cartController,
    this.userSettingsClient,
  });

  final AuthController authController;
  final RoleRequestApiClient roleRequestClient;
  final AttachmentPicker attachmentPicker;
  final CatalogController catalogController;
  final CatalogController searchCatalogController;
  final SellerDocumentApiClient sellerDocumentClient;
  final SellerDashboardApiClient sellerDashboardClient;
  final SellerSettingsApiClient? sellerSettingsClient;
  final CourierApiClient? courierClient;
  final CourierSettingsApiClient? courierSettingsClient;
  final WalletApiClient walletClient;
  final SubscriptionApiClient subscriptionClient;
  final ReaderApiClient readerClient;
  final ScreenSecurityService screenSecurityService;
  final PdfPageRenderer pdfPageRenderer;
  final CoverImagePicker coverImagePicker;
  final DigitalFilePicker digitalFilePicker;
  final AppearanceController? appearanceController;
  final BrandingController? brandingController;
  final CartController? cartController;
  final UserSettingsApiClient? userSettingsClient;

  @override
  State<NrisaHomeShell> createState() => _NrisaHomeShellState();
}

class _NrisaHomeShellState extends State<NrisaHomeShell> {
  final CupertinoTabController _tabController = CupertinoTabController();
  final List<GlobalKey<NavigatorState>> _tabNavigatorKeys = List.generate(
    4,
    (_) => GlobalKey<NavigatorState>(),
  );

  @override
  void initState() {
    super.initState();
    widget.authController.addListener(_handleAuthStateChanged);
    WidgetsBinding.instance.addPostFrameCallback((_) => _consumePendingActionIfReady());
  }

  @override
  void dispose() {
    widget.authController.removeListener(_handleAuthStateChanged);
    _tabController.dispose();
    super.dispose();
  }

  void _handleAuthStateChanged() {
    if (!mounted) return;
    if (widget.authController.mode == AuthMode.authenticated &&
        widget.authController.pendingAuthAction != null) {
      WidgetsBinding.instance.addPostFrameCallback((_) => _consumePendingActionIfReady());
    }
  }

  void _consumePendingActionIfReady() {
    if (!mounted) return;
    if (widget.authController.mode != AuthMode.authenticated) return;
    final action = widget.authController.consumePendingAuthAction();
    if (action == null) return;

    switch (action.reason) {
      case VisitorAuthReason.viewFullDocument:
      case VisitorAuthReason.purchasePhysical:
      case VisitorAuthReason.subscribeDigital:
      case VisitorAuthReason.reportDocument:
        _tabController.index = 0;
        final docId = action.documentId;
        if (docId != null && docId.isNotEmpty) {
          WidgetsBinding.instance.addPostFrameCallback((_) {
            _tabNavigatorKeys[0].currentState?.push(
              CupertinoPageRoute<void>(
                builder: (_) => DocumentDetailScreen(
                  documentId: docId,
                  catalogController: widget.catalogController,
                  authController: widget.authController,
                  readerClient: widget.readerClient,
                  subscriptionClient: widget.subscriptionClient,
                  screenSecurityService: widget.screenSecurityService,
                  pdfPageRenderer: widget.pdfPageRenderer,
                ),
              ),
            );
          });
        }
      case VisitorAuthReason.fullCatalog:
      case VisitorAuthReason.general:
        _tabController.index = 0;
      case VisitorAuthReason.openWallet:
        _tabController.index = 2;
      case VisitorAuthReason.becomeSeller:
        _tabController.index = 3;
        WidgetsBinding.instance.addPostFrameCallback((_) {
          _tabNavigatorKeys[3].currentState?.push(
            CupertinoPageRoute<void>(
              builder: (_) => RoleRequestScreen(
                role: RoleRequestType.seller,
                authController: widget.authController,
                roleClient: widget.roleRequestClient,
                attachmentPicker: widget.attachmentPicker,
              ),
            ),
          );
        });
      case VisitorAuthReason.becomeCourier:
        _tabController.index = 3;
        WidgetsBinding.instance.addPostFrameCallback((_) {
          _tabNavigatorKeys[3].currentState?.push(
            CupertinoPageRoute<void>(
              builder: (_) => RoleRequestScreen(
                role: RoleRequestType.courier,
                authController: widget.authController,
                roleClient: widget.roleRequestClient,
                attachmentPicker: widget.attachmentPicker,
              ),
            ),
          );
        });
    }
  }

  @override
  Widget build(BuildContext context) {
    final branding = NrisaBrandingScope.of(context);
    final tabIconSize = branding.footerIconSize;
    final tabBarHeight = 50.0 + (tabIconSize > 30.0 ? (tabIconSize - 30.0) : 0.0);
    final defaultActiveColor = CupertinoDynamicColor.resolve(NrisaTheme.accent, context);
    return CupertinoTabScaffold(
      controller: _tabController,
      tabBar: CupertinoTabBar(
        height: tabBarHeight,
        iconSize: tabIconSize,
        backgroundColor: branding.footerBgColorValue,
        activeColor: branding.footerActiveIconColorValue ?? defaultActiveColor,
        inactiveColor: branding.footerInactiveIconColorValue ?? CupertinoColors.inactiveGray,
        items: const [
          BottomNavigationBarItem(
            icon: Icon(CupertinoIcons.book),
            label: 'Catalogue',
          ),
          BottomNavigationBarItem(
            icon: Icon(CupertinoIcons.search),
            label: 'Recherche',
          ),
          BottomNavigationBarItem(
            icon: Icon(CupertinoIcons.creditcard),
            label: 'Portefeuille',
          ),
          BottomNavigationBarItem(
            icon: Icon(CupertinoIcons.person),
            label: 'Profil',
          ),
        ],
      ),
      tabBuilder: (context, index) {
        return CupertinoTabView(
          navigatorKey: _tabNavigatorKeys[index],
          builder: (context) {
            return switch (index) {
              0 => CatalogScreen(
                  controller: widget.catalogController,
                  authController: widget.authController,
                  readerClient: widget.readerClient,
                  subscriptionClient: widget.subscriptionClient,
                  screenSecurityService: widget.screenSecurityService,
                  pdfPageRenderer: widget.pdfPageRenderer,
                ),
              1 => CatalogSearchScreen(
                  controller: widget.searchCatalogController,
                  authController: widget.authController,
                  readerClient: widget.readerClient,
                  subscriptionClient: widget.subscriptionClient,
                  screenSecurityService: widget.screenSecurityService,
                  pdfPageRenderer: widget.pdfPageRenderer,
                ),
              2 => _WalletTabPage(
                  authController: widget.authController,
                  walletClient: widget.walletClient,
                ),
              _ => _ProfileTabPage(
                  authController: widget.authController,
                  roleRequestClient: widget.roleRequestClient,
                  attachmentPicker: widget.attachmentPicker,
                  lowBandwidthController: widget.catalogController.lowBandwidthController,
                  sellerDocumentClient: widget.sellerDocumentClient,
                  sellerDashboardClient: widget.sellerDashboardClient,
                  sellerSettingsClient: widget.sellerSettingsClient,
                  courierClient: widget.courierClient,
                  courierSettingsClient: widget.courierSettingsClient,
                  subscriptionClient: widget.subscriptionClient,
                  coverImagePicker: widget.coverImagePicker,
                  digitalFilePicker: widget.digitalFilePicker,
                  appearanceController: widget.appearanceController,
                  userSettingsClient: widget.userSettingsClient,
                ),
            };
          },
        );
      },
    );
  }
}

class _WalletTabPage extends StatelessWidget {
  const _WalletTabPage({
    required this.authController,
    required this.walletClient,
  });

  final AuthController authController;
  final WalletApiClient walletClient;

  @override
  Widget build(BuildContext context) {
    return ListenableBuilder(
      listenable: authController,
      builder: (context, _) {
        final isGuest = authController.mode == AuthMode.guest;
        final surface = CupertinoDynamicColor.resolve(NrisaTheme.surfaceElevated, context);
        final secondaryText = CupertinoDynamicColor.resolve(NrisaTheme.textSecondary, context);

        if (!isGuest) {
          return WalletScreen(
            authController: authController,
            walletClient: walletClient,
          );
        }

        return CupertinoPageScaffold(
          child: CustomScrollView(
            slivers: [
              buildBrandedSliverHeader(
                context: context,
                title: 'Portefeuille',
              ),
              SliverSafeArea(
                top: false,
                sliver: SliverPadding(
                  padding: const EdgeInsets.all(20),
                  sliver: SliverToBoxAdapter(
                    child: Container(
                      padding: const EdgeInsets.all(20),
                      decoration: BoxDecoration(
                        color: surface,
                        borderRadius: BorderRadius.circular(NrisaTheme.radiusMd),
                      ),
                      child: Column(
                        crossAxisAlignment: CrossAxisAlignment.stretch,
                        children: [
                          const Text(
                            'Portefeuille réservé aux comptes connectés',
                            style: TextStyle(fontSize: 18, fontWeight: FontWeight.w600),
                          ),
                          const SizedBox(height: 8),
                          Text(
                            'Connectez-vous ou créez un compte gratuit pour recharger votre portefeuille, payer vos commandes et consulter vos reçus.',
                            style: TextStyle(fontSize: 14, height: 1.4, color: secondaryText),
                          ),
                          const SizedBox(height: 18),
                          NrisaButton(
                            label: 'Se connecter',
                            onPressed: () {
                              authController.promptSignInFromGuest(
                                const PendingAuthAction(reason: VisitorAuthReason.openWallet),
                              );
                            },
                          ),
                          const SizedBox(height: 10),
                          NrisaButton(
                            label: 'Créer un compte',
                            variant: NrisaButtonVariant.secondary,
                            onPressed: () {
                              authController.promptSignInFromGuest(
                                const PendingAuthAction(
                                  reason: VisitorAuthReason.openWallet,
                                  preferRegister: true,
                                ),
                              );
                            },
                          ),
                        ],
                      ),
                    ),
                  ),
                ),
              ),
            ],
          ),
        );
      },
    );
  }
}

class _ProfileTabPage extends StatelessWidget {
  const _ProfileTabPage({
    required this.authController,
    required this.roleRequestClient,
    required this.attachmentPicker,
    required this.lowBandwidthController,
    required this.sellerDocumentClient,
    required this.sellerDashboardClient,
    this.sellerSettingsClient,
    this.courierClient,
    this.courierSettingsClient,
    required this.subscriptionClient,
    required this.coverImagePicker,
    required this.digitalFilePicker,
    this.appearanceController,
    this.userSettingsClient,
  });

  final AuthController authController;
  final RoleRequestApiClient roleRequestClient;
  final AttachmentPicker attachmentPicker;
  final LowBandwidthController lowBandwidthController;
  final SellerDocumentApiClient sellerDocumentClient;
  final SellerDashboardApiClient sellerDashboardClient;
  final SellerSettingsApiClient? sellerSettingsClient;
  final CourierApiClient? courierClient;
  final CourierSettingsApiClient? courierSettingsClient;
  final SubscriptionApiClient subscriptionClient;
  final CoverImagePicker coverImagePicker;
  final DigitalFilePicker digitalFilePicker;
  final AppearanceController? appearanceController;
  final UserSettingsApiClient? userSettingsClient;

  String _biometricLabel(BiometricKind kind) {
    return switch (kind) {
      BiometricKind.face => 'Verrouillage Face ID',
      BiometricKind.fingerprint => 'Verrouillage Touch ID / Empreinte',
      BiometricKind.deviceCredential || BiometricKind.none => 'Verrouillage biométrique',
    };
  }

  @override
  Widget build(BuildContext context) {
    return ListenableBuilder(
      listenable: Listenable.merge([authController, lowBandwidthController]),
      builder: (context, _) {
        final user = authController.currentUser;
        final isGuest = authController.mode == AuthMode.guest;
        final surface = CupertinoDynamicColor.resolve(NrisaTheme.surfaceElevated, context);
        final secondaryText = CupertinoDynamicColor.resolve(NrisaTheme.textSecondary, context);
        final dangerColor = CupertinoDynamicColor.resolve(NrisaTheme.danger, context);

        return CupertinoPageScaffold(
          child: CustomScrollView(
            slivers: [
              buildBrandedSliverHeader(
                context: context,
                title: 'Profil',
                trailing: isGuest
                    ? null
                    : Semantics(
                        label: 'Paramètres du compte',
                        button: true,
                        child: CupertinoButton(
                          padding: EdgeInsets.zero,
                          minimumSize: const Size(
                            NrisaTheme.minTouchTarget,
                            NrisaTheme.minTouchTarget,
                          ),
                          onPressed: () {
                            Navigator.of(context).push(
                              CupertinoPageRoute<void>(
                                builder: (_) => UserSettingsScreen(
                                  authController: authController,
                                  appearanceController:
                                      appearanceController ?? AppearanceController(),
                                  settingsClient: userSettingsClient,
                                ),
                              ),
                            );
                          },
                          child: const Text('Paramètres'),
                        ),
                      ),
              ),
              SliverSafeArea(
                top: false,
                sliver: SliverPadding(
                  padding: const EdgeInsets.all(20),
                  sliver: SliverToBoxAdapter(
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.stretch,
                      children: [
                        NrisaStateView(
                          title: isGuest ? 'Mode visiteur' : (user?.fullName ?? 'Compte NRISA'),
                          message: isGuest
                              ? 'Connectez-vous pour acheter, vous abonner ou devenir vendeur/livreur.'
                              : (user?.email ?? user?.phone ?? ''),
                        ),
                        if (!isGuest) ...[
                          const SizedBox(height: 16),
                          Container(
                            decoration: BoxDecoration(
                              color: surface,
                              borderRadius: BorderRadius.circular(NrisaTheme.radiusMd),
                            ),
                            child: Column(
                              children: [
                                _ProfileActionRow(
                                  label: 'Mes commandes',
                                  onTap: () {
                                    Navigator.of(context).push(
                                      CupertinoPageRoute<void>(
                                        builder: (_) => ClientOrdersScreen(
                                          authController: authController,
                                        ),
                                      ),
                                    );
                                  },
                                ),
                                Container(
                                  height: 0.5,
                                  margin: const EdgeInsets.only(left: 16),
                                  color: CupertinoDynamicColor.resolve(
                                    NrisaTheme.separator,
                                    context,
                                  ),
                                ),
                                _ProfileActionRow(
                                  label: 'Abonnement numérique',
                                  onTap: () {
                                    Navigator.of(context).push(
                                      CupertinoPageRoute<void>(
                                        builder: (_) => SubscriptionScreen(
                                          authController: authController,
                                          subscriptionClient: subscriptionClient,
                                        ),
                                      ),
                                    );
                                  },
                                ),
                              ],
                            ),
                          ),
                          if (user?.roles.contains('seller') == true) ...[
                            const SizedBox(height: 16),
                            Container(
                              decoration: BoxDecoration(
                                color: surface,
                                borderRadius: BorderRadius.circular(NrisaTheme.radiusMd),
                              ),
                              child: Column(
                                children: [
                                  _ProfileActionRow(
                                    label: 'Espace vendeur · Tableau de bord',
                                    onTap: () {
                                      Navigator.of(context).push(
                                        CupertinoPageRoute<void>(
                                          builder: (_) => SellerDashboardScreen(
                                            authController: authController,
                                            dashboardClient: sellerDashboardClient,
                                            onOpenDocuments: () {
                                              Navigator.of(context).push(
                                                CupertinoPageRoute<void>(
                                                  builder: (_) => SellerDocumentsScreen(
                                                    authController: authController,
                                                    sellerClient: sellerDocumentClient,
                                                    coverPicker: coverImagePicker,
                                                    digitalFilePicker: digitalFilePicker,
                                                  ),
                                                ),
                                              );
                                            },
                                          ),
                                        ),
                                      );
                                    },
                                  ),
                                  Container(
                                    height: 0.5,
                                    margin: const EdgeInsets.only(left: 16),
                                    color: secondaryText.withValues(alpha: 0.25),
                                  ),
                                  _ProfileActionRow(
                                    label: 'Espace vendeur · Mes documents',
                                    onTap: () {
                                      Navigator.of(context).push(
                                        CupertinoPageRoute<void>(
                                          builder: (_) => SellerDocumentsScreen(
                                            authController: authController,
                                            sellerClient: sellerDocumentClient,
                                            coverPicker: coverImagePicker,
                                            digitalFilePicker: digitalFilePicker,
                                          ),
                                        ),
                                      );
                                    },
                                  ),
                                  Container(
                                    height: 0.5,
                                    margin: const EdgeInsets.only(left: 16),
                                    color: secondaryText.withValues(alpha: 0.25),
                                  ),
                                  _ProfileActionRow(
                                    label: 'Espace vendeur · Paramètres vendeur',
                                    onTap: () {
                                      Navigator.of(context).push(
                                        CupertinoPageRoute<void>(
                                          builder: (_) => SellerSettingsScreen(
                                            authController: authController,
                                            settingsClient: sellerSettingsClient,
                                          ),
                                        ),
                                      );
                                    },
                                  ),
                                ],
                              ),
                            ),
                          ],
                          if (user?.roles.contains('courier') == true) ...[
                            const SizedBox(height: 16),
                            Container(
                              decoration: BoxDecoration(
                                color: surface,
                                borderRadius: BorderRadius.circular(NrisaTheme.radiusMd),
                              ),
                              child: Column(
                                children: [
                                  _ProfileActionRow(
                                    label: 'Espace livreur · Courses proches',
                                    onTap: () {
                                      Navigator.of(context).push(
                                        CupertinoPageRoute<void>(
                                          builder: (_) => CourierHomeScreen(
                                            authController: authController,
                                            courierClient: courierClient,
                                          ),
                                        ),
                                      );
                                    },
                                  ),
                                  Container(
                                    height: 0.5,
                                    margin: const EdgeInsets.only(left: 16),
                                    color: secondaryText.withValues(alpha: 0.25),
                                  ),
                                  _ProfileActionRow(
                                    label: 'Espace livreur · Paramètres livreur',
                                    onTap: () {
                                      Navigator.of(context).push(
                                        CupertinoPageRoute<void>(
                                          builder: (_) => CourierSettingsScreen(
                                            authController: authController,
                                            settingsClient: courierSettingsClient,
                                          ),
                                        ),
                                      );
                                    },
                                  ),
                                ],
                              ),
                            ),
                          ],
                          const SizedBox(height: 16),
                          Container(
                            padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 10),
                            decoration: BoxDecoration(
                              color: surface,
                              borderRadius: BorderRadius.circular(NrisaTheme.radiusMd),
                            ),
                            child: Column(
                              crossAxisAlignment: CrossAxisAlignment.stretch,
                              children: [
                                ConstrainedBox(
                                  constraints: const BoxConstraints(
                                    minHeight: NrisaTheme.minTouchTarget,
                                  ),
                                  child: Row(
                                    children: [
                                      Expanded(
                                        child: Column(
                                          crossAxisAlignment: CrossAxisAlignment.start,
                                          mainAxisAlignment: MainAxisAlignment.center,
                                          children: [
                                            Text(
                                              _biometricLabel(authController.biometricKind),
                                              style: const TextStyle(
                                                fontSize: 16,
                                                fontWeight: FontWeight.w500,
                                              ),
                                            ),
                                            const SizedBox(height: 2),
                                            Text(
                                              authController.biometricSupported
                                                  ? "Protéger la réouverture de l'application"
                                                  : 'Indisponible sur cet appareil',
                                              style: TextStyle(
                                                fontSize: 13,
                                                color: secondaryText,
                                              ),
                                            ),
                                          ],
                                        ),
                                      ),
                                      Semantics(
                                        label: _biometricLabel(authController.biometricKind),
                                        toggled: authController.biometricLockEnabled,
                                        child: CupertinoSwitch(
                                          value: authController.biometricLockEnabled,
                                          onChanged: (!authController.biometricSupported ||
                                                  authController.isBiometricInProgress)
                                              ? null
                                              : (value) =>
                                                  authController.setBiometricLockEnabled(value),
                                        ),
                                      ),
                                    ],
                                  ),
                                ),
                                if (authController.errorMessage != null) ...[
                                  const SizedBox(height: 8),
                                  Semantics(
                                    liveRegion: true,
                                    child: Text(
                                      authController.errorMessage!,
                                      style: TextStyle(fontSize: 13, color: dangerColor),
                                    ),
                                  ),
                                ],
                              ],
                            ),
                          ),
                          const SizedBox(height: 16),
                          Container(
                            decoration: BoxDecoration(
                              color: surface,
                              borderRadius: BorderRadius.circular(NrisaTheme.radiusMd),
                            ),
                            child: Column(
                              children: [
                                _ProfileActionRow(
                                  label: 'Changer le mot de passe',
                                  onTap: () {
                                    Navigator.of(context).push(
                                      CupertinoPageRoute<void>(
                                        builder: (_) => ChangePasswordScreen(
                                          controller: authController,
                                        ),
                                      ),
                                    );
                                  },
                                ),
                                Container(
                                  height: 0.5,
                                  margin: const EdgeInsets.only(left: 16),
                                  color: secondaryText.withValues(alpha: 0.25),
                                ),
                                _ProfileActionRow(
                                  label: 'Appareils connectés et alertes',
                                  onTap: () {
                                    Navigator.of(context).push(
                                      CupertinoPageRoute<void>(
                                        builder: (_) => ConnectedDevicesScreen(
                                          controller: authController,
                                        ),
                                      ),
                                    );
                                  },
                                ),
                              ],
                            ),
                          ),
                          const SizedBox(height: 16),
                          Container(
                            decoration: BoxDecoration(
                              color: surface,
                              borderRadius: BorderRadius.circular(NrisaTheme.radiusMd),
                            ),
                            child: Column(
                              children: [
                                _ProfileActionRow(
                                  label: 'Devenir vendeur',
                                  onTap: () {
                                    Navigator.of(context).push(
                                      CupertinoPageRoute<void>(
                                        builder: (_) => RoleRequestScreen(
                                          role: RoleRequestType.seller,
                                          authController: authController,
                                          roleClient: roleRequestClient,
                                          attachmentPicker: attachmentPicker,
                                        ),
                                      ),
                                    );
                                  },
                                ),
                                Container(
                                  height: 0.5,
                                  margin: const EdgeInsets.only(left: 16),
                                  color: secondaryText.withValues(alpha: 0.25),
                                ),
                                _ProfileActionRow(
                                  label: 'Devenir livreur',
                                  onTap: () {
                                    Navigator.of(context).push(
                                      CupertinoPageRoute<void>(
                                        builder: (_) => RoleRequestScreen(
                                          role: RoleRequestType.courier,
                                          authController: authController,
                                          roleClient: roleRequestClient,
                                          attachmentPicker: attachmentPicker,
                                        ),
                                      ),
                                    );
                                  },
                                ),
                              ],
                            ),
                          ),
                        ],
                        if (isGuest) ...[
                          const SizedBox(height: 12),
                          Container(
                            decoration: BoxDecoration(
                              color: surface,
                              borderRadius: BorderRadius.circular(NrisaTheme.radiusMd),
                            ),
                            child: Column(
                              children: [
                                _ProfileActionRow(
                                  label: 'Devenir vendeur',
                                  onTap: () {
                                    showVisitorAuthPromptSheet(
                                      context: context,
                                      authController: authController,
                                      action: const PendingAuthAction(
                                        reason: VisitorAuthReason.becomeSeller,
                                      ),
                                    );
                                  },
                                ),
                                Container(
                                  height: 0.5,
                                  margin: const EdgeInsets.only(left: 16),
                                  color: secondaryText.withValues(alpha: 0.25),
                                ),
                                _ProfileActionRow(
                                  label: 'Devenir livreur',
                                  onTap: () {
                                    showVisitorAuthPromptSheet(
                                      context: context,
                                      authController: authController,
                                      action: const PendingAuthAction(
                                        reason: VisitorAuthReason.becomeCourier,
                                      ),
                                    );
                                  },
                                ),
                              ],
                            ),
                          ),
                          const SizedBox(height: 16),
                          NrisaButton(
                            label: 'Se connecter',
                            onPressed: () {
                              authController.promptSignInFromGuest(
                                const PendingAuthAction(reason: VisitorAuthReason.general),
                              );
                            },
                          ),
                          const SizedBox(height: 10),
                          NrisaButton(
                            label: 'Créer un compte',
                            variant: NrisaButtonVariant.secondary,
                            onPressed: () {
                              authController.promptSignInFromGuest(
                                const PendingAuthAction(
                                  reason: VisitorAuthReason.general,
                                  preferRegister: true,
                                ),
                              );
                            },
                          ),
                        ] else ...[
                          const SizedBox(height: 16),
                          NrisaButton(
                            label: 'Se déconnecter',
                            variant: NrisaButtonVariant.secondary,
                            onPressed: authController.logout,
                          ),
                          const SizedBox(height: 16),
                          Container(
                            decoration: BoxDecoration(
                              color: surface,
                              borderRadius: BorderRadius.circular(NrisaTheme.radiusMd),
                            ),
                            child: _ProfileActionRow(
                              label: 'Paramètres du compte',
                              onTap: () {
                                Navigator.of(context).push(
                                  CupertinoPageRoute<void>(
                                    builder: (_) => UserSettingsScreen(
                                      authController: authController,
                                      appearanceController:
                                          appearanceController ?? AppearanceController(),
                                      settingsClient: userSettingsClient,
                                    ),
                                  ),
                                );
                              },
                            ),
                          ),
                        ],
                        const SizedBox(height: 16),
                        Container(
                          padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 10),
                          decoration: BoxDecoration(
                            color: surface,
                            borderRadius: BorderRadius.circular(NrisaTheme.radiusMd),
                          ),
                          child: ConstrainedBox(
                            constraints: const BoxConstraints(
                              minHeight: NrisaTheme.minTouchTarget,
                            ),
                            child: Row(
                              children: [
                                Expanded(
                                  child: Column(
                                    crossAxisAlignment: CrossAxisAlignment.start,
                                    mainAxisAlignment: MainAxisAlignment.center,
                                    children: [
                                      const Text(
                                        'Mode connexion faible',
                                        style: TextStyle(
                                          fontSize: 16,
                                          fontWeight: FontWeight.w500,
                                        ),
                                      ),
                                      const SizedBox(height: 2),
                                      Text(
                                        'Économise les données (images différées et pages réduites)',
                                        style: TextStyle(
                                          fontSize: 13,
                                          color: secondaryText,
                                        ),
                                      ),
                                    ],
                                  ),
                                ),
                                MergeSemantics(
                                  child: Semantics(
                                    label: 'Mode connexion faible',
                                    toggled: lowBandwidthController.enabled,
                                    child: CupertinoSwitch(
                                      value: lowBandwidthController.enabled,
                                      onChanged: lowBandwidthController.setEnabled,
                                    ),
                                  ),
                                ),
                              ],
                            ),
                          ),
                        ),
                      ],
                    ),
                  ),
                ),
              ),
            ],
          ),
        );
      },
    );
  }
}

class _ProfileActionRow extends StatelessWidget {
  const _ProfileActionRow({required this.label, required this.onTap});

  final String label;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    final textColor = CupertinoDynamicColor.resolve(NrisaTheme.textPrimary, context);
    final secondaryColor = CupertinoDynamicColor.resolve(NrisaTheme.textSecondary, context);

    return CupertinoButton(
      padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 12),
      minimumSize: const Size(NrisaTheme.minTouchTarget, NrisaTheme.minTouchTarget),
      onPressed: onTap,
      child: Row(
        children: [
          Expanded(
            child: Text(
              label,
              style: TextStyle(
                fontSize: 16,
                fontWeight: FontWeight.w500,
                color: textColor,
              ),
            ),
          ),
          Icon(
            CupertinoIcons.chevron_forward,
            size: 18,
            color: secondaryColor,
          ),
        ],
      ),
    );
  }
}
