import { Hono } from 'hono';
import type { AppContext } from '../types/env';
import { AppError } from '../lib/errors';
import {
  getSettingWithHistory,
  isSettingKey,
  listAllSettings,
  SETTING_DEFINITIONS,
  updateSettingValue,
  type SettingKey,
} from '../lib/settings';
import {
  requireAdminAuth,
  requireAdminPermission,
  requireRecentAdminReauth,
} from '../middleware/auth';

async function parseJsonBody(req: Request): Promise<Record<string, unknown>> {
  let raw: unknown;
  try {
    raw = await req.json();
  } catch {
    throw new AppError(400, 'INVALID_JSON', 'Corps JSON invalide.');
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new AppError(400, 'VALIDATION_ERROR', 'Corps de requête invalide.');
  }
  return raw as Record<string, unknown>;
}

async function parseOptionalJsonBody(req: Request): Promise<Record<string, unknown>> {
  const text = await req.text();
  if (!text.trim()) return {};
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new AppError(400, 'INVALID_JSON', 'Corps JSON invalide.');
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new AppError(400, 'VALIDATION_ERROR', 'Corps de requête invalide.');
  }
  return raw as Record<string, unknown>;
}

function parseOptionalEffectiveAt(raw: unknown): string | undefined {
  if (raw === undefined || raw === null || raw === '') return undefined;
  if (typeof raw !== 'string') {
    throw new AppError(400, 'VALIDATION_ERROR', "Date d'effet invalide (format ISO attendu).");
  }
  const trimmed = raw.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function assertValidSettingKey(rawKey: string): SettingKey {
  if (!isSettingKey(rawKey)) {
    throw new AppError(404, 'SETTING_NOT_FOUND', `Paramètre inconnu : ${rawKey}`);
  }
  return rawKey;
}

export function createAdminSettingsRoutes() {
  const routes = new Hono<AppContext>();

  routes.use('*', requireAdminAuth);
  routes.use('*', requireAdminPermission('settings:manage'));

  routes.get('/', async (c) => {
    const settings = await listAllSettings(c.env);
    return c.json({ settings });
  });

  routes.get('/:key', async (c) => {
    const key = assertValidSettingKey(c.req.param('key'));
    const data = await getSettingWithHistory(c.env, key);
    return c.json(data);
  });

  routes.put('/:key', requireRecentAdminReauth(), async (c) => {
    const key = assertValidSettingKey(c.req.param('key'));
    const adminUser = c.get('adminUser')!;
    const body = await parseJsonBody(c.req.raw);

    if (!('value' in body)) {
      throw new AppError(400, 'VALIDATION_ERROR', 'Le champ "value" est requis.');
    }

    const effectiveAt = parseOptionalEffectiveAt(body.effectiveAt);

    const result = await updateSettingValue(c.env, {
      key,
      rawValue: body.value,
      adminId: adminUser.id,
      effectiveAt,
      auditAction: 'setting_updated',
    });

    return c.json({
      ok: true,
      historyId: result.historyId,
      setting: result.setting,
    });
  });

  routes.post('/:key/reset', requireRecentAdminReauth(), async (c) => {
    const key = assertValidSettingKey(c.req.param('key'));
    const adminUser = c.get('adminUser')!;
    const def = SETTING_DEFINITIONS[key];
    const body = await parseOptionalJsonBody(c.req.raw);
    const effectiveAt = parseOptionalEffectiveAt(body.effectiveAt);

    const result = await updateSettingValue(c.env, {
      key,
      rawValue: def.defaultValue,
      adminId: adminUser.id,
      effectiveAt,
      auditAction: 'setting_reset_to_default',
    });

    return c.json({
      ok: true,
      historyId: result.historyId,
      setting: result.setting,
    });
  });

  routes.post('/:key/rollback', requireRecentAdminReauth(), async (c) => {
    const key = assertValidSettingKey(c.req.param('key'));
    const adminUser = c.get('adminUser')!;
    const body = await parseJsonBody(c.req.raw);
    const historyId = typeof body.historyId === 'string' ? body.historyId.trim() : '';
    const targetRaw = body.target === undefined ? 'new' : body.target;
    if (targetRaw !== 'new' && targetRaw !== 'previous') {
      throw new AppError(
        400,
        'VALIDATION_ERROR',
        'Le champ "target" doit valoir "new" ou "previous".',
      );
    }
    const effectiveAt = parseOptionalEffectiveAt(body.effectiveAt);

    if (!historyId) {
      throw new AppError(400, 'VALIDATION_ERROR', 'Le champ "historyId" est requis.');
    }

    const row = await c.env.DB.prepare(
      'SELECT previous_value_json, new_value_json FROM settings_history WHERE id = ? AND setting_key = ? LIMIT 1',
    )
      .bind(historyId, key)
      .first<{ previous_value_json: string | null; new_value_json: string }>();

    if (!row) {
      throw new AppError(404, 'HISTORY_NOT_FOUND', 'Entrée d’historique introuvable.');
    }

    const rawJson = targetRaw === 'previous' ? row.previous_value_json : row.new_value_json;
    if (rawJson === null) {
      throw new AppError(
        400,
        'NO_PREVIOUS_VALUE',
        'Aucune valeur antérieure disponible pour cette entrée historique.',
      );
    }

    let parsedVal: unknown;
    try {
      parsedVal = JSON.parse(rawJson);
    } catch {
      throw new AppError(500, 'CORRUPTED_SETTING_HISTORY', 'Valeur historique illisible.');
    }

    const result = await updateSettingValue(c.env, {
      key,
      rawValue: parsedVal,
      adminId: adminUser.id,
      effectiveAt,
      auditAction: 'setting_rolled_back',
      auditDetails: {
        rolledBackFromHistoryId: historyId,
        rollbackTarget: targetRaw,
      },
    });

    return c.json({
      ok: true,
      historyId: result.historyId,
      setting: result.setting,
    });
  });

  return routes;
}
