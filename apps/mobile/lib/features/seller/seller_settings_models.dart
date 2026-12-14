enum SellerPayoutMethod {
  mobileMoney,
  bankTransfer;

  String get apiValue => switch (this) {
        SellerPayoutMethod.mobileMoney => 'mobile_money',
        SellerPayoutMethod.bankTransfer => 'bank_transfer',
      };

  String get label => switch (this) {
        SellerPayoutMethod.mobileMoney => 'Mobile Money',
        SellerPayoutMethod.bankTransfer => 'Virement bancaire',
      };

  static SellerPayoutMethod fromApi(String? value) {
    return value?.trim().toLowerCase() == 'bank_transfer'
        ? SellerPayoutMethod.bankTransfer
        : SellerPayoutMethod.mobileMoney;
  }
}

class SellerPayoutSettings {
  const SellerPayoutSettings({
    this.method = SellerPayoutMethod.mobileMoney,
    this.operatorName,
    this.phone,
    this.accountName,
    this.bankIban,
    this.autoWithdrawEnabled = false,
    this.autoWithdrawThreshold,
  });

  factory SellerPayoutSettings.fromJson(Map<String, dynamic> json) {
    return SellerPayoutSettings(
      method: SellerPayoutMethod.fromApi(json['method'] as String?),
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

  final SellerPayoutMethod method;
  final String? operatorName;
  final String? phone;
  final String? accountName;
  final String? bankIban;
  final bool autoWithdrawEnabled;
  final int? autoWithdrawThreshold;
}

class SellerSalesPreferences {
  const SellerSalesPreferences({
    this.shopDisplayName,
    this.pickupAddress,
    this.pickupCity,
    this.pickupInstructions,
    this.acceptPhysicalOrders = true,
    this.vacationMode = false,
    this.vacationMessage,
    this.preparationLeadHours = 2,
    this.lowStockAlertThreshold = 3,
    this.notifyNewOrderSms = true,
    this.notifyLowStockPush = true,
  });

  factory SellerSalesPreferences.fromJson(Map<String, dynamic> json) {
    return SellerSalesPreferences(
      shopDisplayName: json['shopDisplayName'] as String?,
      pickupAddress: json['pickupAddress'] as String?,
      pickupCity: json['pickupCity'] as String?,
      pickupInstructions: json['pickupInstructions'] as String?,
      acceptPhysicalOrders: json['acceptPhysicalOrders'] as bool? ?? true,
      vacationMode: json['vacationMode'] as bool? ?? false,
      vacationMessage: json['vacationMessage'] as String?,
      preparationLeadHours: (json['preparationLeadHours'] as num?)?.toInt() ?? 2,
      lowStockAlertThreshold: (json['lowStockAlertThreshold'] as num?)?.toInt() ?? 3,
      notifyNewOrderSms: json['notifyNewOrderSms'] as bool? ?? true,
      notifyLowStockPush: json['notifyLowStockPush'] as bool? ?? true,
    );
  }

  Map<String, dynamic> toJson() => {
        'shopDisplayName': shopDisplayName,
        'pickupAddress': pickupAddress,
        'pickupCity': pickupCity,
        'pickupInstructions': pickupInstructions,
        'acceptPhysicalOrders': acceptPhysicalOrders,
        'vacationMode': vacationMode,
        'vacationMessage': vacationMessage,
        'preparationLeadHours': preparationLeadHours,
        'lowStockAlertThreshold': lowStockAlertThreshold,
        'notifyNewOrderSms': notifyNewOrderSms,
        'notifyLowStockPush': notifyLowStockPush,
      };

  final String? shopDisplayName;
  final String? pickupAddress;
  final String? pickupCity;
  final String? pickupInstructions;
  final bool acceptPhysicalOrders;
  final bool vacationMode;
  final String? vacationMessage;
  final int preparationLeadHours;
  final int lowStockAlertThreshold;
  final bool notifyNewOrderSms;
  final bool notifyLowStockPush;
}

class SellerPlatformConstraints {
  const SellerPlatformConstraints({
    this.minWithdrawalAmount = 2000,
    this.currency = 'XOF',
    this.allowPhysicalSales = true,
  });

  factory SellerPlatformConstraints.fromJson(Map<String, dynamic> json) {
    return SellerPlatformConstraints(
      minWithdrawalAmount: (json['minWithdrawalAmount'] as num?)?.toInt() ?? 2000,
      currency: (json['currency'] as String?) ?? 'XOF',
      allowPhysicalSales: json['allowPhysicalSales'] as bool? ?? true,
    );
  }

  final int minWithdrawalAmount;
  final String currency;
  final bool allowPhysicalSales;
}

class SellerSettingsData {
  const SellerSettingsData({
    required this.payout,
    required this.salesPreferences,
    required this.lowStockDocumentCount,
    required this.platformConstraints,
    this.updatedAt,
  });

  factory SellerSettingsData.fromJson(Map<String, dynamic> json) {
    return SellerSettingsData(
      payout: SellerPayoutSettings.fromJson(
        (json['payout'] as Map<String, dynamic>?) ?? const {},
      ),
      salesPreferences: SellerSalesPreferences.fromJson(
        (json['salesPreferences'] as Map<String, dynamic>?) ?? const {},
      ),
      lowStockDocumentCount: (json['lowStockDocumentCount'] as num?)?.toInt() ?? 0,
      platformConstraints: SellerPlatformConstraints.fromJson(
        (json['platformConstraints'] as Map<String, dynamic>?) ?? const {},
      ),
      updatedAt: json['updatedAt'] as String?,
    );
  }

  final SellerPayoutSettings payout;
  final SellerSalesPreferences salesPreferences;
  final int lowStockDocumentCount;
  final SellerPlatformConstraints platformConstraints;
  final String? updatedAt;
}
