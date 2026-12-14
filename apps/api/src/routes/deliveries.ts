import { Hono } from 'hono';
import type { AppContext } from '../types/env';
import {
  getDeliveryChatThread,
  initiateDeliveryCall,
  sendDeliveryChatMessage,
} from '../lib/delivery-communication';
import {
  listDeliveryDisputes,
  openDeliveryDispute,
  retryNoCourierDeliverySearch,
} from '../lib/delivery-incidents';
import {
  connectDeliveryTrackingWebSocket,
  getDeliveryLiveTracking,
} from '../lib/delivery-tracking';
import { AppError } from '../lib/errors';
import type { SmsProvider } from '../lib/sms';
import { requireAuth } from '../middleware/auth';

export function createDeliveriesRoutes(options: { smsProvider?: SmsProvider } = {}) {
  const routes = new Hono<AppContext>();

  routes.use('*', requireAuth);

  routes.get('/:id/tracking', async (c) => {
    const authUser = c.get('authUser')!;
    const deliveryId = c.req.param('id');
    const tracking = await getDeliveryLiveTracking(c.env, {
      deliveryId,
      viewerId: authUser.id,
      viewerRoles: authUser.roles,
    });
    return c.json({ tracking });
  });

  routes.get('/:id/tracking/ws', async (c) => {
    const authUser = c.get('authUser')!;
    const deliveryId = c.req.param('id');
    return connectDeliveryTrackingWebSocket(c.env, {
      deliveryId,
      viewerId: authUser.id,
      viewerRoles: authUser.roles,
      request: c.req.raw,
    });
  });

  routes.get('/:id/messages', async (c) => {
    const authUser = c.get('authUser')!;
    const deliveryId = c.req.param('id');
    const thread = await getDeliveryChatThread(c.env, {
      deliveryId,
      userId: authUser.id,
      userRoles: authUser.roles,
    });
    return c.json(thread);
  });

  routes.post('/:id/messages', async (c) => {
    const authUser = c.get('authUser')!;
    const deliveryId = c.req.param('id');

    let body: Record<string, unknown>;
    try {
      const raw = await c.req.json();
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
        throw new Error('invalid');
      }
      body = raw as Record<string, unknown>;
    } catch {
      throw new AppError(400, 'VALIDATION_ERROR', 'Corps JSON invalide.');
    }

    const message = await sendDeliveryChatMessage(c.env, {
      deliveryId,
      userId: authUser.id,
      userRoles: authUser.roles,
      body: body.body,
      recipientRole: body.recipientRole,
      messageType: body.messageType,
    });
    return c.json({ message }, 201);
  });

  routes.post('/:id/call', async (c) => {
    const authUser = c.get('authUser')!;
    const deliveryId = c.req.param('id');

    let body: Record<string, unknown>;
    try {
      const raw = await c.req.json();
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
        throw new Error('invalid');
      }
      body = raw as Record<string, unknown>;
    } catch {
      throw new AppError(400, 'VALIDATION_ERROR', 'Corps JSON invalide.');
    }

    const call = await initiateDeliveryCall(c.env, {
      deliveryId,
      userId: authUser.id,
      userRoles: authUser.roles,
      targetRole: body.targetRole,
    });
    return c.json({ call });
  });

  routes.post('/:id/retry-search', async (c) => {
    const authUser = c.get('authUser')!;
    const deliveryId = c.req.param('id');
    const result = await retryNoCourierDeliverySearch(c.env, {
      deliveryId,
      actorId: authUser.id,
      actorRoles: authUser.roles,
      ipAddress: c.req.header('cf-connecting-ip') || c.req.header('x-forwarded-for') || null,
      deviceInfo: c.req.header('user-agent') || null,
    });
    return c.json(result);
  });

  routes.get('/:id/disputes', async (c) => {
    const authUser = c.get('authUser')!;
    const deliveryId = c.req.param('id');
    const disputes = await listDeliveryDisputes(c.env, {
      deliveryId,
      viewerId: authUser.id,
      viewerRoles: authUser.roles,
    });
    return c.json({ disputes });
  });

  routes.post('/:id/disputes', async (c) => {
    const authUser = c.get('authUser')!;
    const deliveryId = c.req.param('id');
    let body: Record<string, unknown>;
    try {
      const raw = await c.req.json();
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
        throw new Error('invalid');
      }
      body = raw as Record<string, unknown>;
    } catch {
      throw new AppError(400, 'VALIDATION_ERROR', 'Corps JSON invalide.');
    }

    const dispute = await openDeliveryDispute(c.env, {
      deliveryId,
      reporterId: authUser.id,
      reporterRoles: authUser.roles,
      category: body.category,
      reason: body.reason,
      ipAddress: c.req.header('cf-connecting-ip') || c.req.header('x-forwarded-for') || null,
      deviceInfo: c.req.header('user-agent') || null,
      smsProvider: options.smsProvider,
    });
    return c.json({ dispute }, 201);
  });

  return routes;
}
