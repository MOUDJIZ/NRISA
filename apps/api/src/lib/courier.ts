import type { EnvBindings } from '../types/env';
import {
  computeHaversineDistanceKm,
  getCountryMapDefaults,
  validateCoordinates,
  type MapCoordinates,
} from './delivery-addresses';
import { AppError } from './errors';
import { advanceOrderStatusWithNotification } from './order-lifecycle';
import { recordSecurityEvent } from './security-alerts';
import { getSetting } from './settings';
import type { SmsProvider } from './sms';

export type CourierVehicleType = 'moto' | 'velo' | 'voiture' | 'pied';

const VALID_VEHICLES = new Set<CourierVehicleType>(['moto', 'velo', 'voiture', 'pied']);

export interface CourierStatusDto {
  userId: string;
  isOnline: boolean;
  vehicleType: CourierVehicleType;
  currentLocation: {
    latitude: number;
    longitude: number;
    updatedAt: string | null;
  } | null;
  onlineSince: string | null;
  effectiveRadiusKm: number;
  adminSearchRadiusKm: number;
  gpsIntervalSec: number;
  acceptTimeoutSec: number;
  courierSharePercent: number;
  activeDeliveryId: string | null;
  completedDeliveriesCount: number;
}

export interface NearbyDeliveryOfferDto {
  deliveryId: string;
  orderId: string;
  documentTitle: string;
  quantity: number;
  sellerName: string;
  pickupLocation: MapCoordinates;
  dropoffAddress: string;
  dropoffCity: string | null;
  dropoffLocation: MapCoordinates;
  distanceToPickupKm: number;
  deliveryDistanceKm: number;
  deliveryFee: number;
  courierPayout: number;
  currency: string;
  searchRadiusKm: number;
  dispatchAttempt: number;
  expiresAt: string | null;
  remainingSeconds: number | null;
  createdAt: string;
}

export interface ActiveCourierDeliveryDto {
  deliveryId: string;
  orderId: string;
  status: string;
  orderStatus: string;
  documentTitle: string;
  quantity: number;
  sellerName: string;
  sellerPhone: string | null;
  buyerName: string;
  buyerPhone: string | null;
  pickupLocation: MapCoordinates;
  dropoffAddress: string;
  dropoffCity: string | null;
  dropoffLocation: MapCoordinates;
  deliveryDistanceKm: number;
  deliveryFee: number;
  courierPayout: number;
  currency: string;
  acceptedAt: string | null;
  pickedUpAt: string | null;
  arrivedAt: string | null;
}

function toSqliteUtc(ms: number): string {
  return new Date(ms).toISOString().replace('T', ' ').slice(0, 19);
}

function parseSqliteUtcMs(value: string | null | undefined): number | null {
  if (!value) return null;
  const iso = value.includes('T') ? value : `${value.replace(' ', 'T')}Z`;
  const parsed = Date.parse(iso);
  return Number.isFinite(parsed) ? parsed : null;
}

interface CourierProfileRow {
  user_id: string;
  is_online: number;
  current_lat: number | null;
  current_lng: number | null;
  location_updated_at: string | null;
  vehicle_type: CourierVehicleType;
  max_radius_km: number | null;
  online_since: string | null;
}

