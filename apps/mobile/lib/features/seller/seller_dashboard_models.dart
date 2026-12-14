enum SellerDashboardPeriod {
  days7('7d', '7 jours'),
  days30('30d', '30 jours'),
  days90('90d', '90 jours'),
  all('all', 'Tout');

  const SellerDashboardPeriod(this.wireValue, this.label);
  final String wireValue;
  final String label;
}

class SellerOrderItem {
  const SellerOrderItem({
    required this.id,
    required this.documentId,
    required this.documentTitle,
    required this.buyerName,
    required this.quantity,
    required this.unitPrice,
    required this.grossAmount,
    required this.commissionAmount,
    required this.netSellerAmount,
    required this.currency,
    required this.status,
    this.deliveryStatus,
    required this.createdAt,
  });

  factory SellerOrderItem.fromJson(Map<String, dynamic> json) {
    return SellerOrderItem(
      id: (json['id'] as String?) ?? '',
      documentId: (json['documentId'] as String?) ?? '',
      documentTitle: (json['documentTitle'] as String?) ?? '',
      buyerName: (json['buyerName'] as String?) ?? '',
      quantity: (json['quantity'] as num?)?.toInt() ?? 1,
      unitPrice: (json['unitPrice'] as num?)?.toInt() ?? 0,
      grossAmount: (json['grossAmount'] as num?)?.toInt() ?? 0,
      commissionAmount: (json['commissionAmount'] as num?)?.toInt() ?? 0,
      netSellerAmount: (json['netSellerAmount'] as num?)?.toInt() ?? 0,
      currency: (json['currency'] as String?) ?? 'XOF',
      status: (json['status'] as String?) ?? 'paid',
      deliveryStatus: json['deliveryStatus'] as String?,
      createdAt: (json['createdAt'] as String?) ?? '',
    );
  }

  final String id;
  final String documentId;
  final String documentTitle;
  final String buyerName;
  final int quantity;
  final int unitPrice;
  final int grossAmount;
  final int commissionAmount;
  final int netSellerAmount;
  final String currency;
  final String status;
  final String? deliveryStatus;
  final String createdAt;

  String get statusLabel {
    return switch (status) {
      'paid' => 'Payée',
      'awaiting_courier' => 'Recherche livreur',
      'courier_assigned' => 'Livreur assigné',
      'picked_up' => 'Récupérée',
      'in_transit' => 'En livraison',
      'delivered' => 'Livrée',
      'cancelled' => 'Annulée',
      'disputed' => 'Litige',
      _ => status,
    };
  }
}

class SellerEarningEntry {
  const SellerEarningEntry({
    required this.id,
    required this.entryType,
    required this.direction,
    required this.amount,
    required this.currency,
    required this.referenceType,
    required this.referenceId,
    required this.createdAt,
  });

  factory SellerEarningEntry.fromJson(Map<String, dynamic> json) {
    return SellerEarningEntry(
      id: (json['id'] as String?) ?? '',
      entryType: (json['entryType'] as String?) ?? 'earning',
      direction: (json['direction'] as String?) ?? 'credit',
      amount: (json['amount'] as num?)?.toInt() ?? 0,
      currency: (json['currency'] as String?) ?? 'XOF',
      referenceType: (json['referenceType'] as String?) ?? '',
      referenceId: (json['referenceId'] as String?) ?? '',
      createdAt: (json['createdAt'] as String?) ?? '',
    );
  }

  final String id;
  final String entryType;
  final String direction;
  final int amount;
  final String currency;
  final String referenceType;
  final String referenceId;
  final String createdAt;
}

class SellerTopDocument {
  const SellerTopDocument({
    required this.id,
    required this.title,
    required this.docType,
    required this.priceAmount,
    required this.currency,
    required this.salesCount,
    required this.pagesRead,
  });

  factory SellerTopDocument.fromJson(Map<String, dynamic> json) {
    return SellerTopDocument(
      id: (json['id'] as String?) ?? '',
      title: (json['title'] as String?) ?? '',
      docType: (json['docType'] as String?) ?? 'physical',
      priceAmount: (json['priceAmount'] as num?)?.toInt() ?? 0,
      currency: (json['currency'] as String?) ?? 'XOF',
      salesCount: (json['salesCount'] as num?)?.toInt() ?? 0,
      pagesRead: (json['pagesRead'] as num?)?.toInt() ?? 0,
    );
  }

