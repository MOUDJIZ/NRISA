import 'dart:typed_data';

enum RoleRequestType {
  seller('seller', 'Vendeur'),
  courier('courier', 'Livreur');

  const RoleRequestType(this.wireValue, this.label);
  final String wireValue;
  final String label;
}

enum RoleRequestStatus {
  pending('pending', 'En attente'),
  approved('approved', 'Acceptée'),
  rejected('rejected', 'Refusée'),
  suspended('suspended', 'Suspendue');

  const RoleRequestStatus(this.wireValue, this.label);
  final String wireValue;
  final String label;

  static RoleRequestStatus fromWire(String raw) {
    return RoleRequestStatus.values.firstWhere(
      (s) => s.wireValue == raw,
      orElse: () => RoleRequestStatus.pending,
    );
  }
}

class OnboardingRules {
  const OnboardingRules({
    required this.sellerApproval,
    required this.courierApproval,
    required this.requiredCourierDocs,
    required this.maxAttachmentSizeBytes,
  });

  factory OnboardingRules.fromJson(Map<String, dynamic> json) {
    final rawDocs = json['requiredCourierDocs'];
    final docs = rawDocs is List
        ? rawDocs.whereType<String>().toList()
        : const <String>['id_card', 'driver_license'];
    return OnboardingRules(
      sellerApproval: (json['sellerApproval'] as String?) ?? 'manual',
      courierApproval: (json['courierApproval'] as String?) ?? 'manual',
      requiredCourierDocs: docs,
      maxAttachmentSizeBytes: (json['maxAttachmentSizeBytes'] as num?)?.toInt() ?? 5 * 1024 * 1024,
    );
  }

  final String sellerApproval;
  final String courierApproval;
  final List<String> requiredCourierDocs;
  final int maxAttachmentSizeBytes;
}

class RoleRequestAttachment {
  const RoleRequestAttachment({
    required this.id,
    required this.docType,
    required this.fileName,
    required this.mimeType,
    required this.sizeBytes,
    this.encrypted = true,
  });

  factory RoleRequestAttachment.fromJson(Map<String, dynamic> json) {
    return RoleRequestAttachment(
      id: json['id'] as String,
      docType: (json['docType'] as String?) ?? '',
      fileName: (json['fileName'] as String?) ?? 'piece',
      mimeType: (json['mimeType'] as String?) ?? 'application/octet-stream',
      sizeBytes: (json['sizeBytes'] as num?)?.toInt() ?? 0,
      encrypted: json['encrypted'] != false,
    );
  }

  Map<String, dynamic> toSubmissionJson() => {
        'id': id,
        'docType': docType,
        'fileName': fileName,
      };

  final String id;
  final String docType;
  final String fileName;
  final String mimeType;
  final int sizeBytes;
  final bool encrypted;
}

class RoleRequestItem {
  const RoleRequestItem({
    required this.id,
    required this.requestedRole,
    required this.status,
    required this.payload,
    required this.attachments,
    required this.createdAt,
    this.rejectionReason,
    this.reviewedAt,
  });

  factory RoleRequestItem.fromJson(Map<String, dynamic> json) {
    final rawRole = json['requestedRole'] as String?;
    final role = rawRole == 'courier' ? RoleRequestType.courier : RoleRequestType.seller;
    final rawAtt = json['attachments'];
    final attachments = rawAtt is List
        ? rawAtt.whereType<Map<String, dynamic>>().map(RoleRequestAttachment.fromJson).toList()
        : const <RoleRequestAttachment>[];

    return RoleRequestItem(
      id: json['id'] as String,
      requestedRole: role,
      status: RoleRequestStatus.fromWire((json['status'] as String?) ?? 'pending'),
      rejectionReason: json['rejectionReason'] as String?,
      payload: (json['payload'] as Map<String, dynamic>?) ?? const <String, dynamic>{},
      attachments: attachments,
      reviewedAt: json['reviewedAt'] as String?,
      createdAt: (json['createdAt'] as String?) ?? '',
    );
  }

  final String id;
  final RoleRequestType requestedRole;
  final RoleRequestStatus status;
  final String? rejectionReason;
  final Map<String, dynamic> payload;
  final List<RoleRequestAttachment> attachments;
  final String? reviewedAt;
  final String createdAt;
}

class RoleRequirementsSnapshot {
  const RoleRequirementsSnapshot({
    required this.rules,
    required this.activeRoles,
    required this.requests,
  });

  factory RoleRequirementsSnapshot.fromJson(Map<String, dynamic> json) {
    final rawRoles = json['activeRoles'];
    final activeRoles = rawRoles is List ? rawRoles.whereType<String>().toList() : const <String>[];
    final rawReqs = json['requests'];
    final requests = rawReqs is List
        ? rawReqs.whereType<Map<String, dynamic>>().map(RoleRequestItem.fromJson).toList()
        : const <RoleRequestItem>[];

    return RoleRequirementsSnapshot(
      rules: OnboardingRules.fromJson((json['rules'] as Map<String, dynamic>?) ?? const {}),
      activeRoles: activeRoles,
      requests: requests,
    );
  }

  final OnboardingRules rules;
  final List<String> activeRoles;
  final List<RoleRequestItem> requests;
}

class PickedAttachmentFile {
  const PickedAttachmentFile({
    required this.fileName,
    required this.mimeType,
    required this.bytes,
  });

  final String fileName;
  final String mimeType;
  final Uint8List bytes;
}
