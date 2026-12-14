import '../orders/delivery_address_models.dart';

class CourierStatus {
  const CourierStatus({
    required this.userId,
    required this.isOnline,
    required this.vehicleType,
    this.currentLocation,
    this.onlineSince,
    required this.effectiveRadiusKm,
    required this.adminSearchRadiusKm,
    required this.gpsIntervalSec,
    required this.acceptTimeoutSec,
    required this.courierSharePercent,
    this.activeDeliveryId,
    required this.completedDeliveriesCount,
  });

  final String userId;
  final bool isOnline;
  final String vehicleType;
  final MapCoordinates? currentLocation;
  final String? onlineSince;
  final double effectiveRadiusKm;
  final double adminSearchRadiusKm;
  final int gpsIntervalSec;
  final int acceptTimeoutSec;
  final double courierSharePercent;
  final String? activeDeliveryId;
  final int completedDeliveriesCount;

  factory CourierStatus.fromJson(Map<String, dynamic> json) {
    final locRaw = json['currentLocation'];
    return CourierStatus(
      userId: (json['userId'] as String?) ?? '',
      isOnline: (json['isOnline'] as bool?) ?? false,
      vehicleType: (json['vehicleType'] as String?) ?? 'moto',
      currentLocation:
          locRaw is Map<String, dynamic> ? MapCoordinates.fromJson(locRaw) : null,
      onlineSince: json['onlineSince'] as String?,
      effectiveRadiusKm: (json['effectiveRadiusKm'] as num?)?.toDouble() ?? 8.0,
      adminSearchRadiusKm: (json['adminSearchRadiusKm'] as num?)?.toDouble() ?? 8.0,
      gpsIntervalSec: (json['gpsIntervalSec'] as num?)?.toInt() ?? 10,
      acceptTimeoutSec: (json['acceptTimeoutSec'] as num?)?.toInt() ?? 60,
      courierSharePercent: (json['courierSharePercent'] as num?)?.toDouble() ?? 85.0,
      activeDeliveryId: json['activeDeliveryId'] as String?,
      completedDeliveriesCount: (json['completedDeliveriesCount'] as num?)?.toInt() ?? 0,
    );
  }
}

class NearbyDeliveryOffer {
  const NearbyDeliveryOffer({
    required this.deliveryId,
    required this.orderId,
    required this.documentTitle,
    required this.quantity,
    required this.sellerName,
    required this.pickupLocation,
    required this.dropoffAddress,
    this.dropoffCity,
    required this.dropoffLocation,
    required this.distanceToPickupKm,
    required this.deliveryDistanceKm,
    required this.deliveryFee,
    required this.courierPayout,
    required this.currency,
    this.searchRadiusKm = 8.0,
    this.dispatchAttempt = 1,
    this.expiresAt,
    this.remainingSeconds,
    required this.createdAt,
  });

  final String deliveryId;
  final String orderId;
  final String documentTitle;
  final int quantity;
  final String sellerName;
  final MapCoordinates pickupLocation;
  final String dropoffAddress;
  final String? dropoffCity;
  final MapCoordinates dropoffLocation;
  final double distanceToPickupKm;
  final double deliveryDistanceKm;
  final int deliveryFee;
  final int courierPayout;
  final String currency;
  final double searchRadiusKm;
  final int dispatchAttempt;
  final String? expiresAt;
  final int? remainingSeconds;
  final String createdAt;

