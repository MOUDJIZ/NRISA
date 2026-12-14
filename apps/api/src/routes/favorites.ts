import { Hono } from 'hono';
import type { AppContext } from '../types/env';
import {
  addUserFavorite,
  listUserFavoriteIds,
  removeUserFavorite,
} from '../lib/document-social';
import { requireAuth, requireRole } from '../middleware/auth';

export function createFavoritesRoutes() {
  const routes = new Hono<AppContext>();

  routes.use('*', requireAuth, requireRole('client'));

  routes.get('/', async (c) => {
    const authUser = c.get('authUser')!;
    const result = await listUserFavoriteIds(c.env, authUser.id);
    return c.json(result);
  });

  routes.post('/:documentId', async (c) => {
    const authUser = c.get('authUser')!;
    const result = await addUserFavorite(c.env, authUser.id, c.req.param('documentId'));
    return c.json(result);
  });

  routes.delete('/:documentId', async (c) => {
    const authUser = c.get('authUser')!;
    const result = await removeUserFavorite(c.env, authUser.id, c.req.param('documentId'));
    return c.json(result);
  });

  return routes;
}
