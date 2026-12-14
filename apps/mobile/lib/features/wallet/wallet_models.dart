enum WalletEntryType {
  topup('topup', 'Recharge'),
  payment('payment', 'Paiement'),
  earning('earning', 'Gain'),
  withdrawal('withdrawal', 'Retrait'),
  refund('refund', 'Remboursement'),
  commission('commission', 'Commission');

  const WalletEntryType(this.wireValue, this.label);

  final String wireValue;
  final String label;

  static WalletEntryType fromWire(String? raw) {
    return WalletEntryType.values.firstWhere(
      (e) => e.wireValue == raw,
      orElse: () => WalletEntryType.payment,
    );
  }
}

class WalletLedgerEntry {
  const WalletLedgerEntry({
    required this.id,
    required this.entryType,
    required this.direction,
    required this.amount,
    required this.currency,
    required this.referenceType,
    required this.referenceId,
    required this.createdAt,
  });

  final String id;
  final WalletEntryType entryType;
  final String direction;
  final int amount;
  final String currency;
  final String referenceType;
  final String referenceId;
  final String createdAt;

  bool get isCredit => direction == 'credit';

  factory WalletLedgerEntry.fromJson(Map<String, dynamic> json) {
    return WalletLedgerEntry(
      id: (json['id'] as String?) ?? '',
      entryType: WalletEntryType.fromWire(json['entryType'] as String?),
      direction: (json['direction'] as String?) ?? 'debit',
      amount: (json['amount'] as num?)?.toInt() ?? 0,
      currency: (json['currency'] as String?) ?? 'XOF',
      referenceType: (json['referenceType'] as String?) ?? '',
      referenceId: (json['referenceId'] as String?) ?? '',
      createdAt: (json['createdAt'] as String?) ?? '',
    );
  }
}

class WalletOverview {
  const WalletOverview({
    required this.id,
    required this.currency,
    required this.status,
    required this.hasPin,
    required this.dailyLimit,
    required this.dailySpent,
    required this.dailyRemaining,
    required this.balance,
    required this.totalCredits,
    required this.totalDebits,
    required this.entriesCount,
    required this.minTopup,
    required this.minWithdrawal,
    required this.recentEntries,
    this.adminDailyLimit = 500000,
    this.pinLockedUntil,
    this.recentAlertsCount = 0,
  });

  final String id;
  final String currency;
  final String status;
  final bool hasPin;
  final int dailyLimit;
  final int adminDailyLimit;
  final String? pinLockedUntil;
  final int recentAlertsCount;
  final int dailySpent;
  final int dailyRemaining;
  final int balance;
  final int totalCredits;
  final int totalDebits;
  final int entriesCount;
  final int minTopup;
  final int minWithdrawal;
  final List<WalletLedgerEntry> recentEntries;

  bool get isFrozen => status == 'frozen';

  factory WalletOverview.fromJson(Map<String, dynamic> json) {
    final walletMap = (json['wallet'] is Map<String, dynamic>)
        ? json['wallet'] as Map<String, dynamic>
        : const <String, dynamic>{};
    final rulesMap = (json['rules'] is Map<String, dynamic>)
        ? json['rules'] as Map<String, dynamic>
        : const <String, dynamic>{};
    final rawEntries = json['recentEntries'];

    final effectiveLimit = (walletMap['dailyLimit'] as num?)?.toInt() ?? 500000;
    final adminLimit = (walletMap['adminDailyLimit'] as num?)?.toInt() ??
        (rulesMap['dailyLimitXof'] as num?)?.toInt() ??
        effectiveLimit;

    return WalletOverview(
      id: (walletMap['id'] as String?) ?? '',
      currency: (walletMap['currency'] as String?) ?? 'XOF',
      status: (walletMap['status'] as String?) ?? 'active',
      hasPin: walletMap['hasPin'] == true,
      dailyLimit: effectiveLimit,
      adminDailyLimit: adminLimit,
      pinLockedUntil: walletMap['pinLockedUntil'] as String?,
      recentAlertsCount: (walletMap['recentAlertsCount'] as num?)?.toInt() ?? 0,
      dailySpent: (walletMap['dailySpent'] as num?)?.toInt() ?? 0,
      dailyRemaining: (walletMap['dailyRemaining'] as num?)?.toInt() ?? 500000,
      balance: (walletMap['balance'] as num?)?.toInt() ?? 0,
      totalCredits: (walletMap['totalCredits'] as num?)?.toInt() ?? 0,
      totalDebits: (walletMap['totalDebits'] as num?)?.toInt() ?? 0,
      entriesCount: (walletMap['entriesCount'] as num?)?.toInt() ?? 0,
      minTopup: (rulesMap['minTopupXof'] as num?)?.toInt() ?? 500,
      minWithdrawal: (rulesMap['minWithdrawalXof'] as num?)?.toInt() ?? 2000,
      recentEntries: rawEntries is List
          ? rawEntries
              .whereType<Map<String, dynamic>>()
              .map(WalletLedgerEntry.fromJson)
              .toList()
          : const <WalletLedgerEntry>[],
    );
  }
}

