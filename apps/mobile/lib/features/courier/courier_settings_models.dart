enum CourierPayoutMethod {
  mobileMoney,
  bankTransfer;

  String get apiValue => switch (this) {
        CourierPayoutMethod.mobileMoney => 'mobile_money',
        CourierPayoutMethod.bankTransfer => 'bank_transfer',
      };

  String get label => switch (this) {
        CourierPayoutMethod.mobileMoney => 'Mobile Money',
        CourierPayoutMethod.bankTransfer => 'Virement bancaire',
      };

  static CourierPayoutMethod fromApi(String? value) {
    return value?.trim().toLowerCase() == 'bank_transfer'
        ? CourierPayoutMethod.bankTransfer
        : CourierPayoutMethod.mobileMoney;
  }
}

enum CourierVehicleOption {
  moto,
  velo,
  voiture,
  pied;

  String get apiValue => switch (this) {
        CourierVehicleOption.moto => 'moto',
        CourierVehicleOption.velo => 'velo',
        CourierVehicleOption.voiture => 'voiture',
        CourierVehicleOption.pied => 'pied',
      };

  String get label => switch (this) {
        CourierVehicleOption.moto => 'Moto',
        CourierVehicleOption.velo => 'Vélo',
        CourierVehicleOption.voiture => 'Voiture',
        CourierVehicleOption.pied => 'À pied',
      };

  static CourierVehicleOption fromApi(String? value) {
    return switch (value?.trim().toLowerCase()) {
      'velo' => CourierVehicleOption.velo,
      'voiture' => CourierVehicleOption.voiture,
      'pied' => CourierVehicleOption.pied,
      _ => CourierVehicleOption.moto,
    };
  }
}

const List<({String code, String shortLabel})> courierWeekdays = [
  (code: 'mon', shortLabel: 'Lun'),
  (code: 'tue', shortLabel: 'Mar'),
  (code: 'wed', shortLabel: 'Mer'),
  (code: 'thu', shortLabel: 'Jeu'),
  (code: 'fri', shortLabel: 'Ven'),
  (code: 'sat', shortLabel: 'Sam'),
  (code: 'sun', shortLabel: 'Dim'),
];

class CourierAvailabilitySettings {
  const CourierAvailabilitySettings({
    this.isOnline = false,
    this.availableDays = const ['mon', 'tue', 'wed', 'thu', 'fri', 'sat'],
    this.shiftStartTime = '08:00',
    this.shiftEndTime = '20:00',
    this.notifyNewOfferPush = true,
    this.notifyNewOfferSms = false,
  });

  factory CourierAvailabilitySettings.fromJson(Map<String, dynamic> json) {
    final rawDays = json['availableDays'];
    final days = rawDays is List
        ? rawDays.whereType<String>().toList()
        : const <String>['mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
    return CourierAvailabilitySettings(
      isOnline: json['isOnline'] as bool? ?? false,
      availableDays: days,
      shiftStartTime: (json['shiftStartTime'] as String?) ?? '08:00',
      shiftEndTime: (json['shiftEndTime'] as String?) ?? '20:00',
      notifyNewOfferPush: json['notifyNewOfferPush'] as bool? ?? true,
      notifyNewOfferSms: json['notifyNewOfferSms'] as bool? ?? false,
    );
  }

  Map<String, dynamic> toJson() => {
        'isOnline': isOnline,
        'availableDays': availableDays,
        'shiftStartTime': shiftStartTime,
        'shiftEndTime': shiftEndTime,
        'notifyNewOfferPush': notifyNewOfferPush,
        'notifyNewOfferSms': notifyNewOfferSms,
      };

  final bool isOnline;
  final List<String> availableDays;
  final String shiftStartTime;
  final String shiftEndTime;
  final bool notifyNewOfferPush;
  final bool notifyNewOfferSms;
}

class CourierZoneSettings {
  const CourierZoneSettings({
    this.vehicleType = CourierVehicleOption.moto,
    this.maxRadiusKm = 10,
    this.effectiveRadiusKm = 10,
    this.preferredCity,
    this.preferredZones = const [],
    this.baseLat,
    this.baseLng,
  });

