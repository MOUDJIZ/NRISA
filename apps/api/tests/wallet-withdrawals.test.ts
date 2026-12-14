import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { Miniflare } from 'miniflare';
import { resolve } from 'node:path';
import { createApp } from '../src/app';
import { hashPassword } from '../src/lib/crypto';
import {
  appendLedgerEntry,
  ensureUserWallet,
  verifyWalletLedgerIntegrity,
} from '../src/lib/ledger';
import { updateSettingValue } from '../src/lib/settings';
import type { SmsMessage, SmsProvider } from '../src/lib/sms';
import { computeTotpCode, encryptTotpSecret, generateTotpSecret } from '../src/lib/totp';
import type { EnvBindings } from '../src/types/env';
import { applyAllMigrations, applySqlFile } from './helpers/d1';

describe('Portefeuille — Demandes de retrait vendeurs & livreurs et validation Finance (Étape 5.6)', () => {
  let mf: Miniflare;
  let db: D1Database;
  let kv: KVNamespace;
  let r2: R2Bucket;
  let app: ReturnType<typeof createApp>;
  let sentSms: SmsMessage[] = [];
  let suffix = '';

  const jwtSecret = 'test-nrisa-jwt-access-secret-minimum-32-chars';
  const totpKey = 'test-nrisa-totp-secret-minimum-32-chars';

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
      ADMIN_TOTP_SECRET: totpKey,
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
        body: JSON.stringify({ identifier, password: 'NrisaWithdraw#2026!' }),
      },
      createEnv(),
    );
    expect(res.status).toBe(200);
    return ((await res.json()) as { accessToken: string }).accessToken;
  }

  async function loginAdmin(email: string, secret: string, ip: string): Promise<string> {
    const loginRes = await app.request(
      '/v1/admin/auth/login',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': ip },
        body: JSON.stringify({ identifier: email, password: 'NrisaWithdraw#2026!' }),
      },
      createEnv(),
    );
    expect(loginRes.status).toBe(200);
    const { challengeToken } = (await loginRes.json()) as { challengeToken: string };
    const code = await computeTotpCode(secret, Math.floor(Date.now() / 1000 / 30));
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

  async function seedEarnings(userId: string, amount: number): Promise<string> {
    const wallet = await ensureUserWallet(createEnv(), userId);
    await appendLedgerEntry(db, {
      walletId: wallet.id,
      entryType: 'earning',
      direction: 'credit',
      amount,
      currency: 'XOF',
      referenceType: 'order_settlement',
      referenceId: `settle_${crypto.randomUUID().slice(0, 8)}`,
      idempotencyKey: `earn_${userId}_${crypto.randomUUID().slice(0, 8)}`,
    });
    return wallet.id;
  }

  async function setupPin(token: string, pin: string): Promise<void> {
    const res = await app.request(
      '/v1/wallet/pin',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({
          currentPassword: 'NrisaWithdraw#2026!',
          pin,
          confirmPin: pin,
        }),
      },
      createEnv(),
    );
    expect(res.status).toBe(201);
  }

  let financeTotp = '';
  let modTotp = '';

  beforeAll(async () => {
    mf = new Miniflare({
      modules: true,
      script: 'export default { fetch() { return new Response("ok"); } }',
      d1Databases: { DB: 'test-wallet-withdrawals-db' },
      kvNamespaces: ['SETTINGS_KV'],
      r2Buckets: ['DOCS_BUCKET'],
    });
    db = await mf.getD1Database('DB');
    kv = (await mf.getKVNamespace('SETTINGS_KV')) as unknown as KVNamespace;
    r2 = (await mf.getR2Bucket('DOCS_BUCKET')) as unknown as R2Bucket;
    await applyAllMigrations(db, resolve(__dirname, '../migrations'));
    await applySqlFile(db, resolve(__dirname, '../seeds/0001_dev_seed.sql'));

    const smsProvider: SmsProvider = {
      async send(msg) {
        sentSms.push(msg);
      },
    };
    app = createApp({ smsProvider });
  });

  afterAll(async () => {
    await mf.dispose();
  });

  beforeEach(async () => {
    sentSms = [];
    suffix = crypto.randomUUID().slice(0, 8);
    const pwHash = await hashPassword('NrisaWithdraw#2026!');

    financeTotp = generateTotpSecret();
    modTotp = generateTotpSecret();
    const financeEnc = await encryptTotpSecret(financeTotp, totpKey);
    const modEnc = await encryptTotpSecret(modTotp, totpKey);

    await db
      .prepare(
        `INSERT INTO users (id, phone, email, password_hash, full_name, roles_json, country_code, phone_verified_at, terms_accepted_at, terms_version, status)
         VALUES
           (?, ?, ?, ?, 'Client Simple', '["client"]', 'BF', datetime('now'), datetime('now'), '2026.1', 'active'),
           (?, ?, ?, ?, 'Vendeur Pro', '["client","seller"]', 'BF', datetime('now'), datetime('now'), '2026.1', 'active'),
           (?, ?, ?, ?, 'Livreur Rapide', '["client","courier"]', 'BF', datetime('now'), datetime('now'), '2026.1', 'active')`,
      )
      .bind(
        `u_cli_${suffix}`,
        `+226711${suffix.slice(0, 5).replace(/[^0-9]/g, '1').padEnd(5, '1')}`,
        `cli-${suffix}@nrisa.bf`,
        pwHash,
        `u_sel_${suffix}`,
        `+226722${suffix.slice(0, 5).replace(/[^0-9]/g, '2').padEnd(5, '2')}`,
        `sel-${suffix}@nrisa.bf`,
        pwHash,
        `u_cou_${suffix}`,
        `+226733${suffix.slice(0, 5).replace(/[^0-9]/g, '3').padEnd(5, '3')}`,
        `cou-${suffix}@nrisa.bf`,
        pwHash,
      )
      .run();

    await db
      .prepare(
        `INSERT INTO users (id, phone, email, password_hash, full_name, roles_json, admin_internal_role, country_code, phone_verified_at, terms_accepted_at, terms_version, totp_secret_enc, totp_enabled, status)
         VALUES
           (?, ?, ?, ?, 'Finance Admin', '["admin"]', 'finance', 'BF', datetime('now'), datetime('now'), '2026.1', ?, 1, 'active'),
           (?, ?, ?, ?, 'Mod Admin', '["admin"]', 'moderator', 'BF', datetime('now'), datetime('now'), '2026.1', ?, 1, 'active')`,
      )
      .bind(
        `adm_fin_${suffix}`,
        `+226744${suffix.slice(0, 5).replace(/[^0-9]/g, '4').padEnd(5, '4')}`,
        `fin-${suffix}@nrisa.bf`,
        pwHash,
        financeEnc,
        `adm_mod_${suffix}`,
        `+226755${suffix.slice(0, 5).replace(/[^0-9]/g, '5').padEnd(5, '5')}`,
        `mod-${suffix}@nrisa.bf`,
        pwHash,
        modEnc,
      )
      .run();
  });

  it('applique RBAC (client refusé, vendeur/livreur autorisés, modérateur refusé côté admin), minimum, délai réglable, approbation Finance, refus avec recrédit et annulation', async () => {
    const sellerId = `u_sel_${suffix}`;
    const courierId = `u_cou_${suffix}`;

    const sellerWalletId = await seedEarnings(sellerId, 30_000);
    const courierWalletId = await seedEarnings(courierId, 15_000);

    const clientToken = await loginUser(`cli-${suffix}@nrisa.bf`, '196.28.150.1');
    const sellerToken = await loginUser(`sel-${suffix}@nrisa.bf`, '196.28.150.2');
    const courierToken = await loginUser(`cou-${suffix}@nrisa.bf`, '196.28.150.3');
    const financeToken = await loginAdmin(`fin-${suffix}@nrisa.bf`, financeTotp, '196.28.150.4');
    const modToken = await loginAdmin(`mod-${suffix}@nrisa.bf`, modTotp, '196.28.150.5');

    await setupPin(sellerToken, '4927');
    await setupPin(courierToken, '8351');

    // 1. Un client simple ne peut pas demander de retrait -> 403 ROLE_FORBIDDEN
    const cliDeny = await app.request(
      '/v1/wallet/withdrawals',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${clientToken}` },
        body: JSON.stringify({ amount: 5000, phone: '+22670112233', pin: '4927' }),
      },
      createEnv(),
    );
    expect(cliDeny.status).toBe(403);

    // 2. Montant inférieur au minimum (2 000 XOF) -> 400 AMOUNT_BELOW_MINIMUM
    const lowRes = await app.request(
      '/v1/wallet/withdrawals',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${sellerToken}` },
        body: JSON.stringify({ amount: 1500, phone: '+22670112233', pin: '4927' }),
      },
      createEnv(),
    );
    expect(lowRes.status).toBe(400);
    expect(((await lowRes.json()) as { error: { code: string } }).error.code).toBe(
      'AMOUNT_BELOW_MINIMUM',
    );

    // 3. Vendeur demande 20 000 XOF avec Idempotency-Key -> 201 pending, solde immédiatement débité (reste 10 000)
    const w1Res = await app.request(
      '/v1/wallet/withdrawals',
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${sellerToken}`,
          'Idempotency-Key': `wdr_idem_${suffix}`,
        },
        body: JSON.stringify({
          amount: 20_000,
          phone: '+22670112233',
          operatorName: 'Orange Money',
          pin: '4927',
        }),
      },
      createEnv(),
    );
    expect(w1Res.status).toBe(201);
    const w1Json = (await w1Res.json()) as {
      withdrawal: { id: string; status: string; delayHours: number; requesterRole: string };
      balanceAfter: number;
    };
    expect(w1Json.withdrawal).toMatchObject({
      status: 'pending',
      delayHours: 24,
      requesterRole: 'seller',
    });
    expect(w1Json.balanceAfter).toBe(10_000);

    // Rejeu idempotent -> 200 même demande, aucun double débit
    const w1Replay = await app.request(
      '/v1/wallet/withdrawals',
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${sellerToken}`,
          'Idempotency-Key': `wdr_idem_${suffix}`,
        },
        body: JSON.stringify({
          amount: 20_000,
          phone: '+22670112233',
          operatorName: 'Orange Money',
          pin: '4927',
        }),
      },
      createEnv(),
    );
    expect(w1Replay.status).toBe(200);
    expect(((await w1Replay.json()) as { withdrawal: { id: string } }).withdrawal.id).toBe(
      w1Json.withdrawal.id,
    );

    // Impossible de demander un 2e retrait de 15 000 alors qu'il ne reste que 10 000 -> 409 INSUFFICIENT_BALANCE
    const overdrawRes = await app.request(
      '/v1/wallet/withdrawals',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${sellerToken}` },
        body: JSON.stringify({ amount: 15_000, phone: '+22670112233', pin: '4927' }),
      },
      createEnv(),
    );
    expect(overdrawRes.status).toBe(409);

    // Vendeur demande un 2e retrait de 5 000 (reste 5 000) qui sera refusé par Finance
    const w2Res = await app.request(
      '/v1/wallet/withdrawals',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${sellerToken}` },
        body: JSON.stringify({ amount: 5_000, phone: '+22670998877', pin: '4927' }),
      },
      createEnv(),
    );
    expect(w2Res.status).toBe(201);
    const w2Id = ((await w2Res.json()) as { withdrawal: { id: string } }).withdrawal.id;

    // 4. Modérateur admin refusé sur /v1/admin/withdrawals -> 403
    const modDeny = await app.request(
      '/v1/admin/withdrawals',
      { method: 'GET', headers: { Authorization: `Bearer ${modToken}` } },
      createEnv(),
    );
    expect(modDeny.status).toBe(403);

    // 5. Finance liste les retraits et vérifie le respect du délai réglable (24h)
    const finListRes = await app.request(
      '/v1/admin/withdrawals?status=pending',
      { method: 'GET', headers: { Authorization: `Bearer ${financeToken}` } },
      createEnv(),
    );
    expect(finListRes.status).toBe(200);
    const finListJson = (await finListRes.json()) as {
      summary: { pendingCount: number; pendingAmount: number };
    };
    expect(finListJson.summary.pendingCount).toBeGreaterThanOrEqual(2);

    // Approbation avant échéance du délai -> 409 WITHDRAWAL_DELAY_NOT_ELAPSED
    const earlyApprove = await app.request(
      `/v1/admin/withdrawals/${w1Json.withdrawal.id}/approve`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${financeToken}` },
        body: JSON.stringify({}),
      },
      createEnv(),
    );
    expect(earlyApprove.status).toBe(409);
    expect(((await earlyApprove.json()) as { error: { code: string } }).error.code).toBe(
      'WITHDRAWAL_DELAY_NOT_ELAPSED',
    );

    // Une fois le délai écoulé -> approbation Finance réussit -> status = completed + SMS
    await db
      .prepare("UPDATE withdrawal_requests SET eligible_at = datetime('now', '-1 minute') WHERE id = ?")
      .bind(w1Json.withdrawal.id)
      .run();

    const approveRes = await app.request(
      `/v1/admin/withdrawals/${w1Json.withdrawal.id}/approve`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${financeToken}` },
        body: JSON.stringify({ payoutReference: `OM_REF_${suffix}` }),
      },
      createEnv(),
    );
    expect(approveRes.status).toBe(200);
    expect(((await approveRes.json()) as { withdrawal: { status: string; payoutReference: string } }).withdrawal).toMatchObject({
      status: 'completed',
      payoutReference: `OM_REF_${suffix}`,
    });
    expect(sentSms.some((m) => m.body.includes(`OM_REF_${suffix}`))).toBe(true);

    // 6. Finance refuse w2 (5 000 XOF) -> statut rejected + recrédit immuable dans ledger_entries (solde vendeur 5 000 -> 10 000)
    const rejectRes = await app.request(
      `/v1/admin/withdrawals/${w2Id}/reject`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${financeToken}` },
        body: JSON.stringify({ reason: 'Numéro Mobile Money non vérifié' }),
      },
      createEnv(),
    );
    expect(rejectRes.status).toBe(200);
    expect(await rejectRes.json()).toMatchObject({
      withdrawal: { status: 'rejected', rejectionReason: 'Numéro Mobile Money non vérifié' },
      balanceAfter: 10_000,
    });

    // 7. Livreur demande 6 000 XOF puis annule lui-même tant que pending -> recrédit immédiat (solde 15 000)
    const couWdrRes = await app.request(
      '/v1/wallet/withdrawals',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${courierToken}` },
        body: JSON.stringify({ amount: 6_000, phone: '+22670445566', pin: '8351' }),
      },
      createEnv(),
    );
    expect(couWdrRes.status).toBe(201);
    const couWdrId = ((await couWdrRes.json()) as { withdrawal: { id: string } }).withdrawal.id;

    const cancelRes = await app.request(
      `/v1/wallet/withdrawals/${couWdrId}/cancel`,
      { method: 'POST', headers: { Authorization: `Bearer ${courierToken}` } },
      createEnv(),
    );
    expect(cancelRes.status).toBe(200);
    expect(await cancelRes.json()).toMatchObject({
      withdrawal: { status: 'cancelled' },
      balanceAfter: 15_000,
    });

    // Intégrité complète des deux registres
    const selInt = await verifyWalletLedgerIntegrity(db, sellerWalletId);
    const couInt = await verifyWalletLedgerIntegrity(db, courierWalletId);
    expect(selInt.valid).toBe(true);
    expect(selInt.sqlBalance).toBe(10_000);
    expect(couInt.valid).toBe(true);
    expect(couInt.sqlBalance).toBe(15_000);
  });

  it('respecte le réglage admin validation automatique (withdrawalApproval = auto) et délai = 0 h', async () => {
    const sellerId = `u_sel_${suffix}`;
    const sellerWalletId = await seedEarnings(sellerId, 25_000);
    const sellerToken = await loginUser(`sel-${suffix}@nrisa.bf`, '196.28.150.10');
    await setupPin(sellerToken, '6742');

    await updateSettingValue(createEnv(), {
      key: 'wallet.rules',
      adminId: `adm_fin_${suffix}`,
      rawValue: {
        minTopupXof: 500,
        minWithdrawalXof: 3000,
        dailyLimitXof: 500_000,
        withdrawalDelayHours: 0,
        withdrawalApproval: 'auto',
      },
    });

    // Nouveau minimum 3 000 appliqué immédiatement
    const belowNewMin = await app.request(
      '/v1/wallet/withdrawals',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${sellerToken}` },
        body: JSON.stringify({ amount: 2500, phone: '+22670112233', pin: '6742' }),
      },
      createEnv(),
    );
    expect(belowNewMin.status).toBe(400);

    // Retrait 10 000 -> immédiatement completed avec payoutReference auto
    const autoRes = await app.request(
      '/v1/wallet/withdrawals',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${sellerToken}` },
        body: JSON.stringify({ amount: 10_000, phone: '+22670112233', pin: '6742' }),
      },
      createEnv(),
    );
    expect(autoRes.status).toBe(201);
    const autoJson = (await autoRes.json()) as {
      withdrawal: { status: string; approvalMode: string; payoutReference: string | null };
      balanceAfter: number;
    };
    expect(autoJson.withdrawal.status).toBe('completed');
    expect(autoJson.withdrawal.approvalMode).toBe('auto');
    expect(autoJson.withdrawal.payoutReference).toMatch(/^momo_auto_/);
    expect(autoJson.balanceAfter).toBe(15_000);

    // Restaurer la configuration par défaut
    await updateSettingValue(createEnv(), {
      key: 'wallet.rules',
      adminId: `adm_fin_${suffix}`,
      rawValue: {
        minTopupXof: 500,
        minWithdrawalXof: 2000,
        dailyLimitXof: 500_000,
        withdrawalDelayHours: 24,
        withdrawalApproval: 'manual',
      },
    });

    const integrity = await verifyWalletLedgerIntegrity(db, sellerWalletId);
    expect(integrity.valid).toBe(true);
    expect(integrity.sqlBalance).toBe(15_000);
  });
});
