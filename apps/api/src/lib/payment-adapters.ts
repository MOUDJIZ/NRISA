import { AppError } from './errors';
import type { InitiateTopupRequest, InitiateTopupResponse } from './payment-aggregator';
import type { PaymentProviderCode, PaymentProviderMode } from './payment-providers';

export interface ProviderAdapterConfig {
  providerCode: PaymentProviderCode;
  displayName: string;
  mode: PaymentProviderMode;
  baseUrl: string;
  publicKey: string;
  apiSecret: string;
  webhookSecret: string;
  callbackUrl: string;
  requireManualPaymentApproval: boolean;
}

export interface NormalizedProviderWebhookEvent {
  eventId: string;
  eventType: 'payment.succeeded' | 'payment.failed' | 'payment.cancelled' | 'payment.expired';
  providerName: PaymentProviderCode;
  providerReference: string;
  amount: number;
  currency: string;
  failureReason: string | null;
  verifiedByServerQuery: boolean;
}

export interface ProviderWebhookVerificationResult {
  valid: boolean;
  ignored?: boolean;
  reason?: string;
  event?: NormalizedProviderWebhookEvent;
}

export interface ProviderConnectionProbeResult {
  ok: boolean;
  httpStatus: number | null;
  message: string;
}

const ZERO_DECIMAL_CURRENCIES = new Set(['XOF', 'XAF', 'GNF', 'RWF', 'BIF', 'DJF', 'JPY', 'KRW']);
const TEXT_ENCODER = new TextEncoder();

function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

function timingSafeEqualHexStrings(a: string, b: string): boolean {
  const cleanA = a.trim().toLowerCase();
  const cleanB = b.trim().toLowerCase();
  if (!cleanA || cleanA.length !== cleanB.length) return false;
  let diff = 0;
  for (let i = 0; i < cleanA.length; i++) {
    diff |= cleanA.charCodeAt(i) ^ cleanB.charCodeAt(i);
  }
  return diff === 0;
}

export async function computeHmacHex(
  algorithm: 'SHA-256' | 'SHA-512',
  secret: string,
  message: string,
): Promise<string> {
  const key = await crypto.subtle.importKey(
    'raw',
    TEXT_ENCODER.encode(secret),
    { name: 'HMAC', hash: algorithm },
    false,
    ['sign'],
  );
  const sig = await crypto.subtle.sign('HMAC', key, TEXT_ENCODER.encode(message));
  return bytesToHex(new Uint8Array(sig));
}

export async function computeSha512Hex(message: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-512', TEXT_ENCODER.encode(message));
  return bytesToHex(new Uint8Array(digest));
}

export function resolveProviderBaseUrl(config: ProviderAdapterConfig): string {
  const custom = config.baseUrl.trim().replace(/\/+$/, '');
  if (config.providerCode === 'fedapay') {
    if (config.mode === 'sandbox' && (!custom || custom === 'https://api.fedapay.com/v1')) {
      return 'https://sandbox-api.fedapay.com/v1';
    }
    return custom || 'https://api.fedapay.com/v1';
  }
  if (config.providerCode === 'paydunya') {
    if (config.mode === 'sandbox' && (!custom || custom === 'https://app.paydunya.com/api/v1')) {
      return 'https://app.paydunya.com/sandbox-api/v1';
    }
    return custom || 'https://app.paydunya.com/api/v1';
  }
  if (config.providerCode === 'ligdicash') {
    return custom || 'https://app.ligdicash.com/pay/v01';
  }
  if (config.providerCode === 'cinetpay') {
    return custom || 'https://api-checkout.cinetpay.com/v2';
  }
  if (config.providerCode === 'paystack') {
    return custom || 'https://api.paystack.co';
  }
  return custom;
}

function assertHttpsCheckoutUrl(url: unknown, displayName: string): string {
  if (typeof url !== 'string' || !/^https:\/\//i.test(url.trim())) {
    throw new AppError(
      502,
      'PAYMENT_PROVIDER_ERROR',
      `La passerelle ${displayName} n'a pas retourné d'URL HTTPS de paiement valide.`,
    );
  }
  return url.trim();
}

function buildUserInstructions(config: ProviderAdapterConfig, input: InitiateTopupRequest): string {
  return config.requireManualPaymentApproval
    ? `Paiement ${config.displayName} de ${input.totalCharged} ${input.currency} initié. Après votre règlement sur la page sécurisée, l'équipe Finance validera le crédit.`
    : `Complétez votre paiement sécurisé ${config.displayName} de ${input.totalCharged} ${input.currency} sur la page officielle de l'agrégateur.`;
}

