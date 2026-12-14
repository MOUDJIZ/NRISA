import { useEffect, useState, type FormEvent } from 'react';
import { ShieldAlert } from 'lucide-react';
import { AdminApiError, type AdminAuthClient } from '../api/adminAuth';
import { HigButton, HigTextField } from './HigComponents';

interface AdminReauthModalProps {
  authClient: AdminAuthClient;
  accessToken: string;
  onConfirmed: (lastReauthAt: string) => void;
  onCancel: () => void;
}

export function AdminReauthModal({
  authClient,
  accessToken,
  onConfirmed,
  onCancel,
}: AdminReauthModalProps) {
  const [mode, setMode] = useState<'totp' | 'password'>('totp');
  const [totpCode, setTotpCode] = useState('');
  const [password, setPassword] = useState('');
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

    if (mode === 'totp' && !/^\d{6}$/.test(totpCode.trim())) {
      setError('Veuillez saisir un code 2FA à 6 chiffres.');
      return;
    }
    if (mode === 'password' && !password) {
      setError('Veuillez saisir votre mot de passe.');
      return;
    }

    setBusy(true);
    try {
      const res = await authClient.reauth(
        accessToken,
        mode === 'totp' ? { totpCode: totpCode.trim() } : { password },
      );
      onConfirmed(res.lastReauthAt);
    } catch (err) {
      setError(err instanceof AdminApiError ? err.message : 'Confirmation impossible.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div
      className="nrisa-modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-labelledby="reauth-title"
      aria-describedby="reauth-desc"
    >
      <div className="nrisa-modal-sheet">
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 8 }}>
          <ShieldAlert size={20} aria-hidden="true" />
          <h2 id="reauth-title" style={{ margin: 0, fontSize: 20, fontWeight: 700 }}>
            Confirmation de sécurité requise
          </h2>
        </div>
        <p id="reauth-desc" className="nrisa-subtitle" style={{ marginBottom: 16 }}>
          Confirmez votre identité par code 2FA ou mot de passe pour exécuter une action sensible.
        </p>

        <div style={{ display: 'flex', gap: 8, marginBottom: 14 }}>
          <HigButton
            type="button"
            variant={mode === 'totp' ? 'primary' : 'secondary'}
            aria-pressed={mode === 'totp'}
            onClick={() => {
              setMode('totp');
              setError(null);
            }}
          >
            Code 2FA
          </HigButton>
          <HigButton
            type="button"
            variant={mode === 'password' ? 'primary' : 'secondary'}
            aria-pressed={mode === 'password'}
            onClick={() => {
              setMode('password');
              setError(null);
            }}
          >
            Mot de passe
          </HigButton>
        </div>

        {error && (
          <div role="alert" className="nrisa-alert-error">
            {error}
          </div>
        )}

        <form onSubmit={handleSubmit} style={{ display: 'grid', gap: 14 }}>
          {mode === 'totp' ? (
            <HigTextField
              label="Code 2FA (6 chiffres)"
              type="text"
              inputMode="numeric"
              maxLength={6}
              placeholder="000000"
              value={totpCode}
              onChange={(e) => setTotpCode(e.target.value)}
              disabled={busy}
            />
          ) : (
            <HigTextField
              label="Mot de passe administrateur"
              type="password"
              placeholder="Votre mot de passe"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              disabled={busy}
            />
          )}

          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 10 }}>
            <HigButton type="button" variant="secondary" disabled={busy} onClick={onCancel}>
              Annuler
            </HigButton>
            <HigButton type="submit" disabled={busy}>
              {busy ? 'Vérification…' : 'Confirmer'}
            </HigButton>
          </div>
        </form>
      </div>
    </div>
  );
}
