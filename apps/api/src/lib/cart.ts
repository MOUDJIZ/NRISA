import type { EnvBindings } from '../types/env';
import {
  computeHaversineDistanceKm,
  estimateDeliveryFee,
  getCountryMapDefaults,
  type MapCoordinates,
} from './delivery-addresses';
import { AppError } from './errors';
import { computeWalletBalance, ensureUserWallet } from './ledger';
import {
  createAndPayPhysicalOrder,
  MAX_ORDER_QUANTITY,
  type CreateOrderResult,
  type OrderPaymentMethod,
} from './orders';
import {
  assertNoCardDataInPayload,
  calculateTopupFee,
  type PaymentAggregator,
} from './payment-aggregator';
import { getSetting } from './settings';
import type { SmsProvider } from './sms';

const VALID_DOCUMENT_ID_REGEX = /^[a-zA-Z0-9_-]{1,80}$/;

export interface CartItemDto {
  id: string;
  documentId: string;
  title: string;
  sellerId: string;
  sellerName: string;
  categoryName: string;
  hasCover: boolean;
  coverUrl: string | null;
  unitPrice: number;
  currency: string;
  countryCode: string;
  quantity: number;
  lineSubtotal: number;
  estimatedLineDeliveryFee: number;
  stockQuantity: number;
  available: boolean;
  unavailableReason: string | null;
  updatedAt: string;
}

export interface CartPaymentMethodOption {
  method: OrderPaymentMethod;
  enabled: boolean;
  feePercent: number;
  feeAmount: number;
  totalCharged: number;
}

export interface CartSummaryDto {
  distinctDocumentsCount: number;
  totalQuantity: number;
  availableItemsCount: number;
  hasUnavailableItems: boolean;
  subtotalAmount: number;
  estimatedDeliveryFee: number;
  deliveryFeeEstimatedWithoutAddress: boolean;
  estimatedTotalAmount: number;
  currency: string;
}

export interface CartViewDto {
  items: CartItemDto[];
  summary: CartSummaryDto;
  paymentMethods: CartPaymentMethodOption[];
  deliveryAddressId: string | null;
}

export interface CartCheckoutResultDto {
  orders: CreateOrderResult[];
  paidCount: number;
  pendingPaymentCount: number;
  subtotalAmount: number;
  deliveryFeeAmount: number;
  totalCharged: number;
  currency: string;
  cart: CartViewDto;
}

interface CartJoinedRow {
  cart_item_id: string;
  document_id: string;
  quantity: number;
  cart_updated_at: string;
  title: string;
  seller_id: string;
  seller_name: string | null;
  seller_status: string | null;
  category: string;
  category_name: string | null;
  doc_type: string;
  price_amount: number;
  currency: string;
  country_code: string;
  cover_r2_key: string | null;
  stock_quantity: number;
  validation_status: string;
  accept_physical_orders: number | null;
  vacation_mode: number | null;
  vacation_message: string | null;
}

interface SavedAddressRow {
  id: string;
  country_code: string;
  latitude: number;
  longitude: number;
}

function assertValidDocumentId(documentId: string): string {
  const clean = documentId.trim();
  if (!VALID_DOCUMENT_ID_REGEX.test(clean)) {
    throw new AppError(400, 'VALIDATION_ERROR', 'Identifiant de document invalide.');
  }
  return clean;
}

function validateUpsertCartPayload(raw: unknown): { quantity: number } {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new AppError(400, 'VALIDATION_ERROR', 'Corps de requête invalide.');
  }
  const body = raw as Record<string, unknown>;
  for (const key of Object.keys(body)) {
    if (key !== 'quantity') {
      throw new AppError(400, 'VALIDATION_ERROR', `Champ inattendu : ${key}.`);
    }
  }
  const qty = body.quantity;
  if (typeof qty !== 'number' || !Number.isInteger(qty) || qty < 1 || qty > MAX_ORDER_QUANTITY) {
    throw new AppError(
      400,
      'VALIDATION_ERROR',
      `La quantité doit être un entier compris entre 1 et ${MAX_ORDER_QUANTITY}.`,
    );
  }
  return { quantity: qty };
}

