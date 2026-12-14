import { Hono } from 'hono';
import type { AdminInternalRole, AppContext } from '../types/env';
import { recordAdminAuditLog } from '../lib/admin-audit';
import { hashPassword } from '../lib/crypto';
import { AppError } from '../lib/errors';
import { validatePasswordStrength } from '../lib/password-policy';
import {
  ADMIN_PERMISSION_METADATA,
  ADMIN_ROLE_PERMISSIONS,
  ALL_ADMIN_PERMISSIONS,
  isValidAdminPermission,
  parseAdminPermissionsOverride,
  resolveEffectiveAdminPermissions,
  type AdminPermission,
  type AdminPermissionsOverride,
} from '../lib/rbac';
import { recordSecurityEvent } from '../lib/security-alerts';
import {
  isValidAdminInternalRole,
  requireAdminAuth,
  requireAdminPermission,
  requireRecentAdminReauth,
} from '../middleware/auth';

interface AdminTeamRow {
  id: string;
  email: string | null;
  phone: string | null;
  full_name: string;
  admin_internal_role: AdminInternalRole;
  admin_permissions_override_json: string | null;
  status: 'active' | 'suspended' | 'deleted';
  totp_enabled: number;
  country_code: string;
  active_sessions_count: number;
  created_at: string;
  updated_at: string;
}

const ADMIN_TEAM_SELECT_SQL = `
  SELECT
    u.id,
    u.email,
    u.phone,
    u.full_name,
    u.admin_internal_role,
    u.admin_permissions_override_json,
    u.status,
    u.totp_enabled,
    u.country_code,
    COALESCE((
      SELECT COUNT(*)
      FROM admin_sessions s
      WHERE s.user_id = u.id AND s.revoked_at IS NULL AND s.expires_at > datetime('now')
    ), 0) AS active_sessions_count,
    u.created_at,
    u.updated_at
  FROM users u
  WHERE u.roles_json LIKE '%"admin"%' AND u.admin_internal_role IS NOT NULL
`;

