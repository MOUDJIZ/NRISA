import 'dart:async';

import 'package:flutter/cupertino.dart';
import 'package:flutter/services.dart';

import '../../components/nrisa_button.dart';
import '../../components/nrisa_state_view.dart';
import '../../components/nrisa_text_field.dart';
import '../../core/payment_checkout_launcher.dart';
import '../../theme/nrisa_theme.dart';
import '../auth/auth_controller.dart';
import '../auth/auth_models.dart';
import 'delivery_address_api_client.dart';
import 'delivery_address_models.dart';
import 'delivery_address_screen.dart';
import 'device_location_service.dart';
import 'order_api_client.dart';
import 'order_models.dart';
import 'order_tracking_screen.dart';

/// Écran de commande physique : calcul du prix et des frais de livraison,
/// paiement par portefeuille (code PIN) ou paiement direct Mobile Money / carte (Étape 7.2).
class OrderCheckoutScreen extends StatefulWidget {
  const OrderCheckoutScreen({
    super.key,
    required this.documentId,
    required this.documentTitle,
    required this.initialAddress,
    required this.authController,
    this.initialQuantity = 1,
    this.orderClient,
    this.addressClient,
    this.locationService,
    this.apiBaseUrl,
  });

  final String documentId;
  final String documentTitle;
  final DeliveryAddress initialAddress;
  final AuthController authController;
  final int initialQuantity;
  final OrderApiClient? orderClient;
  final DeliveryAddressApiClient? addressClient;
  final DeviceLocationService? locationService;
  final String? apiBaseUrl;

  @override
  State<OrderCheckoutScreen> createState() => _OrderCheckoutScreenState();
}

class _OrderCheckoutScreenState extends State<OrderCheckoutScreen> {
  late final OrderApiClient _orderClient =
      widget.orderClient ?? HttpOrderApiClient(baseUrl: widget.apiBaseUrl);

  late DeliveryAddress _address = widget.initialAddress;
  late int _quantity = widget.initialQuantity.clamp(1, 20);
  bool _isLoadingQuote = true;
  String? _quoteError;
  OrderQuote? _quote;

  String _selectedMethod = 'wallet';
  bool _isSubmitting = false;
  bool _isCheckingPayment = false;
  String? _submitError;
  CreateOrderResult? _orderResult;

  final _pinController = TextEditingController();
  late final _phoneController = TextEditingController(
    text: widget.initialAddress.recipientPhone,
  );

  @override
  void initState() {
    super.initState();
    Future.microtask(_loadQuote);
  }

  @override
  void dispose() {
    _pinController.dispose();
    _phoneController.dispose();
    super.dispose();
  }

  Future<void> _loadQuote() async {
    if (!mounted) return;
    setState(() {
      _isLoadingQuote = true;
      _quoteError = null;
      _submitError = null;
    });

    try {
      final quote = await widget.authController.runAuthenticated(
        (token) => _orderClient.quoteOrder(
          accessToken: token,
          documentId: widget.documentId,
          quantity: _quantity,
          deliveryAddressId: _address.id,
        ),
      );
      if (!mounted) return;

      String nextMethod = _selectedMethod;
      final enabledMethods = quote.paymentMethods.where((m) => m.enabled).toList();
      if (enabledMethods.isNotEmpty && !enabledMethods.any((m) => m.method == nextMethod)) {
        nextMethod = enabledMethods.first.method;
      }

      setState(() {
        _quote = quote;
        _selectedMethod = nextMethod;
        _isLoadingQuote = false;
      });
    } on AuthApiException catch (e) {
      if (!mounted) return;
      setState(() {
        _quoteError = e.message;
        _isLoadingQuote = false;
      });
    } catch (_) {
      if (!mounted) return;
      setState(() {
        _quoteError = 'Impossible de calculer le montant de cette commande.';
        _isLoadingQuote = false;
      });
    }
  }

  void _changeQuantity(int delta) {
    final maxQty = _quote?.stockQuantity ?? 20;
    final next = (_quantity + delta).clamp(1, maxQty.clamp(1, 20));
    if (next == _quantity) return;
    setState(() => _quantity = next);
    unawaited(_loadQuote());
  }

