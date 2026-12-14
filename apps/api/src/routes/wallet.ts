import { Hono } from 'hono';
import type { AppContext } from '../types/env';
import { parseBoundedInt, parseIsoFilter } from '../lib/admin-audit';
import { AppError } from '../lib/errors';
import { Logger } from '../lib/logger';
import {
  computeWalletBalance,
  ensureUserWallet,
  listWalletLedgerEntries,
  VALID_LEDGER_DIRECTIONS,
  VALID_LEDGER_ENTRY_TYPES,
  type LedgerDirection,
  type LedgerEntryType,
} from '../lib/ledger';
import {
  assertNoCardDataInPayload,
  calculateTopupFee,
  type PaymentAggregator,
  type TopupPaymentMethod,
} from '../lib/payment-aggregator';
import { resolveActivePaymentAggregator } from '../lib/payment-providers';
import { recordSecurityEvent } from '../lib/security-alerts';
import { getSetting } from '../lib/settings';
import type { SmsProvider } from '../lib/sms';
import {
  getWalletOperationReceipt,
  listWalletOperations,
  parseOperationDirectionFilter,
  parseOperationEntryTypeFilter,
  parseOperationStatusFilter,
} from '../lib/wallet-operations';
import { listUserRefunds } from '../lib/wallet-refunds';
import {
  changeWalletPin,
  executeProtectedWalletDebit,
  setInitialWalletPin,
  updateUserDailyLimit,
  verifyWalletPin,
} from '../lib/wallet-security';
import {
  cancelUserWithdrawalRequest,
  createWithdrawalRequest,
  listUserWithdrawals,
  parseWithdrawalStatusFilter,
} from '../lib/wallet-withdrawals';
import { requireAuth, requireRole } from '../middleware/auth';

export interface WalletRoutesOptions {
  paymentAggregator?: PaymentAggregator;
  smsProvider?: SmsProvider;
}

interface PaymentTxDbRow {
  id: string;
  user_id: string;
  wallet_id: string;
  purpose: string;
  payment_method: TopupPaymentMethod;
  provider_name: string;
  provider_reference: string | null;
  country_code: string;
  currency: string;
  amount: number;
  fee_amount: number;
  total_charged: number;
  customer_phone: string | null;
  checkout_url: string | null;
  instructions: string | null;
  status: string;
  failure_reason: string | null;
  ledger_entry_id: string | null;
  expires_at: string;
  completed_at: string | null;
  created_at: string;
  updated_at: string;
}

function formatPaymentTransaction(row: PaymentTxDbRow) {
  return {
    id: row.id,
    purpose: row.purpose,
    paymentMethod: row.payment_method,
    providerName: row.provider_name,
    providerReference: row.provider_reference,
    countryCode: row.country_code,
    currency: row.currency,
    amount: row.amount,
    feeAmount: row.fee_amount,
    totalCharged: row.total_charged,
    customerPhone: row.customer_phone,
    checkoutUrl: row.checkout_url,
    instructions: row.instructions,
    status: row.status,
    failureReason: row.failure_reason,
    ledgerEntryId: row.ledger_entry_id,
    expiresAt: row.expires_at,
    completedAt: row.completed_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function parseEntryTypeFilter(raw: string | undefined): LedgerEntryType | undefined {
  if (!raw || raw.trim() === '') return undefined;
  const clean = raw.trim().toLowerCase();
  if (VALID_LEDGER_ENTRY_TYPES.has(clean as LedgerEntryType)) {
    return clean as LedgerEntryType;
  }
  throw new AppError(
    400,
    'VALIDATION_ERROR',
    'Type de mouvement invalide (topup, payment, earning, withdrawal, refund ou commission).',
  );
}

function parseDirectionFilter(raw: string | undefined): LedgerDirection | undefined {
  if (!raw || raw.trim() === '') return undefined;
  const clean = raw.trim().toLowerCase();
  if (VALID_LEDGER_DIRECTIONS.has(clean as LedgerDirection)) {
    return clean as LedgerDirection;
  }
  throw new AppError(400, 'VALIDATION_ERROR', 'Sens de mouvement invalide (credit ou debit).');
}

type TopupStatusFilter = 'pending' | 'succeeded' | 'failed' | 'cancelled' | 'expired';

const VALID_TOPUP_STATUSES = new Set<TopupStatusFilter>([
  'pending',
  'succeeded',
  'failed',
  'cancelled',
  'expired',
]);

function parseTopupStatusFilter(raw: string | undefined): TopupStatusFilter | undefined {
  if (!raw || raw.trim() === '') return undefined;
  const clean = raw.trim().toLowerCase();
  if (VALID_TOPUP_STATUSES.has(clean as TopupStatusFilter)) {
    return clean as TopupStatusFilter;
  }
  throw new AppError(
    400,
    'VALIDATION_ERROR',
    'Statut de recharge invalide (pending, succeeded, failed, cancelled ou expired).',
  );
}

function isUniqueConstraintError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err ?? '');
  return /UNIQUE constraint failed/i.test(msg);
}

