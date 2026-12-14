import type { EnvBindings } from '../types/env';
import { recordAdminAuditLog } from './admin-audit';
import { AppError } from './errors';
import { verifyWalletLedgerIntegrity } from './ledger';
import { recordSecurityEvent } from './security-alerts';

export type AggregatorEntryStatus =
  | 'pending'
  | 'succeeded'
  | 'failed'
  | 'cancelled'
  | 'expired';

export const VALID_AGGREGATOR_STATUSES = new Set<AggregatorEntryStatus>([
  'pending',
  'succeeded',
  'failed',
  'cancelled',
  'expired',
]);

export interface AggregatorReportEntry {
  providerReference: string;
  status: AggregatorEntryStatus;
  amount: number;
  feeAmount?: number;
  totalCharged?: number;
  currency: string;
  settledAt?: string | null;
}

export type ReconciliationDiscrepancyType =
  | 'missing_in_nrisa'
  | 'missing_in_aggregator'
  | 'status_mismatch'
  | 'amount_mismatch'
  | 'missing_ledger_credit'
  | 'orphan_ledger_credit'
  | 'duplicate_ledger_credit';

export interface ReconciliationDiscrepancy {
  type: ReconciliationDiscrepancyType;
  severity: 'warning' | 'critical';
  providerReference: string | null;
  transactionId: string | null;
  details: Record<string, unknown>;
}

export interface LedgerHealthReport {
  valid: boolean;
  walletsChecked: number;
  invalidWallets: number;
  totalNetBalance: number;
  totalCredits: number;
  totalDebits: number;
  entriesCount: number;
  withdrawalsConsistent: boolean;
  refundsConsistent: boolean;
  issues: string[];
}

export interface ReconciliationReport {
  balanced: boolean;
  generatedAt: string;
  period: {
    from: string | null;
    to: string | null;
  };
  summary: {
    aggregatorEntriesCount: number;
    aggregatorSucceededCount: number;
    aggregatorSucceededAmount: number;
    nrisaTransactionsCount: number;
    nrisaSucceededCount: number;
    nrisaSucceededAmount: number;
    ledgerTopupCount: number;
    ledgerTopupAmount: number;
    deltaAmount: number;
    matchedCount: number;
    discrepanciesCount: number;
  };
  discrepancies: ReconciliationDiscrepancy[];
  ledgerHealth: LedgerHealthReport;
}

interface PaymentTxReconRow {
  id: string;
  user_id: string;
  wallet_id: string;
  provider_reference: string | null;
  currency: string;
  amount: number;
  fee_amount: number;
  total_charged: number;
  status: AggregatorEntryStatus;
  ledger_entry_id: string | null;
  created_at: string;
}

interface TopupLedgerReconRow {
  id: string;
  wallet_id: string;
  amount: number;
  currency: string;
  reference_id: string;
}

export function validateAggregatorEntries(raw: unknown): AggregatorReportEntry[] {
  if (!Array.isArray(raw)) {
    throw new AppError(
      400,
      'VALIDATION_ERROR',
      'Le champ "entries" doit être un tableau de lignes du rapport agrégateur.',
    );
  }
  if (raw.length > 5000) {
    throw new AppError(
      400,
      'VALIDATION_ERROR',
      'Le rapport agrégateur ne peut pas dépasser 5 000 lignes par lot.',
    );
  }

  const seenRefs = new Set<string>();
  const parsed: AggregatorReportEntry[] = [];

  for (let i = 0; i < raw.length; i++) {
    const item = raw[i];
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      throw new AppError(400, 'VALIDATION_ERROR', `Ligne entries[${i}] invalide.`);
    }
    const obj = item as Record<string, unknown>;
    const providerReference =
      typeof obj.providerReference === 'string' ? obj.providerReference.trim() : '';
    const status = typeof obj.status === 'string' ? obj.status.trim().toLowerCase() : '';
    const amount = obj.amount;
    const currency = typeof obj.currency === 'string' ? obj.currency.trim().toUpperCase() : '';

    if (providerReference.length < 4 || providerReference.length > 128) {
      throw new AppError(
        400,
        'VALIDATION_ERROR',
        `providerReference invalide sur entries[${i}].`,
      );
    }
    if (seenRefs.has(providerReference)) {
      throw new AppError(
        400,
        'VALIDATION_ERROR',
        `Référence agrégateur dupliquée dans le rapport : ${providerReference}.`,
      );
    }
    seenRefs.add(providerReference);

    if (!VALID_AGGREGATOR_STATUSES.has(status as AggregatorEntryStatus)) {
      throw new AppError(400, 'VALIDATION_ERROR', `Statut invalide sur entries[${i}].`);
    }
    if (typeof amount !== 'number' || !Number.isSafeInteger(amount) || amount <= 0) {
      throw new AppError(400, 'VALIDATION_ERROR', `Montant invalide sur entries[${i}].`);
    }
    if (!/^[A-Z]{3}$/.test(currency)) {
      throw new AppError(400, 'VALIDATION_ERROR', `Devise invalide sur entries[${i}].`);
    }

    const feeAmount =
      obj.feeAmount !== undefined
        ? typeof obj.feeAmount === 'number' &&
          Number.isSafeInteger(obj.feeAmount) &&
          obj.feeAmount >= 0
          ? obj.feeAmount
          : (() => {
              throw new AppError(400, 'VALIDATION_ERROR', `feeAmount invalide sur entries[${i}].`);
            })()
        : undefined;

    const totalCharged =
      obj.totalCharged !== undefined
        ? typeof obj.totalCharged === 'number' &&
          Number.isSafeInteger(obj.totalCharged) &&
          obj.totalCharged > 0
          ? obj.totalCharged
          : (() => {
              throw new AppError(
                400,
                'VALIDATION_ERROR',
                `totalCharged invalide sur entries[${i}].`,
              );
            })()
        : undefined;

    parsed.push({
      providerReference,
      status: status as AggregatorEntryStatus,
      amount,
      ...(feeAmount !== undefined ? { feeAmount } : {}),
      ...(totalCharged !== undefined ? { totalCharged } : {}),
      currency,
      settledAt: typeof obj.settledAt === 'string' ? obj.settledAt : null,
    });
  }

  return parsed;
}

