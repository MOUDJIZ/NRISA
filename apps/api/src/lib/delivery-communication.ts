import type { EnvBindings } from '../types/env';
import { AppError } from './errors';

export type DeliveryParticipantRole = 'buyer' | 'seller' | 'courier' | 'admin';
export type DeliveryMessageRecipientRole = 'all' | 'buyer' | 'seller' | 'courier';
export type DeliveryMessageType = 'text' | 'quick_reply' | 'call_attempt' | 'system';

const MESSAGING_ACTIVE_STATUSES = new Set([
  'searching',
  'accepted',
  'picked_up',
  'en_route',
  'arrived',
]);

const CALL_ACTIVE_STATUSES = new Set(['accepted', 'picked_up', 'en_route', 'arrived']);

const MAX_MESSAGE_LENGTH = 600;

export interface DeliveryContactDto {
  role: 'buyer' | 'seller' | 'courier';
  fullName: string;
  phone: string | null;
  maskedPhone: string | null;
  canCall: boolean;
}

export interface DeliveryMessageDto {
  id: string;
  deliveryId: string;
  orderId: string;
  senderId: string;
  senderName: string;
  senderRole: DeliveryParticipantRole;
  recipientRole: DeliveryMessageRecipientRole;
  messageType: DeliveryMessageType;
  body: string;
  isMine: boolean;
  readAt: string | null;
  createdAt: string;
}

export interface DeliveryChatThreadDto {
  deliveryId: string;
  orderId: string;
  deliveryStatus: string;
  messagingActive: boolean;
  viewerRole: DeliveryParticipantRole;
  contacts: DeliveryContactDto[];
  messages: DeliveryMessageDto[];
}

export interface DeliveryCallIntentDto {
  deliveryId: string;
  targetRole: 'buyer' | 'seller' | 'courier';
  targetName: string;
  phone: string;
  dialUri: string;
  message: DeliveryMessageDto;
}

interface DeliveryParticipantsRow {
  delivery_id: string;
  order_id: string;
  delivery_status: string;
  buyer_id: string;
  buyer_name: string | null;
  buyer_phone: string | null;
  seller_id: string;
  seller_name: string | null;
  seller_phone: string | null;
  courier_id: string | null;
  courier_name: string | null;
  courier_phone: string | null;
  document_title: string | null;
}

export function maskPhoneNumber(phone: string | null | undefined): string | null {
  if (!phone) return null;
  const trimmed = phone.trim();
  if (trimmed.length <= 4) return '****';
  const prefix = trimmed.slice(0, Math.min(6, trimmed.length - 2));
  const suffix = trimmed.slice(-2);
  return `${prefix}****${suffix}`;
}

function sanitizeMessageBody(raw: unknown): string {
  if (typeof raw !== 'string') {
    throw new AppError(400, 'VALIDATION_ERROR', 'Le contenu du message est obligatoire.');
  }
  const cleaned = Array.from(raw)
    .filter((ch) => {
      const code = ch.charCodeAt(0);
      return code === 0x09 || code === 0x0a || code === 0x0d || (code >= 0x20 && code !== 0x7f);
    })
    .join('')
    .trim();
  if (cleaned.length < 1 || cleaned.length > MAX_MESSAGE_LENGTH) {
    throw new AppError(
      400,
      'VALIDATION_ERROR',
      `Le message doit contenir entre 1 et ${MAX_MESSAGE_LENGTH} caractères.`,
    );
  }
  return cleaned;
}

async function loadDeliveryParticipants(
  env: EnvBindings,
  deliveryId: string,
): Promise<DeliveryParticipantsRow> {
  const row = await env.DB.prepare(
    `SELECT
       del.id AS delivery_id,
       del.order_id,
       del.status AS delivery_status,
       o.buyer_id,
       bu.full_name AS buyer_name,
       bu.phone AS buyer_phone,
       o.seller_id,
       su.full_name AS seller_name,
       su.phone AS seller_phone,
       del.courier_id,
       cu.full_name AS courier_name,
       cu.phone AS courier_phone,
       d.title AS document_title
     FROM deliveries del
     INNER JOIN orders o ON o.id = del.order_id
     LEFT JOIN documents d ON d.id = o.document_id
     LEFT JOIN users bu ON bu.id = o.buyer_id
     LEFT JOIN users su ON su.id = o.seller_id
     LEFT JOIN users cu ON cu.id = del.courier_id
     WHERE del.id = ?
     LIMIT 1`,
  )
    .bind(deliveryId.trim())
    .first<DeliveryParticipantsRow>();

  if (!row) {
    throw new AppError(404, 'DELIVERY_NOT_FOUND', 'Course introuvable.');
  }
  return row;
}

