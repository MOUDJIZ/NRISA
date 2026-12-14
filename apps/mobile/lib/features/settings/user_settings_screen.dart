import 'package:flutter/cupertino.dart';

import '../../components/nrisa_button.dart';
import '../../components/nrisa_state_view.dart';
import '../../theme/nrisa_theme.dart';
import '../auth/auth_controller.dart';
import '../auth/auth_models.dart';
import '../auth/biometric_auth_service.dart';
import '../auth/change_password_screen.dart';
import '../auth/connected_devices_screen.dart';
import 'appearance_controller.dart';
import 'user_settings_api_client.dart';
import 'user_settings_models.dart';

class UserSettingsScreen extends StatefulWidget {
  const UserSettingsScreen({
    super.key,
    required this.authController,
    required this.appearanceController,
    this.settingsClient,
  });

  final AuthController authController;
  final AppearanceController appearanceController;
  final UserSettingsApiClient? settingsClient;

  @override
  State<UserSettingsScreen> createState() => _UserSettingsScreenState();
}

class _UserSettingsScreenState extends State<UserSettingsScreen> {
  late final UserSettingsApiClient _client;
  late final TextEditingController _fullNameController;
  late final TextEditingController _emailController;

  UserSettingsData? _settings;
  bool _isLoading = true;
  bool _isSavingProfile = false;
  bool _isSavingLocale = false;
  bool _isSavingPreferences = false;
  String? _loadError;
  String? _feedbackMessage;
  bool _feedbackIsError = false;

  @override
  void initState() {
    super.initState();
    _client = widget.settingsClient ?? HttpUserSettingsApiClient();
    _fullNameController = TextEditingController();
    _emailController = TextEditingController();
    _loadSettings();
  }

  @override
  void dispose() {
    _fullNameController.dispose();
    _emailController.dispose();
    super.dispose();
  }

