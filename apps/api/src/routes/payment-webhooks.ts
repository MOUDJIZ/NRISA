import { Hono, type Context } from 'hono';
import type { AppContext } from '../types/env';
import { AppError } from '../lib/errors';
import { Logger } from '../lib/logger';
import { appendLedgerEntry } from '../lib/ledger';
import {
  cancelPendingOrderFromPaymentFailure,
  confirmOrderFromPaymentWebhook,
} from '../lib/orders';
import { sha256Hex, verifyPaymentWebhookSignature } from '../lib/payment-aggregator';
import { parseAndVerifyProviderWebhook } from '../lib/payment-adapters';
import {
  getManualMoneyPolicy,
  resolveActiveProviderAdapterConfig,
  resolveActiveWebhookSecret,
  type PaymentProviderCode,
} from '../lib/payment-providers';
import { recordSecurityEvent } from '../lib/security-alerts';
import { activateSubscriptionFromPaymentWebhook } from '../lib/subscriptions';

type WebhookEventType =
  | 'payment.succeeded'
  | 'payment.failed'
  | 'payment.cancelled'
  | 'payment.expired';

type WebhookProcessingStatus = 'processed' | 'duplicate' | 'ignored' | 'rejected';

const VALID_WEBHOOK_EVENTS = new Set<WebhookEventType>([
  'payment.succeeded',
  'payment.failed',
  'payment.cancelled',
  'payment.expired',
]);

const TERMINAL_FAILURE_STATUSES = new Set(['failed', 'cancelled', 'expired']);
const REPEATED_FAILURE_ALERT_THRESHOLD = 3;
const MAX_WEBHOOK_RAW_BYTES = 256 * 1024;

interface PaymentTxRow {
  id: string;
  user_id: string;
  wallet_id: string;
  purpose: string;
  payment_method: string;
  provider_name: string;
  provider_reference: string;
  currency: string;
  amount: number;
  fee_amount: number;
  total_charged: number;
  status: string;
  failure_reason: string | null;
  ledger_entry_id: string | null;
  metadata_json?: string | null;
  expires_at: string;
}

function isUniqueConstraintError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err ?? '');
  return /UNIQUE constraint failed/i.test(msg);
}

