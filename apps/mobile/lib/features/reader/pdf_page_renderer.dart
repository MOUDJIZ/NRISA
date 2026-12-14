import 'dart:convert';

import 'package:flutter/services.dart';

import 'reader_models.dart';

abstract class PdfDocumentHandle {
  int get pageCount;

  Future<RenderedPdfPage> renderPage(int pageIndex, {int targetWidth = 1080});

  Future<void> close();
}

abstract class PdfPageRenderer {
  Future<PdfDocumentHandle> open(Uint8List pdfBytes, {int? expectedPageCount});
}

class MethodChannelPdfPageRenderer implements PdfPageRenderer {
  MethodChannelPdfPageRenderer({
    MethodChannel? channel,
  }) : _channel = channel ?? const MethodChannel('app.nrisa.mobile/pdf_renderer');

  final MethodChannel _channel;

  @override
  Future<PdfDocumentHandle> open(Uint8List pdfBytes, {int? expectedPageCount}) async {
    if (pdfBytes.isEmpty) {
      throw const FormatException('Le contenu PDF est vide.');
    }

    try {
      final response = await _channel.invokeMethod<Map<dynamic, dynamic>>(
        'openDocument',
        <String, dynamic>{'bytes': pdfBytes},
      );
      final handle = response?['handle'] as String?;
      final pageCount = (response?['pageCount'] as num?)?.toInt() ?? 0;
      if (handle != null && pageCount > 0) {
        return _NativePdfDocumentHandle(
          _channel,
          handle,
          pageCount,
        );
      }
    } on MissingPluginException {
      // Fallback en mémoire pour les environnements non mobiles (ex. aperçu desktop)
    }

    return _InMemoryFallbackPdfDocumentHandle(
      pdfBytes: pdfBytes,
      expectedPageCount: expectedPageCount,
    );
  }
}

class _NativePdfDocumentHandle implements PdfDocumentHandle {
  _NativePdfDocumentHandle(
    this._channel,
    this._handle,
    this.pageCount,
  );

  final MethodChannel _channel;
  final String _handle;
  bool _closed = false;

  @override
  final int pageCount;

  @override
  Future<RenderedPdfPage> renderPage(int pageIndex, {int targetWidth = 1080}) async {
    if (_closed) {
      throw StateError('Le document PDF a été fermé.');
    }
    final response = await _channel.invokeMethod<Map<dynamic, dynamic>>(
      'renderPage',
      <String, dynamic>{
        'handle': _handle,
        'pageIndex': pageIndex,
        'targetWidth': targetWidth,
      },
    );
    final pngBytes = response?['pngBytes'] as Uint8List?;
    final width = (response?['width'] as num?)?.toInt() ?? targetWidth;
    final height = (response?['height'] as num?)?.toInt() ?? (targetWidth * 1.414).round();
    if (pngBytes == null || pngBytes.isEmpty) {
      throw StateError('Rendu de page vide.');
    }
    return RenderedPdfPage(
      pageIndex: pageIndex,
      width: width,
      height: height,
      pngBytes: pngBytes,
    );
  }

  @override
  Future<void> close() async {
    if (_closed) return;
    _closed = true;
    try {
      await _channel.invokeMethod<void>(
        'closeDocument',
        <String, dynamic>{'handle': _handle},
      );
    } on MissingPluginException {
      // Ignore
    } on PlatformException {
      // Ignore
    }
  }
}

class _InMemoryFallbackPdfDocumentHandle implements PdfDocumentHandle {
  _InMemoryFallbackPdfDocumentHandle({
    required Uint8List pdfBytes,
    int? expectedPageCount,
  }) : pageCount = _resolvePageCount(pdfBytes, expectedPageCount);

  @override
  final int pageCount;

  static int _resolvePageCount(Uint8List bytes, int? expectedPageCount) {
    if (expectedPageCount != null && expectedPageCount > 0) {
      return expectedPageCount;
    }
    final latin = latin1.decode(bytes, allowInvalid: true);
    final matches = RegExp(r'/Type\s*/Page\b(?!s)').allMatches(latin).length;
    return matches > 0 ? matches : 1;
  }

  @override
  Future<RenderedPdfPage> renderPage(int pageIndex, {int targetWidth = 1080}) async {
    return RenderedPdfPage(
      pageIndex: pageIndex,
      width: targetWidth,
      height: (targetWidth * 1.414).round(),
      fallbackText: 'Page ${pageIndex + 1} sur $pageCount — Rendu natif PDF disponible sur Android et iOS.',
    );
  }

  @override
  Future<void> close() async {}
}
