import { Hono } from 'hono';
import type { AppContext } from '../types/env';
import type { CourierVehicleType } from '../lib/courier';
import { AppError } from '../lib/errors';
import { recordSecurityEvent } from '../lib/security-alerts';
import { getSetting } from '../lib/settings';
import { requireAuth, requireRole } from '../middleware/auth';

export type CourierPayoutMethod = 'mobile_money' | 'bank_transfer';
export type WeekdayCode = 'mon' | 'tue' | 'wed' | 'thu' | 'fri' | 'sat' | 'sun';

const VALID_PAYOUT_METHODS = new Set<CourierPayoutMethod>(['mobile_money', 'bank_transfer']);
const VALID_VEHICLES = new Set<CourierVehicleType>(['moto', 'velo', 'voiture', 'pied']);
const VALID_WEEKDAYS = new Set<WeekdayCode>(['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun']);
const TIME_HHMM_PATTERN = /^([01]\d|2[0-3]):([0-5]\d)$/;

interface CourierProfileRow {
  is_online: number;
  vehicle_type: CourierVehicleType;
  max_radius_km: number | null;
  current_lat: number | null;
  current_lng: number | null;
  online_since: string | null;
}

interface CourierSettingsRow {
  user_id: string;
  available_days_json: string;
  shift_start_time: string;
  shift_end_time: string;
  notify_new_offer_push: number;
  notify_new_offer_sms: number;
  preferred_city: string | null;
  preferred_zones_json: string;
  base_lat: number | null;
  base_lng: number | null;
  payout_method: CourierPayoutMethod;
  payout_operator: string | null;
  payout_phone: string | null;
  payout_account_name: string | null;
  payout_bank_iban: string | null;
  auto_withdraw_enabled: number;
  auto_withdraw_threshold: number | null;
  updated_at: string;
}

function cleanOptionalText(raw: unknown, maxLen: number, fieldLabel: string): string | null {
  if (raw === null || raw === '') return null;
  if (typeof raw !== 'string') {
    throw new AppError(400, 'VALIDATION_ERROR', `${fieldLabel} doit être une chaîne de caractères.`);
  }
  const trimmed = raw.trim();
  if (trimmed.length === 0) return null;
  if (trimmed.length > maxLen) {
    throw new AppError(
      400,
      'VALIDATION_ERROR',
      `${fieldLabel} ne doit pas dépasser ${maxLen} caractères.`,
    );
  }
  return trimmed;
}

function normalizeOptionalPhone(raw: unknown): string | null {
  if (raw === null || raw === '') return null;
  if (typeof raw !== 'string') {
    throw new AppError(400, 'VALIDATION_ERROR', 'Numéro Mobile Money invalide.');
  }
  const compact = raw.trim().replace(/[\s\-().]/g, '');
  if (compact.length === 0) return null;
  if (!/^\+?[0-9]{8,15}$/.test(compact)) {
    throw new AppError(
      400,
      'VALIDATION_ERROR',
      'Veuillez saisir un numéro Mobile Money valide (8 à 15 chiffres).',
    );
  }
  return compact.startsWith('+') ? compact : `+${compact}`;
}

function parseJsonStringArray(raw: string | null | undefined, fallback: string[]): string[] {
  if (!raw) return fallback;
  try {
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) {
      return parsed.filter((item): item is string => typeof item === 'string');
    }
  } catch {
    // fallback
  }
  return fallback;
}

