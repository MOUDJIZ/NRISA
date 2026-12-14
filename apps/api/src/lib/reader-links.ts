import type { EnvBindings } from '../types/env';
import { sha256Hex, timingSafeEqualHex } from './crypto';
import { AppError } from './errors';
import { recordSecurityEvent } from './security-alerts';
import { getSetting } from './settings';
import type { SmsProvider } from './sms';
import { assertActiveReadingAccess } from './subscription-lifecycle';

export const DEFAULT_TEMP_LINK_TTL_SECONDS = 120;
export const MIN_TEMP_LINK_TTL_SECONDS = 30;
export const MAX_TEMP_LINK_TTL_SECONDS = 600;
export const DEFAULT_TEMP_LINK_MAX_USES = 1;
export const MAX_TEMP_LINK_USES = 3;

export interface ReaderTemporaryLinkDto {
  linkId: string;
  path: string;
  expiresAt: string;
  expiresInSeconds: number;
  maxUses: number;
  singleSubscriberBound: true;
}

interface ReaderTempLinkRow {
  id: string;
  session_id: string | null;
  user_id: string;
  subscription_id: string;
  document_id: string;
  r2_key: string;
  token_hash: string;
  max_uses: number;
  use_count: number;
  expires_at: string;
  revoked_at: string | null;
  revoked_reason: string | null;
}

interface LinkDocumentRow {
  id: string;
  category: string;
  resolved_category_slug: string | null;
  doc_type: string;
  validation_status: string;
  r2_key: string | null;
  mime_type: string | null;
  file_size_bytes: number | null;
  page_count: number | null;
  sha256_checksum: string | null;
}

function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

function toSqlUtc(ms: number): string {
  return new Date(ms).toISOString().replace('T', ' ').slice(0, 19);
}

function parseTimestampMs(raw: string): number {
  const normalized = raw.includes('T') ? raw : `${raw.replace(' ', 'T')}Z`;
  const parsed = Date.parse(normalized);
  return Number.isNaN(parsed) ? 0 : parsed;
}

function resolveSigningSecret(env: EnvBindings): string {
  const secret =
    env.READER_LINK_SECRET || env.DOCS_ENCRYPTION_SECRET || env.JWT_ACCESS_SECRET || '';
  if (secret.length < 16) {
    throw new AppError(
      500,
      'SERVER_CONFIG_ERROR',
      'Configuration de signature des liens temporaires manquante.',
    );
  }
  return secret;
}

async function signCanonicalLinkPayload(secret: string, canonical: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const sig = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(canonical));
  return bytesToHex(new Uint8Array(sig));
}

function buildCanonicalPayload(params: {
  linkId: string;
  userId: string;
  documentId: string;
  r2Key: string;
  expSec: number;
}): string {
  return `nrisa-r2-link-v1|${params.linkId}|${params.userId}|${params.documentId}|${params.r2Key}|${params.expSec}`;
}

export async function resolveTemporaryLinkTtlSeconds(
  env: EnvBindings,
  overrideSeconds?: number,
): Promise<number> {
  if (typeof overrideSeconds === 'number' && Number.isFinite(overrideSeconds)) {
    const rounded = Math.trunc(overrideSeconds);
    const minAllowed = env.ENVIRONMENT === 'test' ? 1 : MIN_TEMP_LINK_TTL_SECONDS;
    return Math.min(MAX_TEMP_LINK_TTL_SECONDS, Math.max(minAllowed, rounded));
  }

  const envRaw = env.READER_TEMP_LINK_TTL_SECONDS;
  if (envRaw && envRaw.trim().length > 0) {
    const parsed = Number.parseInt(envRaw.trim(), 10);
    if (Number.isFinite(parsed)) {
      const minAllowed = env.ENVIRONMENT === 'test' ? 1 : MIN_TEMP_LINK_TTL_SECONDS;
      return Math.min(MAX_TEMP_LINK_TTL_SECONDS, Math.max(minAllowed, parsed));
    }
  }

  try {
    const subRules = await getSetting(env, 'subscriptions.rules');
    if (typeof subRules.tempLinkTtlSeconds === 'number') {
      return Math.min(
        MAX_TEMP_LINK_TTL_SECONDS,
        Math.max(MIN_TEMP_LINK_TTL_SECONDS, Math.trunc(subRules.tempLinkTtlSeconds)),
      );
    }
  } catch {
    // Retour à la valeur par défaut si les paramètres ne sont pas initialisés
  }

  return DEFAULT_TEMP_LINK_TTL_SECONDS;
}

