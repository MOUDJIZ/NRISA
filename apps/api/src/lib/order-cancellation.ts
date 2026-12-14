import type { EnvBindings } from '../types/env';
import { recordAdminAuditLog } from './admin-audit';
import { closeDeliveryTracker } from './delivery-tracking';
import { AppError } from './errors';
import { appendLedgerEntry, ensureUserWallet } from './ledger';
import { dispatchUserNotification } from './notifications';
import {
  recordDocumentStockMovement,
  recordOrderStatusEvent,
} from './order-lifecycle';
import type { OrderStatus } from './orders';
import { recordSecurityEvent } from './security-alerts';
import { getSetting, type DeliveryRulesSetting } from './settings';
import type { SmsProvider } from './sms';

export type CancellationActorRole = 'buyer' | 'seller' | 'admin';

export const DEFAULT_FREE_CANCEL_WINDOW_MINUTES = 15;

export interface CancellationPolicyDecision {
  allowed: boolean;
  denyCode?: string;
  denyMessage?: string;
  restoreStock: boolean;
  refundAmount: number;
  retainedAmount: number;
  withinFreeWindow: boolean;
}

function parseSqlUtcMs(raw: string | null | undefined): number {
  if (!raw) return 0;
  const normalized = raw.includes('T') ? raw : `${raw.replace(' ', 'T')}Z`;
  const ms = Date.parse(normalized);
  return Number.isNaN(ms) ? 0 : ms;
}

/**
 * Calcul pur des règles d'annulation et de remboursement selon les paramètres réglés par l'admin.
 */
export function evaluateOrderCancellationPolicy(params: {
  status: OrderStatus;
  subtotalAmount: number;
  deliveryFee: number;
  totalAmount: number;
  paidAtMs: number;
  nowMs: number;
  actorRole: CancellationActorRole;
  deliveryRules: DeliveryRulesSetting;
}): CancellationPolicyDecision {
  const allowClientCancel = params.deliveryRules.allowClientCancelBeforePickup ?? true;
  const freeWindowMinutes =
    params.deliveryRules.freeCancelWindowMinutes ?? DEFAULT_FREE_CANCEL_WINDOW_MINUTES;
  const refundDeliveryAfterCourier =
    params.deliveryRules.refundDeliveryFeeAfterCourierAssigned ?? false;
  const penaltyPercent = Math.min(
    50,
    Math.max(0, Number(params.deliveryRules.cancellationPenaltyPercent ?? 0) || 0),
  );

  if (params.status === 'cancelled') {
    return {
      allowed: false,
      denyCode: 'ORDER_ALREADY_CANCELLED',
      denyMessage: 'Cette commande a déjà été annulée.',
      restoreStock: false,
      refundAmount: 0,
      retainedAmount: 0,
      withinFreeWindow: false,
    };
  }

  if (params.status === 'pending_payment') {
    return {
      allowed: true,
      restoreStock: false,
      refundAmount: 0,
      retainedAmount: 0,
      withinFreeWindow: true,
    };
  }

  if (params.status === 'picked_up' || params.status === 'in_transit' || params.status === 'delivered') {
    if (params.actorRole !== 'admin') {
      return {
        allowed: false,
        denyCode: 'ORDER_ALREADY_PICKED_UP',
        denyMessage:
          'Cette commande a déjà été récupérée par le livreur et ne peut plus être annulée directement. Ouvrez un litige si nécessaire.',
        restoreStock: false,
        refundAmount: 0,
        retainedAmount: 0,
        withinFreeWindow: false,
      };
    }
    return {
      allowed: true,
      restoreStock: false,
      refundAmount: Math.max(0, params.totalAmount),
      retainedAmount: 0,
      withinFreeWindow: false,
    };
  }

  if (params.actorRole === 'buyer' && !allowClientCancel) {
    return {
      allowed: false,
      denyCode: 'CLIENT_CANCELLATION_DISABLED',
      denyMessage:
        'L’annulation directe par le client est désactivée par les règles de la plateforme.',
      restoreStock: false,
      refundAmount: 0,
      retainedAmount: 0,
      withinFreeWindow: false,
    };
  }

  // Avant attribution d'un livreur (paid / awaiting_courier) ou annulation vendeur/admin -> 100 % remboursé
  if (
    params.status === 'paid' ||
    params.status === 'awaiting_courier' ||
    params.status === 'disputed' ||
    params.actorRole === 'seller' ||
    params.actorRole === 'admin'
  ) {
    return {
      allowed: true,
      restoreStock: params.status !== 'disputed',
      refundAmount: Math.max(0, params.totalAmount),
      retainedAmount: 0,
      withinFreeWindow: true,
    };
  }

  // Statut courier_assigned annulé par le client : appliquer délai gratuit + frais/pénalité réglés par l'admin
  const elapsedMs = params.paidAtMs > 0 ? Math.max(0, params.nowMs - params.paidAtMs) : Number.POSITIVE_INFINITY;
  const withinFreeWindow = elapsedMs <= freeWindowMinutes * 60_000;

  if (withinFreeWindow) {
    return {
      allowed: true,
      restoreStock: true,
      refundAmount: Math.max(0, params.totalAmount),
      retainedAmount: 0,
      withinFreeWindow: true,
    };
  }

  const deliveryRefund = refundDeliveryAfterCourier ? Math.max(0, params.deliveryFee) : 0;
  const penaltyAmount = Math.round((Math.max(0, params.subtotalAmount) * penaltyPercent) / 100);
  const subtotalRefund = Math.max(0, params.subtotalAmount - penaltyAmount);
  const refundAmount = Math.min(Math.max(0, params.totalAmount), subtotalRefund + deliveryRefund);
  const retainedAmount = Math.max(0, params.totalAmount - refundAmount);

  return {
    allowed: true,
    restoreStock: true,
    refundAmount,
    retainedAmount,
    withinFreeWindow: false,
  };
}