function formatAdminMember(row: AdminTeamRow) {
  const override = parseAdminPermissionsOverride(row.admin_permissions_override_json);
  const effectivePermissions = resolveEffectiveAdminPermissions(row.admin_internal_role, override);
  return {
    id: row.id,
    email: row.email,
    phone: row.phone,
    fullName: row.full_name,
    internalRole: row.admin_internal_role,
    status: row.status,
    totpEnabled: row.totp_enabled === 1,
    countryCode: row.country_code,
    activeSessionsCount: row.active_sessions_count ?? 0,
    permissionsOverride: override,
    effectivePermissions,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function validatePermissionsOverrideInput(
  raw: unknown,
  internalRole: AdminInternalRole,
): AdminPermissionsOverride {
  if (raw === undefined || raw === null) {
    return { grant: [], revoke: [] };
  }
  if (typeof raw !== 'object' || Array.isArray(raw)) {
    throw new AppError(400, 'VALIDATION_ERROR', 'Le format de permissionsOverride est invalide.');
  }
  const obj = raw as Record<string, unknown>;
  const rawGrant = obj.grant === undefined ? [] : obj.grant;
  const rawRevoke = obj.revoke === undefined ? [] : obj.revoke;

  if (!Array.isArray(rawGrant) || !Array.isArray(rawRevoke)) {
    throw new AppError(400, 'VALIDATION_ERROR', 'grant et revoke doivent être des tableaux.');
  }

  const grant: AdminPermission[] = [];
  for (const item of rawGrant) {
    if (typeof item !== 'string' || !isValidAdminPermission(item)) {
      throw new AppError(400, 'VALIDATION_ERROR', `Permission inconnue : ${String(item)}.`);
    }
    if (!grant.includes(item)) grant.push(item);
  }

  const revoke: AdminPermission[] = [];
  for (const item of rawRevoke) {
    if (typeof item !== 'string' || !isValidAdminPermission(item)) {
      throw new AppError(400, 'VALIDATION_ERROR', `Permission inconnue : ${String(item)}.`);
    }
    if (grant.includes(item)) {
      throw new AppError(
        400,
        'VALIDATION_ERROR',
        `La permission « ${item} » ne peut pas être simultanément accordée et révoquée.`,
      );
    }
    if (internalRole === 'super_admin' && item === 'team:manage') {
      throw new AppError(
        400,
        'PROTECTED_PERMISSION',
        'La permission team:manage ne peut pas être retirée à un Super-admin.',
      );
    }
    if (!revoke.includes(item)) revoke.push(item);
  }

  return { grant, revoke };
}

async function countActiveSuperAdmins(db: D1Database, excludeUserId?: string): Promise<number> {
  const row = excludeUserId
    ? await db
        .prepare(
          `SELECT COUNT(*) AS cnt
           FROM users
           WHERE roles_json LIKE '%"admin"%'
             AND admin_internal_role = 'super_admin'
             AND status = 'active'
             AND id != ?`,
        )
        .bind(excludeUserId)
        .first<{ cnt: number }>()
    : await db
        .prepare(
          `SELECT COUNT(*) AS cnt
           FROM users
           WHERE roles_json LIKE '%"admin"%'
             AND admin_internal_role = 'super_admin'
             AND status = 'active'`,
        )
        .first<{ cnt: number }>();
  return row?.cnt ?? 0;
}

export function createAdminTeamRoutes() {
  const routes = new Hono<AppContext>();

  routes.use('*', requireAdminAuth, requireAdminPermission('team:manage'));

  routes.get('/permissions-matrix', (c) => {
    return c.json({
      permissions: ALL_ADMIN_PERMISSIONS.map((key) => ({
        key,
        label: ADMIN_PERMISSION_METADATA[key].label,
        domain: ADMIN_PERMISSION_METADATA[key].domain,
      })),
      roles: {
        super_admin: {
          label: 'Super-admin',
          description: 'Accès complet à tous les modules, paramètres et gestion d’équipe.',
          defaultPermissions: [...ADMIN_ROLE_PERMISSIONS.super_admin],
        },
        moderator: {
          label: 'Modérateur',
          description: 'Validation des demandes, modération des documents, litiges et diffusion.',
          defaultPermissions: [...ADMIN_ROLE_PERMISSIONS.moderator],
        },
        finance: {
          label: 'Finance',
          description: 'Retraits, remboursements, commissions, statistiques et rapports.',
          defaultPermissions: [...ADMIN_ROLE_PERMISSIONS.finance],
        },
      },
    });
  });

  routes.get('/', async (c) => {
    const rawRole = c.req.query('internalRole')?.trim().toLowerCase() || '';
    if (rawRole && !isValidAdminInternalRole(rawRole)) {
      throw new AppError(
        400,
        'VALIDATION_ERROR',
        'Rôle interne invalide (super_admin, moderator ou finance).',
      );
    }

    const res = rawRole
      ? await c.env.DB.prepare(
          `${ADMIN_TEAM_SELECT_SQL} AND u.admin_internal_role = ? ORDER BY u.created_at ASC`,
        )
          .bind(rawRole)
          .all<AdminTeamRow>()
      : await c.env.DB.prepare(`${ADMIN_TEAM_SELECT_SQL} ORDER BY u.created_at ASC`).all<AdminTeamRow>();

    const countsByRole = { super_admin: 0, moderator: 0, finance: 0 };
    for (const row of res.results) {
      countsByRole[row.admin_internal_role] += 1;
    }

    return c.json({
      members: res.results.map(formatAdminMember),
      total: res.results.length,
      countsByRole,
    });
  });

  routes.post('/', requireRecentAdminReauth(), async (c) => {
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

    const body = raw as Record<string, unknown>;
    const fullName = typeof body.fullName === 'string' ? body.fullName.trim() : '';
    const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
    const phone =
      typeof body.phone === 'string' && body.phone.trim().length > 0 ? body.phone.trim() : null;
    const password = typeof body.password === 'string' ? body.password : '';
    const internalRoleRaw = typeof body.internalRole === 'string' ? body.internalRole.trim() : '';

    if (fullName.length < 2 || fullName.length > 100) {
      throw new AppError(400, 'VALIDATION_ERROR', 'Le nom complet doit contenir entre 2 et 100 caractères.');
    }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      throw new AppError(400, 'VALIDATION_ERROR', 'Adresse e-mail professionnelle invalide.');
    }
    if (phone && !/^\+[1-9]\d{7,14}$/.test(phone)) {
      throw new AppError(400, 'VALIDATION_ERROR', 'Numéro de téléphone au format E.164 invalide.');
    }
    if (!isValidAdminInternalRole(internalRoleRaw)) {
      throw new AppError(
        400,
        'VALIDATION_ERROR',
        'Rôle interne invalide (super_admin, moderator ou finance).',
      );
    }

    const pwCheck = validatePasswordStrength(password);
    if (!pwCheck.valid) {
      throw new AppError(400, 'WEAK_PASSWORD', pwCheck.reason ?? 'Mot de passe trop faible.');
    }

    const override = validatePermissionsOverrideInput(body.permissionsOverride, internalRoleRaw);

    const existing = await c.env.DB.prepare(
      'SELECT id FROM users WHERE LOWER(email) = ? OR (? IS NOT NULL AND phone = ?) LIMIT 1',
    )
      .bind(email, phone, phone)
      .first<{ id: string }>();

    if (existing) {
      throw new AppError(
        409,
        'ADMIN_ALREADY_EXISTS',
        'Un compte avec cet e-mail ou ce numéro existe déjà.',
      );
    }

    const memberId = `adm_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`;
    const pwHash = await hashPassword(password);
    const overrideJson =
      override.grant.length > 0 || override.revoke.length > 0 ? JSON.stringify(override) : null;

    await c.env.DB.prepare(
      `INSERT INTO users (
         id, phone, email, password_hash, full_name, roles_json, admin_internal_role,
         admin_permissions_override_json, country_code, preferred_locale, status,
         phone_verified_at, totp_enabled, terms_accepted_at, terms_version
       )
       VALUES (?, ?, ?, ?, ?, '["client","admin"]', ?, ?, ?, 'fr', 'active', datetime('now'), 0, datetime('now'), '2026.1')`,
    )
      .bind(
        memberId,
        phone,
        email,
        pwHash,
        fullName,
        internalRoleRaw,
        overrideJson,
        c.env.DEFAULT_COUNTRY || 'BF',
      )
      .run();

    const ipAddress = c.req.header('cf-connecting-ip') || c.req.header('x-forwarded-for') || null;
    await Promise.all([
      recordAdminAuditLog(c.env.DB, {
        adminId: adminUser.id,
        action: 'ADMIN_TEAM_MEMBER_CREATED',
        targetType: 'admin_user',
        targetId: memberId,
        details: {
          email,
          internalRole: internalRoleRaw,
          permissionsOverride: override,
          ...(ipAddress ? { ipAddress } : {}),
        },
      }),
      recordSecurityEvent(c.env.DB, {
        userId: memberId,
        eventType: 'admin_account_created',
        ipAddress,
        deviceInfo: null,
        details: { createdBy: adminUser.id, internalRole: internalRoleRaw },
      }),
    ]);

    const created = await c.env.DB.prepare(`${ADMIN_TEAM_SELECT_SQL} AND u.id = ? LIMIT 1`)
      .bind(memberId)
      .first<AdminTeamRow>();

    return c.json({ member: formatAdminMember(created!) }, 201);
  });

  routes.patch('/:id/role', requireRecentAdminReauth(), async (c) => {
    const adminUser = c.get('adminUser')!;
    const memberId = c.req.param('id').trim();

    let raw: unknown;
    try {
      raw = await c.req.json();
    } catch {
      throw new AppError(400, 'INVALID_JSON', 'Corps JSON invalide.');
    }
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      throw new AppError(400, 'VALIDATION_ERROR', 'Corps de requête invalide.');
    }

    const nextRole =
      typeof (raw as Record<string, unknown>).internalRole === 'string'
        ? ((raw as Record<string, unknown>).internalRole as string).trim()
        : '';
    if (!isValidAdminInternalRole(nextRole)) {
      throw new AppError(
        400,
        'VALIDATION_ERROR',
        'Rôle interne invalide (super_admin, moderator ou finance).',
      );
    }

    const target = await c.env.DB.prepare(`${ADMIN_TEAM_SELECT_SQL} AND u.id = ? LIMIT 1`)
      .bind(memberId)
      .first<AdminTeamRow>();
    if (!target) {
      throw new AppError(404, 'ADMIN_NOT_FOUND', 'Membre de l’équipe admin introuvable.');
    }

    if (memberId === adminUser.id && nextRole !== 'super_admin') {
      throw new AppError(
        400,
        'CANNOT_DEMOTE_SELF',
        'Vous ne pouvez pas rétrograder votre propre compte Super-admin.',
      );
    }

    if (target.admin_internal_role === 'super_admin' && nextRole !== 'super_admin') {
      const otherSupers = await countActiveSuperAdmins(c.env.DB, memberId);
      if (otherSupers === 0) {
        throw new AppError(
          409,
          'LAST_SUPER_ADMIN_PROTECTED',
          'Impossible de rétrograder le dernier Super-admin actif de la plateforme.',
        );
      }
    }

    await c.env.DB.prepare(
      `UPDATE users
       SET admin_internal_role = ?,
           admin_permissions_override_json = NULL,
           updated_at = datetime('now')
       WHERE id = ?`,
    )
      .bind(nextRole, memberId)
      .run();

    // Révoquer les sessions actives si changement de rôle d'un autre membre
    if (memberId !== adminUser.id) {
      await c.env.DB.prepare(
        `UPDATE admin_sessions
         SET revoked_at = COALESCE(revoked_at, datetime('now'))
         WHERE user_id = ? AND revoked_at IS NULL`,
      )
        .bind(memberId)
        .run();
    }

    const ipAddress = c.req.header('cf-connecting-ip') || c.req.header('x-forwarded-for') || null;
    await Promise.all([
      recordAdminAuditLog(c.env.DB, {
        adminId: adminUser.id,
        action: 'ADMIN_TEAM_ROLE_UPDATED',
        targetType: 'admin_user',
        targetId: memberId,
        details: {
          previousRole: target.admin_internal_role,
          nextRole,
          ...(ipAddress ? { ipAddress } : {}),
        },
      }),
      recordSecurityEvent(c.env.DB, {
        userId: memberId,
        eventType: 'admin_internal_role_changed',
        ipAddress,
        deviceInfo: null,
        details: { adminId: adminUser.id, previousRole: target.admin_internal_role, nextRole },
      }),
    ]);

    const updated = await c.env.DB.prepare(`${ADMIN_TEAM_SELECT_SQL} AND u.id = ? LIMIT 1`)
      .bind(memberId)
      .first<AdminTeamRow>();

    return c.json({ member: formatAdminMember(updated!) });
  });

  routes.put('/:id/permissions', requireRecentAdminReauth(), async (c) => {
    const adminUser = c.get('adminUser')!;
    const memberId = c.req.param('id').trim();

    let raw: unknown;
    try {
      raw = await c.req.json();
    } catch {
      throw new AppError(400, 'INVALID_JSON', 'Corps JSON invalide.');
    }
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      throw new AppError(400, 'VALIDATION_ERROR', 'Corps de requête invalide.');
    }

    const target = await c.env.DB.prepare(`${ADMIN_TEAM_SELECT_SQL} AND u.id = ? LIMIT 1`)
      .bind(memberId)
      .first<AdminTeamRow>();
    if (!target) {
      throw new AppError(404, 'ADMIN_NOT_FOUND', 'Membre de l’équipe admin introuvable.');
    }

    const override = validatePermissionsOverrideInput(raw, target.admin_internal_role);
    const overrideJson =
      override.grant.length > 0 || override.revoke.length > 0 ? JSON.stringify(override) : null;

    await c.env.DB.prepare(
      `UPDATE users
       SET admin_permissions_override_json = ?,
           updated_at = datetime('now')
       WHERE id = ?`,
    )
      .bind(overrideJson, memberId)
      .run();

    const effectivePermissions = resolveEffectiveAdminPermissions(
      target.admin_internal_role,
      override,
    );

    const ipAddress = c.req.header('cf-connecting-ip') || c.req.header('x-forwarded-for') || null;
    await Promise.all([
      recordAdminAuditLog(c.env.DB, {
        adminId: adminUser.id,
        action: 'ADMIN_TEAM_PERMISSIONS_UPDATED',
        targetType: 'admin_user',
        targetId: memberId,
        details: {
          internalRole: target.admin_internal_role,
          grant: override.grant,
          revoke: override.revoke,
          effectiveCount: effectivePermissions.length,
          ...(ipAddress ? { ipAddress } : {}),
        },
      }),
      recordSecurityEvent(c.env.DB, {
        userId: memberId,
        eventType: 'admin_fine_permissions_changed',
        ipAddress,
        deviceInfo: null,
        details: { adminId: adminUser.id, grant: override.grant, revoke: override.revoke },
      }),
    ]);

    const updated = await c.env.DB.prepare(`${ADMIN_TEAM_SELECT_SQL} AND u.id = ? LIMIT 1`)
      .bind(memberId)
      .first<AdminTeamRow>();

    return c.json({ member: formatAdminMember(updated!) });
  });

  routes.post('/:id/status', requireRecentAdminReauth(), async (c) => {
    const adminUser = c.get('adminUser')!;
    const memberId = c.req.param('id').trim();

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
    const status = body.status === 'active' || body.status === 'suspended' ? body.status : null;
    if (!status) {
      throw new AppError(400, 'VALIDATION_ERROR', 'Statut invalide (active ou suspended).');
    }
    const reason = typeof body.reason === 'string' ? body.reason.trim() : '';
    if (status === 'suspended' && (reason.length < 5 || reason.length > 300)) {
      throw new AppError(
        400,
        'VALIDATION_ERROR',
        'Un motif de suspension (5 à 300 caractères) est obligatoire.',
      );
    }

    if (memberId === adminUser.id && status === 'suspended') {
      throw new AppError(
        400,
        'CANNOT_SUSPEND_SELF',
        'Vous ne pouvez pas suspendre votre propre compte administrateur.',
      );
    }

    const target = await c.env.DB.prepare(`${ADMIN_TEAM_SELECT_SQL} AND u.id = ? LIMIT 1`)
      .bind(memberId)
      .first<AdminTeamRow>();
    if (!target) {
      throw new AppError(404, 'ADMIN_NOT_FOUND', 'Membre de l’équipe admin introuvable.');
    }

    if (target.admin_internal_role === 'super_admin' && status === 'suspended') {
      const otherSupers = await countActiveSuperAdmins(c.env.DB, memberId);
      if (otherSupers === 0) {
        throw new AppError(
          409,
          'LAST_SUPER_ADMIN_PROTECTED',
          'Impossible de suspendre le dernier Super-admin actif de la plateforme.',
        );
      }
    }

    await c.env.DB.prepare(
      `UPDATE users
       SET status = ?,
           failed_login_attempts = CASE WHEN ? = 'active' THEN 0 ELSE failed_login_attempts END,
           locked_until = CASE WHEN ? = 'active' THEN NULL ELSE locked_until END,
           updated_at = datetime('now')
       WHERE id = ?`,
    )
      .bind(status, status, status, memberId)
      .run();

    if (status === 'suspended') {
      await c.env.DB.prepare(
        `UPDATE admin_sessions
         SET revoked_at = COALESCE(revoked_at, datetime('now'))
         WHERE user_id = ? AND revoked_at IS NULL`,
      )
        .bind(memberId)
        .run();
    }

    const ipAddress = c.req.header('cf-connecting-ip') || c.req.header('x-forwarded-for') || null;
    await Promise.all([
      recordAdminAuditLog(c.env.DB, {
        adminId: adminUser.id,
        action: status === 'suspended' ? 'ADMIN_TEAM_MEMBER_SUSPENDED' : 'ADMIN_TEAM_MEMBER_REACTIVATED',
        targetType: 'admin_user',
        targetId: memberId,
        details: {
          status,
          ...(reason ? { reason } : {}),
          ...(ipAddress ? { ipAddress } : {}),
        },
      }),
      recordSecurityEvent(c.env.DB, {
        userId: memberId,
        eventType: status === 'suspended' ? 'admin_account_suspended' : 'admin_account_reactivated',
        ipAddress,
        deviceInfo: null,
        details: { adminId: adminUser.id, ...(reason ? { reason } : {}) },
      }),
    ]);

    const updated = await c.env.DB.prepare(`${ADMIN_TEAM_SELECT_SQL} AND u.id = ? LIMIT 1`)
      .bind(memberId)
      .first<AdminTeamRow>();

    return c.json({ member: formatAdminMember(updated!) });
  });

  routes.post('/:id/reset-mfa', requireRecentAdminReauth(), async (c) => {
    const adminUser = c.get('adminUser')!;
    const memberId = c.req.param('id').trim();

    if (memberId === adminUser.id) {
      throw new AppError(
        400,
        'CANNOT_RESET_OWN_MFA',
        'Un autre Super-admin doit réinitialiser votre double authentification.',
      );
    }

    const target = await c.env.DB.prepare(`${ADMIN_TEAM_SELECT_SQL} AND u.id = ? LIMIT 1`)
      .bind(memberId)
      .first<AdminTeamRow>();
    if (!target) {
      throw new AppError(404, 'ADMIN_NOT_FOUND', 'Membre de l’équipe admin introuvable.');
    }

    await c.env.DB.batch([
      c.env.DB.prepare(
        `UPDATE users
         SET totp_enabled = 0,
             totp_secret_enc = NULL,
             totp_last_step = NULL,
             updated_at = datetime('now')
         WHERE id = ?`,
      ).bind(memberId),
      c.env.DB.prepare(
        `UPDATE admin_sessions
         SET revoked_at = COALESCE(revoked_at, datetime('now'))
         WHERE user_id = ? AND revoked_at IS NULL`,
      ).bind(memberId),
    ]);

    const ipAddress = c.req.header('cf-connecting-ip') || c.req.header('x-forwarded-for') || null;
    await Promise.all([
      recordAdminAuditLog(c.env.DB, {
        adminId: adminUser.id,
        action: 'ADMIN_TEAM_MFA_RESET',
        targetType: 'admin_user',
        targetId: memberId,
        details: { ...(ipAddress ? { ipAddress } : {}) },
      }),
      recordSecurityEvent(c.env.DB, {
        userId: memberId,
        eventType: 'admin_mfa_reset_by_super_admin',
        ipAddress,
        deviceInfo: null,
        details: { adminId: adminUser.id },
      }),
    ]);

    const updated = await c.env.DB.prepare(`${ADMIN_TEAM_SELECT_SQL} AND u.id = ? LIMIT 1`)
      .bind(memberId)
      .first<AdminTeamRow>();

    return c.json({ member: formatAdminMember(updated!) });
  });

  return routes;
}
