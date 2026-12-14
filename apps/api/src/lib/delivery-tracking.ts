import type { EnvBindings } from '../types/env';
import type { GpsTrailPoint, LiveGpsPosition } from './delivery-tracker-core';
import {
  computeHaversineDistanceKm,
  getCountryMapDefaults,
  validateCoordinates,
  type MapCoordinates,
} from './delivery-addresses';
import { AppError } from './errors';
import { getSetting } from './settings';

export const ACTIVE_TRACKING_DELIVERY_STATUSES = new Set([
  'accepted',
  'picked_up',
  'en_route',
  'arrived',
]);

const DEFAULT_URBAN_SPEED_KMH = 25;

export function estimateDeliveryEtaMinutes(
  remainingDistanceKm: number,
  speedKmh: number | null,
): number {
  if (!Number.isFinite(remainingDistanceKm) || remainingDistanceKm <= 0.08) {
    return 0;
  }
  const effectiveSpeed =
    speedKmh !== null && Number.isFinite(speedKmh) && speedKmh >= 5 && speedKmh <= 120
      ? speedKmh
      : DEFAULT_URBAN_SPEED_KMH;
  return Math.max(1, Math.round((remainingDistanceKm / effectiveSpeed) * 60));
}

function getTrackerStub(env: EnvBindings, deliveryId: string): DurableObjectStub | null {
  const ns = env.DELIVERY_TRACKER;
  if (!ns || typeof ns.idFromName !== 'function' || typeof ns.get !== 'function') {
    return null;
  }
  const id = ns.idFromName(deliveryId);
  return ns.get(id);
}

interface DeliveryTrackingRow {
  delivery_id: string;
  order_id: string;
  courier_id: string | null;
  delivery_status: string;
  order_status: string;
  buyer_id: string;
  seller_id: string;
  document_title: string | null;
  delivery_address: string;
  delivery_city: string | null;
  delivery_lat: number | null;
  delivery_lng: number | null;
  country_code: string | null;
  courier_name: string | null;
  courier_vehicle: string | null;
  pickup_lat: number | null;
  pickup_lng: number | null;
}

async function loadDeliveryForTracking(
  env: EnvBindings,
  deliveryId: string,
): Promise<DeliveryTrackingRow> {
  const row = await env.DB.prepare(
    `SELECT
       del.id AS delivery_id,
       del.order_id,
       del.courier_id,
       del.status AS delivery_status,
       o.status AS order_status,
       o.buyer_id,
       o.seller_id,
       d.title AS document_title,
       o.delivery_address,
       o.delivery_city,
       o.delivery_lat,
       o.delivery_lng,
       d.country_code,
       cu.full_name AS courier_name,
       cp.vehicle_type AS courier_vehicle,
       (SELECT da.latitude FROM delivery_addresses da WHERE da.user_id = o.seller_id ORDER BY da.is_default DESC, da.updated_at DESC LIMIT 1) AS pickup_lat,
       (SELECT da.longitude FROM delivery_addresses da WHERE da.user_id = o.seller_id ORDER BY da.is_default DESC, da.updated_at DESC LIMIT 1) AS pickup_lng
     FROM deliveries del
     INNER JOIN orders o ON o.id = del.order_id
     INNER JOIN documents d ON d.id = o.document_id
     LEFT JOIN users cu ON cu.id = del.courier_id
     LEFT JOIN courier_profiles cp ON cp.user_id = del.courier_id
     WHERE del.id = ?
     LIMIT 1`,
  )
    .bind(deliveryId.trim())
    .first<DeliveryTrackingRow>();

  if (!row) {
    throw new AppError(404, 'DELIVERY_NOT_FOUND', 'Course introuvable.');
  }
  return row;
}

function assertTrackingViewerAccess(
  row: DeliveryTrackingRow,
  viewerId: string,
  viewerRoles: readonly string[],
): void {
  const isParticipant =
    row.buyer_id === viewerId || row.seller_id === viewerId || row.courier_id === viewerId;
  const isAdmin = viewerRoles.includes('admin');
  if (!isParticipant && !isAdmin) {
    throw new AppError(
      403,
      'FORBIDDEN',
      'Vous n’êtes pas autorisé à consulter le suivi GPS de cette livraison.',
    );
  }
}