  factory NearbyDeliveryOffer.fromJson(Map<String, dynamic> json) {
    return NearbyDeliveryOffer(
      deliveryId: (json['deliveryId'] as String?) ?? '',
      orderId: (json['orderId'] as String?) ?? '',
      documentTitle: (json['documentTitle'] as String?) ?? 'Document',
      quantity: (json['quantity'] as num?)?.toInt() ?? 1,
      sellerName: (json['sellerName'] as String?) ?? '',
      pickupLocation: MapCoordinates.fromJson(
        (json['pickupLocation'] as Map<String, dynamic>?) ?? const {},
      ),
      dropoffAddress: (json['dropoffAddress'] as String?) ?? '',
      dropoffCity: json['dropoffCity'] as String?,
      dropoffLocation: MapCoordinates.fromJson(
        (json['dropoffLocation'] as Map<String, dynamic>?) ?? const {},
      ),
      distanceToPickupKm: (json['distanceToPickupKm'] as num?)?.toDouble() ?? 0,
      deliveryDistanceKm: (json['deliveryDistanceKm'] as num?)?.toDouble() ?? 0,
      deliveryFee: (json['deliveryFee'] as num?)?.toInt() ?? 0,
      courierPayout: (json['courierPayout'] as num?)?.toInt() ?? 0,
      currency: (json['currency'] as String?) ?? 'XOF',
      searchRadiusKm: (json['searchRadiusKm'] as num?)?.toDouble() ?? 8.0,
      dispatchAttempt: (json['dispatchAttempt'] as num?)?.toInt() ?? 1,
      expiresAt: json['expiresAt'] as String?,
      remainingSeconds: (json['remainingSeconds'] as num?)?.toInt(),
      createdAt: (json['createdAt'] as String?) ?? '',
    );
  }
}

class ActiveCourierDelivery {
  const ActiveCourierDelivery({
    required this.deliveryId,
    required this.orderId,
    required this.status,
    required this.orderStatus,
    required this.documentTitle,
    required this.quantity,
    required this.sellerName,
    this.sellerPhone,
    required this.buyerName,
    this.buyerPhone,
    required this.pickupLocation,
    required this.dropoffAddress,
    this.dropoffCity,
    required this.dropoffLocation,
    required this.deliveryDistanceKm,
    required this.deliveryFee,
    required this.courierPayout,
    required this.currency,
    this.acceptedAt,
    this.pickedUpAt,
    this.arrivedAt,
  });

  final String deliveryId;
  final String orderId;
  final String status;
  final String orderStatus;
  final String documentTitle;
  final int quantity;
  final String sellerName;
  final String? sellerPhone;
  final String buyerName;
  final String? buyerPhone;
  final MapCoordinates pickupLocation;
  final String dropoffAddress;
  final String? dropoffCity;
  final MapCoordinates dropoffLocation;
  final double deliveryDistanceKm;
  final int deliveryFee;
  final int courierPayout;
  final String currency;
  final String? acceptedAt;
  final String? pickedUpAt;
  final String? arrivedAt;

  String get statusLabel => switch (status) {
        'accepted' => 'Acceptée · En route vers le vendeur',
        'picked_up' => 'Colis récupéré chez le vendeur',
        'en_route' => 'En route vers le client',
        'arrived' => 'Arrivé à destination',
        'delivered' => 'Livrée',
        _ => status,
      };

  factory ActiveCourierDelivery.fromJson(Map<String, dynamic> json) {
    return ActiveCourierDelivery(
      deliveryId: (json['deliveryId'] as String?) ?? '',
      orderId: (json['orderId'] as String?) ?? '',
      status: (json['status'] as String?) ?? 'accepted',
      orderStatus: (json['orderStatus'] as String?) ?? 'courier_assigned',
      documentTitle: (json['documentTitle'] as String?) ?? 'Document',
      quantity: (json['quantity'] as num?)?.toInt() ?? 1,
      sellerName: (json['sellerName'] as String?) ?? '',
      sellerPhone: json['sellerPhone'] as String?,
      buyerName: (json['buyerName'] as String?) ?? '',
      buyerPhone: json['buyerPhone'] as String?,
      pickupLocation: MapCoordinates.fromJson(
        (json['pickupLocation'] as Map<String, dynamic>?) ?? const {},
      ),
      dropoffAddress: (json['dropoffAddress'] as String?) ?? '',
      dropoffCity: json['dropoffCity'] as String?,
      dropoffLocation: MapCoordinates.fromJson(
        (json['dropoffLocation'] as Map<String, dynamic>?) ?? const {},
      ),
      deliveryDistanceKm: (json['deliveryDistanceKm'] as num?)?.toDouble() ?? 0,
      deliveryFee: (json['deliveryFee'] as num?)?.toInt() ?? 0,
      courierPayout: (json['courierPayout'] as num?)?.toInt() ?? 0,
      currency: (json['currency'] as String?) ?? 'XOF',
      acceptedAt: json['acceptedAt'] as String?,
      pickedUpAt: json['pickedUpAt'] as String?,
      arrivedAt: json['arrivedAt'] as String?,
    );
  }
}

