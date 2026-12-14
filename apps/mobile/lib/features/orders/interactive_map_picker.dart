import 'dart:math' as math;

import 'package:flutter/cupertino.dart';

import '../../theme/nrisa_theme.dart';
import 'delivery_address_models.dart';

/// Carte interactive sobre conforme aux Apple Human Interface Guidelines :
/// - Toucher ou faire glisser pour placer précisément le repère de livraison.
/// - Zoom (+/-), bouton « Ma position » GPS et raccourcis par quartier.
/// - Compatible mode clair, mode sombre, faible connexion et tests automatisés.
class InteractiveMapPicker extends StatefulWidget {
  const InteractiveMapPicker({
    super.key,
    required this.coordinates,
    required this.onCoordinatesChanged,
    this.presetZones = const [],
    this.onLocateMe,
    this.isLocating = false,
    this.height = 240,
  });

  final MapCoordinates coordinates;
  final ValueChanged<MapCoordinates> onCoordinatesChanged;
  final List<MapPresetZone> presetZones;
  final VoidCallback? onLocateMe;
  final bool isLocating;
  final double height;

  @override
  State<InteractiveMapPicker> createState() => _InteractiveMapPickerState();
}

class _InteractiveMapPickerState extends State<InteractiveMapPicker> {
  // Étendue visible en degrés (diminue quand on zoome)
  double _zoomLevel = 13.0;
  static const double _minZoom = 10.0;
  static const double _maxZoom = 17.0;

  double get _degreesSpan => 0.12 / math.pow(2.0, _zoomLevel - 13.0);

  void _zoomIn() {
    setState(() {
      _zoomLevel = (_zoomLevel + 1.0).clamp(_minZoom, _maxZoom);
    });
  }

  void _zoomOut() {
    setState(() {
      _zoomLevel = (_zoomLevel - 1.0).clamp(_minZoom, _maxZoom);
    });
  }

  void _handleTap(TapUpDetails details, Size size) {
    if (size.width <= 0 || size.height <= 0) return;
    final dxRatio = (details.localPosition.dx / size.width) - 0.5;
    final dyRatio = 0.5 - (details.localPosition.dy / size.height);
    final nextLat = (widget.coordinates.latitude + dyRatio * _degreesSpan).clamp(-89.9, 89.9);
    final nextLng =
        (widget.coordinates.longitude + dxRatio * _degreesSpan * (size.width / size.height))
            .clamp(-179.9, 179.9);

    widget.onCoordinatesChanged(
      MapCoordinates(
        latitude: double.parse(nextLat.toStringAsFixed(6)),
        longitude: double.parse(nextLng.toStringAsFixed(6)),
      ),
    );
  }

