import { Hono } from 'hono';
import type { AppContext } from '../types/env';
import { AppError } from '../lib/errors';
import { type PaymentAggregator } from '../lib/payment-aggregator';
import { getManualMoneyPolicy, resolveActivePaymentAggregator } from '../lib/payment-providers';
import type { SmsProvider } from '../lib/sms';
import { listPublicPlans, parseBillingPeriod } from '../lib/subscription-plans';
import {
  checkUserSubscriptionAccess,
  renewSubscriptionNowWithWallet,
  runSubscriptionsLifecycleJob,
} from '../lib/subscription-lifecycle';
import {
  formatSubscriptionPaymentTx,
  getUserSubscriptionsOverview,
  subscribeToPlan,
  updateSubscriptionAutoRenew,
  type SubscriptionPaymentMethod,
} from '../lib/subscriptions';
import { optionalAuth, requireAuth, requireRole } from '../middleware/auth';

export interface SubscriptionsRoutesOptions {
  paymentAggregator?: PaymentAggregator;
  smsProvider?: SmsProvider;
}

const VALID_SUB_METHODS = new Set<SubscriptionPaymentMethod>([
  'wallet',
  'mobile_money',
  'card',
  'free_trial',
]);

export function createSubscriptionsRoutes(options: SubscriptionsRoutesOptions = {}) {
  const routes = new Hono<AppContext>();

  routes.get('/plans', optionalAuth, async (c) => {
    const authUser = c.get('authUser');
    let countryCode = c.req.query('country')?.trim() || undefined;

    if (!countryCode && authUser) {
      const userRow = await c.env.DB.prepare('SELECT country_code FROM users WHERE id = ? LIMIT 1')
        .bind(authUser.id)
        .first<{ country_code: string }>();
      countryCode = userRow?.country_code || undefined;
    }

    const category = c.req.query('category')?.trim() || undefined;
    const billingPeriod = parseBillingPeriod(c.req.query('billingPeriod'), false);

    const result = await listPublicPlans(c.env, {
      countryCode,
      category,
      billingPeriod,
    });

    return c.json(result);
  });

  routes.get('/me', requireAuth, requireRole('client'), async (c) => {
    const authUser = c.get('authUser')!;
    await runSubscriptionsLifecycleJob(c.env, {
      userId: authUser.id,
      smsProvider: options.smsProvider,
    });
    const overview = await getUserSubscriptionsOverview(c.env, authUser.id);
    return c.json(overview);
  });

  routes.get('/access', requireAuth, requireRole('client'), async (c) => {
    const authUser = c.get('authUser')!;
    const categorySlug = c.req.query('category')?.trim() || undefined;
    const documentId = c.req.query('documentId')?.trim() || undefined;
    const result = await checkUserSubscriptionAccess(c.env, authUser.id, {
      categorySlug,
      documentId,
      smsProvider: options.smsProvider,
    });
    return c.json(result);
  });

  routes.post('/subscribe', requireAuth, requireRole('client'), async (c) => {
    const authUser = c.get('authUser')!;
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
    const planId = typeof body.planId === 'string' ? body.planId.trim() : '';
    const rawMethod =
      typeof body.paymentMethod === 'string' ? body.paymentMethod.trim().toLowerCase() : '';

    if (planId.length < 3 || planId.length > 80) {
      throw new AppError(400, 'VALIDATION_ERROR', 'Identifiant de formule (planId) invalide.');
    }
    if (!VALID_SUB_METHODS.has(rawMethod as SubscriptionPaymentMethod)) {
      throw new AppError(
        400,
        'VALIDATION_ERROR',
        'Moyen de paiement invalide (wallet, mobile_money, card ou free_trial).',
      );
    }

    const clientIdempotencyKey =
      c.req.header('idempotency-key')?.trim() ||
      (typeof body.idempotencyKey === 'string' ? body.idempotencyKey.trim() : '');
    const ipAddress = c.req.header('cf-connecting-ip') || c.req.header('x-forwarded-for') || null;

    const aggregator = await resolveActivePaymentAggregator(c.env, options.paymentAggregator);
    const result = await subscribeToPlan(c.env, {
      userId: authUser.id,
      planId,
      paymentMethod: rawMethod as SubscriptionPaymentMethod,
      pin: typeof body.pin === 'string' ? body.pin : undefined,
      phone: body.phone,
      autoRenew: typeof body.autoRenew === 'boolean' ? body.autoRenew : undefined,
      rawBodyForPciCheck: body,
      clientIdempotencyKey: clientIdempotencyKey || undefined,
      aggregator,
      ipAddress,
      deviceInfo: c.req.header('user-agent') || null,
      requestId: c.get('requestId'),
      smsProvider: options.smsProvider,
    });

    return c.json(result, result.idempotentReplay ? 200 : 201);
  });

  routes.patch('/:id/auto-renew', requireAuth, requireRole('client'), async (c) => {
    const authUser = c.get('authUser')!;
    const subId = c.req.param('id');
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
    if (typeof body.autoRenew !== 'boolean') {
      throw new AppError(400, 'VALIDATION_ERROR', 'Le champ "autoRenew" doit être un booléen.');
    }

    if (body.autoRenew === true) {
      const manualPolicy = await getManualMoneyPolicy(c.env);
      if (manualPolicy.disableAutoRenewSubscriptions) {
        throw new AppError(
          403,
          'AUTO_RENEW_DISABLED_BY_POLICY',
          'Le renouvellement automatique est désactivé par la politique de paiement manuel de NRISA.',
        );
      }
    }

    const result = await updateSubscriptionAutoRenew(c.env, authUser.id, subId, body.autoRenew);
    return c.json(result);
  });

  routes.post('/:id/renew-now', requireAuth, requireRole('client'), async (c) => {
    const authUser = c.get('authUser')!;
    const subId = c.req.param('id');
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
    const pin = typeof body.pin === 'string' ? body.pin : '';
    const clientIdempotencyKey =
      c.req.header('idempotency-key')?.trim() ||
      (typeof body.idempotencyKey === 'string' ? body.idempotencyKey.trim() : '');
    const ipAddress = c.req.header('cf-connecting-ip') || c.req.header('x-forwarded-for') || null;

    const result = await renewSubscriptionNowWithWallet(c.env, {
      userId: authUser.id,
      subscriptionId: subId,
      pin,
      clientIdempotencyKey: clientIdempotencyKey || undefined,
      ipAddress,
      deviceInfo: c.req.header('user-agent') || null,
      requestId: c.get('requestId'),
      smsProvider: options.smsProvider,
    });
    return c.json(result, result.idempotentReplay ? 200 : 201);
  });

  routes.get('/payments/:id', requireAuth, requireRole('client'), async (c) => {
    const authUser = c.get('authUser')!;
    const txId = c.req.param('id');

    const row = await c.env.DB.prepare(
      "SELECT * FROM payment_transactions WHERE id = ? AND user_id = ? AND purpose = 'subscription_payment' LIMIT 1",
    )
      .bind(txId, authUser.id)
      .first<{
        id: string;
        user_id: string;
        wallet_id: string;
        purpose: string;
        payment_method: string;
        provider_name: string;
        provider_reference: string | null;
        currency: string;
        amount: number;
        fee_amount: number;
        total_charged: number;
        status: string;
        checkout_url: string | null;
        instructions: string | null;
        failure_reason: string | null;
        metadata_json: string;
        expires_at: string;
        created_at: string;
      }>();

    if (!row) {
      throw new AppError(404, 'PAYMENT_NOT_FOUND', 'Paiement d’abonnement introuvable.');
    }

    const subRow = await c.env.DB.prepare(
      'SELECT id, status FROM subscriptions WHERE payment_transaction_id = ? LIMIT 1',
    )
      .bind(row.id)
      .first<{ id: string; status: string }>();

    return c.json({
      paymentTransaction: formatSubscriptionPaymentTx(row),
      activated: Boolean(subRow),
      subscriptionId: subRow?.id ?? null,
      subscriptionStatus: subRow?.status ?? null,
    });
  });

  return routes;
}
