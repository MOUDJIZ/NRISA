import 'package:flutter/cupertino.dart';

import '../../components/nrisa_button.dart';
import '../../components/nrisa_state_view.dart';
import '../../components/nrisa_text_field.dart';
import '../../core/payment_checkout_launcher.dart';
import '../../theme/nrisa_theme.dart';
import '../auth/auth_controller.dart';
import '../auth/auth_models.dart';
import '../catalog/catalog_widgets.dart';
import 'subscription_api_client.dart';
import 'subscription_models.dart';

class SubscriptionScreen extends StatefulWidget {
  const SubscriptionScreen({
    super.key,
    required this.authController,
    required this.subscriptionClient,
  });

  final AuthController authController;
  final SubscriptionApiClient subscriptionClient;

  @override
  State<SubscriptionScreen> createState() => _SubscriptionScreenState();
}

class _SubscriptionScreenState extends State<SubscriptionScreen> {
  SubscriptionsCatalog? _catalog;
  SubscriptionsOverview? _overview;
  bool _loading = true;
  bool _updatingAutoRenew = false;
  String? _errorMessage;

  @override
  void initState() {
    super.initState();
    Future.microtask(_load);
  }

  Future<void> _load() async {
    if (!mounted) return;
    setState(() {
      _loading = true;
      _errorMessage = null;
    });
    try {
      final catalog = await widget.authController.runAuthenticated(
        (token) => widget.subscriptionClient.fetchPlans(accessToken: token),
      );
      final overview = await widget.authController.runAuthenticated(
        (token) => widget.subscriptionClient.fetchMySubscriptions(accessToken: token),
      );
      if (!mounted) return;
      setState(() {
        _catalog = catalog;
        _overview = overview;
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
        _errorMessage = 'Impossible de charger les abonnements.';
        _loading = false;
      });
    }
  }

  Future<void> _toggleAutoRenew(UserSubscription sub, bool value) async {
    setState(() => _updatingAutoRenew = true);
    try {
      await widget.authController.runAuthenticated(
        (token) => widget.subscriptionClient.updateAutoRenew(
          accessToken: token,
          subscriptionId: sub.id,
          autoRenew: value,
        ),
      );
      await _load();
    } on AuthApiException catch (e) {
      if (!mounted) return;
      setState(() => _errorMessage = e.message);
    } finally {
      if (mounted) setState(() => _updatingAutoRenew = false);
    }
  }

  Future<void> _openSubscribeSheet(BuildContext context, SubscriptionPlan plan) async {
    final changed = await showNrisaSheet<bool>(
      context: context,
      title: 'Souscrire : ${plan.name}',
      child: _SubscribePlanSheet(
        authController: widget.authController,
        subscriptionClient: widget.subscriptionClient,
        plan: plan,
        defaultAutoRenew: _catalog?.autoRenewDefault ?? true,
      ),
    );
    if (changed == true && mounted) {
      await _load();
    }
  }

  Future<void> _openRenewNowSheet(BuildContext context, UserSubscription sub) async {
    final changed = await showNrisaSheet<bool>(
      context: context,
      title: 'Renouveler : ${sub.planName ?? 'Abonnement NRISA'}',
      child: _RenewNowSheet(
        authController: widget.authController,
        subscriptionClient: widget.subscriptionClient,
        subscription: sub,
      ),
    );
    if (changed == true && mounted) {
      await _load();
    }
  }