export async function getCourierStatus(
  env: EnvBindings,
  courierId: string,
): Promise<CourierStatusDto> {
  const [profile, deliveryRules, activeDelivery, completedRow] = await Promise.all([
    env.DB.prepare(
      `SELECT user_id, is_online, current_lat, current_lng, location_updated_at,
              vehicle_type, max_radius_km, online_since
       FROM courier_profiles
       WHERE user_id = ?
       LIMIT 1`,
    )
      .bind(courierId)
      .first<CourierProfileRow>(),
    getSetting(env, 'delivery.rules'),
    env.DB.prepare(
      `SELECT id FROM deliveries
       WHERE courier_id = ?
         AND status IN ('accepted', 'picked_up', 'en_route', 'arrived')
       ORDER BY updated_at DESC
       LIMIT 1`,
    )
      .bind(courierId)
      .first<{ id: string }>(),
    env.DB.prepare(
      `SELECT COUNT(*) AS cnt FROM deliveries
       WHERE courier_id = ? AND status = 'delivered'`,
    )
      .bind(courierId)
      .first<{ cnt: number }>(),
  ]);

  const adminRadius = deliveryRules.searchRadiusKm;
  const effectiveRadiusKm =
    profile?.max_radius_km && profile.max_radius_km > 0
      ? Math.min(adminRadius, profile.max_radius_km)
      : adminRadius;

  const hasCoords =
    profile?.current_lat !== null &&
    profile?.current_lat !== undefined &&
    profile?.current_lng !== null &&
    profile?.current_lng !== undefined;

  return {
    userId: courierId,
    isOnline: profile?.is_online === 1,
    vehicleType: profile?.vehicle_type ?? 'moto',
    currentLocation: hasCoords
      ? {
          latitude: profile!.current_lat!,
          longitude: profile!.current_lng!,
          updatedAt: profile!.location_updated_at,
        }
      : null,
    onlineSince: profile?.is_online === 1 ? profile.online_since : null,
    effectiveRadiusKm,
    adminSearchRadiusKm: adminRadius,
    gpsIntervalSec: deliveryRules.gpsIntervalSec,
    acceptTimeoutSec: deliveryRules.acceptTimeoutSec,
    courierSharePercent: deliveryRules.courierSharePercent,
    activeDeliveryId: activeDelivery?.id ?? null,
    completedDeliveriesCount: completedRow?.cnt ?? 0,
  };
}

export async function updateCourierAvailability(
  env: EnvBindings,
  params: {
    courierId: string;
    isOnline: boolean;
    latitude?: unknown;
    longitude?: unknown;
    vehicleType?: unknown;
    maxRadiusKm?: unknown;
    ipAddress: string | null;
    deviceInfo: string | null;
  },
): Promise<CourierStatusDto> {
  const existing = await env.DB.prepare(
    `SELECT user_id, is_online, current_lat, current_lng, location_updated_at,
            vehicle_type, max_radius_km, online_since
     FROM courier_profiles
     WHERE user_id = ?
     LIMIT 1`,
  )
    .bind(params.courierId)
    .first<CourierProfileRow>();

  let vehicleType: CourierVehicleType = existing?.vehicle_type ?? 'moto';
  if (params.vehicleType !== undefined) {
    if (
      typeof params.vehicleType !== 'string' ||
      !VALID_VEHICLES.has(params.vehicleType as CourierVehicleType)
    ) {
      throw new AppError(
        400,
        'VALIDATION_ERROR',
        'Type de véhicule invalide (moto, velo, voiture ou pied).',
      );
    }
    vehicleType = params.vehicleType as CourierVehicleType;
  }

  let maxRadiusKm: number | null = existing?.max_radius_km ?? null;
  if (params.maxRadiusKm !== undefined && params.maxRadiusKm !== null) {
    if (
      typeof params.maxRadiusKm !== 'number' ||
      !Number.isFinite(params.maxRadiusKm) ||
      params.maxRadiusKm < 0.5 ||
      params.maxRadiusKm > 200
    ) {
      throw new AppError(
        400,
        'VALIDATION_ERROR',
        'maxRadiusKm doit être compris entre 0.5 et 200 km.',
      );
    }
    maxRadiusKm = Math.round(params.maxRadiusKm * 100) / 100;
  }

  let lat = existing?.current_lat ?? null;
  let lng = existing?.current_lng ?? null;
  let locationUpdatedAt = existing?.location_updated_at ?? null;

  if (params.latitude !== undefined || params.longitude !== undefined) {
    const coords = validateCoordinates(params.latitude, params.longitude);
    lat = coords.latitude;
    lng = coords.longitude;
    locationUpdatedAt = new Date().toISOString().replace('T', ' ').slice(0, 19);
  }

  if (params.isOnline && (lat === null || lng === null)) {
    throw new AppError(
      400,
      'LOCATION_REQUIRED_TO_GO_ONLINE',
      'Activez votre position GPS pour passer en ligne et recevoir les courses proches.',
    );
  }

  const onlineSince = params.isOnline
    ? (existing?.is_online === 1 && existing.online_since
        ? existing.online_since
        : new Date().toISOString().replace('T', ' ').slice(0, 19))
    : null;

  await env.DB.prepare(
    `INSERT INTO courier_profiles (
       user_id, is_online, current_lat, current_lng, location_updated_at,
       vehicle_type, max_radius_km, online_since, created_at, updated_at
     )
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, datetime('now'), datetime('now'))
     ON CONFLICT(user_id) DO UPDATE SET
       is_online = excluded.is_online,
       current_lat = excluded.current_lat,
       current_lng = excluded.current_lng,
       location_updated_at = excluded.location_updated_at,
       vehicle_type = excluded.vehicle_type,
       max_radius_km = excluded.max_radius_km,
       online_since = excluded.online_since,
       updated_at = datetime('now')`,
  )
    .bind(
      params.courierId,
      params.isOnline ? 1 : 0,
      lat,
      lng,
      locationUpdatedAt,
      vehicleType,
      maxRadiusKm,
      onlineSince,
    )
    .run();

  await recordSecurityEvent(env.DB, {
    userId: params.courierId,
    eventType: 'courier_availability_changed',
    ipAddress: params.ipAddress,
    deviceInfo: params.deviceInfo,
    details: {
      isOnline: params.isOnline,
      vehicleType,
      hasLocation: lat !== null && lng !== null,
    },
  });

  return getCourierStatus(env, params.courierId);
}

