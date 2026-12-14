import 'dart:math' as math;

import 'package:flutter/cupertino.dart';

import 'reader_models.dart';

/// Filigrane discret répété en diagonale sur chaque page du lecteur intégré.
/// Non interactif (`IgnorePointer`) et impossible à désactiver.
class ReaderWatermarkOverlay extends StatelessWidget {
  const ReaderWatermarkOverlay({
    super.key,
    required this.watermark,
    required this.pageNumber,
    required this.totalPages,
    this.darkSurface = false,
  });

  final ReaderWatermark watermark;
  final int pageNumber;
  final int totalPages;
  final bool darkSurface;

  String get _primaryLine => watermark.text;

  String get _secondaryLine => 'NRISA · Lecture protégée · p.$pageNumber/$totalPages';

  @override
  Widget build(BuildContext context) {
    final baseColor = darkSurface ? CupertinoColors.white : CupertinoColors.black;
    final tileColor = baseColor.withValues(alpha: darkSurface ? 0.11 : 0.085);
    final badgeColor = baseColor.withValues(alpha: darkSurface ? 0.34 : 0.30);

    return IgnorePointer(
      child: Semantics(
        label: 'Filigrane de lecture protégée : $_primaryLine',
        child: Stack(
          fit: StackFit.expand,
          children: [
            RepaintBoundary(
              child: CustomPaint(
                painter: _DiagonalWatermarkPainter(
                  primaryText: _primaryLine,
                  secondaryText: _secondaryLine,
                  color: tileColor,
                ),
              ),
            ),
            Positioned(
              left: 12,
              right: 12,
              bottom: 10,
              child: Align(
                alignment: Alignment.bottomRight,
                child: Text(
                  _primaryLine,
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis,
                  style: TextStyle(
                    fontSize: 10,
                    fontWeight: FontWeight.w500,
                    letterSpacing: 0.2,
                    color: badgeColor,
                  ),
                ),
              ),
            ),
          ],
        ),
      ),
    );
  }
}

class _DiagonalWatermarkPainter extends CustomPainter {
  _DiagonalWatermarkPainter({
    required this.primaryText,
    required this.secondaryText,
    required this.color,
  });

  final String primaryText;
  final String secondaryText;
  final Color color;

  @override
  void paint(Canvas canvas, Size size) {
    if (size.isEmpty) return;

    final primaryPainter = TextPainter(
      text: TextSpan(
        text: primaryText,
        style: TextStyle(
          fontSize: 12,
          fontWeight: FontWeight.w600,
          letterSpacing: 0.4,
          color: color,
        ),
      ),
      textDirection: TextDirection.ltr,
      maxLines: 1,
    )..layout(maxWidth: 320);

    final secondaryPainter = TextPainter(
      text: TextSpan(
        text: secondaryText,
        style: TextStyle(
          fontSize: 10,
          fontWeight: FontWeight.w400,
          letterSpacing: 0.3,
          color: color,
        ),
      ),
      textDirection: TextDirection.ltr,
      maxLines: 1,
    )..layout(maxWidth: 320);

    final stepX = math.max(primaryPainter.width + 64, 220.0);
    const stepY = 128.0;
    final diagonal = math.sqrt(size.width * size.width + size.height * size.height);

    canvas.save();
    canvas.clipRect(Offset.zero & size);
    canvas.translate(size.width / 2, size.height / 2);
    canvas.rotate(-28 * math.pi / 180);
    canvas.translate(-diagonal / 2, -diagonal / 2);

    var rowIndex = 0;
    for (double y = -stepY; y < diagonal + stepY; y += stepY) {
      final offsetX = (rowIndex.isOdd ? stepX / 2 : 0.0);
      for (double x = -stepX; x < diagonal + stepX; x += stepX) {
        final origin = Offset(x + offsetX, y);
        primaryPainter.paint(canvas, origin);
        secondaryPainter.paint(canvas, Offset(origin.dx, origin.dy + primaryPainter.height + 4));
      }
      rowIndex += 1;
    }

    canvas.restore();
  }

  @override
  bool shouldRepaint(covariant _DiagonalWatermarkPainter oldDelegate) {
    return oldDelegate.primaryText != primaryText ||
        oldDelegate.secondaryText != secondaryText ||
        oldDelegate.color != color;
  }
}