/**
 * Audit d'intégrité interne complet du registre financier NRISA :
 * - vérifie chaque portefeuille (`verifyWalletLedgerIntegrity`),
 * - vérifie la cohérence 1-to-1 des demandes de retrait et remboursements avec `ledger_entries`.
 */
export async function checkGlobalLedgerHealth(db: D1Database): Promise<LedgerHealthReport> {
  const walletsRes = await db.prepare('SELECT id FROM wallets ORDER BY created_at ASC').all<{
    id: string;
  }>();

  const issues: string[] = [];
  let invalidWallets = 0;

  for (const w of walletsRes.results) {
    const report = await verifyWalletLedgerIntegrity(db, w.id);
    if (!report.valid) {
      invalidWallets += 1;
      for (const issue of report.issues) {
        issues.push(`[${w.id}] ${issue}`);
      }
    }
  }

  const [aggRow, badWithdrawalsRow, badRefundsRow] = await Promise.all([
    db
      .prepare(
        `SELECT
           COALESCE(SUM(CASE WHEN direction = 'credit' THEN amount ELSE -amount END), 0) AS net_balance,
           COALESCE(SUM(CASE WHEN direction = 'credit' THEN amount ELSE 0 END), 0) AS total_credits,
           COALESCE(SUM(CASE WHEN direction = 'debit' THEN amount ELSE 0 END), 0) AS total_debits,
           COUNT(*) AS entries_count
         FROM ledger_entries`,
      )
      .first<{
        net_balance: number;
        total_credits: number;
        total_debits: number;
        entries_count: number;
      }>(),
    db
      .prepare(
        `SELECT COUNT(*) AS count
         FROM withdrawal_requests w
         LEFT JOIN ledger_entries ld ON ld.id = w.debit_ledger_entry_id
         LEFT JOIN ledger_entries lr ON lr.id = w.refund_ledger_entry_id
         WHERE ld.id IS NULL
            OR ld.amount != w.amount
            OR (w.status IN ('rejected', 'cancelled') AND (lr.id IS NULL OR lr.amount != w.amount))
            OR (w.status IN ('pending', 'approved', 'completed') AND w.refund_ledger_entry_id IS NOT NULL)`,
      )
      .first<{ count: number }>(),
    db
      .prepare(
        `SELECT COUNT(*) AS count
         FROM wallet_refunds r
         LEFT JOIN ledger_entries lr ON lr.id = r.refund_ledger_entry_id
         WHERE lr.id IS NULL OR lr.amount != r.amount OR lr.entry_type != 'refund' OR lr.direction != 'credit'`,
      )
      .first<{ count: number }>(),
  ]);

  const withdrawalsConsistent = (badWithdrawalsRow?.count ?? 0) === 0;
  const refundsConsistent = (badRefundsRow?.count ?? 0) === 0;

  if (!withdrawalsConsistent) {
    issues.push(
      `${badWithdrawalsRow?.count ?? 0} demande(s) de retrait incohérente(s) avec ledger_entries.`,
    );
  }
  if (!refundsConsistent) {
    issues.push(
      `${badRefundsRow?.count ?? 0} remboursement(s) incohérent(s) avec ledger_entries.`,
    );
  }

  return {
    valid: issues.length === 0,
    walletsChecked: walletsRes.results.length,
    invalidWallets,
    totalNetBalance: aggRow?.net_balance ?? 0,
    totalCredits: aggRow?.total_credits ?? 0,
    totalDebits: aggRow?.total_debits ?? 0,
    entriesCount: aggRow?.entries_count ?? 0,
    withdrawalsConsistent,
    refundsConsistent,
    issues,
  };
}

