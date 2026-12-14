import type { EnvBindings } from '../types/env';
import { recordAdminAuditLog } from './admin-audit';
import { AppError } from './errors';

export const MAX_BRANDING_LOGO_BYTES = 1 * 1024 * 1024; // 1 Mo max

const HEX_COLOR_REGEX = /^#[0-9A-Fa-f]{6}$/;

interface BrandingDbRow {
  id: string;
  app_title: string;
  show_logo: number;
  logo_r2_key: string | null;
  logo_mime_type: string | null;
  logo_version: number;
  show_header: number;
  header_bg_color: string | null;
  header_text_color: string | null;
  footer_bg_color: string | null;
  footer_active_icon_color: string | null;
  footer_inactive_icon_color: string | null;
  updated_by: string | null;
  updated_at: string;
}

export interface PublicBrandingConfig {
  appTitle: string;
  showLogo: boolean;
  hasLogo: boolean;
  logoUrl: string | null;
  logoVersion: number;
  showHeader: boolean;
  headerBgColor: string | null;
  headerTextColor: string | null;
  footerBgColor: string | null;
  footerActiveIconColor: string | null;
  footerInactiveIconColor: string | null;
  updatedAt: string | null;
}

export interface AdminBrandingConfigView extends PublicBrandingConfig {
  configured: boolean;
  logoMimeType: string | null;
  updatedBy: string | null;
}

export interface UpdateBrandingInput {
  appTitle?: unknown;
  showLogo?: unknown;
  showHeader?: unknown;
  headerBgColor?: unknown;
  headerTextColor?: unknown;
  footerBgColor?: unknown;
  footerActiveIconColor?: unknown;
  footerInactiveIconColor?: unknown;
}

export const DEFAULT_PUBLIC_BRANDING: PublicBrandingConfig = {
  appTitle: 'NRISA',
  showLogo: true,
  hasLogo: false,
  logoUrl: null,
  logoVersion: 0,
  showHeader: true,
  headerBgColor: null,
  headerTextColor: null,
  footerBgColor: null,
  footerActiveIconColor: null,
  footerInactiveIconColor: null,
  updatedAt: null,
};

function parseOptionalHexColor(raw: unknown, label: string): string | null {
  if (raw === null || raw === undefined) return null;
  if (typeof raw !== 'string') {
    throw new AppError(400, 'VALIDATION_ERROR', `${label} doit être un code couleur hexadécimal (#RRGGBB).`);
  }
  const clean = raw.trim();
  if (clean === '') return null;
  if (!HEX_COLOR_REGEX.test(clean)) {
    throw new AppError(
      400,
      'VALIDATION_ERROR',
      `${label} invalide. Format attendu : #RRGGBB (ex. #0066CC).`,
    );
  }
  return clean.toUpperCase();
}

/**
 * Détecte le vrai type d'image via ses magic bytes (PNG, JPEG, WebP).
 * Refuse explicitement SVG / HTML / fichiers inconnus pour prévenir tout XSS.
 */
export function detectSafeLogoImageFormat(
  bytes: Uint8Array,
): { mimeType: 'image/png' | 'image/jpeg' | 'image/webp'; ext: 'png' | 'jpg' | 'webp' } | null {
  if (bytes.length < 12) return null;

  // PNG : 89 50 4E 47 0D 0A 1A 0A
  if (
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  ) {
    return { mimeType: 'image/png', ext: 'png' };
  }

  // JPEG : FF D8 FF
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return { mimeType: 'image/jpeg', ext: 'jpg' };
  }

  // WebP : RIFF....WEBP
  if (
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    return { mimeType: 'image/webp', ext: 'webp' };
  }

  return null;
}

async function loadBrandingRow(db: D1Database): Promise<BrandingDbRow | null> {
  try {
    return await db
      .prepare('SELECT * FROM app_branding_configs WHERE id = ? LIMIT 1')
      .bind('default')
      .first<BrandingDbRow>();
  } catch {
    return null;
  }
}

