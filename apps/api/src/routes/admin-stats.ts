import { Hono } from 'hono';
import type { AppContext } from '../types/env';
import {
  escapeCsvCell,
  parseBoundedInt,
  parseIsoFilter,
  recordAdminAuditLog,
} from '../lib/admin-audit';
import { AppError } from '../lib/errors';
import {
  requireAdminAuth,
  requireAdminPermission,
  requireRecentAdminReauth,
} from '../middleware/auth';

interface StatsWindow {
  days: number;
  fromIso: string;
  toIso: string;
  fromSql: string;
  toSql: string;
  countryCode: string | null;
}

function resolveStatsWindow(query: {
  days?: string;
  from?: string;
  to?: string;
  countryCode?: string;
}): StatsWindow {
  const days = parseBoundedInt(query.days, 30, 1, 365);
  const explicitFrom = parseIsoFilter(query.from, 'from');
  const explicitTo = parseIsoFilter(query.to, 'to');

  const now = new Date();
  const toDate = explicitTo ? new Date(explicitTo) : now;
  const fromDate = explicitFrom
    ? new Date(explicitFrom)
    : new Date(toDate.getTime() - days * 86_400_000);

  if (fromDate.getTime() > toDate.getTime()) {
    throw new AppError(400, 'VALIDATION_ERROR', 'La date de début doit précéder la date de fin.');
  }

  const countryCode = query.countryCode?.trim().toUpperCase() || null;
  if (countryCode && !/^[A-Z]{2}$/.test(countryCode)) {
    throw new AppError(400, 'VALIDATION_ERROR', 'Code pays ISO invalide (2 lettres, ex. BF).');
  }

  const fromIso = fromDate.toISOString();
  const toIso = toDate.toISOString();
  return {
    days,
    fromIso,
    toIso,
    fromSql: fromIso.replace('T', ' ').slice(0, 19),
    toSql: toIso.replace('T', ' ').slice(0, 19),
    countryCode,
  };
}

