class AuthUser {
  const AuthUser({
    required this.id,
    required this.fullName,
    required this.roles,
    required this.countryCode,
    required this.preferredLocale,
    this.phone,
    this.email,
  });

  factory AuthUser.fromJson(Map<String, dynamic> json) {
    final rawRoles = json['roles'];
    final roles = rawRoles is List
        ? rawRoles.whereType<String>().toList()
        : const <String>['client'];

    return AuthUser(
      id: json['id'] as String,
      fullName: json['fullName'] as String,
      phone: json['phone'] as String?,
      email: json['email'] as String?,
      roles: roles,
      countryCode: (json['countryCode'] as String?) ?? 'BF',
      preferredLocale: (json['preferredLocale'] as String?) ?? 'fr',
    );
  }

  Map<String, dynamic> toJson() => {
        'id': id,
        'fullName': fullName,
        'phone': phone,
        'email': email,
        'roles': roles,
        'countryCode': countryCode,
        'preferredLocale': preferredLocale,
      };

  final String id;
  final String fullName;
  final String? phone;
  final String? email;
  final List<String> roles;
  final String countryCode;
  final String preferredLocale;
}

class AuthSession {
  const AuthSession({
    required this.accessToken,
    required this.refreshToken,
    required this.expiresIn,
    required this.user,
    this.accessTokenExpiresAt,
  });

  factory AuthSession.fromJson(Map<String, dynamic> json) {
    return AuthSession(
      accessToken: json['accessToken'] as String,
      refreshToken: json['refreshToken'] as String,
      expiresIn: (json['expiresIn'] as num).toInt(),
      accessTokenExpiresAt: json['accessTokenExpiresAt'] as String?,
      user: AuthUser.fromJson(json['user'] as Map<String, dynamic>),
    );
  }

  Map<String, dynamic> toJson() => {
        'accessToken': accessToken,
        'refreshToken': refreshToken,
        'expiresIn': expiresIn,
        if (accessTokenExpiresAt != null) 'accessTokenExpiresAt': accessTokenExpiresAt,
        'user': user.toJson(),
      };

  final String accessToken;
  final String refreshToken;
  final int expiresIn;
  final String? accessTokenExpiresAt;
  final AuthUser user;
}

class OtpChannelConfig {
  const OtpChannelConfig({
    this.registrationChannelMode = 'both',
    this.defaultChannel = 'sms',
    this.emailEnabled = true,
    this.smsEnabled = true,
  });

  factory OtpChannelConfig.fromMetaJson(Map<String, dynamic> json) {
    final otp = json['otp'];
    if (otp is! Map<String, dynamic>) {
      return const OtpChannelConfig();
    }
    final mode = (otp['registrationChannelMode'] as String?) ?? 'both';
    final defaultCh = (otp['defaultChannel'] as String?) ?? 'sms';
    return OtpChannelConfig(
      registrationChannelMode: mode,
      defaultChannel: defaultCh,
      emailEnabled: otp['emailEnabled'] != false,
      smsEnabled: otp['smsEnabled'] != false,
    );
  }

  final String registrationChannelMode; // 'email' | 'sms' | 'both'
  final String defaultChannel; // 'email' | 'sms'
  final bool emailEnabled;
  final bool smsEnabled;

  bool get allowsEmail =>
      emailEnabled && (registrationChannelMode == 'email' || registrationChannelMode == 'both');

  bool get allowsSms =>
      smsEnabled && (registrationChannelMode == 'sms' || registrationChannelMode == 'both');

  bool get allowsChoice => allowsEmail && allowsSms;

  String get initialChannel {
    if (allowsChoice) {
      return defaultChannel == 'email' ? 'email' : 'sms';
    }
    return allowsEmail ? 'email' : 'sms';
  }
}

class RegisterChallenge {
  const RegisterChallenge({
    required this.phone,
    this.email,
    this.otpChannel = 'sms',
    this.otpTarget,
    required this.otpExpiresInSeconds,
    required this.resendCooldownSeconds,
    required this.termsVersion,
  });

