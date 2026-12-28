import { Hono } from 'hono';
import type { AppContext } from '../types/env';
import {
  deleteAdminBrandingLogo,
  deleteAdminHeroSlideImage,
  getAdminBrandingConfig,
  listAdminBrandingHomeOptions,
  MAX_BRANDING_LOGO_BYTES,
  MAX_HERO_IMAGE_BYTES,
  resetAdminBrandingConfig,
  updateAdminBrandingConfig,
  uploadAdminBrandingLogo,
  uploadAdminHeroSlideImage,
  type UpdateBrandingInput,
} from '../lib/branding';
import { AppError } from '../lib/errors';
import {
  requireAdminAuth,
  requireAdminPermission,
  requireRecentAdminReauth,
} from '../middleware/auth';

function decodeBase64ToBytes(rawBase64: string, maxBytes: number, label: string): Uint8Array {
  const clean = rawBase64.replace(/^data:image\/[a-zA-Z0-9.+-]+;base64,/, '').replace(/\s+/g, '');
  if (!clean) {
    throw new AppError(400, 'VALIDATION_ERROR', 'Image base64 vide.');
  }
  // Estimation rapide avant décodage pour éviter une allocation excessive
  if (Math.ceil((clean.length * 3) / 4) > maxBytes + 1024) {
    throw new AppError(
      413,
      'PAYLOAD_TOO_LARGE',
      `${label} dépasse la taille maximale autorisée.`,
    );
  }
  try {
    const bin = atob(clean);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i += 1) {
      bytes[i] = bin.charCodeAt(i);
    }
    return bytes;
  } catch {
    throw new AppError(400, 'VALIDATION_ERROR', `Contenu base64 invalide (${label}).`);
  }
}

async function readImagePayload(
  c: { req: { header: (name: string) => string | undefined; formData: () => Promise<FormData>; json: () => Promise<unknown> } },
  maxBytes: number,
  label: string,
): Promise<Uint8Array> {
  const contentType = (c.req.header('content-type') || '').toLowerCase();
  if (contentType.includes('multipart/form-data')) {
    const formData = await c.req.formData();
    const file: unknown = formData.get('file');
    if (!file || typeof file !== 'object' || typeof (file as Blob).arrayBuffer !== 'function') {
      throw new AppError(400, 'VALIDATION_ERROR', 'Fichier image "file" requis.');
    }
    const buf = await (file as Blob).arrayBuffer();
    return new Uint8Array(buf);
  }

  let raw: unknown;
  try {
    raw = await c.req.json();
  } catch {
    throw new AppError(400, 'INVALID_JSON', 'Corps JSON ou multipart/form-data attendu.');
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new AppError(400, 'VALIDATION_ERROR', 'Image base64 requise.');
  }
  const body = raw as { dataBase64?: unknown };
  if (typeof body.dataBase64 !== 'string') {
    throw new AppError(400, 'VALIDATION_ERROR', 'Champ "dataBase64" requis.');
  }
  return decodeBase64ToBytes(body.dataBase64, maxBytes, label);
}

export function createAdminBrandingRoutes() {
  const routes = new Hono<AppContext>();

  routes.use('*', requireAdminAuth);

  routes.get('/', requireAdminPermission('settings:manage'), async (c) => {
    const branding = await getAdminBrandingConfig(c.env);
    return c.json({ branding });
  });

  routes.get('/options', requireAdminPermission('settings:manage'), async (c) => {
    const options = await listAdminBrandingHomeOptions(c.env);
    return c.json(options);
  });

  routes.put(
    '/',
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

      const branding = await updateAdminBrandingConfig(
        c.env,
        adminUser.id,
        raw as UpdateBrandingInput,
      );
      return c.json({ branding });
    },
  );

  routes.post(
    '/logo',
    requireAdminPermission('settings:manage'),
    requireRecentAdminReauth(),
    async (c) => {
      const adminUser = c.get('adminUser')!;
      const bytes = await readImagePayload(c, MAX_BRANDING_LOGO_BYTES, 'Le logo');
      const branding = await uploadAdminBrandingLogo(c.env, adminUser.id, bytes);
      return c.json({ branding });
    },
  );

  routes.delete(
    '/logo',
    requireAdminPermission('settings:manage'),
    requireRecentAdminReauth(),
    async (c) => {
      const adminUser = c.get('adminUser')!;
      const branding = await deleteAdminBrandingLogo(c.env, adminUser.id);
      return c.json({ branding });
    },
  );

  routes.post(
    '/hero-slides/:slideId/image',
    requireAdminPermission('settings:manage'),
    requireRecentAdminReauth(),
    async (c) => {
      const adminUser = c.get('adminUser')!;
      const slideId = c.req.param('slideId');
      const bytes = await readImagePayload(c, MAX_HERO_IMAGE_BYTES, "L'image de bannière");
      const branding = await uploadAdminHeroSlideImage(c.env, adminUser.id, slideId, bytes);
      return c.json({ branding });
    },
  );

  routes.delete(
    '/hero-slides/:slideId/image',
    requireAdminPermission('settings:manage'),
    requireRecentAdminReauth(),
    async (c) => {
      const adminUser = c.get('adminUser')!;
      const slideId = c.req.param('slideId');
      const branding = await deleteAdminHeroSlideImage(c.env, adminUser.id, slideId);
      return c.json({ branding });
    },
  );

  routes.post(
    '/reset',
    requireAdminPermission('settings:manage'),
    requireRecentAdminReauth(),
    async (c) => {
      const adminUser = c.get('adminUser')!;
      const branding = await resetAdminBrandingConfig(c.env, adminUser.id);
      return c.json({ branding });
    },
  );

  return routes;
}