  Future<void> _changeAddress() async {
    final picked = await Navigator.of(context).push<DeliveryAddress>(
      CupertinoPageRoute<DeliveryAddress>(
        builder: (_) => DeliveryAddressScreen(
          authController: widget.authController,
          addressClient: widget.addressClient,
          locationService: widget.locationService,
          apiBaseUrl: widget.apiBaseUrl,
          documentTitle: widget.documentTitle,
        ),
      ),
    );
    if (!mounted || picked == null) return;
    setState(() {
      _address = picked;
      if (_phoneController.text.trim().isEmpty) {
        _phoneController.text = picked.recipientPhone;
      }
    });
    await _loadQuote();
  }

  OrderPaymentMethodOption? get _selectedOption {
    final quote = _quote;
    if (quote == null) return null;
    return quote.paymentMethods.where((m) => m.method == _selectedMethod).firstOrNull;
  }

  Future<void> _submitOrder() async {
    final quote = _quote;
    if (quote == null || _isSubmitting) return;

    if (_selectedMethod == 'wallet' && _pinController.text.trim().length < 4) {
      setState(() => _submitError = 'Saisissez votre code PIN de paiement (4 à 6 chiffres).');
      return;
    }
    if (_selectedMethod == 'mobile_money' && _phoneController.text.trim().length < 8) {
      setState(() => _submitError = 'Saisissez un numéro Mobile Money valide.');
      return;
    }

    setState(() {
      _isSubmitting = true;
      _submitError = null;
    });

    final idemKey = 'mob_ord_${widget.documentId}_${DateTime.now().millisecondsSinceEpoch}';

    try {
      final result = await widget.authController.runAuthenticated(
        (token) => _orderClient.createOrder(
          accessToken: token,
          documentId: widget.documentId,
          quantity: _quantity,
          deliveryAddressId: _address.id,
          paymentMethod: _selectedMethod,
          pin: _selectedMethod == 'wallet' ? _pinController.text.trim() : null,
          phone: _selectedMethod == 'mobile_money' ? _phoneController.text.trim() : null,
          idempotencyKey: idemKey,
        ),
      );
      if (!mounted) return;
      if (result.paid) {
        unawaited(HapticFeedback.mediumImpact());
      }
      setState(() {
        _orderResult = result;
        _isSubmitting = false;
      });
    } on AuthApiException catch (e) {
      if (!mounted) return;
      setState(() {
        _submitError = e.message;
        _isSubmitting = false;
      });
    } catch (_) {
      if (!mounted) return;
      setState(() {
        _submitError = 'Impossible de valider le paiement pour le moment.';
        _isSubmitting = false;
      });
    }
  }

  Future<void> _checkPendingDirectPayment() async {
    final txId = _orderResult?.payment?.transactionId;
    if (txId == null || _isCheckingPayment) return;
    setState(() {
      _isCheckingPayment = true;
      _submitError = null;
    });
    try {
      final latestOrder = await widget.authController.runAuthenticated(
        (token) => _orderClient.checkOrderPayment(accessToken: token, transactionId: txId),
      );
      if (!mounted) return;
      if (latestOrder != null && latestOrder.status == 'paid') {
        unawaited(HapticFeedback.mediumImpact());
        setState(() {
          _orderResult = CreateOrderResult(
            paid: true,
            idempotentReplay: false,
            order: latestOrder,
          );
          _isCheckingPayment = false;
        });
      } else {
        setState(() {
          _isCheckingPayment = false;
          _submitError = 'Paiement encore en attente de confirmation par l’agrégateur.';
        });
      }
    } on AuthApiException catch (e) {
      if (!mounted) return;
      setState(() {
        _submitError = e.message;
        _isCheckingPayment = false;
      });
    }
  }

