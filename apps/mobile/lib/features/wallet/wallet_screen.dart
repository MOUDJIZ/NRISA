import 'package:flutter/cupertino.dart';
import 'package:flutter/services.dart';

import '../../components/nrisa_button.dart';
import '../../components/nrisa_state_view.dart';
import '../../components/nrisa_text_field.dart';
import '../../core/payment_checkout_launcher.dart';
import '../../theme/branding_controller.dart';
import '../../theme/nrisa_theme.dart';
import '../auth/auth_controller.dart';
import '../auth/auth_models.dart';
import '../catalog/catalog_widgets.dart';
import 'wallet_api_client.dart';
import 'wallet_models.dart';

class WalletScreen extends StatefulWidget {
  const WalletScreen({
    super.key,
    required this.authController,
    required this.walletClient,
  });

  final AuthController authController;
  final WalletApiClient walletClient;

  @override
  State<WalletScreen> createState() => _WalletScreenState();
}

class _WalletScreenState extends State<WalletScreen> {
  WalletOverview? _overview;
  List<WalletOperationItem> _operations = const [];
  bool _hasMoreOperations = false;
  bool _loadingMore = false;
  WalletEntryType? _selectedType;
  WalletOperationStatus? _selectedStatus;
  bool _isLoading = true;
  String? _errorMessage;

