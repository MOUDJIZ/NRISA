import 'dart:async';

import 'package:flutter/cupertino.dart';

import '../../components/nrisa_button.dart';
import '../../components/nrisa_state_view.dart';
import '../../components/nrisa_text_field.dart';
import '../../theme/nrisa_theme.dart';
import '../auth/auth_controller.dart';
import '../auth/auth_models.dart';
import '../delivery_chat/delivery_chat_screen.dart';
import '../orders/delivery_address_models.dart';
import '../orders/device_location_service.dart';
import 'courier_api_client.dart';
import 'courier_models.dart';

/// Écran principal de l'espace livreur (Étape 8.1) :
/// - Bascule En ligne / Hors ligne avec position GPS
/// - Liste des courses proches dans le rayon configuré par l'admin
class CourierHomeScreen extends StatefulWidget {
  const CourierHomeScreen({
    super.key,
    required this.authController,
    this.courierClient,
    this.locationService,
    this.apiBaseUrl,
  });

  final AuthController authController;
  final CourierApiClient? courierClient;
  final DeviceLocationService? locationService;
  final String? apiBaseUrl;

  @override
  State<CourierHomeScreen> createState() => _CourierHomeScreenState();
}

class _CourierHomeScreenState extends State<CourierHomeScreen> {
  late final CourierApiClient _client =
      widget.courierClient ?? HttpCourierApiClient(baseUrl: widget.apiBaseUrl);
  late final DeviceLocationService _locationService =
      widget.locationService ?? MethodChannelDeviceLocationService();

  bool _isLoading = true;
  bool _isToggling = false;
  bool _isPushingGps = false;
  bool _isAdvancingStep = false;
  String? _busyDeliveryId;
  String? _errorMessage;
  String? _noticeMessage;
  CourierStatus? _status;
  CourierEarningsSummary? _earnings;
  ActiveCourierDelivery? _activeDelivery;
  LiveGpsPosition? _lastPublishedGps;
  Timer? _gpsTimer;
  final TextEditingController _handoffCodeController = TextEditingController();
  List<NearbyDeliveryOffer> _offers = const [];

  @override
  void initState() {
    super.initState();
    Future.microtask(_loadAll);
  }

  @override
  void dispose() {
    _stopGpsPublishing();
    _handoffCodeController.dispose();
    super.dispose();
  }

  Future<void> _advanceDeliveryStage(String stage) async {
    final active = _activeDelivery;
    if (active == null || _isAdvancingStep) return;

    setState(() {
      _isAdvancingStep = true;
      _noticeMessage = null;
    });

    try {
      final updated = await widget.authController.runAuthenticated((token) {
        return switch (stage) {
          'pickup' => _client.markDeliveryPickedUp(
              accessToken: token,
              deliveryId: active.deliveryId,
            ),
          'en_route' => _client.markDeliveryEnRoute(
              accessToken: token,
              deliveryId: active.deliveryId,
            ),
          'arrived' => _client.markDeliveryArrived(
              accessToken: token,
              deliveryId: active.deliveryId,
            ),
          _ => throw StateError('Étape inconnue: $stage'),
        };
      });

      if (!mounted) return;
      setState(() {
        _activeDelivery = updated;
        _isAdvancingStep = false;
        _noticeMessage = switch (updated.status) {
          'picked_up' => 'Colis récupéré chez le vendeur.',
          'en_route' => 'Course démarrée : le client suit votre trajet en direct.',
          'arrived' => 'Arrivée signalée ! Demandez le code à 4 chiffres au client.',
          _ => null,
        };
      });
    } on AuthApiException catch (e) {
      if (!mounted) return;
      setState(() {
        _isAdvancingStep = false;
        _noticeMessage = e.message;
      });
    } catch (_) {
      if (!mounted) return;
      setState(() {
        _isAdvancingStep = false;
        _noticeMessage = 'Impossible de mettre à jour l’étape de la course.';
      });
    }
  }