  @override
  Widget build(BuildContext context) {
    final surface = CupertinoDynamicColor.resolve(NrisaTheme.surfaceElevated, context);
    final primary = CupertinoDynamicColor.resolve(NrisaTheme.textPrimary, context);
    final secondary = CupertinoDynamicColor.resolve(NrisaTheme.textSecondary, context);
    final success = CupertinoDynamicColor.resolve(NrisaTheme.success, context);
    final warning = CupertinoDynamicColor.resolve(CupertinoColors.systemOrange, context);
    final danger = CupertinoDynamicColor.resolve(NrisaTheme.danger, context);
    final active = _overview?.activeSubscription;
    final latestExpired = _overview?.latestExpiredSubscription;
    final reminderWindow = _catalog?.reminderDaysBefore ?? 3;

    return CupertinoPageScaffold(
      child: CustomScrollView(
        slivers: [
          const CupertinoSliverNavigationBar(
            largeTitle: Text('Abonnement'),
          ),
          CupertinoSliverRefreshControl(onRefresh: _load),
          SliverSafeArea(
            top: false,
            sliver: _loading && _catalog == null
                ? const SliverFillRemaining(
                    hasScrollBody: false,
                    child: NrisaStateView(
                      title: 'Abonnement',
                      message: 'Chargement des formules disponibles…',
                      isLoading: true,
                    ),
                  )
                : _errorMessage != null && _catalog == null
                    ? SliverFillRemaining(
                        hasScrollBody: false,
                        child: NrisaStateView(
                          title: 'Abonnement indisponible',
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
                              padding: const EdgeInsets.all(16),
                              decoration: BoxDecoration(
                                color: surface,
                                borderRadius: BorderRadius.circular(NrisaTheme.radiusMd),
                              ),
                              child: active == null
                                  ? Column(
                                      crossAxisAlignment: CrossAxisAlignment.stretch,
                                      children: [
                                        Row(
                                          mainAxisAlignment: MainAxisAlignment.spaceBetween,
                                          children: [
                                            Expanded(
                                              child: Text(
                                                latestExpired != null
                                                    ? 'Abonnement expiré — accès coupé'
                                                    : 'Aucun abonnement actif',
                                                style: TextStyle(
                                                  fontSize: 16,
                                                  fontWeight: FontWeight.w600,
                                                  color: latestExpired != null ? danger : primary,
                                                ),
                                              ),
                                            ),
                                            if (latestExpired != null)
                                              Text(
                                                latestExpired.statusLabel,
                                                style: TextStyle(
                                                  fontSize: 12,
                                                  fontWeight: FontWeight.w600,
                                                  color: danger,
                                                ),
                                              ),
                                          ],
                                        ),
                                        const SizedBox(height: 6),
                                        Text(
                                          latestExpired != null
                                              ? 'Votre formule « ${latestExpired.planName ?? 'Abonnement NRISA'} » a expiré le ${latestExpired.endsAt.length >= 10 ? latestExpired.endsAt.substring(0, 10) : latestExpired.endsAt}. L’accès à la lecture numérique est suspendu.${latestExpired.renewalErrorLabel != null ? ' Motif : ${latestExpired.renewalErrorLabel}.' : ''}'
                                              : 'Choisissez une formule ci-dessous pour lire les documents numériques dans l’application sans téléchargement.',
                                          style: TextStyle(
                                            fontSize: 13,
                                            color: secondary,
                                            height: 1.35,
                                          ),
                                        ),
                                        if (latestExpired != null &&
                                            latestExpired.billingPeriod != 'trial') ...[
                                          const SizedBox(height: 12),
                                          NrisaButton(
                                            label: 'Renouveler maintenant',
                                            onPressed: () =>
                                                _openRenewNowSheet(context, latestExpired),
                                          ),
                                        ],
                                      ],
                                    )
                                  : Column(
                                      crossAxisAlignment: CrossAxisAlignment.stretch,
                                      children: [
                                        Row(
                                          mainAxisAlignment: MainAxisAlignment.spaceBetween,
                                          children: [
                                            Expanded(
                                              child: Text(
                                                active.planName ?? 'Abonnement NRISA',
                                                style: TextStyle(
                                                  fontSize: 17,
                                                  fontWeight: FontWeight.w700,
                                                  color: primary,
                                                ),
                                              ),
                                            ),
                                            Text(
                                              active.statusLabel,
                                              style: TextStyle(
                                                fontSize: 12,
                                                fontWeight: FontWeight.w600,
                                                color: active.isGracePeriod ? warning : success,
                                              ),
                                            ),
                                          ],
                                        ),
                                        const SizedBox(height: 6),
                                        if (active.isGracePeriod) ...[
                                          Text(
                                            'Délai de grâce actif jusqu’au ${active.graceEndsAt != null && active.graceEndsAt!.length >= 10 ? active.graceEndsAt!.substring(0, 10) : active.endsAt}. ${active.renewalErrorLabel ?? 'Le renouvellement automatique a échoué'}. Rechargez votre portefeuille ou régularisez maintenant avant la coupure d’accès.',
                                            style: TextStyle(
                                              fontSize: 13,
                                              color: warning,
                                              height: 1.35,
                                            ),
                                          ),
                                          const SizedBox(height: 12),
                                          NrisaButton(
                                            label: 'Renouveler maintenant',
                                            onPressed: () => _openRenewNowSheet(context, active),
                                          ),
                                        ] else ...[
                                          Text(
                                            'Valide jusqu’au ${active.endsAt.length >= 10 ? active.endsAt.substring(0, 10) : active.endsAt}',
                                            style: TextStyle(fontSize: 13, color: secondary),
                                          ),
                                          if (active.daysRemaining > 0 &&
                                              active.daysRemaining <= reminderWindow) ...[
                                            const SizedBox(height: 6),
                                            Text(
                                              active.autoRenew
                                                  ? 'Échéance dans ${active.daysRemaining} jour(s) — renouvellement automatique prévu.'
                                                  : 'Échéance dans ${active.daysRemaining} jour(s) — pensez à renouveler.',
                                              style: TextStyle(
                                                fontSize: 12,
                                                fontWeight: FontWeight.w500,
                                                color: warning,
                                              ),
                                            ),
                                          ],
                                        ],
                                        const SizedBox(height: 12),
                                        Row(
                                          mainAxisAlignment: MainAxisAlignment.spaceBetween,
                                          children: [
                                            Text(
                                              'Renouvellement automatique',
                                              style: TextStyle(fontSize: 14, color: primary),
                                            ),
                                            CupertinoSwitch(
                                              value: active.autoRenew,
                                              onChanged: _updatingAutoRenew
                                                  ? null
                                                  : (val) => _toggleAutoRenew(active, val),
                                            ),
                                          ],
                                        ),
                                      ],
                                    ),
                            ),
                            const SizedBox(height: 18),
                            Text(
                              'Formules disponibles',
                              style: TextStyle(
                                fontSize: 13,
                                fontWeight: FontWeight.w600,
                                color: secondary,
                              ),
                            ),
                            const SizedBox(height: 10),
                            for (final plan in _catalog?.plans ?? const <SubscriptionPlan>[])
                              Padding(
                                padding: const EdgeInsets.only(bottom: 12),
                                child: Container(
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
                                          Expanded(
                                            child: Text(
                                              plan.name,
                                              style: TextStyle(
                                                fontSize: 16,
                                                fontWeight: FontWeight.w600,
                                                color: primary,
                                              ),
                                            ),
                                          ),
                                          Text(
                                            plan.isFreeTrial
                                                ? 'Gratuit'
                                                : formatCatalogPrice(
                                                    plan.priceAmount,
                                                    plan.currency,
                                                  ),
                                            style: TextStyle(
                                              fontSize: 16,
                                              fontWeight: FontWeight.w700,
                                              color: primary,
                                            ),
                                          ),
                                        ],
                                      ),
                                      const SizedBox(height: 4),
                                      Text(
                                        '${plan.periodLabel} · ${plan.durationDays} jours${plan.categoryFilter != null ? ' · Catégorie ${plan.categoryFilter}' : ' · Tout le catalogue numérique'}',
                                        style: TextStyle(fontSize: 12, color: secondary),
                                      ),
                                      if (plan.description != null &&
                                          plan.description!.isNotEmpty) ...[
                                        const SizedBox(height: 6),
                                        Text(
                                          plan.description!,
                                          style: TextStyle(
                                            fontSize: 13,
                                            color: secondary,
                                            height: 1.35,
                                          ),
                                        ),
                                      ],
                                      const SizedBox(height: 12),
                                      NrisaButton(
                                        label: plan.isFreeTrial
                                            ? 'Activer l’essai gratuit'
                                            : 'Souscrire',
                                        onPressed: () => _openSubscribeSheet(context, plan),
                                      ),
                                    ],
                                  ),
                                ),
                              ),
                          ]),
                        ),
                      ),
          ),
        ],
      ),
    );
  }
}

