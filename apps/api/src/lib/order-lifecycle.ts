import type { EnvBindings } from '../types/env';
import { AppError } from './errors';
import { dispatchUserNotification } from './notifications';
import type { OrderStatus } from './orders';
import { getSetting } from './settings';
import type { SmsProvider } from './sms';

export type OrderActorRole = 'buyer' | 'seller' | 'courier' | 'admin' | 'system';
export type StockMovementType =
  | 'order_reserved'
  | 'order_restored'
  | 'seller_restock'
  | 'seller_adjustment';

export const LOW_STOCK_THRESHOLD = 3;
export const MAX_DOCUMENT_STOCK = 100_000;

export const ALLOWED_ORDER_TRANSITIONS: Record<OrderStatus, readonly OrderStatus[]> = {
  pending_payment: ['paid', 'cancelled'],
  paid: ['awaiting_courier', 'cancelled', 'disputed'],
  awaiting_courier: ['courier_assigned', 'cancelled', 'disputed'],
  courier_assigned: ['picked_up', 'awaiting_courier', 'cancelled', 'disputed'],
  picked_up: ['in_transit', 'disputed'],
  in_transit: ['delivered', 'disputed'],
  delivered: ['disputed'],
  disputed: ['delivered', 'cancelled'],
  cancelled: [],
};

export function canTransitionOrderStatus(from: OrderStatus, to: OrderStatus): boolean {
  return ALLOWED_ORDER_TRANSITIONS[from]?.includes(to) ?? false;
}

export interface OrderStatusEventDto {
  id: string;
  orderId: string;
  fromStatus: string | null;
  toStatus: string;
  actorId: string | null;
  actorRole: OrderActorRole;
  note: string | null;
  createdAt: string;
}

export interface StockMovementDto {
  id: string;
  documentId: string;
  sellerId: string;
  orderId: string | null;
  movementType: StockMovementType;
  delta: number;
  stockBefore: number;
  stockAfter: number;
  note: string | null;
  actorId: string | null;
  createdAt: string;
}

export interface OrderTrackingStepDto {
  code: OrderStatus;
  label: string;
  completed: boolean;
  current: boolean;
  reachedAt: string | null;
}

const TRACKING_STAGE_ORDER: ReadonlyArray<{ code: OrderStatus; label: string }> = [
  { code: 'paid', label: 'Commande payée' },
  { code: 'awaiting_courier', label: 'Recherche de livreur' },
  { code: 'courier_assigned', label: 'Livreur attribué' },
  { code: 'picked_up', label: 'Colis récupéré chez le vendeur' },
  { code: 'in_transit', label: 'Livreur en route' },
  { code: 'delivered', label: 'Document livré' },
];

export function buildClientTrackingSteps(
  currentStatus: OrderStatus,
  events: ReadonlyArray<OrderStatusEventDto>,
): OrderTrackingStepDto[] {
  const reachedAtByStatus = new Map<string, string>();
  for (const evt of events) {
    if (!reachedAtByStatus.has(evt.toStatus)) {
      reachedAtByStatus.set(evt.toStatus, evt.createdAt);
    }
  }

  const currentIdx = TRACKING_STAGE_ORDER.findIndex((s) => s.code === currentStatus);

  return TRACKING_STAGE_ORDER.map((stage, idx) => {
    const reachedAt = reachedAtByStatus.get(stage.code) ?? null;
    const isCompleted =
      currentIdx >= 0 ? idx < currentIdx || (stage.code === 'delivered' && currentStatus === 'delivered') : reachedAt !== null;
    const isCurrent = stage.code === currentStatus;
    return {
      code: stage.code,
      label: stage.label,
      completed: isCompleted,
      current: isCurrent,
      reachedAt,
    };
  });
}