  factory RegisterChallenge.fromJson(Map<String, dynamic> json) {
    final phone = (json['phone'] as String?) ?? '';
    final email = json['email'] as String?;
    final otpChannel = (json['otpChannel'] as String?) ?? (phone.isNotEmpty ? 'sms' : 'email');
    final otpTarget = (json['otpTarget'] as String?) ?? (otpChannel == 'email' ? email : phone);
    return RegisterChallenge(
      phone: phone,
      email: email,
      otpChannel: otpChannel,
      otpTarget: otpTarget,
      otpExpiresInSeconds: (json['otpExpiresInSeconds'] as num?)?.toInt() ?? 300,
      resendCooldownSeconds: (json['resendCooldownSeconds'] as num?)?.toInt() ?? 60,
      termsVersion: (json['termsVersion'] as String?) ?? '2026.1',
    );
  }

  final String phone;
  final String? email;
  final String otpChannel;
  final String? otpTarget;
  final int otpExpiresInSeconds;
  final int resendCooldownSeconds;
  final String termsVersion;

  bool get isEmailChannel => otpChannel == 'email';

  String get effectiveTarget {
    if (otpTarget != null && otpTarget!.isNotEmpty) return otpTarget!;
    if (isEmailChannel && email != null && email!.isNotEmpty) return email!;
    return phone;
  }
}

class ForgotPasswordChallenge {
  const ForgotPasswordChallenge({
    required this.message,
    required this.otpExpiresInSeconds,
    required this.resendCooldownSeconds,
  });

  factory ForgotPasswordChallenge.fromJson(Map<String, dynamic> json) {
    return ForgotPasswordChallenge(
      message: (json['message'] as String?) ??
          'Si un compte vérifié correspond à cet identifiant, un code de réinitialisation a été envoyé par SMS.',
      otpExpiresInSeconds: (json['otpExpiresInSeconds'] as num?)?.toInt() ?? 300,
      resendCooldownSeconds: (json['resendCooldownSeconds'] as num?)?.toInt() ?? 60,
    );
  }

  final String message;
  final int otpExpiresInSeconds;
  final int resendCooldownSeconds;
}

class ConnectedDevice {
  const ConnectedDevice({
    required this.family,
    required this.deviceLabel,
    required this.connectedAt,
    required this.lastActiveAt,
    required this.expiresAt,
    required this.isCurrent,
    this.ipAddress,
  });

  factory ConnectedDevice.fromJson(Map<String, dynamic> json) {
    return ConnectedDevice(
      family: json['family'] as String,
      deviceLabel: (json['deviceLabel'] as String?) ?? 'Appareil inconnu',
      ipAddress: json['ipAddress'] as String?,
      connectedAt: (json['connectedAt'] as String?) ?? '',
      lastActiveAt: (json['lastActiveAt'] as String?) ?? '',
      expiresAt: (json['expiresAt'] as String?) ?? '',
      isCurrent: json['isCurrent'] == true,
    );
  }

  final String family;
  final String deviceLabel;
  final String? ipAddress;
  final String connectedAt;
  final String lastActiveAt;
  final String expiresAt;
  final bool isCurrent;
}

class SecurityAlert {
  const SecurityAlert({
    required this.id,
    required this.channel,
    required this.title,
    required this.body,
    required this.createdAt,
    this.readAt,
  });

  factory SecurityAlert.fromJson(Map<String, dynamic> json) {
    return SecurityAlert(
      id: json['id'] as String,
      channel: (json['channel'] as String?) ?? 'in_app',
      title: (json['title'] as String?) ?? '',
      body: (json['body'] as String?) ?? '',
      readAt: json['readAt'] as String?,
      createdAt: (json['createdAt'] as String?) ?? '',
    );
  }

  final String id;
  final String channel;
  final String title;
  final String body;
  final String? readAt;
  final String createdAt;
}

class AuthApiException implements Exception {
  const AuthApiException({required this.code, required this.message, this.statusCode});

  final String code;
  final String message;
  final int? statusCode;

  @override
  String toString() => message;
}
