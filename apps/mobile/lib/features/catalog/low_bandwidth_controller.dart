import 'package:flutter/foundation.dart';

class LowBandwidthController extends ChangeNotifier {
  LowBandwidthController({
    bool initialEnabled = false,
    this.slowRequestThreshold = const Duration(milliseconds: 2500),
  }) : _enabled = initialEnabled;

  final Duration slowRequestThreshold;

  bool _enabled;
  bool _slowNetworkSuggested = false;
  bool _suggestionDismissed = false;

  bool get enabled => _enabled;
  bool get slowNetworkSuggested => _slowNetworkSuggested && !_enabled && !_suggestionDismissed;
  int get defaultPageSize => _enabled ? 10 : 20;
  bool get deferCoverImages => _enabled;
  bool get useCompactResponses => _enabled;

  void setEnabled(bool value) {
    if (_enabled == value) return;
    _enabled = value;
    if (value) {
      _slowNetworkSuggested = false;
    }
    notifyListeners();
  }

  void reportRequestDuration(Duration duration) {
    if (_enabled || _suggestionDismissed) return;
    if (duration >= slowRequestThreshold && !_slowNetworkSuggested) {
      _slowNetworkSuggested = true;
      notifyListeners();
    }
  }

  void reportNetworkTimeout() {
    if (_enabled || _suggestionDismissed) return;
    if (!_slowNetworkSuggested) {
      _slowNetworkSuggested = true;
      notifyListeners();
    }
  }

  void dismissSuggestion() {
    if (_suggestionDismissed) return;
    _suggestionDismissed = true;
    _slowNetworkSuggested = false;
    notifyListeners();
  }
}