async function resolveBuyerAddressCoords(
  env: EnvBindings,
  userId: string,
  requestedAddressId?: string | null,
): Promise<SavedAddressRow | null> {
  if (requestedAddressId && requestedAddressId.trim().length > 0) {
    const row = await env.DB.prepare(
      `SELECT id, country_code, latitude, longitude
       FROM delivery_addresses
       WHERE id = ? AND user_id = ?
       LIMIT 1`,
    )
      .bind(requestedAddressId.trim(), userId)
      .first<SavedAddressRow>();

    if (!row) {
      throw new AppError(404, 'ADDRESS_NOT_FOUND', 'Adresse de livraison introuvable.');
    }
    return row;
  }

  const defaultAddr = await env.DB.prepare(
    `SELECT id, country_code, latitude, longitude
     FROM delivery_addresses
     WHERE user_id = ?
     ORDER BY is_default DESC, updated_at DESC
     LIMIT 1`,
  )
    .bind(userId)
    .first<SavedAddressRow>();

  return defaultAddr ?? null;
}

async function resolveSellerPickupCoords(
  env: EnvBindings,
  sellerId: string,
  countryCode: string,
): Promise<MapCoordinates> {
  const row = await env.DB.prepare(
    `SELECT latitude, longitude
     FROM delivery_addresses
     WHERE user_id = ?
     ORDER BY is_default DESC, updated_at DESC
     LIMIT 1`,
  )
    .bind(sellerId)
    .first<{ latitude: number; longitude: number }>();

  if (row && Number.isFinite(row.latitude) && Number.isFinite(row.longitude)) {
    return { latitude: row.latitude, longitude: row.longitude };
  }
  return getCountryMapDefaults(countryCode).center;
}

