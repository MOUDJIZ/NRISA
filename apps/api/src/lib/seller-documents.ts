import type { EnvBindings } from '../types/env';
import type { DocumentType, DocumentValidationStatus } from './catalog';
import { AppError } from './errors';
import { getSetting } from './settings';

export const ALLOWED_COVER_MIME_TYPES = new Set([
  'image/jpeg',
  'image/png',
  'image/webp',
]);

export const MAX_COVER_IMAGE_BYTES = 3 * 1024 * 1024; // 3 Mo

export const ALLOWED_DIGITAL_MIME_TYPES = new Set(['application/pdf']);
export const MAX_DIGITAL_FILE_BYTES = 25 * 1024 * 1024; // 25 Mo
export const MAX_DIGITAL_PAGE_COUNT = 5000;

export interface SellerDigitalFileSummary {
  id: string;
  mimeType: string;
  fileSizeBytes: number;
  pageCount: number;
  sha256Checksum: string;
  uploadedAt: string;
}

export interface SellerDocumentDto {
  id: string;
  sellerId: string;
  title: string;
  shortSummary: string;
  fullDescription: string;
  category: {
    id: string | null;
    slug: string;
    name: string;
  };
  docType: DocumentType;
  priceAmount: number;
  currency: string;
  countryCode: string;
  hasCover: boolean;
  coverUrl: string | null;
  stockQuantity: number;
  validationStatus: DocumentValidationStatus;
  rejectionReason: string | null;
  rightsCertified: boolean;
  digitalFile: SellerDigitalFileSummary | null;
  createdAt: string;
  updatedAt: string;
}

export interface SellerDocumentDbRow {
  id: string;
  seller_id: string;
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
  created_at: string;
  updated_at: string;
}

export interface ValidatedSellerDocumentInput {
  title: string;
  shortSummary: string;
  fullDescription: string;
  categoryId: string;
  categorySlug: string;
  docType: DocumentType;
  priceAmount: number;
  countryCode: string;
  currency: string;
  stockQuantity: number;
  rightsCertified: boolean;
}

const VALID_DOC_TYPES = new Set<DocumentType>(['physical', 'digital']);
const VALID_STATUSES = new Set<DocumentValidationStatus>([
  'pending',
  'approved',
  'rejected',
  'withdrawn',
]);

