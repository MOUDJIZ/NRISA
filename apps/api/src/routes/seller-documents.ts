import { Hono } from 'hono';
import type { AppContext } from '../types/env';
import { parseBoundedInt } from '../lib/admin-audit';
import { AppError } from '../lib/errors';
import {
  adjustSellerDocumentStock,
  listSellerDocumentStockHistory,
} from '../lib/order-lifecycle';
import { recordSecurityEvent } from '../lib/security-alerts';
import {
  formatSellerDocumentRow,
  MAX_COVER_IMAGE_BYTES,
  MAX_DIGITAL_FILE_BYTES,
  MAX_DIGITAL_PAGE_COUNT,
  parseSellerStatusFilter,
  parseSellerTypeFilter,
  SELLER_DOCUMENT_SELECT_SQL,
  storeSellerDigitalFile,
  storeSellerDocumentCover,
  validateSellerDocumentInput,
  type SellerDocumentDbRow,
} from '../lib/seller-documents';
import { getSetting } from '../lib/settings';
import { requireAuth, requireRole } from '../middleware/auth';

export function createSellerDocumentsRoutes() {
  const routes = new Hono<AppContext>();

  routes.use('*', requireAuth, requireRole('seller'));

  routes.get('/config', async (c) => {
    const [salesRules, countries, categoriesRes] = await Promise.all([
      getSetting(c.env, 'sales.rules'),
      getSetting(c.env, 'countries.enabled'),
      c.env.DB.prepare(
        `SELECT id, slug, name, description, icon_name, display_order
         FROM categories
         WHERE is_active = 1
         ORDER BY display_order ASC, name ASC`,
      ).all<{
        id: string;
        slug: string;
        name: string;
        description: string;
        icon_name: string;
        display_order: number;
      }>(),
    ]);

    return c.json({
      salesRules,
      maxCoverSizeBytes: MAX_COVER_IMAGE_BYTES,
      allowedCoverMimeTypes: ['image/jpeg', 'image/png', 'image/webp'],
      maxDigitalFileSizeBytes: MAX_DIGITAL_FILE_BYTES,
      allowedDigitalMimeTypes: ['application/pdf'],
      countries: countries
        .filter((country) => country.active)
        .map((country) => ({
          code: country.code,
          currency: country.currency,
          locales: country.locales,
        })),
      categories: categoriesRes.results.map((cat) => ({
        id: cat.id,
        slug: cat.slug,
        name: cat.name,
        description: cat.description,
        iconName: cat.icon_name,
        displayOrder: cat.display_order,
      })),
    });
  });

  routes.get('/', async (c) => {
    const authUser = c.get('authUser')!;
    const statusFilter = parseSellerStatusFilter(c.req.query('status'));
    const typeFilter = parseSellerTypeFilter(c.req.query('type'));
    const limit = parseBoundedInt(c.req.query('limit'), 20, 1, 50);
    const offset = parseBoundedInt(c.req.query('offset'), 0, 0, 10_000);

    const conditions = ['d.seller_id = ?'];
    const bindings: unknown[] = [authUser.id];
    if (statusFilter) {
      conditions.push('d.validation_status = ?');
      bindings.push(statusFilter);
    }
    if (typeFilter) {
      conditions.push('d.doc_type = ?');
      bindings.push(typeFilter);
    }
    const whereSql = `WHERE ${conditions.join(' AND ')}`;

    const [countRow, rowsRes, countsByStatusRes] = await Promise.all([
      c.env.DB.prepare(`SELECT COUNT(*) AS total FROM documents d ${whereSql}`)
        .bind(...bindings)
        .first<{ total: number }>(),
      c.env.DB.prepare(
        `${SELLER_DOCUMENT_SELECT_SQL}
         ${whereSql}
         ORDER BY d.updated_at DESC, d.created_at DESC
         LIMIT ? OFFSET ?`,
      )
        .bind(...bindings, limit, offset)
        .all<SellerDocumentDbRow>(),
      c.env.DB.prepare(
        `SELECT validation_status, COUNT(*) AS cnt
         FROM documents
         WHERE seller_id = ?
         GROUP BY validation_status`,
      )
        .bind(authUser.id)
        .all<{ validation_status: string; cnt: number }>(),
    ]);

    const countsByStatus: Record<string, number> = {
      pending: 0,
      approved: 0,
      rejected: 0,
      withdrawn: 0,
    };
    for (const row of countsByStatusRes.results) {
      countsByStatus[row.validation_status] = row.cnt;
    }

    const total = countRow?.total ?? 0;
    const documents = rowsRes.results.map(formatSellerDocumentRow);

    return c.json({
      documents,
      total,
      limit,
      offset,
      hasMore: offset + documents.length < total,
      countsByStatus,
    });
  });

  routes.get('/:id', async (c) => {
    const authUser = c.get('authUser')!;
    const docId = c.req.param('id');

    const row = await c.env.DB.prepare(
      `${SELLER_DOCUMENT_SELECT_SQL}
       WHERE d.id = ? AND d.seller_id = ?
       LIMIT 1`,
    )
      .bind(docId, authUser.id)
      .first<SellerDocumentDbRow>();

    if (!row) {
      throw new AppError(404, 'DOCUMENT_NOT_FOUND', 'Document introuvable.');
    }

    return c.json({ document: formatSellerDocumentRow(row) });
  });

  routes.post('/', async (c) => {
    const authUser = c.get('authUser')!;
    let rawBody: unknown;
    try {
      rawBody = await c.req.json();
    } catch {
      throw new AppError(400, 'INVALID_JSON', 'Corps JSON invalide.');
    }

    const { input, requireDocumentApproval } = await validateSellerDocumentInput(c.env, rawBody);

    // Un document numérique sans fichier R2 reste en attente jusqu'à l'envoi du PDF (Étape 4.2).
    const initialStatus =
      requireDocumentApproval || input.docType === 'digital' ? 'pending' : 'approved';

    const docId = `doc_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`;

    await c.env.DB.prepare(
      `INSERT INTO documents (
         id, seller_id, title, short_summary, full_description,
         category, category_id, doc_type, price_amount, currency,
         country_code, stock_quantity, validation_status, rights_certified
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)`,
    )
      .bind(
        docId,
        authUser.id,
        input.title,
        input.shortSummary,
        input.fullDescription,
        input.categorySlug,
        input.categoryId,
        input.docType,
        input.priceAmount,
        input.currency,
        input.countryCode,
        input.stockQuantity,
        initialStatus,
      )
      .run();

    await recordSecurityEvent(c.env.DB, {
      userId: authUser.id,
      eventType: 'seller_document_created',
      ipAddress: c.req.header('cf-connecting-ip') || c.req.header('x-forwarded-for') || null,
      deviceInfo: c.req.header('x-device-id') || null,
      details: {
        documentId: docId,
        docType: input.docType,
        validationStatus: initialStatus,
      },
    });

    const createdRow = await c.env.DB.prepare(
      `${SELLER_DOCUMENT_SELECT_SQL}
       WHERE d.id = ? AND d.seller_id = ?
       LIMIT 1`,
    )
      .bind(docId, authUser.id)
      .first<SellerDocumentDbRow>();

    return c.json(
      {
        document: formatSellerDocumentRow(createdRow!),
        requiresDigitalFileUpload: input.docType === 'digital',
      },
      201,
    );
  });

  routes.put('/:id', async (c) => {
    const authUser = c.get('authUser')!;
    const docId = c.req.param('id');

    const existing = await c.env.DB.prepare(
      `${SELLER_DOCUMENT_SELECT_SQL}
       WHERE d.id = ? AND d.seller_id = ?
       LIMIT 1`,
    )
      .bind(docId, authUser.id)
      .first<SellerDocumentDbRow>();

    if (!existing) {
      throw new AppError(404, 'DOCUMENT_NOT_FOUND', 'Document introuvable.');
    }

    if (existing.validation_status === 'withdrawn') {
      throw new AppError(
        409,
        'DOCUMENT_WITHDRAWN',
        'Ce document a été retiré par la modération et ne peut plus être modifié.',
      );
    }

    let rawBody: unknown;
    try {
      rawBody = await c.req.json();
    } catch {
      throw new AppError(400, 'INVALID_JSON', 'Corps JSON invalide.');
    }

    const { input, requireDocumentApproval } = await validateSellerDocumentInput(c.env, rawBody);

    if (existing.file_id && input.docType === 'physical') {
      throw new AppError(
        409,
        'DIGITAL_FILE_ATTACHED',
        'Impossible de convertir en document physique tant qu’un fichier numérique est associé.',
      );
    }

    const contentChanged =
      existing.title !== input.title ||
      existing.short_summary !== input.shortSummary ||
      existing.full_description !== input.fullDescription ||
      existing.category !== input.categorySlug ||
      existing.doc_type !== input.docType;

    let nextStatus = existing.validation_status;
    let nextRejectionReason = existing.rejection_reason;

    if (existing.validation_status === 'rejected') {
      nextStatus = requireDocumentApproval || (input.docType === 'digital' && !existing.file_id)
        ? 'pending'
        : 'approved';
      nextRejectionReason = null;
    } else if (existing.validation_status === 'approved' && contentChanged) {
      if (requireDocumentApproval || (input.docType === 'digital' && !existing.file_id)) {
        nextStatus = 'pending';
      }
    }

    await c.env.DB.prepare(
      `UPDATE documents
       SET title = ?,
           short_summary = ?,
           full_description = ?,
           category = ?,
           category_id = ?,
           doc_type = ?,
           price_amount = ?,
           currency = ?,
           country_code = ?,
           stock_quantity = ?,
           validation_status = ?,
           rejection_reason = ?,
           rights_certified = 1,
           updated_at = datetime('now')
       WHERE id = ? AND seller_id = ?`,
    )
      .bind(
        input.title,
        input.shortSummary,
        input.fullDescription,
        input.categorySlug,
        input.categoryId,
        input.docType,
        input.priceAmount,
        input.currency,
        input.countryCode,
        input.stockQuantity,
        nextStatus,
        nextRejectionReason,
        docId,
        authUser.id,
      )
      .run();

    await recordSecurityEvent(c.env.DB, {
      userId: authUser.id,
      eventType: 'seller_document_updated',
      ipAddress: c.req.header('cf-connecting-ip') || c.req.header('x-forwarded-for') || null,
      deviceInfo: c.req.header('x-device-id') || null,
      details: {
        documentId: docId,
        previousStatus: existing.validation_status,
        nextStatus,
        contentChanged,
      },
    });

    const updatedRow = await c.env.DB.prepare(
      `${SELLER_DOCUMENT_SELECT_SQL}
       WHERE d.id = ? AND d.seller_id = ?
       LIMIT 1`,
    )
      .bind(docId, authUser.id)
      .first<SellerDocumentDbRow>();

    return c.json({ document: formatSellerDocumentRow(updatedRow!) });
  });

  routes.post('/:id/cover', async (c) => {
    const authUser = c.get('authUser')!;
    const docId = c.req.param('id');

    const existing = await c.env.DB.prepare(
      `SELECT id, cover_r2_key, validation_status
       FROM documents
       WHERE id = ? AND seller_id = ?
       LIMIT 1`,
    )
      .bind(docId, authUser.id)
      .first<{ id: string; cover_r2_key: string | null; validation_status: string }>();

    if (!existing) {
      throw new AppError(404, 'DOCUMENT_NOT_FOUND', 'Document introuvable.');
    }
    if (existing.validation_status === 'withdrawn') {
      throw new AppError(
        409,
        'DOCUMENT_WITHDRAWN',
        'Ce document a été retiré par la modération et ne peut plus être modifié.',
      );
    }

    let formData: FormData;
    try {
      formData = await c.req.formData();
    } catch {
      throw new AppError(
        400,
        'INVALID_MULTIPART',
        'Envoi multipart/form-data requis pour téléverser une couverture.',
      );
    }

    const fileEntry = formData.get('file');
    if (!fileEntry || typeof fileEntry === 'string') {
      throw new AppError(400, 'MISSING_FILE', 'Fichier de couverture manquant.');
    }

    const file = fileEntry as File;
    const bytes = new Uint8Array(await file.arrayBuffer());
    const stored = await storeSellerDocumentCover(c.env, {
      sellerId: authUser.id,
      documentId: docId,
      previousCoverKey: existing.cover_r2_key,
      claimedMimeType: file.type || '',
      bytes,
    });

    await c.env.DB.prepare(
      `UPDATE documents
       SET cover_r2_key = ?,
           updated_at = datetime('now')
       WHERE id = ? AND seller_id = ?`,
    )
      .bind(stored.r2Key, docId, authUser.id)
      .run();

    await recordSecurityEvent(c.env.DB, {
      userId: authUser.id,
      eventType: 'seller_document_cover_uploaded',
      ipAddress: c.req.header('cf-connecting-ip') || c.req.header('x-forwarded-for') || null,
      deviceInfo: c.req.header('x-device-id') || null,
      details: {
        documentId: docId,
        mimeType: stored.mimeType,
        sizeBytes: stored.sizeBytes,
      },
    });

    const updatedRow = await c.env.DB.prepare(
      `${SELLER_DOCUMENT_SELECT_SQL}
       WHERE d.id = ? AND d.seller_id = ?
       LIMIT 1`,
    )
      .bind(docId, authUser.id)
      .first<SellerDocumentDbRow>();

    return c.json({
      document: formatSellerDocumentRow(updatedRow!),
      cover: {
        mimeType: stored.mimeType,
        sizeBytes: stored.sizeBytes,
        url: `/v1/seller/documents/${docId}/cover`,
      },
    });
  });

  routes.get('/:id/cover', async (c) => {
    const authUser = c.get('authUser')!;
    const docId = c.req.param('id');

    const row = await c.env.DB.prepare(
      `SELECT cover_r2_key
       FROM documents
       WHERE id = ? AND seller_id = ?
       LIMIT 1`,
    )
      .bind(docId, authUser.id)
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
        'Cache-Control': 'private, max-age=300',
        'X-Content-Type-Options': 'nosniff',
      },
    });
  });

  routes.get('/:id/file', async (c) => {
    const authUser = c.get('authUser')!;
    const docId = c.req.param('id');

    const row = await c.env.DB.prepare(
      `SELECT
         df.id,
         df.mime_type,
         df.file_size_bytes,
         df.page_count,
         df.sha256_checksum,
         df.created_at
       FROM document_files df
       INNER JOIN documents d ON d.id = df.document_id
       WHERE d.id = ? AND d.seller_id = ?
       LIMIT 1`,
    )
      .bind(docId, authUser.id)
      .first<{
        id: string;
        mime_type: string;
        file_size_bytes: number;
        page_count: number;
        sha256_checksum: string;
        created_at: string;
      }>();

    if (!row) {
      throw new AppError(404, 'DIGITAL_FILE_NOT_FOUND', 'Aucun fichier numérique associé à ce document.');
    }

    return c.json({
      file: {
        id: row.id,
        mimeType: row.mime_type,
        fileSizeBytes: row.file_size_bytes,
        pageCount: row.page_count,
        sha256Checksum: row.sha256_checksum,
        uploadedAt: row.created_at,
      },
    });
  });

  routes.post('/:id/file', async (c) => {
    const authUser = c.get('authUser')!;
    const docId = c.req.param('id');

    const existing = await c.env.DB.prepare(
      `SELECT
         d.id,
         d.doc_type,
         d.validation_status,
         df.id AS existing_file_id,
         df.r2_key AS existing_r2_key
       FROM documents d
       LEFT JOIN document_files df ON df.document_id = d.id
       WHERE d.id = ? AND d.seller_id = ?
       LIMIT 1`,
    )
      .bind(docId, authUser.id)
      .first<{
        id: string;
        doc_type: string;
        validation_status: string;
        existing_file_id: string | null;
        existing_r2_key: string | null;
      }>();

    if (!existing) {
      throw new AppError(404, 'DOCUMENT_NOT_FOUND', 'Document introuvable.');
    }
    if (existing.doc_type !== 'digital') {
      throw new AppError(
        400,
        'DIGITAL_FILE_NOT_ALLOWED_FOR_PHYSICAL',
        'Un fichier PDF numérique ne peut être associé qu’à un document de type numérique.',
      );
    }
    if (existing.validation_status === 'withdrawn') {
      throw new AppError(
        409,
        'DOCUMENT_WITHDRAWN',
        'Ce document a été retiré par la modération et ne peut plus être modifié.',
      );
    }

    let formData: FormData;
    try {
      formData = await c.req.formData();
    } catch {
      throw new AppError(
        400,
        'INVALID_MULTIPART',
        'Envoi multipart/form-data requis pour téléverser un fichier PDF.',
      );
    }

    const fileEntry = formData.get('file');
    if (!fileEntry || typeof fileEntry === 'string') {
      throw new AppError(400, 'MISSING_FILE', 'Fichier numérique PDF manquant.');
    }

    const rawPageCount = formData.get('pageCount');
    let hintPageCount: number | undefined;
    if (typeof rawPageCount === 'string' && rawPageCount.trim() !== '') {
      if (!/^\d+$/.test(rawPageCount.trim())) {
        throw new AppError(400, 'VALIDATION_ERROR', 'Nombre de pages invalide.');
      }
      const parsedPages = Number.parseInt(rawPageCount.trim(), 10);
      if (parsedPages < 1 || parsedPages > MAX_DIGITAL_PAGE_COUNT) {
        throw new AppError(
          400,
          'VALIDATION_ERROR',
          `Nombre de pages invalide (1 à ${MAX_DIGITAL_PAGE_COUNT}).`,
        );
      }
      hintPageCount = parsedPages;
    }

    const file = fileEntry as File;
    if (file.size > MAX_DIGITAL_FILE_BYTES) {
      throw new AppError(
        413,
        'DIGITAL_FILE_TOO_LARGE',
        'Le fichier numérique dépasse la taille maximale autorisée (25 Mo).',
      );
    }

    const bytes = new Uint8Array(await file.arrayBuffer());
    const stored = await storeSellerDigitalFile(c.env, {
      sellerId: authUser.id,
      documentId: docId,
      previousR2Key: existing.existing_r2_key,
      claimedMimeType: file.type || '',
      bytes,
      hintPageCount,
    });

    const isReplacement = Boolean(existing.existing_file_id);
    if (isReplacement) {
      await c.env.DB.prepare('DELETE FROM document_files WHERE document_id = ?')
        .bind(docId)
        .run();
    }

    await c.env.DB.prepare(
      `INSERT INTO document_files (
         id, document_id, r2_key, mime_type, file_size_bytes, page_count, sha256_checksum
       ) VALUES (?, ?, ?, ?, ?, ?, ?)`,
    )
      .bind(
        stored.fileId,
        docId,
        stored.r2Key,
        stored.mimeType,
        stored.sizeBytes,
        stored.pageCount,
        stored.sha256Checksum,
      )
      .run();

    const salesRules = await getSetting(c.env, 'sales.rules');
    let nextStatus = existing.validation_status;
    let clearRejection = false;

    if (!salesRules.requireDocumentApproval) {
      nextStatus = 'approved';
      clearRejection = true;
    } else if (
      existing.validation_status === 'approved' ||
      existing.validation_status === 'rejected'
    ) {
      nextStatus = 'pending';
      clearRejection = true;
    }

    await c.env.DB.prepare(
      `UPDATE documents
       SET validation_status = ?,
           rejection_reason = CASE WHEN ? = 1 THEN NULL ELSE rejection_reason END,
           updated_at = datetime('now')
       WHERE id = ? AND seller_id = ?`,
    )
      .bind(nextStatus, clearRejection ? 1 : 0, docId, authUser.id)
      .run();

    await recordSecurityEvent(c.env.DB, {
      userId: authUser.id,
      eventType: 'seller_digital_file_uploaded',
      ipAddress: c.req.header('cf-connecting-ip') || c.req.header('x-forwarded-for') || null,
      deviceInfo: c.req.header('x-device-id') || null,
      details: {
        documentId: docId,
        fileId: stored.fileId,
        sizeBytes: stored.sizeBytes,
        pageCount: stored.pageCount,
        sha256: stored.sha256Checksum,
        isReplacement,
        nextStatus,
      },
    });

    const updatedRow = await c.env.DB.prepare(
      `${SELLER_DOCUMENT_SELECT_SQL}
       WHERE d.id = ? AND d.seller_id = ?
       LIMIT 1`,
    )
      .bind(docId, authUser.id)
      .first<SellerDocumentDbRow>();

    const formatted = formatSellerDocumentRow(updatedRow!);
    return c.json(
      {
        document: formatted,
        file: formatted.digitalFile,
      },
      isReplacement ? 200 : 201,
    );
  });

  routes.delete('/:id/file', async (c) => {
    const authUser = c.get('authUser')!;
    const docId = c.req.param('id');

    const existing = await c.env.DB.prepare(
      `SELECT
         d.id,
         d.validation_status,
         df.id AS file_id,
         df.r2_key AS r2_key
       FROM documents d
       LEFT JOIN document_files df ON df.document_id = d.id
       WHERE d.id = ? AND d.seller_id = ?
       LIMIT 1`,
    )
      .bind(docId, authUser.id)
      .first<{
        id: string;
        validation_status: string;
        file_id: string | null;
        r2_key: string | null;
      }>();

    if (!existing) {
      throw new AppError(404, 'DOCUMENT_NOT_FOUND', 'Document introuvable.');
    }
    if (existing.validation_status === 'withdrawn') {
      throw new AppError(
        409,
        'DOCUMENT_WITHDRAWN',
        'Ce document a été retiré par la modération et ne peut plus être modifié.',
      );
    }
    if (!existing.file_id || !existing.r2_key) {
      throw new AppError(404, 'DIGITAL_FILE_NOT_FOUND', 'Aucun fichier numérique associé à ce document.');
    }

    await c.env.DOCS_BUCKET.delete(existing.r2_key);
    await c.env.DB.prepare('DELETE FROM document_files WHERE id = ?')
      .bind(existing.file_id)
      .run();

    // Un document numérique sans fichier ne doit pas rester publié dans le catalogue
    const nextStatus =
      existing.validation_status === 'approved' ? 'pending' : existing.validation_status;

    await c.env.DB.prepare(
      `UPDATE documents
       SET validation_status = ?,
           updated_at = datetime('now')
       WHERE id = ? AND seller_id = ?`,
    )
      .bind(nextStatus, docId, authUser.id)
      .run();

    await recordSecurityEvent(c.env.DB, {
      userId: authUser.id,
      eventType: 'seller_digital_file_deleted',
      ipAddress: c.req.header('cf-connecting-ip') || c.req.header('x-forwarded-for') || null,
      deviceInfo: c.req.header('x-device-id') || null,
      details: {
        documentId: docId,
        fileId: existing.file_id,
        nextStatus,
      },
    });

    const updatedRow = await c.env.DB.prepare(
      `${SELLER_DOCUMENT_SELECT_SQL}
       WHERE d.id = ? AND d.seller_id = ?
       LIMIT 1`,
    )
      .bind(docId, authUser.id)
      .first<SellerDocumentDbRow>();

    return c.json({ document: formatSellerDocumentRow(updatedRow!) });
  });

  routes.patch('/:id/stock', async (c) => {
    const authUser = c.get('authUser')!;
    const docId = c.req.param('id');

    let body: Record<string, unknown>;
    try {
      const raw = await c.req.json();
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
        throw new Error('invalid');
      }
      body = raw as Record<string, unknown>;
    } catch {
      throw new AppError(400, 'VALIDATION_ERROR', 'Corps JSON invalide pour la mise à jour du stock.');
    }

    const mode = body.mode === 'delta' ? 'delta' : body.mode === 'set' ? 'set' : ('invalid' as 'set');
    const quantity = typeof body.quantity === 'number' ? body.quantity : Number.NaN;
    const note = typeof body.note === 'string' ? body.note : null;

    const result = await adjustSellerDocumentStock(c.env, {
      sellerId: authUser.id,
      documentId: docId,
      mode,
      quantity,
      note,
    });

    return c.json({ stock: result });
  });

  routes.get('/:id/stock-movements', async (c) => {
    const authUser = c.get('authUser')!;
    const docId = c.req.param('id');
    const limit = parseBoundedInt(c.req.query('limit'), 30, 1, 100);
    const history = await listSellerDocumentStockHistory(c.env, {
      sellerId: authUser.id,
      documentId: docId,
      limit,
    });
    return c.json(history);
  });

  return routes;
}