export interface CancelOrderResultDto {
  orderId: string;
  previousStatus: OrderStatus;
  status: 'cancelled';
  reason: string;
  stockRestored: boolean;
  refundAmount: number;
  retainedAmount: number;
  currency: string;
  refundId: string | null;
  ledgerEntryId: string | null;
  walletBalanceAfter: number | null;
}

export async function cancelOrderWithRules(
  env: EnvBindings,
  params: {
    orderId: string;
    actorId: string;
    actorRole: CancellationActorRole;
    reason: string;
    ipAddress: string | null;
    deviceInfo: string | null;
    smsProvider?: SmsProvider;
    nowMs?: number;
  },
): Promise<CancelOrderResultDto> {
  const cleanOrderId = params.orderId.trim();
  const cleanReason = params.reason.trim().replace(/\s+/g, ' ');
  if (cleanReason.length < 3 || cleanReason.length > 240) {
    throw new AppError(
      400,
      'VALIDATION_ERROR',
      'Veuillez indiquer un motif d’annulation (3 à 240 caractères).',
    );
  }

  const order = await env.DB.prepare(
    `SELECT
       o.id,
       o.buyer_id,
       o.seller_id,
       o.document_id,
       o.quantity,
       o.unit_price,
       o.subtotal_amount,
       o.delivery_fee,
       o.total_amount,
       o.currency,
       o.ledger_entry_id,
       o.status,
       o.paid_at,
       o.created_at,
       d.title AS document_title,
       d.stock_quantity AS current_stock,
       u.phone AS buyer_phone
     FROM orders o
     LEFT JOIN documents d ON d.id = o.document_id
     LEFT JOIN users u ON u.id = o.buyer_id
     WHERE o.id = ?
     LIMIT 1`,
  )
    .bind(cleanOrderId)
    .first<{
      id: string;
      buyer_id: string;
      seller_id: string;
      document_id: string;
      quantity: number;
      unit_price: number;
      subtotal_amount: number;
      delivery_fee: number;
      total_amount: number;
      currency: string;
      ledger_entry_id: string | null;
      status: OrderStatus;
      paid_at: string | null;
      created_at: string;
      document_title: string | null;
      current_stock: number | null;
      buyer_phone: string | null;
    }>();

  if (!order) {
    throw new AppError(404, 'ORDER_NOT_FOUND', 'Commande introuvable.');
  }

  if (params.actorRole === 'buyer' && order.buyer_id !== params.actorId) {
    throw new AppError(404, 'ORDER_NOT_FOUND', 'Commande introuvable.');
  }
  if (params.actorRole === 'seller' && order.seller_id !== params.actorId) {
    throw new AppError(404, 'ORDER_NOT_FOUND', 'Commande introuvable.');
  }

  const deliveryRules = await getSetting(env, 'delivery.rules');
  const subtotalAmount = order.subtotal_amount || order.unit_price * order.quantity;
  const nowMs = params.nowMs ?? Date.now();
  const paidAtMs = parseSqlUtcMs(order.paid_at ?? order.created_at);

  const decision = evaluateOrderCancellationPolicy({
    status: order.status,
    subtotalAmount,
    deliveryFee: order.delivery_fee,
    totalAmount: order.total_amount,
    paidAtMs,
    nowMs,
    actorRole: params.actorRole,
    deliveryRules,
  });

  if (!decision.allowed) {
    const httpStatus = decision.denyCode === 'CLIENT_CANCELLATION_DISABLED' ? 403 : 409;
    throw new AppError(
      httpStatus,
      decision.denyCode ?? 'ORDER_CANCELLATION_DENIED',
      decision.denyMessage ?? 'Annulation impossible pour cette commande.',
    );
  }

  // Transition atomique vers cancelled (empêche tout double remboursement concurrent)
  const cancelRes = await env.DB.prepare(
    `UPDATE orders
     SET status = 'cancelled',
         updated_at = datetime('now')
     WHERE id = ? AND status = ?`,
  )
    .bind(order.id, order.status)
    .run();

  if ((cancelRes.meta?.changes ?? 0) === 0) {
    throw new AppError(
      409,
      'ORDER_ALREADY_CANCELLED',
      'Le statut de cette commande vient d’être modifié.',
    );
  }

  // Annuler une éventuelle course en cours non livrée et clôturer son tracker GPS
  const activeDeliveryRow = await env.DB.prepare(
    `SELECT id FROM deliveries
     WHERE order_id = ? AND status NOT IN ('delivered', 'cancelled')
     LIMIT 1`,
  )
    .bind(order.id)
    .first<{ id: string }>();

  await env.DB.prepare(
    `UPDATE deliveries
     SET status = 'cancelled',
         updated_at = datetime('now')
     WHERE order_id = ? AND status NOT IN ('delivered', 'cancelled')`,
  )
    .bind(order.id)
    .run();

  if (activeDeliveryRow?.id) {
    await closeDeliveryTracker(env, activeDeliveryRow.id, 'order_cancelled');
  }

  // Restituer le stock chez le vendeur si la commande avait réservé du stock
  if (decision.restoreStock) {
    const stockBefore = order.current_stock ?? 0;
    await env.DB.prepare(
      `UPDATE documents
       SET stock_quantity = stock_quantity + ?,
           updated_at = datetime('now')
       WHERE id = ?`,
    )
      .bind(order.quantity, order.document_id)
      .run();

    await recordDocumentStockMovement(env.DB, {
      documentId: order.document_id,
      sellerId: order.seller_id,
      orderId: order.id,
      movementType: 'order_restored',
      delta: order.quantity,
      stockBefore,
      stockAfter: stockBefore + order.quantity,
      note: `Restitution stock après annulation (${params.actorRole}) : ${cleanReason}`,
      actorId: params.actorId,
    });
  }

  // Crédit du remboursement dans le portefeuille client (registre immuable + wallet_refunds)
  let refundId: string | null = null;
  let ledgerEntryId: string | null = null;
  let walletBalanceAfter: number | null = null;

  if (decision.refundAmount > 0) {
    const wallet = await ensureUserWallet(env, order.buyer_id);
    const idempotencyKey = `ord_cancel_refund_${order.id}`;

    const ledgerResult = await appendLedgerEntry(env.DB, {
      walletId: wallet.id,
      entryType: 'refund',
      direction: 'credit',
      amount: decision.refundAmount,
      currency: order.currency,
      referenceType: 'order_cancellation',
      referenceId: order.id,
      idempotencyKey,
      allowOnFrozenWallet: true,
      metadata: {
        orderId: order.id,
        cancelledByRole: params.actorRole,
        reason: cleanReason,
        originalTotalAmount: order.total_amount,
        retainedAmount: decision.retainedAmount,
        withinFreeWindow: decision.withinFreeWindow,
        description: `Remboursement annulation commande ${order.id}`,
      },
    });

    ledgerEntryId = ledgerResult.entry.id;
    walletBalanceAfter = ledgerResult.balanceAfter;
    refundId = `ref_${crypto.randomUUID().replace(/-/g, '').slice(0, 18)}`;

    await env.DB.prepare(
      `INSERT OR IGNORE INTO wallet_refunds (
         id, user_id, wallet_id, source_type, source_id, original_ledger_entry_id,
         amount, currency, reason, status, refund_ledger_entry_id, issued_by, idempotency_key
       )
       VALUES (?, ?, ?, 'order_cancellation', ?, ?, ?, ?, ?, 'completed', ?, ?, ?)`,
    )
      .bind(
        refundId,
        order.buyer_id,
        wallet.id,
        order.id,
        order.ledger_entry_id,
        decision.refundAmount,
        order.currency,
        cleanReason,
        ledgerResult.entry.id,
        params.actorRole === 'admin' ? params.actorId : null,
        idempotencyKey,
      )
      .run();
  }

  await recordOrderStatusEvent(env.DB, {
    orderId: order.id,
    fromStatus: order.status,
    toStatus: 'cancelled',
    actorId: params.actorId,
    actorRole: params.actorRole,
    note: cleanReason,
  });

  const docTitle = order.document_title ?? 'votre document';
  const buyerBody =
    decision.refundAmount > 0
      ? `Votre commande « ${docTitle} » a été annulée (${cleanReason}). ${decision.refundAmount} ${order.currency} ont été remboursés dans votre portefeuille.`
      : `Votre commande « ${docTitle} » a été annulée (${cleanReason}).`;

  await Promise.all([
    dispatchUserNotification(env, {
      userId: order.buyer_id,
      title: 'Commande annulée',
      body: buyerBody,
      channel: 'push',
      phone: order.buyer_phone,
      sendSms: decision.refundAmount > 0,
      smsProvider: params.smsProvider,
    }),
    dispatchUserNotification(env, {
      userId: order.seller_id,
      title: 'Commande annulée',
      body: decision.restoreStock
        ? `La commande « ${docTitle} » (x${order.quantity}) a été annulée. Votre stock a été automatiquement restitué.`
        : `La commande « ${docTitle} » a été annulée.`,
      channel: 'in_app',
    }),
    recordSecurityEvent(env.DB, {
      userId: params.actorId,
      eventType: 'order_cancelled',
      ipAddress: params.ipAddress,
      deviceInfo: params.deviceInfo,
      details: {
        orderId: order.id,
        actorRole: params.actorRole,
        previousStatus: order.status,
        reason: cleanReason,
        stockRestored: decision.restoreStock,
        refundAmount: decision.refundAmount,
        retainedAmount: decision.retainedAmount,
        refundId,
      },
    }),
    ...(params.actorRole === 'admin'
      ? [
          recordAdminAuditLog(env.DB, {
            adminId: params.actorId,
            action: 'ORDER_CANCELLED',
            targetType: 'orders',
            targetId: order.id,
            details: {
              reason: cleanReason,
              refundAmount: decision.refundAmount,
              retainedAmount: decision.retainedAmount,
            },
          }),
        ]
      : []),
  ]);

  return {
    orderId: order.id,
    previousStatus: order.status,
    status: 'cancelled',
    reason: cleanReason,
    stockRestored: decision.restoreStock,
    refundAmount: decision.refundAmount,
    retainedAmount: decision.retainedAmount,
    currency: order.currency,
    refundId,
    ledgerEntryId,
    walletBalanceAfter,
  };
}