  static const int _pageSize = 20;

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
      final overview = await widget.authController.runAuthenticated(
        (token) => widget.walletClient.fetchWallet(accessToken: token),
      );
      final page = await widget.authController.runAuthenticated(
        (token) => widget.walletClient.fetchOperations(
          accessToken: token,
          entryType: _selectedType,
          status: _selectedStatus,
          limit: _pageSize,
          offset: 0,
        ),
      );
      if (!mounted) return;
      setState(() {
        _overview = overview;
        _operations = page.operations;
        _hasMoreOperations = page.hasMore;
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
        _errorMessage = 'Impossible de charger votre portefeuille.';
        _isLoading = false;
      });
    }
  }

  Future<void> _loadMore() async {
    if (_loadingMore || !_hasMoreOperations) return;
    setState(() => _loadingMore = true);
    try {
      final page = await widget.authController.runAuthenticated(
        (token) => widget.walletClient.fetchOperations(
          accessToken: token,
          entryType: _selectedType,
          status: _selectedStatus,
          limit: _pageSize,
          offset: _operations.length,
        ),
      );
      if (!mounted) return;
      setState(() {
        _operations = [..._operations, ...page.operations];
        _hasMoreOperations = page.hasMore;
        _loadingMore = false;
      });
    } catch (_) {
      if (!mounted) return;
      setState(() => _loadingMore = false);
    }
  }

  void _selectFilter(WalletEntryType? type) {
    if (_selectedType == type) return;
    setState(() => _selectedType = type);
    _load();
  }

  void _selectStatusFilter(WalletOperationStatus? status) {
    if (_selectedStatus == status) return;
    setState(() => _selectedStatus = status);
    _load();
  }

  Future<void> _openReceiptSheet(BuildContext context, WalletOperationItem op) async {
    await showNrisaSheet<void>(
      context: context,
      title: 'Reçu d’opération',
      child: _WalletReceiptSheet(
        authController: widget.authController,
        walletClient: widget.walletClient,
        operationId: op.id,
      ),
    );
  }

  Future<void> _openTopupSheet(BuildContext context) async {
    final changed = await showNrisaSheet<bool>(
      context: context,
      title: 'Recharger le portefeuille',
      child: _WalletTopupSheet(
        authController: widget.authController,
        walletClient: widget.walletClient,
      ),
    );
    if (changed == true && mounted) {
      await _load();
    }
  }

  Future<void> _openWithdrawalSheet(BuildContext context, WalletOverview overview) async {
    final changed = await showNrisaSheet<bool>(
      context: context,
      title: 'Retrait Mobile Money',
      child: _WalletWithdrawalSheet(
        authController: widget.authController,
        walletClient: widget.walletClient,
        overview: overview,
      ),
    );
    if (changed == true && mounted) {
      await _load();
    }
  }

  Future<void> _openPinSheet(BuildContext context, {required bool hasPin}) async {
    final changed = await showNrisaSheet<bool>(
      context: context,
      title: hasPin ? 'Modifier le code PIN' : 'Définir le code PIN',
      child: _WalletPinSheet(
        authController: widget.authController,
        walletClient: widget.walletClient,
        hasExistingPin: hasPin,
      ),
    );
    if (changed == true && mounted) {
      await _load();
    }
  }

  Future<void> _openLimitSheet(BuildContext context, WalletOverview overview) async {
    final changed = await showNrisaSheet<bool>(
      context: context,
      title: 'Plafond journalier',
      child: _WalletDailyLimitSheet(
        authController: widget.authController,
        walletClient: widget.walletClient,
        currentLimit: overview.dailyLimit,
        maxLimit: overview.adminDailyLimit,
        currency: overview.currency,
      ),
    );
    if (changed == true && mounted) {
      await _load();
    }
  }

  Future<void> _openAlertsSheet(BuildContext context) async {
    await showNrisaSheet<void>(
      context: context,
      title: 'Alertes de sécurité',
      child: _WalletSecurityAlertsSheet(
        authController: widget.authController,
        walletClient: widget.walletClient,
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
    final danger = CupertinoDynamicColor.resolve(NrisaTheme.danger, context);
    final fill = CupertinoDynamicColor.resolve(CupertinoColors.tertiarySystemFill, context);
    final overview = _overview;

    return CupertinoPageScaffold(
      child: CustomScrollView(
        slivers: [
          buildBrandedSliverHeader(
            context: context,
            title: 'Portefeuille',
          ),
          CupertinoSliverRefreshControl(onRefresh: _load),
          SliverSafeArea(
            top: false,
            sliver: _isLoading && overview == null
                ? const SliverFillRemaining(
                    hasScrollBody: false,
                    child: NrisaStateView(
                      title: 'Portefeuille',
                      message: 'Calcul de votre solde depuis le registre…',
                      isLoading: true,
                    ),
                  )
                : _errorMessage != null && overview == null
                    ? SliverFillRemaining(
                        hasScrollBody: false,
                        child: NrisaStateView(
                          title: 'Portefeuille indisponible',
                          message: _errorMessage!,
                          actionLabel: 'Réessayer',
                          onAction: _load,
                        ),
                      )
                    : SliverPadding(
                        padding: const EdgeInsets.all(16),
                        sliver: SliverList(
                          delegate: SliverChildListDelegate([
                            Container(
                              padding: const EdgeInsets.all(18),
                              decoration: BoxDecoration(
                                color: surface,
                                borderRadius: BorderRadius.circular(NrisaTheme.radiusMd),
                              ),
                              child: Column(
                                crossAxisAlignment: CrossAxisAlignment.stretch,
                                children: [
                                  Row(
                                    mainAxisAlignment: MainAxisAlignment.spaceBetween,
                                    children: [
                                      Text(
                                        'Solde disponible',
                                        style: TextStyle(fontSize: 13, color: secondary),
                                      ),
                                      Container(
                                        padding: const EdgeInsets.symmetric(
                                          horizontal: 8,
                                          vertical: 3,
                                        ),
                                        decoration: BoxDecoration(
                                          color: fill,
                                          borderRadius: BorderRadius.circular(6),
                                        ),
                                        child: Text(
                                          overview!.isFrozen ? 'Gelé' : 'Registre vérifié',
                                          style: TextStyle(
                                            fontSize: 11,
                                            fontWeight: FontWeight.w600,
                                            color: overview.isFrozen ? danger : success,
                                          ),
                                        ),
                                      ),
                                    ],
                                  ),
                                  const SizedBox(height: 6),
                                  Text(
                                    formatCatalogPrice(overview.balance, overview.currency),
                                    style: TextStyle(
                                      fontSize: 30,
                                      fontWeight: FontWeight.w700,
                                      color: primary,
                                    ),
                                  ),
                                  const SizedBox(height: 12),
                                  Row(
                                    children: [
                                      Expanded(
                                        child: _WalletMetricTile(
                                          label: 'Total entrées',
                                          value: formatCatalogPrice(
                                            overview.totalCredits,
                                            overview.currency,
                                          ),
                                          valueColor: success,
                                        ),
                                      ),
                                      const SizedBox(width: 10),
                                      Expanded(
                                        child: _WalletMetricTile(
                                          label: 'Total sorties',
                                          value: formatCatalogPrice(
                                            overview.totalDebits,
                                            overview.currency,
                                          ),
                                          valueColor: primary,
                                        ),
                                      ),
                                    ],
                                  ),
                                  const SizedBox(height: 10),
                                  Text(
                                    'Plafond journalier restant : ${formatCatalogPrice(overview.dailyRemaining, overview.currency)}',
                                    style: TextStyle(fontSize: 12, color: secondary),
                                  ),
                                  const SizedBox(height: 14),
                                  Builder(
                                    builder: (context) {
                                      final roles = widget.authController.currentUser?.roles ??
                                          const <String>[];
                                      final canWithdraw =
                                          roles.contains('seller') || roles.contains('courier');
                                      if (!canWithdraw) {
                                        return NrisaButton(
                                          label: 'Recharger',
                                          onPressed: overview.isFrozen
                                              ? null
                                              : () => _openTopupSheet(context),
                                        );
                                      }
                                      return Row(
                                        children: [
                                          Expanded(
                                            child: NrisaButton(
                                              label: 'Recharger',
                                              onPressed: overview.isFrozen
                                                  ? null
                                                  : () => _openTopupSheet(context),
                                            ),
                                          ),
                                          const SizedBox(width: 8),
                                          Expanded(
                                            child: NrisaButton(
                                              label: 'Retirer',
                                              variant: NrisaButtonVariant.secondary,
                                              onPressed: overview.isFrozen
                                                  ? null
                                                  : () => _openWithdrawalSheet(context, overview),
                                            ),
                                          ),
                                        ],
                                      );
                                    },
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
                                  Row(
                                    mainAxisAlignment: MainAxisAlignment.spaceBetween,
                                    children: [
                                      Text(
                                        'Protection du portefeuille',
                                        style: TextStyle(
                                          fontSize: 15,
                                          fontWeight: FontWeight.w600,
                                          color: primary,
                                        ),
                                      ),
                                      Text(
                                        overview.hasPin ? 'Code PIN actif' : 'PIN non défini',
                                        style: TextStyle(
                                          fontSize: 12,
                                          fontWeight: FontWeight.w600,
                                          color: overview.hasPin ? success : danger,
                                        ),
                                      ),
                                    ],
                                  ),
                                  const SizedBox(height: 6),
                                  Text(
                                    'Plafond journalier : ${formatCatalogPrice(overview.dailyLimit, overview.currency)} (max plateforme ${formatCatalogPrice(overview.adminDailyLimit, overview.currency)})',
                                    style: TextStyle(fontSize: 12, color: secondary),
                                  ),
                                  if (overview.pinLockedUntil != null) ...[
                                    const SizedBox(height: 6),
                                    Text(
                                      'Code PIN temporairement verrouillé jusqu’à ${overview.pinLockedUntil}',
                                      style: TextStyle(
                                        fontSize: 12,
                                        fontWeight: FontWeight.w600,
                                        color: danger,
                                      ),
                                    ),
                                  ],
                                  const SizedBox(height: 12),
                                  Row(
                                    children: [
                                      Expanded(
                                        child: NrisaButton(
                                          label: overview.hasPin
                                              ? 'Modifier le PIN'
                                              : 'Définir le PIN',
                                          variant: NrisaButtonVariant.secondary,
                                          onPressed: () => _openPinSheet(
                                            context,
                                            hasPin: overview.hasPin,
                                          ),
                                        ),
                                      ),
                                      const SizedBox(width: 8),
                                      Expanded(
                                        child: NrisaButton(
                                          label: 'Plafond',
                                          variant: NrisaButtonVariant.secondary,
                                          onPressed: overview.hasPin
                                              ? () => _openLimitSheet(context, overview)
                                              : null,
                                        ),
                                      ),
                                    ],
                                  ),
                                  if (overview.recentAlertsCount > 0) ...[
                                    const SizedBox(height: 10),
                                    NrisaButton(
                                      label:
                                          'Voir les alertes sécurité (${overview.recentAlertsCount})',
                                      variant: NrisaButtonVariant.secondary,
                                      onPressed: () => _openAlertsSheet(context),
                                    ),
                                  ],
                                ],
                              ),
                            ),
                            const SizedBox(height: 16),
                            Text(
                              'Historique des opérations',
                              style: TextStyle(
                                fontSize: 13,
                                fontWeight: FontWeight.w600,
                                color: secondary,
                              ),
                            ),
                            const SizedBox(height: 8),
                            SingleChildScrollView(
                              scrollDirection: Axis.horizontal,
                              child: Row(
                                children: [
                                  _FilterPill(
                                    label: 'Tous',
                                    selected: _selectedType == null,
                                    accent: accent,
                                    fill: fill,
                                    primary: primary,
                                    onTap: () => _selectFilter(null),
                                  ),
                                  for (final type in WalletEntryType.values)
                                    Padding(
                                      padding: const EdgeInsets.only(left: 8),
                                      child: _FilterPill(
                                        label: type.label,
                                        selected: _selectedType == type,
                                        accent: accent,
                                        fill: fill,
                                        primary: primary,
                                        onTap: () => _selectFilter(type),
                                      ),
                                    ),
                                ],
                              ),
                            ),
                            const SizedBox(height: 8),
                            SingleChildScrollView(
                              scrollDirection: Axis.horizontal,
                              child: Row(
                                children: [
                                  _FilterPill(
                                    label: 'Tous statuts',
                                    selected: _selectedStatus == null,
                                    accent: accent,
                                    fill: fill,
                                    primary: primary,
                                    onTap: () => _selectStatusFilter(null),
                                  ),
                                  for (final st in WalletOperationStatus.values)
                                    Padding(
                                      padding: const EdgeInsets.only(left: 8),
                                      child: _FilterPill(
                                        label: st.label,
                                        selected: _selectedStatus == st,
                                        accent: accent,
                                        fill: fill,
                                        primary: primary,
                                        onTap: () => _selectStatusFilter(st),
                                      ),
                                    ),
                                ],
                              ),
                            ),
                            const SizedBox(height: 12),
                            if (_operations.isEmpty)
                              Container(
                                padding: const EdgeInsets.all(20),
                                decoration: BoxDecoration(
                                  color: surface,
                                  borderRadius: BorderRadius.circular(NrisaTheme.radiusMd),
                                ),
                                child: Column(
                                  children: [
                                    Text(
                                      'Aucune opération enregistrée',
                                      style: TextStyle(
                                        fontSize: 16,
                                        fontWeight: FontWeight.w600,
                                        color: primary,
                                      ),
                                    ),
                                    const SizedBox(height: 6),
                                    Text(
                                      'Chaque recharge, paiement, gain ou remboursement apparaît ici avec son statut et son reçu officiel.',
                                      textAlign: TextAlign.center,
                                      style: TextStyle(fontSize: 13, color: secondary),
                                    ),
                                  ],
                                ),
                              )
                            else
                              Container(
                                decoration: BoxDecoration(
                                  color: surface,
                                  borderRadius: BorderRadius.circular(NrisaTheme.radiusMd),
                                ),
                                child: Column(
                                  children: [
                                    for (var i = 0; i < _operations.length; i++) ...[
                                      if (i > 0)
                                        Container(
                                          height: 0.5,
                                          margin: const EdgeInsets.only(left: 16),
                                          color: secondary.withValues(alpha: 0.25),
                                        ),
                                      GestureDetector(
                                        behavior: HitTestBehavior.opaque,
                                        onTap: () => _openReceiptSheet(context, _operations[i]),
                                        child: ConstrainedBox(
                                          constraints: const BoxConstraints(
                                            minHeight: NrisaTheme.minTouchTarget,
                                          ),
                                          child: Padding(
                                            padding: const EdgeInsets.symmetric(
                                              horizontal: 16,
                                              vertical: 12,
                                            ),
                                            child: Row(
                                              children: [
                                                Expanded(
                                                  child: Column(
                                                    crossAxisAlignment: CrossAxisAlignment.start,
                                                    children: [
                                                      Row(
                                                        children: [
                                                          Text(
                                                            _operations[i].entryTypeLabel,
                                                            style: TextStyle(
                                                              fontSize: 15,
                                                              fontWeight: FontWeight.w600,
                                                              color: primary,
                                                            ),
                                                          ),
                                                          const SizedBox(width: 8),
                                                          Text(
                                                            _operations[i].statusLabel,
                                                            style: TextStyle(
                                                              fontSize: 11,
                                                              fontWeight: FontWeight.w600,
                                                              color: _operations[i].status ==
                                                                      WalletOperationStatus
                                                                          .completed
                                                                  ? success
                                                                  : (_operations[i].status ==
                                                                          WalletOperationStatus
                                                                              .pending
                                                                      ? accent
                                                                      : danger),
                                                            ),
                                                          ),
                                                        ],
                                                      ),
                                                      const SizedBox(height: 2),
                                                      Text(
                                                        '${_operations[i].occurredAt} · ${_operations[i].referenceId}',
                                                        style: TextStyle(
                                                          fontSize: 12,
                                                          color: secondary,
                                                        ),
                                                      ),
                                                    ],
                                                  ),
                                                ),
                                                Column(
                                                  crossAxisAlignment: CrossAxisAlignment.end,
                                                  children: [
                                                    Text(
                                                      '${_operations[i].isCredit ? '+' : '-'}${formatCatalogPrice(_operations[i].amount, _operations[i].currency)}',
                                                      style: TextStyle(
                                                        fontSize: 15,
                                                        fontWeight: FontWeight.w700,
                                                        color: _operations[i].status !=
                                                                WalletOperationStatus.completed
                                                            ? secondary
                                                            : (_operations[i].isCredit
                                                                ? success
                                                                : danger),
                                                      ),
                                                    ),
                                                    const SizedBox(height: 2),
                                                    Text(
                                                      'Voir le reçu',
                                                      style: TextStyle(
                                                        fontSize: 11,
                                                        color: accent,
                                                      ),
                                                    ),
                                                  ],
                                                ),
                                              ],
                                            ),
                                          ),
                                        ),
                                      ),
                                    ],
                                  ],
                                ),
                              ),
                            if (_hasMoreOperations) ...[
                              const SizedBox(height: 10),
                              NrisaButton(
                                label: 'Charger plus',
                                variant: NrisaButtonVariant.secondary,
                                isLoading: _loadingMore,
                                onPressed: _loadingMore ? null : _loadMore,
                              ),
                            ],
                            if (_errorMessage != null) ...[
                              const SizedBox(height: 12),
                              NrisaButton(
                                label: 'Actualiser',
                                variant: NrisaButtonVariant.secondary,
                                onPressed: _load,
                              ),
                            ],
                          ]),
                        ),
                      ),
          ),
        ],
      ),
    );
  }
}

class _WalletMetricTile extends StatelessWidget {
  const _WalletMetricTile({
    required this.label,
    required this.value,
    required this.valueColor,
  });

  final String label;
  final String value;
  final Color valueColor;

  @override
  Widget build(BuildContext context) {
    final secondary = CupertinoDynamicColor.resolve(NrisaTheme.textSecondary, context);
    final fill = CupertinoDynamicColor.resolve(CupertinoColors.tertiarySystemFill, context);

    return Container(
      padding: const EdgeInsets.all(10),
      decoration: BoxDecoration(
        color: fill,
        borderRadius: BorderRadius.circular(NrisaTheme.radiusSm),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Text(label, style: TextStyle(fontSize: 11, color: secondary)),
          const SizedBox(height: 3),
          Text(
            value,
            style: TextStyle(fontSize: 14, fontWeight: FontWeight.w700, color: valueColor),
          ),
        ],
      ),
    );
  }
}

class _FilterPill extends StatelessWidget {
  const _FilterPill({
    required this.label,
    required this.selected,
    required this.accent,
    required this.fill,
    required this.primary,
    required this.onTap,
  });

  final String label;
  final bool selected;
  final Color accent;
  final Color fill;
  final Color primary;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    return GestureDetector(
      onTap: onTap,
      child: Container(
        padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 8),
        decoration: BoxDecoration(
          color: selected ? accent : fill,
          borderRadius: BorderRadius.circular(18),
        ),
        child: Text(
          label,
          style: TextStyle(
            fontSize: 13,
            fontWeight: FontWeight.w500,
            color: selected ? CupertinoColors.white : primary,
          ),
        ),
      ),
    );
  }
}

