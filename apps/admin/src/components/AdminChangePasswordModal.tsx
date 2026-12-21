import { useEffect, useState, type FormEvent } from 'react';
import { KeyRound } from 'lucide-react';
import { AdminApiError, type AdminAuthClient } from '../api/adminAuth';
import { HigButton, HigTextField } from './HigComponents';

interface AdminChangePasswordModalProps {
  authClient: AdminAuthClient;
  accessToken: string;
  totpEnabled: boolean;
  onSuccess: (result: { revokedOtherSessions: number; lastReauthAt: string }) => void;
  onCancel: () => void;
}

export function AdminChangePasswordModal({
  authClient,
  accessToken,
  totpEnabled,
  onSuccess,
  onCancel,
}: AdminChangePasswordModalProps) {
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [totpCode, setTotpCode] = useState('');
  const [showPasswords, setShowPasswords] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !busy) {
        onCancel();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [busy, onCancel]);

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    setError(null);

    if (!currentPassword) {
      setError('Veuillez saisir votre mot de passe actuel.');
      return;
    }
    if (newPassword.length < 12) {
      setError('Le nouveau mot de passe doit contenir au moins 12 caractères.');
      return;
    }
    if (newPassword !== confirmPassword) {
      setError('La confirmation ne correspond pas au nouveau mot de passe.');
      return;
    }
    if (currentPassword === newPassword) {
      setError('Le nouveau mot de passe doit être différent du mot de passe actuel.');
      return;
    }
    if (totpEnabled && !/^\d{6}$/.test(totpCode.trim())) {
      setError('Veuillez saisir le code 2FA à 6 chiffres de votre application.');
      return;
    }
    if (!authClient.changePassword) {
      setError('Modification du mot de passe indisponible dans ce contexte.');
      return;
    }

    setBusy(true);
    try {
      const res = await authClient.changePassword(accessToken, {
        currentPassword,
        newPassword,
        ...(totpEnabled ? { totpCode: totpCode.trim() } : {}),
      });
      onSuccess({
        revokedOtherSessions: res.revokedOtherSessions,
        lastReauthAt: res.lastReauthAt,
      });
    } catch (err) {
      setError(
        err instanceof AdminApiError
          ? err.message
          : 'Impossible de modifier le mot de passe pour le moment.',
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <div
      className="nrisa-modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-labelledby="change-password-title"
      aria-describedby="change-password-desc"
    >
      <div className="nrisa-modal-sheet">
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 8 }}>
          <KeyRound size={20} aria-hidden="true" />
          <h2 id="change-password-title" style={{ margin: 0, fontSize: 20, fontWeight: 700 }}>
            Changer mon mot de passe
          </h2>
        </div>
        <p id="change-password-desc" className="nrisa-subtitle" style={{ marginBottom: 16 }}>
          Utilisez au moins 12 caractères (majuscules, minuscules, chiffres et symbole). Toutes vos
          autres sessions administrateur actives seront déconnectées automatiquement.
        </p>

        {error && (
          <div role="alert" className="nrisa-alert-error">
            {error}
          </div>
        )}

        <form onSubmit={handleSubmit} style={{ display: 'grid', gap: 12 }}>
          <HigTextField
            label="Mot de passe actuel"
            type={showPasswords ? 'text' : 'password'}
            autoComplete="current-password"
            placeholder="Votre mot de passe actuel"
            value={currentPassword}
            onChange={(e) => setCurrentPassword(e.target.value)}
            disabled={busy}
          />
          <HigTextField
            label="Nouveau mot de passe (12 caractères min.)"
            type={showPasswords ? 'text' : 'password'}
            autoComplete="new-password"
            placeholder="Ex. phrase secrète longue + chiffres + symbole"
            value={newPassword}
            onChange={(e) => setNewPassword(e.target.value)}
            disabled={busy}
          />
          <HigTextField
            label="Confirmer le nouveau mot de passe"
            type={showPasswords ? 'text' : 'password'}
            autoComplete="new-password"
            placeholder="Répétez le nouveau mot de passe"
            value={confirmPassword}
            onChange={(e) => setConfirmPassword(e.target.value)}
            disabled={busy}
          />

          <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13 }}>
            <input
              type="checkbox"
              checked={showPasswords}
              onChange={(e) => setShowPasswords(e.target.checked)}
              disabled={busy}
            />
            <span>Afficher les mots de passe</span>
          </label>

          {totpEnabled && (
            <HigTextField
              label="Code 2FA actuel (6 chiffres)"
              type="text"
              inputMode="numeric"
              maxLength={6}
              placeholder="000000"
              value={totpCode}
              onChange={(e) => setTotpCode(e.target.value)}
              disabled={busy}
            />
          )}

          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 10, marginTop: 4 }}>
            <HigButton type="button" variant="secondary" disabled={busy} onClick={onCancel}>
              Annuler
            </HigButton>
            <HigButton type="submit" disabled={busy}>
              {busy ? 'Mise à jour…' : 'Enregistrer le mot de passe'}
            </HigButton>
          </div>
        </form>
      </div>
    </div>
  );
}
