import { Hono } from 'hono';
import type { AppContext } from '../types/env';
import { parseIsoFilter } from '../lib/admin-audit';
import { AppError } from '../lib/errors';
import {
  checkGlobalLedgerHealth,
  reconcileAggregatorReport,
  validateAggregatorEntries,
} from '../lib/payment-reconciliation';
import { requireAdminAuth, requireAdminPermission } from '../middleware/auth';

export function createAdminReconciliationRoutes() {
  const routes = new Hono<AppContext>();

  routes.use('*', requireAdminAuth, requireAdminPermission('finance:reports'));

  routes.get('/ledger-health', async (c) => {
    const health = await checkGlobalLedgerHealth(c.env.DB);
    return c.json({ ledgerHealth: health });
  });

  routes.post('/report', async (c) => {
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
    const entries = validateAggregatorEntries(body.entries);
    const from = parseIsoFilter(typeof body.from === 'string' ? body.from : undefined, 'from');
    const to = parseIsoFilter(typeof body.to === 'string' ? body.to : undefined, 'to');

    const report = await reconcileAggregatorReport(c.env, {
      entries,
      from,
      to,
      adminId: adminUser.id,
    });

    return c.json({ report });
  });

  return routes;
}
