import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { Miniflare } from 'miniflare';
import { resolve } from 'node:path';
import { createApp } from '../src/app';
import { hashPassword } from '../src/lib/crypto';
import { ALL_SETTING_KEYS, getSetting } from '../src/lib/settings';
import { computeTotpCode, encryptTotpSecret, generateTotpSecret } from '../src/lib/totp';
import type { EnvBindings } from '../src/types/env';
import { applyAllMigrations } from './helpers/d1';

describe('Historique, date d’effet et retour en arrière des paramètres — Étape 10.5', () => {
  let mf: Miniflare;
  let db: D1Database;
  let kv: KVNamespace;
  let r2: R2Bucket;
  let app: ReturnType<typeof createApp>;

  const jwtSecret = 'test-nrisa-jwt-access-secret-minimum-32-chars';
  const totpKey = 'test-nrisa-totp-secret-minimum-32-chars';
  let superSecret = '';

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

  async function loginSuperAdmin(): Promise<string> {
    const loginRes = await app.request(
      '/v1/admin/auth/login',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '198.51.100.55' },
        body: JSON.stringify({ identifier: 'super105@nrisa.bf', password: 'NrisaHistory105#2026!' }),
      },
      createEnv(),
    );
    expect(loginRes.status).toBe(200);
    const { challengeToken } = (await loginRes.json()) as { challengeToken: string };
    const code = await computeTotpCode(superSecret, Math.floor(Date.now() / 1000 / 30));

    const verifyRes = await app.request(
      '/v1/admin/auth/mfa/verify',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '198.51.100.55' },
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
      d1Databases: { DB: 'test-admin-settings-105-db' },
      kvNamespaces: ['SETTINGS_KV'],
      r2Buckets: ['DOCS_BUCKET'],
    });
    db = (await mf.getD1Database('DB')) as unknown as D1Database;
    kv = (await mf.getKVNamespace('SETTINGS_KV')) as unknown as KVNamespace;
    r2 = (await mf.getR2Bucket('DOCS_BUCKET')) as unknown as R2Bucket;
    await applyAllMigrations(db, resolve(__dirname, '../migrations'));
  });

  afterAll(async () => {
    await mf.dispose();
  });

  beforeEach(async () => {
    app = createApp();
    await db.exec(
      'DELETE FROM settings_history; DELETE FROM settings; DELETE FROM admin_sessions; DELETE FROM admin_mfa_challenges; DELETE FROM admin_audit_logs; DELETE FROM rate_limit_buckets; DELETE FROM security_logs; DELETE FROM users;',
    );
    for (const key of ALL_SETTING_KEYS) {
      await kv.delete(`settings:v1:${key}`);
    }

    const pwHash = await hashPassword('NrisaHistory105#2026!');
    superSecret = generateTotpSecret();
    const superEnc = await encryptTotpSecret(superSecret, totpKey);
    await db
      .prepare(
        `INSERT INTO users (id, phone, email, password_hash, full_name, roles_json, admin_internal_role, country_code, preferred_locale, status, phone_verified_at, totp_secret_enc, totp_enabled, terms_accepted_at, terms_version)
         VALUES ('adm_105_super', '+22670105001', 'super105@nrisa.bf', ?, 'Aminata Super-Admin', '["client","admin"]', 'super_admin', 'BF', 'fr', 'active', datetime('now'), ?, 1, datetime('now'), '2026.1')`,
      )
      .bind(pwHash, superEnc)
      .run();
  });

  it('conserve l’historique ordonné, distingue valeur active et planifiée, et permet le rollback vers previous ou new avec date d’effet', async () => {
    const token = await loginSuperAdmin();
    const env = createEnv();

    // 1. Changement immédiat : physicalPercent 10 -> 12
    const put1 = await app.request(
      '/v1/admin/settings/commissions.rates',
      {
        method: 'PUT',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          value: { physicalPercent: 12, subscriptionPercent: 20, deliveryPercent: 15 },
        }),
      },
      env,
    );
    expect(put1.status).toBe(200);
    const body1 = (await put1.json()) as { historyId: string };

    // 2. Changement planifié dans 2 heures : 12 -> 18
    const future2h = new Date(Date.now() + 2 * 60 * 60 * 1000).toISOString();
    const put2 = await app.request(
      '/v1/admin/settings/commissions.rates',
      {
        method: 'PUT',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          value: { physicalPercent: 18, subscriptionPercent: 20, deliveryPercent: 15 },
          effectiveAt: future2h,
        }),
      },
      env,
    );
    expect(put2.status).toBe(200);
    const body2 = (await put2.json()) as {
      historyId: string;
      setting: {
        value: { physicalPercent: number };
        effectiveValue: { physicalPercent: number };
        effectiveAt: string;
      };
    };

    // Avant l'échéance : la valeur configurée est 18, mais la valeur effective reste 12 (et non 10 par défaut !)
    expect(body2.setting.value.physicalPercent).toBe(18);
    expect(body2.setting.effectiveValue.physicalPercent).toBe(12);
    expect((await getSetting(env, 'commissions.rates', Date.now())).physicalPercent).toBe(12);
    // Après l'échéance (+3h) : la valeur effective passe à 18
    expect(
      (await getSetting(env, 'commissions.rates', Date.now() + 3 * 60 * 60 * 1000)).physicalPercent,
    ).toBe(18);

    // 3. Consultation de l'historique détaillé
    const detailRes = await app.request(
      '/v1/admin/settings/commissions.rates',
      { method: 'GET', headers: { Authorization: `Bearer ${token}` } },
      env,
    );
    expect(detailRes.status).toBe(200);
    const detail = (await detailRes.json()) as {
      history: Array<{
        id: string;
        previousValue: { physicalPercent: number };
        newValue: { physicalPercent: number };
        changedByName: string;
        changedByEmail: string;
        effectiveAt: string;
      }>;
    };
    expect(detail.history).toHaveLength(2);
    expect(detail.history[0]?.id).toBe(body2.historyId);
    expect(detail.history[0]?.previousValue.physicalPercent).toBe(12);
    expect(detail.history[0]?.newValue.physicalPercent).toBe(18);
    expect(detail.history[0]?.changedByName).toBe('Aminata Super-Admin');
    expect(detail.history[0]?.changedByEmail).toBe('super105@nrisa.bf');

    // 4. Rollback immédiat avec target='previous' sur l'entrée 2 (annule la planification -> revient à 12 immédiatement)
    const rbPrev = await app.request(
      '/v1/admin/settings/commissions.rates/rollback',
      {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ historyId: body2.historyId, target: 'previous' }),
      },
      env,
    );
    expect(rbPrev.status).toBe(200);
    const rbPrevBody = (await rbPrev.json()) as {
      setting: { value: { physicalPercent: number }; effectiveValue: { physicalPercent: number } };
    };
    expect(rbPrevBody.setting.value.physicalPercent).toBe(12);
    expect(rbPrevBody.setting.effectiveValue.physicalPercent).toBe(12);

    // 5. Rollback planifié (target='new' vers body2 = 18%, mais effectif seulement dans 4h)
    const future4h = new Date(Date.now() + 4 * 60 * 60 * 1000).toISOString();
    const rbScheduled = await app.request(
      '/v1/admin/settings/commissions.rates/rollback',
      {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          historyId: body2.historyId,
          target: 'new',
          effectiveAt: future4h,
        }),
      },
      env,
    );
    expect(rbScheduled.status).toBe(200);
    expect((await getSetting(env, 'commissions.rates', Date.now())).physicalPercent).toBe(12);
    expect(
      (await getSetting(env, 'commissions.rates', Date.now() + 5 * 60 * 60 * 1000)).physicalPercent,
    ).toBe(18);

    // 6. Vérifier la traçabilité complète dans admin_audit_logs
    const audits = await db
      .prepare(
        `SELECT action, details_json FROM admin_audit_logs WHERE target_type = 'setting' AND target_id = 'commissions.rates' ORDER BY rowid ASC`,
      )
      .all<{ action: string; details_json: string }>();
    const rollbackAudits = audits.results.filter((a) => a.action === 'setting_rolled_back');
    expect(rollbackAudits).toHaveLength(2);
    expect(JSON.parse(rollbackAudits[0]!.details_json)).toMatchObject({
      rolledBackFromHistoryId: body2.historyId,
      rollbackTarget: 'previous',
    });
    expect(JSON.parse(rollbackAudits[1]!.details_json)).toMatchObject({
      rolledBackFromHistoryId: body2.historyId,
      rollbackTarget: 'new',
      effectiveAt: future4h,
    });

    // 7. Reset planifié dans 6h : la valeur courante reste 12 maintenant, revient à 10 après 6h
    const future6h = new Date(Date.now() + 6 * 60 * 60 * 1000).toISOString();
    const resetScheduled = await app.request(
      '/v1/admin/settings/commissions.rates/reset',
      {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ effectiveAt: future6h }),
      },
      env,
    );
    expect(resetScheduled.status).toBe(200);
    expect((await getSetting(env, 'commissions.rates', Date.now())).physicalPercent).toBe(12);
    expect(
      (await getSetting(env, 'commissions.rates', Date.now() + 7 * 60 * 60 * 1000)).physicalPercent,
    ).toBe(10);

    // 8. Validation d'erreurs rollback
    const invalidTarget = await app.request(
      '/v1/admin/settings/commissions.rates/rollback',
      {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ historyId: body1.historyId, target: 'invalid' }),
      },
      env,
    );
    expect(invalidTarget.status).toBe(400);

    const wrongKeyHistory = await app.request(
      '/v1/admin/settings/wallet.rules/rollback',
      {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ historyId: body1.historyId }),
      },
      env,
    );
    expect(wrongKeyHistory.status).toBe(404);
  });
});
