import 'package:flutter/cupertino.dart';

import '../../components/nrisa_button.dart';
import '../../components/nrisa_state_view.dart';
import '../../theme/nrisa_theme.dart';
import 'auth_controller.dart';
import 'auth_models.dart';

class ConnectedDevicesScreen extends StatefulWidget {
  const ConnectedDevicesScreen({super.key, required this.controller});

  final AuthController controller;

  @override
  State<ConnectedDevicesScreen> createState() => _ConnectedDevicesScreenState();
}

class _ConnectedDevicesScreenState extends State<ConnectedDevicesScreen> {
  bool _loading = true;
  bool _actionBusy = false;
  String? _error;
  List<ConnectedDevice> _devices = const <ConnectedDevice>[];
  List<SecurityAlert> _alerts = const <SecurityAlert>[];

  @override
  void initState() {
    super.initState();
    _loadData();
  }

  Future<void> _loadData() async {
    setState(() {
      _loading = true;
      _error = null;
    });

    try {
      final results = await Future.wait([
        widget.controller.loadConnectedDevices(),
        widget.controller.loadSecurityAlerts(),
      ]);
      if (!mounted) return;
      setState(() {
        _devices = results[0] as List<ConnectedDevice>;
        _alerts = results[1] as List<SecurityAlert>;
        _loading = false;
      });
    } on AuthApiException catch (e) {
      if (!mounted) return;
      setState(() {
        _error = e.message;
        _loading = false;
      });
    } catch (_) {
      if (!mounted) return;
      setState(() {
        _error = 'Impossible de charger les appareils connectés.';
        _loading = false;
      });
    }
  }

  Future<void> _revokeDevice(ConnectedDevice device) async {
    setState(() => _actionBusy = true);
    try {
      await widget.controller.revokeDevice(device.family);
      await _loadData();
    } on AuthApiException catch (e) {
      if (mounted) {
        setState(() => _error = e.message);
      }
    } finally {
      if (mounted) {
        setState(() => _actionBusy = false);
      }
    }
  }

  Future<void> _confirmLogoutOthers() async {
    final confirmed = await showCupertinoDialog<bool>(
      context: context,
      builder: (ctx) => CupertinoAlertDialog(
        title: const Text('Déconnecter les autres appareils ?'),
        content: const Text(
          'Toutes les sessions actives sur vos autres téléphones ou tablettes seront immédiatement fermées.',
        ),
        actions: [
          CupertinoDialogAction(
            isDefaultAction: true,
            onPressed: () => Navigator.of(ctx).pop(false),
            child: const Text('Annuler'),
          ),
          CupertinoDialogAction(
            isDestructiveAction: true,
            onPressed: () => Navigator.of(ctx).pop(true),
            child: const Text('Déconnecter'),
          ),
        ],
      ),
    );

    if (confirmed != true) return;
    setState(() => _actionBusy = true);
    try {
      await widget.controller.logoutOtherDevices();
      await _loadData();
    } on AuthApiException catch (e) {
      if (mounted) {
        setState(() => _error = e.message);
      }
    } finally {
      if (mounted) {
        setState(() => _actionBusy = false);
      }
    }
  }

