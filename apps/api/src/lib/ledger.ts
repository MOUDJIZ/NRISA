import type { EnvBindings } from '../types/env';
import { AppError } from './errors';
import { getSetting } from './settings';

export type LedgerEntryType =
  | 'topup'
  | 'payment'
  | 'earning'
  | 'withdrawal'
  | 'refund'
  | 'commission';

export type LedgerDirection = 'credit' | 'debit';
export type WalletStatus = 'active' | 'frozen';

export const VALID_LEDGER_ENTRY_TYPES = new Set<LedgerEntryType>([
  'topup',
  'payment',
  'earning',
  'withdrawal',
  'refund',
  'commission',
]);

export const VALID_LEDGER_DIRECTIONS = new Set<LedgerDirection>(['credit', 'debit']);

export const ALLOWED_DIRECTIONS_BY_TYPE: Record<LedgerEntryType, readonly LedgerDirection[]> = {
  topup: ['credit'],
  earning: ['credit'],
  refund: ['credit'],
  payment: ['debit'],
  withdrawal: ['debit'],
  commission: ['credit', 'debit'],
};

export interface WalletRecord {
  id: string;
  userId: string;
  currency: string;
  hasPin: boolean;
  pinFailedAttempts: number;
  pinLockedUntil: string | null;
  pinUpdatedAt: string | null;
  dailyLimit: number;
  status: WalletStatus;
  createdAt: string;
  updatedAt: string;
}

export interface LedgerEntryRecord {
  id: string;
  walletId: string;
  entryType: LedgerEntryType;
  direction: LedgerDirection;
  amount: number;
  currency: string;
  referenceType: string;
  referenceId: string;
  idempotencyKey: string;
  metadata: Record<string, unknown>;
  createdAt: string;
}

export interface WalletBalanceBreakdown {
  balance: number;
  totalCredits: number;
  totalDebits: number;
  entriesCount: number;
  dailySpent: number;
  lastEntryAt: string | null;
  totalsByType: Record<LedgerEntryType, number>;
}

export interface AppendLedgerEntryInput {
  walletId: string;
  entryType: LedgerEntryType;
  direction: LedgerDirection;
  amount: number;
  currency: string;
  referenceType: string;
  referenceId: string;
  idempotencyKey: string;
  metadata?: Record<string, unknown>;
  allowNegativeBalance?: boolean;
  allowOnFrozenWallet?: boolean;
}

export interface AppendLedgerEntryResult {
  entry: LedgerEntryRecord;
  duplicate: boolean;
  balanceAfter: number;
}

export interface WalletLedgerIntegrityReport {
  valid: boolean;
  entriesCount: number;
  sqlBalance: number;
  computedBalance: number;
  issues: string[];
}

interface WalletDbRow {
  id: string;
  user_id: string;
  currency: string;
  pin_hash: string | null;
  pin_failed_attempts?: number;
  pin_locked_until?: string | null;
  pin_updated_at?: string | null;
  daily_limit: number;
  status: WalletStatus;
  created_at: string;
  updated_at: string;
}

interface LedgerDbRow {
  id: string;
  wallet_id: string;
  entry_type: LedgerEntryType;
  direction: LedgerDirection;
  amount: number;
  currency: string;
  reference_type: string;
  reference_id: string;
  idempotency_key: string;
  metadata_json: string;
  created_at: string;
}

