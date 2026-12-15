import { Hono } from 'hono';
import type { AppContext } from '../types/env';
import { AppError } from '../lib/errors';
import {
  getAdminSecurityAlertConfig,
  listAdminSecurityAlertDeliveries,
  testSecurityAlertChannel,
  updateAdminSecurityAlertConfig,
  type SecurityAlertChannel,
  type SecurityAlertTransport,
  type UpdateSecurityAlertConfigInput,
} from '../lib/security-alert-dispatcher';
import {
  requireAdminAuth,
  requireAdminPermission,
  requireRecentAdminReauth,
} from '../middleware/auth';

export interface AdminSecurityAlertsRoutesOptions {
  transport?: SecurityAlertTransport;
}

export function createAdminSecurityAlertsRoutes(
  options: AdminSecurityAlertsRoutesOptions = {},
) {
  const routes = new Hono<AppContext>();

  routes.use('*', requireAdminAuth);

  routes.get('/config', requireAdminPermission('settings:manage'), async (c) => {
    const payload = await getAdminSecurityAlertConfig(c.env);
    return c.json(payload);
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

      const config = await updateAdminSecurityAlertConfig(
        c.env,
        adminUser.id,
        raw as UpdateSecurityAlertConfigInput,
      );
      return c.json({ config });
    },
  );

  routes.post(
    '/test',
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

      const channel = (raw as { channel?: unknown }).channel;
      if (channel !== 'telegram' && channel !== 'whatsapp' && channel !== 'webhook') {
        throw new AppError(
          400,
          'VALIDATION_ERROR',
          'Canal invalide (attendu : telegram, whatsapp ou webhook).',
        );
      }

      const result = await testSecurityAlertChannel(
        c.env,
        adminUser.id,
        c.get('requestId'),
        channel as SecurityAlertChannel,
        { transport: options.transport },
      );
      return c.json({ result });
    },
  );

  routes.get('/deliveries', requireAdminPermission('security_logs:view'), async (c) => {
    const payload = await listAdminSecurityAlertDeliveries(c.env, {
      channel: c.req.query('channel'),
      status: c.req.query('status'),
      severity: c.req.query('severity'),
      limit: Number(c.req.query('limit') ?? 25),
      offset: Number(c.req.query('offset') ?? 0),
    });
    return c.json(payload);
  });

  return routes;
}
