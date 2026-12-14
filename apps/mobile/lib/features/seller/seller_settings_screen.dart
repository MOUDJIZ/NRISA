import 'package:flutter/cupertino.dart';

import '../../components/nrisa_button.dart';
import '../../components/nrisa_state_view.dart';
import '../../theme/nrisa_theme.dart';
import '../auth/auth_controller.dart';
import '../auth/auth_models.dart';
import 'seller_settings_api_client.dart';
import 'seller_settings_models.dart';

class SellerSettingsScreen extends StatefulWidget {
  const SellerSettingsScreen({
    super.key,
    required this.authController,
    this.settingsClient,
  });

  final AuthController authController;
  final SellerSettingsApiClient? settingsClient;

  @override
  State<SellerSettingsScreen> createState() => _SellerSettingsScreenState();
}

class _SellerSettingsScreenState extends State<SellerSettingsScreen> {
  late final SellerSettingsApiClient _client;

  final _operatorController = TextEditingController();
  final _phoneController = TextEditingController();
  final _accountNameController = TextEditingController();
  final _bankIbanController = TextEditingController();
  final _autoWithdrawThresholdController = TextEditingController();

  final _shopNameController = TextEditingController();
  final _pickupAddressController = TextEditingController();
  final _pickupCityController = TextEditingController();
  final _pickupInstructionsController = TextEditingController();
  final _vacationMessageController = TextEditingController();
  final _prepHoursController = TextEditingController();
  final _lowStockThresholdController = TextEditingController();

  SellerSettingsData? _data;
  SellerPayoutMethod _payoutMethod = SellerPayoutMethod.mobileMoney;
  bool _autoWithdrawEnabled = false;
  bool _acceptPhysicalOrders = true;
  bool _vacationMode = false;
  bool _notifyNewOrderSms = true;
  bool _notifyLowStockPush = true;

  bool _isLoading = true;
  bool _isSaving = false;
  String? _loadError;
  String? _feedbackMessage;
  bool _feedbackIsError = false;

  @override
  void initState() {
    super.initState();
    _client = widget.settingsClient ?? HttpSellerSettingsApiClient();
    _load();
  }

  @override
  void dispose() {
    _operatorController.dispose();
    _phoneController.dispose();
    _accountNameController.dispose();
    _bankIbanController.dispose();
    _autoWithdrawThresholdController.dispose();
    _shopNameController.dispose();
    _pickupAddressController.dispose();
    _pickupCityController.dispose();
    _pickupInstructionsController.dispose();
    _vacationMessageController.dispose();
    _prepHoursController.dispose();
    _lowStockThresholdController.dispose();
    super.dispose();
  }

  void _hydrateFromData(SellerSettingsData data) {
    _data = data;
    _payoutMethod = data.payout.method;
    _operatorController.text = data.payout.operatorName ?? '';
    _phoneController.text = data.payout.phone ?? '';
    _accountNameController.text = data.payout.accountName ?? '';
    _bankIbanController.text = data.payout.bankIban ?? '';
    _autoWithdrawEnabled = data.payout.autoWithdrawEnabled;
    _autoWithdrawThresholdController.text =
        data.payout.autoWithdrawThreshold?.toString() ?? '';

    _shopNameController.text = data.salesPreferences.shopDisplayName ?? '';
    _pickupAddressController.text = data.salesPreferences.pickupAddress ?? '';
    _pickupCityController.text = data.salesPreferences.pickupCity ?? '';
    _pickupInstructionsController.text = data.salesPreferences.pickupInstructions ?? '';
    _acceptPhysicalOrders = data.salesPreferences.acceptPhysicalOrders;
    _vacationMode = data.salesPreferences.vacationMode;
    _vacationMessageController.text = data.salesPreferences.vacationMessage ?? '';
    _prepHoursController.text = data.salesPreferences.preparationLeadHours.toString();
    _lowStockThresholdController.text =
        data.salesPreferences.lowStockAlertThreshold.toString();
    _notifyNewOrderSms = data.salesPreferences.notifyNewOrderSms;
    _notifyLowStockPush = data.salesPreferences.notifyLowStockPush;
  }

  Future<void> _load() async {
    setState(() {
      _isLoading = true;
      _loadError = null;
    });
    try {
      final data = await widget.authController.runAuthenticated(
        (token) => _client.getSettings(accessToken: token),
      );
      if (!mounted) return;
      setState(() {
        _hydrateFromData(data);
        _isLoading = false;
      });
    } on AuthApiException catch (e) {
      if (!mounted) return;
      setState(() {
        _loadError = e.message;
        _isLoading = false;
      });
    } catch (_) {
      if (!mounted) return;
      setState(() {
        _loadError = 'Impossible de charger les paramètres vendeur.';
        _isLoading = false;
      });
    }
  }

