import { AppError } from './errors';

export const MAX_KYC_ATTACHMENT_BYTES = 5 * 1024 * 1024;
export const ALLOWED_KYC_MIME_TYPES = new Set<string>([
  'image/jpeg',
  'image/png',
  'application/pdf',
]);

export interface StoredEncryptedAttachment {
  id: string;
  docType: string;
  fileName: string;
  mimeType: string;
  sizeBytes: number;
  sha256: string;
  r2Key: string;
  encrypted: true;
  uploadedAt: string;
}

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy.buffer;
}

async function deriveAesKey(keyMaterial: string): Promise<CryptoKey> {
  const hash = await crypto.subtle.digest(
    'SHA-256',
    new TextEncoder().encode(`nrisa-kyc-aes-v1:${keyMaterial}`),
  );
  return crypto.subtle.importKey('raw', hash, { name: 'AES-GCM' }, false, ['encrypt', 'decrypt']);
}

export async function sha256BytesHex(bytes: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', toArrayBuffer(bytes));
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
}

export function matchesMagicBytes(mimeType: string, bytes: Uint8Array): boolean {
  if (bytes.length < 4) return false;
  if (mimeType === 'image/jpeg') {
    return bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
  }
  if (mimeType === 'image/png') {
    return bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47;
  }
  if (mimeType === 'application/pdf') {
    return bytes[0] === 0x25 && bytes[1] === 0x50 && bytes[2] === 0x44 && bytes[3] === 0x46;
  }
  return false;
}

export function sanitizeFileName(rawName: string): string {
  const base = rawName.split(/[\\/]/).pop() ?? 'piece';
  const cleaned = base.replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 80);
  return cleaned || 'piece';
}

export async function encryptAttachmentBytes(
  plainBytes: Uint8Array,
  keyMaterial: string,
): Promise<Uint8Array> {
  const iv = new Uint8Array(12);
  crypto.getRandomValues(iv);
  const key = await deriveAesKey(keyMaterial);
  const cipher = new Uint8Array(
    await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, toArrayBuffer(plainBytes)),
  );
  // Format binaire : "NR1" (3 octets) + IV (12 octets) + ciphertext + tag GCM
  const packed = new Uint8Array(3 + iv.length + cipher.length);
  packed.set([0x4e, 0x52, 0x31], 0);
  packed.set(iv, 3);
  packed.set(cipher, 15);
  return packed;
}

export async function decryptAttachmentBytes(
  packed: Uint8Array,
  keyMaterial: string,
): Promise<Uint8Array> {
  if (packed.length <= 15 || packed[0] !== 0x4e || packed[1] !== 0x52 || packed[2] !== 0x31) {
    throw new AppError(500, 'DECRYPT_ERROR', 'Format de pièce chiffrée invalide.');
  }
  const iv = packed.slice(3, 15);
  const cipher = packed.slice(15);
  try {
    const key = await deriveAesKey(keyMaterial);
    const plain = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv },
      key,
      toArrayBuffer(cipher),
    );
    return new Uint8Array(plain);
  } catch {
    throw new AppError(500, 'DECRYPT_ERROR', 'Impossible de déchiffrer la pièce justificative.');
  }
}

export async function storeEncryptedKycAttachment(params: {
  bucket: R2Bucket;
  encryptionKey: string;
  userId: string;
  docType: string;
  fileName: string;
  mimeType: string;
  plainBytes: Uint8Array;
}): Promise<StoredEncryptedAttachment> {
  if (!ALLOWED_KYC_MIME_TYPES.has(params.mimeType)) {
    throw new AppError(
      400,
      'INVALID_FILE_TYPE',
      'Format non autorisé. Formats acceptés : JPEG, PNG ou PDF.',
    );
  }
  if (params.plainBytes.byteLength === 0 || params.plainBytes.byteLength > MAX_KYC_ATTACHMENT_BYTES) {
    throw new AppError(
      400,
      'INVALID_FILE_SIZE',
      'La taille du fichier doit être comprise entre 1 octet et 5 Mo.',
    );
  }
  if (!matchesMagicBytes(params.mimeType, params.plainBytes)) {
    throw new AppError(
      400,
      'INVALID_FILE_CONTENT',
      'Le contenu réel du fichier ne correspond pas au format déclaré.',
    );
  }

  const id = crypto.randomUUID();
  const safeName = sanitizeFileName(params.fileName);
  const r2Key = `kyc/${params.userId}/${id}.enc`;
  const sha256 = await sha256BytesHex(params.plainBytes);
  const encryptedBytes = await encryptAttachmentBytes(params.plainBytes, params.encryptionKey);
  const uploadedAt = new Date().toISOString();

  await params.bucket.put(r2Key, encryptedBytes, {
    httpMetadata: {
      contentType: 'application/octet-stream',
    },
    customMetadata: {
      userId: params.userId,
      docType: params.docType,
      mimeType: params.mimeType,
      sha256,
      encrypted: 'AES-256-GCM',
    },
  });

  return {
    id,
    docType: params.docType,
    fileName: safeName,
    mimeType: params.mimeType,
    sizeBytes: params.plainBytes.byteLength,
    sha256,
    r2Key,
    encrypted: true,
    uploadedAt,
  };
}
