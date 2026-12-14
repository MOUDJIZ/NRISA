import type { EnvBindings } from '../types/env';
import { parseBoundedInt } from './admin-audit';
import { AppError } from './errors';
import { getSetting } from './settings';

export type DocumentType = 'physical' | 'digital';
export type DocumentValidationStatus = 'pending' | 'approved' | 'rejected' | 'withdrawn';
export type CatalogSortOption = 'recent' | 'price_asc' | 'price_desc' | 'rating_desc' | 'title_asc';

export interface CatalogCategorySummary {
  id: string;
  slug: string;
  name: string;
  description: string;
  iconName: string;
  displayOrder: number;
  documentCount: number;
}

export interface CatalogDocumentCategoryRef {
  id: string | null;
  slug: string;
  name: string;
}

export interface CatalogDocumentSummary {
  id: string;
  title: string;
  shortSummary: string;
  summaryTruncated: boolean;
  category: CatalogDocumentCategoryRef;
  docType: DocumentType;
  priceAmount: number;
  currency: string;
  countryCode: string;
  hasCover: boolean;
  coverUrl: string | null;
  inStock: boolean;
  pageCount: number | null;
  sellerName: string;
  ratingAverage: number;
  ratingCount: number;
  favoritesCount: number;
  isFavorite: boolean;
  createdAt: string;
}

export interface CatalogDocumentDetail {
  id: string;
  accessLevel: 'visitor_preview' | 'authenticated_full';
  title: string;
  shortSummary: string;
  fullDescription: string | null;
  category: CatalogDocumentCategoryRef;
  docType: DocumentType;
  priceAmount: number;
  currency: string;
  countryCode: string;
  hasCover: boolean;
  coverUrl: string | null;
  inStock: boolean;
  stockQuantity: number | null;
  pageCount: number | null;
  rightsCertified: boolean;
  seller: {
    id: string;
    fullName: string;
  };
  requiresAuthForFullText: boolean;
  requiresAuthForPurchase: boolean;
  ratingAverage: number;
  ratingCount: number;
  favoritesCount: number;
  isFavorite: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface CatalogSearchParams {
  q?: string;
  category?: string;
  type?: DocumentType;
  country?: string;
  minPrice?: number;
  maxPrice?: number;
  inStock?: boolean;
  favoritesOnly?: boolean;
  compact?: boolean;
  sort: CatalogSortOption;
  limit: number;
  offset: number;
}

export interface CatalogListResult {
  documents: CatalogDocumentSummary[];
  total: number;
  visibleTotal: number;
  limit: number;
  offset: number;
  hasMore: boolean;
  nextOffset: number | null;
  compact: boolean;
  actor: 'visitor' | 'user';
  visitorLimited: boolean;
  visitorRules: {
    summaryMaxChars: number;
    maxPublicDocuments: number;
  };
  filtersApplied: {
    q: string | null;
    category: string | null;
    type: DocumentType | null;
    country: string | null;
    minPrice: number | null;
    maxPrice: number | null;
    inStock: boolean | null;
    favoritesOnly: boolean;
    compact: boolean;
    sort: CatalogSortOption;
  };
}

interface CatalogDocumentDbRow {
  id: string;
  seller_id: string;
  seller_name: string;
  title: string;
  short_summary: string;
  full_description?: string;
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
  rights_certified: number;
  page_count: number | null;
  rating_average: number | null;
  rating_count: number | null;
  favorites_count: number | null;
  is_favorite: number | null;
  created_at: string;
  updated_at: string;
}

interface CatalogCategoryDbRow {
  id: string;
  slug: string;
  name: string;
  description: string;
  icon_name: string;
  display_order: number;
  document_count: number;
}

const VALID_DOC_TYPES = new Set<DocumentType>(['physical', 'digital']);
const VALID_SORTS = new Set<CatalogSortOption>([
  'recent',
  'price_asc',
  'price_desc',
  'rating_desc',
  'title_asc',
]);
const VALID_CATEGORY_REGEX = /^[a-zA-Z0-9_-]{1,80}$/;
const VALID_COUNTRY_REGEX = /^[A-Za-z]{2}$/;

const SORT_ORDER_SQL: Record<CatalogSortOption, string> = {
  recent: 'd.created_at DESC, d.rowid DESC',
  price_asc: 'd.price_amount ASC, d.created_at DESC',
  price_desc: 'd.price_amount DESC, d.created_at DESC',
  rating_desc: 'rating_average DESC, rating_count DESC, d.created_at DESC, d.rowid DESC',
  title_asc: 'LOWER(d.title) ASC, d.created_at DESC',
};

function escapeSqlLike(input: string): string {
  return input.replace(/[\\%_]/g, (ch) => `\\${ch}`);
}

export function truncateSummaryForVisitor(
  text: string,
  maxChars: number,
): { summary: string; truncated: boolean } {
  const normalized = text.trim();
  if (normalized.length <= maxChars) {
    return { summary: normalized, truncated: false };
  }
  const clipped = normalized.slice(0, Math.max(1, maxChars - 1)).trimEnd();
  return { summary: `${clipped}…`, truncated: true };
}

function parseOptionalNonNegInt(raw: string | undefined, paramName: string): number | undefined {
  if (raw === undefined || raw.trim() === '') return undefined;
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) {
    throw new AppError(400, 'VALIDATION_ERROR', `Paramètre ${paramName} invalide.`);
  }
  const parsed = Number.parseInt(trimmed, 10);
  if (!Number.isSafeInteger(parsed) || parsed < 0) {
    throw new AppError(400, 'VALIDATION_ERROR', `Paramètre ${paramName} invalide.`);
  }
  return parsed;
}