export async function getUserCart(
  env: EnvBindings,
  userId: string,
  options: { deliveryAddressId?: string | null } = {},
): Promise<CartViewDto> {
  const [salesRules, deliveryRules, paymentMethodsMap, buyerAddress, rowsRes] = await Promise.all([
    getSetting(env, 'sales.rules'),
    getSetting(env, 'delivery.rules'),
    getSetting(env, 'payments.methods'),
    resolveBuyerAddressCoords(env, userId, options.deliveryAddressId),
    env.DB.prepare(
      `SELECT
         ci.id AS cart_item_id,
         ci.document_id,
         ci.quantity,
         ci.updated_at AS cart_updated_at,
         d.title,
         d.seller_id,
         u.full_name AS seller_name,
         u.status AS seller_status,
         d.category,
         c.name AS category_name,
         d.doc_type,
         d.price_amount,
         d.currency,
         d.country_code,
         d.cover_r2_key,
         d.stock_quantity,
         d.validation_status,
         ss.accept_physical_orders,
         ss.vacation_mode,
         ss.vacation_message
       FROM cart_items ci
       INNER JOIN documents d ON d.id = ci.document_id
       LEFT JOIN users u ON u.id = d.seller_id
       LEFT JOIN categories c ON (c.id = d.category_id OR (d.category_id IS NULL AND c.slug = d.category))
       LEFT JOIN seller_settings ss ON ss.user_id = d.seller_id
       WHERE ci.user_id = ?
       ORDER BY ci.updated_at DESC, ci.rowid DESC`,
    )
      .bind(userId)
      .all<CartJoinedRow>(),
  ]);

  const sellerCoordsCache = new Map<string, MapCoordinates>();
  const items: CartItemDto[] = [];

  let totalQuantity = 0;
  let availableItemsCount = 0;
  let hasUnavailableItems = false;
  let subtotalAmount = 0;
  let estimatedDeliveryFee = 0;
  let currency = env.DEFAULT_CURRENCY || 'XOF';
  let countryCode = buyerAddress?.country_code?.toUpperCase() || env.DEFAULT_COUNTRY || 'BF';

  for (const row of rowsRes.results) {
    if (items.length === 0) {
      currency = row.currency || currency;
      if (!buyerAddress) {
        countryCode = row.country_code?.toUpperCase() || countryCode;
      }
    }

    let unavailableReason: string | null = null;
    if (!salesRules.allowPhysical) {
      unavailableReason = 'La vente de documents physiques est temporairement désactivée.';
    } else if (row.doc_type !== 'physical') {
      unavailableReason = 'Document numérique (accessible par abonnement).';
    } else if (row.validation_status !== 'approved' || row.seller_status !== 'active') {
      unavailableReason = 'Ce document n’est plus disponible.';
    } else if (row.seller_id === userId) {
      unavailableReason = 'Vous ne pouvez pas commander votre propre document.';
    } else if (row.vacation_mode === 1) {
      unavailableReason = row.vacation_message || 'Ce vendeur est temporairement en pause.';
    } else if (row.accept_physical_orders === 0) {
      unavailableReason = 'Ce vendeur n’accepte plus les commandes physiques.';
    } else if (row.stock_quantity <= 0) {
      unavailableReason = 'En rupture de stock.';
    } else if (row.stock_quantity < row.quantity) {
      unavailableReason = `Stock insuffisant (${row.stock_quantity} disponible(s)).`;
    }

    const available = unavailableReason === null;
    const unitPrice = Math.max(0, Math.trunc(row.price_amount));
    const lineSubtotal = unitPrice * row.quantity;

    let estimatedLineDeliveryFee = 0;
    if (available) {
      if (buyerAddress) {
        let pickup = sellerCoordsCache.get(row.seller_id);
        if (!pickup) {
          pickup = await resolveSellerPickupCoords(env, row.seller_id, row.country_code);
          sellerCoordsCache.set(row.seller_id, pickup);
        }
        const distanceKm = computeHaversineDistanceKm(pickup, {
          latitude: buyerAddress.latitude,
          longitude: buyerAddress.longitude,
        });
        estimatedLineDeliveryFee = estimateDeliveryFee({
          distanceKm,
          rules: deliveryRules,
        }).feeAmount;
      } else {
        estimatedLineDeliveryFee =
          deliveryRules.pricingMode === 'flat'
            ? deliveryRules.flatFeeXof
            : deliveryRules.baseFeeXof;
      }

      availableItemsCount += 1;
      subtotalAmount += lineSubtotal;
      estimatedDeliveryFee += estimatedLineDeliveryFee;
    } else {
      hasUnavailableItems = true;
    }

    totalQuantity += row.quantity;

    items.push({
      id: row.cart_item_id,
      documentId: row.document_id,
      title: row.title,
      sellerId: row.seller_id,
      sellerName: row.seller_name ?? 'Vendeur NRISA',
      categoryName: row.category_name ?? row.category,
      hasCover: Boolean(row.cover_r2_key),
      coverUrl: row.cover_r2_key ? `/v1/catalog/documents/${row.document_id}/cover` : null,
      unitPrice,
      currency: row.currency,
      countryCode: row.country_code,
      quantity: row.quantity,
      lineSubtotal,
      estimatedLineDeliveryFee,
      stockQuantity: row.stock_quantity,
      available,
      unavailableReason,
      updatedAt: row.cart_updated_at,
    });
  }

  const estimatedTotalAmount = subtotalAmount + estimatedDeliveryFee;
  const countryMethods = paymentMethodsMap[countryCode] ?? paymentMethodsMap.BF;

  const paymentMethods: CartPaymentMethodOption[] = (
    ['wallet', 'mobile_money', 'card'] as const
  ).map((method) => {
    const cfg = countryMethods?.[method];
    const enabled = Boolean(cfg?.enabled);
    const feePercent = method === 'wallet' ? 0 : (cfg?.feePercent ?? 0);
    const { feeAmount, totalCharged } = calculateTopupFee(estimatedTotalAmount, feePercent);
    return {
      method,
      enabled,
      feePercent,
      feeAmount,
      totalCharged,
    };
  });

  return {
    items,
    summary: {
      distinctDocumentsCount: items.length,
      totalQuantity,
      availableItemsCount,
      hasUnavailableItems,
      subtotalAmount,
      estimatedDeliveryFee,
      deliveryFeeEstimatedWithoutAddress: items.length > 0 && !buyerAddress,
      estimatedTotalAmount,
      currency,
    },
    paymentMethods,
    deliveryAddressId: buyerAddress?.id ?? null,
  };
}