class _WalletTopupSheet extends StatefulWidget {
  const _WalletTopupSheet({
    required this.authController,
    required this.walletClient,
  });

  final AuthController authController;
  final WalletApiClient walletClient;

  @override
  State<_WalletTopupSheet> createState() => _WalletTopupSheetState();
}

class _WalletTopupSheetState extends State<_WalletTopupSheet> {
  WalletPaymentMethodsSnapshot? _methodsSnap;
  WalletPaymentMethodOption? _selectedMethod;
  WalletTopupTransaction? _activeTopup;

  final TextEditingController _amountController = TextEditingController();
  final TextEditingController _phoneController = TextEditingController();

  bool _loadingMethods = true;
  bool _submitting = false;
  bool _checkingStatus = false;
  String? _errorMessage;
  String? _draftIdempotencyKey;
  int _attemptCounter = 0;

  @override
  void initState() {
    super.initState();
    _amountController.addListener(_onFormChanged);
    _phoneController.addListener(_onFormChanged);
    Future.microtask(_loadMethods);
  }

  @override
  void dispose() {
    _amountController.removeListener(_onFormChanged);
    _phoneController.removeListener(_onFormChanged);
    _amountController.dispose();
    _phoneController.dispose();
    super.dispose();
  }

  void _onFormChanged() {
    _draftIdempotencyKey = null;
    if (mounted) setState(() {});
  }

