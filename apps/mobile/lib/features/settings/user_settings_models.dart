enum AppearanceMode {
  system,
  light,
  dark;

  String get apiValue => switch (this) {
        AppearanceMode.system => 'system',
        AppearanceMode.light => 'light',
        AppearanceMode.dark => 'dark',
      };

  String get label => switch (this) {
        AppearanceMode.system => 'Système',
        AppearanceMode.light => 'Clair',
        AppearanceMode.dark => 'Sombre',
      };

  static AppearanceMode fromApi(String? value) {
    return switch (value?.trim().toLowerCase()) {
      'light' => AppearanceMode.light,
      'dark' => AppearanceMode.dark,
      _ => AppearanceMode.system,
    };
  }
}

String localeDisplayName(String code) {
  return switch (code.trim().toLowerCase()) {
    'fr' => 'Français',
    'en' => 'English',
    'ar' => 'العربية',
    'pt' => 'Português',
    'es' => 'Español',
    final other => other.toUpperCase(),
  };
}

class UserNotificationPreferences {
  const UserNotificationPreferences({
    this.pushOrders = true,
    this.pushSubscriptions = true,
    this.pushPromotions = true,
    this.smsSecurity = true,
    this.smsOrders = true,
  });

  factory UserNotificationPreferences.fromJson(Map<String, dynamic> json) {
    return UserNotificationPreferences(
      pushOrders: json['pushOrders'] as bool? ?? true,
      pushSubscriptions: json['pushSubscriptions'] as bool? ?? true,
      pushPromotions: json['pushPromotions'] as bool? ?? true,
      smsSecurity: json['smsSecurity'] as bool? ?? true,
      smsOrders: json['smsOrders'] as bool? ?? true,
    );
  }

  UserNotificationPreferences copyWith({
    bool? pushOrders,
    bool? pushSubscriptions,
    bool? pushPromotions,
    bool? smsSecurity,
    bool? smsOrders,
  }) {
    return UserNotificationPreferences(
      pushOrders: pushOrders ?? this.pushOrders,
      pushSubscriptions: pushSubscriptions ?? this.pushSubscriptions,
      pushPromotions: pushPromotions ?? this.pushPromotions,
      smsSecurity: smsSecurity ?? this.smsSecurity,
      smsOrders: smsOrders ?? this.smsOrders,
    );
  }

  Map<String, dynamic> toJson() => {
        'pushOrders': pushOrders,
        'pushSubscriptions': pushSubscriptions,
        'pushPromotions': pushPromotions,
        'smsSecurity': smsSecurity,
        'smsOrders': smsOrders,
      };

  final bool pushOrders;
  final bool pushSubscriptions;
  final bool pushPromotions;
  final bool smsSecurity;
  final bool smsOrders;
}

class UserPreferences {
  const UserPreferences({
    this.appearanceMode = AppearanceMode.system,
    this.notifications = const UserNotificationPreferences(),
    this.updatedAt,
  });

  factory UserPreferences.fromJson(Map<String, dynamic> json) {
    final notifMap = json['notifications'];
    return UserPreferences(
      appearanceMode: AppearanceMode.fromApi(json['appearanceMode'] as String?),
      notifications: notifMap is Map<String, dynamic>
          ? UserNotificationPreferences.fromJson(notifMap)
          : const UserNotificationPreferences(),
      updatedAt: json['updatedAt'] as String?,
    );
  }

  UserPreferences copyWith({
    AppearanceMode? appearanceMode,
    UserNotificationPreferences? notifications,
    String? updatedAt,
  }) {
    return UserPreferences(
      appearanceMode: appearanceMode ?? this.appearanceMode,
      notifications: notifications ?? this.notifications,
      updatedAt: updatedAt ?? this.updatedAt,
    );
  }

  final AppearanceMode appearanceMode;
  final UserNotificationPreferences notifications;
  final String? updatedAt;
}

class AccountDeletionBlocker {
  const AccountDeletionBlocker({
    required this.code,
    required this.message,
  });

  factory AccountDeletionBlocker.fromJson(Map<String, dynamic> json) {
    return AccountDeletionBlocker(
      code: (json['code'] as String?) ?? 'UNKNOWN_BLOCKER',
      message: (json['message'] as String?) ?? 'Condition bloquante détectée.',
    );
  }

  final String code;
  final String message;
}

