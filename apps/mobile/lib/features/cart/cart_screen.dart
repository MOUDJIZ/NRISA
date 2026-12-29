import 'package:flutter/cupertino.dart';

import '../../components/nrisa_button.dart';
import '../../components/nrisa_state_view.dart';
import '../../components/nrisa_text_field.dart';
import '../../core/payment_checkout_launcher.dart';
import '../../theme/branding_controller.dart';
import '../../theme/nrisa_theme.dart';
import '../auth/auth_controller.dart';
import '../auth/auth_models.dart';
import '../auth/visitor_auth_prompt.dart';
import '../catalog/catalog_models.dart';
import '../catalog/catalog_widgets.dart';
import '../orders/client_orders_screen.dart';
import '../orders/delivery_address_api_client.dart';
import '../orders/delivery_address_models.dart';
import '../orders/delivery_address_screen.dart';
import '../orders/device_location_service.dart';
import '../orders/order_api_client.dart';
import 'cart_controller.dart';
import 'cart_models.dart';

/// Bouton icône Panier avec badge compteur pour les entêtes Flutter.
class CartHeaderButton extends StatelessWidget {
  const CartHeaderButton({
    super.key,
    required this.onPressed,
    this.itemCount = 0,
    this.iconColor,
    this.iconSize,
  });

  final VoidCallback onPressed;
  final int itemCount;
  final Color? iconColor;
  final double? iconSize;

  @override
  Widget build(BuildContext context) {
    final badgeBg = CupertinoDynamicColor.resolve(NrisaTheme.danger, context);
    final resolvedIconSize = iconSize ?? NrisaBrandingScope.of(context).headerIconSize;
    final label = itemCount > 0 ? 'Panier ($itemCount articles)' : 'Panier';

    return CupertinoButton(
      padding: EdgeInsets.zero,
      minimumSize: const Size(NrisaTheme.minTouchTarget, NrisaTheme.minTouchTarget),
      onPressed: onPressed,
      child: Stack(
        clipBehavior: Clip.none,
        alignment: Alignment.center,
        children: [
          Icon(
            CupertinoIcons.cart,
            size: resolvedIconSize,
            color: iconColor,
            semanticLabel: label,
          ),
          if (itemCount > 0)
            Positioned(
              top: -5,
              right: -8,
              child: Container(
                constraints: const BoxConstraints(minWidth: 18, minHeight: 18),
                padding: const EdgeInsets.symmetric(horizontal: 4, vertical: 1),
                decoration: BoxDecoration(
                  color: badgeBg,
                  borderRadius: BorderRadius.circular(10),
                ),
                alignment: Alignment.center,
                child: ExcludeSemantics(
                  child: Text(
                    itemCount > 99 ? '99+' : '$itemCount',
                    style: const TextStyle(
                      fontSize: 10.5,
                      fontWeight: FontWeight.w700,
                      color: CupertinoColors.white,
                    ),
                  ),
                ),
              ),
            ),
        ],
      ),
    );
  }
}

class CartScreen extends StatefulWidget {
  const CartScreen({
    super.key,
    required this.cartController,
    required this.authController,
    this.addressClient,
    this.locationService,
    this.orderClient,
    this.apiBaseUrl,
  });

  final CartController cartController;
  final AuthController authController;
  final DeliveryAddressApiClient? addressClient;
  final DeviceLocationService? locationService;
  final OrderApiClient? orderClient;
  final String? apiBaseUrl;

  @override
  State<CartScreen> createState() => _CartScreenState();
}

class _CartScreenState extends State<CartScreen> {
  DeliveryAddress? _selectedAddress;
  String _selectedPaymentMethod = 'wallet';
  final _pinController = TextEditingController();
  final _phoneController = TextEditingController();
  String? _actionError;
  CartCheckoutResult? _checkoutResult;

  @override
  void initState() {
    super.initState();
    _phoneController.text = widget.authController.currentUser?.phone ?? '';
    if (widget.authController.mode == AuthMode.authenticated) {
      Future.microtask(widget.cartController.refresh);
    }
  }

  @override
  void dispose() {
    _pinController.dispose();
    _phoneController.dispose();
    super.dispose();
  }