export async function issueTemporaryR2Link(
  env: EnvBindings,
  params: {
    userId: string;
    subscriptionId: string;
    documentId: string;
    r2Key: string;
    sessionId?: string | null;
    maxUses?: number;
    ttlSeconds?: number;
    ipAddress: string | null;
    deviceInfo: string | null;
    nowMs?: number;
  },
): Promise<ReaderTemporaryLinkDto> {
  const secret = resolveSigningSecret(env);
  const ttlSeconds = await resolveTemporaryLinkTtlSeconds(env, params.ttlSeconds);
  const maxUses = Math.min(
    MAX_TEMP_LINK_USES,
    Math.max(1, Math.trunc(params.maxUses ?? DEFAULT_TEMP_LINK_MAX_USES)),
  );
  const nowMs = params.nowMs ?? Date.now();
  const nowSql = toSqlUtc(nowMs);
  const expSec = Math.floor(nowMs / 1000) + ttlSeconds;
  const expiresAtIso = new Date(expSec * 1000).toISOString();

  // Révoquer les anciens liens encore actifs du même abonné sur ce document
  await env.DB.prepare(
    `UPDATE reader_temp_links
     SET revoked_at = ?,
         revoked_reason = 'superseded'
     WHERE user_id = ?
       AND document_id = ?
       AND revoked_at IS NULL`,
  )
    .bind(nowSql, params.userId, params.documentId)
    .run();

  const rawUuid = crypto.randomUUID().replace(/-/g, '');
  const linkId = `rlk_${rawUuid.slice(0, 24)}`;
  const canonical = buildCanonicalPayload({
    linkId,
    userId: params.userId,
    documentId: params.documentId,
    r2Key: params.r2Key,
    expSec,
  });
  const sig = await signCanonicalLinkPayload(secret, canonical);
  const tokenHash = await sha256Hex(`${linkId}.${expSec}.${sig}`);

  await env.DB.prepare(
    `INSERT INTO reader_temp_links (
       id, session_id, user_id, subscription_id, document_id, r2_key,
       token_hash, max_uses, use_count, expires_at, issued_ip, issued_device_info, created_at
     )
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?)`,
  )
    .bind(
      linkId,
      params.sessionId ?? null,
      params.userId,
      params.subscriptionId,
      params.documentId,
      params.r2Key,
      tokenHash,
      maxUses,
      expiresAtIso,
      params.ipAddress,
      params.deviceInfo,
      nowSql,
    )
    .run();

  await recordSecurityEvent(env.DB, {
    userId: params.userId,
    eventType: 'reader_temp_link_issued',
    ipAddress: params.ipAddress,
    deviceInfo: params.deviceInfo,
    details: {
      linkId,
      sessionId: params.sessionId ?? null,
      documentId: params.documentId,
      subscriptionId: params.subscriptionId,
      expiresAt: expiresAtIso,
      expiresInSeconds: ttlSeconds,
      maxUses,
    },
  });

  return {
    linkId,
    path: `/v1/reader/links/${linkId}/content?exp=${expSec}&sig=${sig}`,
    expiresAt: expiresAtIso,
    expiresInSeconds: ttlSeconds,
    maxUses,
    singleSubscriberBound: true,
  };
}

export interface ConsumedTemporaryR2Stream {
  body: ReadableStream | ArrayBuffer;
  mimeType: string;
  fileSizeBytes: number;
  pageCount: number;
  sha256Checksum: string;
  linkId: string;
  documentId: string;
  expiresAt: string;
}

