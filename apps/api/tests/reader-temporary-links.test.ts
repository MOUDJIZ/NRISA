import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { Miniflare } from 'miniflare';
import { resolve } from 'node:path';
import { createApp } from '../src/app';
import { hashPassword } from '../src/lib/crypto';
import { revokeDocumentTemporaryLinks } from '../src/lib/reader-links';
import { updateSettingValue } from '../src/lib/settings';
import { runSubscriptionsLifecycleJob } from '../src/lib/subscription-lifecycle';
import type { EnvBindings } from '../src/types/env';
import { applyAllMigrations, applySqlFile } from './helpers/d1';

function toSqlUtc(ms: number): string {
  return new Date(ms).toISOString().replace('T', ' ').slice(0, 19);
}

const SAMPLE_PDF_BYTES = new TextEncoder().encode(
  '%PDF-1.4\n1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj\n2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj\n3 0 obj << /Type /Page /Parent 2 0 R >> endobj\n%%EOF\n',
);

describe('Liens temporaires R2 — Abonnés actifs uniquement (Étape 6.5)', () => {
  let mf: Miniflare;
  let db: D1Database;
  let kv: KVNamespace;
  let r2: R2Bucket;
  let app: ReturnType<typeof createApp>;
  let suffix = '';

  const jwtSecret = 'test-nrisa-jwt-access-secret-minimum-32-chars';
  const linkSecret = 'test-nrisa-r2-temp-link-secret-minimum-32-chars';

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
      READER_LINK_SECRET: linkSecret,
      ADMIN_TOTP_SECRET: 'test-nrisa-totp-secret-minimum-32-chars',
      OTP_PEPPER: 'test-nrisa-otp-pepper-32-chars',
      ...overrides,
    };
  }

  async function createUser(tag: string, fullName: string, phoneSuffix: string) {
    const userId = `usr_lnk_${tag}_${suffix}`;
    const phone = `+22676${phoneSuffix}`;
    const email = `link.${tag}.${suffix}@nrisa.bf`;
    const pwHash = await hashPassword('NrisaLink#2026!');

    await db
      .prepare(
        `INSERT INTO users (id, full_name, phone, email, password_hash, roles_json, country_code, phone_verified_at, terms_accepted_at, terms_version, status)
         VALUES (?, ?, ?, ?, ?, '["client"]', 'BF', datetime('now'), datetime('now'), '2026.1', 'active')`,
      )
      .bind(userId, fullName, phone, email, pwHash)
      .run();

    return { userId, phone, email };
  }

  async function loginUser(identifier: string, ip: string): Promise<string> {
    const res = await app.request(
      '/v1/auth/login',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': ip },
        body: JSON.stringify({ identifier, password: 'NrisaLink#2026!' }),
      },
      createEnv(),
    );
    expect(res.status).toBe(200);
    return ((await res.json()) as { accessToken: string }).accessToken;
  }

  async function grantActiveSubscription(userId: string, planId = 'plan_bf_monthly') {
    const now = Date.now();
    const subId = `sub_lnk_${crypto.randomUUID().replace(/-/g, '').slice(0, 10)}`;
    await db
      .prepare(
        `INSERT INTO subscriptions (id, user_id, plan_id, status, auto_renew, starts_at, ends_at, grace_ends_at, payment_method, price_paid, currency)
         VALUES (?, ?, ?, 'active', 0, ?, ?, ?, 'wallet', 2500, 'XOF')`,
      )
      .bind(
        subId,
        userId,
        planId,
        toSqlUtc(now - 86400_000),
        toSqlUtc(now + 20 * 86400_000),
        toSqlUtc(now + 23 * 86400_000),
      )
      .run();
    return subId;
  }

  beforeAll(async () => {
    mf = new Miniflare({
      modules: true,
      script: 'export default { fetch() { return new Response("ok"); } }',
      d1Databases: { DB: 'test-reader-links-db' },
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
         VALUES ('usr_seller_lnk', 'Éditions Faso', '+22670008801', 'seller.lnk@nrisa.bf', ?, '["client","seller"]', 'BF', datetime('now'), datetime('now'), '2026.1', 'active')`,
      )
      .bind(sellerHash)
      .run();

    await db
      .prepare(
        `INSERT INTO documents (id, seller_id, title, short_summary, full_description, category, doc_type, price_amount, currency, country_code, stock_quantity, validation_status, rights_certified)
         VALUES ('doc_lnk_pdf', 'usr_seller_lnk', 'Code du Travail BF', 'Résumé', 'Description complète', 'droit-fiscalite', 'digital', 3000, 'XOF', 'BF', 0, 'approved', 1)`,
      )
      .run();

    const r2Key = 'documents/usr_seller_lnk/doc_lnk_pdf/code-travail.pdf';
    await r2.put(r2Key, SAMPLE_PDF_BYTES, {
      httpMetadata: { contentType: 'application/pdf' },
    });

    await db
      .prepare(
        `INSERT INTO document_files (id, document_id, r2_key, mime_type, file_size_bytes, page_count, sha256_checksum)
         VALUES ('file_lnk_pdf', 'doc_lnk_pdf', ?, 'application/pdf', ?, 1, 'sha256-code-travail')`,
      )
      .bind(r2Key, SAMPLE_PDF_BYTES.byteLength)
      .run();

    app = createApp();
  });

  afterAll(async () => {
    await mf.dispose();
  });

  beforeEach(async () => {
    suffix = crypto.randomUUID().replace(/-/g, '').slice(0, 8);
    await db
      .prepare(`UPDATE documents SET validation_status = 'approved' WHERE id = 'doc_lnk_pdf'`)
      .run();
  });

  it('bloque tout accès direct sans lien temporaire et émet un lien signé à usage unique pour un abonné actif', async () => {
    const user = await createUser('owner', 'Aminata Sawadogo', '100101');
    await grantActiveSubscription(user.userId);
    const token = await loginUser(user.email, '10.65.0.1');

    // Accès direct à /content sans lien temporaire -> 403 TEMP_LINK_REQUIRED
    const directRes = await app.request(
      '/v1/reader/documents/doc_lnk_pdf/content',
      { method: 'GET', headers: { Authorization: `Bearer ${token}` } },
      createEnv(),
    );
    expect(directRes.status).toBe(403);
    expect(((await directRes.json()) as { error: { code: string } }).error.code).toBe(
      'TEMP_LINK_REQUIRED',
    );

    // Émission d'un lien temporaire signé via /temporary-link
    const issueRes = await app.request(
      '/v1/reader/documents/doc_lnk_pdf/temporary-link',
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ sessionId: 'rd_custom_session' }),
      },
      createEnv(),
    );
    expect(issueRes.status).toBe(200);
    expect(issueRes.headers.get('cache-control')).toContain('no-store');
    const { temporaryLink } = (await issueRes.json()) as {
      temporaryLink: {
        linkId: string;
        path: string;
        expiresAt: string;
        expiresInSeconds: number;
        maxUses: number;
        singleSubscriberBound: boolean;
      };
    };

    expect(temporaryLink.linkId).toMatch(/^rlk_[a-f0-9]{24}$/);
    expect(temporaryLink.maxUses).toBe(1);
    expect(temporaryLink.singleSubscriberBound).toBe(true);

    // 1re utilisation par le propriétaire -> 200 PDF depuis R2 privé
    const firstFetch = await app.request(
      temporaryLink.path,
      { method: 'GET', headers: { Authorization: `Bearer ${token}` } },
      createEnv(),
    );
    expect(firstFetch.status).toBe(200);
    expect(firstFetch.headers.get('content-type')).toBe('application/pdf');
    expect(firstFetch.headers.get('content-disposition')).toBe('inline');
    expect(firstFetch.headers.get('cache-control')).toContain('no-store');
    expect(firstFetch.headers.get('x-nrisa-temp-link-id')).toBe(temporaryLink.linkId);
    const bytes = new Uint8Array(await firstFetch.arrayBuffer());
    expect(bytes.byteLength).toBe(SAMPLE_PDF_BYTES.byteLength);

    // 2e utilisation (rejeu du lien déjà consommé) -> 410 TEMP_LINK_EXHAUSTED
    const replayFetch = await app.request(
      temporaryLink.path,
      { method: 'GET', headers: { Authorization: `Bearer ${token}` } },
      createEnv(),
    );
    expect(replayFetch.status).toBe(410);
    expect(((await replayFetch.json()) as { error: { code: string } }).error.code).toBe(
      'TEMP_LINK_EXHAUSTED',
    );
  });

  it('bloque le partage de lien (visiteur sans jeton ou autre abonné actif) et révoque immédiatement le lien partagé', async () => {
    const alice = await createUser('alice', 'Alice Propriétaire', '100201');
    const bob = await createUser('bob', 'Bob Receveur', '100202');
    await grantActiveSubscription(alice.userId);
    await grantActiveSubscription(bob.userId);

    const aliceToken = await loginUser(alice.email, '10.65.0.2');
    const bobToken = await loginUser(bob.email, '10.65.0.3');

    const issueRes = await app.request(
      '/v1/reader/documents/doc_lnk_pdf/temporary-link',
      { method: 'POST', headers: { Authorization: `Bearer ${aliceToken}` } },
      createEnv(),
    );
    expect(issueRes.status).toBe(200);
    const { temporaryLink } = (await issueRes.json()) as {
      temporaryLink: { linkId: string; path: string };
    };

    // 1. Lien copié/ouvert sans authentification -> 401
    const unauthRes = await app.request(temporaryLink.path, { method: 'GET' }, createEnv());
    expect(unauthRes.status).toBe(401);

    // 2. Lien partagé et utilisé par Bob (pourtant abonné actif) -> 403 TEMP_LINK_OWNER_MISMATCH
    const bobRes = await app.request(
      temporaryLink.path,
      { method: 'GET', headers: { Authorization: `Bearer ${bobToken}` } },
      createEnv(),
    );
    expect(bobRes.status).toBe(403);
    expect(((await bobRes.json()) as { error: { code: string } }).error.code).toBe(
      'TEMP_LINK_OWNER_MISMATCH',
    );

    // Vérifier le journal de sécurité
    const secLog = await db
      .prepare(
        `SELECT event_type, details_json FROM security_logs
         WHERE event_type = 'reader_temp_link_sharing_blocked' AND user_id = ?
         ORDER BY created_at DESC LIMIT 1`,
      )
      .bind(bob.userId)
      .first<{ event_type: string; details_json: string }>();
    expect(secLog?.event_type).toBe('reader_temp_link_sharing_blocked');
    expect(secLog?.details_json).toContain(temporaryLink.linkId);

    // 3. Le lien compromis est immédiatement révoqué même pour Alice -> 403 TEMP_LINK_REVOKED
    const aliceAfterShare = await app.request(
      temporaryLink.path,
      { method: 'GET', headers: { Authorization: `Bearer ${aliceToken}` } },
      createEnv(),
    );
    expect(aliceAfterShare.status).toBe(403);
    expect(((await aliceAfterShare.json()) as { error: { code: string } }).error.code).toBe(
      'TEMP_LINK_REVOKED',
    );
  });

  it('rejette les signatures falsifiées, paramètres altérés et liens expirés', async () => {
    const user = await createUser('tamper', 'Oumar Sécurité', '100301');
    await grantActiveSubscription(user.userId);
    const token = await loginUser(user.email, '10.65.0.4');

    const issueRes = await app.request(
      '/v1/reader/documents/doc_lnk_pdf/temporary-link',
      { method: 'POST', headers: { Authorization: `Bearer ${token}` } },
      createEnv(),
    );
    expect(issueRes.status).toBe(200);
    const { temporaryLink } = (await issueRes.json()) as {
      temporaryLink: { linkId: string; path: string };
    };

    const parsedUrl = new URL(`https://api.nrisa.test${temporaryLink.path}`);
    const exp = parsedUrl.searchParams.get('exp')!;
    const sig = parsedUrl.searchParams.get('sig')!;

    // Signature altérée -> 403 TEMP_LINK_INVALID_SIGNATURE
    const badSig = `${sig[0] === 'a' ? 'b' : 'a'}${sig.slice(1)}`;
    const badSigRes = await app.request(
      `/v1/reader/links/${temporaryLink.linkId}/content?exp=${exp}&sig=${badSig}`,
      { method: 'GET', headers: { Authorization: `Bearer ${token}` } },
      createEnv(),
    );
    expect(badSigRes.status).toBe(403);
    expect(((await badSigRes.json()) as { error: { code: string } }).error.code).toBe(
      'TEMP_LINK_INVALID_SIGNATURE',
    );

    // Expiration altérée dans la query string -> 403 TEMP_LINK_INVALID_SIGNATURE
    const forgedExp = String(Number(exp) + 3600);
    const badExpRes = await app.request(
      `/v1/reader/links/${temporaryLink.linkId}/content?exp=${forgedExp}&sig=${sig}`,
      { method: 'GET', headers: { Authorization: `Bearer ${token}` } },
      createEnv(),
    );
    expect(badExpRes.status).toBe(403);
    expect(((await badExpRes.json()) as { error: { code: string } }).error.code).toBe(
      'TEMP_LINK_INVALID_SIGNATURE',
    );

    // Lien réellement expiré en base -> 410 TEMP_LINK_EXPIRED
    await db
      .prepare(`UPDATE reader_temp_links SET expires_at = ? WHERE id = ?`)
      .bind(new Date(Date.now() - 5000).toISOString(), temporaryLink.linkId)
      .run();

    const expiredRes = await app.request(
      temporaryLink.path,
      { method: 'GET', headers: { Authorization: `Bearer ${token}` } },
      createEnv(),
    );
    expect(expiredRes.status).toBe(410);
    expect(((await expiredRes.json()) as { error: { code: string } }).error.code).toBe(
      'TEMP_LINK_EXPIRED',
    );
  });

  it('révoque automatiquement les liens lors d’un remplacement, d’une expiration d’abonnement, d’un retrait ou d’une révocation explicite', async () => {
    const user = await createUser('revoke', 'Fati Révocation', '100401');
    const subId = await grantActiveSubscription(user.userId);
    const token = await loginUser(user.email, '10.65.0.5');

    // 1. Remplacement d'un lien existant -> l'ancien est immédiatement révoqué
    const firstIssue = await app.request(
      '/v1/reader/documents/doc_lnk_pdf/temporary-link',
      { method: 'POST', headers: { Authorization: `Bearer ${token}` } },
      createEnv(),
    );
    const link1 = ((await firstIssue.json()) as { temporaryLink: { linkId: string; path: string } })
      .temporaryLink;

    const secondIssue = await app.request(
      '/v1/reader/documents/doc_lnk_pdf/temporary-link',
      { method: 'POST', headers: { Authorization: `Bearer ${token}` } },
      createEnv(),
    );
    const link2 = ((await secondIssue.json()) as { temporaryLink: { linkId: string; path: string } })
      .temporaryLink;

    const oldLinkRes = await app.request(
      link1.path,
      { method: 'GET', headers: { Authorization: `Bearer ${token}` } },
      createEnv(),
    );
    expect(oldLinkRes.status).toBe(403);
    expect(((await oldLinkRes.json()) as { error: { code: string } }).error.code).toBe(
      'TEMP_LINK_REVOKED',
    );

    // 2. Révocation explicite via DELETE /v1/reader/links/:linkId
    const delRes = await app.request(
      `/v1/reader/links/${link2.linkId}`,
      { method: 'DELETE', headers: { Authorization: `Bearer ${token}` } },
      createEnv(),
    );
    expect(delRes.status).toBe(200);

    const afterDeleteRes = await app.request(
      link2.path,
      { method: 'GET', headers: { Authorization: `Bearer ${token}` } },
      createEnv(),
    );
    expect(afterDeleteRes.status).toBe(403);
    expect(((await afterDeleteRes.json()) as { error: { code: string } }).error.code).toBe(
      'TEMP_LINK_REVOKED',
    );

    // 3. Expiration de l'abonnement via le cycle de vie -> révoque le lien actif
    const thirdIssue = await app.request(
      '/v1/reader/documents/doc_lnk_pdf/temporary-link',
      { method: 'POST', headers: { Authorization: `Bearer ${token}` } },
      createEnv(),
    );
    const link3 = ((await thirdIssue.json()) as { temporaryLink: { linkId: string; path: string } })
      .temporaryLink;

    const past = Date.now() - 86400_000;
    await db
      .prepare(
        `UPDATE subscriptions
         SET ends_at = ?, grace_ends_at = ?, auto_renew = 0
         WHERE id = ?`,
      )
      .bind(toSqlUtc(past - 4 * 86400_000), toSqlUtc(past), subId)
      .run();

    await runSubscriptionsLifecycleJob(createEnv(), { userId: user.userId });

    const afterSubExpiredRes = await app.request(
      link3.path,
      { method: 'GET', headers: { Authorization: `Bearer ${token}` } },
      createEnv(),
    );
    expect(afterSubExpiredRes.status).toBe(403);
    expect(((await afterSubExpiredRes.json()) as { error: { code: string } }).error.code).toBe(
      'TEMP_LINK_REVOKED',
    );

    // 4. Retrait d'un document par l'admin -> révoque immédiatement les liens actifs du document
    await grantActiveSubscription(user.userId);
    const fourthIssue = await app.request(
      '/v1/reader/documents/doc_lnk_pdf/temporary-link',
      { method: 'POST', headers: { Authorization: `Bearer ${token}` } },
      createEnv(),
    );
    expect(fourthIssue.status).toBe(200);
    const link4 = ((await fourthIssue.json()) as { temporaryLink: { linkId: string; path: string } })
      .temporaryLink;

    await db
      .prepare(`UPDATE documents SET validation_status = 'withdrawn' WHERE id = 'doc_lnk_pdf'`)
      .run();
    await revokeDocumentTemporaryLinks(db, 'doc_lnk_pdf', 'document_withdrawn');

    const afterWithdrawRes = await app.request(
      link4.path,
      { method: 'GET', headers: { Authorization: `Bearer ${token}` } },
      createEnv(),
    );
    expect(afterWithdrawRes.status).toBe(403);
    expect(((await afterWithdrawRes.json()) as { error: { code: string } }).error.code).toBe(
      'TEMP_LINK_REVOKED',
    );
  });

  it('applique la durée de vie configurable depuis le centre de paramètres (subscriptions.rules.tempLinkTtlSeconds)', async () => {
    const user = await createUser('ttl', 'Salif Paramètre', '100501');
    await grantActiveSubscription(user.userId);
    const token = await loginUser(user.email, '10.65.0.6');

    await updateSettingValue(createEnv(), {
      key: 'subscriptions.rules',
      rawValue: {
        gracePeriodDays: 3,
        autoRenewDefault: true,
        reminderDaysBefore: 3,
        tempLinkTtlSeconds: 45,
      },
      adminId: 'usr_seller_lnk',
    });

    const issueRes = await app.request(
      '/v1/reader/documents/doc_lnk_pdf/temporary-link',
      { method: 'POST', headers: { Authorization: `Bearer ${token}` } },
      createEnv(),
    );
    expect(issueRes.status).toBe(200);
    const { temporaryLink } = (await issueRes.json()) as {
      temporaryLink: { expiresInSeconds: number };
    };
    expect(temporaryLink.expiresInSeconds).toBe(45);
  });
});
