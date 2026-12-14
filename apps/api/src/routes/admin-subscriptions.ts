import { Hono } from 'hono';
import type { AppContext } from '../types/env';
import { recordAdminAuditLog } from '../lib/admin-audit';
import { AppError } from '../lib/errors';
import { dispatchUserNotification } from '../lib/notifications';
import { revokeSubscriptionTemporaryLinks } from '../lib/reader-links';
import {
  executeSubscriptionRevenueDistribution,
  listSubscriptionPayoutCycles,
  previewSubscriptionRevenueDistribution,
} from '../lib/revenue-share';
import { recordSecurityEvent } from '../lib/security-alerts';
import { getSetting } from '../lib/settings';
import type { SmsProvider } from '../lib/sms';
import { runSubscriptionsLifecycleJob } from '../lib/subscription-lifecycle';
import {
  formatSubscription,
  type SubscriptionJoinRow,
  type SubscriptionStatus,
} from '../lib/subscriptions';
import {
  requireAdminAuth,
  requireAdminPermission,
  requireRecentAdminReauth,
} from '../middleware/auth';

export interface AdminSubscriptionsRoutesOptions {
  smsProvider?: SmsProvider;
}

const VALID_STATUSES = new Set<SubscriptionStatus>([
  'active',
  'grace_period',
  'expired',
  'cancelled',
]);

interface AdminSubRow extends SubscriptionJoinRow {
  user_full_name: string | null;
  user_phone: string | null;
  user_email: string | null;
}

