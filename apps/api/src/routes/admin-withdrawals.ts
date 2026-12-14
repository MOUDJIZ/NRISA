import { Hono } from 'hono';
import type { AppContext } from '../types/env';
import { parseBoundedInt } from '../lib/admin-audit';
import { AppError } from '../lib/errors';
import type { SmsProvider } from '../lib/sms';
import {
  approveAdminWithdrawal,
  listAdminWithdrawals,
  parseWithdrawalStatusFilter,
  rejectAdminWithdrawal,
} from '../lib/wallet-withdrawals';
import {
  requireAdminAuth,
  requireAdminPermission,
  requireRecentAdminReauth,
} from '../middleware/auth';

export interface AdminWithdrawalsRoutesOptions {
  smsProvider?: SmsProvider;
}

export function createAdminWithdrawalsRoutes(options: AdminWithdrawalsRoutesOptions = {}) {
  const routes = new Hono<AppContext>();

  routes.use('*', requireAdminAuth, requireAdminPermission('finance:withdrawals'));

  routes.get('/', async (c) => {
    const status = parseWithdrawalStatusFilter(c.req.query('status'));
    const limit = parseBoundedInt(c.req.query('limit'), 20, 1, 100);
    const offset = parseBoundedInt(c.req.query('offset'), 0, 0, 10_000);

    const result = await listAdminWithdrawals(c.env, { status, limit, offset });
    return c.json(result);
  });

  routes.post('/:id/approve', requireRecentAdminReauth(), async (c) => {
    const adminUser = c.get('adminUser')!;
    const withdrawalId = c.req.param('id');

    let body: Record<string, unknown> = {};
    const rawText = await c.req.text();
    if (rawText.trim().length > 0) {
      let parsed: unknown;
      try {
        parsed = JSON.parse(rawText);
      } catch {
        throw new AppError(400, 'INVALID_JSON', 'Corps JSON invalide.');
      }
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        throw new AppError(400, 'VALIDATION_ERROR', 'Corps de requête invalide.');
      }
      body = parsed as Record<string, unknown>;
    }

    const payoutReference =
      typeof body.payoutReference === 'string' ? body.payoutReference.trim() : undefined;
    const bypassDelay = body.bypassDelay === true;

    const result = await approveAdminWithdrawal(c.env, {
      withdrawalId,
      adminId: adminUser.id,
      payoutReference,
      bypassDelay,
      smsProvider: options.smsProvider,
    });

    return c.json(result);
  });

  routes.post('/:id/reject', requireRecentAdminReauth(), async (c) => {
    const adminUser = c.get('adminUser')!;
    const withdrawalId = c.req.param('id');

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
    const reason = typeof body.reason === 'string' ? body.reason : '';

    const result = await rejectAdminWithdrawal(c.env, {
      withdrawalId,
      adminId: adminUser.id,
      reason,
      smsProvider: options.smsProvider,
    });

    return c.json(result);
  });

  return routes;
}