async function buildCourierSettingsResponse(env: AppContext['Bindings'], userId: string) {
  const [userRes, profileRes, settingsRes] = await env.DB.batch([
    env.DB.prepare('SELECT full_name, phone, country_code FROM users WHERE id = ? LIMIT 1').bind(
      userId,
    ),
    env.DB.prepare(
      `SELECT is_online, vehicle_type, max_radius_km, current_lat, current_lng, online_since
       FROM courier_profiles
       WHERE user_id = ?
       LIMIT 1`,
    ).bind(userId),
    env.DB.prepare('SELECT * FROM courier_settings WHERE user_id = ? LIMIT 1').bind(userId),
  ]);

  const userRow = (userRes?.results?.[0] ?? null) as {
    full_name: string;
    phone: string | null;
    country_code: string;
  } | null;
  if (!userRow) {
    throw new AppError(401, 'UNAUTHORIZED', 'Compte livreur introuvable.');
  }

  const profileRow = (profileRes?.results?.[0] ?? null) as CourierProfileRow | null;
  const settingsRow = (settingsRes?.results?.[0] ?? null) as CourierSettingsRow | null;

  const [deliveryRules, walletRules] = await Promise.all([
    getSetting(env, 'delivery.rules'),
    getSetting(env, 'wallet.rules'),
  ]);

  const adminRadius = deliveryRules.searchRadiusKm;
  const maxRadiusKm = profileRow?.max_radius_km ?? adminRadius;
  const effectiveRadiusKm = Math.min(adminRadius, maxRadiusKm);

  return {
    availability: {
      isOnline: profileRow?.is_online === 1,
      availableDays: parseJsonStringArray(settingsRow?.available_days_json, [
        'mon',
        'tue',
        'wed',
        'thu',
        'fri',
        'sat',
      ]),
      shiftStartTime: settingsRow?.shift_start_time ?? '08:00',
      shiftEndTime: settingsRow?.shift_end_time ?? '20:00',
      notifyNewOfferPush: settingsRow ? settingsRow.notify_new_offer_push === 1 : true,
      notifyNewOfferSms: settingsRow ? settingsRow.notify_new_offer_sms === 1 : false,
    },
    zone: {
      vehicleType: profileRow?.vehicle_type ?? ('moto' as CourierVehicleType),
      maxRadiusKm,
      effectiveRadiusKm,
      preferredCity: settingsRow?.preferred_city ?? null,
      preferredZones: parseJsonStringArray(settingsRow?.preferred_zones_json, []),
      baseLat: settingsRow?.base_lat ?? profileRow?.current_lat ?? null,
      baseLng: settingsRow?.base_lng ?? profileRow?.current_lng ?? null,
    },
    payout: {
      method: settingsRow?.payout_method ?? ('mobile_money' as CourierPayoutMethod),
      operatorName: settingsRow?.payout_operator ?? null,
      phone: settingsRow ? settingsRow.payout_phone : userRow.phone,
      accountName: settingsRow?.payout_account_name ?? userRow.full_name,
      bankIban: settingsRow?.payout_bank_iban ?? null,
      autoWithdrawEnabled: settingsRow ? settingsRow.auto_withdraw_enabled === 1 : false,
      autoWithdrawThreshold: settingsRow?.auto_withdraw_threshold ?? null,
    },
    platformConstraints: {
      adminSearchRadiusKm: adminRadius,
      minWithdrawalAmount: walletRules.minWithdrawalXof,
      currency: env.DEFAULT_CURRENCY || 'XOF',
      courierSharePercent: deliveryRules.courierSharePercent,
      supportedVehicles: ['moto', 'velo', 'voiture', 'pied'] as CourierVehicleType[],
      supportedPayoutMethods: ['mobile_money', 'bank_transfer'] as CourierPayoutMethod[],
    },
    updatedAt: settingsRow?.updated_at ?? null,
  };
}