class _SubscribePlanSheet extends StatefulWidget {
  const _SubscribePlanSheet({
    required this.authController,
    required this.subscriptionClient,
    required this.plan,
    required this.defaultAutoRenew,
  });

  final AuthController authController;
  final SubscriptionApiClient subscriptionClient;
  final SubscriptionPlan plan;
  final bool defaultAutoRenew;

  @override
  State<_SubscribePlanSheet> createState() => _SubscribePlanSheetState();
}

class _SubscribePlanSheetState extends State<_SubscribePlanSheet> {
  late String _method;
  late bool _autoRenew;
  final TextEditingController _pinController = TextEditingController();
  final TextEditingController _phoneController = TextEditingController();

  bool _submitting = false;
  bool _checking = false;
  String? _error;
  SubscribeResult? _result;

  @override
  void initState() {
    super.initState();
    _method = widget.plan.isFreeTrial ? 'free_trial' : 'wallet';
    _autoRenew = widget.plan.isFreeTrial ? false : widget.defaultAutoRenew;
    final phone = widget.authController.currentUser?.phone;
    if (phone != null && phone.isNotEmpty) {
      _phoneController.text = phone;
    }
  }

  @override
  void dispose() {
    _pinController.dispose();
    _phoneController.dispose();
    super.dispose();
  }

