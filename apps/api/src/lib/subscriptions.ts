import type { EnvBindings } from '../types/env';
import { AppError } from './errors';
import { ensureUserWallet } from './ledger';
import { Logger } from './logger';
import {
  assertNoCardDataInPayload,
  calculateTopupFee,
  type PaymentAggregator,
  type TopupPaymentMethod,
} from './payment-aggregator';
import { recordSecurityEvent } from './security-alerts';
import { getManualMoneyPolicy } from './payment-providers';
import { getSetting } from './settings';
import type { SmsProvider } from './sms';
import { executeProtectedWalletDebit } from './wallet-security';

export type SubscriptionStatus = 'active' | 'grace_period' | 'expired' | 'cancelled';
export type SubscriptionPaymentMethod = 'wallet' | 'mobile_money' | 'card' | 'free_trial';

export interface UserSubscriptionRecord {
  id: string;
  userId: string;
  planId: string;
  planCode: string | null;
  planName: string | null;
  billingPeriod: string | null;
  categoryFilter: string | null;
  status: SubscriptionStatus;
  autoRenew: boolean;
  paymentMethod: string;
  pricePaid: number;
  currency: string;
  startsAt: string;
  endsAt: string;
  graceEndsAt: string | null;
  inGracePeriod: boolean;
  daysRemaining: number;
  renewedCount: number;
  lastRenewedAt: string | null;
  renewalAttempts: number;
  lastRenewalAttemptAt: string | null;
  lastRenewalError: string | null;
  lastReminderSentAt: string | null;
  revokedAt: string | null;
  ledgerEntryId: string | null;
  paymentTransactionId: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface SubscriptionPaymentTxRecord {
  id: string;
  purpose: string;
  paymentMethod: string;
  providerName: string;
  providerReference: string | null;
  currency: string;
  amount: number;
  feeAmount: number;
  totalCharged: number;
  status: string;
  checkoutUrl: string | null;
  instructions: string | null;
  failureReason: string | null;
  expiresAt: string;
  createdAt: string;
  planId: string | null;
}

interface PlanRow {
  id: string;
  code: string;
  name: string;
  billing_period: string;
  duration_days: number;
  price_amount: number;
  currency: string;
  country_code: string;
  category_filter: string | null;
  is_active: number;
}

export interface SubscriptionJoinRow {
  id: string;
  user_id: string;
  plan_id: string;
  status: SubscriptionStatus;
  auto_renew: number;
  payment_method: string;
  price_paid: number;
  currency: string;
  starts_at: string;
  ends_at: string;
  grace_ends_at: string | null;
  renewed_count?: number;
  last_renewed_at?: string | null;
  renewal_attempts?: number;
  last_renewal_attempt_at?: string | null;
  last_renewal_error?: string | null;
  last_reminder_sent_at?: string | null;
  grace_notified_at?: string | null;
  expired_notified_at?: string | null;
  revoked_at?: string | null;
  ledger_entry_id: string | null;
  payment_transaction_id: string | null;
  created_at: string;
  updated_at: string;
  plan_code: string | null;
  plan_name: string | null;
  billing_period: string | null;
  category_filter: string | null;
}

interface SubPaymentTxRow {
  id: string;
  user_id: string;
  wallet_id: string;
  purpose: string;
  payment_method: string;
  provider_name: string;
  provider_reference: string | null;
  currency: string;
  amount: number;
  fee_amount: number;
  total_charged: number;
  status: string;
  checkout_url: string | null;
  instructions: string | null;
  failure_reason: string | null;
  metadata_json: string;
  expires_at: string;
  created_at: string;
}

function formatSqlDate(date: Date): string {
  return date.toISOString().replace('T', ' ').slice(0, 19);
}

function parseSqlUtcMs(sqlDate: string | null): number {
  if (!sqlDate) return 0;
  const iso = sqlDate.includes('T') ? sqlDate : `${sqlDate.replace(' ', 'T')}Z`;
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? ms : 0;
}

function parseJsonObject(raw: string | null | undefined): Record<string, unknown> {
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
  } catch {
    // Fallback
  }
  return {};
}