  Future<DeliveryAddress?> _pickAddress() async {
    final picked = await Navigator.of(context).push<DeliveryAddress>(
      CupertinoPageRoute<DeliveryAddress>(
        builder: (_) => DeliveryAddressScreen(
          authController: widget.authController,
          addressClient: widget.addressClient,
          locationService: widget.locationService,
          apiBaseUrl: widget.apiBaseUrl,
          documentTitle: 'Panier NRISA',
        ),
      ),
    );
    if (!mounted || picked == null) return null;
    setState(() {
      _selectedAddress = picked;
      _actionError = null;
      if (_phoneController.text.trim().isEmpty) {
        _phoneController.text = picked.recipientPhone;
      }
    });
    await widget.cartController.refresh(deliveryAddressId: picked.id);
    return picked;
  }

  Future<void> _updateQuantity(CartItem item, int nextQty) async {
    setState(() => _actionError = null);
    try {
      await widget.cartController.setItemQuantity(
        documentId: item.documentId,
        quantity: nextQty,
      );
    } on AuthApiException catch (e) {
      if (!mounted) return;
      setState(() => _actionError = e.message);
    } catch (_) {
      if (!mounted) return;
      setState(() => _actionError = 'Impossible de mettre à jour la quantité.');
    }
  }

  Future<void> _removeItem(CartItem item) async {
    setState(() => _actionError = null);
    try {
      await widget.cartController.removeItem(item.documentId);
    } on AuthApiException catch (e) {
      if (!mounted) return;
      setState(() => _actionError = e.message);
    } catch (_) {
      if (!mounted) return;
      setState(() => _actionError = 'Impossible de retirer cet article.');
    }
  }

  Future<void> _confirmClearCart() async {
    final confirmed = await showCupertinoDialog<bool>(
      context: context,
      builder: (ctx) => CupertinoAlertDialog(
        title: const Text('Vider le panier ?'),
        content: const Text('Tous les documents sélectionnés seront retirés de votre panier.'),
        actions: [
          CupertinoDialogAction(
            onPressed: () => Navigator.of(ctx).pop(false),
            child: const Text('Annuler'),
          ),
          CupertinoDialogAction(
            isDestructiveAction: true,
            onPressed: () => Navigator.of(ctx).pop(true),
            child: const Text('Vider'),
          ),
        ],
      ),
    );
    if (confirmed != true || !mounted) return;
    setState(() => _actionError = null);
    try {
      await widget.cartController.clear();
    } on AuthApiException catch (e) {
      if (!mounted) return;
      setState(() => _actionError = e.message);
    }
  }

  Future<void> _submitCheckout() async {
    setState(() => _actionError = null);

    var addressId = _selectedAddress?.id ?? widget.cartController.selectedAddressId;
    if (addressId == null || addressId.isEmpty) {
      final picked = await _pickAddress();
      if (!mounted || picked == null) return;
      addressId = picked.id;
    }

    if (_selectedPaymentMethod == 'wallet' && _pinController.text.trim().length < 4) {
      setState(() {
        _actionError = 'Veuillez saisir votre code PIN portefeuille pour valider le paiement.';
      });
      return;
    }

    if (_selectedPaymentMethod == 'mobile_money' && _phoneController.text.trim().length < 8) {
      setState(() {
        _actionError = 'Veuillez saisir votre numéro Mobile Money.';
      });
      return;
    }

    try {
      final result = await widget.cartController.checkout(
        paymentMethod: _selectedPaymentMethod,
        deliveryAddressId: addressId,
        pin: _selectedPaymentMethod == 'wallet' ? _pinController.text.trim() : null,
        phone: _selectedPaymentMethod == 'mobile_money' ? _phoneController.text.trim() : null,
      );
      if (!mounted) return;
      _pinController.clear();
      setState(() {
        _checkoutResult = result;
        _actionError = null;
      });
    } on AuthApiException catch (e) {
      if (!mounted) return;
      setState(() => _actionError = e.message);
    } catch (_) {
      if (!mounted) return;
      setState(() => _actionError = 'Impossible de finaliser la commande pour le moment.');
    }
  }