class WalletLedgerPage {
  const WalletLedgerPage({
    required this.balance,
    required this.currency,
    required this.entries,
    required this.total,
    required this.hasMore,
  });

  final int balance;
  final String currency;
  final List<WalletLedgerEntry> entries;
  final int total;
  final bool hasMore;

  factory WalletLedgerPage.fromJson(Map<String, dynamic> json) {
    final rawEntries = json['entries'];
    return WalletLedgerPage(
      balance: (json['balance'] as num?)?.toInt() ?? 0,
      currency: (json['currency'] as String?) ?? 'XOF',
      entries: rawEntries is List
          ? rawEntries
              .whereType<Map<String, dynamic>>()
              .map(WalletLedgerEntry.fromJson)
              .toList()
          : const <WalletLedgerEntry>[],
      total: (json['total'] as num?)?.toInt() ?? 0,
      hasMore: json['hasMore'] == true,
    );
  }
}

class WalletPaymentMethodOption {
  const WalletPaymentMethodOption({
    required this.id,
    required this.label,
    required this.enabled,
    required this.feePercent,
    required this.requiresPhone,
  });

  final String id;
  final String label;
  final bool enabled;
  final double feePercent;
  final bool requiresPhone;

  factory WalletPaymentMethodOption.fromJson(Map<String, dynamic> json) {
    return WalletPaymentMethodOption(
      id: (json['id'] as String?) ?? 'mobile_money',
      label: (json['label'] as String?) ?? 'Mobile Money',
      enabled: json['enabled'] == true,
      feePercent: (json['feePercent'] as num?)?.toDouble() ?? 0,
      requiresPhone: json['requiresPhone'] == true,
    );
  }
}

class WalletPaymentMethodsSnapshot {
  const WalletPaymentMethodsSnapshot({
    required this.countryCode,
    required this.currency,
    required this.minTopupAmount,
    required this.methods,
    this.defaultPhone,
  });

  final String countryCode;
  final String currency;
  final int minTopupAmount;
  final String? defaultPhone;
  final List<WalletPaymentMethodOption> methods;

  factory WalletPaymentMethodsSnapshot.fromJson(Map<String, dynamic> json) {
    final rawMethods = json['methods'];
    return WalletPaymentMethodsSnapshot(
      countryCode: (json['countryCode'] as String?) ?? 'BF',
      currency: (json['currency'] as String?) ?? 'XOF',
      minTopupAmount: (json['minTopupAmount'] as num?)?.toInt() ?? 500,
      defaultPhone: json['defaultPhone'] as String?,
      methods: rawMethods is List
          ? rawMethods
              .whereType<Map<String, dynamic>>()
              .map(WalletPaymentMethodOption.fromJson)
              .toList()
          : const <WalletPaymentMethodOption>[],
    );
  }
}

class WalletTopupTransaction {
  const WalletTopupTransaction({
    required this.id,
    required this.paymentMethod,
    required this.providerName,
    required this.currency,
    required this.amount,
    required this.feeAmount,
    required this.totalCharged,
    required this.status,
    required this.expiresAt,
    required this.createdAt,
    this.providerReference,
    this.checkoutUrl,
    this.instructions,
    this.failureReason,
  });