  void _setFeedback(String message, {bool isError = false}) {
    if (!mounted) return;
    setState(() {
      _feedbackMessage = message;
      _feedbackIsError = isError;
    });
  }

  Future<void> _save() async {
    final current = _data;
    if (current == null || _isSaving) return;

    final prepHours = int.tryParse(_prepHoursController.text.trim());
    if (prepHours == null || prepHours < 1 || prepHours > 168) {
      _setFeedback(
        'Le délai de préparation doit être compris entre 1 et 168 heures.',
        isError: true,
      );
      return;
    }

    final lowStockThreshold = int.tryParse(_lowStockThresholdController.text.trim());
    if (lowStockThreshold == null || lowStockThreshold < 0 || lowStockThreshold > 500) {
      _setFeedback(
        'Le seuil d’alerte stock faible doit être compris entre 0 et 500.',
        isError: true,
      );
      return;
    }

    int? autoThreshold;
    final rawThreshold = _autoWithdrawThresholdController.text.trim();
    if (rawThreshold.isNotEmpty) {
      autoThreshold = int.tryParse(rawThreshold);
      if (autoThreshold == null || autoThreshold <= 0) {
        _setFeedback('Le seuil de retrait automatique doit être un entier positif.', isError: true);
        return;
      }
    }

    if (_autoWithdrawEnabled &&
        (autoThreshold == null ||
            autoThreshold < current.platformConstraints.minWithdrawalAmount)) {
      _setFeedback(
        'Le seuil automatique doit être au moins ${current.platformConstraints.minWithdrawalAmount} ${current.platformConstraints.currency}.',
        isError: true,
      );
      return;
    }

    setState(() {
      _isSaving = true;
      _feedbackMessage = null;
    });

    try {
      final updated = await widget.authController.runAuthenticated(
        (token) => _client.updateSettings(
          accessToken: token,
          payout: SellerPayoutSettings(
            method: _payoutMethod,
            operatorName: _operatorController.text.trim().isEmpty
                ? null
                : _operatorController.text.trim(),
            phone: _phoneController.text.trim().isEmpty ? null : _phoneController.text.trim(),
            accountName: _accountNameController.text.trim().isEmpty
                ? null
                : _accountNameController.text.trim(),
            bankIban: _bankIbanController.text.trim().isEmpty
                ? null
                : _bankIbanController.text.trim(),
            autoWithdrawEnabled: _autoWithdrawEnabled,
            autoWithdrawThreshold: autoThreshold,
          ),
          salesPreferences: SellerSalesPreferences(
            shopDisplayName: _shopNameController.text.trim().isEmpty
                ? null
                : _shopNameController.text.trim(),
            pickupAddress: _pickupAddressController.text.trim().isEmpty
                ? null
                : _pickupAddressController.text.trim(),
            pickupCity: _pickupCityController.text.trim().isEmpty
                ? null
                : _pickupCityController.text.trim(),
            pickupInstructions: _pickupInstructionsController.text.trim().isEmpty
                ? null
                : _pickupInstructionsController.text.trim(),
            acceptPhysicalOrders: _acceptPhysicalOrders,
            vacationMode: _vacationMode,
            vacationMessage: _vacationMessageController.text.trim().isEmpty
                ? null
                : _vacationMessageController.text.trim(),
            preparationLeadHours: prepHours,
            lowStockAlertThreshold: lowStockThreshold,
            notifyNewOrderSms: _notifyNewOrderSms,
            notifyLowStockPush: _notifyLowStockPush,
          ),
        ),
      );
      if (!mounted) return;
      setState(() {
        _hydrateFromData(updated);
        _isSaving = false;
      });
      _setFeedback('Paramètres vendeur enregistrés.');
    } on AuthApiException catch (e) {
      if (!mounted) return;
      setState(() => _isSaving = false);
      _setFeedback(e.message, isError: true);
    }
  }

