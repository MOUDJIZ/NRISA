import type { EnvBindings } from '../types/env';
import { AppError } from './errors';
import { Logger } from './logger';
import { MockSmsProvider, type SmsProvider } from './sms';

export type NotificationChannel = 'push' | 'sms' | 'in_app';

export interface NotificationDto {
  id: string;
  channel: NotificationChannel;
  title: string;
  body: string;
  read: boolean;
  readAt: string | null;
  createdAt: string;
}

interface NotificationDbRow {
  id: string;
  user_id: string;
  channel: NotificationChannel;
  title: string;
  body: string;
  read_at: string | null;
  created_at: string;
}

function formatNotification(row: NotificationDbRow): NotificationDto {
  return {
    id: row.id,
    channel: row.channel,
    title: row.title,
    body: row.body,
    read: row.read_at !== null,
    readAt: row.read_at,
    createdAt: row.created_at,
  };
}

export async function dispatchUserNotification(
  env: EnvBindings,
  params: {
    userId: string;
    title: string;
    body: string;
    channel?: NotificationChannel;
    phone?: string | null;
    sendSms?: boolean;
    smsProvider?: SmsProvider;
  },
): Promise<NotificationDto> {
  const id = `ntf_${crypto.randomUUID().replace(/-/g, '').slice(0, 20)}`;
  const channel: NotificationChannel = params.channel ?? 'in_app';
  const createdAt = new Date().toISOString().replace('T', ' ').slice(0, 19);

  await env.DB.prepare(
    `INSERT INTO notifications (id, user_id, channel, title, body, created_at)
     VALUES (?, ?, ?, ?, ?, ?)`,
  )
    .bind(id, params.userId, channel, params.title, params.body, createdAt)
    .run();

  if (params.sendSms && params.phone) {
    const provider =
      params.smsProvider ??
      new MockSmsProvider(
        new Logger(env.APP_NAME || 'NRISA', env.ENVIRONMENT || 'development', 'notif'),
      );
    try {
      await provider.send({
        to: params.phone,
        body: params.body,
        purpose: 'notification',
      });
    } catch {
      // L'échec SMS ne doit jamais annuler une transition de commande déjà enregistrée
    }
  }

  return {
    id,
    channel,
    title: params.title,
    body: params.body,
    read: false,
    readAt: null,
    createdAt,
  };
}

export async function listUserNotifications(
  env: EnvBindings,
  userId: string,
  options: { unreadOnly?: boolean; limit?: number } = {},
): Promise<{ notifications: NotificationDto[]; unreadCount: number }> {
  const safeLimit = Math.min(100, Math.max(1, Math.trunc(options.limit ?? 30)));
  const unreadOnly = Boolean(options.unreadOnly);

  const [rowsRes, unreadRow] = await Promise.all([
    env.DB.prepare(
      `SELECT id, user_id, channel, title, body, read_at, created_at
       FROM notifications
       WHERE user_id = ?
         ${unreadOnly ? 'AND read_at IS NULL' : ''}
       ORDER BY created_at DESC, rowid DESC
       LIMIT ?`,
    )
      .bind(userId, safeLimit)
      .all<NotificationDbRow>(),
    env.DB.prepare(
      `SELECT COUNT(*) AS cnt
       FROM notifications
       WHERE user_id = ? AND read_at IS NULL`,
    )
      .bind(userId)
      .first<{ cnt: number }>(),
  ]);

  return {
    notifications: rowsRes.results.map(formatNotification),
    unreadCount: unreadRow?.cnt ?? 0,
  };
}

export async function markNotificationRead(
  env: EnvBindings,
  userId: string,
  notificationId: string,
): Promise<NotificationDto> {
  const cleanId = notificationId.trim();
  const existing = await env.DB.prepare(
    `SELECT id, user_id, channel, title, body, read_at, created_at
     FROM notifications
     WHERE id = ? AND user_id = ?
     LIMIT 1`,
  )
    .bind(cleanId, userId)
    .first<NotificationDbRow>();

  if (!existing) {
    throw new AppError(404, 'NOTIFICATION_NOT_FOUND', 'Notification introuvable.');
  }

  if (!existing.read_at) {
    await env.DB.prepare(
      `UPDATE notifications
       SET read_at = datetime('now')
       WHERE id = ? AND user_id = ?`,
    )
      .bind(cleanId, userId)
      .run();
  }

  const updated = await env.DB.prepare(
    `SELECT id, user_id, channel, title, body, read_at, created_at
     FROM notifications
     WHERE id = ? LIMIT 1`,
  )
    .bind(cleanId)
    .first<NotificationDbRow>();

  return formatNotification(updated!);
}

export async function markAllNotificationsRead(
  env: EnvBindings,
  userId: string,
): Promise<{ markedCount: number }> {
  const res = await env.DB.prepare(
    `UPDATE notifications
     SET read_at = datetime('now')
     WHERE user_id = ? AND read_at IS NULL`,
  )
    .bind(userId)
    .run();

  return { markedCount: res.meta?.changes ?? 0 };
}
