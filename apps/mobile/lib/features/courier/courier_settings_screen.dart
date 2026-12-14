import 'package:flutter/cupertino.dart';

import '../../components/nrisa_button.dart';
import '../../components/nrisa_state_view.dart';
import '../../theme/nrisa_theme.dart';
import '../auth/auth_controller.dart';
import '../auth/auth_models.dart';
import 'courier_settings_api_client.dart';
import 'courier_settings_models.dart';

class CourierSettingsScreen extends StatefulWidget {
  const CourierSettingsScreen({
    super.key,
    required this.authController,
    this.settingsClient,
  });

  final AuthController authController;
  final CourierSettingsApiClient? settingsClient;

  @override
  State<CourierSettingsScreen> createState() => _CourierSettingsScreenState();
}

class _CourierSettingsScreenState extends State<CourierSettingsScreen> {
  late final CourierSettingsApiClient _client;

  final _shiftStartController = TextEditingController();
  final _shiftEndController = TextEditingController();
  final _radiusController = TextEditingController();
  final _cityController = TextEditingController();
  final _zonesController = TextEditingController();
  final _operatorController = TextEditingController();
  final _phoneController = TextEditingController();
  final _accountNameController = TextEditingController();
  final _ibanController = TextEditingController();
  final _autoThresholdController = TextEditingController();

  CourierSettingsData? _data;
  bool _isOnline = false;
  Set<String> _availableDays = {'mon', 'tue', 'wed', 'thu', 'fri', 'sat'};
  bool _notifyPush = true;
  bool _notifySms = false;
  CourierVehicleOption _vehicle = CourierVehicleOption.moto;
  CourierPayoutMethod _payoutMethod = CourierPayoutMethod.mobileMoney;
  bool _autoWithdrawEnabled = false;

  bool _isLoading = true;
  bool _isSaving = false;
  String? _loadError;
  String? _feedbackMessage;
  bool _feedbackIsError = false;

  static final RegExp _timePattern = RegExp(r'^([01]\d|2[0-3]):([0-5]\d)$');

  @override
  void initState() {
    super.initState();
    _client = widget.settingsClient ?? HttpCourierSettingsApiClient();
    _load();
  }

  @override
  void dispose() {
    _shiftStartController.dispose();
    _shiftEndController.dispose();
    _radiusController.dispose();
    _cityController.dispose();
    _zonesController.dispose();
    _operatorController.dispose();
    _phoneController.dispose();
    _accountNameController.dispose();
    _ibanController.dispose();
    _autoThresholdController.dispose();
    super.dispose();
  }

