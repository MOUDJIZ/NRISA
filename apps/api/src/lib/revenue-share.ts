import type { EnvBindings } from '../types/env';
import { AppError } from './errors';
import { appendLedgerEntry, ensureUserWallet } from './ledger';
import { getSetting, type SubscriptionRevenueShareSetting } from './settings';
import type { SmsProvider } from './sms';
import { assertActiveReadingAccess } from './subscription-lifecycle';

export type RevenueAllocationMode = SubscriptionRevenueShareSetting['mode'];
export type RevenuePayoutCycle = SubscriptionRevenueShareSetting['payoutCycle'];

export interface PeriodWindow {
  periodKey: string;
  payoutCycle: RevenuePayoutCycle;
  periodStartSql: string;
  periodEndSql: string;
}

export interface SellerReadMetricInput {
  sellerId: string;
  sellerName?: string;
  readsCount: number;
  pagesRead: number;
}

export interface ComputedSellerRevenueItem {
  sellerId: string;
  sellerName: string;
  readsCount: number;
  pagesRead: number;
  weightValue: number;
  shareRatio: number;
  amount: number;
}

export interface ComputedRevenueDistribution {
  allocationMode: RevenueAllocationMode;
  grossPoolAmount: number;
  commissionPercent: number;
  commissionAmount: number;
  distributableAmount: number;
  distributedAmount: number;
  unallocatedRemainder: number;
  totalReads: number;
  totalPagesRead: number;
  eligibleSellersCount: number;
  items: ComputedSellerRevenueItem[];
}

export interface RecordedReadingEventDto {
  id: string;
  sessionId: string;
  documentId: string;
  sellerId: string;
  subscriptionId: string;
  periodKey: string;
  pagesRead: number;
  totalPages: number;
  pageNumbers: number[];
  durationSeconds: number;
  lastPageNumber: number | null;
  countedForRevenueShare: boolean;
}

export interface RevenueDistributionPreviewDto extends ComputedRevenueDistribution {
  periodKey: string;
  payoutCycle: RevenuePayoutCycle;
  currency: string;
  periodStartAt: string;
  periodEndAt: string;
  alreadyDistributed: boolean;
  existingCycleId: string | null;
  initialSubscriptionsAmount: number;
  renewalsAmount: number;
}

export interface ExecutedPayoutItemDto extends ComputedSellerRevenueItem {
  id: string;
  walletId: string;
  ledgerEntryId: string | null;
  currency: string;
}

export interface ExecutedPayoutCycleDto extends ComputedRevenueDistribution {
  id: string;
  periodKey: string;
  payoutCycle: RevenuePayoutCycle;
  currency: string;
  status: 'completed' | 'empty';
  executedBy: string | null;
  periodStartAt: string;
  periodEndAt: string;
  createdAt: string;
  items: ExecutedPayoutItemDto[];
}

function toSqlUtc(date: Date): string {
  return date.toISOString().replace('T', ' ').slice(0, 19);
}

function getIsoWeekInfo(date: Date): { isoYear: number; isoWeek: number; weekStartUtc: Date } {
  const utcDate = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
  const dayOfWeek = utcDate.getUTCDay() || 7; // 1 (lundi) .. 7 (dimanche)
  const thursday = new Date(utcDate.getTime());
  thursday.setUTCDate(utcDate.getUTCDate() + (4 - dayOfWeek));

  const isoYear = thursday.getUTCFullYear();
  const jan1 = new Date(Date.UTC(isoYear, 0, 1));
  const diffDays = Math.floor((thursday.getTime() - jan1.getTime()) / 86_400_000);
  const isoWeek = Math.floor(diffDays / 7) + 1;

  const weekStartUtc = new Date(utcDate.getTime());
  weekStartUtc.setUTCDate(utcDate.getUTCDate() - (dayOfWeek - 1));

  return { isoYear, isoWeek, weekStartUtc };
}

export function formatPeriodKey(date: Date, payoutCycle: RevenuePayoutCycle): string {
  if (payoutCycle === 'weekly') {
    const { isoYear, isoWeek } = getIsoWeekInfo(date);
    return `${isoYear}-W${String(isoWeek).padStart(2, '0')}`;
  }
  const year = date.getUTCFullYear();
  const month = String(date.getUTCMonth() + 1).padStart(2, '0');
  return `${year}-${month}`;
}

