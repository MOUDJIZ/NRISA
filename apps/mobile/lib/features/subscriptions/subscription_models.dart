class SubscriptionPlan {
  const SubscriptionPlan({
    required this.id,
    required this.code,
    required this.name,
    required this.billingPeriod,
    required this.durationDays,
    required this.priceAmount,
    required this.currency,
    required this.countryCode,
    this.description,
    this.categoryFilter,
  });

  final String id;
  final String code;
  final String name;
  final String? description;
  final String billingPeriod;
  final int durationDays;
  final int priceAmount;
  final String currency;
  final String countryCode;
  final String? categoryFilter;

  bool get isFreeTrial => priceAmount == 0 || billingPeriod == 'trial';

  String get periodLabel {
    return switch (billingPeriod) {
      'monthly' => 'Mensuel',
      'annual' => 'Annuel',
      'trial' => 'Essai gratuit',
      _ => '$durationDays jours',
    };
  }

  factory SubscriptionPlan.fromJson(Map<String, dynamic> json) {
    return SubscriptionPlan(
      id: (json['id'] as String?) ?? '',
      code: (json['code'] as String?) ?? '',
      name: (json['name'] as String?) ?? '',
      description: json['description'] as String?,
      billingPeriod: (json['billingPeriod'] as String?) ?? 'monthly',
      durationDays: (json['durationDays'] as num?)?.toInt() ?? 30,
      priceAmount: (json['priceAmount'] as num?)?.toInt() ?? 0,
      currency: (json['currency'] as String?) ?? 'XOF',
      countryCode: (json['countryCode'] as String?) ?? 'BF',
      categoryFilter: json['categoryFilter'] as String?,
    );
  }
}

class UserSubscription {
  const UserSubscription({
    required this.id,
    required this.planId,
    required this.status,
    required this.autoRenew,
    required this.paymentMethod,
    required this.pricePaid,
    required this.currency,
    required this.startsAt,
    required this.endsAt,
    this.planCode,
    this.planName,
    this.billingPeriod,
    this.categoryFilter,
    this.graceEndsAt,
    this.inGracePeriod = false,
    this.daysRemaining = 0,
    this.renewalAttempts = 0,
    this.lastRenewalError,
    this.revokedAt,
  });

  final String id;
  final String planId;
  final String? planCode;
  final String? planName;
  final String? billingPeriod;
  final String? categoryFilter;
  final String status;
  final bool autoRenew;
  final String paymentMethod;
  final int pricePaid;
  final String currency;
  final String startsAt;
  final String endsAt;
  final String? graceEndsAt;
  final bool inGracePeriod;
  final int daysRemaining;
  final int renewalAttempts;
  final String? lastRenewalError;
  final String? revokedAt;

  bool get isGracePeriod => status == 'grace_period' || inGracePeriod;

  String get statusLabel {
    return switch (status) {
      'active' => 'Actif',
      'grace_period' => 'Délai de grâce',
      'expired' => 'Expiré',
      'cancelled' => 'Annulé',
      _ => status,
    };
  }

  String? get renewalErrorLabel {
    return switch (lastRenewalError) {
      'INSUFFICIENT_BALANCE' => 'Solde du portefeuille insuffisant',
      'WALLET_FROZEN' => 'Portefeuille temporairement gelé',
      'PLAN_INACTIVE' => 'Formule non renouvelable',
      'DIGITAL_SALES_DISABLED' => 'Abonnements numériques suspendus',
      null || '' => null,
      _ => 'Échec du renouvellement automatique',
    };
  }

  factory UserSubscription.fromJson(Map<String, dynamic> json) {
    final status = (json['status'] as String?) ?? 'active';
    return UserSubscription(
      id: (json['id'] as String?) ?? '',
      planId: (json['planId'] as String?) ?? '',
      planCode: json['planCode'] as String?,
      planName: json['planName'] as String?,
      billingPeriod: json['billingPeriod'] as String?,
      categoryFilter: json['categoryFilter'] as String?,
      status: status,
      autoRenew: json['autoRenew'] == true,
      paymentMethod: (json['paymentMethod'] as String?) ?? 'wallet',
      pricePaid: (json['pricePaid'] as num?)?.toInt() ?? 0,
      currency: (json['currency'] as String?) ?? 'XOF',
      startsAt: (json['startsAt'] as String?) ?? '',
      endsAt: (json['endsAt'] as String?) ?? '',
      graceEndsAt: json['graceEndsAt'] as String?,
      inGracePeriod: json['inGracePeriod'] == true || status == 'grace_period',
      daysRemaining: (json['daysRemaining'] as num?)?.toInt() ?? 0,
      renewalAttempts: (json['renewalAttempts'] as num?)?.toInt() ?? 0,
      lastRenewalError: json['lastRenewalError'] as String?,
      revokedAt: json['revokedAt'] as String?,
    );
  }
}