function formatPublicBranding(row: BrandingDbRow | null): PublicBrandingConfig {
  if (!row) {
    return { ...DEFAULT_PUBLIC_BRANDING };
  }
  const hasLogo = Boolean(row.logo_r2_key);
  return {
    appTitle: row.app_title,
    showLogo: row.show_logo === 1,
    hasLogo,
    logoUrl: hasLogo ? `/v1/branding/logo?v=${row.logo_version}` : null,
    logoVersion: row.logo_version,
    showHeader: row.show_header === 1,
    headerBgColor: row.header_bg_color,
    headerTextColor: row.header_text_color,
    footerBgColor: row.footer_bg_color,
    footerActiveIconColor: row.footer_active_icon_color,
    footerInactiveIconColor: row.footer_inactive_icon_color,
    updatedAt: row.updated_at,
  };
}

function formatAdminBranding(row: BrandingDbRow | null): AdminBrandingConfigView {
  const base = formatPublicBranding(row);
  return {
    ...base,
    configured: Boolean(row),
    logoMimeType: row?.logo_mime_type ?? null,
    updatedBy: row?.updated_by ?? null,
  };
}

export async function getPublicBrandingConfig(env: EnvBindings): Promise<PublicBrandingConfig> {
  const row = await loadBrandingRow(env.DB);
  return formatPublicBranding(row);
}

export async function getAdminBrandingConfig(env: EnvBindings): Promise<AdminBrandingConfigView> {
  const row = await loadBrandingRow(env.DB);
  return formatAdminBranding(row);
}

export async function updateAdminBrandingConfig(
  env: EnvBindings,
  adminId: string,
  input: UpdateBrandingInput,
): Promise<AdminBrandingConfigView> {
  const existing = await loadBrandingRow(env.DB);

  let appTitle = existing?.app_title ?? 'NRISA';
  if (input.appTitle !== undefined) {
    if (typeof input.appTitle !== 'string' || input.appTitle.trim().length === 0) {
      throw new AppError(400, 'VALIDATION_ERROR', "Le nom affiché dans l'entête est obligatoire.");
    }
    appTitle = input.appTitle.trim().slice(0, 40);
  }

  const showLogo =
    input.showLogo === undefined ? (existing ? existing.show_logo === 1 : true) : Boolean(input.showLogo);
  const showHeader =
    input.showHeader === undefined
      ? (existing ? existing.show_header === 1 : true)
      : Boolean(input.showHeader);

  const headerBgColor =
    input.headerBgColor === undefined
      ? (existing?.header_bg_color ?? null)
      : parseOptionalHexColor(input.headerBgColor, "La couleur de fond de l'entête");

  const headerTextColor =
    input.headerTextColor === undefined
      ? (existing?.header_text_color ?? null)
      : parseOptionalHexColor(input.headerTextColor, "La couleur du texte de l'entête");

  const footerBgColor =
    input.footerBgColor === undefined
      ? (existing?.footer_bg_color ?? null)
      : parseOptionalHexColor(input.footerBgColor, 'La couleur de fond du pied de page');

  const footerActiveIconColor =
    input.footerActiveIconColor === undefined
      ? (existing?.footer_active_icon_color ?? null)
      : parseOptionalHexColor(input.footerActiveIconColor, "La couleur de l'icône active du pied de page");

  const footerInactiveIconColor =
    input.footerInactiveIconColor === undefined
      ? (existing?.footer_inactive_icon_color ?? null)
      : parseOptionalHexColor(
          input.footerInactiveIconColor,
          'La couleur des icônes inactives du pied de page',
        );

  await env.DB.prepare(
    `INSERT INTO app_branding_configs (
       id, app_title, show_logo, logo_r2_key, logo_mime_type, logo_version,
       show_header, header_bg_color, header_text_color,
       footer_bg_color, footer_active_icon_color, footer_inactive_icon_color,
       updated_by, updated_at
     ) VALUES (
       'default', ?, ?, ?, ?, ?,
       ?, ?, ?,
       ?, ?, ?,
       ?, datetime('now')
     )
     ON CONFLICT(id) DO UPDATE SET
       app_title = excluded.app_title,
       show_logo = excluded.show_logo,
       show_header = excluded.show_header,
       header_bg_color = excluded.header_bg_color,
       header_text_color = excluded.header_text_color,
       footer_bg_color = excluded.footer_bg_color,
       footer_active_icon_color = excluded.footer_active_icon_color,
       footer_inactive_icon_color = excluded.footer_inactive_icon_color,
       updated_by = excluded.updated_by,
       updated_at = datetime('now')`,
  )
    .bind(
      appTitle,
      showLogo ? 1 : 0,
      existing?.logo_r2_key ?? null,
      existing?.logo_mime_type ?? null,
      existing?.logo_version ?? 0,
      showHeader ? 1 : 0,
      headerBgColor,
      headerTextColor,
      footerBgColor,
      footerActiveIconColor,
      footerInactiveIconColor,
      adminId,
    )
    .run();

  await recordAdminAuditLog(env.DB, {
    adminId,
    action: 'app_branding.updated',
    targetType: 'app_branding_config',
    targetId: 'default',
    details: {
      appTitle,
      showLogo,
      showHeader,
      headerBgColor,
      headerTextColor,
      footerBgColor,
      footerActiveIconColor,
      footerInactiveIconColor,
    },
  });

  return formatAdminBranding(await loadBrandingRow(env.DB));
}