function resolveViewerRole(
  row: DeliveryParticipantsRow,
  userId: string,
  userRoles: readonly string[],
): DeliveryParticipantRole {
  if (row.courier_id && row.courier_id === userId) return 'courier';
  if (row.buyer_id === userId) return 'buyer';
  if (row.seller_id === userId) return 'seller';
  if (userRoles.includes('admin')) return 'admin';
  throw new AppError(
    403,
    'FORBIDDEN',
    'Vous n’êtes pas participant à cette course.',
  );
}

function buildContactsList(
  row: DeliveryParticipantsRow,
  viewerRole: DeliveryParticipantRole,
): DeliveryContactDto[] {
  const canCallNow = CALL_ACTIVE_STATUSES.has(row.delivery_status);
  const candidates: Array<{
    role: 'buyer' | 'seller' | 'courier';
    id: string | null;
    name: string;
    phone: string | null;
  }> = [
    {
      role: 'buyer',
      id: row.buyer_id,
      name: row.buyer_name ?? 'Client NRISA',
      phone: row.buyer_phone,
    },
    {
      role: 'seller',
      id: row.seller_id,
      name: row.seller_name ?? 'Vendeur NRISA',
      phone: row.seller_phone,
    },
    {
      role: 'courier',
      id: row.courier_id,
      name: row.courier_name ?? 'Livreur NRISA',
      phone: row.courier_phone,
    },
  ];

  const contacts: DeliveryContactDto[] = [];
  for (const c of candidates) {
    if (!c.id) continue;
    if (c.role === viewerRole) continue;
    const exposePhone = canCallNow && Boolean(c.phone);
    contacts.push({
      role: c.role,
      fullName: c.name,
      phone: exposePhone ? c.phone : null,
      maskedPhone: maskPhoneNumber(c.phone),
      canCall: exposePhone,
    });
  }
  return contacts;
}

function roleLabelFr(role: 'buyer' | 'seller' | 'courier' | 'admin'): string {
  switch (role) {
    case 'buyer':
      return 'le client';
    case 'seller':
      return 'le vendeur';
    case 'courier':
      return 'le livreur';
    case 'admin':
      return 'le support';
  }
}

export async function getDeliveryChatThread(
  env: EnvBindings,
  params: {
    deliveryId: string;
    userId: string;
    userRoles: readonly string[];
  },
): Promise<DeliveryChatThreadDto> {
  const row = await loadDeliveryParticipants(env, params.deliveryId);
  const viewerRole = resolveViewerRole(row, params.userId, params.userRoles);
  const messagingActive = MESSAGING_ACTIVE_STATUSES.has(row.delivery_status);

  // Marquer comme lus les messages envoyés par les autres participants
  await env.DB.prepare(
    `UPDATE delivery_messages
     SET read_at = datetime('now')
     WHERE delivery_id = ?
       AND sender_id != ?
       AND read_at IS NULL`,
  )
    .bind(row.delivery_id, params.userId)
    .run();

  const msgRes = await env.DB.prepare(
    `SELECT
       m.id,
       m.delivery_id,
       m.order_id,
       m.sender_id,
       u.full_name AS sender_name,
       m.sender_role,
       m.recipient_role,
       m.message_type,
       m.body,
       m.read_at,
       m.created_at
     FROM delivery_messages m
     LEFT JOIN users u ON u.id = m.sender_id
     WHERE m.delivery_id = ?
     ORDER BY m.created_at ASC, m.rowid ASC
     LIMIT 200`,
  )
    .bind(row.delivery_id)
    .all<{
      id: string;
      delivery_id: string;
      order_id: string;
      sender_id: string;
      sender_name: string | null;
      sender_role: DeliveryParticipantRole;
      recipient_role: DeliveryMessageRecipientRole;
      message_type: DeliveryMessageType;
      body: string;
      read_at: string | null;
      created_at: string;
    }>();

  return {
    deliveryId: row.delivery_id,
    orderId: row.order_id,
    deliveryStatus: row.delivery_status,
    messagingActive,
    viewerRole,
    contacts: buildContactsList(row, viewerRole),
    messages: msgRes.results.map((m) => ({
      id: m.id,
      deliveryId: m.delivery_id,
      orderId: m.order_id,
      senderId: m.sender_id,
      senderName: m.sender_name ?? 'Utilisateur NRISA',
      senderRole: m.sender_role,
      recipientRole: m.recipient_role,
      messageType: m.message_type,
      body: m.body,
      isMine: m.sender_id === params.userId,
      readAt: m.read_at,
      createdAt: m.created_at,
    })),
  };
}