  @override
  Widget build(BuildContext context) {
    final surface = CupertinoDynamicColor.resolve(NrisaTheme.surfaceElevated, context);
    final secondaryText = CupertinoDynamicColor.resolve(NrisaTheme.textSecondary, context);
    final separator = CupertinoDynamicColor.resolve(NrisaTheme.separator, context);
    final dangerColor = CupertinoDynamicColor.resolve(NrisaTheme.danger, context);
    final successColor = CupertinoDynamicColor.resolve(NrisaTheme.success, context);
    final warningColor = CupertinoDynamicColor.resolve(CupertinoColors.systemOrange, context);

    return CupertinoPageScaffold(
      child: CustomScrollView(
        slivers: [
          const CupertinoSliverNavigationBar(
            largeTitle: Text('Paramètres vendeur'),
            previousPageTitle: 'Profil',
          ),
          SliverSafeArea(
            top: false,
            sliver: SliverPadding(
              padding: const EdgeInsets.fromLTRB(20, 12, 20, 32),
              sliver: SliverToBoxAdapter(
                child: _isLoading
                    ? const NrisaStateView(
                        title: 'Chargement',
                        message: 'Récupération de vos paramètres vendeur…',
                        isLoading: true,
                      )
                    : _loadError != null
                        ? Column(
                            crossAxisAlignment: CrossAxisAlignment.stretch,
                            children: [
                              NrisaStateView(
                                title: 'Paramètres indisponibles',
                                message: _loadError!,
                              ),
                              const SizedBox(height: 16),
                              NrisaButton(label: 'Réessayer', onPressed: _load),
                            ],
                          )
                        : _buildForm(
                            data: _data!,
                            surface: surface,
                            secondaryText: secondaryText,
                            separator: separator,
                            dangerColor: dangerColor,
                            successColor: successColor,
                            warningColor: warningColor,
                          ),
              ),
            ),
          ),
        ],
      ),
    );
  }

  Widget _buildForm({
    required SellerSettingsData data,
    required Color surface,
    required Color secondaryText,
    required Color separator,
    required Color dangerColor,
    required Color successColor,
    required Color warningColor,
  }) {
    final constraints = data.platformConstraints;

    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        if (_feedbackMessage != null) ...[
          Semantics(
            liveRegion: true,
            child: Container(
              padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 10),
              decoration: BoxDecoration(
                color: (_feedbackIsError ? dangerColor : successColor).withValues(alpha: 0.12),
                borderRadius: BorderRadius.circular(NrisaTheme.radiusSm),
              ),
              child: Text(
                _feedbackMessage!,
                style: TextStyle(
                  fontSize: 14,
                  fontWeight: FontWeight.w500,
                  color: _feedbackIsError ? dangerColor : successColor,
                ),
              ),
            ),
          ),
          const SizedBox(height: 16),
        ],

