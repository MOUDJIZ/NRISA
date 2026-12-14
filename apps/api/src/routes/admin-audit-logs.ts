import { Hono } from 'hono';
import type { AdminInternalRole, AppContext } from '../types/env';
import { AppError } from '../lib/errors';
import {
  escapeCsvCell,
  parseBoundedInt,
  parseIsoFilter,
  recordAdminAuditLog,
  safeParseJsonObject,
} from '../lib/admin-audit';
import {
  requireAdminAuth,
  requireAdminPermission,
  requireRecentAdminReauth,
} from '../middleware/auth';

interface AdminAuditLogDbRow {
  id: string;
  admin_id: string;
  admin_email: string | null;
  admin_full_name: string | null;
  admin_internal_role: AdminInternalRole | null;
  action: string;
  target_type: string;
  target_id: string;
  details_json: string;
  created_at: string;
}

const VALID_IDENTIFIER_REGEX = /^[a-zA-Z0-9_.:-]{1,80}$/;

function validateSlugFilter(raw: string | undefined, label: string): string | null {
  if (!raw || !raw.trim()) return null;
  const clean = raw.trim();
  if (!VALID_IDENTIFIER_REGEX.test(clean)) {
    throw new AppError(400, 'VALIDATION_ERROR', `Filtre ${label} invalide.`);
  }
  return clean;
}

function buildAuditLogWhereClause(params: {
  action?: string;
  targetType?: string;
  adminId?: string;
  from?: string;
  to?: string;
}): { whereSql: string; bindings: unknown[] } {
  const conditions: string[] = [];
  const bindings: unknown[] = [];

  const action = validateSlugFilter(params.action, 'action');
  if (action) {
    conditions.push('aal.action = ?');
    bindings.push(action);
  }

  const targetType = validateSlugFilter(params.targetType, 'type de cible');
  if (targetType) {
    conditions.push('aal.target_type = ?');
    bindings.push(targetType);
  }

  const adminId = validateSlugFilter(params.adminId, 'administrateur');
  if (adminId) {
    conditions.push('aal.admin_id = ?');
    bindings.push(adminId);
  }

  const fromIso = parseIsoFilter(params.from, 'from');
  if (fromIso) {
    conditions.push('aal.created_at >= ?');
    bindings.push(fromIso);
  }

  const toIso = parseIsoFilter(params.to, 'to');
  if (toIso) {
    conditions.push('aal.created_at <= ?');
    bindings.push(toIso);
  }

  const whereSql = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
  return { whereSql, bindings };
}

function formatAuditLogRow(row: AdminAuditLogDbRow) {
  return {
    id: row.id,
    adminId: row.admin_id,
    adminEmail: row.admin_email,
    adminFullName: row.admin_full_name,
    adminInternalRole: row.admin_internal_role,
    action: row.action,
    targetType: row.target_type,
    targetId: row.target_id,
    details: safeParseJsonObject(row.details_json),
    createdAt: row.created_at,
  };
}

function buildAuditSelectQuery(whereSql: string, limitClauseSql: string): string {
  return `SELECT
     aal.id,
     aal.admin_id,
     u.email AS admin_email,
     u.full_name AS admin_full_name,
     u.admin_internal_role AS admin_internal_role,
     aal.action,
     aal.target_type,
     aal.target_id,
     aal.details_json,
     aal.created_at
   FROM admin_audit_logs aal
   LEFT JOIN users u ON u.id = aal.admin_id
   ${whereSql}
   ORDER BY aal.created_at DESC, aal.rowid DESC
   ${limitClauseSql}`;
}