export function resolvePeriodWindow(params: {
  periodKey?: string | null;
  payoutCycle: RevenuePayoutCycle;
  nowMs?: number;
}): PeriodWindow {
  const cleanKey = params.periodKey?.trim() ?? '';
  if (!cleanKey) {
    const now = new Date(params.nowMs ?? Date.now());
    const key = formatPeriodKey(now, params.payoutCycle);
    return resolvePeriodWindow({
      periodKey: key,
      payoutCycle: params.payoutCycle,
      nowMs: params.nowMs,
    });
  }

  const monthMatch = /^(\d{4})-(0[1-9]|1[0-2])$/.exec(cleanKey);
  if (monthMatch) {
    const year = Number.parseInt(monthMatch[1]!, 10);
    const month = Number.parseInt(monthMatch[2]!, 10);
    const start = new Date(Date.UTC(year, month - 1, 1, 0, 0, 0));
    const end = new Date(Date.UTC(year, month, 1, 0, 0, 0));
    return {
      periodKey: cleanKey,
      payoutCycle: 'monthly',
      periodStartSql: toSqlUtc(start),
      periodEndSql: toSqlUtc(end),
    };
  }

  const weekMatch = /^(\d{4})-W(0[1-9]|[1-4]\d|5[0-3])$/.exec(cleanKey);
  if (weekMatch) {
    const isoYear = Number.parseInt(weekMatch[1]!, 10);
    const isoWeek = Number.parseInt(weekMatch[2]!, 10);
    // Le 4 janvier appartient toujours à la semaine ISO 1
    const jan4 = new Date(Date.UTC(isoYear, 0, 4, 0, 0, 0));
    const jan4Day = jan4.getUTCDay() || 7;
    const week1Monday = new Date(jan4.getTime() - (jan4Day - 1) * 86_400_000);
    const start = new Date(week1Monday.getTime() + (isoWeek - 1) * 7 * 86_400_000);
    const end = new Date(start.getTime() + 7 * 86_400_000);
    const verifyKey = formatPeriodKey(start, 'weekly');
    if (verifyKey !== cleanKey) {
      throw new AppError(400, 'VALIDATION_ERROR', `Semaine ISO invalide : ${cleanKey}.`);
    }
    return {
      periodKey: cleanKey,
      payoutCycle: 'weekly',
      periodStartSql: toSqlUtc(start),
      periodEndSql: toSqlUtc(end),
    };
  }

  throw new AppError(
    400,
    'VALIDATION_ERROR',
    'periodKey invalide. Formats acceptés : YYYY-MM (mensuel) ou YYYY-Www (hebdomadaire).',
  );
}

/**
 * Fonction pure et déterministe de répartition des revenus d'abonnement entre vendeurs.
 * Utilise la méthode du plus fort reste (Hamilton) pour garantir que 100 % du montant
 * distribuable est alloué en entiers exacts sans perte d'arrondi.
 */
export function computeSubscriptionRevenueDistribution(input: {
  grossPoolAmount: number;
  commissionPercent: number;
  allocationMode: RevenueAllocationMode;
  sellers: ReadonlyArray<SellerReadMetricInput>;
}): ComputedRevenueDistribution {
  const grossPoolAmount = Math.max(0, Math.trunc(input.grossPoolAmount));
  const commissionPercent = Math.min(100, Math.max(0, Number(input.commissionPercent) || 0));

  const commissionAmount =
    grossPoolAmount > 0
      ? Math.min(grossPoolAmount, Math.round((grossPoolAmount * commissionPercent) / 100))
      : 0;
  const distributableAmount = Math.max(0, grossPoolAmount - commissionAmount);

  const eligible = input.sellers
    .filter((s) => s.readsCount > 0 && s.pagesRead > 0)
    .map((s) => {
      const readsCount = Math.trunc(s.readsCount);
      const pagesRead = Math.trunc(s.pagesRead);
      const weightValue =
        input.allocationMode === 'pages_read'
          ? pagesRead
          : input.allocationMode === 'reads'
            ? readsCount
            : 1;
      return {
        sellerId: s.sellerId,
        sellerName: s.sellerName ?? 'Vendeur NRISA',
        readsCount,
        pagesRead,
        weightValue,
      };
    });

  const totalReads = eligible.reduce((sum, s) => sum + s.readsCount, 0);
  const totalPagesRead = eligible.reduce((sum, s) => sum + s.pagesRead, 0);
  const totalWeight = eligible.reduce((sum, s) => sum + s.weightValue, 0);

  if (eligible.length === 0 || totalWeight <= 0) {
    return {
      allocationMode: input.allocationMode,
      grossPoolAmount,
      commissionPercent,
      commissionAmount,
      distributableAmount,
      distributedAmount: 0,
      unallocatedRemainder: distributableAmount,
      totalReads,
      totalPagesRead,
      eligibleSellersCount: 0,
      items: [],
    };
  }

  const working = eligible.map((entry) => {
    const exact = (distributableAmount * entry.weightValue) / totalWeight;
    const baseAmount = Math.floor(exact);
    const remainder = exact - baseAmount;
    const shareRatio = Math.round((entry.weightValue / totalWeight) * 1_000_000) / 1_000_000;
    return {
      ...entry,
      baseAmount,
      remainder,
      shareRatio,
      amount: baseAmount,
    };
  });

  let leftover = distributableAmount - working.reduce((sum, w) => sum + w.baseAmount, 0);

  // Répartir le reste entier par plus fort reste (ordre déterministe)
  const rankedForRemainder = [...working].sort((a, b) => {
    if (b.remainder !== a.remainder) return b.remainder - a.remainder;
    if (b.weightValue !== a.weightValue) return b.weightValue - a.weightValue;
    return a.sellerId.localeCompare(b.sellerId);
  });

  for (let i = 0; i < rankedForRemainder.length && leftover > 0; i += 1) {
    rankedForRemainder[i]!.amount += 1;
    leftover -= 1;
  }

  const items: ComputedSellerRevenueItem[] = working
    .sort((a, b) => {
      if (b.amount !== a.amount) return b.amount - a.amount;
      if (b.weightValue !== a.weightValue) return b.weightValue - a.weightValue;
      return a.sellerId.localeCompare(b.sellerId);
    })
    .map((w) => ({
      sellerId: w.sellerId,
      sellerName: w.sellerName,
      readsCount: w.readsCount,
      pagesRead: w.pagesRead,
      weightValue: w.weightValue,
      shareRatio: w.shareRatio,
      amount: w.amount,
    }));

  const distributedAmount = items.reduce((sum, i) => sum + i.amount, 0);

  return {
    allocationMode: input.allocationMode,
    grossPoolAmount,
    commissionPercent,
    commissionAmount,
    distributableAmount,
    distributedAmount,
    unallocatedRemainder: Math.max(0, distributableAmount - distributedAmount),
    totalReads,
    totalPagesRead,
    eligibleSellersCount: items.length,
    items,
  };
}