class LiveGpsPosition {
  const LiveGpsPosition({
    required this.deliveryId,
    required this.courierId,
    required this.latitude,
    required this.longitude,
    this.heading,
    this.speedKmh,
    this.accuracyMeters,
    this.remainingDistanceKm,
    this.etaMinutes,
    required this.recordedAt,
  });

  final String deliveryId;
  final String courierId;
  final double latitude;
  final double longitude;
  final double? heading;
  final double? speedKmh;
  final double? accuracyMeters;
  final double? remainingDistanceKm;
  final int? etaMinutes;
  final String recordedAt;

  MapCoordinates get coordinates => MapCoordinates(latitude: latitude, longitude: longitude);

  factory LiveGpsPosition.fromJson(Map<String, dynamic> json) {
    return LiveGpsPosition(
      deliveryId: (json['deliveryId'] as String?) ?? '',
      courierId: (json['courierId'] as String?) ?? '',
      latitude: (json['latitude'] as num?)?.toDouble() ?? 0,
      longitude: (json['longitude'] as num?)?.toDouble() ?? 0,
      heading: (json['heading'] as num?)?.toDouble(),
      speedKmh: (json['speedKmh'] as num?)?.toDouble(),
      accuracyMeters: (json['accuracyMeters'] as num?)?.toDouble(),
      remainingDistanceKm: (json['remainingDistanceKm'] as num?)?.toDouble(),
      etaMinutes: (json['etaMinutes'] as num?)?.toInt(),
      recordedAt: (json['recordedAt'] as String?) ?? '',
    );
  }
}

class LiveDeliveryTracking {
  const LiveDeliveryTracking({
    required this.deliveryId,
    required this.orderId,
    required this.deliveryStatus,
    required this.orderStatus,
    required this.trackingActive,
    required this.gpsIntervalSec,
    required this.documentTitle,
    required this.pickupLocation,
    required this.dropoffAddress,
    this.dropoffCity,
    required this.dropoffLocation,
    this.courierName,
    this.courierVehicle,
    this.position,
    this.trail = const [],
    this.subscribers = 0,
  });

  final String deliveryId;
  final String orderId;
  final String deliveryStatus;
  final String orderStatus;
  final bool trackingActive;
  final int gpsIntervalSec;
  final String documentTitle;
  final MapCoordinates pickupLocation;
  final String dropoffAddress;
  final String? dropoffCity;
  final MapCoordinates dropoffLocation;
  final String? courierName;
  final String? courierVehicle;
  final LiveGpsPosition? position;
  final List<MapCoordinates> trail;
  final int subscribers;

  LiveDeliveryTracking copyWithPosition(LiveGpsPosition nextPos) {
    final nextTrail = [...trail, nextPos.coordinates];
    return LiveDeliveryTracking(
      deliveryId: deliveryId,
      orderId: orderId,
      deliveryStatus: deliveryStatus,
      orderStatus: orderStatus,
      trackingActive: trackingActive,
      gpsIntervalSec: gpsIntervalSec,
      documentTitle: documentTitle,
      pickupLocation: pickupLocation,
      dropoffAddress: dropoffAddress,
      dropoffCity: dropoffCity,
      dropoffLocation: dropoffLocation,
      courierName: courierName,
      courierVehicle: courierVehicle,
      position: nextPos,
      trail: nextTrail.length > 30 ? nextTrail.sublist(nextTrail.length - 30) : nextTrail,
      subscribers: subscribers,
    );
  }