export function createAdminAuditLogsRoutes() {
  const routes = new Hono<AppContext>();

  routes.use('*', requireAdminAuth);
  routes.use('*', requireAdminPermission('audit_logs:view'));

  routes.get('/', async (c) => {
    const limit = parseBoundedInt(c.req.query('limit'), 30, 1, 100);
    const offset = parseBoundedInt(c.req.query('offset'), 0, 0, 10_000);

    const { whereSql, bindings } = buildAuditLogWhereClause({
      action: c.req.query('action'),
      targetType: c.req.query('targetType'),
      adminId: c.req.query('adminId'),
      from: c.req.query('from'),
      to: c.req.query('to'),
    });

    const countRow = await c.env.DB.prepare(
      `SELECT COUNT(*) AS total FROM admin_audit_logs aal ${whereSql}`,
    )
      .bind(...bindings)
      .first<{ total: number }>();

    const rows = await c.env.DB.prepare(buildAuditSelectQuery(whereSql, 'LIMIT ? OFFSET ?'))
      .bind(...bindings, limit, offset)
      .all<AdminAuditLogDbRow>();

    const since24h = new Date(Date.now() - 24 * 60 * 60 * 1000)
      .toISOString()
      .replace('T', ' ')
      .slice(0, 19);

    const summaryRows = await c.env.DB.prepare(
      `SELECT action, COUNT(*) AS count
       FROM admin_audit_logs
       WHERE created_at >= ?
       GROUP BY action`,
    )
      .bind(since24h)
      .all<{ action: string; count: number }>();

    const countsByAction: Record<string, number> = {};
    let totalActions = 0;
    for (const r of summaryRows.results) {
      countsByAction[r.action] = r.count;
      totalActions += r.count;
    }

    const [distinctActionsRes, distinctTargetsRes] = await Promise.all([
      c.env.DB.prepare(
        'SELECT DISTINCT action FROM admin_audit_logs ORDER BY action ASC LIMIT 100',
      ).all<{ action: string }>(),
      c.env.DB.prepare(
        'SELECT DISTINCT target_type FROM admin_audit_logs ORDER BY target_type ASC LIMIT 100',
      ).all<{ target_type: string }>(),
    ]);

    return c.json({
      logs: rows.results.map(formatAuditLogRow),
      total: countRow?.total ?? 0,
      limit,
      offset,
      actions: distinctActionsRes.results.map((r) => r.action),
      targetTypes: distinctTargetsRes.results.map((r) => r.target_type),
      summary24h: {
        totalActions,
        roleRequestActions:
          (countsByAction.role_request_approved ?? 0) +
          (countsByAction.role_request_rejected ?? 0) +
          (countsByAction.role_request_suspended ?? 0),
        kycAttachmentViews: countsByAction.role_request_attachment_viewed ?? 0,
        settingChanges:
          (countsByAction.setting_updated ?? 0) +
          (countsByAction.setting_reset_to_default ?? 0) +
          (countsByAction.setting_rolled_back ?? 0),
        exports:
          (countsByAction.security_logs_exported ?? 0) +
          (countsByAction.audit_logs_exported ?? 0),
      },
    });
  });

  routes.get('/export', requireRecentAdminReauth(), async (c) => {
    const adminUser = c.get('adminUser')!;
    const format = (c.req.query('format') ?? 'csv').toLowerCase();
    if (format !== 'csv' && format !== 'json') {
      throw new AppError(400, 'VALIDATION_ERROR', "Format d'export non pris en charge (csv ou json).");
    }

    const { whereSql, bindings } = buildAuditLogWhereClause({
      action: c.req.query('action'),
      targetType: c.req.query('targetType'),
      adminId: c.req.query('adminId'),
      from: c.req.query('from'),
      to: c.req.query('to'),
    });

    const rows = await c.env.DB.prepare(buildAuditSelectQuery(whereSql, 'LIMIT 1000'))
      .bind(...bindings)
      .all<AdminAuditLogDbRow>();

    await recordAdminAuditLog(c.env.DB, {
      adminId: adminUser.id,
      action: 'audit_logs_exported',
      targetType: 'admin_audit_logs',
      targetId: 'export',
      details: { format, count: rows.results.length },
    });

    if (format === 'json') {
      return c.json({
        exportedAt: new Date().toISOString(),
        count: rows.results.length,
        logs: rows.results.map(formatAuditLogRow),
      });
    }

    const header = [
      'id',
      'created_at',
      'admin_id',
      'admin_email',
      'admin_role',
      'action',
      'target_type',
      'target_id',
      'details',
    ].join(',');
    const lines = rows.results.map((r) =>
      [
        escapeCsvCell(r.id),
        escapeCsvCell(r.created_at),
        escapeCsvCell(r.admin_id),
        escapeCsvCell(r.admin_email ?? ''),
        escapeCsvCell(r.admin_internal_role ?? ''),
        escapeCsvCell(r.action),
        escapeCsvCell(r.target_type),
        escapeCsvCell(r.target_id),
        escapeCsvCell(r.details_json),
      ].join(','),
    );

    return new Response([header, ...lines].join('\n'), {
      status: 200,
      headers: {
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': 'attachment; filename="nrisa-admin-audit-logs.csv"',
      },
    });
  });

  return routes;
}