/**
 * Rapprochement comptable entre un rapport agrégateur, `payment_transactions` et le registre `ledger_entries`.
 */
export async function reconcileAggregatorReport(
  env: EnvBindings,
  params: {
    entries: AggregatorReportEntry[];
    from?: string | null;
    to?: string | null;
    adminId?: string | null;
  },
): Promise<ReconciliationReport> {
  const txConditions = ["purpose = 'wallet_topup'"];
  const txBindings: unknown[] = [];

  if (params.from) {
    txConditions.push('created_at >= ?');
    txBindings.push(params.from);
  }
  if (params.to) {
    txConditions.push('created_at <= ?');
    txBindings.push(params.to);
  }

  const [txRes, topupLedgerRes, ledgerHealth] = await Promise.all([
    env.DB.prepare(
      `SELECT id, user_id, wallet_id, provider_reference, currency, amount, fee_amount, total_charged, status, ledger_entry_id, created_at
       FROM payment_transactions
       WHERE ${txConditions.join(' AND ')}
       ORDER BY created_at ASC`,
    )
      .bind(...txBindings)
      .all<PaymentTxReconRow>(),
    env.DB.prepare(
      `SELECT id, wallet_id, amount, currency, reference_id
       FROM ledger_entries
       WHERE entry_type = 'topup' AND reference_type = 'payment_transaction'`,
    ).all<TopupLedgerReconRow>(),
    checkGlobalLedgerHealth(env.DB),
  ]);

  const txByRef = new Map<string, PaymentTxReconRow>();
  for (const tx of txRes.results) {
    if (tx.provider_reference) {
      txByRef.set(tx.provider_reference, tx);
    }
  }

  const ledgerByTxId = new Map<string, TopupLedgerReconRow[]>();
  for (const l of topupLedgerRes.results) {
    const list = ledgerByTxId.get(l.reference_id) ?? [];
    list.push(l);
    ledgerByTxId.set(l.reference_id, list);
  }

  const aggByRef = new Map<string, AggregatorReportEntry>();
  for (const entry of params.entries) {
    aggByRef.set(entry.providerReference, entry);
  }

  const discrepancies: ReconciliationDiscrepancy[] = [];
  let matchedCount = 0;

  // 1. Parcourir les lignes du rapport agrégateur et comparer à NRISA
  for (const agg of params.entries) {
    const tx = txByRef.get(agg.providerReference);
    if (!tx) {
      if (agg.status === 'succeeded') {
        discrepancies.push({
          type: 'missing_in_nrisa',
          severity: 'critical',
          providerReference: agg.providerReference,
          transactionId: null,
          details: {
            aggregatorStatus: agg.status,
            aggregatorAmount: agg.amount,
            currency: agg.currency,
          },
        });
      }
      continue;
    }

    let lineHasIssue = false;

    if (tx.status !== agg.status) {
      lineHasIssue = true;
      discrepancies.push({
        type: 'status_mismatch',
        severity: agg.status === 'succeeded' || tx.status === 'succeeded' ? 'critical' : 'warning',
        providerReference: agg.providerReference,
        transactionId: tx.id,
        details: {
          aggregatorStatus: agg.status,
          nrisaStatus: tx.status,
        },
      });
    }

    const amountMatches = agg.amount === tx.amount || agg.amount === tx.total_charged;
    if (!amountMatches || agg.currency !== tx.currency.toUpperCase()) {
      lineHasIssue = true;
      discrepancies.push({
        type: 'amount_mismatch',
        severity: 'critical',
        providerReference: agg.providerReference,
        transactionId: tx.id,
        details: {
          aggregatorAmount: agg.amount,
          aggregatorCurrency: agg.currency,
          nrisaAmount: tx.amount,
          nrisaTotalCharged: tx.total_charged,
          nrisaCurrency: tx.currency,
        },
      });
    }

    if (!lineHasIssue) {
      matchedCount += 1;
    }
  }

  // 2. Parcourir les transactions NRISA pour détecter :
  // - transactions succeeded absentes du rapport agrégateur,
  // - décalages entre payment_transactions et ledger_entries.
  let nrisaSucceededCount = 0;
  let nrisaSucceededAmount = 0;
  let ledgerTopupCount = 0;
  let ledgerTopupAmount = 0;

  for (const tx of txRes.results) {
    const ledgerRows = ledgerByTxId.get(tx.id) ?? [];

    if (ledgerRows.length > 1) {
      discrepancies.push({
        type: 'duplicate_ledger_credit',
        severity: 'critical',
        providerReference: tx.provider_reference,
        transactionId: tx.id,
        details: { ledgerEntriesCount: ledgerRows.length },
      });
    }

    if (tx.status === 'succeeded') {
      nrisaSucceededCount += 1;
      nrisaSucceededAmount += tx.amount;

      if (tx.provider_reference && !aggByRef.has(tx.provider_reference)) {
        discrepancies.push({
          type: 'missing_in_aggregator',
          severity: 'critical',
          providerReference: tx.provider_reference,
          transactionId: tx.id,
          details: { nrisaAmount: tx.amount, currency: tx.currency },
        });
      }

      if (ledgerRows.length === 0 || !tx.ledger_entry_id) {
        discrepancies.push({
          type: 'missing_ledger_credit',
          severity: 'critical',
          providerReference: tx.provider_reference,
          transactionId: tx.id,
          details: { expectedAmount: tx.amount, currency: tx.currency },
        });
      } else {
        const entry = ledgerRows[0]!;
        ledgerTopupCount += 1;
        ledgerTopupAmount += entry.amount;
        if (entry.amount !== tx.amount || entry.currency.toUpperCase() !== tx.currency.toUpperCase()) {
          discrepancies.push({
            type: 'amount_mismatch',
            severity: 'critical',
            providerReference: tx.provider_reference,
            transactionId: tx.id,
            details: {
              ledgerAmount: entry.amount,
              nrisaAmount: tx.amount,
              ledgerCurrency: entry.currency,
              nrisaCurrency: tx.currency,
            },
          });
        }
      }
    } else if (ledgerRows.length > 0) {
      discrepancies.push({
        type: 'orphan_ledger_credit',
        severity: 'critical',
        providerReference: tx.provider_reference,
        transactionId: tx.id,
        details: {
          nrisaStatus: tx.status,
          ledgerEntryIds: ledgerRows.map((r) => r.id),
        },
      });
    }
  }

  let aggregatorSucceededCount = 0;
  let aggregatorSucceededAmount = 0;
  for (const agg of params.entries) {
    if (agg.status === 'succeeded') {
      aggregatorSucceededCount += 1;
      // Si l'agrégateur transmet le montant net ou totalCharged, on rapproche le montant net crédité quand connu
      const tx = txByRef.get(agg.providerReference);
      const netAmount =
        tx && agg.amount === tx.total_charged ? tx.amount : agg.amount;
      aggregatorSucceededAmount += netAmount;
    }
  }

  const deltaAmount = ledgerTopupAmount - aggregatorSucceededAmount;
  const balanced = discrepancies.length === 0 && deltaAmount === 0 && ledgerHealth.valid;

  if (params.adminId) {
    await recordAdminAuditLog(env.DB, {
      adminId: params.adminId,
      action: 'finance_reconciliation_run',
      targetType: 'payment_reconciliation',
      targetId: `recon_${Date.now()}`,
      details: {
        balanced,
        aggregatorEntriesCount: params.entries.length,
        discrepanciesCount: discrepancies.length,
        deltaAmount,
      },
    });
  }

  if (!balanced) {
    await recordSecurityEvent(env.DB, {
      userId: params.adminId ?? null,
      eventType: 'finance_reconciliation_discrepancy',
      ipAddress: null,
      deviceInfo: null,
      details: {
        discrepanciesCount: discrepancies.length,
        deltaAmount,
        discrepancyTypes: Array.from(new Set(discrepancies.map((d) => d.type))),
        ledgerValid: ledgerHealth.valid,
      },
    });
  }

  return {
    balanced,
    generatedAt: new Date().toISOString(),
    period: {
      from: params.from ?? null,
      to: params.to ?? null,
    },
    summary: {
      aggregatorEntriesCount: params.entries.length,
      aggregatorSucceededCount,
      aggregatorSucceededAmount,
      nrisaTransactionsCount: txRes.results.length,
      nrisaSucceededCount,
      nrisaSucceededAmount,
      ledgerTopupCount,
      ledgerTopupAmount,
      deltaAmount,
      matchedCount,
      discrepanciesCount: discrepancies.length,
    },
    discrepancies,
    ledgerHealth,
  };
}