function parseOptionalBoundedNumber(
  raw: unknown,
  field: string,
  min: number,
  max: number,
): number | null {
  if (raw === undefined || raw === null) return null;
  if (typeof raw !== 'number' || !Number.isFinite(raw) || raw < min || raw > max) {
    throw new AppError(
      400,
      'VALIDATION_ERROR',
      `${field} doit être un nombre compris entre ${min} et ${max}.`,
    );
  }
  return Math.round(raw * 100) / 100;
}

export interface LiveDeliveryTrackingDto {
  deliveryId: string;
  orderId: string;
  deliveryStatus: string;
  orderStatus: string;
  trackingActive: boolean;
  gpsIntervalSec: number;
  documentTitle: string;
  pickupLocation: MapCoordinates;
  dropoffAddress: string;
  dropoffCity: string | null;
  dropoffLocation: MapCoordinates;
  courier: {
    id: string;
    fullName: string;
    vehicleType: string;
  } | null;
  position: LiveGpsPosition | null;
  trail: GpsTrailPoint[];
  subscribers: number;
  websocketPath: string;
}

export async function pushCourierDeliveryLocation(
  env: EnvBindings,
  params: {
    courierId: string;
    deliveryId: string;
    latitude: unknown;
    longitude: unknown;
    heading?: unknown;
    speedKmh?: unknown;
    accuracyMeters?: unknown;
  },
): Promise<{
  position: LiveGpsPosition;
  gpsIntervalSec: number;
  subscribers: number;
}> {
  const row = await loadDeliveryForTracking(env, params.deliveryId);
  if (row.courier_id !== params.courierId) {
    throw new AppError(
      403,
      'FORBIDDEN',
      'Seul le livreur attribué à cette course peut publier sa position GPS.',
    );
  }
  if (!ACTIVE_TRACKING_DELIVERY_STATUSES.has(row.delivery_status)) {
    throw new AppError(
      409,
      'TRACKING_NOT_ACTIVE',
      'Le partage GPS n’est actif que pendant une course en cours.',
    );
  }

  const coords = validateCoordinates(params.latitude, params.longitude);
  const heading = parseOptionalBoundedNumber(params.heading, 'heading', 0, 360);
  const speedKmh = parseOptionalBoundedNumber(params.speedKmh, 'speedKmh', 0, 200);
  const accuracyMeters = parseOptionalBoundedNumber(
    params.accuracyMeters,
    'accuracyMeters',
    0,
    5000,
  );

  const fallback = getCountryMapDefaults(row.country_code || env.DEFAULT_COUNTRY || 'BF').center;
  const targetPoint: MapCoordinates =
    row.delivery_status === 'accepted'
      ? row.pickup_lat !== null && row.pickup_lng !== null
        ? { latitude: row.pickup_lat, longitude: row.pickup_lng }
        : fallback
      : row.delivery_lat !== null && row.delivery_lng !== null
        ? { latitude: row.delivery_lat, longitude: row.delivery_lng }
        : fallback;

  const remainingDistanceKm = computeHaversineDistanceKm(coords, targetPoint);
  const etaMinutes = estimateDeliveryEtaMinutes(remainingDistanceKm, speedKmh);
  const recordedAt = new Date().toISOString();
  const recordedAtSql = recordedAt.replace('T', ' ').slice(0, 19);

  // Mettre à jour la dernière position connue du livreur
  await env.DB.prepare(
    `UPDATE courier_profiles
     SET current_lat = ?,
         current_lng = ?,
         location_updated_at = ?,
         updated_at = datetime('now')
     WHERE user_id = ?`,
  )
    .bind(coords.latitude, coords.longitude, recordedAtSql, params.courierId)
    .run();

  const deliveryRules = await getSetting(env, 'delivery.rules');
  const positionPayload: LiveGpsPosition = {
    deliveryId: row.delivery_id,
    courierId: params.courierId,
    latitude: coords.latitude,
    longitude: coords.longitude,
    heading,
    speedKmh,
    accuracyMeters,
    remainingDistanceKm,
    etaMinutes,
    recordedAt,
  };

  const stub = getTrackerStub(env, row.delivery_id);
  if (!stub) {
    throw new AppError(
      503,
      'TRACKER_UNAVAILABLE',
      'Service de suivi GPS en direct temporairement indisponible.',
    );
  }

  const doRes = await stub.fetch('https://delivery-tracker.internal/position', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(positionPayload),
  });

  if (!doRes.ok) {
    const errText = await doRes.text().catch(() => '');
    if (doRes.status === 409) {
      throw new AppError(409, 'TRACKING_NOT_ACTIVE', 'Le suivi GPS de cette course est clôturé.');
    }
    throw new AppError(
      502,
      'TRACKER_ERROR',
      `Impossible d’enregistrer la position GPS (${errText.slice(0, 80)}).`,
    );
  }

  const data = (await doRes.json()) as { position: LiveGpsPosition; subscribers: number };
  return {
    position: data.position,
    gpsIntervalSec: deliveryRules.gpsIntervalSec,
    subscribers: data.subscribers ?? 0,
  };
}

