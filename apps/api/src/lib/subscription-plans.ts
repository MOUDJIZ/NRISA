import type { EnvBindings } from '../types/env';
import { recordAdminAuditLog } from './admin-audit';
import { AppError } from './errors';
import { getSetting } from './settings';

export type PlanBillingPeriod = 'monthly' | 'annual' | 'trial' | 'custom';

export const VALID_BILLING_PERIODS = new Set<PlanBillingPeriod>([
  'monthly',
  'annual',
  'trial',
  'custom',
]);

export interface SubscriptionPlanRecord {
  id: string;
  code: string;
  name: string;
  description: string | null;
  billingPeriod: PlanBillingPeriod;
  durationDays: number;
  priceAmount: number;
  currency: string;
  countryCode: string;
  categoryFilter: string | null;
  isActive: boolean;
  sortOrder: number;
  activeSubscribersCount?: number;
  createdAt: string;
  updatedAt: string;
}

interface PlanDbRow {
  id: string;
  code: string;
  name: string;
  description: string | null;
  billing_period: PlanBillingPeriod;
  duration_days: number;
  price_amount: number;
  currency: string;
  country_code: string;
  category_filter: string | null;
  is_active: number;
  sort_order: number;
  active_subscribers_count?: number;
  created_at: string;
  updated_at: string;
}