export async function uploadAdminBrandingLogo(
  env: EnvBindings,
  adminId: string,
  bytes: Uint8Array,
): Promise<AdminBrandingConfigView> {
  if (bytes.byteLength === 0) {
    throw new AppError(400, 'VALIDATION_ERROR', 'Le fichier logo est vide.');
  }
  if (bytes.byteLength > MAX_BRANDING_LOGO_BYTES) {
    throw new AppError(
      413,
      'PAYLOAD_TOO_LARGE',
      'Le logo dépasse la taille maximale autorisée (1 Mo).',
    );
  }

  const detected = detectSafeLogoImageFormat(bytes);
  if (!detected) {
    throw new AppError(
      400,
      'INVALID_IMAGE_FORMAT',
      'Format de logo non pris en charge. Utilisez uniquement PNG, JPEG ou WebP.',
    );
  }

  if (!env.DOCS_BUCKET || typeof env.DOCS_BUCKET.put !== 'function') {
    throw new AppError(
      500,
      'STORAGE_UNAVAILABLE',
      'Le stockage R2 est indisponible pour enregistrer le logo.',
    );
  }

  const existing = await loadBrandingRow(env.DB);
  const nextVersion = (existing?.logo_version ?? 0) + 1;
  const r2Key = `branding/logo-v${nextVersion}.${detected.ext}`;

  await env.DOCS_BUCKET.put(r2Key, bytes, {
    httpMetadata: {
      contentType: detected.mimeType,
      cacheControl: 'public, max-age=86400',
    },
  });

  if (existing?.logo_r2_key && existing.logo_r2_key !== r2Key && typeof env.DOCS_BUCKET.delete === 'function') {
    try {
      await env.DOCS_BUCKET.delete(existing.logo_r2_key);
    } catch {
      // Nettoyage best-effort de l'ancienne version
    }
  }

  await env.DB.prepare(
    `INSERT INTO app_branding_configs (
       id, app_title, show_logo, logo_r2_key, logo_mime_type, logo_version,
       show_header, header_bg_color, header_text_color,
       footer_bg_color, footer_active_icon_color, footer_inactive_icon_color,
       updated_by, updated_at
     ) VALUES (
       'default', ?, 1, ?, ?, ?,
       ?, ?, ?,
       ?, ?, ?,
       ?, datetime('now')
     )
     ON CONFLICT(id) DO UPDATE SET
       show_logo = 1,
       logo_r2_key = excluded.logo_r2_key,
       logo_mime_type = excluded.logo_mime_type,
       logo_version = excluded.logo_version,
       updated_by = excluded.updated_by,
       updated_at = datetime('now')`,
  )
    .bind(
      existing?.app_title ?? 'NRISA',
      r2Key,
      detected.mimeType,
      nextVersion,
      existing ? existing.show_header : 1,
      existing?.header_bg_color ?? null,
      existing?.header_text_color ?? null,
      existing?.footer_bg_color ?? null,
      existing?.footer_active_icon_color ?? null,
      existing?.footer_inactive_icon_color ?? null,
      adminId,
    )
    .run();

  await recordAdminAuditLog(env.DB, {
    adminId,
    action: 'app_branding.logo_uploaded',
    targetType: 'app_branding_config',
    targetId: 'default',
    details: {
      r2Key,
      mimeType: detected.mimeType,
      sizeBytes: bytes.byteLength,
      logoVersion: nextVersion,
    },
  });

  return formatAdminBranding(await loadBrandingRow(env.DB));
}

