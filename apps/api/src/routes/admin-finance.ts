import { Hono } from 'hono';
import type { AppContext } from '../types/env';
import {
  escapeCsvCell,
  parseBoundedInt,
  parseIsoFilter,
  recordAdminAuditLog,
} from '../lib/admin-audit';
import { AppError } from '../lib/errors';
import { checkGlobalLedgerHealth } from '../lib/payment-reconciliation';
import { getSetting } from '../lib/settings';
import {
  requireAdminAuth,
  requireAdminPermission,
  requireRecentAdminReauth,
} from '../middleware/auth';

const VALID_ENTRY_TYPES = new Set([
  'topup',
  'payment',
  'earning',
  'withdrawal',
  'refund',
  'commission',
]);
const VALID_DIRECTIONS = new Set(['credit', 'debit']);
const VALID_PAYMENT_STATUSES = new Set(['pending', 'succeeded', 'failed', 'cancelled', 'expired']);
const VALID_PAYMENT_METHODS = new Set(['mobile_money', 'card']);
const VALID_PAYMENT_PURPOSES = new Set(['wallet_topup', 'order_payment', 'subscription_payment']);

interface LedgerAdminRow {
  id: string;
  wallet_id: string;
  user_id: string;
  user_full_name: string | null;
  user_phone: string | null;
  user_email: string | null;
  entry_type: string;
  direction: 'credit' | 'debit';
  amount: number;
  currency: string;
  reference_type: string;
  reference_id: string;
  idempotency_key: string;
  metadata_json: string;
  created_at: string;
}

interface PaymentTxAdminRow {
  id: string;
  user_id: string;
  user_full_name: string | null;
  user_phone: string | null;
  purpose: string;
  payment_method: string;
  provider_name: string;
  provider_reference: string | null;
  country_code: string;
  currency: string;
  amount: number;
  fee_amount: number;
  total_charged: number;
  status: string;
  failure_reason: string | null;
  ledger_entry_id: string | null;
  completed_at: string | null;
  created_at: string;
}

function escapeSqlLike(input: string): string {
  return input.replace(/[\\%_]/g, (ch) => `\\${ch}`);
}

function parseJsonSafe(raw: string): Record<string, unknown> {
  try {
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
  } catch {
    // Ignore malformed JSON
  }
  return {};
}

function formatLedgerRow(row: LedgerAdminRow) {
  return {
    id: row.id,
    walletId: row.wallet_id,
    user: {
      id: row.user_id,
      fullName: row.user_full_name ?? row.user_id,
      phone: row.user_phone,
      email: row.user_email,
    },
    entryType: row.entry_type,
    direction: row.direction,
    amount: row.amount,
    currency: row.currency,
    referenceType: row.reference_type,
    referenceId: row.reference_id,
    metadata: parseJsonSafe(row.metadata_json),
    createdAt: row.created_at,
  };
}

function formatPaymentTxRow(row: PaymentTxAdminRow) {
  return {
    id: row.id,
    user: {
      id: row.user_id,
      fullName: row.user_full_name ?? row.user_id,
      phone: row.user_phone,
    },
    purpose: row.purpose,
    paymentMethod: row.payment_method,
    providerName: row.provider_name,
    providerReference: row.provider_reference,
    countryCode: row.country_code,
    currency: row.currency,
    amount: row.amount,
    feeAmount: row.fee_amount,
    totalCharged: row.total_charged,
    status: row.status,
    failureReason: row.failure_reason,
    ledgerEntryId: row.ledger_entry_id,
    completedAt: row.completed_at,
    createdAt: row.created_at,
  };
}