export function parseCountryQueryParam(raw: string | undefined): string | undefined {
  if (raw === undefined || raw.trim() === '') return undefined;
  const trimmed = raw.trim();
  if (!VALID_COUNTRY_REGEX.test(trimmed)) {
    throw new AppError(400, 'VALIDATION_ERROR', 'Code pays invalide (format ISO à 2 lettres).');
  }
  return trimmed.toUpperCase();
}

export function parseCatalogSearchParams(query: Record<string, string | undefined>): CatalogSearchParams {
  const rawQ = query.q?.trim();
  if (rawQ && rawQ.length > 100) {
    throw new AppError(400, 'VALIDATION_ERROR', 'La recherche ne doit pas dépasser 100 caractères.');
  }

  const rawCategory = query.category?.trim();
  if (rawCategory && !VALID_CATEGORY_REGEX.test(rawCategory)) {
    throw new AppError(400, 'VALIDATION_ERROR', 'Identifiant ou slug de catégorie invalide.');
  }

  const rawType = query.type?.trim();
  if (rawType && !VALID_DOC_TYPES.has(rawType as DocumentType)) {
    throw new AppError(400, 'VALIDATION_ERROR', 'Type de document invalide (physical ou digital).');
  }

  const country = parseCountryQueryParam(query.country);
  const minPrice = parseOptionalNonNegInt(query.minPrice, 'minPrice');
  const maxPrice = parseOptionalNonNegInt(query.maxPrice, 'maxPrice');
  if (minPrice !== undefined && maxPrice !== undefined && minPrice > maxPrice) {
    throw new AppError(
      400,
      'VALIDATION_ERROR',
      'Le prix minimum ne peut pas dépasser le prix maximum.',
    );
  }

  let inStock: boolean | undefined;
  if (query.inStock !== undefined && query.inStock.trim() !== '') {
    const clean = query.inStock.trim().toLowerCase();
    if (clean !== 'true' && clean !== 'false') {
      throw new AppError(400, 'VALIDATION_ERROR', 'Paramètre inStock invalide (true ou false).');
    }
    inStock = clean === 'true';
  }

  let favoritesOnly = false;
  if (query.favoritesOnly !== undefined && query.favoritesOnly.trim() !== '') {
    const cleanFav = query.favoritesOnly.trim().toLowerCase();
    if (cleanFav === 'true' || cleanFav === '1') {
      favoritesOnly = true;
    } else if (cleanFav === 'false' || cleanFav === '0') {
      favoritesOnly = false;
    } else {
      throw new AppError(400, 'VALIDATION_ERROR', 'Paramètre favoritesOnly invalide (true ou false).');
    }
  }

  let compact = false;
  if (query.compact !== undefined && query.compact.trim() !== '') {
    const cleanCompact = query.compact.trim().toLowerCase();
    if (cleanCompact === 'true' || cleanCompact === '1') {
      compact = true;
    } else if (cleanCompact === 'false' || cleanCompact === '0') {
      compact = false;
    } else {
      throw new AppError(400, 'VALIDATION_ERROR', 'Paramètre compact invalide (true ou false).');
    }
  }

  const rawSort = query.sort?.trim() || 'recent';
  if (!VALID_SORTS.has(rawSort as CatalogSortOption)) {
    throw new AppError(400, 'VALIDATION_ERROR', 'Option de tri invalide.');
  }

  return {
    ...(rawQ ? { q: rawQ } : {}),
    ...(rawCategory ? { category: rawCategory } : {}),
    ...(rawType ? { type: rawType as DocumentType } : {}),
    ...(country ? { country } : {}),
    ...(minPrice !== undefined ? { minPrice } : {}),
    ...(maxPrice !== undefined ? { maxPrice } : {}),
    ...(inStock !== undefined ? { inStock } : {}),
    favoritesOnly,
    compact,
    sort: rawSort as CatalogSortOption,
    limit: parseBoundedInt(query.limit, compact ? 10 : 20, 1, 50),
    offset: parseBoundedInt(query.offset, 0, 0, 10_000),
  };
}