        // 1. Informations de paiement
        _SectionTitle(title: 'INFORMATIONS DE PAIEMENT', color: secondaryText),
        Container(
          padding: const EdgeInsets.all(16),
          decoration: BoxDecoration(
            color: surface,
            borderRadius: BorderRadius.circular(NrisaTheme.radiusMd),
          ),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              CupertinoSlidingSegmentedControl<SellerPayoutMethod>(
                key: const Key('seller_payout_method_segmented'),
                groupValue: _payoutMethod,
                onValueChanged: (value) {
                  if (value != null) setState(() => _payoutMethod = value);
                },
                children: {
                  for (final m in SellerPayoutMethod.values)
                    m: Padding(
                      padding: const EdgeInsets.symmetric(vertical: 8),
                      child: Text(m.label),
                    ),
                },
              ),
              const SizedBox(height: 14),
              Text(
                _payoutMethod == SellerPayoutMethod.mobileMoney
                    ? 'Opérateur Mobile Money'
                    : 'Nom de la banque',
                style: TextStyle(fontSize: 13, color: secondaryText),
              ),
              const SizedBox(height: 6),
              CupertinoTextField(
                key: const Key('seller_payout_operator_field'),
                controller: _operatorController,
                placeholder: _payoutMethod == SellerPayoutMethod.mobileMoney
                    ? 'Orange Money, Moov Money, Wave…'
                    : 'Coris Bank, Ecobank…',
                padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 12),
              ),
              const SizedBox(height: 12),
              if (_payoutMethod == SellerPayoutMethod.mobileMoney) ...[
                Text('Numéro Mobile Money de retrait',
                    style: TextStyle(fontSize: 13, color: secondaryText)),
                const SizedBox(height: 6),
                CupertinoTextField(
                  key: const Key('seller_payout_phone_field'),
                  controller: _phoneController,
                  placeholder: '+22670000000',
                  keyboardType: TextInputType.phone,
                  padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 12),
                ),
              ] else ...[
                Text('IBAN / RIB', style: TextStyle(fontSize: 13, color: secondaryText)),
                const SizedBox(height: 6),
                CupertinoTextField(
                  key: const Key('seller_payout_iban_field'),
                  controller: _bankIbanController,
                  placeholder: 'BF00 0000 0000 0000 0000',
                  autocorrect: false,
                  padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 12),
                ),
              ],
              const SizedBox(height: 12),
              Text('Titulaire du compte', style: TextStyle(fontSize: 13, color: secondaryText)),
              const SizedBox(height: 6),
              CupertinoTextField(
                key: const Key('seller_payout_account_name_field'),
                controller: _accountNameController,
                placeholder: 'Nom complet ou raison sociale',
                padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 12),
              ),
              const SizedBox(height: 14),
              Container(height: 0.5, color: separator),
              const SizedBox(height: 10),
              _ToggleRow(
                switchKey: const Key('seller_auto_withdraw_switch'),
                title: 'Retrait automatique',
                subtitle:
                    'Déclencher un retrait dès que votre solde atteint le seuil (min. ${constraints.minWithdrawalAmount} ${constraints.currency})',
                value: _autoWithdrawEnabled,
                secondaryText: secondaryText,
                onChanged: (v) => setState(() => _autoWithdrawEnabled = v),
              ),
              if (_autoWithdrawEnabled) ...[
                const SizedBox(height: 10),
                Text(
                  'Seuil de retrait automatique (${constraints.currency})',
                  style: TextStyle(fontSize: 13, color: secondaryText),
                ),
                const SizedBox(height: 6),
                CupertinoTextField(
                  key: const Key('seller_auto_withdraw_threshold_field'),
                  controller: _autoWithdrawThresholdController,
                  placeholder: '${constraints.minWithdrawalAmount}',
                  keyboardType: TextInputType.number,
                  padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 12),
                ),
              ],
            ],
          ),
        ),

        const SizedBox(height: 22),

        // 2. Préférences de vente
        _SectionTitle(title: 'PRÉFÉRENCES DE VENTE', color: secondaryText),
        Container(
          padding: const EdgeInsets.all(16),
          decoration: BoxDecoration(
            color: surface,
            borderRadius: BorderRadius.circular(NrisaTheme.radiusMd),
          ),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              Text('Nom de la boutique', style: TextStyle(fontSize: 13, color: secondaryText)),
              const SizedBox(height: 6),
              CupertinoTextField(
                key: const Key('seller_shop_name_field'),
                controller: _shopNameController,
                placeholder: 'Librairie / Auteur',
                padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 12),
              ),
              const SizedBox(height: 12),
              Text('Adresse de collecte livreur',
                  style: TextStyle(fontSize: 13, color: secondaryText)),
              const SizedBox(height: 6),
              CupertinoTextField(
                key: const Key('seller_pickup_address_field'),
                controller: _pickupAddressController,
                placeholder: 'Quartier, rue, repère',
                padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 12),
              ),
              const SizedBox(height: 12),
              Text('Ville de collecte', style: TextStyle(fontSize: 13, color: secondaryText)),
              const SizedBox(height: 6),
              CupertinoTextField(
                key: const Key('seller_pickup_city_field'),
                controller: _pickupCityController,
                placeholder: 'Ouagadougou',
                padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 12),
              ),
              const SizedBox(height: 12),
              Text('Instructions au livreur', style: TextStyle(fontSize: 13, color: secondaryText)),
              const SizedBox(height: 6),
              CupertinoTextField(
                key: const Key('seller_pickup_instructions_field'),
                controller: _pickupInstructionsController,
                placeholder: 'Horaires d’ouverture, contact sur place…',
                padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 12),
              ),
              const SizedBox(height: 14),
              Container(height: 0.5, color: separator),
              const SizedBox(height: 10),
              _ToggleRow(
                switchKey: const Key('seller_accept_physical_switch'),
                title: 'Accepter les commandes physiques',
                subtitle: 'Désactivez pour suspendre la vente papier tout en gardant le numérique',
                value: _acceptPhysicalOrders,
                secondaryText: secondaryText,
                onChanged: (v) => setState(() => _acceptPhysicalOrders = v),
              ),
              const SizedBox(height: 8),
              _ToggleRow(
                switchKey: const Key('seller_vacation_mode_switch'),
                title: 'Mode vacances (pause boutique)',
                subtitle: 'Met en pause les nouvelles commandes physiques pendant votre absence',
                value: _vacationMode,
                secondaryText: secondaryText,
                onChanged: (v) => setState(() => _vacationMode = v),
              ),
              if (_vacationMode) ...[
                const SizedBox(height: 10),
                Text('Message affiché aux acheteurs',
                    style: TextStyle(fontSize: 13, color: secondaryText)),
                const SizedBox(height: 6),
                CupertinoTextField(
                  key: const Key('seller_vacation_message_field'),
                  controller: _vacationMessageController,
                  placeholder: 'Ex. De retour le lundi prochain',
                  padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 12),
                ),
              ],
              const SizedBox(height: 14),
              Container(height: 0.5, color: separator),
              const SizedBox(height: 12),
              Row(
                children: [
                  Expanded(
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        Text('Délai de préparation (h)',
                            style: TextStyle(fontSize: 13, color: secondaryText)),
                        const SizedBox(height: 6),
                        CupertinoTextField(
                          key: const Key('seller_prep_hours_field'),
                          controller: _prepHoursController,
                          keyboardType: TextInputType.number,
                          padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 12),
                        ),
                      ],
                    ),
                  ),
                  const SizedBox(width: 12),
                  Expanded(
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        Text('Seuil stock faible',
                            style: TextStyle(fontSize: 13, color: secondaryText)),
                        const SizedBox(height: 6),
                        CupertinoTextField(
                          key: const Key('seller_low_stock_field'),
                          controller: _lowStockThresholdController,
                          keyboardType: TextInputType.number,
                          padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 12),
                        ),
                      ],
                    ),
                  ),
                ],
              ),
              if (data.lowStockDocumentCount > 0) ...[
                const SizedBox(height: 10),
                Text(
                  '${data.lowStockDocumentCount} document(s) physique(s) actuellement sous votre seuil de stock faible.',
                  style: TextStyle(fontSize: 13, fontWeight: FontWeight.w500, color: warningColor),
                ),
              ],
              const SizedBox(height: 14),
              Container(height: 0.5, color: separator),
              const SizedBox(height: 10),
              _ToggleRow(
                switchKey: const Key('seller_notify_order_sms_switch'),
                title: 'Alerte SMS nouvelle commande',
                subtitle: 'Recevoir un SMS dès qu’un client commande un document',
                value: _notifyNewOrderSms,
                secondaryText: secondaryText,
                onChanged: (v) => setState(() => _notifyNewOrderSms = v),
              ),
              const SizedBox(height: 8),
              _ToggleRow(
                switchKey: const Key('seller_notify_low_stock_switch'),
                title: 'Alerte stock faible (Push)',
                subtitle: 'Être averti dès qu’un document atteint le seuil défini',
                value: _notifyLowStockPush,
                secondaryText: secondaryText,
                onChanged: (v) => setState(() => _notifyLowStockPush = v),
              ),
            ],
          ),
        ),

        const SizedBox(height: 20),
        NrisaButton(
          key: const Key('seller_settings_save_button'),
          label: 'Enregistrer les paramètres vendeur',
          isLoading: _isSaving,
          onPressed: _save,
        ),
      ],
    );
  }
}

