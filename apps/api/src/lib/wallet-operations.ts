import type { EnvBindings } from '../types/env';
import { sha256Hex } from './crypto';
import { AppError } from './errors';
import {
  ensureUserWallet,
  VALID_LEDGER_DIRECTIONS,
  VALID_LEDGER_ENTRY_TYPES,
  type LedgerDirection,
  type LedgerEntryType,
} from './ledger';

export type WalletOperationStatus =
  | 'completed'
  | 'pending'
  | 'failed'
  | 'cancelled'
  | 'expired';

export const VALID_OPERATION_STATUSES = new Set<WalletOperationStatus>([
  'completed',
  'pending',
  'failed',
  'cancelled',
  'expired',
]);

export interface WalletOperationItem {
  id: string;
  source: 'ledger' | 'payment_transaction';
  receiptNumber: string;
  entryType: LedgerEntryType;
  entryTypeLabel: string;
  direction: LedgerDirection;
  amount: number;
  feeAmount: number;
  totalAmount: number;
  currency: string;
  status: WalletOperationStatus;
  statusLabel: string;
  referenceType: string;
  referenceId: string;
  paymentMethod: string | null;
  providerName: string | null;
  providerReference: string | null;
  description: string | null;
  failureReason: string | null;
  occurredAt: string;
}

export interface ListWalletOperationsQuery {
  entryType?: LedgerEntryType;
  status?: WalletOperationStatus;
  direction?: LedgerDirection;
  from?: string;
  to?: string;
  q?: string;
  limit: number;
  offset: number;
}

export interface WalletOperationReceipt {
  receiptNumber: string;
  verificationHash: string;
  issuedAt: string;
  issuer: {
    name: string;
    countryCode: string;
  };
  accountHolder: {
    userId: string;
    fullName: string;
    phone: string | null;
    email: string | null;
    walletId: string;
  };
  operation: WalletOperationItem;
  balanceAfter: number | null;
  printableText: string;
}

interface LedgerJoinRow {
  id: string;
  rowid: number;
  wallet_id: string;
  entry_type: LedgerEntryType;
  direction: LedgerDirection;
  amount: number;
  currency: string;
  reference_type: string;
  reference_id: string;
  metadata_json: string;
  created_at: string;
  tx_payment_method: string | null;
  tx_provider_name: string | null;
  tx_provider_reference: string | null;
  tx_fee_amount: number | null;
  tx_total_charged: number | null;
}

interface NonCompletedTxRow {
  id: string;
  rowid: number;
  wallet_id: string;
  purpose: string;
  payment_method: string;
  provider_name: string;
  provider_reference: string | null;
  currency: string;
  amount: number;
  fee_amount: number;
  total_charged: number;
  status: 'pending' | 'failed' | 'cancelled' | 'expired';
  failure_reason: string | null;
  created_at: string;
  completed_at: string | null;
}

const ENTRY_TYPE_LABELS: Record<LedgerEntryType, string> = {
  topup: 'Recharge',
  payment: 'Paiement',
  earning: 'Gain',
  withdrawal: 'Retrait',
  refund: 'Remboursement',
  commission: 'Commission',
};

const STATUS_LABELS: Record<WalletOperationStatus, string> = {
  completed: 'Confirmée',
  pending: 'En attente',
  failed: 'Échouée',
  cancelled: 'Annulée',
  expired: 'Expirée',
};

