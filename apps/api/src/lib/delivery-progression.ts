import { timingSafeEqual } from 'node:crypto';
import type { EnvBindings } from '../types/env';
import { getCourierActiveDelivery, type ActiveCourierDeliveryDto } from './courier';
import {
  creditCourierDeliveryEarning,
  type CourierDeliveryPayoutDto,
} from './courier-payouts';
import { sha256Hex } from './crypto';
import { closeDeliveryTracker } from './delivery-tracking';
import { AppError } from './errors';
import { dispatchUserNotification } from './notifications';
import { advanceOrderStatusWithNotification } from './order-lifecycle';
import { recordSecurityEvent } from './security-alerts';
import type { SmsProvider } from './sms';

export const MAX_HANDOFF_CODE_ATTEMPTS = 5;
export const HANDOFF_LOCKOUT_SECONDS = 10 * 60;

interface AssignedDeliveryRow {
  delivery_id: string;
  order_id: string;
  courier_id: string | null;
  delivery_status: string;
  order_status: string;
  buyer_id: string;
  seller_id: string;
  buyer_phone: string | null;
  document_title: string | null;
  handoff_code_hash: string;
  handoff_attempts: number;
  handoff_locked_until: string | null;
  delivery_fee: number;
  courier_payout: number;
  currency: string;
}

function toSqliteUtc(ms: number): string {
  return new Date(ms).toISOString().replace('T', ' ').slice(0, 19);
}

function parseSqliteUtcMs(value: string | null | undefined): number | null {
  if (!value) return null;
  const iso = value.includes('T') ? value : `${value.replace(' ', 'T')}Z`;
  const parsed = Date.parse(iso);
  return Number.isFinite(parsed) ? parsed : null;
}

function constantTimeHexEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return timingSafeEqual(bufA, bufB);
}

async function loadAssignedDelivery(
  env: EnvBindings,
  deliveryId: string,
  courierId: string,
): Promise<AssignedDeliveryRow> {
  const row = await env.DB.prepare(
    `SELECT
       del.id AS delivery_id,
       del.order_id,
       del.courier_id,
       del.status AS delivery_status,
       o.status AS order_status,
       o.buyer_id,
       o.seller_id,
       bu.phone AS buyer_phone,
       d.title AS document_title,
       o.handoff_code_hash,
       del.handoff_attempts,
       del.handoff_locked_until,
       del.delivery_fee,
       del.courier_payout,
       del.currency
     FROM deliveries del
     INNER JOIN orders o ON o.id = del.order_id
     LEFT JOIN documents d ON d.id = o.document_id
     LEFT JOIN users bu ON bu.id = o.buyer_id
     WHERE del.id = ?
     LIMIT 1`,
  )
    .bind(deliveryId.trim())
    .first<AssignedDeliveryRow>();

  if (!row) {
    throw new AppError(404, 'DELIVERY_NOT_FOUND', 'Course introuvable.');
  }
  if (row.courier_id !== courierId) {
    throw new AppError(
      403,
      'FORBIDDEN',
      'Seul le livreur attribué à cette course peut modifier son avancement.',
    );
  }
  return row;
}