  String _nextIdempotencyKey() {
    _attemptCounter += 1;
    return 'mob_topup_${DateTime.now().microsecondsSinceEpoch}_$_attemptCounter';
  }

  Future<void> _loadMethods() async {
    try {
      final snap = await widget.authController.runAuthenticated(
        (token) => widget.walletClient.fetchPaymentMethods(accessToken: token),
      );
      if (!mounted) return;
      final enabled = snap.methods.where((m) => m.enabled).toList();
      setState(() {
        _methodsSnap = snap;
        _selectedMethod = enabled.isNotEmpty ? enabled.first : null;
        if (snap.defaultPhone != null && _phoneController.text.isEmpty) {
          _phoneController.text = snap.defaultPhone!;
        }
        _loadingMethods = false;
      });
    } on AuthApiException catch (e) {
      if (!mounted) return;
      setState(() {
        _errorMessage = e.message;
        _loadingMethods = false;
      });
    } catch (_) {
      if (!mounted) return;
      setState(() {
        _errorMessage = 'Impossible de charger les moyens de paiement.';
        _loadingMethods = false;
      });
    }
  }

  Future<void> _submit() async {
    final snap = _methodsSnap;
    final method = _selectedMethod;
    if (snap == null || method == null) return;

    final parsedAmount = int.tryParse(_amountController.text.trim().replaceAll(' ', ''));
    if (parsedAmount == null || parsedAmount < snap.minTopupAmount) {
      setState(() {
        _errorMessage =
            'Montant minimum : ${formatCatalogPrice(snap.minTopupAmount, snap.currency)}.';
      });
      return;
    }

    if (method.requiresPhone && _phoneController.text.trim().length < 8) {
      setState(() {
        _errorMessage = 'Veuillez saisir un numéro Mobile Money valide.';
      });
      return;
    }

    setState(() {
      _submitting = true;
      _errorMessage = null;
    });

    final idempotencyKey = _draftIdempotencyKey ??= _nextIdempotencyKey();

    try {
      final tx = await widget.authController.runAuthenticated(
        (token) => widget.walletClient.initiateTopup(
          accessToken: token,
          method: method.id,
          amount: parsedAmount,
          phone: method.requiresPhone ? _phoneController.text.trim() : null,
          idempotencyKey: idempotencyKey,
        ),
      );
      if (!mounted) return;
      setState(() {
        _activeTopup = tx;
        _submitting = false;
      });
    } on AuthApiException catch (e) {
      if (!mounted) return;
      setState(() {
        _errorMessage = e.message;
        _submitting = false;
      });
    } catch (_) {
      if (!mounted) return;
      setState(() {
        _errorMessage = 'Impossible d’initier la recharge pour le moment.';
        _submitting = false;
      });
    }
  }

  Future<void> _refreshStatus() async {
    final tx = _activeTopup;
    if (tx == null) return;
    setState(() {
      _checkingStatus = true;
      _errorMessage = null;
    });
    try {
      final updated = await widget.authController.runAuthenticated(
        (token) => widget.walletClient.fetchTopup(accessToken: token, topupId: tx.id),
      );
      if (!mounted) return;
      setState(() {
        _activeTopup = updated;
        _checkingStatus = false;
      });
    } on AuthApiException catch (e) {
      if (!mounted) return;
      setState(() {
        _errorMessage = e.message;
        _checkingStatus = false;
      });
    } catch (_) {
      if (!mounted) return;
      setState(() {
        _errorMessage = 'Vérification impossible pour le moment.';
        _checkingStatus = false;
      });
    }
  }

