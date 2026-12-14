import { AppError } from './errors';
import type { EnvBindings } from '../types/env';

export interface TurnstileVerifyParams {
  token: string;
  remoteIp: string | null;
  secretKey: string;
}

export interface TurnstileVerificationResult {
  success: boolean;
  errorCodes?: string[];
}

export interface TurnstileVerifier {
  verify(params: TurnstileVerifyParams): Promise<TurnstileVerificationResult>;
}

const TURNSTILE_VERIFY_URL = 'https://challenges.cloudflare.com/turnstile/v0/siteverify';

export class CloudflareTurnstileVerifier implements TurnstileVerifier {
  async verify(params: TurnstileVerifyParams): Promise<TurnstileVerificationResult> {
    const body = new URLSearchParams({
      secret: params.secretKey,
      response: params.token,
      ...(params.remoteIp ? { remoteip: params.remoteIp } : {}),
    });

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 5000);
    try {
      const res = await fetch(TURNSTILE_VERIFY_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: body.toString(),
        signal: controller.signal,
      });

      if (!res.ok) {
        return { success: false, errorCodes: [`http-${res.status}`] };
      }

      const data = (await res.json()) as {
        success?: boolean;
        'error-codes'?: string[];
      };

      return {
        success: data.success === true,
        errorCodes: Array.isArray(data['error-codes']) ? data['error-codes'] : undefined,
      };
    } catch {
      return { success: false, errorCodes: ['network-error'] };
    } finally {
      clearTimeout(timeout);
    }
  }
}

export async function verifyTurnstileProtection(params: {
  env: EnvBindings;
  token: string | undefined;
  remoteIp: string | null;
  verifier: TurnstileVerifier;
}): Promise<{ checked: boolean; errorCodes?: string[] }> {
  const secretKey = params.env.TURNSTILE_SECRET_KEY?.trim();
  const isProdLike =
    params.env.ENVIRONMENT === 'production' || params.env.ENVIRONMENT === 'staging';

  if (!secretKey) {
    if (isProdLike) {
      throw new AppError(
        500,
        'SERVER_MISCONFIGURED',
        'Configuration de protection anti-bot manquante.',
      );
    }
    return { checked: false };
  }

  const cleanToken = params.token?.trim();
  if (!cleanToken) {
    throw new AppError(
      403,
      'TURNSTILE_REQUIRED',
      'Vérification de sécurité requise. Veuillez réessayer.',
    );
  }

  const result = await params.verifier.verify({
    token: cleanToken,
    remoteIp: params.remoteIp,
    secretKey,
  });

  if (!result.success) {
    throw new AppError(
      403,
      'TURNSTILE_FAILED',
      'Vérification de sécurité échouée. Veuillez réessayer.',
      { errorCodes: result.errorCodes ?? [] },
    );
  }

  return { checked: true };
}