  @override
  Widget build(BuildContext context) {
    final surface = CupertinoDynamicColor.resolve(NrisaTheme.surfaceElevated, context);
    final primaryText = CupertinoDynamicColor.resolve(NrisaTheme.textPrimary, context);
    final secondaryText = CupertinoDynamicColor.resolve(NrisaTheme.textSecondary, context);
    final accent = CupertinoDynamicColor.resolve(NrisaTheme.accent, context);
    final danger = CupertinoDynamicColor.resolve(NrisaTheme.danger, context);
    final success = CupertinoDynamicColor.resolve(NrisaTheme.success, context);
    final fill = CupertinoDynamicColor.resolve(CupertinoColors.tertiarySystemFill, context);
    final separator = CupertinoDynamicColor.resolve(NrisaTheme.separator, context);

    return ListenableBuilder(
      listenable: Listenable.merge([widget.cartController, widget.authController]),
      builder: (context, _) {
        final isAuthenticated = widget.authController.mode == AuthMode.authenticated;
        final cart = widget.cartController.cart;
        final summary = cart.summary;
        final items = cart.items;
        final busy = widget.cartController.isMutating;

        final enabledMethods = cart.paymentMethods.where((m) => m.enabled).toList();
        if (enabledMethods.isNotEmpty &&
            !enabledMethods.any((m) => m.method == _selectedPaymentMethod)) {
          _selectedPaymentMethod = enabledMethods.first.method;
        }
        final activeMethodOption = enabledMethods
            .where((m) => m.method == _selectedPaymentMethod)
            .firstOrNull;
        final displayTotal = activeMethodOption != null
            ? activeMethodOption.totalCharged
            : summary.estimatedTotalAmount;

        return CupertinoPageScaffold(
          navigationBar: CupertinoNavigationBar(
            middle: const Text('Mon panier'),
            trailing: isAuthenticated && items.isNotEmpty && _checkoutResult == null
                ? CupertinoButton(
                    padding: EdgeInsets.zero,
                    minimumSize: const Size(
                      NrisaTheme.minTouchTarget,
                      NrisaTheme.minTouchTarget,
                    ),
                    onPressed: busy ? null : _confirmClearCart,
                    child: Text(
                      'Vider',
                      style: TextStyle(fontSize: 14, color: danger),
                    ),
                  )
                : null,
          ),
          child: SafeArea(
            child: !isAuthenticated
                ? NrisaStateView(
                    title: 'Connectez-vous pour accéder au panier',
                    message:
                        'Ajoutez vos documents physiques au panier, suivez le sous-total et les frais de livraison, puis validez votre commande.',
                    actionLabel: 'Se connecter',
                    onAction: () {
                      showVisitorAuthPromptSheet(
                        context: context,
                        authController: widget.authController,
                        action: const PendingAuthAction(
                          reason: VisitorAuthReason.purchasePhysical,
                        ),
                      );
                    },
                  )
                : _checkoutResult != null
                    ? _buildCheckoutSuccess(
                        context: context,
                        result: _checkoutResult!,
                        surface: surface,
                        primaryText: primaryText,
                        secondaryText: secondaryText,
                        success: success,
                        accent: accent,
                      )
                    : widget.cartController.isLoading && items.isEmpty
                        ? const NrisaStateView(
                            title: 'Chargement du panier',
                            message: 'Calcul de vos articles et frais de livraison…',
                            isLoading: true,
                          )
                        : items.isEmpty
                            ? NrisaStateView(
                                title: 'Votre panier est vide',
                                message:
                                    'Ajoutez des documents physiques depuis le catalogue. Les documents numériques restent accessibles directement via votre abonnement.',
                                actionLabel: 'Parcourir le catalogue',
                                onAction: () => Navigator.of(context).pop(),
                              )
                            : ListView(
                                padding: const EdgeInsets.all(16),
                                children: [
                                  if (_actionError != null ||
                                      widget.cartController.errorMessage != null) ...[
                                    Container(
                                      padding: const EdgeInsets.all(12),
                                      margin: const EdgeInsets.only(bottom: 12),
                                      decoration: BoxDecoration(
                                        color: danger.withValues(alpha: 0.12),
                                        borderRadius: BorderRadius.circular(NrisaTheme.radiusSm),
                                      ),
                                      child: Text(
                                        _actionError ?? widget.cartController.errorMessage!,
                                        style: TextStyle(
                                          fontSize: 13.5,
                                          fontWeight: FontWeight.w500,
                                          color: danger,
                                        ),
                                      ),
                                    ),
                                  ],
                                  for (final item in items) ...[
                                    _CartItemCard(
                                      item: item,
                                      apiBaseUrl: widget.apiBaseUrl,
                                      busy: busy,
                                      surface: surface,
                                      primaryText: primaryText,
                                      secondaryText: secondaryText,
                                      danger: danger,
                                      fill: fill,
                                      onDecrement: () => _updateQuantity(item, item.quantity - 1),
                                      onIncrement: () => _updateQuantity(item, item.quantity + 1),
                                      onRemove: () => _removeItem(item),
                                    ),
                                    const SizedBox(height: 12),
                                  ],
                                  // Bloc Adresse de livraison
                                  Container(
                                    padding: const EdgeInsets.all(16),
                                    decoration: BoxDecoration(
                                      color: surface,
                                      borderRadius: BorderRadius.circular(NrisaTheme.radiusMd),
                                    ),
                                    child: Row(
                                      children: [
                                        Icon(CupertinoIcons.location_solid, size: 20, color: accent),
                                        const SizedBox(width: 10),
                                        Expanded(
                                          child: Column(
                                            crossAxisAlignment: CrossAxisAlignment.start,
                                            children: [
                                              Text(
                                                'Adresse de livraison',
                                                style: TextStyle(
                                                  fontSize: 12.5,
                                                  fontWeight: FontWeight.w600,
                                                  color: secondaryText,
                                                ),
                                              ),
                                              const SizedBox(height: 2),
                                              Text(
                                                _selectedAddress != null
                                                    ? '${_selectedAddress!.addressLine}, ${_selectedAddress!.city}'
                                                    : (cart.deliveryAddressId != null
                                                        ? 'Adresse par défaut sélectionnée'
                                                        : 'Aucune adresse sélectionnée'),
                                                style: TextStyle(
                                                  fontSize: 14,
                                                  fontWeight: FontWeight.w500,
                                                  color: primaryText,
                                                ),
                                              ),
                                            ],
                                          ),
                                        ),
                                        CupertinoButton(
                                          padding: const EdgeInsets.symmetric(horizontal: 8),
                                          minimumSize: const Size(
                                            NrisaTheme.minTouchTarget,
                                            NrisaTheme.minTouchTarget,
                                          ),
                                          onPressed: busy ? null : _pickAddress,
                                          child: Text(
                                            _selectedAddress != null || cart.deliveryAddressId != null
                                                ? 'Modifier'
                                                : 'Choisir',
                                            style: TextStyle(
                                              fontSize: 14,
                                              fontWeight: FontWeight.w600,
                                              color: accent,
                                            ),
                                          ),
                                        ),
                                      ],
                                    ),
                                  ),
                                  const SizedBox(height: 12),
                                  // Bloc Récapitulatif (Nombre de docs, sous-total, livraison, total estimé)
                                  Container(
                                    padding: const EdgeInsets.all(16),
                                    decoration: BoxDecoration(
                                      color: surface,
                                      borderRadius: BorderRadius.circular(NrisaTheme.radiusMd),
                                    ),
                                    child: Column(
                                      crossAxisAlignment: CrossAxisAlignment.stretch,
                                      children: [
                                        Text(
                                          'Récapitulatif du panier',
                                          style: TextStyle(
                                            fontSize: 14,
                                            fontWeight: FontWeight.w700,
                                            color: primaryText,
                                          ),
                                        ),
                                        const SizedBox(height: 12),
                                        _SummaryRow(
                                          label: 'Documents choisis',
                                          value:
                                              '${summary.distinctDocumentsCount} doc. (${summary.totalQuantity} ex.)',
                                          primaryText: primaryText,
                                          secondaryText: secondaryText,
                                        ),
                                        _SummaryRow(
                                          label: 'Sous-total',
                                          value: formatCatalogPrice(
                                            summary.subtotalAmount,
                                            summary.currency,
                                          ),
                                          primaryText: primaryText,
                                          secondaryText: secondaryText,
                                        ),
                                        _SummaryRow(
                                          label: summary.deliveryFeeEstimatedWithoutAddress
                                              ? 'Livraison estimée'
                                              : 'Livraison',
                                          value: formatCatalogPrice(
                                            summary.estimatedDeliveryFee,
                                            summary.currency,
                                          ),
                                          primaryText: primaryText,
                                          secondaryText: secondaryText,
                                        ),
                                        if (activeMethodOption != null &&
                                            activeMethodOption.feeAmount > 0)
                                          _SummaryRow(
                                            label: 'Frais de paiement',
                                            value: formatCatalogPrice(
                                              activeMethodOption.feeAmount,
                                              summary.currency,
                                            ),
                                            primaryText: primaryText,
                                            secondaryText: secondaryText,
                                          ),
                                        Container(
                                          height: 0.5,
                                          color: separator.withValues(alpha: 0.5),
                                          margin: const EdgeInsets.symmetric(vertical: 10),
                                        ),
                                        _SummaryRow(
                                          label: 'Total estimé',
                                          value: formatCatalogPrice(
                                            displayTotal,
                                            summary.currency,
                                          ),
                                          primaryText: accent,
                                          secondaryText: primaryText,
                                          bold: true,
                                        ),
                                      ],
                                    ),
                                  ),
                                  const SizedBox(height: 12),
                                  // Moyen de paiement
                                  if (enabledMethods.isNotEmpty) ...[
                                    Container(
                                      padding: const EdgeInsets.all(16),
                                      decoration: BoxDecoration(
                                        color: surface,
                                        borderRadius: BorderRadius.circular(NrisaTheme.radiusMd),
                                      ),
                                      child: Column(
                                        crossAxisAlignment: CrossAxisAlignment.stretch,
                                        children: [
                                          Text(
                                            'Moyen de paiement',
                                            style: TextStyle(
                                              fontSize: 14,
                                              fontWeight: FontWeight.w700,
                                              color: primaryText,
                                            ),
                                          ),
                                          const SizedBox(height: 10),
                                          for (final option in enabledMethods)
                                            CupertinoButton(
                                              padding: const EdgeInsets.symmetric(vertical: 8),
                                              minimumSize: const Size(
                                                NrisaTheme.minTouchTarget,
                                                NrisaTheme.minTouchTarget,
                                              ),
                                              onPressed: busy
                                                  ? null
                                                  : () => setState(
                                                        () => _selectedPaymentMethod = option.method,
                                                      ),
                                              child: Row(
                                                children: [
                                                  Icon(
                                                    _selectedPaymentMethod == option.method
                                                        ? CupertinoIcons.checkmark_circle_fill
                                                        : CupertinoIcons.circle,
                                                    size: 20,
                                                    color: _selectedPaymentMethod == option.method
                                                        ? accent
                                                        : secondaryText,
                                                  ),
                                                  const SizedBox(width: 10),
                                                  Expanded(
                                                    child: Text(
                                                      option.label,
                                                      style: TextStyle(
                                                        fontSize: 14.5,
                                                        color: primaryText,
                                                      ),
                                                    ),
                                                  ),
                                                  Text(
                                                    option.feePercent > 0
                                                        ? '+${option.feePercent}%'
                                                        : '0 %',
                                                    style: TextStyle(
                                                      fontSize: 12.5,
                                                      color: secondaryText,
                                                    ),
                                                  ),
                                                ],
                                              ),
                                            ),
                                          if (_selectedPaymentMethod == 'wallet') ...[
                                            const SizedBox(height: 10),
                                            NrisaTextField(
                                              label: 'Code PIN portefeuille',
                                              controller: _pinController,
                                              placeholder: 'Saisissez votre code PIN',
                                              obscureText: true,
                                              keyboardType: TextInputType.number,
                                              enabled: !busy,
                                            ),
                                          ] else if (_selectedPaymentMethod == 'mobile_money') ...[
                                            const SizedBox(height: 10),
                                            NrisaTextField(
                                              label: 'Numéro Mobile Money',
                                              controller: _phoneController,
                                              placeholder: '+226 70 00 00 00',
                                              keyboardType: TextInputType.phone,
                                              enabled: !busy,
                                            ),
                                          ],
                                        ],
                                      ),
                                    ),
                                    const SizedBox(height: 16),
                                  ],
                                  NrisaButton(
                                    label: 'Passer à la commande (${formatCatalogPrice(displayTotal, summary.currency)})',
                                    isLoading: busy,
                                    onPressed: (busy || summary.hasUnavailableItems)
                                        ? null
                                        : _submitCheckout,
                                  ),
                                  const SizedBox(height: 24),
                                ],
                              ),
          ),
        );
      },
    );
  }