  void _handlePanUpdate(DragUpdateDetails details, Size size) {
    if (size.width <= 0 || size.height <= 0) return;
    final aspect = size.width / size.height;
    final dLng = -(details.delta.dx / size.width) * _degreesSpan * aspect;
    final dLat = (details.delta.dy / size.height) * _degreesSpan;

    final nextLat = (widget.coordinates.latitude + dLat).clamp(-89.9, 89.9);
    final nextLng = (widget.coordinates.longitude + dLng).clamp(-179.9, 179.9);

    widget.onCoordinatesChanged(
      MapCoordinates(
        latitude: double.parse(nextLat.toStringAsFixed(6)),
        longitude: double.parse(nextLng.toStringAsFixed(6)),
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    final isDark = CupertinoTheme.brightnessOf(context) == Brightness.dark;
    final accent = CupertinoDynamicColor.resolve(NrisaTheme.accent, context);
    final surface = CupertinoDynamicColor.resolve(NrisaTheme.surfaceElevated, context);
    final primaryText = CupertinoDynamicColor.resolve(NrisaTheme.textPrimary, context);
    final secondaryText = CupertinoDynamicColor.resolve(NrisaTheme.textSecondary, context);
    final separator = CupertinoDynamicColor.resolve(NrisaTheme.separator, context);

    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        ClipRRect(
          borderRadius: BorderRadius.circular(NrisaTheme.radiusMd),
          child: Container(
            height: widget.height,
            decoration: BoxDecoration(
              border: Border.all(color: separator, width: 0.75),
              borderRadius: BorderRadius.circular(NrisaTheme.radiusMd),
            ),
            child: LayoutBuilder(
              builder: (context, constraints) {
                final size = Size(constraints.maxWidth, constraints.maxHeight);
                return Stack(
                  children: [
                    Positioned.fill(
                      child: Semantics(
                        label:
                            'Carte de sélection de position de livraison. Touchez ou glissez pour déplacer le repère. Position actuelle : ${widget.coordinates.formatted}',
                        child: GestureDetector(
                          key: const Key('nrisa_interactive_map_canvas'),
                          behavior: HitTestBehavior.opaque,
                          onTapUp: (details) => _handleTap(details, size),
                          onPanUpdate: (details) => _handlePanUpdate(details, size),
                          child: CustomPaint(
                            painter: _CupertinoMapGridPainter(
                              center: widget.coordinates,
                              degreesSpan: _degreesSpan,
                              presetZones: widget.presetZones,
                              isDark: isDark,
                              accentColor: accent,
                            ),
                          ),
                        ),
                      ),
                    ),
                    // Repère central de livraison
                    IgnorePointer(
                      child: Center(
                        child: Column(
                          mainAxisSize: MainAxisSize.min,
                          children: [
                            Container(
                              padding: const EdgeInsets.all(6),
                              decoration: BoxDecoration(
                                color: accent,
                                shape: BoxShape.circle,
                                boxShadow: [
                                  BoxShadow(
                                    color: accent.withValues(alpha: 0.35),
                                    blurRadius: 10,
                                    offset: const Offset(0, 4),
                                  ),
                                ],
                              ),
                              child: const Icon(
                                CupertinoIcons.location_solid,
                                color: CupertinoColors.white,
                                size: 20,
                              ),
                            ),
                            Container(
                              width: 3,
                              height: 10,
                              decoration: BoxDecoration(
                                color: accent,
                                borderRadius: BorderRadius.circular(2),
                              ),
                            ),
                            Container(
                              width: 10,
                              height: 4,
                              decoration: BoxDecoration(
                                color: CupertinoColors.black.withValues(alpha: 0.25),
                                borderRadius: BorderRadius.circular(4),
                              ),
                            ),
                          ],
                        ),
                      ),
                    ),
                    // Badge coordonnées en haut à gauche
                    Positioned(
                      left: 10,
                      top: 10,
                      child: Container(
                        padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 6),
                        decoration: BoxDecoration(
                          color: surface.withValues(alpha: 0.94),
                          borderRadius: BorderRadius.circular(8),
                          border: Border.all(color: separator, width: 0.5),
                        ),
                        child: Text(
                          widget.coordinates.formatted,
                          key: const Key('nrisa_map_coords_badge'),
                          style: TextStyle(
                            fontSize: 12,
                            fontWeight: FontWeight.w600,
                            color: primaryText,
                          ),
                        ),
                      ),
                    ),
                    // Contrôles de zoom et GPS à droite (cibles >= 44pt)
                    Positioned(
                      right: 10,
                      bottom: 10,
                      child: Column(
                        mainAxisSize: MainAxisSize.min,
                        children: [
                          if (widget.onLocateMe != null) ...[
                            _MapControlButton(
                              key: const Key('nrisa_map_locate_btn'),
                              semanticLabel: 'Utiliser ma position GPS',
                              backgroundColor: surface,
                              borderColor: separator,
                              onPressed: widget.isLocating ? null : widget.onLocateMe,
                              child: widget.isLocating
                                  ? const CupertinoActivityIndicator(radius: 9)
                                  : Icon(
                                      CupertinoIcons.location,
                                      size: 20,
                                      color: accent,
                                    ),
                            ),
                            const SizedBox(height: 8),
                          ],
                          _MapControlButton(
                            key: const Key('nrisa_map_zoom_in_btn'),
                            semanticLabel: 'Zoomer sur la carte',
                            backgroundColor: surface,
                            borderColor: separator,
                            onPressed: _zoomLevel < _maxZoom ? _zoomIn : null,
                            child: Icon(CupertinoIcons.plus, size: 18, color: primaryText),
                          ),
                          const SizedBox(height: 6),
                          _MapControlButton(
                            key: const Key('nrisa_map_zoom_out_btn'),
                            semanticLabel: 'Dézoomer sur la carte',
                            backgroundColor: surface,
                            borderColor: separator,
                            onPressed: _zoomLevel > _minZoom ? _zoomOut : null,
                            child: Icon(CupertinoIcons.minus, size: 18, color: primaryText),
                          ),
                        ],
                      ),
                    ),
                  ],
                );
              },
            ),
          ),
        ),
        const SizedBox(height: 8),
        Text(
          'Touchez ou faites glisser la carte pour ajuster précisément le point de livraison.',
          style: TextStyle(fontSize: 12, color: secondaryText),
        ),
        if (widget.presetZones.isNotEmpty) ...[
          const SizedBox(height: 10),
          SizedBox(
            height: 38,
            child: ListView.separated(
              scrollDirection: Axis.horizontal,
              itemCount: widget.presetZones.length,
              separatorBuilder: (_, _) => const SizedBox(width: 8),
              itemBuilder: (context, index) {
                final zone = widget.presetZones[index];
                return CupertinoButton(
                  padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 6),
                  minimumSize: const Size(NrisaTheme.minTouchTarget, 36),
                  color: surface,
                  borderRadius: BorderRadius.circular(18),
                  onPressed: () => widget.onCoordinatesChanged(zone.coordinates),
                  child: Text(
                    zone.name,
                    style: TextStyle(
                      fontSize: 13,
                      fontWeight: FontWeight.w500,
                      color: primaryText,
                    ),
                  ),
                );
              },
            ),
          ),
        ],
      ],
    );
  }
}

