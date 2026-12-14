import { Hono } from 'hono';
import type { AppContext } from '../types/env';
import {
  checkoutUserCart,
  clearUserCart,
  getUserCart,
  removeCartItem,
  upsertCartItem,
} from '../lib/cart';
import { AppError } from '../lib/errors';
import type { PaymentAggregator } from '../lib/payment-aggregator';
import type { SmsProvider } from '../lib/sms';
import { requireAuth, requireRole } from '../middleware/auth';

export interface CartRoutesOptions {
  paymentAggregator?: PaymentAggregator;
  smsProvider?: SmsProvider;
}

async function parseJsonObject(c: { req: { json: () => Promise<unknown> } }): Promise<
  Record<string, unknown>
> {
  try {
    const raw = await c.req.json();
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      throw new Error('invalid');
    }
    return raw as Record<string, unknown>;
  } catch {
    throw new AppError(400, 'VALIDATION_ERROR', 'Corps JSON invalide.');
  }
}

export function createCartRoutes(options: CartRoutesOptions = {}) {
  const routes = new Hono<AppContext>();

  routes.use('*', requireAuth, requireRole('client'));

  routes.get('/', async (c) => {
    const authUser = c.get('authUser')!;
    const deliveryAddressId = c.req.query('deliveryAddressId') ?? null;
    const cart = await getUserCart(c.env, authUser.id, { deliveryAddressId });
    return c.json({ cart });
  });

  routes.put('/items/:documentId', async (c) => {
    const authUser = c.get('authUser')!;
    const body = await parseJsonObject(c);
    const cart = await upsertCartItem(c.env, authUser.id, c.req.param('documentId'), body);
    return c.json({ cart });
  });

  routes.delete('/items/:documentId', async (c) => {
    const authUser = c.get('authUser')!;
    const cart = await removeCartItem(c.env, authUser.id, c.req.param('documentId'));
    return c.json({ cart });
  });

  routes.delete('/', async (c) => {
    const authUser = c.get('authUser')!;
    const cart = await clearUserCart(c.env, authUser.id);
    return c.json({ cart });
  });

  routes.post('/quote', async (c) => {
    const authUser = c.get('authUser')!;
    const body = await parseJsonObject(c);
    const deliveryAddressId =
      typeof body.deliveryAddressId === 'string' && body.deliveryAddressId.trim().length > 0
        ? body.deliveryAddressId.trim()
        : null;
    const cart = await getUserCart(c.env, authUser.id, { deliveryAddressId });
    return c.json({ cart });
  });

  routes.post('/checkout', async (c) => {
    const authUser = c.get('authUser')!;
    const body = await parseJsonObject(c);
    const ipAddress = c.req.header('cf-connecting-ip') || c.req.header('x-forwarded-for') || null;
    const deviceInfo = c.req.header('user-agent') || null;
    const headerIdem = c.req.header('idempotency-key') || null;

    const result = await checkoutUserCart(c.env, {
      userId: authUser.id,
      rawBody: body,
      headerIdempotencyKey: headerIdem,
      ipAddress,
      deviceInfo,
      requestId: c.get('requestId'),
      paymentAggregator: options.paymentAggregator,
      smsProvider: options.smsProvider,
    });

    return c.json(result, 201);
  });

  return routes;
}
