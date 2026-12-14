import { Hono } from 'hono';
import type { AppContext } from '../types/env';
import {
  getCatalogDocumentById,
  listCatalogCategories,
  listCatalogDocuments,
  loadCatalogCoverObject,
  parseCatalogCoverParams,
  parseCatalogSearchParams,
  parseCountryQueryParam,
} from '../lib/catalog';
import {
  deleteMyDocumentReview,
  listDocumentReviews,
  upsertMyDocumentReview,
} from '../lib/document-social';
import { AppError } from '../lib/errors';
import { recordSecurityEvent } from '../lib/security-alerts';
import { optionalAuth, requireAuth, requireRole } from '../middleware/auth';
import { VALID_REPORT_CATEGORIES, type DocumentReportCategory } from './admin-reports';

export function createCatalogRoutes() {
  const routes = new Hono<AppContext>();

  routes.use('*', optionalAuth);

  routes.get('/categories', async (c) => {
    const country = parseCountryQueryParam(c.req.query('country'));
    const categories = await listCatalogCategories(c.env, { country });
    c.header('Cache-Control', 'public, max-age=60, stale-while-revalidate=300');
    c.header('Vary', 'Authorization');
    return c.json({ categories });
  });

  routes.get('/documents', async (c) => {
    const params = parseCatalogSearchParams({
      q: c.req.query('q'),
      category: c.req.query('category'),
      type: c.req.query('type'),
      country: c.req.query('country'),
      minPrice: c.req.query('minPrice'),
      maxPrice: c.req.query('maxPrice'),
      inStock: c.req.query('inStock'),
      favoritesOnly: c.req.query('favoritesOnly'),
      compact: c.req.query('compact'),
      sort: c.req.query('sort'),
      limit: c.req.query('limit'),
      offset: c.req.query('offset'),
    });

    const authUser = c.get('authUser');
    const isAuthenticated = Boolean(authUser);
    const result = await listCatalogDocuments(c.env, params, {
      isAuthenticated,
      userId: authUser?.id ?? null,
    });
    c.header(
      'Cache-Control',
      isAuthenticated
        ? 'private, max-age=30'
        : 'public, max-age=30, stale-while-revalidate=120',
    );
    c.header('Vary', 'Authorization');
    return c.json(result);
  });

  routes.get('/documents/:id', async (c) => {
    const authUser = c.get('authUser');
    const isAuthenticated = Boolean(authUser);
    const document = await getCatalogDocumentById(c.env, c.req.param('id'), {
      isAuthenticated,
      userId: authUser?.id ?? null,
    });
    c.header(
      'Cache-Control',
      isAuthenticated
        ? 'private, max-age=30'
        : 'public, max-age=60, stale-while-revalidate=180',
    );
    c.header('Vary', 'Authorization');
    return c.json({ document });
  });

  routes.get('/documents/:id/reviews', async (c) => {
    const authUser = c.get('authUser');
    const page = await listDocumentReviews(c.env, c.req.param('id'), {
      viewerUserId: authUser?.id ?? null,
      limit: c.req.query('limit'),
      offset: c.req.query('offset'),
    });
    c.header('Vary', 'Authorization');
    return c.json(page);
  });

  routes.put('/documents/:id/reviews/me', requireAuth, requireRole('client'), async (c) => {
    const authUser = c.get('authUser')!;
    let raw: unknown;
    try {
      raw = await c.req.json();
    } catch {
      throw new AppError(400, 'INVALID_JSON', 'Corps JSON invalide.');
    }
    const ipAddress = c.req.header('cf-connecting-ip') || c.req.header('x-forwarded-for') || null;
    const result = await upsertMyDocumentReview(c.env, {
      documentId: c.req.param('id'),
      userId: authUser.id,
      rawBody: raw,
      ipAddress,
    });
    return c.json(result);
  });

  routes.delete('/documents/:id/reviews/me', requireAuth, requireRole('client'), async (c) => {
    const authUser = c.get('authUser')!;
    const result = await deleteMyDocumentReview(c.env, c.req.param('id'), authUser.id);
    return c.json(result);
  });

  routes.get('/documents/:id/cover', async (c) => {
    parseCatalogCoverParams({
      w: c.req.query('w'),
      q: c.req.query('q'),
    });
    const cover = await loadCatalogCoverObject(c.env, c.req.param('id'), {
      ifNoneMatch: c.req.header('If-None-Match'),
    });

    const baseHeaders = {
      ETag: cover.etag,
      'Cache-Control': 'public, max-age=86400, stale-while-revalidate=604800',
      Vary: 'Accept',
      'X-Content-Type-Options': 'nosniff',
    };

    if (cover.notModified) {
      return new Response(null, { status: 304, headers: baseHeaders });
    }

    return new Response(cover.body, {
      status: 200,
      headers: {
        ...baseHeaders,
        'Content-Type': cover.contentType,
      },
    });
  });

  routes.post('/documents/:id/report', requireAuth, requireRole('client'), async (c) => {
    const authUser = c.get('authUser')!;
    const documentId = c.req.param('id');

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
    const rawCategory =
      typeof body.category === 'string' && body.category.trim() !== ''
        ? body.category.trim().toLowerCase()
        : 'other';
    if (!VALID_REPORT_CATEGORIES.has(rawCategory as DocumentReportCategory)) {
      throw new AppError(
        400,
        'VALIDATION_ERROR',
        'Catégorie de signalement invalide (copyright, illegal_content, misleading, inappropriate, spam ou other).',
      );
    }

    const rawReason = body.reason;
    if (typeof rawReason !== 'string' || rawReason.trim().length < 5 || rawReason.trim().length > 500) {
      throw new AppError(
        400,
        'VALIDATION_ERROR',
        'Veuillez préciser le motif du signalement (5 à 500 caractères).',
      );
    }

    let details: string | null = null;
    if (body.details !== undefined && body.details !== null) {
      if (typeof body.details !== 'string' || body.details.trim().length > 1000) {
        throw new AppError(
          400,
          'VALIDATION_ERROR',
          'Les détails complémentaires ne doivent pas dépasser 1000 caractères.',
        );
      }
      details = body.details.trim() || null;
    }

    const doc = await c.env.DB.prepare(
      `SELECT id, seller_id, title, validation_status
       FROM documents
       WHERE id = ?
       LIMIT 1`,
    )
      .bind(documentId)
      .first<{ id: string; seller_id: string; title: string; validation_status: string }>();

    if (!doc || doc.validation_status !== 'approved') {
      throw new AppError(404, 'DOCUMENT_NOT_FOUND', 'Document introuvable ou indisponible.');
    }

    if (doc.seller_id === authUser.id) {
      throw new AppError(
        400,
        'SELF_REPORT_NOT_ALLOWED',
        'Vous ne pouvez pas signaler votre propre document.',
      );
    }

    const existingOpen = await c.env.DB.prepare(
      `SELECT id
       FROM disputes
       WHERE document_id = ? AND reporter_id = ? AND status IN ('open', 'in_review')
       LIMIT 1`,
    )
      .bind(documentId, authUser.id)
      .first<{ id: string }>();

    if (existingOpen) {
      throw new AppError(
        409,
        'REPORT_ALREADY_OPEN',
        'Vous avez déjà un signalement en cours pour ce document.',
      );
    }

    const reportId = `rep_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`;
    const reason = rawReason.trim();
    const category = rawCategory as DocumentReportCategory;

    await c.env.DB.prepare(
      `INSERT INTO disputes (id, document_id, reporter_id, category, reason, details, status)
       VALUES (?, ?, ?, ?, ?, ?, 'open')`,
    )
      .bind(reportId, documentId, authUser.id, category, reason, details)
      .run();

    const ipAddress = c.req.header('cf-connecting-ip') || c.req.header('x-forwarded-for') || null;
    await recordSecurityEvent(c.env.DB, {
      userId: authUser.id,
      eventType: 'document_reported',
      ipAddress,
      deviceInfo: c.req.header('user-agent') || null,
      details: {
        reportId,
        documentId,
        sellerId: doc.seller_id,
        category,
      },
    });

    const created = await c.env.DB.prepare(
      `SELECT id, document_id, category, reason, details, status, created_at
       FROM disputes
       WHERE id = ?
       LIMIT 1`,
    )
      .bind(reportId)
      .first<{
        id: string;
        document_id: string;
        category: string;
        reason: string;
        details: string | null;
        status: string;
        created_at: string;
      }>();

    return c.json(
      {
        report: {
          id: created!.id,
          documentId: created!.document_id,
          category: created!.category,
          reason: created!.reason,
          details: created!.details,
          status: created!.status,
          createdAt: created!.created_at,
        },
      },
      201,
    );
  });

  return routes;
}
