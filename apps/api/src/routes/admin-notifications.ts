import { Hono } from 'hono';
import type { AppContext, EnvBindings } from '../types/env';
import { parseBoundedInt, recordAdminAuditLog } from '../lib/admin-audit';
import { AppError } from '../lib/errors';
import { Logger } from '../lib/logger';
import { recordSecurityEvent } from '../lib/security-alerts';
import { MockSmsProvider, type SmsProvider } from '../lib/sms';
import {
  requireAdminAuth,
  requireAdminPermission,
  requireRecentAdminReauth,
} from '../middleware/auth';

export interface AdminNotificationsRoutesOptions {
  smsProvider?: SmsProvider;
}

export type BroadcastTargetGroup =
  | 'all'
  | 'clients'
  | 'sellers'
  | 'couriers'
  | 'subscribers'
  | 'country';
export type BroadcastChannel = 'push' | 'in_app' | 'sms';

const VALID_GROUPS = new Set<BroadcastTargetGroup>([
  'all',
  'clients',
  'sellers',
  'couriers',
  'subscribers',
  'country',
]);
const VALID_CHANNELS = new Set<BroadcastChannel>(['push', 'in_app', 'sms']);

interface AudienceUserRow {
  id: string;
  phone: string | null;
}

interface CampaignRow {
  id: string;
  title: string;
  body: string;
  channel: BroadcastChannel;
  target_group: BroadcastTargetGroup;
  target_country: string | null;
  recipients_count: number;
  sms_sent_count: number;
  created_by: string;
  created_by_name: string | null;
  created_at: string;
}

function resolveSmsProvider(env: EnvBindings, requestId: string, custom?: SmsProvider): SmsProvider {
  if (custom) return custom;
  return new MockSmsProvider(
    new Logger(env.APP_NAME || 'NRISA', env.ENVIRONMENT || 'development', requestId),
  );
}

function parseGroupAndCountry(
  rawGroup: string | undefined,
  rawCountry: string | undefined,
): { targetGroup: BroadcastTargetGroup; countryCode: string | null } {
  const group = (rawGroup || 'all').trim().toLowerCase();
  if (!VALID_GROUPS.has(group as BroadcastTargetGroup)) {
    throw new AppError(
      400,
      'VALIDATION_ERROR',
      'Groupe cible invalide (all, clients, sellers, couriers, subscribers ou country).',
    );
  }
  const targetGroup = group as BroadcastTargetGroup;

  const cleanCountry = rawCountry?.trim().toUpperCase() || null;
  if (cleanCountry && !/^[A-Z]{2}$/.test(cleanCountry)) {
    throw new AppError(400, 'VALIDATION_ERROR', 'Code pays ISO invalide (2 lettres, ex. BF).');
  }
  if (targetGroup === 'country' && !cleanCountry) {
    throw new AppError(
      400,
      'VALIDATION_ERROR',
      'Le code pays (countryCode) est obligatoire lorsque le groupe cible est "country".',
    );
  }

  return { targetGroup, countryCode: cleanCountry };
}

async function resolveTargetUsers(
  db: D1Database,
  targetGroup: BroadcastTargetGroup,
  countryCode: string | null,
): Promise<AudienceUserRow[]> {
  const conditions: string[] = ["u.status = 'active'", "u.roles_json NOT LIKE '%\"admin\"%'"];
  const bindings: unknown[] = [];

  if (targetGroup === 'sellers') {
    conditions.push('u.roles_json LIKE ?');
    bindings.push('%"seller"%');
  } else if (targetGroup === 'couriers') {
    conditions.push('u.roles_json LIKE ?');
    bindings.push('%"courier"%');
  } else if (targetGroup === 'clients') {
    conditions.push('u.roles_json LIKE ?');
    bindings.push('%"client"%');
  } else if (targetGroup === 'subscribers') {
    conditions.push(
      `EXISTS (
         SELECT 1 FROM subscriptions s
         WHERE s.user_id = u.id AND s.status IN ('active', 'grace_period')
       )`,
    );
  }

  if (countryCode) {
    conditions.push('UPPER(u.country_code) = ?');
    bindings.push(countryCode);
  }

  const res = await db
    .prepare(
      `SELECT u.id, u.phone
       FROM users u
       WHERE ${conditions.join(' AND ')}
       ORDER BY u.created_at DESC
       LIMIT 5000`,
    )
    .bind(...bindings)
    .all<AudienceUserRow>();

  return res.results;
}