function resolveAllowedDocTypes(salesRules: { allowPhysical: boolean; allowDigital: boolean }): DocumentType[] {
  const out: DocumentType[] = [];
  if (salesRules.allowPhysical) out.push('physical');
  if (salesRules.allowDigital) out.push('digital');
  return out;
}

function resolveCategoryRef(row: CatalogDocumentDbRow): CatalogDocumentCategoryRef {
  return {
    id: row.resolved_category_id ?? row.category_id,
    slug: row.resolved_category_slug ?? row.category,
    name: row.resolved_category_name ?? row.category,
  };
}

function buildPublicWhereClause(
  params: CatalogSearchParams,
  allowedTypes: DocumentType[],
  userId: string | null = null,
): { whereSql: string; bindings: unknown[]; impossible: boolean } {
  if (allowedTypes.length === 0) {
    return { whereSql: '', bindings: [], impossible: true };
  }
  if (params.type && !allowedTypes.includes(params.type)) {
    return { whereSql: '', bindings: [], impossible: true };
  }

  const conditions: string[] = ["d.validation_status = 'approved'", "u.status = 'active'"];
  const bindings: unknown[] = [];

  if (params.type) {
    conditions.push('d.doc_type = ?');
    bindings.push(params.type);
  } else {
    const placeholders = allowedTypes.map(() => '?').join(', ');
    conditions.push(`d.doc_type IN (${placeholders})`);
    bindings.push(...allowedTypes);
  }

  if (params.q) {
    const pattern = `%${escapeSqlLike(params.q)}%`;
    conditions.push(
      "(LOWER(d.title) LIKE LOWER(?) ESCAPE '\\' OR LOWER(d.short_summary) LIKE LOWER(?) ESCAPE '\\' OR LOWER(d.category) LIKE LOWER(?) ESCAPE '\\' OR LOWER(COALESCE(c.name, '')) LIKE LOWER(?) ESCAPE '\\')",
    );
    bindings.push(pattern, pattern, pattern, pattern);
  }

  if (params.category) {
    conditions.push('(c.slug = ? OR c.id = ? OR d.category = ? OR d.category_id = ?)');
    bindings.push(params.category, params.category, params.category, params.category);
  }

  if (params.country) {
    conditions.push('d.country_code = ?');
    bindings.push(params.country);
  }

  if (params.minPrice !== undefined) {
    conditions.push('d.price_amount >= ?');
    bindings.push(params.minPrice);
  }

  if (params.maxPrice !== undefined) {
    conditions.push('d.price_amount <= ?');
    bindings.push(params.maxPrice);
  }

  if (params.inStock === true) {
    conditions.push("(d.doc_type = 'digital' OR d.stock_quantity > 0)");
  } else if (params.inStock === false) {
    conditions.push("(d.doc_type = 'physical' AND d.stock_quantity = 0)");
  }

  if (params.favoritesOnly) {
    if (!userId) {
      throw new AppError(401, 'UNAUTHORIZED', 'Connectez-vous pour consulter vos favoris.');
    }
    conditions.push(
      'EXISTS (SELECT 1 FROM document_favorites uf WHERE uf.document_id = d.id AND uf.user_id = ?)',
    );
    bindings.push(userId);
  }

  return {
    whereSql: `WHERE ${conditions.join(' AND ')}`,
    bindings,
    impossible: false,
  };
}