  Future<void> _submit() async {
    if (_method == 'wallet' && !RegExp(r'^[0-9]{4,6}$').hasMatch(_pinController.text.trim())) {
      setState(() => _error = 'Veuillez saisir votre code PIN de paiement.');
      return;
    }
    if (_method == 'mobile_money' && _phoneController.text.trim().length < 8) {
      setState(() => _error = 'Veuillez saisir un numéro Mobile Money valide.');
      return;
    }

    setState(() {
      _submitting = true;
      _error = null;
    });

    try {
      final res = await widget.authController.runAuthenticated(
        (token) => widget.subscriptionClient.subscribe(
          accessToken: token,
          planId: widget.plan.id,
          paymentMethod: _method,
          pin: _method == 'wallet' ? _pinController.text.trim() : null,
          phone: _method == 'mobile_money' ? _phoneController.text.trim() : null,
          autoRenew: _autoRenew,
          idempotencyKey: 'mob_sub_${DateTime.now().microsecondsSinceEpoch}',
        ),
      );
      if (!mounted) return;
      setState(() {
        _result = res;
        _submitting = false;
      });
    } on AuthApiException catch (e) {
      if (!mounted) return;
      setState(() {
        _error = e.message;
        _submitting = false;
      });
    } catch (_) {
      if (!mounted) return;
      setState(() {
        _error = 'Souscription impossible pour le moment.';
        _submitting = false;
      });
    }
  }