export async function markDeliveryPickedUp(
  env: EnvBindings,
  params: {
    courierId: string;
    deliveryId: string;
    note?: string | null;
    ipAddress: string | null;
    deviceInfo: string | null;
    smsProvider?: SmsProvider;
  },
): Promise<ActiveCourierDeliveryDto> {
  const row = await loadAssignedDelivery(env, params.deliveryId, params.courierId);
  if (row.delivery_status !== 'accepted') {
    throw new AppError(
      409,
      'INVALID_DELIVERY_TRANSITION',
      `Impossible de marquer « récupéré » depuis le statut « ${row.delivery_status} ».`,
    );
  }

  const nowSql = toSqliteUtc(Date.now());
  const upd = await env.DB.prepare(
    `UPDATE deliveries
     SET status = 'picked_up',
         picked_up_at = ?,
         updated_at = datetime('now')
     WHERE id = ? AND courier_id = ? AND status = 'accepted'`,
  )
    .bind(nowSql, row.delivery_id, params.courierId)
    .run();

  if ((upd.meta?.changes ?? 0) === 0) {
    throw new AppError(409, 'INVALID_DELIVERY_TRANSITION', 'Le statut de la course vient de changer.');
  }

  await advanceOrderStatusWithNotification(env, {
    orderId: row.order_id,
    toStatus: 'picked_up',
    actorId: params.courierId,
    actorRole: 'courier',
    note:
      typeof params.note === 'string' && params.note.trim().length > 0
        ? params.note.trim().slice(0, 180)
        : 'Colis récupéré chez le vendeur par le livreur.',
    smsProvider: params.smsProvider,
  });

  await env.DB.prepare(
    `INSERT INTO notifications (id, user_id, channel, title, body)
     VALUES (?, ?, 'in_app', ?, ?)`,
  )
    .bind(
      `ntf_${crypto.randomUUID().replace(/-/g, '').slice(0, 18)}`,
      row.seller_id,
      'Colis remis au livreur',
      `Le livreur a confirmé la récupération de « ${row.document_title ?? 'votre document'} ».`,
    )
    .run();

  await recordSecurityEvent(env.DB, {
    userId: params.courierId,
    eventType: 'courier_delivery_picked_up',
    ipAddress: params.ipAddress,
    deviceInfo: params.deviceInfo,
    details: { deliveryId: row.delivery_id, orderId: row.order_id },
  });

  const active = await getCourierActiveDelivery(env, params.courierId);
  if (!active) {
    throw new AppError(500, 'DELIVERY_STATE_ERROR', 'Impossible de charger la course active.');
  }
  return active;
}

export async function markDeliveryEnRoute(
  env: EnvBindings,
  params: {
    courierId: string;
    deliveryId: string;
    note?: string | null;
    ipAddress: string | null;
    deviceInfo: string | null;
    smsProvider?: SmsProvider;
  },
): Promise<ActiveCourierDeliveryDto> {
  const row = await loadAssignedDelivery(env, params.deliveryId, params.courierId);
  if (row.delivery_status !== 'picked_up') {
    throw new AppError(
      409,
      'INVALID_DELIVERY_TRANSITION',
      `Impossible de passer « en route » depuis le statut « ${row.delivery_status} ».`,
    );
  }

  const upd = await env.DB.prepare(
    `UPDATE deliveries
     SET status = 'en_route',
         updated_at = datetime('now')
     WHERE id = ? AND courier_id = ? AND status = 'picked_up'`,
  )
    .bind(row.delivery_id, params.courierId)
    .run();

  if ((upd.meta?.changes ?? 0) === 0) {
    throw new AppError(409, 'INVALID_DELIVERY_TRANSITION', 'Le statut de la course vient de changer.');
  }

  await advanceOrderStatusWithNotification(env, {
    orderId: row.order_id,
    toStatus: 'in_transit',
    actorId: params.courierId,
    actorRole: 'courier',
    note:
      typeof params.note === 'string' && params.note.trim().length > 0
        ? params.note.trim().slice(0, 180)
        : 'Livreur en route vers la destination client.',
    smsProvider: params.smsProvider,
  });

  await recordSecurityEvent(env.DB, {
    userId: params.courierId,
    eventType: 'courier_delivery_en_route',
    ipAddress: params.ipAddress,
    deviceInfo: params.deviceInfo,
    details: { deliveryId: row.delivery_id, orderId: row.order_id },
  });

  const active = await getCourierActiveDelivery(env, params.courierId);
  if (!active) {
    throw new AppError(500, 'DELIVERY_STATE_ERROR', 'Impossible de charger la course active.');
  }
  return active;
}

