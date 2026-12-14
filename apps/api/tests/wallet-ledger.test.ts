import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { Miniflare } from 'miniflare';
import { resolve } from 'node:path';
import { createApp } from '../src/app';
import { hashPassword } from '../src/lib/crypto';
import {
  appendLedgerEntry,
  computeBalanceFromEntries,
  computeWalletBalance,
  ensureUserWallet,
  verifyWalletLedgerIntegrity,
} from '../src/lib/ledger';
import type { EnvBindings } from '../src/types/env';
import { applyAllMigrations, applySqlFile } from './helpers/d1';

describe('Portefeuille — Registre immuable des mouvements et calcul du solde (Étape 5.1)', () => {
  let mf: Miniflare;
  let db: D1Database;
  let kv: KVNamespace;
  let r2: R2Bucket;
  let app: ReturnType<typeof createApp>;
  let suffix = '';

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

  async function loginAs(identifier: string, ip: string): Promise<string> {
    const res = await app.request(
      '/v1/auth/login',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': ip },
        body: JSON.stringify({ identifier, password: 'NrisaWallet#2026!' }),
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
      d1Databases: { DB: 'test-wallet-ledger-db' },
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
    // ledger_entries étant strictement immuable (jamais supprimé), chaque test crée des utilisateurs/portefeuilles isolés
    suffix = crypto.randomUUID().slice(0, 8);
    const pwHash = await hashPassword('NrisaWallet#2026!');

    await db
      .prepare(
        `INSERT INTO users (id, phone, email, password_hash, full_name, roles_json, country_code, phone_verified_at, terms_accepted_at, terms_version, status)
         VALUES
           (?, ?, ?, ?, 'Client Portefeuille 1', '["client"]', 'BF', datetime('now'), datetime('now'), '2026.1', 'active'),
           (?, ?, ?, ?, 'Client Portefeuille 2', '["client"]', 'BF', datetime('now'), datetime('now'), '2026.1', 'active')`,
      )
      .bind(
        `u_w1_${suffix}`,
        `+226751${suffix.slice(0, 5).replace(/[^0-9]/g, '1').padEnd(5, '1')}`,
        `w1-${suffix}@nrisa.bf`,
        pwHash,
        `u_w2_${suffix}`,
        `+226752${suffix.slice(0, 5).replace(/[^0-9]/g, '2').padEnd(5, '2')}`,
        `w2-${suffix}@nrisa.bf`,
        pwHash,
      )
      .run();
  });

  it('garantit l’immuabilité SQLite (UPDATE et DELETE impossibles) et le calcul exact du solde', async () => {
    const env = createEnv();
    const wallet = await ensureUserWallet(env, `u_w1_${suffix}`);
    expect(wallet.currency).toBe('XOF');
    expect(wallet.status).toBe('active');

    // Solde initial = 0
    const initial = await computeWalletBalance(db, wallet.id);
    expect(initial.balance).toBe(0);
    expect(initial.entriesCount).toBe(0);

    // Série complète de mouvements : +10000 topup, -3500 payment, +4500 earning, +1500 refund, -2500 withdrawal -> solde attendu = 10000
    const topup = await appendLedgerEntry(db, {
      walletId: wallet.id,
      entryType: 'topup',
      direction: 'credit',
      amount: 10000,
      currency: 'XOF',
      referenceType: 'mobile_money_topup',
      referenceId: `top_${suffix}`,
      idempotencyKey: `idk_top_${suffix}`,
      metadata: { provider: 'orange_money' },
    });
    expect(topup.duplicate).toBe(false);
    expect(topup.balanceAfter).toBe(10000);

    await appendLedgerEntry(db, {
      walletId: wallet.id,
      entryType: 'payment',
      direction: 'debit',
      amount: 3500,
      currency: 'XOF',
      referenceType: 'order',
      referenceId: `ord_${suffix}`,
      idempotencyKey: `idk_pay_${suffix}`,
    });
    await appendLedgerEntry(db, {
      walletId: wallet.id,
      entryType: 'earning',
      direction: 'credit',
      amount: 4500,
      currency: 'XOF',
      referenceType: 'order_payout',
      referenceId: `pay_${suffix}`,
      idempotencyKey: `idk_earn_${suffix}`,
    });
    await appendLedgerEntry(db, {
      walletId: wallet.id,
      entryType: 'refund',
      direction: 'credit',
      amount: 1500,
      currency: 'XOF',
      referenceType: 'dispute_refund',
      referenceId: `ref_${suffix}`,
      idempotencyKey: `idk_ref_${suffix}`,
    });
    const wd = await appendLedgerEntry(db, {
      walletId: wallet.id,
      entryType: 'withdrawal',
      direction: 'debit',
      amount: 2500,
      currency: 'XOF',
      referenceType: 'withdrawal',
      referenceId: `wd_${suffix}`,
      idempotencyKey: `idk_wd_${suffix}`,
    });
    expect(wd.balanceAfter).toBe(10000);

    const breakdown = await computeWalletBalance(db, wallet.id);
    expect(breakdown).toMatchObject({
      balance: 10000,
      totalCredits: 16000,
      totalDebits: 6000,
      entriesCount: 5,
      dailySpent: 6000,
      totalsByType: {
        topup: 10000,
        payment: 3500,
        earning: 4500,
        withdrawal: 2500,
        refund: 1500,
        commission: 0,
      },
    });

    // Rapprochement d'intégrité ligne par ligne
    const integrity = await verifyWalletLedgerIntegrity(db, wallet.id);
    expect(integrity).toEqual({
      valid: true,
      entriesCount: 5,
      sqlBalance: 10000,
      computedBalance: 10000,
      issues: [],
    });

    // Fonction pure
    const pure = computeBalanceFromEntries([
      { entryType: 'topup', direction: 'credit', amount: 5000 },
      { entryType: 'payment', direction: 'debit', amount: 1200 },
    ]);
    expect(pure.balance).toBe(3800);

    // Triggers SQLite : UPDATE et DELETE sur ledger_entries doivent échouer !
    await expect(
      db.prepare('UPDATE ledger_entries SET amount = 999999 WHERE id = ?').bind(topup.entry.id).run(),
    ).rejects.toThrow(/append-only/i);

    await expect(
      db.prepare('DELETE FROM ledger_entries WHERE id = ?').bind(topup.entry.id).run(),
    ).rejects.toThrow(/append-only/i);

    // Trigger SQLite : DELETE d'un portefeuille ayant des écritures doit aussi échouer !
    await expect(
      db.prepare('DELETE FROM wallets WHERE id = ?').bind(wallet.id).run(),
    ).rejects.toThrow(/cannot be deleted/i);
  });

  it('applique idempotence, anti-solde négatif, validation des montants/sens et gel de portefeuille', async () => {
    const env = createEnv();
    const wallet = await ensureUserWallet(env, `u_w1_${suffix}`);

    // Crédit initial de 5000 XOF
    const first = await appendLedgerEntry(db, {
      walletId: wallet.id,
      entryType: 'topup',
      direction: 'credit',
      amount: 5000,
      currency: 'XOF',
      referenceType: 'topup',
      referenceId: `t1_${suffix}`,
      idempotencyKey: `idk_same_${suffix}`,
    });
    expect(first.duplicate).toBe(false);

    // Rejeu identique -> idempotent, solde inchangé (5000)
    const replay = await appendLedgerEntry(db, {
      walletId: wallet.id,
      entryType: 'topup',
      direction: 'credit',
      amount: 5000,
      currency: 'XOF',
      referenceType: 'topup',
      referenceId: `t1_${suffix}`,
      idempotencyKey: `idk_same_${suffix}`,
    });
    expect(replay.duplicate).toBe(true);
    expect(replay.entry.id).toBe(first.entry.id);
    expect(replay.balanceAfter).toBe(5000);

    // Même clé d'idempotence avec montant différent -> 409 IDEMPOTENCY_CONFLICT
    await expect(
      appendLedgerEntry(db, {
        walletId: wallet.id,
        entryType: 'topup',
        direction: 'credit',
        amount: 6000,
        currency: 'XOF',
        referenceType: 'topup',
        referenceId: `t1_${suffix}`,
        idempotencyKey: `idk_same_${suffix}`,
      }),
    ).rejects.toMatchObject({ statusCode: 409, code: 'IDEMPOTENCY_CONFLICT' });

    // Débit supérieur au solde -> 409 INSUFFICIENT_BALANCE
    await expect(
      appendLedgerEntry(db, {
        walletId: wallet.id,
        entryType: 'payment',
        direction: 'debit',
        amount: 5001,
        currency: 'XOF',
        referenceType: 'order',
        referenceId: `ord_over_${suffix}`,
        idempotencyKey: `idk_over_${suffix}`,
      }),
    ).rejects.toMatchObject({ statusCode: 409, code: 'INSUFFICIENT_BALANCE' });

    // Montant <= 0 ou non entier refusé
    await expect(
      appendLedgerEntry(db, {
        walletId: wallet.id,
        entryType: 'topup',
        direction: 'credit',
        amount: 0,
        currency: 'XOF',
        referenceType: 'topup',
        referenceId: `t0_${suffix}`,
        idempotencyKey: `idk_zero_${suffix}`,
      }),
    ).rejects.toMatchObject({ statusCode: 400, code: 'INVALID_AMOUNT' });

    await expect(
      appendLedgerEntry(db, {
        walletId: wallet.id,
        entryType: 'topup',
        direction: 'credit',
        amount: 12.5,
        currency: 'XOF',
        referenceType: 'topup',
        referenceId: `tf_${suffix}`,
        idempotencyKey: `idk_float_${suffix}`,
      }),
    ).rejects.toMatchObject({ statusCode: 400, code: 'INVALID_AMOUNT' });

    // Direction incohérente refusée (topup en debit)
    await expect(
      appendLedgerEntry(db, {
        walletId: wallet.id,
        entryType: 'topup',
        direction: 'debit',
        amount: 1000,
        currency: 'XOF',
        referenceType: 'topup',
        referenceId: `tbad_${suffix}`,
        idempotencyKey: `idk_baddir_${suffix}`,
      }),
    ).rejects.toMatchObject({ statusCode: 400, code: 'INVALID_LEDGER_DIRECTION' });

    // Devise incompatible refusée
    await expect(
      appendLedgerEntry(db, {
        walletId: wallet.id,
        entryType: 'topup',
        direction: 'credit',
        amount: 1000,
        currency: 'EUR',
        referenceType: 'topup',
        referenceId: `teur_${suffix}`,
        idempotencyKey: `idk_eur_${suffix}`,
      }),
    ).rejects.toMatchObject({ statusCode: 409, code: 'WALLET_CURRENCY_MISMATCH' });

    // Débit exact jusqu'à 0 autorisé
    const exact = await appendLedgerEntry(db, {
      walletId: wallet.id,
      entryType: 'payment',
      direction: 'debit',
      amount: 5000,
      currency: 'XOF',
      referenceType: 'order',
      referenceId: `ord_exact_${suffix}`,
      idempotencyKey: `idk_exact_${suffix}`,
    });
    expect(exact.balanceAfter).toBe(0);

    // Portefeuille gelé refuse toute nouvelle opération standard
    await db.prepare("UPDATE wallets SET status = 'frozen' WHERE id = ?").bind(wallet.id).run();
    await expect(
      appendLedgerEntry(db, {
        walletId: wallet.id,
        entryType: 'topup',
        direction: 'credit',
        amount: 1000,
        currency: 'XOF',
        referenceType: 'topup',
        referenceId: `tfrz_${suffix}`,
        idempotencyKey: `idk_frz_${suffix}`,
      }),
    ).rejects.toMatchObject({ statusCode: 403, code: 'WALLET_FROZEN' });
  });

  it('expose GET /v1/wallet et GET /v1/wallet/ledger avec filtres et isolation stricte entre utilisateurs', async () => {
    // Visiteur -> 401
    expect((await app.request('/v1/wallet', { method: 'GET' }, createEnv())).status).toBe(401);
    expect((await app.request('/v1/wallet/ledger', { method: 'GET' }, createEnv())).status).toBe(401);

    const env = createEnv();
    const w1 = await ensureUserWallet(env, `u_w1_${suffix}`);
    const w2 = await ensureUserWallet(env, `u_w2_${suffix}`);

    await appendLedgerEntry(db, {
      walletId: w1.id,
      entryType: 'topup',
      direction: 'credit',
      amount: 12000,
      currency: 'XOF',
      referenceType: 'topup',
      referenceId: `top_api_${suffix}`,
      idempotencyKey: `idk_api_1_${suffix}`,
    });
    await appendLedgerEntry(db, {
      walletId: w1.id,
      entryType: 'payment',
      direction: 'debit',
      amount: 4000,
      currency: 'XOF',
      referenceType: 'order',
      referenceId: `ord_api_${suffix}`,
      idempotencyKey: `idk_api_2_${suffix}`,
    });
    await appendLedgerEntry(db, {
      walletId: w2.id,
      entryType: 'topup',
      direction: 'credit',
      amount: 99000,
      currency: 'XOF',
      referenceType: 'topup',
      referenceId: `top_other_${suffix}`,
      idempotencyKey: `idk_api_other_${suffix}`,
    });

    const tok1 = await loginAs(`w1-${suffix}@nrisa.bf`, '196.28.105.1');
    const walletRes = await app.request(
      '/v1/wallet',
      { method: 'GET', headers: { Authorization: `Bearer ${tok1}` } },
      createEnv(),
    );
    expect(walletRes.status).toBe(200);
    const walletJson = (await walletRes.json()) as {
      wallet: {
        id: string;
        balance: number;
        totalCredits: number;
        totalDebits: number;
        dailySpent: number;
        entriesCount: number;
      };
      recentEntries: Array<{ id: string; entryType: string; amount: number }>;
    };
    expect(walletJson.wallet).toMatchObject({
      id: w1.id,
      balance: 8000,
      totalCredits: 12000,
      totalDebits: 4000,
      dailySpent: 4000,
      entriesCount: 2,
    });
    expect(walletJson.recentEntries).toHaveLength(2);

    // Filtre par entryType=payment
    const ledgerRes = await app.request(
      '/v1/wallet/ledger?entryType=payment&direction=debit',
      { method: 'GET', headers: { Authorization: `Bearer ${tok1}` } },
      createEnv(),
    );
    expect(ledgerRes.status).toBe(200);
    const ledgerJson = (await ledgerRes.json()) as {
      balance: number;
      total: number;
      entries: Array<{ entryType: string; amount: number; referenceId: string }>;
    };
    expect(ledgerJson.balance).toBe(8000);
    expect(ledgerJson.total).toBe(1);
    expect(ledgerJson.entries[0]).toMatchObject({
      entryType: 'payment',
      amount: 4000,
      referenceId: `ord_api_${suffix}`,
    });

    // Paramètre invalide -> 400
    expect(
      (
        await app.request(
          '/v1/wallet/ledger?entryType=unknown',
          { method: 'GET', headers: { Authorization: `Bearer ${tok1}` } },
          createEnv(),
        )
      ).status,
    ).toBe(400);
  });
});