  final String id;
  final String paymentMethod;
  final String providerName;
  final String? providerReference;
  final String currency;
  final int amount;
  final int feeAmount;
  final int totalCharged;
  final String status;
  final String? checkoutUrl;
  final String? instructions;
  final String? failureReason;
  final String expiresAt;
  final String createdAt;

  factory WalletTopupTransaction.fromJson(Map<String, dynamic> json) {
    return WalletTopupTransaction(
      id: (json['id'] as String?) ?? '',
      paymentMethod: (json['paymentMethod'] as String?) ?? 'mobile_money',
      providerName: (json['providerName'] as String?) ?? 'nrisa_aggregator',
      providerReference: json['providerReference'] as String?,
      currency: (json['currency'] as String?) ?? 'XOF',
      amount: (json['amount'] as num?)?.toInt() ?? 0,
      feeAmount: (json['feeAmount'] as num?)?.toInt() ?? 0,
      totalCharged: (json['totalCharged'] as num?)?.toInt() ?? 0,
      status: (json['status'] as String?) ?? 'pending',
      checkoutUrl: json['checkoutUrl'] as String?,
      instructions: json['instructions'] as String?,
      failureReason: json['failureReason'] as String?,
      expiresAt: (json['expiresAt'] as String?) ?? '',
      createdAt: (json['createdAt'] as String?) ?? '',
    );
  }
}

class WalletSecurityAlert {
  const WalletSecurityAlert({
    required this.id,
    required this.eventType,
    required this.createdAt,
    required this.details,
    this.ipAddress,
  });

  final String id;
  final String eventType;
  final String createdAt;
  final String? ipAddress;
  final Map<String, dynamic> details;

  String get displayTitle {
    return switch (eventType) {
      'wallet_unusual_operation_alert' => 'Opération inhabituelle détectée',
      'wallet_pin_bruteforce_alert' => 'Tentatives répétées de code PIN',
      'wallet_daily_limit_exceeded' => 'Plafond journalier dépassé',
      'wallet_pin_set' => 'Code PIN activé',
      'wallet_pin_changed' => 'Code PIN modifié',
      'wallet_daily_limit_updated' => 'Plafond journalier ajusté',
      _ => eventType,
    };
  }

  factory WalletSecurityAlert.fromJson(Map<String, dynamic> json) {
    final rawDetails = json['details'];
    return WalletSecurityAlert(
      id: (json['id'] as String?) ?? '',
      eventType: (json['eventType'] as String?) ?? '',
      createdAt: (json['createdAt'] as String?) ?? '',
      ipAddress: json['ipAddress'] as String?,
      details: rawDetails is Map<String, dynamic> ? rawDetails : const <String, dynamic>{},
    );
  }
}

enum WalletOperationStatus {
  completed('completed', 'Confirmée'),
  pending('pending', 'En attente'),
  failed('failed', 'Échouée'),
  cancelled('cancelled', 'Annulée'),
  expired('expired', 'Expirée');

  const WalletOperationStatus(this.wireValue, this.label);

  final String wireValue;
  final String label;

  static WalletOperationStatus fromWire(String? raw) {
    return WalletOperationStatus.values.firstWhere(
      (s) => s.wireValue == raw,
      orElse: () => WalletOperationStatus.completed,
    );
  }
}

class WalletOperationItem {
  const WalletOperationItem({
    required this.id,
    required this.source,
    required this.receiptNumber,
    required this.entryType,
    required this.entryTypeLabel,
    required this.direction,
    required this.amount,
    required this.feeAmount,
    required this.totalAmount,
    required this.currency,
    required this.status,
    required this.statusLabel,
    required this.referenceType,
    required this.referenceId,
    required this.occurredAt,
    this.paymentMethod,
    this.providerName,
    this.providerReference,
    this.description,
    this.failureReason,
  });

