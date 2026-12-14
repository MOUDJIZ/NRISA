import { Hono } from 'hono';
import type { AppContext, EnvBindings } from '../types/env';
import { AppError } from '../lib/errors';
import {
  ALLOWED_KYC_MIME_TYPES,
  MAX_KYC_ATTACHMENT_BYTES,
  storeEncryptedKycAttachment,
  type StoredEncryptedAttachment,
} from '../lib/encrypted-attachments';
import { Logger } from '../lib/logger';
import { parseUserRoles } from '../lib/rbac';
import { recordSecurityEvent } from '../lib/security-alerts';
import { getSetting } from '../lib/settings';
import { MockSmsProvider, type SmsProvider } from '../lib/sms';
import { normalizePhoneOnly } from '../lib/validation';
import {
  requireAuth,
  requireRole,
  resolveDocsEncryptionKey,
} from '../middleware/auth';

type RequestedRole = 'seller' | 'courier';
type RoleRequestStatus = 'pending' | 'approved' | 'rejected' | 'suspended';

interface RoleRequestDbRow {
  id: string;
  user_id: string;
  requested_role: RequestedRole;
  payload_json: string;
  attachments_json: string;
  status: RoleRequestStatus;
  rejection_reason: string | null;
  reviewed_by: string | null;
  reviewed_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface RoleRequestsRoutesOptions {
  smsProvider?: SmsProvider;
}

const VALID_DOC_TYPE_REGEX = /^[a-z0-9_]{2,40}$/;
const VALID_ATTACHMENT_ID_REGEX = /^[a-zA-Z0-9-]{8,64}$/;
const VALID_VEHICLE_TYPES = new Set(['moto', 'velo', 'voiture']);

function resolveSmsProvider(env: EnvBindings, requestId: string, custom?: SmsProvider): SmsProvider {
  if (custom) return custom;
  return new MockSmsProvider(
    new Logger(env.APP_NAME || 'NRISA', env.ENVIRONMENT || 'development', requestId),
  );
}

function safeJsonParse<T>(raw: string, fallback: T): T {
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function formatRoleRequestRow(row: RoleRequestDbRow) {
  const attachments = safeJsonParse<StoredEncryptedAttachment[]>(row.attachments_json, []);
  return {
    id: row.id,
    requestedRole: row.requested_role,
    status: row.status,
    rejectionReason: row.rejection_reason,
    payload: safeJsonParse<Record<string, unknown>>(row.payload_json, {}),
    attachments: attachments.map((att) => ({
      id: att.id,
      docType: att.docType,
      fileName: att.fileName,
      mimeType: att.mimeType,
      sizeBytes: att.sizeBytes,
      encrypted: att.encrypted,
      uploadedAt: att.uploadedAt,
    })),
    reviewedAt: row.reviewed_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function validateSellerPayload(raw: unknown): Record<string, unknown> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new AppError(400, 'VALIDATION_ERROR', 'Informations vendeur invalides.');
  }
  const obj = raw as Record<string, unknown>;
  const displayName = typeof obj.displayName === 'string' ? obj.displayName.trim() : '';
  const activityDescription =
    typeof obj.activityDescription === 'string' ? obj.activityDescription.trim() : '';
  const documentTypesNote =
    typeof obj.documentTypesNote === 'string' ? obj.documentTypesNote.trim().slice(0, 200) : '';

  if (displayName.length < 2 || displayName.length > 100) {
    throw new AppError(
      400,
      'VALIDATION_ERROR',
      'Veuillez saisir le nom de votre boutique ou profil vendeur (2 car. min).',
    );
  }
  if (activityDescription.length < 10 || activityDescription.length > 500) {
    throw new AppError(
      400,
      'VALIDATION_ERROR',
      'Veuillez décrire vos documents à vendre (10 caractères minimum).',
    );
  }
  const payoutPhone = normalizePhoneOnly(obj.payoutPhone);

  return {
    displayName,
    activityDescription,
    payoutPhone,
    ...(documentTypesNote ? { documentTypesNote } : {}),
  };
}

function validateCourierPayload(raw: unknown): Record<string, unknown> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new AppError(400, 'VALIDATION_ERROR', 'Informations livreur invalides.');
  }
  const obj = raw as Record<string, unknown>;
  const fullLegalName = typeof obj.fullLegalName === 'string' ? obj.fullLegalName.trim() : '';
  const vehicleType = typeof obj.vehicleType === 'string' ? obj.vehicleType.trim().toLowerCase() : '';
  const zone = typeof obj.zone === 'string' ? obj.zone.trim() : '';
  const idNumber = typeof obj.idNumber === 'string' ? obj.idNumber.trim() : '';

