import type { EnvBindings } from '../types/env';
import { recordAdminAuditLog } from './admin-audit';
import { AppError } from './errors';
import { appendLedgerEntry, computeWalletBalance, ensureUserWallet } from './ledger';
import { recordSecurityEvent } from './security-alerts';
import type { SmsProvider } from './sms';

export type RefundSourceType =
  | 'order_cancellation'
  | 'dispute'
  | 'payment_adjustment'
  | 'subscription_cancellation';

export const VALID_REFUND_SOURCE_TYPES = new Set<RefundSourceType>([
  'order_cancellation',
  'dispute',
  'payment_adjustment',
  'subscription_cancellation',
]);

export interface WalletRefundRecord {
  id: string;
  userId: string;
  walletId: string;
  sourceType: RefundSourceType;
  sourceId: string;
  originalLedgerEntryId: string | null;
  amount: number;
  currency: string;
  reason: string;
  status: 'completed';
  refundLedgerEntryId: string;
  issuedBy: string | null;
  createdAt: string;
}

export interface AdminWalletRefundRecord extends WalletRefundRecord {
  userFullName: string | null;
  userEmail: string | null;
  userPhone: string | null;
}

interface RefundDbRow {
  id: string;
  user_id: string;
  wallet_id: string;
  source_type: RefundSourceType;
  source_id: string;
  original_ledger_entry_id: string | null;
  amount: number;
  currency: string;
  reason: string;
  status: 'completed';
  refund_ledger_entry_id: string;
  issued_by: string | null;
  created_at: string;
}

interface AdminRefundDbRow extends RefundDbRow {
  user_full_name: string | null;
  user_email: string | null;
  user_phone: string | null;
}

function formatRefund(row: RefundDbRow): WalletRefundRecord {
  return {
    id: row.id,
    userId: row.user_id,
    walletId: row.wallet_id,
    sourceType: row.source_type,
    sourceId: row.source_id,
    originalLedgerEntryId: row.original_ledger_entry_id,
    amount: row.amount,
    currency: row.currency,
    reason: row.reason,
    status: row.status,
    refundLedgerEntryId: row.refund_ledger_entry_id,
    issuedBy: row.issued_by,
    createdAt: row.created_at,
  };
}

function formatAdminRefund(row: AdminRefundDbRow): AdminWalletRefundRecord {
  return {
    ...formatRefund(row),
    userFullName: row.user_full_name,
    userEmail: row.user_email,
    userPhone: row.user_phone,
  };
}

export function parseRefundSourceType(
  raw: string | undefined,
  required = false,
): RefundSourceType | undefined {
  if (!raw || raw.trim() === '') {
    if (required) {
      throw new AppError(
        400,
        'VALIDATION_ERROR',
        'sourceType obligatoire (order_cancellation, dispute, payment_adjustment ou subscription_cancellation).',
      );
    }
    return undefined;
  }
  const clean = raw.trim().toLowerCase();
  if (VALID_REFUND_SOURCE_TYPES.has(clean as RefundSourceType)) {
    return clean as RefundSourceType;
  }
  throw new AppError(
    400,
    'VALIDATION_ERROR',
    'sourceType invalide (order_cancellation, dispute, payment_adjustment ou subscription_cancellation).',
  );
}

