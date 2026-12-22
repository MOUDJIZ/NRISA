import { useState, type FormEvent } from 'react';
import { KeyRound, Lock, ShieldCheck } from 'lucide-react';
import {
  AdminApiError,
  type AdminAuthClient,
  type AdminAuthSession,
  type AdminLoginChallenge,
} from '../api/adminAuth';
import { HigButton, HigTextField } from './HigComponents';
import { TurnstileWidget } from './TurnstileWidget';

interface AdminLoginScreenProps {
  authClient: AdminAuthClient;
  darkMode: boolean;
  onToggleDarkMode: () => void;
  initialNotice?: string | null;
  turnstileSiteKey?: string;
  onAuthenticated: (session: AdminAuthSession) => void;
}

export function AdminLoginScreen({
  authClient,
  darkMode,
  onToggleDarkMode,
  initialNotice,
  turnstileSiteKey,
  onAuthenticated,
}: AdminLoginScreenProps) {
  const effectiveTurnstileSiteKey = (
    turnstileSiteKey ??
    import.meta.env.VITE_TURNSTILE_SITE_KEY ??
    ''
  ).trim();
  const [identifier, setIdentifier] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [turnstileToken, setTurnstileToken] = useState<string | null>(null);
  const [turnstileResetKey, setTurnstileResetKey] = useState(0);
  const [totpCode, setTotpCode] = useState('');
  const [challenge, setChallenge] = useState<AdminLoginChallenge | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(initialNotice ?? null);
  const [copiedSecret, setCopiedSecret] = useState(false);

  async function handleLoginSubmit(event: FormEvent) {
    event.preventDefault();
    if (!identifier.trim() || !password) {
      setError('Veuillez saisir votre identifiant et votre mot de passe.');
      return;
    }

    if (effectiveTurnstileSiteKey && !turnstileToken) {
      setError('Veuillez compléter la vérification de sécurité anti-bot avant de continuer.');
      return;
    }

    setBusy(true);
    setError(null);
    try {
      const nextChallenge = await authClient.login({
        identifier: identifier.trim(),
        password,
        ...(turnstileToken ? { turnstileToken } : {}),
      });
      setChallenge(nextChallenge);
      setTotpCode('');
    } catch (err) {
      if (effectiveTurnstileSiteKey) {
        setTurnstileToken(null);
        setTurnstileResetKey((prev) => prev + 1);
      }
      setError(
        err instanceof AdminApiError ? err.message : 'Identifiant ou mot de passe incorrect.',
      );
    } finally {
      setBusy(false);
    }
  }

  async function handleMfaSubmit(event: FormEvent) {
    event.preventDefault();
    if (!challenge) return;

    const cleanCode = totpCode.trim();
    if (!/^\d{6}$/.test(cleanCode)) {
      setError("Veuillez saisir le code à 6 chiffres de votre application d'authentification.");
      return;
    }

    setBusy(true);
    setError(null);
    try {
      const session = challenge.mfaEnrollmentRequired
        ? await authClient.enrollMfa({
            challengeToken: challenge.challengeToken,
            code: cleanCode,
          })
        : await authClient.verifyMfa({
            challengeToken: challenge.challengeToken,
            code: cleanCode,
          });
      onAuthenticated(session);
    } catch (err) {
      setError(
        err instanceof AdminApiError
          ? err.message
          : 'Code de double authentification invalide.',
      );
    } finally {
      setBusy(false);
    }
  }

  async function copySecret() {
    if (!challenge?.manualSecret || !navigator.clipboard) return;
    try {
      await navigator.clipboard.writeText(challenge.manualSecret);
      setCopiedSecret(true);
      window.setTimeout(() => setCopiedSecret(false), 2000);
    } catch {
      // Clipboard indisponible
    }
  }

  return (
    <div className="nrisa-auth-shell">
      <div className="nrisa-auth-card">
        <div className="nrisa-auth-header">
          <div className="nrisa-brand">
            <span>NRISA Admin</span>
            <ShieldCheck size={22} aria-hidden="true" />
          </div>
          <HigButton type="button" variant="secondary" onClick={onToggleDarkMode}>
            {darkMode ? 'Mode clair' : 'Mode sombre'}
          </HigButton>
        </div>

        <h1 className="nrisa-large-title" style={{ fontSize: 28 }}>
          {challenge === null
            ? 'Connexion administrateur'
            : challenge.mfaEnrollmentRequired
              ? 'Activer la double authentification'
              : 'Vérification en deux étapes'}
        </h1>
        <p className="nrisa-subtitle" style={{ marginBottom: 20 }}>
          {challenge === null
            ? 'Accès réservé aux équipes habilitées. Double authentification obligatoire.'
            : challenge.mfaEnrollmentRequired
              ? "Ajoutez cette clé dans votre application d'authentification puis saisissez le code généré."
              : "Saisissez le code à 6 chiffres affiché dans votre application d'authentification."}
        </p>

        {error && (
          <div role="alert" className="nrisa-alert-error">
            {error}
          </div>
        )}

        {challenge === null ? (
          <form onSubmit={handleLoginSubmit} className="nrisa-auth-form">
            <div className="nrisa-card-group" style={{ padding: 16, display: 'grid', gap: 14 }}>
              <HigTextField
                label="E-mail ou téléphone"
                type="text"
                autoComplete="username"
                placeholder="admin@nrisa.bf"
                value={identifier}
                onChange={(e) => setIdentifier(e.target.value)}
                disabled={busy}
              />
              <div>
                <HigTextField
                  label="Mot de passe"
                  type={showPassword ? 'text' : 'password'}
                  autoComplete="current-password"
                  placeholder="Votre mot de passe"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  disabled={busy}
                />
                <div style={{ display: 'flex', justifyContent: 'flex-end', marginTop: 6 }}>
                  <button
                    type="button"
                    className="nrisa-link-btn"
                    onClick={() => setShowPassword((prev) => !prev)}
                  >
                    {showPassword ? 'Masquer' : 'Afficher'}
                  </button>
                </div>
              </div>
            </div>

            {effectiveTurnstileSiteKey && (
              <TurnstileWidget
                siteKey={effectiveTurnstileSiteKey}
                darkMode={darkMode}
                action="admin_login"
                resetKey={turnstileResetKey}
                onTokenChange={(token) => {
                  setTurnstileToken(token);
                  if (token) {
                    setError((prev) =>
                      prev ===
                      'Veuillez compléter la vérification de sécurité anti-bot avant de continuer.'
                        ? null
                        : prev,
                    );
                  }
                }}
                onError={(msg) => setError(msg)}
              />
            )}

            <HigButton type="submit" disabled={busy} style={{ width: '100%' }}>
              <Lock size={16} aria-hidden="true" />
              <span>{busy ? 'Vérification…' : 'Continuer'}</span>
            </HigButton>
          </form>
        ) : (
          <form onSubmit={handleMfaSubmit} className="nrisa-auth-form">
            {challenge.mfaEnrollmentRequired && challenge.manualSecret && (
              <div className="nrisa-card-group" style={{ padding: 16, display: 'grid', gap: 10 }}>
                <div style={{ fontSize: 13, fontWeight: 600 }}>Clé de configuration (TOTP)</div>
                <code className="nrisa-secret-box">{challenge.manualSecret}</code>
                <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                  <HigButton type="button" variant="secondary" onClick={copySecret}>
                    {copiedSecret ? 'Clé copiée' : 'Copier la clé'}
                  </HigButton>
                </div>
                {challenge.otpauthUri && (
                  <p style={{ margin: 0, fontSize: 12, color: 'var(--nrisa-text-secondary)', wordBreak: 'break-all' }}>
                    URI : {challenge.otpauthUri}
                  </p>
                )}
              </div>
            )}

            <div className="nrisa-card-group" style={{ padding: 16 }}>
              <HigTextField
                label="Code d'authentification (6 chiffres)"
                type="text"
                inputMode="numeric"
                autoComplete="one-time-code"
                maxLength={6}
                placeholder="000000"
                value={totpCode}
                onChange={(e) => setTotpCode(e.target.value)}
                disabled={busy}
              />
            </div>

            <div style={{ display: 'grid', gap: 10 }}>
              {effectiveTurnstileSiteKey && (
              <TurnstileWidget
                siteKey={effectiveTurnstileSiteKey}
                darkMode={darkMode}
                action="admin_login"
                resetKey={turnstileResetKey}
                onTokenChange={(token) => {
                  setTurnstileToken(token);
                  if (token) {
                    setError((prev) =>
                      prev ===
                      'Veuillez compléter la vérification de sécurité anti-bot avant de continuer.'
                        ? null
                        : prev,
                    );
                  }
                }}
                onError={(msg) => setError(msg)}
              />
            )}

            <HigButton type="submit" disabled={busy} style={{ width: '100%' }}>
                <KeyRound size={16} aria-hidden="true" />
                <span>
                  {busy
                    ? 'Validation…'
                    : challenge.mfaEnrollmentRequired
                      ? 'Activer la 2FA et se connecter'
                      : 'Valider le code 2FA'}
                </span>
              </HigButton>
              <HigButton
                type="button"
                variant="secondary"
                disabled={busy}
                onClick={() => {
                  setChallenge(null);
                  setTotpCode('');
                  setError(null);
                }}
              >
                Changer de compte
              </HigButton>
            </div>
          </form>
        )}
      </div>
    </div>
  );
}