  if (fullLegalName.length < 2 || fullLegalName.length > 100) {
    throw new AppError(400, 'VALIDATION_ERROR', 'Veuillez saisir votre nom légal complet.');
  }
  if (!VALID_VEHICLE_TYPES.has(vehicleType)) {
    throw new AppError(
      400,
      'VALIDATION_ERROR',
      'Type de véhicule invalide (moto, velo ou voiture).',
    );
  }
  if (zone.length < 2 || zone.length > 100) {
    throw new AppError(400, 'VALIDATION_ERROR', 'Veuillez indiquer votre zone de livraison.');
  }
  if (idNumber.length < 4 || idNumber.length > 50) {
    throw new AppError(400, 'VALIDATION_ERROR', "Veuillez saisir le numéro de votre pièce d'identité.");
  }
  const payoutPhone = normalizePhoneOnly(obj.payoutPhone);

  return {
    fullLegalName,
    vehicleType,
    zone,
    idNumber,
    payoutPhone,
  };
}

export function createRoleRequestsRoutes(options: RoleRequestsRoutesOptions = {}) {
  const routes = new Hono<AppContext>();

  routes.use('*', requireAuth);
  routes.use('*', requireRole('client'));

  routes.get('/requirements', async (c) => {
    const authUser = c.get('authUser')!;
    const onboardingRules = await getSetting(c.env, 'onboarding.rules');

    const rows = await c.env.DB.prepare(
      `SELECT id, user_id, requested_role, payload_json, attachments_json, status, rejection_reason, reviewed_by, reviewed_at, created_at, updated_at
       FROM role_requests
       WHERE user_id = ?
       ORDER BY created_at DESC, rowid DESC`,
    )
      .bind(authUser.id)
      .all<RoleRequestDbRow>();

    return c.json({
      rules: {
        ...onboardingRules,
        maxAttachmentSizeBytes: MAX_KYC_ATTACHMENT_BYTES,
        allowedMimeTypes: Array.from(ALLOWED_KYC_MIME_TYPES),
      },
      activeRoles: authUser.roles,
      requests: rows.results.map(formatRoleRequestRow),
    });
  });

  routes.get('/', async (c) => {
    const authUser = c.get('authUser')!;
    const rows = await c.env.DB.prepare(
      `SELECT id, user_id, requested_role, payload_json, attachments_json, status, rejection_reason, reviewed_by, reviewed_at, created_at, updated_at
       FROM role_requests
       WHERE user_id = ?
       ORDER BY created_at DESC, rowid DESC`,
    )
      .bind(authUser.id)
      .all<RoleRequestDbRow>();

    return c.json({
      requests: rows.results.map(formatRoleRequestRow),
    });
  });

  routes.post('/attachments', async (c) => {
    const authUser = c.get('authUser')!;
    let formData: FormData;
    try {
      formData = await c.req.formData();
    } catch {
      throw new AppError(400, 'VALIDATION_ERROR', 'Envoi multipart/form-data attendu.');
    }

    const rawDocType = formData.get('docType');
    const docType = typeof rawDocType === 'string' ? rawDocType.trim().toLowerCase() : '';
    if (!VALID_DOC_TYPE_REGEX.test(docType)) {
      throw new AppError(400, 'VALIDATION_ERROR', 'Type de pièce justificative invalide.');
    }

    const fileEntry = formData.get('file');
    if (!fileEntry || typeof fileEntry === 'string') {
      throw new AppError(400, 'VALIDATION_ERROR', 'Fichier justificatif requis.');
    }

    const file = fileEntry as File;
    if (file.size > MAX_KYC_ATTACHMENT_BYTES) {
      throw new AppError(400, 'INVALID_FILE_SIZE', 'La taille du fichier dépasse 5 Mo.');
    }

    const plainBytes = new Uint8Array(await file.arrayBuffer());
    const stored = await storeEncryptedKycAttachment({
      bucket: c.env.DOCS_BUCKET,
      encryptionKey: resolveDocsEncryptionKey(c.env),
      userId: authUser.id,
      docType,
      fileName: file.name || `${docType}.bin`,
      mimeType: (file.type || '').toLowerCase(),
      plainBytes,
    });

    await recordSecurityEvent(c.env.DB, {
      userId: authUser.id,
      eventType: 'kyc_attachment_uploaded',
      ipAddress: c.req.header('cf-connecting-ip') || c.req.header('x-forwarded-for') || null,
      deviceInfo: c.req.header('x-device-id') || null,
      details: { attachmentId: stored.id, docType, sizeBytes: stored.sizeBytes },
    });

    return c.json(
      {
        attachment: {
          id: stored.id,
          docType: stored.docType,
          fileName: stored.fileName,
          mimeType: stored.mimeType,
          sizeBytes: stored.sizeBytes,
          sha256: stored.sha256,
          encrypted: stored.encrypted,
          uploadedAt: stored.uploadedAt,
        },
      },
      201,
    );
  });

  routes.post('/', async (c) => {
    const authUser = c.get('authUser')!;
    let rawBody: unknown;
    try {
      rawBody = await c.req.json();
    } catch {
      throw new AppError(400, 'INVALID_JSON', 'Corps JSON invalide.');
    }

    if (!rawBody || typeof rawBody !== 'object' || Array.isArray(rawBody)) {
      throw new AppError(400, 'VALIDATION_ERROR', 'Corps de requête invalide.');
    }

    const record = rawBody as Record<string, unknown>;
    const requestedRole = record.requestedRole;
    if (requestedRole !== 'seller' && requestedRole !== 'courier') {
      throw new AppError(
        400,
        'VALIDATION_ERROR',
        'Type de demande invalide (seller ou courier requis).',
      );
    }

    if (authUser.roles.includes(requestedRole)) {
      throw new AppError(
        409,
        'ROLE_ALREADY_ACTIVE',
        `Vous disposez déjà du rôle ${requestedRole === 'seller' ? 'vendeur' : 'livreur'}.`,
      );
    }

    const existingBlocking = await c.env.DB.prepare(
      `SELECT id, status FROM role_requests
       WHERE user_id = ? AND requested_role = ? AND status IN ('pending', 'approved', 'suspended')
       LIMIT 1`,
    )
      .bind(authUser.id, requestedRole)
      .first<{ id: string; status: string }>();

    if (existingBlocking) {
      const msg =
        existingBlocking.status === 'suspended'
          ? 'Votre accès pour ce rôle est actuellement suspendu. Contactez le support.'
          : 'Une demande pour ce rôle est déjà en cours ou validée.';
      throw new AppError(409, 'ROLE_REQUEST_CONFLICT', msg);
    }

    const validatedPayload =
      requestedRole === 'seller'
        ? validateSellerPayload(record.payload)
        : validateCourierPayload(record.payload);

    // Vérifier les pièces jointes envoyées dans R2 pour CET utilisateur
    const rawAttachments = Array.isArray(record.attachments) ? record.attachments : [];
    if (rawAttachments.length > 5) {
      throw new AppError(400, 'VALIDATION_ERROR', 'Maximum 5 pièces justificatives par demande.');
    }

    const verifiedAttachments: StoredEncryptedAttachment[] = [];
    const seenIds = new Set<string>();

    for (const item of rawAttachments) {
      if (!item || typeof item !== 'object' || Array.isArray(item)) {
        throw new AppError(400, 'VALIDATION_ERROR', 'Pièce jointe invalide.');
      }
      const attObj = item as Record<string, unknown>;
      const id = typeof attObj.id === 'string' ? attObj.id.trim() : '';
      const docType = typeof attObj.docType === 'string' ? attObj.docType.trim().toLowerCase() : '';
      const fileName = typeof attObj.fileName === 'string' ? attObj.fileName.trim() : 'piece';

      if (!VALID_ATTACHMENT_ID_REGEX.test(id) || !VALID_DOC_TYPE_REGEX.test(docType)) {
        throw new AppError(400, 'VALIDATION_ERROR', 'Référence de pièce jointe invalide.');
      }
      if (seenIds.has(id)) continue;
      seenIds.add(id);

      const r2Key = `kyc/${authUser.id}/${id}.enc`;
      const head = await c.env.DOCS_BUCKET.head(r2Key);
      if (!head || head.customMetadata?.userId !== authUser.id) {
        throw new AppError(
          400,
          'ATTACHMENT_NOT_FOUND',
          'Pièce justificative introuvable ou non autorisée.',
        );
      }

      verifiedAttachments.push({
        id,
        docType: head.customMetadata?.docType || docType,
        fileName: fileName.slice(0, 80),
        mimeType: head.customMetadata?.mimeType || 'application/octet-stream',
        sizeBytes: head.size,
        sha256: head.customMetadata?.sha256 || '',
        r2Key,
        encrypted: true,
        uploadedAt: head.uploaded.toISOString(),
      });
    }

    const onboardingRules = await getSetting(c.env, 'onboarding.rules');

    if (requestedRole === 'seller' && onboardingRules.requiredSellerFields?.length) {
      const uploadedTypes = new Set(verifiedAttachments.map((a) => a.docType));
      const payloadMap = validatedPayload as Record<string, unknown>;
      const rawPayloadMap =
        record.payload && typeof record.payload === 'object' && !Array.isArray(record.payload)
          ? (record.payload as Record<string, unknown>)
          : {};
      const aliasMap: Record<string, string[]> = {
        shop_name: ['shopName', 'shop_name', 'displayName'],
        business_name: ['shopName', 'businessName', 'business_name'],
        city: ['city'],
        description: ['description', 'bio'],
        payout_phone: ['payoutPhone', 'payout_phone', 'mobileMoneyPhone'],
      };
      const missingFields = onboardingRules.requiredSellerFields.filter((reqField) => {
        const key = reqField.trim();
        if (!key) return false;
        if (uploadedTypes.has(key.toLowerCase())) return false;
        const candidates = aliasMap[key.toLowerCase()] ?? [key];
        return !candidates.some((cand) => {
          const val = payloadMap[cand] ?? rawPayloadMap[cand];
          return typeof val === 'string' ? val.trim().length > 0 : Boolean(val);
        });
      });
      if (missingFields.length > 0) {
        throw new AppError(
          400,
          'MISSING_REQUIRED_SELLER_FIELDS',
          `Champs ou pièces vendeur obligatoires manquants : ${missingFields.join(', ')}.`,
        );
      }
    }

    if (requestedRole === 'courier') {
      const uploadedTypes = new Set(verifiedAttachments.map((a) => a.docType));
      const missingDocs = onboardingRules.requiredCourierDocs.filter(
        (doc) => !uploadedTypes.has(doc),
      );
      if (missingDocs.length > 0) {
        throw new AppError(
          400,
          'MISSING_REQUIRED_DOCUMENTS',
          `Pièces obligatoires manquantes : ${missingDocs.join(', ')}.`,
        );
      }
    }

    const autoApprove =
      requestedRole === 'seller'
        ? onboardingRules.sellerApproval === 'auto'
        : onboardingRules.courierApproval === 'auto';

    const requestId = crypto.randomUUID();
    const nowIso = new Date().toISOString();
    const status: RoleRequestStatus = autoApprove ? 'approved' : 'pending';

    await c.env.DB.prepare(
      `INSERT INTO role_requests (id, user_id, requested_role, payload_json, attachments_json, status, reviewed_at, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
      .bind(
        requestId,
        authUser.id,
        requestedRole,
        JSON.stringify(validatedPayload),
        JSON.stringify(verifiedAttachments),
        status,
        autoApprove ? nowIso : null,
        nowIso,
        nowIso,
      )
      .run();

    const userRow = await c.env.DB.prepare('SELECT phone, roles_json FROM users WHERE id = ? LIMIT 1')
      .bind(authUser.id)
      .first<{ phone: string | null; roles_json: string }>();

    if (autoApprove && userRow) {
      const updatedRoles = Array.from(new Set([...parseUserRoles(userRow.roles_json), requestedRole]));
      await c.env.DB.prepare("UPDATE users SET roles_json = ?, updated_at = datetime('now') WHERE id = ?")
        .bind(JSON.stringify(updatedRoles), authUser.id)
        .run();
    }

    const roleLabel = requestedRole === 'seller' ? 'vendeur' : 'livreur';
    const notifTitle = autoApprove
      ? `Demande ${roleLabel} acceptée`
      : `Demande ${roleLabel} enregistrée`;
    const notifBody = autoApprove
      ? `Félicitations ! Votre compte ${roleLabel} NRISA est maintenant actif.`
      : `Votre demande pour devenir ${roleLabel} a bien été envoyée. Elle est en cours de vérification par notre équipe.`;

    await c.env.DB.prepare(
      `INSERT INTO notifications (id, user_id, channel, title, body)
       VALUES (?, ?, 'in_app', ?, ?)`,
    )
      .bind(crypto.randomUUID(), authUser.id, notifTitle, notifBody)
      .run();

    if (userRow?.phone) {
      const smsProvider = resolveSmsProvider(c.env, c.get('requestId'), options.smsProvider);
      await smsProvider.send({
        to: userRow.phone,
        purpose: 'notification',
        body: `NRISA : ${notifBody}`,
      });
    }

    await recordSecurityEvent(c.env.DB, {
      userId: authUser.id,
      eventType: autoApprove ? 'role_request_auto_approved' : 'role_request_submitted',
      ipAddress: c.req.header('cf-connecting-ip') || c.req.header('x-forwarded-for') || null,
      deviceInfo: c.req.header('x-device-id') || null,
      details: {
        requestId,
        requestedRole,
        attachmentCount: verifiedAttachments.length,
      },
    });

    const createdRow = await c.env.DB.prepare(
      `SELECT id, user_id, requested_role, payload_json, attachments_json, status, rejection_reason, reviewed_by, reviewed_at, created_at, updated_at
       FROM role_requests WHERE id = ? LIMIT 1`,
    )
      .bind(requestId)
      .first<RoleRequestDbRow>();

    return c.json(
      {
        request: createdRow ? formatRoleRequestRow(createdRow) : null,
      },
      201,
    );
  });

  return routes;
}
