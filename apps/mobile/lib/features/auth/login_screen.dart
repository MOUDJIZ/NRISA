import 'package:flutter/cupertino.dart';
import 'package:flutter/services.dart';

import '../../components/nrisa_button.dart';
import '../../components/nrisa_text_field.dart';
import '../../core/config/app_config.dart';
import '../../theme/branding_controller.dart';
import '../../theme/nrisa_theme.dart';
import 'auth_controller.dart';
import 'forgot_password_screen.dart';
import 'register_screen.dart';

class LoginScreen extends StatefulWidget {
  const LoginScreen({
    super.key,
    required this.controller,
    this.onForgotPassword,
    this.onCreateAccount,
  });

  final AuthController controller;
  final VoidCallback? onForgotPassword;
  final VoidCallback? onCreateAccount;

  @override
  State<LoginScreen> createState() => _LoginScreenState();
}

class _LoginScreenState extends State<LoginScreen> {
  final _identifierController = TextEditingController();
  final _passwordController = TextEditingController();
  bool _obscurePassword = true;

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (!mounted) return;
      final pending = widget.controller.pendingAuthAction;
      if (pending != null && pending.preferRegister) {
        widget.controller.markPendingRegisterHandled();
        Navigator.of(context).push(
          CupertinoPageRoute<void>(
            builder: (_) => RegisterScreen(controller: widget.controller),
          ),
        );
      }
    });
  }

  @override
  void dispose() {
    _identifierController.dispose();
    _passwordController.dispose();
    super.dispose();
  }

  Future<void> _submit() async {
    FocusScope.of(context).unfocus();
    final success = await widget.controller.login(
      identifier: _identifierController.text,
      password: _passwordController.text,
    );
    if (success) {
      TextInput.finishAutofillContext();
    }
  }

  @override
  Widget build(BuildContext context) {
    return ListenableBuilder(
      listenable: widget.controller,
      builder: (context, _) {
        final isLoading = widget.controller.isLoading;
        final errorMessage = widget.controller.errorMessage;
        final pendingAction = widget.controller.pendingAuthAction;
        final showCompromiseWarning =
            widget.controller.hasCompromiseWarning && !widget.controller.compromiseWarningDismissed;
        final dangerColor = CupertinoDynamicColor.resolve(NrisaTheme.danger, context);
        final warningColor = CupertinoDynamicColor.resolve(CupertinoColors.systemOrange, context);
        final secondaryText = CupertinoDynamicColor.resolve(NrisaTheme.textSecondary, context);
        final surface = CupertinoDynamicColor.resolve(NrisaTheme.surfaceElevated, context);
        final accent = CupertinoDynamicColor.resolve(NrisaTheme.accent, context);

        return CupertinoPageScaffold(
          child: CustomScrollView(
            slivers: [
              buildBrandedSliverHeader(
                context: context,
                title: 'Connexion',
              ),
              SliverSafeArea(
                top: false,
                sliver: SliverPadding(
                  padding: const EdgeInsets.fromLTRB(20, 12, 20, 28),
                  sliver: SliverToBoxAdapter(
                    child: Center(
                      child: ConstrainedBox(
                        constraints: const BoxConstraints(maxWidth: 460),
                        child: AutofillGroup(
                          child: Column(
                            crossAxisAlignment: CrossAxisAlignment.stretch,
                            children: [
                              Text(
                                'Accédez à vos documents ${AppConfig.appName}, vos commandes et votre portefeuille.',
                                style: TextStyle(fontSize: 15, color: secondaryText),
                              ),
                              const SizedBox(height: 16),
                              if (pendingAction != null) ...[
                                Semantics(
                                  liveRegion: true,
                                  child: Container(
                                    padding: const EdgeInsets.all(14),
                                    decoration: BoxDecoration(
                                      color: accent.withValues(alpha: 0.1),
                                      borderRadius: BorderRadius.circular(NrisaTheme.radiusSm),
                                      border: Border.all(color: accent.withValues(alpha: 0.35)),
                                    ),
                                    child: Text(
                                      pendingAction.loginBannerMessage,
                                      style: TextStyle(
                                        fontSize: 14,
                                        fontWeight: FontWeight.w500,
                                        color: CupertinoDynamicColor.resolve(
                                          NrisaTheme.textPrimary,
                                          context,
                                        ),
                                      ),
                                    ),
                                  ),
                                ),
                                const SizedBox(height: 16),
                              ],
                              if (showCompromiseWarning) ...[
                                Semantics(
                                  liveRegion: true,
                                  child: Container(
                                    padding: const EdgeInsets.all(14),
                                    decoration: BoxDecoration(
                                      color: warningColor.withValues(alpha: 0.14),
                                      borderRadius: BorderRadius.circular(NrisaTheme.radiusSm),
                                      border: Border.all(
                                        color: warningColor.withValues(alpha: 0.45),
                                      ),
                                    ),
                                    child: Row(
                                      crossAxisAlignment: CrossAxisAlignment.start,
                                      children: [
                                        Icon(
                                          CupertinoIcons.exclamationmark_triangle,
                                          size: 20,
                                          color: warningColor,
                                        ),
                                        const SizedBox(width: 10),
                                        Expanded(
                                          child: Text(
                                            'Appareil potentiellement modifié détecté. La sécurité de vos jetons et paiements peut être réduite.',
                                            style: TextStyle(
                                              fontSize: 13,
                                              fontWeight: FontWeight.w500,
                                              color: CupertinoDynamicColor.resolve(
                                                NrisaTheme.textPrimary,
                                                context,
                                              ),
                                            ),
                                          ),
                                        ),
                                        CupertinoButton(
                                          padding: const EdgeInsets.symmetric(horizontal: 8),
                                          minimumSize: const Size(
                                            NrisaTheme.minTouchTarget,
                                            NrisaTheme.minTouchTarget,
                                          ),
                                          onPressed: widget.controller.dismissCompromiseWarning,
                                          child: Text(
                                            'Compris',
                                            style: TextStyle(
                                              fontSize: 13,
                                              fontWeight: FontWeight.w600,
                                              color: accent,
                                            ),
                                          ),
                                        ),
                                      ],
                                    ),
                                  ),
                                ),
                                const SizedBox(height: 16),
                              ],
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
                                      autofillHints: const [
                                        AutofillHints.username,
                                        AutofillHints.email,
                                        AutofillHints.telephoneNumber,
                                      ],
                                    ),
                                    const SizedBox(height: 16),
                                    NrisaTextField(
                                      label: 'Mot de passe',
                                      controller: _passwordController,
                                      placeholder: 'Votre mot de passe',
                                      obscureText: _obscurePassword,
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
                                ),
                              ),
                              const SizedBox(height: 12),
                              Align(
                                alignment: Alignment.centerRight,
                                child: CupertinoButton(
                                  padding: const EdgeInsets.symmetric(horizontal: 4),
                                  minimumSize: const Size(
                                    NrisaTheme.minTouchTarget,
                                    NrisaTheme.minTouchTarget,
                                  ),
                                  onPressed: isLoading
                                      ? null
                                      : (widget.onForgotPassword ??
                                          () {
                                            Navigator.of(context).push(
                                              CupertinoPageRoute<void>(
                                                builder: (_) => ForgotPasswordScreen(
                                                  controller: widget.controller,
                                                  initialIdentifier: _identifierController.text,
                                                ),
                                              ),
                                            );
                                          }),
                                  child: const Text('Mot de passe oublié ?'),
                                ),
                              ),
                              const SizedBox(height: 8),
                              NrisaButton(
                                label: 'Se connecter',
                                isLoading: isLoading,
                                onPressed: isLoading ? null : _submit,
                              ),
                              const SizedBox(height: 12),
                              NrisaButton(
                                label: 'Créer un compte',
                                variant: NrisaButtonVariant.secondary,
                                onPressed: isLoading
                                    ? null
                                    : (widget.onCreateAccount ??
                                        () {
                                          Navigator.of(context).push(
                                            CupertinoPageRoute<void>(
                                              builder: (_) =>
                                                  RegisterScreen(controller: widget.controller),
                                            ),
                                          );
                                        }),
                              ),
                              const SizedBox(height: 16),
                              CupertinoButton(
                                minimumSize: const Size(
                                  NrisaTheme.minTouchTarget,
                                  NrisaTheme.minTouchTarget,
                                ),
                                onPressed: isLoading ? null : widget.controller.continueAsGuest,
                                child: const Text('Continuer en visiteur'),
                              ),
                            ],
                          ),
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
