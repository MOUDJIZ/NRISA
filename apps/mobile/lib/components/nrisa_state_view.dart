import 'package:flutter/cupertino.dart';
import '../theme/nrisa_theme.dart';

class NrisaStateView extends StatelessWidget {
  const NrisaStateView({
    super.key,
    required this.title,
    required this.message,
    this.isLoading = false,
    this.actionLabel,
    this.onAction,
  });

  final String title;
  final String message;
  final bool isLoading;
  final String? actionLabel;
  final VoidCallback? onAction;

  @override
  Widget build(BuildContext context) {
    final secondaryText = CupertinoDynamicColor.resolve(NrisaTheme.textSecondary, context);

    return Semantics(
      liveRegion: isLoading,
      child: Center(
        child: Padding(
          padding: const EdgeInsets.all(24),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            children: [
              if (isLoading) ...[
                const CupertinoActivityIndicator(radius: 14),
                const SizedBox(height: 16),
              ],
              Semantics(
                header: true,
                child: Text(
                  title,
                  textAlign: TextAlign.center,
                  style: const TextStyle(fontSize: 18, fontWeight: FontWeight.w600),
                ),
              ),
              const SizedBox(height: 8),
              Text(
                message,
                textAlign: TextAlign.center,
                style: TextStyle(fontSize: 15, color: secondaryText),
              ),
              if (actionLabel != null && onAction != null) ...[
                const SizedBox(height: 16),
                CupertinoButton(
                  minimumSize: const Size(
                    NrisaTheme.minTouchTarget,
                    NrisaTheme.minTouchTarget,
                  ),
                  onPressed: onAction,
                  child: Text(actionLabel!),
                ),
              ],
            ],
          ),
        ),
      ),
    );
  }
}

Future<T?> showNrisaSheet<T>({
  required BuildContext context,
  required String title,
  required Widget child,
}) {
  return showCupertinoModalPopup<T>(
    context: context,
    builder: (ctx) {
      final bg = CupertinoDynamicColor.resolve(NrisaTheme.surfaceElevated, ctx);
      return SafeArea(
        top: false,
        child: Container(
          decoration: BoxDecoration(
            color: bg,
            borderRadius: const BorderRadius.vertical(top: Radius.circular(16)),
          ),
          padding: const EdgeInsets.fromLTRB(20, 12, 20, 20),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              Row(
                mainAxisAlignment: MainAxisAlignment.spaceBetween,
                children: [
                  Expanded(
                    child: Semantics(
                      header: true,
                      child: Text(
                        title,
                        style: const TextStyle(fontSize: 17, fontWeight: FontWeight.w600),
                      ),
                    ),
                  ),
                  CupertinoButton(
                    padding: EdgeInsets.zero,
                    minimumSize: const Size(NrisaTheme.minTouchTarget, NrisaTheme.minTouchTarget),
                    onPressed: () => Navigator.of(ctx).pop(),
                    child: const Text('Fermer'),
                  ),
                ],
              ),
              const SizedBox(height: 12),
              Flexible(child: child),
            ],
          ),
        ),
      );
    },
  );
}
