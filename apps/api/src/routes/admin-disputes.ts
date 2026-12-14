import { Hono } from 'hono';
import type { AppContext } from '../types/env';
import { parseBoundedInt, recordAdminAuditLog } from '../lib/admin-audit';
import { AppError } from '../lib/errors';
import { dispatchUserNotification } from '../lib/notifications';
import { cancelOrderWithRules } from '../lib/order-cancellation';
import { recordOrderStatusEvent } from '../lib/order-lifecycle';
import { recordSecurityEvent } from '../lib/security-alerts';
import type { SmsProvider } from '../lib/sms';
import { issueWalletRefund } from '../lib/wallet-refunds';
import {
  requireAdminAuth,
  requireAdminPermission,
  requireRecentAdminReauth,
} from '../middleware/auth';

export interface AdminDisputesRoutesOptions {
  smsProvider?: SmsProvider;
}

export type AdminDisputeStatus = 'open' | 'in_review' | 'resolved' | 'dismissed';
export type DisputeDecisionOutcome =
  | 'refund_buyer_full'
  | 'refund_buyer_partial'
  | 'release_to_seller'
  | 'dismissed';

const VALID_STATUSES = new Set<AdminDisputeStatus>(['open', 'in_review', 'resolved', 'dismissed']);
const VALID_DECISION_OUTCOMES = new Set<DisputeDecisionOutcome>([
  'refund_buyer_full',
  'refund_buyer_partial',
  'release_to_seller',
  'dismissed',
]);

interface AdminDisputeDbRow {
  id: string;
  order_id: string | null;
  delivery_id: string | null;
  document_id: string | null;
  reporter_id: string;
  reporter_name: string | null;
  reporter_phone: string | null;
  reporter_role: string | null;
  category: string | null;
  reason: string;
  details: string | null;
  status: AdminDisputeStatus;
  decision_outcome: string | null;
  refund_id: string | null;
  resolution_note: string | null;
  resolved_by: string | null;
  resolver_name: string | null;
  created_at: string;
  updated_at: string;
  order_status: string | null;
  order_total_amount: number | null;
  order_currency: string | null;
  buyer_id: string | null;
  buyer_name: string | null;
  buyer_phone: string | null;
  seller_id: string | null;
  seller_name: string | null;
  seller_phone: string | null;
  document_title: string | null;
  delivery_status: string | null;
  courier_id: string | null;
  courier_name: string | null;
  delivery_incident_note: string | null;
  events_count: number;
}

const ADMIN_DISPUTE_SELECT_SQL = `
  SELECT
    disp.id,
    disp.order_id,
    disp.delivery_id,
    disp.document_id,
    disp.reporter_id,
    rep.full_name AS reporter_name,
    rep.phone AS reporter_phone,
    disp.reporter_role,
    disp.category,
    disp.reason,
    disp.details,
    disp.status,
    disp.decision_outcome,
    disp.refund_id,
    disp.resolution_note,
    disp.resolved_by,
    adm.full_name AS resolver_name,
    disp.created_at,
    disp.updated_at,
    o.status AS order_status,
    o.total_amount AS order_total_amount,
    o.currency AS order_currency,
    o.buyer_id,
    bu.full_name AS buyer_name,
    bu.phone AS buyer_phone,
    COALESCE(o.seller_id, d.seller_id) AS seller_id,
    su.full_name AS seller_name,
    su.phone AS seller_phone,
    d.title AS document_title,
    del.status AS delivery_status,
    del.courier_id,
    cu.full_name AS courier_name,
    del.incident_note AS delivery_incident_note,
    COALESCE((SELECT COUNT(*) FROM dispute_events de WHERE de.dispute_id = disp.id), 0) AS events_count
  FROM disputes disp
  LEFT JOIN users rep ON rep.id = disp.reporter_id
  LEFT JOIN users adm ON adm.id = disp.resolved_by
  LEFT JOIN orders o ON o.id = disp.order_id
  LEFT JOIN documents d ON d.id = COALESCE(disp.document_id, o.document_id)
  LEFT JOIN users bu ON bu.id = o.buyer_id
  LEFT JOIN users su ON su.id = COALESCE(o.seller_id, d.seller_id)
  LEFT JOIN deliveries del ON del.id = COALESCE(disp.delivery_id, (SELECT d2.id FROM deliveries d2 WHERE d2.order_id = disp.order_id LIMIT 1))
  LEFT JOIN users cu ON cu.id = del.courier_id
`;