  @override
  Widget build(BuildContext context) {
    final primary = CupertinoDynamicColor.resolve(NrisaTheme.textPrimary, context);
    final secondary = CupertinoDynamicColor.resolve(NrisaTheme.textSecondary, context);
    final accent = CupertinoDynamicColor.resolve(NrisaTheme.accent, context);
    final success = CupertinoDynamicColor.resolve(NrisaTheme.success, context);
    final danger = CupertinoDynamicColor.resolve(NrisaTheme.danger, context);
    final fill = CupertinoDynamicColor.resolve(CupertinoColors.tertiarySystemFill, context);

    if (_loadingMethods) {
      return const Padding(
        padding: EdgeInsets.symmetric(vertical: 20),
        child: Center(child: CupertinoActivityIndicator()),
      );
    }

    final tx = _activeTopup;
    if (tx != null) {
      final isSucceeded = tx.status == 'succeeded';
      final isFailed = tx.status == 'failed' || tx.status == 'cancelled' || tx.status == 'expired';
      final statusTitle = switch (tx.status) {
        'succeeded' => 'Recharge confirmée',
        'failed' => 'Paiement échoué',
        'cancelled' => 'Recharge annulée',
        'expired' => 'Recharge expirée',
        _ => 'En attente de confirmation agrégateur',
      };
      return Column(
        mainAxisSize: MainAxisSize.min,
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Text(
            statusTitle,
            style: TextStyle(
              fontSize: 16,
              fontWeight: FontWeight.w700,
              color: isSucceeded ? success : (isFailed ? danger : primary),
            ),
          ),
          const SizedBox(height: 8),
          Text(
            'Crédit portefeuille : ${formatCatalogPrice(tx.amount, tx.currency)} · Frais : ${formatCatalogPrice(tx.feeAmount, tx.currency)} · Total : ${formatCatalogPrice(tx.totalCharged, tx.currency)}',
            style: TextStyle(fontSize: 13, color: secondary),
          ),
          if (tx.providerReference != null) ...[
            const SizedBox(height: 6),
            Text(
              'Référence agrégateur : ${tx.providerReference}',
              style: TextStyle(fontSize: 12, color: secondary),
            ),
          ],
          if (isFailed) ...[
            const SizedBox(height: 10),
            Container(
              padding: const EdgeInsets.all(12),
              decoration: BoxDecoration(
                color: danger.withValues(alpha: 0.1),
                borderRadius: BorderRadius.circular(NrisaTheme.radiusSm),
              ),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  if (tx.failureReason != null && tx.failureReason!.isNotEmpty) ...[
                    Text(
                      tx.failureReason!,
                      style: TextStyle(
                        fontSize: 13,
                        fontWeight: FontWeight.w600,
                        color: danger,
                        height: 1.35,
                      ),
                    ),
                    const SizedBox(height: 4),
                  ],
                  Text(
                    'Aucun montant n’a été crédité sur votre portefeuille.',
                    style: TextStyle(fontSize: 12, color: secondary, height: 1.35),
                  ),
                ],
              ),
            ),
          ] else if (tx.instructions != null && tx.instructions!.isNotEmpty) ...[
            const SizedBox(height: 10),
            Container(
              padding: const EdgeInsets.all(12),
              decoration: BoxDecoration(
                color: fill,
                borderRadius: BorderRadius.circular(NrisaTheme.radiusSm),
              ),
              child: Text(
                tx.instructions!,
                style: TextStyle(fontSize: 13, color: primary, height: 1.4),
              ),
            ),
          ],
          if (_errorMessage != null) ...[
            const SizedBox(height: 10),
            Text(_errorMessage!, style: TextStyle(fontSize: 13, color: danger)),
          ],
          const SizedBox(height: 16),
          if (!isSucceeded && !isFailed) ...[
            if (PaymentCheckoutLauncher.isSafeCheckoutUrl(tx.checkoutUrl)) ...[
              NrisaButton(
                label: 'Ouvrir la page de paiement',
                onPressed: () async {
                  final opened = await PaymentCheckoutLauncher.openCheckoutUrl(tx.checkoutUrl);
                  if (!opened && mounted) {
                    setState(() {
                      _errorMessage =
                          'Impossible d’ouvrir la page de paiement sur cet appareil.';
                    });
                  }
                },
              ),
              const SizedBox(height: 8),
            ],
            NrisaButton(
              label: 'Vérifier la confirmation',
              isLoading: _checkingStatus,
              onPressed: _checkingStatus ? null : _refreshStatus,
            ),
            const SizedBox(height: 8),
          ],
          if (isFailed) ...[
            NrisaButton(
              label: 'Réessayer une recharge',
              onPressed: () {
                setState(() {
                  _activeTopup = null;
                  _draftIdempotencyKey = null;
                  _errorMessage = null;
                });
              },
            ),
            const SizedBox(height: 8),
          ],
          NrisaButton(
            label: 'Fermer',
            variant: isSucceeded ? NrisaButtonVariant.primary : NrisaButtonVariant.secondary,
            onPressed: () => Navigator.of(context).pop(true),
          ),
        ],
      );
    }

    final snap = _methodsSnap;
    final enabledMethods = snap?.methods.where((m) => m.enabled).toList() ?? const [];
    if (snap == null || enabledMethods.isEmpty) {
      return Column(
        mainAxisSize: MainAxisSize.min,
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Text(
            _errorMessage ?? 'Aucun moyen de recharge actif pour votre pays.',
            style: TextStyle(fontSize: 14, color: secondary),
          ),
          const SizedBox(height: 16),
          NrisaButton(
            label: 'Fermer',
            variant: NrisaButtonVariant.secondary,
            onPressed: () => Navigator.of(context).pop(false),
          ),
        ],
      );
    }

    final parsedAmount = int.tryParse(_amountController.text.trim().replaceAll(' ', '')) ?? 0;
    final feePercent = _selectedMethod?.feePercent ?? 0;
    final estimatedFee = parsedAmount > 0 ? ((parsedAmount * feePercent) / 100).round() : 0;
    final estimatedTotal = parsedAmount + estimatedFee;

    return SingleChildScrollView(
      child: Column(
        mainAxisSize: MainAxisSize.min,
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Text(
            'Choisissez votre moyen de paiement (${snap.countryCode})',
            style: TextStyle(fontSize: 13, color: secondary),
          ),
          const SizedBox(height: 10),
          Wrap(
            spacing: 8,
            runSpacing: 8,
            children: enabledMethods.map((m) {
              final selected = m.id == _selectedMethod?.id;
              return GestureDetector(
                onTap: _submitting
                    ? null
                    : () => setState(() {
                          _selectedMethod = m;
                          _draftIdempotencyKey = null;
                        }),
                child: Container(
                  padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 9),
                  decoration: BoxDecoration(
                    color: selected ? accent : fill,
                    borderRadius: BorderRadius.circular(18),
                  ),
                  child: Text(
                    '${m.label} (${m.feePercent.toStringAsFixed(1)}%)',
                    style: TextStyle(
                      fontSize: 13,
                      fontWeight: FontWeight.w500,
                      color: selected ? CupertinoColors.white : primary,
                    ),
                  ),
                ),
              );
            }).toList(),
          ),
          const SizedBox(height: 14),
          NrisaTextField(
            label: 'Montant à créditer (${snap.currency})',
            controller: _amountController,
            placeholder: 'Minimum ${snap.minTopupAmount}',
            keyboardType: TextInputType.number,
            enabled: !_submitting,
          ),
          if (_selectedMethod?.requiresPhone == true) ...[
            const SizedBox(height: 12),
            NrisaTextField(
              label: 'Numéro Mobile Money',
              controller: _phoneController,
              placeholder: '+22670000000',
              keyboardType: TextInputType.phone,
              enabled: !_submitting,
            ),
          ] else ...[
            const SizedBox(height: 10),
            Text(
              'Le paiement par carte s’effectue sur la page sécurisée de l’agrégateur. Aucune donnée bancaire n’est enregistrée sur NRISA.',
              style: TextStyle(fontSize: 12, color: secondary, height: 1.35),
            ),
          ],
          if (parsedAmount > 0) ...[
            const SizedBox(height: 12),
            Container(
              padding: const EdgeInsets.all(12),
              decoration: BoxDecoration(
                color: fill,
                borderRadius: BorderRadius.circular(NrisaTheme.radiusSm),
              ),
              child: Text(
                'Frais (${feePercent.toStringAsFixed(1)}%) : ${formatCatalogPrice(estimatedFee, snap.currency)} · Total agrégateur : ${formatCatalogPrice(estimatedTotal, snap.currency)}',
                style: TextStyle(fontSize: 13, fontWeight: FontWeight.w600, color: primary),
              ),
            ),
          ],
          if (_errorMessage != null) ...[
            const SizedBox(height: 10),
            Text(
              _errorMessage!,
              style: TextStyle(fontSize: 13, color: danger, fontWeight: FontWeight.w500),
            ),
          ],
          const SizedBox(height: 16),
          NrisaButton(
            label: 'Continuer vers l’agrégateur',
            isLoading: _submitting,
            onPressed: _submitting ? null : _submit,
          ),
          const SizedBox(height: 8),
          NrisaButton(
            label: 'Annuler',
            variant: NrisaButtonVariant.secondary,
            onPressed: _submitting ? null : () => Navigator.of(context).pop(false),
          ),
        ],
      ),
    );
  }
}

class _WalletPinSheet extends StatefulWidget {
  const _WalletPinSheet({
    required this.authController,
    required this.walletClient,
    required this.hasExistingPin,
  });

  final AuthController authController;
  final WalletApiClient walletClient;
  final bool hasExistingPin;

  @override
  State<_WalletPinSheet> createState() => _WalletPinSheetState();
}

class _WalletPinSheetState extends State<_WalletPinSheet> {
  final TextEditingController _secretController = TextEditingController();
  final TextEditingController _pinController = TextEditingController();
  final TextEditingController _confirmController = TextEditingController();

  bool _submitting = false;
  String? _errorMessage;

  @override
  void dispose() {
    _secretController.dispose();
    _pinController.dispose();
    _confirmController.dispose();
    super.dispose();
  }

  Future<void> _submit() async {
    final pin = _pinController.text.trim();
    final confirm = _confirmController.text.trim();
    if (!RegExp(r'^[0-9]{4,6}$').hasMatch(pin)) {
      setState(() => _errorMessage = 'Le code PIN doit contenir entre 4 et 6 chiffres.');
      return;
    }
    if (pin != confirm) {
      setState(() => _errorMessage = 'La confirmation du code PIN ne correspond pas.');
      return;
    }

    setState(() {
      _submitting = true;
      _errorMessage = null;
    });

    try {
      if (widget.hasExistingPin) {
        await widget.authController.runAuthenticated(
          (token) => widget.walletClient.changePin(
            accessToken: token,
            currentPin: _secretController.text.trim(),
            newPin: pin,
            confirmPin: confirm,
          ),
        );
      } else {
        await widget.authController.runAuthenticated(
          (token) => widget.walletClient.setPin(
            accessToken: token,
            currentPassword: _secretController.text,
            pin: pin,
            confirmPin: confirm,
          ),
        );
      }
      if (!mounted) return;
      Navigator.of(context).pop(true);
    } on AuthApiException catch (e) {
      if (!mounted) return;
      setState(() {
        _errorMessage = e.message;
        _submitting = false;
      });
    } catch (_) {
      if (!mounted) return;
      setState(() {
        _errorMessage = 'Impossible d’enregistrer le code PIN.';
        _submitting = false;
      });
    }
  }

