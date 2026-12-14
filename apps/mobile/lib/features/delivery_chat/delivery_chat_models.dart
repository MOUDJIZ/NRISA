class DeliveryContact {
  const DeliveryContact({
    required this.role,
    required this.fullName,
    this.phone,
    this.maskedPhone,
    required this.canCall,
  });

  final String role;
  final String fullName;
  final String? phone;
  final String? maskedPhone;
  final bool canCall;

  String get roleLabel => switch (role) {
        'buyer' => 'Client',
        'seller' => 'Vendeur',
        'courier' => 'Livreur',
        _ => role,
      };

  factory DeliveryContact.fromJson(Map<String, dynamic> json) {
    return DeliveryContact(
      role: (json['role'] as String?) ?? '',
      fullName: (json['fullName'] as String?) ?? 'Participant',
      phone: json['phone'] as String?,
      maskedPhone: json['maskedPhone'] as String?,
      canCall: (json['canCall'] as bool?) ?? false,
    );
  }
}

class DeliveryChatMessage {
  const DeliveryChatMessage({
    required this.id,
    required this.deliveryId,
    required this.orderId,
    required this.senderId,
    required this.senderName,
    required this.senderRole,
    required this.recipientRole,
    required this.messageType,
    required this.body,
    required this.isMine,
    this.readAt,
    required this.createdAt,
  });

  final String id;
  final String deliveryId;
  final String orderId;
  final String senderId;
  final String senderName;
  final String senderRole;
  final String recipientRole;
  final String messageType;
  final String body;
  final bool isMine;
  final String? readAt;
  final String createdAt;

  String get senderRoleLabel => switch (senderRole) {
        'buyer' => 'Client',
        'seller' => 'Vendeur',
        'courier' => 'Livreur',
        'admin' => 'Support',
        _ => senderRole,
      };

  factory DeliveryChatMessage.fromJson(Map<String, dynamic> json) {
    return DeliveryChatMessage(
      id: (json['id'] as String?) ?? '',
      deliveryId: (json['deliveryId'] as String?) ?? '',
      orderId: (json['orderId'] as String?) ?? '',
      senderId: (json['senderId'] as String?) ?? '',
      senderName: (json['senderName'] as String?) ?? 'Utilisateur',
      senderRole: (json['senderRole'] as String?) ?? 'buyer',
      recipientRole: (json['recipientRole'] as String?) ?? 'all',
      messageType: (json['messageType'] as String?) ?? 'text',
      body: (json['body'] as String?) ?? '',
      isMine: (json['isMine'] as bool?) ?? false,
      readAt: json['readAt'] as String?,
      createdAt: (json['createdAt'] as String?) ?? '',
    );
  }
}

class DeliveryChatThread {
  const DeliveryChatThread({
    required this.deliveryId,
    required this.orderId,
    required this.deliveryStatus,
    required this.messagingActive,
    required this.viewerRole,
    required this.contacts,
    required this.messages,
  });

  final String deliveryId;
  final String orderId;
  final String deliveryStatus;
  final bool messagingActive;
  final String viewerRole;
  final List<DeliveryContact> contacts;
  final List<DeliveryChatMessage> messages;

  factory DeliveryChatThread.fromJson(Map<String, dynamic> json) {
    final contactsRaw = (json['contacts'] as List<dynamic>?) ?? const [];
    final messagesRaw = (json['messages'] as List<dynamic>?) ?? const [];
    return DeliveryChatThread(
      deliveryId: (json['deliveryId'] as String?) ?? '',
      orderId: (json['orderId'] as String?) ?? '',
      deliveryStatus: (json['deliveryStatus'] as String?) ?? '',
      messagingActive: (json['messagingActive'] as bool?) ?? false,
      viewerRole: (json['viewerRole'] as String?) ?? 'buyer',
      contacts: contactsRaw.whereType<Map<String, dynamic>>().map(DeliveryContact.fromJson).toList(),
      messages:
          messagesRaw.whereType<Map<String, dynamic>>().map(DeliveryChatMessage.fromJson).toList(),
    );
  }
}

class DeliveryCallIntent {
  const DeliveryCallIntent({
    required this.deliveryId,
    required this.targetRole,
    required this.targetName,
    required this.phone,
    required this.dialUri,
    required this.message,
  });

  final String deliveryId;
  final String targetRole;
  final String targetName;
  final String phone;
  final String dialUri;
  final DeliveryChatMessage message;

  factory DeliveryCallIntent.fromJson(Map<String, dynamic> json) {
    return DeliveryCallIntent(
      deliveryId: (json['deliveryId'] as String?) ?? '',
      targetRole: (json['targetRole'] as String?) ?? '',
      targetName: (json['targetName'] as String?) ?? '',
      phone: (json['phone'] as String?) ?? '',
      dialUri: (json['dialUri'] as String?) ?? '',
      message: DeliveryChatMessage.fromJson(
        (json['message'] as Map<String, dynamic>?) ?? const {},
      ),
    );
  }
}
