import 'dart:async';

import 'package:flutter/cupertino.dart';

import '../../components/nrisa_button.dart';
import '../../components/nrisa_state_view.dart';
import '../../components/nrisa_text_field.dart';
import '../../theme/nrisa_theme.dart';
import '../auth/auth_controller.dart';
import '../auth/auth_models.dart';
import '../courier/courier_models.dart';
import '../delivery_chat/delivery_chat_screen.dart';
import 'delivery_incidents_client.dart';
import 'live_delivery_map_card.dart';
import 'live_delivery_tracking_client.dart';
import 'order_api_client.dart';
import 'order_models.dart';

/// Écran de suivi détaillé d'une commande physique côté client (Étapes 7.4 & 8.3).
class OrderTrackingScreen extends StatefulWidget {
  const OrderTrackingScreen({
    super.key,
    required this.orderId,
    required this.authController,
    this.orderClient,
    this.trackingClient,
    this.incidentsClient,
    this.apiBaseUrl,
  });

  final String orderId;
  final AuthController authController;
  final OrderApiClient? orderClient;
  final LiveDeliveryTrackingClient? trackingClient;
  final DeliveryIncidentsClient? incidentsClient;
  final String? apiBaseUrl;

  @override
  State<OrderTrackingScreen> createState() => _OrderTrackingScreenState();
}

class _OrderTrackingScreenState extends State<OrderTrackingScreen> {
  late final OrderApiClient _orderClient =
      widget.orderClient ?? HttpOrderApiClient(baseUrl: widget.apiBaseUrl);
  late final LiveDeliveryTrackingClient? _trackingClient = widget.trackingClient ??
      (widget.orderClient == null
          ? HttpLiveDeliveryTrackingClient(baseUrl: widget.apiBaseUrl)
          : null);
  late final DeliveryIncidentsClient? _incidentsClient = widget.incidentsClient ??
      (widget.orderClient == null
          ? HttpDeliveryIncidentsClient(baseUrl: widget.apiBaseUrl)
          : null);

  bool _isLoading = true;
  String? _errorMessage;
  OrderTrackingDetail? _detail;
  LiveDeliveryTracking? _liveTracking;
  bool _isLiveWsConnected = false;
  StreamSubscription<LiveGpsPosition>? _liveSub;
  bool _isCancelling = false;
  bool _isHandlingIncident = false;
  String? _cancellationNotice;

  static const _activeDeliveryStatuses = {'accepted', 'picked_up', 'en_route', 'arrived'};

  @override
  void initState() {
    super.initState();
    Future.microtask(_load);
  }

  @override
  void dispose() {
    _liveSub?.cancel();
    super.dispose();
  }

  Future<void> _connectLiveTracking(OrderTrackingDetail detail) async {
    await _liveSub?.cancel();
    _liveSub = null;

    final client = _trackingClient;
    final delivery = detail.delivery;
    if (client == null ||
        delivery == null ||
        !_activeDeliveryStatuses.contains(delivery.status)) {
      if (mounted && _liveTracking != null) {
        setState(() {
          _liveTracking = null;
          _isLiveWsConnected = false;
        });
      }
      return;
    }

    try {
      final tracking = await widget.authController.runAuthenticated(
        (token) => client.getTracking(
          accessToken: token,
          deliveryId: delivery.id,
        ),
      );
      if (!mounted) return;
      setState(() {
        _liveTracking = tracking;
      });

      if (tracking.trackingActive) {
        final token = widget.authController.session?.accessToken;
        if (token != null && token.isNotEmpty) {
          setState(() => _isLiveWsConnected = true);
          _liveSub = client
              .watchLivePositions(accessToken: token, deliveryId: delivery.id)
              .listen(
                (pos) {
                  if (!mounted || _liveTracking == null) return;
                  setState(() {
                    _liveTracking = _liveTracking!.copyWithPosition(pos);
                  });
                },
                onDone: () {
                  if (!mounted) return;
                  setState(() => _isLiveWsConnected = false);
                },
                onError: (_) {
                  if (!mounted) return;
                  setState(() => _isLiveWsConnected = false);
                },
              );
        }
      }
    } catch (_) {
      // Le suivi GPS en direct reste non bloquant pour les étapes de commande
    }
  }

