import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { Miniflare } from 'miniflare';
import { resolve } from 'node:path';
import { createApp } from '../src/app';
import { hashPassword } from '../src/lib/crypto';
import {
  computeSubscriptionRevenueDistribution,
  formatPeriodKey,
  resolvePeriodWindow,
} from '../src/lib/revenue-share';
import { updateSettingValue } from '../src/lib/settings';
import { computeTotpCode, encryptTotpSecret, generateTotpSecret } from '../src/lib/totp';
import type { EnvBindings } from '../src/types/env';
import { applyAllMigrations, applySqlFile } from './helpers/d1';

function toSqlUtc(ms: number): string {
  return new Date(ms).toISOString().replace('T', ' ').slice(0, 19);
}

describe('Suivi des lectures et répartition des revenus d’abonnement (Étape 6.6)', () => {
  describe('Calculs purs de répartition (pages_read, reads, flat) et fenêtres de période', () => {
    it('répartit exactement le pool distribuable selon pages_read, reads et flat sans perte d’arrondi', () => {
      const sellers = [
        { sellerId: 's_a', sellerName: 'Vendeur A', readsCount: 1, pagesRead: 9 },
        { sellerId: 's_b', sellerName: 'Vendeur B', readsCount: 3, pagesRead: 1 },
      ];

      // 10 000 XOF brut, 20 % commission => 2 000 XOF plateforme, 8 000 XOF vendeurs
      const byPages = computeSubscriptionRevenueDistribution({
        grossPoolAmount: 10_000,
        commissionPercent: 20,
        allocationMode: 'pages_read',
        sellers,
      });
      expect(byPages.commissionAmount).toBe(2000);
      expect(byPages.distributableAmount).toBe(8000);
      expect(byPages.distributedAmount).toBe(8000);
      expect(byPages.unallocatedRemainder).toBe(0);
      expect(byPages.items.find((i) => i.sellerId === 's_a')?.amount).toBe(7200);
      expect(byPages.items.find((i) => i.sellerId === 's_b')?.amount).toBe(800);

      // Mode reads : 1 lecture vs 3 lectures => 25 % vs 75 %
      const byReads = computeSubscriptionRevenueDistribution({
        grossPoolAmount: 10_000,
        commissionPercent: 20,
        allocationMode: 'reads',
        sellers,
      });
      expect(byReads.items.find((i) => i.sellerId === 's_a')?.amount).toBe(2000);
      expect(byReads.items.find((i) => i.sellerId === 's_b')?.amount).toBe(6000);

      // Mode flat : partage équitable 50 / 50
      const byFlat = computeSubscriptionRevenueDistribution({
        grossPoolAmount: 10_000,
        commissionPercent: 20,
        allocationMode: 'flat',
        sellers,
      });
      expect(byFlat.items.find((i) => i.sellerId === 's_a')?.amount).toBe(4000);
      expect(byFlat.items.find((i) => i.sellerId === 's_b')?.amount).toBe(4000);

      // Plus fort reste (8 000 / 3 = 2666.666...) => 2667 + 2667 + 2666 = 8 000 exact
      const threeWay = computeSubscriptionRevenueDistribution({
        grossPoolAmount: 10_000,
        commissionPercent: 20,
        allocationMode: 'flat',
        sellers: [
          { sellerId: 's_1', readsCount: 1, pagesRead: 1 },
          { sellerId: 's_2', readsCount: 1, pagesRead: 1 },
          { sellerId: 's_3', readsCount: 1, pagesRead: 1 },
        ],
      });
      expect(threeWay.distributedAmount).toBe(8000);
      expect(threeWay.unallocatedRemainder).toBe(0);
      expect(threeWay.items.map((i) => i.amount).sort((a, b) => b - a)).toEqual([2667, 2667, 2666]);
    });

    it('résout correctement les fenêtres mensuelles (YYYY-MM) et hebdomadaires ISO (YYYY-Www)', () => {
      const monthly = resolvePeriodWindow({ periodKey: '2026-12', payoutCycle: 'monthly' });
      expect(monthly.periodStartSql).toBe('2026-12-01 00:00:00');
      expect(monthly.periodEndSql).toBe('2027-01-01 00:00:00');

      const weekly = resolvePeriodWindow({ periodKey: '2026-W50', payoutCycle: 'weekly' });
      expect(weekly.payoutCycle).toBe('weekly');
      expect(weekly.periodStartSql).toBe('2026-12-07 00:00:00');
      expect(weekly.periodEndSql).toBe('2026-12-14 00:00:00');

      expect(formatPeriodKey(new Date('2026-12-07T18:00:00Z'), 'weekly')).toBe('2026-W50');
      expect(formatPeriodKey(new Date('2026-12-07T18:00:00Z'), 'monthly')).toBe('2026-12');
    });
  });

  describe('Intégration API complète (D1, KV, portefeuilles, RBAC)', () => {
    let mf: Miniflare;
    let db: D1Database;
    let kv: KVNamespace;
    let app: ReturnType<typeof createApp>;

    const jwtSecret = 'test-nrisa-jwt-access-secret-minimum-32-chars';
    const totpKey = 'test-nrisa-totp-secret-minimum-32-chars';
    let finTotpSecret = '';
    let modTotpSecret = '';

    function createEnv(overrides: Partial<EnvBindings> = {}): EnvBindings {
      return {
        DB: db,
        DOCS_BUCKET: {} as R2Bucket,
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
        ...overrides,
      };
    }

    async function loginUser(email: string, ip: string): Promise<string> {
      const res = await app.request(
        '/v1/auth/login',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': ip },
          body: JSON.stringify({ identifier: email, password: 'NrisaRev#2026!' }),
        },
        createEnv(),
      );
      expect(res.status).toBe(200);
      return ((await res.json()) as { accessToken: string }).accessToken;
    }

    async function loginAdmin(email: string, totpSecret: string, ip: string): Promise<string> {
      const loginRes = await app.request(
        '/v1/admin/auth/login',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': ip },
          body: JSON.stringify({ identifier: email, password: 'NrisaRev#2026!' }),
        },
        createEnv(),
      );
      expect(loginRes.status).toBe(200);
      const { challengeToken } = (await loginRes.json()) as { challengeToken: string };
      const code = await computeTotpCode(totpSecret, Math.floor(Date.now() / 1000 / 30));

      const verifyRes = await app.request(
        '/v1/admin/auth/mfa/verify',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': ip },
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
        d1Databases: { DB: 'test-revenue-share-db' },
        kvNamespaces: ['SETTINGS_KV'],
      });
      db = await mf.getD1Database('DB');
      kv = (await mf.getKVNamespace('SETTINGS_KV')) as unknown as KVNamespace;

      await applyAllMigrations(db, resolve(process.cwd(), 'migrations'));
      await applySqlFile(db, resolve(process.cwd(), 'seeds/0001_dev_seed.sql'));

      const pwHash = await hashPassword('NrisaRev#2026!');
      finTotpSecret = generateTotpSecret();
      modTotpSecret = generateTotpSecret();
      const finEnc = await encryptTotpSecret(finTotpSecret, totpKey);
      const modEnc = await encryptTotpSecret(modTotpSecret, totpKey);

      await db
        .prepare(
          `INSERT INTO users (id, full_name, phone, email, password_hash, roles_json, admin_internal_role, country_code, phone_verified_at, totp_secret_enc, totp_enabled, terms_accepted_at, terms_version, status)
           VALUES
             ('usr_rev_seller_a', 'Éditions Alpha', '+22677001001', 'seller.a@nrisa.bf', ?, '["client","seller"]', NULL, 'BF', datetime('now'), NULL, 0, datetime('now'), '2026.1', 'active'),
             ('usr_rev_seller_b', 'Éditions Bêta', '+22677001002', 'seller.b@nrisa.bf', ?, '["client","seller"]', NULL, 'BF', datetime('now'), NULL, 0, datetime('now'), '2026.1', 'active'),
             ('usr_rev_reader_1', 'Mariam Lectrice', '+22677001003', 'reader.1@nrisa.bf', ?, '["client"]', NULL, 'BF', datetime('now'), NULL, 0, datetime('now'), '2026.1', 'active'),
             ('usr_rev_reader_2', 'Boubacar Lecteur', '+22677001004', 'reader.2@nrisa.bf', ?, '["client"]', NULL, 'BF', datetime('now'), NULL, 0, datetime('now'), '2026.1', 'active'),
             ('usr_rev_nosub', 'Sans Abo', '+22677001005', 'nosub.rev@nrisa.bf', ?, '["client"]', NULL, 'BF', datetime('now'), NULL, 0, datetime('now'), '2026.1', 'active'),
             ('adm_rev_fin', 'Admin Finance', '+22677002001', 'fin.rev@nrisa.bf', ?, '["client","admin"]', 'finance', 'BF', datetime('now'), ?, 1, datetime('now'), '2026.1', 'active'),
             ('adm_rev_mod', 'Admin Modérateur', '+22677002002', 'mod.rev@nrisa.bf', ?, '["client","admin"]', 'moderator', 'BF', datetime('now'), ?, 1, datetime('now'), '2026.1', 'active')`,
        )
        .bind(pwHash, pwHash, pwHash, pwHash, pwHash, pwHash, finEnc, pwHash, modEnc)
        .run();

      await db
        .prepare(
          `INSERT INTO documents (id, seller_id, title, short_summary, full_description, category, doc_type, price_amount, currency, country_code, stock_quantity, validation_status, rights_certified)
           VALUES
             ('doc_rev_a', 'usr_rev_seller_a', 'Traité Fiscalité', 'Résumé A', 'Desc A', 'droit-fiscalite', 'digital', 2500, 'XOF', 'BF', 0, 'approved', 1),
             ('doc_rev_b', 'usr_rev_seller_b', 'Précis Comptable', 'Résumé B', 'Desc B', 'droit-fiscalite', 'digital', 2500, 'XOF', 'BF', 0, 'approved', 1)`,
        )
        .run();

      await db
        .prepare(
          `INSERT INTO document_files (id, document_id, r2_key, mime_type, file_size_bytes, page_count, sha256_checksum)
           VALUES
             ('file_rev_a', 'doc_rev_a', 'documents/a/doc_rev_a.pdf', 'application/pdf', 2048, 20, 'sha-a'),
             ('file_rev_b', 'doc_rev_b', 'documents/b/doc_rev_b.pdf', 'application/pdf', 2048, 10, 'sha-b')`,
        )
        .run();

      app = createApp();
    });

    afterAll(async () => {
      await mf.dispose();
    });

    beforeEach(async () => {
      await db.exec(
        'DELETE FROM subscription_payout_items; DELETE FROM subscription_payout_cycles; DELETE FROM reading_events; DELETE FROM subscriptions; DELETE FROM notifications; DELETE FROM admin_audit_logs;',
      );
      await updateSettingValue(createEnv(), {
        key: 'subscriptions.revenue_share',
        rawValue: { mode: 'pages_read', payoutCycle: 'monthly' },
        adminId: 'adm_rev_fin',
      });
      await updateSettingValue(createEnv(), {
        key: 'commissions.rates',
        rawValue: { physicalPercent: 10, subscriptionPercent: 20, deliveryPercent: 15 },
        adminId: 'adm_rev_fin',
      });
    });

    it('enregistre les lectures dédupliquées, exclut les auto-lectures, s’adapte au mode choisi par l’admin et crédite les portefeuilles vendeurs sans doublon', async () => {
      const now = Date.now();
      const currentPeriodKey = formatPeriodKey(new Date(now), 'monthly');

      // 3 abonnements actifs ce mois-ci : 4000 + 4000 + 2000 = 10 000 XOF brut
      // (commission 20 % => 2 000 XOF plateforme, 8 000 XOF distribuables aux vendeurs)
      await db
        .prepare(
          `INSERT INTO subscriptions (id, user_id, plan_id, status, auto_renew, starts_at, ends_at, grace_ends_at, payment_method, price_paid, currency)
           VALUES
             ('sub_rev_r1', 'usr_rev_reader_1', 'plan_bf_monthly', 'active', 1, ?, ?, ?, 'wallet', 4000, 'XOF'),
             ('sub_rev_r2', 'usr_rev_reader_2', 'plan_bf_monthly', 'active', 1, ?, ?, ?, 'mobile_money', 4000, 'XOF'),
             ('sub_rev_sa', 'usr_rev_seller_a', 'plan_bf_monthly', 'active', 0, ?, ?, ?, 'wallet', 2000, 'XOF')`,
        )
        .bind(
          toSqlUtc(now - 60_000),
          toSqlUtc(now + 29 * 86400_000),
          toSqlUtc(now + 32 * 86400_000),
          toSqlUtc(now - 60_000),
          toSqlUtc(now + 29 * 86400_000),
          toSqlUtc(now + 32 * 86400_000),
          toSqlUtc(now - 60_000),
          toSqlUtc(now + 29 * 86400_000),
          toSqlUtc(now + 32 * 86400_000),
        )
        .run();

      const r1Token = await loginUser('reader.1@nrisa.bf', '10.66.0.1');
      const r2Token = await loginUser('reader.2@nrisa.bf', '10.66.0.2');
      const sellerAToken = await loginUser('seller.a@nrisa.bf', '10.66.0.3');
      const noSubToken = await loginUser('nosub.rev@nrisa.bf', '10.66.0.4');

      // 1. Non-abonné refusé (403)
      const noSubRes = await app.request(
        '/v1/reader/documents/doc_rev_a/reading-events',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${noSubToken}` },
          body: JSON.stringify({ sessionId: 'rd_nosub_1', pageNumbers: [1] }),
        },
        createEnv(),
      );
      expect(noSubRes.status).toBe(403);

      // 2. Numéro de page hors bornes refusé (400)
      const badPageRes = await app.request(
        '/v1/reader/documents/doc_rev_b/reading-events',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${r1Token}` },
          body: JSON.stringify({ sessionId: 'rd_bad_page', pageNumbers: [99] }),
        },
        createEnv(),
      );
      expect(badPageRes.status).toBe(400);

      // 3. Lecteur 1 lit 8 pages distinctes de Vendeur A (en 2 requêtes avec doublons de pages) -> 1 lecture, 8 pages
      const r1Part1 = await app.request(
        '/v1/reader/documents/doc_rev_a/reading-events',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${r1Token}` },
          body: JSON.stringify({
            sessionId: 'rd_r1_doc_a',
            pageNumbers: [1, 2, 3, 4],
            durationSeconds: 40,
            lastPageNumber: 4,
          }),
        },
        createEnv(),
      );
      expect(r1Part1.status).toBe(200);

      const r1Part2 = await app.request(
        '/v1/reader/documents/doc_rev_a/reading-events',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${r1Token}` },
          body: JSON.stringify({
            sessionId: 'rd_r1_doc_a',
            pageNumbers: [3, 4, 5, 6, 7, 8],
            durationSeconds: 95,
            lastPageNumber: 8,
          }),
        },
        createEnv(),
      );
      expect(r1Part2.status).toBe(200);
      const r1Event = ((await r1Part2.json()) as {
        event: { pagesRead: number; durationSeconds: number; countedForRevenueShare: boolean };
      }).event;
      expect(r1Event.pagesRead).toBe(8);
      expect(r1Event.durationSeconds).toBe(95);
      expect(r1Event.countedForRevenueShare).toBe(true);

      // Tentative de hijacking de session par lecteur 2 -> 403 READING_SESSION_MISMATCH
      const hijackRes = await app.request(
        '/v1/reader/documents/doc_rev_a/reading-events',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${r2Token}` },
          body: JSON.stringify({ sessionId: 'rd_r1_doc_a', pageNumbers: [1] }),
        },
        createEnv(),
      );
      expect(hijackRes.status).toBe(403);

      // 4. Auto-lecture de Vendeur A sur son propre document -> enregistrée mais exclue du partage !
      const selfReadRes = await app.request(
        '/v1/reader/documents/doc_rev_a/reading-events',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${sellerAToken}` },
          body: JSON.stringify({
            sessionId: 'rd_self_a',
            pageNumbers: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10],
          }),
        },
        createEnv(),
      );
      expect(selfReadRes.status).toBe(200);
      expect(
        ((await selfReadRes.json()) as { event: { countedForRevenueShare: boolean } }).event
          .countedForRevenueShare,
      ).toBe(false);

      // 5. Lecteur 1 et Lecteur 2 lisent chacun 1 page de Vendeur B (2 lectures, 2 pages)
      for (const [tok, sess] of [
        [r1Token, 'rd_r1_doc_b'],
        [r2Token, 'rd_r2_doc_b'],
      ] as const) {
        const res = await app.request(
          '/v1/reader/documents/doc_rev_b/reading-events',
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tok}` },
            body: JSON.stringify({ sessionId: sess, pageNumbers: [1] }),
          },
          createEnv(),
        );
        expect(res.status).toBe(200);
      }

      // Récap éligible :
      // - Vendeur A : 1 lecture, 8 pages (auto-lecture ignorée)
      // - Vendeur B : 2 lectures, 2 pages
      // Pool : 10 000 XOF brut, commission 20 % = 2 000 XOF, distribuable = 8 000 XOF

      const finToken = await loginAdmin('fin.rev@nrisa.bf', finTotpSecret, '10.66.0.10');
      const modToken = await loginAdmin('mod.rev@nrisa.bf', modTotpSecret, '10.66.0.11');

      // Modérateur refusé sur preview finance (403)
      const modPreview = await app.request(
        `/v1/admin/subscriptions/revenue-share/preview?periodKey=${currentPeriodKey}`,
        { method: 'GET', headers: { Authorization: `Bearer ${modToken}` } },
        createEnv(),
      );
      expect(modPreview.status).toBe(403);

      // Preview en mode pages_read : A = 8/10 = 6400 XOF, B = 2/10 = 1600 XOF
      const previewPagesRes = await app.request(
        `/v1/admin/subscriptions/revenue-share/preview?periodKey=${currentPeriodKey}`,
        { method: 'GET', headers: { Authorization: `Bearer ${finToken}` } },
        createEnv(),
      );
      expect(previewPagesRes.status).toBe(200);
      const previewPages = ((await previewPagesRes.json()) as {
        preview: {
          allocationMode: string;
          grossPoolAmount: number;
          commissionAmount: number;
          distributableAmount: number;
          items: Array<{ sellerId: string; amount: number; pagesRead: number; readsCount: number }>;
        };
      }).preview;
      expect(previewPages.allocationMode).toBe('pages_read');
      expect(previewPages.grossPoolAmount).toBe(10_000);
      expect(previewPages.commissionAmount).toBe(2000);
      expect(previewPages.distributableAmount).toBe(8000);
      expect(previewPages.items.find((i) => i.sellerId === 'usr_rev_seller_a')?.amount).toBe(6400);
      expect(previewPages.items.find((i) => i.sellerId === 'usr_rev_seller_b')?.amount).toBe(1600);

      // Changement du mode admin -> reads (1 lecture vs 2 lectures => 2667 vs 5333 XOF)
      await updateSettingValue(createEnv(), {
        key: 'subscriptions.revenue_share',
        rawValue: { mode: 'reads', payoutCycle: 'monthly' },
        adminId: 'adm_rev_fin',
      });
      const previewReadsRes = await app.request(
        `/v1/admin/subscriptions/revenue-share/preview?periodKey=${currentPeriodKey}`,
        { method: 'GET', headers: { Authorization: `Bearer ${finToken}` } },
        createEnv(),
      );
      const previewReads = ((await previewReadsRes.json()) as {
        preview: {
          allocationMode: string;
          items: Array<{ sellerId: string; amount: number }>;
        };
      }).preview;
      expect(previewReads.allocationMode).toBe('reads');
      expect(previewReads.items.find((i) => i.sellerId === 'usr_rev_seller_a')?.amount).toBe(2667);
      expect(previewReads.items.find((i) => i.sellerId === 'usr_rev_seller_b')?.amount).toBe(5333);

      // Revenir en mode pages_read et exécuter la répartition réelle
      await updateSettingValue(createEnv(), {
        key: 'subscriptions.revenue_share',
        rawValue: { mode: 'pages_read', payoutCycle: 'monthly' },
        adminId: 'adm_rev_fin',
      });

      const distributeRes = await app.request(
        '/v1/admin/subscriptions/revenue-share/distribute',
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${finToken}`,
          },
          body: JSON.stringify({ periodKey: currentPeriodKey, currency: 'XOF' }),
        },
        createEnv(),
      );
      expect(distributeRes.status).toBe(201);
      const { cycle } = (await distributeRes.json()) as {
        cycle: {
          id: string;
          distributedAmount: number;
          items: Array<{ sellerId: string; amount: number; ledgerEntryId: string }>;
        };
      };
      expect(cycle.distributedAmount).toBe(8000);
      expect(cycle.items).toHaveLength(2);
      expect(cycle.items.every((i) => Boolean(i.ledgerEntryId))).toBe(true);

      // 2e exécution sur la même période -> 409 PAYOUT_CYCLE_ALREADY_DISTRIBUTED (zéro double crédit)
      const duplicateDistribute = await app.request(
        '/v1/admin/subscriptions/revenue-share/distribute',
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${finToken}`,
          },
          body: JSON.stringify({ periodKey: currentPeriodKey, currency: 'XOF' }),
        },
        createEnv(),
      );
      expect(duplicateDistribute.status).toBe(409);
      expect(((await duplicateDistribute.json()) as { error: { code: string } }).error.code).toBe(
        'PAYOUT_CYCLE_ALREADY_DISTRIBUTED',
      );

      // Vérifier l'historique admin des cycles
      const cyclesRes = await app.request(
        '/v1/admin/subscriptions/revenue-share/cycles',
        { method: 'GET', headers: { Authorization: `Bearer ${finToken}` } },
        createEnv(),
      );
      expect(cyclesRes.status).toBe(200);
      const { cycles } = (await cyclesRes.json()) as { cycles: Array<{ id: string }> };
      expect(cycles[0]?.id).toBe(cycle.id);

      // Vérifier le solde du portefeuille de Vendeur A (+6400 XOF) et sa vue revenus d'abonnement
      const walletRes = await app.request(
        '/v1/wallet',
        { method: 'GET', headers: { Authorization: `Bearer ${sellerAToken}` } },
        createEnv(),
      );
      expect(walletRes.status).toBe(200);
      expect(((await walletRes.json()) as { wallet: { balance: number } }).wallet.balance).toBe(
        6400,
      );

      const sellerRevRes = await app.request(
        `/v1/seller/dashboard/subscription-revenue?periodKey=${currentPeriodKey}`,
        { method: 'GET', headers: { Authorization: `Bearer ${sellerAToken}` } },
        createEnv(),
      );
      expect(sellerRevRes.status).toBe(200);
      const sellerRev = (await sellerRevRes.json()) as {
        currentPeriod: { readsCount: number; pagesRead: number };
        totalEarnedFromSubscriptions: number;
        payouts: Array<{ periodKey: string; amount: number }>;
      };
      expect(sellerRev.currentPeriod.readsCount).toBe(1);
      expect(sellerRev.currentPeriod.pagesRead).toBe(8);
      expect(sellerRev.totalEarnedFromSubscriptions).toBe(6400);
      expect(sellerRev.payouts[0]).toMatchObject({
        periodKey: currentPeriodKey,
        amount: 6400,
      });
    });
  });
});
