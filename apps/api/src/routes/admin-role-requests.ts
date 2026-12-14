import { Hono } from 'hono';
import type { AppContext, EnvBindings } from '../types/env';
import { AppError } from '../lib/errors';
import { parseBoundedInt, recordAdminAuditLog } from '../lib/admin-audit';
import {
  decryptAttachmentBytes,
  type StoredEncryptedAttachment,
} from '../lib/encrypted-attachments';
import { Logger } from '../lib/logger';
import { parseUserRoles } from '../lib/rbac';
import { recordSecurityEvent } from '../lib/security-alerts';
import { MockSmsProvider, type SmsProvider } from '../lib/sms';
import {
  requireAdminAuth,
  requireAdminPermission,
  requireRecentAdminReauth,
  resolveDocsEncryptionKey,
} from '../middleware/auth';

type RoleRequestStatus = 'pending' | 'approved' | 'rejected' | 'suspended';
type RequestedRole = 'seller' | 'courier';

interface AdminRoleRequestDbRow {
  id: string;
  user_id: string;
  user_email: string | null;
  user_phone: string | null;
  user_full_name: string;
  user_roles_json: string;
  requested_role: RequestedRole;
  payload_json: string;
  attachments_json: string;
  status: RoleRequestStatus;
  rejection_reason: string | null;
  reviewed_by: string | null;
  reviewed_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface AdminRoleRequestsRoutesOptions {
  smsProvider?: SmsProvider;
}

const VALID_STATUSES = new Set<RoleRequestStatus>(['pending', 'approved', 'rejected', 'suspended']);
const VALID_ROLES = new Set<RequestedRole>(['seller', 'courier']);

function resolveSmsProvider(env: EnvBindings, requestId: string, custom?: SmsProvider): SmsProvider {
  if (custom) return custom;
  return new MockSmsProvider(
    new Logger(env.APP_NAME || 'NRISA', env.ENVIRONMENT || 'development', requestId),
  );
}

function safeJsonParse<T>(raw: string, fallback: T): T {
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

async function parseReasonBody(req: Request): Promise<string> {
  let raw: unknown;
  try {
    raw = await req.json();
  } catch {
    throw new AppError(400, 'INVALID_JSON', 'Corps JSON invalide.');
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new AppError(400, 'VALIDATION_ERROR', 'Corps de requête invalide.');
  }
  const reason = (raw as Record<string, unknown>).reason;
  if (typeof reason !== 'string' || reason.trim().length < 5 || reason.trim().length > 500) {
    throw new AppError(
      400,
      'VALIDATION_ERROR',
      'Un motif détaillé (5 à 500 caractères) est obligatoire.',
    );
  }
  return reason.trim();
}

function formatAdminRoleRequest(row: AdminRoleRequestDbRow) {
  const attachments = safeJsonParse<StoredEncryptedAttachment[]>(row.attachments_json, []);
  return {
    id: row.id,
    userId: row.user_id,
    userEmail: row.user_email,
    userPhone: row.user_phone,
    userFullName: row.user_full_name,
    userRoles: parseUserRoles(row.user_roles_json),
    requestedRole: row.requested_role,
    status: row.status,
    rejectionReason: row.rejection_reason,
    payload: safeJsonParse<Record<string, unknown>>(row.payload_json, {}),
    attachments: attachments.map((att) => ({
      id: att.id,
      docType: att.docType,
      fileName: att.fileName,
      mimeType: att.mimeType,
      sizeBytes: att.sizeBytes,
      encrypted: att.encrypted,
      uploadedAt: att.uploadedAt,
    })),
    reviewedBy: row.reviewed_by,
    reviewedAt: row.reviewed_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function createAdminRoleRequestsRoutes(options: AdminRoleRequestsRoutesOptions = {}) {
  const routes = new Hono<AppContext>();

  routes.use('*', requireAdminAuth);
  routes.use('*', requireAdminPermission('role_requests:review'));

  routes.get('/', async (c) => {
    const statusFilter = c.req.query('status')?.trim();
    const roleFilter = c.req.query('role')?.trim();
    const limit = parseBoundedInt(c.req.query('limit'), 30, 1, 100);
    const offset = parseBoundedInt(c.req.query('offset'), 0, 0, 10_000);

    const conditions: string[] = [];
    const bindings: unknown[] = [];

    if (statusFilter) {
      if (!VALID_STATUSES.has(statusFilter as RoleRequestStatus)) {
        throw new AppError(400, 'VALIDATION_ERROR', 'Statut de demande invalide.');
      }
      conditions.push('rr.status = ?');
      bindings.push(statusFilter);
    }

    if (roleFilter) {
      if (!VALID_ROLES.has(roleFilter as RequestedRole)) {
        throw new AppError(400, 'VALIDATION_ERROR', 'Type de rôle demandé invalide.');
      }
      conditions.push('rr.requested_role = ?');
      bindings.push(roleFilter);
    }

    const whereSql = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';

    const countRow = await c.env.DB.prepare(
      `SELECT COUNT(*) AS total FROM role_requests rr ${whereSql}`,
    )
      .bind(...bindings)
      .first<{ total: number }>();

    const rows = await c.env.DB.prepare(
      `SELECT
         rr.id,
         rr.user_id,
         u.email AS user_email,
         u.phone AS user_phone,
         u.full_name AS user_full_name,
         u.roles_json AS user_roles_json,
         rr.requested_role,
         rr.payload_json,
         rr.attachments_json,
         rr.status,
         rr.rejection_reason,
         rr.reviewed_by,
         rr.reviewed_at,
         rr.created_at,
         rr.updated_at
       FROM role_requests rr
       INNER JOIN users u ON u.id = rr.user_id
       ${whereSql}
       ORDER BY
         CASE rr.status WHEN 'pending' THEN 0 ELSE 1 END ASC,
         rr.created_at DESC,
         rr.rowid DESC
       LIMIT ? OFFSET ?`,
    )
      .bind(...bindings, limit, offset)
      .all<AdminRoleRequestDbRow>();

    const statusCountsRows = await c.env.DB.prepare(
      'SELECT status, COUNT(*) AS count FROM role_requests GROUP BY status',
    ).all<{ status: RoleRequestStatus; count: number }>();

    const countsByStatus: Record<RoleRequestStatus, number> = {
      pending: 0,
      approved: 0,
      rejected: 0,
      suspended: 0,
    };
    for (const r of statusCountsRows.results) {
      countsByStatus[r.status] = r.count;
    }

    return c.json({
      requests: rows.results.map(formatAdminRoleRequest),
      total: countRow?.total ?? 0,
      limit,
      offset,
      countsByStatus,
    });
  });

  routes.get('/:id/attachments/:attachmentId', async (c) => {
    const adminUser = c.get('adminUser')!;
    const requestId = c.req.param('id');
    const attachmentId = c.req.param('attachmentId');

    const row = await c.env.DB.prepare(
      'SELECT id, user_id, attachments_json FROM role_requests WHERE id = ? LIMIT 1',
    )
      .bind(requestId)
      .first<{ id: string; user_id: string; attachments_json: string }>();

    if (!row) {
      throw new AppError(404, 'ROLE_REQUEST_NOT_FOUND', 'Demande introuvable.');
    }

    const attachments = safeJsonParse<StoredEncryptedAttachment[]>(row.attachments_json, []);
    const target = attachments.find((a) => a.id === attachmentId);
    if (!target) {
      throw new AppError(404, 'ATTACHMENT_NOT_FOUND', 'Pièce justificative introuvable.');
    }

    const obj = await c.env.DOCS_BUCKET.get(target.r2Key);
    if (!obj) {
      throw new AppError(404, 'ATTACHMENT_NOT_FOUND', 'Fichier justificatif introuvable dans R2.');
    }

    const encryptedBytes = new Uint8Array(await obj.arrayBuffer());
    const plainBytes = await decryptAttachmentBytes(
      encryptedBytes,
      resolveDocsEncryptionKey(c.env),
    );

    await recordAdminAuditLog(c.env.DB, {
      adminId: adminUser.id,
      action: 'role_request_attachment_viewed',
      targetType: 'role_request',
      targetId: requestId,
      details: { attachmentId, docType: target.docType, userId: row.user_id },
    });

    await recordSecurityEvent(c.env.DB, {
      userId: adminUser.id,
      eventType: 'admin_kyc_attachment_accessed',
      ipAddress: c.req.header('cf-connecting-ip') || c.req.header('x-forwarded-for') || null,
      deviceInfo: c.req.header('user-agent') || null,
      details: { requestId, attachmentId, targetUserId: row.user_id },
    });

    const copy = new Uint8Array(plainBytes.byteLength);
    copy.set(plainBytes);
    return new Response(copy.buffer, {
      status: 200,
      headers: {
        'Content-Type': target.mimeType,
        'Content-Disposition': `inline; filename="${target.fileName}"`,
        'X-Content-Type-Options': 'nosniff',
        'Cache-Control': 'no-store',
      },
    });
  });

  async function loadRequestForReview(db: D1Database, requestId: string) {
    const row = await db
      .prepare(
        `SELECT
           rr.id,
           rr.user_id,
           u.email AS user_email,
           u.phone AS user_phone,
           u.full_name AS user_full_name,
           u.roles_json AS user_roles_json,
           rr.requested_role,
           rr.payload_json,
           rr.attachments_json,
           rr.status,
           rr.rejection_reason,
           rr.reviewed_by,
           rr.reviewed_at,
           rr.created_at,
           rr.updated_at
         FROM role_requests rr
         INNER JOIN users u ON u.id = rr.user_id
         WHERE rr.id = ?
         LIMIT 1`,
      )
      .bind(requestId)
      .first<AdminRoleRequestDbRow>();

    if (!row) {
      throw new AppError(404, 'ROLE_REQUEST_NOT_FOUND', 'Demande introuvable.');
    }
    return row;
  }

  async function applyDecisionEffects(params: {
    env: EnvBindings;
    requestId: string;
    ipAddress: string | null;
    userAgent: string | null;
    adminId: string;
    row: AdminRoleRequestDbRow;
    nextStatus: 'approved' | 'rejected' | 'suspended';
    reason: string | null;
    updatedRoles: string[];
    notifTitle: string;
    notifBody: string;
    auditAction: string;
    auditDetails: Record<string, unknown>;
    securityEventType: string;
  }) {
    const nowIso = new Date().toISOString();

    await params.env.DB.prepare(
      `UPDATE role_requests
       SET status = ?, rejection_reason = ?, reviewed_by = ?, reviewed_at = ?, updated_at = ?
       WHERE id = ?`,
    )
      .bind(params.nextStatus, params.reason, params.adminId, nowIso, nowIso, params.row.id)
      .run();

    await params.env.DB.prepare('UPDATE users SET roles_json = ?, updated_at = ? WHERE id = ?')
      .bind(JSON.stringify(params.updatedRoles), nowIso, params.row.user_id)
      .run();

    await params.env.DB.prepare(
      `INSERT INTO notifications (id, user_id, channel, title, body)
       VALUES (?, ?, 'in_app', ?, ?)`,
    )
      .bind(crypto.randomUUID(), params.row.user_id, params.notifTitle, params.notifBody)
      .run();

    if (params.row.user_phone) {
      const smsProvider = resolveSmsProvider(params.env, params.requestId, options.smsProvider);
      await smsProvider.send({
        to: params.row.user_phone,
        purpose: 'notification',
        body: `NRISA : ${params.notifBody}`,
      });
    }

    await recordAdminAuditLog(params.env.DB, {
      adminId: params.adminId,
      action: params.auditAction,
      targetType: 'role_request',
      targetId: params.row.id,
      details: params.auditDetails,
    });

    await recordSecurityEvent(params.env.DB, {
      userId: params.row.user_id,
      eventType: params.securityEventType,
      ipAddress: params.ipAddress,
      deviceInfo: params.userAgent,
      details: {
        requestId: params.row.id,
        requestedRole: params.row.requested_role,
        reviewedBy: params.adminId,
      },
    });

    return loadRequestForReview(params.env.DB, params.row.id);
  }

  routes.post('/:id/approve', requireRecentAdminReauth(), async (c) => {
    const adminUser = c.get('adminUser')!;
    const requestId = c.req.param('id');
    const row = await loadRequestForReview(c.env.DB, requestId);

    if (row.status === 'approved') {
      throw new AppError(409, 'INVALID_TRANSITION', 'Cette demande est déjà acceptée.');
    }
    if (row.status === 'rejected') {
      throw new AppError(
        409,
        'INVALID_TRANSITION',
        'Une demande refusée ne peut pas être acceptée directement ; le candidat doit soumettre un nouveau dossier.',
      );
    }

    const updatedRoles = Array.from(
      new Set([...parseUserRoles(row.user_roles_json), row.requested_role]),
    );
    const roleLabel = row.requested_role === 'seller' ? 'vendeur' : 'livreur';
    const notifBody = `Votre demande pour devenir ${roleLabel} a été acceptée. Vous pouvez dès maintenant utiliser votre espace ${roleLabel}.`;

    const refreshed = await applyDecisionEffects({
      env: c.env,
      requestId: c.get('requestId'),
      ipAddress: c.req.header('cf-connecting-ip') || c.req.header('x-forwarded-for') || null,
      userAgent: c.req.header('user-agent') || null,
      adminId: adminUser.id,
      row,
      nextStatus: 'approved',
      reason: null,
      updatedRoles,
      notifTitle: `Demande ${roleLabel} acceptée`,
      notifBody,
      auditAction: 'role_request_approved',
      auditDetails: {
        userId: row.user_id,
        requestedRole: row.requested_role,
        previousStatus: row.status,
      },
      securityEventType: 'role_request_approved',
    });
    return c.json({ ok: true, request: formatAdminRoleRequest(refreshed) });
  });

  routes.post('/:id/reject', requireRecentAdminReauth(), async (c) => {
    const adminUser = c.get('adminUser')!;
    const requestId = c.req.param('id');
    const reason = await parseReasonBody(c.req.raw);
    const row = await loadRequestForReview(c.env.DB, requestId);

    if (row.status !== 'pending') {
      throw new AppError(
        409,
        'INVALID_TRANSITION',
        'Seule une demande en attente peut être refusée.',
      );
    }

    const updatedRoles = parseUserRoles(row.user_roles_json).filter(
      (r) => r !== row.requested_role,
    );
    const roleLabel = row.requested_role === 'seller' ? 'vendeur' : 'livreur';
    const notifBody = `Votre demande pour devenir ${roleLabel} a été refusée. Motif : ${reason}`;

    const refreshed = await applyDecisionEffects({
      env: c.env,
      requestId: c.get('requestId'),
      ipAddress: c.req.header('cf-connecting-ip') || c.req.header('x-forwarded-for') || null,
      userAgent: c.req.header('user-agent') || null,
      adminId: adminUser.id,
      row,
      nextStatus: 'rejected',
      reason,
      updatedRoles,
      notifTitle: `Demande ${roleLabel} refusée`,
      notifBody,
      auditAction: 'role_request_rejected',
      auditDetails: { userId: row.user_id, requestedRole: row.requested_role, reason },
      securityEventType: 'role_request_rejected',
    });
    return c.json({ ok: true, request: formatAdminRoleRequest(refreshed) });
  });

  routes.post('/:id/suspend', requireRecentAdminReauth(), async (c) => {
    const adminUser = c.get('adminUser')!;
    const requestId = c.req.param('id');
    const reason = await parseReasonBody(c.req.raw);
    const row = await loadRequestForReview(c.env.DB, requestId);

    if (row.status === 'suspended' || row.status === 'rejected') {
      throw new AppError(
        409,
        'INVALID_TRANSITION',
        'Cette demande ne peut pas être suspendue dans son état actuel.',
      );
    }

    const updatedRoles = parseUserRoles(row.user_roles_json).filter(
      (r) => r !== row.requested_role,
    );
    const roleLabel = row.requested_role === 'seller' ? 'vendeur' : 'livreur';
    const notifBody = `Votre accès ${roleLabel} a été suspendu. Motif : ${reason}`;

    const refreshed = await applyDecisionEffects({
      env: c.env,
      requestId: c.get('requestId'),
      ipAddress: c.req.header('cf-connecting-ip') || c.req.header('x-forwarded-for') || null,
      userAgent: c.req.header('user-agent') || null,
      adminId: adminUser.id,
      row,
      nextStatus: 'suspended',
      reason,
      updatedRoles,
      notifTitle: `Accès ${roleLabel} suspendu`,
      notifBody,
      auditAction: 'role_request_suspended',
      auditDetails: { userId: row.user_id, requestedRole: row.requested_role, reason },
      securityEventType: 'role_request_suspended',
    });
    return c.json({ ok: true, request: formatAdminRoleRequest(refreshed) });
  });

  return routes;
}