  factory LiveDeliveryTracking.fromJson(Map<String, dynamic> json) {
    final courierRaw = json['courier'];
    final posRaw = json['position'];
    final trailRaw = (json['trail'] as List<dynamic>?) ?? const [];

    return LiveDeliveryTracking(
      deliveryId: (json['deliveryId'] as String?) ?? '',
      orderId: (json['orderId'] as String?) ?? '',
      deliveryStatus: (json['deliveryStatus'] as String?) ?? '',
      orderStatus: (json['orderStatus'] as String?) ?? '',
      trackingActive: (json['trackingActive'] as bool?) ?? false,
      gpsIntervalSec: (json['gpsIntervalSec'] as num?)?.toInt() ?? 10,
      documentTitle: (json['documentTitle'] as String?) ?? 'Document',
      pickupLocation: MapCoordinates.fromJson(
        (json['pickupLocation'] as Map<String, dynamic>?) ?? const {},
      ),
      dropoffAddress: (json['dropoffAddress'] as String?) ?? '',
      dropoffCity: json['dropoffCity'] as String?,
      dropoffLocation: MapCoordinates.fromJson(
        (json['dropoffLocation'] as Map<String, dynamic>?) ?? const {},
      ),
      courierName: courierRaw is Map<String, dynamic> ? courierRaw['fullName'] as String? : null,
      courierVehicle:
          courierRaw is Map<String, dynamic> ? courierRaw['vehicleType'] as String? : null,
      position: posRaw is Map<String, dynamic> ? LiveGpsPosition.fromJson(posRaw) : null,
      trail: trailRaw.whereType<Map<String, dynamic>>().map(MapCoordinates.fromJson).toList(),
      subscribers: (json['subscribers'] as num?)?.toInt() ?? 0,
    );
  }
}

class CompletedDeliveryResult {
  const CompletedDeliveryResult({
    required this.deliveryId,
    required this.orderId,
    required this.status,
    required this.orderStatus,
    required this.deliveredAt,
    required this.deliveryFee,
    required this.courierPayout,
    required this.currency,
    this.walletBalanceAfter,
    this.ledgerEntryId,
  });

  final String deliveryId;
  final String orderId;
  final String status;
  final String orderStatus;
  final String deliveredAt;
  final int deliveryFee;
  final int courierPayout;
  final String currency;
  final int? walletBalanceAfter;
  final String? ledgerEntryId;

  factory CompletedDeliveryResult.fromJson(Map<String, dynamic> json) {
    final payoutRaw = json['payout'];
    return CompletedDeliveryResult(
      deliveryId: (json['deliveryId'] as String?) ?? '',
      orderId: (json['orderId'] as String?) ?? '',
      status: (json['status'] as String?) ?? 'delivered',
      orderStatus: (json['orderStatus'] as String?) ?? 'delivered',
      deliveredAt: (json['deliveredAt'] as String?) ?? '',
      deliveryFee: (json['deliveryFee'] as num?)?.toInt() ?? 0,
      courierPayout: (json['courierPayout'] as num?)?.toInt() ?? 0,
      currency: (json['currency'] as String?) ?? 'XOF',
      walletBalanceAfter: payoutRaw is Map<String, dynamic>
          ? (payoutRaw['walletBalanceAfter'] as num?)?.toInt()
          : null,
      ledgerEntryId: payoutRaw is Map<String, dynamic>
          ? payoutRaw['ledgerEntryId'] as String?
          : null,
    );
  }
}

class CourierPayoutHistoryItem {
  const CourierPayoutHistoryItem({
    required this.deliveryId,
    required this.orderId,
    required this.documentTitle,
    required this.deliveryFee,
    required this.courierPayout,
    required this.platformCommission,
    required this.currency,
    this.deliveredAt,
    this.payoutCreditedAt,
  });

  final String deliveryId;
  final String orderId;
  final String documentTitle;
  final int deliveryFee;
  final int courierPayout;
  final int platformCommission;
  final String currency;
  final String? deliveredAt;
  final String? payoutCreditedAt;