  @override
  Widget build(BuildContext context) {
    final danger = CupertinoDynamicColor.resolve(NrisaTheme.danger, context);
    final secondary = CupertinoDynamicColor.resolve(NrisaTheme.textSecondary, context);

    return SingleChildScrollView(
      child: Column(
        mainAxisSize: MainAxisSize.min,
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Text(
            widget.hasExistingPin
                ? 'Saisissez votre code PIN actuel puis choisissez un nouveau code à 4 à 6 chiffres.'
                : 'Le code PIN protège tous vos paiements par portefeuille. Choisissez 4 à 6 chiffres non prévisibles.',
            style: TextStyle(fontSize: 13, color: secondary, height: 1.35),
          ),
          const SizedBox(height: 12),
          NrisaTextField(
            label: widget.hasExistingPin ? 'Code PIN actuel' : 'Mot de passe du compte',
            controller: _secretController,
            obscureText: true,
            keyboardType:
                widget.hasExistingPin ? TextInputType.number : TextInputType.visiblePassword,
            enabled: !_submitting,
          ),
          const SizedBox(height: 12),
          NrisaTextField(
            label: widget.hasExistingPin ? 'Nouveau code PIN' : 'Code PIN (4 à 6 chiffres)',
            controller: _pinController,
            obscureText: true,
            keyboardType: TextInputType.number,
            enabled: !_submitting,
          ),
          const SizedBox(height: 12),
          NrisaTextField(
            label: 'Confirmer le code PIN',
            controller: _confirmController,
            obscureText: true,
            keyboardType: TextInputType.number,
            enabled: !_submitting,
          ),
          if (_errorMessage != null) ...[
            const SizedBox(height: 10),
            Text(
              _errorMessage!,
              style: TextStyle(fontSize: 13, color: danger, fontWeight: FontWeight.w500),
            ),
          ],
          const SizedBox(height: 16),
          NrisaButton(
            label: 'Enregistrer le code PIN',
            isLoading: _submitting,
            onPressed: _submitting ? null : _submit,
          ),
        ],
      ),
    );
  }
}

class _WalletDailyLimitSheet extends StatefulWidget {
  const _WalletDailyLimitSheet({
    required this.authController,
    required this.walletClient,
    required this.currentLimit,
    required this.maxLimit,
    required this.currency,
  });

  final AuthController authController;
  final WalletApiClient walletClient;
  final int currentLimit;
  final int maxLimit;
  final String currency;

  @override
  State<_WalletDailyLimitSheet> createState() => _WalletDailyLimitSheetState();
}

class _WalletDailyLimitSheetState extends State<_WalletDailyLimitSheet> {
  late final TextEditingController _limitController;
  final TextEditingController _pinController = TextEditingController();

  bool _submitting = false;
  String? _errorMessage;

  @override
  void initState() {
    super.initState();
    _limitController = TextEditingController(text: '${widget.currentLimit}');
  }

  @override
  void dispose() {
    _limitController.dispose();
    _pinController.dispose();
    super.dispose();
  }

  Future<void> _submit() async {
    final parsed = int.tryParse(_limitController.text.trim().replaceAll(' ', ''));
    if (parsed == null || parsed < 1000 || parsed > widget.maxLimit) {
      setState(() {
        _errorMessage =
            'Saisissez un montant entre 1 000 et ${formatCatalogPrice(widget.maxLimit, widget.currency)}.';
      });
      return;
    }

    setState(() {
      _submitting = true;
      _errorMessage = null;
    });

    try {
      await widget.authController.runAuthenticated(
        (token) => widget.walletClient.updateDailyLimit(
          accessToken: token,
          dailyLimit: parsed,
          pin: _pinController.text.trim(),
        ),
      );
      if (!mounted) return;
      Navigator.of(context).pop(true);
    } on AuthApiException catch (e) {
      if (!mounted) return;
      setState(() {
        _errorMessage = e.message;
        _submitting = false;
      });
    } catch (_) {
      if (!mounted) return;
      setState(() {
        _errorMessage = 'Impossible de mettre à jour le plafond journalier.';
        _submitting = false;
      });
    }
  }

  @override
  Widget build(BuildContext context) {
    final danger = CupertinoDynamicColor.resolve(NrisaTheme.danger, context);
    final secondary = CupertinoDynamicColor.resolve(NrisaTheme.textSecondary, context);

    return SingleChildScrollView(
      child: Column(
        mainAxisSize: MainAxisSize.min,
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Text(
            'Limite plateforme maximale : ${formatCatalogPrice(widget.maxLimit, widget.currency)} par jour.',
            style: TextStyle(fontSize: 13, color: secondary),
          ),
          const SizedBox(height: 12),
          NrisaTextField(
            label: 'Plafond journalier (${widget.currency})',
            controller: _limitController,
            keyboardType: TextInputType.number,
            enabled: !_submitting,
          ),
          const SizedBox(height: 12),
          NrisaTextField(
            label: 'Code PIN de confirmation',
            controller: _pinController,
            obscureText: true,
            keyboardType: TextInputType.number,
            enabled: !_submitting,
          ),
          if (_errorMessage != null) ...[
            const SizedBox(height: 10),
            Text(
              _errorMessage!,
              style: TextStyle(fontSize: 13, color: danger, fontWeight: FontWeight.w500),
            ),
          ],
          const SizedBox(height: 16),
          NrisaButton(
            label: 'Valider le plafond',
            isLoading: _submitting,
            onPressed: _submitting ? null : _submit,
          ),
        ],
      ),
    );
  }
}

class _WalletSecurityAlertsSheet extends StatefulWidget {
  const _WalletSecurityAlertsSheet({
    required this.authController,
    required this.walletClient,
  });

  final AuthController authController;
  final WalletApiClient walletClient;

  @override
  State<_WalletSecurityAlertsSheet> createState() => _WalletSecurityAlertsSheetState();
}

class _WalletSecurityAlertsSheetState extends State<_WalletSecurityAlertsSheet> {
  List<WalletSecurityAlert> _alerts = const [];
  bool _loading = true;
  String? _error;

  @override
  void initState() {
    super.initState();
    Future.microtask(_load);
  }

  Future<void> _load() async {
    try {
      final alerts = await widget.authController.runAuthenticated(
        (token) => widget.walletClient.fetchSecurityAlerts(accessToken: token),
      );
      if (!mounted) return;
      setState(() {
        _alerts = alerts;
        _loading = false;
      });
    } on AuthApiException catch (e) {
      if (!mounted) return;
      setState(() {
        _error = e.message;
        _loading = false;
      });
    } catch (_) {
      if (!mounted) return;
      setState(() {
        _error = 'Impossible de charger les alertes de sécurité.';
        _loading = false;
      });
    }
  }

