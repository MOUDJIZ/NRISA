import type { EnvBindings } from '../types/env';
import { hashPassword, verifyPassword } from './crypto';
import { AppError } from './errors';
import {
  appendLedgerEntry,
  computeWalletBalance,
  ensureUserWallet,
  type AppendLedgerEntryResult,
} from './ledger';
import { Logger } from './logger';
import { dispatchSecurityAlert, recordSecurityEvent } from './security-alerts';
import { getSetting } from './settings';
import type { SmsProvider } from './sms';

const WEAK_PINS = new Set([
  '0000',
  '1111',
  '2222',
  '3333',
  '4444',
  '5555',
  '6666',
  '7777',
  '8888',
  '9999',
  '1234',
  '2345',
  '3456',
  '4567',
  '5678',
  '6789',
  '9876',
  '8765',
  '7654',
  '6543',
  '5432',
  '4321',
  '3210',
  '0123',
  '1212',
  '1010',
  '2020',
  '2024',
  '2025',
  '2026',
  '2580',
  '0852',
  '123456',
  '654321',
  '000000',
  '111111',
  '121212',
  '112233',
]);

export const MIN_USER_DAILY_LIMIT_XOF = 1000;
export const HIGH_AMOUNT_RATIO_THRESHOLD = 0.7;
export const NEAR_DAILY_LIMIT_RATIO_THRESHOLD = 0.9;
export const SPIKE_AVERAGE_MULTIPLIER = 3;
export const SPIKE_MIN_AMOUNT_XOF = 10_000;
export const VELOCITY_WINDOW_MINUTES = 10;
export const VELOCITY_MAX_DEBITS_IN_WINDOW = 5;
export const UNUSUAL_IP_HIGH_AMOUNT_XOF = 50_000;

export type UnusualOperationReason =
  | 'high_single_amount'
  | 'spike_above_average'
  | 'high_velocity'
  | 'near_daily_limit'
  | 'unusual_ip_high_amount';

export interface UnusualOperationAssessment {
  flagged: boolean;
  severity: 'none' | 'warning' | 'high';
  reasons: UnusualOperationReason[];
  summary: string | null;
}

interface WalletPinDbRow {
  id: string;
  user_id: string;
  currency: string;
  pin_hash: string | null;
  pin_failed_attempts: number;
  pin_locked_until: string | null;
  daily_limit: number;
  status: string;
}

function isSequentialDigits(pin: string): boolean {
  let asc = true;
  let desc = true;
  for (let i = 1; i < pin.length; i++) {
    const prev = pin.charCodeAt(i - 1);
    const curr = pin.charCodeAt(i);
    if (curr !== prev + 1) asc = false;
    if (curr !== prev - 1) desc = false;
  }
  return asc || desc;
}

function isAllSameDigit(pin: string): boolean {
  return /^(\d)\1+$/.test(pin);
}

/**
 * Valide le format et la robustesse d'un code PIN de paiement (4 à 6 chiffres, sans suites/répétitions faibles).
 */
export function validateWalletPinFormat(raw: unknown): string {
  if (typeof raw !== 'string') {
    throw new AppError(
      400,
      'VALIDATION_ERROR',
      'Le code PIN doit contenir entre 4 et 6 chiffres.',
    );
  }
  const clean = raw.trim();
  if (!/^[0-9]{4,6}$/.test(clean)) {
    throw new AppError(
      400,
      'VALIDATION_ERROR',
      'Le code PIN doit être composé uniquement de 4 à 6 chiffres.',
    );
  }
  if (WEAK_PINS.has(clean) || isAllSameDigit(clean) || isSequentialDigits(clean)) {
    throw new AppError(
      400,
      'WEAK_WALLET_PIN',
      'Ce code PIN est trop prévisible. Choisissez une combinaison moins évidente.',
    );
  }
  return clean;
}

function computeLockoutSeconds(failedAttempts: number): number {
  if (failedAttempts >= 7) return 24 * 3600; // 24h
  if (failedAttempts >= 5) return 30 * 60; // 30 min
  if (failedAttempts >= 3) return 5 * 60; // 5 min
  return 0;
}