interface SearchingDeliveryRow {
  delivery_id: string;
  order_id: string;
  buyer_id: string;
  seller_id: string;
  seller_name: string | null;
  document_title: string | null;
  quantity: number;
  delivery_address: string;
  delivery_city: string | null;
  delivery_lat: number | null;
  delivery_lng: number | null;
  country_code: string | null;
  delivery_fee: number;
  courier_payout: number;
  currency: string;
  search_radius_km: number | null;
  accept_deadline_at: string | null;
  dispatch_attempt: number;
  pickup_lat: number | null;
  pickup_lng: number | null;
  created_at: string;
}

export async function processExpiredDeliveryOffers(
  env: EnvBindings,
  options: { nowMs?: number } = {},
): Promise<{ expandedCount: number; expiredNoCourierCount: number }> {
  const nowMs = options.nowMs ?? Date.now();
  const nowSql = toSqliteUtc(nowMs);
  const deliveryRules = await getSetting(env, 'delivery.rules');
  const maxAttempts = deliveryRules.maxDispatchAttempts ?? 2;
  const expansionFactor = deliveryRules.radiusExpansionFactor ?? 1.5;

  const expiredRes = await env.DB.prepare(
    `SELECT
       del.id,
       del.order_id,
       del.search_radius_km,
       del.dispatch_attempt,
       o.buyer_id,
       o.seller_id,
       d.title AS document_title
     FROM deliveries del
     INNER JOIN orders o ON o.id = del.order_id
     LEFT JOIN documents d ON d.id = o.document_id
     WHERE del.status = 'searching'
       AND del.courier_id IS NULL
       AND del.accept_deadline_at IS NOT NULL
       AND del.accept_deadline_at < ?
     LIMIT 100`,
  )
    .bind(nowSql)
    .all<{
      id: string;
      order_id: string;
      search_radius_km: number | null;
      dispatch_attempt: number;
      buyer_id: string;
      seller_id: string;
      document_title: string | null;
    }>();

  let expandedCount = 0;
  let expiredNoCourierCount = 0;

  for (const row of expiredRes.results) {
    if (row.dispatch_attempt < maxAttempts) {
      const baseRadius =
        row.search_radius_km && row.search_radius_km > 0
          ? row.search_radius_km
          : deliveryRules.searchRadiusKm;
      const expandedRadius = Math.min(
        200,
        Math.round(baseRadius * expansionFactor * 100) / 100,
      );
      const nextDeadline = toSqliteUtc(nowMs + deliveryRules.acceptTimeoutSec * 1000);

      const upd = await env.DB.prepare(
        `UPDATE deliveries
         SET dispatch_attempt = dispatch_attempt + 1,
             search_radius_km = ?,
             accept_deadline_at = ?,
             updated_at = datetime('now')
         WHERE id = ?
           AND status = 'searching'
           AND courier_id IS NULL
           AND dispatch_attempt = ?`,
      )
        .bind(expandedRadius, nextDeadline, row.id, row.dispatch_attempt)
        .run();

      if ((upd.meta?.changes ?? 0) > 0) {
        expandedCount += 1;
      }
    } else {
      const upd = await env.DB.prepare(
        `UPDATE deliveries
         SET status = 'no_courier',
             updated_at = datetime('now')
         WHERE id = ?
           AND status = 'searching'
           AND courier_id IS NULL`,
      )
        .bind(row.id)
        .run();

      if ((upd.meta?.changes ?? 0) > 0) {
        expiredNoCourierCount += 1;
        const docTitle = row.document_title ?? 'votre document';
        const message = `Aucun livreur disponible dans le délai imparti pour « ${docTitle} ».`;

        await env.DB.batch([
          env.DB.prepare(
            `INSERT INTO notifications (id, user_id, channel, title, body)
             VALUES (?, ?, 'in_app', ?, ?)`,
          ).bind(
            `ntf_${crypto.randomUUID().replace(/-/g, '').slice(0, 18)}`,
            row.buyer_id,
            'Aucun livreur trouvé pour le moment',
            message,
          ),
          env.DB.prepare(
            `INSERT INTO notifications (id, user_id, channel, title, body)
             VALUES (?, ?, 'in_app', ?, ?)`,
          ).bind(
            `ntf_${crypto.randomUUID().replace(/-/g, '').slice(0, 18)}`,
            row.seller_id,
            'Aucun livreur trouvé pour la commande',
            message,
          ),
        ]);
      }
    }
  }

  return { expandedCount, expiredNoCourierCount };
}

