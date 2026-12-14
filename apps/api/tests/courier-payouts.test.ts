import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { Miniflare } from 'miniflare';
import { resolve } from 'node:path';
import { createApp } from '../src/app';
import {
  computeDeliveryPayoutSplit,
  creditCourierDeliveryEarning,
} from '../src/lib/courier-payouts';
import { hashPassword, sha256Hex } from '../src/lib/crypto';
import type { EnvBindings } from '../src/types/env';
import { applyAllMigrations, applySqlFile } from './helpers/d1';

describe('Versement des gains livreur dans son portefeuille après livraison validée (Étape 8.7)', () => {
  describe('Répartition pure frais de livraison -> part livreur + commission plateforme', () => {
    it('maintient exactement courierPayout + platformCommission === deliveryFee', () => {
      const s1 = computeDeliveryPayoutSplit({
        deliveryFee: 1500,
        contractedCourierPayout: 1275,
        courierSharePercent: 85,
      });
      expect(s1).toEqual({ courierPayout: 1275, platformCommission: 225 });
      expect(s1.courierPayout + s1.platformCommission).toBe(1500);

      const s2 = computeDeliveryPayoutSplit({
        deliveryFee: 1000,
        contractedCourierPayout: 0,
        courierSharePercent: 80,
      });
      expect(s2).toEqual({ courierPayout: 800, platformCommission: 200 });
    });
  });

  describe('Intégration API — crédit automatique sur code 4 chiffres, idempotence et GET /v1/courier/earnings', () => {
    let mf: Miniflare;
    let db: D1Database;
    let kv: KVNamespace;
    let app: ReturnType<typeof createApp>;

    const jwtSecret = 'test-nrisa-jwt-access-secret-minimum-32-chars';
    const otpPepper = 'test-nrisa-otp-pepper-32-chars';

    function createEnv(): EnvBindings {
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
        ADMIN_TOTP_SECRET: 'test-nrisa-totp-secret-minimum-32-chars',
        OTP_PEPPER: otpPepper,
      };
    }

    async function loginUser(email: string, ip: string): Promise<string> {
      const res = await app.request(
        '/v1/auth/login',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': ip },
          body: JSON.stringify({ identifier: email, password: 'NrisaPay#2026!' }),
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
        d1Databases: { DB: 'test-courier-payouts-db' },
        kvNamespaces: ['SETTINGS_KV'],
      });
      db = await mf.getD1Database('DB');
      kv = (await mf.getKVNamespace('SETTINGS_KV')) as unknown as KVNamespace;

      await applyAllMigrations(db, resolve(process.cwd(), 'migrations'));
      await applySqlFile(db, resolve(process.cwd(), 'seeds/0001_dev_seed.sql'));

      const pwHash = await hashPassword('NrisaPay#2026!');
      await db
        .prepare(
          `INSERT INTO users (id, full_name, phone, email, password_hash, roles_json, country_code, phone_verified_at, terms_accepted_at, terms_version, status)
           VALUES
             ('usr_w87_seller',  'Librairie Gains', '+22670008701', 'seller.w87@nrisa.bf',  ?, '["client","seller"]', 'BF', datetime('now'), datetime('now'), '2026.1', 'active'),
             ('usr_w87_buyer',   'Rokia Cliente',   '+22670008702', 'buyer.w87@nrisa.bf',   ?, '["client"]',          'BF', datetime('now'), datetime('now'), '2026.1', 'active'),
             ('usr_w87_courier', 'Adama Livreur',   '+22670008703', 'courier.w87@nrisa.bf', ?, '["client","courier"]','BF', datetime('now'), datetime('now'), '2026.1', 'active')`,
        )
        .bind(pwHash, pwHash, pwHash)
        .run();

      await db
        .prepare(
          `INSERT INTO documents (id, seller_id, title, short_summary, full_description, category, doc_type, price_amount, currency, country_code, stock_quantity, validation_status, rights_certified)
           VALUES ('doc_w87_phys', 'usr_w87_seller', 'Traité de Comptabilité', 'Résumé', 'Desc', 'droit-fiscalite', 'physical', 6000, 'XOF', 'BF', 10, 'approved', 1)`,
        )
        .run();

      app = createApp();
    });

    afterAll(async () => {
      await mf.dispose();
    });

    beforeEach(async () => {
      await db.exec(
        'DELETE FROM order_status_events; DELETE FROM deliveries; DELETE FROM orders; DELETE FROM notifications; DELETE FROM security_logs;',
      );
    });

    it('crédite automatiquement le portefeuille livreur à la validation du code 4 chiffres, reste idempotent et expose GET /v1/courier/earnings', async () => {
      const buyerToken = await loginUser('buyer.w87@nrisa.bf', '10.87.0.1');
      const courierToken = await loginUser('courier.w87@nrisa.bf', '10.87.0.2');

      // RBAC : un simple client est refusé sur /v1/courier/earnings
      const forbidden = await app.request(
        '/v1/courier/earnings',
        { headers: { Authorization: `Bearer ${buyerToken}` } },
        createEnv(),
      );
      expect(forbidden.status).toBe(403);

      const orderId = 'ord_w87_1';
      const deliveryId = 'del_w87_1';
      const code = '6148';
      const hash = await sha256Hex(`${orderId}:${code}:${otpPepper}`);

      await db
        .prepare(
          `INSERT INTO orders (id, buyer_id, seller_id, document_id, quantity, unit_price, delivery_fee, total_amount, currency, status, delivery_address, delivery_city, delivery_lat, delivery_lng, payment_method, handoff_code_hash)
           VALUES (?, 'usr_w87_buyer', 'usr_w87_seller', 'doc_w87_phys', 1, 6000, 2000, 8000, 'XOF', 'in_transit', 'Gounghin', 'Ouagadougou', 12.3629, -1.5535, 'wallet', ?)`,
        )
        .bind(orderId, hash)
        .run();

      await db
        .prepare(
          `INSERT INTO deliveries (id, order_id, courier_id, status, delivery_fee, courier_payout, currency)
           VALUES (?, ?, 'usr_w87_courier', 'arrived', 2000, 1700, 'XOF')`,
        )
        .bind(deliveryId, orderId)
        .run();

      // Refus de créditer avant validation de la livraison
      await expect(
        creditCourierDeliveryEarning(createEnv(), {
          deliveryId,
          courierId: 'usr_w87_courier',
          orderId,
          deliveryFee: 2000,
          courierPayout: 1700,
          currency: 'XOF',
        }),
      ).rejects.toThrow();

      // Validation de la livraison par code 4 chiffres -> crédit portefeuille automatique (+1700 XOF, commission 300 XOF)
      const completeRes = await app.request(
        `/v1/courier/deliveries/${deliveryId}/complete`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${courierToken}` },
          body: JSON.stringify({ handoffCode: code }),
        },
        createEnv(),
      );
      expect(completeRes.status).toBe(200);
      const completed = (await completeRes.json()) as {
        completion: {
          payout: {
            ledgerEntryId: string;
            creditedAmount: number;
            platformCommission: number;
            walletBalanceAfter: number;
            duplicate: boolean;
          };
        };
      };
      expect(completed.completion.payout).toMatchObject({
        creditedAmount: 1700,
        platformCommission: 300,
        walletBalanceAfter: 1700,
        duplicate: false,
      });
      expect(completed.completion.payout.ledgerEntryId).toBeTruthy();

      // Idempotence stricte : un second appel ne recrédite PAS le portefeuille
      const replay = await creditCourierDeliveryEarning(createEnv(), {
        deliveryId,
        courierId: 'usr_w87_courier',
        orderId,
        deliveryFee: 2000,
        courierPayout: 1700,
        currency: 'XOF',
      });
      expect(replay.duplicate).toBe(true);
      expect(replay.walletBalanceAfter).toBe(1700);

      // Le portefeuille NRISA du livreur reflète exactement 1700 XOF disponibles
      const walletRes = await app.request(
        '/v1/wallet',
        { headers: { Authorization: `Bearer ${courierToken}` } },
        createEnv(),
      );
      expect(walletRes.status).toBe(200);
      const walletBody = (await walletRes.json()) as {
        wallet: { balance: number; currency: string };
      };
      expect(walletBody.wallet.balance).toBe(1700);

      // Le tableau de gains livreur renvoie solde, gains du jour, total, commission et historique
      const earningsRes = await app.request(
        '/v1/courier/earnings',
        { headers: { Authorization: `Bearer ${courierToken}` } },
        createEnv(),
      );
      expect(earningsRes.status).toBe(200);
      const earningsBody = (await earningsRes.json()) as {
        wallet: { balance: number };
        summary: {
          completedDeliveriesCount: number;
          totalGrossFees: number;
          totalEarningsCredited: number;
          totalPlatformCommission: number;
          todayEarnings: number;
          todayDeliveriesCount: number;
        };
        recentPayouts: Array<{ deliveryId: string; courierPayout: number; platformCommission: number }>;
      };
      expect(earningsBody.wallet.balance).toBe(1700);
      expect(earningsBody.summary).toMatchObject({
        completedDeliveriesCount: 1,
        totalGrossFees: 2000,
        totalEarningsCredited: 1700,
        totalPlatformCommission: 300,
        todayEarnings: 1700,
        todayDeliveriesCount: 1,
      });
      expect(earningsBody.recentPayouts).toHaveLength(1);
      expect(earningsBody.recentPayouts[0]).toMatchObject({
        deliveryId,
        courierPayout: 1700,
        platformCommission: 300,
      });
    });
  });
});
