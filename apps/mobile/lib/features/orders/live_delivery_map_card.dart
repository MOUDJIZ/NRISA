import 'dart:math' as math;

import 'package:flutter/cupertino.dart';

import '../../theme/nrisa_theme.dart';
import '../courier/courier_models.dart';
import 'delivery_address_models.dart';

/// Carte vectorielle légère du suivi GPS en direct (Étape 8.3).
/// Affiche le point vendeur, la destination client, la trace récente et le livreur en temps réel.
class LiveDeliveryMapCard extends StatelessWidget {
  const LiveDeliveryMapCard({
    super.key,
    required this.tracking,
    this.isLiveConnected = false,
  });

  final LiveDeliveryTracking tracking;
  final bool isLiveConnected;

  @override
  Widget build(BuildContext context) {
    final surface = CupertinoDynamicColor.resolve(NrisaTheme.surfaceElevated, context);
    final accent = CupertinoDynamicColor.resolve(NrisaTheme.accent, context);
    final success = CupertinoDynamicColor.resolve(NrisaTheme.success, context);
    final primaryText = CupertinoDynamicColor.resolve(NrisaTheme.textPrimary, context);
    final secondaryText = CupertinoDynamicColor.resolve(NrisaTheme.textSecondary, context);
    final separator = CupertinoDynamicColor.resolve(NrisaTheme.separator, context);
    final isDark = CupertinoTheme.brightnessOf(context) == Brightness.dark;

    final pos = tracking.position;

    return Container(
      key: const Key('nrisa_live_gps_card'),
      padding: const EdgeInsets.all(14),
      decoration: BoxDecoration(
        color: surface,
        borderRadius: BorderRadius.circular(NrisaTheme.radiusMd),
        border: Border.all(color: tracking.trackingActive ? accent : separator, width: 0.8),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Row(
            children: [
              Container(
                width: 8,
                height: 8,
                decoration: BoxDecoration(
                  shape: BoxShape.circle,
                  color: pos != null ? success : accent,
                ),
              ),
              const SizedBox(width: 8),
              Expanded(
                child: Text(
                  'SUIVI GPS EN DIRECT',
                  style: TextStyle(
                    fontSize: 11,
                    fontWeight: FontWeight.w700,
                    color: accent,
                    letterSpacing: 0.5,
                  ),
                ),
              ),
              Text(
                isLiveConnected ? 'Temps réel' : 'Actualisé',
                style: TextStyle(fontSize: 11, fontWeight: FontWeight.w600, color: secondaryText),
              ),
            ],
          ),
          const SizedBox(height: 10),
          ClipRRect(
            borderRadius: BorderRadius.circular(NrisaTheme.radiusSm),
            child: SizedBox(
              height: 170,
              width: double.infinity,
              child: CustomPaint(
                key: const Key('nrisa_live_gps_map_canvas'),
                painter: _LiveDeliveryMapPainter(
                  pickup: tracking.pickupLocation,
                  dropoff: tracking.dropoffLocation,
                  courier: pos?.coordinates,
                  trail: tracking.trail,
                  isDark: isDark,
                  accent: accent,
                  success: success,
                ),
              ),
            ),
          ),
          const SizedBox(height: 10),
          if (pos != null) ...[
            Row(
              children: [
                if (pos.etaMinutes != null)
                  Expanded(
                    child: Text(
                      pos.etaMinutes == 0
                          ? 'Arrivée imminente'
                          : 'Arrivée estimée : ~${pos.etaMinutes} min',
                      key: const Key('nrisa_live_gps_eta'),
                      style: TextStyle(
                        fontSize: 14,
                        fontWeight: FontWeight.w700,
                        color: primaryText,
                      ),
                    ),
                  ),
                if (pos.remainingDistanceKm != null)
                  Text(
                    '${pos.remainingDistanceKm!.toStringAsFixed(1)} km restants',
                    key: const Key('nrisa_live_gps_distance'),
                    style: TextStyle(fontSize: 13, fontWeight: FontWeight.w600, color: accent),
                  ),
              ],
            ),
            const SizedBox(height: 4),
            Text(
              'Position livreur : ${pos.coordinates.formatted}',
              style: TextStyle(fontSize: 12, color: secondaryText),
            ),
          ] else
            Text(
              'En attente du premier signal GPS du livreur…',
              style: TextStyle(fontSize: 13, color: secondaryText),
            ),
        ],
      ),
    );
  }
}

class _LiveDeliveryMapPainter extends CustomPainter {
  _LiveDeliveryMapPainter({
    required this.pickup,
    required this.dropoff,
    required this.courier,
    required this.trail,
    required this.isDark,
    required this.accent,
    required this.success,
  });

