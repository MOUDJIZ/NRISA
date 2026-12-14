import type { EnvBindings } from '../types/env';
import { AppError } from './errors';
import { appendLedgerEntry, computeWalletBalance, ensureUserWallet } from './ledger';
import { getSetting } from './settings';

export interface CourierDeliveryPayoutDto {
  ledgerEntryId: string | null;
  creditedAmount: number;
  platformCommission: number;
  currency: string;
  walletBalanceAfter: number | null;
  creditedAt: string | null;
  duplicate: boolean;
}

export interface CourierPayoutHistoryItemDto {
  deliveryId: string;
  orderId: string;
  documentTitle: string;
  deliveryFee: number;
  courierPayout: number;
  platformCommission: number;
  currency: string;
  deliveredAt: string | null;
  payoutCreditedAt: string | null;
  ledgerEntryId: string | null;
}

export interface CourierEarningsSummaryDto {
  wallet: {
    walletId: string;
    balance: number;
    currency: string;
  };
  summary: {
    completedDeliveriesCount: number;
    totalGrossFees: number;
    totalEarningsCredited: number;
    totalPlatformCommission: number;
    todayEarnings: number;
    todayDeliveriesCount: number;
    courierSharePercent: number;
  };
  recentPayouts: CourierPayoutHistoryItemDto[];
}

export function computeDeliveryPayoutSplit(params: {
  deliveryFee: number;
  contractedCourierPayout: number;
  courierSharePercent: number;
}): { courierPayout: number; platformCommission: number } {
  const grossFee = Math.max(0, Math.trunc(params.deliveryFee));
  const rawPayout =
    params.contractedCourierPayout > 0
      ? Math.trunc(params.contractedCourierPayout)
      : Math.round((grossFee * Math.min(100, Math.max(0, params.courierSharePercent))) / 100);

  const courierPayout = Math.min(grossFee, Math.max(0, rawPayout));
  const platformCommission = Math.max(0, grossFee - courierPayout);
  return { courierPayout, platformCommission };
}

/**
 * Crédite de façon strictement idempotente le gain du livreur dans son portefeuille
 * (registre immuable `ledger_entries`) uniquement après validation de la livraison.
 */
export async function creditCourierDeliveryEarning(
  env: EnvBindings,
  params: {
    deliveryId: string;
    courierId: string;
    orderId: string;
    deliveryFee: number;
    courierPayout: number;
    currency: string;
    documentTitle?: string | null;
  },
): Promise<CourierDeliveryPayoutDto> {
  const check = await env.DB.prepare(
    `SELECT id, courier_id, status, payout_ledger_entry_id, payout_credited_at
     FROM deliveries
     WHERE id = ?
     LIMIT 1`,
  )
    .bind(params.deliveryId)
    .first<{
      id: string;
      courier_id: string | null;
      status: string;
      payout_ledger_entry_id: string | null;
      payout_credited_at: string | null;
    }>();

  if (!check || check.status !== 'delivered' || check.courier_id !== params.courierId) {
    throw new AppError(
      409,
      'PAYOUT_NOT_ELIGIBLE',
      'Le versement des gains livreur n’est autorisé qu’après livraison validée par le code à 4 chiffres.',
    );
  }

  const deliveryRules = await getSetting(env, 'delivery.rules');
  const { courierPayout, platformCommission } = computeDeliveryPayoutSplit({
    deliveryFee: params.deliveryFee,
    contractedCourierPayout: params.courierPayout,
    courierSharePercent: deliveryRules.courierSharePercent,
  });

  if (courierPayout <= 0) {
    return {
      ledgerEntryId: null,
      creditedAmount: 0,
      platformCommission,
      currency: params.currency,
      walletBalanceAfter: null,
      creditedAt: null,
      duplicate: false,
    };
  }

  const wallet = await ensureUserWallet(env, params.courierId);
  const idempotencyKey = `courier_delivery_earning_${params.deliveryId}`;

  const ledgerResult = await appendLedgerEntry(env.DB, {
    walletId: wallet.id,
    entryType: 'earning',
    direction: 'credit',
    amount: courierPayout,
    currency: params.currency,
    referenceType: 'delivery_payout',
    referenceId: params.deliveryId,
    idempotencyKey,
    allowOnFrozenWallet: true,
    metadata: {
      orderId: params.orderId,
      deliveryId: params.deliveryId,
      deliveryFee: params.deliveryFee,
      platformCommission,
      documentTitle: params.documentTitle ?? null,
    },
  });

  const creditedAt =
    check.payout_credited_at ?? new Date().toISOString().replace('T', ' ').slice(0, 19);

  await env.DB.prepare(
    `UPDATE deliveries
     SET courier_payout = ?,
         platform_delivery_commission = ?,
         payout_ledger_entry_id = COALESCE(payout_ledger_entry_id, ?),
         payout_credited_at = COALESCE(payout_credited_at, ?),
         updated_at = datetime('now')
     WHERE id = ?`,
  )
    .bind(courierPayout, platformCommission, ledgerResult.entry.id, creditedAt, params.deliveryId)
    .run();

  if (!ledgerResult.duplicate) {
    await env.DB.prepare(
      `INSERT INTO notifications (id, user_id, channel, title, body)
       VALUES (?, ?, 'in_app', ?, ?)`,
    )
      .bind(
        `ntf_${crypto.randomUUID().replace(/-/g, '').slice(0, 18)}`,
        params.courierId,
        'Gain de livraison crédité',
        `+${courierPayout} ${params.currency} crédités dans votre portefeuille NRISA pour la livraison de « ${params.documentTitle ?? 'document'} ». Nouveau solde : ${ledgerResult.balanceAfter} ${params.currency}.`,
      )
      .run();
  }

  return {
    ledgerEntryId: ledgerResult.entry.id,
    creditedAmount: courierPayout,
    platformCommission,
    currency: params.currency,
    walletBalanceAfter: ledgerResult.balanceAfter,
    creditedAt,
    duplicate: ledgerResult.duplicate,
  };
}

