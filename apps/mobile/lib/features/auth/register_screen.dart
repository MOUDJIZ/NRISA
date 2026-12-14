import 'package:flutter/cupertino.dart';
import 'package:flutter/services.dart';

import '../../components/nrisa_button.dart';
import '../../components/nrisa_state_view.dart';
import '../../components/nrisa_text_field.dart';
import '../../theme/nrisa_theme.dart';
import 'auth_controller.dart';
import 'auth_models.dart';
import 'verify_code_screen.dart';

class RegisterScreen extends StatefulWidget {
  const RegisterScreen({super.key, required this.controller});

  final AuthController controller;

  @override
  State<RegisterScreen> createState() => _RegisterScreenState();
}

class _RegisterScreenState extends State<RegisterScreen> {
  final _nameController = TextEditingController();
  final _phoneController = TextEditingController();
  final _emailController = TextEditingController();
  final _passwordController = TextEditingController();
  bool _obscurePassword = true;
  bool _acceptTerms = false;
  OtpChannelConfig _otpConfig = const OtpChannelConfig();
  String _selectedOtpChannel = 'sms';

  @override
  void initState() {
    super.initState();
    widget.controller.clearError();
    _loadOtpPolicy();
  }

  Future<void> _loadOtpPolicy() async {
    final loaded = await widget.controller.loadOtpChannelConfig();
    if (!mounted) return;
    setState(() {
      _otpConfig = loaded;
      _selectedOtpChannel = loaded.initialChannel;
    });
  }

  @override
  void dispose() {
    _nameController.dispose();
    _phoneController.dispose();
    _emailController.dispose();
    _passwordController.dispose();
    super.dispose();
  }

  Future<void> _submit() async {
    FocusScope.of(context).unfocus();
    final challenge = await widget.controller.register(
      fullName: _nameController.text,
      phone: _phoneController.text,
      email: _emailController.text,
      otpChannel: _selectedOtpChannel,
      password: _passwordController.text,
      acceptTerms: _acceptTerms,
    );

    if (challenge != null && mounted) {
      TextInput.finishAutofillContext();
      await Navigator.of(context).push(
        CupertinoPageRoute<void>(
          builder: (_) => VerifyCodeScreen(
            controller: widget.controller,
            challenge: challenge,
          ),
        ),
      );
    }
  }