  Future<void> _checkDirectPayment() async {
    final tx = _result?.paymentTransaction;
    if (tx == null) return;
    setState(() {
      _checking = true;
      _error = null;
    });
    try {
      final activated = await widget.authController.runAuthenticated(
        (token) => widget.subscriptionClient.checkPaymentActivated(
          accessToken: token,
          paymentTransactionId: tx.id,
        ),
      );
      if (!mounted) return;
      if (activated) {
        Navigator.of(context).pop(true);
      } else {
        setState(() {
          _error = 'Paiement encore en attente de confirmation agrégateur.';
          _checking = false;
        });
      }
    } on AuthApiException catch (e) {
      if (!mounted) return;
      setState(() {
        _error = e.message;
        _checking = false;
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

    final res = _result;
    if (res != null) {
      if (res.activated) {
        return Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Text(
              'Abonnement activé',
              style: TextStyle(fontSize: 16, fontWeight: FontWeight.w700, color: success),
            ),
            const SizedBox(height: 6),
            Text(
              'Votre accès aux documents numériques est immédiat.',
              style: TextStyle(fontSize: 13, color: secondary),
            ),
            const SizedBox(height: 16),
            NrisaButton(
              label: 'Commencer à lire',
              onPressed: () => Navigator.of(context).pop(true),
            ),
          ],
        );
      }

      final tx = res.paymentTransaction;
      return Column(
        mainAxisSize: MainAxisSize.min,
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Text(
            'Paiement direct en attente',
            style: TextStyle(fontSize: 16, fontWeight: FontWeight.w700, color: primary),
          ),
          const SizedBox(height: 6),
          if (tx != null)
            Text(
              'Total : ${formatCatalogPrice(tx.totalCharged, tx.currency)} · Réf. ${tx.providerReference ?? tx.id}',
              style: TextStyle(fontSize: 13, color: secondary),
            ),
          if (tx?.instructions != null) ...[
            const SizedBox(height: 8),
            Text(tx!.instructions!, style: TextStyle(fontSize: 13, color: primary)),
          ],
          if (_error != null) ...[
            const SizedBox(height: 8),
            Text(_error!, style: TextStyle(fontSize: 13, color: danger)),
          ],
          const SizedBox(height: 16),
          if (PaymentCheckoutLauncher.isSafeCheckoutUrl(tx?.checkoutUrl)) ...[
            NrisaButton(
              label: 'Ouvrir la page de paiement',
              onPressed: () async {
                final opened = await PaymentCheckoutLauncher.openCheckoutUrl(tx?.checkoutUrl);
                if (!opened && mounted) {
                  setState(() {
                    _error = 'Impossible d’ouvrir la page de paiement sécurisée.';
                  });
                }
              },
            ),
            const SizedBox(height: 8),
          ],
          NrisaButton(
            label: 'Vérifier l’activation',
            isLoading: _checking,
            onPressed: _checking ? null : _checkDirectPayment,
          ),
        ],
      );
    }

    return SingleChildScrollView(
      child: Column(
        mainAxisSize: MainAxisSize.min,
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Text(
            widget.plan.isFreeTrial
                ? 'Essai gratuit pendant ${widget.plan.durationDays} jours.'
                : 'Montant : ${formatCatalogPrice(widget.plan.priceAmount, widget.plan.currency)} pour ${widget.plan.durationDays} jours.',
            style: TextStyle(fontSize: 13, color: secondary),
          ),
          if (!widget.plan.isFreeTrial) ...[
            const SizedBox(height: 12),
            Wrap(
              spacing: 8,
              runSpacing: 8,
              children: [
                for (final entry in const [
                  ('wallet', 'Portefeuille'),
                  ('mobile_money', 'Mobile Money'),
                  ('card', 'Carte bancaire'),
                ])
                  GestureDetector(
                    onTap: _submitting ? null : () => setState(() => _method = entry.$1),
                    child: Container(
                      padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 8),
                      decoration: BoxDecoration(
                        color: _method == entry.$1 ? accent : fill,
                        borderRadius: BorderRadius.circular(18),
                      ),
                      child: Text(
                        entry.$2,
                        style: TextStyle(
                          fontSize: 13,
                          fontWeight: FontWeight.w500,
                          color: _method == entry.$1 ? CupertinoColors.white : primary,
                        ),
                      ),
                    ),
                  ),
              ],
            ),
            if (_method == 'wallet') ...[
              const SizedBox(height: 12),
              NrisaTextField(
                label: 'Code PIN de paiement',
                controller: _pinController,
                obscureText: true,
                keyboardType: TextInputType.number,
                enabled: !_submitting,
              ),
            ],
            if (_method == 'mobile_money') ...[
              const SizedBox(height: 12),
              NrisaTextField(
                label: 'Numéro Mobile Money',
                controller: _phoneController,
                keyboardType: TextInputType.phone,
                enabled: !_submitting,
              ),
            ],
            const SizedBox(height: 12),
            Row(
              mainAxisAlignment: MainAxisAlignment.spaceBetween,
              children: [
                Text('Renouvellement automatique', style: TextStyle(fontSize: 13, color: primary)),
                CupertinoSwitch(
                  value: _autoRenew,
                  onChanged: _submitting ? null : (v) => setState(() => _autoRenew = v),
                ),
              ],
            ),
          ],
          if (_error != null) ...[
            const SizedBox(height: 10),
            Text(_error!, style: TextStyle(fontSize: 13, color: danger)),
          ],
          const SizedBox(height: 16),
          NrisaButton(
            label: widget.plan.isFreeTrial ? 'Activer maintenant' : 'Confirmer la souscription',
            isLoading: _submitting,
            onPressed: _submitting ? null : _submit,
          ),
        ],
      ),
    );
  }
}