  final MapCoordinates pickup;
  final MapCoordinates dropoff;
  final MapCoordinates? courier;
  final List<MapCoordinates> trail;
  final bool isDark;
  final Color accent;
  final Color success;

  @override
  void paint(Canvas canvas, Size size) {
    final bgPaint = Paint()
      ..color = isDark ? const Color(0xFF1C232B) : const Color(0xFFEAF1F8);
    canvas.drawRect(Offset.zero & size, bgPaint);

    // Grille de fond discrète
    final gridPaint = Paint()
      ..color = (isDark ? CupertinoColors.white : CupertinoColors.black).withValues(alpha: 0.06)
      ..strokeWidth = 1;
    for (var i = 1; i < 6; i += 1) {
      final x = size.width * i / 6;
      canvas.drawLine(Offset(x, 0), Offset(x, size.height), gridPaint);
    }
    for (var i = 1; i < 4; i += 1) {
      final y = size.height * i / 4;
      canvas.drawLine(Offset(0, y), Offset(size.width, y), gridPaint);
    }

    final points = <MapCoordinates>[
      pickup,
      dropoff,
      ?courier,
      ...trail,
    ];

    var minLat = points.first.latitude;
    var maxLat = points.first.latitude;
    var minLng = points.first.longitude;
    var maxLng = points.first.longitude;
    for (final p in points) {
      minLat = math.min(minLat, p.latitude);
      maxLat = math.max(maxLat, p.latitude);
      minLng = math.min(minLng, p.longitude);
      maxLng = math.max(maxLng, p.longitude);
    }

    final latSpan = math.max(0.008, maxLat - minLat);
    final lngSpan = math.max(0.008, maxLng - minLng);
    const pad = 26.0;
    final w = math.max(1.0, size.width - pad * 2);
    final h = math.max(1.0, size.height - pad * 2);

    Offset project(MapCoordinates c) {
      final nx = (c.longitude - minLng) / lngSpan;
      final ny = 1.0 - (c.latitude - minLat) / latSpan;
      return Offset(pad + nx * w, pad + ny * h);
    }

    final pickupPt = project(pickup);
    final dropoffPt = project(dropoff);

    // Ligne directe vendeur -> destination
    final routePaint = Paint()
      ..color = accent.withValues(alpha: 0.28)
      ..strokeWidth = 2.5
      ..style = PaintingStyle.stroke;
    canvas.drawLine(pickupPt, dropoffPt, routePaint);

    // Trace GPS récente du livreur
    if (trail.length >= 2) {
      final path = Path();
      final first = project(trail.first);
      path.moveTo(first.dx, first.dy);
      for (var i = 1; i < trail.length; i += 1) {
        final pt = project(trail[i]);
        path.lineTo(pt.dx, pt.dy);
      }
      final trailPaint = Paint()
        ..color = accent
        ..strokeWidth = 3
        ..strokeCap = StrokeCap.round
        ..style = PaintingStyle.stroke;
      canvas.drawPath(path, trailPaint);
    }

    // Marqueur vendeur (gris/orange)
    canvas.drawCircle(pickupPt, 6, Paint()..color = const Color(0xFFFF9500));
    canvas.drawCircle(
      pickupPt,
      6,
      Paint()
        ..color = CupertinoColors.white
        ..strokeWidth = 2
        ..style = PaintingStyle.stroke,
    );

    // Marqueur destination client (vert)
    canvas.drawCircle(dropoffPt, 7, Paint()..color = success);
    canvas.drawCircle(
      dropoffPt,
      7,
      Paint()
        ..color = CupertinoColors.white
        ..strokeWidth = 2
        ..style = PaintingStyle.stroke,
    );

    // Marqueur livreur en direct (halo + point bleu)
    if (courier != null) {
      final courierPt = project(courier!);
      canvas.drawCircle(courierPt, 14, Paint()..color = accent.withValues(alpha: 0.22));
      canvas.drawCircle(courierPt, 8, Paint()..color = accent);
      canvas.drawCircle(
        courierPt,
        8,
        Paint()
          ..color = CupertinoColors.white
          ..strokeWidth = 2.5
          ..style = PaintingStyle.stroke,
      );
    }
  }

  @override
  bool shouldRepaint(covariant _LiveDeliveryMapPainter oldDelegate) {
    return oldDelegate.courier != courier ||
        oldDelegate.trail.length != trail.length ||
        oldDelegate.isDark != isDark;
  }
}