function formatSqlDate(date: Date): string {
  return date.toISOString().replace('T', ' ').slice(0, 19);
}

function parseSqlUtcMs(sqlDate: string | null): number | null {
  if (!sqlDate) return null;
  const iso = sqlDate.includes('T') ? sqlDate : `${sqlDate.replace(' ', 'T')}Z`;
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? ms : null;
}

export async function setInitialWalletPin(
  env: EnvBindings,
  params: {
    userId: string;
    currentPassword: string;
    pin: string;
    ipAddress: string | null;
    deviceInfo: string | null;
    smsProvider?: SmsProvider;
  },
): Promise<{ walletId: string; pinUpdatedAt: string }> {
  const validPin = validateWalletPinFormat(params.pin);

  const userRow = await env.DB.prepare(
    'SELECT id, phone, password_hash FROM users WHERE id = ? LIMIT 1',
  )
    .bind(params.userId)
    .first<{ id: string; phone: string | null; password_hash: string }>();

  if (!userRow) {
    throw new AppError(404, 'USER_NOT_FOUND', 'Utilisateur introuvable.');
  }

  const passwordOk = await verifyPassword(params.currentPassword, userRow.password_hash);
  if (!passwordOk) {
    await recordSecurityEvent(env.DB, {
      userId: params.userId,
      eventType: 'wallet_pin_setup_invalid_password',
      ipAddress: params.ipAddress,
      deviceInfo: params.deviceInfo,
      details: {},
    });
    throw new AppError(401, 'INVALID_PASSWORD', 'Mot de passe actuel incorrect.');
  }

  const wallet = await ensureUserWallet(env, params.userId);
  if (wallet.hasPin) {
    throw new AppError(
      409,
      'WALLET_PIN_ALREADY_SET',
      'Un code PIN est déjà défini sur ce portefeuille. Utilisez la modification de code PIN.',
    );
  }

  const pinHash = await hashPassword(validPin);
  const nowSql = formatSqlDate(new Date());

  await env.DB.prepare(
    `UPDATE wallets
     SET pin_hash = ?,
         pin_failed_attempts = 0,
         pin_locked_until = NULL,
         pin_updated_at = ?,
         updated_at = datetime('now')
     WHERE id = ?`,
  )
    .bind(pinHash, nowSql, wallet.id)
    .run();

  if (params.smsProvider) {
    await dispatchSecurityAlert(env, params.smsProvider, {
      userId: params.userId,
      phone: userRow.phone,
      title: 'Code PIN de paiement activé',
      body: 'Votre code PIN de paiement NRISA vient d’être activé. Si vous n’êtes pas à l’origine de cette action, changez votre mot de passe immédiatement.',
      logEventType: 'wallet_pin_set',
      ipAddress: params.ipAddress,
      deviceInfo: params.deviceInfo,
      details: { walletId: wallet.id },
    });
  } else {
    await recordSecurityEvent(env.DB, {
      userId: params.userId,
      eventType: 'wallet_pin_set',
      ipAddress: params.ipAddress,
      deviceInfo: params.deviceInfo,
      details: { walletId: wallet.id },
    });
    await env.DB.prepare(
      `INSERT INTO notifications (id, user_id, channel, title, body)
       VALUES (?, ?, 'in_app', ?, ?)`,
    )
      .bind(
        `notif_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`,
        params.userId,
        'Code PIN de paiement activé',
        'Votre code PIN de paiement NRISA est actif et sera demandé pour chaque paiement par portefeuille.',
      )
      .run();
  }

  return { walletId: wallet.id, pinUpdatedAt: nowSql };
}