  final String id;
  final String source;
  final String receiptNumber;
  final WalletEntryType entryType;
  final String entryTypeLabel;
  final String direction;
  final int amount;
  final int feeAmount;
  final int totalAmount;
  final String currency;
  final WalletOperationStatus status;
  final String statusLabel;
  final String referenceType;
  final String referenceId;
  final String? paymentMethod;
  final String? providerName;
  final String? providerReference;
  final String? description;
  final String? failureReason;
  final String occurredAt;

  bool get isCredit => direction == 'credit';

  factory WalletOperationItem.fromJson(Map<String, dynamic> json) {
    final entryType = WalletEntryType.fromWire(json['entryType'] as String?);
    final status = WalletOperationStatus.fromWire(json['status'] as String?);
    return WalletOperationItem(
      id: (json['id'] as String?) ?? '',
      source: (json['source'] as String?) ?? 'ledger',
      receiptNumber: (json['receiptNumber'] as String?) ?? '',
      entryType: entryType,
      entryTypeLabel: (json['entryTypeLabel'] as String?) ?? entryType.label,
      direction: (json['direction'] as String?) ?? 'debit',
      amount: (json['amount'] as num?)?.toInt() ?? 0,
      feeAmount: (json['feeAmount'] as num?)?.toInt() ?? 0,
      totalAmount: (json['totalAmount'] as num?)?.toInt() ?? 0,
      currency: (json['currency'] as String?) ?? 'XOF',
      status: status,
      statusLabel: (json['statusLabel'] as String?) ?? status.label,
      referenceType: (json['referenceType'] as String?) ?? '',
      referenceId: (json['referenceId'] as String?) ?? '',
      paymentMethod: json['paymentMethod'] as String?,
      providerName: json['providerName'] as String?,
      providerReference: json['providerReference'] as String?,
      description: json['description'] as String?,
      failureReason: json['failureReason'] as String?,
      occurredAt: (json['occurredAt'] as String?) ?? '',
    );
  }
}

class WalletOperationsPage {
  const WalletOperationsPage({
    required this.walletId,
    required this.currency,
    required this.operations,
    required this.total,
    required this.hasMore,
  });

  final String walletId;
  final String currency;
  final List<WalletOperationItem> operations;
  final int total;
  final bool hasMore;

  factory WalletOperationsPage.fromJson(Map<String, dynamic> json) {
    final rawOps = json['operations'];
    return WalletOperationsPage(
      walletId: (json['walletId'] as String?) ?? '',
      currency: (json['currency'] as String?) ?? 'XOF',
      operations: rawOps is List
          ? rawOps
              .whereType<Map<String, dynamic>>()
              .map(WalletOperationItem.fromJson)
              .toList()
          : const <WalletOperationItem>[],
      total: (json['total'] as num?)?.toInt() ?? 0,
      hasMore: json['hasMore'] == true,
    );
  }
}

class WalletReceipt {
  const WalletReceipt({
    required this.receiptNumber,
    required this.verificationHash,
    required this.issuedAt,
    required this.issuerName,
    required this.countryCode,
    required this.holderName,
    required this.walletId,
    required this.operation,
    required this.printableText,
    this.holderPhone,
    this.holderEmail,
    this.balanceAfter,
  });

  final String receiptNumber;
  final String verificationHash;
  final String issuedAt;
  final String issuerName;
  final String countryCode;
  final String holderName;
  final String? holderPhone;
  final String? holderEmail;
  final String walletId;
  final WalletOperationItem operation;
  final int? balanceAfter;
  final String printableText;

