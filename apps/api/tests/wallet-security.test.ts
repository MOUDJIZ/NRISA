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
import type { EnvBindings } from '../src/types/env';
import { applyAllMigrations, applySqlFile } from './helpers/d1';

describe('Portefeuille — Code PIN de paiement, plafonds journaliers et alertes opérations inhabituelles (Étape 5.4)', () => {
  let mf: Miniflare;
  let db: D1Database;
  let kv: KVNamespace;
  let r2: R2Bucket;
  let app: ReturnType<typeof createApp>;
  let sentSms: SmsMessage[] = [];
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

  async function loginAs(identifier: string, ip: string): Promise<string> {
    const res = await app.request(
      '/v1/auth/login',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': ip },
        body: JSON.stringify({ identifier, password: 'NrisaPinSec#2026!' }),
      },
      createEnv(),
    );
    expect(res.status).toBe(200);
    return ((await res.json()) as { accessToken: string }).accessToken;
  }

  async function seedWalletBalance(userId: string, amount: number): Promise<string> {
    const wallet = await ensureUserWallet(createEnv(), userId);
    await appendLedgerEntry(db, {
      walletId: wallet.id,
      entryType: 'topup',
      direction: 'credit',
      amount,
      currency: 'XOF',
      referenceType: 'seed_topup',
      referenceId: `seed_${crypto.randomUUID().slice(0, 8)}`,
      idempotencyKey: `seed_topup_${userId}_${crypto.randomUUID().slice(0, 8)}`,
    });
    return wallet.id;
  }

  beforeAll(async () => {
    mf = new Miniflare({
      modules: true,
      script: 'export default { fetch() { return new Response("ok"); } }',
      d1Databases: { DB: 'test-wallet-security-db' },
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
    const pwHash = await hashPassword('NrisaPinSec#2026!');

    await db
      .prepare(
        `INSERT INTO users (id, phone, email, password_hash, full_name, roles_json, country_code, phone_verified_at, terms_accepted_at, terms_version, status)
         VALUES (?, ?, ?, ?, 'Client PIN', '["client"]', 'BF', datetime('now'), datetime('now'), '2026.1', 'active')`,
      )
      .bind(
        `u_pin_${suffix}`,
        `+226781${suffix.slice(0, 5).replace(/[^0-9]/g, '3').padEnd(5, '3')}`,
        `pin-${suffix}@nrisa.bf`,
        pwHash,
      )
      .run();
  });

  it('impose la définition d’un code PIN robuste (haché scrypt), protège contre la force brute avec verrouillage progressif et permet la modification', async () => {
    const userId = `u_pin_${suffix}`;
    const walletId = await seedWalletBalance(userId, 50_000);
    const token = await loginAs(`pin-${suffix}@nrisa.bf`, '196.28.130.1');

    // 1. Paiement sans PIN défini -> 403 WALLET_PIN_REQUIRED
    const noPinPay = await app.request(
      '/v1/wallet/payments',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({
          amount: 5000,
          pin: '4829',
          referenceType: 'order',
          referenceId: `ord_nopin_${suffix}`,
        }),
      },
      createEnv(),
    );
    expect(noPinPay.status).toBe(403);
    expect(((await noPinPay.json()) as { error: { code: string } }).error.code).toBe(
      'WALLET_PIN_REQUIRED',
    );

    // 2. PIN faible refusé -> 400 WEAK_WALLET_PIN
    for (const weak of ['0000', '1234', '654321', '777777']) {
      const weakRes = await app.request(
        '/v1/wallet/pin',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
          body: JSON.stringify({
            currentPassword: 'NrisaPinSec#2026!',
            pin: weak,
            confirmPin: weak,
          }),
        },
        createEnv(),
      );
      expect(weakRes.status).toBe(400);
      expect(((await weakRes.json()) as { error: { code: string } }).error.code).toBe(
        'WEAK_WALLET_PIN',
      );
    }

    // 3. Mauvais mot de passe lors de la création -> 401 INVALID_PASSWORD
    const wrongPwRes = await app.request(
      '/v1/wallet/pin',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({
          currentPassword: 'WrongPassword#999!',
          pin: '4829',
          confirmPin: '4829',
        }),
      },
      createEnv(),
    );
    expect(wrongPwRes.status).toBe(401);

    // 4. Création d'un PIN robuste -> 201, stocké haché (scrypt$...) jamais en clair
    const setPinRes = await app.request(
      '/v1/wallet/pin',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({
          currentPassword: 'NrisaPinSec#2026!',
          pin: '4829',
          confirmPin: '4829',
        }),
      },
      createEnv(),
    );
    expect(setPinRes.status).toBe(201);

    const storedWallet = await db
      .prepare('SELECT pin_hash FROM wallets WHERE id = ? LIMIT 1')
      .bind(walletId)
      .first<{ pin_hash: string | null }>();
    expect(storedWallet?.pin_hash).toMatch(/^scrypt\$/);
    expect(storedWallet?.pin_hash).not.toContain('4829');

    // Deuxième POST /pin refusé -> 409 WALLET_PIN_ALREADY_SET
    const dupSetRes = await app.request(
      '/v1/wallet/pin',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({
          currentPassword: 'NrisaPinSec#2026!',
          pin: '7391',
          confirmPin: '7391',
        }),
      },
      createEnv(),
    );
    expect(dupSetRes.status).toBe(409);

    // 5. Force brute sur le PIN : 2 échecs -> 401, 3e échec -> 423 WALLET_PIN_LOCKED
    for (let i = 0; i < 2; i++) {
      const badRes = await app.request(
        '/v1/wallet/pin/verify',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
          body: JSON.stringify({ pin: '9911' }),
        },
        createEnv(),
      );
      expect(badRes.status).toBe(401);
      expect(((await badRes.json()) as { error: { code: string } }).error.code).toBe(
        'INVALID_WALLET_PIN',
      );
    }

    const thirdBadRes = await app.request(
      '/v1/wallet/pin/verify',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ pin: '9911' }),
      },
      createEnv(),
    );
    expect(thirdBadRes.status).toBe(423);
    expect(((await thirdBadRes.json()) as { error: { code: string } }).error.code).toBe(
      'WALLET_PIN_LOCKED',
    );

    // Même le bon PIN est refusé tant que le verrou est actif
    const lockedGoodRes = await app.request(
      '/v1/wallet/pin/verify',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ pin: '4829' }),
      },
      createEnv(),
    );
    expect(lockedGoodRes.status).toBe(423);

    // Simuler expiration du verrou -> 2 échecs supplémentaires (total 5) déclenchent wallet_pin_bruteforce_alert
    await db
      .prepare("UPDATE wallets SET pin_locked_until = datetime('now', '-1 minute') WHERE id = ?")
      .bind(walletId)
      .run();
    await app.request(
      '/v1/wallet/pin/verify',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ pin: '9911' }),
      },
      createEnv(),
    );
    await db
      .prepare("UPDATE wallets SET pin_locked_until = datetime('now', '-1 minute') WHERE id = ?")
      .bind(walletId)
      .run();
    const fifthBad = await app.request(
      '/v1/wallet/pin/verify',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ pin: '9911' }),
      },
      createEnv(),
    );
    expect(fifthBad.status).toBe(423);

    const bruteLog = await db
      .prepare(
        "SELECT COUNT(*) AS count FROM security_logs WHERE user_id = ? AND event_type = 'wallet_pin_bruteforce_alert'",
      )
      .bind(userId)
      .first<{ count: number }>();
    expect(bruteLog?.count).toBe(1);

    // Déverrouiller et vérifier modification du PIN
    await db
      .prepare("UPDATE wallets SET pin_locked_until = datetime('now', '-1 minute') WHERE id = ?")
      .bind(walletId)
      .run();

    const changeRes = await app.request(
      '/v1/wallet/pin',
      {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ currentPin: '4829', newPin: '7391', confirmPin: '7391' }),
      },
      createEnv(),
    );
    expect(changeRes.status).toBe(200);
    expect(sentSms.some((m) => m.body.includes('code PIN'))).toBe(true);

    // Ancien PIN refusé, nouveau PIN accepté
    const oldVerify = await app.request(
      '/v1/wallet/pin/verify',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ pin: '4829' }),
      },
      createEnv(),
    );
    expect(oldVerify.status).toBe(401);

    const newVerify = await app.request(
      '/v1/wallet/pin/verify',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ pin: '7391' }),
      },
      createEnv(),
    );
    expect(newVerify.status).toBe(200);
  });

  it('applique les plafonds journaliers (utilisateur et admin) et rejette tout paiement dépassant la limite', async () => {
    const userId = `u_pin_${suffix}`;
    const walletId = await seedWalletBalance(userId, 200_000);
    const token = await loginAs(`pin-${suffix}@nrisa.bf`, '196.28.130.2');

    await app.request(
      '/v1/wallet/pin',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({
          currentPassword: 'NrisaPinSec#2026!',
          pin: '5924',
          confirmPin: '5924',
        }),
      },
      createEnv(),
    );

    // Impossible de dépasser le plafond plateforme (500 000 XOF par défaut)
    const aboveCapRes = await app.request(
      '/v1/wallet/limits',
      {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ dailyLimit: 900_000, pin: '5924' }),
      },
      createEnv(),
    );
    expect(aboveCapRes.status).toBe(400);
    expect(((await aboveCapRes.json()) as { error: { code: string } }).error.code).toBe(
      'DAILY_LIMIT_ABOVE_PLATFORM_CAP',
    );

    // Ajuster le plafond personnel à 20 000 XOF (protégé par PIN)
    const setLimitRes = await app.request(
      '/v1/wallet/limits',
      {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ dailyLimit: 20_000, pin: '5924' }),
      },
      createEnv(),
    );
    expect(setLimitRes.status).toBe(200);
    expect(await setLimitRes.json()).toMatchObject({
      userDailyLimit: 20_000,
      effectiveDailyLimit: 20_000,
    });

    // 1er paiement 12 000 XOF -> OK (reste 8 000)
    const pay1 = await app.request(
      '/v1/wallet/payments',
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
          'CF-Connecting-IP': '196.28.130.2',
        },
        body: JSON.stringify({
          amount: 12_000,
          pin: '5924',
          referenceType: 'order',
          referenceId: `ord_lim1_${suffix}`,
        }),
      },
      createEnv(),
    );
    expect(pay1.status).toBe(201);
    expect(await pay1.json()).toMatchObject({
      balanceAfter: 188_000,
      dailySpentAfter: 12_000,
      dailyRemainingAfter: 8_000,
    });

    // 2e paiement 9 000 XOF -> 403 WALLET_DAILY_LIMIT_EXCEEDED (12 000 + 9 000 > 20 000)
    const pay2 = await app.request(
      '/v1/wallet/payments',
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
          'CF-Connecting-IP': '196.28.130.2',
        },
        body: JSON.stringify({
          amount: 9_000,
          pin: '5924',
          referenceType: 'order',
          referenceId: `ord_lim2_${suffix}`,
        }),
      },
      createEnv(),
    );
    expect(pay2.status).toBe(403);
    expect(((await pay2.json()) as { error: { code: string } }).error.code).toBe(
      'WALLET_DAILY_LIMIT_EXCEEDED',
    );

    // L'admin abaisse le plafond global à 15 000 XOF -> immédiatement appliqué (reste 3 000 XOF)
    await updateSettingValue(createEnv(), {
      key: 'wallet.rules',
      adminId: userId,
      rawValue: {
        minTopupXof: 500,
        minWithdrawalXof: 2000,
        dailyLimitXof: 15_000,
        withdrawalDelayHours: 24,
        withdrawalApproval: 'manual',
      },
    });

    const pay3 = await app.request(
      '/v1/wallet/payments',
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
          'CF-Connecting-IP': '196.28.130.2',
        },
        body: JSON.stringify({
          amount: 4_000,
          pin: '5924',
          referenceType: 'order',
          referenceId: `ord_lim3_${suffix}`,
        }),
      },
      createEnv(),
    );
    expect(pay3.status).toBe(403);

    // Restaurer les règles par défaut
    await updateSettingValue(createEnv(), {
      key: 'wallet.rules',
      adminId: userId,
      rawValue: {
        minTopupXof: 500,
        minWithdrawalXof: 2000,
        dailyLimitXof: 500_000,
        withdrawalDelayHours: 24,
        withdrawalApproval: 'manual',
      },
    });

    const integrity = await verifyWalletLedgerIntegrity(db, walletId);
    expect(integrity.valid).toBe(true);
    expect(integrity.sqlBalance).toBe(188_000);
  });

  it('détecte les opérations inhabituelles (pic vs historique, nouvelle IP gros montant, rafale, proximité plafond) sans fausse alerte si solde insuffisant', async () => {
    const userId = `u_pin_${suffix}`;
    const walletId = await seedWalletBalance(userId, 120_000);
    const token = await loginAs(`pin-${suffix}@nrisa.bf`, '196.28.130.10');

    await app.request(
      '/v1/wallet/pin',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({
          currentPassword: 'NrisaPinSec#2026!',
          pin: '8416',
          confirmPin: '8416',
        }),
      },
      createEnv(),
    );

    // 1. Paiement impossible (solde insuffisant 150 000 > 120 000) -> 409 et AUCUNE fausse alerte inhabituelle
    const insRes = await app.request(
      '/v1/wallet/payments',
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
          'CF-Connecting-IP': '196.28.130.10',
        },
        body: JSON.stringify({
          amount: 150_000,
          pin: '8416',
          referenceType: 'order',
          referenceId: `ord_ins_${suffix}`,
        }),
      },
      createEnv(),
    );
    expect(insRes.status).toBe(409);
    const alertsBefore = await db
      .prepare(
        "SELECT COUNT(*) AS count FROM security_logs WHERE user_id = ? AND event_type = 'wallet_unusual_operation_alert'",
      )
      .bind(userId)
      .first<{ count: number }>();
    expect(alertsBefore?.count).toBe(0);

    // 2. Trois petits paiements normaux (2 000 XOF chacun) depuis l'IP habituelle -> aucune alerte
    for (let i = 1; i <= 3; i++) {
      const normalRes = await app.request(
        '/v1/wallet/payments',
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${token}`,
            'CF-Connecting-IP': '196.28.130.10',
          },
          body: JSON.stringify({
            amount: 2000,
            pin: '8416',
            referenceType: 'order',
            referenceId: `ord_norm_${i}_${suffix}`,
          }),
        },
        createEnv(),
      );
      expect(normalRes.status).toBe(201);
      const normalJson = (await normalRes.json()) as {
        unusualOperation: { flagged: boolean };
      };
      expect(normalJson.unusualOperation.flagged).toBe(false);
    }

    // 3. Paiement inhabituel de 60 000 XOF (30x la moyenne !) depuis une NOUVELLE IP -> alerte high + SMS
    const spikeRes = await app.request(
      '/v1/wallet/payments',
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
          'CF-Connecting-IP': '41.203.99.77',
        },
        body: JSON.stringify({
          amount: 60_000,
          pin: '8416',
          referenceType: 'order',
          referenceId: `ord_spike_${suffix}`,
        }),
      },
      createEnv(),
    );
    expect(spikeRes.status).toBe(201);
    const spikeJson = (await spikeRes.json()) as {
      unusualOperation: { flagged: boolean; severity: string; reasons: string[] };
    };
    expect(spikeJson.unusualOperation.flagged).toBe(true);
    expect(spikeJson.unusualOperation.severity).toBe('high');
    expect(spikeJson.unusualOperation.reasons).toContain('spike_above_average');
    expect(spikeJson.unusualOperation.reasons).toContain('unusual_ip_high_amount');
    expect(sentSms.some((m) => m.body.includes('paiement inhabituel'))).toBe(true);

    // 4. 5e débit en moins de 10 minutes -> déclenche high_velocity
    const burstRes = await app.request(
      '/v1/wallet/payments',
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
          'CF-Connecting-IP': '196.28.130.10',
        },
        body: JSON.stringify({
          amount: 1000,
          pin: '8416',
          referenceType: 'order',
          referenceId: `ord_burst_${suffix}`,
        }),
      },
      createEnv(),
    );
    expect(burstRes.status).toBe(201);
    const burstJson = (await burstRes.json()) as {
      unusualOperation: { flagged: boolean; reasons: string[] };
    };
    expect(burstJson.unusualOperation.flagged).toBe(true);
    expect(burstJson.unusualOperation.reasons).toContain('high_velocity');

    // 5. Consultation des alertes utilisateur via GET /v1/wallet/alerts et compteur dans GET /v1/wallet
    const alertsRes = await app.request(
      '/v1/wallet/alerts',
      { method: 'GET', headers: { Authorization: `Bearer ${token}` } },
      createEnv(),
    );
    expect(alertsRes.status).toBe(200);
    const alertsJson = (await alertsRes.json()) as {
      alerts: Array<{ eventType: string }>;
    };
    expect(
      alertsJson.alerts.filter((a) => a.eventType === 'wallet_unusual_operation_alert').length,
    ).toBeGreaterThanOrEqual(2);

    const overviewRes = await app.request(
      '/v1/wallet',
      { method: 'GET', headers: { Authorization: `Bearer ${token}` } },
      createEnv(),
    );
    expect(overviewRes.status).toBe(200);
    const overviewJson = (await overviewRes.json()) as {
      wallet: { hasPin: boolean; recentAlertsCount: number; balance: number };
    };
    expect(overviewJson.wallet.hasPin).toBe(true);
    expect(overviewJson.wallet.recentAlertsCount).toBeGreaterThanOrEqual(2);
    expect(overviewJson.wallet.balance).toBe(53_000);

    const integrity = await verifyWalletLedgerIntegrity(db, walletId);
    expect(integrity.valid).toBe(true);
    expect(integrity.sqlBalance).toBe(53_000);
  });
});