export async function markDeliveryArrived(
  env: EnvBindings,
  params: {
    courierId: string;
    deliveryId: string;
    ipAddress: string | null;
    deviceInfo: string | null;
    smsProvider?: SmsProvider;
  },
): Promise<ActiveCourierDeliveryDto> {
  const row = await loadAssignedDelivery(env, params.deliveryId, params.courierId);
  if (row.delivery_status !== 'en_route') {
    throw new AppError(
      409,
      'INVALID_DELIVERY_TRANSITION',
      `Impossible de marquer « arrivé » depuis le statut « ${row.delivery_status} ».`,
    );
  }

  const nowSql = toSqliteUtc(Date.now());
  const upd = await env.DB.prepare(
    `UPDATE deliveries
     SET status = 'arrived',
         arrived_at = ?,
         updated_at = datetime('now')
     WHERE id = ? AND courier_id = ? AND status = 'en_route'`,
  )
    .bind(nowSql, row.delivery_id, params.courierId)
    .run();

  if ((upd.meta?.changes ?? 0) === 0) {
    throw new AppError(409, 'INVALID_DELIVERY_TRANSITION', 'Le statut de la course vient de changer.');
  }

  await dispatchUserNotification(env, {
    userId: row.buyer_id,
    title: 'Votre livreur est arrivé',
    body: `Le livreur est arrivé avec « ${row.document_title ?? 'votre document'} ». Communiquez-lui votre code à 4 chiffres uniquement à la remise du colis.`,
    channel: 'push',
    phone: row.buyer_phone,
    sendSms: true,
    smsProvider: params.smsProvider,
  });

  await recordSecurityEvent(env.DB, {
    userId: params.courierId,
    eventType: 'courier_delivery_arrived',
    ipAddress: params.ipAddress,
    deviceInfo: params.deviceInfo,
    details: { deliveryId: row.delivery_id, orderId: row.order_id },
  });

  const active = await getCourierActiveDelivery(env, params.courierId);
  if (!active) {
    throw new AppError(500, 'DELIVERY_STATE_ERROR', 'Impossible de charger la course active.');
  }
  return active;
}

export interface CompletedDeliveryDto {
  deliveryId: string;
  orderId: string;
  status: 'delivered';
  orderStatus: 'delivered';
  deliveredAt: string;
  deliveryFee: number;
  courierPayout: number;
  currency: string;
  payout: CourierDeliveryPayoutDto;
}