export function createCourierSettingsRoutes() {
  const routes = new Hono<AppContext>();

  routes.use('*', requireAuth, requireRole('courier'));

  routes.get('/', async (c) => {
    const authUser = c.get('authUser')!;
    const payload = await buildCourierSettingsResponse(c.env, authUser.id);
    return c.json(payload);
  });

  routes.patch('/', async (c) => {
    const authUser = c.get('authUser')!;

    let raw: unknown;
    try {
      raw = await c.req.json();
    } catch {
      throw new AppError(400, 'INVALID_JSON', 'Corps JSON invalide.');
    }
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      throw new AppError(400, 'VALIDATION_ERROR', 'Corps de requête invalide.');
    }

    const body = raw as Record<string, unknown>;
    const [userRes, profileRes, settingsRes] = await c.env.DB.batch([
      c.env.DB.prepare('SELECT full_name, phone FROM users WHERE id = ? LIMIT 1').bind(authUser.id),
      c.env.DB.prepare(
        `SELECT is_online, vehicle_type, max_radius_km, current_lat, current_lng, online_since
         FROM courier_profiles
         WHERE user_id = ?
         LIMIT 1`,
      ).bind(authUser.id),
      c.env.DB.prepare('SELECT * FROM courier_settings WHERE user_id = ? LIMIT 1').bind(
        authUser.id,
      ),
    ]);

    const userRow = (userRes?.results?.[0] ?? null) as {
      full_name: string;
      phone: string | null;
    } | null;
    if (!userRow) {
      throw new AppError(401, 'UNAUTHORIZED', 'Compte livreur introuvable.');
    }

    const profile = (profileRes?.results?.[0] ?? null) as CourierProfileRow | null;
    const existing = (settingsRes?.results?.[0] ?? null) as CourierSettingsRow | null;
    const walletRules = await getSetting(c.env, 'wallet.rules');

    // Valeurs courantes
    let isOnline = profile?.is_online === 1;
    let vehicleType: CourierVehicleType = profile?.vehicle_type ?? 'moto';
    let maxRadiusKm: number | null = profile?.max_radius_km ?? null;
    let currentLat: number | null = profile?.current_lat ?? null;
    let currentLng: number | null = profile?.current_lng ?? null;

    let availableDays = parseJsonStringArray(existing?.available_days_json, [
      'mon',
      'tue',
      'wed',
      'thu',
      'fri',
      'sat',
    ]);
    let shiftStartTime = existing?.shift_start_time ?? '08:00';
    let shiftEndTime = existing?.shift_end_time ?? '20:00';
    let notifyNewOfferPush = existing ? existing.notify_new_offer_push === 1 : true;
    let notifyNewOfferSms = existing ? existing.notify_new_offer_sms === 1 : false;

    let preferredCity: string | null = existing?.preferred_city ?? null;
    let preferredZones = parseJsonStringArray(existing?.preferred_zones_json, []);
    let baseLat: number | null = existing?.base_lat ?? null;
    let baseLng: number | null = existing?.base_lng ?? null;

    let payoutMethod: CourierPayoutMethod = existing?.payout_method ?? 'mobile_money';
    let payoutOperator: string | null = existing?.payout_operator ?? null;
    let payoutPhone: string | null = existing ? existing.payout_phone : userRow.phone;
    let payoutAccountName: string | null = existing?.payout_account_name ?? userRow.full_name;
    let payoutBankIban: string | null = existing?.payout_bank_iban ?? null;
    let autoWithdrawEnabled = existing ? existing.auto_withdraw_enabled === 1 : false;
    let autoWithdrawThreshold: number | null = existing?.auto_withdraw_threshold ?? null;

    const changedSections: string[] = [];

    if (body.availability !== undefined) {
      if (
        !body.availability ||
        typeof body.availability !== 'object' ||
        Array.isArray(body.availability)
      ) {
        throw new AppError(400, 'VALIDATION_ERROR', 'Le bloc availability est invalide.');
      }
      const a = body.availability as Record<string, unknown>;
      changedSections.push('availability');

      if (a.isOnline !== undefined) {
        if (typeof a.isOnline !== 'boolean') {
          throw new AppError(400, 'VALIDATION_ERROR', 'isOnline doit être booléen.');
        }
        isOnline = a.isOnline;
      }
      if (a.availableDays !== undefined) {
        if (!Array.isArray(a.availableDays)) {
          throw new AppError(400, 'VALIDATION_ERROR', 'availableDays doit être un tableau.');
        }
        const cleaned = Array.from(
          new Set(
            a.availableDays.map((d) => {
              if (typeof d !== 'string' || !VALID_WEEKDAYS.has(d.trim().toLowerCase() as WeekdayCode)) {
                throw new AppError(
                  400,
                  'VALIDATION_ERROR',
                  'Jour de disponibilité invalide (mon, tue, wed, thu, fri, sat, sun).',
                );
              }
              return d.trim().toLowerCase();
            }),
          ),
        );
        availableDays = cleaned;
      }
      if (a.shiftStartTime !== undefined) {
        if (typeof a.shiftStartTime !== 'string' || !TIME_HHMM_PATTERN.test(a.shiftStartTime.trim())) {
          throw new AppError(400, 'VALIDATION_ERROR', 'Heure de début invalide (format HH:MM).');
        }
        shiftStartTime = a.shiftStartTime.trim();
      }
      if (a.shiftEndTime !== undefined) {
        if (typeof a.shiftEndTime !== 'string' || !TIME_HHMM_PATTERN.test(a.shiftEndTime.trim())) {
          throw new AppError(400, 'VALIDATION_ERROR', 'Heure de fin invalide (format HH:MM).');
        }
        shiftEndTime = a.shiftEndTime.trim();
      }
      if (a.notifyNewOfferPush !== undefined) {
        if (typeof a.notifyNewOfferPush !== 'boolean') {
          throw new AppError(400, 'VALIDATION_ERROR', 'notifyNewOfferPush doit être booléen.');
        }
        notifyNewOfferPush = a.notifyNewOfferPush;
      }
      if (a.notifyNewOfferSms !== undefined) {
        if (typeof a.notifyNewOfferSms !== 'boolean') {
          throw new AppError(400, 'VALIDATION_ERROR', 'notifyNewOfferSms doit être booléen.');
        }
        notifyNewOfferSms = a.notifyNewOfferSms;
      }
    }

    if (body.zone !== undefined) {
      if (!body.zone || typeof body.zone !== 'object' || Array.isArray(body.zone)) {
        throw new AppError(400, 'VALIDATION_ERROR', 'Le bloc zone est invalide.');
      }
      const z = body.zone as Record<string, unknown>;
      changedSections.push('zone');

      if (z.vehicleType !== undefined) {
        if (
          typeof z.vehicleType !== 'string' ||
          !VALID_VEHICLES.has(z.vehicleType as CourierVehicleType)
        ) {
          throw new AppError(
            400,
            'VALIDATION_ERROR',
            'Type de véhicule invalide (moto, velo, voiture ou pied).',
          );
        }
        vehicleType = z.vehicleType as CourierVehicleType;
      }
      if (z.maxRadiusKm !== undefined) {
        if (z.maxRadiusKm === null) {
          maxRadiusKm = null;
        } else if (
          typeof z.maxRadiusKm !== 'number' ||
          !Number.isFinite(z.maxRadiusKm) ||
          z.maxRadiusKm < 0.5 ||
          z.maxRadiusKm > 200
        ) {
          throw new AppError(
            400,
            'VALIDATION_ERROR',
            'Le rayon maximal doit être compris entre 0,5 et 200 km.',
          );
        } else {
          maxRadiusKm = Number(z.maxRadiusKm.toFixed(2));
        }
      }
      if (z.preferredCity !== undefined) {
        preferredCity = cleanOptionalText(z.preferredCity, 80, 'Ville principale');
      }
      if (z.preferredZones !== undefined) {
        if (!Array.isArray(z.preferredZones)) {
          throw new AppError(400, 'VALIDATION_ERROR', 'preferredZones doit être un tableau.');
        }
        const zones = Array.from(
          new Set(
            z.preferredZones
              .filter((item): item is string => typeof item === 'string')
              .map((item) => item.trim())
              .filter((item) => item.length > 0 && item.length <= 60),
          ),
        );
        if (zones.length > 20) {
          throw new AppError(400, 'VALIDATION_ERROR', 'Maximum 20 quartiers ou zones préférés.');
        }
        preferredZones = zones;
      }
      if (z.baseLat !== undefined || z.baseLng !== undefined) {
        if (z.baseLat === null && z.baseLng === null) {
          baseLat = null;
          baseLng = null;
        } else if (
          typeof z.baseLat === 'number' &&
          typeof z.baseLng === 'number' &&
          Number.isFinite(z.baseLat) &&
          Number.isFinite(z.baseLng) &&
          z.baseLat >= -90 &&
          z.baseLat <= 90 &&
          z.baseLng >= -180 &&
          z.baseLng <= 180
        ) {
          baseLat = z.baseLat;
          baseLng = z.baseLng;
          if (currentLat === null || currentLng === null) {
            currentLat = baseLat;
            currentLng = baseLng;
          }
        } else {
          throw new AppError(400, 'VALIDATION_ERROR', 'Coordonnées GPS de base invalides.');
        }
      }
    }

    if (body.payout !== undefined) {
      if (!body.payout || typeof body.payout !== 'object' || Array.isArray(body.payout)) {
        throw new AppError(400, 'VALIDATION_ERROR', 'Le bloc payout est invalide.');
      }
      const p = body.payout as Record<string, unknown>;
      changedSections.push('payout');

      if (p.method !== undefined) {
        if (
          typeof p.method !== 'string' ||
          !VALID_PAYOUT_METHODS.has(p.method as CourierPayoutMethod)
        ) {
          throw new AppError(
            400,
            'VALIDATION_ERROR',
            'Méthode de paiement invalide (mobile_money ou bank_transfer).',
          );
        }
        payoutMethod = p.method as CourierPayoutMethod;
      }
      if (p.operatorName !== undefined) {
        payoutOperator = cleanOptionalText(p.operatorName, 60, 'Opérateur ou banque');
      }
      if (p.phone !== undefined) {
        payoutPhone = normalizeOptionalPhone(p.phone);
      }
      if (p.accountName !== undefined) {
        payoutAccountName = cleanOptionalText(p.accountName, 120, 'Nom du titulaire');
      }
      if (p.bankIban !== undefined) {
        const cleanedIban = cleanOptionalText(p.bankIban, 40, 'IBAN / RIB');
        if (cleanedIban && cleanedIban.replace(/\s+/g, '').length < 10) {
          throw new AppError(
            400,
            'VALIDATION_ERROR',
            'Le numéro IBAN / RIB doit contenir au moins 10 caractères.',
          );
        }
        payoutBankIban = cleanedIban ? cleanedIban.replace(/\s+/g, '').toUpperCase() : null;
      }
      if (p.autoWithdrawEnabled !== undefined) {
        if (typeof p.autoWithdrawEnabled !== 'boolean') {
          throw new AppError(400, 'VALIDATION_ERROR', 'autoWithdrawEnabled doit être booléen.');
        }
        autoWithdrawEnabled = p.autoWithdrawEnabled;
      }
      if (p.autoWithdrawThreshold !== undefined) {
        if (p.autoWithdrawThreshold === null || p.autoWithdrawThreshold === '') {
          autoWithdrawThreshold = null;
        } else if (
          typeof p.autoWithdrawThreshold !== 'number' ||
          !Number.isSafeInteger(p.autoWithdrawThreshold) ||
          p.autoWithdrawThreshold <= 0
        ) {
          throw new AppError(
            400,
            'VALIDATION_ERROR',
            'Le seuil de retrait automatique doit être un entier positif.',
          );
        } else {
          autoWithdrawThreshold = p.autoWithdrawThreshold;
        }
      }
    }

    if (changedSections.length === 0) {
      throw new AppError(400, 'VALIDATION_ERROR', 'Aucune modification fournie.');
    }

    if (payoutMethod === 'bank_transfer' && body.payout !== undefined && !payoutBankIban) {
      throw new AppError(
        400,
        'VALIDATION_ERROR',
        'Veuillez renseigner votre IBAN / RIB pour le virement bancaire.',
      );
    }
    if (autoWithdrawEnabled) {
      if (
        autoWithdrawThreshold === null ||
        autoWithdrawThreshold < walletRules.minWithdrawalXof
      ) {
        throw new AppError(
          400,
          'VALIDATION_ERROR',
          `Le seuil de retrait automatique doit être supérieur ou égal au minimum plateforme (${walletRules.minWithdrawalXof} XOF).`,
        );
      }
      if (payoutMethod === 'mobile_money' && !payoutPhone) {
        throw new AppError(
          400,
          'VALIDATION_ERROR',
          'Un numéro Mobile Money est requis pour activer le retrait automatique.',
        );
      }
    }

    const onlineSince = isOnline
      ? profile?.is_online === 1 && profile.online_since
        ? profile.online_since
        : new Date().toISOString().replace('T', ' ').slice(0, 19)
      : null;

    await c.env.DB.batch([
      c.env.DB.prepare(
        `INSERT INTO courier_profiles (
           user_id, is_online, current_lat, current_lng, location_updated_at,
           vehicle_type, max_radius_km, online_since, updated_at
         )
         VALUES (?, ?, ?, ?, CASE WHEN ? IS NOT NULL THEN datetime('now') ELSE NULL END, ?, ?, ?, datetime('now'))
         ON CONFLICT(user_id) DO UPDATE SET
           is_online = excluded.is_online,
           current_lat = COALESCE(courier_profiles.current_lat, excluded.current_lat),
           current_lng = COALESCE(courier_profiles.current_lng, excluded.current_lng),
           location_updated_at = COALESCE(courier_profiles.location_updated_at, excluded.location_updated_at),
           vehicle_type = excluded.vehicle_type,
           max_radius_km = excluded.max_radius_km,
           online_since = excluded.online_since,
           updated_at = datetime('now')`,
      ).bind(
        authUser.id,
        isOnline ? 1 : 0,
        currentLat,
        currentLng,
        currentLat,
        vehicleType,
        maxRadiusKm,
        onlineSince,
      ),
      c.env.DB.prepare(
        `INSERT INTO courier_settings (
           user_id, available_days_json, shift_start_time, shift_end_time,
           notify_new_offer_push, notify_new_offer_sms,
           preferred_city, preferred_zones_json, base_lat, base_lng,
           payout_method, payout_operator, payout_phone, payout_account_name,
           payout_bank_iban, auto_withdraw_enabled, auto_withdraw_threshold, updated_at
         )
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))
         ON CONFLICT(user_id) DO UPDATE SET
           available_days_json = excluded.available_days_json,
           shift_start_time = excluded.shift_start_time,
           shift_end_time = excluded.shift_end_time,
           notify_new_offer_push = excluded.notify_new_offer_push,
           notify_new_offer_sms = excluded.notify_new_offer_sms,
           preferred_city = excluded.preferred_city,
           preferred_zones_json = excluded.preferred_zones_json,
           base_lat = excluded.base_lat,
           base_lng = excluded.base_lng,
           payout_method = excluded.payout_method,
           payout_operator = excluded.payout_operator,
           payout_phone = excluded.payout_phone,
           payout_account_name = excluded.payout_account_name,
           payout_bank_iban = excluded.payout_bank_iban,
           auto_withdraw_enabled = excluded.auto_withdraw_enabled,
           auto_withdraw_threshold = excluded.auto_withdraw_threshold,
           updated_at = datetime('now')`,
      ).bind(
        authUser.id,
        JSON.stringify(availableDays),
        shiftStartTime,
        shiftEndTime,
        notifyNewOfferPush ? 1 : 0,
        notifyNewOfferSms ? 1 : 0,
        preferredCity,
        JSON.stringify(preferredZones),
        baseLat,
        baseLng,
        payoutMethod,
        payoutOperator,
        payoutPhone,
        payoutAccountName,
        payoutBankIban,
        autoWithdrawEnabled ? 1 : 0,
        autoWithdrawThreshold,
      ),
    ]);

    const ipAddress = c.req.header('cf-connecting-ip') || c.req.header('x-forwarded-for') || null;
    await recordSecurityEvent(c.env.DB, {
      userId: authUser.id,
      eventType: 'courier_settings_updated',
      ipAddress,
      deviceInfo: c.req.header('x-device-id') || c.req.header('user-agent') || null,
      details: {
        changedSections,
        isOnline,
        vehicleType,
        maxRadiusKm,
        payoutMethod,
      },
    });

    const payload = await buildCourierSettingsResponse(c.env, authUser.id);
    return c.json(payload);
  });

  return routes;
}
