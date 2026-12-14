import { Hono } from 'hono';
import type { AppContext } from '../types/env';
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

interface SecurityLogDbRow {
  id: string;
  user_id: string | null;
  user_email: string | null;
  user_phone: string | null;
  user_full_name: string | null;
  event_type: string;
  ip_address: string | null;
  device_info: string | null;
  details_json: string;
  created_at: string;
}

const VALID_EVENT_TYPE_REGEX = /^[a-z0-9_]{2,80}$/;
const VALID_USER_ID_REGEX = /^[a-zA-Z0-9_-]{1,80}$/;

function buildSecurityLogWhereClause(params: {
  eventType?: string;
  userId?: string;
  from?: string;
  to?: string;
}): { whereSql: string; bindings: unknown[] } {
  const conditions: string[] = [];
  const bindings: unknown[] = [];

  if (params.eventType && params.eventType.trim()) {
    const cleanType = params.eventType.trim();
    if (!VALID_EVENT_TYPE_REGEX.test(cleanType)) {
      throw new AppError(400, 'VALIDATION_ERROR', "Filtre type d'événement invalide.");
    }
    conditions.push('sl.event_type = ?');
    bindings.push(cleanType);
  }

  if (params.userId && params.userId.trim()) {
    const cleanUserId = params.userId.trim();
    if (!VALID_USER_ID_REGEX.test(cleanUserId)) {
      throw new AppError(400, 'VALIDATION_ERROR', 'Filtre identifiant utilisateur invalide.');
    }
    conditions.push('sl.user_id = ?');
    bindings.push(cleanUserId);
  }

  const fromIso = parseIsoFilter(params.from, 'from');
  if (fromIso) {
    conditions.push('sl.created_at >= ?');
    bindings.push(fromIso);
  }

  const toIso = parseIsoFilter(params.to, 'to');
  if (toIso) {
    conditions.push('sl.created_at <= ?');
    bindings.push(toIso);
  }

  const whereSql = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
  return { whereSql, bindings };
}