  final String id;
  final String title;
  final String docType;
  final int priceAmount;
  final String currency;
  final int salesCount;
  final int pagesRead;
}

class SellerDashboardSnapshot {
  const SellerDashboardSnapshot({
    required this.period,
    required this.currency,
    required this.walletBalance,
    required this.totalEarnings,
    required this.periodEarnings,
    required this.pendingEarnings,
    required this.withdrawnTotal,
    required this.minWithdrawal,
    required this.canRequestWithdrawal,
    required this.completedSalesCount,
    required this.activeOrdersCount,
    required this.grossSalesAmount,
    required this.digitalReadsCount,
    required this.digitalPagesRead,
    required this.documentsTotal,
    required this.documentsApproved,
    required this.documentsPending,
    required this.documentsLowStock,
    required this.activeOrders,
    required this.topDocuments,
    required this.recentEarnings,
  });

  factory SellerDashboardSnapshot.fromJson(Map<String, dynamic> json) {
    final earnings = json['earnings'] is Map<String, dynamic>
        ? json['earnings'] as Map<String, dynamic>
        : const <String, dynamic>{};
    final sales = json['sales'] is Map<String, dynamic>
        ? json['sales'] as Map<String, dynamic>
        : const <String, dynamic>{};
    final docs = json['documents'] is Map<String, dynamic>
        ? json['documents'] as Map<String, dynamic>
        : const <String, dynamic>{};

    final rawOrders = json['activeOrders'];
    final rawTop = json['topDocuments'];
    final rawEntries = json['recentEarnings'];

    return SellerDashboardSnapshot(
      period: (json['period'] as String?) ?? '30d',
      currency: (json['currency'] as String?) ?? 'XOF',
      walletBalance: (earnings['walletBalance'] as num?)?.toInt() ?? 0,
      totalEarnings: (earnings['totalEarnings'] as num?)?.toInt() ?? 0,
      periodEarnings: (earnings['periodEarnings'] as num?)?.toInt() ?? 0,
      pendingEarnings: (earnings['pendingEarnings'] as num?)?.toInt() ?? 0,
      withdrawnTotal: (earnings['withdrawnTotal'] as num?)?.toInt() ?? 0,
      minWithdrawal: (earnings['minWithdrawal'] as num?)?.toInt() ?? 2000,
      canRequestWithdrawal: earnings['canRequestWithdrawal'] == true,
      completedSalesCount: (sales['completedSalesCount'] as num?)?.toInt() ?? 0,
      activeOrdersCount: (sales['activeOrdersCount'] as num?)?.toInt() ?? 0,
      grossSalesAmount: (sales['grossSalesAmount'] as num?)?.toInt() ?? 0,
      digitalReadsCount: (sales['digitalReadsCount'] as num?)?.toInt() ?? 0,
      digitalPagesRead: (sales['digitalPagesRead'] as num?)?.toInt() ?? 0,
      documentsTotal: (docs['total'] as num?)?.toInt() ?? 0,
      documentsApproved: (docs['approved'] as num?)?.toInt() ?? 0,
      documentsPending: (docs['pending'] as num?)?.toInt() ?? 0,
      documentsLowStock: (docs['lowStockCount'] as num?)?.toInt() ?? 0,
      activeOrders: rawOrders is List
          ? rawOrders.whereType<Map<String, dynamic>>().map(SellerOrderItem.fromJson).toList()
          : const <SellerOrderItem>[],
      topDocuments: rawTop is List
          ? rawTop.whereType<Map<String, dynamic>>().map(SellerTopDocument.fromJson).toList()
          : const <SellerTopDocument>[],
      recentEarnings: rawEntries is List
          ? rawEntries.whereType<Map<String, dynamic>>().map(SellerEarningEntry.fromJson).toList()
          : const <SellerEarningEntry>[],
    );
  }

  final String period;
  final String currency;
  final int walletBalance;
  final int totalEarnings;
  final int periodEarnings;
  final int pendingEarnings;
  final int withdrawnTotal;
  final int minWithdrawal;
  final bool canRequestWithdrawal;
  final int completedSalesCount;
  final int activeOrdersCount;
  final int grossSalesAmount;
  final int digitalReadsCount;
  final int digitalPagesRead;
  final int documentsTotal;
  final int documentsApproved;
  final int documentsPending;
  final int documentsLowStock;
  final List<SellerOrderItem> activeOrders;
  final List<SellerTopDocument> topDocuments;
  final List<SellerEarningEntry> recentEarnings;
}