  @override
  Widget build(BuildContext context) {
    final surface = CupertinoDynamicColor.resolve(NrisaTheme.surfaceElevated, context);
    final secondaryText = CupertinoDynamicColor.resolve(NrisaTheme.textSecondary, context);
    final dangerColor = CupertinoDynamicColor.resolve(NrisaTheme.danger, context);
    final accent = CupertinoDynamicColor.resolve(NrisaTheme.accent, context);
    final otherCount = _devices.where((d) => !d.isCurrent).length;

    return CupertinoPageScaffold(
      child: CustomScrollView(
        slivers: [
          const CupertinoSliverNavigationBar(
            largeTitle: Text('Appareils'),
          ),
          if (_loading)
            const SliverFillRemaining(
              hasScrollBody: false,
              child: NrisaStateView(
                title: 'Appareils connectés',
                message: 'Chargement de vos sessions actives…',
                isLoading: true,
              ),
            )
          else if (_error != null && _devices.isEmpty)
            SliverFillRemaining(
              hasScrollBody: false,
              child: NrisaStateView(
                title: 'Erreur de chargement',
                message: _error!,
                actionLabel: 'Réessayer',
                onAction: _loadData,
              ),
            )
          else
            SliverSafeArea(
              top: false,
              sliver: SliverPadding(
                padding: const EdgeInsets.fromLTRB(20, 12, 20, 28),
                sliver: SliverToBoxAdapter(
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.stretch,
                    children: [
                      if (_error != null) ...[
                        Text(
                          _error!,
                          style: TextStyle(fontSize: 14, color: dangerColor),
                        ),
                        const SizedBox(height: 12),
                      ],
                      Text(
                        'APPAREILS CONNECTÉS',
                        style: TextStyle(
                          fontSize: 13,
                          fontWeight: FontWeight.w600,
                          color: secondaryText,
                        ),
                      ),
                      const SizedBox(height: 8),
                      if (_devices.isEmpty)
                        Container(
                          padding: const EdgeInsets.all(16),
                          decoration: BoxDecoration(
                            color: surface,
                            borderRadius: BorderRadius.circular(NrisaTheme.radiusMd),
                          ),
                          child: Text(
                            'Aucune session active trouvée.',
                            style: TextStyle(fontSize: 15, color: secondaryText),
                          ),
                        )
                      else
                        Container(
                          decoration: BoxDecoration(
                            color: surface,
                            borderRadius: BorderRadius.circular(NrisaTheme.radiusMd),
                          ),
                          child: Column(
                            children: [
                              for (var i = 0; i < _devices.length; i++) ...[
                                if (i > 0)
                                  Container(
                                    height: 0.5,
                                    margin: const EdgeInsets.only(left: 16),
                                    color: secondaryText.withValues(alpha: 0.25),
                                  ),
                                Padding(
                                  padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 12),
                                  child: Row(
                                    children: [
                                      Expanded(
                                        child: Column(
                                          crossAxisAlignment: CrossAxisAlignment.start,
                                          children: [
                                            Text(
                                              _devices[i].deviceLabel,
                                              style: const TextStyle(
                                                fontSize: 16,
                                                fontWeight: FontWeight.w600,
                                              ),
                                            ),
                                            const SizedBox(height: 2),
                                            Text(
                                              _devices[i].isCurrent
                                                  ? 'Cet appareil${_devices[i].ipAddress != null ? ' • ${_devices[i].ipAddress}' : ''}'
                                                  : (_devices[i].ipAddress ?? 'Session active'),
                                              style: TextStyle(
                                                fontSize: 13,
                                                color: _devices[i].isCurrent ? accent : secondaryText,
                                              ),
                                            ),
                                          ],
                                        ),
                                      ),
                                      if (!_devices[i].isCurrent)
                                        CupertinoButton(
                                          padding: const EdgeInsets.symmetric(horizontal: 12),
                                          minimumSize: const Size(
                                            NrisaTheme.minTouchTarget,
                                            NrisaTheme.minTouchTarget,
                                          ),
                                          onPressed:
                                              _actionBusy ? null : () => _revokeDevice(_devices[i]),
                                          child: Text(
                                            'Déconnecter',
                                            style: TextStyle(
                                              fontSize: 14,
                                              fontWeight: FontWeight.w600,
                                              color: dangerColor,
                                            ),
                                          ),
                                        ),
                                    ],
                                  ),
                                ),
                              ],
                            ],
                          ),
                        ),
                      if (otherCount > 0) ...[
                        const SizedBox(height: 16),
                        NrisaButton(
                          label: 'Déconnecter les autres appareils',
                          variant: NrisaButtonVariant.destructive,
                          isLoading: _actionBusy,
                          onPressed: _actionBusy ? null : _confirmLogoutOthers,
                        ),
                      ],
                      if (_alerts.isNotEmpty) ...[
                        const SizedBox(height: 24),
                        Text(
                          'ALERTES DE SÉCURITÉ RÉCENTES',
                          style: TextStyle(
                            fontSize: 13,
                            fontWeight: FontWeight.w600,
                            color: secondaryText,
                          ),
                        ),
                        const SizedBox(height: 8),
                        Container(
                          decoration: BoxDecoration(
                            color: surface,
                            borderRadius: BorderRadius.circular(NrisaTheme.radiusMd),
                          ),
                          child: Column(
                            children: [
                              for (var i = 0; i < _alerts.length; i++) ...[
                                if (i > 0)
                                  Container(
                                    height: 0.5,
                                    margin: const EdgeInsets.only(left: 16),
                                    color: secondaryText.withValues(alpha: 0.25),
                                  ),
                                Padding(
                                  padding: const EdgeInsets.all(16),
                                  child: Column(
                                    crossAxisAlignment: CrossAxisAlignment.start,
                                    children: [
                                      Text(
                                        _alerts[i].title,
                                        style: const TextStyle(
                                          fontSize: 15,
                                          fontWeight: FontWeight.w600,
                                        ),
                                      ),
                                      const SizedBox(height: 4),
                                      Text(
                                        _alerts[i].body,
                                        style: TextStyle(fontSize: 13, color: secondaryText),
                                      ),
                                    ],
                                  ),
                                ),
                              ],
                            ],
                          ),
                        ),
                      ],
                    ],
                  ),
                ),
              ),
            ),
        ],
      ),
    );
  }
}
