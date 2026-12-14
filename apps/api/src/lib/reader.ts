import type { EnvBindings } from '../types/env';
import { AppError } from './errors';
import {
  consumeTemporaryR2Link,
  issueTemporaryR2Link,
  revokeTemporaryLinkByOwner,
  type ConsumedTemporaryR2Stream,
  type ReaderTemporaryLinkDto,
} from './reader-links';
import { recordSecurityEvent } from './security-alerts';
import type { SmsProvider } from './sms';
import { assertActiveReadingAccess } from './subscription-lifecycle';

export { consumeTemporaryR2Link, revokeTemporaryLinkByOwner };
export type { ConsumedTemporaryR2Stream, ReaderTemporaryLinkDto };

export interface ReaderWatermarkDto {
  readerName: string;
  readerPhone: string | null;
  maskedPhone: string | null;
  text: string;
  sessionCode: string;
  issuedAt: string;
}

export interface ReaderSecurityPolicyDto {
  allowDownload: false;
  allowShare: false;
  allowCopy: false;
  blockScreenshots: true;
  watermarkRequired: true;
}

export interface ReaderSessionDto {
  sessionId: string;
  document: {
    id: string;
    title: string;
    category: {
      slug: string;
      name: string;
    };
    sellerName: string;
    pageCount: number;
    mimeType: string;
    fileSizeBytes: number;
    sha256Checksum: string;
  };
  subscription: {
    id: string;
    status: string;
    inGracePeriod: boolean;
    daysRemaining: number;
    endsAt: string | null;
    graceEndsAt: string | null;
  };
  watermark: ReaderWatermarkDto;
  security: ReaderSecurityPolicyDto;
  temporaryLink: ReaderTemporaryLinkDto;
  contentPath: string;
}

interface ReadableDocumentRow {
  id: string;
  seller_id: string;
  seller_name: string | null;
  title: string;
  category: string;
  resolved_category_slug: string | null;
  resolved_category_name: string | null;
  doc_type: string;
  validation_status: string;
  file_id: string | null;
  r2_key: string | null;
  mime_type: string | null;
  file_size_bytes: number | null;
  page_count: number | null;
  sha256_checksum: string | null;
}

interface ReaderUserRow {
  id: string;
  full_name: string;
  phone: string | null;
  email: string | null;
}

export function maskReaderPhone(phone: string | null): string | null {
  if (!phone) return null;
  const trimmed = phone.trim();
  if (trimmed.length <= 4) return trimmed;
  const prefix = trimmed.slice(0, Math.min(4, trimmed.length - 2));
  const suffix = trimmed.slice(-2);
  return `${prefix}••••${suffix}`;
}

export function buildWatermarkText(params: {
  readerName: string;
  readerPhone: string | null;
  readerEmail: string | null;
  sessionCode: string;
}): string {
  const cleanName = params.readerName.trim() || 'Abonné NRISA';
  const contact = params.readerPhone?.trim() || params.readerEmail?.trim() || '';
  if (contact) {
    return `${cleanName} · ${contact} · #${params.sessionCode}`;
  }
  return `${cleanName} · #${params.sessionCode}`;
}

async function loadReadableDigitalDocument(
  env: EnvBindings,
  documentId: string,
): Promise<ReadableDocumentRow> {
  const cleanId = documentId.trim();
  if (cleanId.length < 3 || cleanId.length > 80) {
    throw new AppError(400, 'VALIDATION_ERROR', 'Identifiant de document invalide.');
  }

  const row = await env.DB.prepare(
    `SELECT
       d.id,
       d.seller_id,
       u.full_name AS seller_name,
       d.title,
       d.category,
       c.slug AS resolved_category_slug,
       c.name AS resolved_category_name,
       d.doc_type,
       d.validation_status,
       df.id AS file_id,
       df.r2_key,
       df.mime_type,
       df.file_size_bytes,
       df.page_count,
       df.sha256_checksum
     FROM documents d
     LEFT JOIN users u ON u.id = d.seller_id
     LEFT JOIN categories c ON (c.id = d.category_id OR (d.category_id IS NULL AND c.slug = d.category))
     LEFT JOIN document_files df ON df.document_id = d.id
     WHERE d.id = ?
     LIMIT 1`,
  )
    .bind(cleanId)
    .first<ReadableDocumentRow>();

  if (!row) {
    throw new AppError(404, 'DOCUMENT_NOT_FOUND', 'Document introuvable.');
  }

  if (row.doc_type !== 'digital') {
    throw new AppError(
      400,
      'DOCUMENT_NOT_DIGITAL',
      'Ce document est au format physique et ne dispose pas de lecture numérique intégrée.',
    );
  }

  if (row.validation_status !== 'approved') {
    throw new AppError(
      403,
      'DOCUMENT_NOT_AVAILABLE',
      'Ce document numérique n’est plus disponible à la lecture.',
    );
  }

  if (!row.file_id || !row.r2_key || !row.page_count || !row.file_size_bytes) {
    throw new AppError(
      404,
      'DIGITAL_FILE_NOT_FOUND',
      'Le fichier PDF de ce document numérique n’est pas encore disponible.',
    );
  }

  return row;
}