export async function listCatalogCategories(
  env: EnvBindings,
  options: { country?: string } = {},
): Promise<CatalogCategorySummary[]> {
  const salesRules = await getSetting(env, 'sales.rules');
  const allowedTypes = resolveAllowedDocTypes(salesRules);

  if (allowedTypes.length === 0) {
    const rows = await env.DB.prepare(
      `SELECT id, slug, name, description, icon_name, display_order, 0 AS document_count
       FROM categories
       WHERE is_active = 1
       ORDER BY display_order ASC, name ASC`,
    ).all<CatalogCategoryDbRow>();
    return rows.results.map((r) => ({
      id: r.id,
      slug: r.slug,
      name: r.name,
      description: r.description,
      iconName: r.icon_name,
      displayOrder: r.display_order,
      documentCount: 0,
    }));
  }

  const typePlaceholders = allowedTypes.map(() => '?').join(', ');
  const docConditions = [
    "d.validation_status = 'approved'",
    `d.doc_type IN (${typePlaceholders})`,
    "EXISTS (SELECT 1 FROM users u WHERE u.id = d.seller_id AND u.status = 'active')",
  ];
  const bindings: unknown[] = [...allowedTypes];

  if (options.country) {
    docConditions.push('d.country_code = ?');
    bindings.push(options.country);
  }

  const rows = await env.DB.prepare(
    `SELECT
       c.id,
       c.slug,
       c.name,
       c.description,
       c.icon_name,
       c.display_order,
       COUNT(d.id) AS document_count
     FROM categories c
     LEFT JOIN documents d
       ON (d.category_id = c.id OR (d.category_id IS NULL AND d.category = c.slug))
      AND ${docConditions.join(' AND ')}
     WHERE c.is_active = 1
     GROUP BY c.id
     ORDER BY c.display_order ASC, c.name ASC`,
  )
    .bind(...bindings)
    .all<CatalogCategoryDbRow>();

  return rows.results.map((r) => ({
    id: r.id,
    slug: r.slug,
    name: r.name,
    description: r.description,
    iconName: r.icon_name,
    displayOrder: r.display_order,
    documentCount: r.document_count,
  }));
}

