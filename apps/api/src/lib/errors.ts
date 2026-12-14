import type { Context } from 'hono';
import type { ContentfulStatusCode } from 'hono/utils/http-status';
import type { AppContext } from '../types/env';
import { Logger } from './logger';

export class AppError extends Error {
  constructor(
    public readonly statusCode: ContentfulStatusCode,
    public readonly code: string,
    message: string,
    public readonly details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = 'AppError';
  }
}

export function handleAppError(err: Error, c: Context<AppContext>): Response {
  const requestId = c.get('requestId') ?? 'unknown';
  const logger = new Logger(
    c.env.APP_NAME || 'NRISA',
    c.env.ENVIRONMENT || 'development',
    requestId,
    c.env.ALERT_WEBHOOK_URL,
  );

  if (err instanceof AppError) {
    logger.warn('Application error', {
      code: err.code,
      statusCode: err.statusCode,
      path: c.req.path,
    });
    const retryAfter = err.details?.retryAfterSeconds;
    if (typeof retryAfter === 'number' && retryAfter > 0) {
      c.header('Retry-After', String(Math.ceil(retryAfter)));
    }
    return c.json(
      {
        error: {
          code: err.code,
          message: err.message,
          requestId,
        },
      },
      err.statusCode,
    );
  }

  logger.error('Unhandled server error', {
    name: err.name,
    message: err.message,
    path: c.req.path,
  });

  return c.json(
    {
      error: {
        code: 'INTERNAL_SERVER_ERROR',
        message: 'Une erreur interne est survenue.',
        requestId,
      },
    },
    500,
  );
}