function escapeSqlLike(input: string): string {
  return input.replace(/[\\%_]/g, (ch) => `\\${ch}`);
}

function formatAdminDispute(row: AdminDisputeDbRow) {
  return {
    id: row.id,
    scope: row.order_id ? ('order' as const) : ('document' as const),
    orderId: row.order_id,
    deliveryId: row.delivery_id,
    documentId: row.document_id,
    documentTitle: row.document_title ?? 'Document',
    category: row.category ?? 'other',
    reason: row.reason,
    details: row.details,
    status: row.status,
    decisionOutcome: row.decision_outcome,
    refundId: row.refund_id,
    resolutionNote: row.resolution_note,
    resolvedBy: row.resolved_by
      ? { id: row.resolved_by, fullName: row.resolver_name ?? 'Modérateur' }
      : null,
    reporter: {
      id: row.reporter_id,
      fullName: row.reporter_name ?? row.reporter_id,
      phone: row.reporter_phone,
      role: row.reporter_role,
    },
    order: row.order_id
      ? {
          id: row.order_id,
          status: row.order_status ?? 'disputed',
          totalAmount: row.order_total_amount ?? 0,
          currency: row.order_currency ?? 'XOF',
          buyer: row.buyer_id
            ? { id: row.buyer_id, fullName: row.buyer_name ?? row.buyer_id, phone: row.buyer_phone }
            : null,
          seller: row.seller_id
            ? {
                id: row.seller_id,
                fullName: row.seller_name ?? row.seller_id,
                phone: row.seller_phone,
              }
            : null,
        }
      : null,
    delivery:
      row.delivery_id || row.delivery_status
        ? {
            id: row.delivery_id,
            status: row.delivery_status,
            courierId: row.courier_id,
            courierName: row.courier_name,
            incidentNote: row.delivery_incident_note,
          }
        : null,
    eventsCount: row.events_count ?? 0,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export async function recordDisputeEvent(
  db: D1Database,
  params: {
    disputeId: string;
    eventType:
      | 'opened'
      | 'status_changed'
      | 'note_added'
      | 'resolved'
      | 'dismissed'
      | 'refund_issued'
      | 'order_cancelled'
      | 'document_withdrawn';
    fromStatus?: string | null;
    toStatus?: string | null;
    actorId?: string | null;
    actorRole: string;
    decisionOutcome?: string | null;
    refundAmount?: number | null;
    note: string;
  },
): Promise<string> {
  const id = `dev_${crypto.randomUUID().replace(/-/g, '').slice(0, 18)}`;
  await db
    .prepare(
      `INSERT INTO dispute_events (
         id, dispute_id, event_type, from_status, to_status,
         actor_id, actor_role, decision_outcome, refund_amount, note
       )
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(
      id,
      params.disputeId,
      params.eventType,
      params.fromStatus ?? null,
      params.toStatus ?? null,
      params.actorId ?? null,
      params.actorRole,
      params.decisionOutcome ?? null,
      params.refundAmount ?? null,
      params.note,
    )
    .run();
  return id;
}

export function createAdminDisputesRoutes(options: AdminDisputesRoutesOptions = {}) {
  const routes = new Hono<AppContext>();

  routes.use('*', requireAdminAuth, requireAdminPermission('disputes:resolve'));

  routes.get('/', async (c) => {
    const rawStatus = c.req.query('status')?.trim().toLowerCase() || '';
    if (rawStatus && !VALID_STATUSES.has(rawStatus as AdminDisputeStatus)) {
      throw new AppError(400, 'VALIDATION_ERROR', 'Statut de litige invalide.');
    }

    const rawScope = c.req.query('scope')?.trim().toLowerCase() || 'order';
    if (!['order', 'document', 'all'].includes(rawScope)) {
      throw new AppError(400, 'VALIDATION_ERROR', 'Filtre scope invalide (order, document ou all).');
    }

    const rawCategory = c.req.query('category')?.trim().toLowerCase() || '';
    const rawQ = c.req.query('q')?.trim() || '';
    if (rawQ.length > 100) {
      throw new AppError(400, 'VALIDATION_ERROR', 'La recherche ne doit pas dépasser 100 caractères.');
    }

    const limit = parseBoundedInt(c.req.query('limit'), 30, 1, 100);
    const offset = parseBoundedInt(c.req.query('offset'), 0, 0, 10_000);

    const conditions: string[] = [];
    const bindings: unknown[] = [];

    if (rawScope === 'order') {
      conditions.push('disp.order_id IS NOT NULL');
    } else if (rawScope === 'document') {
      conditions.push('disp.order_id IS NULL AND disp.document_id IS NOT NULL');
    }

    if (rawStatus) {
      conditions.push('disp.status = ?');
      bindings.push(rawStatus);
    }
    if (rawCategory) {
      conditions.push('disp.category = ?');
      bindings.push(rawCategory);
    }
    if (rawQ) {
      const pattern = `%${escapeSqlLike(rawQ)}%`;
      conditions.push(
        "(LOWER(disp.id) LIKE LOWER(?) ESCAPE '\\' OR LOWER(COALESCE(disp.order_id, '')) LIKE LOWER(?) ESCAPE '\\' OR LOWER(disp.reason) LIKE LOWER(?) ESCAPE '\\' OR LOWER(COALESCE(rep.full_name, '')) LIKE LOWER(?) ESCAPE '\\' OR LOWER(COALESCE(d.title, '')) LIKE LOWER(?) ESCAPE '\\')",
      );
      bindings.push(pattern, pattern, pattern, pattern, pattern);
    }

    const whereSql = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
    const scopeCountWhere =
      rawScope === 'order'
        ? 'WHERE order_id IS NOT NULL'
        : rawScope === 'document'
          ? 'WHERE order_id IS NULL AND document_id IS NOT NULL'
          : '';

    const [countRow, rowsRes, countsRes] = await Promise.all([
      c.env.DB.prepare(
        `SELECT COUNT(*) AS total
         FROM disputes disp
         LEFT JOIN users rep ON rep.id = disp.reporter_id
         LEFT JOIN orders o ON o.id = disp.order_id
         LEFT JOIN documents d ON d.id = COALESCE(disp.document_id, o.document_id)
         ${whereSql}`,
      )
        .bind(...bindings)
        .first<{ total: number }>(),
      c.env.DB.prepare(
        `${ADMIN_DISPUTE_SELECT_SQL}
         ${whereSql}
         ORDER BY CASE disp.status WHEN 'open' THEN 0 WHEN 'in_review' THEN 1 ELSE 2 END ASC, disp.created_at DESC
         LIMIT ? OFFSET ?`,
      )
        .bind(...bindings, limit, offset)
        .all<AdminDisputeDbRow>(),
      c.env.DB.prepare(
        `SELECT status, COUNT(*) AS cnt FROM disputes ${scopeCountWhere} GROUP BY status`,
      ).all<{ status: string; cnt: number }>(),
    ]);

    const countsByStatus: Record<AdminDisputeStatus, number> = {
      open: 0,
      in_review: 0,
      resolved: 0,
      dismissed: 0,
    };
    for (const row of countsRes.results) {
      if (row.status in countsByStatus) {
        countsByStatus[row.status as AdminDisputeStatus] = row.cnt;
      }
    }

    return c.json({
      disputes: rowsRes.results.map(formatAdminDispute),
      total: countRow?.total ?? 0,
      limit,
      offset,
      countsByStatus,
    });
  });

  routes.get('/:id', async (c) => {
    const disputeId = c.req.param('id').trim();
    const row = await c.env.DB.prepare(`${ADMIN_DISPUTE_SELECT_SQL} WHERE disp.id = ? LIMIT 1`)
      .bind(disputeId)
      .first<AdminDisputeDbRow>();

    if (!row) {
      throw new AppError(404, 'DISPUTE_NOT_FOUND', 'Litige introuvable.');
    }

    const [eventsRes, messagesRes] = await Promise.all([
      c.env.DB.prepare(
        `SELECT
           de.id,
           de.event_type,
           de.from_status,
           de.to_status,
           de.actor_id,
           u.full_name AS actor_name,
           de.actor_role,
           de.decision_outcome,
           de.refund_amount,
           de.note,
           de.created_at
         FROM dispute_events de
         LEFT JOIN users u ON u.id = de.actor_id
         WHERE de.dispute_id = ?
         ORDER BY de.created_at ASC, de.rowid ASC`,
      )
        .bind(disputeId)
        .all<{
          id: string;
          event_type: string;
          from_status: string | null;
          to_status: string | null;
          actor_id: string | null;
          actor_name: string | null;
          actor_role: string;
          decision_outcome: string | null;
          refund_amount: number | null;
          note: string;
          created_at: string;
        }>(),
      row.delivery_id
        ? c.env.DB.prepare(
            `SELECT dm.id, dm.sender_role, u.full_name AS sender_name, dm.message_type, dm.body, dm.created_at
             FROM delivery_messages dm
             LEFT JOIN users u ON u.id = dm.sender_id
             WHERE dm.delivery_id = ?
             ORDER BY dm.created_at ASC
             LIMIT 50`,
          )
            .bind(row.delivery_id)
            .all<{
              id: string;
              sender_role: string;
              sender_name: string | null;
              message_type: string;
              body: string;
              created_at: string;
            }>()
        : Promise.resolve({ results: [] }),
    ]);

    const history = [
      {
        id: `opened_${row.id}`,
        eventType: 'opened',
        fromStatus: null,
        toStatus: 'open',
        actorId: row.reporter_id,
        actorName: row.reporter_name ?? row.reporter_id,
        actorRole: row.reporter_role ?? 'client',
        decisionOutcome: null,
        refundAmount: null,
        note: row.reason,
        createdAt: row.created_at,
      },
      ...eventsRes.results.map((e) => ({
        id: e.id,
        eventType: e.event_type,
        fromStatus: e.from_status,
        toStatus: e.to_status,
        actorId: e.actor_id,
        actorName: e.actor_name ?? e.actor_role,
        actorRole: e.actor_role,
        decisionOutcome: e.decision_outcome,
        refundAmount: e.refund_amount,
        note: e.note,
        createdAt: e.created_at,
      })),
    ];

    return c.json({
      dispute: formatAdminDispute(row),
      history,
      deliveryMessages: messagesRes.results.map((m) => ({
        id: m.id,
        senderRole: m.sender_role,
        senderName: m.sender_name ?? m.sender_role,
        messageType: m.message_type,
        body: m.body,
        createdAt: m.created_at,
      })),
    });
  });

  routes.post('/:id/review', requireRecentAdminReauth(), async (c) => {
    const adminUser = c.get('adminUser')!;
    const disputeId = c.req.param('id').trim();

    let note = 'Pris en charge par l’équipe de modération pour analyse.';
    try {
      const text = await c.req.text();
      if (text.trim()) {
        const parsed = JSON.parse(text) as Record<string, unknown>;
        if (typeof parsed.note === 'string' && parsed.note.trim().length >= 3) {
          note = parsed.note.trim().slice(0, 500);
        }
      }
    } catch {
      throw new AppError(400, 'INVALID_JSON', 'Corps JSON invalide.');
    }

    const row = await c.env.DB.prepare(`${ADMIN_DISPUTE_SELECT_SQL} WHERE disp.id = ? LIMIT 1`)
      .bind(disputeId)
      .first<AdminDisputeDbRow>();

    if (!row) {
      throw new AppError(404, 'DISPUTE_NOT_FOUND', 'Litige introuvable.');
    }
    if (row.status !== 'open') {
      throw new AppError(
        409,
        'INVALID_STATUS_TRANSITION',
        `Seul un litige ouvert peut passer en examen (statut actuel : ${row.status}).`,
      );
    }

    await c.env.DB.prepare(
      `UPDATE disputes
       SET status = 'in_review',
           updated_at = datetime('now')
       WHERE id = ?`,
    )
      .bind(disputeId)
      .run();

    await recordDisputeEvent(c.env.DB, {
      disputeId,
      eventType: 'status_changed',
      fromStatus: 'open',
      toStatus: 'in_review',
      actorId: adminUser.id,
      actorRole: adminUser.internalRole,
      note,
    });

    await Promise.all([
      dispatchUserNotification(c.env, {
        userId: row.reporter_id,
        title: 'Votre litige est en cours d’examen',
        body: `Un modérateur NRISA a pris en charge votre dossier (${row.id}).`,
        channel: 'in_app',
      }),
      recordAdminAuditLog(c.env.DB, {
        adminId: adminUser.id,
        action: 'DISPUTE_MARKED_IN_REVIEW',
        targetType: 'dispute',
        targetId: disputeId,
        details: { note },
      }),
    ]);

    const updated = await c.env.DB.prepare(`${ADMIN_DISPUTE_SELECT_SQL} WHERE disp.id = ? LIMIT 1`)
      .bind(disputeId)
      .first<AdminDisputeDbRow>();

    return c.json({ dispute: formatAdminDispute(updated!) });
  });

  routes.post('/:id/notes', requireRecentAdminReauth(), async (c) => {
    const adminUser = c.get('adminUser')!;
    const disputeId = c.req.param('id').trim();

    let raw: unknown;
    try {
      raw = await c.req.json();
    } catch {
      throw new AppError(400, 'INVALID_JSON', 'Corps JSON invalide.');
    }
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      throw new AppError(400, 'VALIDATION_ERROR', 'Corps de requête invalide.');
    }
    const rawNote = (raw as Record<string, unknown>).note;
    if (typeof rawNote !== 'string' || rawNote.trim().length < 5 || rawNote.trim().length > 500) {
      throw new AppError(
        400,
        'VALIDATION_ERROR',
        'La note d’historique doit contenir entre 5 et 500 caractères.',
      );
    }
    const note = rawNote.trim();

    const exists = await c.env.DB.prepare('SELECT id, status FROM disputes WHERE id = ? LIMIT 1')
      .bind(disputeId)
      .first<{ id: string; status: AdminDisputeStatus }>();

    if (!exists) {
      throw new AppError(404, 'DISPUTE_NOT_FOUND', 'Litige introuvable.');
    }

    const eventId = await recordDisputeEvent(c.env.DB, {
      disputeId,
      eventType: 'note_added',
      fromStatus: exists.status,
      toStatus: exists.status,
      actorId: adminUser.id,
      actorRole: adminUser.internalRole,
      note,
    });

    await recordAdminAuditLog(c.env.DB, {
      adminId: adminUser.id,
      action: 'DISPUTE_NOTE_ADDED',
      targetType: 'dispute',
      targetId: disputeId,
      details: { eventId, note },
    });

    return c.json({ eventId, disputeId, note }, 201);
  });

  routes.post('/:id/decide', requireRecentAdminReauth(), async (c) => {
    const adminUser = c.get('adminUser')!;
    const disputeId = c.req.param('id').trim();

    let raw: unknown;
    try {
      raw = await c.req.json();
    } catch {
      throw new AppError(400, 'INVALID_JSON', 'Corps JSON invalide.');
    }
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      throw new AppError(400, 'VALIDATION_ERROR', 'Corps de requête invalide.');
    }

    const body = raw as Record<string, unknown>;
    const outcomeRaw = typeof body.outcome === 'string' ? body.outcome.trim() : '';
    if (!VALID_DECISION_OUTCOMES.has(outcomeRaw as DisputeDecisionOutcome)) {
      throw new AppError(
        400,
        'VALIDATION_ERROR',
        'Décision invalide (refund_buyer_full, refund_buyer_partial, release_to_seller ou dismissed).',
      );
    }
    const outcome = outcomeRaw as DisputeDecisionOutcome;

    const noteRaw = body.note ?? body.resolutionNote;
    if (typeof noteRaw !== 'string' || noteRaw.trim().length < 5 || noteRaw.trim().length > 500) {
      throw new AppError(
        400,
        'VALIDATION_ERROR',
        'Une note de décision motivée (5 à 500 caractères) est obligatoire.',
      );
    }
    const note = noteRaw.trim();

    const row = await c.env.DB.prepare(`${ADMIN_DISPUTE_SELECT_SQL} WHERE disp.id = ? LIMIT 1`)
      .bind(disputeId)
      .first<AdminDisputeDbRow>();

    if (!row) {
      throw new AppError(404, 'DISPUTE_NOT_FOUND', 'Litige introuvable.');
    }
    if (row.status === 'resolved' || row.status === 'dismissed') {
      throw new AppError(409, 'DISPUTE_ALREADY_CLOSED', 'Ce litige a déjà fait l’objet d’une décision finale.');
    }
    if (!row.order_id || !row.buyer_id) {
      throw new AppError(
        400,
        'ORDER_DISPUTE_REQUIRED',
        'Cette route d’arbitrage concerne les litiges de commande et de livraison.',
      );
    }

    const ipAddress = c.req.header('cf-connecting-ip') || c.req.header('x-forwarded-for') || null;
    const deviceInfo = c.req.header('user-agent') || null;

    let refundAmount = 0;
    let refundId: string | null = null;
    const finalStatus: AdminDisputeStatus = outcome === 'dismissed' ? 'dismissed' : 'resolved';

    if (outcome === 'refund_buyer_full') {
      const cancelRes = await cancelOrderWithRules(c.env, {
        orderId: row.order_id,
        actorId: adminUser.id,
        actorRole: 'admin',
        reason: `Décision litige ${disputeId} : ${note}`.slice(0, 240),
        ipAddress,
        deviceInfo,
        smsProvider: options.smsProvider,
      });
      refundAmount = cancelRes.refundAmount;
      refundId = cancelRes.refundId;
      await recordDisputeEvent(c.env.DB, {
        disputeId,
        eventType: 'refund_issued',
        fromStatus: row.status,
        toStatus: 'resolved',
        actorId: adminUser.id,
        actorRole: adminUser.internalRole,
        decisionOutcome: outcome,
        refundAmount,
        note: `Remboursement intégral portefeuille (${refundAmount} ${cancelRes.currency}) suite à annulation de commande.`,
      });
    } else if (outcome === 'refund_buyer_partial') {
      const parsedAmount = Number(body.refundAmount);
      const maxOrderAmount = row.order_total_amount ?? 0;
      if (
        !Number.isSafeInteger(parsedAmount) ||
        parsedAmount <= 0 ||
        (maxOrderAmount > 0 && parsedAmount > maxOrderAmount)
      ) {
        throw new AppError(
          400,
          'VALIDATION_ERROR',
          `Le montant du remboursement partiel doit être un entier compris entre 1 et ${maxOrderAmount}.`,
        );
      }

      const refundRes = await issueWalletRefund(c.env, {
        userId: row.buyer_id,
        amount: parsedAmount,
        sourceType: 'dispute',
        sourceId: disputeId,
        reason: `Remboursement partiel litige ${disputeId} : ${note}`.slice(0, 240),
        issuedBy: adminUser.id,
        idempotencyKey: `dispute_partial_${disputeId}`,
        ipAddress,
        deviceInfo,
        smsProvider: options.smsProvider,
      });
      refundAmount = refundRes.refund.amount;
      refundId = refundRes.refund.id;

      await recordDisputeEvent(c.env.DB, {
        disputeId,
        eventType: 'refund_issued',
        fromStatus: row.status,
        toStatus: 'resolved',
        actorId: adminUser.id,
        actorRole: adminUser.internalRole,
        decisionOutcome: outcome,
        refundAmount,
        note: `Remboursement partiel crédité au portefeuille (${refundAmount} ${refundRes.refund.currency}).`,
      });
    } else if (outcome === 'release_to_seller' && row.order_status === 'disputed') {
      await c.env.DB.prepare(
        `UPDATE orders SET status = 'delivered', updated_at = datetime('now') WHERE id = ?`,
      )
        .bind(row.order_id)
        .run();

      await recordOrderStatusEvent(c.env.DB, {
        orderId: row.order_id,
        fromStatus: 'disputed',
        toStatus: 'delivered',
        actorId: adminUser.id,
        actorRole: 'admin',
        note: `Arbitrage litige ${disputeId} en faveur du vendeur : ${note}`,
      });
    }

    await c.env.DB.prepare(
      `UPDATE disputes
       SET status = ?,
           decision_outcome = ?,
           refund_id = COALESCE(?, refund_id),
           resolution_note = ?,
           resolved_by = ?,
           updated_at = datetime('now')
       WHERE id = ?`,
    )
      .bind(finalStatus, outcome, refundId, note, adminUser.id, disputeId)
      .run();

    await recordDisputeEvent(c.env.DB, {
      disputeId,
      eventType: finalStatus === 'dismissed' ? 'dismissed' : 'resolved',
      fromStatus: row.status,
      toStatus: finalStatus,
      actorId: adminUser.id,
      actorRole: adminUser.internalRole,
      decisionOutcome: outcome,
      refundAmount: refundAmount > 0 ? refundAmount : null,
      note,
    });

    const participants = new Set<string>([row.reporter_id, row.buyer_id]);
    if (row.seller_id) participants.add(row.seller_id);
    if (row.courier_id) participants.add(row.courier_id);

    await Promise.all([
      ...Array.from(participants).map((uid) =>
        dispatchUserNotification(c.env, {
          userId: uid,
          title:
            finalStatus === 'dismissed'
              ? 'Litige classé sans suite'
              : 'Décision rendue sur votre litige',
          body: `Dossier ${disputeId} (${row.document_title ?? row.order_id}) : ${note}`,
          channel: 'push',
          phone: uid === row.buyer_id ? row.buyer_phone : uid === row.seller_id ? row.seller_phone : null,
          sendSms: uid === row.buyer_id && Boolean(row.buyer_phone),
          smsProvider: options.smsProvider,
        }),
      ),
      recordAdminAuditLog(c.env.DB, {
        adminId: adminUser.id,
        action: 'DISPUTE_DECISION_RECORDED',
        targetType: 'dispute',
        targetId: disputeId,
        details: {
          orderId: row.order_id,
          outcome,
          finalStatus,
          refundAmount,
          refundId,
          note,
          ...(ipAddress ? { ipAddress } : {}),
        },
      }),
      recordSecurityEvent(c.env.DB, {
        userId: row.buyer_id,
        eventType: 'dispute_decided_by_admin',
        ipAddress,
        deviceInfo,
        details: { disputeId, orderId: row.order_id, outcome, refundAmount, adminId: adminUser.id },
      }),
    ]);

    const updated = await c.env.DB.prepare(`${ADMIN_DISPUTE_SELECT_SQL} WHERE disp.id = ? LIMIT 1`)
      .bind(disputeId)
      .first<AdminDisputeDbRow>();

    return c.json({
      dispute: formatAdminDispute(updated!),
      decision: {
        outcome,
        finalStatus,
        refundAmount,
        refundId,
      },
    });
  });

  return routes;
}