export async function listNearbyAvailableDeliveries(
  env: EnvBindings,
  courierId: string,
  options: {
    latitude?: number;
    longitude?: number;
    radiusKm?: number;
    nowMs?: number;
  } = {},
): Promise<{
  isOnline: boolean;
  radiusKm: number;
  courierLocation: MapCoordinates | null;
  deliveries: NearbyDeliveryOfferDto[];
}> {
  const nowMs = options.nowMs ?? Date.now();
  await processExpiredDeliveryOffers(env, { nowMs });

  const status = await getCourierStatus(env, courierId);
  const explicitFilterRadius =
    typeof options.radiusKm === 'number' && Number.isFinite(options.radiusKm) && options.radiusKm > 0
      ? options.radiusKm
      : null;
  const effectiveRadiusKm =
    explicitFilterRadius !== null
      ? Math.min(status.adminSearchRadiusKm, explicitFilterRadius)
      : status.effectiveRadiusKm;

  if (!status.isOnline) {
    return {
      isOnline: false,
      radiusKm: effectiveRadiusKm,
      courierLocation: status.currentLocation
        ? {
            latitude: status.currentLocation.latitude,
            longitude: status.currentLocation.longitude,
          }
        : null,
      deliveries: [],
    };
  }

  let courierPos: MapCoordinates | null = null;
  if (options.latitude !== undefined || options.longitude !== undefined) {
    courierPos = validateCoordinates(options.latitude, options.longitude);
  } else if (status.currentLocation) {
    courierPos = {
      latitude: status.currentLocation.latitude,
      longitude: status.currentLocation.longitude,
    };
  }

  if (!courierPos) {
    return {
      isOnline: true,
      radiusKm: effectiveRadiusKm,
      courierLocation: null,
      deliveries: [],
    };
  }

  const rowsRes = await env.DB.prepare(
    `SELECT
       del.id AS delivery_id,
       del.order_id,
       o.buyer_id,
       o.seller_id,
       su.full_name AS seller_name,
       d.title AS document_title,
       o.quantity,
       o.delivery_address,
       o.delivery_city,
       o.delivery_lat,
       o.delivery_lng,
       d.country_code,
       del.delivery_fee,
       del.courier_payout,
       del.currency,
       del.search_radius_km,
       del.accept_deadline_at,
       del.dispatch_attempt,
       (SELECT da.latitude FROM delivery_addresses da WHERE da.user_id = o.seller_id ORDER BY da.is_default DESC, da.updated_at DESC LIMIT 1) AS pickup_lat,
       (SELECT da.longitude FROM delivery_addresses da WHERE da.user_id = o.seller_id ORDER BY da.is_default DESC, da.updated_at DESC LIMIT 1) AS pickup_lng,
       del.created_at
     FROM deliveries del
     INNER JOIN orders o ON o.id = del.order_id
     INNER JOIN documents d ON d.id = o.document_id
     LEFT JOIN users su ON su.id = o.seller_id
     WHERE del.status = 'searching'
       AND del.courier_id IS NULL
       AND o.status = 'awaiting_courier'
       AND o.buyer_id != ?
       AND o.seller_id != ?
       AND NOT EXISTS (
         SELECT 1 FROM delivery_declines dd
         WHERE dd.delivery_id = del.id AND dd.courier_id = ?
       )
     ORDER BY del.created_at ASC
     LIMIT 100`,
  )
    .bind(courierId, courierId, courierId)
    .all<SearchingDeliveryRow>();

  const offers: NearbyDeliveryOfferDto[] = [];

  for (const row of rowsRes.results) {
    const countryFallback = getCountryMapDefaults(row.country_code || env.DEFAULT_COUNTRY || 'BF').center;
    const pickupLocation: MapCoordinates =
      row.pickup_lat !== null && row.pickup_lng !== null
        ? { latitude: row.pickup_lat, longitude: row.pickup_lng }
        : countryFallback;
    const dropoffLocation: MapCoordinates =
      row.delivery_lat !== null && row.delivery_lng !== null
        ? { latitude: row.delivery_lat, longitude: row.delivery_lng }
        : countryFallback;

    const offerMaxRadius =
      row.dispatch_attempt > 1 && row.search_radius_km && row.search_radius_km > 0
        ? Math.max(status.adminSearchRadiusKm, row.search_radius_km)
        : status.adminSearchRadiusKm;
    const allowedRadiusKm =
      explicitFilterRadius !== null
        ? Math.min(offerMaxRadius, explicitFilterRadius)
        : row.dispatch_attempt > 1
          ? offerMaxRadius
          : effectiveRadiusKm;

    const distanceToPickupKm = computeHaversineDistanceKm(courierPos, pickupLocation);
    if (distanceToPickupKm > allowedRadiusKm) {
      continue;
    }

    const deadlineMs = parseSqliteUtcMs(row.accept_deadline_at);
    const remainingSeconds =
      deadlineMs !== null ? Math.max(0, Math.ceil((deadlineMs - nowMs) / 1000)) : null;

    const deliveryDistanceKm = computeHaversineDistanceKm(pickupLocation, dropoffLocation);
    offers.push({
      deliveryId: row.delivery_id,
      orderId: row.order_id,
      documentTitle: row.document_title ?? 'Document physique',
      quantity: row.quantity,
      sellerName: row.seller_name ?? 'Vendeur NRISA',
      pickupLocation,
      dropoffAddress: row.delivery_address,
      dropoffCity: row.delivery_city,
      dropoffLocation,
      distanceToPickupKm,
      deliveryDistanceKm,
      deliveryFee: row.delivery_fee,
      courierPayout: row.courier_payout,
      currency: row.currency,
      searchRadiusKm: offerMaxRadius,
      dispatchAttempt: row.dispatch_attempt,
      expiresAt: row.accept_deadline_at,
      remainingSeconds,
      createdAt: row.created_at,
    });
  }

  offers.sort((a, b) => {
    if (a.distanceToPickupKm !== b.distanceToPickupKm) {
      return a.distanceToPickupKm - b.distanceToPickupKm;
    }
    return a.createdAt.localeCompare(b.createdAt);
  });

  return {
    isOnline: true,
    radiusKm: effectiveRadiusKm,
    courierLocation: courierPos,
    deliveries: offers,
  };
}

