import { Hono } from 'hono';
import type { AppContext, EnvBindings } from '../types/env';
import { verifyPassword } from '../lib/crypto';
import { AppError } from '../lib/errors';
import { Logger } from '../lib/logger';
import { parseUserRoles } from '../lib/rbac';
import { recordSecurityEvent } from '../lib/security-alerts';
import { getSetting } from '../lib/settings';
import { MockSmsProvider, type SmsProvider } from '../lib/sms';
import { requireAuth } from '../middleware/auth';

export interface UserSettingsRoutesOptions {
  smsProvider?: SmsProvider;
}

export type AppearanceMode = 'system' | 'light' | 'dark';

const VALID_APPEARANCE_MODES = new Set<AppearanceMode>(['system', 'light', 'dark']);

interface UserProfileRow {
  id: string;
  phone: string | null;
  email: string | null;
  password_hash: string;
  full_name: string;
  roles_json: string;
  country_code: string;
  preferred_locale: string;
  status: string;
  phone_verified_at: string | null;
  created_at: string;
  updated_at: string;
}

interface UserPrefsRow {
  appearance_mode: AppearanceMode;
  notify_push_orders: number;
  notify_push_subscriptions: number;
  notify_push_promotions: number;
  notify_sms_security: number;
  notify_sms_orders: number;
  updated_at: string;
}

function resolveSmsProvider(env: EnvBindings, requestId: string, custom?: SmsProvider): SmsProvider {
  if (custom) return custom;
  return new MockSmsProvider(
    new Logger(env.APP_NAME || 'NRISA', env.ENVIRONMENT || 'development', requestId),
  );
}

async function resolveSupportedLocales(env: EnvBindings): Promise<string[]> {
  const countries = await getSetting(env, 'countries.enabled');
  const locales = Array.from(
    new Set(
      countries
        .filter((c) => c.active)
        .flatMap((c) => c.locales)
        .map((l) => l.trim().toLowerCase())
        .filter(Boolean),
    ),
  );
  return locales.length > 0 ? locales : ['fr'];
}

async function computeDeletionEligibility(db: D1Database, userId: string, roles: readonly string[]) {
  const blockers: Array<{ code: string; message: string }> = [];

  if (roles.includes('admin')) {
    blockers.push({
      code: 'ADMIN_CANNOT_SELF_DELETE',
      message: 'Un compte administrateur ne peut pas être supprimé en libre-service.',
    });
  }

  const [walletRes, activeOrdersRes, activeDeliveriesRes, pendingWithdrawalsRes] = await db.batch([
    db
      .prepare(
        `SELECT COALESCE(SUM(CASE WHEN le.direction = 'credit' THEN le.amount ELSE -le.amount END), 0) AS balance
         FROM wallets w
         LEFT JOIN ledger_entries le ON le.wallet_id = w.id
         WHERE w.user_id = ?`,
      )
      .bind(userId),
    db
      .prepare(
        `SELECT COUNT(*) AS cnt
         FROM orders
         WHERE (buyer_id = ? OR seller_id = ?)
           AND status IN ('paid', 'awaiting_courier', 'courier_assigned', 'picked_up', 'in_transit', 'disputed')`,
      )
      .bind(userId, userId),
    db
      .prepare(
        `SELECT COUNT(*) AS cnt
         FROM deliveries
         WHERE courier_id = ?
           AND status IN ('accepted', 'picked_up', 'en_route', 'arrived')`,
      )
      .bind(userId),
    db
      .prepare(
        `SELECT COUNT(*) AS cnt
         FROM withdrawal_requests
         WHERE user_id = ? AND status IN ('pending', 'approved')`,
      )
      .bind(userId),
  ]);

  const walletRow = (walletRes?.results?.[0] ?? null) as { balance: number } | null;
  const activeOrdersRow = (activeOrdersRes?.results?.[0] ?? null) as { cnt: number } | null;
  const activeDeliveriesRow = (activeDeliveriesRes?.results?.[0] ?? null) as { cnt: number } | null;
  const pendingWithdrawalsRow = (pendingWithdrawalsRes?.results?.[0] ?? null) as { cnt: number } | null;

  const balance = walletRow?.balance ?? 0;
  if (balance > 0) {
    blockers.push({
      code: 'WALLET_BALANCE_NOT_ZERO',
      message: `Votre portefeuille contient encore ${balance} XOF. Utilisez ou retirez ce solde avant la suppression.`,
    });
  }
  if ((activeOrdersRow?.cnt ?? 0) > 0) {
    blockers.push({
      code: 'ACTIVE_ORDERS_EXIST',
      message: 'Vous avez encore une ou plusieurs commandes physiques en cours ou en litige.',
    });
  }
  if ((activeDeliveriesRow?.cnt ?? 0) > 0) {
    blockers.push({
      code: 'ACTIVE_DELIVERIES_EXIST',
      message: 'Vous avez une course livreur active en cours.',
    });
  }
  if ((pendingWithdrawalsRow?.cnt ?? 0) > 0) {
    blockers.push({
      code: 'PENDING_WITHDRAWALS_EXIST',
      message: 'Vous avez une demande de retrait en attente de traitement.',
    });
  }

  return {
    canDelete: blockers.length === 0,
    walletBalance: balance,
    blockers,
  };
}

