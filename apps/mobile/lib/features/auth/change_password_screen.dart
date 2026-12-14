import 'package:flutter/cupertino.dart';
import 'package:flutter/services.dart';

import '../../components/nrisa_button.dart';
import '../../components/nrisa_text_field.dart';
import '../../theme/nrisa_theme.dart';
import 'auth_controller.dart';

class ChangePasswordScreen extends StatefulWidget {
  const ChangePasswordScreen({super.key, required this.controller});

  final AuthController controller;

  @override
  State<ChangePasswordScreen> createState() => _ChangePasswordScreenState();
}

class _ChangePasswordScreenState extends State<ChangePasswordScreen> {
  final _currentController = TextEditingController();
  final _newController = TextEditingController();
  final _confirmController = TextEditingController();
  bool _obscureCurrent = true;
  bool _obscureNew = true;
  String? _localValidationError;
  bool _changed = false;

  @override
  void initState() {
    super.initState();
    widget.controller.clearError();
  }

  @override
  void dispose() {
    _currentController.dispose();
    _newController.dispose();
    _confirmController.dispose();
    super.dispose();
  }

  Future<void> _submit() async {
    FocusScope.of(context).unfocus();
    setState(() => _localValidationError = null);

    if (_newController.text != _confirmController.text) {
      setState(() {
        _localValidationError = 'La confirmation ne correspond pas au nouveau mot de passe.';
      });
      return;
    }

    final ok = await widget.controller.changePassword(
      currentPassword: _currentController.text,
      newPassword: _newController.text,
    );
    if (ok && mounted) {
      TextInput.finishAutofillContext();
      setState(() => _changed = true);
    }
  }

  @override
  Widget build(BuildContext context) {
    return ListenableBuilder(
      listenable: widget.controller,
      builder: (context, _) {
        final isLoading = widget.controller.isLoading;
        final errorMessage = _localValidationError ?? widget.controller.errorMessage;
        final dangerColor = CupertinoDynamicColor.resolve(NrisaTheme.danger, context);
        final successColor = CupertinoDynamicColor.resolve(NrisaTheme.success, context);
        final secondaryText = CupertinoDynamicColor.resolve(NrisaTheme.textSecondary, context);
        final surface = CupertinoDynamicColor.resolve(NrisaTheme.surfaceElevated, context);
        final accent = CupertinoDynamicColor.resolve(NrisaTheme.accent, context);

        return CupertinoPageScaffold(
          child: CustomScrollView(
            slivers: [
              const CupertinoSliverNavigationBar(
                largeTitle: Text('Mot de passe'),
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
                            if (_changed) ...[
                              Container(
                                padding: const EdgeInsets.all(16),
                                decoration: BoxDecoration(
                                  color: successColor.withValues(alpha: 0.12),
                                  borderRadius: BorderRadius.circular(NrisaTheme.radiusMd),
                                  border: Border.all(color: successColor.withValues(alpha: 0.4)),
                                ),
                                child: Text(
                                  'Mot de passe modifié avec succès. Vos autres appareils connectés ont été déconnectés et une alerte de sécurité vous a été envoyée.',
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
                                label: 'Terminer',
                                onPressed: () => Navigator.of(context).pop(),
                              ),
                            ] else ...[
                              Text(
                                'Choisissez un mot de passe d’au moins 12 caractères. Vos autres appareils seront déconnectés par sécurité.',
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
                                      label: 'Mot de passe actuel',
                                      controller: _currentController,
                                      placeholder: 'Votre mot de passe actuel',
                                      obscureText: _obscureCurrent,
                                      autofillHints: const [AutofillHints.password],
                                      suffix: CupertinoButton(
                                        padding: const EdgeInsets.symmetric(horizontal: 12),
                                        minimumSize: const Size(
                                          NrisaTheme.minTouchTarget,
                                          NrisaTheme.minTouchTarget,
                                        ),
                                        onPressed: isLoading
                                            ? null
                                            : () => setState(() {
                                                  _obscureCurrent = !_obscureCurrent;
                                                }),
                                        child: Text(
                                          _obscureCurrent ? 'Afficher' : 'Masquer',
                                          style: TextStyle(
                                            fontSize: 14,
                                            fontWeight: FontWeight.w600,
                                            color: accent,
                                          ),
                                        ),
                                      ),
                                    ),
                                    const SizedBox(height: 14),
                                    NrisaTextField(
                                      label: 'Nouveau mot de passe (12 caractères min.)',
                                      controller: _newController,
                                      placeholder: 'Au moins 12 caractères',
                                      obscureText: _obscureNew,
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
                                                  _obscureNew = !_obscureNew;
                                                }),
                                        child: Text(
                                          _obscureNew ? 'Afficher' : 'Masquer',
                                          style: TextStyle(
                                            fontSize: 14,
                                            fontWeight: FontWeight.w600,
                                            color: accent,
                                          ),
                                        ),
                                      ),
                                    ),
                                    const SizedBox(height: 14),
                                    NrisaTextField(
                                      label: 'Confirmer le nouveau mot de passe',
                                      controller: _confirmController,
                                      placeholder: 'Ressaisissez le nouveau mot de passe',
                                      obscureText: _obscureNew,
                                      autofillHints: const [AutofillHints.newPassword],
                                    ),
                                  ],
                                ),
                              ),
                              const SizedBox(height: 20),
                              NrisaButton(
                                label: 'Mettre à jour le mot de passe',
                                isLoading: isLoading,
                                onPressed: isLoading ? null : _submit,
                              ),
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