async function recordWebhookEventIdempotent(
  db: D1Database,
  params: {
    providerName: string;
    providerEventId: string;
    paymentTransactionId: string | null;
    eventType: string;
    signatureValid: 0 | 1;
    payloadSha256: string;
    processingStatus: WebhookProcessingStatus;
  },
): Promise<{ alreadyRecorded: boolean }> {
  const rowId = `whk_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`;
  try {
    const res = await db
      .prepare(
        `INSERT OR IGNORE INTO payment_webhook_events (
           id, provider_name, provider_event_id, payment_transaction_id,
           event_type, signature_valid, payload_sha256, processing_status
         )
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(
        rowId,
        params.providerName,
        params.providerEventId,
        params.paymentTransactionId,
        params.eventType,
        params.signatureValid,
        params.payloadSha256,
        params.processingStatus,
      )
      .run();
    return { alreadyRecorded: (res.meta?.changes ?? 0) === 0 };
  } catch (err) {
    if (isUniqueConstraintError(err)) {
      return { alreadyRecorded: true };
    }
    throw err;
  }
}

const SUPPORTED_WEBHOOK_PROVIDERS = new Set<PaymentProviderCode>([
  'fedapay',
  'paydunya',
  'ligdicash',
  'cinetpay',
  'paystack',
]);

export interface PaymentWebhooksRoutesOptions {
  fetchImpl?: typeof fetch;
}

export function createPaymentWebhooksRoutes(options: PaymentWebhooksRoutesOptions = {}) {
  const routes = new Hono<AppContext>();

  async function processNormalizedWebhookEvent(
    c: Context<AppContext>,
    params: {
      eventId: string;
      eventType: WebhookEventType;
      providerReference: string;
      providerName: string;
      amount: number;
      currency: string;
      failureReason: string | null;
      payloadHash: string;
      ipAddress: string | null;
      userAgent: string | null;
      logger: Logger;
    },
  ) {
    const {
      eventId,
      eventType,
      providerReference,
      providerName,
      amount,
      currency,
      failureReason,
      payloadHash,
      ipAddress,
      userAgent,
      logger,
    } = params;

    // 1. Anti-rejeu strict sur provider_event_id + détection de charge utile falsifiée sur même eventId
    const existingEvent = await c.env.DB.prepare(
      `SELECT id, payment_transaction_id, processing_status, payload_sha256
       FROM payment_webhook_events
       WHERE provider_event_id = ?
       LIMIT 1`,
    )
      .bind(eventId)
      .first<{
        id: string;
        payment_transaction_id: string | null;
        processing_status: string;
        payload_sha256: string;
      }>();

    if (existingEvent) {
      if (existingEvent.payload_sha256 !== payloadHash) {
        await recordSecurityEvent(c.env.DB, {
          userId: null,
          eventType: 'payment_webhook_replay_payload_mismatch',
          ipAddress,
          deviceInfo: userAgent,
          details: {
            eventId,
            providerReference,
            expectedPayloadSha256: existingEvent.payload_sha256,
            receivedPayloadSha256: payloadHash,
          },
        });
        logger.warn('Conflit de charge utile sur un eventId webhook déjà reçu', {
          eventId,
          providerReference,
        });
        throw new AppError(
          409,
          'WEBHOOK_EVENT_CONFLICT',
          'Identifiant d’événement webhook déjà utilisé avec une charge utile différente.',
        );
      }

      return c.json({
        received: true,
        status: 'duplicate',
        eventId,
        transactionId: existingEvent.payment_transaction_id,
      });
    }

    const tx = await c.env.DB.prepare(
      'SELECT * FROM payment_transactions WHERE provider_reference = ? LIMIT 1',
    )
      .bind(providerReference)
      .first<PaymentTxRow>();

    if (!tx) {
      await recordSecurityEvent(c.env.DB, {
        userId: null,
        eventType: 'payment_webhook_unknown_reference',
        ipAddress,
        deviceInfo: userAgent,
        details: { eventId, eventType, providerReference, amount, currency },
      });
      throw new AppError(404, 'PAYMENT_TRANSACTION_NOT_FOUND', 'Transaction introuvable.');
    }

    // 2. Vérification anti-falsification du montant (montant net ou montant total facturé accepté si cohérent) et devise
    const amountMatches = amount === tx.amount || amount === tx.total_charged;
    if (!amountMatches || currency !== tx.currency.toUpperCase()) {
      await recordWebhookEventIdempotent(c.env.DB, {
        providerName,
        providerEventId: eventId,
        paymentTransactionId: tx.id,
        eventType,
        signatureValid: 1,
        payloadSha256: payloadHash,
        processingStatus: 'rejected',
      });
      await recordSecurityEvent(c.env.DB, {
        userId: tx.user_id,
        eventType: 'payment_webhook_amount_mismatch',
        ipAddress,
        deviceInfo: userAgent,
        details: {
          transactionId: tx.id,
          eventId,
          expectedAmount: tx.amount,
          expectedTotalCharged: tx.total_charged,
          receivedAmount: amount,
          expectedCurrency: tx.currency,
          receivedCurrency: currency,
        },
      });
      throw new AppError(
        400,
        'WEBHOOK_AMOUNT_MISMATCH',
        'Montant ou devise du webhook incohérent avec la transaction enregistrée.',
      );
    }

    // 3. Traitement d'un retour de succès (protection anti-double crédit + machine à états stricte)
    if (eventType === 'payment.succeeded') {
      // 3a. Déjà créditée (ex. doublon envoyé par l'agrégateur avec un autre eventId) -> duplicate, aucun double crédit
      if (tx.status === 'succeeded') {
        await recordWebhookEventIdempotent(c.env.DB, {
          providerName,
          providerEventId: eventId,
          paymentTransactionId: tx.id,
          eventType,
          signatureValid: 1,
          payloadSha256: payloadHash,
          processingStatus: 'duplicate',
        });
        await recordSecurityEvent(c.env.DB, {
          userId: tx.user_id,
          eventType: 'payment_webhook_duplicate_credit_prevented',
          ipAddress,
          deviceInfo: userAgent,
          details: {
            transactionId: tx.id,
            eventId,
            providerReference,
            existingLedgerEntryId: tx.ledger_entry_id,
          },
        });
        return c.json({
          received: true,
          status: 'duplicate',
          transactionId: tx.id,
          transactionStatus: 'succeeded',
          ledgerEntryId: tx.ledger_entry_id,
        });
      }

      // 3b. Retour tardif payment.succeeded sur une transaction déjà en état terminal failed/cancelled/expired :
      // ne jamais créditer automatiquement pour éviter un double financement après nouvelle tentative client.
      if (TERMINAL_FAILURE_STATUSES.has(tx.status)) {
        await recordWebhookEventIdempotent(c.env.DB, {
          providerName,
          providerEventId: eventId,
          paymentTransactionId: tx.id,
          eventType,
          signatureValid: 1,
          payloadSha256: payloadHash,
          processingStatus: 'rejected',
        });
        await recordSecurityEvent(c.env.DB, {
          userId: tx.user_id,
          eventType: 'payment_webhook_late_success_conflict',
          ipAddress,
          deviceInfo: userAgent,
          details: {
            transactionId: tx.id,
            eventId,
            providerReference,
            currentStatus: tx.status,
            amount: tx.amount,
            currency: tx.currency,
          },
        });
        await logger.critical(
          'Webhook payment.succeeded tardif reçu sur une transaction déjà en échec/annulée/expirée',
          {
            transactionId: tx.id,
            userId: tx.user_id,
            eventId,
            currentStatus: tx.status,
            amount: tx.amount,
            currency: tx.currency,
          },
        );
        return c.json({
          received: true,
          status: 'rejected',
          reason: 'terminal_status_conflict',
          transactionId: tx.id,
          transactionStatus: tx.status,
        });
      }

      // 3b-bis. Mode validation manuelle Finance activé : on enregistre la confirmation agrégateur
      // sans jamais créditer ni activer automatiquement — la Finance valide manuellement dans l'Admin.
      const manualPolicy = await getManualMoneyPolicy(c.env);
      if (manualPolicy.requireManualPaymentApproval) {
        await c.env.DB.prepare(
          `UPDATE payment_transactions
           SET manual_approval_status = 'awaiting_admin',
               webhook_confirmed_at = COALESCE(webhook_confirmed_at, datetime('now')),
               updated_at = datetime('now')
           WHERE id = ? AND status = 'pending'`,
        )
          .bind(tx.id)
          .run();

        await recordWebhookEventIdempotent(c.env.DB, {
          providerName,
          providerEventId: eventId,
          paymentTransactionId: tx.id,
          eventType,
          signatureValid: 1,
          payloadSha256: payloadHash,
          processingStatus: 'processed',
        });

        await recordSecurityEvent(c.env.DB, {
          userId: tx.user_id,
          eventType: 'payment_webhook_awaiting_manual_approval',
          ipAddress,
          deviceInfo: userAgent,
          details: {
            transactionId: tx.id,
            eventId,
            purpose: tx.purpose,
            amount: tx.amount,
            currency: tx.currency,
          },
        });

        return c.json({
          received: true,
          status: 'awaiting_manual_approval',
          transactionId: tx.id,
          transactionStatus: 'pending',
          manualApprovalStatus: 'awaiting_admin',
        });
      }

      // 3c. Transaction pending : soit paiement direct d'abonnement, soit recharge portefeuille
      if (tx.purpose === 'order_payment') {
        const orderResult = await confirmOrderFromPaymentWebhook(c.env, tx);

        await c.env.DB.prepare(
          `UPDATE payment_transactions
           SET status = 'succeeded',
               failure_reason = NULL,
               completed_at = COALESCE(completed_at, datetime('now')),
               updated_at = datetime('now')
           WHERE id = ? AND status = 'pending'`,
        )
          .bind(tx.id)
          .run();

        const recorded = await recordWebhookEventIdempotent(c.env.DB, {
          providerName,
          providerEventId: eventId,
          paymentTransactionId: tx.id,
          eventType,
          signatureValid: 1,
          payloadSha256: payloadHash,
          processingStatus: orderResult.duplicate ? 'duplicate' : 'processed',
        });

        return c.json({
          received: true,
          status: orderResult.duplicate || recorded.alreadyRecorded ? 'duplicate' : 'processed',
          transactionId: tx.id,
          transactionStatus: 'succeeded',
          orderId: orderResult.order.id,
          orderStatus: orderResult.order.status,
          refundedDueToStock: orderResult.refundedDueToStock,
        });
      }

      if (tx.purpose === 'subscription_payment') {
        const subResult = await activateSubscriptionFromPaymentWebhook(c.env, tx);

        await c.env.DB.prepare(
          `UPDATE payment_transactions
           SET status = 'succeeded',
               failure_reason = NULL,
               completed_at = COALESCE(completed_at, datetime('now')),
               updated_at = datetime('now')
           WHERE id = ? AND status = 'pending'`,
        )
          .bind(tx.id)
          .run();

        const recorded = await recordWebhookEventIdempotent(c.env.DB, {
          providerName,
          providerEventId: eventId,
          paymentTransactionId: tx.id,
          eventType,
          signatureValid: 1,
          payloadSha256: payloadHash,
          processingStatus: subResult.duplicate ? 'duplicate' : 'processed',
        });

        return c.json({
          received: true,
          status: subResult.duplicate || recorded.alreadyRecorded ? 'duplicate' : 'processed',
          transactionId: tx.id,
          transactionStatus: 'succeeded',
          subscriptionId: subResult.subscription.id,
          subscriptionStatus: subResult.subscription.status,
        });
      }

      // Recharge portefeuille : crédit idempotent garanti par contrainte UNIQUE sur ledger_entries.idempotency_key
      const ledgerResult = await appendLedgerEntry(c.env.DB, {
        walletId: tx.wallet_id,
        entryType: 'topup',
        direction: 'credit',
        amount: tx.amount,
        currency: tx.currency,
        referenceType: 'payment_transaction',
        referenceId: tx.id,
        idempotencyKey: `topup_tx_${tx.id}`,
        allowOnFrozenWallet: true,
        metadata: {
          paymentMethod: tx.payment_method,
          providerName: tx.provider_name,
          providerReference: tx.provider_reference,
          feeAmount: tx.fee_amount,
          totalCharged: tx.total_charged,
          webhookEventId: eventId,
        },
      });

      await c.env.DB.prepare(
        `UPDATE payment_transactions
         SET status = 'succeeded',
             ledger_entry_id = COALESCE(ledger_entry_id, ?),
             failure_reason = NULL,
             completed_at = COALESCE(completed_at, datetime('now')),
             updated_at = datetime('now')
         WHERE id = ? AND status = 'pending'`,
      )
        .bind(ledgerResult.entry.id, tx.id)
        .run();

      const recorded = await recordWebhookEventIdempotent(c.env.DB, {
        providerName,
        providerEventId: eventId,
        paymentTransactionId: tx.id,
        eventType,
        signatureValid: 1,
        payloadSha256: payloadHash,
        processingStatus: ledgerResult.duplicate ? 'duplicate' : 'processed',
      });

      if (ledgerResult.duplicate || recorded.alreadyRecorded) {
        await recordSecurityEvent(c.env.DB, {
          userId: tx.user_id,
          eventType: 'payment_webhook_duplicate_credit_prevented',
          ipAddress,
          deviceInfo: userAgent,
          details: {
            transactionId: tx.id,
            eventId,
            providerReference,
            existingLedgerEntryId: ledgerResult.entry.id,
            concurrentRace: true,
          },
        });
        return c.json({
          received: true,
          status: 'duplicate',
          transactionId: tx.id,
          transactionStatus: 'succeeded',
          ledgerEntryId: ledgerResult.entry.id,
          balanceAfter: ledgerResult.balanceAfter,
        });
      }

      await c.env.DB.prepare(
        `INSERT INTO notifications (id, user_id, channel, title, body)
         VALUES (?, ?, 'in_app', ?, ?)`,
      )
        .bind(
          `notif_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`,
          tx.user_id,
          'Recharge portefeuille confirmée',
          `Votre portefeuille a été crédité de ${tx.amount} ${tx.currency}. Nouveau solde : ${ledgerResult.balanceAfter} ${tx.currency}.`,
        )
        .run();

      return c.json({
        received: true,
        status: 'processed',
        transactionId: tx.id,
        transactionStatus: 'succeeded',
        ledgerEntryId: ledgerResult.entry.id,
        balanceAfter: ledgerResult.balanceAfter,
      });
    }

    // 4. Traitement d'un retour d'échec, d'annulation ou d'expiration
    // 4a. Ne jamais rétrograder une transaction déjà succeeded
    if (tx.status === 'succeeded') {
      await recordWebhookEventIdempotent(c.env.DB, {
        providerName,
        providerEventId: eventId,
        paymentTransactionId: tx.id,
        eventType,
        signatureValid: 1,
        payloadSha256: payloadHash,
        processingStatus: 'ignored',
      });
      await recordSecurityEvent(c.env.DB, {
        userId: tx.user_id,
        eventType: 'payment_webhook_downgrade_ignored',
        ipAddress,
        deviceInfo: userAgent,
        details: {
          transactionId: tx.id,
          eventId,
          eventType,
          providerReference,
        },
      });
      return c.json({
        received: true,
        status: 'ignored',
        transactionId: tx.id,
        transactionStatus: 'succeeded',
      });
    }

    // 4b. Transaction déjà en échec/annulée/expirée (retour en double avec un autre eventId) -> duplicate sans sur-notification
    if (TERMINAL_FAILURE_STATUSES.has(tx.status)) {
      await recordWebhookEventIdempotent(c.env.DB, {
        providerName,
        providerEventId: eventId,
        paymentTransactionId: tx.id,
        eventType,
        signatureValid: 1,
        payloadSha256: payloadHash,
        processingStatus: 'duplicate',
      });
      return c.json({
        received: true,
        status: 'duplicate',
        transactionId: tx.id,
        transactionStatus: tx.status,
      });
    }

    const nextStatus =
      eventType === 'payment.failed'
        ? 'failed'
        : eventType === 'payment.cancelled'
          ? 'cancelled'
          : 'expired';

    const updateRes = await c.env.DB.prepare(
      `UPDATE payment_transactions
       SET status = ?,
           failure_reason = ?,
           completed_at = datetime('now'),
           updated_at = datetime('now')
       WHERE id = ? AND status = 'pending'`,
    )
      .bind(nextStatus, failureReason, tx.id)
      .run();

    if ((updateRes.meta?.changes ?? 0) > 0 && tx.purpose === 'order_payment') {
      await cancelPendingOrderFromPaymentFailure(c.env.DB, tx.id);
    }

    // Si une requête concurrente vient de faire évoluer la transaction entre-temps
    if ((updateRes.meta?.changes ?? 0) === 0) {
      const latest = await c.env.DB.prepare(
        'SELECT status FROM payment_transactions WHERE id = ? LIMIT 1',
      )
        .bind(tx.id)
        .first<{ status: string }>();
      const latestStatus = latest?.status ?? tx.status;
      const processingStatus: WebhookProcessingStatus =
        latestStatus === 'succeeded' ? 'ignored' : 'duplicate';
      await recordWebhookEventIdempotent(c.env.DB, {
        providerName,
        providerEventId: eventId,
        paymentTransactionId: tx.id,
        eventType,
        signatureValid: 1,
        payloadSha256: payloadHash,
        processingStatus,
      });
      return c.json({
        received: true,
        status: processingStatus,
        transactionId: tx.id,
        transactionStatus: latestStatus,
      });
    }

    await recordWebhookEventIdempotent(c.env.DB, {
      providerName,
      providerEventId: eventId,
      paymentTransactionId: tx.id,
      eventType,
      signatureValid: 1,
      payloadSha256: payloadHash,
      processingStatus: 'processed',
    });

    await recordSecurityEvent(c.env.DB, {
      userId: tx.user_id,
      eventType: 'payment_topup_failed',
      ipAddress,
      deviceInfo: userAgent,
      details: {
        transactionId: tx.id,
        status: nextStatus,
        amount: tx.amount,
        currency: tx.currency,
        failureReason,
      },
    });

    const recentFailuresRow = await c.env.DB.prepare(
      `SELECT COUNT(*) AS count
       FROM payment_transactions
       WHERE user_id = ?
         AND status IN ('failed', 'cancelled', 'expired')
         AND updated_at >= datetime('now', '-15 minutes')`,
    )
      .bind(tx.user_id)
      .first<{ count: number }>();

    if ((recentFailuresRow?.count ?? 0) >= REPEATED_FAILURE_ALERT_THRESHOLD) {
      await recordSecurityEvent(c.env.DB, {
        userId: tx.user_id,
        eventType: 'payment_repeated_failures_alert',
        ipAddress,
        deviceInfo: userAgent,
        details: {
          transactionId: tx.id,
          recentFailuresCount: recentFailuresRow?.count ?? 0,
          windowMinutes: 15,
          lastStatus: nextStatus,
        },
      });
      await logger.critical('Échecs répétés de paiement détectés sur un compte', {
        userId: tx.user_id,
        transactionId: tx.id,
        recentFailuresCount: recentFailuresRow?.count ?? 0,
      });
    }

    const statusLabel =
      nextStatus === 'failed'
        ? 'échec'
        : nextStatus === 'cancelled'
          ? 'annulée'
          : 'expirée';

    await c.env.DB.prepare(
      `INSERT INTO notifications (id, user_id, channel, title, body)
       VALUES (?, ?, 'in_app', ?, ?)`,
    )
      .bind(
        `notif_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`,
        tx.user_id,
        'Recharge non aboutie',
        `Votre recharge de ${tx.amount} ${tx.currency} n’a pas pu être confirmée (${statusLabel}). Aucun montant n’a été crédité.`,
      )
      .run();

    return c.json({
      received: true,
      status: 'processed',
      transactionId: tx.id,
      transactionStatus: nextStatus,
    });
  }

  routes.post('/', async (c) => {
    const rawBody = await c.req.text();
    if (new TextEncoder().encode(rawBody).byteLength > MAX_WEBHOOK_RAW_BYTES) {
      throw new AppError(413, 'PAYLOAD_TOO_LARGE', 'Charge utile webhook trop volumineuse.');
    }
    const ipAddress = c.req.header('cf-connecting-ip') || c.req.header('x-forwarded-for') || null;
    const userAgent = c.req.header('user-agent') || null;
    const payloadHash = await sha256Hex(rawBody);
    const logger = new Logger(
      c.env.APP_NAME || 'NRISA',
      c.env.ENVIRONMENT || 'development',
      c.get('requestId'),
      c.env.ALERT_WEBHOOK_URL,
    );

    const activeWebhookSecret = await resolveActiveWebhookSecret(c.env);
    const verification = await verifyPaymentWebhookSignature({
      rawBody,
      signatureHeader: c.req.header('x-nrisa-signature'),
      timestampHeader: c.req.header('x-nrisa-timestamp'),
      secret: activeWebhookSecret,
    });

    if (!verification.valid) {
      await recordSecurityEvent(c.env.DB, {
        userId: null,
        eventType: 'payment_webhook_invalid_signature',
        ipAddress,
        deviceInfo: userAgent,
        details: {
          reason: verification.reason,
          payloadSha256: payloadHash,
        },
      });
      throw new AppError(
        401,
        'INVALID_WEBHOOK_SIGNATURE',
        'Signature du retour automatique de paiement invalide ou expirée.',
      );
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(rawBody);
    } catch {
      throw new AppError(400, 'INVALID_JSON', 'Corps JSON de webhook invalide.');
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new AppError(400, 'VALIDATION_ERROR', 'Charge utile de webhook invalide.');
    }

    const body = parsed as Record<string, unknown>;
    const eventId = typeof body.eventId === 'string' ? body.eventId.trim() : '';
    const eventType = typeof body.eventType === 'string' ? body.eventType.trim() : '';
    const providerReference =
      typeof body.providerReference === 'string' ? body.providerReference.trim() : '';
    const providerName =
      typeof body.providerName === 'string' && body.providerName.trim() !== ''
        ? body.providerName.trim()
        : 'nrisa_aggregator';
    const amount = body.amount;
    const currency = typeof body.currency === 'string' ? body.currency.trim().toUpperCase() : '';
    const failureReason =
      typeof body.failureReason === 'string' && body.failureReason.trim() !== ''
        ? body.failureReason.trim().slice(0, 300)
        : null;

    if (eventId.length < 4 || eventId.length > 128) {
      throw new AppError(400, 'VALIDATION_ERROR', 'eventId de webhook invalide.');
    }
    if (!VALID_WEBHOOK_EVENTS.has(eventType as WebhookEventType)) {
      throw new AppError(400, 'VALIDATION_ERROR', 'Type d’événement webhook non supporté.');
    }
    if (providerReference.length < 4 || providerReference.length > 128) {
      throw new AppError(400, 'VALIDATION_ERROR', 'providerReference invalide.');
    }
    if (typeof amount !== 'number' || !Number.isSafeInteger(amount) || amount <= 0) {
      throw new AppError(400, 'VALIDATION_ERROR', 'Montant de webhook invalide.');
    }
    if (!/^[A-Z]{3}$/.test(currency)) {
      throw new AppError(400, 'VALIDATION_ERROR', 'Devise de webhook invalide.');
    }

    return processNormalizedWebhookEvent(c, {
      eventId,
      eventType: eventType as WebhookEventType,
      providerReference,
      providerName,
      amount,
      currency,
      failureReason,
      payloadHash,
      ipAddress,
      userAgent,
      logger,
    });
  });

  /**
   * Webhooks natifs sécurisés par agrégateur réel :
   * POST /v1/webhooks/payments/fedapay | paydunya | ligdicash | cinetpay | paystack
   * Applique la vérification cryptographique native + re-vérification serveur-à-serveur obligatoire.
   */
  routes.post('/:provider', async (c) => {
    const rawProvider = c.req.param('provider').trim().toLowerCase() as PaymentProviderCode;
    if (!SUPPORTED_WEBHOOK_PROVIDERS.has(rawProvider)) {
      throw new AppError(404, 'PAYMENT_PROVIDER_UNKNOWN', 'Agrégateur webhook inconnu.');
    }

    const rawBody = await c.req.text();
    if (new TextEncoder().encode(rawBody).byteLength > MAX_WEBHOOK_RAW_BYTES) {
      throw new AppError(413, 'PAYLOAD_TOO_LARGE', 'Charge utile webhook trop volumineuse.');
    }
    const ipAddress = c.req.header('cf-connecting-ip') || c.req.header('x-forwarded-for') || null;
    const userAgent = c.req.header('user-agent') || null;
    const payloadHash = await sha256Hex(rawBody);
    const logger = new Logger(
      c.env.APP_NAME || 'NRISA',
      c.env.ENVIRONMENT || 'development',
      c.get('requestId'),
      c.env.ALERT_WEBHOOK_URL,
    );

    const activeConfig = await resolveActiveProviderAdapterConfig(c.env);
    if (!activeConfig || activeConfig.providerCode !== rawProvider) {
      throw new AppError(
        503,
        'PAYMENT_PROVIDER_NOT_ACTIVE',
        `L'agrégateur ${rawProvider} n'est pas l'agrégateur actif configuré dans l'Admin.`,
      );
    }

    const verified = await parseAndVerifyProviderWebhook({
      provider: rawProvider,
      rawBody,
      contentType: c.req.header('content-type') ?? 'application/json',
      headers: c.req.raw.headers,
      config: activeConfig,
      fetchImpl: options.fetchImpl,
    });

    if (verified.valid && verified.ignored) {
      return c.json({
        received: true,
        status: 'ignored',
        reason: verified.reason ?? 'non_terminal_event',
      });
    }

    if (!verified.valid || !verified.event) {
      await recordSecurityEvent(c.env.DB, {
        userId: null,
        eventType: 'payment_webhook_invalid_signature',
        ipAddress,
        deviceInfo: userAgent,
        details: {
          provider: rawProvider,
          reason: verified.reason ?? 'invalid_provider_webhook',
          payloadSha256: payloadHash,
        },
      });
      throw new AppError(
        401,
        'INVALID_WEBHOOK_SIGNATURE',
        `Signature ou vérification serveur ${rawProvider} invalide.`,
      );
    }

    return processNormalizedWebhookEvent(c, {
      eventId: verified.event.eventId,
      eventType: verified.event.eventType,
      providerReference: verified.event.providerReference,
      providerName: verified.event.providerName,
      amount: verified.event.amount,
      currency: verified.event.currency,
      failureReason: verified.event.failureReason,
      payloadHash,
      ipAddress,
      userAgent,
      logger,
    });
  });

  return routes;
}
