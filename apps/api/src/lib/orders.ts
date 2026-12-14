import type { EnvBindings } from '../types/env';
import { sha256Hex } from './crypto';
import {
  computeHaversineDistanceKm,
  estimateDeliveryFee,
  getCountryMapDefaults,
  validateCoordinates,
  type MapCoordinates,
} from './delivery-addresses';
import { AppError } from './errors';
import { appendLedgerEntry, ensureUserWallet } from './ledger';
import {
  buildClientTrackingSteps,
  listOrderStatusEvents,
  recordDocumentStockMovement,
  recordOrderStatusEvent,
  type OrderStatusEventDto,
  type OrderTrackingStepDto,
} from './order-lifecycle';
import {
  assertNoCardDataInPayload,
  calculateTopupFee,
  type PaymentAggregator,
  type TopupPaymentMethod,
} from './payment-aggregator';
import { resolveActivePaymentAggregator } from './payment-providers';
import { recordSecurityEvent } from './security-alerts';
import {
  getSetting,
  resolvePhysicalCommissionPercent,
  type CommissionsRatesSetting,
  type DeliveryRulesSetting,
} from './settings';
import type { SmsProvider } from './sms';
import { decryptTotpSecret, encryptTotpSecret } from './totp';
import { executeProtectedWalletDebit } from './wallet-security';

export type OrderPaymentMethod = 'wallet' | 'mobile_money' | 'card';
export type OrderStatus =
  | 'pending_payment'
  | 'paid'
  | 'awaiting_courier'
  | 'courier_assigned'
  | 'picked_up'
  | 'in_transit'
  | 'delivered'
  | 'cancelled'
  | 'disputed';

export const MAX_ORDER_QUANTITY = 20;

export interface ComputedOrderPricing {
  unitPrice: number;
  quantity: number;
  subtotalAmount: number;
  distanceKm: number;
  pricingMode: DeliveryRulesSetting['pricingMode'];
  withinSearchRadius: boolean;
  deliveryFee: number;
  commissionPercent: number;
  commissionAmount: number;
  sellerNetAmount: number;
  courierPayoutAmount: number;
  orderTotalAmount: number;
  paymentFeePercent: number;
  paymentFeeAmount: number;
  totalCharged: number;
}

export interface PhysicalOrderDto {
  id: string;
  buyerId: string;
  sellerId: string;
  documentId: string;
  documentTitle: string;
  sellerName: string;
  quantity: number;
  unitPrice: number;
  subtotalAmount: number;
  deliveryFee: number;
  commissionAmount: number;
  totalAmount: number;
  paymentMethod: OrderPaymentMethod;
  paymentFeeAmount: number;
  totalCharged: number;
  currency: string;
  deliveryAddressId: string | null;
  deliveryAddress: string;
  deliveryCity: string | null;
  deliveryLandmark: string | null;
  deliveryInstructions: string | null;
  recipientName: string | null;
  recipientPhone: string | null;
  deliveryLat: number | null;
  deliveryLng: number | null;
  distanceKm: number | null;
  pricingMode: string | null;
  status: OrderStatus;
  handoffCode: string | null;
  ledgerEntryId: string | null;
  paymentTransactionId: string | null;
  paidAt: string | null;
  createdAt: string;
  updatedAt: string;
}

interface PhysicalDocumentRow {
  id: string;
  seller_id: string;
  seller_name: string | null;
  title: string;
  category: string;
  doc_type: string;
  price_amount: number;
  currency: string;
  country_code: string;
  stock_quantity: number;
  validation_status: string;
}

interface SavedAddressRow {
  id: string;
  user_id: string;
  recipient_name: string;
  recipient_phone: string;
  address_line: string;
  landmark: string | null;
  city: string;
  country_code: string;
  latitude: number;
  longitude: number;
  instructions: string | null;
}

interface OrderJoinedRow {
  id: string;
  buyer_id: string;
  seller_id: string;
  document_id: string;
  document_title: string | null;
  seller_name: string | null;
  quantity: number;
  unit_price: number;
  subtotal_amount: number;
  delivery_fee: number;
  commission_amount: number;
  total_amount: number;
  currency: string;
  delivery_address_id: string | null;
  delivery_address: string;
  delivery_city: string | null;
  delivery_landmark: string | null;
  delivery_instructions: string | null;
  recipient_name: string | null;
  recipient_phone: string | null;
  delivery_lat: number | null;
  delivery_lng: number | null;
  distance_km: number | null;
  pricing_mode: string | null;
  payment_method: string;
  payment_fee_amount: number;
  ledger_entry_id: string | null;
  payment_transaction_id: string | null;
  handoff_code_enc: string | null;
  status: OrderStatus;
  paid_at: string | null;
  created_at: string;
  updated_at: string;
}

interface ResolvedOrderDestination {
  deliveryAddressId: string | null;
  recipientName: string;
  recipientPhone: string;
  addressLine: string;
  landmark: string | null;
  city: string;
  countryCode: string;
  latitude: number;
  longitude: number;
  instructions: string | null;
}

function resolveHandoffEncryptionKey(env: EnvBindings): string {
  const candidate =
    env.DOCS_ENCRYPTION_SECRET || env.ADMIN_TOTP_SECRET || env.JWT_ACCESS_SECRET || '';
  if (candidate.length >= 16) {
    return candidate;
  }
  if (env.ENVIRONMENT === 'development') {
    return 'dev-only-nrisa-handoff-encryption-key-32chars';
  }
  throw new AppError(
    500,
    'SERVER_MISCONFIGURED',
    'Configuration de chiffrement des codes de remise manquante.',
  );
}

function generateFourDigitHandoffCode(): string {
  const arr = new Uint32Array(1);
  crypto.getRandomValues(arr);
  const num = 1000 + (arr[0]! % 9000);
  return String(num);
}

function normalizePhone(raw: unknown, fieldLabel = 'Le numéro de téléphone'): string {
  if (typeof raw !== 'string') {
    throw new AppError(400, 'VALIDATION_ERROR', `${fieldLabel} est obligatoire.`);
  }
  const compact = raw.trim().replace(/[\s\-().]/g, '');
  if (!/^\+?[0-9]{8,15}$/.test(compact)) {
    throw new AppError(400, 'VALIDATION_ERROR', `${fieldLabel} est invalide (8 à 15 chiffres).`);
  }
  return compact;
}