export function formatSellerDocumentRow(row: SellerDocumentDbRow): SellerDocumentDto {
  return {
    id: row.id,
    sellerId: row.seller_id,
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
    coverUrl: row.cover_r2_key ? `/v1/seller/documents/${row.id}/cover` : null,
    stockQuantity: row.doc_type === 'physical' ? row.stock_quantity : 0,
    validationStatus: row.validation_status,
    rejectionReason: row.rejection_reason,
    rightsCertified: row.rights_certified === 1,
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

export const SELLER_DOCUMENT_SELECT_SQL = `
  SELECT
    d.id,
    d.seller_id,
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
    d.created_at,
    d.updated_at
  FROM documents d
  LEFT JOIN categories c ON (c.id = d.category_id OR (d.category_id IS NULL AND c.slug = d.category))
  LEFT JOIN document_files df ON df.document_id = d.id
`;

export function parseSellerStatusFilter(
  raw: string | undefined,
): DocumentValidationStatus | undefined {
  if (!raw || raw.trim() === '') return undefined;
  const normalized = raw.trim();
  if (!VALID_STATUSES.has(normalized as DocumentValidationStatus)) {
    throw new AppError(400, 'VALIDATION_ERROR', 'Statut de document invalide.');
  }
  return normalized as DocumentValidationStatus;
}

export function parseSellerTypeFilter(raw: string | undefined): DocumentType | undefined {
  if (!raw || raw.trim() === '') return undefined;
  const normalized = raw.trim();
  if (!VALID_DOC_TYPES.has(normalized as DocumentType)) {
    throw new AppError(400, 'VALIDATION_ERROR', 'Type de document invalide (physical ou digital).');
  }
  return normalized as DocumentType;
}

export async function validateSellerDocumentInput(
  env: EnvBindings,
  rawBody: unknown,
): Promise<{
  input: ValidatedSellerDocumentInput;
  requireDocumentApproval: boolean;
}> {
  if (!rawBody || typeof rawBody !== 'object' || Array.isArray(rawBody)) {
    throw new AppError(400, 'VALIDATION_ERROR', 'Corps JSON invalide.');
  }
  const obj = rawBody as Record<string, unknown>;

  const title = typeof obj.title === 'string' ? obj.title.trim() : '';
  if (title.length < 3 || title.length > 160) {
    throw new AppError(
      400,
      'VALIDATION_ERROR',
      'Le titre doit contenir entre 3 et 160 caractères.',
    );
  }

  const shortSummary = typeof obj.shortSummary === 'string' ? obj.shortSummary.trim() : '';
  if (shortSummary.length < 10 || shortSummary.length > 400) {
    throw new AppError(
      400,
      'VALIDATION_ERROR',
      'Le résumé court doit contenir entre 10 et 400 caractères.',
    );
  }

  const fullDescription =
    typeof obj.fullDescription === 'string' ? obj.fullDescription.trim() : '';
  if (fullDescription.length < 20 || fullDescription.length > 5000) {
    throw new AppError(
      400,
      'VALIDATION_ERROR',
      'La description complète doit contenir entre 20 et 5000 caractères.',
    );
  }

  const rawDocType = typeof obj.docType === 'string' ? obj.docType.trim() : '';
  if (!VALID_DOC_TYPES.has(rawDocType as DocumentType)) {
    throw new AppError(400, 'VALIDATION_ERROR', 'Type de document invalide (physical ou digital).');
  }
  const docType = rawDocType as DocumentType;

  const [salesRules, countries] = await Promise.all([
    getSetting(env, 'sales.rules'),
    getSetting(env, 'countries.enabled'),
  ]);

  if (docType === 'physical' && !salesRules.allowPhysical) {
    throw new AppError(
      403,
      'DOC_TYPE_DISABLED',
      'La vente de documents physiques est actuellement désactivée.',
    );
  }
  if (docType === 'digital' && !salesRules.allowDigital) {
    throw new AppError(
      403,
      'DOC_TYPE_DISABLED',
      'La vente de documents numériques est actuellement désactivée.',
    );
  }

  const rawCategoryRef =
    typeof obj.categoryId === 'string' && obj.categoryId.trim()
      ? obj.categoryId.trim()
      : typeof obj.category === 'string'
        ? obj.category.trim()
        : '';

  if (!rawCategoryRef) {
    throw new AppError(400, 'VALIDATION_ERROR', 'Veuillez sélectionner une catégorie.');
  }

  const categoryRow = await env.DB.prepare(
    `SELECT id, slug FROM categories
     WHERE is_active = 1 AND (id = ? OR slug = ?)
     LIMIT 1`,
  )
    .bind(rawCategoryRef, rawCategoryRef)
    .first<{ id: string; slug: string }>();

  if (!categoryRow) {
    throw new AppError(400, 'INVALID_CATEGORY', 'Catégorie introuvable ou inactive.');
  }

  const priceAmount = obj.priceAmount;
  if (
    typeof priceAmount !== 'number' ||
    !Number.isInteger(priceAmount) ||
    priceAmount < 0 ||
    priceAmount > 10_000_000
  ) {
    throw new AppError(
      400,
      'VALIDATION_ERROR',
      'Le prix doit être un entier compris entre 0 et 10 000 000.',
    );
  }

  const rawCountry =
    typeof obj.countryCode === 'string' && obj.countryCode.trim()
      ? obj.countryCode.trim().toUpperCase()
      : (countries.find((c) => c.active)?.code ?? 'BF');

  const countryConfig = countries.find((c) => c.active && c.code.toUpperCase() === rawCountry);
  if (!countryConfig) {
    throw new AppError(400, 'UNSUPPORTED_COUNTRY', 'Ce pays n’est pas ouvert à la vente.');
  }

  let stockQuantity = 0;
  if (docType === 'physical') {
    const rawStock = obj.stockQuantity;
    if (
      typeof rawStock !== 'number' ||
      !Number.isInteger(rawStock) ||
      rawStock < 0 ||
      rawStock > 100_000
    ) {
      throw new AppError(
        400,
        'VALIDATION_ERROR',
        'Le stock doit être un entier positif ou nul pour un document physique.',
      );
    }
    stockQuantity = rawStock;
  }

  if (obj.rightsCertified !== true) {
    throw new AppError(
      400,
      'RIGHTS_CERTIFICATION_REQUIRED',
      'Vous devez certifier détenir les droits d’auteur sur ce document.',
    );
  }

  return {
    input: {
      title,
      shortSummary,
      fullDescription,
      categoryId: categoryRow.id,
      categorySlug: categoryRow.slug,
      docType,
      priceAmount,
      countryCode: countryConfig.code.toUpperCase(),
      currency: countryConfig.currency.toUpperCase(),
      stockQuantity,
      rightsCertified: true,
    },
    requireDocumentApproval: salesRules.requireDocumentApproval,
  };
}

export function detectCoverImageMime(bytes: Uint8Array): string | null {
  // JPEG: FF D8 FF
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return 'image/jpeg';
  }
  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    bytes.length >= 8 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  ) {
    return 'image/png';
  }
  // WebP: RIFF....WEBP
  if (
    bytes.length >= 12 &&
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    return 'image/webp';
  }
  return null;
}

