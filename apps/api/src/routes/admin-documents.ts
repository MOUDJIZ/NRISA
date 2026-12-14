import { Hono } from 'hono';
import type { AppContext, EnvBindings } from '../types/env';
import { parseBoundedInt, recordAdminAuditLog } from '../lib/admin-audit';
import type { DocumentType, DocumentValidationStatus } from '../lib/catalog';
import { AppError } from '../lib/errors';
import { Logger } from '../lib/logger';
import { recordSecurityEvent } from '../lib/security-alerts';
import {
  parseSellerStatusFilter,
  parseSellerTypeFilter,
} from '../lib/seller-documents';
import { getSetting } from '../lib/settings';
import { MockSmsProvider, type SmsProvider } from '../lib/sms';
import {
  requireAdminAuth,
  requireAdminPermission,
  requireRecentAdminReauth,
} from '../middleware/auth';
import { withdrawDocumentAndResolveReports } from './admin-reports';

export interface AdminDocumentsRoutesOptions {
  smsProvider?: SmsProvider;
}

interface AdminDocumentDbRow {
  id: string;
  seller_id: string;
  seller_full_name: string;
  seller_email: string | null;
  seller_phone: string | null;
  title: string;
  short_summary: string;
  full_description: string;
  category: string;
  category_id: string | null;
  resolved_category_id: string | null;
  resolved_category_slug: string | null;
  resolved_category_name: string | null;
  doc_type: DocumentType;
  price_amount: number;
  currency: string;
  country_code: string;
  cover_r2_key: string | null;
  stock_quantity: number;
  validation_status: DocumentValidationStatus;
  rejection_reason: string | null;
  rights_certified: number;
  file_id: string | null;
  file_mime_type: string | null;
  file_size_bytes: number | null;
  file_page_count: number | null;
  file_sha256_checksum: string | null;
  file_created_at: string | null;
  open_reports_count: number;
  created_at: string;
  updated_at: string;
}

const ADMIN_DOCUMENT_SELECT_SQL = `
  SELECT
    d.id,
    d.seller_id,
    u.full_name AS seller_full_name,
    u.email AS seller_email,
    u.phone AS seller_phone,
    d.title,
    d.short_summary,
    d.full_description,
    d.category,
    d.category_id,
    c.id AS resolved_category_id,
    c.slug AS resolved_category_slug,
    c.name AS resolved_category_name,
    d.doc_type,
    d.price_amount,
    d.currency,
    d.country_code,
    d.cover_r2_key,
    d.stock_quantity,
    d.validation_status,
    d.rejection_reason,
    d.rights_certified,
    df.id AS file_id,
    df.mime_type AS file_mime_type,
    df.file_size_bytes AS file_size_bytes,
    df.page_count AS file_page_count,
    df.sha256_checksum AS file_sha256_checksum,
    df.created_at AS file_created_at,
    COALESCE((SELECT COUNT(*) FROM disputes disp WHERE disp.document_id = d.id AND disp.status IN ('open', 'in_review')), 0) AS open_reports_count,
    d.created_at,
    d.updated_at
  FROM documents d
  INNER JOIN users u ON u.id = d.seller_id
  LEFT JOIN categories c ON (c.id = d.category_id OR (d.category_id IS NULL AND c.slug = d.category))
  LEFT JOIN document_files df ON df.document_id = d.id
`;

function resolveSmsProvider(env: EnvBindings, requestId: string, custom?: SmsProvider): SmsProvider {
  if (custom) return custom;
  return new MockSmsProvider(
    new Logger(env.APP_NAME || 'NRISA', env.ENVIRONMENT || 'development', requestId),
  );
}

function escapeSqlLike(input: string): string {
  return input.replace(/[\\%_]/g, (ch) => `\\${ch}`);
}

