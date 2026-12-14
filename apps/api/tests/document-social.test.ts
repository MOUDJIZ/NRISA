import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { Miniflare } from 'miniflare';
import { resolve } from 'node:path';
import { createApp } from '../src/app';
import { hashPassword } from '../src/lib/crypto';
import type { EnvBindings } from '../src/types/env';
import { applyAllMigrations, applySqlFile } from './helpers/d1';

describe('Favoris, Avis clients & Tri Mieux notés — Étape 1', () => {
  let mf: Miniflare;
  let db: D1Database;
  let kv: KVNamespace;
  let r2: R2Bucket;
  let app: ReturnType<typeof createApp>;

  const jwtSecret = 'test-nrisa-jwt-access-secret-minimum-32-chars';

  function createEnv(): EnvBindings {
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
    };
  }

  async function loginAs(email: string, ip = '196.28.81.1'): Promise<string> {
    const res = await app.request(
      '/v1/auth/login',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': ip },
        body: JSON.stringify({ identifier: email, password: 'NrisaSocial#2026!' }),
      },
      createEnv(),
    );
    expect(res.status).toBe(200);
    return ((await res.json()) as { accessToken: string }).accessToken;
  }

  beforeAll(async () => {
    mf = new Miniflare({
      modules: true,
      script: 'export default { fetch() { return new Response("ok"); } }',
      d1Databases: { DB: 'test-document-social-db' },
      kvNamespaces: ['SETTINGS_KV'],
      r2Buckets: ['DOCS_BUCKET'],
    });
    db = (await mf.getD1Database('DB')) as unknown as D1Database;
    kv = (await mf.getKVNamespace('SETTINGS_KV')) as unknown as KVNamespace;
    r2 = (await mf.getR2Bucket('DOCS_BUCKET')) as unknown as R2Bucket;
    await applyAllMigrations(db, resolve(__dirname, '../migrations'));
    await applySqlFile(db, resolve(__dirname, '../seeds/0001_dev_seed.sql'));
  });

  afterAll(async () => {
    await mf.dispose();
  });

  beforeEach(async () => {
    app = createApp();
    await db.exec(
      `DELETE FROM cart_items;
       DELETE FROM document_reviews;
       DELETE FROM document_favorites;
       DELETE FROM document_files;
       DELETE FROM documents;
       DELETE FROM refresh_tokens;
       DELETE FROM rate_limit_buckets;
       DELETE FROM security_logs;
       DELETE FROM users;`,
    );

    const pwHash = await hashPassword('NrisaSocial#2026!');

    await db
      .prepare(
        `INSERT INTO users (id, phone, email, password_hash, full_name, roles_json, status, phone_verified_at, terms_accepted_at, terms_version)
         VALUES
           ('usr_seller', '+22670000101', 'seller@nrisa.bf', ?, 'Editions Faso', '["client","seller"]', 'active', datetime('now'), datetime('now'), '2026.1'),
           ('usr_client_1', '+22670000102', 'client1@nrisa.bf', ?, 'Aminata Ouedraogo', '["client"]', 'active', datetime('now'), datetime('now'), '2026.1'),
           ('usr_client_2', '+22670000103', 'client2@nrisa.bf', ?, 'Issa Traore', '["client"]', 'active', datetime('now'), datetime('now'), '2026.1')`,
      )
      .bind(pwHash, pwHash, pwHash)
      .run();

    await db
      .prepare(
        `INSERT INTO documents (id, seller_id, title, short_summary, full_description, category, doc_type, price_amount, currency, country_code, stock_quantity, validation_status, rights_certified)
         VALUES
           ('doc_phys_a', 'usr_seller', 'Manuel Droit OHADA', 'Résumé droit OHADA', 'Description complète OHADA', 'droit', 'physical', 5000, 'XOF', 'BF', 10, 'approved', 1),
           ('doc_phys_b', 'usr_seller', 'Guide Comptabilité', 'Résumé comptabilité', 'Description complète compta', 'gestion', 'physical', 3500, 'XOF', 'BF', 4, 'approved', 1),
           ('doc_dig_c', 'usr_seller', 'Annales Maths BAC', 'Résumé maths', 'Description complète maths', 'scolaire', 'digital', 2000, 'XOF', 'BF', 0, 'approved', 1)`,
      )
      .run();
  });

  it('gère les favoris par utilisateur (anti-IDOR) et le filtre favoritesOnly', async () => {
    // Non authentifié -> 401
    const unauthFav = await app.request('/v1/favorites', { method: 'GET' }, createEnv());
    expect(unauthFav.status).toBe(401);

    const unauthFilter = await app.request(
      '/v1/catalog/documents?favoritesOnly=true',
      { method: 'GET' },
      createEnv(),
    );
    expect(unauthFilter.status).toBe(401);

    const token1 = await loginAs('client1@nrisa.bf', '196.28.81.10');
    const token2 = await loginAs('client2@nrisa.bf', '196.28.81.11');

    // Client 1 ajoute doc_phys_a en favori
    const addRes = await app.request(
      '/v1/favorites/doc_phys_a',
      { method: 'POST', headers: { Authorization: `Bearer ${token1}` } },
      createEnv(),
    );
    expect(addRes.status).toBe(200);
    const addJson = (await addRes.json()) as {
      documentId: string;
      isFavorite: boolean;
      favoritesCount: number;
    };
    expect(addJson).toEqual({
      documentId: 'doc_phys_a',
      isFavorite: true,
      favoritesCount: 1,
    });

    // Catalogue côté Client 1 : isFavorite = true, favoritesOnly = 1 doc
    const favOnlyRes = await app.request(
      '/v1/catalog/documents?favoritesOnly=true',
      { method: 'GET', headers: { Authorization: `Bearer ${token1}` } },
      createEnv(),
    );
    expect(favOnlyRes.status).toBe(200);
    const favOnlyJson = (await favOnlyRes.json()) as {
      documents: Array<{ id: string; isFavorite: boolean; favoritesCount: number }>;
    };
    expect(favOnlyJson.documents).toHaveLength(1);
    expect(favOnlyJson.documents[0]).toMatchObject({
      id: 'doc_phys_a',
      isFavorite: true,
      favoritesCount: 1,
    });

    // Côté Client 2 : isFavorite = false mais favoritesCount = 1, et DELETE ne supprime pas le favori du Client 1
    const detailClient2 = await app.request(
      '/v1/catalog/documents/doc_phys_a',
      { method: 'GET', headers: { Authorization: `Bearer ${token2}` } },
      createEnv(),
    );
    expect(detailClient2.status).toBe(200);
    const detailJson = (await detailClient2.json()) as {
      document: { isFavorite: boolean; favoritesCount: number };
    };
    expect(detailJson.document.isFavorite).toBe(false);
    expect(detailJson.document.favoritesCount).toBe(1);

    const delByOther = await app.request(
      '/v1/favorites/doc_phys_a',
      { method: 'DELETE', headers: { Authorization: `Bearer ${token2}` } },
      createEnv(),
    );
    expect(delByOther.status).toBe(200);
    expect(((await delByOther.json()) as { favoritesCount: number }).favoritesCount).toBe(1);

    // Suppression par Client 1 -> compteur retombe à 0
    const delByOwner = await app.request(
      '/v1/favorites/doc_phys_a',
      { method: 'DELETE', headers: { Authorization: `Bearer ${token1}` } },
      createEnv(),
    );
    expect(delByOwner.status).toBe(200);
    expect(await delByOwner.json()).toEqual({
      documentId: 'doc_phys_a',
      isFavorite: false,
      favoritesCount: 0,
    });
  });

  it('gère les avis clients, empêche l’auto-notation et trie le catalogue par Mieux notés (rating_desc)', async () => {
    const sellerToken = await loginAs('seller@nrisa.bf', '196.28.81.20');
    const token1 = await loginAs('client1@nrisa.bf', '196.28.81.21');
    const token2 = await loginAs('client2@nrisa.bf', '196.28.81.22');

    // Le vendeur ne peut pas évaluer son propre document
    const selfReview = await app.request(
      '/v1/catalog/documents/doc_phys_a/reviews/me',
      {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${sellerToken}`,
        },
        body: JSON.stringify({ rating: 5, comment: 'Mon livre est super' }),
      },
      createEnv(),
    );
    expect(selfReview.status).toBe(400);
    expect(((await selfReview.json()) as { error: { code: string } }).error.code).toBe(
      'SELF_REVIEW_NOT_ALLOWED',
    );

    // Validation stricte : champ inattendu et note hors [1..5] refusés
    const badExtraField = await app.request(
      '/v1/catalog/documents/doc_phys_a/reviews/me',
      {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token1}` },
        body: JSON.stringify({ rating: 5, comment: 'Bien', userId: 'usr_client_2' }),
      },
      createEnv(),
    );
    expect(badExtraField.status).toBe(400);

    const badRating = await app.request(
      '/v1/catalog/documents/doc_phys_a/reviews/me',
      {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token1}` },
        body: JSON.stringify({ rating: 6, comment: 'Trop' }),
      },
      createEnv(),
    );
    expect(badRating.status).toBe(400);

    // Client 1 note doc_phys_a (5) et Client 2 note doc_phys_a (4) => moyenne 4.5
    const r1 = await app.request(
      '/v1/catalog/documents/doc_phys_a/reviews/me',
      {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token1}` },
        body: JSON.stringify({ rating: 5, comment: 'Excellent manuel très clair !' }),
      },
      createEnv(),
    );
    expect(r1.status).toBe(200);

    const r2 = await app.request(
      '/v1/catalog/documents/doc_phys_a/reviews/me',
      {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token2}` },
        body: JSON.stringify({ rating: 4, comment: 'Très utile pour les examens.' }),
      },
      createEnv(),
    );
    expect(r2.status).toBe(200);
    const r2Json = (await r2.json()) as {
      summary: { average: number; count: number; distribution: Record<string, number> };
    };
    expect(r2Json.summary.average).toBe(4.5);
    expect(r2Json.summary.count).toBe(2);
    expect(r2Json.summary.distribution['5']).toBe(1);
    expect(r2Json.summary.distribution['4']).toBe(1);

    // Client 1 note doc_phys_b (3)
    const r3 = await app.request(
      '/v1/catalog/documents/doc_phys_b/reviews/me',
      {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token1}` },
        body: JSON.stringify({ rating: 3, comment: 'Correct' }),
      },
      createEnv(),
    );
    expect(r3.status).toBe(200);

    // Tri par Mieux notés (rating_desc) : doc_phys_a (4.5) -> doc_phys_b (3) -> doc_dig_c (0)
    const sortedRes = await app.request(
      '/v1/catalog/documents?sort=rating_desc',
      { method: 'GET' },
      createEnv(),
    );
    expect(sortedRes.status).toBe(200);
    const sortedJson = (await sortedRes.json()) as {
      documents: Array<{ id: string; ratingAverage: number; ratingCount: number }>;
    };
    expect(sortedJson.documents.map((d) => d.id)).toEqual([
      'doc_phys_a',
      'doc_phys_b',
      'doc_dig_c',
    ]);
    expect(sortedJson.documents[0]).toMatchObject({ ratingAverage: 4.5, ratingCount: 2 });
    expect(sortedJson.documents[1]).toMatchObject({ ratingAverage: 3, ratingCount: 1 });
    expect(sortedJson.documents[2]).toMatchObject({ ratingAverage: 0, ratingCount: 0 });

    // Lecture paginée des avis + myReview pour Client 1
    const listReviewsRes = await app.request(
      '/v1/catalog/documents/doc_phys_a/reviews',
      { method: 'GET', headers: { Authorization: `Bearer ${token1}` } },
      createEnv(),
    );
    expect(listReviewsRes.status).toBe(200);
    const listReviewsJson = (await listReviewsRes.json()) as {
      myReview: { rating: number; isOwnReview: boolean } | null;
      reviews: Array<{ authorName: string; rating: number }>;
      total: number;
    };
    expect(listReviewsJson.total).toBe(2);
    expect(listReviewsJson.myReview).toMatchObject({ rating: 5, isOwnReview: true });

    // Suppression de son propre avis par Client 2 (ne touche pas l'avis du Client 1)
    const delReview = await app.request(
      '/v1/catalog/documents/doc_phys_a/reviews/me',
      { method: 'DELETE', headers: { Authorization: `Bearer ${token2}` } },
      createEnv(),
    );
    expect(delReview.status).toBe(200);
    const delReviewJson = (await delReview.json()) as {
      deleted: boolean;
      summary: { average: number; count: number };
    };
    expect(delReviewJson.deleted).toBe(true);
    expect(delReviewJson.summary).toEqual({
      average: 5,
      count: 1,
      distribution: { 1: 0, 2: 0, 3: 0, 4: 0, 5: 1 },
    });
  });
});