function parseMetadata(raw: string): Record<string, unknown> {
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

export function buildReceiptNumber(operationId: string, occurredAt: string): string {
  const digits = occurredAt.replace(/[^0-9]/g, '').slice(0, 8).padEnd(8, '0');
  const shortId = operationId
    .replace(/^(ldg|pay)_/i, '')
    .replace(/[^a-zA-Z0-9]/g, '')
    .slice(0, 8)
    .toUpperCase()
    .padEnd(8, '0');
  return `NRISA-${digits}-${shortId}`;
}

function toTimestampMs(sqlDate: string): number {
  const iso = sqlDate.includes('T') ? sqlDate : `${sqlDate.replace(' ', 'T')}Z`;
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? ms : 0;
}

function formatLedgerRowAsOperation(row: LedgerJoinRow): WalletOperationItem {
  const meta = parseMetadata(row.metadata_json);
  const feeAmount =
    row.tx_fee_amount ??
    (typeof meta.feeAmount === 'number' && Number.isSafeInteger(meta.feeAmount)
      ? meta.feeAmount
      : 0);
  const totalAmount =
    row.tx_total_charged ??
    (typeof meta.totalCharged === 'number' && Number.isSafeInteger(meta.totalCharged)
      ? meta.totalCharged
      : row.amount + feeAmount);
  const paymentMethod =
    row.tx_payment_method ??
    (typeof meta.paymentMethod === 'string' ? meta.paymentMethod : null);
  const providerName =
    row.tx_provider_name ??
    (typeof meta.providerName === 'string' ? meta.providerName : null);
  const providerReference =
    row.tx_provider_reference ??
    (typeof meta.providerReference === 'string' ? meta.providerReference : null);
  const description = typeof meta.description === 'string' ? meta.description : null;

  return {
    id: row.id,
    source: 'ledger',
    receiptNumber: buildReceiptNumber(row.id, row.created_at),
    entryType: row.entry_type,
    entryTypeLabel: ENTRY_TYPE_LABELS[row.entry_type] ?? row.entry_type,
    direction: row.direction,
    amount: row.amount,
    feeAmount,
    totalAmount,
    currency: row.currency,
    status: 'completed',
    statusLabel: STATUS_LABELS.completed,
    referenceType: row.reference_type,
    referenceId: row.reference_id,
    paymentMethod,
    providerName,
    providerReference,
    description,
    failureReason: null,
    occurredAt: row.created_at,
  };
}

function formatTxRowAsOperation(row: NonCompletedTxRow): WalletOperationItem {
  const occurredAt = row.completed_at ?? row.created_at;
  const entryType: LedgerEntryType = row.purpose === 'wallet_topup' ? 'topup' : 'payment';
  const direction: LedgerDirection = entryType === 'topup' ? 'credit' : 'debit';

  return {
    id: row.id,
    source: 'payment_transaction',
    receiptNumber: buildReceiptNumber(row.id, occurredAt),
    entryType,
    entryTypeLabel: ENTRY_TYPE_LABELS[entryType],
    direction,
    amount: row.amount,
    feeAmount: row.fee_amount,
    totalAmount: row.total_charged,
    currency: row.currency,
    status: row.status,
    statusLabel: STATUS_LABELS[row.status] ?? row.status,
    referenceType: 'payment_transaction',
    referenceId: row.id,
    paymentMethod: row.payment_method,
    providerName: row.provider_name,
    providerReference: row.provider_reference,
    description:
      row.payment_method === 'mobile_money'
        ? 'Recharge Mobile Money'
        : 'Recharge carte bancaire (agrégateur)',
    failureReason: row.failure_reason,
    occurredAt,
  };
}

export function parseOperationStatusFilter(
  raw: string | undefined,
): WalletOperationStatus | undefined {
  if (!raw || raw.trim() === '') return undefined;
  const clean = raw.trim().toLowerCase();
  if (VALID_OPERATION_STATUSES.has(clean as WalletOperationStatus)) {
    return clean as WalletOperationStatus;
  }
  throw new AppError(
    400,
    'VALIDATION_ERROR',
    'Statut d’opération invalide (completed, pending, failed, cancelled ou expired).',
  );
}

export function parseOperationEntryTypeFilter(
  raw: string | undefined,
): LedgerEntryType | undefined {
  if (!raw || raw.trim() === '') return undefined;
  const clean = raw.trim().toLowerCase();
  if (VALID_LEDGER_ENTRY_TYPES.has(clean as LedgerEntryType)) {
    return clean as LedgerEntryType;
  }
  throw new AppError(
    400,
    'VALIDATION_ERROR',
    'Type d’opération invalide (topup, payment, earning, withdrawal, refund ou commission).',
  );
}

export function parseOperationDirectionFilter(
  raw: string | undefined,
): LedgerDirection | undefined {
  if (!raw || raw.trim() === '') return undefined;
  const clean = raw.trim().toLowerCase();
  if (VALID_LEDGER_DIRECTIONS.has(clean as LedgerDirection)) {
    return clean as LedgerDirection;
  }
  throw new AppError(400, 'VALIDATION_ERROR', 'Sens d’opération invalide (credit ou debit).');
}

export async function listWalletOperations(
  env: EnvBindings,
  userId: string,
  query: ListWalletOperationsQuery,
): Promise<{
  walletId: string;
  currency: string;
  operations: WalletOperationItem[];
  total: number;
  limit: number;
  offset: number;
  hasMore: boolean;
}> {
  const wallet = await ensureUserWallet(env, userId);

  const includeLedger = !query.status || query.status === 'completed';
  const includeNonCompletedTx = !query.status || query.status !== 'completed';

  const items: Array<{ item: WalletOperationItem; sortMs: number; sortSeq: number }> = [];

  if (includeLedger) {
    const ledgerConditions = ['l.wallet_id = ?'];
    const ledgerBindings: unknown[] = [wallet.id];

    if (query.entryType) {
      ledgerConditions.push('l.entry_type = ?');
      ledgerBindings.push(query.entryType);
    }
    if (query.direction) {
      ledgerConditions.push('l.direction = ?');
      ledgerBindings.push(query.direction);
    }
    if (query.from) {
      ledgerConditions.push('l.created_at >= ?');
      ledgerBindings.push(query.from);
    }
    if (query.to) {
      ledgerConditions.push('l.created_at <= ?');
      ledgerBindings.push(query.to);
    }

    const ledgerRes = await env.DB.prepare(
      `SELECT
         l.id, l.rowid, l.wallet_id, l.entry_type, l.direction, l.amount, l.currency,
         l.reference_type, l.reference_id, l.metadata_json, l.created_at,
         pt.payment_method AS tx_payment_method,
         pt.provider_name AS tx_provider_name,
         pt.provider_reference AS tx_provider_reference,
         pt.fee_amount AS tx_fee_amount,
         pt.total_charged AS tx_total_charged
       FROM ledger_entries l
       LEFT JOIN payment_transactions pt ON pt.ledger_entry_id = l.id
       WHERE ${ledgerConditions.join(' AND ')}
       ORDER BY l.created_at DESC, l.rowid DESC`,
    )
      .bind(...ledgerBindings)
      .all<LedgerJoinRow>();

    for (const row of ledgerRes.results) {
      const item = formatLedgerRowAsOperation(row);
      items.push({ item, sortMs: toTimestampMs(item.occurredAt), sortSeq: row.rowid });
    }
  }

  if (includeNonCompletedTx) {
    const txConditions = [
      'user_id = ?',
      'wallet_id = ?',
      "status != 'succeeded'",
      'ledger_entry_id IS NULL',
    ];
    const txBindings: unknown[] = [userId, wallet.id];

    if (query.status && query.status !== 'completed') {
      txConditions.push('status = ?');
      txBindings.push(query.status);
    }
    if (query.from) {
      txConditions.push('COALESCE(completed_at, created_at) >= ?');
      txBindings.push(query.from);
    }
    if (query.to) {
      txConditions.push('COALESCE(completed_at, created_at) <= ?');
      txBindings.push(query.to);
    }

    const txRes = await env.DB.prepare(
      `SELECT
         id, rowid, wallet_id, purpose, payment_method, provider_name, provider_reference,
         currency, amount, fee_amount, total_charged, status, failure_reason, created_at, completed_at
       FROM payment_transactions
       WHERE ${txConditions.join(' AND ')}
       ORDER BY COALESCE(completed_at, created_at) DESC, rowid DESC`,
    )
      .bind(...txBindings)
      .all<NonCompletedTxRow>();

    for (const row of txRes.results) {
      const item = formatTxRowAsOperation(row);
      if (query.entryType && item.entryType !== query.entryType) continue;
      if (query.direction && item.direction !== query.direction) continue;
      items.push({ item, sortMs: toTimestampMs(item.occurredAt), sortSeq: row.rowid });
    }
  }

  const needle = query.q?.trim().toLowerCase();
  const filtered = needle
    ? items.filter(({ item }) => {
        const haystack = [
          item.id,
          item.receiptNumber,
          item.entryTypeLabel,
          item.statusLabel,
          item.referenceType,
          item.referenceId,
          item.providerReference ?? '',
          item.description ?? '',
          item.failureReason ?? '',
        ]
          .join(' ')
          .toLowerCase();
        return haystack.includes(needle);
      })
    : items;

  filtered.sort((a, b) => {
    if (b.sortMs !== a.sortMs) return b.sortMs - a.sortMs;
    return b.sortSeq - a.sortSeq;
  });

  const total = filtered.length;
  const page = filtered.slice(query.offset, query.offset + query.limit).map((x) => x.item);

  return {
    walletId: wallet.id,
    currency: wallet.currency,
    operations: page,
    total,
    limit: query.limit,
    offset: query.offset,
    hasMore: query.offset + page.length < total,
  };
}

function buildPrintableReceiptText(params: {
  receiptNumber: string;
  verificationHash: string;
  issuedAt: string;
  appName: string;
  countryCode: string;
  holderName: string;
  holderContact: string;
  walletId: string;
  operation: WalletOperationItem;
  balanceAfter: number | null;
}): string {
  const op = params.operation;
  const sign = op.direction === 'credit' ? '+' : '-';
  const lines = [
    `========================================`,
    `REÇU OFFICIEL ${params.appName} (${params.countryCode})`,
    `========================================`,
    `N° de reçu       : ${params.receiptNumber}`,
    `Date opération   : ${op.occurredAt}`,
    `Émis le          : ${params.issuedAt}`,
    `----------------------------------------`,
    `Titulaire        : ${params.holderName}`,
    `Contact          : ${params.holderContact}`,
    `Portefeuille     : ${params.walletId}`,
    `----------------------------------------`,
    `Type             : ${op.entryTypeLabel}`,
    `Statut           : ${op.statusLabel}`,
    `Montant          : ${sign}${op.amount} ${op.currency}`,
  ];
  if (op.feeAmount > 0) {
    lines.push(`Frais            : ${op.feeAmount} ${op.currency}`);
    lines.push(`Total facturé    : ${op.totalAmount} ${op.currency}`);
  }
  if (params.balanceAfter !== null) {
    lines.push(`Solde après op.  : ${params.balanceAfter} ${op.currency}`);
  }
  lines.push(`Référence        : ${op.referenceType} / ${op.referenceId}`);
  if (op.paymentMethod) {
    lines.push(`Moyen            : ${op.paymentMethod}`);
  }
  if (op.providerReference) {
    lines.push(`Réf. agrégateur  : ${op.providerReference}`);
  }
  if (op.description) {
    lines.push(`Libellé          : ${op.description}`);
  }
  if (op.failureReason) {
    lines.push(`Motif            : ${op.failureReason}`);
  }
  lines.push(`----------------------------------------`);
  lines.push(`Empreinte SHA256 : ${params.verificationHash}`);
  lines.push(`========================================`);
  return lines.join('\n');
}

export async function getWalletOperationReceipt(
  env: EnvBindings,
  userId: string,
  operationId: string,
): Promise<WalletOperationReceipt> {
  const cleanId = operationId.trim();
  if (cleanId.length < 4 || cleanId.length > 128) {
    throw new AppError(400, 'VALIDATION_ERROR', 'Identifiant d’opération invalide.');
  }

  const [wallet, userRow] = await Promise.all([
    ensureUserWallet(env, userId),
    env.DB.prepare('SELECT id, full_name, phone, email, country_code FROM users WHERE id = ? LIMIT 1')
      .bind(userId)
      .first<{
        id: string;
        full_name: string;
        phone: string | null;
        email: string | null;
        country_code: string;
      }>(),
  ]);

  if (!userRow) {
    throw new AppError(404, 'USER_NOT_FOUND', 'Utilisateur introuvable.');
  }

  let operation: WalletOperationItem | null = null;
  let balanceAfter: number | null = null;

  // 1. Recherche prioritaire dans le registre immuable (ledger_entries)
  const ledgerRow = await env.DB.prepare(
    `SELECT
       l.id, l.rowid, l.wallet_id, l.entry_type, l.direction, l.amount, l.currency,
       l.reference_type, l.reference_id, l.metadata_json, l.created_at,
       pt.payment_method AS tx_payment_method,
       pt.provider_name AS tx_provider_name,
       pt.provider_reference AS tx_provider_reference,
       pt.fee_amount AS tx_fee_amount,
       pt.total_charged AS tx_total_charged
     FROM ledger_entries l
     LEFT JOIN payment_transactions pt ON pt.ledger_entry_id = l.id
     WHERE l.wallet_id = ? AND (l.id = ? OR pt.id = ?)
     LIMIT 1`,
  )
    .bind(wallet.id, cleanId, cleanId)
    .first<LedgerJoinRow>();

  if (ledgerRow) {
    operation = formatLedgerRowAsOperation(ledgerRow);
    const balRow = await env.DB.prepare(
      `SELECT COALESCE(SUM(CASE WHEN direction = 'credit' THEN amount ELSE -amount END), 0) AS bal
       FROM ledger_entries
       WHERE wallet_id = ? AND rowid <= ?`,
    )
      .bind(wallet.id, ledgerRow.rowid)
      .first<{ bal: number }>();
    balanceAfter = balRow?.bal ?? 0;
  } else {
    // 2. Sinon recherche dans payment_transactions (en attente, échouée, annulée, expirée)
    const txRow = await env.DB.prepare(
      `SELECT
         id, rowid, wallet_id, purpose, payment_method, provider_name, provider_reference,
         currency, amount, fee_amount, total_charged, status, failure_reason, created_at, completed_at
       FROM payment_transactions
       WHERE id = ? AND user_id = ? AND wallet_id = ?
       LIMIT 1`,
    )
      .bind(cleanId, userId, wallet.id)
      .first<NonCompletedTxRow>();

    if (txRow) {
      operation = formatTxRowAsOperation(txRow);
      balanceAfter = null;
    }
  }

  if (!operation) {
    throw new AppError(404, 'OPERATION_NOT_FOUND', 'Opération ou reçu introuvable.');
  }

  const canonical = [
    operation.id,
    wallet.id,
    operation.entryType,
    operation.direction,
    operation.amount,
    operation.currency,
    operation.status,
    operation.occurredAt,
  ].join('|');
  const fullHash = await sha256Hex(canonical);
  const verificationHash = fullHash.slice(0, 16).toUpperCase();
  const issuedAt = new Date().toISOString();
  const appName = env.APP_NAME || 'NRISA';
  const countryCode = (userRow.country_code || env.DEFAULT_COUNTRY || 'BF').toUpperCase();

  const printableText = buildPrintableReceiptText({
    receiptNumber: operation.receiptNumber,
    verificationHash,
    issuedAt,
    appName,
    countryCode,
    holderName: userRow.full_name,
    holderContact: userRow.phone ?? userRow.email ?? userRow.id,
    walletId: wallet.id,
    operation,
    balanceAfter,
  });

  return {
    receiptNumber: operation.receiptNumber,
    verificationHash,
    issuedAt,
    issuer: {
      name: appName,
      countryCode,
    },
    accountHolder: {
      userId: userRow.id,
      fullName: userRow.full_name,
      phone: userRow.phone,
      email: userRow.email,
      walletId: wallet.id,
    },
    operation,
    balanceAfter,
    printableText,
  };
}