  @override
  Widget build(BuildContext context) {
    final primary = CupertinoDynamicColor.resolve(NrisaTheme.textPrimary, context);
    final secondary = CupertinoDynamicColor.resolve(NrisaTheme.textSecondary, context);
    final danger = CupertinoDynamicColor.resolve(NrisaTheme.danger, context);

    if (_loading) {
      return const Padding(
        padding: EdgeInsets.symmetric(vertical: 20),
        child: Center(child: CupertinoActivityIndicator()),
      );
    }
    if (_error != null) {
      return Text(_error!, style: TextStyle(fontSize: 13, color: danger));
    }
    if (_alerts.isEmpty) {
      return Text(
        'Aucune alerte de sécurité récente sur votre portefeuille.',
        style: TextStyle(fontSize: 13, color: secondary),
      );
    }

    return SingleChildScrollView(
      child: Column(
        mainAxisSize: MainAxisSize.min,
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          for (final alert in _alerts)
            Padding(
              padding: const EdgeInsets.only(bottom: 10),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text(
                    alert.displayTitle,
                    style: TextStyle(fontSize: 14, fontWeight: FontWeight.w600, color: primary),
                  ),
                  const SizedBox(height: 2),
                  Text(
                    alert.createdAt,
                    style: TextStyle(fontSize: 12, color: secondary),
                  ),
                ],
              ),
            ),
        ],
      ),
    );
  }
}

class _WalletReceiptSheet extends StatefulWidget {
  const _WalletReceiptSheet({
    required this.authController,
    required this.walletClient,
    required this.operationId,
  });

  final AuthController authController;
  final WalletApiClient walletClient;
  final String operationId;

  @override
  State<_WalletReceiptSheet> createState() => _WalletReceiptSheetState();
}

class _WalletReceiptSheetState extends State<_WalletReceiptSheet> {
  WalletReceipt? _receipt;
  bool _loading = true;
  bool _copied = false;
  String? _error;

  @override
  void initState() {
    super.initState();
    Future.microtask(_load);
  }

  Future<void> _load() async {
    try {
      final receipt = await widget.authController.runAuthenticated(
        (token) => widget.walletClient.fetchReceipt(
          accessToken: token,
          operationId: widget.operationId,
        ),
      );
      if (!mounted) return;
      setState(() {
        _receipt = receipt;
        _loading = false;
      });
    } on AuthApiException catch (e) {
      if (!mounted) return;
      setState(() {
        _error = e.message;
        _loading = false;
      });
    } catch (_) {
      if (!mounted) return;
      setState(() {
        _error = 'Impossible de charger ce reçu.';
        _loading = false;
      });
    }
  }

  Future<void> _copyReceipt() async {
    final receipt = _receipt;
    if (receipt == null) return;
    await Clipboard.setData(ClipboardData(text: receipt.printableText));
    if (!mounted) return;
    setState(() => _copied = true);
  }

  @override
  Widget build(BuildContext context) {
    final primary = CupertinoDynamicColor.resolve(NrisaTheme.textPrimary, context);
    final secondary = CupertinoDynamicColor.resolve(NrisaTheme.textSecondary, context);
    final success = CupertinoDynamicColor.resolve(NrisaTheme.success, context);
    final danger = CupertinoDynamicColor.resolve(NrisaTheme.danger, context);
    final fill = CupertinoDynamicColor.resolve(CupertinoColors.tertiarySystemFill, context);

    if (_loading) {
      return const Padding(
        padding: EdgeInsets.symmetric(vertical: 20),
        child: Center(child: CupertinoActivityIndicator()),
      );
    }
    if (_error != null || _receipt == null) {
      return Text(_error ?? 'Reçu introuvable.', style: TextStyle(fontSize: 13, color: danger));
    }

    final receipt = _receipt!;
    final op = receipt.operation;
    final sign = op.isCredit ? '+' : '-';

    Widget row(String label, String value) {
      return Padding(
        padding: const EdgeInsets.symmetric(vertical: 4),
        child: Row(
          mainAxisAlignment: MainAxisAlignment.spaceBetween,
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Text(label, style: TextStyle(fontSize: 13, color: secondary)),
            const SizedBox(width: 12),
            Flexible(
              child: Text(
                value,
                textAlign: TextAlign.right,
                style: TextStyle(fontSize: 13, fontWeight: FontWeight.w600, color: primary),
              ),
            ),
          ],
        ),
      );
    }

    return SingleChildScrollView(
      child: Column(
        mainAxisSize: MainAxisSize.min,
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Container(
            padding: const EdgeInsets.all(14),
            decoration: BoxDecoration(
              color: fill,
              borderRadius: BorderRadius.circular(NrisaTheme.radiusSm),
            ),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                Text(
                  receipt.receiptNumber,
                  style: TextStyle(fontSize: 14, fontWeight: FontWeight.w700, color: primary),
                ),
                const SizedBox(height: 6),
                Text(
                  '$sign${formatCatalogPrice(op.amount, op.currency)}',
                  style: TextStyle(
                    fontSize: 22,
                    fontWeight: FontWeight.w700,
                    color: op.status == WalletOperationStatus.completed
                        ? (op.isCredit ? success : danger)
                        : secondary,
                  ),
                ),
                const SizedBox(height: 8),
                row('Type', op.entryTypeLabel),
                row('Statut', op.statusLabel),
                row('Date', op.occurredAt),
                row('Titulaire', receipt.holderName),
                if (op.feeAmount > 0)
                  row('Frais', formatCatalogPrice(op.feeAmount, op.currency)),
                if (receipt.balanceAfter != null)
                  row('Solde après opération', formatCatalogPrice(receipt.balanceAfter!, op.currency)),
                row('Référence', op.referenceId),
                if (op.providerReference != null)
                  row('Réf. agrégateur', op.providerReference!),
                if (op.failureReason != null && op.failureReason!.isNotEmpty)
                  row('Motif', op.failureReason!),
                row('Empreinte', receipt.verificationHash),
              ],
            ),
          ),
          const SizedBox(height: 14),
          NrisaButton(
            label: _copied ? 'Reçu copié' : 'Copier le reçu',
            onPressed: _copyReceipt,
          ),
        ],
      ),
    );
  }
}

class _WalletWithdrawalSheet extends StatefulWidget {
  const _WalletWithdrawalSheet({
    required this.authController,
    required this.walletClient,
    required this.overview,
  });

  final AuthController authController;
  final WalletApiClient walletClient;
  final WalletOverview overview;

  @override
  State<_WalletWithdrawalSheet> createState() => _WalletWithdrawalSheetState();
}

class _WalletWithdrawalSheetState extends State<_WalletWithdrawalSheet> {
  final TextEditingController _amountController = TextEditingController();
  final TextEditingController _phoneController = TextEditingController();
  final TextEditingController _pinController = TextEditingController();

  WalletWithdrawalsSnapshot? _snapshot;
  WalletWithdrawalRequest? _created;
  bool _loading = true;
  bool _submitting = false;
  bool _cancelling = false;
  String? _errorMessage;

  @override
  void initState() {
    super.initState();
    final defaultPhone = widget.authController.currentUser?.phone;
    if (defaultPhone != null && defaultPhone.isNotEmpty) {
      _phoneController.text = defaultPhone;
    }
    Future.microtask(_load);
  }

  @override
  void dispose() {
    _amountController.dispose();
    _phoneController.dispose();
    _pinController.dispose();
    super.dispose();
  }

  Future<void> _load() async {
    try {
      final snap = await widget.authController.runAuthenticated(
        (token) => widget.walletClient.fetchWithdrawals(accessToken: token, limit: 10),
      );
      if (!mounted) return;
      setState(() {
        _snapshot = snap;
        _loading = false;
      });
    } on AuthApiException catch (e) {
      if (!mounted) return;
      setState(() {
        _errorMessage = e.message;
        _loading = false;
      });
    } catch (_) {
      if (!mounted) return;
      setState(() {
        _errorMessage = 'Impossible de charger les règles de retrait.';
        _loading = false;
      });
    }
  }

