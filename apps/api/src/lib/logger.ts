export type LogLevel = 'debug' | 'info' | 'warn' | 'error' | 'critical';

const SENSITIVE_KEYS = new Set([
  'password',
  'passwordhash',
  'currentpassword',
  'newpassword',
  'token',
  'accesstoken',
  'refreshtoken',
  'challengetoken',
  'secret',
  'totpsecret',
  'authorization',
  'apikey',
  'otp',
  'code',
  'totpcode',
  'handoffcode',
  'pin',
  'confirmpin',
  'cardnumber',
  'cvv',
  'iban',
]);

function sanitizeValue(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map((item) => sanitizeValue(item));
  }
  if (value && typeof value === 'object') {
    return sanitizeMeta(value as Record<string, unknown>);
  }
  return value;
}

function sanitizeMeta(meta?: Record<string, unknown>): Record<string, unknown> | undefined {
  if (!meta) return undefined;
  const cleaned: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(meta)) {
    if (SENSITIVE_KEYS.has(key.toLowerCase())) {
      cleaned[key] = '[REDACTED]';
    } else {
      cleaned[key] = sanitizeValue(value);
    }
  }
  return cleaned;
}

export interface LogEntry {
  timestamp: string;
  level: LogLevel;
  service: string;
  environment: string;
  requestId?: string;
  message: string;
  meta?: Record<string, unknown>;
}

export class Logger {
  constructor(
    private readonly service: string,
    private readonly environment: string,
    private readonly requestId?: string,
    private readonly alertWebhookUrl?: string,
  ) {}

  private emit(level: LogLevel, message: string, meta?: Record<string, unknown>): void {
    const entry: LogEntry = {
      timestamp: new Date().toISOString(),
      level,
      service: this.service,
      environment: this.environment,
      ...(this.requestId ? { requestId: this.requestId } : {}),
      message,
      ...(meta ? { meta: sanitizeMeta(meta) } : {}),
    };

    const payload = JSON.stringify(entry);
    if (level === 'error' || level === 'critical') {
      console.error(payload);
    } else if (level === 'warn') {
      console.warn(payload);
    } else {
      console.info(payload);
    }
  }

  debug(message: string, meta?: Record<string, unknown>): void {
    if (this.environment === 'production') return;
    this.emit('debug', message, meta);
  }

  info(message: string, meta?: Record<string, unknown>): void {
    this.emit('info', message, meta);
  }

  warn(message: string, meta?: Record<string, unknown>): void {
    this.emit('warn', message, meta);
  }

  error(message: string, meta?: Record<string, unknown>): void {
    this.emit('error', message, meta);
  }

  async critical(message: string, meta?: Record<string, unknown>): Promise<void> {
    this.emit('critical', message, meta);
    if (!this.alertWebhookUrl) return;
    try {
      await fetch(this.alertWebhookUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          service: this.service,
          environment: this.environment,
          requestId: this.requestId,
          message,
          meta: sanitizeMeta(meta),
          timestamp: new Date().toISOString(),
        }),
      });
    } catch {
      // Ne jamais faire échouer le traitement principal si le webhook d'alerte est indisponible
    }
  }
}