  Future<void> _completeDelivery() async {
    final active = _activeDelivery;
    if (active == null || _isAdvancingStep) return;

    final code = _handoffCodeController.text.trim();
    if (!RegExp(r'^\d{4}$').hasMatch(code)) {
      setState(() {
        _noticeMessage = 'Saisissez le code de remise à 4 chiffres fourni par le client.';
      });
      return;
    }

    setState(() {
      _isAdvancingStep = true;
      _noticeMessage = null;
    });

    try {
      final completion = await widget.authController.runAuthenticated(
        (token) => _client.completeDeliveryWithCode(
          accessToken: token,
          deliveryId: active.deliveryId,
          handoffCode: code,
        ),
      );
      if (!mounted) return;
      _stopGpsPublishing();
      _handoffCodeController.clear();
      setState(() {
        _activeDelivery = null;
        _lastPublishedGps = null;
        _isAdvancingStep = false;
        _noticeMessage = completion.walletBalanceAfter != null
            ? 'Livraison terminée ! +${completion.courierPayout} ${completion.currency} crédités (solde : ${completion.walletBalanceAfter} ${completion.currency}).'
            : 'Livraison terminée ! Gain validé : +${completion.courierPayout} ${completion.currency}.';
      });
      await _loadAll();
    } on AuthApiException catch (e) {
      if (!mounted) return;
      setState(() {
        _isAdvancingStep = false;
        _noticeMessage = e.message;
      });
    } catch (_) {
      if (!mounted) return;
      setState(() {
        _isAdvancingStep = false;
        _noticeMessage = 'Impossible de valider le code de remise.';
      });
    }
  }

  Future<void> _openCourierIncidentSheet() async {
    final active = _activeDelivery;
    if (active == null || _isAdvancingStep) return;

    final noteController = TextEditingController();
    String? validationError;
    final canReportAbsent = active.status == 'arrived';
    final isBeforePickup = active.status == 'accepted';

    final action = await showNrisaSheet<({String kind, String text})>(
      context: context,
      title: 'Signaler un incident',
      child: StatefulBuilder(
        builder: (sheetCtx, setSheetState) {
          final danger = CupertinoDynamicColor.resolve(NrisaTheme.danger, sheetCtx);
          final secondary = CupertinoDynamicColor.resolve(NrisaTheme.textSecondary, sheetCtx);
          return Column(
            mainAxisSize: MainAxisSize.min,
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              Text(
                isBeforePickup
                    ? 'Si vous vous désistez avant la récupération, la course sera immédiatement reproposée aux livreurs proches.'
                    : 'Comme le colis est déjà pris en charge, tout incident ou absence client ouvre un dossier support prioritaire.',
                style: TextStyle(fontSize: 13, color: secondary, height: 1.35),
              ),
              const SizedBox(height: 12),
              NrisaTextField(
                key: const Key('nrisa_courier_incident_note'),
                label: 'Motif / constat',
                placeholder: canReportAbsent
                    ? 'Ex. Client injoignable après 3 appels'
                    : 'Ex. Panne moto ou problème sur le trajet',
                controller: noteController,
              ),
              if (validationError != null) ...[
                const SizedBox(height: 8),
                Text(validationError!, style: TextStyle(fontSize: 13, color: danger)),
              ],
              const SizedBox(height: 14),
              if (canReportAbsent) ...[
                NrisaButton(
                  key: const Key('nrisa_incident_client_absent'),
                  label: 'Déclarer le client absent',
                  variant: NrisaButtonVariant.secondary,
                  onPressed: () {
                    final text = noteController.text.trim();
                    if (text.length < 3) {
                      setSheetState(() => validationError = 'Indiquez un constat (3 caractères min).');
                      return;
                    }
                    Navigator.of(sheetCtx).pop((kind: 'client_absent', text: text));
                  },
                ),
                const SizedBox(height: 10),
              ],
              NrisaButton(
                key: const Key('nrisa_incident_courier_cancel'),
                label: isBeforePickup
                    ? 'Me désister de la course'
                    : 'Signaler un incident (ouvrir litige)',
                variant: NrisaButtonVariant.destructive,
                onPressed: () {
                  final text = noteController.text.trim();
                  if (text.length < 3) {
                    setSheetState(() => validationError = 'Indiquez un motif (3 caractères min).');
                    return;
                  }
                  Navigator.of(sheetCtx).pop((kind: 'cancel', text: text));
                },
              ),
            ],
          );
        },
      ),
    );
    noteController.dispose();

    if (action == null || !mounted) return;
    setState(() {
      _isAdvancingStep = true;
      _noticeMessage = null;
    });

