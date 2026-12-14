import { Hono } from 'hono';
import type { AppContext } from '../types/env';
import { AppError } from '../lib/errors';
import {
  createAdminPlan,
  listAdminPlans,
  parseBillingPeriod,
  setAdminPlanStatus,
  updateAdminPlan,
} from '../lib/subscription-plans';
import {
  requireAdminAuth,
  requireAdminPermission,
  requireRecentAdminReauth,
} from '../middleware/auth';

export function createAdminPlansRoutes() {
  const routes = new Hono<AppContext>();

  routes.use('*', requireAdminAuth);

  routes.get('/', requireAdminPermission('subscriptions:view'), async (c) => {
    const countryCode = c.req.query('countryCode')?.trim() || undefined;
    const billingPeriod = parseBillingPeriod(c.req.query('billingPeriod'), false);
    const activeParam = c.req.query('isActive')?.trim().toLowerCase();
    let isActive: boolean | undefined;
    if (activeParam === 'true' || activeParam === '1') isActive = true;
    else if (activeParam === 'false' || activeParam === '0') isActive = false;

    const result = await listAdminPlans(c.env, { countryCode, billingPeriod, isActive });
    return c.json(result);
  });

  routes.post(
    '/',
    requireAdminPermission('subscriptions:manage'),
    requireRecentAdminReauth(),
    async (c) => {
      const adminUser = c.get('adminUser')!;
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

      const result = await createAdminPlan(c.env, {
        adminId: adminUser.id,
        code: body.code,
        name: body.name,
        description: body.description,
        billingPeriod: body.billingPeriod,
        durationDays: body.durationDays,
        priceAmount: body.priceAmount,
        countryCode: body.countryCode,
        currency: body.currency,
        categoryFilter: body.categoryFilter,
        isActive: body.isActive,
        sortOrder: body.sortOrder,
      });

      return c.json(result, 201);
    },
  );

  routes.put(
    '/:id',
    requireAdminPermission('subscriptions:manage'),
    requireRecentAdminReauth(),
    async (c) => {
      const adminUser = c.get('adminUser')!;
      const planId = c.req.param('id');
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

      const result = await updateAdminPlan(c.env, {
        planId,
        adminId: adminUser.id,
        name: body.name,
        description: body.description,
        billingPeriod: body.billingPeriod,
        durationDays: body.durationDays,
        priceAmount: body.priceAmount,
        categoryFilter: body.categoryFilter,
        sortOrder: body.sortOrder,
      });

      return c.json(result);
    },
  );

  routes.patch(
    '/:id/status',
    requireAdminPermission('subscriptions:manage'),
    requireRecentAdminReauth(),
    async (c) => {
      const adminUser = c.get('adminUser')!;
      const planId = c.req.param('id');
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
      if (typeof body.isActive !== 'boolean') {
        throw new AppError(400, 'VALIDATION_ERROR', 'Le champ "isActive" doit être un booléen.');
      }

      const result = await setAdminPlanStatus(c.env, {
        planId,
        adminId: adminUser.id,
        isActive: body.isActive,
      });

      return c.json(result);
    },
  );

  return routes;
}
