import { describe, expect, it } from 'vitest';
import {
  generateOpaqueToken,
  hashPassword,
  sha256Hex,
  signAccessToken,
  verifyAccessToken,
  verifyPassword,
} from '../src/lib/crypto';
import { normalizeIdentifier, validateLoginPayload } from '../src/lib/validation';

describe('Crypto & Validation (Étape 1.1)', () => {
  it('hache et vérifie un mot de passe avec scrypt dans un délai adapté à Workers', async () => {
    const start = Date.now();
    const hash = await hashPassword('NrisaSecure#2026');
    const hashDuration = Date.now() - start;

    expect(hash.startsWith('scrypt$16384$8$1$')).toBe(true);
    expect(hashDuration).toBeLessThan(2000);

    expect(await verifyPassword('NrisaSecure#2026', hash)).toBe(true);
    expect(await verifyPassword('MauvaisMotDePasse', hash)).toBe(false);
    expect(await verifyPassword('NrisaSecure#2026', 'invalid-format')).toBe(false);
    expect(await verifyPassword('NrisaSecure#2026', 'scrypt$bad$8$1$aa$bb')).toBe(false);
    expect(await verifyPassword('NrisaSecure#2026', 'scrypt$16384$8$1$aa$zzzz')).toBe(false);
  });

  it('signe et vérifie un JWT HS256 (15 min) et rejette les jetons altérés ou expirés', async () => {
    const secret = 'test-jwt-secret-minimum-32-characters-ok';
    const { token, expiresIn } = await signAccessToken('usr_1', ['client'], secret);
    expect(expiresIn).toBe(900);

    const verified = await verifyAccessToken(token, secret);
    expect(verified?.sub).toBe('usr_1');
    expect(verified?.roles).toEqual(['client']);

    // Mauvais secret
    expect(await verifyAccessToken(token, 'autre-secret-totalement-different-32')).toBeNull();

    // Jeton altéré
    const parts = token.split('.');
    expect(await verifyAccessToken(`${parts[0]}.${parts[1]}.tampered`, secret)).toBeNull();
    expect(await verifyAccessToken('not.a.valid.jwt.token', secret)).toBeNull();

    // Jeton expiré
    const expired = await signAccessToken('usr_1', ['client'], secret, -5);
    expect(await verifyAccessToken(expired.token, secret)).toBeNull();
  });

  it('génère des jetons opaques uniques et leur empreinte SHA-256', async () => {
    const t1 = generateOpaqueToken();
    const t2 = generateOpaqueToken();
    expect(t1).not.toBe(t2);
    expect(t1).toHaveLength(64);
    const h1 = await sha256Hex(t1);
    expect(h1).toHaveLength(64);
    expect(h1).not.toBe(t1);
  });

  it('normalise les identifiants e-mail et téléphone (BF +226 et international)', () => {
    expect(normalizeIdentifier('  Client@NRISA.BF ')).toEqual({
      kind: 'email',
      value: 'client@nrisa.bf',
    });
    expect(normalizeIdentifier('70 12 34 56')).toEqual({
      kind: 'phone',
      value: '+22670123456',
    });
    expect(normalizeIdentifier('+225 07-08-09-10-11')).toEqual({
      kind: 'phone',
      value: '+2250708091011',
    });
    expect(normalizeIdentifier('')).toBeNull();
    expect(normalizeIdentifier('invalid-email@')).toBeNull();
    expect(normalizeIdentifier('abc')).toBeNull();
  });

  it('valide strictement le corps de connexion', () => {
    expect(() => validateLoginPayload(null)).toThrow();
    expect(() => validateLoginPayload([])).toThrow();
    expect(() => validateLoginPayload({ identifier: 123, password: 'x' })).toThrow();
    expect(() => validateLoginPayload({ identifier: 'bad', password: 'x' })).toThrow();
    expect(() => validateLoginPayload({ identifier: 'a@b.bf', password: '' })).toThrow();

    expect(
      validateLoginPayload({
        identifier: '70 00 00 01',
        password: 'ValidPassword123',
        deviceLabel: 'iPhone 16',
      }),
    ).toEqual({
      kind: 'phone',
      normalizedIdentifier: '+22670000001',
      password: 'ValidPassword123',
      deviceLabel: 'iPhone 16',
    });
  });
});
