import { Hono } from 'hono';
import type { AppContext } from '../types/env';
import {
  acceptDeliveryOffer,
  declineDeliveryOffer,
  getCourierActiveDelivery,
  getCourierStatus,
  listNearbyAvailableDeliveries,
  updateCourierAvailability,
} from '../lib/courier';
import { getCourierEarningsSummary } from '../lib/courier-payouts';
import {
  courierCancelActiveDelivery,
  reportClientAbsent,
} from '../lib/delivery-incidents';
import {
  completeDeliveryWithHandoffCode,
  markDeliveryArrived,
  markDeliveryEnRoute,
  markDeliveryPickedUp,
} from '../lib/delivery-progression';
import { pushCourierDeliveryLocation } from '../lib/delivery-tracking';
import { AppError } from '../lib/errors';
import type { SmsProvider } from '../lib/sms';
import { requireAuth, requireRole } from '../middleware/auth';

export function createCourierRoutes(options: { smsProvider?: SmsProvider } = {}) {
  const routes = new Hono<AppContext>();

  routes.use('*', requireAuth, requireRole('courier'));

  routes.get('/status', async (c) => {
    const authUser = c.get('authUser')!;
    const status = await getCourierStatus(c.env, authUser.id);
    return c.json({ courier: status });
  });

  routes.get('/earnings', async (c) => {
    const authUser = c.get('authUser')!;
    const limitRaw = c.req.query('limit');
    const limit = limitRaw ? Number.parseInt(limitRaw, 10) : 20;
    const earnings = await getCourierEarningsSummary(
      c.env,
      authUser.id,
      Number.isFinite(limit) ? limit : 20,
    );
    return c.json(earnings);
  });

  routes.patch('/availability', async (c) => {
    const authUser = c.get('authUser')!;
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

    if (typeof body.isOnline !== 'boolean') {
      throw new AppError(400, 'VALIDATION_ERROR', 'isOnline doit être un booléen (true ou false).');
    }

    const ipAddress = c.req.header('cf-connecting-ip') || c.req.header('x-forwarded-for') || null;
    const deviceInfo = c.req.header('user-agent') || null;

    const status = await updateCourierAvailability(c.env, {
      courierId: authUser.id,
      isOnline: body.isOnline,
      latitude: body.latitude,
      longitude: body.longitude,
      vehicleType: body.vehicleType,
      maxRadiusKm: body.maxRadiusKm,
      ipAddress,
      deviceInfo,
    });

    return c.json({ courier: status });
  });

  routes.get('/deliveries/nearby', async (c) => {
    const authUser = c.get('authUser')!;
    const latRaw = c.req.query('lat');
    const lngRaw = c.req.query('lng');
    const radiusRaw = c.req.query('radiusKm');

    const latitude = latRaw !== undefined && latRaw.trim() !== '' ? Number(latRaw) : undefined;
    const longitude = lngRaw !== undefined && lngRaw.trim() !== '' ? Number(lngRaw) : undefined;
    const radiusKm =
      radiusRaw !== undefined && radiusRaw.trim() !== '' ? Number(radiusRaw) : undefined;

    const result = await listNearbyAvailableDeliveries(c.env, authUser.id, {
      latitude,
      longitude,
      radiusKm,
    });

    return c.json(result);
  });

  routes.get('/deliveries/active', async (c) => {
    const authUser = c.get('authUser')!;
    const delivery = await getCourierActiveDelivery(c.env, authUser.id);
    return c.json({ delivery });
  });

  routes.post('/deliveries/:id/accept', async (c) => {
    const authUser = c.get('authUser')!;
    const deliveryId = c.req.param('id');

    let body: Record<string, unknown> = {};
    const contentType = c.req.header('content-type') ?? '';
    if (contentType.includes('application/json')) {
      try {
        const raw = await c.req.json();
        if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
          body = raw as Record<string, unknown>;
        }
      } catch {
        // Corps optionnel vide accepté
      }
    }

    const ipAddress = c.req.header('cf-connecting-ip') || c.req.header('x-forwarded-for') || null;
    const deviceInfo = c.req.header('user-agent') || null;

    const delivery = await acceptDeliveryOffer(c.env, {
      courierId: authUser.id,
      deliveryId,
      latitude: body.latitude,
      longitude: body.longitude,
      ipAddress,
      deviceInfo,
      smsProvider: options.smsProvider,
    });

    return c.json({ delivery });
  });

  routes.post('/deliveries/:id/decline', async (c) => {
    const authUser = c.get('authUser')!;
    const deliveryId = c.req.param('id');

    let body: Record<string, unknown> = {};
    const contentType = c.req.header('content-type') ?? '';
    if (contentType.includes('application/json')) {
      try {
        const raw = await c.req.json();
        if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
          body = raw as Record<string, unknown>;
        }
      } catch {
        // Corps optionnel vide accepté
      }
    }

    const result = await declineDeliveryOffer(c.env, {
      courierId: authUser.id,
      deliveryId,
      reason: body.reason,
    });

    return c.json(result);
  });

  routes.post('/deliveries/:id/location', async (c) => {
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

    const result = await pushCourierDeliveryLocation(c.env, {
      courierId: authUser.id,
      deliveryId,
      latitude: body.latitude,
      longitude: body.longitude,
      heading: body.heading,
      speedKmh: body.speedKmh,
      accuracyMeters: body.accuracyMeters,
    });

    return c.json(result);
  });

  routes.post('/deliveries/:id/pickup', async (c) => {
    const authUser = c.get('authUser')!;
    const deliveryId = c.req.param('id');
    let note: string | null = null;
    if ((c.req.header('content-type') ?? '').includes('application/json')) {
      try {
        const raw = (await c.req.json()) as { note?: unknown };
        if (typeof raw?.note === 'string') note = raw.note;
      } catch {
        // Corps optionnel
      }
    }
    const delivery = await markDeliveryPickedUp(c.env, {
      courierId: authUser.id,
      deliveryId,
      note,
      ipAddress: c.req.header('cf-connecting-ip') || c.req.header('x-forwarded-for') || null,
      deviceInfo: c.req.header('user-agent') || null,
      smsProvider: options.smsProvider,
    });
    return c.json({ delivery });
  });

  routes.post('/deliveries/:id/en-route', async (c) => {
    const authUser = c.get('authUser')!;
    const deliveryId = c.req.param('id');
    let note: string | null = null;
    if ((c.req.header('content-type') ?? '').includes('application/json')) {
      try {
        const raw = (await c.req.json()) as { note?: unknown };
        if (typeof raw?.note === 'string') note = raw.note;
      } catch {
        // Corps optionnel
      }
    }
    const delivery = await markDeliveryEnRoute(c.env, {
      courierId: authUser.id,
      deliveryId,
      note,
      ipAddress: c.req.header('cf-connecting-ip') || c.req.header('x-forwarded-for') || null,
      deviceInfo: c.req.header('user-agent') || null,
      smsProvider: options.smsProvider,
    });
    return c.json({ delivery });
  });

  routes.post('/deliveries/:id/arrived', async (c) => {
    const authUser = c.get('authUser')!;
    const deliveryId = c.req.param('id');
    const delivery = await markDeliveryArrived(c.env, {
      courierId: authUser.id,
      deliveryId,
      ipAddress: c.req.header('cf-connecting-ip') || c.req.header('x-forwarded-for') || null,
      deviceInfo: c.req.header('user-agent') || null,
      smsProvider: options.smsProvider,
    });
    return c.json({ delivery });
  });

  routes.post('/deliveries/:id/complete', async (c) => {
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

    const completion = await completeDeliveryWithHandoffCode(c.env, {
      courierId: authUser.id,
      deliveryId,
      handoffCode: body.handoffCode,
      ipAddress: c.req.header('cf-connecting-ip') || c.req.header('x-forwarded-for') || null,
      deviceInfo: c.req.header('user-agent') || null,
      smsProvider: options.smsProvider,
    });

    return c.json({ completion });
  });

  routes.post('/deliveries/:id/client-absent', async (c) => {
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

    const result = await reportClientAbsent(c.env, {
      courierId: authUser.id,
      deliveryId,
      note: body.note,
      ipAddress: c.req.header('cf-connecting-ip') || c.req.header('x-forwarded-for') || null,
      deviceInfo: c.req.header('user-agent') || null,
      smsProvider: options.smsProvider,
    });
    return c.json(result);
  });

  routes.post('/deliveries/:id/cancel', async (c) => {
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

    const result = await courierCancelActiveDelivery(c.env, {
      courierId: authUser.id,
      deliveryId,
      reason: body.reason,
      ipAddress: c.req.header('cf-connecting-ip') || c.req.header('x-forwarded-for') || null,
      deviceInfo: c.req.header('user-agent') || null,
      smsProvider: options.smsProvider,
    });
    return c.json(result);
  });

  return routes;
}
