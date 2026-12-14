import { Hono } from 'hono';
import type { AppContext } from '../types/env';
import { parseBoundedInt } from '../lib/admin-audit';
import { AppError } from '../lib/errors';
import { cancelOrderWithRules } from '../lib/order-cancellation';
import {
  buildClientTrackingSteps,
  type OrderActorRole,
  type OrderStatusEventDto,
} from '../lib/order-lifecycle';
import type { OrderStatus } from '../lib/orders';
import type { SmsProvider } from '../lib/sms';
import {
  requireAdminAuth,
  requireAdminPermission,
  requireRecentAdminReauth,
} from '../middleware/auth';

export interface AdminOrdersRoutesOptions {
  smsProvider?: SmsProvider;
}

const VALID_ORDER_STATUSES = new Set<OrderStatus>([
  'pending_payment',
  'paid',
  'awaiting_courier',
  'courier_assigned',
  'picked_up',
  'in_transit',
  'delivered',
  'cancelled',
  'disputed',
]);

const VALID_PAYMENT_METHODS = new Set(['wallet', 'mobile_money', 'card']);

interface AdminOrderRow {
  id: string;
  buyer_id: string;
  buyer_name: string;
  buyer_phone: string | null;
  buyer_email: string | null;
  seller_id: string;
  seller_name: string;
  seller_phone: string | null;
  document_id: string;
  document_title: string;
  document_category: string;
  quantity: number;
  unit_price: number;
  subtotal_amount: number;
  delivery_fee: number;
  commission_amount: number;
  payment_fee_amount: number;
  total_amount: number;
  currency: string;
  payment_method: string;
  delivery_address: string;
  delivery_city: string | null;
  delivery_landmark: string | null;
  delivery_instructions: string | null;
  delivery_lat: number | null;
  delivery_lng: number | null;
  recipient_name: string | null;
  recipient_phone: string | null;
  distance_km: number | null;
  pricing_mode: string | null;
  status: OrderStatus;
  paid_at: string | null;
  created_at: string;
  updated_at: string;
  delivery_id: string | null;
  delivery_status: string | null;
  courier_id: string | null;
  courier_name: string | null;
  courier_phone: string | null;
  courier_payout: number | null;
  delivery_incident_type: string | null;
  open_disputes_count: number;
}

const ADMIN_ORDER_SELECT_SQL = `
  SELECT
    o.id,
    o.buyer_id,
    bu.full_name AS buyer_name,
    bu.phone AS buyer_phone,
    bu.email AS buyer_email,
    o.seller_id,
    su.full_name AS seller_name,
    su.phone AS seller_phone,
    o.document_id,
    d.title AS document_title,
    d.category AS document_category,
    o.quantity,
    o.unit_price,
    o.subtotal_amount,
    o.delivery_fee,
    o.commission_amount,
    o.payment_fee_amount,
    o.total_amount,
    o.currency,
    o.payment_method,
    o.delivery_address,
    o.delivery_city,
    o.delivery_landmark,
    o.delivery_instructions,
    o.delivery_lat,
    o.delivery_lng,
    o.recipient_name,
    o.recipient_phone,
    o.distance_km,
    o.pricing_mode,
    o.status,
    o.paid_at,
    o.created_at,
    o.updated_at,
    del.id AS delivery_id,
    del.status AS delivery_status,
    del.courier_id,
    cu.full_name AS courier_name,
    cu.phone AS courier_phone,
    del.courier_payout,
    del.incident_type AS delivery_incident_type,
    COALESCE((
      SELECT COUNT(*)
      FROM disputes disp
      WHERE disp.order_id = o.id AND disp.status IN ('open', 'in_review')
    ), 0) AS open_disputes_count
  FROM orders o
  INNER JOIN users bu ON bu.id = o.buyer_id
  INNER JOIN users su ON su.id = o.seller_id
  INNER JOIN documents d ON d.id = o.document_id
  LEFT JOIN deliveries del ON del.order_id = o.id
  LEFT JOIN users cu ON cu.id = del.courier_id
`;

function escapeSqlLike(input: string): string {
  return input.replace(/[\\%_]/g, (ch) => `\\${ch}`);
}

