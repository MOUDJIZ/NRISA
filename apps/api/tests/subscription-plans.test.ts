import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { Miniflare } from 'miniflare';
import { resolve } from 'node:path';
import { createApp } from '../src/app';
import { hashPassword } from '../src/lib/crypto';
import { computeTotpCode, encryptTotpSecret, generateTotpSecret } from '../src/lib/totp';
import type { EnvBindings } from '../src/types/env';
import { applyAllMigrations, applySqlFile } from './helpers/d1';

describe('Abonnements — Formules (mensuelle, annuelle, essai, catégorie) gérées depuis l’admin (Étape 6.1)', () => {
  let mf: Miniflare;
  let db: D1Database;
  let kv: KVNamespace;
  let r2: R2Bucket;
  let app: ReturnType<typeof createApp>;
  let suffix = '';

  const jwtSecret = 'test-nrisa-jwt-access-secret-minimum-32-chars';
  const totpKey = 'test-nrisa-totp-secret-minimum-32-chars';

  let superTotp = '';
  let financeTotp = '';
  let modTotp = '';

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

  async function loginAdmin(email: string, secret: string, ip: string): Promise<string> {
    const loginRes = await app.request(
      '/v1/admin/auth/login',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': ip },
        body: JSON.stringify({ identifier: email, password: 'NrisaPlans#2026!' }),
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

  beforeAll(async () => {
    mf = new Miniflare({
      modules: true,
      script: 'export default { fetch() { return new Response("ok"); } }',
      d1Databases: { DB: 'test-subscription-plans-db' },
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
    suffix = crypto.randomUUID().slice(0, 8);
    const pwHash = await hashPassword('NrisaPlans#2026!');

    superTotp = generateTotpSecret();
    financeTotp = generateTotpSecret();
    modTotp = generateTotpSecret();

    const [superEnc, financeEnc, modEnc] = await Promise.all([
      encryptTotpSecret(superTotp, totpKey),
      encryptTotpSecret(financeTotp, totpKey),
      encryptTotpSecret(modTotp, totpKey),
    ]);

    await db
      .prepare(
        `INSERT INTO users (id, phone, email, password_hash, full_name, roles_json, admin_internal_role, country_code, phone_verified_at, terms_accepted_at, terms_version, totp_secret_enc, totp_enabled, status)
         VALUES
           (?, ?, ?, ?, 'Super Plans', '["admin"]', 'super_admin', 'BF', datetime('now'), datetime('now'), '2026.1', ?, 1, 'active'),
           (?, ?, ?, ?, 'Finance Plans', '["admin"]', 'finance', 'BF', datetime('now'), datetime('now'), '2026.1', ?, 1, 'active'),
           (?, ?, ?, ?, 'Mod Plans', '["admin"]', 'moderator', 'BF', datetime('now'), datetime('now'), '2026.1', ?, 1, 'active')`,
      )
      .bind(
        `adm_sup_${suffix}`,
        `+226791${suffix.slice(0, 5).replace(/[^0-9]/g, '1').padEnd(5, '1')}`,
        `sup-plan-${suffix}@nrisa.bf`,
        pwHash,
        superEnc,
        `adm_fin_${suffix}`,
        `+226792${suffix.slice(0, 5).replace(/[^0-9]/g, '2').padEnd(5, '2')}`,
        `fin-plan-${suffix}@nrisa.bf`,
        pwHash,
        financeEnc,
        `adm_mod_${suffix}`,
        `+226793${suffix.slice(0, 5).replace(/[^0-9]/g, '3').padEnd(5, '3')}`,
        `mod-plan-${suffix}@nrisa.bf`,
        pwHash,
        modEnc,
      )
      .run();
  });

  it('applique RBAC strict, gère le cycle de vie complet (essai gratuit, formule par catégorie, édition, désactivation) et filtre le catalogue public', async () => {
    const superToken = await loginAdmin(`sup-plan-${suffix}@nrisa.bf`, superTotp, '196.28.180.1');
    const financeToken = await loginAdmin(`fin-plan-${suffix}@nrisa.bf`, financeTotp, '196.28.180.2');
    const modToken = await loginAdmin(`mod-plan-${suffix}@nrisa.bf`, modTotp, '196.28.180.3');

    // 1. Catalogue public expose les 2 formules initiales (mensuelle + annuelle BF) + règles
    const publicRes = await app.request('/v1/subscriptions/plans', { method: 'GET' }, createEnv());
    expect(publicRes.status).toBe(200);
    const publicJson = (await publicRes.json()) as {
      countryCode: string;
      plans: Array<{ code: string; billingPeriod: string; priceAmount: number }>;
      rules: { gracePeriodDays: number; autoRenewDefault: boolean };
    };
    expect(publicJson.countryCode).toBe('BF');
    expect(publicJson.plans.some((p) => p.code === 'NRISA_MONTHLY_BF')).toBe(true);
    expect(publicJson.plans.some((p) => p.code === 'NRISA_ANNUAL_BF')).toBe(true);
    expect(publicJson.rules.gracePeriodDays).toBe(3);

    // 2. RBAC Admin : Modérateur refusé en lecture (403), Finance autorisé en lecture (200) mais refusé en création (403)
    expect(
      (
        await app.request(
          '/v1/admin/plans',
          { method: 'GET', headers: { Authorization: `Bearer ${modToken}` } },
          createEnv(),
        )
      ).status,
    ).toBe(403);

    expect(
      (
        await app.request(
          '/v1/admin/plans',
          { method: 'GET', headers: { Authorization: `Bearer ${financeToken}` } },
          createEnv(),
        )
      ).status,
    ).toBe(200);

    expect(
      (
        await app.request(
          '/v1/admin/plans',
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${financeToken}` },
            body: JSON.stringify({
              code: `FIN_TRY_${suffix}`.toUpperCase(),
              name: 'Test Finance',
              billingPeriod: 'monthly',
              durationDays: 30,
              priceAmount: 2000,
            }),
          },
          createEnv(),
        )
      ).status,
    ).toBe(403);

    // 3. Essai gratuit avec prix > 0 refusé -> 400
    const badTrial = await app.request(
      '/v1/admin/plans',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${superToken}` },
        body: JSON.stringify({
          code: `TRIAL_BAD_${suffix}`.toUpperCase(),
          name: 'Essai payant',
          billingPeriod: 'trial',
          durationDays: 7,
          priceAmount: 500,
        }),
      },
      createEnv(),
    );
    expect(badTrial.status).toBe(400);

    // 4. Super-admin crée un essai gratuit 7 jours + une formule par catégorie "droit"
    const trialCode = `TRIAL_7D_${suffix}`.toUpperCase();
    const trialRes = await app.request(
      '/v1/admin/plans',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${superToken}` },
        body: JSON.stringify({
          code: trialCode,
          name: 'Essai gratuit 7 jours',
          description: 'Découvrez tous les documents numériques pendant 7 jours',
          billingPeriod: 'trial',
          durationDays: 7,
          priceAmount: 0,
        }),
      },
      createEnv(),
    );
    expect(trialRes.status).toBe(201);
    const trialPlan = ((await trialRes.json()) as { plan: { id: string; code: string } }).plan;

    // Code dupliqué -> 409 PLAN_CODE_EXISTS
    const dupCodeRes = await app.request(
      '/v1/admin/plans',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${superToken}` },
        body: JSON.stringify({
          code: trialCode,
          name: 'Doublon',
          billingPeriod: 'trial',
          durationDays: 7,
          priceAmount: 0,
        }),
      },
      createEnv(),
    );
    expect(dupCodeRes.status).toBe(409);
    expect(((await dupCodeRes.json()) as { error: { code: string } }).error.code).toBe(
      'PLAN_CODE_EXISTS',
    );

    const catCode = `CAT_DROIT_${suffix}`.toUpperCase();
    const catRes = await app.request(
      '/v1/admin/plans',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${superToken}` },
        body: JSON.stringify({
          code: catCode,
          name: 'Pack Droit Trimestriel',
          billingPeriod: 'custom',
          durationDays: 90,
          priceAmount: 4500,
          categoryFilter: 'droit',
        }),
      },
      createEnv(),
    );
    expect(catRes.status).toBe(201);
    const catPlan = ((await catRes.json()) as {
      plan: { id: string; categoryFilter: string; priceAmount: number };
    }).plan;
    expect(catPlan.categoryFilter).toBe('droit');

    // 5. Filtrage public par catégorie : ?category=droit inclut les formules globales + droit, ?category=economie n'inclut pas Pack Droit
    const droitPub = (await (
      await app.request('/v1/subscriptions/plans?category=droit', { method: 'GET' }, createEnv())
    ).json()) as { plans: Array<{ code: string }> };
    expect(droitPub.plans.some((p) => p.code === catCode)).toBe(true);
    expect(droitPub.plans.some((p) => p.code === trialCode)).toBe(true);

    const ecoPub = (await (
      await app.request('/v1/subscriptions/plans?category=economie', { method: 'GET' }, createEnv())
    ).json()) as { plans: Array<{ code: string }> };
    expect(ecoPub.plans.some((p) => p.code === catCode)).toBe(false);
    expect(ecoPub.plans.some((p) => p.code === trialCode)).toBe(true);

    // 6. Mise à jour du prix/durée + désactivation de l'essai -> disparaît du public mais reste visible dans l'admin
    const updateRes = await app.request(
      `/v1/admin/plans/${catPlan.id}`,
      {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${superToken}` },
        body: JSON.stringify({ priceAmount: 5000, durationDays: 100 }),
      },
      createEnv(),
    );
    expect(updateRes.status).toBe(200);
    expect(
      ((await updateRes.json()) as { plan: { priceAmount: number; durationDays: number } }).plan,
    ).toMatchObject({ priceAmount: 5000, durationDays: 100 });

    const disableRes = await app.request(
      `/v1/admin/plans/${trialPlan.id}/status`,
      {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${superToken}` },
        body: JSON.stringify({ isActive: false }),
      },
      createEnv(),
    );
    expect(disableRes.status).toBe(200);

    const afterDisablePub = (await (
      await app.request('/v1/subscriptions/plans', { method: 'GET' }, createEnv())
    ).json()) as { plans: Array<{ code: string }> };
    expect(afterDisablePub.plans.some((p) => p.code === trialCode)).toBe(false);

    // Journal d'audit admin renseigné (create x2 + update + deactivate = 4)
    const auditCount = await db
      .prepare(
        "SELECT COUNT(*) AS count FROM admin_audit_logs WHERE admin_id = ? AND target_type = 'plan'",
      )
      .bind(`adm_sup_${suffix}`)
      .first<{ count: number }>();
    expect(auditCount?.count).toBe(4);
  });
});