    try {
      final result = await widget.authController.runAuthenticated((token) {
        if (action.kind == 'client_absent') {
          return _client.reportClientAbsent(
            accessToken: token,
            deliveryId: active.deliveryId,
            note: action.text,
          );
        }
        return _client.cancelActiveDelivery(
          accessToken: token,
          deliveryId: active.deliveryId,
          reason: action.text,
        );
      });

      if (!mounted) return;
      _stopGpsPublishing();
      setState(() {
        _activeDelivery = null;
        _lastPublishedGps = null;
        _isAdvancingStep = false;
        _noticeMessage = result.outcome == 'reassigned_to_search'
            ? 'Course libérée et remise en recherche d’un autre livreur.'
            : 'Incident enregistré : un litige support a été ouvert.';
      });
      await _loadAll();
    } on AuthApiException catch (e) {
      if (!mounted) return;
      setState(() {
        _isAdvancingStep = false;
        _noticeMessage = e.message;
      });
    } catch (_) {
      if (!mounted) return;
      setState(() {
        _isAdvancingStep = false;
        _noticeMessage = 'Impossible d’enregistrer cet incident.';
      });
    }
  }

  void _stopGpsPublishing() {
    _gpsTimer?.cancel();
    _gpsTimer = null;
  }

  void _syncGpsPublishing() {
    final active = _activeDelivery;
    final status = _status;
    if (active == null || status == null) {
      _stopGpsPublishing();
      return;
    }
    final intervalSec = status.gpsIntervalSec.clamp(3, 120);
    _gpsTimer?.cancel();
    _gpsTimer = Timer.periodic(Duration(seconds: intervalSec), (_) {
      unawaited(_publishGpsNow(silent: true));
    });
  }

  Future<void> _publishGpsNow({bool silent = false}) async {
    final active = _activeDelivery;
    if (active == null || _isPushingGps) return;

    if (!silent && mounted) {
      setState(() {
        _isPushingGps = true;
        _noticeMessage = null;
      });
    } else {
      _isPushingGps = true;
    }

    try {
      final gps = await _locationService.getCurrentPosition();
      final coords = gps.hasLocation ? gps.coordinates : _status?.currentLocation;
      if (coords == null) {
        if (!mounted) return;
        setState(() {
          _isPushingGps = false;
          if (!silent) {
            _noticeMessage = gps.errorMessage ?? 'Position GPS indisponible.';
          }
        });
        return;
      }

      final published = await widget.authController.runAuthenticated(
        (token) => _client.pushDeliveryLocation(
          accessToken: token,
          deliveryId: active.deliveryId,
          latitude: coords.latitude,
          longitude: coords.longitude,
        ),
      );
      if (!mounted) return;
      setState(() {
        _lastPublishedGps = published;
        _isPushingGps = false;
        if (!silent) {
          _noticeMessage = published.etaMinutes != null
              ? 'Position GPS transmise (~${published.etaMinutes} min restantes).'
              : 'Position GPS transmise au suivi en direct.';
        }
      });
    } on AuthApiException catch (e) {
      if (!mounted) return;
      if (e.code == 'TRACKING_NOT_ACTIVE') {
        _stopGpsPublishing();
      }
      setState(() {
        _isPushingGps = false;
        if (!silent) _noticeMessage = e.message;
      });
    } catch (_) {
      if (!mounted) return;
      setState(() {
        _isPushingGps = false;
        if (!silent) _noticeMessage = 'Impossible d’envoyer la position GPS.';
      });
    }
  }

  Future<void> _loadAll() async {
    if (!mounted) return;
    setState(() {
      _isLoading = true;
      _errorMessage = null;
    });

    try {
      final status = await widget.authController.runAuthenticated(
        (token) => _client.getStatus(accessToken: token),
      );
      CourierEarningsSummary? earnings;
      try {
        earnings = await widget.authController.runAuthenticated(
          (token) => _client.getEarnings(accessToken: token),
        );
      } catch (_) {
        // Non bloquant si les gains ne peuvent pas être chargés
      }
      final active = await widget.authController.runAuthenticated(
        (token) => _client.getActiveDelivery(accessToken: token),
      );
      List<NearbyDeliveryOffer> offers = const [];
      if (status.isOnline && active == null) {
        final nearby = await widget.authController.runAuthenticated(
          (token) => _client.listNearbyDeliveries(accessToken: token),
        );
        offers = nearby.deliveries;
      }
      if (!mounted) return;
      setState(() {
        _status = status;
        _earnings = earnings ?? _earnings;
        _activeDelivery = active;
        _offers = offers;
        _isLoading = false;
      });
      _syncGpsPublishing();
    } on AuthApiException catch (e) {
      if (!mounted) return;
      setState(() {
        _errorMessage = e.message;
        _isLoading = false;
      });
    } catch (_) {
      if (!mounted) return;
      setState(() {
        _errorMessage = 'Impossible de charger votre espace livreur.';
        _isLoading = false;
      });
    }
  }

  Future<void> _toggleOnline(bool goOnline) async {
    if (_isToggling) return;
    setState(() {
      _isToggling = true;
      _noticeMessage = null;
    });

    try {
      MapCoordinates? coords = _status?.currentLocation;
      if (goOnline) {
        final gps = await _locationService.getCurrentPosition();
        if (gps.hasLocation) {
          coords = gps.coordinates;
        } else if (coords == null) {
          if (!mounted) return;
          setState(() {
            _isToggling = false;
            _noticeMessage = gps.errorMessage ??
                'Position GPS requise pour passer en ligne.';
          });
          return;
        }
      }

      final updated = await widget.authController.runAuthenticated(
        (token) => _client.setAvailability(
          accessToken: token,
          isOnline: goOnline,
          latitude: goOnline ? coords?.latitude : null,
          longitude: goOnline ? coords?.longitude : null,
        ),
      );

      List<NearbyDeliveryOffer> offers = const [];
      if (updated.isOnline && _activeDelivery == null) {
        final nearby = await widget.authController.runAuthenticated(
          (token) => _client.listNearbyDeliveries(accessToken: token),
        );
        offers = nearby.deliveries;
      }

      if (!mounted) return;
      setState(() {
        _status = updated;
        _offers = offers;
        _isToggling = false;
      });
    } on AuthApiException catch (e) {
      if (!mounted) return;
      setState(() {
        _isToggling = false;
        _noticeMessage = e.message;
      });
    } catch (_) {
      if (!mounted) return;
      setState(() {
        _isToggling = false;
        _noticeMessage = 'Impossible de mettre à jour votre disponibilité.';
      });
    }
  }

  Future<void> _acceptOffer(NearbyDeliveryOffer offer) async {
    if (_busyDeliveryId != null) return;
    setState(() {
      _busyDeliveryId = offer.deliveryId;
      _noticeMessage = null;
    });

    try {
      final loc = _status?.currentLocation;
      final assigned = await widget.authController.runAuthenticated(
        (token) => _client.acceptDelivery(
          accessToken: token,
          deliveryId: offer.deliveryId,
          latitude: loc?.latitude,
          longitude: loc?.longitude,
        ),
      );
      if (!mounted) return;
      setState(() {
        _activeDelivery = assigned;
        _offers = const [];
        _busyDeliveryId = null;
        _noticeMessage = 'Course acceptée ! Dirigez-vous chez ${assigned.sellerName}.';
      });
      _syncGpsPublishing();
    } on AuthApiException catch (e) {
      if (!mounted) return;
      setState(() {
        _busyDeliveryId = null;
        _noticeMessage = e.message;
      });
      if (e.code == 'DELIVERY_ALREADY_TAKEN' || e.code == 'DELIVERY_OFFER_EXPIRED') {
        await _loadAll();
      }
    } catch (_) {
      if (!mounted) return;
      setState(() {
        _busyDeliveryId = null;
        _noticeMessage = 'Impossible d’accepter cette course pour le moment.';
      });
    }
  }

  Future<void> _declineOffer(NearbyDeliveryOffer offer) async {
    if (_busyDeliveryId != null) return;
    setState(() {
      _busyDeliveryId = offer.deliveryId;
      _noticeMessage = null;
    });

    try {
      await widget.authController.runAuthenticated(
        (token) => _client.declineDelivery(
          accessToken: token,
          deliveryId: offer.deliveryId,
        ),
      );
      if (!mounted) return;
      setState(() {
        _offers = _offers.where((o) => o.deliveryId != offer.deliveryId).toList();
        _busyDeliveryId = null;
      });
    } on AuthApiException catch (e) {
      if (!mounted) return;
      setState(() {
        _busyDeliveryId = null;
        _noticeMessage = e.message;
      });
    } catch (_) {
      if (!mounted) return;
      setState(() {
        _busyDeliveryId = null;
        _noticeMessage = 'Impossible d’ignorer cette course.';
      });
    }
  }

  @override
  Widget build(BuildContext context) {
    final bg = CupertinoDynamicColor.resolve(NrisaTheme.backgroundGrouped, context);
    final surface = CupertinoDynamicColor.resolve(NrisaTheme.surfaceElevated, context);
    final accent = CupertinoDynamicColor.resolve(NrisaTheme.accent, context);
    final success = CupertinoDynamicColor.resolve(NrisaTheme.success, context);
    final primaryText = CupertinoDynamicColor.resolve(NrisaTheme.textPrimary, context);
    final secondaryText = CupertinoDynamicColor.resolve(NrisaTheme.textSecondary, context);
    final separator = CupertinoDynamicColor.resolve(NrisaTheme.separator, context);

    final status = _status;

    return CupertinoPageScaffold(
      backgroundColor: bg,
      navigationBar: CupertinoNavigationBar(
        middle: const Text('Espace livreur'),
        trailing: CupertinoButton(
          padding: EdgeInsets.zero,
          minimumSize: const Size(NrisaTheme.minTouchTarget, NrisaTheme.minTouchTarget),
          onPressed: _isLoading ? null : _loadAll,
          child: const Icon(CupertinoIcons.refresh, size: 20),
        ),
      ),
      child: SafeArea(
        child: _isLoading && status == null
            ? const Center(child: CupertinoActivityIndicator(radius: 14))
            : _errorMessage != null && status == null
                ? NrisaStateView(
                    title: 'Espace livreur indisponible',
                    message: _errorMessage!,
                    actionLabel: 'Réessayer',
                    onAction: _loadAll,
                  )
                : status == null
                    ? const SizedBox.shrink()
                    : ListView(
                        padding: const EdgeInsets.fromLTRB(16, 16, 16, 28),
                        children: [
                          // Carte En ligne / Hors ligne
                          Container(
                            padding: const EdgeInsets.all(16),
                            decoration: BoxDecoration(
                              color: surface,
                              borderRadius: BorderRadius.circular(NrisaTheme.radiusMd),
                              border: Border.all(
                                color: status.isOnline ? success : separator,
                                width: status.isOnline ? 1.2 : 0.6,
                              ),
                            ),
                            child: Column(
                              crossAxisAlignment: CrossAxisAlignment.start,
                              children: [
                                Row(
                                  children: [
                                    Container(
                                      width: 10,
                                      height: 10,
                                      decoration: BoxDecoration(
                                        shape: BoxShape.circle,
                                        color: status.isOnline ? success : secondaryText,
                                      ),
                                    ),
                                    const SizedBox(width: 10),
                                    Expanded(
                                      child: Text(
                                        status.isOnline ? 'En ligne' : 'Hors ligne',
                                        key: const Key('nrisa_courier_status_label'),
                                        style: TextStyle(
                                          fontSize: 18,
                                          fontWeight: FontWeight.w700,
                                          color: primaryText,
                                        ),
                                      ),
                                    ),
                                    CupertinoSwitch(
                                      key: const Key('nrisa_courier_online_switch'),
                                      value: status.isOnline,
                                      onChanged: _isToggling ? null : _toggleOnline,
                                    ),
                                  ],
                                ),
                                const SizedBox(height: 8),
                                Text(
                                  status.isOnline
                                      ? 'Recherche active dans un rayon de ${status.effectiveRadiusKm.toStringAsFixed(1)} km · ${status.completedDeliveriesCount} course(s) livrée(s).'
                                      : 'Passez en ligne pour voir et accepter les courses proches.',
                                  style: TextStyle(fontSize: 13, color: secondaryText),
                                ),
                                if (status.currentLocation != null) ...[
                                  const SizedBox(height: 4),
                                  Text(
                                    'Position : ${status.currentLocation!.formatted}',
                                    style: TextStyle(fontSize: 12, color: secondaryText),
                                  ),
                                ],
                                const SizedBox(height: 6),
                                Text(
                                  'Le suivi GPS ne tourne que pendant une course active ou lorsque vous êtes en ligne.',
                                  style: TextStyle(fontSize: 12, color: secondaryText),
                                ),
                              ],
                            ),
                          ),
                          if (_earnings != null) ...[
                            const SizedBox(height: 14),
                            Container(
                              key: const Key('nrisa_courier_earnings_card'),
                              padding: const EdgeInsets.all(14),
                              decoration: BoxDecoration(
                                color: surface,
                                borderRadius: BorderRadius.circular(NrisaTheme.radiusMd),
                                border: Border.all(color: separator, width: 0.6),
                              ),
                              child: Column(
                                crossAxisAlignment: CrossAxisAlignment.start,
                                children: [
                                  Row(
                                    children: [
                                      Expanded(
                                        child: Text(
                                          'MES GAINS LIVREUR',
                                          style: TextStyle(
                                            fontSize: 11,
                                            fontWeight: FontWeight.w700,
                                            color: secondaryText,
                                            letterSpacing: 0.4,
                                          ),
                                        ),
                                      ),
                                      Text(
                                        'Part : ${_earnings!.courierSharePercent.toStringAsFixed(0)} %',
                                        style: TextStyle(fontSize: 11, color: secondaryText),
                                      ),
                                    ],
                                  ),
                                  const SizedBox(height: 8),
                                  Row(
                                    children: [
                                      Expanded(
                                        child: Column(
                                          crossAxisAlignment: CrossAxisAlignment.start,
                                          children: [
                                            Text(
                                              'Portefeuille',
                                              style: TextStyle(fontSize: 12, color: secondaryText),
                                            ),
                                            Text(
                                              '${_earnings!.walletBalance} ${_earnings!.currency}',
                                              key: const Key('nrisa_courier_wallet_balance'),
                                              style: TextStyle(
                                                fontSize: 17,
                                                fontWeight: FontWeight.w700,
                                                color: primaryText,
                                              ),
                                            ),
                                          ],
                                        ),
                                      ),
                                      Expanded(
                                        child: Column(
                                          crossAxisAlignment: CrossAxisAlignment.start,
                                          children: [
                                            Text(
                                              'Aujourd’hui (${_earnings!.todayDeliveriesCount})',
                                              style: TextStyle(fontSize: 12, color: secondaryText),
                                            ),
                                            Text(
                                              '+${_earnings!.todayEarnings} ${_earnings!.currency}',
                                              style: TextStyle(
                                                fontSize: 15,
                                                fontWeight: FontWeight.w700,
                                                color: success,
                                              ),
                                            ),
                                          ],
                                        ),
                                      ),
                                    ],
                                  ),
                                  if (_earnings!.recentPayouts.isNotEmpty) ...[
                                    const SizedBox(height: 10),
                                    for (final item in _earnings!.recentPayouts.take(3))
                                      Padding(
                                        padding: const EdgeInsets.only(top: 4),
                                        child: Row(
                                          children: [
                                            Expanded(
                                              child: Text(
                                                item.documentTitle,
                                                overflow: TextOverflow.ellipsis,
                                                style: TextStyle(fontSize: 13, color: primaryText),
                                              ),
                                            ),
                                            Text(
                                              '+${item.courierPayout} ${item.currency}',
                                              style: TextStyle(
                                                fontSize: 13,
                                                fontWeight: FontWeight.w600,
                                                color: success,
                                              ),
                                            ),
                                          ],
                                        ),
                                      ),
                                  ],
                                ],
                              ),
                            ),
                          ],
                          if (_noticeMessage != null) ...[
                            const SizedBox(height: 10),
                            Text(
                              _noticeMessage!,
                              key: const Key('nrisa_courier_notice'),
                              style: TextStyle(fontSize: 13, color: accent),
                            ),
                          ],
                          if (_activeDelivery != null) ...[
                            const SizedBox(height: 18),
                            Text(
                              'COURSE EN COURS',
                              style: TextStyle(
                                fontSize: 12,
                                fontWeight: FontWeight.w600,
                                color: secondaryText,
                                letterSpacing: 0.4,
                              ),
                            ),
                            const SizedBox(height: 10),
                            Container(
                              key: const Key('nrisa_active_delivery_card'),
                              padding: const EdgeInsets.all(16),
                              decoration: BoxDecoration(
                                color: surface,
                                borderRadius: BorderRadius.circular(NrisaTheme.radiusMd),
                                border: Border.all(color: success, width: 1.2),
                              ),
                              child: Column(
                                crossAxisAlignment: CrossAxisAlignment.start,
                                children: [
                                  Row(
                                    children: [
                                      Expanded(
                                        child: Text(
                                          '${_activeDelivery!.documentTitle} (x${_activeDelivery!.quantity})',
                                          style: TextStyle(
                                            fontSize: 16,
                                            fontWeight: FontWeight.w700,
                                            color: primaryText,
                                          ),
                                        ),
                                      ),
                                      Text(
                                        '+${_activeDelivery!.courierPayout} ${_activeDelivery!.currency}',
                                        style: TextStyle(
                                          fontSize: 15,
                                          fontWeight: FontWeight.w700,
                                          color: success,
                                        ),
                                      ),
                                    ],
                                  ),
                                  const SizedBox(height: 6),
                                  Text(
                                    _activeDelivery!.statusLabel,
                                    style: TextStyle(
                                      fontSize: 13,
                                      fontWeight: FontWeight.w600,
                                      color: accent,
                                    ),
                                  ),
                                  const SizedBox(height: 6),
                                  Text(
                                    'Vendeur : ${_activeDelivery!.sellerName}',
                                    style: TextStyle(fontSize: 13, color: primaryText),
                                  ),
                                  const SizedBox(height: 2),
                                  Text(
                                    'Client : ${_activeDelivery!.buyerName} · ${_activeDelivery!.dropoffAddress}',
                                    style: TextStyle(fontSize: 13, color: secondaryText),
                                  ),
                                  const SizedBox(height: 10),
                                  Text(
                                    _lastPublishedGps != null
                                        ? 'GPS partagé (${_lastPublishedGps!.coordinates.formatted}) · ~${_lastPublishedGps!.etaMinutes ?? 0} min'
                                        : 'Partage GPS actif pendant la course (toutes les ${status.gpsIntervalSec}s)',
                                    key: const Key('nrisa_courier_gps_status'),
                                    style: TextStyle(fontSize: 12, color: secondaryText),
                                  ),
                                  const SizedBox(height: 10),
                                  NrisaButton(
                                    key: const Key('nrisa_courier_push_gps_button'),
                                    label: 'Actualiser ma position GPS',
                                    variant: NrisaButtonVariant.secondary,
                                    isLoading: _isPushingGps,
                                    onPressed: _isPushingGps ? null : () => _publishGpsNow(),
                                  ),
                                  const SizedBox(height: 8),
                                  NrisaButton(
                                    key: const Key('nrisa_courier_open_chat_button'),
                                    label: 'Messagerie & Appel (client / vendeur)',
                                    variant: NrisaButtonVariant.secondary,
                                    onPressed: () {
                                      Navigator.of(context).push(
                                        CupertinoPageRoute<void>(
                                          builder: (_) => DeliveryChatScreen(
                                            deliveryId: _activeDelivery!.deliveryId,
                                            authController: widget.authController,
                                            apiBaseUrl: widget.apiBaseUrl,
                                          ),
                                        ),
                                      );
                                    },
                                  ),
                                  const SizedBox(height: 12),
                                  if (_activeDelivery!.status == 'accepted')
                                    NrisaButton(
                                      key: const Key('nrisa_delivery_step_pickup'),
                                      label: 'Colis récupéré chez le vendeur',
                                      isLoading: _isAdvancingStep,
                                      onPressed: _isAdvancingStep
                                          ? null
                                          : () => _advanceDeliveryStage('pickup'),
                                    )
                                  else if (_activeDelivery!.status == 'picked_up')
                                    NrisaButton(
                                      key: const Key('nrisa_delivery_step_en_route'),
                                      label: 'Démarrer la course (En route)',
                                      isLoading: _isAdvancingStep,
                                      onPressed: _isAdvancingStep
                                          ? null
                                          : () => _advanceDeliveryStage('en_route'),
                                    )
                                  else if (_activeDelivery!.status == 'en_route')
                                    NrisaButton(
                                      key: const Key('nrisa_delivery_step_arrived'),
                                      label: 'Je suis arrivé chez le client',
                                      isLoading: _isAdvancingStep,
                                      onPressed: _isAdvancingStep
                                          ? null
                                          : () => _advanceDeliveryStage('arrived'),
                                    )
                                  else if (_activeDelivery!.status == 'arrived') ...[
                                    NrisaTextField(
                                      key: const Key('nrisa_delivery_handoff_input'),
                                      label: 'Code de remise à 4 chiffres (fourni par le client)',
                                      placeholder: 'Ex. 4829',
                                      controller: _handoffCodeController,
                                      keyboardType: TextInputType.number,
                                    ),
                                    const SizedBox(height: 10),
                                    NrisaButton(
                                      key: const Key('nrisa_delivery_step_complete'),
                                      label: 'Valider la livraison',
                                      isLoading: _isAdvancingStep,
                                      onPressed: _isAdvancingStep ? null : _completeDelivery,
                                    ),
                                  ],
                                  const SizedBox(height: 10),
                                  NrisaButton(
                                    key: const Key('nrisa_courier_incident_button'),
                                    label: 'Signaler un problème / Annuler',
                                    variant: NrisaButtonVariant.destructive,
                                    onPressed: _isAdvancingStep ? null : _openCourierIncidentSheet,
                                  ),
                                ],
                              ),
                            ),
                          ] else ...[
                            const SizedBox(height: 18),
                            Text(
                              'COURSES PROCHES DISPONIBLES',
                              style: TextStyle(
                                fontSize: 12,
                                fontWeight: FontWeight.w600,
                                color: secondaryText,
                                letterSpacing: 0.4,
                              ),
                            ),
                            const SizedBox(height: 10),
                            if (!status.isOnline)
                              NrisaStateView(
                                title: 'Vous êtes hors ligne',
                                message:
                                    'Activez le bouton « En ligne » ci-dessus pour recevoir les courses autour de votre position.',
                              )
                            else if (_offers.isEmpty)
                              NrisaStateView(
                                title: 'Aucune course proche',
                                message:
                                    'Aucune livraison en attente dans un rayon de ${status.effectiveRadiusKm.toStringAsFixed(1)} km pour le moment.',
                                actionLabel: 'Actualiser',
                                onAction: _loadAll,
                              )
                            else
                              ..._offers.map(
                                (offer) {
                                  final isBusy = _busyDeliveryId == offer.deliveryId;
                                  return Padding(
                                    padding: const EdgeInsets.only(bottom: 12),
                                    child: Container(
                                      padding: const EdgeInsets.all(14),
                                      decoration: BoxDecoration(
                                        color: surface,
                                        borderRadius: BorderRadius.circular(NrisaTheme.radiusMd),
                                        border: Border.all(color: separator, width: 0.6),
                                      ),
                                      child: Column(
                                        crossAxisAlignment: CrossAxisAlignment.start,
                                        children: [
                                          Row(
                                            children: [
                                              Expanded(
                                                child: Text(
                                                  '${offer.documentTitle} (x${offer.quantity})',
                                                  style: TextStyle(
                                                    fontSize: 15,
                                                    fontWeight: FontWeight.w600,
                                                    color: primaryText,
                                                  ),
                                                ),
                                              ),
                                              Text(
                                                '+${offer.courierPayout} ${offer.currency}',
                                                style: TextStyle(
                                                  fontSize: 15,
                                                  fontWeight: FontWeight.w700,
                                                  color: success,
                                                ),
                                              ),
                                            ],
                                          ),
                                          const SizedBox(height: 6),
                                          Text(
                                            'Récupération : ${offer.sellerName} · à ${offer.distanceToPickupKm.toStringAsFixed(1)} km',
                                            style: TextStyle(fontSize: 13, color: primaryText),
                                          ),
                                          const SizedBox(height: 2),
                                          Text(
                                            'Livraison : ${offer.dropoffAddress} (${offer.deliveryDistanceKm.toStringAsFixed(1)} km)',
                                            style: TextStyle(fontSize: 13, color: secondaryText),
                                          ),
                                          if (offer.remainingSeconds != null) ...[
                                            const SizedBox(height: 4),
                                            Text(
                                              'Délai : ${offer.remainingSeconds}s · Rayon ${offer.searchRadiusKm.toStringAsFixed(1)} km${offer.dispatchAttempt > 1 ? ' (vague ${offer.dispatchAttempt})' : ''}',
                                              style: TextStyle(fontSize: 12, color: secondaryText),
                                            ),
                                          ],
                                          const SizedBox(height: 12),
                                          Row(
                                            children: [
                                              Expanded(
                                                flex: 2,
                                                child: NrisaButton(
                                                  key: Key('nrisa_accept_delivery_${offer.deliveryId}'),
                                                  label: 'Accepter',
                                                  isLoading: isBusy,
                                                  onPressed: _busyDeliveryId != null
                                                      ? null
                                                      : () => _acceptOffer(offer),
                                                ),
                                              ),
                                              const SizedBox(width: 10),
                                              Expanded(
                                                child: NrisaButton(
                                                  key: Key('nrisa_decline_delivery_${offer.deliveryId}'),
                                                  label: 'Ignorer',
                                                  variant: NrisaButtonVariant.secondary,
                                                  onPressed: _busyDeliveryId != null
                                                      ? null
                                                      : () => _declineOffer(offer),
                                                ),
                                              ),
                                            ],
                                          ),
                                        ],
                                      ),
                                    ),
                                  );
                                },
                              ),
                          ],
                        ],
                      ),
      ),
    );
  }
}