  Future<void> _load() async {
    if (!mounted) return;
    setState(() {
      _isLoading = true;
      _errorMessage = null;
    });

    try {
      final detail = await widget.authController.runAuthenticated(
        (token) => _orderClient.getOrderDetail(
          accessToken: token,
          orderId: widget.orderId,
        ),
      );
      if (!mounted) return;
      setState(() {
        _detail = detail;
        _isLoading = false;
      });
      unawaited(_connectLiveTracking(detail));
    } on AuthApiException catch (e) {
      if (!mounted) return;
      setState(() {
        _errorMessage = e.message;
        _isLoading = false;
      });
    } catch (_) {
      if (!mounted) return;
      setState(() {
        _errorMessage = 'Impossible de charger le suivi de cette commande.';
        _isLoading = false;
      });
    }
  }

  Future<void> _openCancelSheet() async {
    final controller = TextEditingController();
    String? validationError;

    final reason = await showNrisaSheet<String>(
      context: context,
      title: 'Annuler la commande',
      child: StatefulBuilder(
        builder: (sheetContext, setSheetState) {
          final danger = CupertinoDynamicColor.resolve(NrisaTheme.danger, sheetContext);
          final secondary = CupertinoDynamicColor.resolve(NrisaTheme.textSecondary, sheetContext);
          return Column(
            mainAxisSize: MainAxisSize.min,
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              Text(
                'Si la commande est éligible, le remboursement est crédité automatiquement dans votre portefeuille.',
                style: TextStyle(fontSize: 13, color: secondary, height: 1.35),
              ),
              const SizedBox(height: 12),
              NrisaTextField(
                label: 'Motif d’annulation',
                placeholder: 'Ex. Changement d’adresse ou délai',
                controller: controller,
              ),
              if (validationError != null) ...[
                const SizedBox(height: 8),
                Text(validationError!, style: TextStyle(fontSize: 13, color: danger)),
              ],
              const SizedBox(height: 14),
              NrisaButton(
                label: 'Confirmer l’annulation',
                variant: NrisaButtonVariant.destructive,
                onPressed: () {
                  final text = controller.text.trim();
                  if (text.length < 3) {
                    setSheetState(() => validationError = 'Précisez un motif (au moins 3 caractères).');
                    return;
                  }
                  Navigator.of(sheetContext).pop(text);
                },
              ),
            ],
          );
        },
      ),
    );
    controller.dispose();

    if (reason == null || !mounted) return;
    setState(() {
      _isCancelling = true;
      _cancellationNotice = null;
    });

