import type { EnvBindings } from '../types/env';
import { closeDeliveryTracker } from './delivery-tracking';
import { AppError } from './errors';
import { dispatchUserNotification } from './notifications';
import {
  advanceOrderStatusWithNotification,
  canTransitionOrderStatus,
} from './order-lifecycle';
import type { OrderStatus } from './orders';
import { recordSecurityEvent } from './security-alerts';
import { getSetting } from './settings';
import type { SmsProvider } from './sms';

export type DisputeCategory =
  | 'client_absent'
  | 'damaged_document'
  | 'wrong_document'
  | 'never_received'
  | 'courier_issue'
  | 'other';

const VALID_DISPUTE_CATEGORIES = new Set<DisputeCategory>([
  'client_absent',
  'damaged_document',
  'wrong_document',
  'never_received',
  'courier_issue',
  'other',
]);

export interface DeliveryDisputeDto {
  id: string;
  orderId: string;
  deliveryId: string | null;
  documentId: string | null;
  reporterId: string;
  reporterName: string | null;
  reporterRole: string | null;
  category: DisputeCategory;
  reason: string;
  status: 'open' | 'in_review' | 'resolved' | 'dismissed';
  resolutionNote: string | null;
  createdAt: string;
  updatedAt: string;
}

interface DeliveryIncidentRow {
  delivery_id: string;
  order_id: string;
  document_id: string;
  courier_id: string | null;
  delivery_status: string;
  order_status: OrderStatus;
  buyer_id: string;
  seller_id: string;
  buyer_phone: string | null;
  document_title: string | null;
}

function toSqliteUtc(ms: number): string {
  return new Date(ms).toISOString().replace('T', ' ').slice(0, 19);
}

function validateReason(raw: unknown, label: string, min = 3, max = 400): string {
  if (typeof raw !== 'string') {
    throw new AppError(400, 'VALIDATION_ERROR', `${label} est obligatoire.`);
  }
  const clean = raw.trim().replace(/\s+/g, ' ');
  if (clean.length < min || clean.length > max) {
    throw new AppError(
      400,
      'VALIDATION_ERROR',
      `${label} doit contenir entre ${min} et ${max} caractères.`,
    );
  }
  return clean;
}

async function loadDeliveryIncidentRow(
  env: EnvBindings,
  deliveryId: string,
): Promise<DeliveryIncidentRow> {
  const row = await env.DB.prepare(
    `SELECT
       del.id AS delivery_id,
       del.order_id,
       o.document_id,
       del.courier_id,
       del.status AS delivery_status,
       o.status AS order_status,
       o.buyer_id,
       o.seller_id,
       bu.phone AS buyer_phone,
       d.title AS document_title
     FROM deliveries del
     INNER JOIN orders o ON o.id = del.order_id
     LEFT JOIN documents d ON d.id = o.document_id
     LEFT JOIN users bu ON bu.id = o.buyer_id
     WHERE del.id = ?
     LIMIT 1`,
  )
    .bind(deliveryId.trim())
    .first<DeliveryIncidentRow>();

  if (!row) {
    throw new AppError(404, 'DELIVERY_NOT_FOUND', 'Course introuvable.');
  }
  return row;
}

async function postSystemDeliveryMessage(
  env: EnvBindings,
  params: {
    deliveryId: string;
    orderId: string;
    actorId: string;
    actorRole: 'buyer' | 'seller' | 'courier' | 'admin';
    body: string;
  },
): Promise<void> {
  await env.DB.prepare(
    `INSERT INTO delivery_messages (
       id, delivery_id, order_id, sender_id, sender_role, recipient_role, message_type, body
     )
     VALUES (?, ?, ?, ?, ?, 'all', 'system', ?)`,
  )
    .bind(
      `dmsg_${crypto.randomUUID().replace(/-/g, '').slice(0, 18)}`,
      params.deliveryId,
      params.orderId,
      params.actorId,
      params.actorRole,
      params.body,
    )
    .run();
}

/**
 * Cas 1 : Aucun livreur trouvé (`no_courier`) -> Relancer la recherche de livreur.
 */
