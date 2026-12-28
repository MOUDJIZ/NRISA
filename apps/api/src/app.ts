import { Hono } from 'hono';
import type { AppContext } from './types/env';
import { handleAppError } from './lib/errors';
import type { AppIntegrityVerifier } from './lib/app-integrity';
import type { PaymentAggregator } from './lib/payment-aggregator';
import type { SmsProvider } from './lib/sms';
import {
  getPublicBrandingConfig,
  servePublicBrandingLogo,
  servePublicHeroSlideImage,
} from './lib/branding';
import { getPublicOtpPolicy, type EmailOtpProvider } from './lib/otp-providers';
import type { TurnstileVerifier } from './lib/turnstile';
import {
  registerDbAlertRuntime,
  type SecurityAlertTransport,
} from './lib/security-alert-dispatcher';
import {
  requestContextMiddleware,
  securityHeadersMiddleware,
  strictCorsMiddleware,
  wafAndPayloadGuardMiddleware,
} from './middleware/security';
import { optionalAuth } from './middleware/auth';
import { ROLE_CAPABILITIES, resolveCapabilitiesForRoles } from './lib/rbac';
import { getSetting } from './lib/settings';
import { createAdminAuditLogsRoutes } from './routes/admin-audit-logs';
import { createAdminAuthRoutes } from './routes/admin-auth';
import { createAdminBrandingRoutes } from './routes/admin-branding';
import { createAdminDeliveriesRoutes } from './routes/admin-deliveries';
import { createAdminDisputesRoutes } from './routes/admin-disputes';
import { createAdminDocumentsRoutes } from './routes/admin-documents';
import { createAdminFinanceRoutes } from './routes/admin-finance';
import { createAdminNotificationsRoutes } from './routes/admin-notifications';
import { createAdminOrdersRoutes } from './routes/admin-orders';
import { createAdminOtpProvidersRoutes } from './routes/admin-otp-providers';
import { createAdminPaymentProvidersRoutes } from './routes/admin-payment-providers';
import { createAdminPlansRoutes } from './routes/admin-plans';
import { createAdminReconciliationRoutes } from './routes/admin-reconciliation';
import { createAdminRefundsRoutes } from './routes/admin-refunds';
import { createAdminReportsRoutes } from './routes/admin-reports';
import { createAdminRoleRequestsRoutes } from './routes/admin-role-requests';
import { createAdminSecurityRoutes } from './routes/admin-security';
import { createAdminSecurityAlertsRoutes } from './routes/admin-security-alerts';
import { createAdminSettingsRoutes } from './routes/admin-settings';
import { createAdminStatsRoutes } from './routes/admin-stats';
import { createAdminSubscriptionsRoutes } from './routes/admin-subscriptions';
import { createAdminTeamRoutes } from './routes/admin-team';
import { createAdminUsersRoutes } from './routes/admin-users';
import { createAdminWithdrawalsRoutes } from './routes/admin-withdrawals';
import { createAuthRoutes } from './routes/auth';
import { createCartRoutes } from './routes/cart';
import { createCatalogRoutes } from './routes/catalog';
import { createCourierRoutes } from './routes/courier';
import { createCourierSettingsRoutes } from './routes/courier-settings';
import { createDeliveriesRoutes } from './routes/deliveries';
import { createFavoritesRoutes } from './routes/favorites';
import { createDeliveryAddressesRoutes } from './routes/delivery-addresses';
import { createNotificationsRoutes } from './routes/notifications';
import { createOrdersRoutes } from './routes/orders';
import { createPaymentWebhooksRoutes } from './routes/payment-webhooks';
import { createReaderRoutes } from './routes/reader';
import { createRoleRequestsRoutes } from './routes/role-requests';
import { createSellerDashboardRoutes } from './routes/seller-dashboard';
import { createSellerDocumentsRoutes } from './routes/seller-documents';
import { createSellerSettingsRoutes } from './routes/seller-settings';
import { createSubscriptionsRoutes } from './routes/subscriptions';
import { createUserSettingsRoutes } from './routes/user-settings';
import { createWalletRoutes } from './routes/wallet';

export interface CreateAppOptions {
  smsProvider?: SmsProvider;
  emailProvider?: EmailOtpProvider;
  turnstileVerifier?: TurnstileVerifier;
  appIntegrityVerifier?: AppIntegrityVerifier;
  paymentAggregator?: PaymentAggregator;
  paymentFetch?: typeof fetch;
  securityAlertTransport?: SecurityAlertTransport;
}

