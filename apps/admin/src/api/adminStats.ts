import { adminFetch } from './adminHttp';
import { AdminApiError } from './adminAuth';

export interface AdminStatsDailyPoint {
  date: string;
  ordersCount: number;
  salesAmount: number;
  deliveredCount: number;
  newSubscriptionsCount: number;
  commissionsAmount: number;
}

export interface AdminStatsOverviewResponse {
  currency: string;
  period: {
    days: number;
    from: string;
    to: string;
    countryCode: string | null;
  };
  sales: {
    totalOrders: number;
    paidOrdersCount: number;
    deliveredOrdersCount: number;
    cancelledOrdersCount: number;
    unitsSold: number;
    grossSalesAmount: number;
    averageOrderValue: number;
    topDocuments: Array<{
      id: string;
      title: string;
      category: string;
      ordersCount: number;
      unitsSold: number;
      revenueAmount: number;
    }>;
    topSellers: Array<{
      id: string;
      fullName: string;
      ordersCount: number;
      revenueAmount: number;
      commissionAmount: number;
    }>;
  };
  subscriptions: {
    activeCount: number;
    gracePeriodCount: number;
    activeTotalWithGrace: number;
    expiredCount: number;
    cancelledCount: number;
    newInPeriodCount: number;
    autoRenewRatePercent: number;
    readingEventsCount: number;
    pagesReadInPeriod: number;
    plansBreakdown: Array<{
      id: string;
      code: string;
      name: string;
      priceAmount: number;
      currency: string;
      activeCount: number;
    }>;
  };
  deliveries: {
    totalCount: number;
    deliveredCount: number;
    inProgressCount: number;
    noCourierCount: number;
    cancelledCount: number;
    completionRatePercent: number;
    averageDeliveryMinutes: number | null;
    activeCouriersOnlineCount: number;
    deliveryFeesTotal: number;
    courierPayoutsTotal: number;
  };
  revenue: {
    physicalSalesGross: number;
    physicalCommissions: number;
    deliveryCommissions: number;
    subscriptionGrossPool: number;
    subscriptionCommissions: number;
    subscriptionDistributedToSellers: number;
    totalPlatformRevenue: number;
    totalGrossMerchandiseVolume: number;
    refundsCount: number;
    refundsTotal: number;
    withdrawalsCompletedCount: number;
    withdrawalsCompletedTotal: number;
  };
  dailySeries: AdminStatsDailyPoint[];
}

export interface AdminStatsClient {
  getOverview(
    accessToken: string,
    params?: { days?: number; countryCode?: string },
  ): Promise<AdminStatsOverviewResponse>;
  exportReport(
    accessToken: string,
    params: { format: 'csv' | 'json'; days?: number; countryCode?: string },
  ): Promise<string>;
}

const DEFAULT_API_BASE = import.meta.env.VITE_API_URL || 'http://127.0.0.1:8787';

async function parseJsonOrThrow<T>(res: Response): Promise<T> {
  const text = await res.text();
  let data: unknown = null;
  if (text.trim()) {
    try {
      data = JSON.parse(text);
    } catch {
      data = null;
    }
  }
  if (!res.ok) {
    const errObj =
      data && typeof data === 'object' && 'error' in data
        ? (data as { error?: { code?: string; message?: string } }).error
        : undefined;
    throw new AdminApiError(
      errObj?.code || 'ADMIN_STATS_ERROR',
      errObj?.message || 'Erreur lors du chargement des statistiques.',
      res.status,
    );
  }
  return data as T;
}

export class HttpAdminStatsClient implements AdminStatsClient {
  constructor(private readonly apiBase: string = DEFAULT_API_BASE) {}

  async getOverview(
    accessToken: string,
    params: { days?: number; countryCode?: string } = {},
  ): Promise<AdminStatsOverviewResponse> {
    const qs = new URLSearchParams();
    if (params.days !== undefined) qs.set('days', String(params.days));
    if (params.countryCode) qs.set('countryCode', params.countryCode);
    const query = qs.toString();

    const res = await adminFetch(`${this.apiBase}/v1/admin/stats/overview${query ? `?${query}` : ''}`, {
      method: 'GET',
      headers: {
        Accept: 'application/json',
        Authorization: `Bearer ${accessToken}`,
      },
    });
    return parseJsonOrThrow<AdminStatsOverviewResponse>(res);
  }

  async exportReport(
    accessToken: string,
    params: { format: 'csv' | 'json'; days?: number; countryCode?: string },
  ): Promise<string> {
    const qs = new URLSearchParams();
    qs.set('format', params.format);
    if (params.days !== undefined) qs.set('days', String(params.days));
    if (params.countryCode) qs.set('countryCode', params.countryCode);

    const res = await adminFetch(`${this.apiBase}/v1/admin/stats/export?${qs.toString()}`, {
      method: 'GET',
      headers: {
        Accept: params.format === 'csv' ? 'text/csv' : 'application/json',
        Authorization: `Bearer ${accessToken}`,
      },
    });
    if (!res.ok) {
      await parseJsonOrThrow(res);
    }
    return res.text();
  }
}