export function buildOrderStageNotificationContent(params: {
  status: OrderStatus;
  documentTitle: string;
  note?: string | null;
}): { title: string; body: string } {
  const titleDoc = params.documentTitle || 'votre document';
  switch (params.status) {
    case 'paid':
      return {
        title: 'Commande payée',
        body: `Votre commande « ${titleDoc} » est confirmée et transmise au vendeur.`,
      };
    case 'awaiting_courier':
      return {
        title: 'Commande prête — recherche de livreur',
        body: `Le vendeur a préparé « ${titleDoc} ». Recherche d’un livreur proche en cours.`,
      };
    case 'courier_assigned':
      return {
        title: 'Commande acceptée par un livreur',
        body: `Un livreur a accepté votre commande « ${titleDoc} » et se dirige chez le vendeur.`,
      };
    case 'picked_up':
      return {
        title: 'Document récupéré chez le vendeur',
        body: `Votre livreur a récupéré « ${titleDoc} » et s’apprête à démarrer la course.`,
      };
    case 'in_transit':
      return {
        title: 'Livreur en route',
        body: `Votre livreur est en route avec « ${titleDoc} ». Préparez votre code de remise à 4 chiffres.`,
      };
    case 'delivered':
      return {
        title: 'Document livré',
        body: `Votre commande « ${titleDoc} » a bien été livrée. Merci pour votre confiance.`,
      };
    case 'cancelled':
      return {
        title: 'Commande annulée',
        body: params.note
          ? `Votre commande « ${titleDoc} » a été annulée : ${params.note}`
          : `Votre commande « ${titleDoc} » a été annulée.`,
      };
    case 'disputed':
      return {
        title: 'Litige ouvert sur la commande',
        body: `Un litige a été ouvert pour « ${titleDoc} ». Notre équipe support l’examine.`,
      };
    default:
      return {
        title: 'Mise à jour de votre commande',
        body: `Le statut de votre commande « ${titleDoc} » a été mis à jour.`,
      };
  }
}

export async function advanceOrderStatusWithNotification(
  env: EnvBindings,
  params: {
    orderId: string;
    toStatus: OrderStatus;
    actorId: string | null;
    actorRole: OrderActorRole;
    note?: string | null;
    smsProvider?: SmsProvider;
  },
): Promise<{
  orderId: string;
  fromStatus: OrderStatus;
  toStatus: OrderStatus;
  event: OrderStatusEventDto;
}> {
  const row = await env.DB.prepare(
    `SELECT o.id, o.buyer_id, o.status, d.title AS document_title, u.phone AS buyer_phone
     FROM orders o
     LEFT JOIN documents d ON d.id = o.document_id
     LEFT JOIN users u ON u.id = o.buyer_id
     WHERE o.id = ?
     LIMIT 1`,
  )
    .bind(params.orderId.trim())
    .first<{
      id: string;
      buyer_id: string;
      status: OrderStatus;
      document_title: string | null;
      buyer_phone: string | null;
    }>();

  if (!row) {
    throw new AppError(404, 'ORDER_NOT_FOUND', 'Commande introuvable.');
  }
  if (!canTransitionOrderStatus(row.status, params.toStatus)) {
    throw new AppError(
      409,
      'INVALID_ORDER_TRANSITION',
      `Transition interdite : ${row.status} -> ${params.toStatus}.`,
    );
  }

  const updateRes = await env.DB.prepare(
    `UPDATE orders
     SET status = ?,
         updated_at = datetime('now')
     WHERE id = ? AND status = ?`,
  )
    .bind(params.toStatus, row.id, row.status)
    .run();

  if ((updateRes.meta?.changes ?? 0) === 0) {
    throw new AppError(409, 'INVALID_ORDER_TRANSITION', 'Le statut vient d’être modifié.');
  }

  const event = await recordOrderStatusEvent(env.DB, {
    orderId: row.id,
    fromStatus: row.status,
    toStatus: params.toStatus,
    actorId: params.actorId,
    actorRole: params.actorRole,
    note: params.note ?? null,
  });

  const notifContent = buildOrderStageNotificationContent({
    status: params.toStatus,
    documentTitle: row.document_title ?? 'votre document',
    note: params.note,
  });

  await dispatchUserNotification(env, {
    userId: row.buyer_id,
    title: notifContent.title,
    body: notifContent.body,
    channel: 'push',
    phone: row.buyer_phone,
    sendSms: params.toStatus === 'in_transit' || params.toStatus === 'delivered',
    smsProvider: params.smsProvider,
  });

  return {
    orderId: row.id,
    fromStatus: row.status,
    toStatus: params.toStatus,
    event,
  };
}