export async function verifyWalletPin(
  env: EnvBindings,
  params: {
    userId: string;
    pin: string;
    ipAddress: string | null;
    deviceInfo: string | null;
    requestId?: string;
    smsProvider?: SmsProvider;
  },
): Promise<{ walletId: string }> {
  if (typeof params.pin !== 'string' || !/^[0-9]{4,6}$/.test(params.pin.trim())) {
    throw new AppError(
      400,
      'VALIDATION_ERROR',
      'Veuillez saisir votre code PIN de paiement (4 à 6 chiffres).',
    );
  }
  const candidatePin = params.pin.trim();

  const wallet = await ensureUserWallet(env, params.userId);
  const row = await env.DB.prepare(
    `SELECT id, user_id, currency, pin_hash, pin_failed_attempts, pin_locked_until, daily_limit, status
     FROM wallets
     WHERE id = ?
     LIMIT 1`,
  )
    .bind(wallet.id)
    .first<WalletPinDbRow>();

  if (!row || !row.pin_hash) {
    throw new AppError(
      403,
      'WALLET_PIN_REQUIRED',
      'Veuillez d’abord définir un code PIN de paiement avant d’effectuer cette opération.',
    );
  }

  const lockedUntilMs = parseSqlUtcMs(row.pin_locked_until);
  if (lockedUntilMs !== null && lockedUntilMs > Date.now()) {
    const remainingSec = Math.max(1, Math.ceil((lockedUntilMs - Date.now()) / 1000));
    throw new AppError(
      423,
      'WALLET_PIN_LOCKED',
      `Code PIN temporairement verrouillé après plusieurs essais incorrects. Réessayez dans ${Math.ceil(remainingSec / 60)} min.`,
      { lockedUntil: row.pin_locked_until, retryAfterSeconds: remainingSec },
    );
  }

  const ok = await verifyPassword(candidatePin, row.pin_hash);
  if (!ok) {
    const nextAttempts = (row.pin_failed_attempts ?? 0) + 1;
    const lockSec = computeLockoutSeconds(nextAttempts);
    const nextLockedUntil =
      lockSec > 0 ? formatSqlDate(new Date(Date.now() + lockSec * 1000)) : null;

    await env.DB.prepare(
      `UPDATE wallets
       SET pin_failed_attempts = ?,
           pin_locked_until = ?,
           updated_at = datetime('now')
       WHERE id = ?`,
    )
      .bind(nextAttempts, nextLockedUntil, row.id)
      .run();

    await recordSecurityEvent(env.DB, {
      userId: params.userId,
      eventType: 'wallet_pin_failed',
      ipAddress: params.ipAddress,
      deviceInfo: params.deviceInfo,
      details: {
        walletId: row.id,
        failedAttempts: nextAttempts,
        lockedUntil: nextLockedUntil,
      },
    });

    if (nextAttempts >= 5) {
      const logger = new Logger(
        env.APP_NAME || 'NRISA',
        env.ENVIRONMENT || 'development',
        params.requestId,
        env.ALERT_WEBHOOK_URL,
      );
      await recordSecurityEvent(env.DB, {
        userId: params.userId,
        eventType: 'wallet_pin_bruteforce_alert',
        ipAddress: params.ipAddress,
        deviceInfo: params.deviceInfo,
        details: {
          walletId: row.id,
          failedAttempts: nextAttempts,
          lockedUntil: nextLockedUntil,
        },
      });
      await logger.critical('Tentatives répétées de code PIN portefeuille détectées', {
        userId: params.userId,
        walletId: row.id,
        failedAttempts: nextAttempts,
      });

      const userRow = await env.DB.prepare('SELECT phone FROM users WHERE id = ? LIMIT 1')
        .bind(params.userId)
        .first<{ phone: string | null }>();

      if (params.smsProvider) {
        await dispatchSecurityAlert(env, params.smsProvider, {
          userId: params.userId,
          phone: userRow?.phone ?? null,
          title: 'Code PIN portefeuille verrouillé',
          body: `Votre code PIN de paiement a été verrouillé après ${nextAttempts} tentatives erronées.`,
          logEventType: 'wallet_pin_locked_notified',
          ipAddress: params.ipAddress,
          deviceInfo: params.deviceInfo,
          details: { walletId: row.id, failedAttempts: nextAttempts },
        });
      } else {
        await env.DB.prepare(
          `INSERT INTO notifications (id, user_id, channel, title, body)
           VALUES (?, ?, 'in_app', ?, ?)`,
        )
          .bind(
            `notif_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`,
            params.userId,
            'Code PIN portefeuille verrouillé',
            `Votre code PIN de paiement a été verrouillé après ${nextAttempts} essais incorrects.`,
          )
          .run();
      }
    }

    if (nextLockedUntil) {
      throw new AppError(
        423,
        'WALLET_PIN_LOCKED',
        `Trop d’essais incorrects. Code PIN verrouillé pendant ${Math.ceil(lockSec / 60)} min.`,
        { lockedUntil: nextLockedUntil, retryAfterSeconds: lockSec, failedAttempts: nextAttempts },
      );
    }

    const attemptsBeforeLock = Math.max(0, 3 - nextAttempts);
    throw new AppError(401, 'INVALID_WALLET_PIN', 'Code PIN de paiement incorrect.', {
      failedAttempts: nextAttempts,
      attemptsRemaining: attemptsBeforeLock,
    });
  }

  if ((row.pin_failed_attempts ?? 0) > 0 || row.pin_locked_until !== null) {
    await env.DB.prepare(
      `UPDATE wallets
       SET pin_failed_attempts = 0,
           pin_locked_until = NULL,
           updated_at = datetime('now')
       WHERE id = ?`,
    )
      .bind(row.id)
      .run();
  }

  return { walletId: row.id };
}

