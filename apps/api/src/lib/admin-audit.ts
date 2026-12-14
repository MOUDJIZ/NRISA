import { AppError } from './errors';

export interface RecordAdminAuditParams {
  adminId: string;
  action: string;
  targetType: string;
  targetId: string;
  details?: Record<string, unknown>;
}

/**
 * Enregistre une action administrative sensible dans le journal immuable admin_audit_logs.
 */
export async function recordAdminAuditLog(
  db: D1Database,
  params: RecordAdminAuditParams,
): Promise<void> {
  await db
    .prepare(
      `INSERT INTO admin_audit_logs (id, admin_id, action, target_type, target_id, details_json)
       VALUES (?, ?, ?, ?, ?, ?)`,
    )
    .bind(
      crypto.randomUUID(),
      params.adminId,
      params.action,
      params.targetType,
      params.targetId,
      JSON.stringify(params.details ?? {}),
    )
    .run();
}

export function parseBoundedInt(
  raw: string | undefined,
  fallback: number,
  min: number,
  max: number,
): number {
  if (raw === undefined || raw === '') return fallback;
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isFinite(parsed)) {
    throw new AppError(400, 'VALIDATION_ERROR', 'Paramètre numérique invalide.');
  }
  return Math.min(max, Math.max(min, parsed));
}

export function parseIsoFilter(raw: string | undefined, paramName: string): string | null {
  if (!raw || !raw.trim()) return null;
  const trimmed = raw.trim();
  const parsedMs = Date.parse(trimmed);
  if (!Number.isFinite(parsedMs)) {
    throw new AppError(400, 'VALIDATION_ERROR', `Date invalide pour ${paramName}.`);
  }
  return new Date(parsedMs).toISOString().replace('T', ' ').slice(0, 19);
}

export function safeParseJsonObject(raw: string): Record<string, unknown> {
  try {
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
  } catch {
    // Retour objet vide si JSON malformé
  }
  return {};
}

/**
 * Protège les exports CSV contre l'injection de formules (=, +, -, @, tab, CR).
 */
export function escapeCsvCell(value: string): string {
  const formulaSafe = /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
  return `"${formulaSafe.replace(/"/g, '""')}"`;
}
