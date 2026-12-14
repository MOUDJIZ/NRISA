import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { Miniflare } from 'miniflare';
import { resolve } from 'node:path';
import { createApp } from '../src/app';
import { hashPassword } from '../src/lib/crypto';
import { appendLedgerEntry, ensureUserWallet } from '../src/lib/ledger';
import { formatPeriodKey } from '../src/lib/revenue-share';
import { updateSettingValue } from '../src/lib/settings';
import { runSubscriptionsLifecycleJob } from '../src/lib/subscription-lifecycle';
import { computeTotpCode, encryptTotpSecret, generateTotpSecret } from '../src/lib/totp';
import type { EnvBindings } from '../src/types/env';
import { applyAllMigrations, applySqlFile } from './helpers/d1';

function toSqlUtc(ms: number): string {
  return new Date(ms).toISOString().replace('T', ' ').slice(0, 19);
}

const SAMPLE_PDF_BYTES = new TextEncoder().encode(
  '%PDF-1.4\n1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj\n2 0 obj << /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 >> endobj\n3 0 obj << /Type /Page /Parent 2 0 R >> endobj\n4 0 obj << /Type /Page /Parent 2 0 R >> endobj\n%%EOF\n',
);

describe('Phase 6 — Recette sécurité et résilience : expiration, renouvellement échoué, coupure et partage de lien (Étape 6.7)', () => {
  let mf: Miniflare;
  let db: D1Database;
  let kv: KVNamespace;
  let r2: R2Bucket;
  let app: ReturnType<typeof createApp>;
  let suffix = '';
  let finTotpSecret = '';

  const jwtSecret = 'test-nrisa-jwt-access-secret-minimum-32-chars';
  const linkSecret = 'test-nrisa-r2-temp-link-secret-minimum-32-chars';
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
      READER_LINK_SECRET: linkSecret,
      ADMIN_TOTP_SECRET: totpKey,
      OTP_PEPPER: 'test-nrisa-otp-pepper-32-chars',
      ...overrides,
    };
  }

  async function createUser(tag: string, fullName: string, phoneSuffix: string) {
    const userId = `usr_p67_${tag}_${suffix}`;
    const phone = `+22678${phoneSuffix}`;
    const email = `p67.${tag}.${suffix}@nrisa.bf`;
    const pwHash = await hashPassword('NrisaP67#2026!');

    await db
      .prepare(
        `INSERT INTO users (id, full_name, phone, email, password_hash, roles_json, country_code, phone_verified_at, terms_accepted_at, terms_version, status)
         VALUES (?, ?, ?, ?, ?, '["client"]', 'BF', datetime('now'), datetime('now'), '2026.1', 'active')`,
      )
      .bind(userId, fullName, phone, email, pwHash)
      .run();

    return { userId, phone, email };
  }

  async function loginUser(identifier: string, ip: string): Promise<string> {
    const res = await app.request(
      '/v1/auth/login',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': ip },
        body: JSON.stringify({ identifier, password: 'NrisaP67#2026!' }),
      },
      createEnv(),
    );
    expect(res.status).toBe(200);
    return ((await res.json()) as { accessToken: string }).accessToken;
  }

  async function loginFinanceAdmin(ip: string): Promise<string> {
    const loginRes = await app.request(
      '/v1/admin/auth/login',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': ip },
        body: JSON.stringify({ identifier: 'fin.p67@nrisa.bf', password: 'NrisaP67#2026!' }),
      },
      createEnv(),
    );
    expect(loginRes.status).toBe(200);
    const { challengeToken } = (await loginRes.json()) as { challengeToken: string };
    const code = await computeTotpCode(finTotpSecret, Math.floor(Date.now() / 1000 / 30));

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

  async function fundWallet(userId: string, amount: number, key: string) {
    const wallet = await ensureUserWallet(createEnv(), userId);
    await appendLedgerEntry(db, {
      walletId: wallet.id,
      entryType: 'topup',
      direction: 'credit',
      amount,
      currency: 'XOF',
      referenceType: 'test_topup',
      referenceId: key,
      idempotencyKey: `topup_${key}`,
    });
    return wallet;
  }

  beforeAll(async () => {
    mf = new Miniflare({
      modules: true,
      script: 'export default { fetch() { return new Response("ok"); } }',
      d1Databases: { DB: 'test-phase6-e2e-db' },
      kvNamespaces: ['SETTINGS_KV'],
      r2Buckets: ['DOCS_BUCKET'],
    });
    db = await mf.getD1Database('DB');
    kv = (await mf.getKVNamespace('SETTINGS_KV')) as unknown as KVNamespace;
    r2 = (await mf.getR2Bucket('DOCS_BUCKET')) as unknown as R2Bucket;

    await applyAllMigrations(db, resolve(process.cwd(), 'migrations'));
    await applySqlFile(db, resolve(process.cwd(), 'seeds/0001_dev_seed.sql'));

    const pwHash = await hashPassword('NrisaP67#2026!');
    finTotpSecret = generateTotpSecret();
    const finEnc = await encryptTotpSecret(finTotpSecret, totpKey);

    await db
      .prepare(
        `INSERT INTO users (id, full_name, phone, email, password_hash, roles_json, admin_internal_role, country_code, phone_verified_at, totp_secret_enc, totp_enabled, terms_accepted_at, terms_version, status)
         VALUES
           ('usr_p67_seller', 'Éditions Complètes BF', '+22678000001', 'seller.p67@nrisa.bf', ?, '["client","seller"]', NULL, 'BF', datetime('now'), NULL, 0, datetime('now'), '2026.1', 'active'),
           ('adm_p67_fin', 'Finance P67', '+22678000002', 'fin.p67@nrisa.bf', ?, '["client","admin"]', 'finance', 'BF', datetime('now'), ?, 1, datetime('now'), '2026.1', 'active')`,
      )
      .bind(pwHash, pwHash, finEnc)
      .run();

    await db
      .prepare(
        `INSERT INTO documents (id, seller_id, title, short_summary, full_description, category, doc_type, price_amount, currency, country_code, stock_quantity, validation_status, rights_certified)
         VALUES ('doc_p67_pdf', 'usr_p67_seller', 'Recueil Jurisprudence', 'Résumé', 'Description complète', 'droit-fiscalite', 'digital', 2500, 'XOF', 'BF', 0, 'approved', 1)`,
      )
      .run();

    const r2Key = 'documents/usr_p67_seller/doc_p67_pdf/jurisprudence.pdf';
    await r2.put(r2Key, SAMPLE_PDF_BYTES, {
      httpMetadata: { contentType: 'application/pdf' },
    });

    await db
      .prepare(
        `INSERT INTO document_files (id, document_id, r2_key, mime_type, file_size_bytes, page_count, sha256_checksum)
         VALUES ('file_p67_pdf', 'doc_p67_pdf', ?, 'application/pdf', ?, 2, 'sha256-jurisprudence')`,
      )
      .bind(r2Key, SAMPLE_PDF_BYTES.byteLength)
      .run();

    app = createApp();
  });

  afterAll(async () => {
    await mf.dispose();
  });

  beforeEach(async () => {
    suffix = crypto.randomUUID().replace(/-/g, '').slice(0, 8);
    await db
      .prepare(`UPDATE plans SET is_active = 1 WHERE id = 'plan_bf_monthly'`)
      .run();
    await updateSettingValue(createEnv(), {
      key: 'subscriptions.rules',
      rawValue: { gracePeriodDays: 3, autoRenewDefault: true, reminderDaysBefore: 3 },
      adminId: 'adm_p67_fin',
    });
  });

  it('coupe immédiatement tous les accès (session, lien temporaire pré-émis, suivi de lecture) dès l’expiration', async () => {
    const user = await createUser('exp', 'Nadia Expirante', '200101');
    const now = Date.now();
    const subId = `sub_p67_exp_${suffix}`;

    await db
      .prepare(
        `INSERT INTO subscriptions (id, user_id, plan_id, status, auto_renew, starts_at, ends_at, grace_ends_at, payment_method, price_paid, currency)
         VALUES (?, ?, 'plan_bf_monthly', 'active', 0, ?, ?, ?, 'wallet', 2500, 'XOF')`,
      )
      .bind(
        subId,
        user.userId,
        toSqlUtc(now - 29 * 86400_000),
        toSqlUtc(now + 3600_000),
        toSqlUtc(now + 4 * 86400_000),
      )
      .run();

    const token = await loginUser(user.email, '10.67.0.1');

    // Pendant la période active : session + lien temporaire + lecture PDF + suivi de pages OK
    const activeSessionRes = await app.request(
      '/v1/reader/documents/doc_p67_pdf/session',
      { method: 'POST', headers: { Authorization: `Bearer ${token}` } },
      createEnv(),
    );
    expect(activeSessionRes.status).toBe(200);
    const { session } = (await activeSessionRes.json()) as {
      session: { sessionId: string; contentPath: string };
    };

    const activePdfRes = await app.request(
      session.contentPath,
      { method: 'GET', headers: { Authorization: `Bearer ${token}` } },
      createEnv(),
    );
    expect(activePdfRes.status).toBe(200);

    const activeReadRes = await app.request(
      '/v1/reader/documents/doc_p67_pdf/reading-events',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ sessionId: session.sessionId, pageNumbers: [1, 2] }),
      },
      createEnv(),
    );
    expect(activeReadRes.status).toBe(200);

    // Émettre un lien temporaire juste avant l'expiration
    const preExpiryLinkRes = await app.request(
      '/v1/reader/documents/doc_p67_pdf/temporary-link',
      { method: 'POST', headers: { Authorization: `Bearer ${token}` } },
      createEnv(),
    );
    expect(preExpiryLinkRes.status).toBe(200);
    const preExpiryLink = ((await preExpiryLinkRes.json()) as {
      temporaryLink: { linkId: string; path: string };
    }).temporaryLink;

    // Simuler le passage de l'échéance (auto_renew = 0, même sans cron exécuté)
    await db
      .prepare(`UPDATE subscriptions SET ends_at = ?, grace_ends_at = ? WHERE id = ?`)
      .bind(toSqlUtc(now - 60_000), toSqlUtc(now - 30_000), subId)
      .run();

    // 1. Le lien temporaire pré-émis est immédiatement bloqué à la lecture (coupure paresseuse)
    const afterExpiryLinkRes = await app.request(
      preExpiryLink.path,
      { method: 'GET', headers: { Authorization: `Bearer ${token}` } },
      createEnv(),
    );
    expect(afterExpiryLinkRes.status).toBe(403);
    expect(((await afterExpiryLinkRes.json()) as { error: { code: string } }).error.code).toBe(
      'SUBSCRIPTION_EXPIRED',
    );

    // Le lien a bien été marqué révoqué en D1
    const linkRow = await db
      .prepare('SELECT revoked_at, revoked_reason FROM reader_temp_links WHERE id = ?')
      .bind(preExpiryLink.linkId)
      .first<{ revoked_at: string | null; revoked_reason: string | null }>();
    expect(linkRow?.revoked_at).not.toBeNull();

    // 2. Toute nouvelle session, tout nouveau lien et tout reading-events sont refusés après coupure
    const postSessionRes = await app.request(
      '/v1/reader/documents/doc_p67_pdf/session',
      { method: 'POST', headers: { Authorization: `Bearer ${token}` } },
      createEnv(),
    );
    expect(postSessionRes.status).toBe(403);

    const postTempLinkRes = await app.request(
      '/v1/reader/documents/doc_p67_pdf/temporary-link',
      { method: 'POST', headers: { Authorization: `Bearer ${token}` } },
      createEnv(),
    );
    expect(postTempLinkRes.status).toBe(403);

    const postReadEventRes = await app.request(
      '/v1/reader/documents/doc_p67_pdf/reading-events',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ sessionId: 'rd_after_cutoff', pageNumbers: [1] }),
      },
      createEnv(),
    );
    expect(postReadEventRes.status).toBe(403);

    // 3. Vérifier que les lectures légitimes d'avant coupure sont préservées et rien d'après n'a été inséré
    const readsCount = await db
      .prepare('SELECT COUNT(*) AS cnt FROM reading_events WHERE user_id = ?')
      .bind(user.userId)
      .first<{ cnt: number }>();
    expect(readsCount?.cnt).toBe(1);
  });

  it('gère le renouvellement échoué (solde insuffisant, portefeuille gelé, formule inactive), délai de grâce, coupure puis réactivation', async () => {
    const user = await createUser('failrenew', 'Karim Renouvellement', '200201');
    const wallet = await fundWallet(user.userId, 500, `low_${suffix}`); // Insuffisant (plan = 2500 XOF)
    const now = Date.now();
    const subId = `sub_p67_fail_${suffix}`;

    await db
      .prepare(
        `INSERT INTO subscriptions (id, user_id, plan_id, status, auto_renew, starts_at, ends_at, grace_ends_at, payment_method, price_paid, currency)
         VALUES (?, ?, 'plan_bf_monthly', 'active', 1, ?, ?, ?, 'wallet', 2500, 'XOF')`,
      )
      .bind(
        subId,
        user.userId,
        toSqlUtc(now - 31 * 86400_000),
        toSqlUtc(now - 3600_000),
        toSqlUtc(now + 2 * 86400_000),
      )
      .run();

    // 1. Échec de renouvellement pour solde insuffisant -> passage en délai de grâce (grace_period)
    const report1 = await runSubscriptionsLifecycleJob(createEnv(), { userId: user.userId });
    expect(report1.movedToGrace).toBe(1);
    expect(report1.renewalFailed).toBe(1);

    const subAfterFail1 = await db
      .prepare('SELECT status, last_renewal_error, renewal_attempts FROM subscriptions WHERE id = ?')
      .bind(subId)
      .first<{ status: string; last_renewal_error: string; renewal_attempts: number }>();
    expect(subAfterFail1?.status).toBe('grace_period');
    expect(subAfterFail1?.last_renewal_error).toBe('INSUFFICIENT_BALANCE');
    expect(subAfterFail1?.renewal_attempts).toBe(1);

    const token = await loginUser(user.email, '10.67.0.2');

    // En délai de grâce, la lecture reste autorisée avec inGracePeriod = true
    const graceSessionRes = await app.request(
      '/v1/reader/documents/doc_p67_pdf/session',
      { method: 'POST', headers: { Authorization: `Bearer ${token}` } },
      createEnv(),
    );
    expect(graceSessionRes.status).toBe(200);
    const graceSession = ((await graceSessionRes.json()) as {
      session: { subscription: { inGracePeriod: boolean }; temporaryLink: { path: string } };
    }).session;
    expect(graceSession.subscription.inGracePeriod).toBe(true);

    // 2. Portefeuille rechargé mais GELÉ -> nouvel échec WALLET_FROZEN sans débit
    await fundWallet(user.userId, 5000, `more_${suffix}`);
    await db.prepare(`UPDATE wallets SET status = 'frozen' WHERE id = ?`).bind(wallet.id).run();

    const report2 = await runSubscriptionsLifecycleJob(createEnv(), { userId: user.userId });
    expect(report2.renewalFailed).toBe(1);
    const subAfterFrozen = await db
      .prepare('SELECT status, last_renewal_error FROM subscriptions WHERE id = ?')
      .bind(subId)
      .first<{ status: string; last_renewal_error: string }>();
    expect(subAfterFrozen?.status).toBe('grace_period');
    expect(subAfterFrozen?.last_renewal_error).toBe('WALLET_FROZEN');

    // 3. Fin du délai de grâce atteinte alors que le renouvellement échoue encore -> coupure définitive !
    await db
      .prepare(`UPDATE subscriptions SET grace_ends_at = ? WHERE id = ?`)
      .bind(toSqlUtc(now - 60_000), subId)
      .run();

    const report3 = await runSubscriptionsLifecycleJob(createEnv(), { userId: user.userId });
    expect(report3.expired).toBe(1);

    // Le lien temporaire émis pendant la grâce est révoqué après coupure
    const graceLinkAfterCutoff = await app.request(
      graceSession.temporaryLink.path,
      { method: 'GET', headers: { Authorization: `Bearer ${token}` } },
      createEnv(),
    );
    expect(graceLinkAfterCutoff.status).toBe(403);
    expect(
      ((await graceLinkAfterCutoff.json()) as { error: { code: string } }).error.code,
    ).toBe('TEMP_LINK_REVOKED');

    // 4. Dégel du portefeuille + nouvelle souscription -> accès rétabli, ancien lien toujours bloqué
    await db.prepare(`UPDATE wallets SET status = 'active' WHERE id = ?`).bind(wallet.id).run();
    const pinRes = await app.request(
      '/v1/wallet/pin',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({
          currentPassword: 'NrisaP67#2026!',
          pin: '4829',
          confirmPin: '4829',
        }),
      },
      createEnv(),
    );
    expect(pinRes.status).toBe(201);

    const resubRes = await app.request(
      '/v1/subscriptions/subscribe',
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
          'Idempotency-Key': `p67_resub_${suffix}`,
        },
        body: JSON.stringify({
          planId: 'plan_bf_monthly',
          paymentMethod: 'wallet',
          pin: '4829',
        }),
      },
      createEnv(),
    );
    expect(resubRes.status).toBe(201);

    // Nouveau lien -> 200 PDF ; ancien lien d'avant coupure -> toujours 403 TEMP_LINK_REVOKED
    const newSessionRes = await app.request(
      '/v1/reader/documents/doc_p67_pdf/session',
      { method: 'POST', headers: { Authorization: `Bearer ${token}` } },
      createEnv(),
    );
    expect(newSessionRes.status).toBe(200);
    const newPath = ((await newSessionRes.json()) as { session: { contentPath: string } }).session
      .contentPath;
    expect(
      (
        await app.request(
          newPath,
          { method: 'GET', headers: { Authorization: `Bearer ${token}` } },
          createEnv(),
        )
      ).status,
    ).toBe(200);

    expect(
      (
        await app.request(
          graceSession.temporaryLink.path,
          { method: 'GET', headers: { Authorization: `Bearer ${token}` } },
          createEnv(),
        )
      ).status,
    ).toBe(403);
  });

  it('bloque tous les scénarios de partage de lien, échange de signatures, rejeu et contournement direct', async () => {
    const owner = await createUser('shareowner', 'Aïcha Proprio', '200301');
    const otherSub = await createUser('shareother', 'Moussa Autre Abo', '200302');
    const freeloader = await createUser('sharefree', 'Yacouba Non Abo', '200303');
    const now = Date.now();

    for (const [idx, uid] of [owner.userId, otherSub.userId].entries()) {
      await db
        .prepare(
          `INSERT INTO subscriptions (id, user_id, plan_id, status, auto_renew, starts_at, ends_at, grace_ends_at, payment_method, price_paid, currency)
           VALUES (?, ?, 'plan_bf_monthly', 'active', 1, ?, ?, ?, 'wallet', 2500, 'XOF')`,
        )
        .bind(
          `sub_p67_sh_${idx}_${suffix}`,
          uid,
          toSqlUtc(now - 3600_000),
          toSqlUtc(now + 29 * 86400_000),
          toSqlUtc(now + 32 * 86400_000),
        )
        .run();
    }

    const ownerToken = await loginUser(owner.email, '10.67.0.3');
    const otherToken = await loginUser(otherSub.email, '10.67.0.4');
    const freeToken = await loginUser(freeloader.email, '10.67.0.5');

    // Aïcha génère 1 lien temporaire
    const linkARes = await app.request(
      '/v1/reader/documents/doc_p67_pdf/temporary-link',
      { method: 'POST', headers: { Authorization: `Bearer ${ownerToken}` } },
      createEnv(),
    );
    const linkA = ((await linkARes.json()) as { temporaryLink: { linkId: string; path: string } })
      .temporaryLink;

    // 1. Lien partagé par messagerie / ouvert dans un navigateur sans Bearer -> 401
    expect((await app.request(linkA.path, { method: 'GET' }, createEnv())).status).toBe(401);

    // 2. Contournement par accès direct /documents/:id/content -> 403 TEMP_LINK_REQUIRED
    const bypassRes = await app.request(
      '/v1/reader/documents/doc_p67_pdf/content',
      { method: 'GET', headers: { Authorization: `Bearer ${ownerToken}` } },
      createEnv(),
    );
    expect(bypassRes.status).toBe(403);
    expect(((await bypassRes.json()) as { error: { code: string } }).error.code).toBe(
      'TEMP_LINK_REQUIRED',
    );

    // 3. Partage à un non-abonné -> 403 TEMP_LINK_OWNER_MISMATCH + révocation immédiate du lien
    const freeRes = await app.request(
      linkA.path,
      { method: 'GET', headers: { Authorization: `Bearer ${freeToken}` } },
      createEnv(),
    );
    expect(freeRes.status).toBe(403);
    expect(((await freeRes.json()) as { error: { code: string } }).error.code).toBe(
      'TEMP_LINK_OWNER_MISMATCH',
    );

    // Même Aïcha ne peut plus utiliser le lien compromis -> 403 TEMP_LINK_REVOKED
    const ownerAfterLeak = await app.request(
      linkA.path,
      { method: 'GET', headers: { Authorization: `Bearer ${ownerToken}` } },
      createEnv(),
    );
    expect(ownerAfterLeak.status).toBe(403);
    expect(((await ownerAfterLeak.json()) as { error: { code: string } }).error.code).toBe(
      'TEMP_LINK_REVOKED',
    );

    // 4. Échange de signature entre deux liens légitimes (linkId d'Aïcha + sig de Moussa) -> 403
    const freshOwnerRes = await app.request(
      '/v1/reader/documents/doc_p67_pdf/temporary-link',
      { method: 'POST', headers: { Authorization: `Bearer ${ownerToken}` } },
      createEnv(),
    );
    const freshOtherRes = await app.request(
      '/v1/reader/documents/doc_p67_pdf/temporary-link',
      { method: 'POST', headers: { Authorization: `Bearer ${otherToken}` } },
      createEnv(),
    );
    const ownerLink = ((await freshOwnerRes.json()) as {
      temporaryLink: { linkId: string; path: string };
    }).temporaryLink;
    const otherLink = ((await freshOtherRes.json()) as {
      temporaryLink: { linkId: string; path: string };
    }).temporaryLink;

    const otherUrl = new URL(`https://api.nrisa.test${otherLink.path}`);
    const swappedPath = `/v1/reader/links/${ownerLink.linkId}/content?exp=${otherUrl.searchParams.get('exp')}&sig=${otherUrl.searchParams.get('sig')}`;
    const swappedRes = await app.request(
      swappedPath,
      { method: 'GET', headers: { Authorization: `Bearer ${ownerToken}` } },
      createEnv(),
    );
    expect(swappedRes.status).toBe(403);
    expect(((await swappedRes.json()) as { error: { code: string } }).error.code).toBe(
      'TEMP_LINK_INVALID_SIGNATURE',
    );

    // 5. Moussa ne peut pas supprimer le lien d'Aïcha -> 404
    const crossDeleteRes = await app.request(
      `/v1/reader/links/${ownerLink.linkId}`,
      { method: 'DELETE', headers: { Authorization: `Bearer ${otherToken}` } },
      createEnv(),
    );
    expect(crossDeleteRes.status).toBe(404);

    // 6. Moussa ne peut pas utiliser le lien valide d'Aïcha non plus -> 403 TEMP_LINK_OWNER_MISMATCH
    const otherUsesOwnerRes = await app.request(
      ownerLink.path,
      { method: 'GET', headers: { Authorization: `Bearer ${otherToken}` } },
      createEnv(),
    );
    expect(otherUsesOwnerRes.status).toBe(403);
    expect(((await otherUsesOwnerRes.json()) as { error: { code: string } }).error.code).toBe(
      'TEMP_LINK_OWNER_MISMATCH',
    );

    // 7. Vérification que la répartition finance reste intègre sur le cycle courant
    const finToken = await loginFinanceAdmin('10.67.0.9');
    const periodKey = formatPeriodKey(new Date(now), 'monthly');
    const previewRes = await app.request(
      `/v1/admin/subscriptions/revenue-share/preview?periodKey=${periodKey}`,
      { method: 'GET', headers: { Authorization: `Bearer ${finToken}` } },
      createEnv(),
    );
    expect(previewRes.status).toBe(200);
    const preview = ((await previewRes.json()) as {
      preview: { grossPoolAmount: number; commissionAmount: number; distributableAmount: number };
    }).preview;
    expect(preview.grossPoolAmount).toBeGreaterThan(0);
    expect(preview.commissionAmount + preview.distributableAmount).toBe(preview.grossPoolAmount);
  });
});
