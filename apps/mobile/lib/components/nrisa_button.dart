import 'package:flutter/cupertino.dart';
import '../theme/nrisa_theme.dart';

enum NrisaButtonVariant { primary, secondary, destructive }

class NrisaButton extends StatelessWidget {
  const NrisaButton({
    super.key,
    required this.label,
    required this.onPressed,
    this.variant = NrisaButtonVariant.primary,
    this.isLoading = false,
  });

  final String label;
  final VoidCallback? onPressed;
  final NrisaButtonVariant variant;
  final bool isLoading;

  @override
  Widget build(BuildContext context) {
    final accentBg = CupertinoDynamicColor.resolve(NrisaTheme.accentButtonBg, context);
    final dangerBg = CupertinoDynamicColor.resolve(NrisaTheme.dangerButtonBg, context);
    final secondaryBg = CupertinoDynamicColor.resolve(
      CupertinoColors.tertiarySystemFill,
      context,
    );
    final secondaryFg = CupertinoDynamicColor.resolve(NrisaTheme.textPrimary, context);

    final bgColor = switch (variant) {
      NrisaButtonVariant.primary => accentBg,
      NrisaButtonVariant.destructive => dangerBg,
      NrisaButtonVariant.secondary => secondaryBg,
    };
    final fgColor = variant == NrisaButtonVariant.secondary ? secondaryFg : CupertinoColors.white;

    return Semantics(
      button: true,
      enabled: !isLoading && onPressed != null,
      label: isLoading ? '$label, chargement en cours' : label,
      child: ConstrainedBox(
        constraints: const BoxConstraints(minHeight: NrisaTheme.minTouchTarget),
        child: SizedBox(
          width: double.infinity,
          child: CupertinoButton(
            padding: const EdgeInsets.symmetric(horizontal: 18, vertical: 12),
            minimumSize: const Size(NrisaTheme.minTouchTarget, NrisaTheme.minTouchTarget),
            borderRadius: BorderRadius.circular(NrisaTheme.radiusSm),
            color: bgColor,
            onPressed: isLoading ? null : onPressed,
            child: isLoading
                ? CupertinoActivityIndicator(color: fgColor)
                : Text(
                    label,
                    style: TextStyle(
                      fontWeight: FontWeight.w600,
                      color: fgColor,
                    ),
                  ),
          ),
        ),
      ),
    );
  }
}