  void _showTermsSheet() {
    showNrisaSheet<void>(
      context: context,
      title: "Conditions d'utilisation",
      child: Text(
        "En créant un compte NRISA, vous acceptez nos conditions d'utilisation et notre politique de confidentialité (version 2026.1). Votre numéro est vérifié par SMS et votre date d'acceptation est enregistrée.",
        style: TextStyle(
          fontSize: 15,
          color: CupertinoDynamicColor.resolve(NrisaTheme.textSecondary, context),
        ),
      ),
    );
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
        final accent = CupertinoDynamicColor.resolve(NrisaTheme.accent, context);

        return CupertinoPageScaffold(
          child: CustomScrollView(
            slivers: [
              const CupertinoSliverNavigationBar(
                largeTitle: Text('Inscription'),
              ),
              SliverSafeArea(
                top: false,
                sliver: SliverPadding(
                  padding: const EdgeInsets.fromLTRB(20, 8, 20, 24),
                  sliver: SliverToBoxAdapter(
                    child: Center(
                      child: ConstrainedBox(
                        constraints: const BoxConstraints(maxWidth: 460),
                        child: AutofillGroup(
                          child: Column(
                            crossAxisAlignment: CrossAxisAlignment.stretch,
                            children: [
                              Text(
                                _selectedOtpChannel == 'email'
                                    ? 'Créez votre compte NRISA. Votre adresse e-mail sera vérifiée par un code à 6 chiffres.'
                                    : 'Créez votre compte NRISA. Votre téléphone sera vérifié par un code SMS à 6 chiffres.',
                                style: TextStyle(fontSize: 14, color: secondaryText),
                              ),
                              if (_otpConfig.allowsChoice) ...[
                                const SizedBox(height: 10),
                                CupertinoSlidingSegmentedControl<String>(
                                  groupValue: _selectedOtpChannel,
                                  children: const {
                                    'email': Padding(
                                      padding: EdgeInsets.symmetric(horizontal: 10, vertical: 4),
                                      child: Text('Code par E-mail'),
                                    ),
                                    'sms': Padding(
                                      padding: EdgeInsets.symmetric(horizontal: 10, vertical: 4),
                                      child: Text('Code par SMS'),
                                    ),
                                  },
                                  onValueChanged: (value) {
                                    if (value != null && !isLoading) {
                                      setState(() => _selectedOtpChannel = value);
                                    }
                                  },
                                ),
                              ],
                              const SizedBox(height: 12),
                              if (errorMessage != null) ...[
                                Semantics(
                                  liveRegion: true,
                                  child: Container(
                                    padding: const EdgeInsets.all(12),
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
                                const SizedBox(height: 12),
                              ],
                              Container(
                                padding: const EdgeInsets.all(12),
                                decoration: BoxDecoration(
                                  color: surface,
                                  borderRadius: BorderRadius.circular(NrisaTheme.radiusMd),
                                ),
                                child: Column(
                                  crossAxisAlignment: CrossAxisAlignment.stretch,
                                  children: [
                                    NrisaTextField(
                                      label: 'Nom complet',
                                      controller: _nameController,
                                      placeholder: 'Ex. Aminata Ouédraogo',
                                      autofillHints: const [AutofillHints.name],
                                    ),
                                    const SizedBox(height: 10),
                                    NrisaTextField(
                                      label: _selectedOtpChannel == 'email'
                                          ? 'Numéro de téléphone (optionnel)'
                                          : 'Numéro de téléphone',
                                      controller: _phoneController,
                                      placeholder: '+226 70 00 00 00',
                                      keyboardType: TextInputType.phone,
                                      autofillHints: const [AutofillHints.telephoneNumber],
                                    ),
                                    const SizedBox(height: 10),
                                    NrisaTextField(
                                      label: _selectedOtpChannel == 'email'
                                          ? 'Adresse e-mail'
                                          : 'E-mail (optionnel)',
                                      controller: _emailController,
                                      placeholder: 'nom@exemple.bf',
                                      keyboardType: TextInputType.emailAddress,
                                      autofillHints: const [AutofillHints.email],
                                    ),
                                    const SizedBox(height: 10),
                                    NrisaTextField(
                                      label: 'Mot de passe (12 caractères min.)',
                                      controller: _passwordController,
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
                                ),
                              ),
                              const SizedBox(height: 12),
                              Container(
                                padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 6),
                                decoration: BoxDecoration(
                                  color: surface,
                                  borderRadius: BorderRadius.circular(NrisaTheme.radiusMd),
                                ),
                                child: Row(
                                  children: [
                                    Expanded(
                                      child: GestureDetector(
                                        onTap: _showTermsSheet,
                                        child: Padding(
                                          padding: const EdgeInsets.symmetric(vertical: 6),
                                          child: Text(
                                            "J'accepte les conditions d'utilisation",
                                            style: TextStyle(fontSize: 14, color: accent),
                                          ),
                                        ),
                                      ),
                                    ),
                                    Semantics(
                                      label: "Accepter les conditions d'utilisation",
                                      toggled: _acceptTerms,
                                      child: CupertinoSwitch(
                                        value: _acceptTerms,
                                        onChanged: isLoading
                                            ? null
                                            : (value) => setState(() => _acceptTerms = value),
                                      ),
                                    ),
                                  ],
                                ),
                              ),
                              const SizedBox(height: 14),
                              NrisaButton(
                                label: 'Créer mon compte',
                                isLoading: isLoading,
                                onPressed: isLoading ? null : _submit,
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