export async function completeDeliveryWithHandoffCode(
  env: EnvBindings,
  params: {
    courierId: string;
    deliveryId: string;
    handoffCode: unknown;
    ipAddress: string | null;
    deviceInfo: string | null;
    smsProvider?: SmsProvider;
    nowMs?: number;
  },
): Promise<CompletedDeliveryDto> {
  const row = await loadAssignedDelivery(env, params.deliveryId, params.courierId);
  if (row.delivery_status !== 'arrived') {
    throw new AppError(
      409,
      'INVALID_DELIVERY_TRANSITION',
      row.delivery_status === 'delivered'
        ? 'Cette course est déjà livrée.'
        : 'Confirmez d’abord votre arrivée sur place avant de saisir le code de remise à 4 chiffres.',
    );
  }

  const cleanCode =
    typeof params.handoffCode === 'string' || typeof params.handoffCode === 'number'
      ? String(params.handoffCode).trim()
      : '';
  if (!/^\d{4}$/.test(cleanCode)) {
    throw new AppError(
      400,
      'VALIDATION_ERROR',
      'Le code de remise doit comporter exactement 4 chiffres.',
    );
  }

  const nowMs = params.nowMs ?? Date.now();
  const lockedUntilMs = parseSqliteUtcMs(row.handoff_locked_until);
  if (lockedUntilMs !== null && lockedUntilMs > nowMs) {
    throw new AppError(
      429,
      'HANDOFF_CODE_LOCKED',
      'Trop de tentatives erronées sur le code de remise. Réessayez plus tard ou contactez le support.',
    );
  }

  const pepper = env.OTP_PEPPER || 'nrisa-handoff-pepper';
  const candidateHash = await sha256Hex(`${row.order_id}:${cleanCode}:${pepper}`);

  if (!constantTimeHexEqual(candidateHash, row.handoff_code_hash)) {
    const nextAttempts = (lockedUntilMs !== null && lockedUntilMs <= nowMs ? 0 : row.handoff_attempts) + 1;
    const isNowLocked = nextAttempts >= MAX_HANDOFF_CODE_ATTEMPTS;
    const lockUntilSql = isNowLocked ? toSqliteUtc(nowMs + HANDOFF_LOCKOUT_SECONDS * 1000) : null;

    await env.DB.prepare(
      `UPDATE deliveries
       SET handoff_attempts = ?,
           handoff_locked_until = ?,
           updated_at = datetime('now')
       WHERE id = ?`,
    )
      .bind(nextAttempts, lockUntilSql, row.delivery_id)
      .run();

    await recordSecurityEvent(env.DB, {
      userId: params.courierId,
      eventType: isNowLocked ? 'courier_handoff_code_bruteforce' : 'courier_handoff_code_failed',
      ipAddress: params.ipAddress,
      deviceInfo: params.deviceInfo,
      details: {
        deliveryId: row.delivery_id,
        orderId: row.order_id,
        attempts: nextAttempts,
        lockedUntil: lockUntilSql,
      },
    });

    if (isNowLocked) {
      throw new AppError(
        429,
        'HANDOFF_CODE_LOCKED',
        'Trop de tentatives erronées sur le code de remise. Saisie temporairement bloquée (10 min).',
      );
    }

    const remaining = MAX_HANDOFF_CODE_ATTEMPTS - nextAttempts;
    throw new AppError(
      400,
      'INVALID_HANDOFF_CODE',
      `Code de remise incorrect (${remaining} tentative(s) restante(s)).`,
    );
  }

  // Code valide -> finalisation atomique de la livraison + clôture immédiate du suivi GPS
  const deliveredAt = toSqliteUtc(nowMs);
  const completeRes = await env.DB.prepare(
    `UPDATE deliveries
     SET status = 'delivered',
         delivered_at = ?,
         handoff_attempts = 0,
         handoff_locked_until = NULL,
         updated_at = datetime('now')
     WHERE id = ? AND courier_id = ? AND status = 'arrived'`,
  )
    .bind(deliveredAt, row.delivery_id, params.courierId)
    .run();

  if ((completeRes.meta?.changes ?? 0) === 0) {
    throw new AppError(409, 'INVALID_DELIVERY_TRANSITION', 'Cette course a déjà été finalisée.');
  }

  await advanceOrderStatusWithNotification(env, {
    orderId: row.order_id,
    toStatus: 'delivered',
    actorId: params.courierId,
    actorRole: 'courier',
    note: 'Document remis au client et confirmé par le code à 4 chiffres.',
    smsProvider: params.smsProvider,
  });

  await env.DB.prepare(
    `INSERT INTO notifications (id, user_id, channel, title, body)
     VALUES (?, ?, 'in_app', ?, ?)`,
  )
    .bind(
      `ntf_${crypto.randomUUID().replace(/-/g, '').slice(0, 18)}`,
      row.seller_id,
      'Commande livrée avec succès',
      `Votre document « ${row.document_title ?? 'document'} » a été remis au client avec confirmation du code à 4 chiffres.`,
    )
    .run();

  // Couper immédiatement le suivi GPS en direct et purger la trace (vie privée)
  await closeDeliveryTracker(env, row.delivery_id, 'delivered');

  // Versement automatique et idempotent des gains livreur dans son portefeuille (Étape 8.7)
  const payout = await creditCourierDeliveryEarning(env, {
    deliveryId: row.delivery_id,
    courierId: params.courierId,
    orderId: row.order_id,
    deliveryFee: row.delivery_fee,
    courierPayout: row.courier_payout,
    currency: row.currency,
    documentTitle: row.document_title,
  });

  await recordSecurityEvent(env.DB, {
    userId: params.courierId,
    eventType: 'courier_delivery_completed',
    ipAddress: params.ipAddress,
    deviceInfo: params.deviceInfo,
    details: {
      deliveryId: row.delivery_id,
      orderId: row.order_id,
      courierPayout: payout.creditedAmount,
      platformCommission: payout.platformCommission,
      ledgerEntryId: payout.ledgerEntryId,
    },
  });

  return {
    deliveryId: row.delivery_id,
    orderId: row.order_id,
    status: 'delivered',
    orderStatus: 'delivered',
    deliveredAt,
    deliveryFee: row.delivery_fee,
    courierPayout: payout.creditedAmount,
    currency: row.currency,
    payout,
  };
}