export async function changeWalletPin(
  env: EnvBindings,
  params: {
    userId: string;
    currentPin: string;
    newPin: string;
    ipAddress: string | null;
    deviceInfo: string | null;
    requestId?: string;
    smsProvider?: SmsProvider;
  },
): Promise<{ walletId: string; pinUpdatedAt: string }> {
  const { walletId } = await verifyWalletPin(env, {
    userId: params.userId,
    pin: params.currentPin,
    ipAddress: params.ipAddress,
    deviceInfo: params.deviceInfo,
    requestId: params.requestId,
    smsProvider: params.smsProvider,
  });

  const validNewPin = validateWalletPinFormat(params.newPin);
  if (validNewPin === params.currentPin.trim()) {
    throw new AppError(
      400,
      'VALIDATION_ERROR',
      'Le nouveau code PIN doit être différent du code PIN actuel.',
    );
  }

  const newPinHash = await hashPassword(validNewPin);
  const nowSql = formatSqlDate(new Date());

  await env.DB.prepare(
    `UPDATE wallets
     SET pin_hash = ?,
         pin_failed_attempts = 0,
         pin_locked_until = NULL,
         pin_updated_at = ?,
         updated_at = datetime('now')
     WHERE id = ?`,
  )
    .bind(newPinHash, nowSql, walletId)
    .run();

  const userRow = await env.DB.prepare('SELECT phone FROM users WHERE id = ? LIMIT 1')
    .bind(params.userId)
    .first<{ phone: string | null }>();

  if (params.smsProvider) {
    await dispatchSecurityAlert(env, params.smsProvider, {
      userId: params.userId,
      phone: userRow?.phone ?? null,
      title: 'Code PIN de paiement modifié',
      body: 'Votre code PIN de paiement NRISA vient d’être modifié. Contactez le support immédiatement si ce n’est pas vous.',
      logEventType: 'wallet_pin_changed',
      ipAddress: params.ipAddress,
      deviceInfo: params.deviceInfo,
      details: { walletId },
    });
  } else {
    await recordSecurityEvent(env.DB, {
      userId: params.userId,
      eventType: 'wallet_pin_changed',
      ipAddress: params.ipAddress,
      deviceInfo: params.deviceInfo,
      details: { walletId },
    });
    await env.DB.prepare(
      `INSERT INTO notifications (id, user_id, channel, title, body)
       VALUES (?, ?, 'in_app', ?, ?)`,
    )
      .bind(
        `notif_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`,
        params.userId,
        'Code PIN de paiement modifié',
        'Votre code PIN de paiement NRISA a été mis à jour avec succès.',
      )
      .run();
  }

  return { walletId, pinUpdatedAt: nowSql };
}