class _SectionTitle extends StatelessWidget {
  const _SectionTitle({required this.title, required this.color});

  final String title;
  final Color color;

  @override
  Widget build(BuildContext context) {
    return Padding(
      padding: const EdgeInsets.fromLTRB(6, 0, 6, 8),
      child: Text(
        title,
        style: TextStyle(
          fontSize: 12,
          fontWeight: FontWeight.w600,
          letterSpacing: 0.6,
          color: color,
        ),
      ),
    );
  }
}

class _ToggleRow extends StatelessWidget {
  const _ToggleRow({
    required this.switchKey,
    required this.title,
    required this.subtitle,
    required this.value,
    required this.secondaryText,
    required this.onChanged,
  });

  final Key switchKey;
  final String title;
  final String subtitle;
  final bool value;
  final Color secondaryText;
  final ValueChanged<bool> onChanged;

  @override
  Widget build(BuildContext context) {
    return ConstrainedBox(
      constraints: const BoxConstraints(minHeight: NrisaTheme.minTouchTarget),
      child: Row(
        children: [
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              mainAxisAlignment: MainAxisAlignment.center,
              children: [
                Text(title, style: const TextStyle(fontSize: 15, fontWeight: FontWeight.w500)),
                const SizedBox(height: 2),
                Text(subtitle, style: TextStyle(fontSize: 12, color: secondaryText)),
              ],
            ),
          ),
          const SizedBox(width: 10),
          Semantics(
            label: title,
            toggled: value,
            child: CupertinoSwitch(
              key: switchKey,
              value: value,
              onChanged: onChanged,
            ),
          ),
        ],
      ),
    );
  }
}