export async function sendDeliveryChatMessage(
  env: EnvBindings,
  params: {
    deliveryId: string;
    userId: string;
    userRoles: readonly string[];
    body: unknown;
    recipientRole?: unknown;
    messageType?: unknown;
  },
): Promise<DeliveryMessageDto> {
  const row = await loadDeliveryParticipants(env, params.deliveryId);
  const senderRole = resolveViewerRole(row, params.userId, params.userRoles);

  if (!MESSAGING_ACTIVE_STATUSES.has(row.delivery_status)) {
    throw new AppError(
      409,
      'MESSAGING_CLOSED',
      'La messagerie de cette livraison est clôturée car la course est terminée.',
    );
  }

  const body = sanitizeMessageBody(params.body);

  let recipientRole: DeliveryMessageRecipientRole = 'all';
  if (params.recipientRole !== undefined && params.recipientRole !== null) {
    if (
      params.recipientRole !== 'all' &&
      params.recipientRole !== 'buyer' &&
      params.recipientRole !== 'seller' &&
      params.recipientRole !== 'courier'
    ) {
      throw new AppError(
        400,
        'VALIDATION_ERROR',
        'recipientRole invalide (all, buyer, seller ou courier).',
      );
    }
    recipientRole = params.recipientRole;
  }

  let messageType: DeliveryMessageType = 'text';
  if (params.messageType !== undefined && params.messageType !== null) {
    if (params.messageType !== 'text' && params.messageType !== 'quick_reply') {
      throw new AppError(400, 'VALIDATION_ERROR', 'messageType invalide (text ou quick_reply).');
    }
    messageType = params.messageType;
  }

  const id = `dmsg_${crypto.randomUUID().replace(/-/g, '').slice(0, 18)}`;
  const createdAt = new Date().toISOString().replace('T', ' ').slice(0, 19);

  await env.DB.prepare(
    `INSERT INTO delivery_messages (
       id, delivery_id, order_id, sender_id, sender_role, recipient_role, message_type, body, created_at
     )
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  )
    .bind(
      id,
      row.delivery_id,
      row.order_id,
      params.userId,
      senderRole,
      recipientRole,
      messageType,
      body,
      createdAt,
    )
    .run();

  const senderUser = await env.DB.prepare('SELECT full_name FROM users WHERE id = ? LIMIT 1')
    .bind(params.userId)
    .first<{ full_name: string }>();
  const senderName = senderUser?.full_name ?? 'Utilisateur NRISA';

  // Notifier les autres participants concernés
  const notifyUserIds = new Set<string>();
  if (recipientRole === 'all' || recipientRole === 'buyer') notifyUserIds.add(row.buyer_id);
  if (recipientRole === 'all' || recipientRole === 'seller') notifyUserIds.add(row.seller_id);
  if ((recipientRole === 'all' || recipientRole === 'courier') && row.courier_id) {
    notifyUserIds.add(row.courier_id);
  }
  notifyUserIds.delete(params.userId);

  if (notifyUserIds.size > 0) {
    const preview = body.length > 90 ? `${body.slice(0, 87)}...` : body;
    const stmts = Array.from(notifyUserIds).map((uid) =>
      env.DB.prepare(
        `INSERT INTO notifications (id, user_id, channel, title, body)
         VALUES (?, ?, 'in_app', ?, ?)`,
      ).bind(
        `ntf_${crypto.randomUUID().replace(/-/g, '').slice(0, 18)}`,
        uid,
        `Nouveau message (${senderName})`,
        preview,
      ),
    );
    await env.DB.batch(stmts);
  }

  return {
    id,
    deliveryId: row.delivery_id,
    orderId: row.order_id,
    senderId: params.userId,
    senderName,
    senderRole,
    recipientRole,
    messageType,
    body,
    isMine: true,
    readAt: null,
    createdAt,
  };
}

export async function initiateDeliveryCall(
  env: EnvBindings,
  params: {
    deliveryId: string;
    userId: string;
    userRoles: readonly string[];
    targetRole: unknown;
  },
): Promise<DeliveryCallIntentDto> {
  const row = await loadDeliveryParticipants(env, params.deliveryId);
  const callerRole = resolveViewerRole(row, params.userId, params.userRoles);

  if (!CALL_ACTIVE_STATUSES.has(row.delivery_status)) {
    throw new AppError(
      409,
      'CALL_NOT_AVAILABLE',
      'L’appel direct n’est disponible que pendant une livraison active.',
    );
  }

  if (
    params.targetRole !== 'buyer' &&
    params.targetRole !== 'seller' &&
    params.targetRole !== 'courier'
  ) {
    throw new AppError(
      400,
      'VALIDATION_ERROR',
      'targetRole invalide (buyer, seller ou courier).',
    );
  }
  const targetRole = params.targetRole;

  if (targetRole === callerRole) {
    throw new AppError(400, 'VALIDATION_ERROR', 'Vous ne pouvez pas vous appeler vous-même.');
  }

  const targetInfo =
    targetRole === 'buyer'
      ? { id: row.buyer_id, name: row.buyer_name ?? 'Client NRISA', phone: row.buyer_phone }
      : targetRole === 'seller'
        ? { id: row.seller_id, name: row.seller_name ?? 'Vendeur NRISA', phone: row.seller_phone }
        : {
            id: row.courier_id,
            name: row.courier_name ?? 'Livreur NRISA',
            phone: row.courier_phone,
          };

  if (!targetInfo.id || !targetInfo.phone) {
    throw new AppError(
      404,
      'CONTACT_UNAVAILABLE',
      'Les coordonnées téléphoniques de ce participant sont indisponibles.',
    );
  }

  const id = `dmsg_${crypto.randomUUID().replace(/-/g, '').slice(0, 18)}`;
  const createdAt = new Date().toISOString().replace('T', ' ').slice(0, 19);
  const body = `Appel téléphonique lancé vers ${roleLabelFr(targetRole)} (${targetInfo.name}).`;

  await env.DB.prepare(
    `INSERT INTO delivery_messages (
       id, delivery_id, order_id, sender_id, sender_role, recipient_role, message_type, body, created_at
     )
     VALUES (?, ?, ?, ?, ?, ?, 'call_attempt', ?, ?)`,
  )
    .bind(
      id,
      row.delivery_id,
      row.order_id,
      params.userId,
      callerRole,
      targetRole,
      body,
      createdAt,
    )
    .run();

  const callerUser = await env.DB.prepare('SELECT full_name FROM users WHERE id = ? LIMIT 1')
    .bind(params.userId)
    .first<{ full_name: string }>();

  const cleanDial = targetInfo.phone.replace(/[\s\-().]/g, '');

  return {
    deliveryId: row.delivery_id,
    targetRole,
    targetName: targetInfo.name,
    phone: targetInfo.phone,
    dialUri: `tel:${cleanDial}`,
    message: {
      id,
      deliveryId: row.delivery_id,
      orderId: row.order_id,
      senderId: params.userId,
      senderName: callerUser?.full_name ?? 'Utilisateur NRISA',
      senderRole: callerRole,
      recipientRole: targetRole,
      messageType: 'call_attempt',
      body,
      isMine: true,
      readAt: null,
      createdAt,
    },
  };
}