export async function upsertCartItem(
  env: EnvBindings,
  userId: string,
  documentId: string,
  rawBody: unknown,
): Promise<CartViewDto> {
  const cleanId = assertValidDocumentId(documentId);
  const { quantity } = validateUpsertCartPayload(rawBody);

  const salesRules = await getSetting(env, 'sales.rules');
  if (!salesRules.allowPhysical) {
    throw new AppError(
      403,
      'PHYSICAL_SALES_DISABLED',
      'La vente de documents physiques est temporairement désactivée.',
    );
  }

  const doc = await env.DB.prepare(
    `SELECT
       d.id,
       d.seller_id,
       d.doc_type,
       d.stock_quantity,
       d.validation_status,
       u.status AS seller_status,
       ss.accept_physical_orders,
       ss.vacation_mode,
       ss.vacation_message
     FROM documents d
     INNER JOIN users u ON u.id = d.seller_id
     LEFT JOIN seller_settings ss ON ss.user_id = d.seller_id
     WHERE d.id = ?
     LIMIT 1`,
  )
    .bind(cleanId)
    .first<{
      id: string;
      seller_id: string;
      doc_type: string;
      stock_quantity: number;
      validation_status: string;
      seller_status: string;
      accept_physical_orders: number | null;
      vacation_mode: number | null;
      vacation_message: string | null;
    }>();

  if (!doc || doc.validation_status !== 'approved' || doc.seller_status !== 'active') {
    throw new AppError(404, 'DOCUMENT_NOT_FOUND', 'Document introuvable ou indisponible.');
  }

  if (doc.doc_type !== 'physical') {
    throw new AppError(
      400,
      'DOCUMENT_NOT_PHYSICAL',
      'Ce document est numérique : il est accessible par abonnement dans le lecteur sécurisé et ne passe pas par le panier.',
    );
  }

  if (doc.seller_id === userId) {
    throw new AppError(
      400,
      'SELF_ORDER_NOT_ALLOWED',
      'Vous ne pouvez pas ajouter votre propre document au panier.',
    );
  }

  if (doc.vacation_mode === 1) {
    throw new AppError(
      409,
      'SELLER_ON_VACATION',
      doc.vacation_message ||
        'Ce vendeur est temporairement en pause et n’accepte pas de commandes physiques.',
    );
  }

  if (doc.accept_physical_orders === 0) {
    throw new AppError(
      409,
      'SELLER_PHYSICAL_PAUSED',
      'Ce vendeur a temporairement désactivé les commandes physiques.',
    );
  }

  if (doc.stock_quantity < quantity) {
    throw new AppError(
      409,
      'INSUFFICIENT_STOCK',
      doc.stock_quantity === 0
        ? 'Ce document physique est actuellement en rupture de stock.'
        : `Stock insuffisant : seulement ${doc.stock_quantity} exemplaire(s) disponible(s).`,
    );
  }

  const cartItemId = `crt_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`;
  await env.DB.prepare(
    `INSERT INTO cart_items (id, user_id, document_id, quantity, created_at, updated_at)
     VALUES (?, ?, ?, ?, datetime('now'), datetime('now'))
     ON CONFLICT(user_id, document_id) DO UPDATE SET
       quantity = excluded.quantity,
       updated_at = datetime('now')`,
  )
    .bind(cartItemId, userId, doc.id, quantity)
    .run();

  return getUserCart(env, userId);
}

export async function removeCartItem(
  env: EnvBindings,
  userId: string,
  documentId: string,
): Promise<CartViewDto> {
  const cleanId = assertValidDocumentId(documentId);
  await env.DB.prepare('DELETE FROM cart_items WHERE user_id = ? AND document_id = ?')
    .bind(userId, cleanId)
    .run();
  return getUserCart(env, userId);
}

export async function clearUserCart(env: EnvBindings, userId: string): Promise<CartViewDto> {
  await env.DB.prepare('DELETE FROM cart_items WHERE user_id = ?').bind(userId).run();
  return getUserCart(env, userId);
}