function formatPreferences(row: UserPrefsRow | null) {
  return {
    appearanceMode: row?.appearance_mode ?? ('system' as AppearanceMode),
    notifications: {
      pushOrders: row ? row.notify_push_orders === 1 : true,
      pushSubscriptions: row ? row.notify_push_subscriptions === 1 : true,
      pushPromotions: row ? row.notify_push_promotions === 1 : true,
      smsSecurity: row ? row.notify_sms_security === 1 : true,
      smsOrders: row ? row.notify_sms_orders === 1 : true,
    },
    updatedAt: row?.updated_at ?? null,
  };
}

export function createUserSettingsRoutes(options: UserSettingsRoutesOptions = {}) {
  const routes = new Hono<AppContext>();

  routes.use('*', requireAuth);

  routes.get('/settings', async (c) => {
    const authUser = c.get('authUser')!;

    const [userRes, prefsRes] = await c.env.DB.batch([
      c.env.DB.prepare(
        `SELECT id, phone, email, password_hash, full_name, roles_json, country_code,
                preferred_locale, status, phone_verified_at, created_at, updated_at
         FROM users
         WHERE id = ?
         LIMIT 1`,
      ).bind(authUser.id),
      c.env.DB.prepare(
        `SELECT appearance_mode, notify_push_orders, notify_push_subscriptions,
                notify_push_promotions, notify_sms_security, notify_sms_orders, updated_at
         FROM user_preferences
         WHERE user_id = ?
         LIMIT 1`,
      ).bind(authUser.id),
    ]);
    const userRow = (userRes?.results?.[0] ?? null) as UserProfileRow | null;
    const prefsRow = (prefsRes?.results?.[0] ?? null) as UserPrefsRow | null;
    const supportedLocales = await resolveSupportedLocales(c.env);

    if (!userRow || userRow.status !== 'active') {
      throw new AppError(401, 'UNAUTHORIZED', 'Compte introuvable ou inactif.');
    }

    const roles = parseUserRoles(userRow.roles_json);
    const deletionEligibility = await computeDeletionEligibility(c.env.DB, userRow.id, roles);

    return c.json({
      profile: {
        id: userRow.id,
        fullName: userRow.full_name,
        email: userRow.email,
        phone: userRow.phone,
        countryCode: userRow.country_code,
        preferredLocale: userRow.preferred_locale,
        roles,
        phoneVerified: Boolean(userRow.phone_verified_at),
        createdAt: userRow.created_at,
        updatedAt: userRow.updated_at,
      },
      supportedLocales,
      preferences: formatPreferences(prefsRow),
      deletionEligibility,
    });
  });

  routes.patch('/profile', async (c) => {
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
    const updates: string[] = [];
    const bindings: unknown[] = [];
    const changedFields: string[] = [];

    if (body.fullName !== undefined) {
      if (typeof body.fullName !== 'string') {
        throw new AppError(400, 'VALIDATION_ERROR', 'Le nom complet doit être une chaîne.');
      }
      const cleanName = body.fullName.trim().replace(/\s+/g, ' ');
      if (cleanName.length < 2 || cleanName.length > 100) {
        throw new AppError(
          400,
          'VALIDATION_ERROR',
          'Le nom complet doit contenir entre 2 et 100 caractères.',
        );
      }
      updates.push('full_name = ?');
      bindings.push(cleanName);
      changedFields.push('fullName');
    }

    if (body.email !== undefined) {
      if (body.email === null || (typeof body.email === 'string' && body.email.trim() === '')) {
        updates.push('email = NULL');
        changedFields.push('email');
      } else if (typeof body.email === 'string') {
        const cleanEmail = body.email.trim().toLowerCase();
        if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail) || cleanEmail.length > 160) {
          throw new AppError(400, 'VALIDATION_ERROR', 'Adresse e-mail invalide.');
        }
        const duplicate = await c.env.DB.prepare(
          'SELECT id FROM users WHERE LOWER(email) = ? AND id != ? LIMIT 1',
        )
          .bind(cleanEmail, authUser.id)
          .first<{ id: string }>();
        if (duplicate) {
          throw new AppError(
            409,
            'EMAIL_ALREADY_USED',
            'Cette adresse e-mail est déjà associée à un autre compte.',
          );
        }
        updates.push('email = ?');
        bindings.push(cleanEmail);
        changedFields.push('email');
      } else {
        throw new AppError(400, 'VALIDATION_ERROR', 'Adresse e-mail invalide.');
      }
    }

    if (body.preferredLocale !== undefined) {
      if (typeof body.preferredLocale !== 'string') {
        throw new AppError(400, 'VALIDATION_ERROR', 'Langue invalide.');
      }
      const cleanLocale = body.preferredLocale.trim().toLowerCase();
      const supportedLocales = await resolveSupportedLocales(c.env);
      if (!supportedLocales.includes(cleanLocale)) {
        throw new AppError(
          400,
          'UNSUPPORTED_LOCALE',
          `Langue non prise en charge (disponibles : ${supportedLocales.join(', ')}).`,
        );
      }
      updates.push('preferred_locale = ?');
      bindings.push(cleanLocale);
      changedFields.push('preferredLocale');
    }

    if (updates.length === 0) {
      throw new AppError(400, 'VALIDATION_ERROR', 'Aucune modification fournie.');
    }

    updates.push("updated_at = datetime('now')");
    await c.env.DB.prepare(`UPDATE users SET ${updates.join(', ')} WHERE id = ?`)
      .bind(...bindings, authUser.id)
      .run();

    const ipAddress = c.req.header('cf-connecting-ip') || c.req.header('x-forwarded-for') || null;
    await recordSecurityEvent(c.env.DB, {
      userId: authUser.id,
      eventType: 'user_profile_updated',
      ipAddress,
      deviceInfo: c.req.header('x-device-id') || c.req.header('user-agent') || null,
      details: { changedFields },
    });

    const updated = await c.env.DB.prepare(
      `SELECT id, phone, email, full_name, roles_json, country_code,
              preferred_locale, phone_verified_at, created_at, updated_at
       FROM users
       WHERE id = ?
       LIMIT 1`,
    )
      .bind(authUser.id)
      .first<Omit<UserProfileRow, 'password_hash' | 'status'>>();

    return c.json({
      profile: {
        id: updated!.id,
        fullName: updated!.full_name,
        email: updated!.email,
        phone: updated!.phone,
        countryCode: updated!.country_code,
        preferredLocale: updated!.preferred_locale,
        roles: parseUserRoles(updated!.roles_json),
        phoneVerified: Boolean(updated!.phone_verified_at),
        createdAt: updated!.created_at,
        updatedAt: updated!.updated_at,
      },
    });
  });

  routes.patch('/preferences', async (c) => {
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
    const existing = await c.env.DB.prepare(
      `SELECT appearance_mode, notify_push_orders, notify_push_subscriptions,
              notify_push_promotions, notify_sms_security, notify_sms_orders, updated_at
       FROM user_preferences
       WHERE user_id = ?
       LIMIT 1`,
    )
      .bind(authUser.id)
      .first<UserPrefsRow>();

    let appearanceMode: AppearanceMode = existing?.appearance_mode ?? 'system';
    if (body.appearanceMode !== undefined) {
      if (
        typeof body.appearanceMode !== 'string' ||
        !VALID_APPEARANCE_MODES.has(body.appearanceMode as AppearanceMode)
      ) {
        throw new AppError(
          400,
          'VALIDATION_ERROR',
          'Mode d’apparence invalide (system, light ou dark).',
        );
      }
      appearanceMode = body.appearanceMode as AppearanceMode;
    }

    let pushOrders = existing ? existing.notify_push_orders === 1 : true;
    let pushSubscriptions = existing ? existing.notify_push_subscriptions === 1 : true;
    let pushPromotions = existing ? existing.notify_push_promotions === 1 : true;
    let smsSecurity = existing ? existing.notify_sms_security === 1 : true;
    let smsOrders = existing ? existing.notify_sms_orders === 1 : true;

    if (body.notifications !== undefined) {
      if (!body.notifications || typeof body.notifications !== 'object' || Array.isArray(body.notifications)) {
        throw new AppError(400, 'VALIDATION_ERROR', 'Le bloc notifications est invalide.');
      }
      const n = body.notifications as Record<string, unknown>;
      if (typeof n.pushOrders === 'boolean') pushOrders = n.pushOrders;
      if (typeof n.pushSubscriptions === 'boolean') pushSubscriptions = n.pushSubscriptions;
      if (typeof n.pushPromotions === 'boolean') pushPromotions = n.pushPromotions;
      if (typeof n.smsSecurity === 'boolean') smsSecurity = n.smsSecurity;
      if (typeof n.smsOrders === 'boolean') smsOrders = n.smsOrders;
    }

    await c.env.DB.prepare(
      `INSERT INTO user_preferences (
         user_id, appearance_mode, notify_push_orders, notify_push_subscriptions,
         notify_push_promotions, notify_sms_security, notify_sms_orders, updated_at
       )
       VALUES (?, ?, ?, ?, ?, ?, ?, datetime('now'))
       ON CONFLICT(user_id) DO UPDATE SET
         appearance_mode = excluded.appearance_mode,
         notify_push_orders = excluded.notify_push_orders,
         notify_push_subscriptions = excluded.notify_push_subscriptions,
         notify_push_promotions = excluded.notify_push_promotions,
         notify_sms_security = excluded.notify_sms_security,
         notify_sms_orders = excluded.notify_sms_orders,
         updated_at = datetime('now')`,
    )
      .bind(
        authUser.id,
        appearanceMode,
        pushOrders ? 1 : 0,
        pushSubscriptions ? 1 : 0,
        pushPromotions ? 1 : 0,
        smsSecurity ? 1 : 0,
        smsOrders ? 1 : 0,
      )
      .run();

    const saved = await c.env.DB.prepare(
      `SELECT appearance_mode, notify_push_orders, notify_push_subscriptions,
              notify_push_promotions, notify_sms_security, notify_sms_orders, updated_at
       FROM user_preferences
       WHERE user_id = ?
       LIMIT 1`,
    )
      .bind(authUser.id)
      .first<UserPrefsRow>();

    return c.json({ preferences: formatPreferences(saved) });
  });

  routes.post('/delete', async (c) => {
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
    const currentPassword = typeof body.currentPassword === 'string' ? body.currentPassword : '';
    const confirmation = typeof body.confirmation === 'string' ? body.confirmation.trim().toUpperCase() : '';
    const reason =
      typeof body.reason === 'string' && body.reason.trim().length > 0
        ? body.reason.trim().slice(0, 300)
        : null;

    if (!currentPassword) {
      throw new AppError(
        400,
        'VALIDATION_ERROR',
        'Veuillez saisir votre mot de passe actuel pour confirmer la suppression.',
      );
    }
    if (confirmation !== 'SUPPRIMER' && confirmation !== 'DELETE') {
      throw new AppError(
        400,
        'CONFIRMATION_REQUIRED',
        'Veuillez saisir le mot « SUPPRIMER » pour confirmer la suppression définitive de votre compte.',
      );
    }

    const user = await c.env.DB.prepare(
      'SELECT id, phone, password_hash, roles_json, status FROM users WHERE id = ? LIMIT 1',
    )
      .bind(authUser.id)
      .first<Pick<UserProfileRow, 'id' | 'phone' | 'password_hash' | 'roles_json' | 'status'>>();

    if (!user || user.status !== 'active') {
      throw new AppError(401, 'UNAUTHORIZED', 'Compte introuvable ou inactif.');
    }

    const passwordOk = await verifyPassword(currentPassword, user.password_hash);
    if (!passwordOk) {
      throw new AppError(401, 'INVALID_CREDENTIALS', 'Mot de passe actuel incorrect.');
    }

    const roles = parseUserRoles(user.roles_json);
    const eligibility = await computeDeletionEligibility(c.env.DB, user.id, roles);
    if (!eligibility.canDelete) {
      const first = eligibility.blockers[0]!;
      const httpStatus = first.code === 'ADMIN_CANNOT_SELF_DELETE' ? 403 : 409;
      throw new AppError(httpStatus, first.code, first.message);
    }

    const phoneBeforeAnonymization = user.phone;
    const nowIso = new Date().toISOString();

    await c.env.DB.batch([
      c.env.DB.prepare(
        `UPDATE users
         SET status = 'deleted',
             full_name = 'Compte supprimé',
             email = NULL,
             phone = NULL,
             roles_json = '["client"]',
             deleted_at = datetime('now'),
             deletion_reason = ?,
             updated_at = datetime('now')
         WHERE id = ?`,
      ).bind(reason, user.id),
      c.env.DB.prepare(
        `UPDATE refresh_tokens
         SET revoked_at = COALESCE(revoked_at, ?)
         WHERE user_id = ? AND revoked_at IS NULL`,
      ).bind(nowIso, user.id),
      c.env.DB.prepare(
        `UPDATE reader_temp_links
         SET revoked_at = COALESCE(revoked_at, datetime('now')),
             revoked_reason = COALESCE(revoked_reason, 'account_deleted')
         WHERE user_id = ? AND revoked_at IS NULL`,
      ).bind(user.id),
      c.env.DB.prepare(
        `UPDATE subscriptions
         SET status = 'cancelled',
             auto_renew = 0,
             grace_ends_at = NULL,
             updated_at = datetime('now')
         WHERE user_id = ? AND status IN ('active', 'grace_period')`,
      ).bind(user.id),
      c.env.DB.prepare(
        `UPDATE courier_profiles
         SET is_online = 0, updated_at = datetime('now')
         WHERE user_id = ?`,
      ).bind(user.id),
      c.env.DB.prepare(
        `UPDATE orders
         SET delivery_address_id = NULL
         WHERE buyer_id = ? AND delivery_address_id IS NOT NULL`,
      ).bind(user.id),
      c.env.DB.prepare('DELETE FROM delivery_addresses WHERE user_id = ?').bind(user.id),
    ]);

    const ipAddress = c.req.header('cf-connecting-ip') || c.req.header('x-forwarded-for') || null;
    await recordSecurityEvent(c.env.DB, {
      userId: user.id,
      eventType: 'account_deleted_by_user',
      ipAddress,
      deviceInfo: c.req.header('x-device-id') || c.req.header('user-agent') || null,
      details: { ...(reason ? { reason } : {}) },
    });

    if (phoneBeforeAnonymization) {
      const sms = resolveSmsProvider(c.env, c.get('requestId'), options.smsProvider);
      await sms.send({
        to: phoneBeforeAnonymization,
        body: 'NRISA : la suppression de votre compte a bien été effectuée et toutes vos sessions ont été déconnectées.',
        purpose: 'notification',
      });
    }

    return c.json({
      ok: true,
      deletedAt: nowIso,
      message: 'Votre compte a été supprimé et anonymisé avec succès.',
    });
  });

  return routes;
}
