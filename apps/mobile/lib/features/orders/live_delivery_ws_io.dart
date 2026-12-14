import 'dart:async';
import 'dart:convert';
import 'dart:io';

import '../courier/courier_models.dart';

Stream<LiveGpsPosition> openLiveTrackingSocket({
  required String baseUrl,
  required String accessToken,
  required String deliveryId,
  required Duration timeout,
  required Future<LiveDeliveryTracking> Function() pollFallback,
}) {
  final controller = StreamController<LiveGpsPosition>();
  WebSocket? socket;
  var cancelled = false;

  Future<void> connect() async {
    final httpUri =
        Uri.parse('$baseUrl/v1/deliveries/${Uri.encodeComponent(deliveryId)}/tracking/ws');
    final wsScheme = httpUri.scheme == 'https' ? 'wss' : 'ws';
    final wsUri = httpUri.replace(scheme: wsScheme);

    try {
      socket = await WebSocket.connect(
        wsUri.toString(),
        headers: {HttpHeaders.authorizationHeader: 'Bearer $accessToken'},
      ).timeout(timeout);

      if (cancelled) {
        await socket?.close();
        return;
      }

      socket!.listen(
        (dynamic event) {
          if (event is! String || controller.isClosed) return;
          try {
            final decoded = jsonDecode(event);
            if (decoded is! Map<String, dynamic>) return;
            final type = decoded['type'];
            if (type == 'location_update' || type == 'snapshot') {
              final pos = decoded['position'];
              if (pos is Map<String, dynamic>) {
                controller.add(LiveGpsPosition.fromJson(pos));
              }
            } else if (type == 'delivery_closed') {
              controller.close();
            }
          } catch (_) {
            // Ignorer trame malformée
          }
        },
        onDone: () {
          if (!controller.isClosed) controller.close();
        },
        onError: (_) {
          if (!controller.isClosed) controller.close();
        },
      );
    } catch (_) {
      if (!controller.isClosed) controller.close();
    }
  }

  controller.onListen = connect;
  controller.onCancel = () async {
    cancelled = true;
    await socket?.close();
  };

  return controller.stream;
}