function formatAdminOrder(row: AdminOrderRow) {
  const subtotalAmount = row.subtotal_amount || row.unit_price * row.quantity;
  return {
    id: row.id,
    status: row.status,
    document: {
      id: row.document_id,
      title: row.document_title,
      category: row.document_category,
    },
    buyer: {
      id: row.buyer_id,
      fullName: row.buyer_name,
      phone: row.buyer_phone,
      email: row.buyer_email,
    },
    seller: {
      id: row.seller_id,
      fullName: row.seller_name,
      phone: row.seller_phone,
    },
    quantity: row.quantity,
    unitPrice: row.unit_price,
    subtotalAmount,
    deliveryFee: row.delivery_fee,
    commissionAmount: row.commission_amount,
    paymentFeeAmount: row.payment_fee_amount,
    totalAmount: row.total_amount,
    currency: row.currency,
    paymentMethod: row.payment_method,
    deliveryAddress: {
      address: row.delivery_address,
      city: row.delivery_city,
      landmark: row.delivery_landmark,
      instructions: row.delivery_instructions,
      recipientName: row.recipient_name,
      recipientPhone: row.recipient_phone,
      latitude: row.delivery_lat,
      longitude: row.delivery_lng,
      distanceKm: row.distance_km,
      pricingMode: row.pricing_mode,
    },
    delivery: row.delivery_id
      ? {
          id: row.delivery_id,
          status: row.delivery_status!,
          courierId: row.courier_id,
          courierName: row.courier_name,
          courierPhone: row.courier_phone,
          courierPayout: row.courier_payout ?? 0,
          incidentType: row.delivery_incident_type,
        }
      : null,
    openDisputesCount: row.open_disputes_count ?? 0,
    canCancel: row.status !== 'cancelled',
    paidAt: row.paid_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function createAdminOrdersRoutes(options: AdminOrdersRoutesOptions = {}) {
  const routes = new Hono<AppContext>();

  routes.use('*', requireAdminAuth);

  routes.get('/', requireAdminPermission('orders:view'), async (c) => {
    const rawStatus = c.req.query('status')?.trim().toLowerCase() || '';
    if (rawStatus && !VALID_ORDER_STATUSES.has(rawStatus as OrderStatus)) {
      throw new AppError(400, 'VALIDATION_ERROR', 'Statut de commande invalide.');
    }

    const rawPaymentMethod = c.req.query('paymentMethod')?.trim().toLowerCase() || '';
    if (rawPaymentMethod && !VALID_PAYMENT_METHODS.has(rawPaymentMethod)) {
      throw new AppError(
        400,
        'VALIDATION_ERROR',
        'Moyen de paiement invalide (wallet, mobile_money ou card).',
      );
    }

    const rawQ = c.req.query('q')?.trim() || '';
    if (rawQ.length > 100) {
      throw new AppError(400, 'VALIDATION_ERROR', 'La recherche ne doit pas dépasser 100 caractères.');
    }

    const limit = parseBoundedInt(c.req.query('limit'), 30, 1, 100);
    const offset = parseBoundedInt(c.req.query('offset'), 0, 0, 10_000);

    const conditions: string[] = [];
    const bindings: unknown[] = [];

    if (rawStatus) {
      conditions.push('o.status = ?');
      bindings.push(rawStatus);
    }
    if (rawPaymentMethod) {
      conditions.push('o.payment_method = ?');
      bindings.push(rawPaymentMethod);
    }
    if (rawQ) {
      const pattern = `%${escapeSqlLike(rawQ)}%`;
      conditions.push(
        "(LOWER(o.id) LIKE LOWER(?) ESCAPE '\\' OR LOWER(d.title) LIKE LOWER(?) ESCAPE '\\' OR LOWER(bu.full_name) LIKE LOWER(?) ESCAPE '\\' OR LOWER(COALESCE(bu.phone, '')) LIKE LOWER(?) ESCAPE '\\' OR LOWER(su.full_name) LIKE LOWER(?) ESCAPE '\\')",
      );
      bindings.push(pattern, pattern, pattern, pattern, pattern);
    }

    const whereSql = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';

    const [countRow, rowsRes, countsRes] = await Promise.all([
      c.env.DB.prepare(
        `SELECT COUNT(*) AS total
         FROM orders o
         INNER JOIN users bu ON bu.id = o.buyer_id
         INNER JOIN users su ON su.id = o.seller_id
         INNER JOIN documents d ON d.id = o.document_id
         ${whereSql}`,
      )
        .bind(...bindings)
        .first<{ total: number }>(),
      c.env.DB.prepare(
        `${ADMIN_ORDER_SELECT_SQL}
         ${whereSql}
         ORDER BY
           CASE o.status
             WHEN 'disputed' THEN 0
             WHEN 'awaiting_courier' THEN 1
             WHEN 'courier_assigned' THEN 2
             WHEN 'picked_up' THEN 3
             WHEN 'in_transit' THEN 4
             WHEN 'paid' THEN 5
             ELSE 6
           END ASC,
           o.created_at DESC
         LIMIT ? OFFSET ?`,
      )
        .bind(...bindings, limit, offset)
        .all<AdminOrderRow>(),
      c.env.DB.prepare('SELECT status, COUNT(*) AS cnt FROM orders GROUP BY status').all<{
        status: string;
        cnt: number;
      }>(),
    ]);

    const countsByStatus: Record<OrderStatus, number> = {
      pending_payment: 0,
      paid: 0,
      awaiting_courier: 0,
      courier_assigned: 0,
      picked_up: 0,
      in_transit: 0,
      delivered: 0,
      cancelled: 0,
      disputed: 0,
    };
    for (const row of countsRes.results) {
      if (row.status in countsByStatus) {
        countsByStatus[row.status as OrderStatus] = row.cnt;
      }
    }

    return c.json({
      orders: rowsRes.results.map(formatAdminOrder),
      total: countRow?.total ?? 0,
      limit,
      offset,
      countsByStatus,
    });
  });

  routes.get('/:id', requireAdminPermission('orders:view'), async (c) => {
    const orderId = c.req.param('id').trim();
    const row = await c.env.DB.prepare(`${ADMIN_ORDER_SELECT_SQL} WHERE o.id = ? LIMIT 1`)
      .bind(orderId)
      .first<AdminOrderRow>();

    if (!row) {
      throw new AppError(404, 'ORDER_NOT_FOUND', 'Commande introuvable.');
    }

    const [eventsRes, disputesRes] = await Promise.all([
      c.env.DB.prepare(
        `SELECT id, order_id, from_status, to_status, actor_id, actor_role, note, created_at
         FROM order_status_events
         WHERE order_id = ?
         ORDER BY created_at ASC`,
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
        }>(),
      c.env.DB.prepare(
        `SELECT id, category, reason, status, resolution_note, reporter_role, created_at, updated_at
         FROM disputes
         WHERE order_id = ?
         ORDER BY created_at DESC`,
      )
        .bind(orderId)
        .all<{
          id: string;
          category: string | null;
          reason: string;
          status: string;
          resolution_note: string | null;
          reporter_role: string | null;
          created_at: string;
          updated_at: string;
        }>(),
    ]);

    const timeline: OrderStatusEventDto[] = eventsRes.results.map((e) => ({
      id: e.id,
      orderId: e.order_id,
      fromStatus: e.from_status,
      toStatus: e.to_status,
      actorId: e.actor_id,
      actorRole: e.actor_role,
      note: e.note,
      createdAt: e.created_at,
    }));

    const steps = buildClientTrackingSteps(row.status, timeline);

    return c.json({
      order: formatAdminOrder(row),
      steps,
      timeline,
      disputes: disputesRes.results.map((d) => ({
        id: d.id,
        category: d.category ?? 'other',
        reason: d.reason,
        status: d.status,
        resolutionNote: d.resolution_note,
        reporterRole: d.reporter_role,
        createdAt: d.created_at,
        updatedAt: d.updated_at,
      })),
    });
  });

  routes.post(
    '/:id/cancel',
    requireAdminPermission('orders:manage'),
    requireRecentAdminReauth(),
    async (c) => {
      const adminUser = c.get('adminUser')!;
      const orderId = c.req.param('id').trim();

      let raw: unknown;
      try {
        raw = await c.req.json();
      } catch {
        throw new AppError(400, 'INVALID_JSON', 'Corps JSON invalide.');
      }
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
        throw new AppError(400, 'VALIDATION_ERROR', 'Corps de requête invalide.');
      }

      const reason = (raw as Record<string, unknown>).reason;
      if (typeof reason !== 'string' || reason.trim().length < 5 || reason.trim().length > 240) {
        throw new AppError(
          400,
          'VALIDATION_ERROR',
          'Veuillez indiquer un motif d’annulation (5 à 240 caractères).',
        );
      }

      const ipAddress = c.req.header('cf-connecting-ip') || c.req.header('x-forwarded-for') || null;
      const result = await cancelOrderWithRules(c.env, {
        orderId,
        actorId: adminUser.id,
        actorRole: 'admin',
        reason: reason.trim(),
        ipAddress,
        deviceInfo: c.req.header('user-agent') || null,
        smsProvider: options.smsProvider,
      });

      return c.json({ cancellation: result });
    },
  );

  return routes;
}