export async function retryNoCourierDeliverySearch(
  env: EnvBindings,
  params: {
    deliveryId: string;
    actorId: string;
    actorRoles: readonly string[];
    ipAddress: string | null;
    deviceInfo: string | null;
  },
): Promise<{
  deliveryId: string;
  orderId: string;
  status: 'searching';
  searchRadiusKm: number;
  acceptDeadlineAt: string;
}> {
  const row = await loadDeliveryIncidentRow(env, params.deliveryId);
  const isAllowed =
    row.buyer_id === params.actorId ||
    row.seller_id === params.actorId ||
    params.actorRoles.includes('admin');
  if (!isAllowed) {
    throw new AppError(
      403,
      'FORBIDDEN',
      'Seul le client, le vendeur ou un administrateur peut relancer la recherche de livreur.',
    );
  }

  if (row.delivery_status !== 'no_courier' || row.order_status !== 'awaiting_courier') {
    throw new AppError(
      409,
      'RETRY_NOT_ALLOWED',
      'La recherche ne peut être relancée que lorsqu’aucun livreur n’a été trouvé.',
    );
  }

  const deliveryRules = await getSetting(env, 'delivery.rules');
  const acceptDeadlineAt = toSqliteUtc(Date.now() + deliveryRules.acceptTimeoutSec * 1000);

  const upd = await env.DB.prepare(
    `UPDATE deliveries
     SET status = 'searching',
         courier_id = NULL,
         dispatch_attempt = 1,
         search_radius_km = ?,
         accept_deadline_at = ?,
         incident_type = NULL,
         incident_note = NULL,
         updated_at = datetime('now')
     WHERE id = ? AND status = 'no_courier'`,
  )
    .bind(deliveryRules.searchRadiusKm, acceptDeadlineAt, row.delivery_id)
    .run();

  if ((upd.meta?.changes ?? 0) === 0) {
    throw new AppError(409, 'RETRY_NOT_ALLOWED', 'Le statut de cette course vient de changer.');
  }

  // Nettoyer les anciens refus pour permettre aux livreurs disponibles de voir l'offre
  await env.DB.prepare('DELETE FROM delivery_declines WHERE delivery_id = ?')
    .bind(row.delivery_id)
    .run();

  const docTitle = row.document_title ?? 'votre document';
  await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO notifications (id, user_id, channel, title, body)
       VALUES (?, ?, 'in_app', ?, ?)`,
    ).bind(
      `ntf_${crypto.randomUUID().replace(/-/g, '').slice(0, 18)}`,
      row.buyer_id,
      'Recherche de livreur relancée',
      `Une nouvelle recherche de livreur est lancée pour « ${docTitle} ».`,
    ),
    env.DB.prepare(
      `INSERT INTO notifications (id, user_id, channel, title, body)
       VALUES (?, ?, 'in_app', ?, ?)`,
    ).bind(
      `ntf_${crypto.randomUUID().replace(/-/g, '').slice(0, 18)}`,
      row.seller_id,
      'Recherche de livreur relancée',
      `La recherche de livreur pour « ${docTitle} » a été relancée.`,
    ),
  ]);

  await recordSecurityEvent(env.DB, {
    userId: params.actorId,
    eventType: 'delivery_search_retried',
    ipAddress: params.ipAddress,
    deviceInfo: params.deviceInfo,
    details: { deliveryId: row.delivery_id, orderId: row.order_id },
  });

  return {
    deliveryId: row.delivery_id,
    orderId: row.order_id,
    status: 'searching',
    searchRadiusKm: deliveryRules.searchRadiusKm,
    acceptDeadlineAt,
  };
}

/**
 * Cas 2 : Client absent à l'arrivée du livreur -> incident + ouverture automatique de litige.
 */
export async function reportClientAbsent(
  env: EnvBindings,
  params: {
    courierId: string;
    deliveryId: string;
    note: unknown;
    ipAddress: string | null;
    deviceInfo: string | null;
    smsProvider?: SmsProvider;
  },
): Promise<{
  deliveryId: string;
  orderId: string;
  orderStatus: 'disputed';
  dispute: DeliveryDisputeDto;
}> {
  const row = await loadDeliveryIncidentRow(env, params.deliveryId);
  if (row.courier_id !== params.courierId) {
    throw new AppError(403, 'FORBIDDEN', 'Seul le livreur attribué peut signaler un client absent.');
  }
  if (row.delivery_status !== 'arrived') {
    throw new AppError(
      409,
      'INVALID_DELIVERY_TRANSITION',
      'Signalez d’abord votre arrivée sur place avant de déclarer le client absent.',
    );
  }

  const cleanNote = validateReason(params.note, 'Le commentaire', 3, 240);
  const reportedAt = toSqliteUtc(Date.now());

  await env.DB.prepare(
    `UPDATE deliveries
     SET incident_type = 'client_absent',
         incident_note = ?,
         client_absent_reported_at = ?,
         updated_at = datetime('now')
     WHERE id = ? AND courier_id = ?`,
  )
    .bind(cleanNote, reportedAt, row.delivery_id, params.courierId)
    .run();

  const dispute = await createDisputeAndMarkOrderDisputed(env, {
    row,
    reporterId: params.courierId,
    reporterRole: 'courier',
    category: 'client_absent',
    reason: `Client absent à l’adresse de livraison : ${cleanNote}`,
    ipAddress: params.ipAddress,
    deviceInfo: params.deviceInfo,
    smsProvider: params.smsProvider,
    trackerCloseReason: 'client_absent',
  });

  await dispatchUserNotification(env, {
    userId: row.buyer_id,
    title: 'Livreur sur place — client absent',
    body: `Le livreur a signalé votre absence pour « ${row.document_title ?? 'votre document'} » (${cleanNote}). Un dossier support a été ouvert.`,
    channel: 'push',
    phone: row.buyer_phone,
    sendSms: true,
    smsProvider: params.smsProvider,
  });

  await recordSecurityEvent(env.DB, {
    userId: params.courierId,
    eventType: 'courier_reported_client_absent',
    ipAddress: params.ipAddress,
    deviceInfo: params.deviceInfo,
    details: { deliveryId: row.delivery_id, orderId: row.order_id, disputeId: dispute.id },
  });

  return {
    deliveryId: row.delivery_id,
    orderId: row.order_id,
    orderStatus: 'disputed',
    dispute,
  };
}

/**
 * Cas 3 : Annulation en cours de course par le livreur.
 * - Avant récupération (`accepted`) : libère immédiatement la course pour un autre livreur.
 * - Après récupération (`picked_up`, `en_route`, `arrived`) : colis déjà en main -> ouvre un litige prioritaire.
 */
export async function courierCancelActiveDelivery(
  env: EnvBindings,
  params: {
    courierId: string;
    deliveryId: string;
    reason: unknown;
    ipAddress: string | null;
    deviceInfo: string | null;
    smsProvider?: SmsProvider;
  },
): Promise<{
  deliveryId: string;
  orderId: string;
  outcome: 'reassigned_to_search' | 'dispute_opened';
  deliveryStatus: string;
  orderStatus: OrderStatus;
  dispute: DeliveryDisputeDto | null;
}> {
  const row = await loadDeliveryIncidentRow(env, params.deliveryId);
  if (row.courier_id !== params.courierId) {
    throw new AppError(403, 'FORBIDDEN', 'Seul le livreur attribué peut annuler cette course.');
  }

  const cleanReason = validateReason(params.reason, 'Le motif', 3, 240);
  const docTitle = row.document_title ?? 'votre document';

  // Sous-cas A : Avant récupération chez le vendeur -> remise en recherche immédiate
  if (row.delivery_status === 'accepted') {
    const deliveryRules = await getSetting(env, 'delivery.rules');
    const acceptDeadlineAt = toSqliteUtc(Date.now() + deliveryRules.acceptTimeoutSec * 1000);

    const upd = await env.DB.prepare(
      `UPDATE deliveries
       SET courier_id = NULL,
           status = 'searching',
           accepted_at = NULL,
           dispatch_attempt = 1,
           search_radius_km = ?,
           accept_deadline_at = ?,
           incident_type = 'courier_cancelled',
           incident_note = ?,
           updated_at = datetime('now')
       WHERE id = ? AND courier_id = ? AND status = 'accepted'`,
    )
      .bind(
        deliveryRules.searchRadiusKm,
        acceptDeadlineAt,
        cleanReason,
        row.delivery_id,
        params.courierId,
      )
      .run();

    if ((upd.meta?.changes ?? 0) === 0) {
      throw new AppError(409, 'INVALID_DELIVERY_TRANSITION', 'Le statut de la course vient de changer.');
    }

    await env.DB.prepare(
      `INSERT INTO delivery_declines (delivery_id, courier_id, reason)
       VALUES (?, ?, ?)
       ON CONFLICT(delivery_id, courier_id) DO UPDATE SET reason = excluded.reason`,
    )
      .bind(row.delivery_id, params.courierId, cleanReason)
      .run();

    await advanceOrderStatusWithNotification(env, {
      orderId: row.order_id,
      toStatus: 'awaiting_courier',
      actorId: params.courierId,
      actorRole: 'courier',
      note: `Désistement livreur avant récupération (${cleanReason}). Recherche d’un nouveau livreur relancée.`,
      smsProvider: params.smsProvider,
    });

    await env.DB.prepare(
      `INSERT INTO notifications (id, user_id, channel, title, body)
       VALUES (?, ?, 'in_app', ?, ?)`,
    )
      .bind(
        `ntf_${crypto.randomUUID().replace(/-/g, '').slice(0, 18)}`,
        row.seller_id,
        'Nouveau livreur en cours de recherche',
        `Le livreur s’est désisté avant récupération pour « ${docTitle} ». Un autre livreur est recherché.`,
      )
      .run();

    await closeDeliveryTracker(env, row.delivery_id, 'courier_reassigned');

    await recordSecurityEvent(env.DB, {
      userId: params.courierId,
      eventType: 'courier_cancelled_before_pickup',
      ipAddress: params.ipAddress,
      deviceInfo: params.deviceInfo,
      details: { deliveryId: row.delivery_id, orderId: row.order_id, reason: cleanReason },
    });

    return {
      deliveryId: row.delivery_id,
      orderId: row.order_id,
      outcome: 'reassigned_to_search',
      deliveryStatus: 'searching',
      orderStatus: 'awaiting_courier',
      dispute: null,
    };
  }

  // Sous-cas B : Après récupération du colis -> litige prioritaire obligatoire
  if (
    row.delivery_status === 'picked_up' ||
    row.delivery_status === 'en_route' ||
    row.delivery_status === 'arrived'
  ) {
    await env.DB.prepare(
      `UPDATE deliveries
       SET incident_type = 'courier_cancelled',
           incident_note = ?,
           updated_at = datetime('now')
       WHERE id = ? AND courier_id = ?`,
    )
      .bind(cleanReason, row.delivery_id, params.courierId)
      .run();

    const dispute = await createDisputeAndMarkOrderDisputed(env, {
      row,
      reporterId: params.courierId,
      reporterRole: 'courier',
      category: 'courier_issue',
      reason: `Incident livreur après récupération du colis : ${cleanReason}`,
      ipAddress: params.ipAddress,
      deviceInfo: params.deviceInfo,
      smsProvider: params.smsProvider,
      trackerCloseReason: 'courier_incident',
    });

    await recordSecurityEvent(env.DB, {
      userId: params.courierId,
      eventType: 'courier_mid_delivery_incident',
      ipAddress: params.ipAddress,
      deviceInfo: params.deviceInfo,
      details: {
        deliveryId: row.delivery_id,
        orderId: row.order_id,
        disputeId: dispute.id,
        reason: cleanReason,
      },
    });

    return {
      deliveryId: row.delivery_id,
      orderId: row.order_id,
      outcome: 'dispute_opened',
      deliveryStatus: row.delivery_status,
      orderStatus: 'disputed',
      dispute,
    };
  }

  throw new AppError(
    409,
    'INVALID_DELIVERY_TRANSITION',
    `Impossible d’annuler cette course depuis le statut « ${row.delivery_status} ».`,
  );
}

async function createDisputeAndMarkOrderDisputed(
  env: EnvBindings,
  params: {
    row: DeliveryIncidentRow;
    reporterId: string;
    reporterRole: 'buyer' | 'seller' | 'courier' | 'admin';
    category: DisputeCategory;
    reason: string;
    ipAddress: string | null;
    deviceInfo: string | null;
    smsProvider?: SmsProvider;
    trackerCloseReason: string;
  },
): Promise<DeliveryDisputeDto> {
  const existingOpen = await env.DB.prepare(
    `SELECT id FROM disputes
     WHERE order_id = ? AND status IN ('open', 'in_review')
     LIMIT 1`,
  )
    .bind(params.row.order_id)
    .first<{ id: string }>();

  if (existingOpen) {
    throw new AppError(
      409,
      'DISPUTE_ALREADY_OPEN',
      'Un litige est déjà ouvert et en cours de traitement pour cette commande.',
    );
  }

  const disputeId = `dsp_${crypto.randomUUID().replace(/-/g, '').slice(0, 18)}`;
  const nowSql = toSqliteUtc(Date.now());

  await env.DB.prepare(
    `INSERT INTO disputes (
       id, order_id, delivery_id, document_id, reporter_id, reporter_role, category, reason, status, created_at, updated_at
     )
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'open', ?, ?)`,
  )
    .bind(
      disputeId,
      params.row.order_id,
      params.row.delivery_id,
      params.row.document_id,
      params.reporterId,
      params.reporterRole,
      params.category,
      params.reason,
      nowSql,
      nowSql,
    )
    .run();

  if (
    params.row.order_status !== 'disputed' &&
    canTransitionOrderStatus(params.row.order_status, 'disputed')
  ) {
    await advanceOrderStatusWithNotification(env, {
      orderId: params.row.order_id,
      toStatus: 'disputed',
      actorId: params.reporterId,
      actorRole: params.reporterRole,
      note: params.reason,
      smsProvider: params.smsProvider,
    });
  }

  await closeDeliveryTracker(env, params.row.delivery_id, params.trackerCloseReason);

  await postSystemDeliveryMessage(env, {
    deliveryId: params.row.delivery_id,
    orderId: params.row.order_id,
    actorId: params.reporterId,
    actorRole: params.reporterRole,
    body: `Litige ouvert (${params.category}) : ${params.reason}`,
  });

  // Notifier les autres participants
  const notifyIds = new Set<string>([params.row.buyer_id, params.row.seller_id]);
  if (params.row.courier_id) notifyIds.add(params.row.courier_id);
  notifyIds.delete(params.reporterId);

  if (notifyIds.size > 0) {
    const docTitle = params.row.document_title ?? 'document';
    await env.DB.batch(
      Array.from(notifyIds).map((uid) =>
        env.DB.prepare(
          `INSERT INTO notifications (id, user_id, channel, title, body)
           VALUES (?, ?, 'in_app', ?, ?)`,
        ).bind(
          `ntf_${crypto.randomUUID().replace(/-/g, '').slice(0, 18)}`,
          uid,
          'Litige ouvert sur la livraison',
          `Un litige a été ouvert pour « ${docTitle} » : ${params.reason.slice(0, 140)}`,
        ),
      ),
    );
  }

  const reporter = await env.DB.prepare('SELECT full_name FROM users WHERE id = ? LIMIT 1')
    .bind(params.reporterId)
    .first<{ full_name: string }>();

  return {
    id: disputeId,
    orderId: params.row.order_id,
    deliveryId: params.row.delivery_id,
    documentId: params.row.document_id,
    reporterId: params.reporterId,
    reporterName: reporter?.full_name ?? null,
    reporterRole: params.reporterRole,
    category: params.category,
    reason: params.reason,
    status: 'open',
    resolutionNote: null,
    createdAt: nowSql,
    updatedAt: nowSql,
  };
}

/**
 * Cas 4 : Ouverture explicite d'un litige par client, vendeur ou livreur attribué.
 */
export async function openDeliveryDispute(
  env: EnvBindings,
  params: {
    deliveryId: string;
    reporterId: string;
    reporterRoles: readonly string[];
    category: unknown;
    reason: unknown;
    ipAddress: string | null;
    deviceInfo: string | null;
    smsProvider?: SmsProvider;
  },
): Promise<DeliveryDisputeDto> {
  const row = await loadDeliveryIncidentRow(env, params.deliveryId);

  let reporterRole: 'buyer' | 'seller' | 'courier' | 'admin';
  if (row.buyer_id === params.reporterId) {
    reporterRole = 'buyer';
  } else if (row.seller_id === params.reporterId) {
    reporterRole = 'seller';
  } else if (row.courier_id && row.courier_id === params.reporterId) {
    reporterRole = 'courier';
  } else if (params.reporterRoles.includes('admin')) {
    reporterRole = 'admin';
  } else {
    throw new AppError(403, 'FORBIDDEN', 'Vous n’êtes pas participant à cette commande.');
  }

  if (row.order_status === 'cancelled' || row.order_status === 'pending_payment') {
    throw new AppError(
      409,
      'DISPUTE_NOT_ALLOWED',
      'Impossible d’ouvrir un litige sur une commande annulée ou impayée.',
    );
  }

  const categoryRaw = typeof params.category === 'string' ? params.category.trim() : 'other';
  if (!VALID_DISPUTE_CATEGORIES.has(categoryRaw as DisputeCategory)) {
    throw new AppError(
      400,
      'VALIDATION_ERROR',
      'Catégorie de litige invalide (client_absent, damaged_document, wrong_document, never_received, courier_issue, other).',
    );
  }
  const cleanReason = validateReason(params.reason, 'Le motif du litige', 5, 500);

  await env.DB.prepare(
    `UPDATE deliveries
     SET incident_type = COALESCE(incident_type, 'dispute'),
         incident_note = COALESCE(incident_note, ?),
         updated_at = datetime('now')
     WHERE id = ?`,
  )
    .bind(cleanReason.slice(0, 240), row.delivery_id)
    .run();

  const dispute = await createDisputeAndMarkOrderDisputed(env, {
    row,
    reporterId: params.reporterId,
    reporterRole,
    category: categoryRaw as DisputeCategory,
    reason: cleanReason,
    ipAddress: params.ipAddress,
    deviceInfo: params.deviceInfo,
    smsProvider: params.smsProvider,
    trackerCloseReason: 'dispute_opened',
  });

  await recordSecurityEvent(env.DB, {
    userId: params.reporterId,
    eventType: 'delivery_dispute_opened',
    ipAddress: params.ipAddress,
    deviceInfo: params.deviceInfo,
    details: {
      deliveryId: row.delivery_id,
      orderId: row.order_id,
      disputeId: dispute.id,
      category: dispute.category,
      reporterRole,
    },
  });

  return dispute;
}

export async function listDeliveryDisputes(
  env: EnvBindings,
  params: {
    deliveryId: string;
    viewerId: string;
    viewerRoles: readonly string[];
  },
): Promise<DeliveryDisputeDto[]> {
  const row = await loadDeliveryIncidentRow(env, params.deliveryId);
  const allowed =
    row.buyer_id === params.viewerId ||
    row.seller_id === params.viewerId ||
    row.courier_id === params.viewerId ||
    params.viewerRoles.includes('admin');

  if (!allowed) {
    throw new AppError(403, 'FORBIDDEN', 'Accès refusé aux litiges de cette course.');
  }

  const res = await env.DB.prepare(
    `SELECT
       d.id,
       d.order_id,
       d.delivery_id,
       d.document_id,
       d.reporter_id,
       u.full_name AS reporter_name,
       d.reporter_role,
       d.category,
       d.reason,
       d.status,
       d.resolution_note,
       d.created_at,
       d.updated_at
     FROM disputes d
     LEFT JOIN users u ON u.id = d.reporter_id
     WHERE d.order_id = ? OR d.delivery_id = ?
     ORDER BY d.created_at DESC`,
  )
    .bind(row.order_id, row.delivery_id)
    .all<{
      id: string;
      order_id: string;
      delivery_id: string | null;
      document_id: string | null;
      reporter_id: string;
      reporter_name: string | null;
      reporter_role: string | null;
      category: string | null;
      reason: string;
      status: 'open' | 'in_review' | 'resolved' | 'dismissed';
      resolution_note: string | null;
      created_at: string;
      updated_at: string;
    }>();

  return res.results.map((r) => ({
    id: r.id,
    orderId: r.order_id,
    deliveryId: r.delivery_id,
    documentId: r.document_id,
    reporterId: r.reporter_id,
    reporterName: r.reporter_name,
    reporterRole: r.reporter_role,
    category: (r.category as DisputeCategory) ?? 'other',
    reason: r.reason,
    status: r.status,
    resolutionNote: r.resolution_note,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  }));
}