function buildLedgerFilters(query: {
  entryType?: string;
  direction?: string;
  userId?: string;
  q?: string;
  from?: string;
  to?: string;
}): { whereSql: string; bindings: unknown[] } {
  const conditions: string[] = [];
  const bindings: unknown[] = [];

  const entryType = query.entryType?.trim().toLowerCase() || '';
  if (entryType) {
    if (!VALID_ENTRY_TYPES.has(entryType)) {
      throw new AppError(400, 'VALIDATION_ERROR', 'Type de transaction invalide.');
    }
    conditions.push('le.entry_type = ?');
    bindings.push(entryType);
  }

  const direction = query.direction?.trim().toLowerCase() || '';
  if (direction) {
    if (!VALID_DIRECTIONS.has(direction)) {
      throw new AppError(400, 'VALIDATION_ERROR', 'Sens de mouvement invalide (credit ou debit).');
    }
    conditions.push('le.direction = ?');
    bindings.push(direction);
  }

  const userId = query.userId?.trim() || '';
  if (userId) {
    conditions.push('w.user_id = ?');
    bindings.push(userId);
  }

  const from = parseIsoFilter(query.from, 'from');
  if (from) {
    conditions.push('le.created_at >= ?');
    bindings.push(from.replace('T', ' ').slice(0, 19));
  }

  const to = parseIsoFilter(query.to, 'to');
  if (to) {
    conditions.push('le.created_at <= ?');
    bindings.push(to.replace('T', ' ').slice(0, 19));
  }

  const rawQ = query.q?.trim() || '';
  if (rawQ.length > 100) {
    throw new AppError(400, 'VALIDATION_ERROR', 'La recherche ne doit pas dépasser 100 caractères.');
  }
  if (rawQ) {
    const pattern = `%${escapeSqlLike(rawQ)}%`;
    conditions.push(
      "(LOWER(le.id) LIKE LOWER(?) ESCAPE '\\' OR LOWER(le.reference_id) LIKE LOWER(?) ESCAPE '\\' OR LOWER(COALESCE(u.full_name, '')) LIKE LOWER(?) ESCAPE '\\' OR LOWER(COALESCE(u.phone, '')) LIKE LOWER(?) ESCAPE '\\')",
    );
    bindings.push(pattern, pattern, pattern, pattern);
  }

  const whereSql = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
  return { whereSql, bindings };
}