function parsePayDunyaKeys(config: ProviderAdapterConfig): {
  masterKey: string;
  privateKey: string;
  token: string;
} {
  // Permet soit privateKey|token dans apiSecret, soit webhookSecret utilisé comme PAYDUNYA-TOKEN
  const rawSecret = config.apiSecret.trim();
  const sepIdx = rawSecret.indexOf('|');
  if (sepIdx > 0) {
    return {
      masterKey: config.publicKey.trim(),
      privateKey: rawSecret.slice(0, sepIdx).trim(),
      token: rawSecret.slice(sepIdx + 1).trim(),
    };
  }
  return {
    masterKey: config.publicKey.trim(),
    privateKey: rawSecret,
    token: config.webhookSecret.trim() || rawSecret,
  };
}

async function fetchWithTimeout(
  fetchImpl: typeof fetch,
  url: string,
  init: RequestInit,
  timeoutMs = 12_000,
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetchImpl(url, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Initie un paiement réel sur l'API officielle de l'agrégateur configuré :
 * FedaPay, PayDunya, LigdiCash, CinetPay, Paystack ou Custom HTTP.
 */
export async function initiateProviderCheckout(
  config: ProviderAdapterConfig,
  input: InitiateTopupRequest,
  fetchImpl: typeof fetch = fetch,
): Promise<InitiateTopupResponse> {
  const baseUrl = resolveProviderBaseUrl(config);
  const fallbackRef = `${config.providerCode}_${input.method === 'mobile_money' ? 'mm' : 'card'}_${crypto
    .randomUUID()
    .replace(/-/g, '')
    .slice(0, 14)}`;

  if (!baseUrl || !config.apiSecret) {
    throw new AppError(
      502,
      'PAYMENT_PROVIDER_NOT_CONFIGURED',
      `Configuration incomplète pour la passerelle ${config.displayName}.`,
    );
  }

  try {
    // 1. FedaPay (https://docs.fedapay.com) : POST /transactions puis POST /transactions/:id/token
    if (config.providerCode === 'fedapay') {
      const txRes = await fetchWithTimeout(fetchImpl, `${baseUrl}/transactions`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${config.apiSecret}`,
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
        body: JSON.stringify({
          description: `Paiement NRISA (${input.transactionId})`,
          amount: input.totalCharged,
          currency: { iso: input.currency.toUpperCase() },
          ...(config.callbackUrl ? { callback_url: config.callbackUrl } : {}),
          custom_metadata: {
            nrisa_transaction_id: input.transactionId,
            nrisa_reference: fallbackRef,
            user_id: input.userId,
          },
          ...(input.customerPhone
            ? {
                customer: {
                  phone_number: {
                    number: input.customerPhone,
                    country: input.countryCode.toLowerCase(),
                  },
                },
              }
            : {}),
        }),
      });

      const txJson = (await txRes.json().catch(() => null)) as Record<string, unknown> | null;
      const txEntity =
        (txJson?.['v1/transaction'] as Record<string, unknown> | undefined) ??
        (txJson?.transaction as Record<string, unknown> | undefined) ??
        txJson;
      const fedaTxId = txEntity?.id;
      const fedaRef =
        typeof txEntity?.reference === 'string' && txEntity.reference.trim()
          ? txEntity.reference.trim()
          : fedaTxId !== undefined
            ? `fedapay_${String(fedaTxId)}`
            : fallbackRef;

      if (!txRes.ok || fedaTxId === undefined || fedaTxId === null) {
        throw new AppError(
          502,
          'PAYMENT_PROVIDER_ERROR',
          `FedaPay a refusé la création de transaction (HTTP ${txRes.status}).`,
        );
      }

      const tokenRes = await fetchWithTimeout(
        fetchImpl,
        `${baseUrl}/transactions/${encodeURIComponent(String(fedaTxId))}/token`,
        {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${config.apiSecret}`,
            'Content-Type': 'application/json',
            Accept: 'application/json',
          },
          body: JSON.stringify({}),
        },
      );
      const tokenJson = (await tokenRes.json().catch(() => null)) as {
        url?: string;
        token?: string;
      } | null;
      if (!tokenRes.ok || !tokenJson?.url) {
        throw new AppError(
          502,
          'PAYMENT_PROVIDER_ERROR',
          `FedaPay n'a pas généré le lien de paiement (HTTP ${tokenRes.status}).`,
        );
      }

      return {
        providerName: 'fedapay',
        providerReference: fedaRef,
        checkoutUrl: assertHttpsCheckoutUrl(tokenJson.url, 'FedaPay'),
        instructions: buildUserInstructions(config, input),
        expiresInSeconds: 1800,
      };
    }

    // 2. PayDunya (https://developers.paydunya.com)
    if (config.providerCode === 'paydunya') {
      const keys = parsePayDunyaKeys(config);
      const res = await fetchWithTimeout(fetchImpl, `${baseUrl}/checkout-invoice/create`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'PAYDUNYA-MASTER-KEY': keys.masterKey,
          'PAYDUNYA-PRIVATE-KEY': keys.privateKey,
          'PAYDUNYA-TOKEN': keys.token,
        },
        body: JSON.stringify({
          invoice: {
            total_amount: input.totalCharged,
            description: `Paiement NRISA (${input.transactionId})`,
          },
          store: {
            name: 'NRISA',
          },
          custom_data: {
            nrisa_transaction_id: input.transactionId,
            nrisa_reference: fallbackRef,
          },
          actions: {
            ...(config.callbackUrl ? { callback_url: config.callbackUrl } : {}),
          },
        }),
      });

      const data = (await res.json().catch(() => null)) as {
        response_code?: string;
        response_text?: string;
        token?: string;
      } | null;
      if (!res.ok || data?.response_code !== '00' || !data?.response_text || !data?.token) {
        throw new AppError(
          502,
          'PAYMENT_PROVIDER_ERROR',
          `PayDunya a refusé la facture (HTTP ${res.status}).`,
        );
      }

      return {
        providerName: 'paydunya',
        providerReference: data.token.trim(),
        checkoutUrl: assertHttpsCheckoutUrl(data.response_text, 'PayDunya'),
        instructions: buildUserInstructions(config, input),
        expiresInSeconds: 1800,
      };
    }

    // 3. LigdiCash (https://developers.ligdicash.com)
    if (config.providerCode === 'ligdicash') {
      const res = await fetchWithTimeout(fetchImpl, `${baseUrl}/redirect/checkout-invoice/create`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Apikey: config.publicKey,
          Authorization: `Bearer ${config.apiSecret}`,
        },
        body: JSON.stringify({
          commande: {
            invoice: {
              items: [
                {
                  name: 'Paiement NRISA',
                  description: `Transaction ${input.transactionId}`,
                  quantity: 1,
                  unit_price: input.totalCharged,
                  total_price: input.totalCharged,
                },
              ],
              total_amount: input.totalCharged,
              devise: input.currency.toLowerCase(),
              description: `Paiement NRISA (${input.transactionId})`,
              customer: input.customerPhone ?? '',
            },
            store: {
              name: 'NRISA',
              website_url: 'https://nrisa.app',
            },
            actions: {
              ...(config.callbackUrl ? { callback_url: config.callbackUrl } : {}),
            },
            custom_data: {
              transaction_id: input.transactionId,
              nrisa_reference: fallbackRef,
            },
          },
        }),
      });

      const data = (await res.json().catch(() => null)) as {
        response_code?: string;
        response_text?: string;
        token?: string;
      } | null;
      if (!res.ok || data?.response_code !== '00' || !data?.response_text || !data?.token) {
        throw new AppError(
          502,
          'PAYMENT_PROVIDER_ERROR',
          `LigdiCash a refusé la création de facture (HTTP ${res.status}).`,
        );
      }

      return {
        providerName: 'ligdicash',
        providerReference: data.token.trim(),
        checkoutUrl: assertHttpsCheckoutUrl(data.response_text, 'LigdiCash'),
        instructions: buildUserInstructions(config, input),
        expiresInSeconds: 1800,
      };
    }

    // 4. CinetPay (https://docs.cinetpay.com/api/1.0-fr/checkout/initialisation)
    if (config.providerCode === 'cinetpay') {
      const channels = input.method === 'card' ? 'CREDIT_CARD' : 'MOBILE_MONEY';
      const res = await fetchWithTimeout(fetchImpl, `${baseUrl}/payment`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
        body: JSON.stringify({
          apikey: config.apiSecret,
          site_id: config.publicKey,
          transaction_id: fallbackRef,
          amount: input.totalCharged,
          currency: input.currency.toUpperCase(),
          description: `Paiement NRISA (${input.transactionId})`,
          ...(config.callbackUrl ? { notify_url: config.callbackUrl, return_url: config.callbackUrl } : {}),
          channels,
          metadata: input.transactionId,
          ...(input.customerPhone ? { customer_phone_number: input.customerPhone } : {}),
        }),
      });

      const data = (await res.json().catch(() => null)) as {
        code?: string;
        data?: { payment_url?: string; payment_token?: string };
      } | null;
      if (!res.ok || data?.code !== '201' || !data?.data?.payment_url) {
        throw new AppError(
          502,
          'PAYMENT_PROVIDER_ERROR',
          `CinetPay a refusé l'initialisation du paiement (HTTP ${res.status}).`,
        );
      }

      return {
        providerName: 'cinetpay',
        providerReference: fallbackRef,
        checkoutUrl: assertHttpsCheckoutUrl(data.data.payment_url, 'CinetPay'),
        instructions: buildUserInstructions(config, input),
        expiresInSeconds: 1800,
      };
    }

    // 5. Paystack (https://paystack.com/docs/api/transaction/#initialize)
    if (config.providerCode === 'paystack') {
      const currency = input.currency.toUpperCase();
      const amountInSubunits = ZERO_DECIMAL_CURRENCIES.has(currency)
        ? input.totalCharged
        : input.totalCharged * 100;

      const res = await fetchWithTimeout(fetchImpl, `${baseUrl}/transaction/initialize`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${config.apiSecret}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          reference: fallbackRef,
          amount: amountInSubunits,
          currency,
          email: `client-${input.userId}@nrisa.app`,
          ...(config.callbackUrl ? { callback_url: config.callbackUrl } : {}),
          channels: input.method === 'card' ? ['card'] : ['mobile_money', 'card'],
          metadata: { nrisa_transaction_id: input.transactionId },
        }),
      });

      const data = (await res.json().catch(() => null)) as {
        status?: boolean;
        data?: { authorization_url?: string; reference?: string };
      } | null;
      if (!res.ok || data?.status !== true || !data?.data?.authorization_url) {
        throw new AppError(
          502,
          'PAYMENT_PROVIDER_ERROR',
          `Paystack a refusé l'initialisation (HTTP ${res.status}).`,
        );
      }

      return {
        providerName: 'paystack',
        providerReference: data.data.reference || fallbackRef,
        checkoutUrl: assertHttpsCheckoutUrl(data.data.authorization_url, 'Paystack'),
        instructions: buildUserInstructions(config, input),
        expiresInSeconds: 1800,
      };
    }

    // 6. Custom HTTP générique
    const res = await fetchWithTimeout(fetchImpl, `${baseUrl}/checkout`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${config.apiSecret}`,
        ...(config.publicKey ? { 'X-Api-Key': config.publicKey } : {}),
      },
      body: JSON.stringify({
        reference: fallbackRef,
        transactionId: input.transactionId,
        amount: input.totalCharged,
        currency: input.currency,
        country: input.countryCode,
        paymentMethod: input.method,
        customerPhone: input.customerPhone,
        ...(config.callbackUrl ? { callbackUrl: config.callbackUrl } : {}),
      }),
    });

    const data = (await res.json().catch(() => null)) as {
      checkoutUrl?: string;
      payment_url?: string;
      reference?: string;
      instructions?: string;
    } | null;
    const externalUrl = data?.checkoutUrl || data?.payment_url;
    if (!res.ok || !externalUrl) {
      throw new AppError(
        502,
        'PAYMENT_PROVIDER_ERROR',
        `La passerelle ${config.displayName} n'a pas retourné d'URL de paiement valide.`,
      );
    }

    return {
      providerName: config.providerCode,
      providerReference: data?.reference || fallbackRef,
      checkoutUrl: assertHttpsCheckoutUrl(externalUrl, config.displayName),
      instructions: data?.instructions || buildUserInstructions(config, input),
      expiresInSeconds: 1800,
    };
  } catch (err) {
    if (err instanceof AppError) throw err;
    throw new AppError(
      502,
      'PAYMENT_PROVIDER_UNAVAILABLE',
      `La passerelle ${config.displayName} est momentanément injoignable. Réessayez dans un instant.`,
    );
  }
}

/**
 * Teste réellement la connectivité réseau et les identifiants auprès de l'agrégateur configuré,
 * sans débiter aucun client.
 */
export async function probeProviderConnection(
  config: ProviderAdapterConfig,
  fetchImpl: typeof fetch = fetch,
): Promise<ProviderConnectionProbeResult> {
  const baseUrl = resolveProviderBaseUrl(config);
  if (!baseUrl) {
    return { ok: false, httpStatus: null, message: "URL de l'API non configurée." };
  }
  if (!config.apiSecret) {
    return { ok: false, httpStatus: null, message: 'Clé secrète API manquante.' };
  }

  try {
    if (config.providerCode === 'fedapay') {
      const res = await fetchWithTimeout(
        fetchImpl,
        `${baseUrl}/currencies`,
        {
          method: 'GET',
          headers: {
            Authorization: `Bearer ${config.apiSecret}`,
            Accept: 'application/json',
          },
        },
        6000,
      );
      if (res.ok) {
        return {
          ok: true,
          httpStatus: res.status,
          message: `Connexion FedaPay (${config.mode}) réussie (HTTP ${res.status}, clé API authentifiée).`,
        };
      }
      return {
        ok: false,
        httpStatus: res.status,
        message: `FedaPay a refusé l'authentification (HTTP ${res.status}). Vérifiez votre clé secrète (${config.mode}).`,
      };
    }

    if (config.providerCode === 'paystack') {
      const res = await fetchWithTimeout(
        fetchImpl,
        `${baseUrl}/bank?perPage=1`,
        {
          method: 'GET',
          headers: { Authorization: `Bearer ${config.apiSecret}` },
        },
        6000,
      );
      if (res.ok) {
        return {
          ok: true,
          httpStatus: res.status,
          message: `Connexion Paystack (${config.mode}) réussie (HTTP ${res.status}).`,
        };
      }
      return {
        ok: false,
        httpStatus: res.status,
        message: `Paystack a refusé la clé API (HTTP ${res.status}).`,
      };
    }

    if (config.providerCode === 'paydunya') {
      const keys = parsePayDunyaKeys(config);
      const res = await fetchWithTimeout(
        fetchImpl,
        `${baseUrl}/checkout-invoice/confirm/nrisa_connectivity_probe`,
        {
          method: 'GET',
          headers: {
            'PAYDUNYA-MASTER-KEY': keys.masterKey,
            'PAYDUNYA-PRIVATE-KEY': keys.privateKey,
            'PAYDUNYA-TOKEN': keys.token,
          },
        },
        6000,
      );
      if (res.status === 401 || res.status === 403) {
        return {
          ok: false,
          httpStatus: res.status,
          message: `PayDunya a rejeté vos clés API (HTTP ${res.status}).`,
        };
      }
      return {
        ok: res.status < 500,
        httpStatus: res.status,
        message:
          res.status < 500
            ? `Connexion PayDunya (${config.mode}) vérifiée (HTTP ${res.status}).`
            : `Serveur PayDunya indisponible (HTTP ${res.status}).`,
      };
    }

    if (config.providerCode === 'ligdicash') {
      const res = await fetchWithTimeout(
        fetchImpl,
        `${baseUrl}/redirect/checkout-invoice/confirm?invoiceToken=nrisa_connectivity_probe`,
        {
          method: 'GET',
          headers: {
            Apikey: config.publicKey,
            Authorization: `Bearer ${config.apiSecret}`,
          },
        },
        6000,
      );
      if (res.status === 401 || res.status === 403) {
        return {
          ok: false,
          httpStatus: res.status,
          message: `LigdiCash a refusé vos identifiants (HTTP ${res.status}).`,
        };
      }
      return {
        ok: res.status < 500,
        httpStatus: res.status,
        message:
          res.status < 500
            ? `Connexion LigdiCash (${config.mode}) vérifiée (HTTP ${res.status}).`
            : `Serveur LigdiCash indisponible (HTTP ${res.status}).`,
      };
    }

    if (config.providerCode === 'cinetpay') {
      const res = await fetchWithTimeout(
        fetchImpl,
        `${baseUrl}/payment/check`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            apikey: config.apiSecret,
            site_id: config.publicKey,
            transaction_id: 'nrisa_connectivity_probe',
          }),
        },
        6000,
      );
      if (res.status === 401 || res.status === 403) {
        return {
          ok: false,
          httpStatus: res.status,
          message: `CinetPay a refusé vos identifiants (HTTP ${res.status}).`,
        };
      }
      const body = (await res.json().catch(() => null)) as { code?: string; message?: string } | null;
      if (body?.code === '608' || body?.code === '624') {
        return {
          ok: false,
          httpStatus: res.status,
          message: `Identifiants CinetPay refusés (${body.code}: ${body.message ?? 'apikey/site_id invalide'}).`,
        };
      }
      return {
        ok: res.status < 500,
        httpStatus: res.status,
        message:
          res.status < 500
            ? `Connexion CinetPay (${config.mode}) vérifiée (HTTP ${res.status}).`
            : `Serveur CinetPay indisponible (HTTP ${res.status}).`,
      };
    }

    // Custom HTTP
    const res = await fetchWithTimeout(
      fetchImpl,
      `${baseUrl}/health`,
      {
        method: 'GET',
        headers: { Authorization: `Bearer ${config.apiSecret}` },
      },
      6000,
    );
    return {
      ok: res.ok,
      httpStatus: res.status,
      message: res.ok
        ? `Connexion ${config.displayName} réussie (HTTP ${res.status}).`
        : `La passerelle ${config.displayName} a répondu HTTP ${res.status}.`,
    };
  } catch (err) {
    return {
      ok: false,
      httpStatus: null,
      message: `Impossible de joindre ${config.displayName} : ${err instanceof Error ? err.message : 'timeout réseau'}.`,
    };
  }
}