export async function updateUserDailyLimit(
  env: EnvBindings,
  params: {
    userId: string;
    dailyLimit: number;
    pin: string;
    ipAddress: string | null;
    deviceInfo: string | null;
    requestId?: string;
    smsProvider?: SmsProvider;
  },
): Promise<{
  walletId: string;
  userDailyLimit: number;
  adminDailyLimit: number;
  effectiveDailyLimit: number;
}> {
  if (!Number.isSafeInteger(params.dailyLimit) || params.dailyLimit < MIN_USER_DAILY_LIMIT_XOF) {
    throw new AppError(
      400,
      'VALIDATION_ERROR',
      `Le plafond journalier doit être un entier d’au moins ${MIN_USER_DAILY_LIMIT_XOF} XOF.`,
    );
  }

  const walletRules = await getSetting(env, 'wallet.rules');
  if (params.dailyLimit > walletRules.dailyLimitXof) {
    throw new AppError(
      400,
      'DAILY_LIMIT_ABOVE_PLATFORM_CAP',
      `Votre plafond personnel ne peut pas dépasser le plafond plateforme de ${walletRules.dailyLimitXof} XOF.`,
      { maxAllowed: walletRules.dailyLimitXof },
    );
  }

  const { walletId } = await verifyWalletPin(env, {
    userId: params.userId,
    pin: params.pin,
    ipAddress: params.ipAddress,
    deviceInfo: params.deviceInfo,
    requestId: params.requestId,
    smsProvider: params.smsProvider,
  });

  const previous = await env.DB.prepare('SELECT daily_limit FROM wallets WHERE id = ? LIMIT 1')
    .bind(walletId)
    .first<{ daily_limit: number }>();

  await env.DB.prepare(
    `UPDATE wallets
     SET daily_limit = ?,
         updated_at = datetime('now')
     WHERE id = ?`,
  )
    .bind(params.dailyLimit, walletId)
    .run();

  await recordSecurityEvent(env.DB, {
    userId: params.userId,
    eventType: 'wallet_daily_limit_updated',
    ipAddress: params.ipAddress,
    deviceInfo: params.deviceInfo,
    details: {
      walletId,
      previousDailyLimit: previous?.daily_limit ?? null,
      newDailyLimit: params.dailyLimit,
      adminDailyLimit: walletRules.dailyLimitXof,
    },
  });

  return {
    walletId,
    userDailyLimit: params.dailyLimit,
    adminDailyLimit: walletRules.dailyLimitXof,
    effectiveDailyLimit: Math.min(params.dailyLimit, walletRules.dailyLimitXof),
  };
}

