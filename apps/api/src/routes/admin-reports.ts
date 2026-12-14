import { Hono } from 'hono';
import type { AppContext, EnvBindings } from '../types/env';
import { parseBoundedInt, recordAdminAuditLog } from '../lib/admin-audit';
import { AppError } from '../lib/errors';
import { Logger } from '../lib/logger';
import { revokeDocumentTemporaryLinks } from '../lib/reader-links';
import { recordSecurityEvent } from '../lib/security-alerts';
import { MockSmsProvider, type SmsProvider } from '../lib/sms';
import {
  requireAdminAuth,
  requireAdminPermission,
  requireRecentAdminReauth,
} from '../middleware/auth';
import { recordDisputeEvent } from './admin-disputes';

export type DocumentReportCategory =
  | 'copyright'
  | 'illegal_content'
  | 'misleading'
  | 'inappropriate'
  | 'spam'
  | 'other';

export type DisputeStatus = 'open' | 'in_review' | 'resolved' | 'dismissed';

export const VALID_REPORT_CATEGORIES = new Set<DocumentReportCategory>([
  'copyright',
  'illegal_content',
  'misleading',
  'inappropriate',
  'spam',
  'other',
]);

const VALID_DISPUTE_STATUSES = new Set<DisputeStatus>([
  'open',
  'in_review',
  'resolved',
  'dismissed',
]);

export interface AdminReportsRoutesOptions {
  smsProvider?: SmsProvider;
}

interface AdminReportDbRow {
  id: string;
  document_id: string;
  document_title: string;
  document_doc_type: string;
  document_validation_status: string;
  seller_id: string;
  seller_full_name: string;
  seller_phone: string | null;
  reporter_id: string;
  reporter_full_name: string;
  reporter_email: string | null;
  reporter_phone: string | null;
  category: string;
  reason: string;
  details: string | null;
  status: DisputeStatus;
  resolution_note: string | null;
  resolved_by: string | null;
  resolver_full_name: string | null;
  created_at: string;
  updated_at: string;
}

const ADMIN_REPORT_SELECT_SQL = `
  SELECT
    disp.id,
    disp.document_id,
    d.title AS document_title,
    d.doc_type AS document_doc_type,
    d.validation_status AS document_validation_status,
    d.seller_id,
    s.full_name AS seller_full_name,
    s.phone AS seller_phone,
    disp.reporter_id,
    r.full_name AS reporter_full_name,
    r.email AS reporter_email,
    r.phone AS reporter_phone,
    disp.category,
    disp.reason,
    disp.details,
    disp.status,
    disp.resolution_note,
    disp.resolved_by,
    adm.full_name AS resolver_full_name,
    disp.created_at,
    disp.updated_at
  FROM disputes disp
  INNER JOIN documents d ON d.id = disp.document_id
  INNER JOIN users s ON s.id = d.seller_id
  INNER JOIN users r ON r.id = disp.reporter_id
  LEFT JOIN users adm ON adm.id = disp.resolved_by
`;

function escapeSqlLike(input: string): string {
  return input.replace(/[\\%_]/g, (ch) => `\\${ch}`);
}

function resolveSmsProvider(env: EnvBindings, requestId: string, custom?: SmsProvider): SmsProvider {
  if (custom) return custom;
  return new MockSmsProvider(
    new Logger(env.APP_NAME || 'NRISA', env.ENVIRONMENT || 'development', requestId),
  );
}