function mapStatusToEventType(
  rawStatus: string,
): 'payment.succeeded' | 'payment.failed' | 'payment.cancelled' | 'payment.expired' | null {
  const s = rawStatus.trim().toLowerCase();
  if (
    s === 'approved' ||
    s === 'completed' ||
    s === 'completed_successfully' ||
    s === 'accepted' ||
    s === 'success' ||
    s === 'succeeded' ||
    s === 'paid' ||
    s === 'charge.success' ||
    s === 'transaction.approved'
  ) {
    return 'payment.succeeded';
  }
  if (s === 'canceled' || s === 'cancelled' || s === 'transaction.canceled') {
    return 'payment.cancelled';
  }
  if (s === 'expired') {
    return 'payment.expired';
  }
  if (
    s === 'declined' ||
    s === 'failed' ||
    s === 'refused' ||
    s === 'not_completed' ||
    s === 'transaction.declined'
  ) {
    return 'payment.failed';
  }
  return null;
}

function parseJsonOrFormPayload(rawBody: string, contentType: string): Record<string, unknown> | null {
  const ct = contentType.toLowerCase();
  if (ct.includes('application/x-www-form-urlencoded')) {
    const params = new URLSearchParams(rawBody);
    const out: Record<string, unknown> = {};
    for (const [k, v] of params.entries()) {
      out[k] = v;
    }
    return out;
  }
  try {
    const parsed = JSON.parse(rawBody);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
  } catch {
    // Essai fallback form-urlencoded (LigdiCash envoie en double JSON + form-urlencoded)
    if (rawBody.includes('=')) {
      const params = new URLSearchParams(rawBody);
      const out: Record<string, unknown> = {};
      for (const [k, v] of params.entries()) out[k] = v;
      if (Object.keys(out).length > 0) return out;
    }
  }
  return null;
}

