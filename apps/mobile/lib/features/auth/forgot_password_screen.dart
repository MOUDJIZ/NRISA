import 'dart:async';

import 'package:flutter/cupertino.dart';
import 'package:flutter/services.dart';

import '../../components/nrisa_button.dart';
import '../../components/nrisa_text_field.dart';
import '../../theme/nrisa_theme.dart';
import 'auth_controller.dart';
import 'auth_models.dart';

class ForgotPasswordScreen extends StatefulWidget {
  const ForgotPasswordScreen({
    super.key,
    required this.controller,
    this.initialIdentifier = '',
  });

  final AuthController controller;
  final String initialIdentifier;

  @override
  State<ForgotPasswordScreen> createState() => _ForgotPasswordScreenState();
}

class _ForgotPasswordScreenState extends State<ForgotPasswordScreen> {
  late final TextEditingController _identifierController;
  final _codeController = TextEditingController();
  final _newPasswordController = TextEditingController();

  ForgotPasswordChallenge? _challenge;
  bool _obscurePassword = true;
  bool _resetCompleted = false;
  int _cooldownRemaining = 0;
  Timer? _timer;

  @override
  void initState() {
    super.initState();
    _identifierController = TextEditingController(text: widget.initialIdentifier);
    widget.controller.clearError();
  }

  @override
  void dispose() {
    _timer?.cancel();
    _identifierController.dispose();
    _codeController.dispose();
    _newPasswordController.dispose();
    super.dispose();
  }

  void _startCooldown(int seconds) {
    _timer?.cancel();
    _cooldownRemaining = seconds;
    if (seconds <= 0) return;

    _timer = Timer.periodic(const Duration(seconds: 1), (timer) {
      if (!mounted) {
        timer.cancel();
        return;
      }
      if (_cooldownRemaining <= 1) {
        timer.cancel();
        setState(() => _cooldownRemaining = 0);
      } else {
        setState(() => _cooldownRemaining -= 1);
      }
    });
  }

  Future<void> _requestCode() async {
    FocusScope.of(context).unfocus();
    final challenge = await widget.controller.requestPasswordReset(
      identifier: _identifierController.text,
    );
    if (challenge != null && mounted) {
      setState(() {
        _challenge = challenge;
        _startCooldown(challenge.resendCooldownSeconds);
      });
    }
  }

  Future<void> _confirmReset() async {
    FocusScope.of(context).unfocus();
    final ok = await widget.controller.confirmPasswordReset(
      identifier: _identifierController.text,
      code: _codeController.text,
      newPassword: _newPasswordController.text,
    );
    if (ok && mounted) {
      TextInput.finishAutofillContext();
      setState(() {
        _resetCompleted = true;
      });
    }
  }