  Widget _buildCheckoutSuccess({
    required BuildContext context,
    required CartCheckoutResult result,
    required Color surface,
    required Color primaryText,
    required Color secondaryText,
    required Color success,
    required Color accent,
  }) {
    return ListView(
      padding: const EdgeInsets.all(20),
      children: [
        Container(
          padding: const EdgeInsets.all(20),
          decoration: BoxDecoration(
            color: surface,
            borderRadius: BorderRadius.circular(NrisaTheme.radiusMd),
          ),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              Icon(CupertinoIcons.checkmark_seal_fill, size: 48, color: success),
              const SizedBox(height: 12),
              Text(
                result.paidCount > 0 ? 'Commande confirmée !' : 'Commande créée',
                textAlign: TextAlign.center,
                style: TextStyle(
                  fontSize: 20,
                  fontWeight: FontWeight.w700,
                  color: primaryText,
                ),
              ),
              const SizedBox(height: 8),
              Text(
                '${result.orders.length} commande(s) physique(s) enregistrée(s) · Total : ${formatCatalogPrice(result.totalCharged, result.currency)}',
                textAlign: TextAlign.center,
                style: TextStyle(fontSize: 14, color: secondaryText),
              ),
              const SizedBox(height: 16),
              for (final order in result.orders) ...[
                Padding(
                  padding: const EdgeInsets.symmetric(vertical: 6),
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Text(
                        order.documentTitle,
                        style: TextStyle(
                          fontSize: 15,
                          fontWeight: FontWeight.w600,
                          color: primaryText,
                        ),
                      ),
                      if (order.handoffCode != null)
                        Text(
                          'Code de remise livreur : ${order.handoffCode}',
                          style: TextStyle(
                            fontSize: 13.5,
                            fontWeight: FontWeight.w600,
                            color: accent,
                          ),
                        ),
                      if (order.instructions != null && order.instructions!.isNotEmpty)
                        Text(
                          order.instructions!,
                          style: TextStyle(fontSize: 13, color: secondaryText),
                        ),
                      if (!order.paid && PaymentCheckoutLauncher.isSafeCheckoutUrl(order.checkoutUrl)) ...[
                        const SizedBox(height: 8),
                        NrisaButton(
                          label: 'Ouvrir la page de paiement',
                          onPressed: () {
                            PaymentCheckoutLauncher.openCheckoutUrl(order.checkoutUrl);
                          },
                        ),
                      ],
                    ],
                  ),
                ),
              ],
              const SizedBox(height: 18),
              NrisaButton(
                label: 'Voir mes commandes',
                onPressed: () {
                  Navigator.of(context).pushReplacement(
                    CupertinoPageRoute<void>(
                      builder: (_) => ClientOrdersScreen(
                        authController: widget.authController,
                        orderClient: widget.orderClient,
                        apiBaseUrl: widget.apiBaseUrl,
                      ),
                    ),
                  );
                },
              ),
            ],
          ),
        ),
      ],
    );
  }
}