function formatCampaign(row: CampaignRow) {
  return {
    id: row.id,
    title: row.title,
    body: row.body,
    channel: row.channel,
    targetGroup: row.target_group,
    targetCountry: row.target_country,
    recipientsCount: row.recipients_count,
    smsSentCount: row.sms_sent_count,
    createdBy: {
      id: row.created_by,
      fullName: row.created_by_name ?? row.created_by,
    },
    createdAt: row.created_at,
  };
}

export function createAdminNotificationsRoutes(options: AdminNotificationsRoutesOptions = {}) {
  const routes = new Hono<AppContext>();

  routes.use('*', requireAdminAuth, requireAdminPermission('notifications:broadcast'));

  routes.get('/audience-preview', async (c) => {
    const { targetGroup, countryCode } = parseGroupAndCountry(
      c.req.query('targetGroup'),
      c.req.query('countryCode'),
    );

    const recipients = await resolveTargetUsers(c.env.DB, targetGroup, countryCode);
    const withPhoneCount = recipients.filter((r) => Boolean(r.phone && r.phone.trim())).length;

    return c.json({
      targetGroup,
      countryCode,
      recipientsCount: recipients.length,
      withPhoneCount,
    });
  });

  routes.get('/campaigns', async (c) => {
    const rawGroup = c.req.query('targetGroup')?.trim().toLowerCase() || '';
    if (rawGroup && !VALID_GROUPS.has(rawGroup as BroadcastTargetGroup)) {
      throw new AppError(400, 'VALIDATION_ERROR', 'Groupe cible invalide.');
    }
    const rawChannel = c.req.query('channel')?.trim().toLowerCase() || '';
    if (rawChannel && !VALID_CHANNELS.has(rawChannel as BroadcastChannel)) {
      throw new AppError(400, 'VALIDATION_ERROR', 'Canal invalide.');
    }

    const limit = parseBoundedInt(c.req.query('limit'), 30, 1, 100);
    const offset = parseBoundedInt(c.req.query('offset'), 0, 0, 10_000);

    const conditions: string[] = [];
    const bindings: unknown[] = [];

    if (rawGroup) {
      conditions.push('nc.target_group = ?');
      bindings.push(rawGroup);
    }
    if (rawChannel) {
      conditions.push('nc.channel = ?');
      bindings.push(rawChannel);
    }

    const whereSql = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';

    const [countRow, rowsRes, totalsRow] = await Promise.all([
      c.env.DB.prepare(`SELECT COUNT(*) AS total FROM notification_campaigns nc ${whereSql}`)
        .bind(...bindings)
        .first<{ total: number }>(),
      c.env.DB.prepare(
        `SELECT
           nc.*,
           u.full_name AS created_by_name
         FROM notification_campaigns nc
         LEFT JOIN users u ON u.id = nc.created_by
         ${whereSql}
         ORDER BY nc.created_at DESC, nc.rowid DESC
         LIMIT ? OFFSET ?`,
      )
        .bind(...bindings, limit, offset)
        .all<CampaignRow>(),
      c.env.DB.prepare(
        `SELECT
           COUNT(*) AS total_campaigns,
           COALESCE(SUM(recipients_count), 0) AS total_delivered,
           COALESCE(SUM(sms_sent_count), 0) AS total_sms
         FROM notification_campaigns`,
      ).first<{ total_campaigns: number; total_delivered: number; total_sms: number }>(),
    ]);

    return c.json({
      campaigns: rowsRes.results.map(formatCampaign),
      total: countRow?.total ?? 0,
      limit,
      offset,
      summary: {
        totalCampaigns: totalsRow?.total_campaigns ?? 0,
        totalRecipientsReached: totalsRow?.total_delivered ?? 0,
        totalSmsSent: totalsRow?.total_sms ?? 0,
      },
    });
  });

  routes.post('/broadcast', requireRecentAdminReauth(), async (c) => {
    const adminUser = c.get('adminUser')!;

    let raw: unknown;
    try {
      raw = await c.req.json();
    } catch {
      throw new AppError(400, 'INVALID_JSON', 'Corps JSON invalide.');
    }
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      throw new AppError(400, 'VALIDATION_ERROR', 'Corps de requête invalide.');
    }

    const bodyObj = raw as Record<string, unknown>;
    const rawTitle = typeof bodyObj.title === 'string' ? bodyObj.title.trim() : '';
    const rawBody = typeof bodyObj.body === 'string' ? bodyObj.body.trim() : '';
    const rawChannel =
      typeof bodyObj.channel === 'string' ? bodyObj.channel.trim().toLowerCase() : 'push';

    if (rawTitle.length < 3 || rawTitle.length > 120) {
      throw new AppError(
        400,
        'VALIDATION_ERROR',
        'Le titre de la notification doit contenir entre 3 et 120 caractères.',
      );
    }
    if (rawBody.length < 5 || rawBody.length > 600) {
      throw new AppError(
        400,
        'VALIDATION_ERROR',
        'Le message doit contenir entre 5 et 600 caractères.',
      );
    }
    if (!VALID_CHANNELS.has(rawChannel as BroadcastChannel)) {
      throw new AppError(400, 'VALIDATION_ERROR', 'Canal invalide (push, in_app ou sms).');
    }
    const channel = rawChannel as BroadcastChannel;

    const { targetGroup, countryCode } = parseGroupAndCountry(
      typeof bodyObj.targetGroup === 'string' ? bodyObj.targetGroup : undefined,
      typeof bodyObj.countryCode === 'string' ? bodyObj.countryCode : undefined,
    );

    const recipients = await resolveTargetUsers(c.env.DB, targetGroup, countryCode);
    if (recipients.length === 0) {
      throw new AppError(
        400,
        'NO_RECIPIENTS_MATCHED',
        'Aucun utilisateur actif ne correspond au groupe ciblé.',
      );
    }

    // Insertion par lots de 50 dans notifications
    const storedChannel = channel === 'sms' ? 'sms' : channel;
    const chunkSize = 50;
    for (let i = 0; i < recipients.length; i += chunkSize) {
      const slice = recipients.slice(i, i + chunkSize);
      await c.env.DB.batch(
        slice.map((recipient) =>
          c.env.DB.prepare(
            `INSERT INTO notifications (id, user_id, channel, title, body)
             VALUES (?, ?, ?, ?, ?)`,
          ).bind(
            `ntf_${crypto.randomUUID().replace(/-/g, '').slice(0, 18)}`,
            recipient.id,
            storedChannel,
            rawTitle,
            rawBody,
          ),
        ),
      );
    }

    let smsSentCount = 0;
    if (channel === 'sms') {
      const sms = resolveSmsProvider(c.env, c.get('requestId'), options.smsProvider);
      for (const recipient of recipients) {
        if (recipient.phone && recipient.phone.trim()) {
          await sms.send({
            to: recipient.phone.trim(),
            body: `${rawTitle} — ${rawBody}`.slice(0, 300),
            purpose: 'notification',
          });
          smsSentCount += 1;
        }
      }
    }

    const campaignId = `cmp_${crypto.randomUUID().replace(/-/g, '').slice(0, 18)}`;
    await c.env.DB.prepare(
      `INSERT INTO notification_campaigns (
         id, title, body, channel, target_group, target_country,
         recipients_count, sms_sent_count, created_by
       )
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
      .bind(
        campaignId,
        rawTitle,
        rawBody,
        channel,
        targetGroup,
        countryCode,
        recipients.length,
        smsSentCount,
        adminUser.id,
      )
      .run();

    const ipAddress = c.req.header('cf-connecting-ip') || c.req.header('x-forwarded-for') || null;
    await Promise.all([
      recordAdminAuditLog(c.env.DB, {
        adminId: adminUser.id,
        action: 'NOTIFICATION_BROADCAST_SENT',
        targetType: 'notification_campaign',
        targetId: campaignId,
        details: {
          title: rawTitle,
          channel,
          targetGroup,
          countryCode,
          recipientsCount: recipients.length,
          smsSentCount,
          ...(ipAddress ? { ipAddress } : {}),
        },
      }),
      recordSecurityEvent(c.env.DB, {
        userId: adminUser.id,
        eventType: 'admin_notification_broadcast',
        ipAddress,
        deviceInfo: c.req.header('user-agent') || null,
        details: {
          campaignId,
          channel,
          targetGroup,
          recipientsCount: recipients.length,
        },
      }),
    ]);

    const created = await c.env.DB.prepare(
      `SELECT nc.*, u.full_name AS created_by_name
       FROM notification_campaigns nc
       LEFT JOIN users u ON u.id = nc.created_by
       WHERE nc.id = ?
       LIMIT 1`,
    )
      .bind(campaignId)
      .first<CampaignRow>();

    return c.json({ campaign: formatCampaign(created!) }, 201);
  });

  return routes;
}