  void _hydrate(CourierSettingsData data) {
    _data = data;
    _isOnline = data.availability.isOnline;
    _availableDays = data.availability.availableDays.toSet();
    _shiftStartController.text = data.availability.shiftStartTime;
    _shiftEndController.text = data.availability.shiftEndTime;
    _notifyPush = data.availability.notifyNewOfferPush;
    _notifySms = data.availability.notifyNewOfferSms;

    _vehicle = data.zone.vehicleType;
    _radiusController.text = data.zone.maxRadiusKm.toStringAsFixed(
      data.zone.maxRadiusKm.truncateToDouble() == data.zone.maxRadiusKm ? 0 : 1,
    );
    _cityController.text = data.zone.preferredCity ?? '';
    _zonesController.text = data.zone.preferredZones.join(', ');

    _payoutMethod = data.payout.method;
    _operatorController.text = data.payout.operatorName ?? '';
    _phoneController.text = data.payout.phone ?? '';
    _accountNameController.text = data.payout.accountName ?? '';
    _ibanController.text = data.payout.bankIban ?? '';
    _autoWithdrawEnabled = data.payout.autoWithdrawEnabled;
    _autoThresholdController.text = data.payout.autoWithdrawThreshold?.toString() ?? '';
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
        _hydrate(data);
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
        _loadError = 'Impossible de charger vos paramètres livreur.';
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

    final start = _shiftStartController.text.trim();
    final end = _shiftEndController.text.trim();
    if (!_timePattern.hasMatch(start) || !_timePattern.hasMatch(end)) {
      _setFeedback('Veuillez saisir des horaires valides au format HH:MM.', isError: true);
      return;
    }

    final radius = double.tryParse(_radiusController.text.trim().replaceAll(',', '.'));
    if (radius == null || radius < 0.5 || radius > 200) {
      _setFeedback('Le rayon maximal doit être compris entre 0,5 et 200 km.', isError: true);
      return;
    }

    int? autoThreshold;
    final rawThreshold = _autoThresholdController.text.trim();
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

    final zones = _zonesController.text
        .split(',')
        .map((e) => e.trim())
        .where((e) => e.isNotEmpty)
        .toList();

    setState(() {
      _isSaving = true;
      _feedbackMessage = null;
    });

    try {
      final updated = await widget.authController.runAuthenticated(
        (token) => _client.updateSettings(
          accessToken: token,
          availability: CourierAvailabilitySettings(
            isOnline: _isOnline,
            availableDays: _availableDays.toList(),
            shiftStartTime: start,
            shiftEndTime: end,
            notifyNewOfferPush: _notifyPush,
            notifyNewOfferSms: _notifySms,
          ),
          zone: CourierZoneSettings(
            vehicleType: _vehicle,
            maxRadiusKm: radius,
            effectiveRadiusKm: radius,
            preferredCity: _cityController.text.trim().isEmpty ? null : _cityController.text.trim(),
            preferredZones: zones,
          ),
          payout: CourierPayoutSettings(
            method: _payoutMethod,
            operatorName: _operatorController.text.trim().isEmpty
                ? null
                : _operatorController.text.trim(),
            phone: _phoneController.text.trim().isEmpty ? null : _phoneController.text.trim(),
            accountName: _accountNameController.text.trim().isEmpty
                ? null
                : _accountNameController.text.trim(),
            bankIban: _ibanController.text.trim().isEmpty ? null : _ibanController.text.trim(),
            autoWithdrawEnabled: _autoWithdrawEnabled,
            autoWithdrawThreshold: autoThreshold,
          ),
        ),
      );
      if (!mounted) return;
      setState(() {
        _hydrate(updated);
        _isSaving = false;
      });
      _setFeedback('Paramètres livreur enregistrés.');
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
    final accentColor = CupertinoDynamicColor.resolve(NrisaTheme.accent, context);

    return CupertinoPageScaffold(
      child: CustomScrollView(
        slivers: [
          const CupertinoSliverNavigationBar(
            largeTitle: Text('Paramètres livreur'),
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
                        message: 'Récupération de vos paramètres livreur…',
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
                            accentColor: accentColor,
                          ),
              ),
            ),
          ),
        ],
      ),
    );
  }

  Widget _buildForm({
    required CourierSettingsData data,
    required Color surface,
    required Color secondaryText,
    required Color separator,
    required Color dangerColor,
    required Color successColor,
    required Color accentColor,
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

        // 1. Disponibilité
        _SectionTitle(title: 'DISPONIBILITÉ', color: secondaryText),
        Container(
          padding: const EdgeInsets.all(16),
          decoration: BoxDecoration(
            color: surface,
            borderRadius: BorderRadius.circular(NrisaTheme.radiusMd),
          ),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              _ToggleRow(
                switchKey: const Key('courier_is_online_switch'),
                title: 'Disponible pour livrer',
                subtitle: 'Active ou met en pause la réception de nouvelles courses proches',
                value: _isOnline,
                secondaryText: secondaryText,
                onChanged: (v) => setState(() => _isOnline = v),
              ),
              const SizedBox(height: 12),
              Container(height: 0.5, color: separator),
              const SizedBox(height: 12),
              Text('Jours d’activité habituels',
                  style: TextStyle(fontSize: 13, color: secondaryText)),
              const SizedBox(height: 8),
              Wrap(
                spacing: 8,
                runSpacing: 8,
                children: [
                  for (final day in courierWeekdays)
                    _DayChip(
                      chipKey: Key('courier_day_${day.code}'),
                      label: day.shortLabel,
                      selected: _availableDays.contains(day.code),
                      accentColor: accentColor,
                      onTap: () {
                        setState(() {
                          if (_availableDays.contains(day.code)) {
                            _availableDays.remove(day.code);
                          } else {
                            _availableDays.add(day.code);
                          }
                        });
                      },
                    ),
                ],
              ),
              const SizedBox(height: 12),
              Row(
                children: [
                  Expanded(
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        Text('Début (HH:MM)', style: TextStyle(fontSize: 13, color: secondaryText)),
                        const SizedBox(height: 6),
                        CupertinoTextField(
                          key: const Key('courier_shift_start_field'),
                          controller: _shiftStartController,
                          placeholder: '08:00',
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
                        Text('Fin (HH:MM)', style: TextStyle(fontSize: 13, color: secondaryText)),
                        const SizedBox(height: 6),
                        CupertinoTextField(
                          key: const Key('courier_shift_end_field'),
                          controller: _shiftEndController,
                          placeholder: '20:00',
                          padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 12),
                        ),
                      ],
                    ),
                  ),
                ],
              ),
              const SizedBox(height: 12),
              Container(height: 0.5, color: separator),
              const SizedBox(height: 8),
              _ToggleRow(
                switchKey: const Key('courier_notify_push_switch'),
                title: 'Alertes courses proches (Push)',
                subtitle: 'Notification instantanée lorsqu’une course est disponible',
                value: _notifyPush,
                secondaryText: secondaryText,
                onChanged: (v) => setState(() => _notifyPush = v),
              ),
              const SizedBox(height: 6),
              _ToggleRow(
                switchKey: const Key('courier_notify_sms_switch'),
                title: 'Alertes courses par SMS',
                subtitle: 'Recevoir aussi un SMS de secours en cas de réseau faible',
                value: _notifySms,
                secondaryText: secondaryText,
                onChanged: (v) => setState(() => _notifySms = v),
              ),
            ],
          ),
        ),

        const SizedBox(height: 22),

        // 2. Zone d'intervention
        _SectionTitle(title: 'ZONE D’INTERVENTION', color: secondaryText),
        Container(
          padding: const EdgeInsets.all(16),
          decoration: BoxDecoration(
            color: surface,
            borderRadius: BorderRadius.circular(NrisaTheme.radiusMd),
          ),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              Text('Moyen de déplacement', style: TextStyle(fontSize: 13, color: secondaryText)),
              const SizedBox(height: 8),
              CupertinoSlidingSegmentedControl<CourierVehicleOption>(
                key: const Key('courier_vehicle_segmented'),
                groupValue: _vehicle,
                onValueChanged: (v) {
                  if (v != null) setState(() => _vehicle = v);
                },
                children: {
                  for (final v in CourierVehicleOption.values)
                    v: Padding(
                      padding: const EdgeInsets.symmetric(vertical: 8),
                      child: Text(v.label),
                    ),
                },
              ),
              const SizedBox(height: 14),
              Text(
                'Rayon maximal (km) — plafond plateforme : ${constraints.adminSearchRadiusKm.toStringAsFixed(0)} km',
                style: TextStyle(fontSize: 13, color: secondaryText),
              ),
              const SizedBox(height: 6),
              CupertinoTextField(
                key: const Key('courier_max_radius_field'),
                controller: _radiusController,
                placeholder: '10',
                keyboardType: const TextInputType.numberWithOptions(decimal: true),
                padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 12),
              ),
              const SizedBox(height: 12),
              Text('Ville principale', style: TextStyle(fontSize: 13, color: secondaryText)),
              const SizedBox(height: 6),
              CupertinoTextField(
                key: const Key('courier_preferred_city_field'),
                controller: _cityController,
                placeholder: 'Ouagadougou',
                padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 12),
              ),
              const SizedBox(height: 12),
              Text('Quartiers préférés (séparés par des virgules)',
                  style: TextStyle(fontSize: 13, color: secondaryText)),
              const SizedBox(height: 6),
              CupertinoTextField(
                key: const Key('courier_preferred_zones_field'),
                controller: _zonesController,
                placeholder: 'Ouaga 2000, Zone du Bois, Kalgondin',
                padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 12),
              ),
            ],
          ),
        ),

        const SizedBox(height: 22),

        // 3. Informations de paiement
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
              Text(
                'Votre rémunération actuelle : ${constraints.courierSharePercent}% des frais de livraison.',
                style: TextStyle(fontSize: 13, color: secondaryText),
              ),
              const SizedBox(height: 12),
              CupertinoSlidingSegmentedControl<CourierPayoutMethod>(
                key: const Key('courier_payout_method_segmented'),
                groupValue: _payoutMethod,
                onValueChanged: (v) {
                  if (v != null) setState(() => _payoutMethod = v);
                },
                children: {
                  for (final m in CourierPayoutMethod.values)
                    m: Padding(
                      padding: const EdgeInsets.symmetric(vertical: 8),
                      child: Text(m.label),
                    ),
                },
              ),
              const SizedBox(height: 14),
              Text(
                _payoutMethod == CourierPayoutMethod.mobileMoney
                    ? 'Opérateur Mobile Money'
                    : 'Nom de la banque',
                style: TextStyle(fontSize: 13, color: secondaryText),
              ),
              const SizedBox(height: 6),
              CupertinoTextField(
                key: const Key('courier_payout_operator_field'),
                controller: _operatorController,
                placeholder: _payoutMethod == CourierPayoutMethod.mobileMoney
                    ? 'Orange Money, Moov Money, Wave…'
                    : 'Coris Bank, Ecobank…',
                padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 12),
              ),
              const SizedBox(height: 12),
              if (_payoutMethod == CourierPayoutMethod.mobileMoney) ...[
                Text('Numéro Mobile Money de retrait',
                    style: TextStyle(fontSize: 13, color: secondaryText)),
                const SizedBox(height: 6),
                CupertinoTextField(
                  key: const Key('courier_payout_phone_field'),
                  controller: _phoneController,
                  placeholder: '+22670000000',
                  keyboardType: TextInputType.phone,
                  padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 12),
                ),
              ] else ...[
                Text('IBAN / RIB', style: TextStyle(fontSize: 13, color: secondaryText)),
                const SizedBox(height: 6),
                CupertinoTextField(
                  key: const Key('courier_payout_iban_field'),
                  controller: _ibanController,
                  placeholder: 'BF00 0000 0000 0000 0000',
                  autocorrect: false,
                  padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 12),
                ),
              ],
              const SizedBox(height: 12),
              Text('Titulaire du compte', style: TextStyle(fontSize: 13, color: secondaryText)),
              const SizedBox(height: 6),
              CupertinoTextField(
                key: const Key('courier_payout_account_name_field'),
                controller: _accountNameController,
                placeholder: 'Nom complet',
                padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 12),
              ),
              const SizedBox(height: 14),
              Container(height: 0.5, color: separator),
              const SizedBox(height: 10),
              _ToggleRow(
                switchKey: const Key('courier_auto_withdraw_switch'),
                title: 'Retrait automatique',
                subtitle:
                    'Seuil minimal : ${constraints.minWithdrawalAmount} ${constraints.currency}',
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
                  key: const Key('courier_auto_withdraw_threshold_field'),
                  controller: _autoThresholdController,
                  placeholder: '${constraints.minWithdrawalAmount}',
                  keyboardType: TextInputType.number,
                  padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 12),
                ),
              ],
            ],
          ),
        ),

        const SizedBox(height: 20),
        NrisaButton(
          key: const Key('courier_settings_save_button'),
          label: 'Enregistrer les paramètres livreur',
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

class _DayChip extends StatelessWidget {
  const _DayChip({
    required this.chipKey,
    required this.label,
    required this.selected,
    required this.accentColor,
    required this.onTap,
  });

  final Key chipKey;
  final String label;
  final bool selected;
  final Color accentColor;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    final textPrimary = CupertinoDynamicColor.resolve(NrisaTheme.textPrimary, context);
    final fill = CupertinoDynamicColor.resolve(CupertinoColors.tertiarySystemFill, context);
    return CupertinoButton(
      key: chipKey,
      padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 8),
      minimumSize: const Size(NrisaTheme.minTouchTarget, NrisaTheme.minTouchTarget),
      color: selected ? accentColor : fill,
      borderRadius: BorderRadius.circular(NrisaTheme.radiusSm),
      onPressed: onTap,
      child: Text(
        label,
        style: TextStyle(
          fontSize: 13,
          fontWeight: FontWeight.w600,
          color: selected ? CupertinoColors.white : textPrimary,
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