export async function issueWalletRefund(
  env: EnvBindings,
  params: {
    userId: string;
    amount: number;
    sourceType: RefundSourceType;
    sourceId: string;
    reason: string;
    originalLedgerEntryId?: string | null;
    issuedBy?: string | null;
    idempotencyKey?: string;
    ipAddress?: string | null;
    deviceInfo?: string | null;
    smsProvider?: SmsProvider;
  },
): Promise<{
  refund: WalletRefundRecord;
  duplicate: boolean;
  balanceAfter: number;
}> {
  const cleanUserId = params.userId.trim();
  const cleanSourceId = params.sourceId.trim();
  const cleanReason = params.reason.trim();
  const originalLedgerId = params.originalLedgerEntryId?.trim() || null;

  if (cleanUserId.length < 2 || cleanUserId.length > 128) {
    throw new AppError(400, 'VALIDATION_ERROR', 'Identifiant utilisateur invalide.');
  }
  if (!Number.isSafeInteger(params.amount) || params.amount <= 0) {
    throw new AppError(
      400,
      'VALIDATION_ERROR',
      'Le montant du remboursement doit être un entier strictement positif.',
    );
  }
  if (cleanSourceId.length < 2 || cleanSourceId.length > 128) {
    throw new AppError(400, 'VALIDATION_ERROR', 'Identifiant source du remboursement invalide.');
  }
  if (cleanReason.length < 5 || cleanReason.length > 500) {
    throw new AppError(
      400,
      'VALIDATION_ERROR',
      'Un motif explicite de remboursement est obligatoire (5 à 500 caractères).',
    );
  }

  const idemKey =
    params.idempotencyKey && params.idempotencyKey.trim().length >= 3
      ? params.idempotencyKey.trim().slice(0, 128)
      : `rfd_${params.sourceType}_${cleanSourceId}_${cleanUserId}`;

  // 1. Vérification d'idempotence avant toute écriture
  const existing = await env.DB.prepare(
    'SELECT * FROM wallet_refunds WHERE idempotency_key = ? LIMIT 1',
  )
    .bind(idemKey)
    .first<RefundDbRow>();

  if (existing) {
    const matches =
      existing.user_id === cleanUserId &&
      existing.amount === params.amount &&
      existing.source_type === params.sourceType &&
      existing.source_id === cleanSourceId;

    if (!matches) {
      throw new AppError(
        409,
        'IDEMPOTENCY_CONFLICT',
        'Cette clé d’idempotence correspond déjà à un remboursement différent.',
      );
    }

    const breakdown = await computeWalletBalance(env.DB, existing.wallet_id);
    return {
      refund: formatRefund(existing),
      duplicate: true,
      balanceAfter: breakdown.balance,
    };
  }

  const [userRow, wallet] = await Promise.all([
    env.DB.prepare('SELECT id, phone, full_name FROM users WHERE id = ? LIMIT 1')
      .bind(cleanUserId)
      .first<{ id: string; phone: string | null; full_name: string }>(),
    ensureUserWallet(env, cleanUserId),
  ]);

  if (!userRow) {
    throw new AppError(404, 'USER_NOT_FOUND', 'Utilisateur bénéficiaire introuvable.');
  }

  // 2. Contrôle anti-sur-remboursement si rattaché à une écriture de paiement originale
  if (originalLedgerId) {
    const originalEntry = await env.DB.prepare(
      `SELECT id, wallet_id, entry_type, direction, amount, currency
       FROM ledger_entries
       WHERE id = ?
       LIMIT 1`,
    )
      .bind(originalLedgerId)
      .first<{
        id: string;
        wallet_id: string;
        entry_type: string;
        direction: string;
        amount: number;
        currency: string;
      }>();

    if (!originalEntry || originalEntry.wallet_id !== wallet.id) {
      throw new AppError(
        404,
        'ORIGINAL_PAYMENT_NOT_FOUND',
        'Écriture de paiement originale introuvable pour ce portefeuille.',
      );
    }
    if (originalEntry.direction !== 'debit' || originalEntry.entry_type !== 'payment') {
      throw new AppError(
        400,
        'INVALID_REFUND_TARGET',
        'Seule une écriture de paiement (débit) peut faire l’objet d’un remboursement lié.',
      );
    }

    const refundedRow = await env.DB.prepare(
      'SELECT COALESCE(SUM(amount), 0) AS total_refunded FROM wallet_refunds WHERE original_ledger_entry_id = ?',
    )
      .bind(originalLedgerId)
      .first<{ total_refunded: number }>();

    const alreadyRefunded = refundedRow?.total_refunded ?? 0;
    const maxRefundable = Math.max(0, originalEntry.amount - alreadyRefunded);

    if (params.amount > maxRefundable) {
      throw new AppError(
        409,
        'REFUND_EXCEEDS_ORIGINAL_AMOUNT',
        `Le montant demandé (${params.amount} ${wallet.currency}) dépasse le solde remboursable (${maxRefundable} ${wallet.currency}) sur cette opération.`,
        {
          originalAmount: originalEntry.amount,
          alreadyRefunded,
          maxRefundable,
        },
      );
    }
  }

  // 3. Contrôle anti-sur-remboursement sur une commande physique existante
  if (params.sourceType === 'order_cancellation') {
    const orderRow = await env.DB.prepare(
      'SELECT id, buyer_id, total_amount FROM orders WHERE id = ? LIMIT 1',
    )
      .bind(cleanSourceId)
      .first<{ id: string; buyer_id: string; total_amount: number }>();

    if (orderRow) {
      if (orderRow.buyer_id !== cleanUserId) {
        throw new AppError(
          400,
          'ORDER_BUYER_MISMATCH',
          'L’utilisateur indiqué ne correspond pas à l’acheteur de cette commande.',
        );
      }
      const orderRefundedRow = await env.DB.prepare(
        `SELECT COALESCE(SUM(amount), 0) AS total_refunded
         FROM wallet_refunds
         WHERE source_type = 'order_cancellation' AND source_id = ?`,
      )
        .bind(cleanSourceId)
        .first<{ total_refunded: number }>();
      const alreadyRefunded = orderRefundedRow?.total_refunded ?? 0;
      const maxRefundable = Math.max(0, orderRow.total_amount - alreadyRefunded);
      if (params.amount > maxRefundable) {
        throw new AppError(
          409,
          'REFUND_EXCEEDS_ORIGINAL_AMOUNT',
          `Remboursement supérieur au montant restant remboursable de la commande (${maxRefundable} ${wallet.currency}).`,
          { originalAmount: orderRow.total_amount, alreadyRefunded, maxRefundable },
        );
      }
    }
  }

  const refundId = `rfd_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`;

  // 4. Crédit immuable dans le registre (autorisé même si portefeuille gelé pour ne jamais bloquer un remboursement)
  const ledgerResult = await appendLedgerEntry(env.DB, {
    walletId: wallet.id,
    entryType: 'refund',
    direction: 'credit',
    amount: params.amount,
    currency: wallet.currency,
    referenceType: params.sourceType,
    referenceId: cleanSourceId,
    idempotencyKey: `rfd_credit_${idemKey}`,
    allowOnFrozenWallet: true,
    metadata: {
      refundId,
      sourceType: params.sourceType,
      sourceId: cleanSourceId,
      originalLedgerEntryId: originalLedgerId,
      reason: cleanReason,
      issuedBy: params.issuedBy ?? 'system',
      description: `Remboursement (${params.sourceType}) : ${cleanReason}`,
    },
  });

  const insertRes = await env.DB.prepare(
    `INSERT OR IGNORE INTO wallet_refunds (
       id, user_id, wallet_id, source_type, source_id, original_ledger_entry_id,
       amount, currency, reason, status, refund_ledger_entry_id, issued_by, idempotency_key
     )
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'completed', ?, ?, ?)`,
  )
    .bind(
      refundId,
      cleanUserId,
      wallet.id,
      params.sourceType,
      cleanSourceId,
      originalLedgerId,
      params.amount,
      wallet.currency,
      cleanReason,
      ledgerResult.entry.id,
      params.issuedBy ?? null,
      idemKey,
    )
    .run();

  if ((insertRes.meta?.changes ?? 0) === 0) {
    const concurrent = await env.DB.prepare(
      'SELECT * FROM wallet_refunds WHERE idempotency_key = ? LIMIT 1',
    )
      .bind(idemKey)
      .first<RefundDbRow>();
    if (concurrent) {
      return {
        refund: formatRefund(concurrent),
        duplicate: true,
        balanceAfter: ledgerResult.balanceAfter,
      };
    }
  }

  if (params.issuedBy) {
    await recordAdminAuditLog(env.DB, {
      adminId: params.issuedBy,
      action: 'wallet_refund_issued',
      targetType: 'wallet_refund',
      targetId: refundId,
      details: {
        userId: cleanUserId,
        amount: params.amount,
        currency: wallet.currency,
        sourceType: params.sourceType,
        sourceId: cleanSourceId,
        originalLedgerEntryId: originalLedgerId,
        reason: cleanReason,
        refundLedgerEntryId: ledgerResult.entry.id,
      },
    });
  }

  await recordSecurityEvent(env.DB, {
    userId: cleanUserId,
    eventType: 'wallet_refund_issued',
    ipAddress: params.ipAddress ?? null,
    deviceInfo: params.deviceInfo ?? null,
    details: {
      refundId,
      amount: params.amount,
      currency: wallet.currency,
      sourceType: params.sourceType,
      sourceId: cleanSourceId,
      issuedBy: params.issuedBy ?? 'system',
    },
  });

  await env.DB.prepare(
    `INSERT INTO notifications (id, user_id, channel, title, body)
     VALUES (?, ?, 'in_app', ?, ?)`,
  )
    .bind(
      `notif_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`,
      cleanUserId,
      'Remboursement crédité',
      `Un remboursement de ${params.amount} ${wallet.currency} a été crédité dans votre portefeuille (${cleanReason}). Nouveau solde : ${ledgerResult.balanceAfter} ${wallet.currency}.`,
    )
    .run();

  if (params.smsProvider && userRow.phone) {
    await params.smsProvider.send({
      to: userRow.phone,
      purpose: 'security_alert',
      body: `NRISA : remboursement de ${params.amount} ${wallet.currency} crédité sur votre portefeuille (${cleanReason}).`,
    });
  }

  const created = await env.DB.prepare('SELECT * FROM wallet_refunds WHERE id = ? LIMIT 1')
    .bind(refundId)
    .first<RefundDbRow>();

  return {
    refund: formatRefund(created!),
    duplicate: false,
    balanceAfter: ledgerResult.balanceAfter,
  };
}

