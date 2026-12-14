import { Hono } from 'hono';
import type { AppContext } from '../types/env';
import { recordAdminAuditLog } from '../lib/admin-audit';
import { getCountryMapDefaults, type MapCoordinates } from '../lib/delivery-addresses';
import { retryNoCourierDeliverySearch } from '../lib/delivery-incidents';
import type { GpsTrailPoint, LiveGpsPosition } from '../lib/delivery-tracker-core';
import {
  ACTIVE_TRACKING_DELIVERY_STATUSES,
  getDeliveryLiveTracking,
} from '../lib/delivery-tracking';
import { AppError } from '../lib/errors';
import { getSetting } from '../lib/settings';
import {
  requireAdminAuth,
  requireAdminPermission,
  requireRecentAdminReauth,
} from '../middleware/auth';

const VALID_DELIVERY_STATUSES = new Set([
  'searching',
  'accepted',
  'picked_up',
  'en_route',
  'arrived',
  'delivered',
  'cancelled',
  'no_courier',
]);

interface AdminDeliveryRow {
  delivery_id: string;
  order_id: string;
  delivery_status: string;
  order_status: string;
  delivery_fee: number;
  courier_payout: number;
  currency: string;
  search_radius_km: number | null;
  accept_deadline_at: string | null;
  dispatch_attempt: number;
  incident_type: string | null;
  incident_note: string | null;
  accepted_at: string | null;
  picked_up_at: string | null;
  arrived_at: string | null;
  delivered_at: string | null;
  created_at: string;
  updated_at: string;
  document_title: string;
  country_code: string;
  buyer_id: string;
  buyer_name: string;
  buyer_phone: string | null;
  seller_id: string;
  seller_name: string;
  delivery_address: string;
  delivery_city: string | null;
  delivery_lat: number | null;
  delivery_lng: number | null;
  pickup_lat: number | null;
  pickup_lng: number | null;
  courier_id: string | null;
  courier_name: string | null;
  courier_phone: string | null;
  courier_vehicle: string | null;
  courier_lat: number | null;
  courier_lng: number | null;
  courier_location_updated_at: string | null;
}

interface OnlineCourierRow {
  user_id: string;
  full_name: string;
  phone: string | null;
  vehicle_type: string;
  current_lat: number | null;
  current_lng: number | null;
  location_updated_at: string | null;
  online_since: string | null;
  active_delivery_id: string | null;
}