export function createAdminSubscriptionsRoutes(options: AdminSubscriptionsRoutesOptions = {}) {
  const routes = new Hono<AppContext>();

  routes.use('*', requireAdminAuth);

  routes.get('/', requireAdminPermission('subscriptions:view'), async (c) => {
    const statusParam = c.req.query('status')?.trim().toLowerCase() || '';
    if (statusParam && !VALID_STATUSES.has(statusParam as SubscriptionStatus)) {
      throw new AppError(
        400,
        'VALIDATION_ERROR',
        'Statut invalide (active, grace_period, expired ou cancelled).',
      );
    }

    const autoRenewParam = c.req.query('autoRenew')?.trim().toLowerCase();
    const search = c.req.query('search')?.trim().toLowerCase() || '';
    const limitRaw = Number(c.req.query('limit') ?? 50);
    const limit = Number.isInteger(limitRaw) && limitRaw >= 1 && limitRaw <= 200 ? limitRaw : 50;

    const conditions: string[] = [];
    const bindings: unknown[] = [];

    if (statusParam) {
      conditions.push('s.status = ?');
      bindings.push(statusParam);
    }
    if (autoRenewParam === 'true' || autoRenewParam === '1') {
      conditions.push('s.auto_renew = 1');
    } else if (autoRenewParam === 'false' || autoRenewParam === '0') {
      conditions.push('s.auto_renew = 0');
    }
    if (search) {
      conditions.push(
        '(LOWER(u.full_name) LIKE ? OR LOWER(u.phone) LIKE ? OR LOWER(p.name) LIKE ? OR LOWER(s.id) LIKE ?)',
      );
      const like = `%${search}%`;
      bindings.push(like, like, like, like);
    }

    const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
    const subRules = await getSetting(c.env, 'subscriptions.rules');

    const [rowsRes, statsRes] = await Promise.all([
      c.env.DB.prepare(
        `SELECT
           s.*,
           p.code AS plan_code,
           p.name AS plan_name,
           p.billing_period,
           p.category_filter,
           u.full_name AS user_full_name,
           u.phone AS user_phone,
           u.email AS user_email
         FROM subscriptions s
         LEFT JOIN plans p ON p.id = s.plan_id
         LEFT JOIN users u ON u.id = s.user_id
         ${whereClause}
         ORDER BY
           CASE s.status WHEN 'grace_period' THEN 0 WHEN 'active' THEN 1 WHEN 'expired' THEN 2 ELSE 3 END ASC,
           s.ends_at ASC
         LIMIT ?`,
      )
        .bind(...bindings, limit)
        .all<AdminSubRow>(),
      c.env.DB.prepare(
        `SELECT status, COUNT(*) AS cnt
         FROM subscriptions
         GROUP BY status`,
      ).all<{ status: string; cnt: number }>(),
    ]);

    const counts: Record<SubscriptionStatus, number> = {
      active: 0,
      grace_period: 0,
      expired: 0,
      cancelled: 0,
    };
    for (const row of statsRes.results) {
      if (row.status in counts) {
        counts[row.status as SubscriptionStatus] = row.cnt;
      }
    }

    const nowMs = Date.now();
    const subscriptions = rowsRes.results.map((row) => ({
      ...formatSubscription(row, nowMs),
      userFullName: row.user_full_name,
      userPhone: row.user_phone,
      userEmail: row.user_email,
    }));

    return c.json({
      rules: subRules,
      counts,
      subscriptions,
    });
  });

  routes.post(
    '/lifecycle/run',
    requireAdminPermission('subscriptions:manage'),
    requireRecentAdminReauth(),
    async (c) => {
      const adminUser = c.get('adminUser')!;
      let sendReminders = true;
      try {
        const raw = await c.req.json();
        if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
          const body = raw as Record<string, unknown>;
          if (typeof body.sendReminders === 'boolean') {
            sendReminders = body.sendReminders;
          }
        }
      } catch {
        // Corps vide autorisé
      }

      const report = await runSubscriptionsLifecycleJob(c.env, {
        smsProvider: options.smsProvider,
        sendReminders,
      });

      await recordAdminAuditLog(c.env.DB, {
        adminId: adminUser.id,
        action: 'SUBSCRIPTION_LIFECYCLE_RUN',
        targetType: 'subscriptions',
        targetId: 'batch',
        details: {
          processed: report.processed,
          remindersSent: report.remindersSent,
          renewed: report.renewed,
          movedToGrace: report.movedToGrace,
          renewalFailed: report.renewalFailed,
          expired: report.expired,
        },
      });

      return c.json({ report });
    },
  );

  routes.get(
    '/revenue-share/preview',
    requireAdminPermission('finance:reports'),
    async (c) => {
      const periodKey = c.req.query('periodKey');
      const currency = c.req.query('currency');
      const preview = await previewSubscriptionRevenueDistribution(c.env, {
        periodKey,
        currency,
      });
      return c.json({ preview });
    },
  );

  routes.get(
    '/revenue-share/cycles',
    requireAdminPermission('finance:reports'),
    async (c) => {
      const limitRaw = Number(c.req.query('limit') ?? 20);
      const limit = Number.isInteger(limitRaw) && limitRaw >= 1 && limitRaw <= 100 ? limitRaw : 20;
      const cycles = await listSubscriptionPayoutCycles(c.env, limit);
      return c.json({ cycles });
    },
  );

  routes.post(
    '/revenue-share/distribute',
    requireAdminPermission('finance:reports'),
    requireRecentAdminReauth(),
    async (c) => {
      const adminUser = c.get('adminUser')!;
      let periodKey: string | undefined;
      let currency: string | undefined;

      try {
        const raw = await c.req.json();
        if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
          const body = raw as Record<string, unknown>;
          if (typeof body.periodKey === 'string' && body.periodKey.trim().length > 0) {
            periodKey = body.periodKey.trim();
          }
          if (typeof body.currency === 'string' && body.currency.trim().length > 0) {
            currency = body.currency.trim();
          }
        }
      } catch {
        // Corps vide autorisé (période courante par défaut)
      }

      const cycle = await executeSubscriptionRevenueDistribution(c.env, {
        adminId: adminUser.id,
        periodKey,
        currency,
      });

      await recordAdminAuditLog(c.env.DB, {
        adminId: adminUser.id,
        action: 'SUBSCRIPTION_REVENUE_DISTRIBUTED',
        targetType: 'subscription_payout_cycles',
        targetId: cycle.id,
        details: {
          periodKey: cycle.periodKey,
          allocationMode: cycle.allocationMode,
          payoutCycle: cycle.payoutCycle,
          currency: cycle.currency,
          grossPoolAmount: cycle.grossPoolAmount,
          commissionAmount: cycle.commissionAmount,
          distributedAmount: cycle.distributedAmount,
          eligibleSellersCount: cycle.eligibleSellersCount,
        },
      });

      return c.json({ cycle }, 201);
    },
  );

  routes.post(
    '/:id/cancel',
    requireAdminPermission('subscriptions:manage'),
    requireRecentAdminReauth(),
    async (c) => {
      const adminUser = c.get('adminUser')!;
      const subId = c.req.param('id').trim();

      let raw: unknown;
      try {
        raw = await c.req.json();
      } catch {
        throw new AppError(400, 'INVALID_JSON', 'Corps JSON invalide.');
      }
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
        throw new AppError(400, 'VALIDATION_ERROR', 'Corps de requête invalide.');
      }
      const reasonRaw = (raw as Record<string, unknown>).reason;
      if (typeof reasonRaw !== 'string' || reasonRaw.trim().length < 5 || reasonRaw.trim().length > 300) {
        throw new AppError(
          400,
          'VALIDATION_ERROR',
          'Un motif d’annulation (5 à 300 caractères) est obligatoire.',
        );
      }
      const reason = reasonRaw.trim();

      const row = await c.env.DB.prepare(
        `SELECT
           s.*,
           p.code AS plan_code,
           p.name AS plan_name,
           p.billing_period,
           p.category_filter,
           u.full_name AS user_full_name,
           u.phone AS user_phone,
           u.email AS user_email
         FROM subscriptions s
         LEFT JOIN plans p ON p.id = s.plan_id
         LEFT JOIN users u ON u.id = s.user_id
         WHERE s.id = ?
         LIMIT 1`,
      )
        .bind(subId)
        .first<AdminSubRow>();

      if (!row) {
        throw new AppError(404, 'SUBSCRIPTION_NOT_FOUND', 'Abonnement introuvable.');
      }
      if (row.status === 'cancelled') {
        throw new AppError(409, 'SUBSCRIPTION_ALREADY_CANCELLED', 'Cet abonnement est déjà annulé.');
      }

      await c.env.DB.prepare(
        `UPDATE subscriptions
         SET status = 'cancelled',
             auto_renew = 0,
             grace_ends_at = NULL,
             updated_at = datetime('now')
         WHERE id = ?`,
      )
        .bind(subId)
        .run();

      await revokeSubscriptionTemporaryLinks(c.env.DB, subId, 'admin_cancelled');

      const ipAddress = c.req.header('cf-connecting-ip') || c.req.header('x-forwarded-for') || null;
      await Promise.all([
        dispatchUserNotification(c.env, {
          userId: row.user_id,
          title: 'Abonnement NRISA annulé',
          body: `Votre abonnement « ${row.plan_name ?? 'NRISA'} » a été annulé par l’administration. Motif : ${reason}`,
          channel: 'push',
          phone: row.user_phone,
          sendSms: Boolean(row.user_phone),
          smsProvider: options.smsProvider,
        }),
        recordAdminAuditLog(c.env.DB, {
          adminId: adminUser.id,
          action: 'SUBSCRIPTION_CANCELLED_BY_ADMIN',
          targetType: 'subscription',
          targetId: subId,
          details: {
            userId: row.user_id,
            previousStatus: row.status,
            reason,
            ...(ipAddress ? { ipAddress } : {}),
          },
        }),
        recordSecurityEvent(c.env.DB, {
          userId: row.user_id,
          eventType: 'subscription_cancelled_by_admin',
          ipAddress,
          deviceInfo: null,
          details: { adminId: adminUser.id, subscriptionId: subId, reason },
        }),
      ]);

      const updated = await c.env.DB.prepare(
        `SELECT
           s.*,
           p.code AS plan_code,
           p.name AS plan_name,
           p.billing_period,
           p.category_filter,
           u.full_name AS user_full_name,
           u.phone AS user_phone,
           u.email AS user_email
         FROM subscriptions s
         LEFT JOIN plans p ON p.id = s.plan_id
         LEFT JOIN users u ON u.id = s.user_id
         WHERE s.id = ?
         LIMIT 1`,
      )
        .bind(subId)
        .first<AdminSubRow>();

      return c.json({
        subscription: {
          ...formatSubscription(updated!, Date.now()),
          userFullName: updated!.user_full_name,
          userPhone: updated!.user_phone,
          userEmail: updated!.user_email,
        },
      });
    },
  );

  routes.post(
    '/:id/extend',
    requireAdminPermission('subscriptions:manage'),
    requireRecentAdminReauth(),
    async (c) => {
      const adminUser = c.get('adminUser')!;
      const subId = c.req.param('id').trim();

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
      const extraDays = Number(body.extraDays);
      if (!Number.isInteger(extraDays) || extraDays < 1 || extraDays > 365) {
        throw new AppError(
          400,
          'VALIDATION_ERROR',
          'Le nombre de jours supplémentaires doit être un entier compris entre 1 et 365.',
        );
      }

      const reasonRaw = body.reason;
      if (typeof reasonRaw !== 'string' || reasonRaw.trim().length < 5 || reasonRaw.trim().length > 300) {
        throw new AppError(
          400,
          'VALIDATION_ERROR',
          'Un motif de prolongation (5 à 300 caractères) est obligatoire.',
        );
      }
      const reason = reasonRaw.trim();

      const row = await c.env.DB.prepare(
        `SELECT
           s.*,
           p.code AS plan_code,
           p.name AS plan_name,
           p.billing_period,
           p.category_filter,
           u.full_name AS user_full_name,
           u.phone AS user_phone,
           u.email AS user_email
         FROM subscriptions s
         LEFT JOIN plans p ON p.id = s.plan_id
         LEFT JOIN users u ON u.id = s.user_id
         WHERE s.id = ?
         LIMIT 1`,
      )
        .bind(subId)
        .first<AdminSubRow>();

      if (!row) {
        throw new AppError(404, 'SUBSCRIPTION_NOT_FOUND', 'Abonnement introuvable.');
      }

      const nowMs = Date.now();
      const parsedEnd = Date.parse(
        row.ends_at.includes('T') ? row.ends_at : `${row.ends_at.replace(' ', 'T')}Z`,
      );
      const baseMs = Number.isFinite(parsedEnd) && parsedEnd > nowMs ? parsedEnd : nowMs;
      const nextEndsAt = new Date(baseMs + extraDays * 86_400_000)
        .toISOString()
        .replace('T', ' ')
        .slice(0, 19);

      await c.env.DB.prepare(
        `UPDATE subscriptions
         SET status = 'active',
             ends_at = ?,
             grace_ends_at = NULL,
             updated_at = datetime('now')
         WHERE id = ?`,
      )
        .bind(nextEndsAt, subId)
        .run();

      const ipAddress = c.req.header('cf-connecting-ip') || c.req.header('x-forwarded-for') || null;
      await Promise.all([
        dispatchUserNotification(c.env, {
          userId: row.user_id,
          title: 'Abonnement NRISA prolongé',
          body: `Votre abonnement « ${row.plan_name ?? 'NRISA'} » a été prolongé de ${extraDays} jour${extraDays > 1 ? 's' : ''} (${reason}).`,
          channel: 'push',
          phone: row.user_phone,
          sendSms: false,
          smsProvider: options.smsProvider,
        }),
        recordAdminAuditLog(c.env.DB, {
          adminId: adminUser.id,
          action: 'SUBSCRIPTION_EXTENDED_BY_ADMIN',
          targetType: 'subscription',
          targetId: subId,
          details: {
            userId: row.user_id,
            previousStatus: row.status,
            previousEndsAt: row.ends_at,
            nextEndsAt,
            extraDays,
            reason,
            ...(ipAddress ? { ipAddress } : {}),
          },
        }),
      ]);

      const updated = await c.env.DB.prepare(
        `SELECT
           s.*,
           p.code AS plan_code,
           p.name AS plan_name,
           p.billing_period,
           p.category_filter,
           u.full_name AS user_full_name,
           u.phone AS user_phone,
           u.email AS user_email
         FROM subscriptions s
         LEFT JOIN plans p ON p.id = s.plan_id
         LEFT JOIN users u ON u.id = s.user_id
         WHERE s.id = ?
         LIMIT 1`,
      )
        .bind(subId)
        .first<AdminSubRow>();

      return c.json({
        subscription: {
          ...formatSubscription(updated!, Date.now()),
          userFullName: updated!.user_full_name,
          userPhone: updated!.user_phone,
          userEmail: updated!.user_email,
        },
      });
    },
  );

  return routes;
}
