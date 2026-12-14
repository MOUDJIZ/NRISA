import { Hono } from 'hono';
import type { AppContext } from '../types/env';
import { AppError } from '../lib/errors';
import { cancelOrderWithRules } from '../lib/order-cancellation';
import {
  createAndPayPhysicalOrder,
  getBuyerOrderById,
  getBuyerOrderPaymentStatus,
  listBuyerOrders,
  quotePhysicalOrder,
} from '../lib/orders';
import type { PaymentAggregator } from '../lib/payment-aggregator';
import type { SmsProvider } from '../lib/sms';
import { requireAuth, requireRole } from '../middleware/auth';

export interface OrdersRoutesOptions {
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

export function createOrdersRoutes(options: OrdersRoutesOptions = {}) {
  const routes = new Hono<AppContext>();

  routes.use('*', requireAuth, requireRole('client'));

  routes.post('/quote', async (c) => {
    const authUser = c.get('authUser')!;
    const body = await parseJsonObject(c);
    const quote = await quotePhysicalOrder(c.env, authUser.id, body);
    return c.json({ quote });
  });

  routes.post('/', async (c) => {
    const authUser = c.get('authUser')!;
    const body = await parseJsonObject(c);
    const ipAddress = c.req.header('cf-connecting-ip') || c.req.header('x-forwarded-for') || null;
    const deviceInfo = c.req.header('user-agent') || null;
    const headerIdem = c.req.header('idempotency-key') || null;

    const result = await createAndPayPhysicalOrder(c.env, {
      userId: authUser.id,
      rawBody: body,
      headerIdempotencyKey: headerIdem,
      ipAddress,
      deviceInfo,
      requestId: c.get('requestId'),
      paymentAggregator: options.paymentAggregator,
      smsProvider: options.smsProvider,
    });

    const status = result.idempotentReplay ? 200 : 201;
    return c.json(result, status);
  });

  routes.get('/', async (c) => {
    const authUser = c.get('authUser')!;
    const limitRaw = Number(c.req.query('limit') ?? 30);
    const limit = Number.isInteger(limitRaw) && limitRaw >= 1 && limitRaw <= 100 ? limitRaw : 30;
    const orders = await listBuyerOrders(c.env, authUser.id, limit);
    return c.json({ orders });
  });

  routes.get('/payments/:txId', async (c) => {
    const authUser = c.get('authUser')!;
    const data = await getBuyerOrderPaymentStatus(c.env, authUser.id, c.req.param('txId'));
    return c.json(data);
  });

  routes.get('/:id', async (c) => {
    const authUser = c.get('authUser')!;
    const data = await getBuyerOrderById(c.env, authUser.id, c.req.param('id'));
    return c.json(data);
  });

  routes.post('/:id/cancel', async (c) => {
    const authUser = c.get('authUser')!;
    const body = await parseJsonObject(c);
    const reason = typeof body.reason === 'string' ? body.reason : '';
    const ipAddress = c.req.header('cf-connecting-ip') || c.req.header('x-forwarded-for') || null;
    const deviceInfo = c.req.header('user-agent') || null;

    const cancellation = await cancelOrderWithRules(c.env, {
      orderId: c.req.param('id'),
      actorId: authUser.id,
      actorRole: 'buyer',
      reason,
      ipAddress,
      deviceInfo,
      smsProvider: options.smsProvider,
    });

    return c.json({ cancellation });
  });

  return routes;
}