  Future<void> _loadSettings() async {
    setState(() {
      _isLoading = true;
      _loadError = null;
    });
    try {
      final data = await widget.authController.runAuthenticated(
        (token) => _client.getSettings(accessToken: token),
      );
      if (!mounted) return;
      _fullNameController.text = data.profile.fullName;
      _emailController.text = data.profile.email ?? '';
      widget.appearanceController.setMode(data.preferences.appearanceMode);
      setState(() {
        _settings = data;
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
        _loadError = 'Impossible de charger vos paramètres pour le moment.';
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

  Future<void> _saveProfile() async {
    final current = _settings;
    if (current == null || _isSavingProfile) return;

    final fullName = _fullNameController.text.trim();
    final email = _emailController.text.trim();
    if (fullName.length < 2) {
      _setFeedback(
        'Le nom complet doit contenir au moins 2 caractères.',
        isError: true,
      );
      return;
    }

    setState(() {
      _isSavingProfile = true;
      _feedbackMessage = null;
    });

    try {
      final updated = await widget.authController.runAuthenticated(
        (token) => _client.updateProfile(
          accessToken: token,
          fullName: fullName,
          email: email.isEmpty ? null : email,
          clearEmail: email.isEmpty,
        ),
      );
      await widget.authController.updateLocalUserProfile(
        fullName: updated.fullName,
        email: updated.email,
        clearEmail: updated.email == null,
        preferredLocale: updated.preferredLocale,
      );
      if (!mounted) return;
      setState(() {
        _settings = current.copyWith(profile: updated);
        _isSavingProfile = false;
      });
      _setFeedback('Profil mis à jour.');
    } on AuthApiException catch (e) {
      if (!mounted) return;
      setState(() => _isSavingProfile = false);
      _setFeedback(e.message, isError: true);
    }
  }

  Future<void> _selectLocale(String locale) async {
    final current = _settings;
    if (current == null || _isSavingLocale || current.profile.preferredLocale == locale) {
      return;
    }

    setState(() {
      _isSavingLocale = true;
      _feedbackMessage = null;
    });

    try {
      final updated = await widget.authController.runAuthenticated(
        (token) => _client.updateProfile(
          accessToken: token,
          preferredLocale: locale,
        ),
      );
      await widget.authController.updateLocalUserProfile(
        preferredLocale: updated.preferredLocale,
      );
      if (!mounted) return;
      setState(() {
        _settings = current.copyWith(profile: updated);
        _isSavingLocale = false;
      });
      _setFeedback('Langue enregistrée : ${localeDisplayName(updated.preferredLocale)}.');
    } on AuthApiException catch (e) {
      if (!mounted) return;
      setState(() => _isSavingLocale = false);
      _setFeedback(e.message, isError: true);
    }
  }

  Future<void> _changeAppearance(AppearanceMode mode) async {
    final current = _settings;
    if (current == null || current.preferences.appearanceMode == mode) return;

    final previousMode = current.preferences.appearanceMode;
    widget.appearanceController.setMode(mode);
    setState(() {
      _settings = current.copyWith(
        preferences: current.preferences.copyWith(appearanceMode: mode),
      );
      _isSavingPreferences = true;
      _feedbackMessage = null;
    });

    try {
      final saved = await widget.authController.runAuthenticated(
        (token) => _client.updatePreferences(
          accessToken: token,
          appearanceMode: mode,
        ),
      );
      if (!mounted) return;
      setState(() {
        _settings = _settings?.copyWith(preferences: saved);
        _isSavingPreferences = false;
      });
      _setFeedback('Apparence : ${saved.appearanceMode.label}.');
    } on AuthApiException catch (e) {
      widget.appearanceController.setMode(previousMode);
      if (!mounted) return;
      setState(() {
        _settings = current;
        _isSavingPreferences = false;
      });
      _setFeedback(e.message, isError: true);
    }
  }

  Future<void> _updateNotifications(UserNotificationPreferences nextNotifs) async {
    final current = _settings;
    if (current == null) return;

    final previous = current.preferences;
    setState(() {
      _settings = current.copyWith(
        preferences: previous.copyWith(notifications: nextNotifs),
      );
      _isSavingPreferences = true;
      _feedbackMessage = null;
    });

    try {
      final saved = await widget.authController.runAuthenticated(
        (token) => _client.updatePreferences(
          accessToken: token,
          notifications: nextNotifs,
        ),
      );
      if (!mounted) return;
      setState(() {
        _settings = _settings?.copyWith(preferences: saved);
        _isSavingPreferences = false;
      });
    } on AuthApiException catch (e) {
      if (!mounted) return;
      setState(() {
        _settings = current.copyWith(preferences: previous);
        _isSavingPreferences = false;
      });
      _setFeedback(e.message, isError: true);
    }
  }

  String _biometricLabel(BiometricKind kind) {
    return switch (kind) {
      BiometricKind.face => 'Verrouillage Face ID',
      BiometricKind.fingerprint => 'Verrouillage Touch ID / Empreinte',
      BiometricKind.deviceCredential || BiometricKind.none => 'Verrouillage biométrique',
    };
  }

  Future<void> _openDeleteAccountDialog() async {
    final passwordController = TextEditingController();
    final confirmController = TextEditingController();
    final reasonController = TextEditingController();
    String? dialogError;
    bool isSubmitting = false;

    final deleted = await showCupertinoDialog<bool>(
      context: context,
      barrierDismissible: false,
      builder: (dialogContext) {
        return StatefulBuilder(
          builder: (ctx, setDialogState) {
            final dangerColor = CupertinoDynamicColor.resolve(NrisaTheme.danger, ctx);
            return CupertinoAlertDialog(
              title: const Text('Supprimer mon compte'),
              content: Padding(
                padding: const EdgeInsets.only(top: 10),
                child: Column(
                  mainAxisSize: MainAxisSize.min,
                  crossAxisAlignment: CrossAxisAlignment.stretch,
                  children: [
                    const Text(
                      'Cette action est irréversible. Vos données personnelles seront anonymisées et toutes vos sessions seront déconnectées.',
                      style: TextStyle(fontSize: 13),
                    ),
                    const SizedBox(height: 12),
                    CupertinoTextField(
                      key: const Key('delete_account_password_field'),
                      controller: passwordController,
                      placeholder: 'Mot de passe actuel',
                      obscureText: true,
                      padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 10),
                    ),
                    const SizedBox(height: 8),
                    CupertinoTextField(
                      key: const Key('delete_account_confirm_field'),
                      controller: confirmController,
                      placeholder: 'Tapez SUPPRIMER',
                      textCapitalization: TextCapitalization.characters,
                      padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 10),
                    ),
                    const SizedBox(height: 8),
                    CupertinoTextField(
                      key: const Key('delete_account_reason_field'),
                      controller: reasonController,
                      placeholder: 'Motif (facultatif)',
                      padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 10),
                    ),
                    if (dialogError != null) ...[
                      const SizedBox(height: 8),
                      Semantics(
                        liveRegion: true,
                        child: Text(
                          dialogError!,
                          style: TextStyle(fontSize: 12, color: dangerColor),
                        ),
                      ),
                    ],
                  ],
                ),
              ),
              actions: [
                CupertinoDialogAction(
                  onPressed: isSubmitting ? null : () => Navigator.of(dialogContext).pop(false),
                  child: const Text('Annuler'),
                ),
                CupertinoDialogAction(
                  isDestructiveAction: true,
                  onPressed: isSubmitting
                      ? null
                      : () async {
                          final password = passwordController.text;
                          final confirmation = confirmController.text.trim().toUpperCase();
                          if (password.isEmpty) {
                            setDialogState(() {
                              dialogError = 'Veuillez saisir votre mot de passe actuel.';
                            });
                            return;
                          }
                          if (confirmation != 'SUPPRIMER' && confirmation != 'DELETE') {
                            setDialogState(() {
                              dialogError = 'Saisissez « SUPPRIMER » pour confirmer.';
                            });
                            return;
                          }
                          setDialogState(() {
                            isSubmitting = true;
                            dialogError = null;
                          });
                          try {
                            await widget.authController.runAuthenticated(
                              (token) => _client.deleteAccount(
                                accessToken: token,
                                currentPassword: password,
                                confirmation: confirmation,
                                reason: reasonController.text.trim(),
                              ),
                            );
                            if (dialogContext.mounted) {
                              Navigator.of(dialogContext).pop(true);
                            }
                          } on AuthApiException catch (e) {
                            setDialogState(() {
                              isSubmitting = false;
                              dialogError = e.message;
                            });
                          }
                        },
                  child: isSubmitting
                      ? const CupertinoActivityIndicator()
                      : const Text('Confirmer la suppression'),
                ),
              ],
            );
          },
        );
      },
    );

    passwordController.dispose();
    confirmController.dispose();
    reasonController.dispose();

    if (deleted == true && mounted) {
      widget.appearanceController.resetToSystem();
      await widget.authController.logout();
    }
  }

  @override
  Widget build(BuildContext context) {
    final surface = CupertinoDynamicColor.resolve(NrisaTheme.surfaceElevated, context);
    final secondaryText = CupertinoDynamicColor.resolve(NrisaTheme.textSecondary, context);
    final separator = CupertinoDynamicColor.resolve(NrisaTheme.separator, context);
    final dangerColor = CupertinoDynamicColor.resolve(NrisaTheme.danger, context);
    final accentColor = CupertinoDynamicColor.resolve(NrisaTheme.accent, context);
    final successColor = CupertinoDynamicColor.resolve(NrisaTheme.success, context);

    return CupertinoPageScaffold(
      child: CustomScrollView(
        slivers: [
          const CupertinoSliverNavigationBar(
            largeTitle: Text('Paramètres'),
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
                        message: 'Récupération de vos paramètres…',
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
                              NrisaButton(
                                label: 'Réessayer',
                                onPressed: _loadSettings,
                              ),
                            ],
                          )
                        : _buildSettingsContent(
                            context: context,
                            settings: _settings!,
                            surface: surface,
                            secondaryText: secondaryText,
                            separator: separator,
                            dangerColor: dangerColor,
                            accentColor: accentColor,
                            successColor: successColor,
                          ),
              ),
            ),
          ),
        ],
      ),
    );
  }

  Widget _buildSettingsContent({
    required BuildContext context,
    required UserSettingsData settings,
    required Color surface,
    required Color secondaryText,
    required Color separator,
    required Color dangerColor,
    required Color accentColor,
    required Color successColor,
  }) {
    final prefs = settings.preferences;
    final notifs = prefs.notifications;
    final eligibility = settings.deletionEligibility;

    return ListenableBuilder(
      listenable: Listenable.merge([widget.authController, widget.appearanceController]),
      builder: (context, _) {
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

            // 1. Profil
            _SectionHeader(title: 'PROFIL', color: secondaryText),
            Container(
              padding: const EdgeInsets.all(16),
              decoration: BoxDecoration(
                color: surface,
                borderRadius: BorderRadius.circular(NrisaTheme.radiusMd),
              ),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.stretch,
                children: [
                  Text('Nom complet', style: TextStyle(fontSize: 13, color: secondaryText)),
                  const SizedBox(height: 6),
                  CupertinoTextField(
                    key: const Key('settings_full_name_field'),
                    controller: _fullNameController,
                    placeholder: 'Votre nom complet',
                    padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 12),
                  ),
                  const SizedBox(height: 12),
                  Text('Adresse e-mail (facultatif)',
                      style: TextStyle(fontSize: 13, color: secondaryText)),
                  const SizedBox(height: 6),
                  CupertinoTextField(
                    key: const Key('settings_email_field'),
                    controller: _emailController,
                    placeholder: 'exemple@nrisa.app',
                    keyboardType: TextInputType.emailAddress,
                    autocorrect: false,
                    padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 12),
                  ),
                  if (settings.profile.phone != null) ...[
                    const SizedBox(height: 12),
                    Row(
                      children: [
                        Expanded(
                          child: Column(
                            crossAxisAlignment: CrossAxisAlignment.start,
                            children: [
                              Text('Téléphone', style: TextStyle(fontSize: 13, color: secondaryText)),
                              const SizedBox(height: 2),
                              Text(
                                settings.profile.phone!,
                                style: const TextStyle(fontSize: 15, fontWeight: FontWeight.w500),
                              ),
                            ],
                          ),
                        ),
                        if (settings.profile.phoneVerified)
                          Text(
                            'Vérifié',
                            style: TextStyle(
                              fontSize: 13,
                              fontWeight: FontWeight.w600,
                              color: successColor,
                            ),
                          ),
                      ],
                    ),
                  ],
                  const SizedBox(height: 14),
                  NrisaButton(
                    key: const Key('settings_save_profile_button'),
                    label: 'Enregistrer le profil',
                    isLoading: _isSavingProfile,
                    onPressed: _saveProfile,
                  ),
                ],
              ),
            ),

            const SizedBox(height: 22),

            // 2. Langue
            _SectionHeader(title: 'LANGUE', color: secondaryText),
            Container(
              decoration: BoxDecoration(
                color: surface,
                borderRadius: BorderRadius.circular(NrisaTheme.radiusMd),
              ),
              child: Column(
                children: [
                  for (var i = 0; i < settings.supportedLocales.length; i++) ...[
                    if (i > 0)
                      Container(
                        height: 0.5,
                        margin: const EdgeInsets.only(left: 16),
                        color: separator,
                      ),
                    _SelectableLocaleRow(
                      localeCode: settings.supportedLocales[i],
                      selected: settings.profile.preferredLocale == settings.supportedLocales[i],
                      accentColor: accentColor,
                      onTap: _isSavingLocale
                          ? null
                          : () => _selectLocale(settings.supportedLocales[i]),
                    ),
                  ],
                ],
              ),
            ),

            const SizedBox(height: 22),

            // 3. Apparence
            _SectionHeader(title: 'APPARENCE', color: secondaryText),
            Container(
              padding: const EdgeInsets.all(14),
              decoration: BoxDecoration(
                color: surface,
                borderRadius: BorderRadius.circular(NrisaTheme.radiusMd),
              ),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.stretch,
                children: [
                  Semantics(
                    label: 'Thème de l’application',
                    child: CupertinoSlidingSegmentedControl<AppearanceMode>(
                      key: const Key('settings_appearance_segmented'),
                      groupValue: prefs.appearanceMode,
                      onValueChanged: (mode) {
                        if (mode != null && !_isSavingPreferences) {
                          _changeAppearance(mode);
                        }
                      },
                      children: {
                        for (final mode in AppearanceMode.values)
                          mode: Padding(
                            padding: const EdgeInsets.symmetric(vertical: 8),
                            child: Text(mode.label),
                          ),
                      },
                    ),
                  ),
                  const SizedBox(height: 8),
                  Text(
                    'Le mode Système suit automatiquement le réglage clair ou sombre de votre appareil.',
                    style: TextStyle(fontSize: 12, color: secondaryText),
                  ),
                ],
              ),
            ),

            const SizedBox(height: 22),

            // 4. Notifications
            _SectionHeader(title: 'NOTIFICATIONS', color: secondaryText),
            Container(
              decoration: BoxDecoration(
                color: surface,
                borderRadius: BorderRadius.circular(NrisaTheme.radiusMd),
              ),
              child: Column(
                children: [
                  _NotificationToggleRow(
                    switchKey: const Key('settings_notif_push_orders'),
                    title: 'Commandes et livraisons (Push)',
                    subtitle: 'Suivi en temps réel de vos achats et livraisons',
                    value: notifs.pushOrders,
                    secondaryText: secondaryText,
                    onChanged: (v) => _updateNotifications(notifs.copyWith(pushOrders: v)),
                  ),
                  _RowDivider(color: separator),
                  _NotificationToggleRow(
                    switchKey: const Key('settings_notif_push_subscriptions'),
                    title: 'Abonnements numériques (Push)',
                    subtitle: 'Renouvellements, rappels et fin de période de grâce',
                    value: notifs.pushSubscriptions,
                    secondaryText: secondaryText,
                    onChanged: (v) => _updateNotifications(notifs.copyWith(pushSubscriptions: v)),
                  ),
                  _RowDivider(color: separator),
                  _NotificationToggleRow(
                    switchKey: const Key('settings_notif_push_promotions'),
                    title: 'Nouveautés et annonces (Push)',
                    subtitle: 'Nouveaux ouvrages et informations de la plateforme',
                    value: notifs.pushPromotions,
                    secondaryText: secondaryText,
                    onChanged: (v) => _updateNotifications(notifs.copyWith(pushPromotions: v)),
                  ),
                  _RowDivider(color: separator),
                  _NotificationToggleRow(
                    switchKey: const Key('settings_notif_sms_security'),
                    title: 'Alertes de sécurité (SMS)',
                    subtitle: 'Nouvelles connexions et changements sensibles',
                    value: notifs.smsSecurity,
                    secondaryText: secondaryText,
                    onChanged: (v) => _updateNotifications(notifs.copyWith(smsSecurity: v)),
                  ),
                  _RowDivider(color: separator),
                  _NotificationToggleRow(
                    switchKey: const Key('settings_notif_sms_orders'),
                    title: 'Codes et suivi de livraison (SMS)',
                    subtitle: 'Codes de remise et arrivée du livreur',
                    value: notifs.smsOrders,
                    secondaryText: secondaryText,
                    onChanged: (v) => _updateNotifications(notifs.copyWith(smsOrders: v)),
                  ),
                ],
              ),
            ),

            const SizedBox(height: 22),

            // 5. Sécurité
            _SectionHeader(title: 'SÉCURITÉ', color: secondaryText),
            Container(
              decoration: BoxDecoration(
                color: surface,
                borderRadius: BorderRadius.circular(NrisaTheme.radiusMd),
              ),
              child: Column(
                children: [
                  Padding(
                    padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 10),
                    child: ConstrainedBox(
                      constraints: const BoxConstraints(minHeight: NrisaTheme.minTouchTarget),
                      child: Row(
                        children: [
                          Expanded(
                            child: Column(
                              crossAxisAlignment: CrossAxisAlignment.start,
                              mainAxisAlignment: MainAxisAlignment.center,
                              children: [
                                Text(
                                  _biometricLabel(widget.authController.biometricKind),
                                  style: const TextStyle(fontSize: 16, fontWeight: FontWeight.w500),
                                ),
                                const SizedBox(height: 2),
                                Text(
                                  widget.authController.biometricSupported
                                      ? "Protéger l'accès lors de la réouverture"
                                      : 'Biométrie indisponible sur cet appareil',
                                  style: TextStyle(fontSize: 13, color: secondaryText),
                                ),
                              ],
                            ),
                          ),
                          Semantics(
                            label: _biometricLabel(widget.authController.biometricKind),
                            toggled: widget.authController.biometricLockEnabled,
                            child: CupertinoSwitch(
                              key: const Key('settings_biometric_switch'),
                              value: widget.authController.biometricLockEnabled,
                              onChanged: (!widget.authController.biometricSupported ||
                                      widget.authController.isBiometricInProgress)
                                  ? null
                                  : (value) =>
                                      widget.authController.setBiometricLockEnabled(value),
                            ),
                          ),
                        ],
                      ),
                    ),
                  ),
                  _RowDivider(color: separator),
                  _SettingsNavRow(
                    rowKey: const Key('settings_change_password_row'),
                    label: 'Changer le mot de passe',
                    onTap: () {
                      Navigator.of(context).push(
                        CupertinoPageRoute<void>(
                          builder: (_) => ChangePasswordScreen(
                            controller: widget.authController,
                          ),
                        ),
                      );
                    },
                  ),
                  _RowDivider(color: separator),
                  _SettingsNavRow(
                    rowKey: const Key('settings_connected_devices_row'),
                    label: 'Appareils connectés et alertes',
                    onTap: () {
                      Navigator.of(context).push(
                        CupertinoPageRoute<void>(
                          builder: (_) => ConnectedDevicesScreen(
                            controller: widget.authController,
                          ),
                        ),
                      );
                    },
                  ),
                ],
              ),
            ),

            const SizedBox(height: 22),

            // 6. Suppression du compte
            _SectionHeader(title: 'SUPPRESSION DU COMPTE', color: dangerColor),
            Container(
              padding: const EdgeInsets.all(16),
              decoration: BoxDecoration(
                color: surface,
                borderRadius: BorderRadius.circular(NrisaTheme.radiusMd),
              ),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.stretch,
                children: [
                  if (!eligibility.canDelete) ...[
                    Text(
                      'La suppression du compte est temporairement bloquée pour les raisons suivantes :',
                      style: TextStyle(
                        fontSize: 14,
                        fontWeight: FontWeight.w500,
                        color: dangerColor,
                      ),
                    ),
                    const SizedBox(height: 8),
                    for (final blocker in eligibility.blockers) ...[
                      Padding(
                        padding: const EdgeInsets.only(bottom: 6),
                        child: Text(
                          '• ${blocker.message}',
                          style: TextStyle(fontSize: 13, color: secondaryText),
                        ),
                      ),
                    ],
                    const SizedBox(height: 10),
                  ] else ...[
                    Text(
                      'La suppression de votre compte anonymise définitivement votre profil, annule tout abonnement actif et révoque tous vos appareils connectés.',
                      style: TextStyle(fontSize: 13, color: secondaryText),
                    ),
                    const SizedBox(height: 14),
                  ],
                  NrisaButton(
                    key: const Key('settings_delete_account_button'),
                    label: 'Supprimer mon compte',
                    variant: NrisaButtonVariant.destructive,
                    onPressed: eligibility.canDelete ? _openDeleteAccountDialog : null,
                  ),
                ],
              ),
            ),
          ],
        );
      },
    );
  }
}