class _CartItemCard extends StatelessWidget {
  const _CartItemCard({
    required this.item,
    required this.busy,
    required this.surface,
    required this.primaryText,
    required this.secondaryText,
    required this.danger,
    required this.fill,
    required this.onDecrement,
    required this.onIncrement,
    required this.onRemove,
    this.apiBaseUrl,
  });

  final CartItem item;
  final String? apiBaseUrl;
  final bool busy;
  final Color surface;
  final Color primaryText;
  final Color secondaryText;
  final Color danger;
  final Color fill;
  final VoidCallback onDecrement;
  final VoidCallback onIncrement;
  final VoidCallback onRemove;

  @override
  Widget build(BuildContext context) {
    final maxAllowed = item.stockQuantity.clamp(1, 20);
    return Container(
      padding: const EdgeInsets.all(14),
      decoration: BoxDecoration(
        color: surface,
        borderRadius: BorderRadius.circular(NrisaTheme.radiusMd),
      ),
      child: Row(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          CatalogCoverBox(
            hasCover: item.hasCover,
            coverUrl: item.coverUrl,
            docType: CatalogDocumentType.physical,
            apiBaseUrl: apiBaseUrl,
            width: 60,
            height: 82,
          ),
          const SizedBox(width: 12),
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Row(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Expanded(
                      child: Text(
                        item.title,
                        maxLines: 2,
                        overflow: TextOverflow.ellipsis,
                        style: TextStyle(
                          fontSize: 15,
                          fontWeight: FontWeight.w600,
                          color: primaryText,
                        ),
                      ),
                    ),
                    Semantics(
                      button: true,
                      label: 'Retirer ${item.title} du panier',
                      child: CupertinoButton(
                        padding: EdgeInsets.zero,
                        minimumSize: const Size(36, 36),
                        onPressed: busy ? null : onRemove,
                        child: Icon(CupertinoIcons.trash, size: 18, color: danger),
                      ),
                    ),
                  ],
                ),
                Text(
                  '${formatCatalogPrice(item.unitPrice, item.currency)} · ${item.sellerName}',
                  style: TextStyle(fontSize: 12.5, color: secondaryText),
                ),
                if (!item.available && item.unavailableReason != null) ...[
                  const SizedBox(height: 6),
                  Text(
                    item.unavailableReason!,
                    style: TextStyle(fontSize: 12.5, fontWeight: FontWeight.w600, color: danger),
                  ),
                ],
                const SizedBox(height: 10),
                Row(
                  children: [
                    Container(
                      decoration: BoxDecoration(
                        color: fill,
                        borderRadius: BorderRadius.circular(8),
                      ),
                      child: Row(
                        mainAxisSize: MainAxisSize.min,
                        children: [
                          Semantics(
                            button: true,
                            label: 'Diminuer quantité ${item.title}',
                            child: CupertinoButton(
                              padding: EdgeInsets.zero,
                              minimumSize: const Size(36, 36),
                              onPressed: busy ? null : onDecrement,
                              child: const Icon(CupertinoIcons.minus, size: 16),
                            ),
                          ),
                          Padding(
                            padding: const EdgeInsets.symmetric(horizontal: 8),
                            child: Text(
                              '${item.quantity}',
                              style: TextStyle(
                                fontSize: 14,
                                fontWeight: FontWeight.w700,
                                color: primaryText,
                              ),
                            ),
                          ),
                          Semantics(
                            button: true,
                            label: 'Augmenter quantité ${item.title}',
                            child: CupertinoButton(
                              padding: EdgeInsets.zero,
                              minimumSize: const Size(36, 36),
                              onPressed: (busy || item.quantity >= maxAllowed) ? null : onIncrement,
                              child: const Icon(CupertinoIcons.plus, size: 16),
                            ),
                          ),
                        ],
                      ),
                    ),
                    const Spacer(),
                    Text(
                      formatCatalogPrice(item.lineSubtotal, item.currency),
                      style: TextStyle(
                        fontSize: 15,
                        fontWeight: FontWeight.w700,
                        color: primaryText,
                      ),
                    ),
                  ],
                ),
              ],
            ),
          ),
        ],
      ),
    );
  }
}

class _SummaryRow extends StatelessWidget {
  const _SummaryRow({
    required this.label,
    required this.value,
    required this.primaryText,
    required this.secondaryText,
    this.bold = false,
  });

  final String label;
  final String value;
  final Color primaryText;
  final Color secondaryText;
  final bool bold;

  @override
  Widget build(BuildContext context) {
    return Padding(
      padding: const EdgeInsets.symmetric(vertical: 4),
      child: Row(
        children: [
          Expanded(
            child: Text(
              label,
              style: TextStyle(
                fontSize: bold ? 16 : 14,
                fontWeight: bold ? FontWeight.w700 : FontWeight.w400,
                color: secondaryText,
              ),
            ),
          ),
          Text(
            value,
            style: TextStyle(
              fontSize: bold ? 17 : 14.5,
              fontWeight: bold ? FontWeight.w700 : FontWeight.w600,
              color: primaryText,
            ),
          ),
        ],
      ),
    );
  }
}