function extensionForCoverMime(mime: string): string {
  if (mime === 'image/png') return 'png';
  if (mime === 'image/webp') return 'webp';
  return 'jpg';
}

export async function storeSellerDocumentCover(
  env: EnvBindings,
  params: {
    sellerId: string;
    documentId: string;
    previousCoverKey: string | null;
    claimedMimeType: string;
    bytes: Uint8Array;
  },
): Promise<{ r2Key: string; mimeType: string; sizeBytes: number }> {
  if (params.bytes.byteLength === 0) {
    throw new AppError(400, 'EMPTY_COVER_IMAGE', 'Le fichier de couverture est vide.');
  }
  if (params.bytes.byteLength > MAX_COVER_IMAGE_BYTES) {
    throw new AppError(
      413,
      'COVER_IMAGE_TOO_LARGE',
      'La couverture dépasse la taille maximale autorisée (3 Mo).',
    );
  }

  const detectedMime = detectCoverImageMime(params.bytes);
  const normalizedClaimed = params.claimedMimeType.trim().toLowerCase();
  if (
    !detectedMime ||
    !ALLOWED_COVER_MIME_TYPES.has(detectedMime) ||
    (normalizedClaimed &&
      normalizedClaimed !== 'application/octet-stream' &&
      normalizedClaimed !== detectedMime)
  ) {
    throw new AppError(
      400,
      'INVALID_COVER_FORMAT',
      'Format de couverture non pris en charge (JPEG, PNG ou WebP requis).',
    );
  }

  const coverId = crypto.randomUUID();
  const ext = extensionForCoverMime(detectedMime);
  const r2Key = `covers/${params.sellerId}/${params.documentId}/${coverId}.${ext}`;

  await env.DOCS_BUCKET.put(r2Key, params.bytes, {
    httpMetadata: {
      contentType: detectedMime,
      cacheControl: 'public, max-age=86400',
    },
    customMetadata: {
      sellerId: params.sellerId,
      documentId: params.documentId,
    },
  });

  if (params.previousCoverKey && params.previousCoverKey !== r2Key) {
    await env.DOCS_BUCKET.delete(params.previousCoverKey);
  }

  return {
    r2Key,
    mimeType: detectedMime,
    sizeBytes: params.bytes.byteLength,
  };
}

function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

export function isPdfMagicHeader(bytes: Uint8Array): boolean {
  // %PDF- (0x25 0x50 0x44 0x46 0x2D)
  return (
    bytes.length >= 8 &&
    bytes[0] === 0x25 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x44 &&
    bytes[3] === 0x46 &&
    bytes[4] === 0x2d
  );
}