    try {
      final result = await widget.authController.runAuthenticated(
        (token) => _orderClient.cancelOrder(
          accessToken: token,
          orderId: widget.orderId,
          reason: reason,
        ),
      );
      if (!mounted) return;
      setState(() {
        _isCancelling = false;
        _cancellationNotice = result.refundAmount > 0
            ? 'Commande annulée. ${result.refundAmount} ${result.currency} remboursés dans votre portefeuille.'
            : 'Commande annulée.';
      });
      await _load();
    } on AuthApiException catch (e) {
      if (!mounted) return;
      setState(() {
        _isCancelling = false;
        _cancellationNotice = e.message;
      });
    }
  }

  Future<void> _retryCourierSearch() async {
    final delivery = _detail?.delivery;
    final client = _incidentsClient;
    if (delivery == null || client == null || _isHandlingIncident) return;

    setState(() {
      _isHandlingIncident = true;
      _cancellationNotice = null;
    });
    try {
      await widget.authController.runAuthenticated(
        (token) => client.retryDeliverySearch(accessToken: token, deliveryId: delivery.id),
      );
      if (!mounted) return;
      setState(() {
        _isHandlingIncident = false;
        _cancellationNotice = 'Recherche d’un nouveau livreur relancée !';
      });
      await _load();
    } on AuthApiException catch (e) {
      if (!mounted) return;
      setState(() {
        _isHandlingIncident = false;
        _cancellationNotice = e.message;
      });
    }
  }

  Future<void> _openDisputeSheet() async {
    final delivery = _detail?.delivery;
    final client = _incidentsClient;
    if (delivery == null || client == null || _isHandlingIncident) return;

    final reasonController = TextEditingController();
    String? validationError;

    final reason = await showNrisaSheet<String>(
      context: context,
      title: 'Signaler un litige',
      child: StatefulBuilder(
        builder: (sheetCtx, setSheetState) {
          final danger = CupertinoDynamicColor.resolve(NrisaTheme.danger, sheetCtx);
          final secondary = CupertinoDynamicColor.resolve(NrisaTheme.textSecondary, sheetCtx);
          return Column(
            mainAxisSize: MainAxisSize.min,
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              Text(
                'Décrivez le problème rencontré (colis endommagé, non reçu, retard anormal). Notre équipe support examine votre dossier.',
                style: TextStyle(fontSize: 13, color: secondary, height: 1.35),
              ),
              const SizedBox(height: 12),
              NrisaTextField(
                key: const Key('nrisa_dispute_reason_input'),
                label: 'Description du problème',
                placeholder: 'Ex. Document non reçu malgré le statut indiqué',
                controller: reasonController,
              ),
              if (validationError != null) ...[
                const SizedBox(height: 8),
                Text(validationError!, style: TextStyle(fontSize: 13, color: danger)),
              ],
              const SizedBox(height: 14),
              NrisaButton(
                key: const Key('nrisa_dispute_submit_button'),
                label: 'Ouvrir le litige',
                variant: NrisaButtonVariant.destructive,
                onPressed: () {
                  final text = reasonController.text.trim();
                  if (text.length < 5) {
                    setSheetState(
                      () => validationError = 'Précisez votre demande (au moins 5 caractères).',
                    );
                    return;
                  }
                  Navigator.of(sheetCtx).pop(text);
                },
              ),
            ],
          );
        },
      ),
    );
    reasonController.dispose();

    if (reason == null || !mounted) return;
    setState(() {
      _isHandlingIncident = true;
      _cancellationNotice = null;
    });
    try {
      await widget.authController.runAuthenticated(
        (token) => client.openDispute(
          accessToken: token,
          deliveryId: delivery.id,
          category: 'other',
          reason: reason,
        ),
      );
      if (!mounted) return;
      setState(() {
        _isHandlingIncident = false;
        _cancellationNotice = 'Litige ouvert et transmis à notre équipe support.';
      });
      await _load();
    } on AuthApiException catch (e) {
      if (!mounted) return;
      setState(() {
        _isHandlingIncident = false;
        _cancellationNotice = e.message;
      });
    }
  }

  @override
  Widget build(BuildContext context) {
    final bg = CupertinoDynamicColor.resolve(NrisaTheme.backgroundGrouped, context);
    final surface = CupertinoDynamicColor.resolve(NrisaTheme.surfaceElevated, context);
    final accent = CupertinoDynamicColor.resolve(NrisaTheme.accent, context);
    final success = CupertinoDynamicColor.resolve(NrisaTheme.success, context);
    final danger = CupertinoDynamicColor.resolve(NrisaTheme.danger, context);
    final primaryText = CupertinoDynamicColor.resolve(NrisaTheme.textPrimary, context);
    final secondaryText = CupertinoDynamicColor.resolve(NrisaTheme.textSecondary, context);
    final separator = CupertinoDynamicColor.resolve(NrisaTheme.separator, context);

    final detail = _detail;

    return CupertinoPageScaffold(
      backgroundColor: bg,
      navigationBar: CupertinoNavigationBar(
        middle: const Text('Suivi de commande'),
        trailing: CupertinoButton(
          padding: EdgeInsets.zero,
          minimumSize: const Size(NrisaTheme.minTouchTarget, NrisaTheme.minTouchTarget),
          onPressed: _isLoading ? null : _load,
          child: const Icon(CupertinoIcons.refresh, size: 20),
        ),
      ),
      child: SafeArea(
        child: _isLoading && detail == null
            ? const Center(child: CupertinoActivityIndicator(radius: 14))
            : _errorMessage != null && detail == null
                ? NrisaStateView(
                    title: 'Suivi indisponible',
                    message: _errorMessage!,
                    actionLabel: 'Réessayer',
                    onAction: _load,
                  )
                : detail == null
                    ? const SizedBox.shrink()
                    : ListView(
                        padding: const EdgeInsets.fromLTRB(16, 16, 16, 28),
                        children: [
                          // Carte statut courant
                          Container(
                            padding: const EdgeInsets.all(16),
                            decoration: BoxDecoration(
                              color: surface,
                              borderRadius: BorderRadius.circular(NrisaTheme.radiusMd),
                              border: Border.all(color: separator, width: 0.6),
                            ),
                            child: Column(
                              crossAxisAlignment: CrossAxisAlignment.start,
                              children: [
                                Text(
                                  formatOrderStatusLabel(detail.order.status),
                                  style: TextStyle(
                                    fontSize: 18,
                                    fontWeight: FontWeight.w700,
                                    color: detail.order.status == 'cancelled'
                                        ? danger
                                        : detail.order.status == 'delivered'
                                            ? success
                                            : accent,
                                  ),
                                ),
                                const SizedBox(height: 6),
                                Text(
                                  '${detail.order.documentTitle} (x${detail.order.quantity})',
                                  style: TextStyle(
                                    fontSize: 15,
                                    fontWeight: FontWeight.w600,
                                    color: primaryText,
                                  ),
                                ),
                                const SizedBox(height: 2),
                                Text(
                                  'Vendeur : ${detail.order.sellerName} · Total : ${detail.order.totalCharged} ${detail.order.currency}',
                                  style: TextStyle(fontSize: 13, color: secondaryText),
                                ),
                              ],
                            ),
                          ),
                          if (detail.order.handoffCode != null &&
                              detail.order.status != 'delivered' &&
                              detail.order.status != 'cancelled') ...[
                            const SizedBox(height: 14),
                            Container(
                              padding: const EdgeInsets.all(14),
                              decoration: BoxDecoration(
                                color: accent.withValues(alpha: 0.10),
                                borderRadius: BorderRadius.circular(NrisaTheme.radiusMd),
                              ),
                              child: Row(
                                children: [
                                  Expanded(
                                    child: Column(
                                      crossAxisAlignment: CrossAxisAlignment.start,
                                      children: [
                                        Text(
                                          'CODE DE REMISE AU LIVREUR',
                                          style: TextStyle(
                                            fontSize: 11,
                                            fontWeight: FontWeight.w700,
                                            color: accent,
                                            letterSpacing: 0.5,
                                          ),
                                        ),
                                        const SizedBox(height: 2),
                                        Text(
                                          'Communiquez ce code uniquement à la réception du document.',
                                          style: TextStyle(fontSize: 12, color: secondaryText),
                                        ),
                                      ],
                                    ),
                                  ),
                                  const SizedBox(width: 12),
                                  Text(
                                    detail.order.handoffCode!,
                                    key: const Key('nrisa_tracking_handoff_code'),
                                    style: TextStyle(
                                      fontSize: 24,
                                      fontWeight: FontWeight.w700,
                                      letterSpacing: 4,
                                      color: primaryText,
                                    ),
                                  ),
                                ],
                              ),
                            ),
                          ],
                          if (_liveTracking != null && _liveTracking!.trackingActive) ...[
                            const SizedBox(height: 14),
                            LiveDeliveryMapCard(
                              tracking: _liveTracking!,
                              isLiveConnected: _isLiveWsConnected,
                            ),
                          ],
                          if (detail.delivery?.courierName != null) ...[
                            const SizedBox(height: 14),
                            Container(
                              padding: const EdgeInsets.all(14),
                              decoration: BoxDecoration(
                                color: surface,
                                borderRadius: BorderRadius.circular(NrisaTheme.radiusMd),
                                border: Border.all(color: separator, width: 0.6),
                              ),
                              child: Column(
                                crossAxisAlignment: CrossAxisAlignment.start,
                                children: [
                                  Text(
                                    'LIVREUR ATTRIBUÉ',
                                    style: TextStyle(
                                      fontSize: 11,
                                      fontWeight: FontWeight.w600,
                                      color: secondaryText,
                                      letterSpacing: 0.4,
                                    ),
                                  ),
                                  const SizedBox(height: 6),
                                  Text(
                                    detail.delivery!.courierName!,
                                    style: TextStyle(
                                      fontSize: 15,
                                      fontWeight: FontWeight.w600,
                                      color: primaryText,
                                    ),
                                  ),
                                  if (detail.delivery!.courierPhone != null) ...[
                                    const SizedBox(height: 2),
                                    Text(
                                      detail.delivery!.courierPhone!,
                                      style: TextStyle(fontSize: 14, color: accent),
                                    ),
                                  ],
                                  const SizedBox(height: 10),
                                  NrisaButton(
                                    key: const Key('nrisa_open_delivery_chat_button'),
                                    label: 'Messagerie & Appel',
                                    variant: NrisaButtonVariant.secondary,
                                    onPressed: () {
                                      Navigator.of(context).push(
                                        CupertinoPageRoute<void>(
                                          builder: (_) => DeliveryChatScreen(
                                            deliveryId: detail.delivery!.id,
                                            authController: widget.authController,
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
                          const SizedBox(height: 16),
                          Text(
                            'PROGRESSION DE LA COMMANDE',
                            style: TextStyle(
                              fontSize: 12,
                              fontWeight: FontWeight.w600,
                              color: secondaryText,
                              letterSpacing: 0.4,
                            ),
                          ),
                          const SizedBox(height: 8),
                          Container(
                            padding: const EdgeInsets.all(16),
                            decoration: BoxDecoration(
                              color: surface,
                              borderRadius: BorderRadius.circular(NrisaTheme.radiusMd),
                              border: Border.all(color: separator, width: 0.6),
                            ),
                            child: Column(
                              children: [
                                for (var i = 0; i < detail.steps.length; i += 1)
                                  _TrackingStepRow(
                                    step: detail.steps[i],
                                    isLast: i == detail.steps.length - 1,
                                  ),
                              ],
                            ),
                          ),
                          const SizedBox(height: 16),
                          Container(
                            padding: const EdgeInsets.all(14),
                            decoration: BoxDecoration(
                              color: surface,
                              borderRadius: BorderRadius.circular(NrisaTheme.radiusMd),
                              border: Border.all(color: separator, width: 0.6),
                            ),
                            child: Column(
                              crossAxisAlignment: CrossAxisAlignment.start,
                              children: [
                                Text(
                                  'ADRESSE DE LIVRAISON',
                                  style: TextStyle(
                                    fontSize: 11,
                                    fontWeight: FontWeight.w600,
                                    color: secondaryText,
                                    letterSpacing: 0.4,
                                  ),
                                ),
                                const SizedBox(height: 6),
                                Text(
                                  detail.order.deliveryAddress,
                                  style: TextStyle(fontSize: 14, color: primaryText),
                                ),
                              ],
                            ),
                          ),
                          if (_cancellationNotice != null) ...[
                            const SizedBox(height: 14),
                            Container(
                              padding: const EdgeInsets.all(12),
                              decoration: BoxDecoration(
                                color: accent.withValues(alpha: 0.12),
                                borderRadius: BorderRadius.circular(NrisaTheme.radiusSm),
                              ),
                              child: Text(
                                _cancellationNotice!,
                                style: TextStyle(
                                  fontSize: 13,
                                  fontWeight: FontWeight.w500,
                                  color: primaryText,
                                ),
                              ),
                            ),
                          ],
                          if (detail.delivery?.status == 'no_courier' &&
                              _incidentsClient != null) ...[
                            const SizedBox(height: 14),
                            Container(
                              key: const Key('nrisa_no_courier_card'),
                              padding: const EdgeInsets.all(14),
                              decoration: BoxDecoration(
                                color: surface,
                                borderRadius: BorderRadius.circular(NrisaTheme.radiusMd),
                                border: Border.all(color: danger, width: 0.9),
                              ),
                              child: Column(
                                crossAxisAlignment: CrossAxisAlignment.stretch,
                                children: [
                                  Text(
                                    'Aucun livreur disponible pour le moment',
                                    style: TextStyle(
                                      fontSize: 15,
                                      fontWeight: FontWeight.w600,
                                      color: primaryText,
                                    ),
                                  ),
                                  const SizedBox(height: 4),
                                  Text(
                                    'Vous pouvez relancer une recherche dans le secteur ou annuler avec remboursement.',
                                    style: TextStyle(fontSize: 13, color: secondaryText),
                                  ),
                                  const SizedBox(height: 12),
                                  NrisaButton(
                                    key: const Key('nrisa_retry_dispatch_button'),
                                    label: 'Relancer la recherche de livreur',
                                    isLoading: _isHandlingIncident,
                                    onPressed: _isHandlingIncident ? null : _retryCourierSearch,
                                  ),
                                ],
                              ),
                            ),
                          ],
                          if (detail.canCancel) ...[
                            const SizedBox(height: 16),
                            NrisaButton(
                              label: 'Annuler la commande',
                              variant: NrisaButtonVariant.destructive,
                              isLoading: _isCancelling,
                              onPressed: _isCancelling ? null : _openCancelSheet,
                            ),
                          ],
                          if (detail.delivery != null &&
                              _incidentsClient != null &&
                              detail.order.status != 'cancelled' &&
                              detail.order.status != 'disputed') ...[
                            const SizedBox(height: 10),
                            NrisaButton(
                              key: const Key('nrisa_open_dispute_button'),
                              label: 'Signaler un problème / Litige',
                              variant: NrisaButtonVariant.secondary,
                              isLoading: _isHandlingIncident,
                              onPressed: _isHandlingIncident ? null : _openDisputeSheet,
                            ),
                          ],
                        ],
                      ),
      ),
    );
  }
}

class _TrackingStepRow extends StatelessWidget {
  const _TrackingStepRow({
    required this.step,
    required this.isLast,
  });

  final OrderTrackingStep step;
  final bool isLast;

  @override
  Widget build(BuildContext context) {
    final accent = CupertinoDynamicColor.resolve(NrisaTheme.accent, context);
    final success = CupertinoDynamicColor.resolve(NrisaTheme.success, context);
    final primaryText = CupertinoDynamicColor.resolve(NrisaTheme.textPrimary, context);
    final secondaryText = CupertinoDynamicColor.resolve(NrisaTheme.textSecondary, context);
    final separator = CupertinoDynamicColor.resolve(NrisaTheme.separator, context);

    final dotColor = step.completed
        ? success
        : step.current
            ? accent
            : separator;

    return Row(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Column(
          children: [
            Icon(
              step.completed
                  ? CupertinoIcons.checkmark_circle_fill
                  : step.current
                      ? CupertinoIcons.largecircle_fill_circle
                      : CupertinoIcons.circle,
              size: 20,
              color: dotColor,
            ),
            if (!isLast)
              Container(
                width: 2,
                height: 24,
                margin: const EdgeInsets.symmetric(vertical: 2),
                color: step.completed ? success.withValues(alpha: 0.5) : separator,
              ),
          ],
        ),
        const SizedBox(width: 12),
        Expanded(
          child: Padding(
            padding: EdgeInsets.only(bottom: isLast ? 0 : 12),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(
                  step.label,
                  style: TextStyle(
                    fontSize: 14,
                    fontWeight: step.current || step.completed ? FontWeight.w600 : FontWeight.w400,
                    color: step.current || step.completed ? primaryText : secondaryText,
                  ),
                ),
                if (step.reachedAt != null)
                  Text(
                    step.reachedAt!,
                    style: TextStyle(fontSize: 12, color: secondaryText),
                  ),
              ],
            ),
          ),
        ),
      ],
    );
  }
}