export async function getDeliveryLiveTracking(
  env: EnvBindings,
  params: {
    deliveryId: string;
    viewerId: string;
    viewerRoles: readonly string[];
  },
): Promise<LiveDeliveryTrackingDto> {
  const row = await loadDeliveryForTracking(env, params.deliveryId);
  assertTrackingViewerAccess(row, params.viewerId, params.viewerRoles);

  const deliveryRules = await getSetting(env, 'delivery.rules');
  const fallback = getCountryMapDefaults(row.country_code || env.DEFAULT_COUNTRY || 'BF').center;
  const pickupLocation: MapCoordinates =
    row.pickup_lat !== null && row.pickup_lng !== null
      ? { latitude: row.pickup_lat, longitude: row.pickup_lng }
      : fallback;
  const dropoffLocation: MapCoordinates =
    row.delivery_lat !== null && row.delivery_lng !== null
      ? { latitude: row.delivery_lat, longitude: row.delivery_lng }
      : fallback;

  const trackingActive = ACTIVE_TRACKING_DELIVERY_STATUSES.has(row.delivery_status);
  let position: LiveGpsPosition | null = null;
  let trail: GpsTrailPoint[] = [];
  let subscribers = 0;

  if (trackingActive) {
    const stub = getTrackerStub(env, row.delivery_id);
    if (stub) {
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
          position = snapshot.position;
          trail = snapshot.trail ?? [];
          subscribers = snapshot.subscribers ?? 0;
        }
      }
    }
  }

  return {
    deliveryId: row.delivery_id,
    orderId: row.order_id,
    deliveryStatus: row.delivery_status,
    orderStatus: row.order_status,
    trackingActive,
    gpsIntervalSec: deliveryRules.gpsIntervalSec,
    documentTitle: row.document_title ?? 'Document physique',
    pickupLocation,
    dropoffAddress: row.delivery_address,
    dropoffCity: row.delivery_city,
    dropoffLocation,
    courier: row.courier_id
      ? {
          id: row.courier_id,
          fullName: row.courier_name ?? 'Livreur NRISA',
          vehicleType: row.courier_vehicle ?? 'moto',
        }
      : null,
    position,
    trail,
    subscribers,
    websocketPath: `/v1/deliveries/${row.delivery_id}/tracking/ws`,
  };
}

export async function connectDeliveryTrackingWebSocket(
  env: EnvBindings,
  params: {
    deliveryId: string;
    viewerId: string;
    viewerRoles: readonly string[];
    request: Request;
  },
): Promise<Response> {
  const row = await loadDeliveryForTracking(env, params.deliveryId);
  assertTrackingViewerAccess(row, params.viewerId, params.viewerRoles);

  if (!ACTIVE_TRACKING_DELIVERY_STATUSES.has(row.delivery_status)) {
    throw new AppError(
      409,
      'TRACKING_NOT_ACTIVE',
      'Le suivi en direct WebSocket n’est disponible que pendant une course active.',
    );
  }

  const stub = getTrackerStub(env, row.delivery_id);
  if (!stub) {
    throw new AppError(
      503,
      'TRACKER_UNAVAILABLE',
      'Service de suivi GPS en direct temporairement indisponible.',
    );
  }

  return stub.fetch('https://delivery-tracker.internal/ws', {
    method: 'GET',
    headers: params.request.headers,
  });
}

export async function closeDeliveryTracker(
  env: EnvBindings,
  deliveryId: string,
  reason: string,
): Promise<void> {
  const stub = getTrackerStub(env, deliveryId);
  if (!stub) return;
  try {
    await stub.fetch('https://delivery-tracker.internal/close', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ reason }),
    });
  } catch {
    // Non bloquant si le Durable Object n'est pas initialisé
  }
}