  factory CourierPayoutHistoryItem.fromJson(Map<String, dynamic> json) {
    return CourierPayoutHistoryItem(
      deliveryId: (json['deliveryId'] as String?) ?? '',
      orderId: (json['orderId'] as String?) ?? '',
      documentTitle: (json['documentTitle'] as String?) ?? 'Document',
      deliveryFee: (json['deliveryFee'] as num?)?.toInt() ?? 0,
      courierPayout: (json['courierPayout'] as num?)?.toInt() ?? 0,
      platformCommission: (json['platformCommission'] as num?)?.toInt() ?? 0,
      currency: (json['currency'] as String?) ?? 'XOF',
      deliveredAt: json['deliveredAt'] as String?,
      payoutCreditedAt: json['payoutCreditedAt'] as String?,
    );
  }
}

class CourierEarningsSummary {
  const CourierEarningsSummary({
    required this.walletBalance,
    required this.currency,
    required this.completedDeliveriesCount,
    required this.totalEarningsCredited,
    required this.todayEarnings,
    required this.todayDeliveriesCount,
    required this.courierSharePercent,
    this.recentPayouts = const [],
  });

  final int walletBalance;
  final String currency;
  final int completedDeliveriesCount;
  final int totalEarningsCredited;
  final int todayEarnings;
  final int todayDeliveriesCount;
  final double courierSharePercent;
  final List<CourierPayoutHistoryItem> recentPayouts;

  factory CourierEarningsSummary.fromJson(Map<String, dynamic> json) {
    final wallet = (json['wallet'] as Map<String, dynamic>?) ?? const {};
    final summary = (json['summary'] as Map<String, dynamic>?) ?? const {};
    final recentRaw = (json['recentPayouts'] as List<dynamic>?) ?? const [];
    return CourierEarningsSummary(
      walletBalance: (wallet['balance'] as num?)?.toInt() ?? 0,
      currency: (wallet['currency'] as String?) ?? 'XOF',
      completedDeliveriesCount: (summary['completedDeliveriesCount'] as num?)?.toInt() ?? 0,
      totalEarningsCredited: (summary['totalEarningsCredited'] as num?)?.toInt() ?? 0,
      todayEarnings: (summary['todayEarnings'] as num?)?.toInt() ?? 0,
      todayDeliveriesCount: (summary['todayDeliveriesCount'] as num?)?.toInt() ?? 0,
      courierSharePercent: (summary['courierSharePercent'] as num?)?.toDouble() ?? 85.0,
      recentPayouts: recentRaw
          .whereType<Map<String, dynamic>>()
          .map(CourierPayoutHistoryItem.fromJson)
          .toList(),
    );
  }
}

class CourierIncidentOutcome {
  const CourierIncidentOutcome({
    required this.deliveryId,
    required this.orderId,
    required this.outcome,
    required this.orderStatus,
  });

  final String deliveryId;
  final String orderId;
  final String outcome;
  final String orderStatus;

  factory CourierIncidentOutcome.fromJson(Map<String, dynamic> json) {
    return CourierIncidentOutcome(
      deliveryId: (json['deliveryId'] as String?) ?? '',
      orderId: (json['orderId'] as String?) ?? '',
      outcome: (json['outcome'] as String?) ?? 'dispute_opened',
      orderStatus: (json['orderStatus'] as String?) ?? 'disputed',
    );
  }
}

class NearbyDeliveriesResponse {
  const NearbyDeliveriesResponse({
    required this.isOnline,
    required this.radiusKm,
    this.courierLocation,
    required this.deliveries,
  });

  final bool isOnline;
  final double radiusKm;
  final MapCoordinates? courierLocation;
  final List<NearbyDeliveryOffer> deliveries;

  factory NearbyDeliveriesResponse.fromJson(Map<String, dynamic> json) {
    final locRaw = json['courierLocation'];
    final listRaw = (json['deliveries'] as List<dynamic>?) ?? const [];
    return NearbyDeliveriesResponse(
      isOnline: (json['isOnline'] as bool?) ?? false,
      radiusKm: (json['radiusKm'] as num?)?.toDouble() ?? 8.0,
      courierLocation:
          locRaw is Map<String, dynamic> ? MapCoordinates.fromJson(locRaw) : null,
      deliveries: listRaw
          .whereType<Map<String, dynamic>>()
          .map(NearbyDeliveryOffer.fromJson)
          .toList(),
    );
  }
}