interface ReadingDocRow {
  id: string;
  seller_id: string;
  category: string;
  resolved_category_slug: string | null;
  doc_type: string;
  validation_status: string;
  page_count: number | null;
}

interface ExistingReadingEventRow {
  id: string;
  user_id: string;
  document_id: string;
  seller_id: string;
  subscription_id: string;
  period_key: string;
  pages_read: number;
  duration_seconds: number;
  last_page_number: number | null;
  page_numbers_json: string;
  is_self_read: number;
}

function parsePageNumbersJson(raw: string | null | undefined): number[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) {
      return parsed.filter((n): n is number => Number.isInteger(n) && n >= 1);
    }
  } catch {
    // Ignore JSON malformé
  }
  return [];
}

export async function recordReadingProgress(
  env: EnvBindings,
  params: {
    userId: string;
    documentId: string;
    sessionId: string;
    pageNumbers: number[];
    durationSeconds?: number;
    lastPageNumber?: number | null;
    smsProvider?: SmsProvider;
    nowMs?: number;
  },
): Promise<RecordedReadingEventDto> {
  const cleanDocId = params.documentId.trim();
  const cleanSessionId = params.sessionId.trim();
  if (cleanDocId.length < 3 || cleanDocId.length > 80) {
    throw new AppError(400, 'VALIDATION_ERROR', 'Identifiant de document invalide.');
  }
  if (cleanSessionId.length < 4 || cleanSessionId.length > 80) {
    throw new AppError(400, 'VALIDATION_ERROR', 'Identifiant de session de lecture invalide.');
  }
  if (!Array.isArray(params.pageNumbers) || params.pageNumbers.length === 0) {
    throw new AppError(400, 'VALIDATION_ERROR', 'pageNumbers doit contenir au moins une page lue.');
  }
  if (params.pageNumbers.length > 500) {
    throw new AppError(400, 'VALIDATION_ERROR', 'Trop de pages soumises en une seule requête.');
  }

  const doc = await env.DB.prepare(
    `SELECT
       d.id,
       d.seller_id,
       d.category,
       c.slug AS resolved_category_slug,
       d.doc_type,
       d.validation_status,
       df.page_count
     FROM documents d
     LEFT JOIN categories c ON (c.id = d.category_id OR (d.category_id IS NULL AND c.slug = d.category))
     LEFT JOIN document_files df ON df.document_id = d.id
     WHERE d.id = ?
     LIMIT 1`,
  )
    .bind(cleanDocId)
    .first<ReadingDocRow>();

  if (!doc) {
    throw new AppError(404, 'DOCUMENT_NOT_FOUND', 'Document introuvable.');
  }
  if (doc.doc_type !== 'digital') {
    throw new AppError(400, 'DOCUMENT_NOT_DIGITAL', 'Ce document n’est pas un document numérique.');
  }
  if (doc.validation_status !== 'approved') {
    throw new AppError(403, 'DOCUMENT_NOT_AVAILABLE', 'Ce document numérique n’est plus disponible.');
  }

  const totalPages = Math.max(1, doc.page_count ?? 1);
  const categorySlug = doc.resolved_category_slug ?? doc.category;

  const access = await assertActiveReadingAccess(env, params.userId, {
    documentId: doc.id,
    categorySlug,
    smsProvider: params.smsProvider,
  });

  const normalizedPages = new Set<number>();
  for (const rawPage of params.pageNumbers) {
    if (!Number.isInteger(rawPage) || rawPage < 1 || rawPage > totalPages) {
      throw new AppError(
        400,
        'VALIDATION_ERROR',
        `Numéro de page invalide (${String(rawPage)}). Attendu entre 1 et ${totalPages}.`,
      );
    }
    normalizedPages.add(rawPage);
  }

  const cleanDuration =
    typeof params.durationSeconds === 'number' && Number.isFinite(params.durationSeconds)
      ? Math.min(7200, Math.max(0, Math.trunc(params.durationSeconds)))
      : 0;

  let cleanLastPage: number | null = null;
  if (params.lastPageNumber !== undefined && params.lastPageNumber !== null) {
    if (
      !Number.isInteger(params.lastPageNumber) ||
      params.lastPageNumber < 1 ||
      params.lastPageNumber > totalPages
    ) {
      throw new AppError(
        400,
        'VALIDATION_ERROR',
        `lastPageNumber doit être compris entre 1 et ${totalPages}.`,
      );
    }
    cleanLastPage = params.lastPageNumber;
  }

  const revenueShareSetting = await getSetting(env, 'subscriptions.revenue_share');
  const nowDate = new Date(params.nowMs ?? Date.now());
  const nowSql = toSqlUtc(nowDate);
  const periodKey = formatPeriodKey(nowDate, revenueShareSetting.payoutCycle);
  const isSelfRead = doc.seller_id === params.userId ? 1 : 0;

  const existing = await env.DB.prepare(
    `SELECT
       id, user_id, document_id, seller_id, subscription_id, period_key,
       pages_read, duration_seconds, last_page_number, page_numbers_json, is_self_read
     FROM reading_events
     WHERE session_id = ?
     LIMIT 1`,
  )
    .bind(cleanSessionId)
    .first<ExistingReadingEventRow>();

  if (existing) {
    if (existing.user_id !== params.userId || existing.document_id !== doc.id) {
      throw new AppError(
        403,
        'READING_SESSION_MISMATCH',
        'Cette session de lecture appartient à un autre abonné ou document.',
      );
    }

    const mergedSet = new Set<number>(parsePageNumbersJson(existing.page_numbers_json));
    for (const p of normalizedPages) {
      mergedSet.add(p);
    }
    const mergedPages = Array.from(mergedSet).sort((a, b) => a - b);
    const mergedDuration = Math.max(existing.duration_seconds, cleanDuration);
    const mergedLastPage =
      cleanLastPage ?? existing.last_page_number ?? mergedPages[mergedPages.length - 1] ?? 1;

    await env.DB.prepare(
      `UPDATE reading_events
       SET pages_read = ?,
           page_numbers_json = ?,
           duration_seconds = ?,
           last_page_number = ?,
           updated_at = ?
       WHERE id = ?`,
    )
      .bind(
        mergedPages.length,
        JSON.stringify(mergedPages),
        mergedDuration,
        mergedLastPage,
        nowSql,
        existing.id,
      )
      .run();

    return {
      id: existing.id,
      sessionId: cleanSessionId,
      documentId: doc.id,
      sellerId: doc.seller_id,
      subscriptionId: existing.subscription_id,
      periodKey: existing.period_key,
      pagesRead: mergedPages.length,
      totalPages,
      pageNumbers: mergedPages,
      durationSeconds: mergedDuration,
      lastPageNumber: mergedLastPage,
      countedForRevenueShare: existing.is_self_read === 0,
    };
  }

  const sortedPages = Array.from(normalizedPages).sort((a, b) => a - b);
  const resolvedLastPage = cleanLastPage ?? sortedPages[sortedPages.length - 1] ?? 1;
  const eventId = `revt_${crypto.randomUUID().replace(/-/g, '').slice(0, 20)}`;

  await env.DB.prepare(
    `INSERT INTO reading_events (
       id, subscription_id, user_id, document_id, seller_id,
       pages_read, period_key, recorded_at, session_id,
       duration_seconds, last_page_number, page_numbers_json, is_self_read, updated_at
     )
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  )
    .bind(
      eventId,
      access.subscription!.id,
      params.userId,
      doc.id,
      doc.seller_id,
      sortedPages.length,
      periodKey,
      nowSql,
      cleanSessionId,
      cleanDuration,
      resolvedLastPage,
      JSON.stringify(sortedPages),
      isSelfRead,
      nowSql,
    )
    .run();

  return {
    id: eventId,
    sessionId: cleanSessionId,
    documentId: doc.id,
    sellerId: doc.seller_id,
    subscriptionId: access.subscription!.id,
    periodKey,
    pagesRead: sortedPages.length,
    totalPages,
    pageNumbers: sortedPages,
    durationSeconds: cleanDuration,
    lastPageNumber: resolvedLastPage,
    countedForRevenueShare: isSelfRead === 0,
  };
}

export async function previewSubscriptionRevenueDistribution(
  env: EnvBindings,
  params: {
    periodKey?: string | null;
    currency?: string | null;
    nowMs?: number;
  } = {},
): Promise<RevenueDistributionPreviewDto> {
  const [revenueShare, commissions] = await Promise.all([
    getSetting(env, 'subscriptions.revenue_share'),
    getSetting(env, 'commissions.rates'),
  ]);

  const currency = (params.currency?.trim() || env.DEFAULT_CURRENCY || 'XOF').toUpperCase();
  if (!/^[A-Z]{3}$/.test(currency)) {
    throw new AppError(400, 'VALIDATION_ERROR', 'Code devise invalide (ex: XOF).');
  }

  const window = resolvePeriodWindow({
    periodKey: params.periodKey,
    payoutCycle: revenueShare.payoutCycle,
    nowMs: params.nowMs,
  });

  const [existingCycle, initialSubsRow, renewalsRow, sellersRes] = await Promise.all([
    env.DB.prepare(
      `SELECT id FROM subscription_payout_cycles
       WHERE period_key = ? AND UPPER(currency) = ?
       LIMIT 1`,
    )
      .bind(window.periodKey, currency)
      .first<{ id: string }>(),
    env.DB.prepare(
      `SELECT COALESCE(SUM(price_paid), 0) AS total
       FROM subscriptions
       WHERE UPPER(currency) = ?
         AND price_paid > 0
         AND starts_at >= ?
         AND starts_at < ?`,
    )
      .bind(currency, window.periodStartSql, window.periodEndSql)
      .first<{ total: number }>(),
    env.DB.prepare(
      `SELECT COALESCE(SUM(amount), 0) AS total
       FROM ledger_entries
       WHERE entry_type = 'payment'
         AND direction = 'debit'
         AND reference_type = 'subscription_renewal'
         AND UPPER(currency) = ?
         AND created_at >= ?
         AND created_at < ?`,
    )
      .bind(currency, window.periodStartSql, window.periodEndSql)
      .first<{ total: number }>(),
    env.DB.prepare(
      `SELECT
         re.seller_id,
         u.full_name AS seller_name,
         COUNT(*) AS reads_count,
         COALESCE(SUM(re.pages_read), 0) AS pages_read
       FROM reading_events re
       INNER JOIN subscriptions s ON s.id = re.subscription_id
       LEFT JOIN users u ON u.id = re.seller_id
       WHERE UPPER(s.currency) = ?
         AND COALESCE(re.is_self_read, 0) = 0
         AND re.recorded_at >= ?
         AND re.recorded_at < ?
       GROUP BY re.seller_id, u.full_name`,
    )
      .bind(currency, window.periodStartSql, window.periodEndSql)
      .all<{
        seller_id: string;
        seller_name: string | null;
        reads_count: number;
        pages_read: number;
      }>(),
  ]);

  const initialSubscriptionsAmount = initialSubsRow?.total ?? 0;
  const renewalsAmount = renewalsRow?.total ?? 0;
  const grossPoolAmount = initialSubscriptionsAmount + renewalsAmount;

  const computed = computeSubscriptionRevenueDistribution({
    grossPoolAmount,
    commissionPercent: commissions.subscriptionPercent,
    allocationMode: revenueShare.mode,
    sellers: sellersRes.results.map((r) => ({
      sellerId: r.seller_id,
      sellerName: r.seller_name ?? 'Vendeur NRISA',
      readsCount: r.reads_count,
      pagesRead: r.pages_read,
    })),
  });

  return {
    ...computed,
    periodKey: window.periodKey,
    payoutCycle: window.payoutCycle,
    currency,
    periodStartAt: window.periodStartSql,
    periodEndAt: window.periodEndSql,
    alreadyDistributed: Boolean(existingCycle),
    existingCycleId: existingCycle?.id ?? null,
    initialSubscriptionsAmount,
    renewalsAmount,
  };
}

export async function executeSubscriptionRevenueDistribution(
  env: EnvBindings,
  params: {
    adminId: string;
    periodKey?: string | null;
    currency?: string | null;
    nowMs?: number;
  },
): Promise<ExecutedPayoutCycleDto> {
  const preview = await previewSubscriptionRevenueDistribution(env, {
    periodKey: params.periodKey,
    currency: params.currency,
    nowMs: params.nowMs,
  });

  if (preview.alreadyDistributed) {
    throw new AppError(
      409,
      'PAYOUT_CYCLE_ALREADY_DISTRIBUTED',
      `Les revenus de la période ${preview.periodKey} (${preview.currency}) ont déjà été répartis.`,
    );
  }

  const nowSql = toSqlUtc(new Date(params.nowMs ?? Date.now()));
  const cycleId = `pcyc_${crypto.randomUUID().replace(/-/g, '').slice(0, 20)}`;
  const status: 'completed' | 'empty' = preview.distributedAmount > 0 ? 'completed' : 'empty';

  const insertCycle = await env.DB.prepare(
    `INSERT OR IGNORE INTO subscription_payout_cycles (
       id, period_key, payout_cycle, allocation_mode, currency,
       gross_pool_amount, commission_percent, commission_amount,
       distributable_amount, distributed_amount, unallocated_remainder,
       total_reads, total_pages_read, eligible_sellers_count,
       status, executed_by, period_start_at, period_end_at, created_at
     )
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  )
    .bind(
      cycleId,
      preview.periodKey,
      preview.payoutCycle,
      preview.allocationMode,
      preview.currency,
      preview.grossPoolAmount,
      preview.commissionPercent,
      preview.commissionAmount,
      preview.distributableAmount,
      preview.distributedAmount,
      preview.unallocatedRemainder,
      preview.totalReads,
      preview.totalPagesRead,
      preview.eligibleSellersCount,
      status,
      params.adminId,
      preview.periodStartAt,
      preview.periodEndAt,
      nowSql,
    )
    .run();

  if ((insertCycle.meta?.changes ?? 0) === 0) {
    throw new AppError(
      409,
      'PAYOUT_CYCLE_ALREADY_DISTRIBUTED',
      `Les revenus de la période ${preview.periodKey} (${preview.currency}) ont déjà été répartis.`,
    );
  }

  const executedItems: ExecutedPayoutItemDto[] = [];

  for (const item of preview.items) {
    const wallet = await ensureUserWallet(env, item.sellerId);
    let ledgerEntryId: string | null = null;

    if (item.amount > 0) {
      const ledgerResult = await appendLedgerEntry(env.DB, {
        walletId: wallet.id,
        entryType: 'earning',
        direction: 'credit',
        amount: item.amount,
        currency: preview.currency,
        referenceType: 'subscription_revenue_share',
        referenceId: cycleId,
        idempotencyKey: `sub_rev_${preview.periodKey}_${preview.currency}_${item.sellerId}`,
        allowOnFrozenWallet: true,
        metadata: {
          cycleId,
          periodKey: preview.periodKey,
          payoutCycle: preview.payoutCycle,
          allocationMode: preview.allocationMode,
          readsCount: item.readsCount,
          pagesRead: item.pagesRead,
          weightValue: item.weightValue,
          shareRatio: item.shareRatio,
          grossPoolAmount: preview.grossPoolAmount,
          commissionPercent: preview.commissionPercent,
          description: `Revenus d’abonnement (${preview.periodKey})`,
        },
      });
      ledgerEntryId = ledgerResult.entry.id;

      await env.DB.prepare(
        `INSERT INTO notifications (id, user_id, channel, title, body)
         VALUES (?, ?, 'in_app', ?, ?)`,
      )
        .bind(
          `ntf_${crypto.randomUUID().replace(/-/g, '').slice(0, 18)}`,
          item.sellerId,
          'Revenus d’abonnement crédités',
          `Votre part de ${item.amount} ${preview.currency} pour la période ${preview.periodKey} (${item.pagesRead} pages lues, ${item.readsCount} lecture(s)) a été versée dans votre portefeuille.`,
        )
        .run();
    }

    const itemId = `pitm_${crypto.randomUUID().replace(/-/g, '').slice(0, 20)}`;
    await env.DB.prepare(
      `INSERT INTO subscription_payout_items (
         id, cycle_id, seller_id, wallet_id, ledger_entry_id,
         reads_count, pages_read, weight_value, share_ratio, amount, currency, created_at
       )
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
      .bind(
        itemId,
        cycleId,
        item.sellerId,
        wallet.id,
        ledgerEntryId,
        item.readsCount,
        item.pagesRead,
        item.weightValue,
        item.shareRatio,
        item.amount,
        preview.currency,
        nowSql,
      )
      .run();

    executedItems.push({
      id: itemId,
      walletId: wallet.id,
      ledgerEntryId,
      currency: preview.currency,
      ...item,
    });
  }

  return {
    id: cycleId,
    periodKey: preview.periodKey,
    payoutCycle: preview.payoutCycle,
    allocationMode: preview.allocationMode,
    currency: preview.currency,
    grossPoolAmount: preview.grossPoolAmount,
    commissionPercent: preview.commissionPercent,
    commissionAmount: preview.commissionAmount,
    distributableAmount: preview.distributableAmount,
    distributedAmount: preview.distributedAmount,
    unallocatedRemainder: preview.unallocatedRemainder,
    totalReads: preview.totalReads,
    totalPagesRead: preview.totalPagesRead,
    eligibleSellersCount: preview.eligibleSellersCount,
    status,
    executedBy: params.adminId,
    periodStartAt: preview.periodStartAt,
    periodEndAt: preview.periodEndAt,
    createdAt: nowSql,
    items: executedItems,
  };
}

interface CycleDbRow {
  id: string;
  period_key: string;
  payout_cycle: RevenuePayoutCycle;
  allocation_mode: RevenueAllocationMode;
  currency: string;
  gross_pool_amount: number;
  commission_percent: number;
  commission_amount: number;
  distributable_amount: number;
  distributed_amount: number;
  unallocated_remainder: number;
  total_reads: number;
  total_pages_read: number;
  eligible_sellers_count: number;
  status: 'completed' | 'empty';
  executed_by: string | null;
  period_start_at: string;
  period_end_at: string;
  created_at: string;
}

interface CycleItemDbRow {
  id: string;
  cycle_id: string;
  seller_id: string;
  seller_name: string | null;
  wallet_id: string;
  ledger_entry_id: string | null;
  reads_count: number;
  pages_read: number;
  weight_value: number;
  share_ratio: number;
  amount: number;
  currency: string;
}

export async function listSubscriptionPayoutCycles(
  env: EnvBindings,
  limit = 20,
): Promise<ExecutedPayoutCycleDto[]> {
  const safeLimit = Math.min(100, Math.max(1, Math.trunc(limit)));
  const cyclesRes = await env.DB.prepare(
    `SELECT * FROM subscription_payout_cycles
     ORDER BY created_at DESC
     LIMIT ?`,
  )
    .bind(safeLimit)
    .all<CycleDbRow>();

  if (cyclesRes.results.length === 0) {
    return [];
  }

  const cycleIds = cyclesRes.results.map((c) => c.id);
  const placeholders = cycleIds.map(() => '?').join(', ');
  const itemsRes = await env.DB.prepare(
    `SELECT
       i.*,
       u.full_name AS seller_name
     FROM subscription_payout_items i
     LEFT JOIN users u ON u.id = i.seller_id
     WHERE i.cycle_id IN (${placeholders})
     ORDER BY i.amount DESC, i.weight_value DESC`,
  )
    .bind(...cycleIds)
    .all<CycleItemDbRow>();

  const itemsByCycle = new Map<string, ExecutedPayoutItemDto[]>();
  for (const row of itemsRes.results) {
    const list = itemsByCycle.get(row.cycle_id) ?? [];
    list.push({
      id: row.id,
      sellerId: row.seller_id,
      sellerName: row.seller_name ?? 'Vendeur NRISA',
      walletId: row.wallet_id,
      ledgerEntryId: row.ledger_entry_id,
      readsCount: row.reads_count,
      pagesRead: row.pages_read,
      weightValue: row.weight_value,
      shareRatio: row.share_ratio,
      amount: row.amount,
      currency: row.currency,
    });
    itemsByCycle.set(row.cycle_id, list);
  }

  return cyclesRes.results.map((c) => ({
    id: c.id,
    periodKey: c.period_key,
    payoutCycle: c.payout_cycle,
    allocationMode: c.allocation_mode,
    currency: c.currency,
    grossPoolAmount: c.gross_pool_amount,
    commissionPercent: c.commission_percent,
    commissionAmount: c.commission_amount,
    distributableAmount: c.distributable_amount,
    distributedAmount: c.distributed_amount,
    unallocatedRemainder: c.unallocated_remainder,
    totalReads: c.total_reads,
    totalPagesRead: c.total_pages_read,
    eligibleSellersCount: c.eligible_sellers_count,
    status: c.status,
    executedBy: c.executed_by,
    periodStartAt: c.period_start_at,
    periodEndAt: c.period_end_at,
    createdAt: c.created_at,
    items: itemsByCycle.get(c.id) ?? [],
  }));
}

export async function getSellerSubscriptionRevenueOverview(
  env: EnvBindings,
  sellerId: string,
  options: { periodKey?: string | null; nowMs?: number } = {},
) {
  const [revenueShare, commissions] = await Promise.all([
    getSetting(env, 'subscriptions.revenue_share'),
    getSetting(env, 'commissions.rates'),
  ]);

  const window = resolvePeriodWindow({
    periodKey: options.periodKey,
    payoutCycle: revenueShare.payoutCycle,
    nowMs: options.nowMs,
  });

  const [currentPeriodRow, topDocsRes, payoutsRes] = await Promise.all([
    env.DB.prepare(
      `SELECT
         COUNT(*) AS reads_count,
         COALESCE(SUM(pages_read), 0) AS pages_read,
         COUNT(DISTINCT user_id) AS unique_readers
       FROM reading_events
       WHERE seller_id = ?
         AND COALESCE(is_self_read, 0) = 0
         AND recorded_at >= ?
         AND recorded_at < ?`,
    )
      .bind(sellerId, window.periodStartSql, window.periodEndSql)
      .first<{ reads_count: number; pages_read: number; unique_readers: number }>(),
    env.DB.prepare(
      `SELECT
         d.id AS document_id,
         d.title,
         COUNT(re.id) AS reads_count,
         COALESCE(SUM(re.pages_read), 0) AS pages_read
       FROM reading_events re
       INNER JOIN documents d ON d.id = re.document_id
       WHERE re.seller_id = ?
         AND COALESCE(re.is_self_read, 0) = 0
         AND re.recorded_at >= ?
         AND re.recorded_at < ?
       GROUP BY d.id, d.title
       ORDER BY pages_read DESC, reads_count DESC
       LIMIT 10`,
    )
      .bind(sellerId, window.periodStartSql, window.periodEndSql)
      .all<{ document_id: string; title: string; reads_count: number; pages_read: number }>(),
    env.DB.prepare(
      `SELECT
         i.id,
         i.cycle_id,
         c.period_key,
         c.payout_cycle,
         c.allocation_mode,
         i.reads_count,
         i.pages_read,
         i.share_ratio,
         i.amount,
         i.currency,
         i.ledger_entry_id,
         i.created_at
       FROM subscription_payout_items i
       INNER JOIN subscription_payout_cycles c ON c.id = i.cycle_id
       WHERE i.seller_id = ?
       ORDER BY i.created_at DESC
       LIMIT 24`,
    )
      .bind(sellerId)
      .all<{
        id: string;
        cycle_id: string;
        period_key: string;
        payout_cycle: RevenuePayoutCycle;
        allocation_mode: RevenueAllocationMode;
        reads_count: number;
        pages_read: number;
        share_ratio: number;
        amount: number;
        currency: string;
        ledger_entry_id: string | null;
        created_at: string;
      }>(),
  ]);

  const totalEarnedFromSubscriptions = payoutsRes.results.reduce((sum, p) => sum + p.amount, 0);

  return {
    settings: {
      mode: revenueShare.mode,
      payoutCycle: revenueShare.payoutCycle,
      subscriptionCommissionPercent: commissions.subscriptionPercent,
    },
    currentPeriod: {
      periodKey: window.periodKey,
      periodStartAt: window.periodStartSql,
      periodEndAt: window.periodEndSql,
      readsCount: currentPeriodRow?.reads_count ?? 0,
      pagesRead: currentPeriodRow?.pages_read ?? 0,
      uniqueReaders: currentPeriodRow?.unique_readers ?? 0,
      documents: topDocsRes.results.map((d) => ({
        documentId: d.document_id,
        title: d.title,
        readsCount: d.reads_count,
        pagesRead: d.pages_read,
      })),
    },
    totalEarnedFromSubscriptions,
    payouts: payoutsRes.results.map((p) => ({
      id: p.id,
      cycleId: p.cycle_id,
      periodKey: p.period_key,
      payoutCycle: p.payout_cycle,
      allocationMode: p.allocation_mode,
      readsCount: p.reads_count,
      pagesRead: p.pages_read,
      shareRatio: p.share_ratio,
      amount: p.amount,
      currency: p.currency,
      ledgerEntryId: p.ledger_entry_id,
      createdAt: p.created_at,
    })),
  };
}