export function createAdminDeliveriesRoutes() {
  const routes = new Hono<AppContext>();

  routes.use('*', requireAdminAuth);

  routes.get('/live', requireAdminPermission('deliveries:view'), async (c) => {
    const rawStatus = c.req.query('status')?.trim().toLowerCase() || '';
    if (rawStatus && !VALID_DELIVERY_STATUSES.has(rawStatus)) {
      throw new AppError(400, 'VALIDATION_ERROR', 'Statut de livraison invalide.');
    }

    const includeCompleted = c.req.query('includeCompleted') === 'true';

    const conditions: string[] = [];
    const bindings: unknown[] = [];

    if (rawStatus) {
      conditions.push('del.status = ?');
      bindings.push(rawStatus);
    } else if (!includeCompleted) {
      conditions.push("del.status IN ('searching', 'accepted', 'picked_up', 'en_route', 'arrived', 'no_courier')");
    }

    const whereSql = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
    const deliveryRules = await getSetting(c.env, 'delivery.rules');
    const defaultCenter = getCountryMapDefaults(c.env.DEFAULT_COUNTRY || 'BF').center;

    const [deliveriesRes, onlineCouriersRes, statusCountsRes, deliveredTodayRow] =
      await Promise.all([
        c.env.DB.prepare(
          `SELECT
             del.id AS delivery_id,
             del.order_id,
             del.status AS delivery_status,
             o.status AS order_status,
             del.delivery_fee,
             del.courier_payout,
             del.currency,
             del.search_radius_km,
             del.accept_deadline_at,
             del.dispatch_attempt,
             del.incident_type,
             del.incident_note,
             del.accepted_at,
             del.picked_up_at,
             del.arrived_at,
             del.delivered_at,
             del.created_at,
             del.updated_at,
             d.title AS document_title,
             d.country_code,
             o.buyer_id,
             bu.full_name AS buyer_name,
             bu.phone AS buyer_phone,
             o.seller_id,
             su.full_name AS seller_name,
             o.delivery_address,
             o.delivery_city,
             o.delivery_lat,
             o.delivery_lng,
             (SELECT da.latitude FROM delivery_addresses da WHERE da.user_id = o.seller_id ORDER BY da.is_default DESC, da.updated_at DESC LIMIT 1) AS pickup_lat,
             (SELECT da.longitude FROM delivery_addresses da WHERE da.user_id = o.seller_id ORDER BY da.is_default DESC, da.updated_at DESC LIMIT 1) AS pickup_lng,
             del.courier_id,
             cu.full_name AS courier_name,
             cu.phone AS courier_phone,
             cp.vehicle_type AS courier_vehicle,
             cp.current_lat AS courier_lat,
             cp.current_lng AS courier_lng,
             cp.location_updated_at AS courier_location_updated_at
           FROM deliveries del
           INNER JOIN orders o ON o.id = del.order_id
           INNER JOIN documents d ON d.id = o.document_id
           INNER JOIN users bu ON bu.id = o.buyer_id
           INNER JOIN users su ON su.id = o.seller_id
           LEFT JOIN users cu ON cu.id = del.courier_id
           LEFT JOIN courier_profiles cp ON cp.user_id = del.courier_id
           ${whereSql}
           ORDER BY
             CASE del.status
               WHEN 'no_courier' THEN 0
               WHEN 'arrived' THEN 1
               WHEN 'en_route' THEN 2
               WHEN 'picked_up' THEN 3
               WHEN 'accepted' THEN 4
               WHEN 'searching' THEN 5
               ELSE 6
             END ASC,
             del.updated_at DESC
           LIMIT 100`,
        )
          .bind(...bindings)
          .all<AdminDeliveryRow>(),
        c.env.DB.prepare(
          `SELECT
             cp.user_id,
             u.full_name,
             u.phone,
             cp.vehicle_type,
             cp.current_lat,
             cp.current_lng,
             cp.location_updated_at,
             cp.online_since,
             (
               SELECT del2.id
               FROM deliveries del2
               WHERE del2.courier_id = cp.user_id
                 AND del2.status IN ('accepted', 'picked_up', 'en_route', 'arrived')
               LIMIT 1
             ) AS active_delivery_id
           FROM courier_profiles cp
           INNER JOIN users u ON u.id = cp.user_id
           WHERE cp.is_online = 1 AND u.status = 'active'
           ORDER BY cp.location_updated_at DESC
           LIMIT 100`,
        ).all<OnlineCourierRow>(),
        c.env.DB.prepare('SELECT status, COUNT(*) AS cnt FROM deliveries GROUP BY status').all<{
          status: string;
          cnt: number;
        }>(),
        c.env.DB.prepare(
          `SELECT COUNT(*) AS cnt
           FROM deliveries
           WHERE status = 'delivered' AND date(delivered_at) = date('now')`,
        ).first<{ cnt: number }>(),
      ]);

    const ns = c.env.DELIVERY_TRACKER;
    const hasDo = Boolean(ns && typeof ns.idFromName === 'function' && typeof ns.get === 'function');

    const deliveries = await Promise.all(
      deliveriesRes.results.map(async (row) => {
        const fallback = getCountryMapDefaults(row.country_code || c.env.DEFAULT_COUNTRY || 'BF').center;
        const pickupLocation: MapCoordinates =
          row.pickup_lat !== null && row.pickup_lng !== null
            ? { latitude: row.pickup_lat, longitude: row.pickup_lng }
            : fallback;
        const dropoffLocation: MapCoordinates =
          row.delivery_lat !== null && row.delivery_lng !== null
            ? { latitude: row.delivery_lat, longitude: row.delivery_lng }
            : fallback;

        const trackingActive = ACTIVE_TRACKING_DELIVERY_STATUSES.has(row.delivery_status);
        let livePosition: LiveGpsPosition | null = null;
        let trail: GpsTrailPoint[] = [];
        let subscribers = 0;

        if (trackingActive && hasDo) {
          try {
            const stub = ns.get(ns.idFromName(row.delivery_id));
            const doRes = await stub.fetch('https://delivery-tracker.internal/position', {
              method: 'GET',
            });
            if (doRes.ok) {
              const snapshot = (await doRes.json()) as {
                active: boolean;
                position: LiveGpsPosition | null;
                trail: GpsTrailPoint[];
                subscribers: number;
              };
              if (snapshot.active) {
                livePosition = snapshot.position;
                trail = snapshot.trail ?? [];
                subscribers = snapshot.subscribers ?? 0;
              }
            }
          } catch {
            // Repli silencieux sur la dernière position connue en base
          }
        }

        if (!livePosition && trackingActive && row.courier_lat !== null && row.courier_lng !== null) {
          livePosition = {
            deliveryId: row.delivery_id,
            courierId: row.courier_id ?? '',
            latitude: row.courier_lat,
            longitude: row.courier_lng,
            heading: null,
            speedKmh: null,
            accuracyMeters: null,
            remainingDistanceKm: 0,
            etaMinutes: 0,
            recordedAt: row.courier_location_updated_at ?? row.updated_at,
          };
        }

        return {
          deliveryId: row.delivery_id,
          orderId: row.order_id,
          deliveryStatus: row.delivery_status,
          orderStatus: row.order_status,
          trackingActive,
          documentTitle: row.document_title,
          buyer: {
            id: row.buyer_id,
            fullName: row.buyer_name,
            phone: row.buyer_phone,
          },
          seller: {
            id: row.seller_id,
            fullName: row.seller_name,
          },
          courier: row.courier_id
            ? {
                id: row.courier_id,
                fullName: row.courier_name ?? 'Livreur NRISA',
                phone: row.courier_phone,
                vehicleType: row.courier_vehicle ?? 'moto',
              }
            : null,
          deliveryFee: row.delivery_fee,
          courierPayout: row.courier_payout,
          currency: row.currency,
          dropoffAddress: row.delivery_address,
          dropoffCity: row.delivery_city,
          pickupLocation,
          dropoffLocation,
          livePosition,
          trail,
          subscribers,
          searchRadiusKm: row.search_radius_km,
          dispatchAttempt: row.dispatch_attempt,
          acceptDeadlineAt: row.accept_deadline_at,
          incidentType: row.incident_type,
          incidentNote: row.incident_note,
          acceptedAt: row.accepted_at,
          pickedUpAt: row.picked_up_at,
          arrivedAt: row.arrived_at,
          deliveredAt: row.delivered_at,
          createdAt: row.created_at,
          updatedAt: row.updated_at,
        };
      }),
    );

    const countsByStatus = {
      searching: 0,
      accepted: 0,
      picked_up: 0,
      en_route: 0,
      arrived: 0,
      no_courier: 0,
      delivered: 0,
      cancelled: 0,
    };
    type DeliveryCountKey = keyof typeof countsByStatus;
    for (const row of statusCountsRes.results) {
      if (row.status in countsByStatus) {
        countsByStatus[row.status as DeliveryCountKey] = row.cnt;
      }
    }

    return c.json({
      deliveries,
      onlineCouriers: onlineCouriersRes.results.map((cu) => ({
        userId: cu.user_id,
        fullName: cu.full_name,
        phone: cu.phone,
        vehicleType: cu.vehicle_type,
        latitude: cu.current_lat,
        longitude: cu.current_lng,
        locationUpdatedAt: cu.location_updated_at,
        onlineSince: cu.online_since,
        activeDeliveryId: cu.active_delivery_id,
      })),
      summary: {
        activeCount:
          countsByStatus.searching +
          countsByStatus.accepted +
          countsByStatus.picked_up +
          countsByStatus.en_route +
          countsByStatus.arrived,
        searchingCount: countsByStatus.searching,
        inProgressCount:
          countsByStatus.accepted +
          countsByStatus.picked_up +
          countsByStatus.en_route +
          countsByStatus.arrived,
        noCourierCount: countsByStatus.no_courier,
        deliveredTodayCount: deliveredTodayRow?.cnt ?? 0,
        onlineCouriersCount: onlineCouriersRes.results.length,
      },
      countsByStatus,
      gpsIntervalSec: deliveryRules.gpsIntervalSec,
      mapCenter: defaultCenter,
    });
  });

  routes.get('/:id/tracking', requireAdminPermission('deliveries:view'), async (c) => {
    const adminUser = c.get('adminUser')!;
    const deliveryId = c.req.param('id').trim();
    const tracking = await getDeliveryLiveTracking(c.env, {
      deliveryId,
      viewerId: adminUser.id,
      viewerRoles: ['admin'],
    });
    return c.json({ tracking });
  });

  routes.post(
    '/:id/retry-search',
    requireAdminPermission('orders:manage'),
    requireRecentAdminReauth(),
    async (c) => {
      const adminUser = c.get('adminUser')!;
      const deliveryId = c.req.param('id').trim();
      const ipAddress = c.req.header('cf-connecting-ip') || c.req.header('x-forwarded-for') || null;

      const result = await retryNoCourierDeliverySearch(c.env, {
        deliveryId,
        actorId: adminUser.id,
        actorRoles: ['admin'],
        ipAddress,
        deviceInfo: c.req.header('user-agent') || null,
      });

      await recordAdminAuditLog(c.env.DB, {
        adminId: adminUser.id,
        action: 'DELIVERY_SEARCH_RETRIED',
        targetType: 'delivery',
        targetId: deliveryId,
        details: {
          orderId: result.orderId,
          searchRadiusKm: result.searchRadiusKm,
          acceptDeadlineAt: result.acceptDeadlineAt,
          ...(ipAddress ? { ipAddress } : {}),
        },
      });

      return c.json({ delivery: result });
    },
  );

  return routes;
}