  @override
  Widget build(BuildContext context) {
    return ListenableBuilder(
      listenable: widget.controller,
      builder: (context, _) {
        final isLoading = widget.controller.isLoading;
        final errorMessage = widget.controller.errorMessage;
        final dangerColor = CupertinoDynamicColor.resolve(NrisaTheme.danger, context);
        final successColor = CupertinoDynamicColor.resolve(NrisaTheme.success, context);
        final secondaryText = CupertinoDynamicColor.resolve(NrisaTheme.textSecondary, context);
        final surface = CupertinoDynamicColor.resolve(NrisaTheme.surfaceElevated, context);
        final accent = CupertinoDynamicColor.resolve(NrisaTheme.accent, context);

        return CupertinoPageScaffold(
          child: CustomScrollView(
            slivers: [
              const CupertinoSliverNavigationBar(
                largeTitle: Text('Mot de passe oublié'),
              ),
              SliverSafeArea(
                top: false,
                sliver: SliverPadding(
                  padding: const EdgeInsets.fromLTRB(20, 12, 20, 28),
                  sliver: SliverToBoxAdapter(
                    child: Center(
                      child: ConstrainedBox(
                        constraints: const BoxConstraints(maxWidth: 460),
                        child: Column(
                          crossAxisAlignment: CrossAxisAlignment.stretch,
                          children: [
                            if (_resetCompleted) ...[
                              Container(
                                padding: const EdgeInsets.all(16),
                                decoration: BoxDecoration(
                                  color: successColor.withValues(alpha: 0.12),
                                  borderRadius: BorderRadius.circular(NrisaTheme.radiusMd),
                                  border: Border.all(color: successColor.withValues(alpha: 0.4)),
                                ),
                                child: Text(
                                  'Votre mot de passe a été réinitialisé et toutes vos sessions précédentes ont été déconnectées.',
                                  style: TextStyle(
                                    fontSize: 15,
                                    fontWeight: FontWeight.w500,
                                    color: CupertinoDynamicColor.resolve(
                                      NrisaTheme.textPrimary,
                                      context,
                                    ),
                                  ),
                                ),
                              ),
                              const SizedBox(height: 20),
                              NrisaButton(
                                label: 'Retour à la connexion',
                                onPressed: () => Navigator.of(context).pop(),
                              ),
                            ] else ...[
                              Text(
                                _challenge == null
                                    ? 'Saisissez votre numéro de téléphone ou e-mail pour recevoir un code de réinitialisation par SMS.'
                                    : _challenge!.message,
                                style: TextStyle(fontSize: 15, color: secondaryText),
                              ),
                              const SizedBox(height: 16),
                              if (errorMessage != null) ...[
                                Semantics(
                                  liveRegion: true,
                                  child: Container(
                                    padding: const EdgeInsets.all(14),
                                    decoration: BoxDecoration(
                                      color: dangerColor.withValues(alpha: 0.12),
                                      borderRadius: BorderRadius.circular(NrisaTheme.radiusSm),
                                      border: Border.all(color: dangerColor.withValues(alpha: 0.4)),
                                    ),
                                    child: Text(
                                      errorMessage,
                                      style: TextStyle(
                                        fontSize: 14,
                                        fontWeight: FontWeight.w500,
                                        color: dangerColor,
                                      ),
                                    ),
                                  ),
                                ),
                                const SizedBox(height: 16),
                              ],
                              Container(
                                padding: const EdgeInsets.all(16),
                                decoration: BoxDecoration(
                                  color: surface,
                                  borderRadius: BorderRadius.circular(NrisaTheme.radiusMd),
                                ),
                                child: Column(
                                  crossAxisAlignment: CrossAxisAlignment.stretch,
                                  children: [
                                    NrisaTextField(
                                      label: 'Téléphone ou e-mail',
                                      controller: _identifierController,
                                      placeholder: '+226 70 00 00 00 ou nom@exemple.bf',
                                      keyboardType: TextInputType.emailAddress,
                                      enabled: _challenge == null && !isLoading,
                                      autofillHints: const [
                                        AutofillHints.username,
                                        AutofillHints.telephoneNumber,
                                        AutofillHints.email,
                                      ],
                                    ),
                                    if (_challenge != null) ...[
                                      const SizedBox(height: 14),
                                      NrisaTextField(
                                        label: 'Code SMS (6 chiffres)',
                                        controller: _codeController,
                                        placeholder: '000000',
                                        keyboardType: TextInputType.number,
                                        autofillHints: const [AutofillHints.oneTimeCode],
                                      ),
                                      const SizedBox(height: 14),
                                      NrisaTextField(
                                        label: 'Nouveau mot de passe (12 caractères min.)',
                                        controller: _newPasswordController,
                                        placeholder: 'Au moins 12 caractères',
                                        obscureText: _obscurePassword,
                                        autofillHints: const [AutofillHints.newPassword],
                                        suffix: CupertinoButton(
                                          padding: const EdgeInsets.symmetric(horizontal: 12),
                                          minimumSize: const Size(
                                            NrisaTheme.minTouchTarget,
                                            NrisaTheme.minTouchTarget,
                                          ),
                                          onPressed: isLoading
                                              ? null
                                              : () => setState(() {
                                                    _obscurePassword = !_obscurePassword;
                                                  }),
                                          child: Text(
                                            _obscurePassword ? 'Afficher' : 'Masquer',
                                            style: TextStyle(
                                              fontSize: 14,
                                              fontWeight: FontWeight.w600,
                                              color: accent,
                                            ),
                                          ),
                                        ),
                                      ),
                                    ],
                                  ],
                                ),
                              ),
                              const SizedBox(height: 20),
                              if (_challenge == null)
                                NrisaButton(
                                  label: 'Envoyer le code SMS',
                                  isLoading: isLoading,
                                  onPressed: isLoading ? null : _requestCode,
                                )
                              else ...[
                                NrisaButton(
                                  label: 'Réinitialiser le mot de passe',
                                  isLoading: isLoading,
                                  onPressed: isLoading ? null : _confirmReset,
                                ),
                                const SizedBox(height: 12),
                                NrisaButton(
                                  label: _cooldownRemaining > 0
                                      ? 'Renvoyer le code (${_cooldownRemaining}s)'
                                      : 'Renvoyer le code',
                                  variant: NrisaButtonVariant.secondary,
                                  onPressed:
                                      (isLoading || _cooldownRemaining > 0) ? null : _requestCode,
                                ),
                              ],
                            ],
                          ],
                        ),
                      ),
                    ),
                  ),
                ),
              ),
            ],
          ),
        );
      },
    );
  }
}