class SubscriptionPaymentTx {
  const SubscriptionPaymentTx({
    required this.id,
    required this.paymentMethod,
    required this.amount,
    required this.feeAmount,
    required this.totalCharged,
    required this.currency,
    required this.status,
    this.providerReference,
    this.checkoutUrl,
    this.instructions,
  });

  final String id;
  final String paymentMethod;
  final String? providerReference;
  final int amount;
  final int feeAmount;
  final int totalCharged;
  final String currency;
  final String status;
  final String? checkoutUrl;
  final String? instructions;

  factory SubscriptionPaymentTx.fromJson(Map<String, dynamic> json) {
    return SubscriptionPaymentTx(
      id: (json['id'] as String?) ?? '',
      paymentMethod: (json['paymentMethod'] as String?) ?? 'mobile_money',
      providerReference: json['providerReference'] as String?,
      amount: (json['amount'] as num?)?.toInt() ?? 0,
      feeAmount: (json['feeAmount'] as num?)?.toInt() ?? 0,
      totalCharged: (json['totalCharged'] as num?)?.toInt() ?? 0,
      currency: (json['currency'] as String?) ?? 'XOF',
      status: (json['status'] as String?) ?? 'pending',
      checkoutUrl: json['checkoutUrl'] as String?,
      instructions: json['instructions'] as String?,
    );
  }
}

class SubscriptionsCatalog {
  const SubscriptionsCatalog({
    required this.countryCode,
    required this.plans,
    required this.gracePeriodDays,
    required this.autoRenewDefault,
    this.reminderDaysBefore = 3,
  });

  final String countryCode;
  final List<SubscriptionPlan> plans;
  final int gracePeriodDays;
  final bool autoRenewDefault;
  final int reminderDaysBefore;

  factory SubscriptionsCatalog.fromJson(Map<String, dynamic> json) {
    final rawPlans = json['plans'];
    final rules = (json['rules'] is Map<String, dynamic>)
        ? json['rules'] as Map<String, dynamic>
        : const <String, dynamic>{};
    return SubscriptionsCatalog(
      countryCode: (json['countryCode'] as String?) ?? 'BF',
      plans: rawPlans is List
          ? rawPlans
              .whereType<Map<String, dynamic>>()
              .map(SubscriptionPlan.fromJson)
              .toList()
          : const <SubscriptionPlan>[],
      gracePeriodDays: (rules['gracePeriodDays'] as num?)?.toInt() ?? 3,
      autoRenewDefault: rules['autoRenewDefault'] != false,
      reminderDaysBefore: (rules['reminderDaysBefore'] as num?)?.toInt() ?? 3,
    );
  }
}

class SubscriptionsOverview {
  const SubscriptionsOverview({
    required this.hasActiveAccess,
    required this.subscriptions,
    this.inGracePeriod = false,
    this.activeSubscription,
    this.latestExpiredSubscription,
  });

  final bool hasActiveAccess;
  final bool inGracePeriod;
  final UserSubscription? activeSubscription;
  final UserSubscription? latestExpiredSubscription;
  final List<UserSubscription> subscriptions;

  factory SubscriptionsOverview.fromJson(Map<String, dynamic> json) {
    final rawActive = json['activeSubscription'];
    final rawExpired = json['latestExpiredSubscription'];
    final rawList = json['subscriptions'];
    return SubscriptionsOverview(
      hasActiveAccess: json['hasActiveAccess'] == true,
      inGracePeriod: json['inGracePeriod'] == true,
      activeSubscription: rawActive is Map<String, dynamic>
          ? UserSubscription.fromJson(rawActive)
          : null,
      latestExpiredSubscription: rawExpired is Map<String, dynamic>
          ? UserSubscription.fromJson(rawExpired)
          : null,
      subscriptions: rawList is List
          ? rawList
              .whereType<Map<String, dynamic>>()
              .map(UserSubscription.fromJson)
              .toList()
          : const <UserSubscription>[],
    );
  }
}

class SubscribeResult {
  const SubscribeResult({
    required this.activated,
    this.subscription,
    this.paymentTransaction,
    this.balanceAfter,
  });

  final bool activated;
  final UserSubscription? subscription;
  final SubscriptionPaymentTx? paymentTransaction;
  final int? balanceAfter;

  factory SubscribeResult.fromJson(Map<String, dynamic> json) {
    final rawSub = json['subscription'];
    final rawTx = json['paymentTransaction'];
    return SubscribeResult(
      activated: json['activated'] == true,
      subscription: rawSub is Map<String, dynamic> ? UserSubscription.fromJson(rawSub) : null,
      paymentTransaction:
          rawTx is Map<String, dynamic> ? SubscriptionPaymentTx.fromJson(rawTx) : null,
      balanceAfter: (json['balanceAfter'] as num?)?.toInt(),
    );
  }
}