export async function listUserRefunds(
  env: EnvBindings,
  userId: string,
  options: { limit: number; offset: number },
): Promise<{
  refunds: WalletRefundRecord[];
  total: number;
  limit: number;
  offset: number;
  hasMore: boolean;
}> {
  const [countRow, rowsRes] = await Promise.all([
    env.DB.prepare('SELECT COUNT(*) AS total FROM wallet_refunds WHERE user_id = ?')
      .bind(userId)
      .first<{ total: number }>(),
    env.DB.prepare(
      `SELECT * FROM wallet_refunds
       WHERE user_id = ?
       ORDER BY created_at DESC, rowid DESC
       LIMIT ? OFFSET ?`,
    )
      .bind(userId, options.limit, options.offset)
      .all<RefundDbRow>(),
  ]);

  const total = countRow?.total ?? 0;
  const refunds = rowsRes.results.map(formatRefund);

  return {
    refunds,
    total,
    limit: options.limit,
    offset: options.offset,
    hasMore: options.offset + refunds.length < total,
  };
}

export async function listAdminRefunds(
  env: EnvBindings,
  options: {
    sourceType?: RefundSourceType;
    userId?: string;
    limit: number;
    offset: number;
  },
): Promise<{
  refunds: AdminWalletRefundRecord[];
  total: number;
  limit: number;
  offset: number;
  hasMore: boolean;
  summary: {
    totalCount: number;
    totalAmount: number;
  };
}> {
  const conditions: string[] = [];
  const bindings: unknown[] = [];
  if (options.sourceType) {
    conditions.push('r.source_type = ?');
    bindings.push(options.sourceType);
  }
  if (options.userId) {
    conditions.push('r.user_id = ?');
    bindings.push(options.userId);
  }
  const whereSql = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';

  const [countRow, rowsRes, summaryRow] = await Promise.all([
    env.DB.prepare(`SELECT COUNT(*) AS total FROM wallet_refunds r ${whereSql}`)
      .bind(...bindings)
      .first<{ total: number }>(),
    env.DB.prepare(
      `SELECT
         r.*,
         u.full_name AS user_full_name,
         u.email AS user_email,
         u.phone AS user_phone
       FROM wallet_refunds r
       LEFT JOIN users u ON u.id = r.user_id
       ${whereSql}
       ORDER BY r.created_at DESC, r.rowid DESC
       LIMIT ? OFFSET ?`,
    )
      .bind(...bindings, options.limit, options.offset)
      .all<AdminRefundDbRow>(),
    env.DB.prepare(
      'SELECT COUNT(*) AS total_count, COALESCE(SUM(amount), 0) AS total_amount FROM wallet_refunds',
    ).first<{ total_count: number; total_amount: number }>(),
  ]);

  const total = countRow?.total ?? 0;
  const refunds = rowsRes.results.map(formatAdminRefund);

  return {
    refunds,
    total,
    limit: options.limit,
    offset: options.offset,
    hasMore: options.offset + refunds.length < total,
    summary: {
      totalCount: summaryRow?.total_count ?? 0,
      totalAmount: summaryRow?.total_amount ?? 0,
    },
  };
}