function formatAdminReport(row: AdminReportDbRow) {
  return {
    id: row.id,
    document: {
      id: row.document_id,
      title: row.document_title,
      docType: row.document_doc_type,
      validationStatus: row.document_validation_status,
      sellerId: row.seller_id,
      sellerName: row.seller_full_name,
    },
    reporter: {
      id: row.reporter_id,
      fullName: row.reporter_full_name,
      email: row.reporter_email,
      phone: row.reporter_phone,
    },
    category: row.category,
    reason: row.reason,
    details: row.details,
    status: row.status,
    resolutionNote: row.resolution_note,
    resolvedBy: row.resolved_by
      ? { id: row.resolved_by, fullName: row.resolver_full_name ?? 'Modérateur' }
      : null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

async function parseResolutionBody(req: Request): Promise<{
  note: string;
  withdrawDocument: boolean;
}> {
  let raw: unknown;
  try {
    raw = await req.json();
  } catch {
    throw new AppError(400, 'INVALID_JSON', 'Corps JSON invalide.');
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new AppError(400, 'VALIDATION_ERROR', 'Corps de requête invalide.');
  }
  const obj = raw as Record<string, unknown>;
  const rawNote = obj.note ?? obj.resolutionNote;
  if (typeof rawNote !== 'string' || rawNote.trim().length < 5 || rawNote.trim().length > 500) {
    throw new AppError(
      400,
      'VALIDATION_ERROR',
      'Une note de décision détaillée (5 à 500 caractères) est obligatoire.',
    );
  }
  const withdrawDocument = obj.withdrawDocument === true;
  return { note: rawNote.trim(), withdrawDocument };
}

export async function withdrawDocumentAndResolveReports(
  env: EnvBindings,
  params: {
    documentId: string;
    documentTitle: string;
    documentDocType: string;
    sellerId: string;
    sellerPhone: string | null;
    adminId: string;
    reason: string;
    ipAddress: string | null;
    requestId: string;
    smsProvider?: SmsProvider;
  },
): Promise<{ resolvedReportsCount: number }> {
  await env.DB.prepare(
    `UPDATE documents
     SET validation_status = 'withdrawn',
         rejection_reason = ?,
         updated_at = datetime('now')
     WHERE id = ?`,
  )
    .bind(params.reason, params.documentId)
    .run();

  await revokeDocumentTemporaryLinks(env.DB, params.documentId, 'document_withdrawn');

  const openReportsRes = await env.DB.prepare(
    `SELECT id, reporter_id
     FROM disputes
     WHERE document_id = ? AND status IN ('open', 'in_review')`,
  )
    .bind(params.documentId)
    .all<{ id: string; reporter_id: string }>();

  const openReports = openReportsRes.results;
  if (openReports.length > 0) {
    await env.DB.prepare(
      `UPDATE disputes
       SET status = 'resolved',
           resolution_note = ?,
           resolved_by = ?,
           updated_at = datetime('now')
       WHERE document_id = ? AND status IN ('open', 'in_review')`,
    )
      .bind(`Document retiré par la modération : ${params.reason}`, params.adminId, params.documentId)
      .run();

    const notifiedReporters = new Set<string>();
    for (const report of openReports) {
      await recordDisputeEvent(env.DB, {
        disputeId: report.id,
        eventType: 'document_withdrawn',
        fromStatus: 'open',
        toStatus: 'resolved',
        actorId: params.adminId,
        actorRole: 'admin',
        decisionOutcome: 'withdraw_document',
        note: `Document retiré par la modération : ${params.reason}`,
      });
      if (notifiedReporters.has(report.reporter_id)) continue;
      notifiedReporters.add(report.reporter_id);
      await env.DB.prepare(
        `INSERT INTO notifications (id, user_id, channel, title, body)
         VALUES (?, ?, 'in_app', ?, ?)`,
      )
        .bind(
          `notif_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`,
          report.reporter_id,
          'Signalement traité',
          `Merci pour votre vigilance. Suite à votre signalement, le document « ${params.documentTitle} » a été retiré du catalogue.`,
        )
        .run();
    }
  }

  const sellerBody = `Votre document « ${params.documentTitle} » a été retiré du catalogue par la modération. Motif : ${params.reason}`;
  await env.DB.prepare(
    `INSERT INTO notifications (id, user_id, channel, title, body)
     VALUES (?, ?, 'in_app', ?, ?)`,
  )
    .bind(
      `notif_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`,
      params.sellerId,
      'Document retiré par la modération',
      sellerBody,
    )
    .run();

  if (params.sellerPhone) {
    const sms = resolveSmsProvider(env, params.requestId, params.smsProvider);
    await sms.send({
      to: params.sellerPhone,
      body: sellerBody,
      purpose: 'notification',
    });
  }

  await recordAdminAuditLog(env.DB, {
    adminId: params.adminId,
    action: 'document_withdrawn',
    targetType: 'document',
    targetId: params.documentId,
    details: {
      sellerId: params.sellerId,
      title: params.documentTitle,
      docType: params.documentDocType,
      reason: params.reason,
      resolvedReportsCount: openReports.length,
      ...(params.ipAddress ? { ipAddress: params.ipAddress } : {}),
    },
  });

  await recordSecurityEvent(env.DB, {
    userId: params.sellerId,
    eventType: 'document_withdrawn',
    ipAddress: params.ipAddress,
    deviceInfo: null,
    details: {
      documentId: params.documentId,
      adminId: params.adminId,
      reason: params.reason,
      resolvedReportsCount: openReports.length,
    },
  });

  return { resolvedReportsCount: openReports.length };
}

export function createAdminReportsRoutes(options: AdminReportsRoutesOptions = {}) {
  const routes = new Hono<AppContext>();

  routes.use('*', requireAdminAuth);
  routes.use('*', requireAdminPermission('disputes:resolve'));

  routes.get('/', async (c) => {
    const rawStatus = c.req.query('status')?.trim().toLowerCase();
    const rawCategory = c.req.query('category')?.trim().toLowerCase();
    const rawDocId = c.req.query('documentId')?.trim();
    const rawQ = c.req.query('q')?.trim();

    if (rawStatus && !VALID_DISPUTE_STATUSES.has(rawStatus as DisputeStatus)) {
      throw new AppError(400, 'VALIDATION_ERROR', 'Statut de signalement invalide.');
    }
    if (rawCategory && !VALID_REPORT_CATEGORIES.has(rawCategory as DocumentReportCategory)) {
      throw new AppError(400, 'VALIDATION_ERROR', 'Catégorie de signalement invalide.');
    }
    if (rawQ && rawQ.length > 100) {
      throw new AppError(400, 'VALIDATION_ERROR', 'La recherche ne doit pas dépasser 100 caractères.');
    }

    const limit = parseBoundedInt(c.req.query('limit'), 30, 1, 100);
    const offset = parseBoundedInt(c.req.query('offset'), 0, 0, 10_000);

    const conditions: string[] = ['disp.document_id IS NOT NULL'];
    const bindings: unknown[] = [];

    if (rawStatus) {
      conditions.push('disp.status = ?');
      bindings.push(rawStatus);
    }
    if (rawCategory) {
      conditions.push('disp.category = ?');
      bindings.push(rawCategory);
    }
    if (rawDocId) {
      conditions.push('disp.document_id = ?');
      bindings.push(rawDocId);
    }
    if (rawQ) {
      const pattern = `%${escapeSqlLike(rawQ)}%`;
      conditions.push(
        "(LOWER(d.title) LIKE LOWER(?) ESCAPE '\\' OR LOWER(disp.reason) LIKE LOWER(?) ESCAPE '\\' OR LOWER(r.full_name) LIKE LOWER(?) ESCAPE '\\' OR LOWER(s.full_name) LIKE LOWER(?) ESCAPE '\\')",
      );
      bindings.push(pattern, pattern, pattern, pattern);
    }

    const whereSql = `WHERE ${conditions.join(' AND ')}`;

    const [countRow, rowsRes, countsByStatusRes] = await Promise.all([
      c.env.DB.prepare(
        `SELECT COUNT(*) AS total
         FROM disputes disp
         INNER JOIN documents d ON d.id = disp.document_id
         INNER JOIN users s ON s.id = d.seller_id
         INNER JOIN users r ON r.id = disp.reporter_id
         ${whereSql}`,
      )
        .bind(...bindings)
        .first<{ total: number }>(),
      c.env.DB.prepare(
        `${ADMIN_REPORT_SELECT_SQL}
         ${whereSql}
         ORDER BY CASE disp.status WHEN 'open' THEN 0 WHEN 'in_review' THEN 1 ELSE 2 END ASC, disp.created_at DESC
         LIMIT ? OFFSET ?`,
      )
        .bind(...bindings, limit, offset)
        .all<AdminReportDbRow>(),
      c.env.DB.prepare(
        `SELECT status, COUNT(*) AS cnt
         FROM disputes
         WHERE document_id IS NOT NULL
         GROUP BY status`,
      ).all<{ status: string; cnt: number }>(),
    ]);

    const countsByStatus: Record<DisputeStatus, number> = {
      open: 0,
      in_review: 0,
      resolved: 0,
      dismissed: 0,
    };
    for (const row of countsByStatusRes.results) {
      if (row.status in countsByStatus) {
        countsByStatus[row.status as DisputeStatus] = row.cnt;
      }
    }

    return c.json({
      reports: rowsRes.results.map(formatAdminReport),
      total: countRow?.total ?? 0,
      limit,
      offset,
      countsByStatus,
    });
  });

  routes.post('/:id/resolve', requireRecentAdminReauth(), async (c) => {
    const adminUser = c.get('adminUser')!;
    const reportId = c.req.param('id');
    const { note, withdrawDocument } = await parseResolutionBody(c.req.raw);

    const report = await c.env.DB.prepare(
      `${ADMIN_REPORT_SELECT_SQL}
       WHERE disp.id = ? AND disp.document_id IS NOT NULL
       LIMIT 1`,
    )
      .bind(reportId)
      .first<AdminReportDbRow>();

    if (!report) {
      throw new AppError(404, 'REPORT_NOT_FOUND', 'Signalement introuvable.');
    }

    if (report.status === 'resolved' || report.status === 'dismissed') {
      throw new AppError(409, 'REPORT_ALREADY_CLOSED', 'Ce signalement a déjà été clôturé.');
    }

    const ipAddress = c.req.header('cf-connecting-ip') || c.req.header('x-forwarded-for') || null;
    let documentWithdrawn = false;
    let resolvedReportsCount = 1;

    if (withdrawDocument && report.document_validation_status !== 'withdrawn') {
      const result = await withdrawDocumentAndResolveReports(c.env, {
        documentId: report.document_id,
        documentTitle: report.document_title,
        documentDocType: report.document_doc_type,
        sellerId: report.seller_id,
        sellerPhone: report.seller_phone,
        adminId: adminUser.id,
        reason: note,
        ipAddress,
        requestId: c.get('requestId'),
        smsProvider: options.smsProvider,
      });
      documentWithdrawn = true;
      resolvedReportsCount = Math.max(1, result.resolvedReportsCount);
    } else {
      await c.env.DB.prepare(
        `UPDATE disputes
         SET status = 'resolved',
             resolution_note = ?,
             resolved_by = ?,
             updated_at = datetime('now')
         WHERE id = ?`,
      )
        .bind(note, adminUser.id, reportId)
        .run();

      await recordDisputeEvent(c.env.DB, {
        disputeId: reportId,
        eventType: 'resolved',
        fromStatus: report.status,
        toStatus: 'resolved',
        actorId: adminUser.id,
        actorRole: adminUser.internalRole,
        decisionOutcome: 'resolved_keep_document',
        note,
      });

      await c.env.DB.prepare(
        `INSERT INTO notifications (id, user_id, channel, title, body)
         VALUES (?, ?, 'in_app', ?, ?)`,
      )
        .bind(
          `notif_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`,
          report.reporter_id,
          'Signalement traité',
          `Votre signalement concernant « ${report.document_title} » a été examiné par notre équipe de modération.`,
        )
        .run();
    }

    await recordAdminAuditLog(c.env.DB, {
      adminId: adminUser.id,
      action: 'document_report_resolved',
      targetType: 'dispute',
      targetId: reportId,
      details: {
        documentId: report.document_id,
        reporterId: report.reporter_id,
        category: report.category,
        note,
        withdrawDocument: documentWithdrawn,
        ...(ipAddress ? { ipAddress } : {}),
      },
    });

    const updated = await c.env.DB.prepare(
      `${ADMIN_REPORT_SELECT_SQL}
       WHERE disp.id = ?
       LIMIT 1`,
    )
      .bind(reportId)
      .first<AdminReportDbRow>();

    return c.json({
      report: formatAdminReport(updated!),
      documentWithdrawn,
      resolvedReportsCount,
    });
  });

  routes.post('/:id/dismiss', requireRecentAdminReauth(), async (c) => {
    const adminUser = c.get('adminUser')!;
    const reportId = c.req.param('id');
    const { note } = await parseResolutionBody(c.req.raw);

    const report = await c.env.DB.prepare(
      `${ADMIN_REPORT_SELECT_SQL}
       WHERE disp.id = ? AND disp.document_id IS NOT NULL
       LIMIT 1`,
    )
      .bind(reportId)
      .first<AdminReportDbRow>();

    if (!report) {
      throw new AppError(404, 'REPORT_NOT_FOUND', 'Signalement introuvable.');
    }

    if (report.status === 'resolved' || report.status === 'dismissed') {
      throw new AppError(409, 'REPORT_ALREADY_CLOSED', 'Ce signalement a déjà été clôturé.');
    }

    await c.env.DB.prepare(
      `UPDATE disputes
       SET status = 'dismissed',
           resolution_note = ?,
           resolved_by = ?,
           updated_at = datetime('now')
       WHERE id = ?`,
    )
      .bind(note, adminUser.id, reportId)
      .run();

    await recordDisputeEvent(c.env.DB, {
      disputeId: reportId,
      eventType: 'dismissed',
      fromStatus: report.status,
      toStatus: 'dismissed',
      actorId: adminUser.id,
      actorRole: adminUser.internalRole,
      decisionOutcome: 'dismissed',
      note,
    });

    await c.env.DB.prepare(
      `INSERT INTO notifications (id, user_id, channel, title, body)
       VALUES (?, ?, 'in_app', ?, ?)`,
    )
      .bind(
        `notif_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`,
        report.reporter_id,
        'Signalement examiné',
        `Après vérification, le document « ${report.document_title} » n'a pas fait l'objet d'un retrait.`,
      )
      .run();

    const ipAddress = c.req.header('cf-connecting-ip') || c.req.header('x-forwarded-for') || null;
    await recordAdminAuditLog(c.env.DB, {
      adminId: adminUser.id,
      action: 'document_report_dismissed',
      targetType: 'dispute',
      targetId: reportId,
      details: {
        documentId: report.document_id,
        reporterId: report.reporter_id,
        category: report.category,
        note,
        ...(ipAddress ? { ipAddress } : {}),
      },
    });

    const updated = await c.env.DB.prepare(
      `${ADMIN_REPORT_SELECT_SQL}
       WHERE disp.id = ?
       LIMIT 1`,
    )
      .bind(reportId)
      .first<AdminReportDbRow>();

    return c.json({ report: formatAdminReport(updated!) });
  });

  return routes;
}