export async function evaluateUnusualWalletOperation(
  env: EnvBindings,
  params: {
    userId: string;
    walletId: string;
    amount: number;
    currency: string;
    dailySpentBefore: number;
    effectiveDailyLimit: number;
    ipAddress: string | null;
    deviceInfo: string | null;
    referenceType: string;
    referenceId: string;
    excludeEntryId?: string;
    requestId?: string;
    smsProvider?: SmsProvider;
  },
): Promise<UnusualOperationAssessment> {
  const reasons: UnusualOperationReason[] = [];

  // 1. Montant unique élevé (>= 70% du plafond journalier effectif)
  if (
    params.effectiveDailyLimit > 0 &&
    params.amount >= Math.ceil(params.effectiveDailyLimit * HIGH_AMOUNT_RATIO_THRESHOLD)
  ) {
    reasons.push('high_single_amount');
  }

  // 2. Cumul journalier atteignant >= 90% du plafond effectif
  const dailyAfter = params.dailySpentBefore + params.amount;
  if (
    params.effectiveDailyLimit > 0 &&
    dailyAfter >= Math.ceil(params.effectiveDailyLimit * NEAR_DAILY_LIMIT_RATIO_THRESHOLD)
  ) {
    reasons.push('near_daily_limit');
  }

  // 3. Pic inhabituel par rapport à la moyenne historique (au moins 3 débits précédents)
  const historyRow = params.excludeEntryId
    ? await env.DB.prepare(
        `SELECT COUNT(*) AS count, COALESCE(AVG(amount), 0) AS avg_amount
         FROM ledger_entries
         WHERE wallet_id = ?
           AND direction = 'debit'
           AND entry_type IN ('payment', 'withdrawal')
           AND id != ?`,
      )
        .bind(params.walletId, params.excludeEntryId)
        .first<{ count: number; avg_amount: number }>()
    : await env.DB.prepare(
        `SELECT COUNT(*) AS count, COALESCE(AVG(amount), 0) AS avg_amount
         FROM ledger_entries
         WHERE wallet_id = ?
           AND direction = 'debit'
           AND entry_type IN ('payment', 'withdrawal')`,
      )
        .bind(params.walletId)
        .first<{ count: number; avg_amount: number }>();

  const histCount = historyRow?.count ?? 0;
  const histAvg = historyRow?.avg_amount ?? 0;
  if (
    histCount >= 3 &&
    histAvg > 0 &&
    params.amount >= SPIKE_MIN_AMOUNT_XOF &&
    params.amount >= histAvg * SPIKE_AVERAGE_MULTIPLIER
  ) {
    reasons.push('spike_above_average');
  }

  // 4. Rafale rapide de débits (>= 5 débits dans les 10 dernières minutes)
  const velocityRow = await env.DB.prepare(
    `SELECT COUNT(*) AS count
     FROM ledger_entries
     WHERE wallet_id = ?
       AND direction = 'debit'
       AND entry_type IN ('payment', 'withdrawal')
       AND created_at >= datetime('now', '-' || ? || ' minutes')`,
  )
    .bind(params.walletId, VELOCITY_WINDOW_MINUTES)
    .first<{ count: number }>();

  if ((velocityRow?.count ?? 0) >= VELOCITY_MAX_DEBITS_IN_WINDOW) {
    reasons.push('high_velocity');
  }

  // 5. Nouvelle IP inhabituelle pour un paiement conséquent (>= 50 000 XOF)
  if (params.ipAddress && params.amount >= UNUSUAL_IP_HIGH_AMOUNT_XOF) {
    const knownIp = await env.DB.prepare(
      `SELECT id FROM security_logs
       WHERE user_id = ?
         AND ip_address = ?
         AND event_type IN ('login_success', 'wallet_payment_authorized')
       LIMIT 1`,
    )
      .bind(params.userId, params.ipAddress)
      .first<{ id: string }>();

    if (!knownIp) {
      reasons.push('unusual_ip_high_amount');
    }
  }

  if (reasons.length === 0) {
    return { flagged: false, severity: 'none', reasons: [], summary: null };
  }

  const highSeverityReasons = new Set<UnusualOperationReason>([
    'high_velocity',
    'spike_above_average',
    'unusual_ip_high_amount',
  ]);
  const severity: 'warning' | 'high' =
    reasons.length >= 2 || reasons.some((r) => highSeverityReasons.has(r)) ? 'high' : 'warning';

  const summary = `Opération inhabituelle détectée (${params.amount} ${params.currency}) : ${reasons.join(', ')}.`;

  const userRow = await env.DB.prepare('SELECT phone FROM users WHERE id = ? LIMIT 1')
    .bind(params.userId)
    .first<{ phone: string | null }>();

  const alertDetails = {
    walletId: params.walletId,
    amount: params.amount,
    currency: params.currency,
    severity,
    reasons,
    dailySpentAfter: dailyAfter,
    effectiveDailyLimit: params.effectiveDailyLimit,
    referenceType: params.referenceType,
    referenceId: params.referenceId,
  };

  if (params.smsProvider && severity === 'high') {
    await dispatchSecurityAlert(env, params.smsProvider, {
      userId: params.userId,
      phone: userRow?.phone ?? null,
      title: 'Alerte opération inhabituelle',
      body: `Un paiement inhabituel de ${params.amount} ${params.currency} vient d’être effectué depuis votre portefeuille NRISA. Si ce n’est pas vous, sécurisez votre compte immédiatement.`,
      logEventType: 'wallet_unusual_operation_alert',
      ipAddress: params.ipAddress,
      deviceInfo: params.deviceInfo,
      details: alertDetails,
    });
  } else {
    await recordSecurityEvent(env.DB, {
      userId: params.userId,
      eventType: 'wallet_unusual_operation_alert',
      ipAddress: params.ipAddress,
      deviceInfo: params.deviceInfo,
      details: alertDetails,
    });
    await env.DB.prepare(
      `INSERT INTO notifications (id, user_id, channel, title, body)
       VALUES (?, ?, 'in_app', ?, ?)`,
    )
      .bind(
        `notif_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`,
        params.userId,
        'Alerte opération inhabituelle',
        `Un paiement inhabituel de ${params.amount} ${params.currency} a été détecté sur votre portefeuille.`,
      )
      .run();
  }

  if (severity === 'high') {
    const logger = new Logger(
      env.APP_NAME || 'NRISA',
      env.ENVIRONMENT || 'development',
      params.requestId,
      env.ALERT_WEBHOOK_URL,
    );
    await logger.critical('Opération financière inhabituelle détectée sur un portefeuille', {
      userId: params.userId,
      walletId: params.walletId,
      amount: params.amount,
      currency: params.currency,
      reasons,
    });
  }

  return { flagged: true, severity, reasons, summary };
}

