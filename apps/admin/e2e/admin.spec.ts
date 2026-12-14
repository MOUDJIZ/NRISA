import { expect, test } from '@playwright/test';

test("connecte un admin via 2FA TOTP puis affiche le tableau de bord NRISA (BF / XOF)", async ({ page }) => {
  await page.route('**/v1/admin/auth/login', async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        mfaRequired: true,
        mfaEnrollmentRequired: false,
        challengeToken: 'e2e-challenge-token-12345678901234567890',
        expiresInSeconds: 300,
      }),
    });
  });

  await page.route('**/v1/admin/auth/mfa/verify', async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        accessToken: 'e2e-admin-jwt',
        expiresIn: 7200,
        sessionExpiresAt: new Date(Date.now() + 7200_000).toISOString(),
        inactivityTimeoutSeconds: 900,
        lastReauthAt: new Date().toISOString(),
        reauthMaxAgeSeconds: 300,
        user: {
          id: 'adm_e2e',
          email: 'admin@nrisa.bf',
          fullName: 'Fatouma Konate',
          internalRole: 'super_admin',
          totpEnabled: true,
        },
      }),
    });
  });

  await page.route('**/v1/meta', async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        app: 'NRISA',
        defaultCountry: 'BF',
        defaultCurrency: 'XOF',
        defaultLocale: 'fr',
        apiVersion: 'v1',
      }),
    });
  });

  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Connexion administrateur' })).toBeVisible();

  await page.getByLabel('E-mail ou téléphone').fill('admin@nrisa.bf');
  await page.getByLabel('Mot de passe').fill('NrisaAdmin#2026!');
  await page.getByRole('button', { name: 'Continuer' }).click();

  await expect(page.getByRole('heading', { name: 'Vérification en deux étapes' })).toBeVisible();
  await page.getByLabel("Code d'authentification (6 chiffres)").fill('123456');
  await page.getByRole('button', { name: 'Valider le code 2FA' }).click();

  await expect(page.getByText('NRISA Admin', { exact: true })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Tableau de bord' })).toBeVisible();
  await expect(page.getByText('Super-admin', { exact: true })).toBeVisible();
  await expect(page.getByText('XOF', { exact: true })).toBeVisible();
  await expect(page.getByText('BF', { exact: true })).toBeVisible();

  await page.getByRole('button', { name: 'Mode sombre' }).click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
});
