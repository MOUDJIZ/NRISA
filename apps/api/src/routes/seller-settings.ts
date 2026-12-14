import { Hono } from 'hono';
import type { AppContext } from '../types/env';
import { AppError } from '../lib/errors';
import { recordSecurityEvent } from '../lib/security-alerts';
import { getSetting } from '../lib/settings';
import { requireAuth, requireRole } from '../middleware/auth';

export type SellerPayoutMethod = 'mobile_money' | 'bank_transfer';

const VALID_PAYOUT_METHODS = new Set<SellerPayoutMethod>(['mobile_money', 'bank_transfer']);

interface SellerSettingsRow {
  user_id: string;
  payout_method: SellerPayoutMethod;
  payout_operator: string | null;
  payout_phone: string | null;
  payout_account_name: string | null;
  payout_bank_iban: string | null;
  auto_withdraw_enabled: number;
  auto_withdraw_threshold: number | null;
  shop_display_name: string | null;
  pickup_address: string | null;
  pickup_city: string | null;
  pickup_instructions: string | null;
  accept_physical_orders: number;
  vacation_mode: number;
  vacation_message: string | null;
  preparation_lead_hours: number;
  low_stock_alert_threshold: number;
  notify_new_order_sms: number;
  notify_low_stock_push: number;
  created_at: string;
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
      'Veuillez saisir un numéro Mobile Money valide (8 à 15 chiffres, ex. +22670000000).',
    );
  }
  return compact.startsWith('+') ? compact : `+${compact}`;
}

function formatSellerSettings(
  row: SellerSettingsRow | null,
  fallbackFullName: string,
  fallbackPhone: string | null,
) {
  return {
    payout: {
      method: row?.payout_method ?? ('mobile_money' as SellerPayoutMethod),
      operatorName: row?.payout_operator ?? null,
      phone: row ? row.payout_phone : fallbackPhone,
      accountName: row?.payout_account_name ?? fallbackFullName,
      bankIban: row?.payout_bank_iban ?? null,
      autoWithdrawEnabled: row ? row.auto_withdraw_enabled === 1 : false,
      autoWithdrawThreshold: row?.auto_withdraw_threshold ?? null,
    },
    salesPreferences: {
      shopDisplayName: row?.shop_display_name ?? fallbackFullName,
      pickupAddress: row?.pickup_address ?? null,
      pickupCity: row?.pickup_city ?? null,
      pickupInstructions: row?.pickup_instructions ?? null,
      acceptPhysicalOrders: row ? row.accept_physical_orders === 1 : true,
      vacationMode: row ? row.vacation_mode === 1 : false,
      vacationMessage: row?.vacation_message ?? null,
      preparationLeadHours: row?.preparation_lead_hours ?? 2,
      lowStockAlertThreshold: row?.low_stock_alert_threshold ?? 3,
      notifyNewOrderSms: row ? row.notify_new_order_sms === 1 : true,
      notifyLowStockPush: row ? row.notify_low_stock_push === 1 : true,
    },
    updatedAt: row?.updated_at ?? null,
  };
}

async function buildSellerSettingsResponse(env: AppContext['Bindings'], userId: string) {
  const [userRes, settingsRes] = await env.DB.batch([
    env.DB.prepare('SELECT full_name, phone, country_code FROM users WHERE id = ? LIMIT 1').bind(
      userId,
    ),
    env.DB.prepare('SELECT * FROM seller_settings WHERE user_id = ? LIMIT 1').bind(userId),
  ]);

  const userRow = (userRes?.results?.[0] ?? null) as {
    full_name: string;
    phone: string | null;
    country_code: string;
  } | null;
  if (!userRow) {
    throw new AppError(401, 'UNAUTHORIZED', 'Compte vendeur introuvable.');
  }

  const settingsRow = (settingsRes?.results?.[0] ?? null) as SellerSettingsRow | null;
  const formatted = formatSellerSettings(settingsRow, userRow.full_name, userRow.phone);

  const lowStockRow = await env.DB.prepare(
    `SELECT COUNT(*) AS cnt
     FROM documents
     WHERE seller_id = ?
       AND doc_type = 'physical'
       AND validation_status = 'approved'
       AND stock_quantity <= ?`,
  )
    .bind(userId, formatted.salesPreferences.lowStockAlertThreshold)
    .first<{ cnt: number }>();

  const walletRules = await getSetting(env, 'wallet.rules');
  const salesRules = await getSetting(env, 'sales.rules');

  return {
    ...formatted,
    lowStockDocumentCount: lowStockRow?.cnt ?? 0,
    platformConstraints: {
      minWithdrawalAmount: walletRules.minWithdrawalXof,
      currency: env.DEFAULT_CURRENCY || 'XOF',
      allowPhysicalSales: salesRules.allowPhysical,
      supportedPayoutMethods: ['mobile_money', 'bank_transfer'] as SellerPayoutMethod[],
    },
  };
}