  @override
  Widget build(BuildContext context) {
    final bg = CupertinoDynamicColor.resolve(NrisaTheme.backgroundGrouped, context);
    return CupertinoPageScaffold(
      backgroundColor: bg,
      navigationBar: const CupertinoNavigationBar(
        middle: Text('Finaliser la commande'),
      ),
      child: SafeArea(
        child: _orderResult != null
            ? _buildResultView(context, _orderResult!)
            : _isLoadingQuote
                ? const Center(child: CupertinoActivityIndicator(radius: 14))
                : _quoteError != null || _quote == null
                    ? NrisaStateView(
                        title: 'Commande indisponible',
                        message: _quoteError ?? 'Impossible de préparer cette commande.',
                        actionLabel: 'Réessayer',
                        onAction: _loadQuote,
                      )
                    : _buildCheckoutForm(context, _quote!),
      ),
    );
  }

  Widget _buildResultView(BuildContext context, CreateOrderResult result) {
    final surface = CupertinoDynamicColor.resolve(NrisaTheme.surfaceElevated, context);
    final accent = CupertinoDynamicColor.resolve(NrisaTheme.accent, context);
    final success = CupertinoDynamicColor.resolve(NrisaTheme.success, context);
    final primaryText = CupertinoDynamicColor.resolve(NrisaTheme.textPrimary, context);
    final secondaryText = CupertinoDynamicColor.resolve(NrisaTheme.textSecondary, context);
    final separator = CupertinoDynamicColor.resolve(NrisaTheme.separator, context);
    final danger = CupertinoDynamicColor.resolve(NrisaTheme.danger, context);

    return ListView(
      padding: const EdgeInsets.all(20),
      children: [
        Container(
          padding: const EdgeInsets.all(20),
          decoration: BoxDecoration(
            color: surface,
            borderRadius: BorderRadius.circular(NrisaTheme.radiusMd),
            border: Border.all(color: separator, width: 0.6),
          ),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              Icon(
                result.paid
                    ? CupertinoIcons.checkmark_seal_fill
                    : CupertinoIcons.clock_fill,
                color: result.paid ? success : accent,
                size: 44,
              ),
              const SizedBox(height: 12),
              Text(
                result.paid ? 'Commande confirmée' : 'Paiement en attente',
                textAlign: TextAlign.center,
                style: TextStyle(
                  fontSize: 20,
                  fontWeight: FontWeight.w700,
                  color: primaryText,
                ),
              ),
              const SizedBox(height: 8),
              Text(
                '${result.order.documentTitle} (x${result.order.quantity})',
                textAlign: TextAlign.center,
                style: TextStyle(fontSize: 15, fontWeight: FontWeight.w500, color: primaryText),
              ),
              const SizedBox(height: 4),
              Text(
                'Total : ${result.order.totalCharged} ${result.order.currency}',
                textAlign: TextAlign.center,
                style: TextStyle(fontSize: 14, color: secondaryText),
              ),
              if (result.paid && result.order.handoffCode != null) ...[
                const SizedBox(height: 16),
                Container(
                  padding: const EdgeInsets.all(14),
                  decoration: BoxDecoration(
                    color: accent.withValues(alpha: 0.10),
                    borderRadius: BorderRadius.circular(NrisaTheme.radiusSm),
                  ),
                  child: Column(
                    children: [
                      Text(
                        'CODE DE REMISE AU LIVREUR',
                        style: TextStyle(
                          fontSize: 11,
                          fontWeight: FontWeight.w700,
                          color: accent,
                          letterSpacing: 0.6,
                        ),
                      ),
                      const SizedBox(height: 4),
                      Text(
                        result.order.handoffCode!,
                        key: const Key('nrisa_order_handoff_code'),
                        style: TextStyle(
                          fontSize: 28,
                          fontWeight: FontWeight.w700,
                          letterSpacing: 6,
                          color: primaryText,
                        ),
                      ),
                    ],
                  ),
                ),
              ],
              if (!result.paid && result.payment?.instructions != null) ...[
                const SizedBox(height: 16),
                Text(
                  result.payment!.instructions!,
                  style: TextStyle(fontSize: 14, color: secondaryText, height: 1.4),
                ),
                const SizedBox(height: 14),
                if (PaymentCheckoutLauncher.isSafeCheckoutUrl(result.payment?.checkoutUrl)) ...[
                  NrisaButton(
                    label: 'Ouvrir la page de paiement',
                    onPressed: () async {
                      final opened = await PaymentCheckoutLauncher.openCheckoutUrl(
                        result.payment?.checkoutUrl,
                      );
                      if (!opened && mounted) {
                        setState(() {
                          _submitError =
                              'Impossible d’ouvrir la page de paiement sécurisée.';
                        });
                      }
                    },
                  ),
                  const SizedBox(height: 10),
                ],
                NrisaButton(
                  label: 'Vérifier le paiement',
                  isLoading: _isCheckingPayment,
                  onPressed: _checkPendingDirectPayment,
                ),
              ],
              if (_submitError != null) ...[
                const SizedBox(height: 10),
                Text(
                  _submitError!,
                  textAlign: TextAlign.center,
                  style: TextStyle(fontSize: 13, color: danger),
                ),
              ],
            ],
          ),
        ),
        const SizedBox(height: 16),
        if (result.paid) ...[
          NrisaButton(
            label: 'Suivre ma commande',
            onPressed: () {
              Navigator.of(context).push(
                CupertinoPageRoute<void>(
                  builder: (_) => OrderTrackingScreen(
                    orderId: result.order.id,
                    authController: widget.authController,
                    orderClient: _orderClient,
                    apiBaseUrl: widget.apiBaseUrl,
                  ),
                ),
              );
            },
          ),
          const SizedBox(height: 10),
        ],
        NrisaButton(
          label: 'Retour au catalogue',
          variant: NrisaButtonVariant.secondary,
          onPressed: () => Navigator.of(context).pop(result.order),
        ),
      ],
    );
  }

  Widget _buildCheckoutForm(BuildContext context, OrderQuote quote) {
    final surface = CupertinoDynamicColor.resolve(NrisaTheme.surfaceElevated, context);
    final accent = CupertinoDynamicColor.resolve(NrisaTheme.accent, context);
    final primaryText = CupertinoDynamicColor.resolve(NrisaTheme.textPrimary, context);
    final secondaryText = CupertinoDynamicColor.resolve(NrisaTheme.textSecondary, context);
    final separator = CupertinoDynamicColor.resolve(NrisaTheme.separator, context);
    final danger = CupertinoDynamicColor.resolve(NrisaTheme.danger, context);

    final option = _selectedOption;
    final finalTotal = option?.totalCharged ?? quote.orderTotalAmount;
    final paymentFee = option?.feeAmount ?? 0;

    return Column(
      children: [
        Expanded(
          child: ListView(
            padding: const EdgeInsets.fromLTRB(16, 16, 16, 24),
            children: [
              // 1. Document & quantité
              Container(
                padding: const EdgeInsets.all(14),
                decoration: BoxDecoration(
                  color: surface,
                  borderRadius: BorderRadius.circular(NrisaTheme.radiusMd),
                  border: Border.all(color: separator, width: 0.5),
                ),
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text(
                      quote.documentTitle,
                      style: TextStyle(
                        fontSize: 16,
                        fontWeight: FontWeight.w600,
                        color: primaryText,
                      ),
                    ),
                    const SizedBox(height: 4),
                    Text(
                      '${quote.unitPrice} ${quote.currency} / exemplaire · Stock : ${quote.stockQuantity}',
                      style: TextStyle(fontSize: 13, color: secondaryText),
                    ),
                    const SizedBox(height: 12),
                    Row(
                      children: [
                        Text(
                          'Quantité',
                          style: TextStyle(
                            fontSize: 15,
                            fontWeight: FontWeight.w500,
                            color: primaryText,
                          ),
                        ),
                        const Spacer(),
                        CupertinoButton(
                          key: const Key('nrisa_qty_minus'),
                          padding: EdgeInsets.zero,
                          minimumSize: const Size(NrisaTheme.minTouchTarget, NrisaTheme.minTouchTarget),
                          onPressed: _quantity > 1 ? () => _changeQuantity(-1) : null,
                          child: const Icon(CupertinoIcons.minus_circle, size: 26),
                        ),
                        Padding(
                          padding: const EdgeInsets.symmetric(horizontal: 10),
                          child: Text(
                            '$_quantity',
                            key: const Key('nrisa_qty_value'),
                            style: TextStyle(
                              fontSize: 17,
                              fontWeight: FontWeight.w600,
                              color: primaryText,
                            ),
                          ),
                        ),
                        CupertinoButton(
                          key: const Key('nrisa_qty_plus'),
                          padding: EdgeInsets.zero,
                          minimumSize: const Size(NrisaTheme.minTouchTarget, NrisaTheme.minTouchTarget),
                          onPressed: _quantity < quote.stockQuantity
                              ? () => _changeQuantity(1)
                              : null,
                          child: const Icon(CupertinoIcons.plus_circle, size: 26),
                        ),
                      ],
                    ),
                  ],
                ),
              ),
              const SizedBox(height: 14),

              // 2. Adresse de livraison confirmée
              Container(
                padding: const EdgeInsets.all(14),
                decoration: BoxDecoration(
                  color: surface,
                  borderRadius: BorderRadius.circular(NrisaTheme.radiusMd),
                  border: Border.all(color: separator, width: 0.5),
                ),
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Row(
                      children: [
                        Expanded(
                          child: Text(
                            'Livraison — ${_address.label}',
                            style: TextStyle(
                              fontSize: 15,
                              fontWeight: FontWeight.w600,
                              color: primaryText,
                            ),
                          ),
                        ),
                        CupertinoButton(
                          padding: EdgeInsets.zero,
                          minimumSize: const Size(NrisaTheme.minTouchTarget, 36),
                          onPressed: _changeAddress,
                          child: Text(
                            'Changer',
                            style: TextStyle(fontSize: 14, color: accent),
                          ),
                        ),
                      ],
                    ),
                    Text(
                      '${_address.addressLine}, ${_address.city}',
                      style: TextStyle(fontSize: 14, color: secondaryText),
                    ),
                    const SizedBox(height: 2),
                    Text(
                      '${_address.recipientName} · ${_address.recipientPhone}',
                      style: TextStyle(fontSize: 13, color: secondaryText),
                    ),
                  ],
                ),
              ),
              const SizedBox(height: 14),

              // 3. Moyen de paiement
              Text(
                'MOYEN DE PAIEMENT',
                style: TextStyle(
                  fontSize: 12,
                  fontWeight: FontWeight.w600,
                  color: secondaryText,
                  letterSpacing: 0.4,
                ),
              ),
              const SizedBox(height: 8),
              ...quote.paymentMethods.where((m) => m.enabled).map((methodOpt) {
                final isSelected = methodOpt.method == _selectedMethod;
                final label = switch (methodOpt.method) {
                  'wallet' => 'Portefeuille NRISA',
                  'mobile_money' => 'Mobile Money',
                  _ => 'Carte bancaire',
                };
                return Padding(
                  padding: const EdgeInsets.only(bottom: 8),
                  child: GestureDetector(
                    onTap: () => setState(() {
                      _selectedMethod = methodOpt.method;
                      _submitError = null;
                    }),
                    child: Container(
                      padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 12),
                      decoration: BoxDecoration(
                        color: surface,
                        borderRadius: BorderRadius.circular(NrisaTheme.radiusSm),
                        border: Border.all(
                          color: isSelected ? accent : separator,
                          width: isSelected ? 1.5 : 0.6,
                        ),
                      ),
                      child: Row(
                        children: [
                          Icon(
                            isSelected
                                ? CupertinoIcons.checkmark_circle_fill
                                : CupertinoIcons.circle,
                            color: isSelected ? accent : secondaryText,
                            size: 20,
                          ),
                          const SizedBox(width: 10),
                          Expanded(
                            child: Text(
                              label,
                              style: TextStyle(
                                fontSize: 15,
                                fontWeight: FontWeight.w500,
                                color: primaryText,
                              ),
                            ),
                          ),
                          Text(
                            methodOpt.feeAmount > 0
                                ? '+${methodOpt.feeAmount} ${quote.currency}'
                                : 'Sans frais',
                            style: TextStyle(fontSize: 13, color: secondaryText),
                          ),
                        ],
                      ),
                    ),
                  ),
                );
              }),
              if (_selectedMethod == 'wallet') ...[
                const SizedBox(height: 6),
                NrisaTextField(
                  label: 'Code PIN de paiement',
                  placeholder: '4 à 6 chiffres',
                  obscureText: true,
                  keyboardType: TextInputType.number,
                  controller: _pinController,
                ),
              ] else if (_selectedMethod == 'mobile_money') ...[
                const SizedBox(height: 6),
                NrisaTextField(
                  label: 'Numéro Mobile Money',
                  placeholder: '+226 70 00 00 00',
                  keyboardType: TextInputType.phone,
                  controller: _phoneController,
                ),
              ],
              const SizedBox(height: 16),

              // 4. Récapitulatif détaillé des prix
              Container(
                padding: const EdgeInsets.all(14),
                decoration: BoxDecoration(
                  color: surface,
                  borderRadius: BorderRadius.circular(NrisaTheme.radiusMd),
                  border: Border.all(color: separator, width: 0.5),
                ),
                child: Column(
                  children: [
                    _PriceRow(
                      label: 'Sous-total (x${quote.quantity})',
                      value: '${quote.subtotalAmount} ${quote.currency}',
                    ),
                    const SizedBox(height: 6),
                    _PriceRow(
                      label: quote.pricingMode == 'flat'
                          ? 'Frais de livraison (forfait)'
                          : 'Frais de livraison (${quote.distanceKm.toStringAsFixed(1)} km)',
                      value: '${quote.deliveryFee} ${quote.currency}',
                    ),
                    if (paymentFee > 0) ...[
                      const SizedBox(height: 6),
                      _PriceRow(
                        label: 'Frais de paiement',
                        value: '$paymentFee ${quote.currency}',
                      ),
                    ],
                    Padding(
                      padding: const EdgeInsets.symmetric(vertical: 10),
                      child: Container(height: 0.6, color: separator),
                    ),
                    _PriceRow(
                      label: 'Total à payer',
                      value: '$finalTotal ${quote.currency}',
                      bold: true,
                    ),
                  ],
                ),
              ),
              if (_submitError != null) ...[
                const SizedBox(height: 12),
                Text(
                  _submitError!,
                  style: TextStyle(fontSize: 13, color: danger, fontWeight: FontWeight.w500),
                ),
              ],
            ],
          ),
        ),
        Container(
          padding: const EdgeInsets.fromLTRB(16, 12, 16, 16),
          decoration: BoxDecoration(
            color: surface,
            border: Border(top: BorderSide(color: separator, width: 0.5)),
          ),
          child: NrisaButton(
            label: 'Payer $finalTotal ${quote.currency}',
            isLoading: _isSubmitting,
            onPressed: _isSubmitting ? null : _submitOrder,
          ),
        ),
      ],
    );
  }
}

class _PriceRow extends StatelessWidget {
  const _PriceRow({
    required this.label,
    required this.value,
    this.bold = false,
  });

  final String label;
  final String value;
  final bool bold;

  @override
  Widget build(BuildContext context) {
    final primaryText = CupertinoDynamicColor.resolve(NrisaTheme.textPrimary, context);
    final secondaryText = CupertinoDynamicColor.resolve(NrisaTheme.textSecondary, context);
    return Row(
      children: [
        Expanded(
          child: Text(
            label,
            style: TextStyle(
              fontSize: bold ? 16 : 14,
              fontWeight: bold ? FontWeight.w700 : FontWeight.w400,
              color: bold ? primaryText : secondaryText,
            ),
          ),
        ),
        Text(
          value,
          style: TextStyle(
            fontSize: bold ? 16 : 14,
            fontWeight: bold ? FontWeight.w700 : FontWeight.w600,
            color: primaryText,
          ),
        ),
      ],
    );
  }
}
