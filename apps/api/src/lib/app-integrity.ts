import { AppError } from './errors';
import type { EnvBindings } from '../types/env';

export type IntegrityPlatform = 'ios' | 'android' | 'web' | 'other';
export type IntegrityProvider = 'app_attest' | 'play_integrity' | 'none';

export interface DeviceIntegrityInput {
  platform: IntegrityPlatform;
  provider: IntegrityProvider;
  attestationToken: string | null;
  deviceId: string;
  compromisedDetected: boolean;
  compromiseReasons: string[];
}

export interface IntegrityVerificationOutcome {
  verified: boolean;
  reason?: string;
}

export interface AppIntegrityVerifier {
  verify(input: DeviceIntegrityInput, env: EnvBindings): Promise<IntegrityVerificationOutcome>;
}

/**
 * Vérificateur par défaut des preuves App Attest (iOS) / Play Integrity (Android).
 * Un adaptateur distant Apple/Google complet peut être injecté via AppIntegrityVerifier.
 */
export class DefaultAppIntegrityVerifier implements AppIntegrityVerifier {
  async verify(
    input: DeviceIntegrityInput,
    _env: EnvBindings,
  ): Promise<IntegrityVerificationOutcome> {
    if (input.platform === 'ios' && input.provider === 'app_attest') {
      if (!input.attestationToken || input.attestationToken.length < 16) {
        return { verified: false, reason: 'missing_or_short_app_attest_token' };
      }
      return { verified: true };
    }

    if (input.platform === 'android' && input.provider === 'play_integrity') {
      if (!input.attestationToken || input.attestationToken.length < 16) {
        return { verified: false, reason: 'missing_or_short_play_integrity_token' };
      }
      return { verified: true };
    }

    return { verified: false, reason: 'no_hardware_attestation_provided' };
  }
}

const VALID_PLATFORMS = new Set<IntegrityPlatform>(['ios', 'android', 'web', 'other']);
const VALID_PROVIDERS = new Set<IntegrityProvider>(['app_attest', 'play_integrity', 'none']);

export function validateDeviceIntegrityPayload(body: unknown): DeviceIntegrityInput {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw new AppError(400, 'VALIDATION_ERROR', 'Corps de requête invalide.');
  }

  const record = body as Record<string, unknown>;
  const rawPlatform = typeof record.platform === 'string' ? record.platform.trim() : 'other';
  const rawProvider = typeof record.provider === 'string' ? record.provider.trim() : 'none';
  const rawDeviceId = record.deviceId;
  const rawToken = record.attestationToken;
  const rawCompromised = record.compromisedDetected;
  const rawReasons = record.compromiseReasons;

  const platform: IntegrityPlatform = VALID_PLATFORMS.has(rawPlatform as IntegrityPlatform)
    ? (rawPlatform as IntegrityPlatform)
    : 'other';

  const provider: IntegrityProvider = VALID_PROVIDERS.has(rawProvider as IntegrityProvider)
    ? (rawProvider as IntegrityProvider)
    : 'none';

  if (typeof rawDeviceId !== 'string' || rawDeviceId.trim().length < 4 || rawDeviceId.length > 128) {
    throw new AppError(400, 'VALIDATION_ERROR', 'Identifiant appareil invalide.');
  }

  const attestationToken =
    typeof rawToken === 'string' && rawToken.trim().length > 0
      ? rawToken.trim().slice(0, 4096)
      : null;

  const compromiseReasons = Array.isArray(rawReasons)
    ? rawReasons
        .filter((r): r is string => typeof r === 'string' && r.trim().length > 0)
        .slice(0, 10)
        .map((r) => r.trim().slice(0, 80))
    : [];

  return {
    platform,
    provider,
    attestationToken,
    deviceId: rawDeviceId.trim(),
    compromisedDetected: rawCompromised === true,
    compromiseReasons,
  };
}
