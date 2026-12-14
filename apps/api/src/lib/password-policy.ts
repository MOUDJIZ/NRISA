export const MIN_PASSWORD_LENGTH = 12;
export const MAX_PASSWORD_LENGTH = 256;

/**
 * Liste de mots de passe fréquemment divulgués (>= 12 caractères ou motifs triviaux)
 * normalisés en minuscules pour blocage immédiat hors-ligne.
 */
const BREACHED_PASSWORDS = new Set<string>([
  '123456789012',
  '1234567890123',
  '1234567891011',
  '000000000000',
  '111111111111',
  'aaaaaaaaaaaa',
  'password1234',
  'password12345',
  'password123456',
  'qwertyuiop12',
  'qwerty123456',
  'azertyuiop12',
  'azerty123456',
  'motdepasse12',
  'motdepasse123',
  'iloveyou1234',
  'admin1234567',
  'welcome12345',
  'letmein12345',
  'sunshine1234',
  'princess1234',
  'football1234',
  'abc123456789',
  'burkinafaso1',
  'ouagadougou1',
  'nrisa1234567',
]);

export interface PasswordValidationResult {
  valid: boolean;
  reason?: string;
}

export function validatePasswordStrength(password: string): PasswordValidationResult {
  if (password.length < MIN_PASSWORD_LENGTH) {
    return {
      valid: false,
      reason: `Le mot de passe doit contenir au moins ${MIN_PASSWORD_LENGTH} caractères.`,
    };
  }

  if (password.length > MAX_PASSWORD_LENGTH) {
    return {
      valid: false,
      reason: 'Le mot de passe est trop long.',
    };
  }

  const normalized = password.trim().toLowerCase();

  // Refuser un mot de passe composé d'un seul caractère répété (ex. "aaaaaaaaaaaa")
  if (new Set(normalized).size <= 2) {
    return {
      valid: false,
      reason: 'Ce mot de passe est trop prévisible ou figure dans des listes divulguées.',
    };
  }

  if (BREACHED_PASSWORDS.has(normalized)) {
    return {
      valid: false,
      reason: 'Ce mot de passe figure dans les listes de mots de passe divulgués.',
    };
  }

  return { valid: true };
}
