class CartItem {
  const CartItem({
    required this.id,
    required this.documentId,
    required this.title,
    required this.sellerId,
    required this.sellerName,
    required this.categoryName,
    required this.hasCover,
    this.coverUrl,
    required this.unitPrice,
    required this.currency,
    required this.countryCode,
    required this.quantity,
    required this.lineSubtotal,
    required this.estimatedLineDeliveryFee,
    required this.stockQuantity,
    required this.available,
    this.unavailableReason,
    required this.updatedAt,
  });

  factory CartItem.fromJson(Map<String, dynamic> json) {
    return CartItem(
      id: (json['id'] as String?) ?? '',
      documentId: (json['documentId'] as String?) ?? '',
      title: (json['title'] as String?) ?? '',
      sellerId: (json['sellerId'] as String?) ?? '',
      sellerName: (json['sellerName'] as String?) ?? 'Vendeur NRISA',
      categoryName: (json['categoryName'] as String?) ?? '',
      hasCover: json['hasCover'] == true,
      coverUrl: json['coverUrl'] as String?,
      unitPrice: (json['unitPrice'] as num?)?.toInt() ?? 0,
      currency: (json['currency'] as String?) ?? 'XOF',
      countryCode: (json['countryCode'] as String?) ?? 'BF',
      quantity: (json['quantity'] as num?)?.toInt() ?? 1,
      lineSubtotal: (json['lineSubtotal'] as num?)?.toInt() ?? 0,
      estimatedLineDeliveryFee: (json['estimatedLineDeliveryFee'] as num?)?.toInt() ?? 0,
      stockQuantity: (json['stockQuantity'] as num?)?.toInt() ?? 0,
      available: json['available'] != false,
      unavailableReason: json['unavailableReason'] as String?,
      updatedAt: (json['updatedAt'] as String?) ?? '',
    );
  }

  final String id;
  final String documentId;
  final String title;
  final String sellerId;
  final String sellerName;
  final String categoryName;
  final bool hasCover;
  final String? coverUrl;
  final int unitPrice;
  final String currency;
  final String countryCode;
  final int quantity;
  final int lineSubtotal;
  final int estimatedLineDeliveryFee;
  final int stockQuantity;
  final bool available;
  final String? unavailableReason;
  final String updatedAt;
}

class CartPaymentMethodOption {
  const CartPaymentMethodOption({
    required this.method,
    required this.enabled,
    required this.feePercent,
    required this.feeAmount,
    required this.totalCharged,
  });

  factory CartPaymentMethodOption.fromJson(Map<String, dynamic> json) {
    return CartPaymentMethodOption(
      method: (json['method'] as String?) ?? 'wallet',
      enabled: json['enabled'] == true,
      feePercent: (json['feePercent'] as num?)?.toDouble() ?? 0.0,
      feeAmount: (json['feeAmount'] as num?)?.toInt() ?? 0,
      totalCharged: (json['totalCharged'] as num?)?.toInt() ?? 0,
    );
  }

  final String method;
  final bool enabled;
  final double feePercent;
  final int feeAmount;
  final int totalCharged;

  String get label {
    return switch (method) {
      'wallet' => 'Portefeuille NRISA (code PIN)',
      'mobile_money' => 'Mobile Money',
      'card' => 'Carte bancaire',
      _ => method,
    };
  }
}

class CartSummary {
  const CartSummary({
    this.distinctDocumentsCount = 0,
    this.totalQuantity = 0,
    this.availableItemsCount = 0,
    this.hasUnavailableItems = false,
    this.subtotalAmount = 0,
    this.estimatedDeliveryFee = 0,
    this.deliveryFeeEstimatedWithoutAddress = false,
    this.estimatedTotalAmount = 0,
    this.currency = 'XOF',
  });

  factory CartSummary.fromJson(Map<String, dynamic> json) {
    return CartSummary(
      distinctDocumentsCount: (json['distinctDocumentsCount'] as num?)?.toInt() ?? 0,
      totalQuantity: (json['totalQuantity'] as num?)?.toInt() ?? 0,
      availableItemsCount: (json['availableItemsCount'] as num?)?.toInt() ?? 0,
      hasUnavailableItems: json['hasUnavailableItems'] == true,
      subtotalAmount: (json['subtotalAmount'] as num?)?.toInt() ?? 0,
      estimatedDeliveryFee: (json['estimatedDeliveryFee'] as num?)?.toInt() ?? 0,
      deliveryFeeEstimatedWithoutAddress: json['deliveryFeeEstimatedWithoutAddress'] == true,
      estimatedTotalAmount: (json['estimatedTotalAmount'] as num?)?.toInt() ?? 0,
      currency: (json['currency'] as String?) ?? 'XOF',
    );
  }

