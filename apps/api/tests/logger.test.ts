import { describe, expect, it, vi } from 'vitest';
import { Logger } from '../src/lib/logger';
import { AppError, handleAppError } from '../src/lib/errors';
import { createApp } from '../src/app';
import type { EnvBindings } from '../src/types/env';

describe('Logger et gestion des erreurs (Étape 0.6)', () => {
  it('masque les champs sensibles dans les métadonnées loggées', () => {
    const spy = vi.spyOn(console, 'info').mockImplementation(() => {});
    const logger = new Logger('NRISA', 'development', 'req-123');

    logger.info('Auth attempt', {
      phone: '+22670000000',
      password: 'super-secret-password',
      nested: {
        refreshToken: 'tok-xyz',
        otp: '123456',
      },
    });

    expect(spy).toHaveBeenCalledTimes(1);
    const parsed = JSON.parse(spy.mock.calls[0]?.[0] as string) as {
      requestId: string;
      meta: { password: string; phone: string; nested: { refreshToken: string; otp: string } };
    };
    expect(parsed.requestId).toBe('req-123');
    expect(parsed.meta.password).toBe('[REDACTED]');
    expect(parsed.meta.phone).toBe('+22670000000');
    expect(parsed.meta.nested.refreshToken).toBe('[REDACTED]');
    expect(parsed.meta.nested.otp).toBe('[REDACTED]');
    spy.mockRestore();
  });

  it('AppError et erreurs non gérées retournent un format JSON contrôlé', async () => {
    const spyWarn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const spyErr = vi.spyOn(console, 'error').mockImplementation(() => {});

    const app = createApp();
    app.get('/boom-app', () => {
      throw new AppError(400, 'INVALID_INPUT', 'Entrée invalide');
    });
    app.get('/boom-unhandled', () => {
      throw new Error('Secret stack details');
    });

    const env = {
      DB: {} as D1Database,
      DOCS_BUCKET: {} as R2Bucket,
      SETTINGS_KV: {} as KVNamespace,
      DELIVERY_TRACKER: {} as DurableObjectNamespace,
      APP_NAME: 'NRISA',
      ENVIRONMENT: 'test',
      DEFAULT_COUNTRY: 'BF',
      DEFAULT_CURRENCY: 'XOF',
      DEFAULT_LOCALE: 'fr',
      CORS_ALLOWED_ORIGINS: '',
    } satisfies EnvBindings;

    const r1 = await app.request('/boom-app', {}, env);
    expect(r1.status).toBe(400);
    const b1 = (await r1.json()) as { error: { code: string; message: string } };
    expect(b1.error.code).toBe('INVALID_INPUT');

    const r2 = await app.request('/boom-unhandled', {}, env);
    expect(r2.status).toBe(500);
    const b2 = (await r2.json()) as { error: { code: string; message: string } };
    expect(b2.error.code).toBe('INTERNAL_SERVER_ERROR');
    expect(b2.error.message).not.toContain('Secret stack details');

    expect(typeof handleAppError).toBe('function');
    spyWarn.mockRestore();
    spyErr.mockRestore();
  });

  it('gère debug en dev/prod et envoie les alertes critical au webhook configuré', async () => {
    const infoSpy = vi.spyOn(console, 'info').mockImplementation(() => {});
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(new Response('ok', { status: 200 }))
      .mockRejectedValueOnce(new Error('webhook down'));

    const devLogger = new Logger('NRISA', 'development', 'req-dev', 'https://alerts.nrisa.test/hook');
    const prodLogger = new Logger('NRISA', 'production', 'req-prod');

    devLogger.debug('Debug dev', { token: 'secret' });
    prodLogger.debug('Debug prod ignored');
    expect(infoSpy).toHaveBeenCalledTimes(1);

    await devLogger.critical('Critical alert 1', { password: 'abc' });
    await devLogger.critical('Critical alert 2');
    await prodLogger.critical('No webhook configured');

    expect(errSpy).toHaveBeenCalledTimes(3);
    expect(fetchSpy).toHaveBeenCalledTimes(2);

    infoSpy.mockRestore();
    errSpy.mockRestore();
    fetchSpy.mockRestore();
  });
});