class _MapControlButton extends StatelessWidget {
  const _MapControlButton({
    super.key,
    required this.semanticLabel,
    required this.backgroundColor,
    required this.borderColor,
    required this.onPressed,
    required this.child,
  });

  final String semanticLabel;
  final Color backgroundColor;
  final Color borderColor;
  final VoidCallback? onPressed;
  final Widget child;

  @override
  Widget build(BuildContext context) {
    return Semantics(
      button: true,
      label: semanticLabel,
      child: Container(
        width: NrisaTheme.minTouchTarget,
        height: NrisaTheme.minTouchTarget,
        decoration: BoxDecoration(
          color: backgroundColor.withValues(alpha: 0.96),
          borderRadius: BorderRadius.circular(10),
          border: Border.all(color: borderColor, width: 0.6),
        ),
        child: CupertinoButton(
          padding: EdgeInsets.zero,
          minimumSize: const Size(NrisaTheme.minTouchTarget, NrisaTheme.minTouchTarget),
          onPressed: onPressed,
          child: child,
        ),
      ),
    );
  }
}

class _CupertinoMapGridPainter extends CustomPainter {
  const _CupertinoMapGridPainter({
    required this.center,
    required this.degreesSpan,
    required this.presetZones,
    required this.isDark,
    required this.accentColor,
  });

  final MapCoordinates center;
  final double degreesSpan;
  final List<MapPresetZone> presetZones;
  final bool isDark;
  final Color accentColor;

  @override
  void paint(Canvas canvas, Size size) {
    final bgPaint = Paint()
      ..color = isDark ? const Color(0xFF1C232B) : const Color(0xFFEDF2F7);
    canvas.drawRect(Offset.zero & size, bgPaint);

    final aspect = size.width / math.max(1.0, size.height);
    final latSpan = degreesSpan;
    final lngSpan = degreesSpan * aspect;

    final step = degreesSpan / 4.0;
    final minorGridPaint = Paint()
      ..color = isDark ? const Color(0xFF28323D) : const Color(0xFFDDE5EE)
      ..strokeWidth = 1.0;
    final majorRoadPaint = Paint()
      ..color = isDark ? const Color(0xFF354251) : const Color(0xFFFFFFFF)
      ..strokeWidth = 3.0;

    final minLat = center.latitude - latSpan / 2;
    final maxLat = center.latitude + latSpan / 2;
    final minLng = center.longitude - lngSpan / 2;
    final maxLng = center.longitude + lngSpan / 2;

    double toX(double lng) => ((lng - minLng) / lngSpan) * size.width;
    double toY(double lat) => ((maxLat - lat) / latSpan) * size.height;

    final firstLat = (minLat / step).floor() * step;
    int lineIdx = 0;
    for (double lat = firstLat; lat <= maxLat + step; lat += step) {
      final y = toY(lat);
      canvas.drawLine(
        Offset(0, y),
        Offset(size.width, y),
        lineIdx % 2 == 0 ? majorRoadPaint : minorGridPaint,
      );
      lineIdx += 1;
    }

    final firstLng = (minLng / step).floor() * step;
    lineIdx = 0;
    for (double lng = firstLng; lng <= maxLng + step; lng += step) {
      final x = toX(lng);
      canvas.drawLine(
        Offset(x, 0),
        Offset(x, size.height),
        lineIdx % 2 == 0 ? majorRoadPaint : minorGridPaint,
      );
      lineIdx += 1;
    }

    // Marqueurs discrets des zones de référence visibles
    final dotPaint = Paint()..color = accentColor.withValues(alpha: 0.45);
    for (final zone in presetZones) {
      final x = toX(zone.longitude);
      final y = toY(zone.latitude);
      if (x >= -10 && x <= size.width + 10 && y >= -10 && y <= size.height + 10) {
        canvas.drawCircle(Offset(x, y), 4.5, dotPaint);
      }
    }
  }

  @override
  bool shouldRepaint(covariant _CupertinoMapGridPainter oldDelegate) {
    return oldDelegate.center.latitude != center.latitude ||
        oldDelegate.center.longitude != center.longitude ||
        oldDelegate.degreesSpan != degreesSpan ||
        oldDelegate.isDark != isDark;
  }
}