export function formatSubscription(
  row: SubscriptionJoinRow,
  nowMs: number = Date.now(),
): UserSubscriptionRecord {
  const effectiveEndMs =
    row.status === 'grace_period' && row.grace_ends_at
      ? parseSqlUtcMs(row.grace_ends_at)
      : parseSqlUtcMs(row.ends_at);
  const daysRemaining =
    (row.status === 'active' || row.status === 'grace_period') && effectiveEndMs > nowMs
      ? Math.max(1, Math.ceil((effectiveEndMs - nowMs) / (24 * 3600 * 1000)))
      : 0;

  return {
    id: row.id,
    userId: row.user_id,
    planId: row.plan_id,
    planCode: row.plan_code,
    planName: row.plan_name,
    billingPeriod: row.billing_period,
    categoryFilter: row.category_filter,
    status: row.status,
    autoRenew: row.auto_renew === 1,
    paymentMethod: row.payment_method,
    pricePaid: row.price_paid,
    currency: row.currency,
    startsAt: row.starts_at,
    endsAt: row.ends_at,
    graceEndsAt: row.grace_ends_at,
    inGracePeriod: row.status === 'grace_period',
    daysRemaining,
    renewedCount: row.renewed_count ?? 0,
    lastRenewedAt: row.last_renewed_at ?? null,
    renewalAttempts: row.renewal_attempts ?? 0,
    lastRenewalAttemptAt: row.last_renewal_attempt_at ?? null,
    lastRenewalError: row.last_renewal_error ?? null,
    lastReminderSentAt: row.last_reminder_sent_at ?? null,
    revokedAt: row.revoked_at ?? null,
    ledgerEntryId: row.ledger_entry_id,
    paymentTransactionId: row.payment_transaction_id,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function formatSubscriptionPaymentTx(row: SubPaymentTxRow): SubscriptionPaymentTxRecord {
  const meta = parseJsonObject(row.metadata_json);
  return {
    id: row.id,
    purpose: row.purpose,
    paymentMethod: row.payment_method,
    providerName: row.provider_name,
    providerReference: row.provider_reference,
    currency: row.currency,
    amount: row.amount,
    feeAmount: row.fee_amount,
    totalCharged: row.total_charged,
    status: row.status,
    checkoutUrl: row.checkout_url,
    instructions: row.instructions,
    failureReason: row.failure_reason,
    expiresAt: row.expires_at,
    createdAt: row.created_at,
    planId: typeof meta.planId === 'string' ? meta.planId : null,
  };
}

function normalizePhone(raw: unknown): string {
  if (typeof raw !== 'string') {
    throw new AppError(
      400,
      'VALIDATION_ERROR',
      'Un numéro Mobile Money valide est obligatoire pour le paiement direct.',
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

export async function fetchJoinedSubscriptionById(
  db: D1Database,
  subId: string,
): Promise<UserSubscriptionRecord | null> {
  const row = await db
    .prepare(
      `SELECT
         s.*,
         p.code AS plan_code,
         p.name AS plan_name,
         p.billing_period,
         p.category_filter
       FROM subscriptions s
       LEFT JOIN plans p ON p.id = s.plan_id
       WHERE s.id = ?
       LIMIT 1`,
    )
    .bind(subId)
    .first<SubscriptionJoinRow>();
  return row ? formatSubscription(row) : null;
}

async function createActivatedSubscription(
  env: EnvBindings,
  params: {
    subId: string;
    userId: string;
    plan: PlanRow;
    autoRenew: boolean;
    paymentMethod: string;
    pricePaid: number;
    ledgerEntryId: string | null;
    paymentTransactionId: string | null;
    clientIdempotencyKey: string | null;
  },
): Promise<{ subscription: UserSubscriptionRecord; duplicate: boolean }> {
  const subRules = await getSetting(env, 'subscriptions.rules');
  const nowMs = Date.now();

  // Si l'utilisateur a déjà un abonnement actif sur la même formule, prolonger depuis sa date de fin
  const activeSamePlan = await env.DB.prepare(
    `SELECT ends_at FROM subscriptions
     WHERE user_id = ? AND plan_id = ? AND status = 'active'
     ORDER BY ends_at DESC
     LIMIT 1`,
  )
    .bind(params.userId, params.plan.id)
    .first<{ ends_at: string }>();

  const existingEndMs = parseSqlUtcMs(activeSamePlan?.ends_at ?? null);
  const startBaseMs = existingEndMs > nowMs ? existingEndMs : nowMs;
  const endsMs = startBaseMs + params.plan.duration_days * 24 * 3600 * 1000;
  const graceEndsMs = endsMs + subRules.gracePeriodDays * 24 * 3600 * 1000;

  const startsAt = formatSqlDate(new Date(nowMs));
  const endsAt = formatSqlDate(new Date(endsMs));
  const graceEndsAt = formatSqlDate(new Date(graceEndsMs));

  const insertRes = await env.DB.prepare(
    `INSERT OR IGNORE INTO subscriptions (
       id, user_id, plan_id, status, auto_renew, payment_method, price_paid, currency,
       starts_at, ends_at, grace_ends_at, ledger_entry_id, payment_transaction_id, client_idempotency_key
     )
     VALUES (?, ?, ?, 'active', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  )
    .bind(
      params.subId,
      params.userId,
      params.plan.id,
      params.autoRenew ? 1 : 0,
      params.paymentMethod,
      params.pricePaid,
      params.plan.currency,
      startsAt,
      endsAt,
      graceEndsAt,
      params.ledgerEntryId,
      params.paymentTransactionId,
      params.clientIdempotencyKey,
    )
    .run();

  if ((insertRes.meta?.changes ?? 0) === 0) {
    // Résolution idempotente par payment_transaction_id ou client_idempotency_key
    let existingId: string | null = null;
    if (params.paymentTransactionId) {
      const byTx = await env.DB.prepare(
        'SELECT id FROM subscriptions WHERE payment_transaction_id = ? LIMIT 1',
      )
        .bind(params.paymentTransactionId)
        .first<{ id: string }>();
      existingId = byTx?.id ?? null;
    }
    if (!existingId && params.clientIdempotencyKey) {
      const byKey = await env.DB.prepare(
        'SELECT id FROM subscriptions WHERE client_idempotency_key = ? LIMIT 1',
      )
        .bind(params.clientIdempotencyKey)
        .first<{ id: string }>();
      existingId = byKey?.id ?? null;
    }
    if (existingId) {
      const sub = await fetchJoinedSubscriptionById(env.DB, existingId);
      if (sub) return { subscription: sub, duplicate: true };
    }
    throw new AppError(500, 'SUBSCRIPTION_ACTIVATION_FAILED', 'Échec d’activation de l’abonnement.');
  }

  // Si l'utilisateur avait un abonnement en délai de grâce sur cette même formule, le clôturer proprement
  await env.DB.prepare(
    `UPDATE subscriptions
     SET status = 'expired',
         revoked_at = COALESCE(revoked_at, ?),
         expired_notified_at = COALESCE(expired_notified_at, ?),
         updated_at = ?
     WHERE user_id = ? AND plan_id = ? AND status = 'grace_period' AND id != ?`,
  )
    .bind(startsAt, startsAt, startsAt, params.userId, params.plan.id, params.subId)
    .run();

  await env.DB.prepare(
    `INSERT INTO notifications (id, user_id, channel, title, body)
     VALUES (?, ?, 'in_app', ?, ?)`,
  )
    .bind(
      `notif_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`,
      params.userId,
      'Abonnement activé',
      `Votre formule « ${params.plan.name} » est active jusqu’au ${endsAt.slice(0, 10)}. Bonne lecture sur NRISA !`,
    )
    .run();

  const created = await fetchJoinedSubscriptionById(env.DB, params.subId);
  return { subscription: created!, duplicate: false };
}

export async function subscribeToPlan(
  env: EnvBindings,
  params: {
    userId: string;
    planId: string;
    paymentMethod: SubscriptionPaymentMethod;
    pin?: string;
    phone?: unknown;
    autoRenew?: boolean;
    rawBodyForPciCheck?: Record<string, unknown>;
    clientIdempotencyKey?: string;
    aggregator: PaymentAggregator;
    ipAddress: string | null;
    deviceInfo: string | null;
    requestId?: string;
    smsProvider?: SmsProvider;
  },
): Promise<{
  activated: boolean;
  idempotentReplay: boolean;
  subscription?: UserSubscriptionRecord;
  paymentTransaction?: SubscriptionPaymentTxRecord;
  balanceAfter?: number;
}> {
  if (params.rawBodyForPciCheck) {
    assertNoCardDataInPayload(params.rawBodyForPciCheck);
  }

  const [salesRules, subRules, paymentMethodsMap, userRow, plan] = await Promise.all([
    getSetting(env, 'sales.rules'),
    getSetting(env, 'subscriptions.rules'),
    getSetting(env, 'payments.methods'),
    env.DB.prepare('SELECT country_code, phone FROM users WHERE id = ? LIMIT 1')
      .bind(params.userId)
      .first<{ country_code: string; phone: string | null }>(),
    env.DB.prepare('SELECT * FROM plans WHERE id = ? LIMIT 1')
      .bind(params.planId.trim())
      .first<PlanRow>(),
  ]);

  if (!salesRules.allowDigital) {
    throw new AppError(
      403,
      'DIGITAL_SALES_DISABLED',
      'Les abonnements aux documents numériques sont temporairement désactivés.',
    );
  }

  if (!plan) {
    throw new AppError(404, 'PLAN_NOT_FOUND', 'Formule d’abonnement introuvable.');
  }
  if (plan.is_active !== 1) {
    throw new AppError(400, 'PLAN_INACTIVE', 'Cette formule d’abonnement n’est plus disponible.');
  }

  const rawClientKey = params.clientIdempotencyKey?.trim() ?? '';
  if (rawClientKey && (rawClientKey.length < 6 || rawClientKey.length > 128)) {
    throw new AppError(
      400,
      'VALIDATION_ERROR',
      'La clé d’idempotence doit contenir entre 6 et 128 caractères.',
    );
  }
  const scopedKey = rawClientKey ? `${params.userId}:${rawClientKey}` : null;

  // Vérification d'idempotence (abonnement déjà activé ou paiement direct déjà initié)
  if (scopedKey) {
    const existingSub = await env.DB.prepare(
      'SELECT id, plan_id FROM subscriptions WHERE client_idempotency_key = ? LIMIT 1',
    )
      .bind(scopedKey)
      .first<{ id: string; plan_id: string }>();
    if (existingSub) {
      if (existingSub.plan_id !== plan.id) {
        throw new AppError(
          409,
          'IDEMPOTENCY_CONFLICT',
          'Cette clé d’idempotence correspond déjà à une autre formule d’abonnement.',
        );
      }
      const joined = await fetchJoinedSubscriptionById(env.DB, existingSub.id);
      return { activated: true, idempotentReplay: true, subscription: joined! };
    }

    const existingTx = await env.DB.prepare(
      "SELECT * FROM payment_transactions WHERE client_idempotency_key = ? AND purpose = 'subscription_payment' LIMIT 1",
    )
      .bind(scopedKey)
      .first<SubPaymentTxRow>();
    if (existingTx) {
      const meta = parseJsonObject(existingTx.metadata_json);
      if (meta.planId !== plan.id) {
        throw new AppError(
          409,
          'IDEMPOTENCY_CONFLICT',
          'Cette clé d’idempotence correspond déjà à une autre souscription.',
        );
      }
      return {
        activated: false,
        idempotentReplay: true,
        paymentTransaction: formatSubscriptionPaymentTx(existingTx),
      };
    }
  }

  const manualPolicy = await getManualMoneyPolicy(env);
  const autoRenew = manualPolicy.disableAutoRenewSubscriptions
    ? false
    : params.autoRenew !== undefined
      ? params.autoRenew
      : plan.billing_period === 'trial'
        ? false
        : subRules.autoRenewDefault;

  // 1. Cas essai gratuit (price_amount === 0)
  if (plan.price_amount === 0 || params.paymentMethod === 'free_trial') {
    if (plan.price_amount > 0) {
      throw new AppError(
        400,
        'PAYMENT_REQUIRED',
        'Cette formule payante nécessite un paiement par portefeuille, Mobile Money ou carte.',
      );
    }
    const alreadyTried = await env.DB.prepare(
      'SELECT id FROM subscriptions WHERE user_id = ? AND plan_id = ? LIMIT 1',
    )
      .bind(params.userId, plan.id)
      .first<{ id: string }>();
    if (alreadyTried) {
      throw new AppError(
        409,
        'TRIAL_ALREADY_USED',
        'Vous avez déjà bénéficié de cette formule d’essai gratuit.',
      );
    }

    const subId = `sub_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`;
    const { subscription, duplicate } = await createActivatedSubscription(env, {
      subId,
      userId: params.userId,
      plan,
      autoRenew: false,
      paymentMethod: 'free_trial',
      pricePaid: 0,
      ledgerEntryId: null,
      paymentTransactionId: null,
      clientIdempotencyKey: scopedKey,
    });

    await recordSecurityEvent(env.DB, {
      userId: params.userId,
      eventType: 'subscription_activated',
      ipAddress: params.ipAddress,
      deviceInfo: params.deviceInfo,
      details: { subscriptionId: subscription.id, planId: plan.id, method: 'free_trial' },
    });

    return { activated: true, idempotentReplay: duplicate, subscription };
  }

  // 2. Cas paiement par portefeuille -> activation immédiate après vérification PIN & plafond
  if (params.paymentMethod === 'wallet') {
    const subId = `sub_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`;
    const debitResult = await executeProtectedWalletDebit(env, {
      userId: params.userId,
      amount: plan.price_amount,
      pin: params.pin ?? '',
      entryType: 'payment',
      referenceType: 'subscription',
      referenceId: subId,
      idempotencyKey: scopedKey ? `sub_wpay_${scopedKey}` : `sub_wpay_${subId}`,
      metadata: {
        planId: plan.id,
        planCode: plan.code,
        planName: plan.name,
        description: `Abonnement ${plan.name}`,
      },
      ipAddress: params.ipAddress,
      deviceInfo: params.deviceInfo,
      requestId: params.requestId,
      smsProvider: params.smsProvider,
    });

    const { subscription, duplicate } = await createActivatedSubscription(env, {
      subId,
      userId: params.userId,
      plan,
      autoRenew,
      paymentMethod: 'wallet',
      pricePaid: plan.price_amount,
      ledgerEntryId: debitResult.ledger.entry.id,
      paymentTransactionId: null,
      clientIdempotencyKey: scopedKey,
    });

    await recordSecurityEvent(env.DB, {
      userId: params.userId,
      eventType: 'subscription_activated',
      ipAddress: params.ipAddress,
      deviceInfo: params.deviceInfo,
      details: {
        subscriptionId: subscription.id,
        planId: plan.id,
        method: 'wallet',
        amount: plan.price_amount,
        ledgerEntryId: debitResult.ledger.entry.id,
      },
    });

    return {
      activated: true,
      idempotentReplay: duplicate || debitResult.ledger.duplicate,
      subscription,
      balanceAfter: debitResult.ledger.balanceAfter,
    };
  }

  // 3. Cas paiement direct Mobile Money / Carte via l'agrégateur -> activation immédiate dès webhook signé
  const method: TopupPaymentMethod = params.paymentMethod;
  const countryCode = (userRow?.country_code || env.DEFAULT_COUNTRY || 'BF').toUpperCase();
  const countryMethods = paymentMethodsMap[countryCode] ?? paymentMethodsMap.BF;
  const methodConfig = countryMethods?.[method];

  if (!methodConfig || !methodConfig.enabled) {
    throw new AppError(
      403,
      'PAYMENT_METHOD_DISABLED',
      `Le moyen de paiement « ${method === 'mobile_money' ? 'Mobile Money' : 'Carte bancaire'} » est désactivé pour votre pays.`,
    );
  }

  const wallet = await ensureUserWallet(env, params.userId);
  const customerPhone =
    method === 'mobile_money' ? normalizePhone(params.phone ?? userRow?.phone) : null;
  const { feeAmount, totalCharged } = calculateTopupFee(plan.price_amount, methodConfig.feePercent);
  const txId = `pay_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`;

  let initiated;
  try {
    initiated = await params.aggregator.initiateTopup({
      transactionId: txId,
      userId: params.userId,
      method,
      amount: plan.price_amount,
      feeAmount,
      totalCharged,
      currency: plan.currency,
      countryCode,
      customerPhone,
    });
  } catch (err) {
    const logger = new Logger(
      env.APP_NAME || 'NRISA',
      env.ENVIRONMENT || 'development',
      params.requestId,
      env.ALERT_WEBHOOK_URL,
    );
    logger.error('Échec d’initiation paiement direct abonnement', {
      transactionId: txId,
      userId: params.userId,
      planId: plan.id,
      reason: err instanceof Error ? err.message.slice(0, 200) : 'unknown',
    });
    throw new AppError(
      502,
      'PAYMENT_AGGREGATOR_UNAVAILABLE',
      'L’agrégateur de paiement est temporairement indisponible. Aucun montant n’a été débité.',
    );
  }

  const expiresAt = formatSqlDate(new Date(Date.now() + initiated.expiresInSeconds * 1000));
  const metadataJson = JSON.stringify({
    planId: plan.id,
    planCode: plan.code,
    planName: plan.name,
    autoRenew,
  });

  await env.DB.prepare(
    `INSERT INTO payment_transactions (
       id, user_id, wallet_id, purpose, payment_method, provider_name, provider_reference,
       country_code, currency, amount, fee_amount, total_charged, customer_phone,
       checkout_url, instructions, status, client_idempotency_key, metadata_json, expires_at
     )
     VALUES (?, ?, ?, 'subscription_payment', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?, ?)`,
  )
    .bind(
      txId,
      params.userId,
      wallet.id,
      method,
      initiated.providerName,
      initiated.providerReference,
      countryCode,
      plan.currency,
      plan.price_amount,
      feeAmount,
      totalCharged,
      customerPhone,
      initiated.checkoutUrl,
      initiated.instructions,
      scopedKey,
      metadataJson,
      expiresAt,
    )
    .run();

  const createdTx = await env.DB.prepare('SELECT * FROM payment_transactions WHERE id = ? LIMIT 1')
    .bind(txId)
    .first<SubPaymentTxRow>();

  return {
    activated: false,
    idempotentReplay: false,
    paymentTransaction: formatSubscriptionPaymentTx(createdTx!),
  };
}

/**
 * Active immédiatement l'abonnement à réception d'un webhook payment.succeeded sur une transaction subscription_payment.
 * 100 % idempotent (index UNIQUE sur subscriptions.payment_transaction_id).
 */
export async function activateSubscriptionFromPaymentWebhook(
  env: EnvBindings,
  tx: {
    id: string;
    user_id: string;
    payment_method: string;
    amount: number;
    metadata_json?: string | null;
  },
): Promise<{ subscription: UserSubscriptionRecord; duplicate: boolean }> {
  const existing = await env.DB.prepare(
    'SELECT id FROM subscriptions WHERE payment_transaction_id = ? LIMIT 1',
  )
    .bind(tx.id)
    .first<{ id: string }>();

  if (existing) {
    const joined = await fetchJoinedSubscriptionById(env.DB, existing.id);
    return { subscription: joined!, duplicate: true };
  }

  const meta = parseJsonObject(tx.metadata_json);
  const planId = typeof meta.planId === 'string' ? meta.planId : '';
  const autoRenew = meta.autoRenew === true;

  const plan = await env.DB.prepare('SELECT * FROM plans WHERE id = ? LIMIT 1')
    .bind(planId)
    .first<PlanRow>();

  if (!plan) {
    throw new AppError(404, 'PLAN_NOT_FOUND', 'Formule associée à la transaction introuvable.');
  }

  const subId = `sub_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`;
  const { subscription, duplicate } = await createActivatedSubscription(env, {
    subId,
    userId: tx.user_id,
    plan,
    autoRenew,
    paymentMethod: tx.payment_method,
    pricePaid: tx.amount,
    ledgerEntryId: null,
    paymentTransactionId: tx.id,
    clientIdempotencyKey: null,
  });

  if (!duplicate) {
    await recordSecurityEvent(env.DB, {
      userId: tx.user_id,
      eventType: 'subscription_activated',
      ipAddress: null,
      deviceInfo: null,
      details: {
        subscriptionId: subscription.id,
        planId: plan.id,
        method: tx.payment_method,
        paymentTransactionId: tx.id,
        amount: tx.amount,
      },
    });
  }

  return { subscription, duplicate };
}

export async function getUserSubscriptionsOverview(
  env: EnvBindings,
  userId: string,
  nowMs: number = Date.now(),
): Promise<{
  hasActiveAccess: boolean;
  inGracePeriod: boolean;
  activeSubscription: UserSubscriptionRecord | null;
  latestExpiredSubscription: UserSubscriptionRecord | null;
  subscriptions: UserSubscriptionRecord[];
  pendingPayments: SubscriptionPaymentTxRecord[];
}> {
  const [subsRes, pendingTxRes] = await Promise.all([
    env.DB.prepare(
      `SELECT
         s.*,
         p.code AS plan_code,
         p.name AS plan_name,
         p.billing_period,
         p.category_filter
       FROM subscriptions s
       LEFT JOIN plans p ON p.id = s.plan_id
       WHERE s.user_id = ?
       ORDER BY
         CASE s.status WHEN 'active' THEN 0 WHEN 'grace_period' THEN 1 ELSE 2 END ASC,
         s.ends_at DESC,
         s.created_at DESC`,
    )
      .bind(userId)
      .all<SubscriptionJoinRow>(),
    env.DB.prepare(
      `SELECT * FROM payment_transactions
       WHERE user_id = ? AND purpose = 'subscription_payment' AND status = 'pending'
       ORDER BY created_at DESC
       LIMIT 10`,
    )
      .bind(userId)
      .all<SubPaymentTxRow>(),
  ]);

  const subscriptions = subsRes.results.map((row) => formatSubscription(row, nowMs));
  const activeSubscription =
    subscriptions.find((s) => s.status === 'active' || s.status === 'grace_period') ?? null;
  const latestExpiredSubscription =
    activeSubscription === null
      ? (subscriptions.find((s) => s.status === 'expired') ?? null)
      : null;

  return {
    hasActiveAccess: activeSubscription !== null,
    inGracePeriod: activeSubscription?.status === 'grace_period',
    activeSubscription,
    latestExpiredSubscription,
    subscriptions,
    pendingPayments: pendingTxRes.results.map(formatSubscriptionPaymentTx),
  };
}

export async function updateSubscriptionAutoRenew(
  env: EnvBindings,
  userId: string,
  subscriptionId: string,
  autoRenew: boolean,
): Promise<{ subscription: UserSubscriptionRecord }> {
  const existing = await env.DB.prepare(
    'SELECT id, status FROM subscriptions WHERE id = ? AND user_id = ? LIMIT 1',
  )
    .bind(subscriptionId, userId)
    .first<{ id: string; status: string }>();

  if (!existing) {
    throw new AppError(404, 'SUBSCRIPTION_NOT_FOUND', 'Abonnement introuvable.');
  }
  if (existing.status !== 'active' && existing.status !== 'grace_period') {
    throw new AppError(
      409,
      'SUBSCRIPTION_NOT_ACTIVE',
      'Impossible de modifier le renouvellement automatique sur un abonnement expiré ou annulé.',
    );
  }

  await env.DB.prepare(
    `UPDATE subscriptions
     SET auto_renew = ?,
         updated_at = datetime('now')
     WHERE id = ? AND user_id = ?`,
  )
    .bind(autoRenew ? 1 : 0, subscriptionId, userId)
    .run();

  const updated = await fetchJoinedSubscriptionById(env.DB, subscriptionId);
  return { subscription: updated! };
}
