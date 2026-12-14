import type { EnvBindings } from '../types/env';
import { recordAdminAuditLog } from './admin-audit';
import { AppError } from './errors';
import { appendLedgerEntry, computeWalletBalance, ensureUserWallet } from './ledger';
import { recordSecurityEvent } from './security-alerts';
import { getManualMoneyPolicy } from './payment-providers';
import { getSetting } from './settings';
import type { SmsProvider } from './sms';
import {
  executeProtectedWalletDebit,
  type UnusualOperationAssessment,
} from './wallet-security';

export type WithdrawalStatus = 'pending' | 'approved' | 'rejected' | 'cancelled' | 'completed';
export type WithdrawalRequesterRole = 'seller' | 'courier';

export const VALID_WITHDRAWAL_STATUSES = new Set<WithdrawalStatus>([
  'pending',
  'approved',
  'rejected',
  'cancelled',
  'completed',
]);

export interface WithdrawalRecord {
  id: string;
  userId: string;
  walletId: string;
  requesterRole: WithdrawalRequesterRole;
  amount: number;
  currency: string;
  destinationPhone: string;
  operatorName: string | null;
  approvalMode: 'manual' | 'auto';
  delayHours: number;
  eligibleAt: string;
  status: WithdrawalStatus;
  debitLedgerEntryId: string;
  refundLedgerEntryId: string | null;
  payoutReference: string | null;
  rejectionReason: string | null;
  reviewedBy: string | null;
  reviewedAt: string | null;
  completedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface AdminWithdrawalRecord extends WithdrawalRecord {
  userFullName: string | null;
  userEmail: string | null;
  userPhone: string | null;
}

interface WithdrawalDbRow {
  id: string;
  user_id: string;
  wallet_id: string;
  requester_role: WithdrawalRequesterRole;
  amount: number;
  currency: string;
  destination_phone: string;
  operator_name: string | null;
  approval_mode: 'manual' | 'auto';
  delay_hours: number;
  eligible_at: string;
  status: WithdrawalStatus;
  debit_ledger_entry_id: string;
  refund_ledger_entry_id: string | null;
  payout_reference: string | null;
  rejection_reason: string | null;
  reviewed_by: string | null;
  reviewed_at: string | null;
  completed_at: string | null;
  created_at: string;
  updated_at: string;
}

interface AdminWithdrawalDbRow extends WithdrawalDbRow {
  user_full_name: string | null;
  user_email: string | null;
  user_phone: string | null;
}

function formatSqlDate(date: Date): string {
  return date.toISOString().replace('T', ' ').slice(0, 19);
}

function parseSqlUtcMs(sqlDate: string): number {
  const iso = sqlDate.includes('T') ? sqlDate : `${sqlDate.replace(' ', 'T')}Z`;
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? ms : 0;
}

function formatWithdrawal(row: WithdrawalDbRow): WithdrawalRecord {
  return {
    id: row.id,
    userId: row.user_id,
    walletId: row.wallet_id,
    requesterRole: row.requester_role,
    amount: row.amount,
    currency: row.currency,
    destinationPhone: row.destination_phone,
    operatorName: row.operator_name,
    approvalMode: row.approval_mode,
    delayHours: row.delay_hours,
    eligibleAt: row.eligible_at,
    status: row.status,
    debitLedgerEntryId: row.debit_ledger_entry_id,
    refundLedgerEntryId: row.refund_ledger_entry_id,
    payoutReference: row.payout_reference,
    rejectionReason: row.rejection_reason,
    reviewedBy: row.reviewed_by,
    reviewedAt: row.reviewed_at,
    completedAt: row.completed_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function formatAdminWithdrawal(row: AdminWithdrawalDbRow): AdminWithdrawalRecord {
  return {
    ...formatWithdrawal(row),
    userFullName: row.user_full_name,
    userEmail: row.user_email,
    userPhone: row.user_phone,
  };
}

function normalizeDestinationPhone(raw: unknown): string {
  if (typeof raw !== 'string') {
    throw new AppError(
      400,
      'VALIDATION_ERROR',
      'Un numéro Mobile Money valide est obligatoire pour le retrait.',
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

export function parseWithdrawalStatusFilter(
  raw: string | undefined,
): WithdrawalStatus | undefined {
  if (!raw || raw.trim() === '') return undefined;
  const clean = raw.trim().toLowerCase();
  if (VALID_WITHDRAWAL_STATUSES.has(clean as WithdrawalStatus)) {
    return clean as WithdrawalStatus;
  }
  throw new AppError(
    400,
    'VALIDATION_ERROR',
    'Statut de retrait invalide (pending, approved, rejected, cancelled ou completed).',
  );
}

export async function createWithdrawalRequest(
  env: EnvBindings,
  params: {
    userId: string;
    userRoles: readonly string[];
    amount: number;
    pin: string;
    destinationPhone: unknown;
    operatorName?: unknown;
    clientIdempotencyKey?: string;
    ipAddress: string | null;
    deviceInfo: string | null;
    requestId?: string;
    smsProvider?: SmsProvider;
  },
): Promise<{
  withdrawal: WithdrawalRecord;
  idempotentReplay: boolean;
  balanceAfter: number;
  unusualOperation: UnusualOperationAssessment | null;
}> {
  const requesterRole: WithdrawalRequesterRole | null = params.userRoles.includes('seller')
    ? 'seller'
    : params.userRoles.includes('courier')
      ? 'courier'
      : null;

  if (!requesterRole) {
    throw new AppError(
      403,
      'ROLE_FORBIDDEN',
      'Les demandes de retrait sont réservées aux vendeurs et livreurs validés.',
    );
  }

  if (!Number.isSafeInteger(params.amount) || params.amount <= 0) {
    throw new AppError(
      400,
      'VALIDATION_ERROR',
      'Le montant du retrait doit être un entier strictement positif.',
    );
  }

  let rawDestinationPhone = params.destinationPhone;
  let rawOperatorName = params.operatorName;

  if (
    rawDestinationPhone === undefined ||
    rawDestinationPhone === null ||
    (typeof rawDestinationPhone === 'string' && rawDestinationPhone.trim() === '')
  ) {
    const tableName = requesterRole === 'seller' ? 'seller_settings' : 'courier_settings';
    const savedPayout = await env.DB.prepare(
      `SELECT payout_phone, payout_operator FROM ${tableName} WHERE user_id = ? LIMIT 1`,
    )
      .bind(params.userId)
      .first<{ payout_phone: string | null; payout_operator: string | null }>();
    if (savedPayout?.payout_phone) {
      rawDestinationPhone = savedPayout.payout_phone;
    }
    if (
      (rawOperatorName === undefined ||
        rawOperatorName === null ||
        (typeof rawOperatorName === 'string' && rawOperatorName.trim() === '')) &&
      savedPayout?.payout_operator
    ) {
      rawOperatorName = savedPayout.payout_operator;
    }
  }

  const destinationPhone = normalizeDestinationPhone(rawDestinationPhone);
  const operatorName =
    typeof rawOperatorName === 'string' && rawOperatorName.trim().length > 0
      ? rawOperatorName.trim().slice(0, 60)
      : null;

  const rawClientKey = params.clientIdempotencyKey?.trim() ?? '';
  if (rawClientKey && (rawClientKey.length < 6 || rawClientKey.length > 128)) {
    throw new AppError(
      400,
      'VALIDATION_ERROR',
      'La clé d’idempotence doit contenir entre 6 et 128 caractères.',
    );
  }
  const scopedKey = rawClientKey ? `${params.userId}:${rawClientKey}` : null;

  const [userRow, wallet, walletRules, paymentMethodsMap] = await Promise.all([
    env.DB.prepare('SELECT country_code, phone FROM users WHERE id = ? LIMIT 1')
      .bind(params.userId)
      .first<{ country_code: string; phone: string | null }>(),
    ensureUserWallet(env, params.userId),
    getSetting(env, 'wallet.rules'),
    getSetting(env, 'payments.methods'),
  ]);

  if (scopedKey) {
    const existing = await env.DB.prepare(
      'SELECT * FROM withdrawal_requests WHERE client_idempotency_key = ? LIMIT 1',
    )
      .bind(scopedKey)
      .first<WithdrawalDbRow>();
    if (existing) {
      if (existing.amount !== params.amount || existing.destination_phone !== destinationPhone) {
        throw new AppError(
          409,
          'IDEMPOTENCY_CONFLICT',
          'Cette clé d’idempotence correspond déjà à une demande de retrait différente.',
        );
      }
      const breakdown = await computeWalletBalance(env.DB, wallet.id);
      return {
        withdrawal: formatWithdrawal(existing),
        idempotentReplay: true,
        balanceAfter: breakdown.balance,
        unusualOperation: null,
      };
    }
  }

  if (params.amount < walletRules.minWithdrawalXof) {
    throw new AppError(
      400,
      'AMOUNT_BELOW_MINIMUM',
      `Le montant minimum de retrait est de ${walletRules.minWithdrawalXof} ${wallet.currency}.`,
      { minWithdrawal: walletRules.minWithdrawalXof },
    );
  }

  const countryCode = (userRow?.country_code || env.DEFAULT_COUNTRY || 'BF').toUpperCase();
  const countryMethods = paymentMethodsMap[countryCode] ?? paymentMethodsMap.BF;
  if (!countryMethods?.mobile_money?.enabled) {
    throw new AppError(
      403,
      'PAYMENT_METHOD_DISABLED',
      'Les retraits vers Mobile Money sont temporairement désactivés pour votre pays.',
    );
  }

  const wdrId = `wdr_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`;

  // Débit protégé par PIN, plafond journalier, solde suffisant et détection d'anomalies
  const manualPolicy = await getManualMoneyPolicy(env);
  const effectiveApprovalMode = manualPolicy.enforceManualWithdrawals
    ? 'manual'
    : walletRules.withdrawalApproval;

  const debitResult = await executeProtectedWalletDebit(env, {
    userId: params.userId,
    amount: params.amount,
    pin: params.pin,
    entryType: 'withdrawal',
    referenceType: 'withdrawal_request',
    referenceId: wdrId,
    idempotencyKey: `wdr_debit_${wdrId}`,
    metadata: {
      requesterRole,
      destinationPhone,
      operatorName,
      approvalMode: effectiveApprovalMode,
      delayHours: walletRules.withdrawalDelayHours,
    },
    ipAddress: params.ipAddress,
    deviceInfo: params.deviceInfo,
    requestId: params.requestId,
    smsProvider: params.smsProvider,
  });

  const delayHours = walletRules.withdrawalDelayHours;
  const nowMs = Date.now();
  const eligibleAt = formatSqlDate(new Date(nowMs + delayHours * 3600 * 1000));
  const approvalMode = effectiveApprovalMode;

  let status: WithdrawalStatus = 'pending';
  let payoutReference: string | null = null;
  let completedAt: string | null = null;

  if (approvalMode === 'auto') {
    if (delayHours === 0) {
      status = 'completed';
      payoutReference = `momo_auto_${crypto.randomUUID().replace(/-/g, '').slice(0, 12)}`;
      completedAt = formatSqlDate(new Date(nowMs));
    } else {
      status = 'approved';
      payoutReference = `momo_sched_${crypto.randomUUID().replace(/-/g, '').slice(0, 12)}`;
    }
  }

  await env.DB.prepare(
    `INSERT INTO withdrawal_requests (
       id, user_id, wallet_id, requester_role, amount, currency, destination_phone, operator_name,
       approval_mode, delay_hours, eligible_at, status, debit_ledger_entry_id, payout_reference,
       completed_at, client_idempotency_key
     )
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  )
    .bind(
      wdrId,
      params.userId,
      wallet.id,
      requesterRole,
      params.amount,
      wallet.currency,
      destinationPhone,
      operatorName,
      approvalMode,
      delayHours,
      eligibleAt,
      status,
      debitResult.ledger.entry.id,
      payoutReference,
      completedAt,
      scopedKey,
    )
    .run();

  await recordSecurityEvent(env.DB, {
    userId: params.userId,
    eventType: 'wallet_withdrawal_requested',
    ipAddress: params.ipAddress,
    deviceInfo: params.deviceInfo,
    details: {
      withdrawalId: wdrId,
      requesterRole,
      amount: params.amount,
      currency: wallet.currency,
      destinationPhone,
      approvalMode,
      delayHours,
      status,
    },
  });

  const notifBody =
    status === 'completed'
      ? `Votre retrait de ${params.amount} ${wallet.currency} vers ${destinationPhone} a été validé automatiquement (réf. ${payoutReference}).`
      : status === 'approved'
        ? `Votre retrait de ${params.amount} ${wallet.currency} vers ${destinationPhone} est approuvé automatiquement et programmé après le délai de ${delayHours} h.`
        : `Votre demande de retrait de ${params.amount} ${wallet.currency} vers ${destinationPhone} est en attente de validation finance (délai indicatif : ${delayHours} h).`;

  await env.DB.prepare(
    `INSERT INTO notifications (id, user_id, channel, title, body)
     VALUES (?, ?, 'in_app', ?, ?)`,
  )
    .bind(
      `notif_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`,
      params.userId,
      'Demande de retrait enregistrée',
      notifBody,
    )
    .run();

  const created = await env.DB.prepare('SELECT * FROM withdrawal_requests WHERE id = ? LIMIT 1')
    .bind(wdrId)
    .first<WithdrawalDbRow>();

  return {
    withdrawal: formatWithdrawal(created!),
    idempotentReplay: false,
    balanceAfter: debitResult.ledger.balanceAfter,
    unusualOperation: debitResult.unusualOperation,
  };
}

export async function listUserWithdrawals(
  env: EnvBindings,
  userId: string,
  options: { status?: WithdrawalStatus; limit: number; offset: number },
): Promise<{
  withdrawals: WithdrawalRecord[];
  total: number;
  limit: number;
  offset: number;
  hasMore: boolean;
  rules: {
    minWithdrawalXof: number;
    withdrawalDelayHours: number;
    withdrawalApproval: 'manual' | 'auto';
  };
}> {
  const walletRules = await getSetting(env, 'wallet.rules');

  const conditions = ['user_id = ?'];
  const bindings: unknown[] = [userId];
  if (options.status) {
    conditions.push('status = ?');
    bindings.push(options.status);
  }
  const whereSql = `WHERE ${conditions.join(' AND ')}`;

  const [countRow, rowsRes] = await Promise.all([
    env.DB.prepare(`SELECT COUNT(*) AS total FROM withdrawal_requests ${whereSql}`)
      .bind(...bindings)
      .first<{ total: number }>(),
    env.DB.prepare(
      `SELECT * FROM withdrawal_requests
       ${whereSql}
       ORDER BY created_at DESC, rowid DESC
       LIMIT ? OFFSET ?`,
    )
      .bind(...bindings, options.limit, options.offset)
      .all<WithdrawalDbRow>(),
  ]);

  const total = countRow?.total ?? 0;
  const withdrawals = rowsRes.results.map(formatWithdrawal);

  return {
    withdrawals,
    total,
    limit: options.limit,
    offset: options.offset,
    hasMore: options.offset + withdrawals.length < total,
    rules: {
      minWithdrawalXof: walletRules.minWithdrawalXof,
      withdrawalDelayHours: walletRules.withdrawalDelayHours,
      withdrawalApproval: walletRules.withdrawalApproval,
    },
  };
}

export async function cancelUserWithdrawalRequest(
  env: EnvBindings,
  params: {
    userId: string;
    withdrawalId: string;
    ipAddress: string | null;
    deviceInfo: string | null;
  },
): Promise<{ withdrawal: WithdrawalRecord; balanceAfter: number }> {
  const row = await env.DB.prepare(
    'SELECT * FROM withdrawal_requests WHERE id = ? AND user_id = ? LIMIT 1',
  )
    .bind(params.withdrawalId, params.userId)
    .first<WithdrawalDbRow>();

  if (!row) {
    throw new AppError(404, 'WITHDRAWAL_NOT_FOUND', 'Demande de retrait introuvable.');
  }

  if (row.status !== 'pending') {
    throw new AppError(
      409,
      'INVALID_WITHDRAWAL_STATUS',
      'Seule une demande de retrait en attente peut être annulée.',
    );
  }

  const updateRes = await env.DB.prepare(
    `UPDATE withdrawal_requests
     SET status = 'cancelled',
         completed_at = datetime('now'),
         updated_at = datetime('now')
     WHERE id = ? AND user_id = ? AND status = 'pending'`,
  )
    .bind(row.id, params.userId)
    .run();

  if ((updateRes.meta?.changes ?? 0) === 0) {
    throw new AppError(
      409,
      'INVALID_WITHDRAWAL_STATUS',
      'Cette demande de retrait a déjà été traitée.',
    );
  }

  const refundResult = await appendLedgerEntry(env.DB, {
    walletId: row.wallet_id,
    entryType: 'refund',
    direction: 'credit',
    amount: row.amount,
    currency: row.currency,
    referenceType: 'withdrawal_cancel',
    referenceId: row.id,
    idempotencyKey: `wdr_refund_${row.id}`,
    allowOnFrozenWallet: true,
    metadata: {
      withdrawalId: row.id,
      reason: 'cancelled_by_user',
    },
  });

  await env.DB.prepare(
    `UPDATE withdrawal_requests
     SET refund_ledger_entry_id = ?,
         updated_at = datetime('now')
     WHERE id = ?`,
  )
    .bind(refundResult.entry.id, row.id)
    .run();

  await recordSecurityEvent(env.DB, {
    userId: params.userId,
    eventType: 'wallet_withdrawal_cancelled',
    ipAddress: params.ipAddress,
    deviceInfo: params.deviceInfo,
    details: {
      withdrawalId: row.id,
      amount: row.amount,
      refundLedgerEntryId: refundResult.entry.id,
    },
  });

  await env.DB.prepare(
    `INSERT INTO notifications (id, user_id, channel, title, body)
     VALUES (?, ?, 'in_app', ?, ?)`,
  )
    .bind(
      `notif_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`,
      params.userId,
      'Demande de retrait annulée',
      `Votre retrait de ${row.amount} ${row.currency} a été annulé et recrédité sur votre portefeuille.`,
    )
    .run();

  const updated = await env.DB.prepare('SELECT * FROM withdrawal_requests WHERE id = ? LIMIT 1')
    .bind(row.id)
    .first<WithdrawalDbRow>();

  return {
    withdrawal: formatWithdrawal(updated!),
    balanceAfter: refundResult.balanceAfter,
  };
}

export async function listAdminWithdrawals(
  env: EnvBindings,
  options: { status?: WithdrawalStatus; limit: number; offset: number },
): Promise<{
  withdrawals: AdminWithdrawalRecord[];
  total: number;
  limit: number;
  offset: number;
  hasMore: boolean;
  summary: {
    pendingCount: number;
    pendingAmount: number;
    completedCount: number;
    rejectedCount: number;
  };
}> {
  const conditions: string[] = [];
  const bindings: unknown[] = [];
  if (options.status) {
    conditions.push('w.status = ?');
    bindings.push(options.status);
  }
  const whereSql = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';

  const [countRow, rowsRes, summaryRow] = await Promise.all([
    env.DB.prepare(`SELECT COUNT(*) AS total FROM withdrawal_requests w ${whereSql}`)
      .bind(...bindings)
      .first<{ total: number }>(),
    env.DB.prepare(
      `SELECT
         w.*,
         u.full_name AS user_full_name,
         u.email AS user_email,
         u.phone AS user_phone
       FROM withdrawal_requests w
       LEFT JOIN users u ON u.id = w.user_id
       ${whereSql}
       ORDER BY
         CASE w.status WHEN 'pending' THEN 0 WHEN 'approved' THEN 1 ELSE 2 END ASC,
         w.created_at DESC,
         w.rowid DESC
       LIMIT ? OFFSET ?`,
    )
      .bind(...bindings, options.limit, options.offset)
      .all<AdminWithdrawalDbRow>(),
    env.DB.prepare(
      `SELECT
         COALESCE(SUM(CASE WHEN status = 'pending' THEN 1 ELSE 0 END), 0) AS pending_count,
         COALESCE(SUM(CASE WHEN status = 'pending' THEN amount ELSE 0 END), 0) AS pending_amount,
         COALESCE(SUM(CASE WHEN status = 'completed' THEN 1 ELSE 0 END), 0) AS completed_count,
         COALESCE(SUM(CASE WHEN status = 'rejected' THEN 1 ELSE 0 END), 0) AS rejected_count
       FROM withdrawal_requests`,
    ).first<{
      pending_count: number;
      pending_amount: number;
      completed_count: number;
      rejected_count: number;
    }>(),
  ]);

  const total = countRow?.total ?? 0;
  const withdrawals = rowsRes.results.map(formatAdminWithdrawal);

  return {
    withdrawals,
    total,
    limit: options.limit,
    offset: options.offset,
    hasMore: options.offset + withdrawals.length < total,
    summary: {
      pendingCount: summaryRow?.pending_count ?? 0,
      pendingAmount: summaryRow?.pending_amount ?? 0,
      completedCount: summaryRow?.completed_count ?? 0,
      rejectedCount: summaryRow?.rejected_count ?? 0,
    },
  };
}

export async function approveAdminWithdrawal(
  env: EnvBindings,
  params: {
    withdrawalId: string;
    adminId: string;
    payoutReference?: string;
    bypassDelay?: boolean;
    smsProvider?: SmsProvider;
  },
): Promise<{ withdrawal: AdminWithdrawalRecord }> {
  const row = await env.DB.prepare(
    `SELECT w.*, u.full_name AS user_full_name, u.email AS user_email, u.phone AS user_phone
     FROM withdrawal_requests w
     LEFT JOIN users u ON u.id = w.user_id
     WHERE w.id = ?
     LIMIT 1`,
  )
    .bind(params.withdrawalId)
    .first<AdminWithdrawalDbRow>();

  if (!row) {
    throw new AppError(404, 'WITHDRAWAL_NOT_FOUND', 'Demande de retrait introuvable.');
  }

  if (row.status !== 'pending' && row.status !== 'approved') {
    throw new AppError(
      409,
      'INVALID_WITHDRAWAL_STATUS',
      `Impossible d’approuver une demande déjà au statut « ${row.status} ».`,
    );
  }

  const eligibleMs = parseSqlUtcMs(row.eligible_at);
  if (!params.bypassDelay && eligibleMs > Date.now()) {
    throw new AppError(
      409,
      'WITHDRAWAL_DELAY_NOT_ELAPSED',
      `Le délai réglementaire de ${row.delay_hours} h n’est pas encore écoulé (éligible le ${row.eligible_at}).`,
      { eligibleAt: row.eligible_at, delayHours: row.delay_hours },
    );
  }

  const cleanRef =
    params.payoutReference?.trim() ||
    row.payout_reference ||
    `momo_out_${crypto.randomUUID().replace(/-/g, '').slice(0, 12)}`;

  const updateRes = await env.DB.prepare(
    `UPDATE withdrawal_requests
     SET status = 'completed',
         payout_reference = ?,
         reviewed_by = ?,
         reviewed_at = datetime('now'),
         completed_at = datetime('now'),
         updated_at = datetime('now')
     WHERE id = ? AND status IN ('pending', 'approved')`,
  )
    .bind(cleanRef, params.adminId, row.id)
    .run();

  if ((updateRes.meta?.changes ?? 0) === 0) {
    throw new AppError(409, 'INVALID_WITHDRAWAL_STATUS', 'Cette demande a déjà été traitée.');
  }

  await recordAdminAuditLog(env.DB, {
    adminId: params.adminId,
    action: 'withdrawal_approved',
    targetType: 'withdrawal_request',
    targetId: row.id,
    details: {
      userId: row.user_id,
      amount: row.amount,
      currency: row.currency,
      destinationPhone: row.destination_phone,
      payoutReference: cleanRef,
      bypassDelay: Boolean(params.bypassDelay),
    },
  });

  await env.DB.prepare(
    `INSERT INTO notifications (id, user_id, channel, title, body)
     VALUES (?, ?, 'in_app', ?, ?)`,
  )
    .bind(
      `notif_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`,
      row.user_id,
      'Retrait validé et versé',
      `Votre retrait de ${row.amount} ${row.currency} vers ${row.destination_phone} a été versé (réf. ${cleanRef}).`,
    )
    .run();

  if (params.smsProvider && row.user_phone) {
    await params.smsProvider.send({
      to: row.user_phone,
      purpose: 'security_alert',
      body: `NRISA : votre retrait de ${row.amount} ${row.currency} vers ${row.destination_phone} a été validé (réf. ${cleanRef}).`,
    });
  }

  const updated = await env.DB.prepare(
    `SELECT w.*, u.full_name AS user_full_name, u.email AS user_email, u.phone AS user_phone
     FROM withdrawal_requests w
     LEFT JOIN users u ON u.id = w.user_id
     WHERE w.id = ?
     LIMIT 1`,
  )
    .bind(row.id)
    .first<AdminWithdrawalDbRow>();

  return { withdrawal: formatAdminWithdrawal(updated!) };
}

export async function rejectAdminWithdrawal(
  env: EnvBindings,
  params: {
    withdrawalId: string;
    adminId: string;
    reason: string;
    smsProvider?: SmsProvider;
  },
): Promise<{ withdrawal: AdminWithdrawalRecord; balanceAfter: number }> {
  const cleanReason = params.reason.trim();
  if (cleanReason.length < 5 || cleanReason.length > 500) {
    throw new AppError(
      400,
      'VALIDATION_ERROR',
      'Un motif de refus explicite est obligatoire (5 à 500 caractères).',
    );
  }

  const row = await env.DB.prepare(
    `SELECT w.*, u.full_name AS user_full_name, u.email AS user_email, u.phone AS user_phone
     FROM withdrawal_requests w
     LEFT JOIN users u ON u.id = w.user_id
     WHERE w.id = ?
     LIMIT 1`,
  )
    .bind(params.withdrawalId)
    .first<AdminWithdrawalDbRow>();

  if (!row) {
    throw new AppError(404, 'WITHDRAWAL_NOT_FOUND', 'Demande de retrait introuvable.');
  }

  if (row.status !== 'pending' && row.status !== 'approved') {
    throw new AppError(
      409,
      'INVALID_WITHDRAWAL_STATUS',
      `Impossible de refuser une demande déjà au statut « ${row.status} ».`,
    );
  }

  const updateRes = await env.DB.prepare(
    `UPDATE withdrawal_requests
     SET status = 'rejected',
         rejection_reason = ?,
         reviewed_by = ?,
         reviewed_at = datetime('now'),
         completed_at = datetime('now'),
         updated_at = datetime('now')
     WHERE id = ? AND status IN ('pending', 'approved')`,
  )
    .bind(cleanReason, params.adminId, row.id)
    .run();

  if ((updateRes.meta?.changes ?? 0) === 0) {
    throw new AppError(409, 'INVALID_WITHDRAWAL_STATUS', 'Cette demande a déjà été traitée.');
  }

  const refundResult = await appendLedgerEntry(env.DB, {
    walletId: row.wallet_id,
    entryType: 'refund',
    direction: 'credit',
    amount: row.amount,
    currency: row.currency,
    referenceType: 'withdrawal_rejection',
    referenceId: row.id,
    idempotencyKey: `wdr_refund_${row.id}`,
    allowOnFrozenWallet: true,
    metadata: {
      withdrawalId: row.id,
      rejectedBy: params.adminId,
      reason: cleanReason,
    },
  });

  await env.DB.prepare(
    `UPDATE withdrawal_requests
     SET refund_ledger_entry_id = ?,
         updated_at = datetime('now')
     WHERE id = ?`,
  )
    .bind(refundResult.entry.id, row.id)
    .run();

  await recordAdminAuditLog(env.DB, {
    adminId: params.adminId,
    action: 'withdrawal_rejected',
    targetType: 'withdrawal_request',
    targetId: row.id,
    details: {
      userId: row.user_id,
      amount: row.amount,
      currency: row.currency,
      reason: cleanReason,
      refundLedgerEntryId: refundResult.entry.id,
    },
  });

  await env.DB.prepare(
    `INSERT INTO notifications (id, user_id, channel, title, body)
     VALUES (?, ?, 'in_app', ?, ?)`,
  )
    .bind(
      `notif_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`,
      row.user_id,
      'Demande de retrait refusée',
      `Votre demande de retrait de ${row.amount} ${row.currency} a été refusée (${cleanReason}). Le montant a été recrédité dans votre portefeuille.`,
    )
    .run();

  if (params.smsProvider && row.user_phone) {
    await params.smsProvider.send({
      to: row.user_phone,
      purpose: 'security_alert',
      body: `NRISA : votre retrait de ${row.amount} ${row.currency} a été refusé (${cleanReason}). Montant recrédité.`,
    });
  }

  const updated = await env.DB.prepare(
    `SELECT w.*, u.full_name AS user_full_name, u.email AS user_email, u.phone AS user_phone
     FROM withdrawal_requests w
     LEFT JOIN users u ON u.id = w.user_id
     WHERE w.id = ?
     LIMIT 1`,
  )
    .bind(row.id)
    .first<AdminWithdrawalDbRow>();

  return {
    withdrawal: formatAdminWithdrawal(updated!),
    balanceAfter: refundResult.balanceAfter,
  };
}
