import { Hono } from 'hono';
import type { AppContext } from '../types/env';
import { parseBoundedInt } from '../lib/admin-audit';
import { AppError } from '../lib/errors';
import { cancelOrderWithRules } from '../lib/order-cancellation';
import {
  listOrderStatusEvents,
  markSellerOrderReadyForCourier,
} from '../lib/order-lifecycle';
import { getSellerSubscriptionRevenueOverview } from '../lib/revenue-share';
import { getSetting } from '../lib/settings';
import { requireAuth, requireRole } from '../middleware/auth';

type DashboardPeriod = '7d' | '30d' | '90d' | 'all';
type OrderScope = 'active' | 'completed' | 'cancelled' | 'all';

const PERIOD_DAYS: Record<Exclude<DashboardPeriod, 'all'>, number> = {
  '7d': 7,
  '30d': 30,
  '90d': 90,
};

const ACTIVE_ORDER_STATUSES_SQL =
  "('paid', 'awaiting_courier', 'courier_assigned', 'picked_up', 'in_transit')";

function parsePeriod(raw: string | undefined): DashboardPeriod {
  if (!raw || raw.trim() === '') return '30d';
  const clean = raw.trim().toLowerCase();
  if (clean === '7d' || clean === '30d' || clean === '90d' || clean === 'all') {
    return clean;
  }
  throw new AppError(400, 'VALIDATION_ERROR', 'Période invalide (7d, 30d, 90d ou all).');
}

function parseOrderScope(raw: string | undefined): OrderScope {
  if (!raw || raw.trim() === '') return 'active';
  const clean = raw.trim().toLowerCase();
  if (clean === 'active' || clean === 'completed' || clean === 'cancelled' || clean === 'all') {
    return clean;
  }
  throw new AppError(400, 'VALIDATION_ERROR', 'Filtre scope invalide (active, completed, cancelled ou all).');
}

function computeSinceIso(period: DashboardPeriod): string | null {
  if (period === 'all') return null;
  const days = PERIOD_DAYS[period];
  return new Date(Date.now() - days * 86_400_000).toISOString().replace('T', ' ').slice(0, 19);
}

interface SellerOrderDbRow {
  id: string;
  document_id: string;
  document_title: string;
  buyer_name: string;
  quantity: number;
  unit_price: number;
  delivery_fee: number;
  commission_amount: number;
  total_amount: number;
  currency: string;
  status: string;
  delivery_status: string | null;
  created_at: string;
  updated_at: string;
}

