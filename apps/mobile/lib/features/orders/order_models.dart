class OrderPaymentMethodOption {
  const OrderPaymentMethodOption({
    required this.method,
    required this.enabled,
    required this.feePercent,
    required this.feeAmount,
    required this.totalCharged,
  });

  final String method; // 'wallet' | 'mobile_money' | 'card'
  final bool enabled;
  final double feePercent;
  final int feeAmount;
  final int totalCharged;

  factory OrderPaymentMethodOption.fromJson(Map<String, dynamic> json) {
    return OrderPaymentMethodOption(
      method: (json['method'] as String?) ?? 'wallet',
      enabled: (json['enabled'] as bool?) ?? false,
      feePercent: (json['feePercent'] as num?)?.toDouble() ?? 0,
      feeAmount: (json['feeAmount'] as num?)?.toInt() ?? 0,
      totalCharged: (json['totalCharged'] as num?)?.toInt() ?? 0,
    );
  }
}

class OrderQuote {
  const OrderQuote({
    required this.documentId,
    required this.documentTitle,
    required this.sellerName,
    required this.unitPrice,
    required this.quantity,
    required this.stockQuantity,
    required this.subtotalAmount,
    required this.distanceKm,
    required this.pricingMode,
    required this.withinSearchRadius,
    required this.deliveryFee,
    required this.orderTotalAmount,
    required this.currency,
    required this.paymentMethods,
  });

  final String documentId;
  final String documentTitle;
  final String sellerName;
  final int unitPrice;
  final int quantity;
  final int stockQuantity;
  final int subtotalAmount;
  final double distanceKm;
  final String pricingMode;
  final bool withinSearchRadius;
  final int deliveryFee;
  final int orderTotalAmount;
  final String currency;
  final List<OrderPaymentMethodOption> paymentMethods;

  factory OrderQuote.fromJson(Map<String, dynamic> json) {
    final doc = (json['document'] as Map<String, dynamic>?) ?? const {};
    final pricing = (json['pricing'] as Map<String, dynamic>?) ?? const {};
    final methodsRaw = (json['paymentMethods'] as List<dynamic>?) ?? const [];
    return OrderQuote(
      documentId: (doc['id'] as String?) ?? '',
      documentTitle: (doc['title'] as String?) ?? 'Document',
      sellerName: (doc['sellerName'] as String?) ?? '',
      unitPrice: (doc['unitPrice'] as num?)?.toInt() ?? 0,
      quantity: (pricing['quantity'] as num?)?.toInt() ?? 1,
      stockQuantity: (doc['stockQuantity'] as num?)?.toInt() ?? 1,
      subtotalAmount: (pricing['subtotalAmount'] as num?)?.toInt() ?? 0,
      distanceKm: (pricing['distanceKm'] as num?)?.toDouble() ?? 0,
      pricingMode: (pricing['pricingMode'] as String?) ?? 'distance',
      withinSearchRadius: (pricing['withinSearchRadius'] as bool?) ?? true,
      deliveryFee: (pricing['deliveryFee'] as num?)?.toInt() ?? 0,
      orderTotalAmount: (pricing['orderTotalAmount'] as num?)?.toInt() ?? 0,
      currency: (json['currency'] as String?) ?? 'XOF',
      paymentMethods: methodsRaw
          .whereType<Map<String, dynamic>>()
          .map(OrderPaymentMethodOption.fromJson)
          .toList(),
    );
  }
}

class PhysicalOrder {
  const PhysicalOrder({
    required this.id,
    required this.documentId,
    required this.documentTitle,
    required this.sellerName,
    required this.quantity,
    required this.unitPrice,
    required this.subtotalAmount,
    required this.deliveryFee,
    required this.totalAmount,
    required this.paymentMethod,
    required this.paymentFeeAmount,
    required this.totalCharged,
    required this.currency,
    required this.deliveryAddress,
    required this.status,
    this.handoffCode,
    this.paymentTransactionId,
    this.paidAt,
    required this.createdAt,
  });

  final String id;
  final String documentId;
  final String documentTitle;
  final String sellerName;
  final int quantity;
  final int unitPrice;
  final int subtotalAmount;
  final int deliveryFee;
  final int totalAmount;
  final String paymentMethod;
  final int paymentFeeAmount;
  final int totalCharged;
  final String currency;
  final String deliveryAddress;
  final String status;
  final String? handoffCode;
  final String? paymentTransactionId;
  final String? paidAt;
  final String createdAt;

