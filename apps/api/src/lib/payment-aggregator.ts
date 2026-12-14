import { AppError } from './errors';

export type TopupPaymentMethod = 'mobile_money' | 'card';

export interface InitiateTopupRequest {
  transactionId: string;
  userId: string;
  method: TopupPaymentMethod;
  amount: number;
  feeAmount: number;
  totalCharged: number;
  currency: string;
  countryCode: string;
  customerPhone: string | null;
}

export interface InitiateTopupResponse {
  providerName: string;
  providerReference: string;
  checkoutUrl: string;
  instructions: string;
  expiresInSeconds: number;
}

export interface PaymentAggregator {
  initiateTopup(input: InitiateTopupRequest): Promise<InitiateTopupResponse>;
}

/**
 * Agrégateur bac à sable par défaut (aucune donnée de carte ne transite par l'API NRISA).
 * Remplaçable par un adaptateur de production (CinetPay, FedaPay, Paystack, Ligdicash, etc.)
 * sans modifier la logique métier ni le registre.
 */
export class SandboxPaymentAggregator implements PaymentAggregator {
  async initiateTopup(input: InitiateTopupRequest): Promise<InitiateTopupResponse> {
    const providerReference = `agg_${input.method === 'mobile_money' ? 'mm' : 'card'}_${crypto
      .randomUUID()
      .replace(/-/g, '')
      .slice(0, 16)}`;

    const checkoutUrl = `https://checkout.sandbox.nrisa.app/pay/${providerReference}`;
    const instructions =
      input.method === 'mobile_money'
        ? `Validez le paiement Mobile Money de ${input.totalCharged} ${input.currency} sur votre téléphone (${input.customerPhone ?? 'numéro enregistré'}). Votre portefeuille sera crédité dès réception de la confirmation de l’agrégateur.`
        : `Complétez le paiement sécurisé par carte (${input.totalCharged} ${input.currency}) sur la page hébergée de l’agrégateur. Aucune donnée de carte n’est enregistrée sur NRISA.`;

    return {
      providerName: 'nrisa_sandbox_aggregator',
      providerReference,
      checkoutUrl,
      instructions,
      expiresInSeconds: 1800,
    };
  }
}

function toHex(bytes: Uint8Array): string {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

function timingSafeEqualStrings(a: string, b: string): boolean {
  const enc = new TextEncoder();
  const ab = enc.encode(a);
  const bb = enc.encode(b);
  if (ab.length !== bb.length) return false;
  let diff = 0;
  for (let i = 0; i < ab.length; i++) {
    diff |= (ab[i] ?? 0) ^ (bb[i] ?? 0);
  }
  return diff === 0;
}

async function computeHmacSha256Hex(secret: string, message: string): Promise<string> {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey(
    'raw',
    enc.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const sig = await crypto.subtle.sign('HMAC', key, enc.encode(message));
  return toHex(new Uint8Array(sig));
}

export async function sha256Hex(input: string): Promise<string> {
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(input));
  return toHex(new Uint8Array(hash));
}

/**
 * Génère la signature HMAC-SHA256 d'un webhook de paiement (`v1=<hex>` sur `${timestamp}.${rawBody}`).
 */
export async function signPaymentWebhookPayload(
  rawBody: string,
  secret: string,
  timestampSec: number = Math.floor(Date.now() / 1000),
): Promise<{ timestamp: string; signature: string }> {
  const timestamp = String(timestampSec);
  const digest = await computeHmacSha256Hex(secret, `${timestamp}.${rawBody}`);
  return {
    timestamp,
    signature: `v1=${digest}`,
  };
}

export async function verifyPaymentWebhookSignature(params: {
  rawBody: string;
  signatureHeader: string | undefined;
  timestampHeader: string | undefined;
  secret: string | undefined;
  nowSec?: number;
  toleranceSec?: number;
}): Promise<{ valid: boolean; reason?: string }> {
  if (!params.secret || params.secret.trim().length < 12) {
    throw new AppError(
      503,
      'WEBHOOK_SECRET_NOT_CONFIGURED',
      'Le secret de vérification des retours de paiement n’est pas configuré.',
    );
  }

  const sigHeader = params.signatureHeader?.trim() ?? '';
  let tsRaw = params.timestampHeader?.trim() ?? '';
  let providedSig = '';

  // Supporte soit X-NRISA-Timestamp + "v1=<hex>", soit un en-tête combiné "t=<sec>,v1=<hex>"
  if (sigHeader.includes(',')) {
    for (const part of sigHeader.split(',')) {
      const [k, v] = part.split('=').map((s) => s.trim());
      if (k === 't' && v) tsRaw = v;
      if (k === 'v1' && v) providedSig = v.toLowerCase();
    }
  } else if (sigHeader.startsWith('v1=')) {
    providedSig = sigHeader.slice(3).trim().toLowerCase();
  }

  if (!tsRaw || !providedSig || !/^[0-9a-f]{64}$/.test(providedSig)) {
    return { valid: false, reason: 'missing_or_malformed_signature' };
  }

  const tsNum = Number(tsRaw);
  if (!Number.isSafeInteger(tsNum) || tsNum <= 0) {
    return { valid: false, reason: 'invalid_timestamp' };
  }

  const nowSec = params.nowSec ?? Math.floor(Date.now() / 1000);
  const toleranceSec = params.toleranceSec ?? 300;
  if (Math.abs(nowSec - tsNum) > toleranceSec) {
    return { valid: false, reason: 'timestamp_out_of_tolerance' };
  }

  const expectedHex = await computeHmacSha256Hex(params.secret, `${tsRaw}.${params.rawBody}`);
  if (!timingSafeEqualStrings(expectedHex, providedSig)) {
    return { valid: false, reason: 'signature_mismatch' };
  }

  return { valid: true };
}

const FORBIDDEN_CARD_FIELD_NAMES = new Set([
  'cardnumber',
  'card_number',
  'pan',
  'cvv',
  'cvc',
  'securitycode',
  'security_code',
  'expiry',
  'expiration',
  'expirymonth',
  'expiry_month',
  'expiryyear',
  'expiry_year',
  'cardholder',
]);

export function assertNoCardDataInPayload(raw: Record<string, unknown>): void {
  for (const key of Object.keys(raw)) {
    if (FORBIDDEN_CARD_FIELD_NAMES.has(key.toLowerCase())) {
      throw new AppError(
        400,
        'CARD_DATA_FORBIDDEN',
        'Aucune donnée de carte bancaire ne doit être envoyée à NRISA. Le paiement par carte s’effectue exclusivement sur la page sécurisée de l’agrégateur.',
      );
    }
  }
}

export function calculateTopupFee(amount: number, feePercent: number): {
  feeAmount: number;
  totalCharged: number;
} {
  const safePercent = Math.max(0, feePercent);
  const feeAmount = Math.round((amount * safePercent) / 100);
  return {
    feeAmount,
    totalCharged: amount + feeAmount,
  };
}