async function reconcileExpiredPendingTopups(
  db: D1Database,
  scope: { userId: string; txId?: string },
): Promise<void> {
  if (scope.txId) {
    await db
      .prepare(
        `UPDATE payment_transactions
         SET status = 'expired',
             failure_reason = COALESCE(failure_reason, 'Délai de confirmation agrégateur dépassé.'),
             completed_at = COALESCE(completed_at, datetime('now')),
             updated_at = datetime('now')
         WHERE id = ?
           AND user_id = ?
           AND purpose = 'wallet_topup'
           AND status = 'pending'
           AND datetime(expires_at) <= datetime('now')`,
      )
      .bind(scope.txId, scope.userId)
      .run();
    return;
  }

  await db
    .prepare(
      `UPDATE payment_transactions
       SET status = 'expired',
           failure_reason = COALESCE(failure_reason, 'Délai de confirmation agrégateur dépassé.'),
           completed_at = COALESCE(completed_at, datetime('now')),
           updated_at = datetime('now')
       WHERE user_id = ?
         AND purpose = 'wallet_topup'
         AND status = 'pending'
         AND datetime(expires_at) <= datetime('now')`,
    )
    .bind(scope.userId)
    .run();
}

function normalizeTopupPhone(raw: unknown): string {
  if (typeof raw !== 'string') {
    throw new AppError(
      400,
      'VALIDATION_ERROR',
      'Un numéro de téléphone Mobile Money valide est obligatoire.',
    );
  }
  const compact = raw.trim().replace(/[\s\-().]/g, '');
  if (!/^\+?[0-9]{8,15}$/.test(compact)) {
    throw new AppError(
      400,
      'VALIDATION_ERROR',
      'Format de numéro Mobile Money invalide (8 à 15 chiffres).',
    );
  }
  return compact;
}