export async function openDigitalReadingSession(
  env: EnvBindings,
  params: {
    userId: string;
    documentId: string;
    ipAddress: string | null;
    deviceInfo: string | null;
    smsProvider?: SmsProvider;
  },
): Promise<ReaderSessionDto> {
  const doc = await loadReadableDigitalDocument(env, params.documentId);
  const categorySlug = doc.resolved_category_slug ?? doc.category;

  const access = await assertActiveReadingAccess(env, params.userId, {
    documentId: doc.id,
    categorySlug,
    smsProvider: params.smsProvider,
  });

  const user = await env.DB.prepare(
    'SELECT id, full_name, phone, email FROM users WHERE id = ? LIMIT 1',
  )
    .bind(params.userId)
    .first<ReaderUserRow>();

  if (!user) {
    throw new AppError(401, 'UNAUTHORIZED', 'Compte utilisateur introuvable.');
  }

  const rawUuid = crypto.randomUUID().replace(/-/g, '');
  const sessionId = `rd_${rawUuid.slice(0, 20)}`;
  const sessionCode = rawUuid.slice(0, 6).toUpperCase();
  const issuedAt = new Date().toISOString();
  const watermarkText = buildWatermarkText({
    readerName: user.full_name,
    readerPhone: user.phone,
    readerEmail: user.email,
    sessionCode,
  });

  const temporaryLink = await issueTemporaryR2Link(env, {
    userId: params.userId,
    subscriptionId: access.subscription!.id,
    documentId: doc.id,
    r2Key: doc.r2_key!,
    sessionId,
    ipAddress: params.ipAddress,
    deviceInfo: params.deviceInfo,
  });

  await recordSecurityEvent(env.DB, {
    userId: params.userId,
    eventType: 'digital_reader_session_opened',
    ipAddress: params.ipAddress,
    deviceInfo: params.deviceInfo,
    details: {
      sessionId,
      sessionCode,
      documentId: doc.id,
      subscriptionId: access.subscription?.id ?? null,
      linkId: temporaryLink.linkId,
      linkExpiresAt: temporaryLink.expiresAt,
      inGracePeriod: access.inGracePeriod,
      pageCount: doc.page_count,
    },
  });

  return {
    sessionId,
    document: {
      id: doc.id,
      title: doc.title,
      category: {
        slug: categorySlug,
        name: doc.resolved_category_name ?? doc.category,
      },
      sellerName: doc.seller_name ?? 'Vendeur NRISA',
      pageCount: doc.page_count!,
      mimeType: doc.mime_type || 'application/pdf',
      fileSizeBytes: doc.file_size_bytes!,
      sha256Checksum: doc.sha256_checksum || '',
    },
    subscription: {
      id: access.subscription!.id,
      status: access.status,
      inGracePeriod: access.inGracePeriod,
      daysRemaining: access.daysRemaining,
      endsAt: access.endsAt,
      graceEndsAt: access.graceEndsAt,
    },
    watermark: {
      readerName: user.full_name,
      readerPhone: user.phone,
      maskedPhone: maskReaderPhone(user.phone),
      text: watermarkText,
      sessionCode,
      issuedAt,
    },
    security: {
      allowDownload: false,
      allowShare: false,
      allowCopy: false,
      blockScreenshots: true,
      watermarkRequired: true,
    },
    temporaryLink,
    contentPath: temporaryLink.path,
  };
}

export async function issueDocumentTemporaryLink(
  env: EnvBindings,
  params: {
    userId: string;
    documentId: string;
    sessionId?: string | null;
    ipAddress: string | null;
    deviceInfo: string | null;
    smsProvider?: SmsProvider;
  },
): Promise<ReaderTemporaryLinkDto> {
  const doc = await loadReadableDigitalDocument(env, params.documentId);
  const categorySlug = doc.resolved_category_slug ?? doc.category;

  const access = await assertActiveReadingAccess(env, params.userId, {
    documentId: doc.id,
    categorySlug,
    smsProvider: params.smsProvider,
  });

  return issueTemporaryR2Link(env, {
    userId: params.userId,
    subscriptionId: access.subscription!.id,
    documentId: doc.id,
    r2Key: doc.r2_key!,
    sessionId: params.sessionId ?? null,
    ipAddress: params.ipAddress,
    deviceInfo: params.deviceInfo,
  });
}

export async function rejectDirectDocumentContentAccess(
  env: EnvBindings,
  params: {
    userId: string;
    documentId: string;
    smsProvider?: SmsProvider;
  },
): Promise<never> {
  const doc = await loadReadableDigitalDocument(env, params.documentId);
  const categorySlug = doc.resolved_category_slug ?? doc.category;

  await assertActiveReadingAccess(env, params.userId, {
    documentId: doc.id,
    categorySlug,
    smsProvider: params.smsProvider,
  });

  throw new AppError(
    403,
    'TEMP_LINK_REQUIRED',
    'L’accès direct au fichier R2 est désactivé. Utilisez un lien temporaire signé pour votre session.',
  );
}