export async function recordOrderStatusEvent(
  db: D1Database,
  params: {
    orderId: string;
    fromStatus: OrderStatus | null;
    toStatus: OrderStatus;
    actorId: string | null;
    actorRole: OrderActorRole;
    note?: string | null;
  },
): Promise<OrderStatusEventDto> {
  const id = `oevt_${crypto.randomUUID().replace(/-/g, '').slice(0, 20)}`;
  const createdAt = new Date().toISOString().replace('T', ' ').slice(0, 19);

  await db
    .prepare(
      `INSERT INTO order_status_events (id, order_id, from_status, to_status, actor_id, actor_role, note, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(
      id,
      params.orderId,
      params.fromStatus,
      params.toStatus,
      params.actorId,
      params.actorRole,
      params.note ?? null,
      createdAt,
    )
    .run();

  return {
    id,
    orderId: params.orderId,
    fromStatus: params.fromStatus,
    toStatus: params.toStatus,
    actorId: params.actorId,
    actorRole: params.actorRole,
    note: params.note ?? null,
    createdAt,
  };
}

export async function listOrderStatusEvents(
  db: D1Database,
  orderId: string,
): Promise<OrderStatusEventDto[]> {
  const res = await db
    .prepare(
      `SELECT id, order_id, from_status, to_status, actor_id, actor_role, note, created_at
       FROM order_status_events
       WHERE order_id = ?
       ORDER BY created_at ASC, rowid ASC`,
    )
    .bind(orderId)
    .all<{
      id: string;
      order_id: string;
      from_status: string | null;
      to_status: string;
      actor_id: string | null;
      actor_role: OrderActorRole;
      note: string | null;
      created_at: string;
    }>();

  return res.results.map((r) => ({
    id: r.id,
    orderId: r.order_id,
    fromStatus: r.from_status,
    toStatus: r.to_status,
    actorId: r.actor_id,
    actorRole: r.actor_role,
    note: r.note,
    createdAt: r.created_at,
  }));
}

export async function recordDocumentStockMovement(
  db: D1Database,
  params: {
    documentId: string;
    sellerId: string;
    orderId?: string | null;
    movementType: StockMovementType;
    delta: number;
    stockBefore: number;
    stockAfter: number;
    note?: string | null;
    actorId?: string | null;
  },
): Promise<StockMovementDto> {
  const id = `stkm_${crypto.randomUUID().replace(/-/g, '').slice(0, 20)}`;
  const createdAt = new Date().toISOString().replace('T', ' ').slice(0, 19);

  await db
    .prepare(
      `INSERT INTO document_stock_movements (
         id, document_id, seller_id, order_id, movement_type,
         delta, stock_before, stock_after, note, actor_id, created_at
       )
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(
      id,
      params.documentId,
      params.sellerId,
      params.orderId ?? null,
      params.movementType,
      params.delta,
      params.stockBefore,
      params.stockAfter,
      params.note ?? null,
      params.actorId ?? null,
      createdAt,
    )
    .run();

  return {
    id,
    documentId: params.documentId,
    sellerId: params.sellerId,
    orderId: params.orderId ?? null,
    movementType: params.movementType,
    delta: params.delta,
    stockBefore: params.stockBefore,
    stockAfter: params.stockAfter,
    note: params.note ?? null,
    actorId: params.actorId ?? null,
    createdAt,
  };
}

export async function adjustSellerDocumentStock(
  env: EnvBindings,
  params: {
    sellerId: string;
    documentId: string;
    mode: 'set' | 'delta';
    quantity: number;
    note?: string | null;
  },
) {
  if (params.mode !== 'set' && params.mode !== 'delta') {
    throw new AppError(400, 'VALIDATION_ERROR', 'mode doit être set ou delta.');
  }
  if (!Number.isInteger(params.quantity)) {
    throw new AppError(400, 'VALIDATION_ERROR', 'quantity doit être un nombre entier.');
  }

  const doc = await env.DB.prepare(
    `SELECT id, seller_id, title, doc_type, validation_status, stock_quantity
     FROM documents
     WHERE id = ? AND seller_id = ?
     LIMIT 1`,
  )
    .bind(params.documentId.trim(), params.sellerId)
    .first<{
      id: string;
      seller_id: string;
      title: string;
      doc_type: string;
      validation_status: string;
      stock_quantity: number;
    }>();

  if (!doc) {
    throw new AppError(404, 'DOCUMENT_NOT_FOUND', 'Document introuvable.');
  }
  if (doc.doc_type !== 'physical') {
    throw new AppError(
      400,
      'DOCUMENT_NOT_PHYSICAL',
      'La gestion du stock s’applique uniquement aux documents physiques.',
    );
  }
  if (doc.validation_status === 'withdrawn') {
    throw new AppError(
      403,
      'DOCUMENT_WITHDRAWN',
      'Impossible de modifier le stock d’un document retiré.',
    );
  }

  const stockBefore = doc.stock_quantity;
  const stockAfter = params.mode === 'set' ? params.quantity : stockBefore + params.quantity;

  if (stockAfter < 0 || stockAfter > MAX_DOCUMENT_STOCK) {
    throw new AppError(
      400,
      'INVALID_STOCK_QUANTITY',
      `Le stock final doit être compris entre 0 et ${MAX_DOCUMENT_STOCK}.`,
    );
  }

  const delta = stockAfter - stockBefore;
  const cleanNote =
    typeof params.note === 'string' && params.note.trim().length > 0
      ? params.note.trim().slice(0, 200)
      : null;

  await env.DB.prepare(
    `UPDATE documents
     SET stock_quantity = ?,
         updated_at = datetime('now')
     WHERE id = ? AND seller_id = ?`,
  )
    .bind(stockAfter, doc.id, params.sellerId)
    .run();

  const movement = await recordDocumentStockMovement(env.DB, {
    documentId: doc.id,
    sellerId: params.sellerId,
    movementType: delta >= 0 ? 'seller_restock' : 'seller_adjustment',
    delta,
    stockBefore,
    stockAfter,
    note: cleanNote ?? (delta >= 0 ? 'Réapprovisionnement vendeur' : 'Ajustement manuel du stock'),
    actorId: params.sellerId,
  });

  if (stockAfter === 0) {
    await env.DB.prepare(
      `INSERT INTO notifications (id, user_id, channel, title, body)
       VALUES (?, ?, 'in_app', ?, ?)`,
    )
      .bind(
        `ntf_${crypto.randomUUID().replace(/-/g, '').slice(0, 18)}`,
        params.sellerId,
        'Rupture de stock',
        `Le stock de votre document « ${doc.title} » est désormais à 0. Pensez à le réapprovisionner.`,
      )
      .run();
  }

  return {
    documentId: doc.id,
    title: doc.title,
    stockBefore,
    stockAfter,
    delta,
    lowStockWarning: stockAfter <= LOW_STOCK_THRESHOLD,
    outOfStock: stockAfter === 0,
    movement,
  };
}

export async function listSellerDocumentStockHistory(
  env: EnvBindings,
  params: { sellerId: string; documentId: string; limit?: number },
): Promise<{ documentId: string; currentStock: number; movements: StockMovementDto[] }> {
  const doc = await env.DB.prepare(
    `SELECT id, stock_quantity FROM documents WHERE id = ? AND seller_id = ? LIMIT 1`,
  )
    .bind(params.documentId.trim(), params.sellerId)
    .first<{ id: string; stock_quantity: number }>();

  if (!doc) {
    throw new AppError(404, 'DOCUMENT_NOT_FOUND', 'Document introuvable.');
  }

  const safeLimit = Math.min(100, Math.max(1, Math.trunc(params.limit ?? 30)));
  const rows = await env.DB.prepare(
    `SELECT id, document_id, seller_id, order_id, movement_type, delta, stock_before, stock_after, note, actor_id, created_at
     FROM document_stock_movements
     WHERE document_id = ?
     ORDER BY created_at DESC, rowid DESC
     LIMIT ?`,
  )
    .bind(doc.id, safeLimit)
    .all<{
      id: string;
      document_id: string;
      seller_id: string;
      order_id: string | null;
      movement_type: StockMovementType;
      delta: number;
      stock_before: number;
      stock_after: number;
      note: string | null;
      actor_id: string | null;
      created_at: string;
    }>();

  return {
    documentId: doc.id,
    currentStock: doc.stock_quantity,
    movements: rows.results.map((r) => ({
      id: r.id,
      documentId: r.document_id,
      sellerId: r.seller_id,
      orderId: r.order_id,
      movementType: r.movement_type,
      delta: r.delta,
      stockBefore: r.stock_before,
      stockAfter: r.stock_after,
      note: r.note,
      actorId: r.actor_id,
      createdAt: r.created_at,
    })),
  };
}

export async function markSellerOrderReadyForCourier(
  env: EnvBindings,
  params: {
    sellerId: string;
    orderId: string;
    note?: string | null;
  },
) {
  const order = await env.DB.prepare(
    `SELECT
       o.id,
       o.buyer_id,
       o.seller_id,
       o.document_id,
       d.title AS document_title,
       o.status,
       o.delivery_fee,
       o.currency
     FROM orders o
     LEFT JOIN documents d ON d.id = o.document_id
     WHERE o.id = ? AND o.seller_id = ?
     LIMIT 1`,
  )
    .bind(params.orderId.trim(), params.sellerId)
    .first<{
      id: string;
      buyer_id: string;
      seller_id: string;
      document_id: string;
      document_title: string | null;
      status: OrderStatus;
      delivery_fee: number;
      currency: string;
    }>();

  if (!order) {
    throw new AppError(404, 'ORDER_NOT_FOUND', 'Commande introuvable.');
  }

  if (!canTransitionOrderStatus(order.status, 'awaiting_courier')) {
    throw new AppError(
      409,
      'INVALID_ORDER_TRANSITION',
      `Impossible de passer la commande du statut « ${order.status} » à « awaiting_courier ».`,
    );
  }

  const updateRes = await env.DB.prepare(
    `UPDATE orders
     SET status = 'awaiting_courier',
         updated_at = datetime('now')
     WHERE id = ? AND seller_id = ? AND status = ?`,
  )
    .bind(order.id, params.sellerId, order.status)
    .run();

  if ((updateRes.meta?.changes ?? 0) === 0) {
    throw new AppError(
      409,
      'INVALID_ORDER_TRANSITION',
      'Le statut de cette commande vient d’être modifié.',
    );
  }

  const deliveryRules = await getSetting(env, 'delivery.rules');
  const courierPayout = Math.min(
    order.delivery_fee,
    Math.round((order.delivery_fee * deliveryRules.courierSharePercent) / 100),
  );
  const deliveryId = `dlv_${crypto.randomUUID().replace(/-/g, '').slice(0, 18)}`;
  const acceptDeadlineAt = new Date(Date.now() + deliveryRules.acceptTimeoutSec * 1000)
    .toISOString()
    .replace('T', ' ')
    .slice(0, 19);

  await env.DB.prepare(
    `INSERT OR IGNORE INTO deliveries (
       id, order_id, status, delivery_fee, courier_payout, currency,
       search_radius_km, accept_deadline_at, dispatch_attempt
     )
     VALUES (?, ?, 'searching', ?, ?, ?, ?, ?, 1)`,
  )
    .bind(
      deliveryId,
      order.id,
      order.delivery_fee,
      courierPayout,
      order.currency,
      deliveryRules.searchRadiusKm,
      acceptDeadlineAt,
    )
    .run();

  const event = await recordOrderStatusEvent(env.DB, {
    orderId: order.id,
    fromStatus: order.status,
    toStatus: 'awaiting_courier',
    actorId: params.sellerId,
    actorRole: 'seller',
    note:
      typeof params.note === 'string' && params.note.trim().length > 0
        ? params.note.trim().slice(0, 200)
        : 'Commande préparée par le vendeur, recherche d’un livreur lancée.',
  });

  await env.DB.prepare(
    `INSERT INTO notifications (id, user_id, channel, title, body)
     VALUES (?, ?, 'in_app', ?, ?)`,
  )
    .bind(
      `ntf_${crypto.randomUUID().replace(/-/g, '').slice(0, 18)}`,
      order.buyer_id,
      'Commande prête pour livraison',
      `Le vendeur a préparé « ${order.document_title ?? 'votre document'} ». Nous recherchons un livreur proche.`,
    )
    .run();

  const deliveryRow = await env.DB.prepare(
    'SELECT id, status, delivery_fee, courier_payout, currency FROM deliveries WHERE order_id = ? LIMIT 1',
  )
    .bind(order.id)
    .first<{
      id: string;
      status: string;
      delivery_fee: number;
      courier_payout: number;
      currency: string;
    }>();

  return {
    orderId: order.id,
    previousStatus: order.status,
    status: 'awaiting_courier' as const,
    event,
    delivery: deliveryRow
      ? {
          id: deliveryRow.id,
          status: deliveryRow.status,
          deliveryFee: deliveryRow.delivery_fee,
          courierPayout: deliveryRow.courier_payout,
          currency: deliveryRow.currency,
        }
      : null,
  };
}