export function createSellerSettingsRoutes() {
  const routes = new Hono<AppContext>();

  routes.use('*', requireAuth, requireRole('seller'));

  routes.get('/', async (c) => {
    const authUser = c.get('authUser')!;
    const payload = await buildSellerSettingsResponse(c.env, authUser.id);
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
    const [existingRes, userRes] = await c.env.DB.batch([
      c.env.DB.prepare('SELECT * FROM seller_settings WHERE user_id = ? LIMIT 1').bind(authUser.id),
      c.env.DB.prepare('SELECT full_name, phone FROM users WHERE id = ? LIMIT 1').bind(authUser.id),
    ]);
    const existing = (existingRes?.results?.[0] ?? null) as SellerSettingsRow | null;
    const userRow = (userRes?.results?.[0] ?? null) as {
      full_name: string;
      phone: string | null;
    } | null;
    if (!userRow) {
      throw new AppError(401, 'UNAUTHORIZED', 'Compte vendeur introuvable.');
    }

    const walletRules = await getSetting(c.env, 'wallet.rules');

    // État courant avec valeurs par défaut
    let payoutMethod: SellerPayoutMethod = existing?.payout_method ?? 'mobile_money';
    let payoutOperator: string | null = existing?.payout_operator ?? null;
    let payoutPhone: string | null = existing ? existing.payout_phone : userRow.phone;
    let payoutAccountName: string | null = existing?.payout_account_name ?? userRow.full_name;
    let payoutBankIban: string | null = existing?.payout_bank_iban ?? null;
    let autoWithdrawEnabled = existing ? existing.auto_withdraw_enabled === 1 : false;
    let autoWithdrawThreshold: number | null = existing?.auto_withdraw_threshold ?? null;

    let shopDisplayName: string | null = existing?.shop_display_name ?? userRow.full_name;
    let pickupAddress: string | null = existing?.pickup_address ?? null;
    let pickupCity: string | null = existing?.pickup_city ?? null;
    let pickupInstructions: string | null = existing?.pickup_instructions ?? null;
    let acceptPhysicalOrders = existing ? existing.accept_physical_orders === 1 : true;
    let vacationMode = existing ? existing.vacation_mode === 1 : false;
    let vacationMessage: string | null = existing?.vacation_message ?? null;
    let preparationLeadHours = existing?.preparation_lead_hours ?? 2;
    let lowStockAlertThreshold = existing?.low_stock_alert_threshold ?? 3;
    let notifyNewOrderSms = existing ? existing.notify_new_order_sms === 1 : true;
    let notifyLowStockPush = existing ? existing.notify_low_stock_push === 1 : true;

    const changedSections: string[] = [];

    if (body.payout !== undefined) {
      if (!body.payout || typeof body.payout !== 'object' || Array.isArray(body.payout)) {
        throw new AppError(400, 'VALIDATION_ERROR', 'Le bloc payout est invalide.');
      }
      const p = body.payout as Record<string, unknown>;
      changedSections.push('payout');

      if (p.method !== undefined) {
        if (typeof p.method !== 'string' || !VALID_PAYOUT_METHODS.has(p.method as SellerPayoutMethod)) {
          throw new AppError(
            400,
            'VALIDATION_ERROR',
            'Méthode de versement invalide (mobile_money ou bank_transfer).',
          );
        }
        payoutMethod = p.method as SellerPayoutMethod;
      }
      if (p.operatorName !== undefined) {
        payoutOperator = cleanOptionalText(p.operatorName, 60, 'Nom de l’opérateur ou de la banque');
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

    // Validations croisées payout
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

    if (body.salesPreferences !== undefined) {
      if (
        !body.salesPreferences ||
        typeof body.salesPreferences !== 'object' ||
        Array.isArray(body.salesPreferences)
      ) {
        throw new AppError(400, 'VALIDATION_ERROR', 'Le bloc salesPreferences est invalide.');
      }
      const s = body.salesPreferences as Record<string, unknown>;
      changedSections.push('salesPreferences');

      if (s.shopDisplayName !== undefined) {
        shopDisplayName = cleanOptionalText(s.shopDisplayName, 100, 'Nom de la boutique');
      }
      if (s.pickupAddress !== undefined) {
        pickupAddress = cleanOptionalText(s.pickupAddress, 240, 'Adresse de collecte');
      }
      if (s.pickupCity !== undefined) {
        pickupCity = cleanOptionalText(s.pickupCity, 80, 'Ville de collecte');
      }
      if (s.pickupInstructions !== undefined) {
        pickupInstructions = cleanOptionalText(s.pickupInstructions, 280, 'Instructions de collecte');
      }
      if (s.acceptPhysicalOrders !== undefined) {
        if (typeof s.acceptPhysicalOrders !== 'boolean') {
          throw new AppError(400, 'VALIDATION_ERROR', 'acceptPhysicalOrders doit être booléen.');
        }
        acceptPhysicalOrders = s.acceptPhysicalOrders;
      }
      if (s.vacationMode !== undefined) {
        if (typeof s.vacationMode !== 'boolean') {
          throw new AppError(400, 'VALIDATION_ERROR', 'vacationMode doit être booléen.');
        }
        vacationMode = s.vacationMode;
      }
      if (s.vacationMessage !== undefined) {
        vacationMessage = cleanOptionalText(s.vacationMessage, 280, 'Message de vacances');
      }
      if (s.preparationLeadHours !== undefined) {
        if (
          typeof s.preparationLeadHours !== 'number' ||
          !Number.isInteger(s.preparationLeadHours) ||
          s.preparationLeadHours < 1 ||
          s.preparationLeadHours > 168
        ) {
          throw new AppError(
            400,
            'VALIDATION_ERROR',
            'Le délai de préparation doit être un entier compris entre 1 et 168 heures.',
          );
        }
        preparationLeadHours = s.preparationLeadHours;
      }
      if (s.lowStockAlertThreshold !== undefined) {
        if (
          typeof s.lowStockAlertThreshold !== 'number' ||
          !Number.isInteger(s.lowStockAlertThreshold) ||
          s.lowStockAlertThreshold < 0 ||
          s.lowStockAlertThreshold > 500
        ) {
          throw new AppError(
            400,
            'VALIDATION_ERROR',
            'Le seuil d’alerte stock faible doit être un entier entre 0 et 500.',
          );
        }
        lowStockAlertThreshold = s.lowStockAlertThreshold;
      }
      if (s.notifyNewOrderSms !== undefined) {
        if (typeof s.notifyNewOrderSms !== 'boolean') {
          throw new AppError(400, 'VALIDATION_ERROR', 'notifyNewOrderSms doit être booléen.');
        }
        notifyNewOrderSms = s.notifyNewOrderSms;
      }
      if (s.notifyLowStockPush !== undefined) {
        if (typeof s.notifyLowStockPush !== 'boolean') {
          throw new AppError(400, 'VALIDATION_ERROR', 'notifyLowStockPush doit être booléen.');
        }
        notifyLowStockPush = s.notifyLowStockPush;
      }
    }

    if (changedSections.length === 0) {
      throw new AppError(400, 'VALIDATION_ERROR', 'Aucune modification fournie.');
    }

    await c.env.DB.prepare(
      `INSERT INTO seller_settings (
         user_id, payout_method, payout_operator, payout_phone, payout_account_name,
         payout_bank_iban, auto_withdraw_enabled, auto_withdraw_threshold,
         shop_display_name, pickup_address, pickup_city, pickup_instructions,
         accept_physical_orders, vacation_mode, vacation_message,
         preparation_lead_hours, low_stock_alert_threshold,
         notify_new_order_sms, notify_low_stock_push, updated_at
       )
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))
       ON CONFLICT(user_id) DO UPDATE SET
         payout_method = excluded.payout_method,
         payout_operator = excluded.payout_operator,
         payout_phone = excluded.payout_phone,
         payout_account_name = excluded.payout_account_name,
         payout_bank_iban = excluded.payout_bank_iban,
         auto_withdraw_enabled = excluded.auto_withdraw_enabled,
         auto_withdraw_threshold = excluded.auto_withdraw_threshold,
         shop_display_name = excluded.shop_display_name,
         pickup_address = excluded.pickup_address,
         pickup_city = excluded.pickup_city,
         pickup_instructions = excluded.pickup_instructions,
         accept_physical_orders = excluded.accept_physical_orders,
         vacation_mode = excluded.vacation_mode,
         vacation_message = excluded.vacation_message,
         preparation_lead_hours = excluded.preparation_lead_hours,
         low_stock_alert_threshold = excluded.low_stock_alert_threshold,
         notify_new_order_sms = excluded.notify_new_order_sms,
         notify_low_stock_push = excluded.notify_low_stock_push,
         updated_at = datetime('now')`,
    )
      .bind(
        authUser.id,
        payoutMethod,
        payoutOperator,
        payoutPhone,
        payoutAccountName,
        payoutBankIban,
        autoWithdrawEnabled ? 1 : 0,
        autoWithdrawThreshold,
        shopDisplayName,
        pickupAddress,
        pickupCity,
        pickupInstructions,
        acceptPhysicalOrders ? 1 : 0,
        vacationMode ? 1 : 0,
        vacationMessage,
        preparationLeadHours,
        lowStockAlertThreshold,
        notifyNewOrderSms ? 1 : 0,
        notifyLowStockPush ? 1 : 0,
      )
      .run();

    const ipAddress = c.req.header('cf-connecting-ip') || c.req.header('x-forwarded-for') || null;
    await recordSecurityEvent(c.env.DB, {
      userId: authUser.id,
      eventType: 'seller_settings_updated',
      ipAddress,
      deviceInfo: c.req.header('x-device-id') || c.req.header('user-agent') || null,
      details: {
        changedSections,
        payoutMethod,
        vacationMode,
        acceptPhysicalOrders,
      },
    });

    const payload = await buildSellerSettingsResponse(c.env, authUser.id);
    return c.json(payload);
  });

  return routes;
}