  factory PhysicalOrder.fromJson(Map<String, dynamic> json) {
    return PhysicalOrder(
      id: (json['id'] as String?) ?? '',
      documentId: (json['documentId'] as String?) ?? '',
      documentTitle: (json['documentTitle'] as String?) ?? 'Document',
      sellerName: (json['sellerName'] as String?) ?? '',
      quantity: (json['quantity'] as num?)?.toInt() ?? 1,
      unitPrice: (json['unitPrice'] as num?)?.toInt() ?? 0,
      subtotalAmount: (json['subtotalAmount'] as num?)?.toInt() ?? 0,
      deliveryFee: (json['deliveryFee'] as num?)?.toInt() ?? 0,
      totalAmount: (json['totalAmount'] as num?)?.toInt() ?? 0,
      paymentMethod: (json['paymentMethod'] as String?) ?? 'wallet',
      paymentFeeAmount: (json['paymentFeeAmount'] as num?)?.toInt() ?? 0,
      totalCharged: (json['totalCharged'] as num?)?.toInt() ?? 0,
      currency: (json['currency'] as String?) ?? 'XOF',
      deliveryAddress: (json['deliveryAddress'] as String?) ?? '',
      status: (json['status'] as String?) ?? 'pending_payment',
      handoffCode: json['handoffCode'] as String?,
      paymentTransactionId: json['paymentTransactionId'] as String?,
      paidAt: json['paidAt'] as String?,
      createdAt: (json['createdAt'] as String?) ?? '',
    );
  }
}

class PendingOrderPayment {
  const PendingOrderPayment({
    required this.transactionId,
    required this.paymentMethod,
    required this.providerReference,
    required this.amount,
    required this.feeAmount,
    required this.totalCharged,
    required this.currency,
    required this.status,
    this.checkoutUrl,
    this.instructions,
    required this.expiresAt,
  });

  final String transactionId;
  final String paymentMethod;
  final String providerReference;
  final int amount;
  final int feeAmount;
  final int totalCharged;
  final String currency;
  final String status;
  final String? checkoutUrl;
  final String? instructions;
  final String expiresAt;

  factory PendingOrderPayment.fromJson(Map<String, dynamic> json) {
    return PendingOrderPayment(
      transactionId: (json['transactionId'] as String?) ?? '',
      paymentMethod: (json['paymentMethod'] as String?) ?? 'mobile_money',
      providerReference: (json['providerReference'] as String?) ?? '',
      amount: (json['amount'] as num?)?.toInt() ?? 0,
      feeAmount: (json['feeAmount'] as num?)?.toInt() ?? 0,
      totalCharged: (json['totalCharged'] as num?)?.toInt() ?? 0,
      currency: (json['currency'] as String?) ?? 'XOF',
      status: (json['status'] as String?) ?? 'pending',
      checkoutUrl: json['checkoutUrl'] as String?,
      instructions: json['instructions'] as String?,
      expiresAt: (json['expiresAt'] as String?) ?? '',
    );
  }
}

class CreateOrderResult {
  const CreateOrderResult({
    required this.paid,
    required this.idempotentReplay,
    required this.order,
    this.balanceAfter,
    this.payment,
  });

  final bool paid;
  final bool idempotentReplay;
  final PhysicalOrder order;
  final int? balanceAfter;
  final PendingOrderPayment? payment;

  factory CreateOrderResult.fromJson(Map<String, dynamic> json) {
    final paymentJson = json['payment'];
    return CreateOrderResult(
      paid: (json['paid'] as bool?) ?? false,
      idempotentReplay: (json['idempotentReplay'] as bool?) ?? false,
      order: PhysicalOrder.fromJson(
        (json['order'] as Map<String, dynamic>?) ?? const {},
      ),
      balanceAfter: (json['balanceAfter'] as num?)?.toInt(),
      payment: paymentJson is Map<String, dynamic>
          ? PendingOrderPayment.fromJson(paymentJson)
          : null,
    );
  }
}

class OrderTrackingStep {
  const OrderTrackingStep({
    required this.code,
    required this.label,
    required this.completed,
    required this.current,
    this.reachedAt,
  });

  final String code;
  final String label;
  final bool completed;
  final bool current;
  final String? reachedAt;

  factory OrderTrackingStep.fromJson(Map<String, dynamic> json) {
    return OrderTrackingStep(
      code: (json['code'] as String?) ?? '',
      label: (json['label'] as String?) ?? '',
      completed: (json['completed'] as bool?) ?? false,
      current: (json['current'] as bool?) ?? false,
      reachedAt: json['reachedAt'] as String?,
    );
  }
}

class OrderTimelineEvent {
  const OrderTimelineEvent({
    required this.id,
    this.fromStatus,
    required this.toStatus,
    required this.actorRole,
    this.note,
    required this.createdAt,
  });

