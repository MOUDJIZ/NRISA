import { Hono } from 'hono';
import type { AppContext } from '../types/env';
import { AppError } from '../lib/errors';
import {
  consumeTemporaryR2Link,
  issueDocumentTemporaryLink,
  openDigitalReadingSession,
  rejectDirectDocumentContentAccess,
  revokeTemporaryLinkByOwner,
} from '../lib/reader';
import { recordReadingProgress } from '../lib/revenue-share';
import type { SmsProvider } from '../lib/sms';
import { requireAuth, requireRole } from '../middleware/auth';

export interface ReaderRoutesOptions {
  smsProvider?: SmsProvider;
}

export function createReaderRoutes(options: ReaderRoutesOptions = {}) {
  const routes = new Hono<AppContext>();

  routes.use('*', requireAuth, requireRole('client'));

  routes.post('/documents/:id/session', async (c) => {
    const authUser = c.get('authUser')!;
    const documentId = c.req.param('id');
    const ipAddress = c.req.header('cf-connecting-ip') || c.req.header('x-forwarded-for') || null;
    const deviceInfo = c.req.header('user-agent') || null;

    const session = await openDigitalReadingSession(c.env, {
      userId: authUser.id,
      documentId,
      ipAddress,
      deviceInfo,
      smsProvider: options.smsProvider,
    });

    c.header('Cache-Control', 'no-store, no-cache, must-revalidate, private');
    c.header('Pragma', 'no-cache');
    return c.json({ session });
  });

  routes.post('/documents/:id/temporary-link', async (c) => {
    const authUser = c.get('authUser')!;
    const documentId = c.req.param('id');
    const ipAddress = c.req.header('cf-connecting-ip') || c.req.header('x-forwarded-for') || null;
    const deviceInfo = c.req.header('user-agent') || null;

    let sessionId: string | null = null;
    try {
      const body = (await c.req.json()) as { sessionId?: unknown };
      if (typeof body?.sessionId === 'string' && body.sessionId.trim().length > 0) {
        sessionId = body.sessionId.trim().slice(0, 80);
      }
    } catch {
      // Corps optionnel
    }

    const temporaryLink = await issueDocumentTemporaryLink(c.env, {
      userId: authUser.id,
      documentId,
      sessionId,
      ipAddress,
      deviceInfo,
      smsProvider: options.smsProvider,
    });

    c.header('Cache-Control', 'no-store, no-cache, must-revalidate, private');
    c.header('Pragma', 'no-cache');
    return c.json({ temporaryLink });
  });

  routes.get('/links/:linkId/content', async (c) => {
    const authUser = c.get('authUser')!;
    const linkId = c.req.param('linkId');
    const expParam = c.req.query('exp');
    const sigParam = c.req.query('sig');
    const ipAddress = c.req.header('cf-connecting-ip') || c.req.header('x-forwarded-for') || null;
    const deviceInfo = c.req.header('user-agent') || null;

    const stream = await consumeTemporaryR2Link(c.env, {
      linkId,
      expParam,
      sigParam,
      userId: authUser.id,
      ipAddress,
      deviceInfo,
      smsProvider: options.smsProvider,
    });

    return new Response(stream.body, {
      status: 200,
      headers: {
        'Content-Type': stream.mimeType,
        'Content-Disposition': 'inline',
        'Cache-Control': 'no-store, no-cache, must-revalidate, private, max-age=0',
        Pragma: 'no-cache',
        Expires: '0',
        'X-Content-Type-Options': 'nosniff',
        'X-Robots-Tag': 'noindex, nofollow, noarchive',
        'X-NRISA-Allow-Download': 'false',
        'X-NRISA-Watermark-Required': 'true',
        'X-NRISA-Temp-Link-Id': stream.linkId,
        'X-NRISA-Temp-Link-Expires-At': stream.expiresAt,
        'X-NRISA-Page-Count': String(stream.pageCount),
        'X-NRISA-Content-Sha256': stream.sha256Checksum,
      },
    });
  });

  routes.delete('/links/:linkId', async (c) => {
    const authUser = c.get('authUser')!;
    const linkId = c.req.param('linkId');
    const ipAddress = c.req.header('cf-connecting-ip') || c.req.header('x-forwarded-for') || null;
    const deviceInfo = c.req.header('user-agent') || null;

    const result = await revokeTemporaryLinkByOwner(c.env, {
      linkId,
      userId: authUser.id,
      ipAddress,
      deviceInfo,
    });

    return c.json(result);
  });

  routes.post('/documents/:id/reading-events', async (c) => {
    const authUser = c.get('authUser')!;
    const documentId = c.req.param('id');

    let body: Record<string, unknown>;
    try {
      const raw = await c.req.json();
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
        throw new Error('invalid');
      }
      body = raw as Record<string, unknown>;
    } catch {
      throw new AppError(400, 'VALIDATION_ERROR', 'Corps JSON invalide pour le suivi de lecture.');
    }

    const sessionId = typeof body.sessionId === 'string' ? body.sessionId : '';
    const pageNumbers = Array.isArray(body.pageNumbers) ? (body.pageNumbers as number[]) : [];
    const durationSeconds =
      typeof body.durationSeconds === 'number' ? body.durationSeconds : undefined;
    const lastPageNumber =
      typeof body.lastPageNumber === 'number' ? body.lastPageNumber : undefined;

    const event = await recordReadingProgress(c.env, {
      userId: authUser.id,
      documentId,
      sessionId,
      pageNumbers,
      durationSeconds,
      lastPageNumber,
      smsProvider: options.smsProvider,
    });

    return c.json({ event });
  });

  routes.get('/documents/:id/content', async (c) => {
    const authUser = c.get('authUser')!;
    const documentId = c.req.param('id');

    await rejectDirectDocumentContentAccess(c.env, {
      userId: authUser.id,
      documentId,
      smsProvider: options.smsProvider,
    });
  });

  return routes;
}
