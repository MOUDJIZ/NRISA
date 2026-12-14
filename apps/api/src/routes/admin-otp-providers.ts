import { Hono } from 'hono';
import type { AppContext } from '../types/env';
import { AppError } from '../lib/errors';
import {
  getAdminOtpProviderConfig,
  testOtpProviderDispatch,
  updateAdminOtpProviderConfig,
  type EmailOtpProvider,
  type TestOtpDispatchInput,
  type UpdateOtpProviderInput,
} from '../lib/otp-providers';
import type { SmsProvider } from '../lib/sms';
import {
  requireAdminAuth,
  requireAdminPermission,
  requireRecentAdminReauth,
} from '../middleware/auth';

export interface AdminOtpProvidersRoutesOptions {
  smsProvider?: SmsProvider;
  emailProvider?: EmailOtpProvider;
}

export function createAdminOtpProvidersRoutes(options: AdminOtpProvidersRoutesOptions = {}) {
  const routes = new Hono<AppContext>();

  routes.use('*', requireAdminAuth);

  routes.get('/config', requireAdminPermission('settings:manage'), async (c) => {
    const payload = await getAdminOtpProviderConfig(c.env);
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

      const config = await updateAdminOtpProviderConfig(
        c.env,
        adminUser.id,
        raw as UpdateOtpProviderInput,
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

      const result = await testOtpProviderDispatch(
        c.env,
        adminUser.id,
        c.get('requestId'),
        raw as TestOtpDispatchInput,
        {
          smsProvider: options.smsProvider,
          emailProvider: options.emailProvider,
        },
      );
      return c.json({ result });
    },
  );

  return routes;
}