function formatWallet(row: WalletDbRow): WalletRecord {
  return {
    id: row.id,
    userId: row.user_id,
    currency: row.currency,
    hasPin: Boolean(row.pin_hash),
    pinFailedAttempts: row.pin_failed_attempts ?? 0,
    pinLockedUntil: row.pin_locked_until ?? null,
    pinUpdatedAt: row.pin_updated_at ?? null,
    dailyLimit: row.daily_limit,
    status: row.status,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function parseMetadataJson(raw: string): Record<string, unknown> {
  try {
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
  } catch {
    // Fallback objet vide si métadonnées illisibles
  }
  return {};
}

function formatLedgerEntry(row: LedgerDbRow): LedgerEntryRecord {
  return {
    id: row.id,
    walletId: row.wallet_id,
    entryType: row.entry_type,
    direction: row.direction,
    amount: row.amount,
    currency: row.currency,
    referenceType: row.reference_type,
    referenceId: row.reference_id,
    idempotencyKey: row.idempotency_key,
    metadata: parseMetadataJson(row.metadata_json),
    createdAt: row.created_at,
  };
}

/**
 * Fonction pure de calcul du solde à partir d'une suite chronologique de mouvements.
 * Permet de vérifier à tout moment que le solde découle exclusivement du registre immuable.
 */
export function computeBalanceFromEntries(
  entries: ReadonlyArray<Pick<LedgerEntryRecord, 'direction' | 'amount' | 'entryType'>>,
): {
  balance: number;
  totalCredits: number;
  totalDebits: number;
  totalsByType: Record<LedgerEntryType, number>;
} {
  let totalCredits = 0;
  let totalDebits = 0;
  const totalsByType: Record<LedgerEntryType, number> = {
    topup: 0,
    payment: 0,
    earning: 0,
    withdrawal: 0,
    refund: 0,
    commission: 0,
  };

  for (const entry of entries) {
    if (!Number.isSafeInteger(entry.amount) || entry.amount <= 0) {
      throw new AppError(500, 'LEDGER_CORRUPTION', 'Montant invalide détecté dans le registre.');
    }
    if (entry.direction === 'credit') {
      totalCredits += entry.amount;
    } else if (entry.direction === 'debit') {
      totalDebits += entry.amount;
    } else {
      throw new AppError(500, 'LEDGER_CORRUPTION', 'Sens de mouvement invalide dans le registre.');
    }
    totalsByType[entry.entryType] += entry.amount;
  }

  return {
    balance: totalCredits - totalDebits,
    totalCredits,
    totalDebits,
    totalsByType,
  };
}

export async function getWalletByUserId(
  db: D1Database,
  userId: string,
): Promise<WalletRecord | null> {
  const row = await db
    .prepare(
      `SELECT id, user_id, currency, pin_hash, pin_failed_attempts, pin_locked_until, pin_updated_at, daily_limit, status, created_at, updated_at
       FROM wallets
       WHERE user_id = ?
       LIMIT 1`,
    )
    .bind(userId)
    .first<WalletDbRow>();
  return row ? formatWallet(row) : null;
}

export async function ensureUserWallet(
  env: EnvBindings,
  userId: string,
): Promise<WalletRecord> {
  const existing = await getWalletByUserId(env.DB, userId);
  if (existing) return existing;

  const [userRow, countries, walletRules] = await Promise.all([
    env.DB.prepare('SELECT country_code FROM users WHERE id = ? LIMIT 1')
      .bind(userId)
      .first<{ country_code: string }>(),
    getSetting(env, 'countries.enabled'),
    getSetting(env, 'wallet.rules'),
  ]);

  if (!userRow) {
    throw new AppError(404, 'USER_NOT_FOUND', 'Utilisateur introuvable.');
  }

  const matchedCountry = countries.find((item) => item.code === userRow.country_code);
  const currency = (matchedCountry?.currency || env.DEFAULT_CURRENCY || 'XOF').toUpperCase();
  const walletId = `wlt_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`;

  await env.DB.prepare(
    `INSERT OR IGNORE INTO wallets (id, user_id, currency, daily_limit, status)
     VALUES (?, ?, ?, ?, 'active')`,
  )
    .bind(walletId, userId, currency, walletRules.dailyLimitXof)
    .run();

  const created = await getWalletByUserId(env.DB, userId);
  if (!created) {
    throw new AppError(500, 'WALLET_INIT_FAILED', 'Impossible d’initialiser le portefeuille.');
  }
  return created;
}

export async function computeWalletBalance(
  db: D1Database,
  walletId: string,
): Promise<WalletBalanceBreakdown> {
  // Consolidation en 1 seule passe SQL (au lieu de 3 requêtes distinctes sur ledger_entries)
  const row = await db
    .prepare(
      `SELECT
         COALESCE(SUM(CASE WHEN direction = 'credit' THEN amount ELSE -amount END), 0) AS balance,
         COALESCE(SUM(CASE WHEN direction = 'credit' THEN amount ELSE 0 END), 0) AS total_credits,
         COALESCE(SUM(CASE WHEN direction = 'debit' THEN amount ELSE 0 END), 0) AS total_debits,
         COUNT(*) AS entries_count,
         MAX(created_at) AS last_entry_at,
         COALESCE(SUM(CASE
           WHEN direction = 'debit'
            AND entry_type IN ('payment', 'withdrawal')
            AND created_at >= date('now') || ' 00:00:00'
           THEN amount ELSE 0 END), 0) AS daily_spent,
         COALESCE(SUM(CASE WHEN entry_type = 'topup' THEN amount ELSE 0 END), 0) AS topup_total,
         COALESCE(SUM(CASE WHEN entry_type = 'payment' THEN amount ELSE 0 END), 0) AS payment_total,
         COALESCE(SUM(CASE WHEN entry_type = 'earning' THEN amount ELSE 0 END), 0) AS earning_total,
         COALESCE(SUM(CASE WHEN entry_type = 'withdrawal' THEN amount ELSE 0 END), 0) AS withdrawal_total,
         COALESCE(SUM(CASE WHEN entry_type = 'refund' THEN amount ELSE 0 END), 0) AS refund_total,
         COALESCE(SUM(CASE WHEN entry_type = 'commission' THEN amount ELSE 0 END), 0) AS commission_total
       FROM ledger_entries
       WHERE wallet_id = ?`,
    )
    .bind(walletId)
    .first<{
      balance: number;
      total_credits: number;
      total_debits: number;
      entries_count: number;
      last_entry_at: string | null;
      daily_spent: number;
      topup_total: number;
      payment_total: number;
      earning_total: number;
      withdrawal_total: number;
      refund_total: number;
      commission_total: number;
    }>();

  return {
    balance: row?.balance ?? 0,
    totalCredits: row?.total_credits ?? 0,
    totalDebits: row?.total_debits ?? 0,
    entriesCount: row?.entries_count ?? 0,
    dailySpent: row?.daily_spent ?? 0,
    lastEntryAt: row?.last_entry_at ?? null,
    totalsByType: {
      topup: row?.topup_total ?? 0,
      payment: row?.payment_total ?? 0,
      earning: row?.earning_total ?? 0,
      withdrawal: row?.withdrawal_total ?? 0,
      refund: row?.refund_total ?? 0,
      commission: row?.commission_total ?? 0,
    },
  };
}

function validateAppendInput(input: AppendLedgerEntryInput): {
  currency: string;
  referenceType: string;
  referenceId: string;
  idempotencyKey: string;
  metadataJson: string;
} {
  if (!VALID_LEDGER_ENTRY_TYPES.has(input.entryType)) {
    throw new AppError(400, 'VALIDATION_ERROR', 'Type de mouvement comptable invalide.');
  }
  if (!VALID_LEDGER_DIRECTIONS.has(input.direction)) {
    throw new AppError(400, 'VALIDATION_ERROR', 'Sens du mouvement comptable invalide.');
  }
  if (!ALLOWED_DIRECTIONS_BY_TYPE[input.entryType].includes(input.direction)) {
    throw new AppError(
      400,
      'INVALID_LEDGER_DIRECTION',
      `Le sens « ${input.direction} » est interdit pour un mouvement de type « ${input.entryType} ».`,
    );
  }
  if (!Number.isSafeInteger(input.amount) || input.amount <= 0) {
    throw new AppError(
      400,
      'INVALID_AMOUNT',
      'Le montant du mouvement doit être un entier strictement positif.',
    );
  }

  const currency = input.currency.trim().toUpperCase();
  if (!/^[A-Z]{3}$/.test(currency)) {
    throw new AppError(400, 'VALIDATION_ERROR', 'Devise invalide (code ISO à 3 lettres attendu).');
  }

  const referenceType = input.referenceType.trim();
  const referenceId = input.referenceId.trim();
  if (referenceType.length < 2 || referenceType.length > 64) {
    throw new AppError(400, 'VALIDATION_ERROR', 'Type de référence comptable invalide.');
  }
  if (referenceId.length < 2 || referenceId.length > 128) {
    throw new AppError(400, 'VALIDATION_ERROR', 'Identifiant de référence comptable invalide.');
  }

  const idempotencyKey = input.idempotencyKey.trim();
  if (idempotencyKey.length < 3 || idempotencyKey.length > 128) {
    throw new AppError(
      400,
      'VALIDATION_ERROR',
      'Clé d’idempotence obligatoire (3 à 128 caractères).',
    );
  }

  const metadataJson = JSON.stringify(input.metadata ?? {});
  if (metadataJson.length > 4096) {
    throw new AppError(400, 'VALIDATION_ERROR', 'Métadonnées comptables trop volumineuses.');
  }

  return { currency, referenceType, referenceId, idempotencyKey, metadataJson };
}

function isUniqueConstraintError(err: unknown, fragment?: string): boolean {
  const msg = err instanceof Error ? err.message : String(err ?? '');
  if (!/UNIQUE constraint failed/i.test(msg)) return false;
  return fragment ? msg.toLowerCase().includes(fragment.toLowerCase()) : true;
}

async function resolveExistingIdempotentEntry(
  db: D1Database,
  input: AppendLedgerEntryInput,
  cleanCurrency: string,
  idempotencyKey: string,
): Promise<AppendLedgerEntryResult | null> {
  const existingByKey = await db
    .prepare(
      `SELECT id, wallet_id, entry_type, direction, amount, currency, reference_type, reference_id, idempotency_key, metadata_json, created_at
       FROM ledger_entries
       WHERE idempotency_key = ?
       LIMIT 1`,
    )
    .bind(idempotencyKey)
    .first<LedgerDbRow>();

  if (!existingByKey) return null;

  const matches =
    existingByKey.wallet_id === input.walletId &&
    existingByKey.entry_type === input.entryType &&
    existingByKey.direction === input.direction &&
    existingByKey.amount === input.amount &&
    existingByKey.currency.toUpperCase() === cleanCurrency;

  if (!matches) {
    throw new AppError(
      409,
      'IDEMPOTENCY_CONFLICT',
      'Cette clé d’idempotence a déjà été utilisée avec des paramètres différents.',
    );
  }

  const breakdown = await computeWalletBalance(db, input.walletId);
  return {
    entry: formatLedgerEntry(existingByKey),
    duplicate: true,
    balanceAfter: breakdown.balance,
  };
}

/**
 * Inscrit un mouvement immuable dans `ledger_entries` (écriture unique, jamais modifiée).
 * - Idempotent par `idempotencyKey`, y compris en cas de requêtes concurrentes simultanées.
 * - Détecte tout conflit de paramètres sur une clé d'idempotence déjà utilisée.
 * - Empêche atomiquement tout solde négatif sur les débits (sauf `allowNegativeBalance`).
 */
export async function appendLedgerEntry(
  db: D1Database,
  input: AppendLedgerEntryInput,
): Promise<AppendLedgerEntryResult> {
  const clean = validateAppendInput(input);

  const walletRow = await db
    .prepare(
      `SELECT id, user_id, currency, pin_hash, daily_limit, status, created_at, updated_at
       FROM wallets
       WHERE id = ?
       LIMIT 1`,
    )
    .bind(input.walletId)
    .first<WalletDbRow>();

  if (!walletRow) {
    throw new AppError(404, 'WALLET_NOT_FOUND', 'Portefeuille introuvable.');
  }

  if (walletRow.currency.toUpperCase() !== clean.currency) {
    throw new AppError(
      409,
      'WALLET_CURRENCY_MISMATCH',
      `Devise incompatible : le portefeuille est en ${walletRow.currency}, mouvement reçu en ${clean.currency}.`,
    );
  }

  // Vérification d'idempotence avant écriture
  const prior = await resolveExistingIdempotentEntry(
    db,
    input,
    clean.currency,
    clean.idempotencyKey,
  );
  if (prior) {
    return prior;
  }

  if (walletRow.status !== 'active' && !input.allowOnFrozenWallet) {
    throw new AppError(
      403,
      'WALLET_FROZEN',
      'Ce portefeuille est temporairement gelé. Opération refusée.',
    );
  }

  const entryId = `ldg_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`;

  try {
    if (input.direction === 'debit' && !input.allowNegativeBalance) {
      // Écriture atomique conditionnelle : le débit n'est inséré que si le solde réel calculé dans ledger_entries >= amount
      const res = await db
        .prepare(
          `INSERT OR IGNORE INTO ledger_entries (
             id, wallet_id, entry_type, direction, amount, currency,
             reference_type, reference_id, idempotency_key, metadata_json
           )
           SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
           WHERE (
             SELECT COALESCE(SUM(CASE WHEN direction = 'credit' THEN amount ELSE -amount END), 0)
             FROM ledger_entries
             WHERE wallet_id = ?
           ) >= ?`,
        )
        .bind(
          entryId,
          input.walletId,
          input.entryType,
          input.direction,
          input.amount,
          clean.currency,
          clean.referenceType,
          clean.referenceId,
          clean.idempotencyKey,
          clean.metadataJson,
          input.walletId,
          input.amount,
        )
        .run();

      const changes = res.meta?.changes ?? 0;
      if (changes === 0) {
        const concurrent = await resolveExistingIdempotentEntry(
          db,
          input,
          clean.currency,
          clean.idempotencyKey,
        );
        if (concurrent) {
          return concurrent;
        }
        throw new AppError(
          409,
          'INSUFFICIENT_BALANCE',
          'Solde insuffisant dans le portefeuille pour effectuer cette opération.',
        );
      }
    } else {
      const res = await db
        .prepare(
          `INSERT OR IGNORE INTO ledger_entries (
             id, wallet_id, entry_type, direction, amount, currency,
             reference_type, reference_id, idempotency_key, metadata_json
           )
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .bind(
          entryId,
          input.walletId,
          input.entryType,
          input.direction,
          input.amount,
          clean.currency,
          clean.referenceType,
          clean.referenceId,
          clean.idempotencyKey,
          clean.metadataJson,
        )
        .run();

      if ((res.meta?.changes ?? 0) === 0) {
        const concurrent = await resolveExistingIdempotentEntry(
          db,
          input,
          clean.currency,
          clean.idempotencyKey,
        );
        if (concurrent) {
          return concurrent;
        }
        throw new AppError(500, 'LEDGER_WRITE_FAILED', 'Échec d’écriture dans le registre.');
      }
    }
  } catch (err) {
    // Course concurrente sur la même clé d'idempotence : résolution idempotente sans double écriture ni erreur 500
    if (isUniqueConstraintError(err, 'idempotency_key') || isUniqueConstraintError(err)) {
      const concurrent = await resolveExistingIdempotentEntry(
        db,
        input,
        clean.currency,
        clean.idempotencyKey,
      );
      if (concurrent) {
        return concurrent;
      }
    }
    throw err;
  }

  const [createdRow, breakdown] = await Promise.all([
    db
      .prepare(
        `SELECT id, wallet_id, entry_type, direction, amount, currency, reference_type, reference_id, idempotency_key, metadata_json, created_at
         FROM ledger_entries
         WHERE id = ?
         LIMIT 1`,
      )
      .bind(entryId)
      .first<LedgerDbRow>(),
    computeWalletBalance(db, input.walletId),
  ]);

  if (!createdRow) {
    throw new AppError(500, 'LEDGER_WRITE_FAILED', 'Échec de vérification de l’écriture comptable.');
  }

  return {
    entry: formatLedgerEntry(createdRow),
    duplicate: false,
    balanceAfter: breakdown.balance,
  };
}

export interface ListLedgerQuery {
  entryType?: LedgerEntryType;
  direction?: LedgerDirection;
  limit: number;
  offset: number;
}

export async function listWalletLedgerEntries(
  db: D1Database,
  walletId: string,
  query: ListLedgerQuery,
): Promise<{
  entries: LedgerEntryRecord[];
  total: number;
  limit: number;
  offset: number;
  hasMore: boolean;
}> {
  const conditions = ['wallet_id = ?'];
  const bindings: unknown[] = [walletId];

  if (query.entryType) {
    conditions.push('entry_type = ?');
    bindings.push(query.entryType);
  }
  if (query.direction) {
    conditions.push('direction = ?');
    bindings.push(query.direction);
  }

  const whereSql = `WHERE ${conditions.join(' AND ')}`;

  const [countRow, rowsRes] = await Promise.all([
    db
      .prepare(`SELECT COUNT(*) AS total FROM ledger_entries ${whereSql}`)
      .bind(...bindings)
      .first<{ total: number }>(),
    db
      .prepare(
        `SELECT id, wallet_id, entry_type, direction, amount, currency, reference_type, reference_id, idempotency_key, metadata_json, created_at
         FROM ledger_entries
         ${whereSql}
         ORDER BY created_at DESC, rowid DESC
         LIMIT ? OFFSET ?`,
      )
      .bind(...bindings, query.limit, query.offset)
      .all<LedgerDbRow>(),
  ]);

  const total = countRow?.total ?? 0;
  const entries = rowsRes.results.map(formatLedgerEntry);

  return {
    entries,
    total,
    limit: query.limit,
    offset: query.offset,
    hasMore: query.offset + entries.length < total,
  };
}

export async function verifyWalletLedgerIntegrity(
  db: D1Database,
  walletId: string,
): Promise<WalletLedgerIntegrityReport> {
  const [walletRow, breakdown, allRows] = await Promise.all([
    db
      .prepare('SELECT id, currency FROM wallets WHERE id = ? LIMIT 1')
      .bind(walletId)
      .first<{ id: string; currency: string }>(),
    computeWalletBalance(db, walletId),
    db
      .prepare(
        `SELECT id, wallet_id, entry_type, direction, amount, currency, reference_type, reference_id, idempotency_key, metadata_json, created_at
         FROM ledger_entries
         WHERE wallet_id = ?
         ORDER BY rowid ASC`,
      )
      .bind(walletId)
      .all<LedgerDbRow>(),
  ]);

  if (!walletRow) {
    throw new AppError(404, 'WALLET_NOT_FOUND', 'Portefeuille introuvable.');
  }

  const issues: string[] = [];
  let running = 0;
  const entries = allRows.results.map(formatLedgerEntry);

  for (const entry of entries) {
    if (entry.currency.toUpperCase() !== walletRow.currency.toUpperCase()) {
      issues.push(`Devise incohérente sur ${entry.id}: ${entry.currency}`);
    }
    if (!ALLOWED_DIRECTIONS_BY_TYPE[entry.entryType]?.includes(entry.direction)) {
      issues.push(`Direction incohérente sur ${entry.id}: ${entry.entryType}/${entry.direction}`);
    }
    running += entry.direction === 'credit' ? entry.amount : -entry.amount;
    if (running < 0) {
      issues.push(`Solde intermédiaire négatif (${running}) détecté sur ${entry.id}`);
    }
  }

  const pure = computeBalanceFromEntries(entries);
  if (pure.balance !== breakdown.balance || running !== breakdown.balance) {
    issues.push(
      `Écart de rapprochement : SQL=${breakdown.balance}, calculé=${pure.balance}, cumul=${running}`,
    );
  }

  return {
    valid: issues.length === 0,
    entriesCount: entries.length,
    sqlBalance: breakdown.balance,
    computedBalance: pure.balance,
    issues,
  };
}
