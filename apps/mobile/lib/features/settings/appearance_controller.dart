import 'package:flutter/cupertino.dart';

import 'user_settings_models.dart';

class AppearanceController extends ChangeNotifier {
  AppearanceController({AppearanceMode initialMode = AppearanceMode.system})
      : _mode = initialMode;

  AppearanceMode _mode;

  AppearanceMode get mode => _mode;

  Brightness? get brightness => switch (_mode) {
        AppearanceMode.system => null,
        AppearanceMode.light => Brightness.light,
        AppearanceMode.dark => Brightness.dark,
      };

  void setMode(AppearanceMode nextMode) {
    if (_mode == nextMode) return;
    _mode = nextMode;
    notifyListeners();
  }

  void resetToSystem() {
    setMode(AppearanceMode.system);
  }
}