export async function getCourierActiveDelivery(
  env: EnvBindings,
  courierId: string,
): Promise<ActiveCourierDeliveryDto | null> {
  const row = await env.DB.prepare(
    `SELECT
       del.id AS delivery_id,
       del.order_id,
       del.status,
       o.status AS order_status,
       d.title AS document_title,
       o.quantity,
       su.full_name AS seller_name,
       su.phone AS seller_phone,
       bu.full_name AS buyer_name,
       bu.phone AS buyer_phone,
       o.delivery_address,
       o.delivery_city,
       o.delivery_lat,
       o.delivery_lng,
       d.country_code,
       del.delivery_fee,
       del.courier_payout,
       del.currency,
       del.accepted_at,
       del.picked_up_at,
       del.arrived_at,
       (SELECT da.latitude FROM delivery_addresses da WHERE da.user_id = o.seller_id ORDER BY da.is_default DESC, da.updated_at DESC LIMIT 1) AS pickup_lat,
       (SELECT da.longitude FROM delivery_addresses da WHERE da.user_id = o.seller_id ORDER BY da.is_default DESC, da.updated_at DESC LIMIT 1) AS pickup_lng
     FROM deliveries del
     INNER JOIN orders o ON o.id = del.order_id
     INNER JOIN documents d ON d.id = o.document_id
     LEFT JOIN users su ON su.id = o.seller_id
     LEFT JOIN users bu ON bu.id = o.buyer_id
     WHERE del.courier_id = ?
       AND del.status IN ('accepted', 'picked_up', 'en_route', 'arrived')
     ORDER BY del.updated_at DESC
     LIMIT 1`,
  )
    .bind(courierId)
    .first<{
      delivery_id: string;
      order_id: string;
      status: string;
      order_status: string;
      document_title: string | null;
      quantity: number;
      seller_name: string | null;
      seller_phone: string | null;
      buyer_name: string | null;
      buyer_phone: string | null;
      delivery_address: string;
      delivery_city: string | null;
      delivery_lat: number | null;
      delivery_lng: number | null;
      country_code: string | null;
      delivery_fee: number;
      courier_payout: number;
      currency: string;
      accepted_at: string | null;
      picked_up_at: string | null;
      arrived_at: string | null;
      pickup_lat: number | null;
      pickup_lng: number | null;
    }>();

  if (!row) return null;

  const fallback = getCountryMapDefaults(row.country_code || env.DEFAULT_COUNTRY || 'BF').center;
  const pickupLocation: MapCoordinates =
    row.pickup_lat !== null && row.pickup_lng !== null
      ? { latitude: row.pickup_lat, longitude: row.pickup_lng }
      : fallback;
  const dropoffLocation: MapCoordinates =
    row.delivery_lat !== null && row.delivery_lng !== null
      ? { latitude: row.delivery_lat, longitude: row.delivery_lng }
      : fallback;

  return {
    deliveryId: row.delivery_id,
    orderId: row.order_id,
    status: row.status,
    orderStatus: row.order_status,
    documentTitle: row.document_title ?? 'Document physique',
    quantity: row.quantity,
    sellerName: row.seller_name ?? 'Vendeur NRISA',
    sellerPhone: row.seller_phone,
    buyerName: row.buyer_name ?? 'Client NRISA',
    buyerPhone: row.buyer_phone,
    pickupLocation,
    dropoffAddress: row.delivery_address,
    dropoffCity: row.delivery_city,
    dropoffLocation,
    deliveryDistanceKm: computeHaversineDistanceKm(pickupLocation, dropoffLocation),
    deliveryFee: row.delivery_fee,
    courierPayout: row.courier_payout,
    currency: row.currency,
    acceptedAt: row.accepted_at,
    pickedUpAt: row.picked_up_at,
    arrivedAt: row.arrived_at,
  };
}

