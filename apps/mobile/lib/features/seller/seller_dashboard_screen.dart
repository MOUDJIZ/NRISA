import 'package:flutter/cupertino.dart';

import '../../components/nrisa_button.dart';
import '../../components/nrisa_state_view.dart';
import '../../theme/nrisa_theme.dart';
import '../auth/auth_controller.dart';
import '../auth/auth_models.dart';
import '../catalog/catalog_widgets.dart';
import 'seller_dashboard_api_client.dart';
import 'seller_dashboard_models.dart';

class SellerDashboardScreen extends StatefulWidget {
  const SellerDashboardScreen({
    super.key,
    required this.authController,
    required this.dashboardClient,
    this.onOpenDocuments,
  });

  final AuthController authController;
  final SellerDashboardApiClient dashboardClient;
  final VoidCallback? onOpenDocuments;

  @override
  State<SellerDashboardScreen> createState() => _SellerDashboardScreenState();
}

class _SellerDashboardScreenState extends State<SellerDashboardScreen> {
  SellerDashboardPeriod _period = SellerDashboardPeriod.days30;
  SellerDashboardSnapshot? _snapshot;
  bool _isLoading = true;
  String? _errorMessage;
  String? _busyOrderId;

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
      final snap = await widget.authController.runAuthenticated(
        (token) => widget.dashboardClient.fetchDashboard(
          accessToken: token,
          period: _period,
        ),
      );
      if (!mounted) return;
      setState(() {
        _snapshot = snap;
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
        _errorMessage = 'Impossible de charger votre tableau de bord vendeur.';
        _isLoading = false;
      });
    }
  }

  Future<void> _markOrderReady(SellerOrderItem order) async {
    if (_busyOrderId != null) return;
    setState(() => _busyOrderId = order.id);
    try {
      await widget.authController.runAuthenticated(
        (token) => widget.dashboardClient.markOrderReady(
          accessToken: token,
          orderId: order.id,
        ),
      );
      if (!mounted) return;
      setState(() => _busyOrderId = null);
      await _load();
    } on AuthApiException catch (e) {
      if (!mounted) return;
      setState(() {
        _busyOrderId = null;
        _errorMessage = e.message;
      });
    } catch (_) {
      if (!mounted) return;
      setState(() {
        _busyOrderId = null;
        _errorMessage = 'Impossible de marquer cette commande prête pour livraison.';
      });
    }
  }

  void _showWithdrawalInfo(BuildContext context, SellerDashboardSnapshot snap) {
    final secondary = CupertinoDynamicColor.resolve(NrisaTheme.textSecondary, context);
    showNrisaSheet<void>(
      context: context,
      title: 'Retrait des gains',
      child: Builder(
        builder: (sheetCtx) => Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Text(
              'Solde disponible : ${formatCatalogPrice(snap.walletBalance, snap.currency)}',
              style: const TextStyle(fontSize: 16, fontWeight: FontWeight.w600),
            ),
            const SizedBox(height: 8),
            Text(
              snap.canRequestWithdrawal
                  ? 'Les demandes de retrait vers Mobile Money seront activées dès la Phase 5 (Portefeuille et paiements).'
                  : 'Montant minimum de retrait : ${formatCatalogPrice(snap.minWithdrawal, snap.currency)}.',
              style: TextStyle(fontSize: 14, color: secondary, height: 1.4),
            ),
            const SizedBox(height: 16),
            NrisaButton(
              label: 'Compris',
              onPressed: () => Navigator.of(sheetCtx).pop(),
            ),
          ],
        ),
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    final surface = CupertinoDynamicColor.resolve(NrisaTheme.surfaceElevated, context);
    final primary = CupertinoDynamicColor.resolve(NrisaTheme.textPrimary, context);
    final secondary = CupertinoDynamicColor.resolve(NrisaTheme.textSecondary, context);
    final accent = CupertinoDynamicColor.resolve(NrisaTheme.accent, context);
    final success = CupertinoDynamicColor.resolve(NrisaTheme.success, context);
    final snap = _snapshot;

    return CupertinoPageScaffold(
      navigationBar: const CupertinoNavigationBar(
        middle: Text('Tableau de bord vendeur'),
      ),
      child: SafeArea(
        child: _isLoading && snap == null
            ? const NrisaStateView(
                title: 'Tableau de bord vendeur',
                message: 'Calcul de vos ventes et gains…',
                isLoading: true,
              )
            : _errorMessage != null && snap == null
                ? NrisaStateView(
                    title: 'Tableau de bord indisponible',
                    message: _errorMessage!,
                    actionLabel: 'Réessayer',
                    onAction: _load,
                  )
                : CustomScrollView(
                    slivers: [
                      CupertinoSliverRefreshControl(onRefresh: _load),
                      SliverPadding(
                        padding: const EdgeInsets.all(16),
                        sliver: SliverList(
                          delegate: SliverChildListDelegate([
                            CupertinoSlidingSegmentedControl<SellerDashboardPeriod>(
                              groupValue: _period,
                              children: {
                                for (final p in SellerDashboardPeriod.values)
                                  p: Padding(
                                    padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 6),
                                    child: Text(p.label, style: const TextStyle(fontSize: 13)),
                                  ),
                              },
                              onValueChanged: (value) {
                                if (value != null && value != _period) {
                                  setState(() => _period = value);
                                  _load();
                                }
                              },
                            ),
                            const SizedBox(height: 16),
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
                                    'Solde portefeuille disponible',
                                    style: TextStyle(fontSize: 13, color: secondary),
                                  ),
                                  const SizedBox(height: 4),
                                  Text(
                                    formatCatalogPrice(snap!.walletBalance, snap.currency),
                                    style: TextStyle(
                                      fontSize: 28,
                                      fontWeight: FontWeight.w700,
                                      color: accent,
                                    ),
                                  ),
                                  const SizedBox(height: 12),
                                  _MetricRow(
                                    label: 'Gains (${_period.label})',
                                    value: formatCatalogPrice(snap.periodEarnings, snap.currency),
                                    valueColor: success,
                                  ),
                                  _MetricRow(
                                    label: 'Gains cumulés',
                                    value: formatCatalogPrice(snap.totalEarnings, snap.currency),
                                  ),
                                  _MetricRow(
                                    label: 'En attente de livraison',
                                    value: formatCatalogPrice(snap.pendingEarnings, snap.currency),
                                  ),
                                  const SizedBox(height: 14),
                                  NrisaButton(
                                    label: snap.canRequestWithdrawal
                                        ? 'Demander un retrait'
                                        : 'Retrait dès ${formatCatalogPrice(snap.minWithdrawal, snap.currency)}',
                                    variant: snap.canRequestWithdrawal
                                        ? NrisaButtonVariant.primary
                                        : NrisaButtonVariant.secondary,
                                    onPressed: () => _showWithdrawalInfo(context, snap),
                                  ),
                                ],
                              ),
                            ),
                            const SizedBox(height: 16),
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
                                    'Activité & catalogue',
                                    style: TextStyle(
                                      fontSize: 13,
                                      fontWeight: FontWeight.w600,
                                      color: secondary,
                                    ),
                                  ),
                                  const SizedBox(height: 8),
                                  _MetricRow(
                                    label: 'Ventes livrées (${_period.label})',
                                    value: '${snap.completedSalesCount}',
                                  ),
                                  _MetricRow(
                                    label: 'Commandes en cours',
                                    value: '${snap.activeOrdersCount}',
                                  ),
                                  _MetricRow(
                                    label: 'Lectures numériques',
                                    value:
                                        '${snap.digitalReadsCount} (${snap.digitalPagesRead} p.)',
                                  ),
                                  _MetricRow(
                                    label: 'Documents publiés / en attente',
                                    value:
                                        '${snap.documentsApproved} publiés · ${snap.documentsPending} en attente',
                                  ),
                                  if (snap.documentsLowStock > 0)
                                    _MetricRow(
                                      label: 'Stock faible (<= 3)',
                                      value: '${snap.documentsLowStock} document(s)',
                                      valueColor: CupertinoDynamicColor.resolve(
                                        CupertinoColors.systemOrange,
                                        context,
                                      ),
                                    ),
                                  if (widget.onOpenDocuments != null) ...[
                                    const SizedBox(height: 12),
                                    NrisaButton(
                                      label: 'Gérer mes documents',
                                      variant: NrisaButtonVariant.secondary,
                                      onPressed: widget.onOpenDocuments,
                                    ),
                                  ],
                                ],
                              ),
                            ),
                            const SizedBox(height: 16),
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
                                    'Commandes en cours (${snap.activeOrders.length})',
                                    style: TextStyle(
                                      fontSize: 13,
                                      fontWeight: FontWeight.w600,
                                      color: secondary,
                                    ),
                                  ),
                                  const SizedBox(height: 10),
                                  if (snap.activeOrders.isEmpty)
                                    Text(
                                      'Aucune commande physique en cours actuellement.',
                                      style: TextStyle(fontSize: 14, color: secondary),
                                    )
                                  else
                                    for (final order in snap.activeOrders)
                                      Padding(
                                        padding: const EdgeInsets.only(bottom: 12),
                                        child: Column(
                                          crossAxisAlignment: CrossAxisAlignment.start,
                                          children: [
                                            Row(
                                              children: [
                                                Expanded(
                                                  child: Text(
                                                    order.documentTitle,
                                                    style: TextStyle(
                                                      fontSize: 15,
                                                      fontWeight: FontWeight.w600,
                                                      color: primary,
                                                    ),
                                                  ),
                                                ),
                                                Text(
                                                  order.statusLabel,
                                                  style: TextStyle(
                                                    fontSize: 12,
                                                    fontWeight: FontWeight.w600,
                                                    color: accent,
                                                  ),
                                                ),
                                              ],
                                            ),
                                            const SizedBox(height: 2),
                                            Text(
                                              'Client : ${order.buyerName} · Qté : ${order.quantity} · Net : ${formatCatalogPrice(order.netSellerAmount, order.currency)}',
                                              style: TextStyle(fontSize: 13, color: secondary),
                                            ),
                                            if (order.status == 'paid') ...[
                                              const SizedBox(height: 8),
                                              NrisaButton(
                                                label: 'Prêt pour le livreur',
                                                variant: NrisaButtonVariant.secondary,
                                                isLoading: _busyOrderId == order.id,
                                                onPressed: _busyOrderId == null
                                                    ? () => _markOrderReady(order)
                                                    : null,
                                              ),
                                            ],
                                          ],
                                        ),
                                      ),
                                ],
                              ),
                            ),
                            if (snap.recentEarnings.isNotEmpty) ...[
                              const SizedBox(height: 16),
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
                                      'Derniers mouvements de gains',
                                      style: TextStyle(
                                        fontSize: 13,
                                        fontWeight: FontWeight.w600,
                                        color: secondary,
                                      ),
                                    ),
                                    const SizedBox(height: 8),
                                    for (final entry in snap.recentEarnings)
                                      _MetricRow(
                                        label: entry.entryType == 'earning'
                                            ? 'Gain (${entry.referenceType})'
                                            : 'Retrait',
                                        value:
                                            '${entry.direction == 'credit' ? '+' : '-'}${formatCatalogPrice(entry.amount, entry.currency)}',
                                        valueColor: entry.direction == 'credit' ? success : primary,
                                      ),
                                  ],
                                ),
                              ),
                            ],
                          ]),
                        ),
                      ),
                    ],
                  ),
      ),
    );
  }
}

class _MetricRow extends StatelessWidget {
  const _MetricRow({
    required this.label,
    required this.value,
    this.valueColor,
  });

  final String label;
  final String value;
  final Color? valueColor;

  @override
  Widget build(BuildContext context) {
    final primary = CupertinoDynamicColor.resolve(NrisaTheme.textPrimary, context);
    final secondary = CupertinoDynamicColor.resolve(NrisaTheme.textSecondary, context);

    return Padding(
      padding: const EdgeInsets.symmetric(vertical: 5),
      child: Row(
        children: [
          Expanded(
            child: Text(label, style: TextStyle(fontSize: 14, color: secondary)),
          ),
          const SizedBox(width: 8),
          Text(
            value,
            style: TextStyle(
              fontSize: 14,
              fontWeight: FontWeight.w600,
              color: valueColor ?? primary,
            ),
          ),
        ],
      ),
    );
  }
}
