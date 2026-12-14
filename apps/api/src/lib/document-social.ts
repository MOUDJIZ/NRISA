import type { EnvBindings } from '../types/env';
import { parseBoundedInt } from './admin-audit';
import { AppError } from './errors';
import {
  assertRateLimitAllowed,
  buildAuthRateLimitKeys,
  checkRateLimitBuckets,
  recordRateLimitHit,
  type ProgressiveLockPolicy,
} from './rate-limit';

export const REVIEW_COMMENT_MAX_LENGTH = 1000;

export const REVIEW_WRITE_POLICY: ProgressiveLockPolicy = {
  windowSeconds: 15 * 60,
  maxAttemptsBeforeLock: 15,
  lockDurationsSeconds: [60, 300, 900],
};

export interface DocumentReviewItem {
  id: string;
  documentId: string;
  userId: string;
  authorName: string;
  rating: number;
  comment: string;
  isOwnReview: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface DocumentReviewsSummary {
  average: number;
  count: number;
  distribution: Record<1 | 2 | 3 | 4 | 5, number>;
}

export interface DocumentReviewsPage {
  summary: DocumentReviewsSummary;
  myReview: DocumentReviewItem | null;
  reviews: DocumentReviewItem[];
  total: number;
  limit: number;
  offset: number;
  hasMore: boolean;
}

export interface ToggleFavoriteResult {
  documentId: string;
  isFavorite: boolean;
  favoritesCount: number;
}

interface ApprovedDocumentRow {
  id: string;
  seller_id: string;
}

interface ReviewDbRow {
  id: string;
  document_id: string;
  user_id: string;
  author_name: string;
  rating: number;
  comment: string;
  created_at: string;
  updated_at: string;
}

const VALID_DOCUMENT_ID_REGEX = /^[a-zA-Z0-9_-]{1,80}$/;

function assertValidDocumentId(documentId: string): string {
  const clean = documentId.trim();
  if (!VALID_DOCUMENT_ID_REGEX.test(clean)) {
    throw new AppError(400, 'VALIDATION_ERROR', 'Identifiant de document invalide.');
  }
  return clean;
}

async function assertApprovedDocumentExists(
  db: D1Database,
  documentId: string,
): Promise<ApprovedDocumentRow> {
  const cleanId = assertValidDocumentId(documentId);
  const doc = await db
    .prepare(
      `SELECT d.id, d.seller_id
       FROM documents d
       INNER JOIN users u ON u.id = d.seller_id
       WHERE d.id = ?
         AND d.validation_status = 'approved'
         AND u.status = 'active'
       LIMIT 1`,
    )
    .bind(cleanId)
    .first<ApprovedDocumentRow>();

  if (!doc) {
    throw new AppError(404, 'DOCUMENT_NOT_FOUND', 'Document introuvable ou indisponible.');
  }
  return doc;
}

function sanitizeReviewComment(raw: unknown): string {
  if (raw === undefined || raw === null) {
    return '';
  }
  if (typeof raw !== 'string') {
    throw new AppError(400, 'VALIDATION_ERROR', 'Le commentaire doit être une chaîne de caractères.');
  }
  const cleaned = Array.from(raw)
    .filter((ch) => {
      const code = ch.charCodeAt(0);
      return code === 9 || code === 10 || code === 13 || (code >= 32 && code !== 127);
    })
    .join('')
    .trim();
  if (cleaned.length > REVIEW_COMMENT_MAX_LENGTH) {
    throw new AppError(
      400,
      'VALIDATION_ERROR',
      `Le commentaire ne doit pas dépasser ${REVIEW_COMMENT_MAX_LENGTH} caractères.`,
    );
  }
  return cleaned;
}

export function validateReviewPayload(raw: unknown): { rating: number; comment: string } {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new AppError(400, 'VALIDATION_ERROR', 'Corps de requête invalide.');
  }
  const body = raw as Record<string, unknown>;
  const allowedKeys = new Set(['rating', 'comment']);
  for (const key of Object.keys(body)) {
    if (!allowedKeys.has(key)) {
      throw new AppError(400, 'VALIDATION_ERROR', `Champ inattendu : ${key}.`);
    }
  }

  const rating = body.rating;
  if (typeof rating !== 'number' || !Number.isInteger(rating) || rating < 1 || rating > 5) {
    throw new AppError(400, 'VALIDATION_ERROR', 'La note doit être un entier entre 1 et 5.');
  }