export async function acceptDeliveryOffer(
  env: EnvBindings,
  params: {
    courierId: string;
    deliveryId: string;
    latitude?: unknown;
    longitude?: unknown;
    ipAddress: string | null;
    deviceInfo: string | null;
    smsProvider?: SmsProvider;
    nowMs?: number;
  },
): Promise<ActiveCourierDeliveryDto> {
  const nowMs = params.nowMs ?? Date.now();
  const nowSql = toSqliteUtc(nowMs);
  await processExpiredDeliveryOffers(env, { nowMs });

  const status = await getCourierStatus(env, params.courierId);
  if (!status.isOnline) {
    throw new AppError(
      409,
      'COURIER_MUST_BE_ONLINE',
      'Passez en ligne avant d’accepter une course.',
    );
  }
  if (status.activeDeliveryId) {
    throw new AppError(
      409,
      'COURIER_ALREADY_HAS_ACTIVE_DELIVERY',
      'Vous avez déjà une course active en cours. Terminez-la avant d’en accepter une autre.',
    );
  }

  let courierPos: MapCoordinates | null = status.currentLocation
    ? {
        latitude: status.currentLocation.latitude,
        longitude: status.currentLocation.longitude,
      }
    : null;
  if (params.latitude !== undefined || params.longitude !== undefined) {
    courierPos = validateCoordinates(params.latitude, params.longitude);
    await env.DB.prepare(
      `UPDATE courier_profiles
       SET current_lat = ?, current_lng = ?, location_updated_at = ?, updated_at = datetime('now')
       WHERE user_id = ?`,
    )
      .bind(courierPos.latitude, courierPos.longitude, nowSql, params.courierId)
      .run();
  }

  if (!courierPos) {
    throw new AppError(
      400,
      'LOCATION_REQUIRED_TO_GO_ONLINE',
      'Position GPS requise pour accepter une course.',
    );
  }

  const target = await env.DB.prepare(
    `SELECT
       del.id,
       del.order_id,
       del.courier_id,
       del.status,
       del.search_radius_km,
       del.accept_deadline_at,
       del.dispatch_attempt,
       o.buyer_id,
       o.seller_id,
       o.status AS order_status,
       d.title AS document_title,
       d.country_code,
       (SELECT da.latitude FROM delivery_addresses da WHERE da.user_id = o.seller_id ORDER BY da.is_default DESC, da.updated_at DESC LIMIT 1) AS pickup_lat,
       (SELECT da.longitude FROM delivery_addresses da WHERE da.user_id = o.seller_id ORDER BY da.is_default DESC, da.updated_at DESC LIMIT 1) AS pickup_lng
     FROM deliveries del
     INNER JOIN orders o ON o.id = del.order_id
     INNER JOIN documents d ON d.id = o.document_id
     WHERE del.id = ?
     LIMIT 1`,
  )
    .bind(params.deliveryId.trim())
    .first<{
      id: string;
      order_id: string;
      courier_id: string | null;
      status: string;
      search_radius_km: number | null;
      accept_deadline_at: string | null;
      dispatch_attempt: number;
      buyer_id: string;
      seller_id: string;
      order_status: string;
      document_title: string | null;
      country_code: string | null;
      pickup_lat: number | null;
      pickup_lng: number | null;
    }>();

  if (!target) {
    throw new AppError(404, 'DELIVERY_NOT_FOUND', 'Course introuvable.');
  }
  if (target.buyer_id === params.courierId || target.seller_id === params.courierId) {
    throw new AppError(
      403,
      'SELF_DELIVERY_FORBIDDEN',
      'Vous ne pouvez pas livrer une commande dont vous êtes acheteur ou vendeur.',
    );
  }
  if (target.status === 'no_courier') {
    throw new AppError(
      409,
      'DELIVERY_OFFER_EXPIRED',
      'Le délai d’acceptation de cette course est expiré.',
    );
  }
  if (target.status !== 'searching' || target.courier_id !== null || target.order_status !== 'awaiting_courier') {
    throw new AppError(
      409,
      'DELIVERY_ALREADY_TAKEN',
      'Cette course vient déjà d’être prise par un autre livreur.',
    );
  }
  if (target.accept_deadline_at && target.accept_deadline_at < nowSql) {
    throw new AppError(
      409,
      'DELIVERY_OFFER_EXPIRED',
      'Le délai d’acceptation de cette course est expiré.',
    );
  }

  const fallback = getCountryMapDefaults(target.country_code || env.DEFAULT_COUNTRY || 'BF').center;
  const pickupLocation: MapCoordinates =
    target.pickup_lat !== null && target.pickup_lng !== null
      ? { latitude: target.pickup_lat, longitude: target.pickup_lng }
      : fallback;

  const allowedRadiusKm =
    target.dispatch_attempt > 1 && target.search_radius_km && target.search_radius_km > 0
      ? Math.max(status.adminSearchRadiusKm, target.search_radius_km)
      : status.adminSearchRadiusKm;

  const distanceToPickupKm = computeHaversineDistanceKm(courierPos, pickupLocation);
  if (distanceToPickupKm > allowedRadiusKm) {
    throw new AppError(
      409,
      'COURIER_OUT_OF_RANGE',
      `Cette course est en dehors de votre rayon d’intervention autorisé (${allowedRadiusKm} km).`,
    );
  }

  // Attribution atomique : le premier livreur qui réussit cette mise à jour conditionnelle remporte la course
  const claimRes = await env.DB.prepare(
    `UPDATE deliveries
     SET courier_id = ?,
         status = 'accepted',
         accepted_at = ?,
         updated_at = datetime('now')
     WHERE id = ?
       AND status = 'searching'
       AND courier_id IS NULL
       AND (accept_deadline_at IS NULL OR accept_deadline_at >= ?)`,
  )
    .bind(params.courierId, nowSql, target.id, nowSql)
    .run();

  if ((claimRes.meta?.changes ?? 0) === 0) {
    const latest = await env.DB.prepare(
      'SELECT status, courier_id, accept_deadline_at FROM deliveries WHERE id = ? LIMIT 1',
    )
      .bind(target.id)
      .first<{ status: string; courier_id: string | null; accept_deadline_at: string | null }>();

    if (
      latest?.status === 'no_courier' ||
      (latest?.accept_deadline_at && latest.accept_deadline_at < nowSql)
    ) {
      throw new AppError(
        409,
        'DELIVERY_OFFER_EXPIRED',
        'Le délai d’acceptation de cette course est expiré.',
      );
    }
    throw new AppError(
      409,
      'DELIVERY_ALREADY_TAKEN',
      'Cette course vient déjà d’être prise par un autre livreur.',
    );
  }

  const courierUser = await env.DB.prepare('SELECT full_name FROM users WHERE id = ? LIMIT 1')
    .bind(params.courierId)
    .first<{ full_name: string }>();

  await advanceOrderStatusWithNotification(env, {
    orderId: target.order_id,
    toStatus: 'courier_assigned',
    actorId: params.courierId,
    actorRole: 'courier',
    note: `Course acceptée par ${courierUser?.full_name ?? 'un livreur NRISA'}.`,
    smsProvider: params.smsProvider,
  });

  await env.DB.prepare(
    `INSERT INTO notifications (id, user_id, channel, title, body)
     VALUES (?, ?, 'in_app', ?, ?)`,
  )
    .bind(
      `ntf_${crypto.randomUUID().replace(/-/g, '').slice(0, 18)}`,
      target.seller_id,
      'Livreur en route pour récupération',
      `${courierUser?.full_name ?? 'Un livreur'} a accepté la livraison de « ${target.document_title ?? 'votre document'} ».`,
    )
    .run();

  await recordSecurityEvent(env.DB, {
    userId: params.courierId,
    eventType: 'courier_delivery_accepted',
    ipAddress: params.ipAddress,
    deviceInfo: params.deviceInfo,
    details: {
      deliveryId: target.id,
      orderId: target.order_id,
      distanceToPickupKm,
      dispatchAttempt: target.dispatch_attempt,
    },
  });

  const active = await getCourierActiveDelivery(env, params.courierId);
  if (!active) {
    throw new AppError(500, 'DELIVERY_STATE_ERROR', 'Impossible de charger la course attribuée.');
  }
  return active;
}

export async function declineDeliveryOffer(
  env: EnvBindings,
  params: {
    courierId: string;
    deliveryId: string;
    reason?: unknown;
  },
): Promise<{ deliveryId: string; declined: true }> {
  const exists = await env.DB.prepare('SELECT id FROM deliveries WHERE id = ? LIMIT 1')
    .bind(params.deliveryId.trim())
    .first<{ id: string }>();

  if (!exists) {
    throw new AppError(404, 'DELIVERY_NOT_FOUND', 'Course introuvable.');
  }

  const cleanReason =
    typeof params.reason === 'string' && params.reason.trim().length > 0
      ? params.reason.trim().slice(0, 160)
      : null;

  await env.DB.prepare(
    `INSERT INTO delivery_declines (delivery_id, courier_id, reason)
     VALUES (?, ?, ?)
     ON CONFLICT(delivery_id, courier_id) DO UPDATE SET
       reason = excluded.reason,
       created_at = datetime('now')`,
  )
    .bind(exists.id, params.courierId, cleanReason)
    .run();

  return { deliveryId: exists.id, declined: true };
}
