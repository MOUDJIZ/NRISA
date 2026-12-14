import type { EnvBindings } from '../types/env';
import { AppError } from './errors';
import { appendLedgerEntry, computeWalletBalance, getWalletByUserId } from './ledger';
import { Logger } from './logger';
import { revokeSubscriptionTemporaryLinks } from './reader-links';
import { recordSecurityEvent } from './security-alerts';
import { getManualMoneyPolicy } from './payment-providers';
import {
  getSetting,
  type SalesRulesSetting,
  type SubscriptionsRulesSetting,
} from './settings';
import type { SmsProvider } from './sms';
import { executeProtectedWalletDebit } from './wallet-security';
import {
  fetchJoinedSubscriptionById,
  formatSubscription,
  type SubscriptionJoinRow,
  type SubscriptionStatus,
  type UserSubscriptionRecord,
} from './subscriptions';

export interface SubscriptionLifecycleReport {
  ranAt: string;
  processed: number;
  remindersSent: number;
  renewed: number;
  movedToGrace: number;
  renewalFailed: number;
  expired: number;
  unchanged: number;
  errors: Array<{ subscriptionId: string; code: string }>;
}

export type SubscriptionAccessReason =
  | 'ACTIVE'
  | 'GRACE_PERIOD'
  | 'NO_SUBSCRIPTION'
  | 'SUBSCRIPTION_EXPIRED'
  | 'CATEGORY_NOT_COVERED'
  | 'DIGITAL_SALES_DISABLED';

export interface SubscriptionAccessCheckResult {
  hasAccess: boolean;
  inGracePeriod: boolean;
  status: SubscriptionStatus | 'none';
  reason: SubscriptionAccessReason;
  daysRemaining: number;
  endsAt: string | null;
  graceEndsAt: string | null;
  subscription: UserSubscriptionRecord | null;
}

