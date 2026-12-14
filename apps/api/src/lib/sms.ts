import { Logger } from './logger';

export type OtpPurpose = 'register' | 'login' | 'reset_password';
export type SmsPurpose = OtpPurpose | 'security_alert' | 'notification';

export interface SmsMessage {
  to: string;
  body: string;
  purpose: SmsPurpose;
}

export interface SmsProvider {
  send(message: SmsMessage): Promise<void>;
}

/**
 * Générateur cryptographiquement sûr d'un code OTP à 6 chiffres (000000 - 999999).
 */
export function generateSixDigitOtp(): string {
  const buf = new Uint32Array(1);
  crypto.getRandomValues(buf);
  const value = (buf[0] ?? 0) % 1_000_000;
  return value.toString().padStart(6, '0');
}

export class MockSmsProvider implements SmsProvider {
  constructor(private readonly logger: Logger) {}

  async send(message: SmsMessage): Promise<void> {
    // En développement/test, on journalise uniquement la cible et l'usage, jamais le code en clair en production.
    this.logger.info('SMS OTP dispatched via mock provider', {
      to: message.to,
      purpose: message.purpose,
    });
  }
}