function formatSellerOrder(row: SellerOrderDbRow) {
  const grossAmount = row.unit_price * row.quantity;
  const netSellerAmount = Math.max(0, grossAmount - row.commission_amount);
  return {
    id: row.id,
    documentId: row.document_id,
    documentTitle: row.document_title,
    buyerName: row.buyer_name,
    quantity: row.quantity,
    unitPrice: row.unit_price,
    grossAmount,
    commissionAmount: row.commission_amount,
    netSellerAmount,
    currency: row.currency,
    status: row.status,
    deliveryStatus: row.delivery_status,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function createSellerDashboardRoutes() {
  const routes = new Hono<AppContext>();

  routes.use('*', requireAuth, requireRole('seller'));

  routes.get('/', async (c) => {
    const authUser = c.get('authUser')!;
    const period = parsePeriod(c.req.query('period'));
    const sinceIso = computeSinceIso(period);

    const [
      walletRules,
      commissionRules,
      walletRow,
      docsSummaryRow,
      salesStatsRow,
      activeStatsRow,
      readsStatsRow,
      activeOrdersRes,
      topDocsRes,
    ] = await Promise.all([
      getSetting(c.env, 'wallet.rules'),
      getSetting(c.env, 'commissions.rates'),
      c.env.DB.prepare('SELECT id, currency, status FROM wallets WHERE user_id = ? LIMIT 1')
        .bind(authUser.id)
        .first<{ id: string; currency: string; status: string }>(),
      c.env.DB.prepare(
        `SELECT
           COUNT(*) AS total,
           COALESCE(SUM(CASE WHEN validation_status = 'approved' THEN 1 ELSE 0 END), 0) AS approved,
           COALESCE(SUM(CASE WHEN validation_status = 'pending' THEN 1 ELSE 0 END), 0) AS pending,
           COALESCE(SUM(CASE WHEN validation_status = 'rejected' THEN 1 ELSE 0 END), 0) AS rejected,
           COALESCE(SUM(CASE WHEN validation_status = 'withdrawn' THEN 1 ELSE 0 END), 0) AS withdrawn,
           COALESCE(SUM(CASE WHEN doc_type = 'physical' AND validation_status = 'approved' AND stock_quantity <= 3 THEN 1 ELSE 0 END), 0) AS low_stock_count
         FROM documents
         WHERE seller_id = ?`,
      )
        .bind(authUser.id)
        .first<{
          total: number;
          approved: number;
          pending: number;
          rejected: number;
          withdrawn: number;
          low_stock_count: number;
        }>(),
      sinceIso
        ? c.env.DB.prepare(
            `SELECT
               COUNT(*) AS completed_sales_count,
               COALESCE(SUM(unit_price * quantity), 0) AS gross_sales_amount,
               COALESCE(SUM(commission_amount), 0) AS commissions_total
             FROM orders
             WHERE seller_id = ?
               AND status = 'delivered'
               AND created_at >= ?`,
          )
            .bind(authUser.id, sinceIso)
            .first<{
              completed_sales_count: number;
              gross_sales_amount: number;
              commissions_total: number;
            }>()
        : c.env.DB.prepare(
            `SELECT
               COUNT(*) AS completed_sales_count,
               COALESCE(SUM(unit_price * quantity), 0) AS gross_sales_amount,
               COALESCE(SUM(commission_amount), 0) AS commissions_total
             FROM orders
             WHERE seller_id = ?
               AND status = 'delivered'`,
          )
            .bind(authUser.id)
            .first<{
              completed_sales_count: number;
              gross_sales_amount: number;
              commissions_total: number;
            }>(),
      c.env.DB.prepare(
        `SELECT
           COUNT(*) AS active_orders_count,
           COALESCE(SUM(MAX(0, (unit_price * quantity) - commission_amount)), 0) AS pending_earnings
         FROM orders
         WHERE seller_id = ?
           AND status IN ${ACTIVE_ORDER_STATUSES_SQL}`,
      )
        .bind(authUser.id)
        .first<{ active_orders_count: number; pending_earnings: number }>(),
      sinceIso
        ? c.env.DB.prepare(
            `SELECT
               COUNT(*) AS reads_count,
               COALESCE(SUM(pages_read), 0) AS pages_read
             FROM reading_events
             WHERE seller_id = ?
               AND recorded_at >= ?`,
          )
            .bind(authUser.id, sinceIso)
            .first<{ reads_count: number; pages_read: number }>()
        : c.env.DB.prepare(
            `SELECT
               COUNT(*) AS reads_count,
               COALESCE(SUM(pages_read), 0) AS pages_read
             FROM reading_events
             WHERE seller_id = ?`,
          )
            .bind(authUser.id)
            .first<{ reads_count: number; pages_read: number }>(),
      c.env.DB.prepare(
        `SELECT
           o.id,
           o.document_id,
           d.title AS document_title,
           u.full_name AS buyer_name,
           o.quantity,
           o.unit_price,
           o.delivery_fee,
           o.commission_amount,
           o.total_amount,
           o.currency,
           o.status,
           del.status AS delivery_status,
           o.created_at,
           o.updated_at
         FROM orders o
         INNER JOIN documents d ON d.id = o.document_id
         INNER JOIN users u ON u.id = o.buyer_id
         LEFT JOIN deliveries del ON del.order_id = o.id
         WHERE o.seller_id = ?
           AND o.status IN ${ACTIVE_ORDER_STATUSES_SQL}
         ORDER BY o.updated_at DESC, o.created_at DESC
         LIMIT 10`,
      )
        .bind(authUser.id)
        .all<SellerOrderDbRow>(),
      c.env.DB.prepare(
        `SELECT
           d.id,
           d.title,
           d.doc_type,
           d.price_amount,
           d.currency,
           d.validation_status,
           d.stock_quantity,
           COALESCE((SELECT COUNT(*) FROM orders o WHERE o.document_id = d.id AND o.status = 'delivered'), 0) AS sales_count,
           COALESCE((SELECT SUM(re.pages_read) FROM reading_events re WHERE re.document_id = d.id), 0) AS pages_read
         FROM documents d
         WHERE d.seller_id = ?
         ORDER BY sales_count DESC, pages_read DESC, d.updated_at DESC
         LIMIT 5`,
      )
        .bind(authUser.id)
        .all<{
          id: string;
          title: string;
          doc_type: string;
          price_amount: number;
          currency: string;
          validation_status: string;
          stock_quantity: number;
          sales_count: number;
          pages_read: number;
        }>(),
    ]);

    const currency = walletRow?.currency || c.env.DEFAULT_CURRENCY || 'XOF';
    let walletBalance = 0;
    let totalEarnings = 0;
    let periodEarnings = 0;
    let withdrawnTotal = 0;
    let recentEarnings: Array<{
      id: string;
      entryType: string;
      direction: string;
      amount: number;
      currency: string;
      referenceType: string;
      referenceId: string;
      createdAt: string;
    }> = [];

    if (walletRow) {
      const [ledgerAgg, periodEarnRow, recentRes] = await Promise.all([
        c.env.DB.prepare(
          `SELECT
             COALESCE(SUM(CASE WHEN direction = 'credit' THEN amount ELSE -amount END), 0) AS balance,
             COALESCE(SUM(CASE WHEN entry_type = 'earning' AND direction = 'credit' THEN amount ELSE 0 END), 0) AS total_earnings,
             COALESCE(SUM(CASE WHEN entry_type = 'withdrawal' AND direction = 'debit' THEN amount ELSE 0 END), 0) AS withdrawn_total
           FROM ledger_entries
           WHERE wallet_id = ?`,
        )
          .bind(walletRow.id)
          .first<{ balance: number; total_earnings: number; withdrawn_total: number }>(),
        sinceIso
          ? c.env.DB.prepare(
              `SELECT COALESCE(SUM(amount), 0) AS period_earnings
               FROM ledger_entries
               WHERE wallet_id = ?
                 AND entry_type = 'earning'
                 AND direction = 'credit'
                 AND created_at >= ?`,
            )
              .bind(walletRow.id, sinceIso)
              .first<{ period_earnings: number }>()
          : c.env.DB.prepare(
              `SELECT COALESCE(SUM(amount), 0) AS period_earnings
               FROM ledger_entries
               WHERE wallet_id = ?
                 AND entry_type = 'earning'
                 AND direction = 'credit'`,
            )
              .bind(walletRow.id)
              .first<{ period_earnings: number }>(),
        c.env.DB.prepare(
          `SELECT id, entry_type, direction, amount, currency, reference_type, reference_id, created_at
           FROM ledger_entries
           WHERE wallet_id = ?
             AND entry_type IN ('earning', 'withdrawal')
           ORDER BY created_at DESC, rowid DESC
           LIMIT 10`,
        )
          .bind(walletRow.id)
          .all<{
            id: string;
            entry_type: string;
            direction: string;
            amount: number;
            currency: string;
            reference_type: string;
            reference_id: string;
            created_at: string;
          }>(),
      ]);

      walletBalance = ledgerAgg?.balance ?? 0;
      totalEarnings = ledgerAgg?.total_earnings ?? 0;
      withdrawnTotal = ledgerAgg?.withdrawn_total ?? 0;
      periodEarnings = periodEarnRow?.period_earnings ?? 0;
      recentEarnings = recentRes.results.map((entry) => ({
        id: entry.id,
        entryType: entry.entry_type,
        direction: entry.direction,
        amount: entry.amount,
        currency: entry.currency,
        referenceType: entry.reference_type,
        referenceId: entry.reference_id,
        createdAt: entry.created_at,
      }));
    }

    return c.json({
      period,
      currency,
      earnings: {
        walletBalance,
        totalEarnings,
        periodEarnings,
        pendingEarnings: activeStatsRow?.pending_earnings ?? 0,
        withdrawnTotal,
        minWithdrawal: walletRules.minWithdrawalXof,
        withdrawalDelayHours: walletRules.withdrawalDelayHours,
        canRequestWithdrawal:
          walletRow?.status === 'active' && walletBalance >= walletRules.minWithdrawalXof,
      },
      sales: {
        completedSalesCount: salesStatsRow?.completed_sales_count ?? 0,
        activeOrdersCount: activeStatsRow?.active_orders_count ?? 0,
        grossSalesAmount: salesStatsRow?.gross_sales_amount ?? 0,
        commissionsTotal: salesStatsRow?.commissions_total ?? 0,
        physicalCommissionPct: commissionRules.physicalPercent,
        digitalReadsCount: readsStatsRow?.reads_count ?? 0,
        digitalPagesRead: readsStatsRow?.pages_read ?? 0,
      },
      documents: {
        total: docsSummaryRow?.total ?? 0,
        approved: docsSummaryRow?.approved ?? 0,
        pending: docsSummaryRow?.pending ?? 0,
        rejected: docsSummaryRow?.rejected ?? 0,
        withdrawn: docsSummaryRow?.withdrawn ?? 0,
        lowStockCount: docsSummaryRow?.low_stock_count ?? 0,
      },
      activeOrders: activeOrdersRes.results.map(formatSellerOrder),
      topDocuments: topDocsRes.results.map((d) => ({
        id: d.id,
        title: d.title,
        docType: d.doc_type,
        priceAmount: d.price_amount,
        currency: d.currency,
        validationStatus: d.validation_status,
        stockQuantity: d.doc_type === 'physical' ? d.stock_quantity : 0,
        salesCount: d.sales_count,
        pagesRead: d.pages_read,
      })),
      recentEarnings,
    });
  });

  routes.get('/orders', async (c) => {
    const authUser = c.get('authUser')!;
    const scope = parseOrderScope(c.req.query('scope'));
    const limit = parseBoundedInt(c.req.query('limit'), 20, 1, 50);
    const offset = parseBoundedInt(c.req.query('offset'), 0, 0, 10_000);

    const conditions = ['o.seller_id = ?'];
    if (scope === 'active') {
      conditions.push(`o.status IN ${ACTIVE_ORDER_STATUSES_SQL}`);
    } else if (scope === 'completed') {
      conditions.push("o.status = 'delivered'");
    } else if (scope === 'cancelled') {
      conditions.push("o.status IN ('cancelled', 'disputed')");
    }

    const whereSql = `WHERE ${conditions.join(' AND ')}`;

    const [countRow, rowsRes] = await Promise.all([
      c.env.DB.prepare(`SELECT COUNT(*) AS total FROM orders o ${whereSql}`)
        .bind(authUser.id)
        .first<{ total: number }>(),
      c.env.DB.prepare(
        `SELECT
           o.id,
           o.document_id,
           d.title AS document_title,
           u.full_name AS buyer_name,
           o.quantity,
           o.unit_price,
           o.delivery_fee,
           o.commission_amount,
           o.total_amount,
           o.currency,
           o.status,
           del.status AS delivery_status,
           o.created_at,
           o.updated_at
         FROM orders o
         INNER JOIN documents d ON d.id = o.document_id
         INNER JOIN users u ON u.id = o.buyer_id
         LEFT JOIN deliveries del ON del.order_id = o.id
         ${whereSql}
         ORDER BY o.updated_at DESC, o.created_at DESC
         LIMIT ? OFFSET ?`,
      )
        .bind(authUser.id, limit, offset)
        .all<SellerOrderDbRow>(),
    ]);

    const total = countRow?.total ?? 0;
    const orders = rowsRes.results.map(formatSellerOrder);

    return c.json({
      scope,
      orders,
      total,
      limit,
      offset,
      hasMore: offset + orders.length < total,
    });
  });

  routes.get('/orders/:id', async (c) => {
    const authUser = c.get('authUser')!;
    const orderId = c.req.param('id').trim();

    const row = await c.env.DB.prepare(
      `SELECT
         o.id,
         o.document_id,
         d.title AS document_title,
         u.full_name AS buyer_name,
         o.quantity,
         o.unit_price,
         o.delivery_fee,
         o.commission_amount,
         o.total_amount,
         o.currency,
         o.status,
         del.status AS delivery_status,
         o.created_at,
         o.updated_at
       FROM orders o
       INNER JOIN documents d ON d.id = o.document_id
       INNER JOIN users u ON u.id = o.buyer_id
       LEFT JOIN deliveries del ON del.order_id = o.id
       WHERE o.id = ? AND o.seller_id = ?
       LIMIT 1`,
    )
      .bind(orderId, authUser.id)
      .first<SellerOrderDbRow>();

    if (!row) {
      throw new AppError(404, 'ORDER_NOT_FOUND', 'Commande vendeur introuvable.');
    }

    const timeline = await listOrderStatusEvents(c.env.DB, row.id);
    return c.json({
      order: formatSellerOrder(row),
      timeline,
    });
  });

  routes.post('/orders/:id/ready', async (c) => {
    const authUser = c.get('authUser')!;
    const orderId = c.req.param('id');
    let note: string | null = null;
    try {
      const raw = await c.req.json();
      if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
        const body = raw as Record<string, unknown>;
        if (typeof body.note === 'string') {
          note = body.note;
        }
      }
    } catch {
      // Corps optionnel
    }

    const result = await markSellerOrderReadyForCourier(c.env, {
      sellerId: authUser.id,
      orderId,
      note,
    });

    return c.json(result);
  });

  routes.post('/orders/:id/cancel', async (c) => {
    const authUser = c.get('authUser')!;
    let reason = '';
    try {
      const raw = await c.req.json();
      if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
        const body = raw as Record<string, unknown>;
        if (typeof body.reason === 'string') {
          reason = body.reason;
        }
      }
    } catch {
      throw new AppError(400, 'VALIDATION_ERROR', 'Corps JSON invalide pour l’annulation.');
    }

    const ipAddress = c.req.header('cf-connecting-ip') || c.req.header('x-forwarded-for') || null;
    const deviceInfo = c.req.header('user-agent') || null;

    const cancellation = await cancelOrderWithRules(c.env, {
      orderId: c.req.param('id'),
      actorId: authUser.id,
      actorRole: 'seller',
      reason,
      ipAddress,
      deviceInfo,
    });

    return c.json({ cancellation });
  });

  routes.get('/subscription-revenue', async (c) => {
    const authUser = c.get('authUser')!;
    const periodKey = c.req.query('periodKey');
    const overview = await getSellerSubscriptionRevenueOverview(c.env, authUser.id, {
      periodKey,
    });
    return c.json(overview);
  });

  return routes;
}
