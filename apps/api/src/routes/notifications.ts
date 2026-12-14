import { Hono } from 'hono';
import type { AppContext } from '../types/env';
import {
  listUserNotifications,
  markAllNotificationsRead,
  markNotificationRead,
} from '../lib/notifications';
import { requireAuth } from '../middleware/auth';

export function createNotificationsRoutes() {
  const routes = new Hono<AppContext>();

  routes.use('*', requireAuth);

  routes.get('/', async (c) => {
    const authUser = c.get('authUser')!;
    const unreadOnlyParam = c.req.query('unreadOnly')?.trim().toLowerCase();
    const unreadOnly = unreadOnlyParam === 'true' || unreadOnlyParam === '1';
    const limitRaw = Number(c.req.query('limit') ?? 30);
    const limit = Number.isInteger(limitRaw) && limitRaw >= 1 && limitRaw <= 100 ? limitRaw : 30;

    const data = await listUserNotifications(c.env, authUser.id, { unreadOnly, limit });
    return c.json(data);
  });

  routes.post('/read-all', async (c) => {
    const authUser = c.get('authUser')!;
    const result = await markAllNotificationsRead(c.env, authUser.id);
    return c.json(result);
  });

  routes.patch('/:id/read', async (c) => {
    const authUser = c.get('authUser')!;
    const notification = await markNotificationRead(c.env, authUser.id, c.req.param('id'));
    return c.json({ notification });
  });

  return routes;
}
