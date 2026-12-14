import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { Miniflare } from 'miniflare';
import { resolve } from 'node:path';
import { createApp } from '../src/app';
import { hashPassword } from '../src/lib/crypto';
import {
  appendLedgerEntry,
  computeWalletBalance,
  ensureUserWallet,
  verifyWalletLedgerIntegrity,
} from '../src/lib/ledger';
import type { SmsMessage, SmsProvider } from '../src/lib/sms';
import {
  assertActiveReadingAccess,
  checkUserSubscriptionAccess,
  runSubscriptionsLifecycleJob,
} from '../src/lib/subscription-lifecycle';
import { computeTotpCode, encryptTotpSecret, generateTotpSecret } from '../src/lib/totp';
import type { EnvBindings } from '../src/types/env';
import { applyAllMigrations, applySqlFile } from './helpers/d1';

function toSqlUtc(ms: number): string {
  return new Date(ms).toISOString().replace('T', ' ').slice(0, 19);
}

class MemorySmsProvider implements SmsProvider {
  messages: SmsMessage[] = [];
  async send(message: SmsMessage): Promise<void> {
    this.messages.push(message);
  }
}

describe('Abonnements — Renouvellement automatique, rappels, délai de grâce et coupure à l’expiration (Étape 6.3)', () => {
  let mf: Miniflare;
  let db: D1Database;
  let kv: KVNamespace;
  let r2: R2Bucket;
  let sms: MemorySmsProvider;
  let app: ReturnType<typeof createApp>;
  let suffix = '';
  let superTotp = '';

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
        body: JSON.stringify({ identifier, password: 'NrisaLife#2026!' }),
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
        body: JSON.stringify({ identifier: email, password: 'NrisaLife#2026!' }),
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

  async function createClientWithWallet(tag: string, initialBalance: number) {
    const userId = `usr_life_${tag}_${suffix}`;
    const phone = `+22676${Math.floor(100000 + Math.random() * 899999)}`;
    const email = `life.${tag}.${suffix}@nrisa.bf`;
    const pwHash = await hashPassword('NrisaLife#2026!');

    await db
      .prepare(
        `INSERT INTO users (id, full_name, phone, email, password_hash, roles_json, country_code, phone_verified_at, terms_accepted_at, terms_version, status)
         VALUES (?, ?, ?, ?, ?, '["client"]', 'BF', datetime('now'), datetime('now'), '2026.1', 'active')`,
      )
      .bind(userId, `Lecteur ${tag}`, phone, email, pwHash)
      .run();

    const env = createEnv();
    const wallet = await ensureUserWallet(env, userId);
    if (initialBalance > 0) {
      await appendLedgerEntry(db, {
        walletId: wallet.id,
        entryType: 'topup',
        direction: 'credit',
        amount: initialBalance,
        currency: 'XOF',
        referenceType: 'test_seed',
        referenceId: `seed_${userId}`,
        idempotencyKey: `seed_life_${userId}_${Date.now()}`,
      });
    }
    return { userId, phone, email, walletId: wallet.id };
  }

  beforeAll(async () => {
    mf = new Miniflare({
      modules: true,
      script: 'export default { fetch() { return new Response("ok"); } }',
      d1Databases: { DB: 'test-subscriptions-lifecycle-db' },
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
    suffix = crypto.randomUUID().slice(0, 8);
    sms = new MemorySmsProvider();
    app = createApp({ smsProvider: sms });
    superTotp = generateTotpSecret();
    const pwHash = await hashPassword('NrisaLife#2026!');
    const encTotp = await encryptTotpSecret(superTotp, totpKey);

    await db
      .prepare(
        `INSERT INTO users (id, full_name, phone, email, password_hash, roles_json, admin_internal_role, country_code, phone_verified_at, terms_accepted_at, terms_version, totp_secret_enc, totp_enabled, status)
         VALUES (?, 'Super Admin Life', ?, ?, ?, '["admin"]', 'super_admin', 'BF', datetime('now'), datetime('now'), '2026.1', ?, 1, 'active')`,
      )
      .bind(
        `adm_life_${suffix}`,
        `+22670${Math.floor(100000 + Math.random() * 899999)}`,
        `admin.life.${suffix}@nrisa.bf`,
        pwHash,
        encTotp,
      )
      .run();
  });

  it('envoie un rappel unique avant échéance puis renouvelle automatiquement sans double débit', async () => {
    const env = createEnv();
    const client = await createClientWithWallet('auto', 6000);
    const subId = `sub_auto_${suffix}`;
    const nowMs = Date.now();
    const endsInTwoDaysMs = nowMs + 2 * 24 * 3600 * 1000;
    const graceEndsMs = endsInTwoDaysMs + 3 * 24 * 3600 * 1000;

    await db
      .prepare(
        `INSERT INTO subscriptions (
           id, user_id, plan_id, status, auto_renew, payment_method, price_paid, currency,
           starts_at, ends_at, grace_ends_at
         )
         VALUES (?, ?, 'plan_bf_monthly', 'active', 1, 'wallet', 2500, 'XOF', ?, ?, ?)`,
      )
      .bind(
        subId,
        client.userId,
        toSqlUtc(nowMs - 28 * 24 * 3600 * 1000),
        toSqlUtc(endsInTwoDaysMs),
        toSqlUtc(graceEndsMs),
      )
      .run();

    // 1. Dans la fenêtre de rappel (J-2 <= reminderDaysBefore=3) -> 1 seul rappel in_app + SMS
    const reminderRun1 = await runSubscriptionsLifecycleJob(env, {
      userId: client.userId,
      nowMs,
      smsProvider: sms,
    });
    expect(reminderRun1.remindersSent).toBe(1);
    expect(reminderRun1.renewed).toBe(0);
    expect(sms.messages).toHaveLength(1);
    expect(sms.messages[0]?.body).toContain('renouvellement automatique');

    // Rejeu immédiat -> aucun doublon de rappel
    const reminderRun2 = await runSubscriptionsLifecycleJob(env, {
      userId: client.userId,
      nowMs: nowMs + 3600 * 1000,
      smsProvider: sms,
    });
    expect(reminderRun2.remindersSent).toBe(0);
    expect(sms.messages).toHaveLength(1);

    // 2. Passage à l'échéance -> renouvellement automatique sur portefeuille
    const atExpiryMs = endsInTwoDaysMs + 60 * 1000;
    const renewRun1 = await runSubscriptionsLifecycleJob(env, {
      userId: client.userId,
      nowMs: atExpiryMs,
      smsProvider: sms,
    });
    expect(renewRun1.renewed).toBe(1);

    // Rejeu concurrent/immédiat -> 0 débit supplémentaire (anti-double débit)
    const renewRun2 = await runSubscriptionsLifecycleJob(env, {
      userId: client.userId,
      nowMs: atExpiryMs + 1000,
      smsProvider: sms,
    });
    expect(renewRun2.renewed).toBe(0);

    const balance = await computeWalletBalance(db, client.walletId);
    expect(balance.balance).toBe(3500); // 6000 - 2500 (1 seule fois)

    const integrity = await verifyWalletLedgerIntegrity(db, client.walletId);
    expect(integrity.valid).toBe(true);

    const subRow = await db
      .prepare(
        'SELECT status, renewed_count, last_reminder_sent_at, ends_at FROM subscriptions WHERE id = ?',
      )
      .bind(subId)
      .first<{
        status: string;
        renewed_count: number;
        last_reminder_sent_at: string | null;
        ends_at: string;
      }>();
    expect(subRow?.status).toBe('active');
    expect(subRow?.renewed_count).toBe(1);
    expect(subRow?.last_reminder_sent_at).toBeNull();
    expect(Date.parse(`${subRow!.ends_at.replace(' ', 'T')}Z`)).toBeGreaterThan(
      atExpiryMs + 28 * 24 * 3600 * 1000,
    );

    const access = await checkUserSubscriptionAccess(env, client.userId, { nowMs: atExpiryMs });
    expect(access.hasAccess).toBe(true);
    expect(access.reason).toBe('ACTIVE');
  });

  it('active le délai de grâce sur solde insuffisant, maintient l’accès puis régularise (auto ou manuel PIN)', async () => {
    const env = createEnv();
    const client = await createClientWithWallet('grace', 500); // Insuffisant pour 2500 XOF
    const token = await loginUser(client.email, '10.63.0.10');

    // Définir le code PIN pour tester la régularisation manuelle
    const pinRes = await app.request(
      '/v1/wallet/pin',
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
          'CF-Connecting-IP': '10.63.0.10',
        },
        body: JSON.stringify({
          currentPassword: 'NrisaLife#2026!',
          pin: '4927',
          confirmPin: '4927',
        }),
      },
      env,
    );
    expect(pinRes.status).toBe(201);

    const subId = `sub_grace_${suffix}`;
    const nowMs = Date.now();
    const pastEndMs = nowMs - 2 * 3600 * 1000; // Échu il y a 2h
    const graceEndsMs = pastEndMs + 3 * 24 * 3600 * 1000; // Grâce encore valide ~70h

    await db
      .prepare(
        `INSERT INTO subscriptions (
           id, user_id, plan_id, status, auto_renew, payment_method, price_paid, currency,
           starts_at, ends_at, grace_ends_at
         )
         VALUES (?, ?, 'plan_bf_monthly', 'active', 1, 'wallet', 2500, 'XOF', ?, ?, ?)`,
      )
      .bind(
        subId,
        client.userId,
        toSqlUtc(pastEndMs - 30 * 24 * 3600 * 1000),
        toSqlUtc(pastEndMs),
        toSqlUtc(graceEndsMs),
      )
      .run();

    // 1. Appel GET /v1/subscriptions/access synchronise en temps réel -> passe en délai de grâce et maintient l'accès
    const accessRes = await app.request(
      '/v1/subscriptions/access',
      {
        method: 'GET',
        headers: { Authorization: `Bearer ${token}`, 'CF-Connecting-IP': '10.63.0.10' },
      },
      env,
    );
    expect(accessRes.status).toBe(200);
    const accessBody = (await accessRes.json()) as {
      hasAccess: boolean;
      inGracePeriod: boolean;
      status: string;
      reason: string;
      subscription: { lastRenewalError: string | null; renewalAttempts: number };
    };
    expect(accessBody.hasAccess).toBe(true);
    expect(accessBody.inGracePeriod).toBe(true);
    expect(accessBody.status).toBe('grace_period');
    expect(accessBody.reason).toBe('GRACE_PERIOD');
    expect(accessBody.subscription.lastRenewalError).toBe('INSUFFICIENT_BALANCE');
    expect(accessBody.subscription.renewalAttempts).toBe(1);

    // 2. Le client recharge son portefeuille (+3000 XOF -> solde 3500) et clique "Renouveler maintenant" avec PIN
    await appendLedgerEntry(db, {
      walletId: client.walletId,
      entryType: 'topup',
      direction: 'credit',
      amount: 3000,
      currency: 'XOF',
      referenceType: 'test_topup',
      referenceId: `topup_${suffix}`,
      idempotencyKey: `topup_grace_${suffix}`,
    });

    const renewRes = await app.request(
      `/v1/subscriptions/${subId}/renew-now`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
          'Idempotency-Key': `manrenew-${suffix}`,
          'CF-Connecting-IP': '10.63.0.10',
        },
        body: JSON.stringify({
          currentPassword: 'NrisaLife#2026!',
          pin: '4927',
          confirmPin: '4927',
        }),
      },
      env,
    );
    expect(renewRes.status).toBe(201);
    const renewBody = (await renewRes.json()) as {
      subscription: { status: string; lastRenewalError: string | null; renewedCount: number };
      balanceAfter: number;
    };
    expect(renewBody.subscription.status).toBe('active');
    expect(renewBody.subscription.lastRenewalError).toBeNull();
    expect(renewBody.subscription.renewedCount).toBe(1);
    expect(renewBody.balanceAfter).toBe(1000);
  });

  it('coupe immédiatement l’accès à la fin du délai de grâce, à l’expiration sans auto-renew, et filtre par catégorie', async () => {
    const env = createEnv();

    // Cas A : fin du délai de grâce dépassée -> coupure immédiate sans attendre le Cron
    const clientGraceOver = await createClientWithWallet('cutoff', 0);
    const cutoffToken = await loginUser(clientGraceOver.email, '10.63.0.20');
    const nowMs = Date.now();
    const expiredGraceSubId = `sub_cutoff_${suffix}`;
    await db
      .prepare(
        `INSERT INTO subscriptions (
           id, user_id, plan_id, status, auto_renew, payment_method, price_paid, currency,
           starts_at, ends_at, grace_ends_at
         )
         VALUES (?, ?, 'plan_bf_monthly', 'grace_period', 1, 'wallet', 2500, 'XOF', ?, ?, ?)`,
      )
      .bind(
        expiredGraceSubId,
        clientGraceOver.userId,
        toSqlUtc(nowMs - 35 * 24 * 3600 * 1000),
        toSqlUtc(nowMs - 4 * 24 * 3600 * 1000),
        toSqlUtc(nowMs - 10 * 60 * 1000), // Fin de grâce passée depuis 10 minutes
      )
      .run();

    const accessAfterGrace = await app.request(
      '/v1/subscriptions/access',
      {
        method: 'GET',
        headers: { Authorization: `Bearer ${cutoffToken}`, 'CF-Connecting-IP': '10.63.0.20' },
      },
      env,
    );
    expect(accessAfterGrace.status).toBe(200);
    const cutoffBody = (await accessAfterGrace.json()) as {
      hasAccess: boolean;
      status: string;
      reason: string;
      subscription: { revokedAt: string | null };
    };
    expect(cutoffBody.hasAccess).toBe(false);
    expect(cutoffBody.status).toBe('expired');
    expect(cutoffBody.reason).toBe('SUBSCRIPTION_EXPIRED');
    expect(cutoffBody.subscription.revokedAt).toBeTruthy();

    await expect(assertActiveReadingAccess(env, clientGraceOver.userId)).rejects.toMatchObject({
      statusCode: 403,
      code: 'SUBSCRIPTION_EXPIRED',
    });

    // Vérifier /me renvoie latestExpiredSubscription et hasActiveAccess = false
    const meRes = await app.request(
      '/v1/subscriptions/me',
      {
        method: 'GET',
        headers: { Authorization: `Bearer ${cutoffToken}`, 'CF-Connecting-IP': '10.63.0.20' },
      },
      env,
    );
    expect(meRes.status).toBe(200);
    const meBody = (await meRes.json()) as {
      hasActiveAccess: boolean;
      activeSubscription: unknown;
      latestExpiredSubscription: { id: string; status: string } | null;
    };
    expect(meBody.hasActiveAccess).toBe(false);
    expect(meBody.activeSubscription).toBeNull();
    expect(meBody.latestExpiredSubscription?.id).toBe(expiredGraceSubId);

    // Cas B : auto_renew = 0 -> coupure immédiate dès ends_at (pas de délai de grâce)
    const clientNoAuto = await createClientWithWallet('noauto', 10000);
    const noAutoSubId = `sub_noauto_${suffix}`;
    await db
      .prepare(
        `INSERT INTO subscriptions (
           id, user_id, plan_id, status, auto_renew, payment_method, price_paid, currency,
           starts_at, ends_at, grace_ends_at
         )
         VALUES (?, ?, 'plan_bf_monthly', 'active', 0, 'wallet', 2500, 'XOF', ?, ?, ?)`,
      )
      .bind(
        noAutoSubId,
        clientNoAuto.userId,
        toSqlUtc(nowMs - 31 * 24 * 3600 * 1000),
        toSqlUtc(nowMs - 60 * 1000),
        toSqlUtc(nowMs + 3 * 24 * 3600 * 1000),
      )
      .run();

    const noAutoCheck = await checkUserSubscriptionAccess(env, clientNoAuto.userId);
    expect(noAutoCheck.hasAccess).toBe(false);
    expect(noAutoCheck.status).toBe('expired');
    expect(noAutoCheck.reason).toBe('SUBSCRIPTION_EXPIRED');
    // Le portefeuille n'a PAS été débité car auto_renew = 0
    expect((await computeWalletBalance(db, clientNoAuto.walletId)).balance).toBe(10000);

    // Cas C : abonnement limité à une catégorie ('droit')
    const clientCat = await createClientWithWallet('cat', 0);
    const catPlanId = `plan_droit_${suffix}`;
    await db
      .prepare(
        `INSERT INTO plans (id, code, name, billing_period, duration_days, price_amount, currency, country_code, category_filter, is_active, sort_order)
         VALUES (?, ?, 'Pack Droit', 'monthly', 30, 1500, 'XOF', 'BF', 'droit', 1, 50)`,
      )
      .bind(catPlanId, `DROIT_${suffix.toUpperCase()}`)
      .run();
    await db
      .prepare(
        `INSERT INTO subscriptions (id, user_id, plan_id, status, auto_renew, payment_method, price_paid, currency, starts_at, ends_at)
         VALUES (?, ?, ?, 'active', 0, 'wallet', 1500, 'XOF', ?, ?)`,
      )
      .bind(
        `sub_cat_${suffix}`,
        clientCat.userId,
        catPlanId,
        toSqlUtc(nowMs - 1000),
        toSqlUtc(nowMs + 20 * 24 * 3600 * 1000),
      )
      .run();

    const okCat = await checkUserSubscriptionAccess(env, clientCat.userId, { categorySlug: 'droit' });
    expect(okCat.hasAccess).toBe(true);

    const deniedCat = await checkUserSubscriptionAccess(env, clientCat.userId, {
      categorySlug: 'sciences',
    });
    expect(deniedCat.hasAccess).toBe(false);
    expect(deniedCat.reason).toBe('CATEGORY_NOT_COVERED');
  });

  it('permet à l’admin de lister les abonnements et de déclencher le cycle de vie après ré-authentification', async () => {
    const env = createEnv();
    const adminToken = await loginAdmin(`admin.life.${suffix}@nrisa.bf`, superTotp, '10.63.0.30');

    // Créer un abonnement à renouveler automatiquement
    const client = await createClientWithWallet('admrun', 5000);
    const nowMs = Date.now();
    await db
      .prepare(
        `INSERT INTO subscriptions (id, user_id, plan_id, status, auto_renew, payment_method, price_paid, currency, starts_at, ends_at, grace_ends_at)
         VALUES (?, ?, 'plan_bf_monthly', 'active', 1, 'wallet', 2500, 'XOF', ?, ?, ?)`,
      )
      .bind(
        `sub_admrun_${suffix}`,
        client.userId,
        toSqlUtc(nowMs - 31 * 24 * 3600 * 1000),
        toSqlUtc(nowMs - 5 * 60 * 1000),
        toSqlUtc(nowMs + 3 * 24 * 3600 * 1000),
      )
      .run();

    // 1. Listing admin
    const listRes = await app.request(
      '/v1/admin/subscriptions',
      {
        method: 'GET',
        headers: { Authorization: `Bearer ${adminToken}`, 'CF-Connecting-IP': '10.63.0.30' },
      },
      env,
    );
    expect(listRes.status).toBe(200);
    const listBody = (await listRes.json()) as {
      counts: Record<string, number>;
      subscriptions: Array<{ id: string }>;
    };
    expect(listBody.subscriptions.some((s) => s.id === `sub_admrun_${suffix}`)).toBe(true);

    // 2. Déclenchement cycle de vie (le login MFA récent autorise requireRecentAdminReauth)
    const runRes = await app.request(
      '/v1/admin/subscriptions/lifecycle/run',
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${adminToken}`,
          'CF-Connecting-IP': '10.63.0.30',
        },
        body: JSON.stringify({ sendReminders: true }),
      },
      env,
    );
    expect(runRes.status).toBe(200);
    const runBody = (await runRes.json()) as {
      report: { renewed: number; processed: number };
    };
    expect(runBody.report.renewed).toBeGreaterThanOrEqual(1);

    const auditRow = await db
      .prepare("SELECT action FROM admin_audit_logs WHERE action = 'SUBSCRIPTION_LIFECYCLE_RUN' LIMIT 1")
      .first<{ action: string }>();
    expect(auditRow?.action).toBe('SUBSCRIPTION_LIFECYCLE_RUN');
  });
});