function formatAdminDocument(row: AdminDocumentDbRow) {
  return {
    id: row.id,
    seller: {
      id: row.seller_id,
      fullName: row.seller_full_name,
      email: row.seller_email,
      phone: row.seller_phone,
    },
    title: row.title,
    shortSummary: row.short_summary,
    fullDescription: row.full_description,
    category: {
      id: row.resolved_category_id ?? row.category_id,
      slug: row.resolved_category_slug ?? row.category,
      name: row.resolved_category_name ?? row.category,
    },
    docType: row.doc_type,
    priceAmount: row.price_amount,
    currency: row.currency,
    countryCode: row.country_code,
    hasCover: Boolean(row.cover_r2_key),
    coverUrl: row.cover_r2_key ? `/v1/admin/documents/${row.id}/cover` : null,
    stockQuantity: row.doc_type === 'physical' ? row.stock_quantity : 0,
    validationStatus: row.validation_status,
    rejectionReason: row.rejection_reason,
    rightsCertified: row.rights_certified === 1,
    openReportsCount: row.open_reports_count ?? 0,
    digitalFile:
      row.file_id && row.file_size_bytes !== null && row.file_page_count !== null
        ? {
            id: row.file_id,
            mimeType: row.file_mime_type ?? 'application/pdf',
            fileSizeBytes: row.file_size_bytes,
            pageCount: row.file_page_count,
            sha256Checksum: row.file_sha256_checksum ?? '',
            uploadedAt: row.file_created_at ?? row.updated_at,
          }
        : null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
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

async function notifyAndAuditDecision(
  env: EnvBindings,
  params: {
    adminId: string;
    ipAddress: string | null;
    requestId: string;
    doc: AdminDocumentDbRow;
    action: 'document_approved' | 'document_rejected';
    notificationTitle: string;
    notificationBody: string;
    reason?: string;
    smsProvider?: SmsProvider;
  },
) {
  await env.DB.prepare(
    `INSERT INTO notifications (id, user_id, channel, title, body)
     VALUES (?, ?, 'in_app', ?, ?)`,
  )
    .bind(
      `notif_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`,
      params.doc.seller_id,
      params.notificationTitle,
      params.notificationBody,
    )
    .run();

  if (params.doc.seller_phone) {
    const sms = resolveSmsProvider(env, params.requestId, params.smsProvider);
    await sms.send({
      to: params.doc.seller_phone,
      body: params.notificationBody,
      purpose: 'notification',
    });
  }

  await recordAdminAuditLog(env.DB, {
    adminId: params.adminId,
    action: params.action,
    targetType: 'document',
    targetId: params.doc.id,
    details: {
      sellerId: params.doc.seller_id,
      title: params.doc.title,
      docType: params.doc.doc_type,
      ...(params.ipAddress ? { ipAddress: params.ipAddress } : {}),
      ...(params.reason ? { reason: params.reason } : {}),
    },
  });

  await recordSecurityEvent(env.DB, {
    userId: params.doc.seller_id,
    eventType: params.action,
    ipAddress: params.ipAddress,
    deviceInfo: null,
    details: {
      documentId: params.doc.id,
      adminId: params.adminId,
      ...(params.reason ? { reason: params.reason } : {}),
    },
  });
}

export function createAdminDocumentsRoutes(options: AdminDocumentsRoutesOptions = {}) {
  const routes = new Hono<AppContext>();

  routes.use('*', requireAdminAuth);
  routes.use('*', requireAdminPermission('documents:moderate'));

  routes.get('/', async (c) => {
    const statusFilter = parseSellerStatusFilter(c.req.query('status'));
    const typeFilter = parseSellerTypeFilter(c.req.query('type'));
    const rawQ = c.req.query('q')?.trim();
    if (rawQ && rawQ.length > 100) {
      throw new AppError(400, 'VALIDATION_ERROR', 'La recherche ne doit pas dépasser 100 caractères.');
    }
    const limit = parseBoundedInt(c.req.query('limit'), 30, 1, 100);
    const offset = parseBoundedInt(c.req.query('offset'), 0, 0, 10_000);

    const conditions: string[] = [];
    const bindings: unknown[] = [];

    if (statusFilter) {
      conditions.push('d.validation_status = ?');
      bindings.push(statusFilter);
    }
    if (typeFilter) {
      conditions.push('d.doc_type = ?');
      bindings.push(typeFilter);
    }
    if (rawQ) {
      const pattern = `%${escapeSqlLike(rawQ)}%`;
      conditions.push(
        "(LOWER(d.title) LIKE LOWER(?) ESCAPE '\\' OR LOWER(u.full_name) LIKE LOWER(?) ESCAPE '\\')",
      );
      bindings.push(pattern, pattern);
    }

    const whereSql = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';

    const [salesRules, countRow, rowsRes, countsByStatusRes] = await Promise.all([
      getSetting(c.env, 'sales.rules'),
      c.env.DB.prepare(
        `SELECT COUNT(*) AS total
         FROM documents d
         INNER JOIN users u ON u.id = d.seller_id
         ${whereSql}`,
      )
        .bind(...bindings)
        .first<{ total: number }>(),
      c.env.DB.prepare(
        `${ADMIN_DOCUMENT_SELECT_SQL}
         ${whereSql}
         ORDER BY CASE d.validation_status WHEN 'pending' THEN 0 ELSE 1 END ASC, d.updated_at DESC
         LIMIT ? OFFSET ?`,
      )
        .bind(...bindings, limit, offset)
        .all<AdminDocumentDbRow>(),
      c.env.DB.prepare(
        `SELECT validation_status, COUNT(*) AS cnt
         FROM documents
         GROUP BY validation_status`,
      ).all<{ validation_status: string; cnt: number }>(),
    ]);

    const countsByStatus: Record<DocumentValidationStatus, number> = {
      pending: 0,
      approved: 0,
      rejected: 0,
      withdrawn: 0,
    };
    for (const row of countsByStatusRes.results) {
      if (row.validation_status in countsByStatus) {
        countsByStatus[row.validation_status as DocumentValidationStatus] = row.cnt;
      }
    }

    return c.json({
      documents: rowsRes.results.map(formatAdminDocument),
      total: countRow?.total ?? 0,
      limit,
      offset,
      countsByStatus,
      salesRules,
    });
  });

  routes.get('/:id', async (c) => {
    const docId = c.req.param('id');
    const row = await c.env.DB.prepare(
      `${ADMIN_DOCUMENT_SELECT_SQL}
       WHERE d.id = ?
       LIMIT 1`,
    )
      .bind(docId)
      .first<AdminDocumentDbRow>();

    if (!row) {
      throw new AppError(404, 'DOCUMENT_NOT_FOUND', 'Document introuvable.');
    }

    return c.json({ document: formatAdminDocument(row) });
  });

  routes.get('/:id/cover', async (c) => {
    const docId = c.req.param('id');
    const row = await c.env.DB.prepare(
      'SELECT cover_r2_key FROM documents WHERE id = ? LIMIT 1',
    )
      .bind(docId)
      .first<{ cover_r2_key: string | null }>();

    if (!row || !row.cover_r2_key) {
      throw new AppError(404, 'COVER_NOT_FOUND', 'Couverture introuvable.');
    }

    const obj = await c.env.DOCS_BUCKET.get(row.cover_r2_key);
    if (!obj) {
      throw new AppError(404, 'COVER_NOT_FOUND', 'Fichier de couverture introuvable.');
    }

    return new Response(await obj.arrayBuffer(), {
      status: 200,
      headers: {
        'Content-Type': obj.httpMetadata?.contentType || 'image/jpeg',
        'Cache-Control': 'private, no-store',
        'X-Content-Type-Options': 'nosniff',
      },
    });
  });

  routes.get('/:id/file', async (c) => {
    const adminUser = c.get('adminUser')!;
    const docId = c.req.param('id');

    const row = await c.env.DB.prepare(
      `SELECT df.id, df.r2_key, df.mime_type, d.seller_id
       FROM document_files df
       INNER JOIN documents d ON d.id = df.document_id
       WHERE df.document_id = ?
       LIMIT 1`,
    )
      .bind(docId)
      .first<{ id: string; r2_key: string; mime_type: string; seller_id: string }>();

    if (!row) {
      throw new AppError(404, 'DIGITAL_FILE_NOT_FOUND', 'Aucun fichier PDF associé à ce document.');
    }

    const obj = await c.env.DOCS_BUCKET.get(row.r2_key);
    if (!obj) {
      throw new AppError(404, 'DIGITAL_FILE_NOT_FOUND', 'Fichier PDF introuvable sur le stockage.');
    }

    const ipAddress = c.req.header('cf-connecting-ip') || c.req.header('x-forwarded-for') || null;
    await recordAdminAuditLog(c.env.DB, {
      adminId: adminUser.id,
      action: 'document_digital_file_viewed',
      targetType: 'document',
      targetId: docId,
      details: {
        fileId: row.id,
        sellerId: row.seller_id,
        ...(ipAddress ? { ipAddress } : {}),
      },
    });

    return new Response(await obj.arrayBuffer(), {
      status: 200,
      headers: {
        'Content-Type': row.mime_type || 'application/pdf',
        'Content-Disposition': 'inline',
        'Cache-Control': 'private, no-store',
        'X-Content-Type-Options': 'nosniff',
      },
    });
  });

  routes.post('/:id/approve', requireRecentAdminReauth(), async (c) => {
    const adminUser = c.get('adminUser')!;
    const docId = c.req.param('id');

    const doc = await c.env.DB.prepare(
      `${ADMIN_DOCUMENT_SELECT_SQL}
       WHERE d.id = ?
       LIMIT 1`,
    )
      .bind(docId)
      .first<AdminDocumentDbRow>();

    if (!doc) {
      throw new AppError(404, 'DOCUMENT_NOT_FOUND', 'Document introuvable.');
    }

    if (doc.validation_status === 'approved') {
      throw new AppError(409, 'INVALID_STATUS_TRANSITION', 'Ce document est déjà publié.');
    }

    if (doc.doc_type === 'digital' && !doc.file_id) {
      throw new AppError(
        409,
        'DIGITAL_FILE_REQUIRED',
        'Impossible d’approuver un document numérique tant que le fichier PDF n’est pas téléversé.',
      );
    }

    await c.env.DB.prepare(
      `UPDATE documents
       SET validation_status = 'approved',
           rejection_reason = NULL,
           updated_at = datetime('now')
       WHERE id = ?`,
    )
      .bind(docId)
      .run();

    const ipAddress = c.req.header('cf-connecting-ip') || c.req.header('x-forwarded-for') || null;
    await notifyAndAuditDecision(c.env, {
      adminId: adminUser.id,
      ipAddress,
      requestId: c.get('requestId'),
      doc,
      action: 'document_approved',
      notificationTitle: 'Document publié sur NRISA',
      notificationBody: `Votre document « ${doc.title} » a été validé et est désormais visible dans le catalogue.`,
      smsProvider: options.smsProvider,
    });

    const updated = await c.env.DB.prepare(
      `${ADMIN_DOCUMENT_SELECT_SQL}
       WHERE d.id = ?
       LIMIT 1`,
    )
      .bind(docId)
      .first<AdminDocumentDbRow>();

    return c.json({ document: formatAdminDocument(updated!) });
  });

  routes.post('/:id/reject', requireRecentAdminReauth(), async (c) => {
    const adminUser = c.get('adminUser')!;
    const docId = c.req.param('id');
    const reason = await parseReasonBody(c.req.raw);

    const doc = await c.env.DB.prepare(
      `${ADMIN_DOCUMENT_SELECT_SQL}
       WHERE d.id = ?
       LIMIT 1`,
    )
      .bind(docId)
      .first<AdminDocumentDbRow>();

    if (!doc) {
      throw new AppError(404, 'DOCUMENT_NOT_FOUND', 'Document introuvable.');
    }

    if (doc.validation_status === 'withdrawn') {
      throw new AppError(
        409,
        'INVALID_STATUS_TRANSITION',
        'Ce document a déjà été retiré par la modération.',
      );
    }

    await c.env.DB.prepare(
      `UPDATE documents
       SET validation_status = 'rejected',
           rejection_reason = ?,
           updated_at = datetime('now')
       WHERE id = ?`,
    )
      .bind(reason, docId)
      .run();

    const ipAddress = c.req.header('cf-connecting-ip') || c.req.header('x-forwarded-for') || null;
    await notifyAndAuditDecision(c.env, {
      adminId: adminUser.id,
      ipAddress,
      requestId: c.get('requestId'),
      doc,
      action: 'document_rejected',
      notificationTitle: 'Document refusé — correction requise',
      notificationBody: `Votre document « ${doc.title} » a été refusé. Motif : ${reason}`,
      reason,
      smsProvider: options.smsProvider,
    });

    const updated = await c.env.DB.prepare(
      `${ADMIN_DOCUMENT_SELECT_SQL}
       WHERE d.id = ?
       LIMIT 1`,
    )
      .bind(docId)
      .first<AdminDocumentDbRow>();

    return c.json({ document: formatAdminDocument(updated!) });
  });

  routes.post('/:id/withdraw', requireRecentAdminReauth(), async (c) => {
    const adminUser = c.get('adminUser')!;
    const docId = c.req.param('id');
    const reason = await parseReasonBody(c.req.raw);

    const doc = await c.env.DB.prepare(
      `${ADMIN_DOCUMENT_SELECT_SQL}
       WHERE d.id = ?
       LIMIT 1`,
    )
      .bind(docId)
      .first<AdminDocumentDbRow>();

    if (!doc) {
      throw new AppError(404, 'DOCUMENT_NOT_FOUND', 'Document introuvable.');
    }

    if (doc.validation_status === 'withdrawn') {
      throw new AppError(409, 'ALREADY_WITHDRAWN', 'Ce document a déjà été retiré du catalogue.');
    }

    const ipAddress = c.req.header('cf-connecting-ip') || c.req.header('x-forwarded-for') || null;
    const { resolvedReportsCount } = await withdrawDocumentAndResolveReports(c.env, {
      documentId: doc.id,
      documentTitle: doc.title,
      documentDocType: doc.doc_type,
      sellerId: doc.seller_id,
      sellerPhone: doc.seller_phone,
      adminId: adminUser.id,
      reason,
      ipAddress,
      requestId: c.get('requestId'),
      smsProvider: options.smsProvider,
    });

    const updated = await c.env.DB.prepare(
      `${ADMIN_DOCUMENT_SELECT_SQL}
       WHERE d.id = ?
       LIMIT 1`,
    )
      .bind(docId)
      .first<AdminDocumentDbRow>();

    return c.json({
      document: formatAdminDocument(updated!),
      resolvedReportsCount,
    });
  });

  return routes;
}