export function createAdminFinanceRoutes() {
  const routes = new Hono<AppContext>();

  routes.use('*', requireAdminAuth, requireAdminPermission('finance:reports'));

  routes.get('/summary', async (c) => {
    const fromIso = parseIsoFilter(c.req.query('from'), 'from');
    const toIso = parseIsoFilter(c.req.query('to'), 'to');
    const fromSql = fromIso ? fromIso.replace('T', ' ').slice(0, 19) : null;
    const toSql = toIso ? toIso.replace('T', ' ').slice(0, 19) : null;

    const dateClause = (col: string) => {
      const conds: string[] = [];
      const binds: unknown[] = [];
      if (fromSql) {
        conds.push(`${col} >= ?`);
        binds.push(fromSql);
      }
      if (toSql) {
        conds.push(`${col} <= ?`);
        binds.push(toSql);
      }
      return {
        sql: conds.length > 0 ? `AND ${conds.join(' AND ')}` : '',
        whereSql: conds.length > 0 ? `WHERE ${conds.join(' AND ')}` : '',
        binds,
      };
    };

    const ordDate = dateClause('created_at');
    const delDate = dateClause('delivered_at');
    const subDate = dateClause('created_at');
    const ledDate = dateClause('created_at');
    const ptxDate = dateClause('created_at');
    const wdDate = dateClause('created_at');
    const refDate = dateClause('created_at');

    const [
      commissionRates,
      physicalRow,
      deliveryRow,
      subscriptionRow,
      ledgerByTypeRes,
      aggregatorRes,
      withdrawalsRes,
      refundsRow,
      ledgerHealth,
    ] = await Promise.all([
      getSetting(c.env, 'commissions.rates'),
      c.env.DB.prepare(
        `SELECT
           COUNT(*) AS orders_count,
           COALESCE(SUM(total_amount), 0) AS gross_amount,
           COALESCE(SUM(commission_amount), 0) AS commission_amount
         FROM orders
         WHERE status NOT IN ('pending_payment', 'cancelled') ${ordDate.sql}`,
      )
        .bind(...ordDate.binds)
        .first<{ orders_count: number; gross_amount: number; commission_amount: number }>(),
      c.env.DB.prepare(
        `SELECT
           COUNT(*) AS deliveries_count,
           COALESCE(SUM(delivery_fee), 0) AS delivery_fees,
           COALESCE(SUM(courier_payout), 0) AS courier_payouts,
           COALESCE(SUM(platform_delivery_commission), 0) AS commission_amount
         FROM deliveries
         WHERE status = 'delivered' ${delDate.sql}`,
      )
        .bind(...delDate.binds)
        .first<{
          deliveries_count: number;
          delivery_fees: number;
          courier_payouts: number;
          commission_amount: number;
        }>(),
      c.env.DB.prepare(
        `SELECT
           COUNT(*) AS cycles_count,
           COALESCE(SUM(gross_pool_amount), 0) AS gross_pool,
           COALESCE(SUM(commission_amount), 0) AS commission_amount,
           COALESCE(SUM(distributed_amount), 0) AS distributed_amount
         FROM subscription_payout_cycles
         ${subDate.whereSql}`,
      )
        .bind(...subDate.binds)
        .first<{
          cycles_count: number;
          gross_pool: number;
          commission_amount: number;
          distributed_amount: number;
        }>(),
      c.env.DB.prepare(
        `SELECT entry_type, COUNT(*) AS cnt, COALESCE(SUM(amount), 0) AS total_amount
         FROM ledger_entries
         ${ledDate.whereSql}
         GROUP BY entry_type`,
      )
        .bind(...ledDate.binds)
        .all<{ entry_type: string; cnt: number; total_amount: number }>(),
      c.env.DB.prepare(
        `SELECT status, COUNT(*) AS cnt, COALESCE(SUM(amount), 0) AS amount_sum, COALESCE(SUM(fee_amount), 0) AS fee_sum
         FROM payment_transactions
         ${ptxDate.whereSql}
         GROUP BY status`,
      )
        .bind(...ptxDate.binds)
        .all<{ status: string; cnt: number; amount_sum: number; fee_sum: number }>(),
      c.env.DB.prepare(
        `SELECT status, COUNT(*) AS cnt, COALESCE(SUM(amount), 0) AS total_amount
         FROM withdrawal_requests
         ${wdDate.whereSql}
         GROUP BY status`,
      )
        .bind(...wdDate.binds)
        .all<{ status: string; cnt: number; total_amount: number }>(),
      c.env.DB.prepare(
        `SELECT COUNT(*) AS cnt, COALESCE(SUM(amount), 0) AS total_amount
         FROM wallet_refunds
         ${refDate.whereSql}`,
      )
        .bind(...refDate.binds)
        .first<{ cnt: number; total_amount: number }>(),
      checkGlobalLedgerHealth(c.env.DB),
    ]);

    const physicalCommission = physicalRow?.commission_amount ?? 0;
    const deliveryCommission = deliveryRow?.commission_amount ?? 0;
    const subscriptionCommission = subscriptionRow?.commission_amount ?? 0;
    const totalCommissions = physicalCommission + deliveryCommission + subscriptionCommission;

    const ledgerByType = {
      topup: { count: 0, amount: 0 },
      payment: { count: 0, amount: 0 },
      earning: { count: 0, amount: 0 },
      withdrawal: { count: 0, amount: 0 },
      refund: { count: 0, amount: 0 },
      commission: { count: 0, amount: 0 },
    };
    type LedgerKey = keyof typeof ledgerByType;
    for (const row of ledgerByTypeRes.results) {
      if (row.entry_type in ledgerByType) {
        ledgerByType[row.entry_type as LedgerKey] = {
          count: row.cnt,
          amount: row.total_amount,
        };
      }
    }

    const aggregator = {
      succeededCount: 0,
      succeededAmount: 0,
      succeededFees: 0,
      pendingCount: 0,
      failedCount: 0,
    };
    for (const row of aggregatorRes.results) {
      if (row.status === 'succeeded') {
        aggregator.succeededCount = row.cnt;
        aggregator.succeededAmount = row.amount_sum;
        aggregator.succeededFees = row.fee_sum;
      } else if (row.status === 'pending') {
        aggregator.pendingCount = row.cnt;
      } else if (row.status === 'failed' || row.status === 'expired' || row.status === 'cancelled') {
        aggregator.failedCount += row.cnt;
      }
    }

    const withdrawals = {
      pendingCount: 0,
      pendingAmount: 0,
      completedCount: 0,
      completedAmount: 0,
      rejectedCount: 0,
    };
    for (const row of withdrawalsRes.results) {
      if (row.status === 'pending' || row.status === 'approved') {
        withdrawals.pendingCount += row.cnt;
        withdrawals.pendingAmount += row.total_amount;
      } else if (row.status === 'completed') {
        withdrawals.completedCount = row.cnt;
        withdrawals.completedAmount = row.total_amount;
      } else if (row.status === 'rejected') {
        withdrawals.rejectedCount = row.cnt;
      }
    }

    return c.json({
      currency: c.env.DEFAULT_CURRENCY || 'XOF',
      period: { from: fromIso, to: toIso },
      commissionRates,
      commissions: {
        physicalSalesAmount: physicalCommission,
        physicalOrdersCount: physicalRow?.orders_count ?? 0,
        physicalGrossVolume: physicalRow?.gross_amount ?? 0,
        deliveryAmount: deliveryCommission,
        deliveriesCount: deliveryRow?.deliveries_count ?? 0,
        deliveryFeesTotal: deliveryRow?.delivery_fees ?? 0,
        courierPayoutsTotal: deliveryRow?.courier_payouts ?? 0,
        subscriptionAmount: subscriptionCommission,
        subscriptionCyclesCount: subscriptionRow?.cycles_count ?? 0,
        subscriptionGrossPool: subscriptionRow?.gross_pool ?? 0,
        subscriptionDistributedToSellers: subscriptionRow?.distributed_amount ?? 0,
        totalCommissions,
      },
      ledgerByType,
      aggregator,
      withdrawals,
      refunds: {
        totalCount: refundsRow?.cnt ?? 0,
        totalAmount: refundsRow?.total_amount ?? 0,
      },
      ledgerHealth,
    });
  });

  routes.get('/transactions', async (c) => {
    const limit = parseBoundedInt(c.req.query('limit'), 30, 1, 100);
    const offset = parseBoundedInt(c.req.query('offset'), 0, 0, 10_000);
    const { whereSql, bindings } = buildLedgerFilters({
      entryType: c.req.query('entryType'),
      direction: c.req.query('direction'),
      userId: c.req.query('userId'),
      q: c.req.query('q'),
      from: c.req.query('from'),
      to: c.req.query('to'),
    });

    const [countRow, rowsRes] = await Promise.all([
      c.env.DB.prepare(
        `SELECT COUNT(*) AS total
         FROM ledger_entries le
         INNER JOIN wallets w ON w.id = le.wallet_id
         LEFT JOIN users u ON u.id = w.user_id
         ${whereSql}`,
      )
        .bind(...bindings)
        .first<{ total: number }>(),
      c.env.DB.prepare(
        `SELECT
           le.id,
           le.wallet_id,
           w.user_id,
           u.full_name AS user_full_name,
           u.phone AS user_phone,
           u.email AS user_email,
           le.entry_type,
           le.direction,
           le.amount,
           le.currency,
           le.reference_type,
           le.reference_id,
           le.idempotency_key,
           le.metadata_json,
           le.created_at
         FROM ledger_entries le
         INNER JOIN wallets w ON w.id = le.wallet_id
         LEFT JOIN users u ON u.id = w.user_id
         ${whereSql}
         ORDER BY le.created_at DESC, le.rowid DESC
         LIMIT ? OFFSET ?`,
      )
        .bind(...bindings, limit, offset)
        .all<LedgerAdminRow>(),
    ]);

    return c.json({
      transactions: rowsRes.results.map(formatLedgerRow),
      total: countRow?.total ?? 0,
      limit,
      offset,
    });
  });

  routes.get('/transactions/export', requireRecentAdminReauth(), async (c) => {
    const adminUser = c.get('adminUser')!;
    const { whereSql, bindings } = buildLedgerFilters({
      entryType: c.req.query('entryType'),
      direction: c.req.query('direction'),
      userId: c.req.query('userId'),
      q: c.req.query('q'),
      from: c.req.query('from'),
      to: c.req.query('to'),
    });

    const rowsRes = await c.env.DB.prepare(
      `SELECT
         le.id,
         le.wallet_id,
         w.user_id,
         u.full_name AS user_full_name,
         u.phone AS user_phone,
         u.email AS user_email,
         le.entry_type,
         le.direction,
         le.amount,
         le.currency,
         le.reference_type,
         le.reference_id,
         le.idempotency_key,
         le.metadata_json,
         le.created_at
       FROM ledger_entries le
       INNER JOIN wallets w ON w.id = le.wallet_id
       LEFT JOIN users u ON u.id = w.user_id
       ${whereSql}
       ORDER BY le.created_at DESC, le.rowid DESC
       LIMIT 5000`,
    )
      .bind(...bindings)
      .all<LedgerAdminRow>();

    const header = [
      'id',
      'created_at',
      'user_id',
      'user_name',
      'user_phone',
      'entry_type',
      'direction',
      'amount',
      'currency',
      'reference_type',
      'reference_id',
    ];
    const lines = [
      header.join(','),
      ...rowsRes.results.map((r) =>
        [
          r.id,
          r.created_at,
          r.user_id,
          r.user_full_name ?? '',
          r.user_phone ?? '',
          r.entry_type,
          r.direction,
          String(r.amount),
          r.currency,
          r.reference_type,
          r.reference_id,
        ]
          .map(escapeCsvCell)
          .join(','),
      ),
    ];

    const ipAddress = c.req.header('cf-connecting-ip') || c.req.header('x-forwarded-for') || null;
    await recordAdminAuditLog(c.env.DB, {
      adminId: adminUser.id,
      action: 'FINANCE_TRANSACTIONS_EXPORTED',
      targetType: 'ledger_entries',
      targetId: 'export',
      details: {
        exportedRows: rowsRes.results.length,
        ...(ipAddress ? { ipAddress } : {}),
      },
    });

    return new Response(`${lines.join('\n')}\n`, {
      status: 200,
      headers: {
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': 'attachment; filename="nrisa-finance-transactions.csv"',
        'Cache-Control': 'no-store',
      },
    });
  });

  routes.get('/payment-transactions', async (c) => {
    const rawStatus = c.req.query('status')?.trim().toLowerCase() || '';
    if (rawStatus && !VALID_PAYMENT_STATUSES.has(rawStatus)) {
      throw new AppError(400, 'VALIDATION_ERROR', 'Statut de paiement agrégateur invalide.');
    }
    const rawMethod = c.req.query('paymentMethod')?.trim().toLowerCase() || '';
    if (rawMethod && !VALID_PAYMENT_METHODS.has(rawMethod)) {
      throw new AppError(400, 'VALIDATION_ERROR', 'Moyen de paiement invalide (mobile_money ou card).');
    }
    const rawPurpose = c.req.query('purpose')?.trim().toLowerCase() || '';
    if (rawPurpose && !VALID_PAYMENT_PURPOSES.has(rawPurpose)) {
      throw new AppError(400, 'VALIDATION_ERROR', 'Objet de paiement invalide.');
    }
    const rawQ = c.req.query('q')?.trim() || '';
    if (rawQ.length > 100) {
      throw new AppError(400, 'VALIDATION_ERROR', 'La recherche ne doit pas dépasser 100 caractères.');
    }

    const limit = parseBoundedInt(c.req.query('limit'), 30, 1, 100);
    const offset = parseBoundedInt(c.req.query('offset'), 0, 0, 10_000);

    const conditions: string[] = [];
    const bindings: unknown[] = [];

    if (rawStatus) {
      conditions.push('pt.status = ?');
      bindings.push(rawStatus);
    }
    if (rawMethod) {
      conditions.push('pt.payment_method = ?');
      bindings.push(rawMethod);
    }
    if (rawPurpose) {
      conditions.push('pt.purpose = ?');
      bindings.push(rawPurpose);
    }
    if (rawQ) {
      const pattern = `%${escapeSqlLike(rawQ)}%`;
      conditions.push(
        "(LOWER(pt.id) LIKE LOWER(?) ESCAPE '\\' OR LOWER(COALESCE(pt.provider_reference, '')) LIKE LOWER(?) ESCAPE '\\' OR LOWER(COALESCE(u.full_name, '')) LIKE LOWER(?) ESCAPE '\\')",
      );
      bindings.push(pattern, pattern, pattern);
    }

    const whereSql = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';

    const [countRow, rowsRes, statusCountsRes] = await Promise.all([
      c.env.DB.prepare(
        `SELECT COUNT(*) AS total
         FROM payment_transactions pt
         LEFT JOIN users u ON u.id = pt.user_id
         ${whereSql}`,
      )
        .bind(...bindings)
        .first<{ total: number }>(),
      c.env.DB.prepare(
        `SELECT
           pt.id,
           pt.user_id,
           u.full_name AS user_full_name,
           u.phone AS user_phone,
           pt.purpose,
           pt.payment_method,
           pt.provider_name,
           pt.provider_reference,
           pt.country_code,
           pt.currency,
           pt.amount,
           pt.fee_amount,
           pt.total_charged,
           pt.status,
           pt.failure_reason,
           pt.ledger_entry_id,
           pt.completed_at,
           pt.created_at
         FROM payment_transactions pt
         LEFT JOIN users u ON u.id = pt.user_id
         ${whereSql}
         ORDER BY pt.created_at DESC
         LIMIT ? OFFSET ?`,
      )
        .bind(...bindings, limit, offset)
        .all<PaymentTxAdminRow>(),
      c.env.DB.prepare('SELECT status, COUNT(*) AS cnt FROM payment_transactions GROUP BY status').all<{
        status: string;
        cnt: number;
      }>(),
    ]);

    const countsByStatus = {
      pending: 0,
      succeeded: 0,
      failed: 0,
      cancelled: 0,
      expired: 0,
    };
    type PaymentStatusKey = keyof typeof countsByStatus;
    for (const row of statusCountsRes.results) {
      if (row.status in countsByStatus) {
        countsByStatus[row.status as PaymentStatusKey] = row.cnt;
      }
    }

    return c.json({
      paymentTransactions: rowsRes.results.map(formatPaymentTxRow),
      total: countRow?.total ?? 0,
      limit,
      offset,
      countsByStatus,
    });
  });

  routes.get('/commissions', async (c) => {
    const limit = parseBoundedInt(c.req.query('limit'), 20, 1, 100);
    const commissionRates = await getSetting(c.env, 'commissions.rates');

    const [physicalRes, deliveryRes, subCyclesRes] = await Promise.all([
      c.env.DB.prepare(
        `SELECT
           o.id,
           o.status,
           o.subtotal_amount,
           o.total_amount,
           o.commission_amount,
           o.currency,
           o.created_at,
           d.title AS document_title,
           su.full_name AS seller_name
         FROM orders o
         INNER JOIN documents d ON d.id = o.document_id
         INNER JOIN users su ON su.id = o.seller_id
         WHERE o.status NOT IN ('pending_payment', 'cancelled') AND o.commission_amount > 0
         ORDER BY o.created_at DESC
         LIMIT ?`,
      )
        .bind(limit)
        .all<{
          id: string;
          status: string;
          subtotal_amount: number;
          total_amount: number;
          commission_amount: number;
          currency: string;
          created_at: string;
          document_title: string;
          seller_name: string;
        }>(),
      c.env.DB.prepare(
        `SELECT
           del.id,
           del.order_id,
           del.delivery_fee,
           del.courier_payout,
           del.platform_delivery_commission,
           del.currency,
           del.delivered_at,
           cu.full_name AS courier_name
         FROM deliveries del
         LEFT JOIN users cu ON cu.id = del.courier_id
         WHERE del.status = 'delivered' AND del.platform_delivery_commission > 0
         ORDER BY del.delivered_at DESC
         LIMIT ?`,
      )
        .bind(limit)
        .all<{
          id: string;
          order_id: string;
          delivery_fee: number;
          courier_payout: number;
          platform_delivery_commission: number;
          currency: string;
          delivered_at: string | null;
          courier_name: string | null;
        }>(),
      c.env.DB.prepare(
        `SELECT
           id,
           period_key,
           payout_cycle,
           allocation_mode,
           currency,
           gross_pool_amount,
           commission_percent,
           commission_amount,
           distributed_amount,
           eligible_sellers_count,
           status,
           created_at
         FROM subscription_payout_cycles
         ORDER BY created_at DESC
         LIMIT ?`,
      )
        .bind(limit)
        .all<{
          id: string;
          period_key: string;
          payout_cycle: string;
          allocation_mode: string;
          currency: string;
          gross_pool_amount: number;
          commission_percent: number;
          commission_amount: number;
          distributed_amount: number;
          eligible_sellers_count: number;
          status: string;
          created_at: string;
        }>(),
    ]);

    const physicalTotal = physicalRes.results.reduce((acc, r) => acc + r.commission_amount, 0);
    const deliveryTotal = deliveryRes.results.reduce(
      (acc, r) => acc + r.platform_delivery_commission,
      0,
    );
    const subscriptionTotal = subCyclesRes.results.reduce((acc, r) => acc + r.commission_amount, 0);

    return c.json({
      currency: c.env.DEFAULT_CURRENCY || 'XOF',
      rates: commissionRates,
      totals: {
        physicalSales: physicalTotal,
        deliveries: deliveryTotal,
        subscriptions: subscriptionTotal,
        grandTotal: physicalTotal + deliveryTotal + subscriptionTotal,
      },
      recentPhysicalCommissions: physicalRes.results.map((r) => ({
        orderId: r.id,
        status: r.status,
        documentTitle: r.document_title,
        sellerName: r.seller_name,
        subtotalAmount: r.subtotal_amount,
        totalAmount: r.total_amount,
        commissionAmount: r.commission_amount,
        currency: r.currency,
        createdAt: r.created_at,
      })),
      recentDeliveryCommissions: deliveryRes.results.map((r) => ({
        deliveryId: r.id,
        orderId: r.order_id,
        courierName: r.courier_name ?? 'Livreur NRISA',
        deliveryFee: r.delivery_fee,
        courierPayout: r.courier_payout,
        commissionAmount: r.platform_delivery_commission,
        currency: r.currency,
        deliveredAt: r.delivered_at,
      })),
      recentSubscriptionCycles: subCyclesRes.results.map((r) => ({
        id: r.id,
        periodKey: r.period_key,
        payoutCycle: r.payout_cycle,
        allocationMode: r.allocation_mode,
        currency: r.currency,
        grossPoolAmount: r.gross_pool_amount,
        commissionPercent: r.commission_percent,
        commissionAmount: r.commission_amount,
        distributedAmount: r.distributed_amount,
        eligibleSellersCount: r.eligible_sellers_count,
        status: r.status,
        createdAt: r.created_at,
      })),
    });
  });

  return routes;
}