export async function listCatalogDocuments(
  env: EnvBindings,
  params: CatalogSearchParams,
  context: { isAuthenticated: boolean; userId?: string | null },
): Promise<CatalogListResult> {
  const [salesRules, visitorRules] = await Promise.all([
    getSetting(env, 'sales.rules'),
    getSetting(env, 'catalog.visitor_rules'),
  ]);
  const allowedTypes = resolveAllowedDocTypes(salesRules);
  const viewerUserId = context.userId ?? null;
  const { whereSql, bindings, impossible } = buildPublicWhereClause(
    params,
    allowedTypes,
    viewerUserId,
  );

  const actor = context.isAuthenticated ? 'user' : 'visitor';
  const isCompact = params.compact === true;
  const baseMeta = {
    limit: params.limit,
    offset: params.offset,
    compact: isCompact,
    actor,
    visitorRules: {
      summaryMaxChars: visitorRules.summaryMaxChars,
      maxPublicDocuments: visitorRules.maxPublicDocuments,
    },
    filtersApplied: {
      q: params.q ?? null,
      category: params.category ?? null,
      type: params.type ?? null,
      country: params.country ?? null,
      minPrice: params.minPrice ?? null,
      maxPrice: params.maxPrice ?? null,
      inStock: params.inStock ?? null,
      favoritesOnly: Boolean(params.favoritesOnly),
      compact: isCompact,
      sort: params.sort,
    },
  } as const;

  if (impossible) {
    return {
      documents: [],
      total: 0,
      visibleTotal: 0,
      hasMore: false,
      nextOffset: null,
      visitorLimited: false,
      ...baseMeta,
    };
  }

  // Plafonner la fenêtre de pagination pour un visiteur au maximum configuré dans catalog.visitor_rules
  const effectiveLimit = context.isAuthenticated
    ? params.limit
    : Math.max(0, Math.min(params.limit, visitorRules.maxPublicDocuments - params.offset));

  const needsCategoryJoinInCount = Boolean(params.q || params.category);
  const countSql = `SELECT COUNT(*) AS total
     FROM documents d
     INNER JOIN users u ON u.id = d.seller_id
     ${needsCategoryJoinInCount ? 'LEFT JOIN categories c ON (c.id = d.category_id OR (d.category_id IS NULL AND c.slug = d.category))' : ''}
     ${whereSql}`;
  const countStmt = env.DB.prepare(countSql).bind(...bindings);

  if (effectiveLimit === 0) {
    const countRow = await countStmt.first<{ total: number }>();
    const total = countRow?.total ?? 0;
    const visibleTotal = context.isAuthenticated
      ? total
      : Math.min(total, visitorRules.maxPublicDocuments);
    const visitorLimited = !context.isAuthenticated && total > visitorRules.maxPublicDocuments;
    return {
      documents: [],
      total,
      visibleTotal,
      hasMore: false,
      nextOffset: null,
      visitorLimited,
      ...baseMeta,
    };
  }

  // Exécuter COUNT(*) et la page en un seul aller-retour D1 (batch) sans charger full_description
  const orderBySql = SORT_ORDER_SQL[params.sort];
  const favSelectSql = viewerUserId
    ? 'CASE WHEN EXISTS (SELECT 1 FROM document_favorites uf WHERE uf.document_id = d.id AND uf.user_id = ?) THEN 1 ELSE 0 END AS is_favorite'
    : '0 AS is_favorite';
  const rowBindings: unknown[] = viewerUserId
    ? [viewerUserId, ...bindings, effectiveLimit, params.offset]
    : [...bindings, effectiveLimit, params.offset];

  const rowsStmt = env.DB.prepare(
    `SELECT
       d.id,
       d.seller_id,
       u.full_name AS seller_name,
       d.title,
       d.short_summary,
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
       d.rights_certified,
       df.page_count AS page_count,
       ROUND(COALESCE(rs.avg_rating, 0), 1) AS rating_average,
       COALESCE(rs.review_count, 0) AS rating_count,
       COALESCE(fs.fav_count, 0) AS favorites_count,
       ${favSelectSql},
       d.created_at,
       d.updated_at
     FROM documents d
     INNER JOIN users u ON u.id = d.seller_id
     LEFT JOIN categories c ON (c.id = d.category_id OR (d.category_id IS NULL AND c.slug = d.category))
     LEFT JOIN document_files df ON df.document_id = d.id
     LEFT JOIN (
       SELECT document_id, AVG(rating) AS avg_rating, COUNT(*) AS review_count
       FROM document_reviews
       GROUP BY document_id
     ) rs ON rs.document_id = d.id
     LEFT JOIN (
       SELECT document_id, COUNT(*) AS fav_count
       FROM document_favorites
       GROUP BY document_id
     ) fs ON fs.document_id = d.id
     ${whereSql}
     ORDER BY ${orderBySql}
     LIMIT ? OFFSET ?`,
  ).bind(...rowBindings);

  const [countRes, rowsRes] = await env.DB.batch([countStmt, rowsStmt]);
  const countRow = (countRes?.results?.[0] as { total?: number } | undefined) ?? undefined;
  const total = countRow?.total ?? 0;
  const visibleTotal = context.isAuthenticated
    ? total
    : Math.min(total, visitorRules.maxPublicDocuments);
  const visitorLimited = !context.isAuthenticated && total > visitorRules.maxPublicDocuments;
  const rows = { results: (rowsRes?.results ?? []) as CatalogDocumentDbRow[] };

  if (total === 0) {
    return {
      documents: [],
      total,
      visibleTotal,
      hasMore: false,
      nextOffset: null,
      visitorLimited,
      ...baseMeta,
    };
  }

  const compactSummaryLimit = 90;
  const documents: CatalogDocumentSummary[] = rows.results.map((row) => {
    const maxSummaryChars = !context.isAuthenticated
      ? isCompact
        ? Math.min(compactSummaryLimit, visitorRules.summaryMaxChars)
        : visitorRules.summaryMaxChars
      : isCompact
        ? compactSummaryLimit
        : null;

    const summaryInfo =
      maxSummaryChars === null
        ? { summary: row.short_summary, truncated: false }
        : truncateSummaryForVisitor(row.short_summary, maxSummaryChars);

    return {
      id: row.id,
      title: row.title,
      shortSummary: summaryInfo.summary,
      summaryTruncated: summaryInfo.truncated,
      category: resolveCategoryRef(row),
      docType: row.doc_type,
      priceAmount: row.price_amount,
      currency: row.currency,
      countryCode: row.country_code,
      hasCover: Boolean(row.cover_r2_key),
      coverUrl: row.cover_r2_key ? `/v1/catalog/documents/${row.id}/cover` : null,
      inStock: row.doc_type === 'digital' || row.stock_quantity > 0,
      pageCount: row.doc_type === 'digital' ? row.page_count : null,
      sellerName: row.seller_name,
      ratingAverage: Number(row.rating_average ?? 0),
      ratingCount: Number(row.rating_count ?? 0),
      favoritesCount: Number(row.favorites_count ?? 0),
      isFavorite: Number(row.is_favorite ?? 0) === 1,
      createdAt: row.created_at,
    };
  });

  const nextOffsetCandidate = params.offset + documents.length;
  const hasMore = documents.length > 0 && nextOffsetCandidate < visibleTotal;

  return {
    documents,
    total,
    visibleTotal,
    hasMore,
    nextOffset: hasMore ? nextOffsetCandidate : null,
    visitorLimited,
    ...baseMeta,
  };
}

