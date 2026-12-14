class MapCoordinates {
  const MapCoordinates({
    required this.latitude,
    required this.longitude,
  });

  final double latitude;
  final double longitude;

  String get formatted => '${latitude.toStringAsFixed(5)}, ${longitude.toStringAsFixed(5)}';

  factory MapCoordinates.fromJson(Map<String, dynamic> json) {
    return MapCoordinates(
      latitude: (json['latitude'] as num?)?.toDouble() ?? 12.3714,
      longitude: (json['longitude'] as num?)?.toDouble() ?? -1.5197,
    );
  }
}

class MapPresetZone {
  const MapPresetZone({
    required this.id,
    required this.name,
    required this.city,
    required this.countryCode,
    required this.latitude,
    required this.longitude,
  });

  final String id;
  final String name;
  final String city;
  final String countryCode;
  final double latitude;
  final double longitude;

  MapCoordinates get coordinates => MapCoordinates(latitude: latitude, longitude: longitude);

  factory MapPresetZone.fromJson(Map<String, dynamic> json) {
    return MapPresetZone(
      id: (json['id'] as String?) ?? '',
      name: (json['name'] as String?) ?? '',
      city: (json['city'] as String?) ?? '',
      countryCode: (json['countryCode'] as String?) ?? 'BF',
      latitude: (json['latitude'] as num?)?.toDouble() ?? 12.3714,
      longitude: (json['longitude'] as num?)?.toDouble() ?? -1.5197,
    );
  }
}

class DeliveryMapConfig {
  const DeliveryMapConfig({
    required this.defaultCountryCode,
    required this.defaultCity,
    required this.defaultCenter,
    required this.presetZones,
    required this.searchRadiusKm,
    required this.pricingMode,
    required this.flatFeeXof,
    required this.baseFeeXof,
    required this.perKmXof,
  });

  final String defaultCountryCode;
  final String defaultCity;
  final MapCoordinates defaultCenter;
  final List<MapPresetZone> presetZones;
  final double searchRadiusKm;
  final String pricingMode;
  final int flatFeeXof;
  final int baseFeeXof;
  final int perKmXof;

  factory DeliveryMapConfig.fromJson(Map<String, dynamic> json) {
    final zonesRaw = (json['presetZones'] as List<dynamic>?) ?? const [];
    return DeliveryMapConfig(
      defaultCountryCode: (json['defaultCountryCode'] as String?) ?? 'BF',
      defaultCity: (json['defaultCity'] as String?) ?? 'Ouagadougou',
      defaultCenter: MapCoordinates.fromJson(
        (json['defaultCenter'] as Map<String, dynamic>?) ?? const {},
      ),
      presetZones: zonesRaw
          .whereType<Map<String, dynamic>>()
          .map(MapPresetZone.fromJson)
          .toList(),
      searchRadiusKm: (json['searchRadiusKm'] as num?)?.toDouble() ?? 8.0,
      pricingMode: (json['pricingMode'] as String?) ?? 'distance',
      flatFeeXof: (json['flatFeeXof'] as num?)?.toInt() ?? 1000,
      baseFeeXof: (json['baseFeeXof'] as num?)?.toInt() ?? 500,
      perKmXof: (json['perKmXof'] as num?)?.toInt() ?? 150,
    );
  }
}

class DeliveryAddress {
  const DeliveryAddress({
    required this.id,
    required this.label,
    required this.recipientName,
    required this.recipientPhone,
    required this.addressLine,
    this.landmark,
    required this.city,
    required this.countryCode,
    required this.latitude,
    required this.longitude,
    this.instructions,
    required this.isDefault,
  });

  final String id;
  final String label;
  final String recipientName;
  final String recipientPhone;
  final String addressLine;
  final String? landmark;
  final String city;
  final String countryCode;
  final double latitude;
  final double longitude;
  final String? instructions;
  final bool isDefault;

  MapCoordinates get coordinates => MapCoordinates(latitude: latitude, longitude: longitude);

