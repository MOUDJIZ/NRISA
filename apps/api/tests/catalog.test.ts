import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { Miniflare } from 'miniflare';
import { resolve } from 'node:path';
import { createApp } from '../src/app';
import { hashPassword } from '../src/lib/crypto';
import { updateSettingValue } from '../src/lib/settings';
import { computeTotpCode, encryptTotpSecret, generateTotpSecret } from '../src/lib/totp';
import type { EnvBindings } from '../src/types/env';
import { applyAllMigrations, applySqlFile } from './helpers/d1';

describe('Catalogue & Modèle Documents — Étape 3.1', () => {
  let mf: Miniflare;
  let db: D1Database;
  let kv: KVNamespace;
  let r2: R2Bucket;
  let app: ReturnType<typeof createApp>;

  const jwtSecret = 'test-nrisa-jwt-access-secret-minimum-32-chars';
  const totpKey = 'test-nrisa-totp-secret-minimum-32-chars';
  let adminSecret = '';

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
      ADMIN_TOTP_SECRET: totpKey,
      OTP_PEPPER: 'test-nrisa-otp-pepper-32-chars',
    };
  }

  async function loginClient(): Promise<string> {
    const res = await app.request(
      '/v1/auth/login',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '196.28.80.1' },
        body: JSON.stringify({ identifier: 'client@nrisa.bf', password: 'NrisaCatalog#2026!' }),
      },
      createEnv(),
    );
    expect(res.status).toBe(200);
    return ((await res.json()) as { accessToken: string }).accessToken;
  }

  async function loginAdmin(): Promise<string> {
    const loginRes = await app.request(
      '/v1/admin/auth/login',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '196.28.80.2' },
        body: JSON.stringify({ identifier: 'super@nrisa.bf', password: 'NrisaCatalog#2026!' }),
      },
      createEnv(),
    );
    expect(loginRes.status).toBe(200);
    const { challengeToken } = (await loginRes.json()) as { challengeToken: string };
    const code = await computeTotpCode(adminSecret, Math.floor(Date.now() / 1000 / 30));
    const verifyRes = await app.request(
      '/v1/admin/auth/mfa/verify',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '196.28.80.2' },
        body: JSON.stringify({ challengeToken, code }),
      },
      createEnv(),
    );
    expect(verifyRes.status).toBe(200);
    return ((await verifyRes.json()) as { accessToken: string }).accessToken;
  }

  beforeAll(async () => {
    mf = new Miniflare({
      modules: true,
      script: 'export default { fetch() { return new Response("ok"); } }',
      d1Databases: { DB: 'test-catalog-db' },
      kvNamespaces: ['SETTINGS_KV'],
      r2Buckets: ['DOCS_BUCKET'],
    });
    db = await mf.getD1Database('DB');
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
      'DELETE FROM document_files; DELETE FROM documents; DELETE FROM admin_sessions; DELETE FROM admin_mfa_challenges; DELETE FROM admin_audit_logs; DELETE FROM rate_limit_buckets; DELETE FROM security_logs; DELETE FROM refresh_tokens; DELETE FROM settings_history; DELETE FROM settings; DELETE FROM users;',
    );
    await applySqlFile(db, resolve(__dirname, '../seeds/0001_dev_seed.sql'));
    await kv.delete('setting:catalog.visitor_rules');
    await kv.delete('setting:sales.rules');

    const pwHash = await hashPassword('NrisaCatalog#2026!');
    await db
      .prepare(
        `INSERT INTO users (id, phone, email, password_hash, full_name, roles_json, country_code, preferred_locale, status, phone_verified_at, terms_accepted_at, terms_version)
         VALUES
         ('u_client', '+22670030001', 'client@nrisa.bf', ?, 'Aminata Client', '["client"]', 'BF', 'fr', 'active', datetime('now'), datetime('now'), '2026.1'),
         ('u_seller', '+22670030002', 'seller@nrisa.bf', ?, 'Librairie Ouaga', '["client","seller"]', 'BF', 'fr', 'active', datetime('now'), datetime('now'), '2026.1'),
         ('u_suspended_seller', '+22670030003', 'bad@nrisa.bf', ?, 'Vendeur Suspendu', '["client","seller"]', 'BF', 'fr', 'suspended', datetime('now'), datetime('now'), '2026.1')`,
      )
      .bind(pwHash, pwHash, pwHash)
      .run();

    adminSecret = generateTotpSecret();
    const adminEnc = await encryptTotpSecret(adminSecret, totpKey);
    await db
      .prepare(
        `INSERT INTO users (id, phone, email, password_hash, full_name, roles_json, admin_internal_role, country_code, preferred_locale, status, phone_verified_at, totp_secret_enc, totp_enabled, terms_accepted_at, terms_version)
         VALUES ('adm_super', '+22670030009', 'super@nrisa.bf', ?, 'Super Admin', '["client","admin"]', 'super_admin', 'BF', 'fr', 'active', datetime('now'), ?, 1, datetime('now'), '2026.1')`,
      )
      .bind(pwHash, adminEnc)
      .run();

    await r2.put('covers/doc_ohada.png', new Uint8Array([137, 80, 78, 71]), {
      httpMetadata: { contentType: 'image/png' },
    });

    const longSummary =
      'Manuel complet de droit OHADA des sociétés commerciales avec cas pratiques corrigés, schémas de synthèse et jurisprudence récente applicable dans toute la zone UEMOA.';

    await db
      .prepare(
        `INSERT INTO documents (id, seller_id, title, short_summary, full_description, category, category_id, doc_type, price_amount, currency, country_code, cover_r2_key, stock_quantity, validation_status, rights_certified, created_at)
         VALUES
         ('doc_1', 'u_seller', 'Droit OHADA Pratique', ?, 'Description détaillée complète réservée aux lecteurs authentifiés (chapitres 1 à 12).', 'droit-fiscalite', 'cat_droit', 'digital', 3500, 'XOF', 'BF', 'covers/doc_ohada.png', 0, 'approved', 1, '2026-12-01 10:00:00'),
         ('doc_2', 'u_seller', 'Annales Concours ENAREF 100% Corrigées', 'Sujets corrigés économie et finances publiques.', 'Annales imprimées reliées 320 pages pour la préparation ENAREF.', 'concours-examens', 'cat_concours', 'physical', 5000, 'XOF', 'BF', NULL, 12, 'approved', 1, '2026-12-02 10:00:00'),
         ('doc_3', 'u_seller', 'Comptabilité SYSCOHADA Révisé', 'Guide pratique de passation des écritures.', 'Livre broché hors stock temporaire.', 'gestion-finance', 'cat_gestion', 'physical', 8000, 'XOF', 'CI', NULL, 0, 'approved', 1, '2026-12-01 08:00:00'),
         ('doc_pending', 'u_seller', 'Document En Attente', 'Non publié.', 'Ne doit jamais apparaître publiquement.', 'academique', 'cat_academique', 'digital', 2000, 'XOF', 'BF', NULL, 0, 'pending', 1, '2026-12-02 11:00:00'),
         ('doc_suspended', 'u_suspended_seller', 'Vendeur Suspendu Doc', 'Masqué.', 'Masqué car vendeur suspendu.', 'academique', 'cat_academique', 'digital', 1500, 'XOF', 'BF', NULL, 0, 'approved', 1, '2026-12-02 12:00:00')`,
      )
      .bind(longSummary)
      .run();

    await db
      .prepare(
        `INSERT INTO document_files (id, document_id, r2_key, mime_type, file_size_bytes, page_count, sha256_checksum)
         VALUES ('df_1', 'doc_1', 'docs/private/doc_1.pdf', 'application/pdf', 102400, 148, 'abc123')`,
      )
      .run();
  });

  it('liste les catégories actives avec le compteur exact de documents publiés et filtre par pays', async () => {
    const res = await app.request('/v1/catalog/categories', { method: 'GET' }, createEnv());
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      categories: Array<{ id: string; slug: string; documentCount: number }>;
    };
    expect(body.categories.length).toBe(7);
    expect(body.categories.find((c) => c.slug === 'droit-fiscalite')?.documentCount).toBe(1);
    expect(body.categories.find((c) => c.slug === 'concours-examens')?.documentCount).toBe(1);
    expect(body.categories.find((c) => c.slug === 'gestion-finance')?.documentCount).toBe(1);
    // doc_pending et doc_suspended ne sont pas comptés
    expect(body.categories.find((c) => c.slug === 'academique')?.documentCount).toBe(0);

    const bfOnly = await app.request(
      '/v1/catalog/categories?country=bf',
      { method: 'GET' },
      createEnv(),
    );
    expect(bfOnly.status).toBe(200);
    const bfBody = (await bfOnly.json()) as {
      categories: Array<{ slug: string; documentCount: number }>;
    };
    expect(bfBody.categories.find((c) => c.slug === 'gestion-finance')?.documentCount).toBe(0);

    const badCountry = await app.request(
      '/v1/catalog/categories?country=BFA',
      { method: 'GET' },
      createEnv(),
    );
    expect(badCountry.status).toBe(400);
  });

  it('effectue la recherche et les filtres (q, catégorie, type, prix, stock, pays, tri) en protégeant contre les jokers LIKE', async () => {
    // Recherche échappant le joker % littéral ("100%")
    const searchPercent = await app.request(
      `/v1/catalog/documents?q=${encodeURIComponent('100%')}`,
      { method: 'GET' },
      createEnv(),
    );
    expect(searchPercent.status).toBe(200);
    const searchPercentBody = (await searchPercent.json()) as {
      total: number;
      documents: Array<{ id: string }>;
    };
    expect(searchPercentBody.total).toBe(1);
    expect(searchPercentBody.documents[0]?.id).toBe('doc_2');

    // Filtres combinés : catégorie + type + prix + stock + tri
    const filtered = await app.request(
      '/v1/catalog/documents?type=physical&inStock=true&minPrice=4000&maxPrice=6000&sort=price_asc',
      { method: 'GET' },
      createEnv(),
    );
    expect(filtered.status).toBe(200);
    const filteredBody = (await filtered.json()) as {
      total: number;
      documents: Array<{ id: string; inStock: boolean }>;
    };
    expect(filteredBody.total).toBe(1);
    expect(filteredBody.documents[0]).toMatchObject({ id: 'doc_2', inStock: true });

    // Filtre out-of-stock (physical stock_quantity = 0)
    const outOfStock = await app.request(
      '/v1/catalog/documents?inStock=false',
      { method: 'GET' },
      createEnv(),
    );
    expect(outOfStock.status).toBe(200);
    expect(((await outOfStock.json()) as { documents: Array<{ id: string }> }).documents.map((d) => d.id)).toEqual(['doc_3']);

    // Tris prix décroissant et alphabétique
    const priceDesc = await app.request(
      '/v1/catalog/documents?sort=price_desc',
      { method: 'GET' },
      createEnv(),
    );
    expect(priceDesc.status).toBe(200);
    expect(
      ((await priceDesc.json()) as { documents: Array<{ id: string }> }).documents.map((d) => d.id),
    ).toEqual(['doc_3', 'doc_2', 'doc_1']);

    const titleAsc = await app.request(
      '/v1/catalog/documents?sort=title_asc',
      { method: 'GET' },
      createEnv(),
    );
    expect(titleAsc.status).toBe(200);
    expect(
      ((await titleAsc.json()) as { documents: Array<{ id: string }> }).documents.map((d) => d.id),
    ).toEqual(['doc_2', 'doc_3', 'doc_1']);

    // Filtre par catégorie (slug ou ID)
    const catRes = await app.request(
      '/v1/catalog/documents?category=cat_droit',
      { method: 'GET' },
      createEnv(),
    );
    expect(catRes.status).toBe(200);
    expect(
      ((await catRes.json()) as { documents: Array<{ id: string; pageCount: number }> })
        .documents[0],
    ).toMatchObject({ id: 'doc_1', pageCount: 148 });

    // Validation des paramètres invalides -> 400
    for (const badPath of [
      '/v1/catalog/documents?type=audio',
      '/v1/catalog/documents?country=ZZZ',
      '/v1/catalog/documents?minPrice=-10',
      '/v1/catalog/documents?minPrice=5000&maxPrice=1000',
      '/v1/catalog/documents?inStock=maybe',
      '/v1/catalog/documents?sort=unknown',
      `/v1/catalog/documents?q=${'a'.repeat(101)}`,
      '/v1/catalog/documents?category=bad$cat',
    ]) {
      const badRes = await app.request(badPath, { method: 'GET' }, createEnv());
      expect(badRes.status, badPath).toBe(400);
    }
  });

  it('applique les paramètres admin (catalog.visitor_rules & sales.rules) et distingue visiteur vs client connecté sur la fiche et la couverture', async () => {
    const clientTok = await loginClient();
    const adminTok = await loginAdmin();

    // Ajuster catalog.visitor_rules via API admin : résumé max 60 caractères et max 2 documents publics
    const updateVisitorRules = await app.request(
      '/v1/admin/settings/catalog.visitor_rules',
      {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminTok}` },
        body: JSON.stringify({ value: { summaryMaxChars: 60, maxPublicDocuments: 2 } }),
      },
      createEnv(),
    );
    expect(updateVisitorRules.status).toBe(200);

    // Visiteur plafonné à 2 documents et résumé tronqué à 60 chars
    const visitorList = await app.request(
      '/v1/catalog/documents?limit=10',
      { method: 'GET' },
      createEnv(),
    );
    expect(visitorList.status).toBe(200);
    const visitorListBody = (await visitorList.json()) as {
      total: number;
      visibleTotal: number;
      visitorLimited: boolean;
      actor: string;
      documents: Array<{ id: string; shortSummary: string; summaryTruncated: boolean }>;
    };
    expect(visitorListBody.actor).toBe('visitor');
    expect(visitorListBody.total).toBe(3);
    expect(visitorListBody.visibleTotal).toBe(2);
    expect(visitorListBody.visitorLimited).toBe(true);
    expect(visitorListBody.documents.length).toBe(2);

    // Client connecté voit les 3 documents sans troncature
    const clientList = await app.request(
      '/v1/catalog/documents?limit=10',
      { method: 'GET', headers: { Authorization: `Bearer ${clientTok}` } },
      createEnv(),
    );
    expect(clientList.status).toBe(200);
    const clientListBody = (await clientList.json()) as {
      total: number;
      visibleTotal: number;
      visitorLimited: boolean;
      actor: string;
      documents: Array<{ id: string; summaryTruncated: boolean }>;
    };
    expect(clientListBody.actor).toBe('user');
    expect(clientListBody.visibleTotal).toBe(3);
    expect(clientListBody.visitorLimited).toBe(false);
    expect(clientListBody.documents.length).toBe(3);
    expect(clientListBody.documents.find((d) => d.id === 'doc_1')?.summaryTruncated).toBe(false);

    // Fiche document : visiteur sans texte complet vs client avec texte complet
    const visitorDetail = await app.request(
      '/v1/catalog/documents/doc_1',
      { method: 'GET' },
      createEnv(),
    );
    expect(visitorDetail.status).toBe(200);
    const vdBody = (await visitorDetail.json()) as {
      document: {
        accessLevel: string;
        shortSummary: string;
        fullDescription: string | null;
        requiresAuthForFullText: boolean;
        requiresAuthForPurchase: boolean;
      };
    };
    expect(vdBody.document.accessLevel).toBe('visitor_preview');
    expect(vdBody.document.shortSummary.length).toBeLessThanOrEqual(60);
    expect(vdBody.document.shortSummary.endsWith('…')).toBe(true);
    expect(vdBody.document.fullDescription).toBeNull();
    expect(vdBody.document.requiresAuthForFullText).toBe(true);
    expect(vdBody.document.requiresAuthForPurchase).toBe(true);

    const clientDetail = await app.request(
      '/v1/catalog/documents/doc_1',
      { method: 'GET', headers: { Authorization: `Bearer ${clientTok}` } },
      createEnv(),
    );
    expect(clientDetail.status).toBe(200);
    const cdBody = (await clientDetail.json()) as {
      document: {
        accessLevel: string;
        fullDescription: string | null;
        requiresAuthForFullText: boolean;
      };
    };
    expect(cdBody.document.accessLevel).toBe('authenticated_full');
    expect(cdBody.document.fullDescription).toContain('chapitres 1 à 12');
    expect(cdBody.document.requiresAuthForFullText).toBe(false);

    // Documents non approuvés ou de vendeur suspendu -> 404
    expect(
      (await app.request('/v1/catalog/documents/doc_pending', { method: 'GET' }, createEnv()))
        .status,
    ).toBe(404);
    expect(
      (await app.request('/v1/catalog/documents/doc_suspended', { method: 'GET' }, createEnv()))
        .status,
    ).toBe(404);

    // Couverture R2 publique pour document approuvé
    const coverRes = await app.request(
      '/v1/catalog/documents/doc_1/cover',
      { method: 'GET' },
      createEnv(),
    );
    expect(coverRes.status).toBe(200);
    expect(coverRes.headers.get('content-type')).toBe('image/png');
    expect(
      (await app.request('/v1/catalog/documents/doc_2/cover', { method: 'GET' }, createEnv())).status,
    ).toBe(404);

    // Désactiver les documents physiques via sales.rules -> disparaissent aussitôt du catalogue public
    await updateSettingValue(createEnv(), {
      key: 'sales.rules',
      rawValue: { allowPhysical: false, allowDigital: true, requireDocumentApproval: true },
      adminId: 'adm_super',
    });

    const digitalOnlyList = await app.request(
      '/v1/catalog/documents',
      { method: 'GET' },
      createEnv(),
    );
    expect(digitalOnlyList.status).toBe(200);
    expect(
      ((await digitalOnlyList.json()) as { documents: Array<{ id: string }> }).documents.map(
        (d) => d.id,
      ),
    ).toEqual(['doc_1']);
    expect(
      (await app.request('/v1/catalog/documents/doc_2', { method: 'GET' }, createEnv())).status,
    ).toBe(404);
  });

  it('Étape 3.4 : gère la pagination (hasMore/nextOffset), le mode compact connexion faible et le cache ETag/304 sur les couvertures', async () => {
    // Restaurer sales.rules pour réactiver physique + numérique
    await updateSettingValue(createEnv(), {
      key: 'sales.rules',
      rawValue: { allowPhysical: true, allowDigital: true, requireDocumentApproval: true },
      adminId: 'adm_super',
    });
    await updateSettingValue(createEnv(), {
      key: 'catalog.visitor_rules',
      rawValue: { summaryMaxChars: 180, maxPublicDocuments: 24 },
      adminId: 'adm_super',
    });

    const clientTok = await loginClient();

    // 1. Pagination multi-pages : page 1 (limit=2, offset=0) -> hasMore=true, nextOffset=2
    const page1Res = await app.request(
      '/v1/catalog/documents?limit=2&offset=0',
      { method: 'GET', headers: { Authorization: `Bearer ${clientTok}` } },
      createEnv(),
    );
    expect(page1Res.status).toBe(200);
    expect(page1Res.headers.get('cache-control')).toContain('private');
    expect(page1Res.headers.get('vary')).toContain('Authorization');
    const page1 = (await page1Res.json()) as {
      documents: Array<{ id: string }>;
      hasMore: boolean;
      nextOffset: number | null;
      compact: boolean;
    };
    expect(page1.documents.length).toBe(2);
    expect(page1.hasMore).toBe(true);
    expect(page1.nextOffset).toBe(2);
    expect(page1.compact).toBe(false);

    // Page 2 (limit=2, offset=2) -> dernier document, hasMore=false, nextOffset=null
    const page2Res = await app.request(
      '/v1/catalog/documents?limit=2&offset=2',
      { method: 'GET', headers: { Authorization: `Bearer ${clientTok}` } },
      createEnv(),
    );
    expect(page2Res.status).toBe(200);
    const page2 = (await page2Res.json()) as {
      documents: Array<{ id: string }>;
      hasMore: boolean;
      nextOffset: number | null;
    };
    expect(page2.documents.length).toBe(1);
    expect(page2.hasMore).toBe(false);
    expect(page2.nextOffset).toBeNull();

    // 2. Mode connexion faible (compact=true) : limit par défaut = 10 et résumé tronqué <= 90 chars
    const compactRes = await app.request(
      '/v1/catalog/documents?compact=true',
      { method: 'GET' },
      createEnv(),
    );
    expect(compactRes.status).toBe(200);
    expect(compactRes.headers.get('cache-control')).toContain('public');
    const compactBody = (await compactRes.json()) as {
      limit: number;
      compact: boolean;
      documents: Array<{ id: string; shortSummary: string; summaryTruncated: boolean }>;
    };
    expect(compactBody.compact).toBe(true);
    expect(compactBody.limit).toBe(10);
    const compactDoc1 = compactBody.documents.find((d) => d.id === 'doc_1');
    expect(compactDoc1).toBeDefined();
    expect(compactDoc1!.shortSummary.length).toBeLessThanOrEqual(90);
    expect(compactDoc1!.summaryTruncated).toBe(true);

    // compact invalide -> 400
    expect(
      (await app.request('/v1/catalog/documents?compact=yes', { method: 'GET' }, createEnv()))
        .status,
    ).toBe(400);

    // 3. Couverture optimisée : paramètres w/q validés + ETag + 304 Not Modified
    const cover200 = await app.request(
      '/v1/catalog/documents/doc_1/cover?w=200&q=75',
      { method: 'GET' },
      createEnv(),
    );
    expect(cover200.status).toBe(200);
    const etag = cover200.headers.get('etag');
    expect(etag).toBeTruthy();
    expect(cover200.headers.get('cache-control')).toContain('max-age=86400');

    const cover304 = await app.request(
      '/v1/catalog/documents/doc_1/cover?w=200&q=75',
      { method: 'GET', headers: { 'If-None-Match': etag! } },
      createEnv(),
    );
    expect(cover304.status).toBe(304);
    expect(cover304.headers.get('etag')).toBe(etag);
    expect((await cover304.arrayBuffer()).byteLength).toBe(0);

    // Paramètres w/q hors bornes -> 400
    expect(
      (
        await app.request(
          '/v1/catalog/documents/doc_1/cover?w=20',
          { method: 'GET' },
          createEnv(),
        )
      ).status,
    ).toBe(400);
    expect(
      (
        await app.request(
          '/v1/catalog/documents/doc_1/cover?q=10',
          { method: 'GET' },
          createEnv(),
        )
      ).status,
    ).toBe(400);
  });
});
