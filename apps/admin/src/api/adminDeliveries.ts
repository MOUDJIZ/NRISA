import { adminFetch } from './adminHttp';
import { AdminApiError } from './adminAuth';

export interface MapPoint {
  latitude: number;
  longitude: number;
}

export interface LiveGpsPositionItem {
  deliveryId: string;
  courierId: string;
  latitude: number;
  longitude: number;
  heading: number | null;
  speedKmh: number | null;
  accuracyMeters: number | null;
  remainingDistanceKm: number;
  etaMinutes: number;
  recordedAt: string;
}

export interface GpsTrailPointItem {
  latitude: number;
  longitude: number;
  recordedAt: string;
}

export interface AdminLiveDeliveryItem {
  deliveryId: string;
  orderId: string;
  deliveryStatus: string;
  orderStatus: string;
  trackingActive: boolean;
  documentTitle: string;
  buyer: {
    id: string;
    fullName: string;
    phone: string | null;
  };
  seller: {
    id: string;
    fullName: string;
  };
  courier: {
    id: string;
    fullName: string;
    phone: string | null;
    vehicleType: string;
  } | null;
  deliveryFee: number;
  courierPayout: number;
  currency: string;
  dropoffAddress: string;
  dropoffCity: string | null;
  pickupLocation: MapPoint;
  dropoffLocation: MapPoint;
  livePosition: LiveGpsPositionItem | null;
  trail: GpsTrailPointItem[];
  subscribers: number;
  searchRadiusKm: number | null;
  dispatchAttempt: number;
  acceptDeadlineAt: string | null;
  incidentType: string | null;
  incidentNote: string | null;
  acceptedAt: string | null;
  pickedUpAt: string | null;
  arrivedAt: string | null;
  deliveredAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface AdminOnlineCourierItem {
  userId: string;
  fullName: string;
  phone: string | null;
  vehicleType: string;
  latitude: number | null;
  longitude: number | null;
  locationUpdatedAt: string | null;
  onlineSince: string | null;
  activeDeliveryId: string | null;
}

export interface AdminLiveDeliveriesResponse {
  deliveries: AdminLiveDeliveryItem[];
  onlineCouriers: AdminOnlineCourierItem[];
  summary: {
    activeCount: number;
    searchingCount: number;
    inProgressCount: number;
    noCourierCount: number;
    deliveredTodayCount: number;
    onlineCouriersCount: number;
  };
  countsByStatus: Record<string, number>;
  gpsIntervalSec: number;
  mapCenter: MapPoint;
}

export interface AdminDeliveriesClient {
  listLive(
    accessToken: string,
    params?: { status?: string; includeCompleted?: boolean },
  ): Promise<AdminLiveDeliveriesResponse>;
  retrySearch(
    accessToken: string,
    deliveryId: string,
  ): Promise<{
    delivery: {
      deliveryId: string;
      orderId: string;
      status: 'searching';
      searchRadiusKm: number;
      acceptDeadlineAt: string;
    };
  }>;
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
      errObj?.code || 'ADMIN_API_ERROR',
      errObj?.message || 'Erreur lors du chargement des livraisons en direct.',
      res.status,
    );
  }
  return data as T;
}

export class HttpAdminDeliveriesClient implements AdminDeliveriesClient {
  constructor(private readonly apiBase: string = DEFAULT_API_BASE) {}

  async listLive(
    accessToken: string,
    params: { status?: string; includeCompleted?: boolean } = {},
  ): Promise<AdminLiveDeliveriesResponse> {
    const qs = new URLSearchParams();
    if (params.status) qs.set('status', params.status);
    if (params.includeCompleted) qs.set('includeCompleted', 'true');
    const query = qs.toString();

    const res = await adminFetch(
      `${this.apiBase}/v1/admin/deliveries/live${query ? `?${query}` : ''}`,
      {
        method: 'GET',
        headers: {
          Accept: 'application/json',
          Authorization: `Bearer ${accessToken}`,
        },
      },
    );
    return parseJsonOrThrow<AdminLiveDeliveriesResponse>(res);
  }

  async retrySearch(accessToken: string, deliveryId: string) {
    const res = await adminFetch(
      `${this.apiBase}/v1/admin/deliveries/${encodeURIComponent(deliveryId)}/retry-search`,
      {
        method: 'POST',
        headers: {
          Accept: 'application/json',
          Authorization: `Bearer ${accessToken}`,
        },
      },
    );
    return parseJsonOrThrow<{
      delivery: {
        deliveryId: string;
        orderId: string;
        status: 'searching';
        searchRadiusKm: number;
        acceptDeadlineAt: string;
      };
    }>(res);
  }
}