class _RenewNowSheet extends StatefulWidget {
  const _RenewNowSheet({
    required this.authController,
    required this.subscriptionClient,
    required this.subscription,
  });

  final AuthController authController;
  final SubscriptionApiClient subscriptionClient;
  final UserSubscription subscription;

  @override
  State<_RenewNowSheet> createState() => _RenewNowSheetState();
}

class _RenewNowSheetState extends State<_RenewNowSheet> {
  final _pinController = TextEditingController();
  bool _submitting = false;
  String? _error;

  @override
  void dispose() {
    _pinController.dispose();
    super.dispose();
  }

  Future<void> _submit() async {
    final pin = _pinController.text.trim();
    if (pin.length < 4) {
      setState(() => _error = 'Saisissez votre code PIN de paiement.');
      return;
    }
    setState(() {
      _submitting = true;
      _error = null;
    });
    try {
      await widget.authController.runAuthenticated(
        (token) => widget.subscriptionClient.renewNowWithWallet(
          accessToken: token,
          subscriptionId: widget.subscription.id,
          pin: pin,
        ),
      );
      if (!mounted) return;
      Navigator.of(context).pop(true);
    } on AuthApiException catch (e) {
      if (!mounted) return;
      setState(() {
        _error = e.message;
        _submitting = false;
      });
    } catch (_) {
      if (!mounted) return;
      setState(() {
        _error = 'Impossible de renouveler l’abonnement.';
        _submitting = false;
      });
    }
  }

  @override
  Widget build(BuildContext context) {
    final secondary = CupertinoDynamicColor.resolve(NrisaTheme.textSecondary, context);
    final danger = CupertinoDynamicColor.resolve(NrisaTheme.danger, context);

    return SingleChildScrollView(
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Text(
            'Débit sur votre portefeuille NRISA : ${formatCatalogPrice(widget.subscription.pricePaid, widget.subscription.currency)}.',
            style: TextStyle(fontSize: 13, color: secondary),
          ),
          const SizedBox(height: 12),
          NrisaTextField(
            label: 'Code PIN de paiement',
            controller: _pinController,
            obscureText: true,
            keyboardType: TextInputType.number,
            enabled: !_submitting,
          ),
          if (_error != null) ...[
            const SizedBox(height: 10),
            Text(_error!, style: TextStyle(fontSize: 13, color: danger)),
          ],
          const SizedBox(height: 16),
          NrisaButton(
            label: 'Confirmer le renouvellement',
            isLoading: _submitting,
            onPressed: _submitting ? null : _submit,
          ),
        ],
      ),
    );
  }
}