class _SectionHeader extends StatelessWidget {
  const _SectionHeader({required this.title, required this.color});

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

class _RowDivider extends StatelessWidget {
  const _RowDivider({required this.color});

  final Color color;

  @override
  Widget build(BuildContext context) {
    return Container(
      height: 0.5,
      margin: const EdgeInsets.only(left: 16),
      color: color,
    );
  }
}

class _SelectableLocaleRow extends StatelessWidget {
  const _SelectableLocaleRow({
    required this.localeCode,
    required this.selected,
    required this.accentColor,
    required this.onTap,
  });

  final String localeCode;
  final bool selected;
  final Color accentColor;
  final VoidCallback? onTap;

  @override
  Widget build(BuildContext context) {
    final textColor = CupertinoDynamicColor.resolve(NrisaTheme.textPrimary, context);
    return CupertinoButton(
      key: Key('settings_locale_$localeCode'),
      padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 12),
      minimumSize: const Size(NrisaTheme.minTouchTarget, NrisaTheme.minTouchTarget),
      onPressed: onTap,
      child: Row(
        children: [
          Expanded(
            child: Text(
              localeDisplayName(localeCode),
              style: TextStyle(
                fontSize: 16,
                fontWeight: selected ? FontWeight.w600 : FontWeight.w400,
                color: textColor,
              ),
            ),
          ),
          if (selected)
            Icon(
              CupertinoIcons.check_mark,
              size: 18,
              color: accentColor,
            ),
        ],
      ),
    );
  }
}

class _NotificationToggleRow extends StatelessWidget {
  const _NotificationToggleRow({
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
    return Padding(
      padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 10),
      child: ConstrainedBox(
        constraints: const BoxConstraints(minHeight: NrisaTheme.minTouchTarget),
        child: Row(
          children: [
            Expanded(
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                mainAxisAlignment: MainAxisAlignment.center,
                children: [
                  Text(
                    title,
                    style: const TextStyle(fontSize: 15, fontWeight: FontWeight.w500),
                  ),
                  const SizedBox(height: 2),
                  Text(
                    subtitle,
                    style: TextStyle(fontSize: 12, color: secondaryText),
                  ),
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
      ),
    );
  }
}

class _SettingsNavRow extends StatelessWidget {
  const _SettingsNavRow({
    required this.rowKey,
    required this.label,
    required this.onTap,
  });

  final Key rowKey;
  final String label;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    final textColor = CupertinoDynamicColor.resolve(NrisaTheme.textPrimary, context);
    final secondaryColor = CupertinoDynamicColor.resolve(NrisaTheme.textSecondary, context);
    return CupertinoButton(
      key: rowKey,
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