export interface ProtectedDebitInput {
  userId: string;
  amount: number;
  pin: string;
  entryType?: 'payment' | 'withdrawal';
  referenceType: string;
  referenceId: string;
  idempotencyKey: string;
  metadata?: Record<string, unknown>;
  ipAddress: string | null;
  deviceInfo: string | null;
  requestId?: string;
  smsProvider?: SmsProvider;
}

export interface ProtectedDebitResult {
  ledger: AppendLedgerEntryResult;
  dailyLimit: number;
  dailySpentAfter: number;
  dailyRemainingAfter: number;
  unusualOperation: UnusualOperationAssessment;
}

/**
 * Exécute un débit portefeuille protégé par :
 * 1) état actif du portefeuille + activation du moyen `wallet` dans les paramètres pays,
 * 2) code PIN de paiement avec verrouillage progressif,
 * 3) plafond journalier effectif (min(plafond utilisateur, plafond admin)),
 * 4) écriture idempotente atomique anti-solde négatif dans `ledger_entries`,
 * 5) détection et alertes sur les opérations inhabituelles.
 */
export async function executeProtectedWalletDebit(
  env: EnvBindings,
  input: ProtectedDebitInput,
): Promise<ProtectedDebitResult> {
  const entryType = input.entryType ?? 'payment';

  if (!Number.isSafeInteger(input.amount) || input.amount <= 0) {
    throw new AppError(
      400,
      'INVALID_AMOUNT',
      'Le montant du paiement doit être un entier strictement positif.',
    );
  }

  const [userRow, wallet, paymentMethodsMap, walletRules] = await Promise.all([
    env.DB.prepare('SELECT country_code FROM users WHERE id = ? LIMIT 1')
      .bind(input.userId)
      .first<{ country_code: string }>(),
    ensureUserWallet(env, input.userId),
    getSetting(env, 'payments.methods'),
    getSetting(env, 'wallet.rules'),
  ]);

  if (wallet.status !== 'active') {
    throw new AppError(
      403,
      'WALLET_FROZEN',
      'Votre portefeuille est temporairement gelé. Paiement impossible.',
    );
  }

  if (entryType === 'payment') {
    const countryCode = (userRow?.country_code || env.DEFAULT_COUNTRY || 'BF').toUpperCase();
    const countryMethods = paymentMethodsMap[countryCode] ?? paymentMethodsMap.BF;
    if (!countryMethods?.wallet?.enabled) {
      throw new AppError(
        403,
        'PAYMENT_METHOD_DISABLED',
        'Le paiement par portefeuille est temporairement désactivé pour votre pays.',
      );
    }
  }

  // Vérification obligatoire du code PIN
  await verifyWalletPin(env, {
    userId: input.userId,
    pin: input.pin,
    ipAddress: input.ipAddress,
    deviceInfo: input.deviceInfo,
    requestId: input.requestId,
    smsProvider: input.smsProvider,
  });

  // Vérification d'idempotence anticipée avant contrôle de plafond (pour qu'un rejeu exact ne soit pas rejeté à tort)
  const existingEntry = await env.DB.prepare(
    'SELECT id FROM ledger_entries WHERE idempotency_key = ? LIMIT 1',
  )
    .bind(input.idempotencyKey.trim())
    .first<{ id: string }>();

  const breakdownBefore = await computeWalletBalance(env.DB, wallet.id);
  const effectiveDailyLimit = Math.min(wallet.dailyLimit, walletRules.dailyLimitXof);

  if (!existingEntry && breakdownBefore.dailySpent + input.amount > effectiveDailyLimit) {
    const dailyRemaining = Math.max(0, effectiveDailyLimit - breakdownBefore.dailySpent);
    await recordSecurityEvent(env.DB, {
      userId: input.userId,
      eventType: 'wallet_daily_limit_exceeded',
      ipAddress: input.ipAddress,
      deviceInfo: input.deviceInfo,
      details: {
        walletId: wallet.id,
        requestedAmount: input.amount,
        dailySpent: breakdownBefore.dailySpent,
        effectiveDailyLimit,
        dailyRemaining,
        referenceType: input.referenceType,
        referenceId: input.referenceId,
      },
    });
    throw new AppError(
      403,
      'WALLET_DAILY_LIMIT_EXCEEDED',
      `Plafond journalier dépassé (${effectiveDailyLimit} ${wallet.currency}). Reste disponible aujourd’hui : ${dailyRemaining} ${wallet.currency}.`,
      {
        dailyLimit: effectiveDailyLimit,
        dailySpent: breakdownBefore.dailySpent,
        dailyRemaining,
        requestedAmount: input.amount,
      },
    );
  }

  const ledger = await appendLedgerEntry(env.DB, {
    walletId: wallet.id,
    entryType,
    direction: 'debit',
    amount: input.amount,
    currency: wallet.currency,
    referenceType: input.referenceType,
    referenceId: input.referenceId,
    idempotencyKey: input.idempotencyKey,
    metadata: {
      ...(input.metadata ?? {}),
      pinVerified: true,
    },
  });

  const unusualOperation: UnusualOperationAssessment = ledger.duplicate
    ? { flagged: false, severity: 'none', reasons: [], summary: null }
    : await evaluateUnusualWalletOperation(env, {
        userId: input.userId,
        walletId: wallet.id,
        amount: input.amount,
        currency: wallet.currency,
        dailySpentBefore: breakdownBefore.dailySpent,
        effectiveDailyLimit,
        ipAddress: input.ipAddress,
        deviceInfo: input.deviceInfo,
        referenceType: input.referenceType,
        referenceId: input.referenceId,
        excludeEntryId: ledger.entry.id,
        requestId: input.requestId,
        smsProvider: input.smsProvider,
      });

  if (!ledger.duplicate) {
    await recordSecurityEvent(env.DB, {
      userId: input.userId,
      eventType: 'wallet_payment_authorized',
      ipAddress: input.ipAddress,
      deviceInfo: input.deviceInfo,
      details: {
        walletId: wallet.id,
        ledgerEntryId: ledger.entry.id,
        amount: input.amount,
        currency: wallet.currency,
        referenceType: input.referenceType,
        referenceId: input.referenceId,
        unusualFlagged: unusualOperation.flagged,
        unusualReasons: unusualOperation.reasons,
      },
    });
  }

  const dailySpentAfter = ledger.duplicate
    ? breakdownBefore.dailySpent
    : breakdownBefore.dailySpent + input.amount;

  return {
    ledger,
    dailyLimit: effectiveDailyLimit,
    dailySpentAfter,
    dailyRemainingAfter: Math.max(0, effectiveDailyLimit - dailySpentAfter),
    unusualOperation,
  };
}