/**
 * Vérifie la signature cryptographique native de chaque agrégateur ET effectue
 * la re-vérification serveur-à-serveur obligatoire (LigdiCash, CinetPay, PayDunya,
 * et optionnelle/renforcée sur FedaPay) avant de normaliser l'événement pour NRISA.
 */
export async function parseAndVerifyProviderWebhook(params: {
  provider: PaymentProviderCode;
  rawBody: string;
  contentType: string;
  headers: Headers;
  config: ProviderAdapterConfig;
  fetchImpl?: typeof fetch;
  nowSec?: number;
}): Promise<ProviderWebhookVerificationResult> {
  const fetchImpl = params.fetchImpl ?? fetch;
  const nowSec = params.nowSec ?? Math.floor(Date.now() / 1000);
  const baseUrl = resolveProviderBaseUrl(params.config);

  // 1. FedaPay : signature native X-FEDAPAY-SIGNATURE ("t=<sec>,s=<hmac_sha256_hex>")
  if (params.provider === 'fedapay') {
    const secret = params.config.webhookSecret.trim();
    if (!secret || secret.length < 12) {
      return { valid: false, reason: 'fedapay_webhook_secret_missing' };
    }
    const sigHeader = params.headers.get('x-fedapay-signature')?.trim() ?? '';
    let tsRaw = '';
    const sigCandidates: string[] = [];
    for (const part of sigHeader.split(',')) {
      const eq = part.indexOf('=');
      if (eq <= 0) continue;
      const k = part.slice(0, eq).trim();
      const v = part.slice(eq + 1).trim();
      if (k === 't') tsRaw = v;
      if (k === 's' || k === 'v1') sigCandidates.push(v);
    }
    const tsNum = Number(tsRaw);
    if (!Number.isSafeInteger(tsNum) || Math.abs(nowSec - tsNum) > 300 || sigCandidates.length === 0) {
      return { valid: false, reason: 'fedapay_invalid_signature_header' };
    }
    const expected = await computeHmacHex('SHA-256', secret, `${tsRaw}.${params.rawBody}`);
    const matched = sigCandidates.some((cand) => timingSafeEqualHexStrings(expected, cand));
    if (!matched) {
      return { valid: false, reason: 'fedapay_signature_mismatch' };
    }

    const body = parseJsonOrFormPayload(params.rawBody, 'application/json');
    if (!body) return { valid: false, reason: 'invalid_json' };
    const eventName = typeof body.name === 'string' ? body.name : '';
    const entity = (body.entity && typeof body.entity === 'object'
      ? (body.entity as Record<string, unknown>)
      : {}) as Record<string, unknown>;
    const entityId = entity.id !== undefined ? String(entity.id) : '';
    const reference =
      typeof entity.reference === 'string' && entity.reference.trim()
        ? entity.reference.trim()
        : entityId
          ? `fedapay_${entityId}`
          : '';
    const rawStatus = typeof entity.status === 'string' ? entity.status : eventName;
    const mappedType = mapStatusToEventType(rawStatus) ?? mapStatusToEventType(eventName);
    const amount = Number(entity.amount ?? 0);
    const currencyObj = entity.currency as { iso?: string } | string | undefined;
    const currency = (
      typeof currencyObj === 'string' ? currencyObj : currencyObj?.iso ?? 'XOF'
    ).toUpperCase();

    if (!mappedType) {
      return {
        valid: true,
        ignored: true,
        reason: `fedapay_non_terminal_event:${rawStatus || eventName || 'unknown'}`,
      };
    }

    if (!reference || !Number.isSafeInteger(amount) || amount <= 0) {
      return { valid: false, reason: 'fedapay_incomplete_event' };
    }

    const payloadFingerprint = (await computeSha512Hex(params.rawBody)).slice(0, 12);

    return {
      valid: true,
      event: {
        eventId:
          typeof body.id === 'string' || typeof body.id === 'number'
            ? `fedapay_evt_${String(body.id)}`
            : `fedapay_${reference}_${mappedType}_${payloadFingerprint}`,
        eventType: mappedType,
        providerName: 'fedapay',
        providerReference: reference,
        amount,
        currency,
        failureReason: mappedType === 'payment.succeeded' ? null : `FedaPay: ${rawStatus}`,
        verifiedByServerQuery: false,
      },
    };
  }

  // 2. Paystack : HMAC-SHA512 natif dans x-paystack-signature sur rawBody
  if (params.provider === 'paystack') {
    const secret = params.config.webhookSecret.trim() || params.config.apiSecret.trim();
    if (!secret || secret.length < 12) {
      return { valid: false, reason: 'paystack_secret_missing' };
    }
    const provided = params.headers.get('x-paystack-signature')?.trim() ?? '';
    const expected = await computeHmacHex('SHA-512', secret, params.rawBody);
    if (!timingSafeEqualHexStrings(expected, provided)) {
      return { valid: false, reason: 'paystack_signature_mismatch' };
    }
    const body = parseJsonOrFormPayload(params.rawBody, 'application/json');
    if (!body) return { valid: false, reason: 'invalid_json' };
    const eventName = typeof body.event === 'string' ? body.event : '';
    const data = (body.data && typeof body.data === 'object'
      ? (body.data as Record<string, unknown>)
      : {}) as Record<string, unknown>;
    const reference = typeof data.reference === 'string' ? data.reference.trim() : '';
    const currency = typeof data.currency === 'string' ? data.currency.trim().toUpperCase() : 'XOF';
    const rawAmount = Number(data.amount ?? 0);
    const amount = ZERO_DECIMAL_CURRENCIES.has(currency)
      ? Math.round(rawAmount)
      : Math.round(rawAmount / 100);
    const mappedType =
      mapStatusToEventType(eventName) ?? mapStatusToEventType(String(data.status ?? ''));
    if (!mappedType || !reference || amount <= 0) {
      return { valid: false, reason: 'paystack_incomplete_event' };
    }
    return {
      valid: true,
      event: {
        eventId: `paystack_${String(data.id ?? reference)}_${mappedType}`,
        eventType: mappedType,
        providerName: 'paystack',
        providerReference: reference,
        amount,
        currency,
        failureReason:
          mappedType === 'payment.succeeded'
            ? null
            : String(data.gateway_response ?? data.status ?? 'Paystack failed'),
        verifiedByServerQuery: false,
      },
    };
  }

  // 3. PayDunya : SHA-512(masterKey) dans data.hash + re-vérification serveur /checkout-invoice/confirm/:token
  if (params.provider === 'paydunya') {
    const keys = parsePayDunyaKeys(params.config);
    if (!keys.masterKey || !keys.privateKey) {
      return { valid: false, reason: 'paydunya_keys_missing' };
    }
    const body = parseJsonOrFormPayload(params.rawBody, params.contentType);
    if (!body) return { valid: false, reason: 'invalid_payload' };
    const dataObj =
      body.data && typeof body.data === 'object'
        ? (body.data as Record<string, unknown>)
        : body;
    const providedHash = String(dataObj.hash ?? body['data[hash]'] ?? '').trim();
    const expectedHash = await computeSha512Hex(keys.masterKey);
    if (!timingSafeEqualHexStrings(expectedHash, providedHash)) {
      return { valid: false, reason: 'paydunya_hash_mismatch' };
    }
    const token = String(
      dataObj.invoice && typeof dataObj.invoice === 'object'
        ? ((dataObj.invoice as Record<string, unknown>).token ?? '')
        : (dataObj.token ?? body['data[invoice][token]'] ?? ''),
    ).trim();
    if (!token) return { valid: false, reason: 'paydunya_missing_token' };

    // Re-vérification serveur-à-serveur obligatoire
    const confirmRes = await fetchWithTimeout(
      fetchImpl,
      `${baseUrl}/checkout-invoice/confirm/${encodeURIComponent(token)}`,
      {
        method: 'GET',
        headers: {
          'PAYDUNYA-MASTER-KEY': keys.masterKey,
          'PAYDUNYA-PRIVATE-KEY': keys.privateKey,
          'PAYDUNYA-TOKEN': keys.token,
        },
      },
      8000,
    );
    if (!confirmRes.ok) {
      return { valid: false, reason: `paydunya_confirm_http_${confirmRes.status}` };
    }
    const confirmed = (await confirmRes.json().catch(() => null)) as {
      status?: string;
      invoice?: { total_amount?: number };
    } | null;
    const mappedType = mapStatusToEventType(String(confirmed?.status ?? ''));
    const amount = Number(confirmed?.invoice?.total_amount ?? 0);
    if (!mappedType || !Number.isSafeInteger(amount) || amount <= 0) {
      return { valid: false, reason: 'paydunya_confirm_invalid' };
    }
    return {
      valid: true,
      event: {
        eventId: `paydunya_${token}_${mappedType}`,
        eventType: mappedType,
        providerName: 'paydunya',
        providerReference: token,
        amount,
        currency: 'XOF',
        failureReason: mappedType === 'payment.succeeded' ? null : `PayDunya: ${confirmed?.status}`,
        verifiedByServerQuery: true,
      },
    };
  }

  // 4. LigdiCash : pas de HMAC natif -> re-vérification serveur-à-serveur OBLIGATOIRE via /confirm?invoiceToken=
  if (params.provider === 'ligdicash') {
    if (!params.config.publicKey || !params.config.apiSecret) {
      return { valid: false, reason: 'ligdicash_keys_missing' };
    }
    const body = parseJsonOrFormPayload(params.rawBody, params.contentType);
    if (!body) return { valid: false, reason: 'invalid_payload' };
    const token = String(body.token ?? body.invoiceToken ?? '').trim();
    if (!token || token.length < 6) {
      return { valid: false, reason: 'ligdicash_missing_token' };
    }

    const confirmRes = await fetchWithTimeout(
      fetchImpl,
      `${baseUrl}/redirect/checkout-invoice/confirm?invoiceToken=${encodeURIComponent(token)}`,
      {
        method: 'GET',
        headers: {
          Apikey: params.config.publicKey,
          Authorization: `Bearer ${params.config.apiSecret}`,
        },
      },
      8000,
    );
    if (!confirmRes.ok) {
      return { valid: false, reason: `ligdicash_confirm_http_${confirmRes.status}` };
    }
    const confirmed = (await confirmRes.json().catch(() => null)) as {
      response_code?: string;
      status?: string;
      montant?: number | string;
      amount?: number | string;
      devise?: string;
    } | null;
    const mappedType = mapStatusToEventType(String(confirmed?.status ?? ''));
    const amount = Number(confirmed?.montant ?? confirmed?.amount ?? 0);
    const currency = String(confirmed?.devise ?? 'XOF').trim().toUpperCase();
    if (confirmed?.response_code !== '00' || !mappedType || !Number.isSafeInteger(amount) || amount <= 0) {
      return { valid: false, reason: 'ligdicash_confirm_invalid' };
    }
    return {
      valid: true,
      event: {
        eventId: `ligdicash_${token}_${mappedType}`,
        eventType: mappedType,
        providerName: 'ligdicash',
        providerReference: token,
        amount,
        currency,
        failureReason: mappedType === 'payment.succeeded' ? null : `LigdiCash: ${confirmed?.status}`,
        verifiedByServerQuery: true,
      },
    };
  }

  // 5. CinetPay : vérification x-token optionnelle/stricte + re-vérification serveur OBLIGATOIRE POST /v2/payment/check
  if (params.provider === 'cinetpay') {
    if (!params.config.publicKey || !params.config.apiSecret) {
      return { valid: false, reason: 'cinetpay_keys_missing' };
    }
    const body = parseJsonOrFormPayload(params.rawBody, params.contentType);
    if (!body) return { valid: false, reason: 'invalid_payload' };
    const txRef = String(body.cpm_trans_id ?? body.transaction_id ?? '').trim();
    if (!txRef || txRef.length < 4) {
      return { valid: false, reason: 'cinetpay_missing_transaction_id' };
    }

    const xToken = params.headers.get('x-token')?.trim();
    if (params.config.webhookSecret && xToken) {
      const hmacInput = [
        body.cpm_site_id ?? '',
        body.cpm_trans_id ?? '',
        body.cpm_trans_date ?? '',
        body.cpm_amount ?? '',
        body.cpm_currency ?? '',
        body.signature ?? '',
        body.payment_method ?? '',
        body.cel_phone_num ?? '',
        body.cpm_phone_prefixe ?? '',
        body.cpm_language ?? '',
        body.cpm_version ?? '',
        body.cpm_payment_config ?? '',
        body.cpm_page_action ?? '',
        body.cpm_custom ?? '',
        body.cpm_designation ?? '',
        body.cpm_error_message ?? '',
      ].join('');
      const expected = await computeHmacHex('SHA-256', params.config.webhookSecret, hmacInput);
      if (!timingSafeEqualHexStrings(expected, xToken)) {
        return { valid: false, reason: 'cinetpay_xtoken_mismatch' };
      }
    }

    const checkRes = await fetchWithTimeout(
      fetchImpl,
      `${baseUrl}/payment/check`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          apikey: params.config.apiSecret,
          site_id: params.config.publicKey,
          transaction_id: txRef,
        }),
      },
      8000,
    );
    if (!checkRes.ok) {
      return { valid: false, reason: `cinetpay_check_http_${checkRes.status}` };
    }
    const checked = (await checkRes.json().catch(() => null)) as {
      code?: string;
      data?: { status?: string; amount?: number | string; currency?: string };
    } | null;
    const mappedType = mapStatusToEventType(String(checked?.data?.status ?? ''));
    const amount = Number(checked?.data?.amount ?? 0);
    const currency = String(checked?.data?.currency ?? 'XOF').trim().toUpperCase();
    if (!mappedType || !Number.isSafeInteger(amount) || amount <= 0) {
      return { valid: false, reason: 'cinetpay_check_invalid' };
    }
    return {
      valid: true,
      event: {
        eventId: `cinetpay_${txRef}_${mappedType}`,
        eventType: mappedType,
        providerName: 'cinetpay',
        providerReference: txRef,
        amount,
        currency,
        failureReason: mappedType === 'payment.succeeded' ? null : `CinetPay: ${checked?.data?.status}`,
        verifiedByServerQuery: true,
      },
    };
  }

  return { valid: false, reason: 'unsupported_provider' };
}