export function inspectPdfBinary(
  bytes: Uint8Array,
  claimedMimeType: string,
  hintPageCount?: number,
): { mimeType: 'application/pdf'; sizeBytes: number; pageCount: number } {
  if (bytes.byteLength === 0) {
    throw new AppError(400, 'EMPTY_DIGITAL_FILE', 'Le fichier numérique est vide.');
  }
  if (bytes.byteLength > MAX_DIGITAL_FILE_BYTES) {
    throw new AppError(
      413,
      'DIGITAL_FILE_TOO_LARGE',
      'Le fichier numérique dépasse la taille maximale autorisée (25 Mo).',
    );
  }

  const normalizedClaimed = claimedMimeType.trim().toLowerCase();
  if (
    normalizedClaimed &&
    normalizedClaimed !== 'application/octet-stream' &&
    !ALLOWED_DIGITAL_MIME_TYPES.has(normalizedClaimed)
  ) {
    throw new AppError(
      400,
      'INVALID_DIGITAL_FORMAT',
      'Seuls les fichiers PDF (application/pdf) sont autorisés.',
    );
  }

  if (!isPdfMagicHeader(bytes)) {
    throw new AppError(
      400,
      'INVALID_DIGITAL_FORMAT',
      'Le fichier fourni n’est pas un document PDF valide.',
    );
  }

  // Vérification de la fin de fichier PDF (%%EOF) et filtrage de scripts actifs dangereux
  const decoder = new TextDecoder('latin1');
  const tailSlice = bytes.subarray(Math.max(0, bytes.length - 1024));
  const tailText = decoder.decode(tailSlice);
  if (!tailText.includes('%%EOF')) {
    throw new AppError(
      400,
      'CORRUPTED_PDF_FILE',
      'Le fichier PDF semble incomplet ou corrompu (marqueur %%EOF manquant).',
    );
  }

  const fullLatin1 = decoder.decode(bytes);
  if (/\/(?:JavaScript|JS|Launch)\b/.test(fullLatin1)) {
    throw new AppError(
      400,
      'UNSAFE_PDF_CONTENT',
      'Ce fichier PDF contient des scripts actifs non autorisés.',
    );
  }

  const pageMatches = fullLatin1.match(/\/Type\s*\/Page(?![a-zA-Z])/g);
  const detectedPages = pageMatches ? pageMatches.length : 0;

  let pageCount = detectedPages;
  if (pageCount <= 0 && hintPageCount !== undefined) {
    pageCount = hintPageCount;
  }
  if (pageCount <= 0) {
    pageCount = 1;
  }
  if (pageCount > MAX_DIGITAL_PAGE_COUNT) {
    throw new AppError(
      400,
      'INVALID_PAGE_COUNT',
      `Le document dépasse le maximum autorisé (${MAX_DIGITAL_PAGE_COUNT} pages).`,
    );
  }

  return {
    mimeType: 'application/pdf',
    sizeBytes: bytes.byteLength,
    pageCount,
  };
}

export async function storeSellerDigitalFile(
  env: EnvBindings,
  params: {
    sellerId: string;
    documentId: string;
    previousR2Key: string | null;
    claimedMimeType: string;
    bytes: Uint8Array;
    hintPageCount?: number;
  },
): Promise<{
  fileId: string;
  r2Key: string;
  mimeType: 'application/pdf';
  sizeBytes: number;
  pageCount: number;
  sha256Checksum: string;
}> {
  const inspected = inspectPdfBinary(params.bytes, params.claimedMimeType, params.hintPageCount);
  const hashBuffer = await crypto.subtle.digest('SHA-256', params.bytes);
  const sha256Checksum = bytesToHex(new Uint8Array(hashBuffer));

  const fileId = `file_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`;
  const r2Key = `digital/${params.sellerId}/${params.documentId}/${fileId}.pdf`;

  await env.DOCS_BUCKET.put(r2Key, params.bytes, {
    httpMetadata: {
      contentType: 'application/pdf',
      cacheControl: 'private, no-store',
      contentDisposition: 'inline',
    },
    customMetadata: {
      sellerId: params.sellerId,
      documentId: params.documentId,
      sha256: sha256Checksum,
      pageCount: String(inspected.pageCount),
    },
  });

  if (params.previousR2Key && params.previousR2Key !== r2Key) {
    await env.DOCS_BUCKET.delete(params.previousR2Key);
  }

  return {
    fileId,
    r2Key,
    mimeType: inspected.mimeType,
    sizeBytes: inspected.sizeBytes,
    pageCount: inspected.pageCount,
    sha256Checksum,
  };
}