export async function checkoutUserCart(
  env: EnvBindings,
  params: {
    userId: string;
    rawBody: Record<string, unknown>;
    headerIdempotencyKey?: string | null;
    ipAddress: string | null;
    deviceInfo: string | null;
    requestId: string;
    paymentAggregator?: PaymentAggregator;
    smsProvider?: SmsProvider;
  },
): Promise<CartCheckoutResultDto> {
  assertNoCardDataInPayload(params.rawBody);

  const paymentMethodRaw =
    typeof params.rawBody.paymentMethod === 'string'
      ? params.rawBody.paymentMethod.trim().toLowerCase()
      : '';
  if (
    paymentMethodRaw !== 'wallet' &&
    paymentMethodRaw !== 'mobile_money' &&
    paymentMethodRaw !== 'card'
  ) {
    throw new AppError(
      400,
      'VALIDATION_ERROR',
      'Moyen de paiement invalide (wallet, mobile_money ou card).',
    );
  }
  const paymentMethod = paymentMethodRaw as OrderPaymentMethod;

  const requestedAddressId =
    typeof params.rawBody.deliveryAddressId === 'string' &&
    params.rawBody.deliveryAddressId.trim().length > 0
      ? params.rawBody.deliveryAddressId.trim()
      : null;

  const cart = await getUserCart(env, params.userId, {
    deliveryAddressId: requestedAddressId,
  });

  if (cart.items.length === 0) {
    throw new AppError(400, 'CART_EMPTY', 'Votre panier est vide.');
  }

  const unavailable = cart.items.find((item) => !item.available);
  if (unavailable) {
    throw new AppError(
      409,
      'CART_ITEM_UNAVAILABLE',
      `« ${unavailable.title} » n'est plus commandable : ${unavailable.unavailableReason ?? 'indisponible'}`,
    );
  }

  // Pré-vérifier le solde global du portefeuille avant de créer plusieurs commandes
  if (paymentMethod === 'wallet') {
    const wallet = await ensureUserWallet(env, params.userId);
    const { balance } = await computeWalletBalance(env.DB, wallet.id);
    if (balance < cart.summary.estimatedTotalAmount) {
      throw new AppError(
        409,
        'INSUFFICIENT_BALANCE',
        `Solde portefeuille insuffisant (${balance} ${cart.summary.currency} disponibles pour ${cart.summary.estimatedTotalAmount} ${cart.summary.currency}).`,
      );
    }
  }

  const rawIdem =
    (typeof params.headerIdempotencyKey === 'string' && params.headerIdempotencyKey.trim()) ||
    (typeof params.rawBody.idempotencyKey === 'string' && params.rawBody.idempotencyKey.trim()) ||
    `cart_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`;

  const orders: CreateOrderResult[] = [];
  let paidCount = 0;
  let pendingPaymentCount = 0;
  let subtotalAmount = 0;
  let deliveryFeeAmount = 0;
  let totalCharged = 0;

  for (const item of cart.items) {
    const itemIdemKey = `${rawIdem.slice(0, 48)}:${item.documentId.slice(0, 24)}`;
    const orderResult = await createAndPayPhysicalOrder(env, {
      userId: params.userId,
      rawBody: {
        ...params.rawBody,
        documentId: item.documentId,
        quantity: item.quantity,
        paymentMethod,
        ...(requestedAddressId ? { deliveryAddressId: requestedAddressId } : {}),
      },
      headerIdempotencyKey: itemIdemKey,
      ipAddress: params.ipAddress,
      deviceInfo: params.deviceInfo,
      requestId: params.requestId,
      paymentAggregator: params.paymentAggregator,
      smsProvider: params.smsProvider,
    });

    orders.push(orderResult);
    if (orderResult.paid) {
      paidCount += 1;
    } else {
      pendingPaymentCount += 1;
    }
    subtotalAmount += orderResult.order.subtotalAmount;
    deliveryFeeAmount += orderResult.order.deliveryFee;
    totalCharged += orderResult.order.totalCharged;

    // Retirer l'article du panier une fois sa commande créée
    await env.DB.prepare('DELETE FROM cart_items WHERE user_id = ? AND document_id = ?')
      .bind(params.userId, item.documentId)
      .run();
  }

  const remainingCart = await getUserCart(env, params.userId, {
    deliveryAddressId: requestedAddressId,
  });

  return {
    orders,
    paidCount,
    pendingPaymentCount,
    subtotalAmount,
    deliveryFeeAmount,
    totalCharged,
    currency: cart.summary.currency,
    cart: remainingCart,
  };
}
