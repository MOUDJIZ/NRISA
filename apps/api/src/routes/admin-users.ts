import { Hono } from 'hono';
import type { AppContext, EnvBindings } from '../types/env';
import { parseBoundedInt, recordAdminAuditLog } from '../lib/admin-audit';
import { AppError } from '../lib/errors';
import { dispatchUserNotification } from '../lib/notifications';
import { parseUserRoles } from '../lib/rbac';
import { recordSecurityEvent } from '../lib/security-alerts';
import type { SmsProvider } from '../lib/sms';
import {
  requireAdminAuth,
  requireAdminPermission,
  requireRecentAdminReauth,
} from '../middleware/auth';

export interface AdminUsersRoutesOptions {
  smsProvider?: SmsProvider;
}

type UserAccountStatus = 'active' | 'suspended' | 'deleted';

const VALID_USER_STATUSES = new Set<UserAccountStatus>(['active', 'suspended', 'deleted']);
const VALID_ROLE_FILTERS = new Set(['client', 'seller', 'courier', 'admin']);

interface AdminUserListRow {
  id: string;
  phone: string | null;
  email: string | null;
  full_name: string;
  roles_json: string;
  admin_internal_role: string | null;
  country_code: string;
  preferred_locale: string;
  status: UserAccountStatus;
  phone_verified_at: string | null;
  totp_enabled: number;
  failed_login_attempts: number;
  locked_until: string | null;
  wallet_status: string | null;
  wallet_currency: string | null;
  wallet_balance: number | null;
  orders_count: number;
  documents_count: number;
  active_subscription_status: string | null;
  courier_online: number | null;
  created_at: string;
  updated_at: string;
}

function escapeSqlLike(input: string): string {
  return input.replace(/[\\%_]/g, (ch) => `\\${ch}`);
}

