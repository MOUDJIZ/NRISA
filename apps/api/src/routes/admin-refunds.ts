import { Hono } from 'hono';
import type { AppContext } from '../types/env';
import { parseBoundedInt } from '../lib/admin-audit';
import { AppError } from '../lib/errors';
import type { SmsProvider } from '../lib/sms';
import {
  issueWalletRefund,
  listAdminRefunds,
  parseRefundSourceType,
} from '../lib/wallet-refunds';
import {
  requireAdminAuth,
  requireAdminPermission,
  requireRecentAdminReauth,
} from '../middleware/auth';

export interface AdminRefundsRoutesOptions {
  smsProvider?: SmsProvider;
}

export function createAdminRefundsRoutes(options: AdminRefundsRoutesOptions = {}) {
  const routes = new Hono<AppContext>();

  routes.use('*', requireAdminAuth, requireAdminPermission('finance:refunds'));

  routes.get('/', async (c) => {
    const sourceType = parseRefundSourceType(c.req.query('sourceType'), false);
    const rawUserId = c.req.query('userId')?.trim();
    const userId = rawUserId && rawUserId.length > 0 ? rawUserId : undefined;
    const limit = parseBoundedInt(c.req.query('limit'), 20, 1, 100);
    const offset = parseBoundedInt(c.req.query('offset'), 0, 0, 10_000);

    const result = await listAdminRefunds(c.env, { sourceType, userId, limit, offset });
    return c.json(result);
  });

  routes.post('/', requireRecentAdminReauth(), async (c) => {
    const adminUser = c.get('adminUser')!;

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
    const userId = typeof body.userId === 'string' ? body.userId : '';
    const amount = body.amount;
    const sourceType = parseRefundSourceType(
      typeof body.sourceType === 'string' ? body.sourceType : undefined,
      true,
    )!;
    const sourceId = typeof body.sourceId === 'string' ? body.sourceId : '';
    const reason = typeof body.reason === 'string' ? body.reason : '';
    const originalLedgerEntryId =
      typeof body.originalLedgerEntryId === 'string' && body.originalLedgerEntryId.trim() !== ''
        ? body.originalLedgerEntryId.trim()
        : null;

    if (typeof amount !== 'number' || !Number.isSafeInteger(amount) || amount <= 0) {
      throw new AppError(
        400,
        'VALIDATION_ERROR',
        'Le montant du remboursement doit être un entier strictement positif.',
      );
    }

    const idempotencyKey =
      c.req.header('idempotency-key')?.trim() ||
      (typeof body.idempotencyKey === 'string' ? body.idempotencyKey.trim() : '');
    const ipAddress = c.req.header('cf-connecting-ip') || c.req.header('x-forwarded-for') || null;

    const result = await issueWalletRefund(c.env, {
      userId,
      amount,
      sourceType,
      sourceId,
      reason,
      originalLedgerEntryId,
      issuedBy: adminUser.id,
      idempotencyKey: idempotencyKey || undefined,
      ipAddress,
      deviceInfo: c.req.header('user-agent') || null,
      smsProvider: options.smsProvider,
    });

    return c.json(result, result.duplicate ? 200 : 201);
  });

  return routes;
}