  final String id;
  final String? fromStatus;
  final String toStatus;
  final String actorRole;
  final String? note;
  final String createdAt;

  factory OrderTimelineEvent.fromJson(Map<String, dynamic> json) {
    return OrderTimelineEvent(
      id: (json['id'] as String?) ?? '',
      fromStatus: json['fromStatus'] as String?,
      toStatus: (json['toStatus'] as String?) ?? '',
      actorRole: (json['actorRole'] as String?) ?? 'system',
      note: json['note'] as String?,
      createdAt: (json['createdAt'] as String?) ?? '',
    );
  }
}

class OrderDeliverySummary {
  const OrderDeliverySummary({
    required this.id,
    required this.status,
    this.courierName,
    this.courierPhone,
    required this.deliveryFee,
    this.acceptedAt,
    this.pickedUpAt,
    this.deliveredAt,
  });

  final String id;
  final String status;
  final String? courierName;
  final String? courierPhone;
  final int deliveryFee;
  final String? acceptedAt;
  final String? pickedUpAt;
  final String? deliveredAt;

  factory OrderDeliverySummary.fromJson(Map<String, dynamic> json) {
    return OrderDeliverySummary(
      id: (json['id'] as String?) ?? '',
      status: (json['status'] as String?) ?? 'searching',
      courierName: json['courierName'] as String?,
      courierPhone: json['courierPhone'] as String?,
      deliveryFee: (json['deliveryFee'] as num?)?.toInt() ?? 0,
      acceptedAt: json['acceptedAt'] as String?,
      pickedUpAt: json['pickedUpAt'] as String?,
      deliveredAt: json['deliveredAt'] as String?,
    );
  }
}

class OrderTrackingDetail {
  const OrderTrackingDetail({
    required this.order,
    required this.steps,
    required this.timeline,
    this.delivery,
    required this.canCancel,
  });

  final PhysicalOrder order;
  final List<OrderTrackingStep> steps;
  final List<OrderTimelineEvent> timeline;
  final OrderDeliverySummary? delivery;
  final bool canCancel;

  factory OrderTrackingDetail.fromJson(Map<String, dynamic> json) {
    final stepsRaw = (json['steps'] as List<dynamic>?) ?? const [];
    final timelineRaw = (json['timeline'] as List<dynamic>?) ?? const [];
    final deliveryRaw = json['delivery'];
    return OrderTrackingDetail(
      order: PhysicalOrder.fromJson((json['order'] as Map<String, dynamic>?) ?? const {}),
      steps: stepsRaw.whereType<Map<String, dynamic>>().map(OrderTrackingStep.fromJson).toList(),
      timeline:
          timelineRaw.whereType<Map<String, dynamic>>().map(OrderTimelineEvent.fromJson).toList(),
      delivery: deliveryRaw is Map<String, dynamic>
          ? OrderDeliverySummary.fromJson(deliveryRaw)
          : null,
      canCancel: (json['canCancel'] as bool?) ?? false,
    );
  }
}

class OrderCancellationResult {
  const OrderCancellationResult({
    required this.orderId,
    required this.status,
    required this.reason,
    required this.stockRestored,
    required this.refundAmount,
    required this.retainedAmount,
    required this.currency,
  });

  final String orderId;
  final String status;
  final String reason;
  final bool stockRestored;
  final int refundAmount;
  final int retainedAmount;
  final String currency;

  factory OrderCancellationResult.fromJson(Map<String, dynamic> json) {
    return OrderCancellationResult(
      orderId: (json['orderId'] as String?) ?? '',
      status: (json['status'] as String?) ?? 'cancelled',
      reason: (json['reason'] as String?) ?? '',
      stockRestored: (json['stockRestored'] as bool?) ?? false,
      refundAmount: (json['refundAmount'] as num?)?.toInt() ?? 0,
      retainedAmount: (json['retainedAmount'] as num?)?.toInt() ?? 0,
      currency: (json['currency'] as String?) ?? 'XOF',
    );
  }
}

String formatOrderStatusLabel(String status) {
  switch (status) {
    case 'pending_payment':
      return 'Paiement en attente';
    case 'paid':
      return 'Payée · En préparation';
    case 'awaiting_courier':
      return 'Recherche de livreur';
    case 'courier_assigned':
      return 'Livreur attribué';
    case 'picked_up':
      return 'Récupérée chez le vendeur';
    case 'in_transit':
      return 'En cours de livraison';
    case 'delivered':
      return 'Livrée';
    case 'cancelled':
      return 'Annulée';
    case 'disputed':
      return 'En litige';
    default:
      return status;
  }
}

