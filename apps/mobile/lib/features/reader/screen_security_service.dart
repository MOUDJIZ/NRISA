import 'dart:async';

import 'package:flutter/services.dart';

abstract class ScreenSecurityService {
  Future<bool> enableProtection();

  Future<void> disableProtection();

  Future<bool> isScreenCaptured();

  Stream<bool> get onScreenCaptureChanged;

  Stream<void> get onScreenshotDetected;
}

class MethodChannelScreenSecurityService implements ScreenSecurityService {
  MethodChannelScreenSecurityService({
    MethodChannel? channel,
  }) : _channel = channel ?? const MethodChannel('app.nrisa.mobile/screen_security') {
    _channel.setMethodCallHandler(_handleNativeCallback);
  }

  final MethodChannel _channel;
  final StreamController<bool> _captureController = StreamController<bool>.broadcast();
  final StreamController<void> _screenshotController = StreamController<void>.broadcast();

  Future<dynamic> _handleNativeCallback(MethodCall call) async {
    switch (call.method) {
      case 'onScreenCaptureChanged':
        final args = call.arguments;
        if (args is Map && args['captured'] is bool) {
          _captureController.add(args['captured'] as bool);
        }
      case 'onScreenshotDetected':
        _screenshotController.add(null);
    }
    return null;
  }

  @override
  Future<bool> enableProtection() async {
    try {
      final result = await _channel.invokeMethod<bool>('enableSecureScreen');
      return result ?? false;
    } on MissingPluginException {
      return false;
    } on PlatformException {
      return false;
    }
  }

  @override
  Future<void> disableProtection() async {
    try {
      await _channel.invokeMethod<void>('disableSecureScreen');
    } on MissingPluginException {
      // Plateforme non mobile (tests ou desktop)
    } on PlatformException {
      // Ignore les erreurs transitoires à la fermeture
    }
  }

  @override
  Future<bool> isScreenCaptured() async {
    try {
      final result = await _channel.invokeMethod<bool>('isScreenCaptured');
      return result ?? false;
    } on MissingPluginException {
      return false;
    } on PlatformException {
      return false;
    }
  }

  @override
  Stream<bool> get onScreenCaptureChanged => _captureController.stream;

  @override
  Stream<void> get onScreenshotDetected => _screenshotController.stream;
}