function formatAdminUser(row: AdminUserListRow) {
  return {
    id: row.id,
    fullName: row.full_name,
    email: row.email,
    phone: row.phone,
    roles: parseUserRoles(row.roles_json),
    adminInternalRole: row.admin_internal_role,
    countryCode: row.country_code,
    preferredLocale: row.preferred_locale,
    status: row.status,
    phoneVerified: Boolean(row.phone_verified_at),
    totpEnabled: row.totp_enabled === 1,
    failedLoginAttempts: row.failed_login_attempts ?? 0,
    lockedUntil: row.locked_until,
    wallet: {
      balance: row.wallet_balance ?? 0,
      currency: row.wallet_currency ?? 'XOF',
      status: row.wallet_status ?? 'active',
    },
    ordersCount: row.orders_count ?? 0,
    documentsCount: row.documents_count ?? 0,
    activeSubscriptionStatus: row.active_subscription_status,
    courierOnline: row.courier_online === 1,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

const ADMIN_USER_SELECT_SQL = `
  SELECT
    u.id,
    u.phone,
    u.email,
    u.full_name,
    u.roles_json,
    u.admin_internal_role,
    u.country_code,
    u.preferred_locale,
    u.status,
    u.phone_verified_at,
    u.totp_enabled,
    u.failed_login_attempts,
    u.locked_until,
    w.status AS wallet_status,
    w.currency AS wallet_currency,
    COALESCE((
      SELECT SUM(CASE WHEN le.direction = 'credit' THEN le.amount ELSE -le.amount END)
      FROM ledger_entries le
      WHERE le.wallet_id = w.id
    ), 0) AS wallet_balance,
    COALESCE((SELECT COUNT(*) FROM orders o WHERE o.buyer_id = u.id), 0) AS orders_count,
    COALESCE((SELECT COUNT(*) FROM documents d WHERE d.seller_id = u.id), 0) AS documents_count,
    (
      SELECT s.status
      FROM subscriptions s
      WHERE s.user_id = u.id AND s.status IN ('active', 'grace_period')
      ORDER BY s.ends_at DESC
      LIMIT 1
    ) AS active_subscription_status,
    cp.is_online AS courier_online,
    u.created_at,
    u.updated_at
  FROM users u
  LEFT JOIN wallets w ON w.user_id = u.id
  LEFT JOIN courier_profiles cp ON cp.user_id = u.id
`;

async function parseReasonFromBody(req: Request, required: boolean): Promise<string | null> {
  let raw: unknown;
  try {
    const text = await req.text();
    raw = text.trim() ? JSON.parse(text) : {};
  } catch {
    throw new AppError(400, 'INVALID_JSON', 'Corps JSON invalide.');
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new AppError(400, 'VALIDATION_ERROR', 'Corps de requête invalide.');
  }
  const reason = (raw as Record<string, unknown>).reason;
  if (reason === undefined || reason === null || reason === '') {
    if (required) {
      throw new AppError(
        400,
        'VALIDATION_ERROR',
        'Un motif détaillé (5 à 300 caractères) est obligatoire.',
      );
    }
    return null;
  }
  if (typeof reason !== 'string' || reason.trim().length < 5 || reason.trim().length > 300) {
    throw new AppError(
      400,
      'VALIDATION_ERROR',
      'Le motif doit contenir entre 5 et 300 caractères.',
    );
  }
  return reason.trim();
}

async function revokeUserSessionsAndLinks(env: EnvBindings, userId: string): Promise<void> {
  await env.DB.batch([
    env.DB.prepare(
      `UPDATE refresh_tokens
       SET revoked_at = COALESCE(revoked_at, datetime('now'))
       WHERE user_id = ? AND revoked_at IS NULL`,
    ).bind(userId),
    env.DB.prepare(
      `UPDATE reader_temp_links
       SET revoked_at = COALESCE(revoked_at, datetime('now')),
           revoked_reason = COALESCE(revoked_reason, 'user_suspended')
       WHERE user_id = ? AND revoked_at IS NULL`,
    ).bind(userId),
    env.DB.prepare(
      `UPDATE courier_profiles
       SET is_online = 0, updated_at = datetime('now')
       WHERE user_id = ?`,
    ).bind(userId),
  ]);
}

export function createAdminUsersRoutes(options: AdminUsersRoutesOptions = {}) {
  const routes = new Hono<AppContext>();

  routes.use('*', requireAdminAuth);

  routes.get('/', requireAdminPermission('users:view'), async (c) => {
    const rawStatus = c.req.query('status')?.trim().toLowerCase() || '';
    if (rawStatus && !VALID_USER_STATUSES.has(rawStatus as UserAccountStatus)) {
      throw new AppError(
        400,
        'VALIDATION_ERROR',
        'Statut invalide (active, suspended ou deleted).',
      );
    }

    const rawRole = c.req.query('role')?.trim().toLowerCase() || '';
    if (rawRole && !VALID_ROLE_FILTERS.has(rawRole)) {
      throw new AppError(
        400,
        'VALIDATION_ERROR',
        'Rôle invalide (client, seller, courier ou admin).',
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
      conditions.push('u.status = ?');
      bindings.push(rawStatus);
    }
    if (rawRole) {
      conditions.push('u.roles_json LIKE ?');
      bindings.push(`%"${rawRole}"%`);
    }
    if (rawQ) {
      const pattern = `%${escapeSqlLike(rawQ)}%`;
      conditions.push(
        "(LOWER(u.full_name) LIKE LOWER(?) ESCAPE '\\' OR LOWER(COALESCE(u.email, '')) LIKE LOWER(?) ESCAPE '\\' OR LOWER(COALESCE(u.phone, '')) LIKE LOWER(?) ESCAPE '\\' OR LOWER(u.id) LIKE LOWER(?) ESCAPE '\\')",
      );
      bindings.push(pattern, pattern, pattern, pattern);
    }

    const whereSql = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';

    const [countRow, rowsRes, statusCountsRes, roleRowsRes] = await Promise.all([
      c.env.DB.prepare(`SELECT COUNT(*) AS total FROM users u ${whereSql}`)
        .bind(...bindings)
        .first<{ total: number }>(),
      c.env.DB.prepare(
        `${ADMIN_USER_SELECT_SQL}
         ${whereSql}
         ORDER BY u.created_at DESC
         LIMIT ? OFFSET ?`,
      )
        .bind(...bindings, limit, offset)
        .all<AdminUserListRow>(),
      c.env.DB.prepare('SELECT status, COUNT(*) AS cnt FROM users GROUP BY status').all<{
        status: string;
        cnt: number;
      }>(),
      c.env.DB.prepare('SELECT roles_json FROM users').all<{ roles_json: string }>(),
    ]);

    const countsByStatus: Record<UserAccountStatus, number> = {
      active: 0,
      suspended: 0,
      deleted: 0,
    };
    for (const row of statusCountsRes.results) {
      if (row.status in countsByStatus) {
        countsByStatus[row.status as UserAccountStatus] = row.cnt;
      }
    }

    const countsByRole = { client: 0, seller: 0, courier: 0, admin: 0 };
    for (const row of roleRowsRes.results) {
      const roles = parseUserRoles(row.roles_json);
      if (roles.includes('client')) countsByRole.client += 1;
      if (roles.includes('seller')) countsByRole.seller += 1;
      if (roles.includes('courier')) countsByRole.courier += 1;
      if (roles.includes('admin')) countsByRole.admin += 1;
    }

    return c.json({
      users: rowsRes.results.map(formatAdminUser),
      total: countRow?.total ?? 0,
      limit,
      offset,
      countsByStatus,
      countsByRole,
    });
  });

  routes.get('/:id', requireAdminPermission('users:view'), async (c) => {
    const userId = c.req.param('id').trim();
    const row = await c.env.DB.prepare(`${ADMIN_USER_SELECT_SQL} WHERE u.id = ? LIMIT 1`)
      .bind(userId)
      .first<AdminUserListRow>();

    if (!row) {
      throw new AppError(404, 'USER_NOT_FOUND', 'Utilisateur introuvable.');
    }

    const [activeSessionsRow, pendingRequestsRow, recentOrdersRes] = await Promise.all([
      c.env.DB.prepare(
        `SELECT COUNT(DISTINCT token_family) AS cnt
         FROM refresh_tokens
         WHERE user_id = ? AND revoked_at IS NULL AND expires_at > datetime('now')`,
      )
        .bind(userId)
        .first<{ cnt: number }>(),
      c.env.DB.prepare(
        `SELECT COUNT(*) AS cnt
         FROM role_requests
         WHERE user_id = ? AND status = 'pending'`,
      )
        .bind(userId)
        .first<{ cnt: number }>(),
      c.env.DB.prepare(
        `SELECT o.id, o.status, o.total_amount, o.currency, o.created_at, d.title AS document_title
         FROM orders o
         LEFT JOIN documents d ON d.id = o.document_id
         WHERE o.buyer_id = ? OR o.seller_id = ?
         ORDER BY o.created_at DESC
         LIMIT 5`,
      )
        .bind(userId, userId)
        .all<{
          id: string;
          status: string;
          total_amount: number;
          currency: string;
          created_at: string;
          document_title: string | null;
        }>(),
    ]);

    return c.json({
      user: formatAdminUser(row),
      activity: {
        activeDevicesCount: activeSessionsRow?.cnt ?? 0,
        pendingRoleRequestsCount: pendingRequestsRow?.cnt ?? 0,
        recentOrders: recentOrdersRes.results.map((o) => ({
          id: o.id,
          status: o.status,
          totalAmount: o.total_amount,
          currency: o.currency,
          documentTitle: o.document_title ?? 'Document physique',
          createdAt: o.created_at,
        })),
      },
    });
  });

  routes.post(
    '/:id/suspend',
    requireAdminPermission('users:manage'),
    requireRecentAdminReauth(),
    async (c) => {
      const adminUser = c.get('adminUser')!;
      const userId = c.req.param('id').trim();
      const reason = (await parseReasonFromBody(c.req.raw, true))!;

      if (userId === adminUser.id) {
        throw new AppError(
          400,
          'CANNOT_SUSPEND_SELF',
          'Vous ne pouvez pas suspendre votre propre compte administrateur.',
        );
      }

      const target = await c.env.DB.prepare(`${ADMIN_USER_SELECT_SQL} WHERE u.id = ? LIMIT 1`)
        .bind(userId)
        .first<AdminUserListRow>();

      if (!target) {
        throw new AppError(404, 'USER_NOT_FOUND', 'Utilisateur introuvable.');
      }

      const targetRoles = parseUserRoles(target.roles_json);
      if (targetRoles.includes('admin')) {
        throw new AppError(
          403,
          'ADMIN_ACCOUNT_PROTECTED',
          'La gestion des comptes administrateurs relève de la gestion d’équipe dédiée.',
        );
      }

      if (target.status === 'suspended') {
        throw new AppError(409, 'USER_ALREADY_SUSPENDED', 'Ce compte est déjà suspendu.');
      }
      if (target.status === 'deleted') {
        throw new AppError(409, 'USER_DELETED', 'Ce compte a été supprimé.');
      }

      await c.env.DB.prepare(
        `UPDATE users
         SET status = 'suspended',
             updated_at = datetime('now')
         WHERE id = ?`,
      )
        .bind(userId)
        .run();

      await revokeUserSessionsAndLinks(c.env, userId);

      const ipAddress = c.req.header('cf-connecting-ip') || c.req.header('x-forwarded-for') || null;
      await Promise.all([
        dispatchUserNotification(c.env, {
          userId,
          title: 'Compte NRISA suspendu',
          body: `Votre compte NRISA a été suspendu par l’administration. Motif : ${reason}`,
          channel: 'push',
          phone: target.phone,
          sendSms: Boolean(target.phone),
          smsProvider: options.smsProvider,
        }),
        recordAdminAuditLog(c.env.DB, {
          adminId: adminUser.id,
          action: 'USER_SUSPENDED',
          targetType: 'user',
          targetId: userId,
          details: {
            reason,
            targetRoles,
            ...(ipAddress ? { ipAddress } : {}),
          },
        }),
        recordSecurityEvent(c.env.DB, {
          userId,
          eventType: 'account_suspended_by_admin',
          ipAddress,
          deviceInfo: null,
          details: { adminId: adminUser.id, reason },
        }),
      ]);

      const updated = await c.env.DB.prepare(`${ADMIN_USER_SELECT_SQL} WHERE u.id = ? LIMIT 1`)
        .bind(userId)
        .first<AdminUserListRow>();

      return c.json({ user: formatAdminUser(updated!) });
    },
  );

  routes.post(
    '/:id/reactivate',
    requireAdminPermission('users:manage'),
    requireRecentAdminReauth(),
    async (c) => {
      const adminUser = c.get('adminUser')!;
      const userId = c.req.param('id').trim();
      const reason = await parseReasonFromBody(c.req.raw, false);

      const target = await c.env.DB.prepare(`${ADMIN_USER_SELECT_SQL} WHERE u.id = ? LIMIT 1`)
        .bind(userId)
        .first<AdminUserListRow>();

      if (!target) {
        throw new AppError(404, 'USER_NOT_FOUND', 'Utilisateur introuvable.');
      }

      if (target.status === 'active') {
        throw new AppError(409, 'USER_ALREADY_ACTIVE', 'Ce compte est déjà actif.');
      }
      if (target.status === 'deleted') {
        throw new AppError(409, 'USER_DELETED', 'Un compte supprimé ne peut pas être réactivé.');
      }

      await c.env.DB.prepare(
        `UPDATE users
         SET status = 'active',
             failed_login_attempts = 0,
             locked_until = NULL,
             updated_at = datetime('now')
         WHERE id = ?`,
      )
        .bind(userId)
        .run();

      const ipAddress = c.req.header('cf-connecting-ip') || c.req.header('x-forwarded-for') || null;
      await Promise.all([
        dispatchUserNotification(c.env, {
          userId,
          title: 'Compte NRISA réactivé',
          body: reason
            ? `Votre compte NRISA a été réactivé (${reason}). Vous pouvez à nouveau vous connecter.`
            : 'Votre compte NRISA a été réactivé. Vous pouvez à nouveau vous connecter.',
          channel: 'push',
          phone: target.phone,
          sendSms: Boolean(target.phone),
          smsProvider: options.smsProvider,
        }),
        recordAdminAuditLog(c.env.DB, {
          adminId: adminUser.id,
          action: 'USER_REACTIVATED',
          targetType: 'user',
          targetId: userId,
          details: {
            ...(reason ? { reason } : {}),
            ...(ipAddress ? { ipAddress } : {}),
          },
        }),
        recordSecurityEvent(c.env.DB, {
          userId,
          eventType: 'account_reactivated_by_admin',
          ipAddress,
          deviceInfo: null,
          details: { adminId: adminUser.id, ...(reason ? { reason } : {}) },
        }),
      ]);

      const updated = await c.env.DB.prepare(`${ADMIN_USER_SELECT_SQL} WHERE u.id = ? LIMIT 1`)
        .bind(userId)
        .first<AdminUserListRow>();

      return c.json({ user: formatAdminUser(updated!) });
    },
  );

  routes.post(
    '/:id/roles',
    requireAdminPermission('users:manage'),
    requireRecentAdminReauth(),
    async (c) => {
      const adminUser = c.get('adminUser')!;
      const userId = c.req.param('id').trim();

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
      if (!Array.isArray(body.roles)) {
        throw new AppError(400, 'VALIDATION_ERROR', 'Le champ roles doit être une liste.');
      }

      const allowedAssignable = new Set(['client', 'seller', 'courier']);
      const nextRolesSet = new Set<string>(['client']);
      for (const item of body.roles) {
        if (typeof item !== 'string' || !allowedAssignable.has(item)) {
          throw new AppError(
            400,
            'VALIDATION_ERROR',
            'Seuls les rôles client, seller et courier peuvent être attribués sur un compte utilisateur.',
          );
        }
        nextRolesSet.add(item);
      }

      const reason =
        typeof body.reason === 'string' && body.reason.trim().length > 0
          ? body.reason.trim()
          : null;
      if (reason && (reason.length < 3 || reason.length > 300)) {
        throw new AppError(400, 'VALIDATION_ERROR', 'Le motif doit contenir entre 3 et 300 caractères.');
      }

      const target = await c.env.DB.prepare(`${ADMIN_USER_SELECT_SQL} WHERE u.id = ? LIMIT 1`)
        .bind(userId)
        .first<AdminUserListRow>();

      if (!target) {
        throw new AppError(404, 'USER_NOT_FOUND', 'Utilisateur introuvable.');
      }

      const currentRoles = parseUserRoles(target.roles_json);
      if (currentRoles.includes('admin')) {
        throw new AppError(
          403,
          'ADMIN_ACCOUNT_PROTECTED',
          'Impossible de modifier les rôles d’un compte administrateur depuis cet écran.',
        );
      }

      const nextRoles = Array.from(nextRolesSet);
      await c.env.DB.prepare(
        `UPDATE users
         SET roles_json = ?,
             updated_at = datetime('now')
         WHERE id = ?`,
      )
        .bind(JSON.stringify(nextRoles), userId)
        .run();

      // Si le rôle livreur est retiré, repasser le profil livreur hors ligne
      if (currentRoles.includes('courier') && !nextRoles.includes('courier')) {
        await c.env.DB.prepare(
          `UPDATE courier_profiles SET is_online = 0, updated_at = datetime('now') WHERE user_id = ?`,
        )
          .bind(userId)
          .run();
      }

      const ipAddress = c.req.header('cf-connecting-ip') || c.req.header('x-forwarded-for') || null;
      await Promise.all([
        dispatchUserNotification(c.env, {
          userId,
          title: 'Mise à jour de vos rôles NRISA',
          body: `Vos rôles actifs sur NRISA ont été mis à jour : ${nextRoles.join(', ')}.`,
          channel: 'in_app',
        }),
        recordAdminAuditLog(c.env.DB, {
          adminId: adminUser.id,
          action: 'USER_ROLES_UPDATED',
          targetType: 'user',
          targetId: userId,
          details: {
            previousRoles: currentRoles,
            nextRoles,
            ...(reason ? { reason } : {}),
            ...(ipAddress ? { ipAddress } : {}),
          },
        }),
        recordSecurityEvent(c.env.DB, {
          userId,
          eventType: 'user_roles_updated_by_admin',
          ipAddress,
          deviceInfo: null,
          details: { adminId: adminUser.id, previousRoles: currentRoles, nextRoles },
        }),
      ]);

      const updated = await c.env.DB.prepare(`${ADMIN_USER_SELECT_SQL} WHERE u.id = ? LIMIT 1`)
        .bind(userId)
        .first<AdminUserListRow>();

      return c.json({ user: formatAdminUser(updated!) });
    },
  );

  return routes;
}