export function createApp(options: CreateAppOptions = {}) {
  const app = new Hono<AppContext>();

  app.use('*', async (c, next) => {
    if (c.env?.DB) {
      let waitUntil: ((promise: Promise<unknown>) => void) | undefined;
      try {
        const execCtx = c.executionCtx;
        if (execCtx && typeof execCtx.waitUntil === 'function') {
          waitUntil = (promise) => execCtx.waitUntil(promise);
        }
      } catch {
        // Environnement de test sans ExecutionContext Cloudflare Workers
      }
      registerDbAlertRuntime(c.env.DB, {
        env: c.env,
        transport: options.securityAlertTransport,
        waitUntil,
      });
    }
    await next();
  });

  app.use('*', requestContextMiddleware);
  app.use('*', strictCorsMiddleware);
  app.use('*', securityHeadersMiddleware);
  app.use('*', wafAndPayloadGuardMiddleware);

  app.onError(handleAppError);

  app.notFound((c) => {
    return c.json(
      {
        error: {
          code: 'NOT_FOUND',
          message: 'Ressource introuvable.',
          requestId: c.get('requestId'),
        },
      },
      404,
    );
  });

  app.get('/health', async (c) => {
    let dbHealthy = false;
    try {
      const row = await c.env.DB.prepare('SELECT 1 AS ok').first<{ ok: number }>();
      dbHealthy = row?.ok === 1;
    } catch {
      dbHealthy = false;
    }

    const status = dbHealthy ? 200 : 503;
    return c.json(
      {
        status: dbHealthy ? 'ok' : 'degraded',
        app: c.env.APP_NAME || 'NRISA',
        environment: c.env.ENVIRONMENT || 'development',
        checks: {
          database: dbHealthy ? 'up' : 'down',
        },
        timestamp: new Date().toISOString(),
      },
      status,
    );
  });

  app.get('/v1/meta', async (c) => {
    const [countries, content, otpPolicy, branding] = await Promise.all([
      getSetting(c.env, 'countries.enabled'),
      getSetting(c.env, 'content.notifications'),
      getPublicOtpPolicy(c.env),
      getPublicBrandingConfig(c.env),
    ]);
    const primary = countries.find((item) => item.active) ?? countries[0];
    const supportedLocales = Array.from(
      new Set(countries.filter((item) => item.active).flatMap((item) => item.locales)),
    );

    c.header('Cache-Control', 'public, max-age=60, stale-while-revalidate=300');
    return c.json({
      app: c.env.APP_NAME || 'NRISA',
      defaultCountry: primary?.code || c.env.DEFAULT_COUNTRY || 'BF',
      defaultCurrency: primary?.currency || c.env.DEFAULT_CURRENCY || 'XOF',
      defaultLocale: content.defaultLocale || c.env.DEFAULT_LOCALE || 'fr',
      supportedLocales: supportedLocales.length > 0 ? supportedLocales : ['fr'],
      termsVersion: content.termsVersion,
      ...(content.termsSummary ? { termsSummary: content.termsSummary } : {}),
      otp: {
        registrationChannelMode: otpPolicy.registrationChannelMode,
        defaultChannel: otpPolicy.defaultChannel,
        emailEnabled: otpPolicy.emailEnabled,
        smsEnabled: otpPolicy.smsEnabled,
      },
      branding,
      apiVersion: 'v1',
    });
  });

  app.get('/v1/branding/logo', async (c) => {
    const asset = await servePublicBrandingLogo(c.env);
    if (!asset) {
      return c.json(
        {
          error: {
            code: 'LOGO_NOT_FOUND',
            message: 'Aucun logo personnalisé configuré.',
            requestId: c.get('requestId'),
          },
        },
        404,
      );
    }
    const headers = new Headers();
    headers.set('Content-Type', asset.contentType);
    headers.set('ETag', asset.etag);
    headers.set('X-Content-Type-Options', 'nosniff');
    headers.set('Content-Disposition', 'inline');
    headers.set(
      'Cache-Control',
      c.req.query('v') ? 'public, max-age=86400, immutable' : 'public, max-age=60',
    );
    return new Response(asset.body, { status: 200, headers });
  });

  app.get('/v1/branding/hero-image/:slideId', async (c) => {
    const slideId = c.req.param('slideId');
    const asset = await servePublicHeroSlideImage(c.env, slideId);
    if (!asset) {
      return c.json(
        {
          error: {
            code: 'HERO_IMAGE_NOT_FOUND',
            message: 'Aucune image configurée pour ce slide.',
            requestId: c.get('requestId'),
          },
        },
        404,
      );
    }
    const headers = new Headers();
    headers.set('Content-Type', asset.contentType);
    headers.set('ETag', asset.etag);
    headers.set('X-Content-Type-Options', 'nosniff');
    headers.set('Content-Disposition', 'inline');
    headers.set(
      'Cache-Control',
      c.req.query('v') ? 'public, max-age=86400, immutable' : 'public, max-age=60',
    );
    return new Response(asset.body, { status: 200, headers });
  });

  app.get('/v1/rbac/context', optionalAuth, (c) => {
    const authUser = c.get('authUser');
    if (!authUser) {
      return c.json({
        actor: 'visitor',
        roles: ['visitor'],
        capabilities: ROLE_CAPABILITIES.visitor,
      });
    }
    return c.json({
      actor: 'user',
      userId: authUser.id,
      roles: authUser.roles,
      capabilities: resolveCapabilitiesForRoles(authUser.roles),
    });
  });

  app.route(
    '/v1/auth',
    createAuthRoutes({
      smsProvider: options.smsProvider,
      emailProvider: options.emailProvider,
      turnstileVerifier: options.turnstileVerifier,
      appIntegrityVerifier: options.appIntegrityVerifier,
    }),
  );

  app.route(
    '/v1/admin/auth',
    createAdminAuthRoutes({
      turnstileVerifier: options.turnstileVerifier,
    }),
  );

  app.route('/v1/catalog', createCatalogRoutes());
  app.route('/v1/favorites', createFavoritesRoutes());
  app.route(
    '/v1/cart',
    createCartRoutes({
      paymentAggregator: options.paymentAggregator,
      smsProvider: options.smsProvider,
    }),
  );
  app.route('/v1/delivery-addresses', createDeliveryAddressesRoutes());
  app.route('/v1/notifications', createNotificationsRoutes());
  app.route(
    '/v1/account',
    createUserSettingsRoutes({
      smsProvider: options.smsProvider,
    }),
  );
  app.route(
    '/v1/orders',
    createOrdersRoutes({
      paymentAggregator: options.paymentAggregator,
      smsProvider: options.smsProvider,
    }),
  );

  app.route(
    '/v1/role-requests',
    createRoleRequestsRoutes({
      smsProvider: options.smsProvider,
    }),
  );

  app.route('/v1/seller/documents', createSellerDocumentsRoutes());
  app.route('/v1/seller/dashboard', createSellerDashboardRoutes());
  app.route('/v1/seller/settings', createSellerSettingsRoutes());
  app.route('/v1/courier/settings', createCourierSettingsRoutes());
  app.route(
    '/v1/courier',
    createCourierRoutes({
      smsProvider: options.smsProvider,
    }),
  );
  app.route(
    '/v1/deliveries',
    createDeliveriesRoutes({
      smsProvider: options.smsProvider,
    }),
  );
  app.route(
    '/v1/wallet',
    createWalletRoutes({
      paymentAggregator: options.paymentAggregator,
      smsProvider: options.smsProvider,
    }),
  );
  app.route(
    '/v1/webhooks/payments',
    createPaymentWebhooksRoutes({ fetchImpl: options.paymentFetch }),
  );
  app.route(
    '/v1/subscriptions',
    createSubscriptionsRoutes({
      paymentAggregator: options.paymentAggregator,
      smsProvider: options.smsProvider,
    }),
  );
  app.route(
    '/v1/reader',
    createReaderRoutes({
      smsProvider: options.smsProvider,
    }),
  );

  app.route('/v1/admin/security-logs', createAdminSecurityRoutes());
  app.route(
    '/v1/admin/security-alerts',
    createAdminSecurityAlertsRoutes({
      transport: options.securityAlertTransport,
    }),
  );
  app.route('/v1/admin/audit-logs', createAdminAuditLogsRoutes());
  app.route(
    '/v1/admin/users',
    createAdminUsersRoutes({
      smsProvider: options.smsProvider,
    }),
  );
  app.route(
    '/v1/admin/role-requests',
    createAdminRoleRequestsRoutes({
      smsProvider: options.smsProvider,
    }),
  );
  app.route(
    '/v1/admin/documents',
    createAdminDocumentsRoutes({
      smsProvider: options.smsProvider,
    }),
  );
  app.route(
    '/v1/admin/orders',
    createAdminOrdersRoutes({
      smsProvider: options.smsProvider,
    }),
  );
  app.route('/v1/admin/deliveries', createAdminDeliveriesRoutes());
  app.route(
    '/v1/admin/reports',
    createAdminReportsRoutes({
      smsProvider: options.smsProvider,
    }),
  );
  app.route(
    '/v1/admin/disputes',
    createAdminDisputesRoutes({
      smsProvider: options.smsProvider,
    }),
  );
  app.route(
    '/v1/admin/notifications',
    createAdminNotificationsRoutes({
      smsProvider: options.smsProvider,
    }),
  );
  app.route(
    '/v1/admin/withdrawals',
    createAdminWithdrawalsRoutes({
      smsProvider: options.smsProvider,
    }),
  );
  app.route(
    '/v1/admin/refunds',
    createAdminRefundsRoutes({
      smsProvider: options.smsProvider,
    }),
  );
  app.route('/v1/admin/reconciliation', createAdminReconciliationRoutes());
  app.route('/v1/admin/finance', createAdminFinanceRoutes());
  app.route(
    '/v1/admin/payment-providers',
    createAdminPaymentProvidersRoutes({ fetchImpl: options.paymentFetch }),
  );
  app.route(
    '/v1/admin/otp-providers',
    createAdminOtpProvidersRoutes({
      smsProvider: options.smsProvider,
      emailProvider: options.emailProvider,
    }),
  );
  app.route('/v1/admin/stats', createAdminStatsRoutes());
  app.route('/v1/admin/team', createAdminTeamRoutes());
  app.route('/v1/admin/plans', createAdminPlansRoutes());
  app.route(
    '/v1/admin/subscriptions',
    createAdminSubscriptionsRoutes({
      smsProvider: options.smsProvider,
    }),
  );
  app.route('/v1/admin/branding', createAdminBrandingRoutes());
  app.route('/v1/admin/settings', createAdminSettingsRoutes());

  return app;
}