  factory DeliveryAddress.fromJson(Map<String, dynamic> json) {
    return DeliveryAddress(
      id: (json['id'] as String?) ?? '',
      label: (json['label'] as String?) ?? 'Adresse',
      recipientName: (json['recipientName'] as String?) ?? '',
      recipientPhone: (json['recipientPhone'] as String?) ?? '',
      addressLine: (json['addressLine'] as String?) ?? '',
      landmark: json['landmark'] as String?,
      city: (json['city'] as String?) ?? '',
      countryCode: (json['countryCode'] as String?) ?? 'BF',
      latitude: (json['latitude'] as num?)?.toDouble() ?? 12.3714,
      longitude: (json['longitude'] as num?)?.toDouble() ?? -1.5197,
      instructions: json['instructions'] as String?,
      isDefault: (json['isDefault'] as bool?) ?? false,
    );
  }
}

class DeliveryAddressDraft {
  const DeliveryAddressDraft({
    required this.label,
    required this.recipientName,
    required this.recipientPhone,
    required this.addressLine,
    this.landmark,
    required this.city,
    required this.countryCode,
    required this.latitude,
    required this.longitude,
    this.instructions,
    this.isDefault = false,
  });

  final String label;
  final String recipientName;
  final String recipientPhone;
  final String addressLine;
  final String? landmark;
  final String city;
  final String countryCode;
  final double latitude;
  final double longitude;
  final String? instructions;
  final bool isDefault;

  Map<String, dynamic> toJson() => {
        'label': label,
        'recipientName': recipientName,
        'recipientPhone': recipientPhone,
        'addressLine': addressLine,
        if (landmark != null && landmark!.trim().isNotEmpty) 'landmark': landmark!.trim(),
        'city': city,
        'countryCode': countryCode,
        'latitude': latitude,
        'longitude': longitude,
        if (instructions != null && instructions!.trim().isNotEmpty)
          'instructions': instructions!.trim(),
        'isDefault': isDefault,
      };
}

class ResolvedMapPin {
  const ResolvedMapPin({
    required this.coordinates,
    required this.countryCode,
    required this.suggestedCity,
    required this.suggestedAddressLine,
    this.suggestedLandmark,
    this.nearestZoneName,
    required this.estimatedFeeAmount,
    required this.distanceKm,
    required this.withinSearchRadius,
  });

  final MapCoordinates coordinates;
  final String countryCode;
  final String suggestedCity;
  final String suggestedAddressLine;
  final String? suggestedLandmark;
  final String? nearestZoneName;
  final int estimatedFeeAmount;
  final double distanceKm;
  final bool withinSearchRadius;

  factory ResolvedMapPin.fromJson(Map<String, dynamic> json) {
    final nearestZone = json['nearestZone'] as Map<String, dynamic>?;
    final estimated = (json['estimatedDelivery'] as Map<String, dynamic>?) ?? const {};
    return ResolvedMapPin(
      coordinates: MapCoordinates.fromJson(
        (json['coordinates'] as Map<String, dynamic>?) ?? const {},
      ),
      countryCode: (json['countryCode'] as String?) ?? 'BF',
      suggestedCity: (json['suggestedCity'] as String?) ?? '',
      suggestedAddressLine: (json['suggestedAddressLine'] as String?) ?? '',
      suggestedLandmark: json['suggestedLandmark'] as String?,
      nearestZoneName: nearestZone?['name'] as String?,
      estimatedFeeAmount: (estimated['feeAmount'] as num?)?.toInt() ?? 0,
      distanceKm: (estimated['distanceKm'] as num?)?.toDouble() ?? 0,
      withinSearchRadius: (estimated['withinSearchRadius'] as bool?) ?? true,
    );
  }
}

class DeliveryAddressesCatalog {
  const DeliveryAddressesCatalog({
    required this.addresses,
    required this.mapConfig,
  });

  final List<DeliveryAddress> addresses;
  final DeliveryMapConfig mapConfig;

  factory DeliveryAddressesCatalog.fromJson(Map<String, dynamic> json) {
    final rawList = (json['addresses'] as List<dynamic>?) ?? const [];
    return DeliveryAddressesCatalog(
      addresses: rawList
          .whereType<Map<String, dynamic>>()
          .map(DeliveryAddress.fromJson)
          .toList(),
      mapConfig: DeliveryMapConfig.fromJson(
        (json['mapConfig'] as Map<String, dynamic>?) ?? const {},
      ),
    );
  }
}
