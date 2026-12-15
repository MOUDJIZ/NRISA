import { Hono } from 'hono';
import type { AppContext } from '../types/env';
import { parseBoundedInt } from '../lib/admin-audit';
import { AppError } from '../lib/errors';
import {
  approvePendingManualPayment,
  getAdminPaymentProviderConfig,
  listPendingManualPayments,
  rejectPendingManualPayment,
  testPaymentProviderConnection,
  updateAdminPaymentProviderConfig,
  type UpdatePaymentProviderInput,
} from '../lib/payment-providers';
import {
  requireAdminAuth,
  requireAdminPermission,
  requireRecentAdminReauth,
} from '../middleware/auth';

export interface AdminPaymentProvidersRoutesOptions {
  fetchImpl?: typeof fetch;
}

export function createAdminPaymentProvidersRoutes(
  options: AdminPaymentProvidersRoutesOptions = {},
) {
  const routes = new Hono<AppContext>();

  routes.use('*', requireAdminAuth);

  routes.get('/config', requireAdminPermission('settings:manage'), async (c) => {
    const data = await getAdminPaymentProviderConfig(c.env);
    return c.json(data);
  });

  routes.put(
    '/config',
    requireAdminPermission('settings:manage'),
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

      const config = await updateAdminPaymentProviderConfig(
        c.env,
        adminUser.id,
        raw as UpdatePaymentProviderInput,
      );
      return c.json({ config });
    },
  );

  routes.post(
    '/config/test',
    requireAdminPermission('settings:manage'),
    requireRecentAdminReauth(),
    async (c) => {
      const adminUser = c.get('adminUser')!;
      const result = await testPaymentProviderConnection(c.env, adminUser.id, {
        fetchImpl: options.fetchImpl,
      });
      return c.json({ result });
    },
  );

  routes.get('/pending-payments', requireAdminPermission('finance:withdrawals'), async (c) => {
    const limit = parseBoundedInt(c.req.query('limit'), 50, 1, 100);
    const payments = await listPendingManualPayments(c.env.DB, limit);
    return c.json({ payments });
  });

  routes.post(
    '/pending-payments/:id/approve',
    requireAdminPermission('finance:withdrawals'),
    requireRecentAdminReauth(),
    async (c) => {
      const adminUser = c.get('adminUser')!;
      let note: string | undefined;
      try {
        const raw = (await c.req.json()) as { note?: unknown };
        if (typeof raw?.note === 'string') note = raw.note;
      } catch {
        // Note optionnelle
      }

      const approval = await approvePendingManualPayment(c.env, {
        transactionId: c.req.param('id'),
        adminId: adminUser.id,
        note,
        ipAddress: c.req.header('cf-connecting-ip') || c.req.header('x-forwarded-for') || null,
        deviceInfo: c.req.header('user-agent') || null,
      });
      return c.json({ approval });
    },
  );

  routes.post(
    '/pending-payments/:id/reject',
    requireAdminPermission('finance:withdrawals'),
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
        throw new AppError(400, 'VALIDATION_ERROR', 'Motif de refus requis.');
      }
      const body = raw as { reason?: unknown };
      const reason = typeof body.reason === 'string' ? body.reason : '';

      const rejection = await rejectPendingManualPayment(c.env, {
        transactionId: c.req.param('id'),
        adminId: adminUser.id,
        reason,
        ipAddress: c.req.header('cf-connecting-ip') || c.req.header('x-forwarded-for') || null,
        deviceInfo: c.req.header('user-agent') || null,
      });
      return c.json({ rejection });
    },
  );

  return routes;
}