  Future<void> _submit() async {
    final minAmount = _snapshot?.minWithdrawalXof ?? widget.overview.minWithdrawal;
    final parsed = int.tryParse(_amountController.text.trim().replaceAll(' ', ''));
    if (parsed == null || parsed < minAmount) {
      setState(() {
        _errorMessage =
            'Montant minimum de retrait : ${formatCatalogPrice(minAmount, widget.overview.currency)}.';
      });
      return;
    }
    if (_phoneController.text.trim().length < 8) {
      setState(() => _errorMessage = 'Veuillez saisir un numéro Mobile Money valide.');
      return;
    }
    if (!RegExp(r'^[0-9]{4,6}$').hasMatch(_pinController.text.trim())) {
      setState(() => _errorMessage = 'Veuillez saisir votre code PIN de paiement.');
      return;
    }

    setState(() {
      _submitting = true;
      _errorMessage = null;
    });

    try {
      final req = await widget.authController.runAuthenticated(
        (token) => widget.walletClient.requestWithdrawal(
          accessToken: token,
          amount: parsed,
          phone: _phoneController.text.trim(),
          pin: _pinController.text.trim(),
          idempotencyKey: 'mob_wdr_${DateTime.now().microsecondsSinceEpoch}',
        ),
      );
      if (!mounted) return;
      setState(() {
        _created = req;
        _submitting = false;
      });
    } on AuthApiException catch (e) {
      if (!mounted) return;
      setState(() {
        _errorMessage = e.message;
        _submitting = false;
      });
    } catch (_) {
      if (!mounted) return;
      setState(() {
        _errorMessage = 'Impossible d’enregistrer la demande de retrait.';
        _submitting = false;
      });
    }
  }

  Future<void> _cancelPending(String withdrawalId) async {
    setState(() {
      _cancelling = true;
      _errorMessage = null;
    });
    try {
      await widget.authController.runAuthenticated(
        (token) => widget.walletClient.cancelWithdrawal(
          accessToken: token,
          withdrawalId: withdrawalId,
        ),
      );
      if (!mounted) return;
      setState(() {
        _cancelling = false;
        _created = null;
      });
      await _load();
    } on AuthApiException catch (e) {
      if (!mounted) return;
      setState(() {
        _errorMessage = e.message;
        _cancelling = false;
      });
    } catch (_) {
      if (!mounted) return;
      setState(() {
        _errorMessage = 'Annulation impossible.';
        _cancelling = false;
      });
    }
  }

  @override
  Widget build(BuildContext context) {
    final primary = CupertinoDynamicColor.resolve(NrisaTheme.textPrimary, context);
    final secondary = CupertinoDynamicColor.resolve(NrisaTheme.textSecondary, context);
    final success = CupertinoDynamicColor.resolve(NrisaTheme.success, context);
    final danger = CupertinoDynamicColor.resolve(NrisaTheme.danger, context);
    final fill = CupertinoDynamicColor.resolve(CupertinoColors.tertiarySystemFill, context);

    if (_loading) {
      return const Padding(
        padding: EdgeInsets.symmetric(vertical: 20),
        child: Center(child: CupertinoActivityIndicator()),
      );
    }

    final created = _created;
    if (created != null) {
      return Column(
        mainAxisSize: MainAxisSize.min,
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Text(
            'Demande de retrait enregistrée',
            style: TextStyle(fontSize: 16, fontWeight: FontWeight.w700, color: success),
          ),
          const SizedBox(height: 8),
          Text(
            '${formatCatalogPrice(created.amount, created.currency)} vers ${created.destinationPhone}',
            style: TextStyle(fontSize: 14, fontWeight: FontWeight.w600, color: primary),
          ),
          const SizedBox(height: 4),
          Text(
            'Statut : ${created.statusLabel} · Délai : ${created.delayHours} h',
            style: TextStyle(fontSize: 13, color: secondary),
          ),
          const SizedBox(height: 16),
          NrisaButton(
            label: 'Fermer',
            onPressed: () => Navigator.of(context).pop(true),
          ),
        ],
      );
    }

    final snap = _snapshot;
    final minAmount = snap?.minWithdrawalXof ?? widget.overview.minWithdrawal;
    final delayHours = snap?.withdrawalDelayHours ?? 24;
    final approvalMode = snap?.withdrawalApproval ?? 'manual';

    return SingleChildScrollView(
      child: Column(
        mainAxisSize: MainAxisSize.min,
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Container(
            padding: const EdgeInsets.all(12),
            decoration: BoxDecoration(
              color: fill,
              borderRadius: BorderRadius.circular(NrisaTheme.radiusSm),
            ),
            child: Text(
              'Minimum : ${formatCatalogPrice(minAmount, widget.overview.currency)} · Délai : $delayHours h · Validation : ${approvalMode == 'auto' ? 'automatique' : 'finance'}',
              style: TextStyle(fontSize: 12, color: secondary, height: 1.35),
            ),
          ),
          const SizedBox(height: 12),
          NrisaTextField(
            label: 'Montant à retirer (${widget.overview.currency})',
            controller: _amountController,
            placeholder: 'Minimum $minAmount',
            keyboardType: TextInputType.number,
            enabled: !_submitting,
          ),
          const SizedBox(height: 12),
          NrisaTextField(
            label: 'Numéro Mobile Money destinataire',
            controller: _phoneController,
            placeholder: '+22670000000',
            keyboardType: TextInputType.phone,
            enabled: !_submitting,
          ),
          const SizedBox(height: 12),
          NrisaTextField(
            label: 'Code PIN de paiement',
            controller: _pinController,
            obscureText: true,
            keyboardType: TextInputType.number,
            enabled: !_submitting,
          ),
          if (_errorMessage != null) ...[
            const SizedBox(height: 10),
            Text(
              _errorMessage!,
              style: TextStyle(fontSize: 13, color: danger, fontWeight: FontWeight.w500),
            ),
          ],
          const SizedBox(height: 16),
          NrisaButton(
            label: 'Demander le retrait',
            isLoading: _submitting,
            onPressed: _submitting ? null : _submit,
          ),
          if (snap != null && snap.withdrawals.isNotEmpty) ...[
            const SizedBox(height: 16),
            Text(
              'Demandes récentes',
              style: TextStyle(fontSize: 13, fontWeight: FontWeight.w600, color: secondary),
            ),
            const SizedBox(height: 8),
            for (final item in snap.withdrawals.take(3))
              Padding(
                padding: const EdgeInsets.only(bottom: 8),
                child: Row(
                  mainAxisAlignment: MainAxisAlignment.spaceBetween,
                  children: [
                    Expanded(
                      child: Column(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          Text(
                            '${formatCatalogPrice(item.amount, item.currency)} · ${item.statusLabel}',
                            style: TextStyle(
                              fontSize: 13,
                              fontWeight: FontWeight.w600,
                              color: primary,
                            ),
                          ),
                          Text(
                            item.destinationPhone,
                            style: TextStyle(fontSize: 12, color: secondary),
                          ),
                        ],
                      ),
                    ),
                    if (item.status == 'pending')
                      CupertinoButton(
                        padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 4),
                        onPressed: _cancelling ? null : () => _cancelPending(item.id),
                        child: Text('Annuler', style: TextStyle(fontSize: 12, color: danger)),
                      ),
                  ],
                ),
              ),
          ],
        ],
      ),
    );
  }
}
