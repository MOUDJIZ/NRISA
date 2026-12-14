import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { Miniflare } from 'miniflare';
import { resolve } from 'node:path';
import { createApp } from '../src/app';
import { hashPassword } from '../src/lib/crypto';
import type { EnvBindings } from '../src/types/env';
import { applyAllMigrations, applySqlFile } from './helpers/d1';

function toSqlUtc(ms: number): string {
  return new Date(ms).toISOString().replace('T', ' ').slice(0, 19);
}

const SAMPLE_PDF_BYTES = new TextEncoder().encode(
  '%PDF-1.4\n1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj\n2 0 obj << /Type /Pages /Kids [3 0 R 4 0 R 5 0 R] /Count 3 >> endobj\n3 0 obj << /Type /Page /Parent 2 0 R >> endobj\n4 0 obj << /Type /Page /Parent 2 0 R >> endobj\n5 0 obj << /Type /Page /Parent 2 0 R >> endobj\n%%EOF\n',
);

describe('Lecteur de documents intégré — Session, filigrane et flux protégé (Étape 6.4)', () => {
  let mf: Miniflare;
  let db: D1Database;
  let kv: KVNamespace;
  let r2: R2Bucket;
  let app: ReturnType<typeof createApp>;
  let suffix = '';

  const jwtSecret = 'test-nrisa-jwt-access-secret-minimum-32-chars';

  function createEnv(overrides: Partial<EnvBindings> = {}): EnvBindings {
    return {
      DB: db,
      DOCS_BUCKET: r2,
      SETTINGS_KV: kv,
      DELIVERY_TRACKER: {} as DurableObjectNamespace,
      APP_NAME: 'NRISA',
      ENVIRONMENT: 'test',
      DEFAULT_COUNTRY: 'BF',
      DEFAULT_CURRENCY: 'XOF',
      DEFAULT_LOCALE: 'fr',
      CORS_ALLOWED_ORIGINS: 'http://localhost:5173',
      JWT_ACCESS_SECRET: jwtSecret,
      ADMIN_TOTP_SECRET: 'test-nrisa-totp-secret-minimum-32-chars',
      OTP_PEPPER: 'test-nrisa-otp-pepper-32-chars',
      ...overrides,
    };
  }

  async function loginUser(identifier: string, ip: string): Promise<string> {
    const res = await app.request(
      '/v1/auth/login',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': ip },
        body: JSON.stringify({ identifier, password: 'NrisaRead#2026!' }),
      },
      createEnv(),
    );
    expect(res.status).toBe(200);
    return ((await res.json()) as { accessToken: string }).accessToken;
  }

  async function createUser(tag: string, fullName: string, phoneSuffix: string) {
    const userId = `usr_rd_${tag}_${suffix}`;
    const phone = `+22675${phoneSuffix}`;
    const email = `reader.${tag}.${suffix}@nrisa.bf`;
    const pwHash = await hashPassword('NrisaRead#2026!');

    await db
      .prepare(
        `INSERT INTO users (id, full_name, phone, email, password_hash, roles_json, country_code, phone_verified_at, terms_accepted_at, terms_version, status)
         VALUES (?, ?, ?, ?, ?, '["client"]', 'BF', datetime('now'), datetime('now'), '2026.1', 'active')`,
      )
      .bind(userId, fullName, phone, email, pwHash)
      .run();

    return { userId, phone, email };
  }

  beforeAll(async () => {
    mf = new Miniflare({
      modules: true,
      script: 'export default { fetch() { return new Response("ok"); } }',
      d1Databases: { DB: 'test-reader-db' },
      kvNamespaces: ['SETTINGS_KV'],
      r2Buckets: ['DOCS_BUCKET'],
    });
    db = await mf.getD1Database('DB');
    kv = (await mf.getKVNamespace('SETTINGS_KV')) as unknown as KVNamespace;
    r2 = (await mf.getR2Bucket('DOCS_BUCKET')) as unknown as R2Bucket;

    await applyAllMigrations(db, resolve(process.cwd(), 'migrations'));
    await applySqlFile(db, resolve(process.cwd(), 'seeds/0001_dev_seed.sql'));

    const sellerHash = await hashPassword('NrisaSeller#2026!');
    await db
      .prepare(
        `INSERT INTO users (id, full_name, phone, email, password_hash, roles_json, country_code, phone_verified_at, terms_accepted_at, terms_version, status)
         VALUES ('usr_seller_01', 'Éditions Juridiques BF', '+22670009901', 'seller.rd@nrisa.bf', ?, '["client","seller"]', 'BF', datetime('now'), datetime('now'), '2026.1', 'active')`,
      )
      .bind(sellerHash)
      .run();

    // Préparer un document numérique approuvé avec fichier PDF dans R2
    await db
      .prepare(
        `INSERT INTO documents (id, seller_id, title, short_summary, full_description, category, doc_type, price_amount, currency, country_code, stock_quantity, validation_status, rights_certified)
         VALUES ('doc_rd_digital', 'usr_seller_01', 'Guide OHADA Numérique', 'Résumé court OHADA', 'Description complète OHADA', 'droit-fiscalite', 'digital', 2500, 'XOF', 'BF', 0, 'approved', 1)`,
      )
      .run();

    const r2Key = 'documents/usr_seller_01/doc_rd_digital/guide-ohada.pdf';
    await r2.put(r2Key, SAMPLE_PDF_BYTES, {
      httpMetadata: { contentType: 'application/pdf' },
    });

    await db
      .prepare(
        `INSERT INTO document_files (id, document_id, r2_key, mime_type, file_size_bytes, page_count, sha256_checksum)
         VALUES ('file_rd_digital', 'doc_rd_digital', ?, 'application/pdf', ?, 3, 'abc123sha256checksum')`,
      )
      .bind(r2Key, SAMPLE_PDF_BYTES.byteLength)
      .run();

    // Document physique (non lisible dans le lecteur numérique)
    await db
      .prepare(
        `INSERT INTO documents (id, seller_id, title, short_summary, full_description, category, doc_type, price_amount, currency, country_code, stock_quantity, validation_status, rights_certified)
         VALUES ('doc_rd_physical', 'usr_seller_01', 'Manuel Papier', 'Résumé papier', 'Description papier', 'droit-fiscalite', 'physical', 4000, 'XOF', 'BF', 5, 'approved', 1)`,
      )
      .run();

    // Document numérique retiré (non lisible)
    await db
      .prepare(
        `INSERT INTO documents (id, seller_id, title, short_summary, full_description, category, doc_type, price_amount, currency, country_code, stock_quantity, validation_status, rights_certified)
         VALUES ('doc_rd_withdrawn', 'usr_seller_01', 'Document Retiré', 'Résumé', 'Description', 'droit-fiscalite', 'digital', 2000, 'XOF', 'BF', 0, 'withdrawn', 1)`,
      )
      .run();

    // Formule restreinte à une autre catégorie (informatique-tech)
    await db
      .prepare(
        `INSERT INTO plans (id, code, name, description, billing_period, duration_days, price_amount, currency, country_code, category_filter, is_active)
         VALUES ('plan_rd_tech_only', 'TECH_ONLY', 'Pass Tech', 'Uniquement tech', 'monthly', 30, 1500, 'XOF', 'BF', 'informatique-tech', 1)`,
      )
      .run();

    app = createApp();
  });

  afterAll(async () => {
    await mf.dispose();
  });

  beforeEach(() => {
    suffix = crypto.randomUUID().replace(/-/g, '').slice(0, 8);
  });

  it('refuse l’accès aux visiteurs, non-abonnés, abonnés expirés et catégories non couvertes', async () => {
    // 1. Visiteur non authentifié -> 401
    const unauthSession = await app.request(
      '/v1/reader/documents/doc_rd_digital/session',
      { method: 'POST' },
      createEnv(),
    );
    expect(unauthSession.status).toBe(401);

    const unauthContent = await app.request(
      '/v1/reader/documents/doc_rd_digital/content',
      { method: 'GET' },
      createEnv(),
    );
    expect(unauthContent.status).toBe(401);

    // 2. Client sans abonnement -> 403 NO_SUBSCRIPTION
    const noSubUser = await createUser('nosub', 'Moussa Sans Abo', `${Math.floor(100000 + Math.random() * 899999)}`);
    const noSubToken = await loginUser(noSubUser.email, '10.64.0.1');

    const resNoSub = await app.request(
      '/v1/reader/documents/doc_rd_digital/session',
      { method: 'POST', headers: { Authorization: `Bearer ${noSubToken}` } },
      createEnv(),
    );
    expect(resNoSub.status).toBe(403);
    expect(((await resNoSub.json()) as { error: { code: string } }).error.code).toBe(
      'NO_SUBSCRIPTION',
    );

    const resNoSubContent = await app.request(
      '/v1/reader/documents/doc_rd_digital/content',
      { method: 'GET', headers: { Authorization: `Bearer ${noSubToken}` } },
      createEnv(),
    );
    expect(resNoSubContent.status).toBe(403);

    // 3. Client avec abonnement expiré -> 403 SUBSCRIPTION_EXPIRED
    const expiredUser = await createUser('exp', 'Binta Expirée', `${Math.floor(100000 + Math.random() * 899999)}`);
    const now = Date.now();
    await db
      .prepare(
        `INSERT INTO subscriptions (id, user_id, plan_id, status, auto_renew, starts_at, ends_at, grace_ends_at, payment_method, price_paid, currency)
         VALUES (?, ?, 'plan_bf_monthly', 'active', 0, ?, ?, ?, 'wallet', 2500, 'XOF')`,
      )
      .bind(
        `sub_rd_exp_${suffix}`,
        expiredUser.userId,
        toSqlUtc(now - 35 * 86400_000),
        toSqlUtc(now - 5 * 86400_000),
        toSqlUtc(now - 2 * 86400_000),
      )
      .run();

    const expiredToken = await loginUser(expiredUser.email, '10.64.0.2');
    const resExpired = await app.request(
      '/v1/reader/documents/doc_rd_digital/session',
      { method: 'POST', headers: { Authorization: `Bearer ${expiredToken}` } },
      createEnv(),
    );
    expect(resExpired.status).toBe(403);
    expect(((await resExpired.json()) as { error: { code: string } }).error.code).toBe(
      'SUBSCRIPTION_EXPIRED',
    );

    // 4. Client abonné uniquement à informatique-tech -> 403 CATEGORY_NOT_COVERED sur droit-fiscalite
    const techUser = await createUser('tech', 'Issa Tech', `${Math.floor(100000 + Math.random() * 899999)}`);
    await db
      .prepare(
        `INSERT INTO subscriptions (id, user_id, plan_id, status, auto_renew, starts_at, ends_at, grace_ends_at, payment_method, price_paid, currency)
         VALUES (?, ?, 'plan_rd_tech_only', 'active', 1, ?, ?, ?, 'wallet', 1500, 'XOF')`,
      )
      .bind(
        `sub_rd_tech_${suffix}`,
        techUser.userId,
        toSqlUtc(now - 86400_000),
        toSqlUtc(now + 20 * 86400_000),
        toSqlUtc(now + 23 * 86400_000),
      )
      .run();

    const techToken = await loginUser(techUser.email, '10.64.0.3');
    const resCat = await app.request(
      '/v1/reader/documents/doc_rd_digital/session',
      { method: 'POST', headers: { Authorization: `Bearer ${techToken}` } },
      createEnv(),
    );
    expect(resCat.status).toBe(403);
    expect(((await resCat.json()) as { error: { code: string } }).error.code).toBe(
      'CATEGORY_NOT_COVERED',
    );
  });

  it('ouvre une session protégée avec filigrane nominatif et diffuse le PDF sans téléchargement ni cache pour un abonné actif', async () => {
    const activeUser = await createUser('active', 'Awa Diallo', '700064');
    const now = Date.now();
    await db
      .prepare(
        `INSERT INTO subscriptions (id, user_id, plan_id, status, auto_renew, starts_at, ends_at, grace_ends_at, payment_method, price_paid, currency)
         VALUES (?, ?, 'plan_bf_monthly', 'active', 1, ?, ?, ?, 'wallet', 2500, 'XOF')`,
      )
      .bind(
        `sub_rd_act_${suffix}`,
        activeUser.userId,
        toSqlUtc(now - 2 * 86400_000),
        toSqlUtc(now + 28 * 86400_000),
        toSqlUtc(now + 31 * 86400_000),
      )
      .run();

    const token = await loginUser(activeUser.email, '10.64.0.4');

    // Rejet sur document physique et document retiré
    const resPhysical = await app.request(
      '/v1/reader/documents/doc_rd_physical/session',
      { method: 'POST', headers: { Authorization: `Bearer ${token}` } },
      createEnv(),
    );
    expect(resPhysical.status).toBe(400);
    expect(((await resPhysical.json()) as { error: { code: string } }).error.code).toBe(
      'DOCUMENT_NOT_DIGITAL',
    );

    const resWithdrawn = await app.request(
      '/v1/reader/documents/doc_rd_withdrawn/session',
      { method: 'POST', headers: { Authorization: `Bearer ${token}` } },
      createEnv(),
    );
    expect(resWithdrawn.status).toBe(403);
    expect(((await resWithdrawn.json()) as { error: { code: string } }).error.code).toBe(
      'DOCUMENT_NOT_AVAILABLE',
    );

    // Ouverture de session réussie sur le document numérique approuvé
    const sessionRes = await app.request(
      '/v1/reader/documents/doc_rd_digital/session',
      { method: 'POST', headers: { Authorization: `Bearer ${token}` } },
      createEnv(),
    );
    expect(sessionRes.status).toBe(200);
    expect(sessionRes.headers.get('cache-control')).toContain('no-store');

    const { session } = (await sessionRes.json()) as {
      session: {
        sessionId: string;
        document: { id: string; title: string; pageCount: number; mimeType: string };
        subscription: { status: string; inGracePeriod: boolean };
        watermark: { readerName: string; readerPhone: string; maskedPhone: string; text: string; sessionCode: string };
        security: {
          allowDownload: boolean;
          allowShare: boolean;
          allowCopy: boolean;
          blockScreenshots: boolean;
          watermarkRequired: boolean;
        };
        temporaryLink: {
          linkId: string;
          path: string;
          expiresAt: string;
          expiresInSeconds: number;
          maxUses: number;
          singleSubscriberBound: boolean;
        };
        contentPath: string;
      };
    };

    expect(session.document.id).toBe('doc_rd_digital');
    expect(session.document.pageCount).toBe(3);
    expect(session.subscription.status).toBe('active');
    expect(session.watermark.readerName).toBe('Awa Diallo');
    expect(session.watermark.readerPhone).toBe(activeUser.phone);
    expect(session.watermark.text).toContain('Awa Diallo');
    expect(session.watermark.text).toContain(activeUser.phone);
    expect(session.security).toEqual({
      allowDownload: false,
      allowShare: false,
      allowCopy: false,
      blockScreenshots: true,
      watermarkRequired: true,
    });
    expect(session.temporaryLink.linkId).toMatch(/^rlk_[a-f0-9]{24}$/);
    expect(session.temporaryLink.singleSubscriberBound).toBe(true);
    expect(session.temporaryLink.expiresInSeconds).toBeGreaterThanOrEqual(30);
    expect(session.contentPath).toBe(session.temporaryLink.path);
    expect(session.contentPath).toMatch(
      /^\/v1\/reader\/links\/rlk_[a-f0-9]{24}\/content\?exp=\d+&sig=[a-f0-9]{64}$/,
    );

    // Vérification du journal de sécurité
    const secLog = await db
      .prepare(
        `SELECT event_type, details_json FROM security_logs
         WHERE user_id = ? AND event_type = 'digital_reader_session_opened'
         ORDER BY created_at DESC LIMIT 1`,
      )
      .bind(activeUser.userId)
      .first<{ event_type: string; details_json: string }>();
    expect(secLog?.event_type).toBe('digital_reader_session_opened');
    expect(secLog?.details_json).toContain('doc_rd_digital');

    // Récupération du contenu PDF avec en-têtes stricts anti-téléchargement / anti-cache
    const contentRes = await app.request(
      session.contentPath,
      { method: 'GET', headers: { Authorization: `Bearer ${token}` } },
      createEnv(),
    );
    expect(contentRes.status).toBe(200);
    expect(contentRes.headers.get('content-type')).toBe('application/pdf');
    expect(contentRes.headers.get('content-disposition')).toBe('inline');
    expect(contentRes.headers.get('cache-control')).toContain('no-store');
    expect(contentRes.headers.get('x-nrisa-allow-download')).toBe('false');
    expect(contentRes.headers.get('x-nrisa-watermark-required')).toBe('true');
    expect(contentRes.headers.get('x-nrisa-temp-link-id')).toBe(session.temporaryLink.linkId);
    expect(contentRes.headers.get('x-nrisa-page-count')).toBe('3');

    const bodyBytes = new Uint8Array(await contentRes.arrayBuffer());
    expect(bodyBytes.byteLength).toBe(SAMPLE_PDF_BYTES.byteLength);
    expect(new TextDecoder().decode(bodyBytes.slice(0, 8))).toBe('%PDF-1.4');
  });

  it('maintient l’accès au lecteur pendant le délai de grâce en signalant inGracePeriod', async () => {
    const graceUser = await createUser('grace', 'Salif Grâce', `${Math.floor(100000 + Math.random() * 899999)}`);
    const now = Date.now();
    await db
      .prepare(
        `INSERT INTO subscriptions (id, user_id, plan_id, status, auto_renew, starts_at, ends_at, grace_ends_at, payment_method, price_paid, currency)
         VALUES (?, ?, 'plan_bf_monthly', 'grace_period', 1, ?, ?, ?, 'wallet', 2500, 'XOF')`,
      )
      .bind(
        `sub_rd_grace_${suffix}`,
        graceUser.userId,
        toSqlUtc(now - 31 * 86400_000),
        toSqlUtc(now - 1 * 86400_000),
        toSqlUtc(now + 2 * 86400_000),
      )
      .run();

    const token = await loginUser(graceUser.email, '10.64.0.5');
    const res = await app.request(
      '/v1/reader/documents/doc_rd_digital/session',
      { method: 'POST', headers: { Authorization: `Bearer ${token}` } },
      createEnv(),
    );
    expect(res.status).toBe(200);
    const data = (await res.json()) as {
      session: { subscription: { status: string; inGracePeriod: boolean } };
    };
    expect(data.session.subscription.status).toBe('grace_period');
    expect(data.session.subscription.inGracePeriod).toBe(true);
  });
});