  factory WalletReceipt.fromJson(Map<String, dynamic> json) {
    final issuer = (json['issuer'] is Map<String, dynamic>)
        ? json['issuer'] as Map<String, dynamic>
        : const <String, dynamic>{};
    final holder = (json['accountHolder'] is Map<String, dynamic>)
        ? json['accountHolder'] as Map<String, dynamic>
        : const <String, dynamic>{};
    final opMap = (json['operation'] is Map<String, dynamic>)
        ? json['operation'] as Map<String, dynamic>
        : const <String, dynamic>{};

    return WalletReceipt(
      receiptNumber: (json['receiptNumber'] as String?) ?? '',
      verificationHash: (json['verificationHash'] as String?) ?? '',
      issuedAt: (json['issuedAt'] as String?) ?? '',
      issuerName: (issuer['name'] as String?) ?? 'NRISA',
      countryCode: (issuer['countryCode'] as String?) ?? 'BF',
      holderName: (holder['fullName'] as String?) ?? '',
      holderPhone: holder['phone'] as String?,
      holderEmail: holder['email'] as String?,
      walletId: (holder['walletId'] as String?) ?? '',
      operation: WalletOperationItem.fromJson(opMap),
      balanceAfter: (json['balanceAfter'] as num?)?.toInt(),
      printableText: (json['printableText'] as String?) ?? '',
    );
  }
}

class WalletWithdrawalRequest {
  const WalletWithdrawalRequest({
    required this.id,
    required this.requesterRole,
    required this.amount,
    required this.currency,
    required this.destinationPhone,
    required this.approvalMode,
    required this.delayHours,
    required this.eligibleAt,
    required this.status,
    required this.createdAt,
    this.operatorName,
    this.payoutReference,
    this.rejectionReason,
  });

  final String id;
  final String requesterRole;
  final int amount;
  final String currency;
  final String destinationPhone;
  final String? operatorName;
  final String approvalMode;
  final int delayHours;
  final String eligibleAt;
  final String status;
  final String? payoutReference;
  final String? rejectionReason;
  final String createdAt;

  String get statusLabel {
    return switch (status) {
      'pending' => 'En attente de validation',
      'approved' => 'Approuvé (programmé)',
      'completed' => 'Versé',
      'rejected' => 'Refusé (recrédité)',
      'cancelled' => 'Annulé (recrédité)',
      _ => status,
    };
  }

  factory WalletWithdrawalRequest.fromJson(Map<String, dynamic> json) {
    return WalletWithdrawalRequest(
      id: (json['id'] as String?) ?? '',
      requesterRole: (json['requesterRole'] as String?) ?? 'seller',
      amount: (json['amount'] as num?)?.toInt() ?? 0,
      currency: (json['currency'] as String?) ?? 'XOF',
      destinationPhone: (json['destinationPhone'] as String?) ?? '',
      operatorName: json['operatorName'] as String?,
      approvalMode: (json['approvalMode'] as String?) ?? 'manual',
      delayHours: (json['delayHours'] as num?)?.toInt() ?? 24,
      eligibleAt: (json['eligibleAt'] as String?) ?? '',
      status: (json['status'] as String?) ?? 'pending',
      payoutReference: json['payoutReference'] as String?,
      rejectionReason: json['rejectionReason'] as String?,
      createdAt: (json['createdAt'] as String?) ?? '',
    );
  }
}

class WalletWithdrawalsSnapshot {
  const WalletWithdrawalsSnapshot({
    required this.withdrawals,
    required this.total,
    required this.minWithdrawalXof,
    required this.withdrawalDelayHours,
    required this.withdrawalApproval,
  });

  final List<WalletWithdrawalRequest> withdrawals;
  final int total;
  final int minWithdrawalXof;
  final int withdrawalDelayHours;
  final String withdrawalApproval;

  factory WalletWithdrawalsSnapshot.fromJson(Map<String, dynamic> json) {
    final rawList = json['withdrawals'];
    final rules = (json['rules'] is Map<String, dynamic>)
        ? json['rules'] as Map<String, dynamic>
        : const <String, dynamic>{};
    return WalletWithdrawalsSnapshot(
      withdrawals: rawList is List
          ? rawList
              .whereType<Map<String, dynamic>>()
              .map(WalletWithdrawalRequest.fromJson)
              .toList()
          : const <WalletWithdrawalRequest>[],
      total: (json['total'] as num?)?.toInt() ?? 0,
      minWithdrawalXof: (rules['minWithdrawalXof'] as num?)?.toInt() ?? 2000,
      withdrawalDelayHours: (rules['withdrawalDelayHours'] as num?)?.toInt() ?? 24,
      withdrawalApproval: (rules['withdrawalApproval'] as String?) ?? 'manual',
    );
  }
}