interface LifecycleCandidateRow extends SubscriptionJoinRow {
  plan_duration_days: number | null;
  plan_price_amount: number | null;
  plan_currency: string | null;
  plan_is_active: number | null;
  user_phone: string | null;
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

function formatRenewalFailureFr(code: string): string {
  switch (code) {
    case 'INSUFFICIENT_BALANCE':
      return 'solde du portefeuille insuffisant';
    case 'WALLET_FROZEN':
      return 'portefeuille temporairement gelé';
    case 'PLAN_INACTIVE':
      return 'formule désactivée';
    case 'DIGITAL_SALES_DISABLED':
      return 'abonnements numériques temporairement suspendus';
    default:
      return 'échec du débit automatique';
  }
}

async function notifyUser(
  env: EnvBindings,
  params: {
    userId: string;
    phone: string | null;
    title: string;
    body: string;
    smsBody?: string;
    smsProvider?: SmsProvider;
  },
): Promise<void> {
  await env.DB.prepare(
    `INSERT INTO notifications (id, user_id, channel, title, body)
     VALUES (?, ?, 'in_app', ?, ?)`,
  )
    .bind(
      `notif_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`,
      params.userId,
      params.title,
      params.body,
    )
    .run();

  if (params.smsProvider && params.phone) {
    try {
      await params.smsProvider.send({
        to: params.phone,
        body: params.smsBody ?? `${params.title} : ${params.body}`,
        purpose: 'notification',
      });
    } catch {
      // Ne jamais bloquer le cycle de vie d'un abonnement sur une erreur SMS transitoire
    }
  }
}

type SingleProcessOutcome =
  | { action: 'unchanged' }
  | { action: 'reminder_sent' }
  | { action: 'renewed' }
  | { action: 'moved_to_grace'; errorCode: string }
  | { action: 'renewal_failed'; errorCode: string }
  | { action: 'expired'; errorCode?: string };

async function expireSubscriptionAndCutAccess(
  env: EnvBindings,
  row: LifecycleCandidateRow,
  nowSql: string,
  failureCode: string | null,
  smsProvider?: SmsProvider,
): Promise<SingleProcessOutcome> {
  if (failureCode) {
    await env.DB.prepare(
      `UPDATE subscriptions
       SET status = 'expired',
           renewal_attempts = renewal_attempts + 1,
           last_renewal_attempt_at = ?,
           last_renewal_error = ?,
           revoked_at = COALESCE(revoked_at, ?),
           updated_at = ?
       WHERE id = ? AND status IN ('active', 'grace_period')`,
    )
      .bind(nowSql, failureCode, nowSql, nowSql, row.id)
      .run();
  } else {
    await env.DB.prepare(
      `UPDATE subscriptions
       SET status = 'expired',
           revoked_at = COALESCE(revoked_at, ?),
           updated_at = ?
       WHERE id = ? AND status IN ('active', 'grace_period')`,
    )
      .bind(nowSql, nowSql, row.id)
      .run();
  }

  await revokeSubscriptionTemporaryLinks(env.DB, row.id, 'subscription_expired');

  const notifClaim = await env.DB.prepare(
    `UPDATE subscriptions
     SET expired_notified_at = ?,
         updated_at = ?
     WHERE id = ? AND expired_notified_at IS NULL`,
  )
    .bind(nowSql, nowSql, row.id)
    .run();

  if ((notifClaim.meta?.changes ?? 0) > 0) {
    const planName = row.plan_name ?? 'Abonnement NRISA';
    const reasonSuffix = failureCode
      ? ` (${formatRenewalFailureFr(failureCode)}).`
      : '.';
    await notifyUser(env, {
      userId: row.user_id,
      phone: row.user_phone,
      title: 'Abonnement expiré — accès suspendu',
      body: `Votre abonnement « ${planName} » a expiré${reasonSuffix} L’accès à la lecture numérique est coupé jusqu’au renouvellement.`,
      smsProvider,
    });

    await recordSecurityEvent(env.DB, {
      userId: row.user_id,
      eventType: 'subscription_expired',
      ipAddress: null,
      deviceInfo: null,
      details: {
        subscriptionId: row.id,
        planId: row.plan_id,
        autoRenew: row.auto_renew === 1,
        lastRenewalError: failureCode ?? row.last_renewal_error,
        revokedAt: nowSql,
      },
    });
  }

  return { action: 'expired', errorCode: failureCode ?? undefined };
}

async function attemptAutomaticWalletRenewal(
  env: EnvBindings,
  row: LifecycleCandidateRow,
  context: {
    nowMs: number;
    nowSql: string;
    endsMs: number;
    subRules: SubscriptionsRulesSetting;
    salesRules: SalesRulesSetting;
    smsProvider?: SmsProvider;
  },
): Promise<{ ok: true } | { ok: false; code: string }> {
  if (!context.salesRules.allowDigital) {
    return { ok: false, code: 'DIGITAL_SALES_DISABLED' };
  }
  if (row.plan_is_active !== 1 || !row.plan_duration_days || !row.plan_price_amount) {
    return { ok: false, code: 'PLAN_INACTIVE' };
  }

  const wallet = await getWalletByUserId(env.DB, row.user_id);
  if (!wallet) {
    return { ok: false, code: 'INSUFFICIENT_BALANCE' };
  }
  if (wallet.status === 'frozen') {
    return { ok: false, code: 'WALLET_FROZEN' };
  }

  const planCurrency = (row.plan_currency || row.currency || 'XOF').toUpperCase();
  const cycleSlug = row.ends_at.replace(/[^0-9]/g, '').slice(0, 14) || String(context.endsMs);
  const idempotencyKey = `sub_renew_${row.id}_${cycleSlug}`;

  let ledgerEntryId: string;
  try {
    const ledgerResult = await appendLedgerEntry(env.DB, {
      walletId: wallet.id,
      entryType: 'payment',
      direction: 'debit',
      amount: row.plan_price_amount,
      currency: planCurrency,
      referenceType: 'subscription_renewal',
      referenceId: row.id,
      idempotencyKey,
      metadata: {
        subscriptionId: row.id,
        planId: row.plan_id,
        planCode: row.plan_code,
        planName: row.plan_name,
        previousEndsAt: row.ends_at,
        autoRenew: true,
        description: `Renouvellement automatique ${row.plan_name ?? 'Abonnement NRISA'}`,
      },
    });
    ledgerEntryId = ledgerResult.entry.id;
  } catch (err) {
    if (err instanceof AppError) {
      return { ok: false, code: err.code };
    }
    return { ok: false, code: 'RENEWAL_DEBIT_FAILED' };
  }

  const baseMs = Math.max(context.endsMs, context.nowMs);
  const newEndsMs = baseMs + row.plan_duration_days * 24 * 3600 * 1000;
  const newGraceEndsMs = newEndsMs + context.subRules.gracePeriodDays * 24 * 3600 * 1000;
  const newEndsAt = formatSqlDate(new Date(newEndsMs));
  const newGraceEndsAt = formatSqlDate(new Date(newGraceEndsMs));

  const updateRes = await env.DB.prepare(
    `UPDATE subscriptions
     SET status = 'active',
         payment_method = 'wallet',
         price_paid = ?,
         currency = ?,
         ends_at = ?,
         grace_ends_at = ?,
         ledger_entry_id = ?,
         renewed_count = renewed_count + 1,
         last_renewed_at = ?,
         renewal_attempts = 0,
         last_renewal_attempt_at = ?,
         last_renewal_error = NULL,
         last_reminder_sent_at = NULL,
         grace_notified_at = NULL,
         expired_notified_at = NULL,
         revoked_at = NULL,
         updated_at = ?
     WHERE id = ? AND ends_at = ?`,
  )
    .bind(
      row.plan_price_amount,
      planCurrency,
      newEndsAt,
      newGraceEndsAt,
      ledgerEntryId,
      context.nowSql,
      context.nowSql,
      context.nowSql,
      row.id,
      row.ends_at,
    )
    .run();

  if ((updateRes.meta?.changes ?? 0) > 0) {
    const planName = row.plan_name ?? 'Abonnement NRISA';
    await notifyUser(env, {
      userId: row.user_id,
      phone: row.user_phone,
      title: 'Abonnement renouvelé automatiquement',
      body: `Votre formule « ${planName} » a été renouvelée (${row.plan_price_amount} ${planCurrency} prélevés sur votre portefeuille). Accès valide jusqu’au ${newEndsAt.slice(0, 10)}.`,
      smsProvider: context.smsProvider,
    });

    await recordSecurityEvent(env.DB, {
      userId: row.user_id,
      eventType: 'subscription_auto_renewed',
      ipAddress: null,
      deviceInfo: null,
      details: {
        subscriptionId: row.id,
        planId: row.plan_id,
        amount: row.plan_price_amount,
        currency: planCurrency,
        ledgerEntryId,
        previousEndsAt: row.ends_at,
        newEndsAt,
      },
    });
  }

  return { ok: true };
}

async function processSingleSubscriptionLifecycle(
  env: EnvBindings,
  row: LifecycleCandidateRow,
  context: {
    nowMs: number;
    nowSql: string;
    subRules: SubscriptionsRulesSetting;
    salesRules: SalesRulesSetting;
    smsProvider?: SmsProvider;
    sendReminders: boolean;
  },
): Promise<SingleProcessOutcome> {
  const endsMs = parseSqlUtcMs(row.ends_at);
  const graceEndsMs = row.grace_ends_at
    ? parseSqlUtcMs(row.grace_ends_at)
    : endsMs + context.subRules.gracePeriodDays * 24 * 3600 * 1000;

  // 1. Abonnement actif non échu -> vérifier la fenêtre de rappel avant échéance
  if (row.status === 'active' && endsMs > context.nowMs) {
    const reminderWindowMs = context.subRules.reminderDaysBefore * 24 * 3600 * 1000;
    if (
      context.sendReminders &&
      reminderWindowMs > 0 &&
      endsMs - context.nowMs <= reminderWindowMs &&
      !row.last_reminder_sent_at
    ) {
      const claim = await env.DB.prepare(
        `UPDATE subscriptions
         SET last_reminder_sent_at = ?,
             updated_at = ?
         WHERE id = ? AND status = 'active' AND last_reminder_sent_at IS NULL`,
      )
        .bind(context.nowSql, context.nowSql, row.id)
        .run();

      if ((claim.meta?.changes ?? 0) > 0) {
        const daysLeft = Math.max(1, Math.ceil((endsMs - context.nowMs) / (24 * 3600 * 1000)));
        const planName = row.plan_name ?? 'Abonnement NRISA';
        const endDateStr = row.ends_at.slice(0, 10);
        const isPaidAutoRenew =
          row.auto_renew === 1 &&
          (row.plan_price_amount ?? 0) > 0 &&
          row.billing_period !== 'trial';

        let body: string;
        if (isPaidAutoRenew) {
          const price = row.plan_price_amount ?? row.price_paid;
          const currency = (row.plan_currency || row.currency || 'XOF').toUpperCase();
          const wallet = await getWalletByUserId(env.DB, row.user_id);
          const balance = wallet ? (await computeWalletBalance(env.DB, wallet.id)).balance : 0;

          if (balance >= price) {
            body = `Votre formule « ${planName} » arrive à échéance dans ${daysLeft} jour(s) (le ${endDateStr}). Un renouvellement automatique de ${price} ${currency} sera prélevé sur votre portefeuille.`;
          } else {
            body = `Votre formule « ${planName} » arrive à échéance dans ${daysLeft} jour(s) (le ${endDateStr}). Solde portefeuille insuffisant pour le renouvellement automatique (${price} ${currency}) : pensez à recharger votre portefeuille.`;
          }
        } else {
          body = `Votre formule « ${planName} » expire dans ${daysLeft} jour(s) (le ${endDateStr}). Renouvelez votre abonnement pour ne pas perdre l’accès à la lecture numérique.`;
        }

        await notifyUser(env, {
          userId: row.user_id,
          phone: row.user_phone,
          title: 'Rappel d’échéance d’abonnement',
          body,
          smsProvider: context.smsProvider,
        });

        await recordSecurityEvent(env.DB, {
          userId: row.user_id,
          eventType: 'subscription_expiry_reminder_sent',
          ipAddress: null,
          deviceInfo: null,
          details: {
            subscriptionId: row.id,
            planId: row.plan_id,
            daysLeft,
            endsAt: row.ends_at,
            autoRenew: row.auto_renew === 1,
          },
        });

        return { action: 'reminder_sent' };
      }
    }
    return { action: 'unchanged' };
  }

  // 2. Abonnement échu (status='active' & endsMs <= nowMs) ou en délai de grâce (status='grace_period')
  const isPaidRenewablePlan =
    row.auto_renew === 1 &&
    (row.plan_price_amount ?? 0) > 0 &&
    row.billing_period !== 'trial';

  const shouldAttemptAutoRenew =
    isPaidRenewablePlan &&
    (row.status === 'active' || (row.status === 'grace_period' && graceEndsMs > context.nowMs));

  if (shouldAttemptAutoRenew) {
    const renewResult = await attemptAutomaticWalletRenewal(env, row, {
      nowMs: context.nowMs,
      nowSql: context.nowSql,
      endsMs,
      subRules: context.subRules,
      salesRules: context.salesRules,
      smsProvider: context.smsProvider,
    });

    if (renewResult.ok) {
      return { action: 'renewed' };
    }

    // Échec du renouvellement automatique -> délai de grâce si encore dans la fenêtre, sinon coupure immédiate
    if (graceEndsMs > context.nowMs) {
      const graceEndsAtSql = formatSqlDate(new Date(graceEndsMs));
      const wasActive = row.status === 'active';

      await env.DB.prepare(
        `UPDATE subscriptions
         SET status = 'grace_period',
             grace_ends_at = ?,
             renewal_attempts = renewal_attempts + 1,
             last_renewal_attempt_at = ?,
             last_renewal_error = ?,
             updated_at = ?
         WHERE id = ? AND status IN ('active', 'grace_period')`,
      )
        .bind(graceEndsAtSql, context.nowSql, renewResult.code, context.nowSql, row.id)
        .run();

      const graceClaim = await env.DB.prepare(
        `UPDATE subscriptions
         SET grace_notified_at = ?,
             updated_at = ?
         WHERE id = ? AND grace_notified_at IS NULL`,
      )
        .bind(context.nowSql, context.nowSql, row.id)
        .run();

      if ((graceClaim.meta?.changes ?? 0) > 0) {
        const planName = row.plan_name ?? 'Abonnement NRISA';
        const reasonFr = formatRenewalFailureFr(renewResult.code);
        await notifyUser(env, {
          userId: row.user_id,
          phone: row.user_phone,
          title: 'Renouvellement en échec — délai de grâce activé',
          body: `Le renouvellement automatique de « ${planName} » a échoué (${reasonFr}). Vous bénéficiez d’un délai de grâce jusqu’au ${graceEndsAtSql.slice(0, 10)} avant la coupure d’accès. Rechargez votre portefeuille pour régulariser.`,
          smsProvider: context.smsProvider,
        });

        await recordSecurityEvent(env.DB, {
          userId: row.user_id,
          eventType: 'subscription_grace_period_started',
          ipAddress: null,
          deviceInfo: null,
          details: {
            subscriptionId: row.id,
            planId: row.plan_id,
            reason: renewResult.code,
            graceEndsAt: graceEndsAtSql,
          },
        });
      } else {
        await recordSecurityEvent(env.DB, {
          userId: row.user_id,
          eventType: 'subscription_renewal_failed',
          ipAddress: null,
          deviceInfo: null,
          details: {
            subscriptionId: row.id,
            planId: row.plan_id,
            reason: renewResult.code,
            attempt: (row.renewal_attempts ?? 0) + 1,
          },
        });
      }

      return {
        action: wasActive ? 'moved_to_grace' : 'renewal_failed',
        errorCode: renewResult.code,
      };
    }

    // Délai de grâce dépassé ou égal à 0 -> coupure immédiate de l'accès
    return expireSubscriptionAndCutAccess(
      env,
      row,
      context.nowSql,
      renewResult.code,
      context.smsProvider,
    );
  }

  // 3. Pas de tentative de renouvellement automatique :
  //    - si déjà en délai de grâce encore valide (ex. utilisateur a coupé auto_renew pendant la grâce), attendre graceEndsMs
  if (row.status === 'grace_period' && graceEndsMs > context.nowMs) {
    return { action: 'unchanged' };
  }

  //    - sinon (échéance atteinte avec auto_renew = false / essai gratuit, ou fin de grâce atteinte) -> coupure immédiate
  return expireSubscriptionAndCutAccess(env, row, context.nowSql, null, context.smsProvider);
}

/**
 * Exécute le moteur complet de cycle de vie des abonnements :
 * - Rappels avant échéance (`subscriptions.rules.reminderDaysBefore`)
 * - Renouvellement automatique idempotent depuis le portefeuille (`auto_renew = 1`)
 * - Entrée en délai de grâce en cas d'échec (`subscriptions.rules.gracePeriodDays`)
 * - Coupure immédiate de l'accès à expiration / fin du délai de grâce (`status = 'expired'`)
 */
export async function runSubscriptionsLifecycleJob(
  env: EnvBindings,
  options: {
    nowMs?: number;
    userId?: string;
    smsProvider?: SmsProvider;
    sendReminders?: boolean;
  } = {},
): Promise<SubscriptionLifecycleReport> {
  const nowMs = options.nowMs ?? Date.now();
  const nowSql = formatSqlDate(new Date(nowMs));
  const sendReminders = options.sendReminders ?? true;

  const [subRules, salesRules, manualPolicy] = await Promise.all([
    getSetting(env, 'subscriptions.rules'),
    getSetting(env, 'sales.rules'),
    getManualMoneyPolicy(env),
  ]);

  const sql = options.userId
    ? `SELECT
         s.*,
         p.code AS plan_code,
         p.name AS plan_name,
         p.billing_period,
         p.category_filter,
         p.duration_days AS plan_duration_days,
         p.price_amount AS plan_price_amount,
         p.currency AS plan_currency,
         p.is_active AS plan_is_active,
         u.phone AS user_phone
       FROM subscriptions s
       LEFT JOIN plans p ON p.id = s.plan_id
       LEFT JOIN users u ON u.id = s.user_id
       WHERE s.user_id = ? AND s.status IN ('active', 'grace_period')
       ORDER BY s.ends_at ASC`
    : `SELECT
         s.*,
         p.code AS plan_code,
         p.name AS plan_name,
         p.billing_period,
         p.category_filter,
         p.duration_days AS plan_duration_days,
         p.price_amount AS plan_price_amount,
         p.currency AS plan_currency,
         p.is_active AS plan_is_active,
         u.phone AS user_phone
       FROM subscriptions s
       LEFT JOIN plans p ON p.id = s.plan_id
       LEFT JOIN users u ON u.id = s.user_id
       WHERE s.status IN ('active', 'grace_period')
       ORDER BY s.ends_at ASC`;

  const stmt = env.DB.prepare(sql);
  const candidatesRes = options.userId
    ? await stmt.bind(options.userId).all<LifecycleCandidateRow>()
    : await stmt.all<LifecycleCandidateRow>();

  const report: SubscriptionLifecycleReport = {
    ranAt: new Date(nowMs).toISOString(),
    processed: candidatesRes.results.length,
    remindersSent: 0,
    renewed: 0,
    movedToGrace: 0,
    renewalFailed: 0,
    expired: 0,
    unchanged: 0,
    errors: [],
  };

  for (const row of candidatesRes.results) {
    try {
      const effectiveRow = manualPolicy.disableAutoRenewSubscriptions
        ? { ...row, auto_renew: 0 }
        : row;
      const outcome = await processSingleSubscriptionLifecycle(env, effectiveRow, {
        nowMs,
        nowSql,
        subRules,
        salesRules,
        smsProvider: options.smsProvider,
        sendReminders,
      });

      switch (outcome.action) {
        case 'reminder_sent':
          report.remindersSent += 1;
          break;
        case 'renewed':
          report.renewed += 1;
          break;
        case 'moved_to_grace':
          report.movedToGrace += 1;
          report.renewalFailed += 1;
          report.errors.push({ subscriptionId: row.id, code: outcome.errorCode });
          break;
        case 'renewal_failed':
          report.renewalFailed += 1;
          report.errors.push({ subscriptionId: row.id, code: outcome.errorCode });
          break;
        case 'expired':
          report.expired += 1;
          if (outcome.errorCode) {
            report.renewalFailed += 1;
            report.errors.push({ subscriptionId: row.id, code: outcome.errorCode });
          }
          break;
        case 'unchanged':
          report.unchanged += 1;
          break;
      }
    } catch (err) {
      const logger = new Logger(
        env.APP_NAME || 'NRISA',
        env.ENVIRONMENT || 'development',
        undefined,
        env.ALERT_WEBHOOK_URL,
      );
      logger.error('Erreur cycle de vie abonnement', {
        subscriptionId: row.id,
        reason: err instanceof Error ? err.message.slice(0, 200) : 'unknown',
      });
      report.errors.push({ subscriptionId: row.id, code: 'INTERNAL_ERROR' });
    }
  }

  return report;
}

/**
 * Vérification temps réel de l'accès lecture d'un utilisateur (après synchronisation synchrone de son cycle de vie).
 * Garantit la coupure immédiate de l'accès dès l'expiration / fin du délai de grâce, sans attendre le Cron.
 */
export async function checkUserSubscriptionAccess(
  env: EnvBindings,
  userId: string,
  options: {
    categorySlug?: string | null;
    documentId?: string | null;
    nowMs?: number;
    smsProvider?: SmsProvider;
  } = {},
): Promise<SubscriptionAccessCheckResult> {
  const nowMs = options.nowMs ?? Date.now();
  await runSubscriptionsLifecycleJob(env, {
    userId,
    nowMs,
    smsProvider: options.smsProvider,
    sendReminders: true,
  });

  const salesRules = await getSetting(env, 'sales.rules');
  if (!salesRules.allowDigital) {
    return {
      hasAccess: false,
      inGracePeriod: false,
      status: 'none',
      reason: 'DIGITAL_SALES_DISABLED',
      daysRemaining: 0,
      endsAt: null,
      graceEndsAt: null,
      subscription: null,
    };
  }

  let requiredCategory = options.categorySlug?.trim() || null;
  if (!requiredCategory && options.documentId) {
    const docRow = await env.DB.prepare(
      `SELECT c.slug AS category_slug
       FROM documents d
       LEFT JOIN categories c ON c.id = d.category_id
       WHERE d.id = ?
       LIMIT 1`,
    )
      .bind(options.documentId.trim())
      .first<{ category_slug: string | null }>();
    requiredCategory = docRow?.category_slug ?? null;
  }

  const subsRes = await env.DB.prepare(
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
       CASE s.status WHEN 'active' THEN 0 WHEN 'grace_period' THEN 1 WHEN 'expired' THEN 2 ELSE 3 END ASC,
       s.ends_at DESC`,
  )
    .bind(userId)
    .all<SubscriptionJoinRow>();

  const subs = subsRes.results.map((r) => formatSubscription(r, nowMs));
  const validSubs = subs.filter((s) => {
    if (s.status === 'active') return parseSqlUtcMs(s.endsAt) > nowMs;
    if (s.status === 'grace_period') return parseSqlUtcMs(s.graceEndsAt) > nowMs;
    return false;
  });

  if (validSubs.length === 0) {
    const latestExpired = subs.find((s) => s.status === 'expired') ?? null;
    return {
      hasAccess: false,
      inGracePeriod: false,
      status: latestExpired ? 'expired' : 'none',
      reason: latestExpired ? 'SUBSCRIPTION_EXPIRED' : 'NO_SUBSCRIPTION',
      daysRemaining: 0,
      endsAt: latestExpired?.endsAt ?? null,
      graceEndsAt: latestExpired?.graceEndsAt ?? null,
      subscription: latestExpired,
    };
  }

  const matchingSub = requiredCategory
    ? validSubs.find(
        (s) =>
          !s.categoryFilter ||
          s.categoryFilter.trim().toLowerCase() === requiredCategory!.toLowerCase(),
      ) ?? null
    : validSubs[0]!;

  if (!matchingSub) {
    const fallbackSub = validSubs[0]!;
    return {
      hasAccess: false,
      inGracePeriod: fallbackSub.status === 'grace_period',
      status: fallbackSub.status,
      reason: 'CATEGORY_NOT_COVERED',
      daysRemaining: fallbackSub.daysRemaining,
      endsAt: fallbackSub.endsAt,
      graceEndsAt: fallbackSub.graceEndsAt,
      subscription: fallbackSub,
    };
  }

  const inGrace = matchingSub.status === 'grace_period';
  return {
    hasAccess: true,
    inGracePeriod: inGrace,
    status: matchingSub.status,
    reason: inGrace ? 'GRACE_PERIOD' : 'ACTIVE',
    daysRemaining: matchingSub.daysRemaining,
    endsAt: matchingSub.endsAt,
    graceEndsAt: matchingSub.graceEndsAt,
    subscription: matchingSub,
  };
}

/**
 * Garde d'accès lecture stricte (utilisée par le lecteur intégré et les liens temporaires R2).
 * Lève 403 dès que l'abonnement est absent, expiré ou hors catégorie.
 */
export async function assertActiveReadingAccess(
  env: EnvBindings,
  userId: string,
  options: {
    categorySlug?: string | null;
    documentId?: string | null;
    nowMs?: number;
    smsProvider?: SmsProvider;
  } = {},
): Promise<SubscriptionAccessCheckResult> {
  const result = await checkUserSubscriptionAccess(env, userId, options);
  if (!result.hasAccess) {
    const messageByReason: Record<SubscriptionAccessReason, string> = {
      ACTIVE: '',
      GRACE_PERIOD: '',
      DIGITAL_SALES_DISABLED: 'La lecture numérique par abonnement est temporairement désactivée.',
      NO_SUBSCRIPTION: 'Un abonnement numérique actif est requis pour lire ce document.',
      SUBSCRIPTION_EXPIRED:
        'Votre abonnement a expiré et votre accès a été coupé. Renouvelez votre formule pour reprendre la lecture.',
      CATEGORY_NOT_COVERED:
        'Votre abonnement actuel ne couvre pas la catégorie de ce document.',
    };
    throw new AppError(403, result.reason, messageByReason[result.reason]);
  }
  return result;
}

/**
 * Permet à un abonné (en délai de grâce, actif ou récemment expiré) de régulariser / renouveler
 * immédiatement sa formule depuis son portefeuille avec vérification du code PIN.
 */
export async function renewSubscriptionNowWithWallet(
  env: EnvBindings,
  params: {
    userId: string;
    subscriptionId: string;
    pin: string;
    clientIdempotencyKey?: string;
    ipAddress: string | null;
    deviceInfo: string | null;
    requestId?: string;
    smsProvider?: SmsProvider;
  },
): Promise<{
  subscription: UserSubscriptionRecord;
  balanceAfter: number;
  idempotentReplay: boolean;
}> {
  const [salesRules, subRules] = await Promise.all([
    getSetting(env, 'sales.rules'),
    getSetting(env, 'subscriptions.rules'),
  ]);

  if (!salesRules.allowDigital) {
    throw new AppError(
      403,
      'DIGITAL_SALES_DISABLED',
      'Les abonnements aux documents numériques sont temporairement désactivés.',
    );
  }

  const row = await env.DB.prepare(
    `SELECT
       s.*,
       p.code AS plan_code,
       p.name AS plan_name,
       p.billing_period,
       p.category_filter,
       p.duration_days AS plan_duration_days,
       p.price_amount AS plan_price_amount,
       p.currency AS plan_currency,
       p.is_active AS plan_is_active,
       u.phone AS user_phone
     FROM subscriptions s
     LEFT JOIN plans p ON p.id = s.plan_id
     LEFT JOIN users u ON u.id = s.user_id
     WHERE s.id = ? AND s.user_id = ?
     LIMIT 1`,
  )
    .bind(params.subscriptionId, params.userId)
    .first<LifecycleCandidateRow>();

  if (!row) {
    throw new AppError(404, 'SUBSCRIPTION_NOT_FOUND', 'Abonnement introuvable.');
  }
  if (row.status === 'cancelled') {
    throw new AppError(
      409,
      'SUBSCRIPTION_CANCELLED',
      'Cet abonnement est annulé. Souscrivez une nouvelle formule.',
    );
  }
  if (row.plan_is_active !== 1 || !row.plan_duration_days || !row.plan_price_amount) {
    throw new AppError(
      400,
      'PLAN_INACTIVE',
      'La formule associée à cet abonnement n’est plus renouvelable.',
    );
  }
  if (row.billing_period === 'trial' || row.plan_price_amount <= 0) {
    throw new AppError(
      400,
      'TRIAL_NOT_RENEWABLE',
      'Un essai gratuit ne peut pas être renouvelé. Choisissez une formule payante.',
    );
  }

  const nowMs = Date.now();
  const nowSql = formatSqlDate(new Date(nowMs));
  const rawKey = params.clientIdempotencyKey?.trim();
  const idempotencyKey = rawKey
    ? `sub_manrenew_${params.userId}:${rawKey}`
    : `sub_manrenew_${row.id}_${nowMs}`;

  const debitResult = await executeProtectedWalletDebit(env, {
    userId: params.userId,
    amount: row.plan_price_amount,
    pin: params.pin,
    entryType: 'payment',
    referenceType: 'subscription_renewal',
    referenceId: row.id,
    idempotencyKey,
    metadata: {
      subscriptionId: row.id,
      planId: row.plan_id,
      planCode: row.plan_code,
      planName: row.plan_name,
      manualRenewal: true,
      description: `Renouvellement ${row.plan_name ?? 'Abonnement NRISA'}`,
    },
    ipAddress: params.ipAddress,
    deviceInfo: params.deviceInfo,
    requestId: params.requestId,
    smsProvider: params.smsProvider,
  });

  if (!debitResult.ledger.duplicate) {
    const oldEndsMs = parseSqlUtcMs(row.ends_at);
    const baseMs = Math.max(oldEndsMs, nowMs);
    const newEndsMs = baseMs + row.plan_duration_days * 24 * 3600 * 1000;
    const newGraceEndsMs = newEndsMs + subRules.gracePeriodDays * 24 * 3600 * 1000;
    const newEndsAt = formatSqlDate(new Date(newEndsMs));
    const newGraceEndsAt = formatSqlDate(new Date(newGraceEndsMs));
    const currency = (row.plan_currency || row.currency || 'XOF').toUpperCase();

    await env.DB.prepare(
      `UPDATE subscriptions
       SET status = 'active',
           payment_method = 'wallet',
           price_paid = ?,
           currency = ?,
           ends_at = ?,
           grace_ends_at = ?,
           ledger_entry_id = ?,
           renewed_count = renewed_count + 1,
           last_renewed_at = ?,
           renewal_attempts = 0,
           last_renewal_attempt_at = ?,
           last_renewal_error = NULL,
           last_reminder_sent_at = NULL,
           grace_notified_at = NULL,
           expired_notified_at = NULL,
           revoked_at = NULL,
           updated_at = ?
       WHERE id = ? AND user_id = ?`,
    )
      .bind(
        row.plan_price_amount,
        currency,
        newEndsAt,
        newGraceEndsAt,
        debitResult.ledger.entry.id,
        nowSql,
        nowSql,
        nowSql,
        row.id,
        params.userId,
      )
      .run();

    await notifyUser(env, {
      userId: params.userId,
      phone: row.user_phone,
      title: 'Abonnement renouvelé',
      body: `Votre formule « ${row.plan_name ?? 'Abonnement NRISA'} » est de nouveau active jusqu’au ${newEndsAt.slice(0, 10)}.`,
      smsProvider: params.smsProvider,
    });

    await recordSecurityEvent(env.DB, {
      userId: params.userId,
      eventType: 'subscription_manual_renewed',
      ipAddress: params.ipAddress,
      deviceInfo: params.deviceInfo,
      details: {
        subscriptionId: row.id,
        planId: row.plan_id,
        amount: row.plan_price_amount,
        ledgerEntryId: debitResult.ledger.entry.id,
        newEndsAt,
      },
    });
  }

  const updated = await fetchJoinedSubscriptionById(env.DB, row.id);
  return {
    subscription: updated!,
    balanceAfter: debitResult.ledger.balanceAfter,
    idempotentReplay: debitResult.ledger.duplicate,
  };
}