async function computeAdminStatistics(
  db: D1Database,
  defaultCurrency: string,
  window: StatsWindow,
) {
  const { fromSql, toSql, countryCode } = window;
  const countryJoinDoc = countryCode ? 'AND UPPER(d.country_code) = ?' : '';
  const countryBinds = countryCode ? [countryCode] : [];

  const [
    salesRow,
    topDocsRes,
    topSellersRes,
    subsStatusRes,
    subsNewRow,
    subsByPlanRes,
    readingRow,
    deliveriesRow,
    avgDeliveryRow,
    onlineCouriersRow,
    subRevenueRow,
    refundsRow,
    withdrawalsRow,
    dailyOrdersRes,
    dailyDeliveriesRes,
    dailySubsRes,
  ] = await Promise.all([
    db
      .prepare(
        `SELECT
           COUNT(*) AS total_orders,
           SUM(CASE WHEN o.status NOT IN ('pending_payment', 'cancelled') THEN 1 ELSE 0 END) AS paid_orders,
           SUM(CASE WHEN o.status = 'delivered' THEN 1 ELSE 0 END) AS delivered_orders,
           SUM(CASE WHEN o.status = 'cancelled' THEN 1 ELSE 0 END) AS cancelled_orders,
           COALESCE(SUM(CASE WHEN o.status NOT IN ('pending_payment', 'cancelled') THEN o.quantity ELSE 0 END), 0) AS units_sold,
           COALESCE(SUM(CASE WHEN o.status NOT IN ('pending_payment', 'cancelled') THEN o.total_amount ELSE 0 END), 0) AS gross_sales,
           COALESCE(SUM(CASE WHEN o.status NOT IN ('pending_payment', 'cancelled') THEN o.commission_amount ELSE 0 END), 0) AS physical_commissions
         FROM orders o
         INNER JOIN documents d ON d.id = o.document_id
         WHERE o.created_at >= ? AND o.created_at <= ? ${countryJoinDoc}`,
      )
      .bind(fromSql, toSql, ...countryBinds)
      .first<{
        total_orders: number;
        paid_orders: number | null;
        delivered_orders: number | null;
        cancelled_orders: number | null;
        units_sold: number;
        gross_sales: number;
        physical_commissions: number;
      }>(),
    db
      .prepare(
        `SELECT
           d.id,
           d.title,
           d.category,
           COUNT(*) AS orders_count,
           COALESCE(SUM(o.quantity), 0) AS units_sold,
           COALESCE(SUM(o.total_amount), 0) AS revenue_amount
         FROM orders o
         INNER JOIN documents d ON d.id = o.document_id
         WHERE o.created_at >= ? AND o.created_at <= ?
           AND o.status NOT IN ('pending_payment', 'cancelled')
           ${countryJoinDoc}
         GROUP BY d.id, d.title, d.category
         ORDER BY revenue_amount DESC, units_sold DESC
         LIMIT 5`,
      )
      .bind(fromSql, toSql, ...countryBinds)
      .all<{
        id: string;
        title: string;
        category: string;
        orders_count: number;
        units_sold: number;
        revenue_amount: number;
      }>(),
    db
      .prepare(
        `SELECT
           u.id,
           u.full_name,
           COUNT(*) AS orders_count,
           COALESCE(SUM(o.total_amount), 0) AS revenue_amount,
           COALESCE(SUM(o.commission_amount), 0) AS commission_amount
         FROM orders o
         INNER JOIN documents d ON d.id = o.document_id
         INNER JOIN users u ON u.id = o.seller_id
         WHERE o.created_at >= ? AND o.created_at <= ?
           AND o.status NOT IN ('pending_payment', 'cancelled')
           ${countryJoinDoc}
         GROUP BY u.id, u.full_name
         ORDER BY revenue_amount DESC
         LIMIT 5`,
      )
      .bind(fromSql, toSql, ...countryBinds)
      .all<{
        id: string;
        full_name: string;
        orders_count: number;
        revenue_amount: number;
        commission_amount: number;
      }>(),
    db
      .prepare(
        `SELECT
           s.status,
           COUNT(*) AS cnt,
           SUM(CASE WHEN s.auto_renew = 1 THEN 1 ELSE 0 END) AS auto_renew_cnt
         FROM subscriptions s
         INNER JOIN plans p ON p.id = s.plan_id
         ${countryCode ? 'WHERE UPPER(p.country_code) = ?' : ''}
         GROUP BY s.status`,
      )
      .bind(...countryBinds)
      .all<{ status: string; cnt: number; auto_renew_cnt: number | null }>(),
    db
      .prepare(
        `SELECT COUNT(*) AS cnt
         FROM subscriptions s
         INNER JOIN plans p ON p.id = s.plan_id
         WHERE s.created_at >= ? AND s.created_at <= ?
         ${countryCode ? 'AND UPPER(p.country_code) = ?' : ''}`,
      )
      .bind(fromSql, toSql, ...countryBinds)
      .first<{ cnt: number }>(),
    db
      .prepare(
        `SELECT
           p.id,
           p.code,
           p.name,
           p.price_amount,
           p.currency,
           COUNT(s.id) AS active_count
         FROM plans p
         LEFT JOIN subscriptions s
           ON s.plan_id = p.id AND s.status IN ('active', 'grace_period')
         ${countryCode ? 'WHERE UPPER(p.country_code) = ?' : ''}
         GROUP BY p.id, p.code, p.name, p.price_amount, p.currency
         ORDER BY active_count DESC, p.price_amount DESC`,
      )
      .bind(...countryBinds)
      .all<{
        id: string;
        code: string;
        name: string;
        price_amount: number;
        currency: string;
        active_count: number;
      }>(),
    db
      .prepare(
        `SELECT
           COUNT(*) AS reads_count,
           COALESCE(SUM(re.pages_read), 0) AS pages_read
         FROM reading_events re
         INNER JOIN documents d ON d.id = re.document_id
         WHERE re.recorded_at >= ? AND re.recorded_at <= ? AND re.is_self_read = 0
         ${countryJoinDoc}`,
      )
      .bind(fromSql, toSql, ...countryBinds)
      .first<{ reads_count: number; pages_read: number }>(),
    db
      .prepare(
        `SELECT
           COUNT(*) AS total_count,
           SUM(CASE WHEN del.status = 'delivered' THEN 1 ELSE 0 END) AS delivered_count,
           SUM(CASE WHEN del.status IN ('searching', 'accepted', 'picked_up', 'en_route', 'arrived') THEN 1 ELSE 0 END) AS in_progress_count,
           SUM(CASE WHEN del.status = 'no_courier' THEN 1 ELSE 0 END) AS no_courier_count,
           SUM(CASE WHEN del.status = 'cancelled' THEN 1 ELSE 0 END) AS cancelled_count,
           COALESCE(SUM(CASE WHEN del.status = 'delivered' THEN del.delivery_fee ELSE 0 END), 0) AS delivery_fees,
           COALESCE(SUM(CASE WHEN del.status = 'delivered' THEN del.courier_payout ELSE 0 END), 0) AS courier_payouts,
           COALESCE(SUM(CASE WHEN del.status = 'delivered' THEN del.platform_delivery_commission ELSE 0 END), 0) AS delivery_commissions
         FROM deliveries del
         INNER JOIN orders o ON o.id = del.order_id
         INNER JOIN documents d ON d.id = o.document_id
         WHERE del.created_at >= ? AND del.created_at <= ?
         ${countryJoinDoc}`,
      )
      .bind(fromSql, toSql, ...countryBinds)
      .first<{
        total_count: number;
        delivered_count: number | null;
        in_progress_count: number | null;
        no_courier_count: number | null;
        cancelled_count: number | null;
        delivery_fees: number;
        courier_payouts: number;
        delivery_commissions: number;
      }>(),
    db
      .prepare(
        `SELECT
           AVG((julianday(del.delivered_at) - julianday(COALESCE(del.accepted_at, del.created_at))) * 1440.0) AS avg_minutes
         FROM deliveries del
         INNER JOIN orders o ON o.id = del.order_id
         INNER JOIN documents d ON d.id = o.document_id
         WHERE del.status = 'delivered'
           AND del.delivered_at IS NOT NULL
           AND del.created_at >= ? AND del.created_at <= ?
           ${countryJoinDoc}`,
      )
      .bind(fromSql, toSql, ...countryBinds)
      .first<{ avg_minutes: number | null }>(),
    db
      .prepare(
        `SELECT COUNT(*) AS cnt
         FROM courier_profiles cp
         INNER JOIN users u ON u.id = cp.user_id
         WHERE cp.is_online = 1 AND u.status = 'active'
         ${countryCode ? 'AND UPPER(u.country_code) = ?' : ''}`,
      )
      .bind(...countryBinds)
      .first<{ cnt: number }>(),
    db
      .prepare(
        `SELECT
           COALESCE(SUM(gross_pool_amount), 0) AS gross_pool,
           COALESCE(SUM(commission_amount), 0) AS commission_amount,
           COALESCE(SUM(distributed_amount), 0) AS distributed_amount
         FROM subscription_payout_cycles
         WHERE created_at >= ? AND created_at <= ?`,
      )
      .bind(fromSql, toSql)
      .first<{ gross_pool: number; commission_amount: number; distributed_amount: number }>(),
    db
      .prepare(
        `SELECT COUNT(*) AS cnt, COALESCE(SUM(amount), 0) AS total_amount
         FROM wallet_refunds
         WHERE created_at >= ? AND created_at <= ?`,
      )
      .bind(fromSql, toSql)
      .first<{ cnt: number; total_amount: number }>(),
    db
      .prepare(
        `SELECT COUNT(*) AS cnt, COALESCE(SUM(amount), 0) AS total_amount
         FROM withdrawal_requests
         WHERE status = 'completed' AND created_at >= ? AND created_at <= ?`,
      )
      .bind(fromSql, toSql)
      .first<{ cnt: number; total_amount: number }>(),
    db
      .prepare(
        `SELECT
           substr(o.created_at, 1, 10) AS day,
           COUNT(*) AS orders_count,
           COALESCE(SUM(o.total_amount), 0) AS sales_amount,
           COALESCE(SUM(o.commission_amount), 0) AS commissions_amount
         FROM orders o
         INNER JOIN documents d ON d.id = o.document_id
         WHERE o.created_at >= ? AND o.created_at <= ?
           AND o.status NOT IN ('pending_payment', 'cancelled')
           ${countryJoinDoc}
         GROUP BY day
         ORDER BY day ASC`,
      )
      .bind(fromSql, toSql, ...countryBinds)
      .all<{ day: string; orders_count: number; sales_amount: number; commissions_amount: number }>(),
    db
      .prepare(
        `SELECT
           substr(COALESCE(del.delivered_at, del.updated_at), 1, 10) AS day,
           COUNT(*) AS delivered_count,
           COALESCE(SUM(del.platform_delivery_commission), 0) AS delivery_commissions
         FROM deliveries del
         INNER JOIN orders o ON o.id = del.order_id
         INNER JOIN documents d ON d.id = o.document_id
         WHERE del.status = 'delivered'
           AND del.created_at >= ? AND del.created_at <= ?
           ${countryJoinDoc}
         GROUP BY day
         ORDER BY day ASC`,
      )
      .bind(fromSql, toSql, ...countryBinds)
      .all<{ day: string; delivered_count: number; delivery_commissions: number }>(),
    db
      .prepare(
        `SELECT
           substr(s.created_at, 1, 10) AS day,
           COUNT(*) AS new_subs_count
         FROM subscriptions s
         INNER JOIN plans p ON p.id = s.plan_id
         WHERE s.created_at >= ? AND s.created_at <= ?
         ${countryCode ? 'AND UPPER(p.country_code) = ?' : ''}
         GROUP BY day
         ORDER BY day ASC`,
      )
      .bind(fromSql, toSql, ...countryBinds)
      .all<{ day: string; new_subs_count: number }>(),
  ]);

  const paidOrders = salesRow?.paid_orders ?? 0;
  const grossSales = salesRow?.gross_sales ?? 0;
  const physicalCommissions = salesRow?.physical_commissions ?? 0;

  let activeSubs = 0;
  let graceSubs = 0;
  let expiredSubs = 0;
  let cancelledSubs = 0;
  let activeAutoRenew = 0;
  for (const row of subsStatusRes.results) {
    if (row.status === 'active') {
      activeSubs = row.cnt;
      activeAutoRenew += row.auto_renew_cnt ?? 0;
    } else if (row.status === 'grace_period') {
      graceSubs = row.cnt;
      activeAutoRenew += row.auto_renew_cnt ?? 0;
    } else if (row.status === 'expired') {
      expiredSubs = row.cnt;
    } else if (row.status === 'cancelled') {
      cancelledSubs = row.cnt;
    }
  }
  const activeWithGrace = activeSubs + graceSubs;
  const autoRenewRatePercent =
    activeWithGrace > 0 ? Math.round((activeAutoRenew / activeWithGrace) * 100) : 0;

  const totalDeliveries = deliveriesRow?.total_count ?? 0;
  const deliveredCount = deliveriesRow?.delivered_count ?? 0;
  const completionRatePercent =
    totalDeliveries > 0 ? Math.round((deliveredCount / totalDeliveries) * 100) : 0;
  const deliveryCommissions = deliveriesRow?.delivery_commissions ?? 0;

  const subscriptionGrossPool = subRevenueRow?.gross_pool ?? 0;
  const subscriptionCommissions = subRevenueRow?.commission_amount ?? 0;
  const totalPlatformRevenue =
    physicalCommissions + deliveryCommissions + subscriptionCommissions;
  const totalGrossMerchandiseVolume = grossSales + subscriptionGrossPool;

  // Fusionner les séries quotidiennes
  const dailyMap = new Map<
    string,
    {
      date: string;
      ordersCount: number;
      salesAmount: number;
      deliveredCount: number;
      newSubscriptionsCount: number;
      commissionsAmount: number;
    }
  >();

  const ensureDay = (day: string) => {
    let entry = dailyMap.get(day);
    if (!entry) {
      entry = {
        date: day,
        ordersCount: 0,
        salesAmount: 0,
        deliveredCount: 0,
        newSubscriptionsCount: 0,
        commissionsAmount: 0,
      };
      dailyMap.set(day, entry);
    }
    return entry;
  };

  for (const row of dailyOrdersRes.results) {
    const entry = ensureDay(row.day);
    entry.ordersCount = row.orders_count;
    entry.salesAmount = row.sales_amount;
    entry.commissionsAmount += row.commissions_amount;
  }
  for (const row of dailyDeliveriesRes.results) {
    const entry = ensureDay(row.day);
    entry.deliveredCount = row.delivered_count;
    entry.commissionsAmount += row.delivery_commissions;
  }
  for (const row of dailySubsRes.results) {
    const entry = ensureDay(row.day);
    entry.newSubscriptionsCount = row.new_subs_count;
  }

  const dailySeries = Array.from(dailyMap.values()).sort((a, b) => a.date.localeCompare(b.date));

  return {
    currency: defaultCurrency,
    period: {
      days: window.days,
      from: window.fromIso,
      to: window.toIso,
      countryCode: window.countryCode,
    },
    sales: {
      totalOrders: salesRow?.total_orders ?? 0,
      paidOrdersCount: paidOrders,
      deliveredOrdersCount: salesRow?.delivered_orders ?? 0,
      cancelledOrdersCount: salesRow?.cancelled_orders ?? 0,
      unitsSold: salesRow?.units_sold ?? 0,
      grossSalesAmount: grossSales,
      averageOrderValue: paidOrders > 0 ? Math.round(grossSales / paidOrders) : 0,
      topDocuments: topDocsRes.results.map((r) => ({
        id: r.id,
        title: r.title,
        category: r.category,
        ordersCount: r.orders_count,
        unitsSold: r.units_sold,
        revenueAmount: r.revenue_amount,
      })),
      topSellers: topSellersRes.results.map((r) => ({
        id: r.id,
        fullName: r.full_name,
        ordersCount: r.orders_count,
        revenueAmount: r.revenue_amount,
        commissionAmount: r.commission_amount,
      })),
    },
    subscriptions: {
      activeCount: activeSubs,
      gracePeriodCount: graceSubs,
      activeTotalWithGrace: activeWithGrace,
      expiredCount: expiredSubs,
      cancelledCount: cancelledSubs,
      newInPeriodCount: subsNewRow?.cnt ?? 0,
      autoRenewRatePercent,
      readingEventsCount: readingRow?.reads_count ?? 0,
      pagesReadInPeriod: readingRow?.pages_read ?? 0,
      plansBreakdown: subsByPlanRes.results.map((p) => ({
        id: p.id,
        code: p.code,
        name: p.name,
        priceAmount: p.price_amount,
        currency: p.currency,
        activeCount: p.active_count,
      })),
    },
    deliveries: {
      totalCount: totalDeliveries,
      deliveredCount,
      inProgressCount: deliveriesRow?.in_progress_count ?? 0,
      noCourierCount: deliveriesRow?.no_courier_count ?? 0,
      cancelledCount: deliveriesRow?.cancelled_count ?? 0,
      completionRatePercent,
      averageDeliveryMinutes:
        avgDeliveryRow?.avg_minutes !== null && avgDeliveryRow?.avg_minutes !== undefined
          ? Math.max(0, Math.round(avgDeliveryRow.avg_minutes))
          : null,
      activeCouriersOnlineCount: onlineCouriersRow?.cnt ?? 0,
      deliveryFeesTotal: deliveriesRow?.delivery_fees ?? 0,
      courierPayoutsTotal: deliveriesRow?.courier_payouts ?? 0,
    },
    revenue: {
      physicalSalesGross: grossSales,
      physicalCommissions,
      deliveryCommissions,
      subscriptionGrossPool,
      subscriptionCommissions,
      subscriptionDistributedToSellers: subRevenueRow?.distributed_amount ?? 0,
      totalPlatformRevenue,
      totalGrossMerchandiseVolume,
      refundsCount: refundsRow?.cnt ?? 0,
      refundsTotal: refundsRow?.total_amount ?? 0,
      withdrawalsCompletedCount: withdrawalsRow?.cnt ?? 0,
      withdrawalsCompletedTotal: withdrawalsRow?.total_amount ?? 0,
    },
    dailySeries,
  };
}

