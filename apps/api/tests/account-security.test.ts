import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { Miniflare } from 'miniflare';
import { resolve } from 'node:path';
import { createApp } from '../src/app';
import { hashPassword } from '../src/lib/crypto';
import type { SmsMessage, SmsProvider } from '../src/lib/sms';
import type { TurnstileVerifier } from '../src/lib/turnstile';
import type { EnvBindings } from '../src/types/env';
import { applyAllMigrations } from './helpers/d1';

class CapturingSmsProvider implements SmsProvider {
  public readonly sent: SmsMessage[] = [];

  async send(message: SmsMessage): Promise<void> {
    this.sent.push(message);
  }

  get lastCode(): string | null {
    for (let i = this.sent.length - 1; i >= 0; i--) {
      const msg = this.sent[i];
      if (!msg || msg.purpose === 'security_alert') continue;
      const match = /(\d{6})/.exec(msg.body);
      if (match?.[1]) return match[1];
    }
    return null;
  }
}

class FakeTurnstileVerifier implements TurnstileVerifier {
  async verify(params: { token: string; remoteIp: string | null; secretKey: string }) {
    return { success: params.token === 'valid-turnstile' && params.secretKey.length > 0 };
  }
}

describe('API Sécurité du compte & Appareils — Étape 1.6', () => {
  let mf: Miniflare;
  let db: D1Database;
  let smsProvider: CapturingSmsProvider;
  let app: ReturnType<typeof createApp>;

  function createEnv(overrides: Partial<EnvBindings> = {}): EnvBindings {
    return {
      DB: db,
      DOCS_BUCKET: {} as R2Bucket,
      SETTINGS_KV: {} as KVNamespace,
      DELIVERY_TRACKER: {} as DurableObjectNamespace,
      APP_NAME: 'NRISA',
      ENVIRONMENT: 'test',
      DEFAULT_COUNTRY: 'BF',
      DEFAULT_CURRENCY: 'XOF',
      DEFAULT_LOCALE: 'fr',
      CORS_ALLOWED_ORIGINS: 'http://localhost:5173',
      JWT_ACCESS_SECRET: 'test-nrisa-jwt-access-secret-minimum-32-chars',
      OTP_PEPPER: 'test-nrisa-otp-pepper-32-chars',
      ...overrides,
    };
  }

  async function loginAs(
    identifier: string,
    password: string,
    deviceLabel: string,
    ip = '196.28.240.10',
  ) {
    const res = await app.request(
      '/v1/auth/login',
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'CF-Connecting-IP': ip,
        },
        body: JSON.stringify({ identifier, password, deviceLabel }),
      },
      createEnv(),
    );
    expect(res.status).toBe(200);
    return (await res.json()) as {
      accessToken: string;
      refreshToken: string;
      user: { id: string };
    };
  }

  beforeAll(async () => {
    mf = new Miniflare({
      modules: true,
      script: 'export default { fetch() { return new Response("ok"); } }',
      d1Databases: { DB: 'test-account-security-db' },
      kvNamespaces: ['SETTINGS_KV'],
      r2Buckets: ['DOCS_BUCKET'],
    });
    db = await mf.getD1Database('DB');
    await applyAllMigrations(db, resolve(__dirname, '../migrations'));
  });

  afterAll(async () => {
    await mf.dispose();
  });

  beforeEach(async () => {
    smsProvider = new CapturingSmsProvider();
    app = createApp({ smsProvider, turnstileVerifier: new FakeTurnstileVerifier() });
    await db.exec(
      'DELETE FROM notifications; DELETE FROM rate_limit_buckets; DELETE FROM security_logs; DELETE FROM refresh_tokens; DELETE FROM otp_codes; DELETE FROM wallets; DELETE FROM users;',
    );

    const pwHash = await hashPassword('NrisaClient#2026');
    await db
      .prepare(
        `INSERT INTO users (id, phone, email, password_hash, full_name, roles_json, country_code, preferred_locale, status, phone_verified_at, terms_accepted_at, terms_version)
         VALUES ('usr_1', '+22670000010', 'awa@nrisa.bf', ?, 'Awa Traore', '["client"]', 'BF', 'fr', 'active', datetime('now'), datetime('now'), '2026.1')`,
      )
      .bind(pwHash)
      .run();

    await db
      .prepare(
        `INSERT INTO users (id, phone, email, password_hash, full_name, roles_json, country_code, preferred_locale, status, phone_verified_at, terms_accepted_at, terms_version)
         VALUES ('usr_2', '+22670000020', 'autre@nrisa.bf', ?, 'Moussa Bado', '["client"]', 'BF', 'fr', 'active', datetime('now'), datetime('now'), '2026.1')`,
      )
      .bind(pwHash)
      .run();
  });

  it('mot de passe oublié : réponse uniforme anti-énumération, Turnstile, OTP SMS et révocation de toutes les sessions', async () => {
    // Session active existante avant réinitialisation
    const oldSession = await loginAs('+22670000010', 'NrisaClient#2026', 'iPhone 16');

    // Compte inexistant -> même réponse 200 sans envoyer de SMS
    const unknownRes = await app.request(
      '/v1/auth/password/forgot',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '102.176.10.1' },
        body: JSON.stringify({ identifier: '+22679999999' }),
      },
      createEnv(),
    );
    expect(unknownRes.status).toBe(200);
    const unknownBody = (await unknownRes.json()) as { message: string };
    expect(smsProvider.sent).toHaveLength(0);

    // Turnstile exigé quand TURNSTILE_SECRET_KEY est défini
    const noTurnstile = await app.request(
      '/v1/auth/password/forgot',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '102.176.10.2' },
        body: JSON.stringify({ identifier: 'awa@nrisa.bf' }),
      },
      createEnv({ TURNSTILE_SECRET_KEY: 'turnstile-secret-key' }),
    );
    expect(noTurnstile.status).toBe(403);

    // Demande valide sur compte existant -> même message uniforme + envoi SMS OTP
    const forgotRes = await app.request(
      '/v1/auth/password/forgot',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '102.176.10.3' },
        body: JSON.stringify({ identifier: 'awa@nrisa.bf', turnstileToken: 'valid-turnstile' }),
      },
      createEnv({ TURNSTILE_SECRET_KEY: 'turnstile-secret-key' }),
    );
    expect(forgotRes.status).toBe(200);
    const forgotBody = (await forgotRes.json()) as { message: string };
    expect(forgotBody.message).toBe(unknownBody.message);

    const code = smsProvider.lastCode;
    expect(code).toMatch(/^\d{6}$/);

    // Mot de passe faible rejeté avant consommation du code
    const weakReset = await app.request(
      '/v1/auth/password/reset',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '102.176.10.3' },
        body: JSON.stringify({
          identifier: 'awa@nrisa.bf',
          code,
          newPassword: 'password12345',
        }),
      },
      createEnv(),
    );
    expect(weakReset.status).toBe(400);

    // Réinitialisation réussie
    const resetRes = await app.request(
      '/v1/auth/password/reset',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '102.176.10.3' },
        body: JSON.stringify({
          identifier: 'awa@nrisa.bf',
          code,
          newPassword: 'NouveauMotDePasse#2026',
        }),
      },
      createEnv(),
    );
    expect(resetRes.status).toBe(200);

    // L'ancienne session doit être révoquée
    const refreshOld = await app.request(
      '/v1/auth/refresh',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ refreshToken: oldSession.refreshToken }),
      },
      createEnv(),
    );
    expect(refreshOld.status).toBe(401);

    // L'ancien mot de passe ne fonctionne plus, le nouveau fonctionne
    const oldLoginFail = await app.request(
      '/v1/auth/login',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '102.176.10.4' },
        body: JSON.stringify({ identifier: 'awa@nrisa.bf', password: 'NrisaClient#2026' }),
      },
      createEnv(),
    );
    expect(oldLoginFail.status).toBe(401);

    const newLogin = await loginAs('awa@nrisa.bf', 'NouveauMotDePasse#2026', 'iPhone 16', '102.176.10.4');
    expect(newLogin.user.id).toBe('usr_1');

    // Alerte SMS + notification créée pour la réinitialisation
    expect(smsProvider.sent.some((m) => m.purpose === 'security_alert')).toBe(true);
    const notif = await db
      .prepare("SELECT title FROM notifications WHERE user_id = 'usr_1' AND title = 'Mot de passe réinitialisé'")
      .first<{ title: string }>();
    expect(notif?.title).toBe('Mot de passe réinitialisé');
  });

  it('changement de mot de passe : vérifie l’ancien mot de passe, révoque les autres appareils et envoie une alerte', async () => {
    const deviceA = await loginAs('+22670000010', 'NrisaClient#2026', 'iPhone 16', '196.28.240.1');
    const deviceB = await loginAs('+22670000010', 'NrisaClient#2026', 'Pixel 8', '196.28.240.2');

    // Mauvais mot de passe actuel
    const badCurrent = await app.request(
      '/v1/auth/password/change',
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${deviceA.accessToken}`,
        },
        body: JSON.stringify({
          currentPassword: 'WrongCurrentPassword!',
          newPassword: 'AutreSuperMotDePasse#2026',
        }),
      },
      createEnv(),
    );
    expect(badCurrent.status).toBe(401);

    // Changement valide depuis deviceA
    const changeOk = await app.request(
      '/v1/auth/password/change',
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${deviceA.accessToken}`,
        },
        body: JSON.stringify({
          currentPassword: 'NrisaClient#2026',
          newPassword: 'AutreSuperMotDePasse#2026',
        }),
      },
      createEnv(),
    );
    expect(changeOk.status).toBe(200);
    const changeBody = (await changeOk.json()) as { revokedOtherSessions: number };
    expect(changeBody.revokedOtherSessions).toBe(1);

    // deviceA reste valide, deviceB est révoqué
    const refreshA = await app.request(
      '/v1/auth/refresh',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ refreshToken: deviceA.refreshToken }),
      },
      createEnv(),
    );
    expect(refreshA.status).toBe(200);

    const refreshB = await app.request(
      '/v1/auth/refresh',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ refreshToken: deviceB.refreshToken }),
      },
      createEnv(),
    );
    expect(refreshB.status).toBe(401);
  });

  it('liste les appareils connectés, déconnecte à distance et protège contre l’accès inter-utilisateurs', async () => {
    const dev1 = await loginAs('+22670000010', 'NrisaClient#2026', 'iPhone 16', '196.28.240.11');
    const dev2 = await loginAs('+22670000010', 'NrisaClient#2026', 'iPad Air', '196.28.240.12');
    const dev3 = await loginAs('+22670000010', 'NrisaClient#2026', 'Android Tab', '196.28.240.13');
    const otherUser = await loginAs('+22670000020', 'NrisaClient#2026', 'Phone Autre', '196.28.240.14');

    const listRes = await app.request(
      '/v1/auth/devices',
      {
        method: 'GET',
        headers: { Authorization: `Bearer ${dev1.accessToken}` },
      },
      createEnv(),
    );
    expect(listRes.status).toBe(200);
    const listBody = (await listRes.json()) as {
      devices: Array<{ family: string; deviceLabel: string; isCurrent: boolean }>;
    };
    expect(listBody.devices).toHaveLength(3);
    expect(listBody.devices.find((d) => d.isCurrent)?.deviceLabel).toBe('iPhone 16');

    const ipadFamily = listBody.devices.find((d) => d.deviceLabel === 'iPad Air')!.family;

    // Un autre utilisateur ne peut pas déconnecter la session de usr_1
    const forbiddenDel = await app.request(
      `/v1/auth/devices/${ipadFamily}`,
      {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${otherUser.accessToken}` },
      },
      createEnv(),
    );
    expect(forbiddenDel.status).toBe(404);

    // usr_1 déconnecte iPad Air à distance
    const delRes = await app.request(
      `/v1/auth/devices/${ipadFamily}`,
      {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${dev1.accessToken}` },
      },
      createEnv(),
    );
    expect(delRes.status).toBe(200);

    const refreshDev2 = await app.request(
      '/v1/auth/refresh',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ refreshToken: dev2.refreshToken }),
      },
      createEnv(),
    );
    expect(refreshDev2.status).toBe(401);

    // Déconnecter tous les autres appareils (dev3) depuis dev1
    const logoutOthers = await app.request(
      '/v1/auth/devices/logout-others',
      {
        method: 'POST',
        headers: { Authorization: `Bearer ${dev1.accessToken}` },
      },
      createEnv(),
    );
    expect(logoutOthers.status).toBe(200);
    expect(((await logoutOthers.json()) as { revokedCount: number }).revokedCount).toBe(1);

    const refreshDev3 = await app.request(
      '/v1/auth/refresh',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ refreshToken: dev3.refreshToken }),
      },
      createEnv(),
    );
    expect(refreshDev3.status).toBe(401);
  });

  it('envoie une alerte SMS + notification à chaque connexion depuis un nouvel appareil uniquement', async () => {
    // 1re connexion depuis iPhone 16 -> pas d'alerte
    const first = await loginAs('+22670000010', 'NrisaClient#2026', 'iPhone 16');
    expect(smsProvider.sent.filter((m) => m.purpose === 'security_alert')).toHaveLength(0);

    // 2e connexion depuis un nouvel appareil -> alerte envoyée
    await loginAs('+22670000010', 'NrisaClient#2026', 'Samsung S24', '196.28.240.25');
    const alertsAfterNewDevice = smsProvider.sent.filter((m) => m.purpose === 'security_alert');
    expect(alertsAfterNewDevice).toHaveLength(1);
    expect(alertsAfterNewDevice[0]?.body).toContain('Samsung S24');

    // Reconnexion depuis iPhone 16 (appareil déjà connu) -> pas de nouvelle alerte
    await loginAs('+22670000010', 'NrisaClient#2026', 'iPhone 16');
    expect(smsProvider.sent.filter((m) => m.purpose === 'security_alert')).toHaveLength(1);

    // Consultation des alertes de sécurité par l'utilisateur connecté
    const alertsRes = await app.request(
      '/v1/auth/alerts',
      {
        method: 'GET',
        headers: { Authorization: `Bearer ${first.accessToken}` },
      },
      createEnv(),
    );
    expect(alertsRes.status).toBe(200);
    const alertsBody = (await alertsRes.json()) as {
      alerts: Array<{ title: string; body: string }>;
    };
    expect(alertsBody.alerts.some((a) => a.title === 'Nouvelle connexion détectée')).toBe(true);
  });

  it('détecte un nouvel appareil via X-Device-Id même sans deviceLabel explicite', async () => {
    const loginWithId = async (deviceId: string, ip: string) => {
      const res = await app.request(
        '/v1/auth/login',
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'CF-Connecting-IP': ip,
            'X-Device-Id': deviceId,
          },
          body: JSON.stringify({
            identifier: '+22670000010',
            password: 'NrisaClient#2026',
          }),
        },
        createEnv(),
      );
      expect(res.status).toBe(200);
    };

    await loginWithId('device-alpha-001', '196.28.240.31');
    expect(smsProvider.sent.filter((m) => m.purpose === 'security_alert')).toHaveLength(0);

    // Même deviceId -> pas d'alerte
    await loginWithId('device-alpha-001', '196.28.240.31');
    expect(smsProvider.sent.filter((m) => m.purpose === 'security_alert')).toHaveLength(0);

    // Nouveau deviceId sans deviceLabel -> alerte envoyée
    await loginWithId('device-beta-002', '196.28.240.32');
    expect(smsProvider.sent.filter((m) => m.purpose === 'security_alert')).toHaveLength(1);
  });

  it('préserve l’anti-énumération sur /password/forgot et /password/reset et limite les essais sur /password/change', async () => {
    // 1. Appels répétés sur /password/forgot pour compte existant vs inexistant -> même 200
    const firstExisting = await app.request(
      '/v1/auth/password/forgot',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '102.176.20.1' },
        body: JSON.stringify({ identifier: 'awa@nrisa.bf' }),
      },
      createEnv(),
    );
    const secondExisting = await app.request(
      '/v1/auth/password/forgot',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '102.176.20.2' },
        body: JSON.stringify({ identifier: 'awa@nrisa.bf' }),
      },
      createEnv(),
    );
    const unknownCall = await app.request(
      '/v1/auth/password/forgot',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '102.176.20.3' },
        body: JSON.stringify({ identifier: 'inconnu@nrisa.bf' }),
      },
      createEnv(),
    );
    expect(firstExisting.status).toBe(200);
    expect(secondExisting.status).toBe(200);
    expect(unknownCall.status).toBe(200);
    expect(smsProvider.sent.filter((m) => m.purpose === 'reset_password')).toHaveLength(1);

    // 2. /password/reset avec mauvais code donne exactement la même erreur qu'un compte inexistant
    const badResetExisting = await app.request(
      '/v1/auth/password/reset',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '102.176.20.4' },
        body: JSON.stringify({
          identifier: 'awa@nrisa.bf',
          code: '000000',
          newPassword: 'AutreSuperMotDePasse#2026',
        }),
      },
      createEnv(),
    );
    const badResetUnknown = await app.request(
      '/v1/auth/password/reset',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '102.176.20.5' },
        body: JSON.stringify({
          identifier: 'inconnu@nrisa.bf',
          code: '000000',
          newPassword: 'AutreSuperMotDePasse#2026',
        }),
      },
      createEnv(),
    );
    expect(badResetExisting.status).toBe(400);
    expect(badResetUnknown.status).toBe(400);
    const existingErr = (await badResetExisting.json()) as { error: { code: string; message: string } };
    const unknownErr = (await badResetUnknown.json()) as { error: { code: string; message: string } };
    expect(existingErr.error.code).toBe(unknownErr.error.code);
    expect(existingErr.error.message).toBe(unknownErr.error.message);

    // 3. Rate limiting sur /password/change (bloque après 10 mauvais mots de passe actuels)
    const session = await loginAs('+22670000010', 'NrisaClient#2026', 'iPhone 16', '102.176.20.6');
    for (let i = 0; i < 10; i++) {
      const failRes = await app.request(
        '/v1/auth/password/change',
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'CF-Connecting-IP': '102.176.20.6',
            Authorization: `Bearer ${session.accessToken}`,
          },
          body: JSON.stringify({
            currentPassword: 'WrongCurrentPassword!',
            newPassword: 'AutreSuperMotDePasse#2026',
          }),
        },
        createEnv(),
      );
      expect(failRes.status).toBe(401);
    }

    const blockedRes = await app.request(
      '/v1/auth/password/change',
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'CF-Connecting-IP': '102.176.20.6',
          Authorization: `Bearer ${session.accessToken}`,
        },
        body: JSON.stringify({
          currentPassword: 'NrisaClient#2026',
          newPassword: 'AutreSuperMotDePasse#2026',
        }),
      },
      createEnv(),
    );
    expect(blockedRes.status).toBe(429);
  }, 30_000);
});
