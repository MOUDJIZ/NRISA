import type { EnvBindings } from '../types/env';
import { AppError } from './errors';
import { getSetting, type DeliveryRulesSetting } from './settings';

export const MAX_SAVED_ADDRESSES_PER_USER = 20;

export interface MapCoordinates {
  latitude: number;
  longitude: number;
}

export interface MapPresetZone {
  id: string;
  name: string;
  city: string;
  countryCode: string;
  latitude: number;
  longitude: number;
}

export interface DeliveryAddressDto {
  id: string;
  label: string;
  recipientName: string;
  recipientPhone: string;
  addressLine: string;
  landmark: string | null;
  city: string;
  countryCode: string;
  latitude: number;
  longitude: number;
  instructions: string | null;
  isDefault: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface DeliveryAddressInput {
  label: string;
  recipientName: string;
  recipientPhone: string;
  addressLine: string;
  landmark?: string | null;
  city: string;
  countryCode?: string;
  latitude: number;
  longitude: number;
  instructions?: string | null;
  isDefault?: boolean;
}

interface DeliveryAddressRow {
  id: string;
  user_id: string;
  label: string;
  recipient_name: string;
  recipient_phone: string;
  address_line: string;
  landmark: string | null;
  city: string;
  country_code: string;
  latitude: number;
  longitude: number;
  instructions: string | null;
  is_default: number;
  created_at: string;
  updated_at: string;
}

const COUNTRY_MAP_PRESETS: Record<
  string,
  { defaultCity: string; center: MapCoordinates; zones: MapPresetZone[] }
> = {
  BF: {
    defaultCity: 'Ouagadougou',
    center: { latitude: 12.3714, longitude: -1.5197 },
    zones: [
      {
        id: 'bf_ouaga_centre',
        name: 'Centre-ville / Avenue Kwame Nkrumah',
        city: 'Ouagadougou',
        countryCode: 'BF',
        latitude: 12.3714,
        longitude: -1.5197,
      },
      {
        id: 'bf_ouaga_2000',
        name: 'Ouaga 2000',
        city: 'Ouagadougou',
        countryCode: 'BF',
        latitude: 12.3137,
        longitude: -1.5034,
      },
      {
        id: 'bf_ouaga_gounghin',
        name: 'Gounghin',
        city: 'Ouagadougou',
        countryCode: 'BF',
        latitude: 12.3629,
        longitude: -1.5535,
      },
      {
        id: 'bf_ouaga_patte_doie',
        name: 'Patte d’Oie',
        city: 'Ouagadougou',
        countryCode: 'BF',
        latitude: 12.3372,
        longitude: -1.5205,
      },
      {
        id: 'bf_ouaga_dassasgho',
        name: 'Dassasgho / Wayalghin',
        city: 'Ouagadougou',
        countryCode: 'BF',
        latitude: 12.3821,
        longitude: -1.4664,
      },
      {
        id: 'bf_bobo_centre',
        name: 'Bobo-Dioulasso Centre',
        city: 'Bobo-Dioulasso',
        countryCode: 'BF',
        latitude: 11.1771,
        longitude: -4.2979,
      },
    ],
  },
  CI: {
    defaultCity: 'Abidjan',
    center: { latitude: 5.3599, longitude: -4.0083 },
    zones: [
      {
        id: 'ci_abidjan_plateau',
        name: 'Plateau',
        city: 'Abidjan',
        countryCode: 'CI',
        latitude: 5.3235,
        longitude: -4.0205,
      },
      {
        id: 'ci_abidjan_cocody',
        name: 'Cocody',
        city: 'Abidjan',
        countryCode: 'CI',
        latitude: 5.3547,
        longitude: -3.9873,
      },
    ],
  },
  SN: {
    defaultCity: 'Dakar',
    center: { latitude: 14.7167, longitude: -17.4677 },
    zones: [
      {
        id: 'sn_dakar_plateau',
        name: 'Dakar Plateau',
        city: 'Dakar',
        countryCode: 'SN',
        latitude: 14.6708,
        longitude: -17.4381,
      },
    ],
  },
};

export function getCountryMapDefaults(countryCode: string): {
  countryCode: string;
  defaultCity: string;
  center: MapCoordinates;
  zones: MapPresetZone[];
} {
  const code = countryCode.trim().toUpperCase();
  const preset = COUNTRY_MAP_PRESETS[code];
  if (preset) {
    return {
      countryCode: code,
      defaultCity: preset.defaultCity,
      center: preset.center,
      zones: preset.zones,
    };
  }
  return {
    countryCode: code || 'BF',
    defaultCity: COUNTRY_MAP_PRESETS.BF!.defaultCity,
    center: COUNTRY_MAP_PRESETS.BF!.center,
    zones: COUNTRY_MAP_PRESETS.BF!.zones,
  };
}

export function validateCoordinates(latitude: unknown, longitude: unknown): MapCoordinates {
  if (typeof latitude !== 'number' || !Number.isFinite(latitude) || latitude < -90 || latitude > 90) {
    throw new AppError(
      400,
      'VALIDATION_ERROR',
      'Latitude invalide (doit être comprise entre -90 et 90).',
    );
  }
  if (
    typeof longitude !== 'number' ||
    !Number.isFinite(longitude) ||
    longitude < -180 ||
    longitude > 180
  ) {
    throw new AppError(
      400,
      'VALIDATION_ERROR',
      'Longitude invalide (doit être comprise entre -180 et 180).',
    );
  }
  if (Math.abs(latitude) < 0.0001 && Math.abs(longitude) < 0.0001) {
    throw new AppError(
      400,
      'VALIDATION_ERROR',
      'Veuillez placer un repère réel sur la carte (coordonnées 0, 0 non autorisées).',
    );
  }

  return {
    latitude: Math.round(latitude * 1_000_000) / 1_000_000,
    longitude: Math.round(longitude * 1_000_000) / 1_000_000,
  };
}

/**
 * Calcule la distance géodésique en kilomètres (formule de Haversine).
 */
export function computeHaversineDistanceKm(
  a: MapCoordinates,
  b: MapCoordinates,
): number {
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const earthRadiusKm = 6371.0088;
  const dLat = toRad(b.latitude - a.latitude);
  const dLng = toRad(b.longitude - a.longitude);
  const sinHalfLat = Math.sin(dLat / 2);
  const sinHalfLng = Math.sin(dLng / 2);

  const h =
    sinHalfLat * sinHalfLat +
    Math.cos(toRad(a.latitude)) * Math.cos(toRad(b.latitude)) * sinHalfLng * sinHalfLng;
  const c = 2 * Math.atan2(Math.sqrt(h), Math.sqrt(Math.max(0, 1 - h)));
  return Math.round(earthRadiusKm * c * 100) / 100;
}

/**
 * Estime les frais de livraison selon les règles configurées par l'admin (forfait ou distance).
 */
export function estimateDeliveryFee(params: {
  distanceKm: number;
  rules: DeliveryRulesSetting;
}): {
  pricingMode: DeliveryRulesSetting['pricingMode'];
  distanceKm: number;
  feeAmount: number;
  withinSearchRadius: boolean;
} {
  const cleanDistance = Math.max(0, Math.round(params.distanceKm * 100) / 100);
  const feeAmount =
    params.rules.pricingMode === 'flat'
      ? Math.max(0, Math.trunc(params.rules.flatFeeXof))
      : Math.max(
          0,
          Math.trunc(params.rules.baseFeeXof) +
            Math.ceil(cleanDistance) * Math.trunc(params.rules.perKmXof),
        );

  return {
    pricingMode: params.rules.pricingMode,
    distanceKm: cleanDistance,
    feeAmount,
    withinSearchRadius: cleanDistance <= params.rules.searchRadiusKm,
  };
}

function formatAddressRow(row: DeliveryAddressRow): DeliveryAddressDto {
  return {
    id: row.id,
    label: row.label,
    recipientName: row.recipient_name,
    recipientPhone: row.recipient_phone,
    addressLine: row.address_line,
    landmark: row.landmark,
    city: row.city,
    countryCode: row.country_code,
    latitude: row.latitude,
    longitude: row.longitude,
    instructions: row.instructions,
    isDefault: row.is_default === 1,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function cleanRequiredText(
  raw: unknown,
  fieldLabel: string,
  minLen: number,
  maxLen: number,
): string {
  if (typeof raw !== 'string') {
    throw new AppError(400, 'VALIDATION_ERROR', `${fieldLabel} est obligatoire.`);
  }
  const clean = raw.trim().replace(/\s+/g, ' ');
  if (clean.length < minLen || clean.length > maxLen) {
    throw new AppError(
      400,
      'VALIDATION_ERROR',
      `${fieldLabel} doit contenir entre ${minLen} et ${maxLen} caractères.`,
    );
  }
  return clean;
}

function cleanOptionalText(raw: unknown, fieldLabel: string, maxLen: number): string | null {
  if (raw === undefined || raw === null) return null;
  if (typeof raw !== 'string') {
    throw new AppError(400, 'VALIDATION_ERROR', `${fieldLabel} doit être une chaîne de texte.`);
  }
  const clean = raw.trim().replace(/\s+/g, ' ');
  if (clean.length === 0) return null;
  if (clean.length > maxLen) {
    throw new AppError(
      400,
      'VALIDATION_ERROR',
      `${fieldLabel} ne doit pas dépasser ${maxLen} caractères.`,
    );
  }
  return clean;
}

function cleanPhone(raw: unknown): string {
  if (typeof raw !== 'string') {
    throw new AppError(400, 'VALIDATION_ERROR', 'Le téléphone du destinataire est obligatoire.');
  }
  const compact = raw.trim().replace(/[\s\-().]/g, '');
  if (!/^\+?[0-9]{8,15}$/.test(compact)) {
    throw new AppError(
      400,
      'VALIDATION_ERROR',
      'Numéro de téléphone du destinataire invalide (8 à 15 chiffres).',
    );
  }
  return compact;
}

async function validateDeliveryAddressInput(
  env: EnvBindings,
  raw: Record<string, unknown>,
): Promise<Required<Omit<DeliveryAddressInput, 'landmark' | 'instructions'>> & {
  landmark: string | null;
  instructions: string | null;
}> {
  const countries = await getSetting(env, 'countries.enabled');
  const activeCountries = countries.filter((c) => c.active);
  const fallbackCountry = activeCountries[0]?.code || env.DEFAULT_COUNTRY || 'BF';

  const label = cleanRequiredText(raw.label, 'Le libellé', 2, 40);
  const recipientName = cleanRequiredText(raw.recipientName, 'Le nom du destinataire', 2, 100);
  const recipientPhone = cleanPhone(raw.recipientPhone);
  const addressLine = cleanRequiredText(raw.addressLine, 'L’adresse de livraison', 5, 220);
  const landmark = cleanOptionalText(raw.landmark, 'Le point de repère', 160);
  const city = cleanRequiredText(raw.city, 'La ville', 2, 80);
  const instructions = cleanOptionalText(raw.instructions, 'Les instructions', 240);

  const requestedCountry =
    typeof raw.countryCode === 'string' && raw.countryCode.trim().length > 0
      ? raw.countryCode.trim().toUpperCase()
      : fallbackCountry;

  const matchedCountry = activeCountries.find((c) => c.code === requestedCountry);
  if (!matchedCountry) {
    throw new AppError(
      400,
      'COUNTRY_NOT_SUPPORTED',
      `La livraison n’est pas encore ouverte dans le pays ${requestedCountry}.`,
    );
  }

  const coords = validateCoordinates(raw.latitude, raw.longitude);
  const isDefault = typeof raw.isDefault === 'boolean' ? raw.isDefault : false;

  return {
    label,
    recipientName,
    recipientPhone,
    addressLine,
    landmark,
    city,
    countryCode: matchedCountry.code,
    latitude: coords.latitude,
    longitude: coords.longitude,
    instructions,
    isDefault,
  };
}

export async function listUserDeliveryAddresses(env: EnvBindings, userId: string) {
  const [rowsRes, countries, deliveryRules, userRow] = await Promise.all([
    env.DB.prepare(
      `SELECT * FROM delivery_addresses
       WHERE user_id = ?
       ORDER BY is_default DESC, updated_at DESC, created_at DESC`,
    )
      .bind(userId)
      .all<DeliveryAddressRow>(),
    getSetting(env, 'countries.enabled'),
    getSetting(env, 'delivery.rules'),
    env.DB.prepare('SELECT country_code FROM users WHERE id = ? LIMIT 1')
      .bind(userId)
      .first<{ country_code: string | null }>(),
  ]);

  const activeCountries = countries.filter((c) => c.active);
  const defaultCountryCode =
    userRow?.country_code && activeCountries.some((c) => c.code === userRow.country_code)
      ? userRow.country_code
      : (activeCountries[0]?.code ?? env.DEFAULT_COUNTRY ?? 'BF');

  const mapDefaults = getCountryMapDefaults(defaultCountryCode);

  return {
    addresses: rowsRes.results.map(formatAddressRow),
    mapConfig: {
      defaultCountryCode,
      defaultCity: mapDefaults.defaultCity,
      defaultCenter: mapDefaults.center,
      presetZones: mapDefaults.zones,
      searchRadiusKm: deliveryRules.searchRadiusKm,
      pricingMode: deliveryRules.pricingMode,
      flatFeeXof: deliveryRules.flatFeeXof,
      baseFeeXof: deliveryRules.baseFeeXof,
      perKmXof: deliveryRules.perKmXof,
    },
    enabledCountries: activeCountries.map((c) => ({
      code: c.code,
      name: c.name,
      currency: c.currency,
      dialCode: c.dialCode,
    })),
  };
}

export async function createUserDeliveryAddress(
  env: EnvBindings,
  userId: string,
  rawBody: Record<string, unknown>,
): Promise<DeliveryAddressDto> {
  const countRow = await env.DB.prepare(
    'SELECT COUNT(*) AS cnt FROM delivery_addresses WHERE user_id = ?',
  )
    .bind(userId)
    .first<{ cnt: number }>();

  const existingCount = countRow?.cnt ?? 0;
  if (existingCount >= MAX_SAVED_ADDRESSES_PER_USER) {
    throw new AppError(
      400,
      'ADDRESS_LIMIT_REACHED',
      `Vous ne pouvez enregistrer que ${MAX_SAVED_ADDRESSES_PER_USER} adresses de livraison maximum.`,
    );
  }

  const input = await validateDeliveryAddressInput(env, rawBody);
  const shouldBeDefault = input.isDefault || existingCount === 0;

  if (shouldBeDefault) {
    await env.DB.prepare(
      `UPDATE delivery_addresses
       SET is_default = 0, updated_at = datetime('now')
       WHERE user_id = ? AND is_default = 1`,
    )
      .bind(userId)
      .run();
  }

  const id = `addr_${crypto.randomUUID().replace(/-/g, '').slice(0, 20)}`;
  await env.DB.prepare(
    `INSERT INTO delivery_addresses (
       id, user_id, label, recipient_name, recipient_phone,
       address_line, landmark, city, country_code,
       latitude, longitude, instructions, is_default, created_at, updated_at
     )
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'), datetime('now'))`,
  )
    .bind(
      id,
      userId,
      input.label,
      input.recipientName,
      input.recipientPhone,
      input.addressLine,
      input.landmark,
      input.city,
      input.countryCode,
      input.latitude,
      input.longitude,
      input.instructions,
      shouldBeDefault ? 1 : 0,
    )
    .run();

  const created = await env.DB.prepare('SELECT * FROM delivery_addresses WHERE id = ? LIMIT 1')
    .bind(id)
    .first<DeliveryAddressRow>();

  if (!created) {
    throw new AppError(500, 'ADDRESS_CREATE_FAILED', 'Impossible d’enregistrer cette adresse.');
  }

  return formatAddressRow(created);
}

export async function updateUserDeliveryAddress(
  env: EnvBindings,
  userId: string,
  addressId: string,
  rawBody: Record<string, unknown>,
): Promise<DeliveryAddressDto> {
  const existing = await env.DB.prepare(
    'SELECT * FROM delivery_addresses WHERE id = ? AND user_id = ? LIMIT 1',
  )
    .bind(addressId.trim(), userId)
    .first<DeliveryAddressRow>();

  if (!existing) {
    throw new AppError(404, 'ADDRESS_NOT_FOUND', 'Adresse de livraison introuvable.');
  }

  const input = await validateDeliveryAddressInput(env, rawBody);
  const makeDefault =
    rawBody.isDefault === undefined ? existing.is_default === 1 : input.isDefault;

  if (makeDefault && existing.is_default !== 1) {
    await env.DB.prepare(
      `UPDATE delivery_addresses
       SET is_default = 0, updated_at = datetime('now')
       WHERE user_id = ? AND is_default = 1`,
    )
      .bind(userId)
      .run();
  }

  await env.DB.prepare(
    `UPDATE delivery_addresses
     SET label = ?,
         recipient_name = ?,
         recipient_phone = ?,
         address_line = ?,
         landmark = ?,
         city = ?,
         country_code = ?,
         latitude = ?,
         longitude = ?,
         instructions = ?,
         is_default = ?,
         updated_at = datetime('now')
     WHERE id = ? AND user_id = ?`,
  )
    .bind(
      input.label,
      input.recipientName,
      input.recipientPhone,
      input.addressLine,
      input.landmark,
      input.city,
      input.countryCode,
      input.latitude,
      input.longitude,
      input.instructions,
      makeDefault ? 1 : 0,
      existing.id,
      userId,
    )
    .run();

  const updated = await env.DB.prepare('SELECT * FROM delivery_addresses WHERE id = ? LIMIT 1')
    .bind(existing.id)
    .first<DeliveryAddressRow>();

  return formatAddressRow(updated!);
}

export async function setDefaultDeliveryAddress(
  env: EnvBindings,
  userId: string,
  addressId: string,
): Promise<DeliveryAddressDto> {
  const existing = await env.DB.prepare(
    'SELECT * FROM delivery_addresses WHERE id = ? AND user_id = ? LIMIT 1',
  )
    .bind(addressId.trim(), userId)
    .first<DeliveryAddressRow>();

  if (!existing) {
    throw new AppError(404, 'ADDRESS_NOT_FOUND', 'Adresse de livraison introuvable.');
  }

  await env.DB.prepare(
    `UPDATE delivery_addresses
     SET is_default = CASE WHEN id = ? THEN 1 ELSE 0 END,
         updated_at = datetime('now')
     WHERE user_id = ?`,
  )
    .bind(existing.id, userId)
    .run();

  const updated = await env.DB.prepare('SELECT * FROM delivery_addresses WHERE id = ? LIMIT 1')
    .bind(existing.id)
    .first<DeliveryAddressRow>();

  return formatAddressRow(updated!);
}

export async function deleteUserDeliveryAddress(
  env: EnvBindings,
  userId: string,
  addressId: string,
): Promise<{ id: string; deleted: true; promotedDefaultId: string | null }> {
  const existing = await env.DB.prepare(
    'SELECT id, is_default FROM delivery_addresses WHERE id = ? AND user_id = ? LIMIT 1',
  )
    .bind(addressId.trim(), userId)
    .first<{ id: string; is_default: number }>();

  if (!existing) {
    throw new AppError(404, 'ADDRESS_NOT_FOUND', 'Adresse de livraison introuvable.');
  }

  await env.DB.prepare('DELETE FROM delivery_addresses WHERE id = ? AND user_id = ?')
    .bind(existing.id, userId)
    .run();

  let promotedDefaultId: string | null = null;
  if (existing.is_default === 1) {
    const nextRow = await env.DB.prepare(
      `SELECT id FROM delivery_addresses
       WHERE user_id = ?
       ORDER BY updated_at DESC, created_at DESC
       LIMIT 1`,
    )
      .bind(userId)
      .first<{ id: string }>();

    if (nextRow) {
      await env.DB.prepare(
        `UPDATE delivery_addresses SET is_default = 1, updated_at = datetime('now') WHERE id = ?`,
      )
        .bind(nextRow.id)
        .run();
      promotedDefaultId = nextRow.id;
    }
  }

  return { id: existing.id, deleted: true, promotedDefaultId };
}

export async function resolveMapPinLocation(
  env: EnvBindings,
  rawBody: Record<string, unknown>,
) {
  const coords = validateCoordinates(rawBody.latitude, rawBody.longitude);
  const [countries, deliveryRules] = await Promise.all([
    getSetting(env, 'countries.enabled'),
    getSetting(env, 'delivery.rules'),
  ]);

  const activeCountries = countries.filter((c) => c.active);
  const requestedCode =
    typeof rawBody.countryCode === 'string' && rawBody.countryCode.trim().length > 0
      ? rawBody.countryCode.trim().toUpperCase()
      : (activeCountries[0]?.code ?? env.DEFAULT_COUNTRY ?? 'BF');

  const defaults = getCountryMapDefaults(requestedCode);
  let nearestZone = defaults.zones[0] ?? null;
  let nearestDistanceKm = Number.POSITIVE_INFINITY;

  for (const zone of defaults.zones) {
    const dist = computeHaversineDistanceKm(coords, {
      latitude: zone.latitude,
      longitude: zone.longitude,
    });
    if (dist < nearestDistanceKm) {
      nearestDistanceKm = dist;
      nearestZone = zone;
    }
  }

  const distanceFromCenterKm = computeHaversineDistanceKm(coords, defaults.center);
  const feePreview = estimateDeliveryFee({
    distanceKm: distanceFromCenterKm,
    rules: deliveryRules,
  });

  const formattedCoords = `${coords.latitude.toFixed(5)}, ${coords.longitude.toFixed(5)}`;
  const suggestedCity = nearestZone?.city ?? defaults.defaultCity;
  const suggestedLandmark =
    nearestZone && nearestDistanceKm <= 15
      ? `À ${nearestDistanceKm.toFixed(1)} km de ${nearestZone.name}`
      : null;
  const suggestedAddressLine =
    nearestZone && nearestDistanceKm <= 15
      ? `${nearestZone.name}, ${suggestedCity}`
      : `Position carte (${formattedCoords}), ${suggestedCity}`;

  return {
    coordinates: coords,
    countryCode: defaults.countryCode,
    suggestedCity,
    suggestedAddressLine,
    suggestedLandmark,
    nearestZone: nearestZone
      ? {
          id: nearestZone.id,
          name: nearestZone.name,
          city: nearestZone.city,
          distanceKm: nearestDistanceKm,
        }
      : null,
    estimatedDelivery: feePreview,
  };
}
