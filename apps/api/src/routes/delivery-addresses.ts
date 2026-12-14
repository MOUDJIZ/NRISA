import { Hono } from 'hono';
import type { AppContext } from '../types/env';
import {
  createUserDeliveryAddress,
  deleteUserDeliveryAddress,
  listUserDeliveryAddresses,
  resolveMapPinLocation,
  setDefaultDeliveryAddress,
  updateUserDeliveryAddress,
} from '../lib/delivery-addresses';
import { AppError } from '../lib/errors';
import { requireAuth, requireRole } from '../middleware/auth';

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

export function createDeliveryAddressesRoutes() {
  const routes = new Hono<AppContext>();

  routes.use('*', requireAuth, requireRole('client'));

  routes.get('/', async (c) => {
    const authUser = c.get('authUser')!;
    const data = await listUserDeliveryAddresses(c.env, authUser.id);
    return c.json(data);
  });

  routes.post('/', async (c) => {
    const authUser = c.get('authUser')!;
    const body = await parseJsonObject(c);
    const address = await createUserDeliveryAddress(c.env, authUser.id, body);
    return c.json({ address }, 201);
  });

  routes.post('/resolve-pin', async (c) => {
    const body = await parseJsonObject(c);
    const resolved = await resolveMapPinLocation(c.env, body);
    return c.json({ resolved });
  });

  routes.put('/:id', async (c) => {
    const authUser = c.get('authUser')!;
    const body = await parseJsonObject(c);
    const address = await updateUserDeliveryAddress(c.env, authUser.id, c.req.param('id'), body);
    return c.json({ address });
  });

  routes.patch('/:id/default', async (c) => {
    const authUser = c.get('authUser')!;
    const address = await setDefaultDeliveryAddress(c.env, authUser.id, c.req.param('id'));
    return c.json({ address });
  });

  routes.delete('/:id', async (c) => {
    const authUser = c.get('authUser')!;
    const result = await deleteUserDeliveryAddress(c.env, authUser.id, c.req.param('id'));
    return c.json(result);
  });

  return routes;
}