  final int distinctDocumentsCount;
  final int totalQuantity;
  final int availableItemsCount;
  final bool hasUnavailableItems;
  final int subtotalAmount;
  final int estimatedDeliveryFee;
  final bool deliveryFeeEstimatedWithoutAddress;
  final int estimatedTotalAmount;
  final String currency;
}

class CartView {
  const CartView({
    this.items = const <CartItem>[],
    this.summary = const CartSummary(),
    this.paymentMethods = const <CartPaymentMethodOption>[],
    this.deliveryAddressId,
  });

  static const CartView empty = CartView();

  factory CartView.fromJson(Map<String, dynamic> json) {
    final rawItems = json['items'];
    final items = rawItems is List
        ? rawItems.whereType<Map<String, dynamic>>().map(CartItem.fromJson).toList()
        : const <CartItem>[];

    final summaryMap = json['summary'] is Map<String, dynamic>
        ? json['summary'] as Map<String, dynamic>
        : const <String, dynamic>{};

    final rawMethods = json['paymentMethods'];
    final methods = rawMethods is List
        ? rawMethods
            .whereType<Map<String, dynamic>>()
            .map(CartPaymentMethodOption.fromJson)
            .toList()
        : const <CartPaymentMethodOption>[];

    return CartView(
      items: items,
      summary: CartSummary.fromJson(summaryMap),
      paymentMethods: methods,
      deliveryAddressId: json['deliveryAddressId'] as String?,
    );
  }

  final List<CartItem> items;
  final CartSummary summary;
  final List<CartPaymentMethodOption> paymentMethods;
  final String? deliveryAddressId;
}

class CartCheckoutOrderItem {
  const CartCheckoutOrderItem({
    required this.orderId,
    required this.documentTitle,
    required this.paid,
    required this.status,
    required this.totalCharged,
    this.handoffCode,
    this.checkoutUrl,
    this.instructions,
  });

  factory CartCheckoutOrderItem.fromJson(Map<String, dynamic> json) {
    final orderMap = json['order'] is Map<String, dynamic>
        ? json['order'] as Map<String, dynamic>
        : const <String, dynamic>{};
    final paymentMap = json['payment'] is Map<String, dynamic>
        ? json['payment'] as Map<String, dynamic>
        : null;

    return CartCheckoutOrderItem(
      orderId: (orderMap['id'] as String?) ?? '',
      documentTitle: (orderMap['documentTitle'] as String?) ?? 'Document physique',
      paid: json['paid'] == true,
      status: (orderMap['status'] as String?) ?? 'pending_payment',
      totalCharged: (orderMap['totalCharged'] as num?)?.toInt() ?? 0,
      handoffCode: orderMap['handoffCode'] as String?,
      checkoutUrl: paymentMap?['checkoutUrl'] as String?,
      instructions: paymentMap?['instructions'] as String?,
    );
  }

  final String orderId;
  final String documentTitle;
  final bool paid;
  final String status;
  final int totalCharged;
  final String? handoffCode;
  final String? checkoutUrl;
  final String? instructions;
}

class CartCheckoutResult {
  const CartCheckoutResult({
    required this.orders,
    required this.paidCount,
    required this.pendingPaymentCount,
    required this.subtotalAmount,
    required this.deliveryFeeAmount,
    required this.totalCharged,
    required this.currency,
    required this.cart,
  });

  factory CartCheckoutResult.fromJson(Map<String, dynamic> json) {
    final rawOrders = json['orders'];
    final orders = rawOrders is List
        ? rawOrders
            .whereType<Map<String, dynamic>>()
            .map(CartCheckoutOrderItem.fromJson)
            .toList()
        : const <CartCheckoutOrderItem>[];
    final cartMap = json['cart'] is Map<String, dynamic>
        ? json['cart'] as Map<String, dynamic>
        : const <String, dynamic>{};

    return CartCheckoutResult(
      orders: orders,
      paidCount: (json['paidCount'] as num?)?.toInt() ?? 0,
      pendingPaymentCount: (json['pendingPaymentCount'] as num?)?.toInt() ?? 0,
      subtotalAmount: (json['subtotalAmount'] as num?)?.toInt() ?? 0,
      deliveryFeeAmount: (json['deliveryFeeAmount'] as num?)?.toInt() ?? 0,
      totalCharged: (json['totalCharged'] as num?)?.toInt() ?? 0,
      currency: (json['currency'] as String?) ?? 'XOF',
      cart: CartView.fromJson(cartMap),
    );
  }

  final List<CartCheckoutOrderItem> orders;
  final int paidCount;
  final int pendingPaymentCount;
  final int subtotalAmount;
  final int deliveryFeeAmount;
  final int totalCharged;
  final String currency;
  final CartView cart;
}