export async function consumeTemporaryR2Link(
  env: EnvBindings,
  params: {
    linkId: string;
    expParam: string | undefined;
    sigParam: string | undefined;
    userId: string;
    ipAddress: string | null;
    deviceInfo: string | null;
    smsProvider?: SmsProvider;
    nowMs?: number;
  },
): Promise<ConsumedTemporaryR2Stream> {
  const cleanLinkId = params.linkId.trim();
  const cleanExp = params.expParam?.trim() ?? '';
  const cleanSig = params.sigParam?.trim().toLowerCase() ?? '';

  if (
    !/^rlk_[a-f0-9]{16,32}$/.test(cleanLinkId) ||
    !/^\d{9,12}$/.test(cleanExp) ||
    !/^[a-f0-9]{64}$/.test(cleanSig)
  ) {
    throw new AppError(403, 'TEMP_LINK_INVALID', 'Lien temporaire invalide ou incomplet.');
  }

  const expSec = Number.parseInt(cleanExp, 10);
  const nowMs = params.nowMs ?? Date.now();
  const nowSec = Math.floor(nowMs / 1000);
  const nowSql = toSqlUtc(nowMs);

  const row = await env.DB.prepare(
    `SELECT
       id, session_id, user_id, subscription_id, document_id, r2_key,
       token_hash, max_uses, use_count, expires_at, revoked_at, revoked_reason
     FROM reader_temp_links
     WHERE id = ?
     LIMIT 1`,
  )
    .bind(cleanLinkId)
    .first<ReaderTempLinkRow>();

  if (!row) {
    throw new AppError(403, 'TEMP_LINK_INVALID', 'Lien temporaire inconnu ou invalide.');
  }

  // 1. Vérification du propriétaire avant toute autre action (détection de partage de lien)
  if (row.user_id !== params.userId) {
    await env.DB.prepare(
      `UPDATE reader_temp_links
       SET revoked_at = COALESCE(revoked_at, ?),
           revoked_reason = COALESCE(revoked_reason, 'link_sharing_detected')
       WHERE id = ?`,
    )
      .bind(nowSql, row.id)
      .run();

    await recordSecurityEvent(env.DB, {
      userId: params.userId,
      eventType: 'reader_temp_link_sharing_blocked',
      ipAddress: params.ipAddress,
      deviceInfo: params.deviceInfo,
      details: {
        linkId: row.id,
        ownerUserId: row.user_id,
        attemptedByUserId: params.userId,
        documentId: row.document_id,
      },
    });

    throw new AppError(
      403,
      'TEMP_LINK_OWNER_MISMATCH',
      'Ce lien temporaire appartient à un autre abonné et a été révoqué par sécurité.',
    );
  }

  // 2. Vérification cryptographique HMAC-SHA256 + empreinte token_hash
  const secret = resolveSigningSecret(env);
  const canonical = buildCanonicalPayload({
    linkId: row.id,
    userId: row.user_id,
    documentId: row.document_id,
    r2Key: row.r2_key,
    expSec,
  });
  const expectedSig = await signCanonicalLinkPayload(secret, canonical);
  const providedTokenHash = await sha256Hex(`${row.id}.${expSec}.${cleanSig}`);

  if (
    !timingSafeEqualHex(cleanSig, expectedSig) ||
    !timingSafeEqualHex(providedTokenHash, row.token_hash)
  ) {
    await recordSecurityEvent(env.DB, {
      userId: params.userId,
      eventType: 'reader_temp_link_tampered',
      ipAddress: params.ipAddress,
      deviceInfo: params.deviceInfo,
      details: {
        linkId: row.id,
        documentId: row.document_id,
      },
    });

    throw new AppError(
      403,
      'TEMP_LINK_INVALID_SIGNATURE',
      'La signature de ce lien temporaire est invalide.',
    );
  }

  // 3. Vérification de révocation explicite
  if (row.revoked_at !== null) {
    throw new AppError(
      403,
      'TEMP_LINK_REVOKED',
      'Ce lien temporaire a été révoqué. Rechargez le document pour obtenir un nouvel accès.',
    );
  }

  // 4. Vérification stricte de l'expiration
  const expiresAtMs = parseTimestampMs(row.expires_at);
  if (nowSec > expSec || nowMs > expiresAtMs) {
    await env.DB.prepare(
      `UPDATE reader_temp_links
       SET revoked_at = COALESCE(revoked_at, ?),
           revoked_reason = COALESCE(revoked_reason, 'expired')
       WHERE id = ?`,
    )
      .bind(nowSql, row.id)
      .run();

    throw new AppError(
      410,
      'TEMP_LINK_EXPIRED',
      'Ce lien temporaire a expiré. Rechargez le document pour générer un nouvel accès.',
    );
  }

  // 5. Vérification de la disponibilité actuelle du document et de la clé R2
  const doc = await env.DB.prepare(
    `SELECT
       d.id,
       d.category,
       c.slug AS resolved_category_slug,
       d.doc_type,
       d.validation_status,
       df.r2_key,
       df.mime_type,
       df.file_size_bytes,
       df.page_count,
       df.sha256_checksum
     FROM documents d
     LEFT JOIN categories c ON (c.id = d.category_id OR (d.category_id IS NULL AND c.slug = d.category))
     LEFT JOIN document_files df ON df.document_id = d.id
     WHERE d.id = ?
     LIMIT 1`,
  )
    .bind(row.document_id)
    .first<LinkDocumentRow>();

  if (!doc || doc.doc_type !== 'digital' || doc.validation_status !== 'approved' || !doc.r2_key) {
    await env.DB.prepare(
      `UPDATE reader_temp_links
       SET revoked_at = COALESCE(revoked_at, ?),
           revoked_reason = COALESCE(revoked_reason, 'document_unavailable')
       WHERE id = ?`,
    )
      .bind(nowSql, row.id)
      .run();

    throw new AppError(
      403,
      'DOCUMENT_NOT_AVAILABLE',
      'Ce document numérique n’est plus disponible à la lecture.',
    );
  }

  if (doc.r2_key !== row.r2_key) {
    await env.DB.prepare(
      `UPDATE reader_temp_links
       SET revoked_at = COALESCE(revoked_at, ?),
           revoked_reason = COALESCE(revoked_reason, 'file_rotated')
       WHERE id = ?`,
    )
      .bind(nowSql, row.id)
      .run();

    throw new AppError(
      410,
      'TEMP_LINK_EXPIRED',
      'Le fichier du document a été mis à jour. Rechargez le document pour obtenir un nouveau lien.',
    );
  }

  // 6. Vérification en direct que l'abonnement est toujours actif (ou en délai de grâce)
  const categorySlug = doc.resolved_category_slug ?? doc.category;
  try {
    await assertActiveReadingAccess(env, params.userId, {
      documentId: doc.id,
      categorySlug,
      smsProvider: params.smsProvider,
    });
  } catch (err) {
    await env.DB.prepare(
      `UPDATE reader_temp_links
       SET revoked_at = COALESCE(revoked_at, ?),
           revoked_reason = COALESCE(revoked_reason, 'subscription_inactive')
       WHERE id = ?`,
    )
      .bind(nowSql, row.id)
      .run();
    throw err;
  }

  // 7. Consommation atomique du quota d'utilisation (anti-rejeu)
  const claim = await env.DB.prepare(
    `UPDATE reader_temp_links
     SET use_count = use_count + 1,
         last_used_at = ?,
         last_used_ip = ?
     WHERE id = ?
       AND revoked_at IS NULL
       AND use_count < max_uses`,
  )
    .bind(nowSql, params.ipAddress, row.id)
    .run();

  if ((claim.meta?.changes ?? 0) === 0) {
    await recordSecurityEvent(env.DB, {
      userId: params.userId,
      eventType: 'reader_temp_link_replay_blocked',
      ipAddress: params.ipAddress,
      deviceInfo: params.deviceInfo,
      details: {
        linkId: row.id,
        documentId: row.document_id,
        maxUses: row.max_uses,
      },
    });

    throw new AppError(
      410,
      'TEMP_LINK_EXHAUSTED',
      'Ce lien temporaire a déjà été utilisé. Rechargez le document pour générer un nouvel accès.',
    );
  }

  // 8. Lecture directe depuis le bucket R2 privé
  const object = await env.DOCS_BUCKET.get(row.r2_key);
  if (!object || !object.body) {
    throw new AppError(
      404,
      'DIGITAL_FILE_UNAVAILABLE',
      'Le fichier numérique est temporairement indisponible dans le stockage sécurisé.',
    );
  }

  await recordSecurityEvent(env.DB, {
    userId: params.userId,
    eventType: 'reader_temp_link_consumed',
    ipAddress: params.ipAddress,
    deviceInfo: params.deviceInfo,
    details: {
      linkId: row.id,
      sessionId: row.session_id,
      documentId: row.document_id,
      subscriptionId: row.subscription_id,
    },
  });

  return {
    body: object.body,
    mimeType: doc.mime_type || 'application/pdf',
    fileSizeBytes: doc.file_size_bytes ?? 0,
    pageCount: doc.page_count ?? 1,
    sha256Checksum: doc.sha256_checksum || '',
    linkId: row.id,
    documentId: row.document_id,
    expiresAt: row.expires_at,
  };
}

