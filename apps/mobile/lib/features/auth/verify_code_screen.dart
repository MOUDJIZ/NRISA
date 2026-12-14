import 'dart:async';

import 'package:flutter/cupertino.dart';
import 'package:flutter/services.dart';

import '../../components/nrisa_button.dart';
import '../../components/nrisa_text_field.dart';
import '../../theme/nrisa_theme.dart';
import 'auth_controller.dart';
import 'auth_models.dart';

class VerifyCodeScreen extends StatefulWidget {
  const VerifyCodeScreen({
    super.key,
    required this.controller,
    required this.challenge,
  });

  final AuthController controller;
  final RegisterChallenge challenge;

  @override
  State<VerifyCodeScreen> createState() => _VerifyCodeScreenState();
}

class _VerifyCodeScreenState extends State<VerifyCodeScreen> {
  final _codeController = TextEditingController();
  late int _cooldownRemaining;
  Timer? _timer;

  @override
  void initState() {
    super.initState();
    widget.controller.clearError();
    _startCooldown(widget.challenge.resendCooldownSeconds);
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

  @override
  void dispose() {
    _timer?.cancel();
    _codeController.dispose();
    super.dispose();
  }

  Future<void> _verify() async {
    FocusScope.of(context).unfocus();
    final ok = await widget.controller.verifyPhone(
      phone: widget.challenge.effectiveTarget,
      code: _codeController.text,
      otpChannel: widget.challenge.otpChannel,
    );
    if (ok && mounted) {
      TextInput.finishAutofillContext();
      Navigator.of(context).popUntil((route) => route.isFirst);
    }
  }

  Future<void> _resend() async {
    final updated = await widget.controller.resendOtp(
      phone: widget.challenge.effectiveTarget,
      otpChannel: widget.challenge.otpChannel,
    );
    if (updated != null && mounted) {
      setState(() {
        _startCooldown(updated.resendCooldownSeconds);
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
        final secondaryText = CupertinoDynamicColor.resolve(NrisaTheme.textSecondary, context);
        final surface = CupertinoDynamicColor.resolve(NrisaTheme.surfaceElevated, context);

        return CupertinoPageScaffold(
          child: CustomScrollView(
            slivers: [
              const CupertinoSliverNavigationBar(
                largeTitle: Text('Vérification'),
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
                            Text(
                              widget.challenge.isEmailChannel
                                  ? 'Saisissez le code à 6 chiffres envoyé par e-mail à ${widget.challenge.effectiveTarget}. Il est valable 5 minutes.'
                                  : 'Saisissez le code à 6 chiffres envoyé par SMS au ${widget.challenge.effectiveTarget}. Il est valable 5 minutes.',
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
                                    border: Border.all(
                                      color: dangerColor.withValues(alpha: 0.4),
                                    ),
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
                              child: NrisaTextField(
                                label: widget.challenge.isEmailChannel
                                    ? 'Code reçu par e-mail (6 chiffres)'
                                    : 'Code SMS (6 chiffres)',
                                controller: _codeController,
                                placeholder: '000000',
                                keyboardType: TextInputType.number,
                                autofillHints: const [AutofillHints.oneTimeCode],
                              ),
                            ),
                            const SizedBox(height: 20),
                            NrisaButton(
                              label: 'Vérifier le code',
                              isLoading: isLoading,
                              onPressed: isLoading ? null : _verify,
                            ),
                            const SizedBox(height: 12),
                            NrisaButton(
                              label: _cooldownRemaining > 0
                                  ? 'Renvoyer le code (${_cooldownRemaining}s)'
                                  : 'Renvoyer le code',
                              variant: NrisaButtonVariant.secondary,
                              onPressed: (isLoading || _cooldownRemaining > 0) ? null : _resend,
                            ),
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