  factory CourierZoneSettings.fromJson(Map<String, dynamic> json) {
    final rawZones = json['preferredZones'];
    final zones = rawZones is List ? rawZones.whereType<String>().toList() : const <String>[];
    return CourierZoneSettings(
      vehicleType: CourierVehicleOption.fromApi(json['vehicleType'] as String?),
      maxRadiusKm: (json['maxRadiusKm'] as num?)?.toDouble() ?? 10.0,
      effectiveRadiusKm: (json['effectiveRadiusKm'] as num?)?.toDouble() ?? 10.0,
      preferredCity: json['preferredCity'] as String?,
      preferredZones: zones,
      baseLat: (json['baseLat'] as num?)?.toDouble(),
      baseLng: (json['baseLng'] as num?)?.toDouble(),
    );
  }

  Map<String, dynamic> toJson() => {
        'vehicleType': vehicleType.apiValue,
        'maxRadiusKm': maxRadiusKm,
        'preferredCity': preferredCity,
        'preferredZones': preferredZones,
        if (baseLat != null && baseLng != null) 'baseLat': baseLat,
        if (baseLat != null && baseLng != null) 'baseLng': baseLng,
      };

  final CourierVehicleOption vehicleType;
  final double maxRadiusKm;
  final double effectiveRadiusKm;
  final String? preferredCity;
  final List<String> preferredZones;
  final double? baseLat;
  final double? baseLng;
}

class CourierPayoutSettings {
  const CourierPayoutSettings({
    this.method = CourierPayoutMethod.mobileMoney,
    this.operatorName,
    this.phone,
    this.accountName,
    this.bankIban,
    this.autoWithdrawEnabled = false,
    this.autoWithdrawThreshold,
  });

  factory CourierPayoutSettings.fromJson(Map<String, dynamic> json) {
    return CourierPayoutSettings(
      method: CourierPayoutMethod.fromApi(json['method'] as String?),
      operatorName: json['operatorName'] as String?,
      phone: json['phone'] as String?,
      accountName: json['accountName'] as String?,
      bankIban: json['bankIban'] as String?,
      autoWithdrawEnabled: json['autoWithdrawEnabled'] as bool? ?? false,
      autoWithdrawThreshold: (json['autoWithdrawThreshold'] as num?)?.toInt(),
    );
  }

  Map<String, dynamic> toJson() => {
        'method': method.apiValue,
        'operatorName': operatorName,
        'phone': phone,
        'accountName': accountName,
        'bankIban': bankIban,
        'autoWithdrawEnabled': autoWithdrawEnabled,
        'autoWithdrawThreshold': autoWithdrawThreshold,
      };

  final CourierPayoutMethod method;
  final String? operatorName;
  final String? phone;
  final String? accountName;
  final String? bankIban;
  final bool autoWithdrawEnabled;
  final int? autoWithdrawThreshold;
}

class CourierPlatformConstraints {
  const CourierPlatformConstraints({
    this.adminSearchRadiusKm = 15,
    this.minWithdrawalAmount = 2000,
    this.currency = 'XOF',
    this.courierSharePercent = 80,
  });

  factory CourierPlatformConstraints.fromJson(Map<String, dynamic> json) {
    return CourierPlatformConstraints(
      adminSearchRadiusKm: (json['adminSearchRadiusKm'] as num?)?.toDouble() ?? 15.0,
      minWithdrawalAmount: (json['minWithdrawalAmount'] as num?)?.toInt() ?? 2000,
      currency: (json['currency'] as String?) ?? 'XOF',
      courierSharePercent: (json['courierSharePercent'] as num?)?.toInt() ?? 80,
    );
  }

  final double adminSearchRadiusKm;
  final int minWithdrawalAmount;
  final String currency;
  final int courierSharePercent;
}

class CourierSettingsData {
  const CourierSettingsData({
    required this.availability,
    required this.zone,
    required this.payout,
    required this.platformConstraints,
    this.updatedAt,
  });

  factory CourierSettingsData.fromJson(Map<String, dynamic> json) {
    return CourierSettingsData(
      availability: CourierAvailabilitySettings.fromJson(
        (json['availability'] as Map<String, dynamic>?) ?? const {},
      ),
      zone: CourierZoneSettings.fromJson(
        (json['zone'] as Map<String, dynamic>?) ?? const {},
      ),
      payout: CourierPayoutSettings.fromJson(
        (json['payout'] as Map<String, dynamic>?) ?? const {},
      ),
      platformConstraints: CourierPlatformConstraints.fromJson(
        (json['platformConstraints'] as Map<String, dynamic>?) ?? const {},
      ),
      updatedAt: json['updatedAt'] as String?,
    );
  }

  final CourierAvailabilitySettings availability;
  final CourierZoneSettings zone;
  final CourierPayoutSettings payout;
  final CourierPlatformConstraints platformConstraints;
  final String? updatedAt;
}