export async function deleteAdminBrandingLogo(
  env: EnvBindings,
  adminId: string,
): Promise<AdminBrandingConfigView> {
  const existing = await loadBrandingRow(env.DB);
  if (existing?.logo_r2_key && env.DOCS_BUCKET && typeof env.DOCS_BUCKET.delete === 'function') {
    try {
      await env.DOCS_BUCKET.delete(existing.logo_r2_key);
    } catch {
      // Nettoyage best-effort
    }
  }

  if (existing) {
    await env.DB.prepare(
      `UPDATE app_branding_configs
       SET logo_r2_key = NULL, logo_mime_type = NULL, logo_version = logo_version + 1,
           updated_by = ?, updated_at = datetime('now')
       WHERE id = 'default'`,
    )
      .bind(adminId)
      .run();
  }

  await recordAdminAuditLog(env.DB, {
    adminId,
    action: 'app_branding.logo_deleted',
    targetType: 'app_branding_config',
    targetId: 'default',
  });

  return formatAdminBranding(await loadBrandingRow(env.DB));
}

export async function resetAdminBrandingConfig(
  env: EnvBindings,
  adminId: string,
): Promise<AdminBrandingConfigView> {
  const existing = await loadBrandingRow(env.DB);

  await env.DB.prepare(
    `INSERT INTO app_branding_configs (
       id, app_title, show_logo, logo_r2_key, logo_mime_type, logo_version,
       show_header, header_bg_color, header_text_color,
       footer_bg_color, footer_active_icon_color, footer_inactive_icon_color,
       updated_by, updated_at
     ) VALUES (
       'default', 'NRISA', 1, ?, ?, ?,
       1, NULL, NULL,
       NULL, NULL, NULL,
       ?, datetime('now')
     )
     ON CONFLICT(id) DO UPDATE SET
       app_title = 'NRISA',
       show_logo = 1,
       show_header = 1,
       header_bg_color = NULL,
       header_text_color = NULL,
       footer_bg_color = NULL,
       footer_active_icon_color = NULL,
       footer_inactive_icon_color = NULL,
       updated_by = excluded.updated_by,
       updated_at = datetime('now')`,
  )
    .bind(
      existing?.logo_r2_key ?? null,
      existing?.logo_mime_type ?? null,
      existing?.logo_version ?? 0,
      adminId,
    )
    .run();

  await recordAdminAuditLog(env.DB, {
    adminId,
    action: 'app_branding.reset',
    targetType: 'app_branding_config',
    targetId: 'default',
  });

  return formatAdminBranding(await loadBrandingRow(env.DB));
}

export async function servePublicBrandingLogo(env: EnvBindings): Promise<{
  body: ArrayBuffer | ReadableStream;
  contentType: string;
  etag: string;
} | null> {
  const row = await loadBrandingRow(env.DB);
  if (!row?.logo_r2_key || !env.DOCS_BUCKET || typeof env.DOCS_BUCKET.get !== 'function') {
    return null;
  }
  const obj = await env.DOCS_BUCKET.get(row.logo_r2_key);
  if (!obj) return null;
  return {
    body: obj.body,
    contentType: row.logo_mime_type || obj.httpMetadata?.contentType || 'image/png',
    etag: `"logo-v${row.logo_version}"`,
  };
}
