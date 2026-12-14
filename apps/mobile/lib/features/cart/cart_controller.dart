import 'package:flutter/cupertino.dart';

import '../auth/auth_controller.dart';
import '../auth/auth_models.dart';
import 'cart_api_client.dart';
import 'cart_models.dart';

class CartController extends ChangeNotifier {
  CartController({
    required this.authController,
    CartApiClient? apiClient,
  })  : apiClient = apiClient ?? HttpCartApiClient(),
        _lastAuthMode = authController.mode {
    authController.addListener(_handleAuthChanged);
    if (authController.mode == AuthMode.authenticated) {
      Future.microtask(refresh);
    }
  }

  final AuthController authController;
  final CartApiClient apiClient;

  CartView _cart = CartView.empty;
  bool _isLoading = false;
  bool _isMutating = false;
  String? _errorMessage;
  String? _selectedAddressId;
  bool _disposed = false;
  AuthMode _lastAuthMode;

  CartView get cart => _cart;
  List<CartItem> get items => _cart.items;
  CartSummary get summary => _cart.summary;
  int get totalQuantity => _cart.summary.totalQuantity;
  int get distinctDocumentsCount => _cart.summary.distinctDocumentsCount;
  bool get isEmpty => _cart.items.isEmpty;
  bool get isLoading => _isLoading;
  bool get isMutating => _isMutating;
  String? get errorMessage => _errorMessage;
  String? get selectedAddressId => _selectedAddressId ?? _cart.deliveryAddressId;

  int quantityForDocument(String documentId) {
    for (final item in _cart.items) {
      if (item.documentId == documentId) return item.quantity;
    }
    return 0;
  }

  void _safeNotify() {
    if (!_disposed) {
      notifyListeners();
    }
  }

  void _handleAuthChanged() {
    final mode = authController.mode;
    if (mode == _lastAuthMode) return;
    _lastAuthMode = mode;

    if (mode == AuthMode.authenticated) {
      refresh();
    } else {
      _cart = CartView.empty;
      _selectedAddressId = null;
      _errorMessage = null;
      _isLoading = false;
      _isMutating = false;
      _safeNotify();
    }
  }

  Future<void> refresh({String? deliveryAddressId}) async {
    if (authController.mode != AuthMode.authenticated) {
      _cart = CartView.empty;
      _safeNotify();
      return;
    }
    if (deliveryAddressId != null) {
      _selectedAddressId = deliveryAddressId;
    }

    _isLoading = true;
    _errorMessage = null;
    _safeNotify();

    try {
      final fetched = await authController.runAuthenticated(
        (token) => apiClient.fetchCart(
          accessToken: token,
          deliveryAddressId: _selectedAddressId,
        ),
      );
      if (_disposed) return;
      _cart = fetched;
      _errorMessage = null;
    } on AuthApiException catch (e) {
      if (_disposed) return;
      _errorMessage = e.message;
    } catch (_) {
      if (_disposed) return;
      _errorMessage = 'Impossible de charger votre panier.';
    } finally {
      if (!_disposed) {
        _isLoading = false;
        _safeNotify();
      }
    }
  }

  Future<CartView> addOrIncrementItem({
    required String documentId,
    int delta = 1,
    int maxStock = 20,
  }) async {
    final current = quantityForDocument(documentId);
    final limit = maxStock.clamp(1, 20);
    final nextQty = (current + delta).clamp(1, limit);
    return setItemQuantity(documentId: documentId, quantity: nextQty);
  }

  Future<CartView> setItemQuantity({
    required String documentId,
    required int quantity,
  }) async {
    if (quantity <= 0) {
      return removeItem(documentId);
    }

    _isMutating = true;
    _errorMessage = null;
    _safeNotify();

    try {
      final updated = await authController.runAuthenticated(
        (token) => apiClient.upsertItem(
          accessToken: token,
          documentId: documentId,
          quantity: quantity,
        ),
      );
      if (!_disposed) {
        _cart = updated;
        _errorMessage = null;
      }
      return updated;
    } on AuthApiException catch (e) {
      if (!_disposed) {
        _errorMessage = e.message;
      }
      rethrow;
    } finally {
      if (!_disposed) {
        _isMutating = false;
        _safeNotify();
      }
    }
  }

  Future<CartView> removeItem(String documentId) async {
    _isMutating = true;
    _errorMessage = null;
    _safeNotify();

    try {
      final updated = await authController.runAuthenticated(
        (token) => apiClient.removeItem(
          accessToken: token,
          documentId: documentId,
        ),
      );
      if (!_disposed) {
        _cart = updated;
        _errorMessage = null;
      }
      return updated;
    } on AuthApiException catch (e) {
      if (!_disposed) {
        _errorMessage = e.message;
      }
      rethrow;
    } finally {
      if (!_disposed) {
        _isMutating = false;
        _safeNotify();
      }
    }
  }

  Future<CartView> clear() async {
    _isMutating = true;
    _errorMessage = null;
    _safeNotify();

    try {
      final updated = await authController.runAuthenticated(
        (token) => apiClient.clearCart(accessToken: token),
      );
      if (!_disposed) {
        _cart = updated;
        _errorMessage = null;
      }
      return updated;
    } on AuthApiException catch (e) {
      if (!_disposed) {
        _errorMessage = e.message;
      }
      rethrow;
    } finally {
      if (!_disposed) {
        _isMutating = false;
        _safeNotify();
      }
    }
  }

  Future<CartCheckoutResult> checkout({
    required String paymentMethod,
    required String deliveryAddressId,
    String? pin,
    String? phone,
  }) async {
    _isMutating = true;
    _errorMessage = null;
    _safeNotify();

    final idemKey = 'cart_${DateTime.now().microsecondsSinceEpoch}';
    try {
      final result = await authController.runAuthenticated(
        (token) => apiClient.checkout(
          accessToken: token,
          paymentMethod: paymentMethod,
          deliveryAddressId: deliveryAddressId,
          idempotencyKey: idemKey,
          pin: pin,
          phone: phone,
        ),
      );
      if (!_disposed) {
        _cart = result.cart;
        _errorMessage = null;
      }
      return result;
    } on AuthApiException catch (e) {
      if (!_disposed) {
        _errorMessage = e.message;
      }
      rethrow;
    } finally {
      if (!_disposed) {
        _isMutating = false;
        _safeNotify();
      }
    }
  }

  @override
  void dispose() {
    _disposed = true;
    authController.removeListener(_handleAuthChanged);
    super.dispose();
  }
}

class NrisaCartScope extends InheritedNotifier<CartController> {
  const NrisaCartScope({
    super.key,
    required CartController controller,
    required super.child,
  }) : super(notifier: controller);

  static CartController? maybeOf(BuildContext context) {
    final scope = context.dependOnInheritedWidgetOfExactType<NrisaCartScope>();
    return scope?.notifier;
  }
}
