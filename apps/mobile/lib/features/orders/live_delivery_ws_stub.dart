import 'dart:async';

import '../courier/courier_models.dart';

/// Sur Flutter Web, l'API WebSocket navigateur ne supporte pas les en-têtes
/// Authorization personnalisés : on bascule proprement sur un rafraîchissement
/// périodique authentifié via l'endpoint HTTP de suivi.
Stream<LiveGpsPosition> openLiveTrackingSocket({
  required String baseUrl,
  required String accessToken,
  required String deliveryId,
  required Duration timeout,
  required Future<LiveDeliveryTracking> Function() pollFallback,
}) {
  final controller = StreamController<LiveGpsPosition>();
  Timer? timer;

  Future<void> pollOnce() async {
    if (controller.isClosed) return;
    try {
      final tracking = await pollFallback();
      if (controller.isClosed) return;
      final pos = tracking.position;
      if (pos != null) {
        controller.add(pos);
      }
      if (!tracking.trackingActive) {
        timer?.cancel();
        await controller.close();
      }
    } catch (_) {
      // Réessai au tick suivant
    }
  }

  controller.onListen = () {
    unawaited(pollOnce());
    timer = Timer.periodic(const Duration(seconds: 5), (_) {
      unawaited(pollOnce());
    });
  };
  controller.onCancel = () {
    timer?.cancel();
  };

  return controller.stream;
}
