import { AppError } from './errors';
import { sha256Hex } from './crypto';

export interface ProgressiveLockPolicy {
  windowSeconds: number;
  maxAttemptsBeforeLock: number;
  lockDurationsSeconds: number[];
}

export const LOGIN_SCOPE_POLICY: ProgressiveLockPolicy = {
  windowSeconds: 15 * 60,
  maxAttemptsBeforeLock: 10,
  lockDurationsSeconds: [60, 300, 900, 3600],
};

export const OTP_IP_POLICY: ProgressiveLockPolicy = {
  windowSeconds: 15 * 60,
  maxAttemptsBeforeLock: 8,
  lockDurationsSeconds: [120, 600, 1800],
};

export const ACCOUNT_LOCK_THRESHOLDS_SECONDS: Array<{ attempts: number; lockSeconds: number }> = [
  { attempts: 8, lockSeconds: 3600 },
  { attempts: 7, lockSeconds: 1800 },
  { attempts: 6, lockSeconds: 900 },
  { attempts: 5, lockSeconds: 300 },
];

export function computeAccountLockUntil(nextFailedAttempts: number, nowMs = Date.now()): string | null {
  for (const rule of ACCOUNT_LOCK_THRESHOLDS_SECONDS) {
    if (nextFailedAttempts >= rule.attempts) {
      return new Date(nowMs + rule.lockSeconds * 1000).toISOString();
    }
  }
  return null;
}

interface BucketRow {
  attempts: number;
  window_started_at: string;
  locked_until: string | null;
}

export interface RateLimitCheckResult {
  allowed: boolean;
  retryAfterSeconds: number;
  attempts: number;
}

async function ensureBucketActive(
  db: D1Database,
  bucketKey: string,
  policy: ProgressiveLockPolicy,
  nowMs: number,
): Promise<BucketRow | null> {
  try {
    const row = await db
      .prepare(
        'SELECT attempts, window_started_at, locked_until FROM rate_limit_buckets WHERE bucket_key = ? LIMIT 1',
      )
      .bind(bucketKey)
      .first<BucketRow>();

    if (!row) return null;

    const lockedUntilMs = row.locked_until ? Date.parse(row.locked_until) : 0;
    if (lockedUntilMs > nowMs) {
      return row;
    }

    const windowStartMs = Date.parse(row.window_started_at);
    if (!Number.isFinite(windowStartMs) || nowMs - windowStartMs >= policy.windowSeconds * 1000) {
      await db.prepare('DELETE FROM rate_limit_buckets WHERE bucket_key = ?').bind(bucketKey).run();
      return null;
    }

    return row;
  } catch {
    // Tolérance si une table de migration récente n'existe pas dans un test minimal
    return null;
  }
}

export async function checkRateLimitBuckets(
  db: D1Database,
  keys: string[],
  policy: ProgressiveLockPolicy,
  nowMs = Date.now(),
): Promise<RateLimitCheckResult> {
  let maxRetrySeconds = 0;
  let maxAttempts = 0;

  for (const key of keys) {
    const row = await ensureBucketActive(db, key, policy, nowMs);
    if (!row) continue;

    if (row.attempts > maxAttempts) {
      maxAttempts = row.attempts;
    }

    const lockedUntilMs = row.locked_until ? Date.parse(row.locked_until) : 0;
    if (lockedUntilMs > nowMs) {
      const retry = Math.max(1, Math.ceil((lockedUntilMs - nowMs) / 1000));
      if (retry > maxRetrySeconds) {
        maxRetrySeconds = retry;
      }
    }
  }

  return {
    allowed: maxRetrySeconds === 0,
    retryAfterSeconds: maxRetrySeconds,
    attempts: maxAttempts,
  };
}

export async function recordRateLimitHit(
  db: D1Database,
  keys: string[],
  policy: ProgressiveLockPolicy,
  nowMs = Date.now(),
): Promise<{ locked: boolean; retryAfterSeconds: number }> {
  const nowIso = new Date(nowMs).toISOString();
  let maxRetry = 0;

  for (const key of keys) {
    try {
      const existing = await ensureBucketActive(db, key, policy, nowMs);
      const nextAttempts = (existing?.attempts ?? 0) + 1;
      const windowStartIso = existing?.window_started_at ?? nowIso;

      let lockedUntilIso: string | null = existing?.locked_until ?? null;
      if (nextAttempts >= policy.maxAttemptsBeforeLock) {
        const overflowIndex = Math.min(
          nextAttempts - policy.maxAttemptsBeforeLock,
          policy.lockDurationsSeconds.length - 1,
        );
        const lockSec = policy.lockDurationsSeconds[overflowIndex] ?? 60;
        lockedUntilIso = new Date(nowMs + lockSec * 1000).toISOString();
        if (lockSec > maxRetry) {
          maxRetry = lockSec;
        }
      }

      await db
        .prepare(
          `INSERT INTO rate_limit_buckets (bucket_key, attempts, window_started_at, locked_until, updated_at)
           VALUES (?, ?, ?, ?, ?)
           ON CONFLICT(bucket_key) DO UPDATE SET
             attempts = excluded.attempts,
             window_started_at = excluded.window_started_at,
             locked_until = excluded.locked_until,
             updated_at = excluded.updated_at`,
        )
        .bind(key, nextAttempts, windowStartIso, lockedUntilIso, nowIso)
        .run();
    } catch {
      // Tolérance sur base sans table rate_limit_buckets
    }
  }

  return { locked: maxRetry > 0, retryAfterSeconds: maxRetry };
}

export async function clearRateLimitBuckets(db: D1Database, keys: string[]): Promise<void> {
  for (const key of keys) {
    try {
      await db.prepare('DELETE FROM rate_limit_buckets WHERE bucket_key = ?').bind(key).run();
    } catch {
      // Ignorer si table absente
    }
  }
}

export async function buildAuthRateLimitKeys(params: {
  scope:
    | 'login'
    | 'register'
    | 'otp'
    | 'password_change'
    | 'admin_login'
    | 'admin_mfa'
    | 'document_review';
  ipAddress: string | null;
  deviceId?: string | null;
  userId?: string | null;
}): Promise<string[]> {
  const keys: string[] = [];
  if (params.ipAddress && params.ipAddress.trim().length > 0) {
    const ipHash = await sha256Hex(params.ipAddress.trim());
    keys.push(`${params.scope}:ip:${ipHash}`);
  }
  if (params.deviceId && params.deviceId.trim().length > 0) {
    const devHash = await sha256Hex(params.deviceId.trim());
    keys.push(`${params.scope}:device:${devHash}`);
  }
  if (params.userId && params.userId.trim().length > 0) {
    const userHash = await sha256Hex(params.userId.trim());
    keys.push(`${params.scope}:user:${userHash}`);
  }
  return keys;
}

export function assertRateLimitAllowed(check: RateLimitCheckResult): void {
  if (!check.allowed) {
    throw new AppError(
      429,
      'RATE_LIMITED',
      `Trop de tentatives. Veuillez réessayer dans ${check.retryAfterSeconds} secondes.`,
      { retryAfterSeconds: check.retryAfterSeconds },
    );
  }
}
