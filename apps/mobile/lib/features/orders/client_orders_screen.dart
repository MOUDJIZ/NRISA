import 'dart:async';

import 'package:flutter/cupertino.dart';

import '../../components/nrisa_state_view.dart';
import '../../theme/nrisa_theme.dart';
import '../auth/auth_controller.dart';
import '../auth/auth_models.dart';
import 'order_api_client.dart';
import 'order_models.dart';
import 'order_tracking_screen.dart';

enum _OrdersFilter { active, completed, all }

/// Écran listant les commandes physiques du client avec accès au suivi détaillé (Étape 7.4).
class ClientOrdersScreen extends StatefulWidget {
  const ClientOrdersScreen({
    super.key,
    required this.authController,
    this.orderClient,
    this.apiBaseUrl,
  });

  final AuthController authController;
  final OrderApiClient? orderClient;
  final String? apiBaseUrl;

  @override
  State<ClientOrdersScreen> createState() => _ClientOrdersScreenState();
}

class _ClientOrdersScreenState extends State<ClientOrdersScreen> {
  late final OrderApiClient _orderClient =
      widget.orderClient ?? HttpOrderApiClient(baseUrl: widget.apiBaseUrl);

  _OrdersFilter _filter = _OrdersFilter.active;
  bool _isLoading = true;
  String? _errorMessage;
  List<PhysicalOrder> _orders = const [];

  @override
  void initState() {
    super.initState();
    Future.microtask(_load);
  }

  Future<void> _load() async {
    if (!mounted) return;
    setState(() {
      _isLoading = true;
      _errorMessage = null;
    });
    try {
      final orders = await widget.authController.runAuthenticated(
        (token) => _orderClient.listOrders(accessToken: token),
      );
      if (!mounted) return;
      setState(() {
        _orders = orders;
        _isLoading = false;
      });
    } on AuthApiException catch (e) {
      if (!mounted) return;
      setState(() {
        _errorMessage = e.message;
        _isLoading = false;
      });
    } catch (_) {
      if (!mounted) return;
      setState(() {
        _errorMessage = 'Impossible de charger vos commandes.';
        _isLoading = false;
      });
    }
  }

  List<PhysicalOrder> get _filteredOrders {
    switch (_filter) {
      case _OrdersFilter.active:
        return _orders
            .where((o) => o.status != 'delivered' && o.status != 'cancelled')
            .toList();
      case _OrdersFilter.completed:
        return _orders
            .where((o) => o.status == 'delivered' || o.status == 'cancelled')
            .toList();
      case _OrdersFilter.all:
        return _orders;
    }
  }

  @override
  Widget build(BuildContext context) {
    final bg = CupertinoDynamicColor.resolve(NrisaTheme.backgroundGrouped, context);
    final surface = CupertinoDynamicColor.resolve(NrisaTheme.surfaceElevated, context);
    final accent = CupertinoDynamicColor.resolve(NrisaTheme.accent, context);
    final primaryText = CupertinoDynamicColor.resolve(NrisaTheme.textPrimary, context);
    final secondaryText = CupertinoDynamicColor.resolve(NrisaTheme.textSecondary, context);
    final separator = CupertinoDynamicColor.resolve(NrisaTheme.separator, context);

    final visibleOrders = _filteredOrders;

    return CupertinoPageScaffold(
      backgroundColor: bg,
      navigationBar: CupertinoNavigationBar(
        middle: const Text('Mes commandes'),
        trailing: CupertinoButton(
          padding: EdgeInsets.zero,
          minimumSize: const Size(NrisaTheme.minTouchTarget, NrisaTheme.minTouchTarget),
          onPressed: _isLoading ? null : _load,
          child: const Icon(CupertinoIcons.refresh, size: 20),
        ),
      ),
      child: SafeArea(
        child: _isLoading && _orders.isEmpty
            ? const Center(child: CupertinoActivityIndicator(radius: 14))
            : _errorMessage != null && _orders.isEmpty
                ? NrisaStateView(
                    title: 'Chargement impossible',
                    message: _errorMessage!,
                    actionLabel: 'Réessayer',
                    onAction: _load,
                  )
                : Column(
                    children: [
                      Padding(
                        padding: const EdgeInsets.fromLTRB(16, 12, 16, 8),
                        child: CupertinoSlidingSegmentedControl<_OrdersFilter>(
                          groupValue: _filter,
                          children: const {
                            _OrdersFilter.active: Text('En cours'),
                            _OrdersFilter.completed: Text('Terminées'),
                            _OrdersFilter.all: Text('Toutes'),
                          },
                          onValueChanged: (value) {
                            if (value != null) setState(() => _filter = value);
                          },
                        ),
                      ),
                      Expanded(
                        child: visibleOrders.isEmpty
                            ? NrisaStateView(
                                title: 'Aucune commande',
                                message: _filter == _OrdersFilter.active
                                    ? 'Vous n’avez aucune commande en cours actuellement.'
                                    : 'Aucune commande dans cette catégorie.',
                              )
                            : ListView.separated(
                                padding: const EdgeInsets.fromLTRB(16, 8, 16, 24),
                                itemCount: visibleOrders.length,
                                separatorBuilder: (_, _) => const SizedBox(height: 10),
                                itemBuilder: (context, index) {
                                  final order = visibleOrders[index];
                                  return GestureDetector(
                                    onTap: () async {
                                      await Navigator.of(context).push<void>(
                                        CupertinoPageRoute<void>(
                                          builder: (_) => OrderTrackingScreen(
                                            orderId: order.id,
                                            authController: widget.authController,
                                            orderClient: _orderClient,
                                            apiBaseUrl: widget.apiBaseUrl,
                                          ),
                                        ),
                                      );
                                      if (mounted) unawaited(_load());
                                    },
                                    child: Container(
                                      padding: const EdgeInsets.all(14),
                                      decoration: BoxDecoration(
                                        color: surface,
                                        borderRadius: BorderRadius.circular(NrisaTheme.radiusMd),
                                        border: Border.all(color: separator, width: 0.6),
                                      ),
                                      child: Row(
                                        children: [
                                          Expanded(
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
                                                const SizedBox(height: 4),
                                                Text(
                                                  formatOrderStatusLabel(order.status),
                                                  style: TextStyle(
                                                    fontSize: 13,
                                                    fontWeight: FontWeight.w600,
                                                    color: accent,
                                                  ),
                                                ),
                                                const SizedBox(height: 2),
                                                Text(
                                                  'Qté : ${order.quantity} · ${order.totalCharged} ${order.currency}',
                                                  style: TextStyle(
                                                    fontSize: 13,
                                                    color: secondaryText,
                                                  ),
                                                ),
                                              ],
                                            ),
                                          ),
                                          Icon(
                                            CupertinoIcons.chevron_right,
                                            size: 18,
                                            color: secondaryText,
                                          ),
                                        ],
                                      ),
                                    ),
                                  );
                                },
                              ),
                      ),
                    ],
                  ),
      ),
    );
  }
}