export function createWalletRoutes(options: WalletRoutesOptions = {}) {
  const routes = new Hono<AppContext>();

  routes.use('*', requireAuth, requireRole('client'));

  routes.get('/', async (c) => {
    const authUser = c.get('authUser')!;
    const wallet = await ensureUserWallet(c.env, authUser.id);
    const [breakdown, walletRules, recentPage, alertsCountRow] = await Promise.all([
      computeWalletBalance(c.env.DB, wallet.id),
      getSetting(c.env, 'wallet.rules'),
      listWalletLedgerEntries(c.env.DB, wallet.id, { limit: 10, offset: 0 }),
      c.env.DB.prepare(
        `SELECT COUNT(*) AS count
         FROM security_logs
         WHERE user_id = ?
           AND event_type IN (
             'wallet_unusual_operation_alert',
             'wallet_pin_bruteforce_alert',
             'wallet_daily_limit_exceeded'
           )
           AND created_at >= datetime('now', '-7 days')`,
      )
        .bind(authUser.id)
        .first<{ count: number }>(),
    ]);

    const effectiveDailyLimit = Math.min(wallet.dailyLimit, walletRules.dailyLimitXof);
    const dailyRemaining = Math.max(0, effectiveDailyLimit - breakdown.dailySpent);

    return c.json({
      wallet: {
        id: wallet.id,
        currency: wallet.currency,
        status: wallet.status,
        hasPin: wallet.hasPin,
        pinFailedAttempts: wallet.pinFailedAttempts,
        pinLockedUntil: wallet.pinLockedUntil,
        pinUpdatedAt: wallet.pinUpdatedAt,
        dailyLimit: effectiveDailyLimit,
        userDailyLimit: wallet.dailyLimit,
        adminDailyLimit: walletRules.dailyLimitXof,
        dailySpent: breakdown.dailySpent,
        dailyRemaining,
        balance: breakdown.balance,
        totalCredits: breakdown.totalCredits,
        totalDebits: breakdown.totalDebits,
        entriesCount: breakdown.entriesCount,
        totalsByType: breakdown.totalsByType,
        lastEntryAt: breakdown.lastEntryAt,
        recentAlertsCount: alertsCountRow?.count ?? 0,
        createdAt: wallet.createdAt,
      },
      rules: walletRules,
      recentEntries: recentPage.entries,
    });
  });

  routes.get('/ledger', async (c) => {
    const authUser = c.get('authUser')!;
    const entryType = parseEntryTypeFilter(c.req.query('entryType'));
    const direction = parseDirectionFilter(c.req.query('direction'));
    const limit = parseBoundedInt(c.req.query('limit'), 20, 1, 100);
    const offset = parseBoundedInt(c.req.query('offset'), 0, 0, 10_000);

    const wallet = await ensureUserWallet(c.env, authUser.id);
    const [breakdown, page] = await Promise.all([
      computeWalletBalance(c.env.DB, wallet.id),
      listWalletLedgerEntries(c.env.DB, wallet.id, {
        entryType,
        direction,
        limit,
        offset,
      }),
    ]);

    return c.json({
      walletId: wallet.id,
      currency: wallet.currency,
      balance: breakdown.balance,
      entries: page.entries,
      total: page.total,
      limit: page.limit,
      offset: page.offset,
      hasMore: page.hasMore,
    });
  });

  routes.get('/payment-methods', async (c) => {
    const authUser = c.get('authUser')!;
    const [userRow, wallet, paymentMethodsMap, walletRules] = await Promise.all([
      c.env.DB.prepare('SELECT country_code, phone FROM users WHERE id = ? LIMIT 1')
        .bind(authUser.id)
        .first<{ country_code: string; phone: string | null }>(),
      ensureUserWallet(c.env, authUser.id),
      getSetting(c.env, 'payments.methods'),
      getSetting(c.env, 'wallet.rules'),
    ]);

    const countryCode = (userRow?.country_code || c.env.DEFAULT_COUNTRY || 'BF').toUpperCase();
    const countryConfig = paymentMethodsMap[countryCode] ?? paymentMethodsMap.BF;

    const methods: Array<{
      id: TopupPaymentMethod;
      label: string;
      enabled: boolean;
      feePercent: number;
      requiresPhone: boolean;
    }> = [
      {
        id: 'mobile_money',
        label: 'Mobile Money',
        enabled: countryConfig?.mobile_money.enabled ?? false,
        feePercent: countryConfig?.mobile_money.feePercent ?? 0,
        requiresPhone: true,
      },
      {
        id: 'card',
        label: 'Carte bancaire (page agrégateur)',
        enabled: countryConfig?.card.enabled ?? false,
        feePercent: countryConfig?.card.feePercent ?? 0,
        requiresPhone: false,
      },
    ];

    return c.json({
      countryCode,
      currency: wallet.currency,
      minTopupAmount: walletRules.minTopupXof,
      defaultPhone: userRow?.phone ?? null,
      methods,
    });
  });

  routes.post('/topups', async (c) => {
    const authUser = c.get('authUser')!;

    let raw: unknown;
    try {
      raw = await c.req.json();
    } catch {
      throw new AppError(400, 'INVALID_JSON', 'Corps JSON invalide.');
    }
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      throw new AppError(400, 'VALIDATION_ERROR', 'Corps de requête invalide.');
    }

    const body = raw as Record<string, unknown>;
    assertNoCardDataInPayload(body);

    const rawMethod = typeof body.method === 'string' ? body.method.trim().toLowerCase() : '';
    if (rawMethod !== 'mobile_money' && rawMethod !== 'card') {
      throw new AppError(
        400,
        'VALIDATION_ERROR',
        'Moyen de paiement invalide (mobile_money ou card).',
      );
    }
    const method: TopupPaymentMethod = rawMethod;

    const amount = body.amount;
    if (typeof amount !== 'number' || !Number.isSafeInteger(amount) || amount <= 0) {
      throw new AppError(
        400,
        'VALIDATION_ERROR',
        'Le montant de recharge doit être un entier strictement positif.',
      );
    }

    const rawClientKey =
      c.req.header('idempotency-key')?.trim() ||
      (typeof body.idempotencyKey === 'string' ? body.idempotencyKey.trim() : '');
    if (rawClientKey && (rawClientKey.length < 6 || rawClientKey.length > 128)) {
      throw new AppError(
        400,
        'VALIDATION_ERROR',
        'La clé d’idempotence doit contenir entre 6 et 128 caractères.',
      );
    }

    const [userRow, wallet, paymentMethodsMap, walletRules] = await Promise.all([
      c.env.DB.prepare('SELECT country_code, phone FROM users WHERE id = ? LIMIT 1')
        .bind(authUser.id)
        .first<{ country_code: string; phone: string | null }>(),
      ensureUserWallet(c.env, authUser.id),
      getSetting(c.env, 'payments.methods'),
      getSetting(c.env, 'wallet.rules'),
    ]);

    if (wallet.status !== 'active') {
      throw new AppError(
        403,
        'WALLET_FROZEN',
        'Votre portefeuille est temporairement gelé. Recharge impossible.',
      );
    }

    if (rawClientKey) {
      const scopedKey = `${authUser.id}:${rawClientKey}`;
      await reconcileExpiredPendingTopups(c.env.DB, { userId: authUser.id });
      const existing = await c.env.DB.prepare(
        'SELECT * FROM payment_transactions WHERE client_idempotency_key = ? LIMIT 1',
      )
        .bind(scopedKey)
        .first<PaymentTxDbRow>();
      if (existing) {
        if (existing.amount !== amount || existing.payment_method !== method) {
          throw new AppError(
            409,
            'IDEMPOTENCY_CONFLICT',
            'Cette clé d’idempotence correspond déjà à une recharge différente.',
          );
        }
        return c.json({ topup: formatPaymentTransaction(existing), idempotentReplay: true }, 200);
      }
    }

    if (amount < walletRules.minTopupXof) {
      throw new AppError(
        400,
        'AMOUNT_BELOW_MINIMUM',
        `Le montant minimum de recharge est de ${walletRules.minTopupXof} ${wallet.currency}.`,
      );
    }
    if (amount > 10_000_000) {
      throw new AppError(
        400,
        'AMOUNT_ABOVE_MAXIMUM',
        `Le montant maximum par recharge est de 10 000 000 ${wallet.currency}.`,
      );
    }

    const countryCode = (userRow?.country_code || c.env.DEFAULT_COUNTRY || 'BF').toUpperCase();
    const countryMethods = paymentMethodsMap[countryCode] ?? paymentMethodsMap.BF;
    const methodConfig = countryMethods?.[method];

    if (!methodConfig || !methodConfig.enabled) {
      throw new AppError(
        403,
        'PAYMENT_METHOD_DISABLED',
        `Le moyen de paiement « ${method === 'mobile_money' ? 'Mobile Money' : 'Carte bancaire'} » est désactivé pour votre pays.`,
      );
    }

    const customerPhone =
      method === 'mobile_money' ? normalizeTopupPhone(body.phone ?? userRow?.phone) : null;

    const { feeAmount, totalCharged } = calculateTopupFee(amount, methodConfig.feePercent);
    const txId = `pay_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`;

    let initiated;
    try {
      const aggregator = await resolveActivePaymentAggregator(c.env, options.paymentAggregator);
      initiated = await aggregator.initiateTopup({
        transactionId: txId,
        userId: authUser.id,
        method,
        amount,
        feeAmount,
        totalCharged,
        currency: wallet.currency,
        countryCode,
        customerPhone,
      });
    } catch (err) {
      const ipAddress = c.req.header('cf-connecting-ip') || c.req.header('x-forwarded-for') || null;
      await recordSecurityEvent(c.env.DB, {
        userId: authUser.id,
        eventType: 'wallet_topup_aggregator_error',
        ipAddress,
        deviceInfo: c.req.header('user-agent') || null,
        details: {
          transactionId: txId,
          method,
          amount,
          currency: wallet.currency,
          reason: err instanceof Error ? err.message.slice(0, 200) : 'unknown_error',
        },
      });
      const logger = new Logger(
        c.env.APP_NAME || 'NRISA',
        c.env.ENVIRONMENT || 'development',
        c.get('requestId'),
        c.env.ALERT_WEBHOOK_URL,
      );
      logger.error('Échec d’initiation auprès de l’agrégateur de paiement', {
        transactionId: txId,
        userId: authUser.id,
        method,
        amount,
      });
      throw new AppError(
        502,
        'PAYMENT_AGGREGATOR_UNAVAILABLE',
        'L’agrégateur de paiement est temporairement indisponible. Aucun montant n’a été débité.',
      );
    }

    const expiresAt = new Date(Date.now() + initiated.expiresInSeconds * 1000)
      .toISOString()
      .replace('T', ' ')
      .slice(0, 19);

    const scopedKey = rawClientKey ? `${authUser.id}:${rawClientKey}` : null;

    try {
      const insertRes = await c.env.DB.prepare(
        `INSERT OR IGNORE INTO payment_transactions (
           id, user_id, wallet_id, purpose, payment_method, provider_name, provider_reference,
           country_code, currency, amount, fee_amount, total_charged, customer_phone,
           checkout_url, instructions, status, client_idempotency_key, expires_at
         )
         VALUES (?, ?, ?, 'wallet_topup', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?)`,
      )
        .bind(
          txId,
          authUser.id,
          wallet.id,
          method,
          initiated.providerName,
          initiated.providerReference,
          countryCode,
          wallet.currency,
          amount,
          feeAmount,
          totalCharged,
          customerPhone,
          initiated.checkoutUrl,
          initiated.instructions,
          scopedKey,
          expiresAt,
        )
        .run();

      if ((insertRes.meta?.changes ?? 0) === 0 && scopedKey) {
        const concurrent = await c.env.DB.prepare(
          'SELECT * FROM payment_transactions WHERE client_idempotency_key = ? LIMIT 1',
        )
          .bind(scopedKey)
          .first<PaymentTxDbRow>();
        if (concurrent) {
          if (concurrent.amount !== amount || concurrent.payment_method !== method) {
            throw new AppError(
              409,
              'IDEMPOTENCY_CONFLICT',
              'Cette clé d’idempotence correspond déjà à une recharge différente.',
            );
          }
          return c.json({ topup: formatPaymentTransaction(concurrent), idempotentReplay: true }, 200);
        }
      }
    } catch (err) {
      if (scopedKey && isUniqueConstraintError(err)) {
        const concurrent = await c.env.DB.prepare(
          'SELECT * FROM payment_transactions WHERE client_idempotency_key = ? LIMIT 1',
        )
          .bind(scopedKey)
          .first<PaymentTxDbRow>();
        if (concurrent) {
          if (concurrent.amount !== amount || concurrent.payment_method !== method) {
            throw new AppError(
              409,
              'IDEMPOTENCY_CONFLICT',
              'Cette clé d’idempotence correspond déjà à une recharge différente.',
            );
          }
          return c.json({ topup: formatPaymentTransaction(concurrent), idempotentReplay: true }, 200);
        }
      }
      throw err;
    }

    const ipAddress = c.req.header('cf-connecting-ip') || c.req.header('x-forwarded-for') || null;
    await recordSecurityEvent(c.env.DB, {
      userId: authUser.id,
      eventType: 'wallet_topup_initiated',
      ipAddress,
      deviceInfo: c.req.header('user-agent') || null,
      details: {
        transactionId: txId,
        method,
        amount,
        feeAmount,
        totalCharged,
        currency: wallet.currency,
        providerReference: initiated.providerReference,
      },
    });

    const created = await c.env.DB.prepare('SELECT * FROM payment_transactions WHERE id = ? LIMIT 1')
      .bind(txId)
      .first<PaymentTxDbRow>();

    return c.json({ topup: formatPaymentTransaction(created!) }, 201);
  });

  routes.get('/topups', async (c) => {
    const authUser = c.get('authUser')!;
    const statusFilter = parseTopupStatusFilter(c.req.query('status'));
    const limit = parseBoundedInt(c.req.query('limit'), 20, 1, 50);
    const offset = parseBoundedInt(c.req.query('offset'), 0, 0, 10_000);

    await reconcileExpiredPendingTopups(c.env.DB, { userId: authUser.id });

    const conditions = ["user_id = ?", "purpose = 'wallet_topup'"];
    const bindings: unknown[] = [authUser.id];
    if (statusFilter) {
      conditions.push('status = ?');
      bindings.push(statusFilter);
    }
    const whereSql = `WHERE ${conditions.join(' AND ')}`;

    const [countRow, rowsRes] = await Promise.all([
      c.env.DB.prepare(`SELECT COUNT(*) AS total FROM payment_transactions ${whereSql}`)
        .bind(...bindings)
        .first<{ total: number }>(),
      c.env.DB.prepare(
        `SELECT * FROM payment_transactions
         ${whereSql}
         ORDER BY created_at DESC, rowid DESC
         LIMIT ? OFFSET ?`,
      )
        .bind(...bindings, limit, offset)
        .all<PaymentTxDbRow>(),
    ]);

    const total = countRow?.total ?? 0;
    const topups = rowsRes.results.map(formatPaymentTransaction);

    return c.json({
      topups,
      total,
      limit,
      offset,
      hasMore: offset + topups.length < total,
    });
  });

  routes.get('/topups/:id', async (c) => {
    const authUser = c.get('authUser')!;
    const txId = c.req.param('id');

    await reconcileExpiredPendingTopups(c.env.DB, { userId: authUser.id, txId });

    const row = await c.env.DB.prepare(
      "SELECT * FROM payment_transactions WHERE id = ? AND user_id = ? AND purpose = 'wallet_topup' LIMIT 1",
    )
      .bind(txId, authUser.id)
      .first<PaymentTxDbRow>();

    if (!row) {
      throw new AppError(404, 'TOPUP_NOT_FOUND', 'Transaction de recharge introuvable.');
    }

    return c.json({ topup: formatPaymentTransaction(row) });
  });

  // ---------------------------------------------------------------------------
  // Étape 5.4 : Code PIN de paiement, plafonds journaliers et alertes sécurité
  // ---------------------------------------------------------------------------
  routes.post('/pin', async (c) => {
    const authUser = c.get('authUser')!;
    let raw: unknown;
    try {
      raw = await c.req.json();
    } catch {
      throw new AppError(400, 'INVALID_JSON', 'Corps JSON invalide.');
    }
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      throw new AppError(400, 'VALIDATION_ERROR', 'Corps de requête invalide.');
    }
    const body = raw as Record<string, unknown>;
    const currentPassword = typeof body.currentPassword === 'string' ? body.currentPassword : '';
    const pin = typeof body.pin === 'string' ? body.pin : '';
    const confirmPin = typeof body.confirmPin === 'string' ? body.confirmPin : undefined;

    if (!currentPassword) {
      throw new AppError(
        400,
        'VALIDATION_ERROR',
        'Votre mot de passe actuel est obligatoire pour définir un code PIN.',
      );
    }
    if (confirmPin !== undefined && confirmPin.trim() !== pin.trim()) {
      throw new AppError(
        400,
        'VALIDATION_ERROR',
        'La confirmation du code PIN ne correspond pas.',
      );
    }

    const ipAddress = c.req.header('cf-connecting-ip') || c.req.header('x-forwarded-for') || null;
    const result = await setInitialWalletPin(c.env, {
      userId: authUser.id,
      currentPassword,
      pin,
      ipAddress,
      deviceInfo: c.req.header('user-agent') || null,
      smsProvider: options.smsProvider,
    });

    return c.json({ hasPin: true, ...result }, 201);
  });

  routes.put('/pin', async (c) => {
    const authUser = c.get('authUser')!;
    let raw: unknown;
    try {
      raw = await c.req.json();
    } catch {
      throw new AppError(400, 'INVALID_JSON', 'Corps JSON invalide.');
    }
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      throw new AppError(400, 'VALIDATION_ERROR', 'Corps de requête invalide.');
    }
    const body = raw as Record<string, unknown>;
    const currentPin = typeof body.currentPin === 'string' ? body.currentPin : '';
    const newPin = typeof body.newPin === 'string' ? body.newPin : '';
    const confirmPin = typeof body.confirmPin === 'string' ? body.confirmPin : undefined;

    if (confirmPin !== undefined && confirmPin.trim() !== newPin.trim()) {
      throw new AppError(
        400,
        'VALIDATION_ERROR',
        'La confirmation du nouveau code PIN ne correspond pas.',
      );
    }

    const ipAddress = c.req.header('cf-connecting-ip') || c.req.header('x-forwarded-for') || null;
    const result = await changeWalletPin(c.env, {
      userId: authUser.id,
      currentPin,
      newPin,
      ipAddress,
      deviceInfo: c.req.header('user-agent') || null,
      requestId: c.get('requestId'),
      smsProvider: options.smsProvider,
    });

    return c.json({ hasPin: true, ...result });
  });

  routes.post('/pin/verify', async (c) => {
    const authUser = c.get('authUser')!;
    let raw: unknown;
    try {
      raw = await c.req.json();
    } catch {
      throw new AppError(400, 'INVALID_JSON', 'Corps JSON invalide.');
    }
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      throw new AppError(400, 'VALIDATION_ERROR', 'Corps de requête invalide.');
    }
    const body = raw as Record<string, unknown>;
    const pin = typeof body.pin === 'string' ? body.pin : '';
    const ipAddress = c.req.header('cf-connecting-ip') || c.req.header('x-forwarded-for') || null;

    const result = await verifyWalletPin(c.env, {
      userId: authUser.id,
      pin,
      ipAddress,
      deviceInfo: c.req.header('user-agent') || null,
      requestId: c.get('requestId'),
      smsProvider: options.smsProvider,
    });

    return c.json({ verified: true, walletId: result.walletId });
  });

  routes.patch('/limits', async (c) => {
    const authUser = c.get('authUser')!;
    let raw: unknown;
    try {
      raw = await c.req.json();
    } catch {
      throw new AppError(400, 'INVALID_JSON', 'Corps JSON invalide.');
    }
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      throw new AppError(400, 'VALIDATION_ERROR', 'Corps de requête invalide.');
    }
    const body = raw as Record<string, unknown>;
    const dailyLimit = body.dailyLimit;
    const pin = typeof body.pin === 'string' ? body.pin : '';
    if (typeof dailyLimit !== 'number' || !Number.isSafeInteger(dailyLimit)) {
      throw new AppError(
        400,
        'VALIDATION_ERROR',
        'Le plafond journalier doit être un nombre entier.',
      );
    }

    const ipAddress = c.req.header('cf-connecting-ip') || c.req.header('x-forwarded-for') || null;
    const result = await updateUserDailyLimit(c.env, {
      userId: authUser.id,
      dailyLimit,
      pin,
      ipAddress,
      deviceInfo: c.req.header('user-agent') || null,
      requestId: c.get('requestId'),
      smsProvider: options.smsProvider,
    });

    return c.json(result);
  });

  routes.post('/payments', async (c) => {
    const authUser = c.get('authUser')!;
    let raw: unknown;
    try {
      raw = await c.req.json();
    } catch {
      throw new AppError(400, 'INVALID_JSON', 'Corps JSON invalide.');
    }
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      throw new AppError(400, 'VALIDATION_ERROR', 'Corps de requête invalide.');
    }
    const body = raw as Record<string, unknown>;
    const amount = body.amount;
    const pin = typeof body.pin === 'string' ? body.pin : '';
    const referenceType =
      typeof body.referenceType === 'string' ? body.referenceType.trim() : '';
    const referenceId = typeof body.referenceId === 'string' ? body.referenceId.trim() : '';
    const description =
      typeof body.description === 'string' && body.description.trim() !== ''
        ? body.description.trim().slice(0, 200)
        : undefined;

    if (typeof amount !== 'number' || !Number.isSafeInteger(amount) || amount <= 0) {
      throw new AppError(
        400,
        'VALIDATION_ERROR',
        'Le montant du paiement doit être un entier strictement positif.',
      );
    }
    if (referenceType.length < 2 || referenceType.length > 64) {
      throw new AppError(400, 'VALIDATION_ERROR', 'referenceType invalide.');
    }
    if (referenceId.length < 2 || referenceId.length > 128) {
      throw new AppError(400, 'VALIDATION_ERROR', 'referenceId invalide.');
    }

    const rawIdem =
      c.req.header('idempotency-key')?.trim() ||
      (typeof body.idempotencyKey === 'string' ? body.idempotencyKey.trim() : '');
    const idempotencyKey =
      rawIdem.length >= 3
        ? `wpay_${authUser.id}_${rawIdem}`
        : `wpay_${authUser.id}_${referenceType}_${referenceId}`;

    const ipAddress = c.req.header('cf-connecting-ip') || c.req.header('x-forwarded-for') || null;
    const result = await executeProtectedWalletDebit(c.env, {
      userId: authUser.id,
      amount,
      pin,
      entryType: 'payment',
      referenceType,
      referenceId,
      idempotencyKey,
      metadata: description ? { description } : undefined,
      ipAddress,
      deviceInfo: c.req.header('user-agent') || null,
      requestId: c.get('requestId'),
      smsProvider: options.smsProvider,
    });

    return c.json(
      {
        entry: result.ledger.entry,
        duplicate: result.ledger.duplicate,
        balanceAfter: result.ledger.balanceAfter,
        dailyLimit: result.dailyLimit,
        dailySpentAfter: result.dailySpentAfter,
        dailyRemainingAfter: result.dailyRemainingAfter,
        unusualOperation: result.unusualOperation,
      },
      result.ledger.duplicate ? 200 : 201,
    );
  });

  routes.get('/alerts', async (c) => {
    const authUser = c.get('authUser')!;
    const limit = parseBoundedInt(c.req.query('limit'), 20, 1, 50);

    const rowsRes = await c.env.DB.prepare(
      `SELECT id, event_type, ip_address, details_json, created_at
       FROM security_logs
       WHERE user_id = ?
         AND event_type IN (
           'wallet_unusual_operation_alert',
           'wallet_pin_bruteforce_alert',
           'wallet_daily_limit_exceeded',
           'wallet_pin_set',
           'wallet_pin_changed',
           'wallet_daily_limit_updated'
         )
       ORDER BY created_at DESC, rowid DESC
       LIMIT ?`,
    )
      .bind(authUser.id, limit)
      .all<{
        id: string;
        event_type: string;
        ip_address: string | null;
        details_json: string;
        created_at: string;
      }>();

    const alerts = rowsRes.results.map((row) => {
      let details: Record<string, unknown> = {};
      try {
        const parsed = JSON.parse(row.details_json);
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          details = parsed as Record<string, unknown>;
        }
      } catch {
        details = {};
      }
      return {
        id: row.id,
        eventType: row.event_type,
        ipAddress: row.ip_address,
        details,
        createdAt: row.created_at,
      };
    });

    return c.json({ alerts, total: alerts.length });
  });

  // ---------------------------------------------------------------------------
  // Étape 5.5 : Historique complet des opérations et reçus officiels
  // ---------------------------------------------------------------------------
  routes.get('/operations', async (c) => {
    const authUser = c.get('authUser')!;
    const entryType = parseOperationEntryTypeFilter(c.req.query('entryType'));
    const status = parseOperationStatusFilter(c.req.query('status'));
    const direction = parseOperationDirectionFilter(c.req.query('direction'));
    const from = parseIsoFilter(c.req.query('from'), 'from') ?? undefined;
    const to = parseIsoFilter(c.req.query('to'), 'to') ?? undefined;
    const rawQ = c.req.query('q')?.trim();
    const q = rawQ && rawQ.length > 0 ? rawQ.slice(0, 80) : undefined;
    const limit = parseBoundedInt(c.req.query('limit'), 20, 1, 100);
    const offset = parseBoundedInt(c.req.query('offset'), 0, 0, 10_000);

    await reconcileExpiredPendingTopups(c.env.DB, { userId: authUser.id });

    const page = await listWalletOperations(c.env, authUser.id, {
      entryType,
      status,
      direction,
      from,
      to,
      q,
      limit,
      offset,
    });

    return c.json(page);
  });

  routes.get('/operations/:id/receipt', async (c) => {
    const authUser = c.get('authUser')!;
    const operationId = c.req.param('id');
    const format = (c.req.query('format') ?? 'json').trim().toLowerCase();

    if (format !== 'json' && format !== 'text') {
      throw new AppError(400, 'VALIDATION_ERROR', 'Format de reçu invalide (json ou text).');
    }

    await reconcileExpiredPendingTopups(c.env.DB, { userId: authUser.id });

    const receipt = await getWalletOperationReceipt(c.env, authUser.id, operationId);

    if (format === 'text') {
      return c.text(receipt.printableText, 200, {
        'Content-Type': 'text/plain; charset=utf-8',
        'Content-Disposition': `attachment; filename="recu-${receipt.receiptNumber}.txt"`,
      });
    }

    return c.json({ receipt });
  });

  // ---------------------------------------------------------------------------
  // Étape 5.6 : Demandes de retrait vendeurs & livreurs vers Mobile Money
  // ---------------------------------------------------------------------------
  routes.get('/withdrawals', requireRole('seller', 'courier'), async (c) => {
    const authUser = c.get('authUser')!;
    const status = parseWithdrawalStatusFilter(c.req.query('status'));
    const limit = parseBoundedInt(c.req.query('limit'), 20, 1, 50);
    const offset = parseBoundedInt(c.req.query('offset'), 0, 0, 10_000);

    const result = await listUserWithdrawals(c.env, authUser.id, { status, limit, offset });
    return c.json(result);
  });

  routes.post('/withdrawals', requireRole('seller', 'courier'), async (c) => {
    const authUser = c.get('authUser')!;
    let raw: unknown;
    try {
      raw = await c.req.json();
    } catch {
      throw new AppError(400, 'INVALID_JSON', 'Corps JSON invalide.');
    }
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      throw new AppError(400, 'VALIDATION_ERROR', 'Corps de requête invalide.');
    }
    const body = raw as Record<string, unknown>;
    const amount = body.amount;
    const pin = typeof body.pin === 'string' ? body.pin : '';
    if (typeof amount !== 'number' || !Number.isSafeInteger(amount) || amount <= 0) {
      throw new AppError(
        400,
        'VALIDATION_ERROR',
        'Le montant du retrait doit être un entier strictement positif.',
      );
    }

    const clientIdempotencyKey =
      c.req.header('idempotency-key')?.trim() ||
      (typeof body.idempotencyKey === 'string' ? body.idempotencyKey.trim() : '');
    const ipAddress = c.req.header('cf-connecting-ip') || c.req.header('x-forwarded-for') || null;

    const result = await createWithdrawalRequest(c.env, {
      userId: authUser.id,
      userRoles: authUser.roles,
      amount,
      pin,
      destinationPhone: body.phone ?? body.destinationPhone,
      operatorName: body.operatorName,
      clientIdempotencyKey: clientIdempotencyKey || undefined,
      ipAddress,
      deviceInfo: c.req.header('user-agent') || null,
      requestId: c.get('requestId'),
      smsProvider: options.smsProvider,
    });

    return c.json(
      {
        withdrawal: result.withdrawal,
        balanceAfter: result.balanceAfter,
        idempotentReplay: result.idempotentReplay,
        ...(result.unusualOperation ? { unusualOperation: result.unusualOperation } : {}),
      },
      result.idempotentReplay ? 200 : 201,
    );
  });

  routes.post('/withdrawals/:id/cancel', requireRole('seller', 'courier'), async (c) => {
    const authUser = c.get('authUser')!;
    const withdrawalId = c.req.param('id');
    const ipAddress = c.req.header('cf-connecting-ip') || c.req.header('x-forwarded-for') || null;

    const result = await cancelUserWithdrawalRequest(c.env, {
      userId: authUser.id,
      withdrawalId,
      ipAddress,
      deviceInfo: c.req.header('user-agent') || null,
    });

    return c.json(result);
  });

  // ---------------------------------------------------------------------------
  // Étape 5.7 : Remboursements reçus dans le portefeuille
  // ---------------------------------------------------------------------------
  routes.get('/refunds', async (c) => {
    const authUser = c.get('authUser')!;
    const limit = parseBoundedInt(c.req.query('limit'), 20, 1, 50);
    const offset = parseBoundedInt(c.req.query('offset'), 0, 0, 10_000);

    const result = await listUserRefunds(c.env, authUser.id, { limit, offset });
    return c.json(result);
  });

  return routes;
}