class AccountDeletionEligibility {
  const AccountDeletionEligibility({
    required this.canDelete,
    required this.walletBalance,
    required this.blockers,
  });

  factory AccountDeletionEligibility.fromJson(Map<String, dynamic> json) {
    final rawBlockers = json['blockers'];
    final blockers = rawBlockers is List
        ? rawBlockers
            .whereType<Map<String, dynamic>>()
            .map(AccountDeletionBlocker.fromJson)
            .toList()
        : const <AccountDeletionBlocker>[];

    return AccountDeletionEligibility(
      canDelete: json['canDelete'] as bool? ?? blockers.isEmpty,
      walletBalance: (json['walletBalance'] as num?)?.toInt() ?? 0,
      blockers: blockers,
    );
  }

  final bool canDelete;
  final int walletBalance;
  final List<AccountDeletionBlocker> blockers;
}

class UserProfileInfo {
  const UserProfileInfo({
    required this.id,
    required this.fullName,
    this.email,
    this.phone,
    required this.countryCode,
    required this.preferredLocale,
    required this.roles,
    required this.phoneVerified,
    this.createdAt,
    this.updatedAt,
  });

  factory UserProfileInfo.fromJson(Map<String, dynamic> json) {
    final rawRoles = json['roles'];
    final roles = rawRoles is List
        ? rawRoles.whereType<String>().toList()
        : const <String>['client'];
    return UserProfileInfo(
      id: (json['id'] as String?) ?? '',
      fullName: (json['fullName'] as String?) ?? '',
      email: json['email'] as String?,
      phone: json['phone'] as String?,
      countryCode: (json['countryCode'] as String?) ?? 'BF',
      preferredLocale: (json['preferredLocale'] as String?) ?? 'fr',
      roles: roles,
      phoneVerified: json['phoneVerified'] as bool? ?? false,
      createdAt: json['createdAt'] as String?,
      updatedAt: json['updatedAt'] as String?,
    );
  }

  final String id;
  final String fullName;
  final String? email;
  final String? phone;
  final String countryCode;
  final String preferredLocale;
  final List<String> roles;
  final bool phoneVerified;
  final String? createdAt;
  final String? updatedAt;
}

class UserSettingsData {
  const UserSettingsData({
    required this.profile,
    required this.supportedLocales,
    required this.preferences,
    required this.deletionEligibility,
  });

  factory UserSettingsData.fromJson(Map<String, dynamic> json) {
    final rawLocales = json['supportedLocales'];
    final locales = rawLocales is List
        ? rawLocales.whereType<String>().where((e) => e.trim().isNotEmpty).toList()
        : const <String>['fr'];

    return UserSettingsData(
      profile: UserProfileInfo.fromJson(
        (json['profile'] as Map<String, dynamic>?) ?? const {},
      ),
      supportedLocales: locales.isEmpty ? const ['fr'] : locales,
      preferences: UserPreferences.fromJson(
        (json['preferences'] as Map<String, dynamic>?) ?? const {},
      ),
      deletionEligibility: AccountDeletionEligibility.fromJson(
        (json['deletionEligibility'] as Map<String, dynamic>?) ?? const {},
      ),
    );
  }

  UserSettingsData copyWith({
    UserProfileInfo? profile,
    List<String>? supportedLocales,
    UserPreferences? preferences,
    AccountDeletionEligibility? deletionEligibility,
  }) {
    return UserSettingsData(
      profile: profile ?? this.profile,
      supportedLocales: supportedLocales ?? this.supportedLocales,
      preferences: preferences ?? this.preferences,
      deletionEligibility: deletionEligibility ?? this.deletionEligibility,
    );
  }

  final UserProfileInfo profile;
  final List<String> supportedLocales;
  final UserPreferences preferences;
  final AccountDeletionEligibility deletionEligibility;
}

class AccountDeletionResult {
  const AccountDeletionResult({
    required this.ok,
    required this.deletedAt,
    required this.message,
  });

  factory AccountDeletionResult.fromJson(Map<String, dynamic> json) {
    return AccountDeletionResult(
      ok: json['ok'] as bool? ?? true,
      deletedAt: (json['deletedAt'] as String?) ?? '',
      message: (json['message'] as String?) ?? 'Compte supprimé.',
    );
  }

  final bool ok;
  final String deletedAt;
  final String message;
}