function parseQuantity(raw: unknown): number {
  const num = raw === undefined || raw === null ? 1 : Number(raw);
  if (!Number.isInteger(num) || num < 1 || num > MAX_ORDER_QUANTITY) {
    throw new AppError(
      400,
      'VALIDATION_ERROR',
      `La quantité doit être un entier compris entre 1 et ${MAX_ORDER_QUANTITY}.`,
    );
  }
  return num;
}

/**
 * Calcul pur et déterministe du prix d'une commande physique, des frais de livraison,
 * de la commission plateforme et des frais du moyen de paiement.
 */
export function computePhysicalOrderPricing(params: {
  unitPrice: number;
  quantity: number;
  distanceKm: number;
  deliveryRules: DeliveryRulesSetting;
  commissions: CommissionsRatesSetting;
  paymentFeePercent: number;
  sellerId?: string;
  category?: string;
}): ComputedOrderPricing {
  const unitPrice = Math.max(0, Math.trunc(params.unitPrice));
  const quantity = Math.max(1, Math.trunc(params.quantity));
  const subtotalAmount = unitPrice * quantity;

  const delivery = estimateDeliveryFee({
    distanceKm: params.distanceKm,
    rules: params.deliveryRules,
  });

  const commissionPercent = resolvePhysicalCommissionPercent(params.commissions, {
    sellerId: params.sellerId,
    category: params.category,
  });
  const commissionAmount = Math.min(
    subtotalAmount,
    Math.round((subtotalAmount * commissionPercent) / 100),
  );
  const sellerNetAmount = Math.max(0, subtotalAmount - commissionAmount);

  const courierSharePercent = Math.min(
    100,
    Math.max(0, Number(params.deliveryRules.courierSharePercent) || 0),
  );
  const courierPayoutAmount = Math.min(
    delivery.feeAmount,
    Math.round((delivery.feeAmount * courierSharePercent) / 100),
  );

  const orderTotalAmount = subtotalAmount + delivery.feeAmount;
  const paymentFeePercent = Math.min(100, Math.max(0, Number(params.paymentFeePercent) || 0));
  const { feeAmount: paymentFeeAmount, totalCharged } = calculateTopupFee(
    orderTotalAmount,
    paymentFeePercent,
  );

  return {
    unitPrice,
    quantity,
    subtotalAmount,
    distanceKm: delivery.distanceKm,
    pricingMode: delivery.pricingMode,
    withinSearchRadius: delivery.withinSearchRadius,
    deliveryFee: delivery.feeAmount,
    commissionPercent,
    commissionAmount,
    sellerNetAmount,
    courierPayoutAmount,
    orderTotalAmount,
    paymentFeePercent,
    paymentFeeAmount,
    totalCharged,
  };
}

