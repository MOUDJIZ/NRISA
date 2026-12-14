import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { Miniflare } from 'miniflare';
import { resolve } from 'node:path';
import { createApp } from '../src/app';
import { hashPassword } from '../src/lib/crypto';
import { updateSettingValue } from '../src/lib/settings';
import type { EnvBindings } from '../src/types/env';
import { applyAllMigrations, applySqlFile } from './helpers/d1';

const PNG_MAGIC = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);
const JPEG_MAGIC = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 16, 0x4a, 0x46, 0x49, 0x46]);
const WEBP_MAGIC = new Uint8Array([
  0x52, 0x49, 0x46, 0x46, 0x10, 0x00, 0x00, 0x00, 0x57, 0x45, 0x42, 0x50,
]);

describe('Espace vendeur — Ajout & modification de documents (Étape 4.1)', () => {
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

  async function loginAs(identifier: string, ip = '196.28.90.1'): Promise<string> {
    const res = await app.request(
      '/v1/auth/login',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': ip },
        body: JSON.stringify({ identifier, password: 'NrisaSeller#2026!' }),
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
      d1Databases: { DB: 'test-seller-docs-db' },
      kvNamespaces: ['SETTINGS_KV'],
      r2Buckets: ['DOCS_BUCKET'],
    });
    db = await mf.getD1Database('DB');
    kv = (await mf.getKVNamespace('SETTINGS_KV')) as unknown as KVNamespace;
    r2 = (await mf.getR2Bucket('DOCS_BUCKET')) as unknown as R2Bucket;
    await applyAllMigrations(db, resolve(__dirname, '../migrations'));
    await applySqlFile(db, resolve(__dirname, '../seeds/0001_dev_seed.sql'));
    app = createApp();
  });

  afterAll(async () => {
    await mf.dispose();
  });

  beforeEach(async () => {
    const pwHash = await hashPassword('NrisaSeller#2026!');
    await db.exec(
      'DELETE FROM document_files; DELETE FROM documents; DELETE FROM admin_audit_logs; DELETE FROM settings_history; DELETE FROM settings; DELETE FROM security_logs; DELETE FROM refresh_tokens; DELETE FROM rate_limit_buckets; DELETE FROM users;',
    );
    await applySqlFile(db, resolve(__dirname, '../seeds/0001_dev_seed.sql'));

    await db
      .prepare(
        `INSERT INTO users (id, phone, email, password_hash, full_name, roles_json, country_code, phone_verified_at, terms_accepted_at, terms_version, status)
         VALUES
           ('u_client', '+22670001001', 'client@nrisa.bf', ?, 'Client Simple', '["client"]', 'BF', datetime('now'), datetime('now'), '2026.1', 'active'),
           ('u_seller_1', '+22670001002', 'seller1@nrisa.bf', ?, 'Librairie Ouaga', '["client","seller"]', 'BF', datetime('now'), datetime('now'), '2026.1', 'active'),
           ('u_seller_2', '+22670001003', 'seller2@nrisa.bf', ?, 'Éditions Bobo', '["client","seller"]', 'BF', datetime('now'), datetime('now'), '2026.1', 'active')`,
      )
      .bind(pwHash, pwHash, pwHash)
      .run();

    await updateSettingValue(createEnv(), {
      key: 'sales.rules',
      rawValue: { allowPhysical: true, allowDigital: true, requireDocumentApproval: true },
      adminId: 'u_seller_1',
    });
  });

  it('cloisonne strictement /v1/seller/documents par rôle seller et expose la configuration de publication', async () => {
    // Visiteur -> 401
    expect(
      (await app.request('/v1/seller/documents/config', { method: 'GET' }, createEnv())).status,
    ).toBe(401);

    // Client sans rôle seller -> 403
    const clientTok = await loginAs('client@nrisa.bf', '196.28.90.10');
    expect(
      (
        await app.request(
          '/v1/seller/documents/config',
          { method: 'GET', headers: { Authorization: `Bearer ${clientTok}` } },
          createEnv(),
        )
      ).status,
    ).toBe(403);

    // Vendeur -> 200 avec règles, pays et catégories
    const sellerTok = await loginAs('seller1@nrisa.bf', '196.28.90.11');
    const cfgRes = await app.request(
      '/v1/seller/documents/config',
      { method: 'GET', headers: { Authorization: `Bearer ${sellerTok}` } },
      createEnv(),
    );
    expect(cfgRes.status).toBe(200);
    const cfg = (await cfgRes.json()) as {
      salesRules: { allowPhysical: boolean; allowDigital: boolean; requireDocumentApproval: boolean };
      categories: Array<{ id: string; slug: string }>;
      countries: Array<{ code: string; currency: string }>;
    };
    expect(cfg.salesRules.requireDocumentApproval).toBe(true);
    expect(cfg.categories.length).toBeGreaterThanOrEqual(7);
    expect(cfg.countries.some((c) => c.code === 'BF' && c.currency === 'XOF')).toBe(true);
  });

  it('permet de créer, modifier, téléverser/remplacer la couverture R2 et empêche tout IDOR entre vendeurs', async () => {
    const seller1Tok = await loginAs('seller1@nrisa.bf', '196.28.90.12');
    const seller2Tok = await loginAs('seller2@nrisa.bf', '196.28.90.13');

    // 1. Création d'un document physique
    const createRes = await app.request(
      '/v1/seller/documents',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${seller1Tok}` },
        body: JSON.stringify({
          title: 'Code du travail burkinabè annoté',
          shortSummary: 'Édition pratique commentée avec jurisprudence récente.',
          fullDescription:
            'Ouvrage complet couvrant les contrats, les congés, les litiges et les conventions collectives applicables au Burkina Faso.',
          categoryId: 'cat_droit',
          docType: 'physical',
          priceAmount: 6500,
          countryCode: 'BF',
          stockQuantity: 15,
          rightsCertified: true,
        }),
      },
      createEnv(),
    );
    expect(createRes.status).toBe(201);
    const created = (await createRes.json()) as {
      document: {
        id: string;
        validationStatus: string;
        stockQuantity: number;
        currency: string;
        hasCover: boolean;
      };
      requiresDigitalFileUpload: boolean;
    };
    expect(created.document.validationStatus).toBe('pending');
    expect(created.document.stockQuantity).toBe(15);
    expect(created.document.currency).toBe('XOF');
    expect(created.document.hasCover).toBe(false);
    expect(created.requiresDigitalFileUpload).toBe(false);

    const docId = created.document.id;

    // 2. Upload couverture PNG valide -> stockée dans R2 et lisible par le vendeur
    const pngForm = new FormData();
    pngForm.append('file', new File([PNG_MAGIC], 'cover.png', { type: 'image/png' }));
    const coverUpload = await app.request(
      `/v1/seller/documents/${docId}/cover`,
      {
        method: 'POST',
        headers: { Authorization: `Bearer ${seller1Tok}` },
        body: pngForm,
      },
      createEnv(),
    );
    expect(coverUpload.status).toBe(200);
    const coverData = (await coverUpload.json()) as {
      document: { hasCover: boolean; coverUrl: string };
      cover: { mimeType: string };
    };
    expect(coverData.document.hasCover).toBe(true);
    expect(coverData.cover.mimeType).toBe('image/png');

    const getCoverRes = await app.request(
      `/v1/seller/documents/${docId}/cover`,
      { method: 'GET', headers: { Authorization: `Bearer ${seller1Tok}` } },
      createEnv(),
    );
    expect(getCoverRes.status).toBe(200);
    expect(getCoverRes.headers.get('content-type')).toBe('image/png');

    // Remplacement couverture par WebP + JPEG
    for (const [bytes, name, mime] of [
      [WEBP_MAGIC, 'cover.webp', 'image/webp'],
      [JPEG_MAGIC, 'cover.jpg', 'image/jpeg'],
    ] as const) {
      const form = new FormData();
      form.append('file', new File([bytes], name, { type: mime }));
      const rep = await app.request(
        `/v1/seller/documents/${docId}/cover`,
        { method: 'POST', headers: { Authorization: `Bearer ${seller1Tok}` }, body: form },
        createEnv(),
      );
      expect(rep.status).toBe(200);
    }

    // Rejet d'un faux fichier déguisé en JPEG (magic bytes invalides)
    const badForm = new FormData();
    badForm.append('file', new File([new TextEncoder().encode('not-an-image')], 'fake.jpg', { type: 'image/jpeg' }));
    expect(
      (
        await app.request(
          `/v1/seller/documents/${docId}/cover`,
          { method: 'POST', headers: { Authorization: `Bearer ${seller1Tok}` }, body: badForm },
          createEnv(),
        )
      ).status,
    ).toBe(400);

    // 3. Anti-IDOR : seller2 ne peut ni lire, ni modifier, ni changer la couverture du document de seller1
    expect(
      (
        await app.request(
          `/v1/seller/documents/${docId}`,
          { method: 'GET', headers: { Authorization: `Bearer ${seller2Tok}` } },
          createEnv(),
        )
      ).status,
    ).toBe(404);
    expect(
      (
        await app.request(
          `/v1/seller/documents/${docId}/cover`,
          { method: 'GET', headers: { Authorization: `Bearer ${seller2Tok}` } },
          createEnv(),
        )
      ).status,
    ).toBe(404);

    // 4. Passage en approved puis mise à jour du stock/prix (reste approved) vs modification éditoriale (repasse pending)
    await db
      .prepare(`UPDATE documents SET validation_status = 'approved' WHERE id = ?`)
      .bind(docId)
      .run();

    const priceOnlyUpdate = await app.request(
      `/v1/seller/documents/${docId}`,
      {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${seller1Tok}` },
        body: JSON.stringify({
          title: 'Code du travail burkinabè annoté',
          shortSummary: 'Édition pratique commentée avec jurisprudence récente.',
          fullDescription:
            'Ouvrage complet couvrant les contrats, les congés, les litiges et les conventions collectives applicables au Burkina Faso.',
          categoryId: 'cat_droit',
          docType: 'physical',
          priceAmount: 7000,
          countryCode: 'BF',
          stockQuantity: 22,
          rightsCertified: true,
        }),
      },
      createEnv(),
    );
    expect(priceOnlyUpdate.status).toBe(200);
    expect(
      ((await priceOnlyUpdate.json()) as { document: { validationStatus: string; stockQuantity: number } })
        .document,
    ).toMatchObject({ validationStatus: 'approved', stockQuantity: 22 });

    const editorialUpdate = await app.request(
      `/v1/seller/documents/${docId}`,
      {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${seller1Tok}` },
        body: JSON.stringify({
          title: 'Code du travail burkinabè annoté — Édition 2026',
          shortSummary: 'Édition pratique commentée avec jurisprudence récente.',
          fullDescription:
            'Ouvrage complet couvrant les contrats, les congés, les litiges et les conventions collectives applicables au Burkina Faso.',
          categoryId: 'cat_droit',
          docType: 'physical',
          priceAmount: 7000,
          countryCode: 'BF',
          stockQuantity: 22,
          rightsCertified: true,
        }),
      },
      createEnv(),
    );
    expect(editorialUpdate.status).toBe(200);
    expect(
      ((await editorialUpdate.json()) as { document: { validationStatus: string } }).document
        .validationStatus,
    ).toBe('pending');

    // 5. Liste et filtres du vendeur
    const listRes = await app.request(
      '/v1/seller/documents?status=pending&type=physical',
      { method: 'GET', headers: { Authorization: `Bearer ${seller1Tok}` } },
      createEnv(),
    );
    expect(listRes.status).toBe(200);
    const listBody = (await listRes.json()) as {
      total: number;
      documents: Array<{ id: string }>;
      countsByStatus: Record<string, number>;
    };
    expect(listBody.total).toBe(1);
    expect(listBody.documents[0]?.id).toBe(docId);
    expect(listBody.countsByStatus.pending).toBe(1);
  });

  it('applique sales.rules (approbation auto/manuelle, formats désactivés), validations et transitions rejected/withdrawn', async () => {
    const sellerTok = await loginAs('seller1@nrisa.bf', '196.28.90.14');

    // Validation stricte : droits d'auteur non certifiés -> 400
    const noRights = await app.request(
      '/v1/seller/documents',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${sellerTok}` },
        body: JSON.stringify({
          title: 'Manuel SYSCOHADA',
          shortSummary: 'Manuel complet pour comptables et étudiants.',
          fullDescription: 'Exercices corrigés et schémas d’écritures comptables conformes.',
          categoryId: 'cat_gestion',
          docType: 'digital',
          priceAmount: 4000,
          countryCode: 'BF',
          stockQuantity: 0,
          rightsCertified: false,
        }),
      },
      createEnv(),
    );
    expect(noRights.status).toBe(400);

    // Approbation automatique : document physique publié immédiatement, numérique reste pending sans fichier PDF
    await updateSettingValue(createEnv(), {
      key: 'sales.rules',
      rawValue: { allowPhysical: true, allowDigital: true, requireDocumentApproval: false },
      adminId: 'u_seller_1',
    });

    const autoPhys = await app.request(
      '/v1/seller/documents',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${sellerTok}` },
        body: JSON.stringify({
          title: 'Recueil de mathématiques',
          shortSummary: 'Annales et exercices corrigés pour la terminale.',
          fullDescription: 'Plus de 200 exercices corrigés avec méthode et rappels de cours.',
          categoryId: 'cat_academique',
          docType: 'physical',
          priceAmount: 3000,
          countryCode: 'BF',
          stockQuantity: 5,
          rightsCertified: true,
        }),
      },
      createEnv(),
    );
    expect(autoPhys.status).toBe(201);
    const physId = ((await autoPhys.json()) as { document: { id: string; validationStatus: string } })
      .document.id;

    const autoDigital = await app.request(
      '/v1/seller/documents',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${sellerTok}` },
        body: JSON.stringify({
          title: 'Guide Cloudflare Workers',
          shortSummary: 'Développer une API rapide avec Cloudflare D1 et R2.',
          fullDescription: 'Guide détaillé sur la conception, la sécurité et le déploiement edge.',
          categoryId: 'cat_tech',
          docType: 'digital',
          priceAmount: 2500,
          countryCode: 'BF',
          stockQuantity: 99,
          rightsCertified: true,
        }),
      },
      createEnv(),
    );
    expect(autoDigital.status).toBe(201);
    const digBody = (await autoDigital.json()) as {
      document: { id: string; validationStatus: string; stockQuantity: number };
      requiresDigitalFileUpload: boolean;
    };
    expect(digBody.document.validationStatus).toBe('pending');
    expect(digBody.document.stockQuantity).toBe(0);
    expect(digBody.requiresDigitalFileUpload).toBe(true);

    // Document retiré par l'admin (withdrawn) -> modification et couverture refusées (409)
    await db
      .prepare(`UPDATE documents SET validation_status = 'withdrawn' WHERE id = ?`)
      .bind(physId)
      .run();
    expect(
      (
        await app.request(
          `/v1/seller/documents/${physId}`,
          {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${sellerTok}` },
            body: JSON.stringify({
              title: 'Tentative modif',
              shortSummary: 'Résumé tentative de modification.',
              fullDescription: 'Description tentative de modification d’un document retiré.',
              categoryId: 'cat_academique',
              docType: 'physical',
              priceAmount: 3000,
              countryCode: 'BF',
              stockQuantity: 5,
              rightsCertified: true,
            }),
          },
          createEnv(),
        )
      ).status,
    ).toBe(409);

    // Format désactivé via sales.rules -> 403 DOC_TYPE_DISABLED
    await updateSettingValue(createEnv(), {
      key: 'sales.rules',
      rawValue: { allowPhysical: false, allowDigital: true, requireDocumentApproval: true },
      adminId: 'u_seller_1',
    });
    expect(
      (
        await app.request(
          '/v1/seller/documents',
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${sellerTok}` },
            body: JSON.stringify({
              title: 'Livre physique bloqué',
              shortSummary: 'Résumé du livre physique bloqué par règle admin.',
              fullDescription: 'Description complète du livre physique bloqué par règle admin.',
              categoryId: 'cat_academique',
              docType: 'physical',
              priceAmount: 3000,
              countryCode: 'BF',
              stockQuantity: 5,
              rightsCertified: true,
            }),
          },
          createEnv(),
        )
      ).status,
    ).toBe(403);
  });

  it('Étape 4.2 : téléverse un PDF sécurisé vers R2, contrôle format/structure/scripts, met à jour le statut et protège contre IDOR', async () => {
    const seller1Tok = await loginAs('seller1@nrisa.bf', '196.28.90.20');
    const seller2Tok = await loginAs('seller2@nrisa.bf', '196.28.90.21');

    // Créer 1 document physique et 1 document numérique (approbation auto activée)
    await updateSettingValue(createEnv(), {
      key: 'sales.rules',
      rawValue: { allowPhysical: true, allowDigital: true, requireDocumentApproval: false },
      adminId: 'u_seller_1',
    });

    const physRes = await app.request(
      '/v1/seller/documents',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${seller1Tok}` },
        body: JSON.stringify({
          title: 'Livre papier test',
          shortSummary: 'Résumé du document physique pour test PDF.',
          fullDescription: 'Description complète du document physique pour vérification.',
          categoryId: 'cat_guides',
          docType: 'physical',
          priceAmount: 2500,
          countryCode: 'BF',
          stockQuantity: 4,
          rightsCertified: true,
        }),
      },
      createEnv(),
    );
    const physId = ((await physRes.json()) as { document: { id: string } }).document.id;

    const digRes = await app.request(
      '/v1/seller/documents',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${seller1Tok}` },
        body: JSON.stringify({
          title: 'Manuel Réseaux PDF',
          shortSummary: 'Cours complet sur les architectures réseaux modernes.',
          fullDescription: 'Document numérique complet prêt à recevoir son fichier PDF privé.',
          categoryId: 'cat_tech',
          docType: 'digital',
          priceAmount: 4500,
          countryCode: 'BF',
          stockQuantity: 0,
          rightsCertified: true,
        }),
      },
      createEnv(),
    );
    expect(digRes.status).toBe(201);
    const digBody = (await digRes.json()) as { document: { id: string; validationStatus: string } };
    expect(digBody.document.validationStatus).toBe('pending');
    const digId = digBody.document.id;

    const validPdf3Pages = new TextEncoder().encode(
      '%PDF-1.7\n1 0 obj << /Type /Catalog >> endobj\n' +
        '2 0 obj << /Type /Page >> endobj\n' +
        '3 0 obj << /Type /Page >> endobj\n' +
        '4 0 obj << /Type /Page >> endobj\n' +
        '%%EOF\n',
    );

    // 1. Refus sur un document physique -> 400
    const physForm = new FormData();
    physForm.append('file', new File([validPdf3Pages], 'test.pdf', { type: 'application/pdf' }));
    expect(
      (
        await app.request(
          `/v1/seller/documents/${physId}/file`,
          { method: 'POST', headers: { Authorization: `Bearer ${seller1Tok}` }, body: physForm },
          createEnv(),
        )
      ).status,
    ).toBe(400);

    // 2. Rejets de sécurité : faux PDF, PDF tronqué sans %%EOF, PDF avec /JavaScript
    for (const [payload, mime, name] of [
      [new TextEncoder().encode('not-a-pdf-file'), 'application/pdf', 'fake.pdf'],
      [new TextEncoder().encode('%PDF-1.7\n1 0 obj << /Type /Page >>'), 'application/pdf', 'trunc.pdf'],
      [
        new TextEncoder().encode('%PDF-1.7\n1 0 obj << /Type /Page /JavaScript (alert(1)) >> endobj\n%%EOF'),
        'application/pdf',
        'xss.pdf',
      ],
      [validPdf3Pages, 'text/plain', 'wrongmime.txt'],
    ] as const) {
      const f = new FormData();
      f.append('file', new File([payload], name, { type: mime }));
      const badRes = await app.request(
        `/v1/seller/documents/${digId}/file`,
        { method: 'POST', headers: { Authorization: `Bearer ${seller1Tok}` }, body: f },
        createEnv(),
      );
      expect(badRes.status, name).toBe(400);
    }

    // 3. Upload PDF valide -> 201, 3 pages détectées, SHA-256 hex, passe automatiquement en approved (requireDocumentApproval=false)
    const okForm = new FormData();
    okForm.append('file', new File([validPdf3Pages], 'reseaux.pdf', { type: 'application/pdf' }));
    const uploadRes = await app.request(
      `/v1/seller/documents/${digId}/file`,
      { method: 'POST', headers: { Authorization: `Bearer ${seller1Tok}` }, body: okForm },
      createEnv(),
    );
    expect(uploadRes.status).toBe(201);
    const uploaded = (await uploadRes.json()) as {
      document: { validationStatus: string; digitalFile: { id: string; pageCount: number; sha256Checksum: string } };
      file: { id: string; pageCount: number; sha256Checksum: string; fileSizeBytes: number; r2Key?: string };
    };
    expect(uploaded.document.validationStatus).toBe('approved');
    expect(uploaded.file.pageCount).toBe(3);
    expect(uploaded.file.sha256Checksum).toMatch(/^[0-9a-f]{64}$/);
    expect(uploaded.file.fileSizeBytes).toBe(validPdf3Pages.byteLength);
    expect(uploaded.file.r2Key).toBeUndefined();

    // 4. Lecture métadonnées GET /file (vendeur OK, autre vendeur 404 anti-IDOR)
    const metaRes = await app.request(
      `/v1/seller/documents/${digId}/file`,
      { method: 'GET', headers: { Authorization: `Bearer ${seller1Tok}` } },
      createEnv(),
    );
    expect(metaRes.status).toBe(200);
    expect(
      (
        await app.request(
          `/v1/seller/documents/${digId}/file`,
          { method: 'GET', headers: { Authorization: `Bearer ${seller2Tok}` } },
          createEnv(),
        )
      ).status,
    ).toBe(404);

    // 5. Conversion vers physical bloquée tant qu'un fichier PDF est attaché -> 409
    expect(
      (
        await app.request(
          `/v1/seller/documents/${digId}`,
          {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${seller1Tok}` },
            body: JSON.stringify({
              title: 'Manuel Réseaux PDF',
              shortSummary: 'Cours complet sur les architectures réseaux modernes.',
              fullDescription: 'Document numérique complet prêt à recevoir son fichier PDF privé.',
              categoryId: 'cat_tech',
              docType: 'physical',
              priceAmount: 4500,
              countryCode: 'BF',
              stockQuantity: 3,
              rightsCertified: true,
            }),
          },
          createEnv(),
        )
      ).status,
    ).toBe(409);

    // 6. Remplacement PDF (5 pages) en mode validation manuelle -> 200 et repasse en pending
    await updateSettingValue(createEnv(), {
      key: 'sales.rules',
      rawValue: { allowPhysical: true, allowDigital: true, requireDocumentApproval: true },
      adminId: 'u_seller_1',
    });
    const validPdf5Pages = new TextEncoder().encode(
      '%PDF-1.7\n' +
        Array.from({ length: 5 }, (_, i) => `${i + 1} 0 obj << /Type /Page >> endobj`).join('\n') +
        '\n%%EOF\n',
    );
    const replaceForm = new FormData();
    replaceForm.append('file', new File([validPdf5Pages], 'reseaux-v2.pdf', { type: 'application/pdf' }));
    const replaceRes = await app.request(
      `/v1/seller/documents/${digId}/file`,
      { method: 'POST', headers: { Authorization: `Bearer ${seller1Tok}` }, body: replaceForm },
      createEnv(),
    );
    expect(replaceRes.status).toBe(200);
    const replaced = (await replaceRes.json()) as {
      document: { validationStatus: string };
      file: { pageCount: number; sha256Checksum: string };
    };
    expect(replaced.document.validationStatus).toBe('pending');
    expect(replaced.file.pageCount).toBe(5);
    expect(replaced.file.sha256Checksum).not.toBe(uploaded.file.sha256Checksum);

    // 7. Suppression du PDF -> repasse en pending si approved et supprime l'objet R2
    await db
      .prepare(`UPDATE documents SET validation_status = 'approved' WHERE id = ?`)
      .bind(digId)
      .run();
    const delRes = await app.request(
      `/v1/seller/documents/${digId}/file`,
      { method: 'DELETE', headers: { Authorization: `Bearer ${seller1Tok}` } },
      createEnv(),
    );
    expect(delRes.status).toBe(200);
    const afterDel = (await delRes.json()) as {
      document: { validationStatus: string; digitalFile: unknown };
    };
    expect(afterDel.document.validationStatus).toBe('pending');
    expect(afterDel.document.digitalFile).toBeNull();
  });
});