function formatPlan(row: PlanDbRow): SubscriptionPlanRecord {
  return {
    id: row.id,
    code: row.code,
    name: row.name,
    description: row.description ?? null,
    billingPeriod: row.billing_period,
    durationDays: row.duration_days,
    priceAmount: row.price_amount,
    currency: row.currency,
    countryCode: row.country_code,
    categoryFilter: row.category_filter ?? null,
    isActive: row.is_active === 1,
    sortOrder: row.sort_order ?? 0,
    ...(row.active_subscribers_count !== undefined
      ? { activeSubscribersCount: row.active_subscribers_count }
      : {}),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function parseBillingPeriod(
  raw: unknown,
  required = true,
): PlanBillingPeriod | undefined {
  if (raw === undefined || raw === null || (typeof raw === 'string' && raw.trim() === '')) {
    if (required) {
      throw new AppError(
        400,
        'VALIDATION_ERROR',
        'billingPeriod obligatoire (monthly, annual, trial ou custom).',
      );
    }
    return undefined;
  }
  const clean = typeof raw === 'string' ? raw.trim().toLowerCase() : '';
  if (VALID_BILLING_PERIODS.has(clean as PlanBillingPeriod)) {
    return clean as PlanBillingPeriod;
  }
  throw new AppError(
    400,
    'VALIDATION_ERROR',
    'billingPeriod invalide (monthly, annual, trial ou custom).',
  );
}

function defaultDurationForPeriod(period: PlanBillingPeriod): number {
  switch (period) {
    case 'monthly':
      return 30;
    case 'annual':
      return 365;
    case 'trial':
      return 7;
    case 'custom':
      return 90;
  }
}

function validatePlanCode(raw: unknown): string {
  const clean = typeof raw === 'string' ? raw.trim().toUpperCase() : '';
  if (!/^[A-Z0-9_-]{3,48}$/.test(clean)) {
    throw new AppError(
      400,
      'VALIDATION_ERROR',
      'Le code formule doit contenir 3 à 48 caractères alphanumériques (A-Z, 0-9, _ ou -).',
    );
  }
  return clean;
}

function validatePlanName(raw: unknown): string {
  const clean = typeof raw === 'string' ? raw.trim() : '';
  if (clean.length < 2 || clean.length > 100) {
    throw new AppError(
      400,
      'VALIDATION_ERROR',
      'Le nom de la formule doit contenir entre 2 et 100 caractères.',
    );
  }
  return clean;
}

function validateDurationDays(raw: unknown, period: PlanBillingPeriod): number {
  if (raw === undefined || raw === null) {
    return defaultDurationForPeriod(period);
  }
  if (typeof raw !== 'number' || !Number.isSafeInteger(raw) || raw < 1 || raw > 3650) {
    throw new AppError(
      400,
      'VALIDATION_ERROR',
      'La durée doit être un entier entre 1 et 3 650 jours.',
    );
  }
  return raw;
}

function validatePriceAmount(raw: unknown, period: PlanBillingPeriod): number {
  if (typeof raw !== 'number' || !Number.isSafeInteger(raw) || raw < 0 || raw > 10_000_000) {
    throw new AppError(
      400,
      'VALIDATION_ERROR',
      'Le prix doit être un entier entre 0 et 10 000 000.',
    );
  }
  if (period === 'trial' && raw > 0) {
    throw new AppError(
      400,
      'VALIDATION_ERROR',
      'Une formule d’essai gratuit (trial) doit avoir un prix égal à 0.',
    );
  }
  return raw;
}

function validateCategoryFilter(raw: unknown): string | null {
  if (raw === undefined || raw === null) return null;
  if (typeof raw !== 'string') {
    throw new AppError(400, 'VALIDATION_ERROR', 'categoryFilter invalide.');
  }
  const clean = raw.trim().toLowerCase();
  if (clean === '') return null;
  if (!/^[a-z0-9_-]{2,64}$/.test(clean)) {
    throw new AppError(
      400,
      'VALIDATION_ERROR',
      'categoryFilter doit être un identifiant de catégorie valide (a-z, 0-9, _ ou -).',
    );
  }
  return clean;
}

function validateDescription(raw: unknown): string | null {
  if (raw === undefined || raw === null) return null;
  if (typeof raw !== 'string') {
    throw new AppError(400, 'VALIDATION_ERROR', 'description invalide.');
  }
  const clean = raw.trim();
  if (clean === '') return null;
  if (clean.length > 400) {
    throw new AppError(
      400,
      'VALIDATION_ERROR',
      'La description de la formule ne doit pas dépasser 400 caractères.',
    );
  }
  return clean;
}

function validateSortOrder(raw: unknown): number {
  if (raw === undefined || raw === null) return 0;
  if (typeof raw !== 'number' || !Number.isSafeInteger(raw) || raw < 0 || raw > 1000) {
    throw new AppError(400, 'VALIDATION_ERROR', 'sortOrder doit être un entier entre 0 et 1 000.');
  }
  return raw;
}

export async function listPublicPlans(
  env: EnvBindings,
  options: {
    countryCode?: string;
    category?: string;
    billingPeriod?: PlanBillingPeriod;
  } = {},
): Promise<{
  countryCode: string;
  plans: SubscriptionPlanRecord[];
  rules: {
    gracePeriodDays: number;
    autoRenewDefault: boolean;
    reminderDaysBefore: number;
  };
}> {
  const [countries, subRules] = await Promise.all([
    getSetting(env, 'countries.enabled'),
    getSetting(env, 'subscriptions.rules'),
  ]);

  const primaryCountry = countries.find((c) => c.active)?.code ?? env.DEFAULT_COUNTRY ?? 'BF';
  const countryCode = (options.countryCode?.trim() || primaryCountry).toUpperCase();

  const conditions = ['is_active = 1', 'UPPER(country_code) = ?'];
  const bindings: unknown[] = [countryCode];

  if (options.billingPeriod) {
    conditions.push('billing_period = ?');
    bindings.push(options.billingPeriod);
  }
  if (options.category && options.category.trim() !== '') {
    // Retourne les formules globales (category_filter IS NULL) ainsi que celles de la catégorie demandée
    conditions.push('(category_filter IS NULL OR lower(category_filter) = ?)');
    bindings.push(options.category.trim().toLowerCase());
  }

  const rowsRes = await env.DB.prepare(
    `SELECT * FROM plans
     WHERE ${conditions.join(' AND ')}
     ORDER BY sort_order ASC, price_amount ASC, duration_days ASC`,
  )
    .bind(...bindings)
    .all<PlanDbRow>();

  return {
    countryCode,
    plans: rowsRes.results.map(formatPlan),
    rules: subRules,
  };
}

export async function listAdminPlans(
  env: EnvBindings,
  options: {
    countryCode?: string;
    billingPeriod?: PlanBillingPeriod;
    isActive?: boolean;
  } = {},
): Promise<{
  plans: SubscriptionPlanRecord[];
  total: number;
  summary: {
    activeCount: number;
    inactiveCount: number;
    activeSubscribersTotal: number;
  };
}> {
  const conditions: string[] = [];
  const bindings: unknown[] = [];

  if (options.countryCode && options.countryCode.trim() !== '') {
    conditions.push('UPPER(p.country_code) = ?');
    bindings.push(options.countryCode.trim().toUpperCase());
  }
  if (options.billingPeriod) {
    conditions.push('p.billing_period = ?');
    bindings.push(options.billingPeriod);
  }
  if (options.isActive !== undefined) {
    conditions.push('p.is_active = ?');
    bindings.push(options.isActive ? 1 : 0);
  }

  const whereSql = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';

  const [rowsRes, summaryRow] = await Promise.all([
    env.DB.prepare(
      `SELECT
         p.*,
         (
           SELECT COUNT(*)
           FROM subscriptions s
           WHERE s.plan_id = p.id AND s.status IN ('active', 'grace_period')
         ) AS active_subscribers_count
       FROM plans p
       ${whereSql}
       ORDER BY p.is_active DESC, p.country_code ASC, p.sort_order ASC, p.price_amount ASC`,
    )
      .bind(...bindings)
      .all<PlanDbRow>(),
    env.DB.prepare(
      `SELECT
         COALESCE(SUM(CASE WHEN is_active = 1 THEN 1 ELSE 0 END), 0) AS active_count,
         COALESCE(SUM(CASE WHEN is_active = 0 THEN 1 ELSE 0 END), 0) AS inactive_count,
         (SELECT COUNT(*) FROM subscriptions WHERE status IN ('active', 'grace_period')) AS active_subscribers_total
       FROM plans`,
    ).first<{
      active_count: number;
      inactive_count: number;
      active_subscribers_total: number;
    }>(),
  ]);

  const plans = rowsRes.results.map(formatPlan);
  return {
    plans,
    total: plans.length,
    summary: {
      activeCount: summaryRow?.active_count ?? 0,
      inactiveCount: summaryRow?.inactive_count ?? 0,
      activeSubscribersTotal: summaryRow?.active_subscribers_total ?? 0,
    },
  };
}

export async function createAdminPlan(
  env: EnvBindings,
  params: {
    adminId: string;
    code: unknown;
    name: unknown;
    description?: unknown;
    billingPeriod: unknown;
    durationDays?: unknown;
    priceAmount: unknown;
    countryCode?: unknown;
    currency?: unknown;
    categoryFilter?: unknown;
    isActive?: unknown;
    sortOrder?: unknown;
  },
): Promise<{ plan: SubscriptionPlanRecord }> {
  const code = validatePlanCode(params.code);
  const name = validatePlanName(params.name);
  const description = validateDescription(params.description);
  const billingPeriod = parseBillingPeriod(params.billingPeriod, true)!;
  const durationDays = validateDurationDays(params.durationDays, billingPeriod);
  const priceAmount = validatePriceAmount(params.priceAmount, billingPeriod);
  const categoryFilter = validateCategoryFilter(params.categoryFilter);
  const sortOrder = validateSortOrder(params.sortOrder);
  const isActive = params.isActive === undefined ? true : Boolean(params.isActive);

  const countries = await getSetting(env, 'countries.enabled');
  const defaultCountry = countries.find((c) => c.active)?.code ?? env.DEFAULT_COUNTRY ?? 'BF';
  const countryCode =
    typeof params.countryCode === 'string' && params.countryCode.trim() !== ''
      ? params.countryCode.trim().toUpperCase()
      : defaultCountry;

  if (!/^[A-Z]{2,4}$/.test(countryCode)) {
    throw new AppError(400, 'VALIDATION_ERROR', 'Code pays invalide (ex. BF, CI, SN).');
  }

  const matchedCountry = countries.find((c) => c.code.toUpperCase() === countryCode);
  const currency =
    typeof params.currency === 'string' && params.currency.trim() !== ''
      ? params.currency.trim().toUpperCase()
      : (matchedCountry?.currency ?? env.DEFAULT_CURRENCY ?? 'XOF').toUpperCase();

  if (!/^[A-Z]{3}$/.test(currency)) {
    throw new AppError(400, 'VALIDATION_ERROR', 'Devise invalide (code ISO à 3 lettres).');
  }

  const duplicateCode = await env.DB.prepare('SELECT id FROM plans WHERE UPPER(code) = ? LIMIT 1')
    .bind(code)
    .first<{ id: string }>();

  if (duplicateCode) {
    throw new AppError(
      409,
      'PLAN_CODE_EXISTS',
      `Une formule d’abonnement avec le code « ${code} » existe déjà.`,
    );
  }

  const planId = `plan_${crypto.randomUUID().replace(/-/g, '').slice(0, 14)}`;

  await env.DB.prepare(
    `INSERT INTO plans (
       id, code, name, description, billing_period, duration_days,
       price_amount, currency, country_code, category_filter, is_active, sort_order
     )
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  )
    .bind(
      planId,
      code,
      name,
      description,
      billingPeriod,
      durationDays,
      priceAmount,
      currency,
      countryCode,
      categoryFilter,
      isActive ? 1 : 0,
      sortOrder,
    )
    .run();

  await recordAdminAuditLog(env.DB, {
    adminId: params.adminId,
    action: 'subscription_plan_created',
    targetType: 'plan',
    targetId: planId,
    details: {
      code,
      name,
      billingPeriod,
      durationDays,
      priceAmount,
      currency,
      countryCode,
      categoryFilter,
      isActive,
    },
  });

  const created = await env.DB.prepare('SELECT * FROM plans WHERE id = ? LIMIT 1')
    .bind(planId)
    .first<PlanDbRow>();

  return { plan: formatPlan(created!) };
}

export async function updateAdminPlan(
  env: EnvBindings,
  params: {
    planId: string;
    adminId: string;
    name?: unknown;
    description?: unknown;
    billingPeriod?: unknown;
    durationDays?: unknown;
    priceAmount?: unknown;
    categoryFilter?: unknown;
    sortOrder?: unknown;
  },
): Promise<{ plan: SubscriptionPlanRecord }> {
  const existing = await env.DB.prepare('SELECT * FROM plans WHERE id = ? LIMIT 1')
    .bind(params.planId)
    .first<PlanDbRow>();

  if (!existing) {
    throw new AppError(404, 'PLAN_NOT_FOUND', 'Formule d’abonnement introuvable.');
  }

  const nextBillingPeriod =
    params.billingPeriod !== undefined
      ? parseBillingPeriod(params.billingPeriod, true)!
      : existing.billing_period;
  const nextName = params.name !== undefined ? validatePlanName(params.name) : existing.name;
  const nextDescription =
    params.description !== undefined
      ? validateDescription(params.description)
      : existing.description;
  const nextDurationDays =
    params.durationDays !== undefined
      ? validateDurationDays(params.durationDays, nextBillingPeriod)
      : existing.duration_days;
  const nextPriceAmount =
    params.priceAmount !== undefined
      ? validatePriceAmount(params.priceAmount, nextBillingPeriod)
      : existing.price_amount;
  const nextCategoryFilter =
    params.categoryFilter !== undefined
      ? validateCategoryFilter(params.categoryFilter)
      : existing.category_filter;
  const nextSortOrder =
    params.sortOrder !== undefined ? validateSortOrder(params.sortOrder) : existing.sort_order;

  await env.DB.prepare(
    `UPDATE plans
     SET name = ?,
         description = ?,
         billing_period = ?,
         duration_days = ?,
         price_amount = ?,
         category_filter = ?,
         sort_order = ?,
         updated_at = datetime('now')
     WHERE id = ?`,
  )
    .bind(
      nextName,
      nextDescription,
      nextBillingPeriod,
      nextDurationDays,
      nextPriceAmount,
      nextCategoryFilter,
      nextSortOrder,
      existing.id,
    )
    .run();

  await recordAdminAuditLog(env.DB, {
    adminId: params.adminId,
    action: 'subscription_plan_updated',
    targetType: 'plan',
    targetId: existing.id,
    details: {
      code: existing.code,
      previousPrice: existing.price_amount,
      newPrice: nextPriceAmount,
      previousDurationDays: existing.duration_days,
      newDurationDays: nextDurationDays,
      categoryFilter: nextCategoryFilter,
    },
  });

  const updated = await env.DB.prepare('SELECT * FROM plans WHERE id = ? LIMIT 1')
    .bind(existing.id)
    .first<PlanDbRow>();

  return { plan: formatPlan(updated!) };
}

export async function setAdminPlanStatus(
  env: EnvBindings,
  params: {
    planId: string;
    adminId: string;
    isActive: boolean;
  },
): Promise<{ plan: SubscriptionPlanRecord }> {
  const existing = await env.DB.prepare('SELECT * FROM plans WHERE id = ? LIMIT 1')
    .bind(params.planId)
    .first<PlanDbRow>();

  if (!existing) {
    throw new AppError(404, 'PLAN_NOT_FOUND', 'Formule d’abonnement introuvable.');
  }

  await env.DB.prepare(
    `UPDATE plans
     SET is_active = ?,
         updated_at = datetime('now')
     WHERE id = ?`,
  )
    .bind(params.isActive ? 1 : 0, existing.id)
    .run();

  await recordAdminAuditLog(env.DB, {
    adminId: params.adminId,
    action: params.isActive ? 'subscription_plan_activated' : 'subscription_plan_deactivated',
    targetType: 'plan',
    targetId: existing.id,
    details: {
      code: existing.code,
      isActive: params.isActive,
    },
  });

  const updated = await env.DB.prepare('SELECT * FROM plans WHERE id = ? LIMIT 1')
    .bind(existing.id)
    .first<PlanDbRow>();

  return { plan: formatPlan(updated!) };
}