async function loadOrderablePhysicalDocument(
  env: EnvBindings,
  documentId: string,
  buyerId: string,
  quantity: number,
): Promise<PhysicalDocumentRow> {
  const salesRules = await getSetting(env, 'sales.rules');
  if (!salesRules.allowPhysical) {
    throw new AppError(
      403,
      'PHYSICAL_SALES_DISABLED',
      'La vente de documents physiques est temporairement désactivée.',
    );
  }

  const cleanId = documentId.trim();
  if (cleanId.length < 3 || cleanId.length > 80) {
    throw new AppError(400, 'VALIDATION_ERROR', 'Identifiant de document invalide.');
  }

  const doc = await env.DB.prepare(
    `SELECT
       d.id,
       d.seller_id,
       u.full_name AS seller_name,
       d.title,
       d.category,
       d.doc_type,
       d.price_amount,
       d.currency,
       d.country_code,
       d.stock_quantity,
       d.validation_status
     FROM documents d
     LEFT JOIN users u ON u.id = d.seller_id
     WHERE d.id = ?
     LIMIT 1`,
  )
    .bind(cleanId)
    .first<PhysicalDocumentRow>();

  if (!doc) {
    throw new AppError(404, 'DOCUMENT_NOT_FOUND', 'Document introuvable.');
  }
  if (doc.doc_type !== 'physical') {
    throw new AppError(
      400,
      'DOCUMENT_NOT_PHYSICAL',
      'Ce document est numérique : il est accessible par abonnement et non par livraison physique.',
    );
  }
  if (doc.validation_status !== 'approved') {
    throw new AppError(
      403,
      'DOCUMENT_NOT_AVAILABLE',
      'Ce document physique n’est plus disponible à la commande.',
    );
  }
  if (doc.seller_id === buyerId) {
    throw new AppError(
      400,
      'SELF_ORDER_NOT_ALLOWED',
      'Vous ne pouvez pas commander votre propre document.',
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

  const sellerPrefs = await env.DB.prepare(
    `SELECT accept_physical_orders, vacation_mode, vacation_message
     FROM seller_settings
     WHERE user_id = ?
     LIMIT 1`,
  )
    .bind(doc.seller_id)
    .first<{
      accept_physical_orders: number;
      vacation_mode: number;
      vacation_message: string | null;
    }>();

  if (sellerPrefs) {
    if (sellerPrefs.vacation_mode === 1) {
      throw new AppError(
        409,
        'SELLER_ON_VACATION',
        sellerPrefs.vacation_message ||
          'Ce vendeur est temporairement en pause et n’accepte pas de nouvelles commandes physiques pour le moment.',
      );
    }
    if (sellerPrefs.accept_physical_orders === 0) {
      throw new AppError(
        409,
        'SELLER_PHYSICAL_PAUSED',
        'Ce vendeur a temporairement désactivé les commandes physiques.',
      );
    }
  }

  return doc;
}

async function resolveOrderDestination(
  env: EnvBindings,
  userId: string,
  rawBody: Record<string, unknown>,
  fallbackCountryCode: string,
): Promise<ResolvedOrderDestination> {
  const deliveryAddressId =
    typeof rawBody.deliveryAddressId === 'string' && rawBody.deliveryAddressId.trim().length > 0
      ? rawBody.deliveryAddressId.trim()
      : null;

  if (deliveryAddressId) {
    const saved = await env.DB.prepare(
      `SELECT * FROM delivery_addresses
       WHERE id = ? AND user_id = ?
       LIMIT 1`,
    )
      .bind(deliveryAddressId, userId)
      .first<SavedAddressRow>();

    if (!saved) {
      throw new AppError(404, 'ADDRESS_NOT_FOUND', 'Adresse de livraison introuvable.');
    }

    return {
      deliveryAddressId: saved.id,
      recipientName: saved.recipient_name,
      recipientPhone: saved.recipient_phone,
      addressLine: saved.address_line,
      landmark: saved.landmark,
      city: saved.city,
      countryCode: saved.country_code,
      latitude: saved.latitude,
      longitude: saved.longitude,
      instructions: saved.instructions,
    };
  }

  const inline = (
    rawBody.deliveryAddress && typeof rawBody.deliveryAddress === 'object'
      ? rawBody.deliveryAddress
      : rawBody
  ) as Record<string, unknown>;

  const coords = validateCoordinates(inline.latitude, inline.longitude);
  const addressLine =
    typeof inline.addressLine === 'string' ? inline.addressLine.trim().replace(/\s+/g, ' ') : '';
  if (addressLine.length < 5 || addressLine.length > 220) {
    throw new AppError(
      400,
      'VALIDATION_ERROR',
      'L’adresse de livraison (ou deliveryAddressId) est obligatoire.',
    );
  }
  const city = typeof inline.city === 'string' ? inline.city.trim() : '';
  if (city.length < 2 || city.length > 80) {
    throw new AppError(400, 'VALIDATION_ERROR', 'La ville de livraison est obligatoire.');
  }

  const userRow = await env.DB.prepare(
    'SELECT full_name, phone FROM users WHERE id = ? LIMIT 1',
  )
    .bind(userId)
    .first<{ full_name: string | null; phone: string | null }>();

  const recipientName =
    typeof inline.recipientName === 'string' && inline.recipientName.trim().length >= 2
      ? inline.recipientName.trim()
      : (userRow?.full_name ?? 'Client NRISA');
  const recipientPhone = normalizePhone(
    inline.recipientPhone ?? userRow?.phone,
    'Le téléphone du destinataire',
  );
  const countryCode =
    typeof inline.countryCode === 'string' && inline.countryCode.trim().length > 0
      ? inline.countryCode.trim().toUpperCase()
      : fallbackCountryCode;

  return {
    deliveryAddressId: null,
    recipientName,
    recipientPhone,
    addressLine,
    landmark: typeof inline.landmark === 'string' && inline.landmark.trim() ? inline.landmark.trim() : null,
    city,
    countryCode,
    latitude: coords.latitude,
    longitude: coords.longitude,
    instructions:
      typeof inline.instructions === 'string' && inline.instructions.trim()
        ? inline.instructions.trim()
        : null,
  };
}

async function resolveSellerPickupCoordinates(
  env: EnvBindings,
  sellerId: string,
  countryCode: string,
): Promise<MapCoordinates> {
  const sellerAddr = await env.DB.prepare(
    `SELECT latitude, longitude
     FROM delivery_addresses
     WHERE user_id = ?
     ORDER BY is_default DESC, updated_at DESC
     LIMIT 1`,
  )
    .bind(sellerId)
    .first<{ latitude: number; longitude: number }>();

  if (sellerAddr && Number.isFinite(sellerAddr.latitude) && Number.isFinite(sellerAddr.longitude)) {
    return { latitude: sellerAddr.latitude, longitude: sellerAddr.longitude };
  }

  return getCountryMapDefaults(countryCode).center;
}

async function formatOrderRow(
  env: EnvBindings,
  row: OrderJoinedRow,
  includeHandoffCode: boolean,
): Promise<PhysicalOrderDto> {
  let handoffCode: string | null = null;
  if (
    includeHandoffCode &&
    row.handoff_code_enc &&
    row.status !== 'pending_payment' &&
    row.status !== 'cancelled'
  ) {
    try {
      handoffCode = await decryptTotpSecret(row.handoff_code_enc, resolveHandoffEncryptionKey(env));
    } catch {
      handoffCode = null;
    }
  }

  return {
    id: row.id,
    buyerId: row.buyer_id,
    sellerId: row.seller_id,
    documentId: row.document_id,
    documentTitle: row.document_title ?? 'Document physique',
    sellerName: row.seller_name ?? 'Vendeur NRISA',
    quantity: row.quantity,
    unitPrice: row.unit_price,
    subtotalAmount: row.subtotal_amount || row.unit_price * row.quantity,
    deliveryFee: row.delivery_fee,
    commissionAmount: row.commission_amount,
    totalAmount: row.total_amount,
    paymentMethod: (row.payment_method as OrderPaymentMethod) || 'wallet',
    paymentFeeAmount: row.payment_fee_amount ?? 0,
    totalCharged: row.total_amount + (row.payment_fee_amount ?? 0),
    currency: row.currency,
    deliveryAddressId: row.delivery_address_id,
    deliveryAddress: row.delivery_address,
    deliveryCity: row.delivery_city,
    deliveryLandmark: row.delivery_landmark,
    deliveryInstructions: row.delivery_instructions,
    recipientName: row.recipient_name,
    recipientPhone: row.recipient_phone,
    deliveryLat: row.delivery_lat,
    deliveryLng: row.delivery_lng,
    distanceKm: row.distance_km,
    pricingMode: row.pricing_mode,
    status: row.status,
    handoffCode,
    ledgerEntryId: row.ledger_entry_id,
    paymentTransactionId: row.payment_transaction_id,
    paidAt: row.paid_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

async function fetchJoinedOrderById(
  env: EnvBindings,
  orderId: string,
  includeHandoffCode: boolean,
): Promise<PhysicalOrderDto | null> {
  const row = await env.DB.prepare(
    `SELECT
       o.*,
       d.title AS document_title,
       u.full_name AS seller_name
     FROM orders o
     LEFT JOIN documents d ON d.id = o.document_id
     LEFT JOIN users u ON u.id = o.seller_id
     WHERE o.id = ?
     LIMIT 1`,
  )
    .bind(orderId)
    .first<OrderJoinedRow>();

  return row ? formatOrderRow(env, row, includeHandoffCode) : null;
}

export async function quotePhysicalOrder(
  env: EnvBindings,
  userId: string,
  rawBody: Record<string, unknown>,
) {
  const documentId = typeof rawBody.documentId === 'string' ? rawBody.documentId : '';
  const quantity = parseQuantity(rawBody.quantity);
  const doc = await loadOrderablePhysicalDocument(env, documentId, userId, quantity);
  const destination = await resolveOrderDestination(env, userId, rawBody, doc.country_code);
  const pickupCoords = await resolveSellerPickupCoordinates(env, doc.seller_id, doc.country_code);
  const distanceKm = computeHaversineDistanceKm(pickupCoords, {
    latitude: destination.latitude,
    longitude: destination.longitude,
  });

  const [deliveryRules, commissions, paymentMethodsMap] = await Promise.all([
    getSetting(env, 'delivery.rules'),
    getSetting(env, 'commissions.rates'),
    getSetting(env, 'payments.methods'),
  ]);

  const countryCode = destination.countryCode.toUpperCase();
  const countryMethods = paymentMethodsMap[countryCode] ?? paymentMethodsMap.BF;

  const basePricing = computePhysicalOrderPricing({
    unitPrice: doc.price_amount,
    quantity,
    distanceKm,
    deliveryRules,
    commissions,
    paymentFeePercent: 0,
    sellerId: doc.seller_id,
    category: doc.category,
  });

  const methods: Array<{
    method: OrderPaymentMethod;
    enabled: boolean;
    feePercent: number;
    feeAmount: number;
    totalCharged: number;
  }> = (['wallet', 'mobile_money', 'card'] as const).map((method) => {
    const cfg = countryMethods?.[method];
    const enabled = Boolean(cfg?.enabled);
    const feePercent = method === 'wallet' ? 0 : (cfg?.feePercent ?? 0);
    const { feeAmount, totalCharged } = calculateTopupFee(basePricing.orderTotalAmount, feePercent);
    return {
      method,
      enabled,
      feePercent,
      feeAmount,
      totalCharged,
    };
  });

  return {
    document: {
      id: doc.id,
      title: doc.title,
      sellerName: doc.seller_name ?? 'Vendeur NRISA',
      unitPrice: doc.price_amount,
      currency: doc.currency,
      stockQuantity: doc.stock_quantity,
    },
    destination,
    pricing: basePricing,
    currency: doc.currency,
    paymentMethods: methods,
  };
}

export interface CreateOrderResult {
  paid: boolean;
  idempotentReplay: boolean;
  order: PhysicalOrderDto;
  balanceAfter?: number;
  payment?: {
    transactionId: string;
    paymentMethod: TopupPaymentMethod;
    providerReference: string;
    amount: number;
    feeAmount: number;
    totalCharged: number;
    currency: string;
    status: string;
    checkoutUrl: string | null;
    instructions: string | null;
    expiresAt: string;
  };
}

export async function createAndPayPhysicalOrder(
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
): Promise<CreateOrderResult> {
  assertNoCardDataInPayload(params.rawBody);

  const rawIdem =
    (typeof params.headerIdempotencyKey === 'string' && params.headerIdempotencyKey.trim()) ||
    (typeof params.rawBody.idempotencyKey === 'string' && params.rawBody.idempotencyKey.trim()) ||
    null;
  const scopedKey = rawIdem ? `${params.userId}:${rawIdem.slice(0, 80)}` : null;

  if (scopedKey) {
    const existing = await env.DB.prepare(
      'SELECT id, payment_transaction_id, status FROM orders WHERE client_idempotency_key = ? LIMIT 1',
    )
      .bind(scopedKey)
      .first<{ id: string; payment_transaction_id: string | null; status: OrderStatus }>();

    if (existing) {
      const existingOrder = await fetchJoinedOrderById(env, existing.id, true);
      if (existingOrder) {
        return {
          paid: existingOrder.status !== 'pending_payment' && existingOrder.status !== 'cancelled',
          idempotentReplay: true,
          order: existingOrder,
        };
      }
    }
  }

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

  const documentId = typeof params.rawBody.documentId === 'string' ? params.rawBody.documentId : '';
  const quantity = parseQuantity(params.rawBody.quantity);
  const doc = await loadOrderablePhysicalDocument(env, documentId, params.userId, quantity);
  const destination = await resolveOrderDestination(env, params.userId, params.rawBody, doc.country_code);
  const pickupCoords = await resolveSellerPickupCoordinates(env, doc.seller_id, doc.country_code);
  const distanceKm = computeHaversineDistanceKm(pickupCoords, {
    latitude: destination.latitude,
    longitude: destination.longitude,
  });

  const [deliveryRules, commissions, paymentMethodsMap] = await Promise.all([
    getSetting(env, 'delivery.rules'),
    getSetting(env, 'commissions.rates'),
    getSetting(env, 'payments.methods'),
  ]);

  const countryCode = destination.countryCode.toUpperCase();
  const countryMethods = paymentMethodsMap[countryCode] ?? paymentMethodsMap.BF;
  const methodCfg = countryMethods?.[paymentMethod];
  if (!methodCfg || !methodCfg.enabled) {
    throw new AppError(
      403,
      'PAYMENT_METHOD_DISABLED',
      `Le moyen de paiement « ${paymentMethod} » est désactivé pour ce pays.`,
    );
  }

  const pricing = computePhysicalOrderPricing({
    unitPrice: doc.price_amount,
    quantity,
    distanceKm,
    deliveryRules,
    commissions,
    paymentFeePercent: paymentMethod === 'wallet' ? 0 : methodCfg.feePercent,
    sellerId: doc.seller_id,
    category: doc.category,
  });

  const orderId = `ord_${crypto.randomUUID().replace(/-/g, '').slice(0, 18)}`;
  const handoffCodePlain = generateFourDigitHandoffCode();
  const pepper = env.OTP_PEPPER || 'nrisa-handoff-pepper';
  const handoffCodeHash = await sha256Hex(`${orderId}:${handoffCodePlain}:${pepper}`);
  const handoffCodeEnc = await encryptTotpSecret(handoffCodePlain, resolveHandoffEncryptionKey(env));
  const fullDeliveryAddress = destination.landmark
    ? `${destination.addressLine} (${destination.landmark}), ${destination.city}`
    : `${destination.addressLine}, ${destination.city}`;

  // 1. Paiement par portefeuille -> réservation stock atomique + débit protégé par PIN -> commande payée immédiatement
  if (paymentMethod === 'wallet') {
    const stockReserve = await env.DB.prepare(
      `UPDATE documents
       SET stock_quantity = stock_quantity - ?,
           updated_at = datetime('now')
       WHERE id = ?
         AND doc_type = 'physical'
         AND validation_status = 'approved'
         AND stock_quantity >= ?`,
    )
      .bind(quantity, doc.id, quantity)
      .run();

    if ((stockReserve.meta?.changes ?? 0) === 0) {
      throw new AppError(
        409,
        'INSUFFICIENT_STOCK',
        'Stock insuffisant pour honorer cette commande.',
      );
    }

    let debitResult: Awaited<ReturnType<typeof executeProtectedWalletDebit>>;
    try {
      debitResult = await executeProtectedWalletDebit(env, {
        userId: params.userId,
        amount: pricing.orderTotalAmount,
        pin: typeof params.rawBody.pin === 'string' ? params.rawBody.pin : '',
        entryType: 'payment',
        referenceType: 'order',
        referenceId: orderId,
        idempotencyKey: scopedKey ? `ord_wpay_${scopedKey}` : `ord_wpay_${orderId}`,
        metadata: {
          orderId,
          documentId: doc.id,
          documentTitle: doc.title,
          quantity,
          subtotalAmount: pricing.subtotalAmount,
          deliveryFee: pricing.deliveryFee,
          description: `Commande ${doc.title} (x${quantity})`,
        },
        ipAddress: params.ipAddress,
        deviceInfo: params.deviceInfo,
        requestId: params.requestId,
        smsProvider: params.smsProvider,
      });
    } catch (err) {
      // Restituer immédiatement le stock si le paiement portefeuille échoue (PIN invalide, solde insuffisant, etc.)
      await env.DB.prepare(
        `UPDATE documents
         SET stock_quantity = stock_quantity + ?,
             updated_at = datetime('now')
         WHERE id = ?`,
      )
        .bind(quantity, doc.id)
        .run();
      throw err;
    }

    await env.DB.prepare(
      `INSERT INTO orders (
         id, buyer_id, seller_id, document_id, quantity, unit_price,
         subtotal_amount, delivery_fee, commission_amount, total_amount, currency,
         delivery_address_id, delivery_address, delivery_city, delivery_landmark,
         delivery_instructions, recipient_name, recipient_phone,
         delivery_lat, delivery_lng, distance_km, pricing_mode,
         payment_method, payment_fee_amount, ledger_entry_id, payment_transaction_id,
         client_idempotency_key, handoff_code_hash, handoff_code_enc,
         status, paid_at, created_at, updated_at
       )
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'wallet', 0, ?, NULL, ?, ?, ?, 'paid', datetime('now'), datetime('now'), datetime('now'))`,
    )
      .bind(
        orderId,
        params.userId,
        doc.seller_id,
        doc.id,
        quantity,
        doc.price_amount,
        pricing.subtotalAmount,
        pricing.deliveryFee,
        pricing.commissionAmount,
        pricing.orderTotalAmount,
        doc.currency,
        destination.deliveryAddressId,
        fullDeliveryAddress,
        destination.city,
        destination.landmark,
        destination.instructions,
        destination.recipientName,
        destination.recipientPhone,
        destination.latitude,
        destination.longitude,
        pricing.distanceKm,
        pricing.pricingMode,
        debitResult.ledger.entry.id,
        scopedKey,
        handoffCodeHash,
        handoffCodeEnc,
      )
      .run();

    await Promise.all([
      recordDocumentStockMovement(env.DB, {
        documentId: doc.id,
        sellerId: doc.seller_id,
        orderId,
        movementType: 'order_reserved',
        delta: -quantity,
        stockBefore: doc.stock_quantity,
        stockAfter: Math.max(0, doc.stock_quantity - quantity),
        note: `Réservation stock commande ${orderId}`,
        actorId: params.userId,
      }),
      recordOrderStatusEvent(env.DB, {
        orderId,
        fromStatus: null,
        toStatus: 'paid',
        actorId: params.userId,
        actorRole: 'buyer',
        note: 'Commande payée par portefeuille NRISA.',
      }),
      env.DB.prepare(
        `INSERT INTO notifications (id, user_id, channel, title, body)
         VALUES (?, ?, 'in_app', ?, ?)`,
      )
        .bind(
          `ntf_${crypto.randomUUID().replace(/-/g, '').slice(0, 18)}`,
          params.userId,
          'Commande confirmée',
          `Votre commande « ${doc.title} » (x${quantity}) de ${pricing.orderTotalAmount} ${doc.currency} est payée. Code de remise : ${handoffCodePlain}.`,
        )
        .run(),
      env.DB.prepare(
        `INSERT INTO notifications (id, user_id, channel, title, body)
         VALUES (?, ?, 'in_app', ?, ?)`,
      )
        .bind(
          `ntf_${crypto.randomUUID().replace(/-/g, '').slice(0, 18)}`,
          doc.seller_id,
          'Nouvelle commande physique',
          `Nouvelle commande payée pour « ${doc.title} » (x${quantity}). Préparez le document pour le livreur.`,
        )
        .run(),
      recordSecurityEvent(env.DB, {
        userId: params.userId,
        eventType: 'order_paid',
        ipAddress: params.ipAddress,
        deviceInfo: params.deviceInfo,
        details: {
          orderId,
          documentId: doc.id,
          quantity,
          totalAmount: pricing.orderTotalAmount,
          deliveryFee: pricing.deliveryFee,
          paymentMethod: 'wallet',
          ledgerEntryId: debitResult.ledger.entry.id,
        },
      }),
    ]);

    const order = (await fetchJoinedOrderById(env, orderId, true))!;
    return {
      paid: true,
      idempotentReplay: debitResult.ledger.duplicate,
      order,
      balanceAfter: debitResult.ledger.balanceAfter,
    };
  }

  // 2. Paiement direct (Mobile Money ou Carte) via agrégateur -> confirmation par webhook signé
  const directMethod: TopupPaymentMethod = paymentMethod;
  const wallet = await ensureUserWallet(env, params.userId);
  const customerPhone =
    directMethod === 'mobile_money'
      ? normalizePhone(params.rawBody.phone ?? destination.recipientPhone, 'Le numéro Mobile Money')
      : null;

  const txId = `pay_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`;
  const aggregator = await resolveActivePaymentAggregator(env, params.paymentAggregator);
  const initiated = await aggregator.initiateTopup({
    transactionId: txId,
    userId: params.userId,
    method: directMethod,
    amount: pricing.orderTotalAmount,
    feeAmount: pricing.paymentFeeAmount,
    totalCharged: pricing.totalCharged,
    currency: doc.currency,
    countryCode,
    customerPhone,
  });

  const expiresAt = new Date(Date.now() + initiated.expiresInSeconds * 1000)
    .toISOString()
    .replace('T', ' ')
    .slice(0, 19);

  const metadataJson = JSON.stringify({
    orderId,
    documentId: doc.id,
    quantity,
    subtotalAmount: pricing.subtotalAmount,
    deliveryFee: pricing.deliveryFee,
  });

  await env.DB.prepare(
    `INSERT INTO payment_transactions (
       id, user_id, wallet_id, purpose, payment_method, provider_name, provider_reference,
       country_code, currency, amount, fee_amount, total_charged, customer_phone,
       checkout_url, instructions, status, client_idempotency_key, metadata_json, expires_at
     )
     VALUES (?, ?, ?, 'order_payment', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?, ?)`,
  )
    .bind(
      txId,
      params.userId,
      wallet.id,
      directMethod,
      initiated.providerName,
      initiated.providerReference,
      countryCode,
      doc.currency,
      pricing.orderTotalAmount,
      pricing.paymentFeeAmount,
      pricing.totalCharged,
      customerPhone,
      initiated.checkoutUrl,
      initiated.instructions,
      scopedKey ? `ord_tx_${scopedKey}` : null,
      metadataJson,
      expiresAt,
    )
    .run();

  await env.DB.prepare(
    `INSERT INTO orders (
       id, buyer_id, seller_id, document_id, quantity, unit_price,
       subtotal_amount, delivery_fee, commission_amount, total_amount, currency,
       delivery_address_id, delivery_address, delivery_city, delivery_landmark,
       delivery_instructions, recipient_name, recipient_phone,
       delivery_lat, delivery_lng, distance_km, pricing_mode,
       payment_method, payment_fee_amount, ledger_entry_id, payment_transaction_id,
       client_idempotency_key, handoff_code_hash, handoff_code_enc,
       status, created_at, updated_at
     )
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?, ?, 'pending_payment', datetime('now'), datetime('now'))`,
  )
    .bind(
      orderId,
      params.userId,
      doc.seller_id,
      doc.id,
      quantity,
      doc.price_amount,
      pricing.subtotalAmount,
      pricing.deliveryFee,
      pricing.commissionAmount,
      pricing.orderTotalAmount,
      doc.currency,
      destination.deliveryAddressId,
      fullDeliveryAddress,
      destination.city,
      destination.landmark,
      destination.instructions,
      destination.recipientName,
      destination.recipientPhone,
      destination.latitude,
      destination.longitude,
      pricing.distanceKm,
      pricing.pricingMode,
      directMethod,
      pricing.paymentFeeAmount,
      txId,
      scopedKey,
      handoffCodeHash,
      handoffCodeEnc,
    )
    .run();

  await recordOrderStatusEvent(env.DB, {
    orderId,
    fromStatus: null,
    toStatus: 'pending_payment',
    actorId: params.userId,
    actorRole: 'buyer',
    note: `Paiement direct initié (${directMethod}).`,
  });

  const order = (await fetchJoinedOrderById(env, orderId, false))!;
  return {
    paid: false,
    idempotentReplay: false,
    order,
    payment: {
      transactionId: txId,
      paymentMethod: directMethod,
      providerReference: initiated.providerReference,
      amount: pricing.orderTotalAmount,
      feeAmount: pricing.paymentFeeAmount,
      totalCharged: pricing.totalCharged,
      currency: doc.currency,
      status: 'pending',
      checkoutUrl: initiated.checkoutUrl,
      instructions: initiated.instructions,
      expiresAt,
    },
  };
}

/**
 * Confirme une commande physique en attente dès réception du webhook signé `payment.succeeded`.
 * Si le stock a été épuisé entre-temps, rembourse automatiquement le montant dans le portefeuille client.
 */
export async function confirmOrderFromPaymentWebhook(
  env: EnvBindings,
  tx: {
    id: string;
    user_id: string;
    wallet_id: string;
    amount: number;
    currency: string;
    payment_method: string;
  },
): Promise<{
  order: PhysicalOrderDto;
  duplicate: boolean;
  refundedDueToStock: boolean;
}> {
  const existing = await env.DB.prepare(
    'SELECT id, document_id, seller_id, quantity, status FROM orders WHERE payment_transaction_id = ? LIMIT 1',
  )
    .bind(tx.id)
    .first<{
      id: string;
      document_id: string;
      seller_id: string;
      quantity: number;
      status: OrderStatus;
    }>();

  if (!existing) {
    throw new AppError(404, 'ORDER_NOT_FOUND', 'Commande associée à cette transaction introuvable.');
  }

  if (existing.status !== 'pending_payment') {
    const order = (await fetchJoinedOrderById(env, existing.id, true))!;
    return { order, duplicate: true, refundedDueToStock: existing.status === 'cancelled' };
  }

  const docBeforeRow = await env.DB.prepare('SELECT stock_quantity FROM documents WHERE id = ? LIMIT 1')
    .bind(existing.document_id)
    .first<{ stock_quantity: number }>();
  const stockBeforeWebhook = docBeforeRow?.stock_quantity ?? existing.quantity;

  const stockReserve = await env.DB.prepare(
    `UPDATE documents
     SET stock_quantity = stock_quantity - ?,
         updated_at = datetime('now')
     WHERE id = ?
       AND doc_type = 'physical'
       AND validation_status = 'approved'
       AND stock_quantity >= ?`,
  )
    .bind(existing.quantity, existing.document_id, existing.quantity)
    .run();

  if ((stockReserve.meta?.changes ?? 0) === 0) {
    // Stock épuisé pendant l'attente -> annulation + remboursement automatique portefeuille
    await env.DB.prepare(
      `UPDATE orders
       SET status = 'cancelled',
           updated_at = datetime('now')
       WHERE id = ? AND status = 'pending_payment'`,
    )
      .bind(existing.id)
      .run();

    await appendLedgerEntry(env.DB, {
      walletId: tx.wallet_id,
      entryType: 'refund',
      direction: 'credit',
      amount: tx.amount,
      currency: tx.currency,
      referenceType: 'order_stock_refund',
      referenceId: existing.id,
      idempotencyKey: `ord_stock_refund_${tx.id}`,
      allowOnFrozenWallet: true,
      metadata: {
        orderId: existing.id,
        paymentTransactionId: tx.id,
        reason: 'Stock épuisé lors de la confirmation du paiement direct',
      },
    });

    await Promise.all([
      recordOrderStatusEvent(env.DB, {
        orderId: existing.id,
        fromStatus: 'pending_payment',
        toStatus: 'cancelled',
        actorId: null,
        actorRole: 'system',
        note: 'Annulée automatiquement (stock épuisé) avec remboursement portefeuille.',
      }),
      env.DB.prepare(
        `INSERT INTO notifications (id, user_id, channel, title, body)
         VALUES (?, ?, 'in_app', ?, ?)`,
      )
        .bind(
          `ntf_${crypto.randomUUID().replace(/-/g, '').slice(0, 18)}`,
          tx.user_id,
          'Commande annulée — remboursement effectué',
          `Le stock a été épuisé avant la confirmation de votre paiement. ${tx.amount} ${tx.currency} ont été remboursés dans votre portefeuille.`,
        )
        .run(),
    ]);

    const cancelledOrder = (await fetchJoinedOrderById(env, existing.id, false))!;
    return { order: cancelledOrder, duplicate: false, refundedDueToStock: true };
  }

  const paidUpdate = await env.DB.prepare(
    `UPDATE orders
     SET status = 'paid',
         paid_at = datetime('now'),
         updated_at = datetime('now')
     WHERE id = ? AND status = 'pending_payment'`,
  )
    .bind(existing.id)
    .run();

  if ((paidUpdate.meta?.changes ?? 0) === 0) {
    // Restaurer stock si une requête concurrente avait déjà payé
    await env.DB.prepare(
      `UPDATE documents SET stock_quantity = stock_quantity + ? WHERE id = ?`,
    )
      .bind(existing.quantity, existing.document_id)
      .run();
    const order = (await fetchJoinedOrderById(env, existing.id, true))!;
    return { order, duplicate: true, refundedDueToStock: false };
  }

  const order = (await fetchJoinedOrderById(env, existing.id, true))!;

  await Promise.all([
    recordDocumentStockMovement(env.DB, {
      documentId: existing.document_id,
      sellerId: existing.seller_id,
      orderId: existing.id,
      movementType: 'order_reserved',
      delta: -existing.quantity,
      stockBefore: stockBeforeWebhook,
      stockAfter: Math.max(0, stockBeforeWebhook - existing.quantity),
      note: `Réservation stock après paiement direct (${tx.payment_method})`,
      actorId: tx.user_id,
    }),
    recordOrderStatusEvent(env.DB, {
      orderId: existing.id,
      fromStatus: 'pending_payment',
      toStatus: 'paid',
      actorId: tx.user_id,
      actorRole: 'system',
      note: `Paiement direct confirmé (${tx.payment_method}).`,
    }),
    env.DB.prepare(
      `INSERT INTO notifications (id, user_id, channel, title, body)
       VALUES (?, ?, 'in_app', ?, ?)`,
    )
      .bind(
        `ntf_${crypto.randomUUID().replace(/-/g, '').slice(0, 18)}`,
        tx.user_id,
        'Paiement commande confirmé',
        `Votre commande « ${order.documentTitle} » est payée. Code de remise à communiquer au livreur : ${order.handoffCode ?? '----'}.`,
      )
      .run(),
    env.DB.prepare(
      `INSERT INTO notifications (id, user_id, channel, title, body)
       VALUES (?, ?, 'in_app', ?, ?)`,
    )
      .bind(
        `ntf_${crypto.randomUUID().replace(/-/g, '').slice(0, 18)}`,
        existing.seller_id,
        'Nouvelle commande physique',
        `Nouvelle commande payée pour « ${order.documentTitle} » (x${order.quantity}).`,
      )
      .run(),
    recordSecurityEvent(env.DB, {
      userId: tx.user_id,
      eventType: 'order_paid',
      ipAddress: null,
      deviceInfo: null,
      details: {
        orderId: order.id,
        documentId: order.documentId,
        totalAmount: order.totalAmount,
        paymentMethod: tx.payment_method,
        paymentTransactionId: tx.id,
      },
    }),
  ]);

  return { order, duplicate: false, refundedDueToStock: false };
}

export async function cancelPendingOrderFromPaymentFailure(
  db: D1Database,
  paymentTransactionId: string,
): Promise<void> {
  const pending = await db
    .prepare(
      `SELECT id FROM orders WHERE payment_transaction_id = ? AND status = 'pending_payment' LIMIT 1`,
    )
    .bind(paymentTransactionId)
    .first<{ id: string }>();

  if (!pending) return;

  const res = await db
    .prepare(
      `UPDATE orders
       SET status = 'cancelled',
           updated_at = datetime('now')
       WHERE id = ?
         AND status = 'pending_payment'`,
    )
    .bind(pending.id)
    .run();

  if ((res.meta?.changes ?? 0) > 0) {
    await recordOrderStatusEvent(db, {
      orderId: pending.id,
      fromStatus: 'pending_payment',
      toStatus: 'cancelled',
      actorId: null,
      actorRole: 'system',
      note: 'Paiement direct échoué, annulé ou expiré.',
    });
  }
}

export async function listBuyerOrders(
  env: EnvBindings,
  buyerId: string,
  limit = 30,
): Promise<PhysicalOrderDto[]> {
  const safeLimit = Math.min(100, Math.max(1, Math.trunc(limit)));
  const rowsRes = await env.DB.prepare(
    `SELECT
       o.*,
       d.title AS document_title,
       u.full_name AS seller_name
     FROM orders o
     LEFT JOIN documents d ON d.id = o.document_id
     LEFT JOIN users u ON u.id = o.seller_id
     WHERE o.buyer_id = ?
     ORDER BY o.created_at DESC
     LIMIT ?`,
  )
    .bind(buyerId, safeLimit)
    .all<OrderJoinedRow>();

  return Promise.all(rowsRes.results.map((r) => formatOrderRow(env, r, true)));
}

export interface OrderDeliverySummaryDto {
  id: string;
  status: string;
  courierName: string | null;
  courierPhone: string | null;
  deliveryFee: number;
  acceptedAt: string | null;
  pickedUpAt: string | null;
  arrivedAt: string | null;
  deliveredAt: string | null;
}

export async function getBuyerOrderById(
  env: EnvBindings,
  buyerId: string,
  orderId: string,
): Promise<{
  order: PhysicalOrderDto;
  timeline: OrderStatusEventDto[];
  steps: OrderTrackingStepDto[];
  delivery: OrderDeliverySummaryDto | null;
  canCancel: boolean;
}> {
  const row = await env.DB.prepare(
    `SELECT
       o.*,
       d.title AS document_title,
       u.full_name AS seller_name
     FROM orders o
     LEFT JOIN documents d ON d.id = o.document_id
     LEFT JOIN users u ON u.id = o.seller_id
     WHERE o.id = ? AND o.buyer_id = ?
     LIMIT 1`,
  )
    .bind(orderId.trim(), buyerId)
    .first<OrderJoinedRow>();

  if (!row) {
    throw new AppError(404, 'ORDER_NOT_FOUND', 'Commande introuvable.');
  }

  const [order, timeline, deliveryRow] = await Promise.all([
    formatOrderRow(env, row, true),
    listOrderStatusEvents(env.DB, row.id),
    env.DB.prepare(
      `SELECT
         del.id,
         del.status,
         del.delivery_fee,
         del.accepted_at,
         del.picked_up_at,
         del.arrived_at,
         del.delivered_at,
         cu.full_name AS courier_name,
         cu.phone AS courier_phone
       FROM deliveries del
       LEFT JOIN users cu ON cu.id = del.courier_id
       WHERE del.order_id = ?
       LIMIT 1`,
    )
      .bind(row.id)
      .first<{
        id: string;
        status: string;
        delivery_fee: number;
        accepted_at: string | null;
        picked_up_at: string | null;
        arrived_at: string | null;
        delivered_at: string | null;
        courier_name: string | null;
        courier_phone: string | null;
      }>(),
  ]);

  const steps = buildClientTrackingSteps(order.status, timeline);
  const delivery: OrderDeliverySummaryDto | null = deliveryRow
    ? {
        id: deliveryRow.id,
        status: deliveryRow.status,
        courierName: deliveryRow.courier_name,
        courierPhone: deliveryRow.courier_phone,
        deliveryFee: deliveryRow.delivery_fee,
        acceptedAt: deliveryRow.accepted_at,
        pickedUpAt: deliveryRow.picked_up_at,
        arrivedAt: deliveryRow.arrived_at,
        deliveredAt: deliveryRow.delivered_at,
      }
    : null;

  const deliveryRules = await getSetting(env, 'delivery.rules');
  const allowClientCancel = deliveryRules.allowClientCancelBeforePickup ?? true;
  const canCancel =
    order.status === 'pending_payment' ||
    (allowClientCancel &&
      (order.status === 'paid' ||
        order.status === 'awaiting_courier' ||
        order.status === 'courier_assigned'));

  return { order, timeline, steps, delivery, canCancel };
}

export async function getBuyerOrderPaymentStatus(
  env: EnvBindings,
  buyerId: string,
  txId: string,
) {
  const tx = await env.DB.prepare(
    `SELECT id, purpose, payment_method, status, amount, fee_amount, total_charged, currency, failure_reason, completed_at, expires_at
     FROM payment_transactions
     WHERE id = ? AND user_id = ? AND purpose = 'order_payment'
     LIMIT 1`,
  )
    .bind(txId.trim(), buyerId)
    .first<{
      id: string;
      purpose: string;
      payment_method: string;
      status: string;
      amount: number;
      fee_amount: number;
      total_charged: number;
      currency: string;
      failure_reason: string | null;
      completed_at: string | null;
      expires_at: string;
    }>();

  if (!tx) {
    throw new AppError(404, 'PAYMENT_TRANSACTION_NOT_FOUND', 'Transaction de commande introuvable.');
  }

  const orderRow = await env.DB.prepare(
    'SELECT id FROM orders WHERE payment_transaction_id = ? AND buyer_id = ? LIMIT 1',
  )
    .bind(tx.id, buyerId)
    .first<{ id: string }>();

  const order = orderRow ? await fetchJoinedOrderById(env, orderRow.id, true) : null;

  return {
    transaction: {
      id: tx.id,
      paymentMethod: tx.payment_method,
      status: tx.status,
      amount: tx.amount,
      feeAmount: tx.fee_amount,
      totalCharged: tx.total_charged,
      currency: tx.currency,
      failureReason: tx.failure_reason,
      completedAt: tx.completed_at,
      expiresAt: tx.expires_at,
    },
    order,
  };
}