  const comment = sanitizeReviewComment(body.comment);
  return { rating, comment };
}

function mapReviewRow(row: ReviewDbRow, viewerUserId: string | null): DocumentReviewItem {
  return {
    id: row.id,
    documentId: row.document_id,
    userId: row.user_id,
    authorName: row.author_name,
    rating: row.rating,
    comment: row.comment,
    isOwnReview: Boolean(viewerUserId && row.user_id === viewerUserId),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export async function getDocumentReviewsSummary(
  db: D1Database,
  documentId: string,
): Promise<DocumentReviewsSummary> {
  const rows = await db
    .prepare(
      `SELECT rating, COUNT(*) AS cnt
       FROM document_reviews
       WHERE document_id = ?
       GROUP BY rating`,
    )
    .bind(documentId)
    .all<{ rating: number; cnt: number }>();

  const distribution: Record<1 | 2 | 3 | 4 | 5, number> = {
    1: 0,
    2: 0,
    3: 0,
    4: 0,
    5: 0,
  };
  let totalCount = 0;
  let weightedSum = 0;

  for (const row of rows.results) {
    const r = row.rating;
    const c = Number(row.cnt) || 0;
    if (r === 1 || r === 2 || r === 3 || r === 4 || r === 5) {
      distribution[r] = c;
      totalCount += c;
      weightedSum += r * c;
    }
  }

  const average = totalCount > 0 ? Math.round((weightedSum / totalCount) * 10) / 10 : 0;
  return {
    average,
    count: totalCount,
    distribution,
  };
}

export async function listDocumentReviews(
  env: EnvBindings,
  documentId: string,
  options: {
    viewerUserId?: string | null;
    limit?: string | undefined;
    offset?: string | undefined;
  } = {},
): Promise<DocumentReviewsPage> {
  const doc = await assertApprovedDocumentExists(env.DB, documentId);
  const limit = parseBoundedInt(options.limit, 20, 1, 50);
  const offset = parseBoundedInt(options.offset, 0, 0, 10_000);
  const viewerUserId = options.viewerUserId ?? null;

  const [summary, listRes, myRow] = await Promise.all([
    getDocumentReviewsSummary(env.DB, doc.id),
    env.DB.prepare(
      `SELECT
         r.id,
         r.document_id,
         r.user_id,
         u.full_name AS author_name,
         r.rating,
         r.comment,
         r.created_at,
         r.updated_at
       FROM document_reviews r
       INNER JOIN users u ON u.id = r.user_id
       WHERE r.document_id = ?
       ORDER BY r.updated_at DESC, r.rowid DESC
       LIMIT ? OFFSET ?`,
    )
      .bind(doc.id, limit, offset)
      .all<ReviewDbRow>(),
    viewerUserId
      ? env.DB.prepare(
          `SELECT
             r.id,
             r.document_id,
             r.user_id,
             u.full_name AS author_name,
             r.rating,
             r.comment,
             r.created_at,
             r.updated_at
           FROM document_reviews r
           INNER JOIN users u ON u.id = r.user_id
           WHERE r.document_id = ? AND r.user_id = ?
           LIMIT 1`,
        )
          .bind(doc.id, viewerUserId)
          .first<ReviewDbRow>()
      : Promise.resolve(null),
  ]);

  const reviews = listRes.results.map((r) => mapReviewRow(r, viewerUserId));
  const total = summary.count;

  return {
    summary,
    myReview: myRow ? mapReviewRow(myRow, viewerUserId) : null,
    reviews,
    total,
    limit,
    offset,
    hasMore: offset + reviews.length < total,
  };
}

export async function upsertMyDocumentReview(
  env: EnvBindings,
  params: {
    documentId: string;
    userId: string;
    rawBody: unknown;
    ipAddress: string | null;
  },
): Promise<{ review: DocumentReviewItem; summary: DocumentReviewsSummary }> {
  const rateKeys = await buildAuthRateLimitKeys({
    scope: 'document_review',
    ipAddress: params.ipAddress,
    userId: params.userId,
  });
  const rateCheck = await checkRateLimitBuckets(env.DB, rateKeys, REVIEW_WRITE_POLICY);
  if (!rateCheck.allowed) {
    assertRateLimitAllowed(rateCheck);
  }

  const input = validateReviewPayload(params.rawBody);
  const doc = await assertApprovedDocumentExists(env.DB, params.documentId);

  if (doc.seller_id === params.userId) {
    throw new AppError(
      400,
      'SELF_REVIEW_NOT_ALLOWED',
      'Vous ne pouvez pas évaluer votre propre document.',
    );
  }

  await recordRateLimitHit(env.DB, rateKeys, REVIEW_WRITE_POLICY);

  const reviewId = `rev_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`;

  await env.DB.prepare(
    `INSERT INTO document_reviews (id, document_id, user_id, rating, comment, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, datetime('now'), datetime('now'))
     ON CONFLICT(document_id, user_id) DO UPDATE SET
       rating = excluded.rating,
       comment = excluded.comment,
       updated_at = datetime('now')`,
  )
    .bind(reviewId, doc.id, params.userId, input.rating, input.comment)
    .run();

  const [savedRow, summary] = await Promise.all([
    env.DB.prepare(
      `SELECT
         r.id,
         r.document_id,
         r.user_id,
         u.full_name AS author_name,
         r.rating,
         r.comment,
         r.created_at,
         r.updated_at
       FROM document_reviews r
       INNER JOIN users u ON u.id = r.user_id
       WHERE r.document_id = ? AND r.user_id = ?
       LIMIT 1`,
    )
      .bind(doc.id, params.userId)
      .first<ReviewDbRow>(),
    getDocumentReviewsSummary(env.DB, doc.id),
  ]);

  if (!savedRow) {
    throw new AppError(500, 'INTERNAL_ERROR', "Impossible d'enregistrer votre avis.");
  }

  return {
    review: mapReviewRow(savedRow, params.userId),
    summary,
  };
}

export async function deleteMyDocumentReview(
  env: EnvBindings,
  documentId: string,
  userId: string,
): Promise<{ deleted: boolean; summary: DocumentReviewsSummary }> {
  const doc = await assertApprovedDocumentExists(env.DB, documentId);
  const res = await env.DB.prepare(
    'DELETE FROM document_reviews WHERE document_id = ? AND user_id = ?',
  )
    .bind(doc.id, userId)
    .run();

  const summary = await getDocumentReviewsSummary(env.DB, doc.id);
  return {
    deleted: (res.meta?.changes ?? 0) > 0,
    summary,
  };
}

export async function listUserFavoriteIds(
  env: EnvBindings,
  userId: string,
): Promise<{ favoriteIds: string[]; total: number }> {
  const res = await env.DB.prepare(
    `SELECT f.document_id
     FROM document_favorites f
     INNER JOIN documents d ON d.id = f.document_id
     INNER JOIN users u ON u.id = d.seller_id
     WHERE f.user_id = ?
       AND d.validation_status = 'approved'
       AND u.status = 'active'
     ORDER BY f.created_at DESC`,
  )
    .bind(userId)
    .all<{ document_id: string }>();

  const favoriteIds = res.results.map((r) => r.document_id);
  return {
    favoriteIds,
    total: favoriteIds.length,
  };
}

export async function addUserFavorite(
  env: EnvBindings,
  userId: string,
  documentId: string,
): Promise<ToggleFavoriteResult> {
  const doc = await assertApprovedDocumentExists(env.DB, documentId);

  await env.DB.prepare(
    `INSERT OR IGNORE INTO document_favorites (user_id, document_id, created_at)
     VALUES (?, ?, datetime('now'))`,
  )
    .bind(userId, doc.id)
    .run();

  const countRow = await env.DB.prepare(
    'SELECT COUNT(*) AS cnt FROM document_favorites WHERE document_id = ?',
  )
    .bind(doc.id)
    .first<{ cnt: number }>();

  return {
    documentId: doc.id,
    isFavorite: true,
    favoritesCount: Number(countRow?.cnt) || 0,
  };
}

export async function removeUserFavorite(
  env: EnvBindings,
  userId: string,
  documentId: string,
): Promise<ToggleFavoriteResult> {
  const cleanId = assertValidDocumentId(documentId);

  await env.DB.prepare(
    'DELETE FROM document_favorites WHERE user_id = ? AND document_id = ?',
  )
    .bind(userId, cleanId)
    .run();

  const countRow = await env.DB.prepare(
    'SELECT COUNT(*) AS cnt FROM document_favorites WHERE document_id = ?',
  )
    .bind(cleanId)
    .first<{ cnt: number }>();

  return {
    documentId: cleanId,
    isFavorite: false,
    favoritesCount: Number(countRow?.cnt) || 0,
  };
}
