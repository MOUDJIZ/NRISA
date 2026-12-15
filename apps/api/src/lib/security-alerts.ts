import type { EnvBindings } from '../types/env';
import type { SmsProvider } from './sms';
import {
  dispatchSecurityIncidentAlert,
  getDbAlertRuntime,
} from './security-alert-dispatcher';

export interface SecurityEventInput {
  userId: string | null;
  eventType: string;
  ipAddress: string | null;
  deviceInfo: string | null;
  details?: Record<string, unknown>;
}

export async function recordSecurityEvent(
  db: D1Database,
  params: SecurityEventInput,
): Promise<void> {
  await db
    .prepare(
      `INSERT INTO security_logs (id, user_id, event_type, ip_address, device_info, details_json)
       VALUES (?, ?, ?, ?, ?, ?)`,
    )
    .bind(
      crypto.randomUUID(),
      params.userId,
      params.eventType,
      params.ipAddress,
      params.deviceInfo,
      JSON.stringify(params.details ?? {}),
    )
    .run();

  const runtime = getDbAlertRuntime(db);
  if (runtime) {
    const dispatchPromise = dispatchSecurityIncidentAlert(
      runtime.env,
      {
        eventType: params.eventType,
        userId: params.userId,
        ipAddress: params.ipAddress,
        deviceInfo: params.deviceInfo,
        details: params.details,
      },
      { transport: runtime.transport },
    );
    if (runtime.waitUntil) {
      runtime.waitUntil(dispatchPromise);
    } else {
      await dispatchPromise;
    }
  }
}

export async function isNewDeviceForUser(
  db: D1Database,
  userId: string,
  deviceLabel: string,
  deviceIdHash: string | null = null,
): Promise<boolean> {
  const priorSession = await db
    .prepare('SELECT id FROM refresh_tokens WHERE user_id = ? LIMIT 1')
    .bind(userId)
    .first<{ id: string }>();

  if (!priorSession) {
    return false;
  }

  if (deviceIdHash) {
    try {
      const knownById = await db
        .prepare(
          `SELECT id FROM refresh_tokens
           WHERE user_id = ? AND device_id_hash = ?
           LIMIT 1`,
        )
        .bind(userId, deviceIdHash)
        .first<{ id: string }>();

      if (knownById) {
        return false;
      }
      if (deviceLabel === 'Appareil inconnu') {
        return true;
      }
    } catch {
      // Fallback si la colonne device_id_hash n'existe pas dans un test minimal
    }
  }

  if (deviceLabel === 'Appareil inconnu') {
    return true;
  }

  const knownDevice = await db
    .prepare(
      `SELECT id FROM refresh_tokens
       WHERE user_id = ? AND lower(COALESCE(device_label, '')) = lower(?)
       LIMIT 1`,
    )
    .bind(userId, deviceLabel)
    .first<{ id: string }>();

  return !knownDevice;
}

export async function dispatchSecurityAlert(
  env: EnvBindings,
  smsProvider: SmsProvider,
  params: {
    userId: string;
    phone: string | null;
    title: string;
    body: string;
    logEventType: string;
    ipAddress: string | null;
    deviceInfo: string | null;
    details?: Record<string, unknown>;
  },
): Promise<void> {
  await env.DB.prepare(
    `INSERT INTO notifications (id, user_id, channel, title, body)
     VALUES (?, ?, 'in_app', ?, ?)`,
  )
    .bind(crypto.randomUUID(), params.userId, params.title, params.body)
    .run();

  if (params.phone) {
    await smsProvider.send({
      to: params.phone,
      purpose: 'security_alert',
      body: `${env.APP_NAME || 'NRISA'} Alerte : ${params.body}`,
    });
  }

  await recordSecurityEvent(env.DB, {
    userId: params.userId,
    eventType: params.logEventType,
    ipAddress: params.ipAddress,
    deviceInfo: params.deviceInfo,
    details: {
      alertTitle: params.title,
      smsSent: Boolean(params.phone),
      ...(params.details ?? {}),
    },
  });
}