export async function getCourierEarningsSummary(
  env: EnvBindings,
  courierId: string,
  limit = 20,
): Promise<CourierEarningsSummaryDto> {
  const safeLimit = Math.min(50, Math.max(1, Math.trunc(limit)));
  const [wallet, deliveryRules] = await Promise.all([
    ensureUserWallet(env, courierId),
    getSetting(env, 'delivery.rules'),
  ]);
  const balanceReport = await computeWalletBalance(env.DB, wallet.id);

  const todayPrefix = new Date().toISOString().slice(0, 10);

  const [aggRow, todayRow, recentRes] = await Promise.all([
    env.DB.prepare(
      `SELECT
         COUNT(*) AS cnt,
         COALESCE(SUM(delivery_fee), 0) AS total_fees,
         COALESCE(SUM(CASE WHEN payout_ledger_entry_id IS NOT NULL THEN courier_payout ELSE 0 END), 0) AS total_credited,
         COALESCE(SUM(platform_delivery_commission), 0) AS total_commission
       FROM deliveries
       WHERE courier_id = ? AND status = 'delivered'`,
    )
      .bind(courierId)
      .first<{
        cnt: number;
        total_fees: number;
        total_credited: number;
        total_commission: number;
      }>(),
    env.DB.prepare(
      `SELECT
         COUNT(*) AS cnt,
         COALESCE(SUM(CASE WHEN payout_ledger_entry_id IS NOT NULL THEN courier_payout ELSE 0 END), 0) AS total_today
       FROM deliveries
       WHERE courier_id = ?
         AND status = 'delivered'
         AND delivered_at >= ?`,
    )
      .bind(courierId, `${todayPrefix} 00:00:00`)
      .first<{ cnt: number; total_today: number }>(),
    env.DB.prepare(
      `SELECT
         del.id AS delivery_id,
         del.order_id,
         d.title AS document_title,
         del.delivery_fee,
         del.courier_payout,
         del.platform_delivery_commission,
         del.currency,
         del.delivered_at,
         del.payout_credited_at,
         del.payout_ledger_entry_id
       FROM deliveries del
       INNER JOIN orders o ON o.id = del.order_id
       LEFT JOIN documents d ON d.id = o.document_id
       WHERE del.courier_id = ? AND del.status = 'delivered'
       ORDER BY COALESCE(del.delivered_at, del.updated_at) DESC
       LIMIT ?`,
    )
      .bind(courierId, safeLimit)
      .all<{
        delivery_id: string;
        order_id: string;
        document_title: string | null;
        delivery_fee: number;
        courier_payout: number;
        platform_delivery_commission: number;
        currency: string;
        delivered_at: string | null;
        payout_credited_at: string | null;
        payout_ledger_entry_id: string | null;
      }>(),
  ]);

  return {
    wallet: {
      walletId: wallet.id,
      balance: balanceReport.balance,
      currency: wallet.currency,
    },
    summary: {
      completedDeliveriesCount: aggRow?.cnt ?? 0,
      totalGrossFees: aggRow?.total_fees ?? 0,
      totalEarningsCredited: aggRow?.total_credited ?? 0,
      totalPlatformCommission: aggRow?.total_commission ?? 0,
      todayEarnings: todayRow?.total_today ?? 0,
      todayDeliveriesCount: todayRow?.cnt ?? 0,
      courierSharePercent: deliveryRules.courierSharePercent,
    },
    recentPayouts: recentRes.results.map((r) => ({
      deliveryId: r.delivery_id,
      orderId: r.order_id,
      documentTitle: r.document_title ?? 'Document physique',
      deliveryFee: r.delivery_fee,
      courierPayout: r.courier_payout,
      platformCommission: r.platform_delivery_commission,
      currency: r.currency,
      deliveredAt: r.delivered_at,
      payoutCreditedAt: r.payout_credited_at,
      ledgerEntryId: r.payout_ledger_entry_id,
    })),
  };
}