export function createAdminSecurityRoutes() {
  const routes = new Hono<AppContext>();

  routes.use('*', requireAdminAuth);
  routes.use('*', requireAdminPermission('security_logs:view'));

  routes.get('/', async (c) => {
    const limit = parseBoundedInt(c.req.query('limit'), 30, 1, 100);
    const offset = parseBoundedInt(c.req.query('offset'), 0, 0, 10_000);

    const { whereSql, bindings } = buildSecurityLogWhereClause({
      eventType: c.req.query('eventType'),
      userId: c.req.query('userId'),
      from: c.req.query('from'),
      to: c.req.query('to'),
    });

    const countRow = await c.env.DB.prepare(
      `SELECT COUNT(*) AS total FROM security_logs sl ${whereSql}`,
    )
      .bind(...bindings)
      .first<{ total: number }>();

    const rows = await c.env.DB.prepare(
      `SELECT
         sl.id,
         sl.user_id,
         u.email AS user_email,
         u.phone AS user_phone,
         u.full_name AS user_full_name,
         sl.event_type,
         sl.ip_address,
         sl.device_info,
         sl.details_json,
         sl.created_at
       FROM security_logs sl
       LEFT JOIN users u ON u.id = sl.user_id
       ${whereSql}
       ORDER BY sl.created_at DESC, sl.rowid DESC
       LIMIT ? OFFSET ?`,
    )
      .bind(...bindings, limit, offset)
      .all<SecurityLogDbRow>();

    const since24h = new Date(Date.now() - 24 * 60 * 60 * 1000)
      .toISOString()
      .replace('T', ' ')
      .slice(0, 19);

    const summaryRows = await c.env.DB.prepare(
      `SELECT event_type, COUNT(*) AS count
       FROM security_logs
       WHERE created_at >= ?
       GROUP BY event_type`,
    )
      .bind(since24h)
      .all<{ event_type: string; count: number }>();

    const countsByType: Record<string, number> = {};
    for (const r of summaryRows.results) {
      countsByType[r.event_type] = r.count;
    }

    const distinctTypesRes = await c.env.DB.prepare(
      'SELECT DISTINCT event_type FROM security_logs ORDER BY event_type ASC LIMIT 100',
    ).all<{ event_type: string }>();

    return c.json({
      logs: rows.results.map((r) => ({
        id: r.id,
        userId: r.user_id,
        userEmail: r.user_email,
        userPhone: r.user_phone,
        userFullName: r.user_full_name,
        eventType: r.event_type,
        ipAddress: r.ip_address,
        deviceInfo: r.device_info,
        details: safeParseJsonObject(r.details_json),
        createdAt: r.created_at,
      })),
      total: countRow?.total ?? 0,
      limit,
      offset,
      eventTypes: distinctTypesRes.results.map((r) => r.event_type),
      summary24h: {
        loginSuccess:
          (countsByType.login_success ?? 0) + (countsByType.admin_login_success ?? 0),
        loginFailures:
          (countsByType.login_failed_bad_password ?? 0) +
          (countsByType.login_failed_unknown_identifier ?? 0) +
          (countsByType.admin_login_failed_bad_password ?? 0) +
          (countsByType.admin_login_failed_unknown ?? 0) +
          (countsByType.admin_mfa_failed ?? 0),
        rateLimited: countsByType.rate_limit_triggered ?? 0,
        tokenReuseAlerts: countsByType.refresh_token_reuse_detected ?? 0,
        compromisedDevices: countsByType.device_integrity_compromised ?? 0,
      },
    });
  });

  routes.get('/export', requireRecentAdminReauth(), async (c) => {
    const adminUser = c.get('adminUser')!;
    const format = (c.req.query('format') ?? 'csv').toLowerCase();
    if (format !== 'csv' && format !== 'json') {
      throw new AppError(400, 'VALIDATION_ERROR', "Format d'export non pris en charge (csv ou json).");
    }

    const { whereSql, bindings } = buildSecurityLogWhereClause({
      eventType: c.req.query('eventType'),
      userId: c.req.query('userId'),
      from: c.req.query('from'),
      to: c.req.query('to'),
    });

    const rows = await c.env.DB.prepare(
      `SELECT
         sl.id,
         sl.user_id,
         u.email AS user_email,
         u.phone AS user_phone,
         u.full_name AS user_full_name,
         sl.event_type,
         sl.ip_address,
         sl.device_info,
         sl.details_json,
         sl.created_at
       FROM security_logs sl
       LEFT JOIN users u ON u.id = sl.user_id
       ${whereSql}
       ORDER BY sl.created_at DESC, sl.rowid DESC
       LIMIT 1000`,
    )
      .bind(...bindings)
      .all<SecurityLogDbRow>();

    await recordAdminAuditLog(c.env.DB, {
      adminId: adminUser.id,
      action: 'security_logs_exported',
      targetType: 'security_logs',
      targetId: 'export',
      details: { format, count: rows.results.length },
    });

    if (format === 'json') {
      return c.json({
        exportedAt: new Date().toISOString(),
        count: rows.results.length,
        logs: rows.results.map((r) => ({
          id: r.id,
          userId: r.user_id,
          userEmail: r.user_email,
          userPhone: r.user_phone,
          userFullName: r.user_full_name,
          eventType: r.event_type,
          ipAddress: r.ip_address,
          deviceInfo: r.device_info,
          details: safeParseJsonObject(r.details_json),
          createdAt: r.created_at,
        })),
      });
    }

    const header = ['id', 'created_at', 'event_type', 'user_id', 'user_email', 'ip_address', 'device_info', 'details'].join(',');
    const lines = rows.results.map((r) =>
      [
        escapeCsvCell(r.id),
        escapeCsvCell(r.created_at),
        escapeCsvCell(r.event_type),
        escapeCsvCell(r.user_id ?? ''),
        escapeCsvCell(r.user_email ?? ''),
        escapeCsvCell(r.ip_address ?? ''),
        escapeCsvCell(r.device_info ?? ''),
        escapeCsvCell(r.details_json),
      ].join(','),
    );

    const csv = [header, ...lines].join('\n');
    return new Response(csv, {
      status: 200,
      headers: {
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': 'attachment; filename="nrisa-security-logs.csv"',
      },
    });
  });

  return routes;
}