export function createAdminStatsRoutes() {
  const routes = new Hono<AppContext>();

  routes.use('*', requireAdminAuth, requireAdminPermission('finance:reports'));

  routes.get('/overview', async (c) => {
    const window = resolveStatsWindow({
      days: c.req.query('days'),
      from: c.req.query('from'),
      to: c.req.query('to'),
      countryCode: c.req.query('countryCode'),
    });

    const stats = await computeAdminStatistics(
      c.env.DB,
      c.env.DEFAULT_CURRENCY || 'XOF',
      window,
    );
    return c.json(stats);
  });

  routes.get('/export', requireRecentAdminReauth(), async (c) => {
    const adminUser = c.get('adminUser')!;
    const format = (c.req.query('format') || 'csv').trim().toLowerCase();
    if (format !== 'csv' && format !== 'json') {
      throw new AppError(400, 'VALIDATION_ERROR', 'Format d’export invalide (csv ou json).');
    }

    const window = resolveStatsWindow({
      days: c.req.query('days'),
      from: c.req.query('from'),
      to: c.req.query('to'),
      countryCode: c.req.query('countryCode'),
    });

    const stats = await computeAdminStatistics(
      c.env.DB,
      c.env.DEFAULT_CURRENCY || 'XOF',
      window,
    );

    const ipAddress = c.req.header('cf-connecting-ip') || c.req.header('x-forwarded-for') || null;
    await recordAdminAuditLog(c.env.DB, {
      adminId: adminUser.id,
      action: 'ADMIN_STATS_EXPORTED',
      targetType: 'statistics',
      targetId: `${window.days}d_${format}`,
      details: {
        format,
        from: window.fromIso,
        to: window.toIso,
        countryCode: window.countryCode,
        totalPlatformRevenue: stats.revenue.totalPlatformRevenue,
        ...(ipAddress ? { ipAddress } : {}),
      },
    });

    if (format === 'json') {
      return new Response(JSON.stringify(stats, null, 2), {
        status: 200,
        headers: {
          'Content-Type': 'application/json; charset=utf-8',
          'Content-Disposition': `attachment; filename="nrisa-statistiques-${window.days}j.json"`,
          'Cache-Control': 'no-store',
        },
      });
    }

    const lines: string[] = [
      'section,indicateur,valeur,unite',
      ...[
        ['ventes', 'commandes_payees', String(stats.sales.paidOrdersCount), 'commandes'],
        ['ventes', 'unites_vendues', String(stats.sales.unitsSold), 'documents'],
        ['ventes', 'volume_ventes_physiques', String(stats.sales.grossSalesAmount), stats.currency],
        ['ventes', 'panier_moyen', String(stats.sales.averageOrderValue), stats.currency],
        ['abonnements', 'abonnes_actifs', String(stats.subscriptions.activeCount), 'abonnes'],
        ['abonnements', 'abonnes_delai_grace', String(stats.subscriptions.gracePeriodCount), 'abonnes'],
        ['abonnements', 'nouveaux_abonnes_periode', String(stats.subscriptions.newInPeriodCount), 'abonnes'],
        ['abonnements', 'pages_lues_periode', String(stats.subscriptions.pagesReadInPeriod), 'pages'],
        ['livraisons', 'courses_totales', String(stats.deliveries.totalCount), 'courses'],
        ['livraisons', 'courses_livrees', String(stats.deliveries.deliveredCount), 'courses'],
        ['livraisons', 'taux_reussite', String(stats.deliveries.completionRatePercent), '%'],
        ['livraisons', 'temps_moyen', String(stats.deliveries.averageDeliveryMinutes ?? 0), 'minutes'],
        ['revenus', 'commissions_physiques', String(stats.revenue.physicalCommissions), stats.currency],
        ['revenus', 'commissions_livraisons', String(stats.revenue.deliveryCommissions), stats.currency],
        ['revenus', 'commissions_abonnements', String(stats.revenue.subscriptionCommissions), stats.currency],
        ['revenus', 'revenus_nets_plateforme', String(stats.revenue.totalPlatformRevenue), stats.currency],
        ['revenus', 'volume_brut_gmv', String(stats.revenue.totalGrossMerchandiseVolume), stats.currency],
      ].map((row) => row.map(escapeCsvCell).join(',')),
      '',
      'date,commandes,ventes,courses_livrees,nouveaux_abonnes,commissions',
      ...stats.dailySeries.map((d) =>
        [
          d.date,
          String(d.ordersCount),
          String(d.salesAmount),
          String(d.deliveredCount),
          String(d.newSubscriptionsCount),
          String(d.commissionsAmount),
        ]
          .map(escapeCsvCell)
          .join(','),
      ),
    ];

    return new Response(`${lines.join('\n')}\n`, {
      status: 200,
      headers: {
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': `attachment; filename="nrisa-statistiques-${window.days}j.csv"`,
        'Cache-Control': 'no-store',
      },
    });
  });

  return routes;
}
