import 'package:flutter/cupertino.dart';

import '../../components/nrisa_button.dart';
import '../../core/config/app_config.dart';
import '../../theme/nrisa_theme.dart';
import 'auth_controller.dart';
import 'biometric_auth_service.dart';

class AppLockScreen extends StatefulWidget {
  const AppLockScreen({
    super.key,
    required this.controller,
    this.autoPromptOnMount = true,
  });

  final AuthController controller;
  final bool autoPromptOnMount;

  @override
  State<AppLockScreen> createState() => _AppLockScreenState();
}

class _AppLockScreenState extends State<AppLockScreen> {
  bool _hasAutoPrompted = false;

  @override
  void initState() {
    super.initState();
    if (widget.autoPromptOnMount) {
      WidgetsBinding.instance.addPostFrameCallback((_) {
        if (!mounted || _hasAutoPrompted) return;
        _hasAutoPrompted = true;
        if (!widget.controller.biometricLockout) {
          widget.controller.unlockWithBiometrics();
        }
      });
    }
  }

  String _unlockButtonLabel(BiometricKind kind) {
    return switch (kind) {
      BiometricKind.face => 'Déverrouiller avec Face ID',
      BiometricKind.fingerprint => 'Déverrouiller avec Touch ID',
      BiometricKind.deviceCredential || BiometricKind.none => "Déverrouiller l'application",
    };
  }

  @override
  Widget build(BuildContext context) {
    return ListenableBuilder(
      listenable: widget.controller,
      builder: (context, _) {
        final user = widget.controller.currentUser;
        final isBusy = widget.controller.isBiometricInProgress;
        final isLockout = widget.controller.biometricLockout;
        final errorMessage = widget.controller.lockErrorMessage;

        final accent = CupertinoDynamicColor.resolve(NrisaTheme.accent, context);
        final surface = CupertinoDynamicColor.resolve(NrisaTheme.surfaceElevated, context);
        final secondaryText = CupertinoDynamicColor.resolve(NrisaTheme.textSecondary, context);
        final dangerColor = CupertinoDynamicColor.resolve(NrisaTheme.danger, context);

        return CupertinoPageScaffold(
          child: SafeArea(
            child: Center(
              child: SingleChildScrollView(
                padding: const EdgeInsets.all(24),
                child: ConstrainedBox(
                  constraints: const BoxConstraints(maxWidth: 420),
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.stretch,
                    children: [
                      Semantics(
                        label: 'Application ${AppConfig.appName} verrouillée',
                        child: Icon(
                          CupertinoIcons.lock_shield,
                          size: 52,
                          color: accent,
                        ),
                      ),
                      const SizedBox(height: 20),
                      const Text(
                        'Session verrouillée',
                        textAlign: TextAlign.center,
                        style: TextStyle(fontSize: 24, fontWeight: FontWeight.w700),
                      ),
                      const SizedBox(height: 8),
                      Text(
                        user != null
                            ? 'Bonjour ${user.fullName}, confirmez votre identité pour rouvrir ${AppConfig.appName}.'
                            : 'Confirmez votre identité pour rouvrir ${AppConfig.appName}.',
                        textAlign: TextAlign.center,
                        style: TextStyle(fontSize: 15, color: secondaryText),
                      ),
                      const SizedBox(height: 24),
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
                              textAlign: TextAlign.center,
                              style: TextStyle(
                                fontSize: 14,
                                fontWeight: FontWeight.w500,
                                color: dangerColor,
                              ),
                            ),
                          ),
                        ),
                        const SizedBox(height: 20),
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
                            NrisaButton(
                              label: _unlockButtonLabel(widget.controller.biometricKind),
                              isLoading: isBusy,
                              onPressed: (isBusy || isLockout)
                                  ? null
                                  : widget.controller.unlockWithBiometrics,
                            ),
                            const SizedBox(height: 12),
                            NrisaButton(
                              label: 'Se connecter avec le mot de passe',
                              variant: NrisaButtonVariant.secondary,
                              onPressed: isBusy ? null : widget.controller.logout,
                            ),
                          ],
                        ),
                      ),
                    ],
                  ),
                ),
              ),
            ),
          ),
        );
      },
    );
  }
}