export async function revokeTemporaryLinkByOwner(
  env: EnvBindings,
  params: {
    linkId: string;
    userId: string;
    ipAddress: string | null;
    deviceInfo: string | null;
    reason?: string;
  },
): Promise<{ linkId: string; revoked: boolean }> {
  const cleanLinkId = params.linkId.trim();
  if (!/^rlk_[a-f0-9]{16,32}$/.test(cleanLinkId)) {
    throw new AppError(400, 'VALIDATION_ERROR', 'Identifiant de lien temporaire invalide.');
  }

  const existing = await env.DB.prepare(
    `SELECT id, user_id, document_id, revoked_at
     FROM reader_temp_links
     WHERE id = ? AND user_id = ?
     LIMIT 1`,
  )
    .bind(cleanLinkId, params.userId)
    .first<{ id: string; user_id: string; document_id: string; revoked_at: string | null }>();

  if (!existing) {
    throw new AppError(404, 'TEMP_LINK_NOT_FOUND', 'Lien temporaire introuvable.');
  }

  if (existing.revoked_at !== null) {
    return { linkId: existing.id, revoked: true };
  }

  const reason = params.reason ?? 'revoked_by_user';
  await env.DB.prepare(
    `UPDATE reader_temp_links
     SET revoked_at = datetime('now'),
         revoked_reason = ?
     WHERE id = ? AND revoked_at IS NULL`,
  )
    .bind(reason, existing.id)
    .run();

  await recordSecurityEvent(env.DB, {
    userId: params.userId,
    eventType: 'reader_temp_link_revoked',
    ipAddress: params.ipAddress,
    deviceInfo: params.deviceInfo,
    details: {
      linkId: existing.id,
      documentId: existing.document_id,
      reason,
    },
  });

  return { linkId: existing.id, revoked: true };
}

export async function revokeSubscriptionTemporaryLinks(
  db: D1Database,
  subscriptionId: string,
  reason = 'subscription_expired',
): Promise<void> {
  await db
    .prepare(
      `UPDATE reader_temp_links
       SET revoked_at = datetime('now'),
           revoked_reason = ?
       WHERE subscription_id = ? AND revoked_at IS NULL`,
    )
    .bind(reason, subscriptionId)
    .run();
}

export async function revokeDocumentTemporaryLinks(
  db: D1Database,
  documentId: string,
  reason = 'document_withdrawn',
): Promise<void> {
  await db
    .prepare(
      `UPDATE reader_temp_links
       SET revoked_at = datetime('now'),
           revoked_reason = ?
       WHERE document_id = ? AND revoked_at IS NULL`,
    )
    .bind(reason, documentId)
    .run();
}