export async function getCatalogDocumentById(
  env: EnvBindings,
  documentId: string,
  context: { isAuthenticated: boolean; userId?: string | null },
): Promise<CatalogDocumentDetail> {
  const [salesRules, visitorRules] = await Promise.all([
    getSetting(env, 'sales.rules'),
    getSetting(env, 'catalog.visitor_rules'),
  ]);
  const allowedTypes = resolveAllowedDocTypes(salesRules);
  const viewerUserId = context.userId ?? null;
  const favSelectSql = viewerUserId
    ? 'CASE WHEN EXISTS (SELECT 1 FROM document_favorites uf WHERE uf.document_id = d.id AND uf.user_id = ?) THEN 1 ELSE 0 END AS is_favorite'
    : '0 AS is_favorite';
  const detailBindings: unknown[] = viewerUserId ? [viewerUserId, documentId] : [documentId];

  const row = await env.DB.prepare(
    `SELECT
       d.id,
       d.seller_id,
       u.full_name AS seller_name,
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
       d.rights_certified,
       df.page_count AS page_count,
       ROUND(COALESCE(rs.avg_rating, 0), 1) AS rating_average,
       COALESCE(rs.review_count, 0) AS rating_count,
       COALESCE(fs.fav_count, 0) AS favorites_count,
       ${favSelectSql},
       d.created_at,
       d.updated_at
     FROM documents d
     INNER JOIN users u ON u.id = d.seller_id
     LEFT JOIN categories c ON (c.id = d.category_id OR (d.category_id IS NULL AND c.slug = d.category))
     LEFT JOIN document_files df ON df.document_id = d.id
     LEFT JOIN (
       SELECT document_id, AVG(rating) AS avg_rating, COUNT(*) AS review_count
       FROM document_reviews
       GROUP BY document_id
     ) rs ON rs.document_id = d.id
     LEFT JOIN (
       SELECT document_id, COUNT(*) AS fav_count
       FROM document_favorites
       GROUP BY document_id
     ) fs ON fs.document_id = d.id
     WHERE d.id = ?
       AND d.validation_status = 'approved'
       AND u.status = 'active'
     LIMIT 1`,
  )
    .bind(...detailBindings)
    .first<CatalogDocumentDbRow>();

  if (!row || !allowedTypes.includes(row.doc_type)) {
    throw new AppError(404, 'DOCUMENT_NOT_FOUND', 'Document introuvable.');
  }

  const inStock = row.doc_type === 'digital' || row.stock_quantity > 0;
  const coverUrl = row.cover_r2_key ? `/v1/catalog/documents/${row.id}/cover` : null;

  if (!context.isAuthenticated) {
    const truncated = truncateSummaryForVisitor(row.short_summary, visitorRules.summaryMaxChars);
    return {
      id: row.id,
      accessLevel: 'visitor_preview',
      title: row.title,
      shortSummary: truncated.summary,
      fullDescription: null,
      category: resolveCategoryRef(row),
      docType: row.doc_type,
      priceAmount: row.price_amount,
      currency: row.currency,
      countryCode: row.country_code,
      hasCover: Boolean(row.cover_r2_key),
      coverUrl,
      inStock,
      stockQuantity: null,
      pageCount: row.doc_type === 'digital' ? row.page_count : null,
      rightsCertified: row.rights_certified === 1,
      seller: {
        id: row.seller_id,
        fullName: row.seller_name,
      },
      requiresAuthForFullText: true,
      requiresAuthForPurchase: true,
      ratingAverage: Number(row.rating_average ?? 0),
      ratingCount: Number(row.rating_count ?? 0),
      favoritesCount: Number(row.favorites_count ?? 0),
      isFavorite: false,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  return {
    id: row.id,
    accessLevel: 'authenticated_full',
    title: row.title,
    shortSummary: row.short_summary,
    fullDescription: row.full_description ?? null,
    category: resolveCategoryRef(row),
    docType: row.doc_type,
    priceAmount: row.price_amount,
    currency: row.currency,
    countryCode: row.country_code,
    hasCover: Boolean(row.cover_r2_key),
    coverUrl,
    inStock,
    stockQuantity: row.doc_type === 'physical' ? row.stock_quantity : null,
    pageCount: row.doc_type === 'digital' ? row.page_count : null,
    rightsCertified: row.rights_certified === 1,
    seller: {
      id: row.seller_id,
      fullName: row.seller_name,
    },
    requiresAuthForFullText: false,
    requiresAuthForPurchase: false,
    ratingAverage: Number(row.rating_average ?? 0),
    ratingCount: Number(row.rating_count ?? 0),
    favoritesCount: Number(row.favorites_count ?? 0),
    isFavorite: Number(row.is_favorite ?? 0) === 1,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function parseCatalogCoverParams(query: Record<string, string | undefined>): {
  width?: number;
  quality?: number;
} {
  const width = parseOptionalNonNegInt(query.w, 'w');
  if (width !== undefined && (width < 64 || width > 1200)) {
    throw new AppError(400, 'VALIDATION_ERROR', 'Largeur d’image w invalide (entre 64 et 1200).');
  }
  const quality = parseOptionalNonNegInt(query.q, 'q');
  if (quality !== undefined && (quality < 30 || quality > 90)) {
    throw new AppError(400, 'VALIDATION_ERROR', 'Qualité d’image q invalide (entre 30 et 90).');
  }
  return {
    ...(width !== undefined ? { width } : {}),
    ...(quality !== undefined ? { quality } : {}),
  };
}

function etagMatchesHeader(ifNoneMatch: string | undefined, etag: string): boolean {
  if (!ifNoneMatch) return false;
  const cleanTarget = etag.replace(/^W\//, '').trim();
  return ifNoneMatch
    .split(',')
    .map((part) => part.replace(/^W\//, '').trim())
    .some((candidate) => candidate === '*' || candidate === cleanTarget);
}

export async function loadCatalogCoverObject(
  env: EnvBindings,
  documentId: string,
  options: { ifNoneMatch?: string } = {},
): Promise<
  | { notModified: true; etag: string; contentType: string }
  | { notModified: false; body: ArrayBuffer; contentType: string; etag: string }
> {
  const row = await env.DB.prepare(
    `SELECT d.cover_r2_key
     FROM documents d
     INNER JOIN users u ON u.id = d.seller_id
     WHERE d.id = ?
       AND d.validation_status = 'approved'
       AND u.status = 'active'
     LIMIT 1`,
  )
    .bind(documentId)
    .first<{ cover_r2_key: string | null }>();

  if (!row || !row.cover_r2_key) {
    throw new AppError(404, 'COVER_NOT_FOUND', 'Couverture introuvable.');
  }

  const obj = await env.DOCS_BUCKET.get(row.cover_r2_key);
  if (!obj) {
    throw new AppError(404, 'COVER_NOT_FOUND', 'Fichier de couverture introuvable.');
  }

  const etag = obj.httpEtag || `"cover-${documentId}-${obj.size}"`;
  const contentType = obj.httpMetadata?.contentType || 'image/jpeg';

  if (etagMatchesHeader(options.ifNoneMatch, etag)) {
    return { notModified: true, etag, contentType };
  }

  return {
    notModified: false,
    body: await obj.arrayBuffer(),
    contentType,
    etag,
  };
}
