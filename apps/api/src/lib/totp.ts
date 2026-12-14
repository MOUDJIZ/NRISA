import { timingSafeEqualHex } from './crypto';

const BASE32_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
export const TOTP_PERIOD_SECONDS = 30;
export const TOTP_DIGITS = 6;

function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

function hexToBytes(hex: string): Uint8Array | null {
  if (hex.length % 2 !== 0 || !/^[0-9a-fA-F]+$/.test(hex)) {
    return null;
  }
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) {
    out[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

export function base32Encode(bytes: Uint8Array): string {
  let bits = 0;
  let value = 0;
  let output = '';

  for (const byte of bytes) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      output += BASE32_ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }

  if (bits > 0) {
    output += BASE32_ALPHABET[(value << (5 - bits)) & 31];
  }

  return output;
}

export function base32Decode(input: string): Uint8Array | null {
  const cleaned = input.toUpperCase().replace(/[\s=-]+/g, '');
  if (!cleaned) return null;

  let bits = 0;
  let value = 0;
  const bytes: number[] = [];

  for (const ch of cleaned) {
    const idx = BASE32_ALPHABET.indexOf(ch);
    if (idx === -1) return null;
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      bytes.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }

  return new Uint8Array(bytes);
}

export function generateTotpSecret(numBytes = 20): string {
  const bytes = new Uint8Array(numBytes);
  crypto.getRandomValues(bytes);
  return base32Encode(bytes);
}

export async function computeTotpCode(secretBase32: string, step: number): Promise<string> {
  const secretBytes = base32Decode(secretBase32);
  if (!secretBytes || secretBytes.length === 0) {
    throw new Error('Invalid Base32 TOTP secret');
  }

  const counter = new Uint8Array(8);
  let remaining = Math.floor(step);
  for (let i = 7; i >= 0; i--) {
    counter[i] = remaining & 0xff;
    remaining = Math.floor(remaining / 256);
  }

  const hmacKey = await crypto.subtle.importKey(
    'raw',
    secretBytes,
    { name: 'HMAC', hash: 'SHA-1' },
    false,
    ['sign'],
  );
  const digest = new Uint8Array(await crypto.subtle.sign('HMAC', hmacKey, counter));
  const offset = (digest[19] ?? 0) & 0x0f;

  const binary =
    (((digest[offset] ?? 0) & 0x7f) << 24) |
    (((digest[offset + 1] ?? 0) & 0xff) << 16) |
    (((digest[offset + 2] ?? 0) & 0xff) << 8) |
    ((digest[offset + 3] ?? 0) & 0xff);

  const otp = binary % 10 ** TOTP_DIGITS;
  return otp.toString().padStart(TOTP_DIGITS, '0');
}

export async function verifyTotpCode(params: {
  secretBase32: string;
  code: string;
  lastUsedStep?: number | null;
  nowMs?: number;
  windowSteps?: number;
}): Promise<{ valid: boolean; matchedStep?: number }> {
  const cleanCode = params.code.trim();
  if (!/^\d{6}$/.test(cleanCode)) {
    return { valid: false };
  }

  const nowMs = params.nowMs ?? Date.now();
  const currentStep = Math.floor(nowMs / 1000 / TOTP_PERIOD_SECONDS);
  const windowSteps = params.windowSteps ?? 1;

  const candidateOffsets: number[] = [0];
  for (let offset = 1; offset <= windowSteps; offset++) {
    candidateOffsets.push(-offset, offset);
  }

  const submittedHex = bytesToHex(new TextEncoder().encode(cleanCode));

  for (const offset of candidateOffsets) {
    const step = currentStep + offset;
    if (step < 0) continue;
    const expected = await computeTotpCode(params.secretBase32, step);
    const expectedHex = bytesToHex(new TextEncoder().encode(expected));

    if (timingSafeEqualHex(submittedHex, expectedHex)) {
      if (
        params.lastUsedStep !== null &&
        params.lastUsedStep !== undefined &&
        step <= params.lastUsedStep
      ) {
        return { valid: false };
      }
      return { valid: true, matchedStep: step };
    }
  }

  return { valid: false };
}

export function buildOtpAuthUri(params: {
  issuer: string;
  accountLabel: string;
  secretBase32: string;
}): string {
  const issuerEnc = encodeURIComponent(params.issuer);
  const labelEnc = encodeURIComponent(params.accountLabel);
  return `otpauth://totp/${issuerEnc}:${labelEnc}?secret=${params.secretBase32}&issuer=${issuerEnc}&algorithm=SHA1&digits=${TOTP_DIGITS}&period=${TOTP_PERIOD_SECONDS}`;
}

async function deriveAesKey(keyMaterial: string): Promise<CryptoKey> {
  const hash = await crypto.subtle.digest(
    'SHA-256',
    new TextEncoder().encode(`nrisa-totp-aes-v1:${keyMaterial}`),
  );
  return crypto.subtle.importKey('raw', hash, { name: 'AES-GCM' }, false, ['encrypt', 'decrypt']);
}

export async function encryptTotpSecret(plaintext: string, keyMaterial: string): Promise<string> {
  const iv = new Uint8Array(12);
  crypto.getRandomValues(iv);
  const key = await deriveAesKey(keyMaterial);
  const encrypted = new Uint8Array(
    await crypto.subtle.encrypt(
      { name: 'AES-GCM', iv },
      key,
      new TextEncoder().encode(plaintext),
    ),
  );
  return `v1:${bytesToHex(iv)}:${bytesToHex(encrypted)}`;
}

export async function decryptTotpSecret(ciphertext: string, keyMaterial: string): Promise<string | null> {
  const parts = ciphertext.split(':');
  if (parts.length !== 3 || parts[0] !== 'v1') {
    return null;
  }
  const iv = hexToBytes(parts[1] ?? '');
  const data = hexToBytes(parts[2] ?? '');
  if (!iv || !data || iv.length !== 12) {
    return null;
  }
  try {
    const key = await deriveAesKey(keyMaterial);
    const decrypted = await crypto.subtle.decrypt({ name: 'AES-GCM', iv }, key, data);
    return new TextDecoder().decode(decrypted);
  } catch {
    return null;
  }
}
