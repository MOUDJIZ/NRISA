import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  CheckCircle2,
  Copy,
  Mail,
  MessageSquare,
  Send,
  Sparkles,
} from 'lucide-react';
import type { AdminInternalRole } from '../api/adminAuth';
import {
  AdminApiError,
  type AdminOtpProvidersClient,
  type EmailOtpCatalogEntry,
  type EmailOtpProviderCode,
  type OtpChannel,
  type OtpProviderConfigView,
  type RegistrationChannelMode,
  type SmsOtpCatalogEntry,
  type SmsOtpProviderCode,
  type TestOtpDispatchResult,
} from '../api/adminOtpProviders';
import { GroupedList, HigButton, StateView } from './HigComponents';

interface OtpProvidersPanelProps {
  otpProvidersClient: AdminOtpProvidersClient;
  accessToken: string;
  internalRole: AdminInternalRole;
  onSessionExpired: (message: string) => void;
  onRequireReauth: (retryAction: () => void) => void;
}

export function OtpProvidersPanel({
  otpProvidersClient,
  accessToken,
  internalRole,
  onSessionExpired,
  onRequireReauth,
}: OtpProvidersPanelProps) {
  const canManage = internalRole === 'super_admin';

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);

  const [config, setConfig] = useState<OtpProviderConfigView | null>(null);
  const [emailCatalog, setEmailCatalog] = useState<EmailOtpCatalogEntry[]>([]);
  const [smsCatalog, setSmsCatalog] = useState<SmsOtpCatalogEntry[]>([]);
  const [gmailTemplate, setGmailTemplate] = useState('');
  const [copiedScript, setCopiedScript] = useState(false);

  // Formulaire politique globale
  const [registrationChannelMode, setRegistrationChannelMode] =
    useState<RegistrationChannelMode>('both');
  const [defaultChannel, setDefaultChannel] = useState<OtpChannel>('email');

  // Formulaire E-mail
  const [emailEnabled, setEmailEnabled] = useState(true);
  const [emailProvider, setEmailProvider] = useState<EmailOtpProviderCode>('gmail_apps_script');
  const [emailFromName, setEmailFromName] = useState('NRISA');
  const [emailFromAddress, setEmailFromAddress] = useState('');
  const [emailApiUrl, setEmailApiUrl] = useState('');
  const [emailApiKey, setEmailApiKey] = useState('');
  const [clearEmailApiKey, setClearEmailApiKey] = useState(false);

  // Formulaire SMS
  const [smsEnabled, setSmsEnabled] = useState(true);
  const [smsProvider, setSmsProvider] = useState<SmsOtpProviderCode>('mock');
  const [smsSenderId, setSmsSenderId] = useState('NRISA');
  const [smsAccountId, setSmsAccountId] = useState('');
  const [smsApiUrl, setSmsApiUrl] = useState('');
  const [smsApiKey, setSmsApiKey] = useState('');
  const [clearSmsApiKey, setClearSmsApiKey] = useState(false);

  // Tests d'envoi
  const [saving, setSaving] = useState(false);
  const [testEmailDest, setTestEmailDest] = useState('');
  const [testSmsDest, setTestSmsDest] = useState('');
  const [testingChannel, setTestingChannel] = useState<OtpChannel | null>(null);
  const [lastTestResult, setLastTestResult] = useState<TestOtpDispatchResult | null>(null);

  const hydrateForm = useCallback((cfg: OtpProviderConfigView) => {
    setConfig(cfg);
    setRegistrationChannelMode(cfg.registrationChannelMode);
    setDefaultChannel(cfg.defaultChannel);
    setEmailEnabled(cfg.email.enabled);
    setEmailProvider(cfg.email.provider);
    setEmailFromName(cfg.email.fromName);
    setEmailFromAddress(cfg.email.fromAddress);
    setEmailApiUrl(cfg.email.apiUrl);
    setEmailApiKey('');
    setClearEmailApiKey(false);
    setSmsEnabled(cfg.sms.enabled);
    setSmsProvider(cfg.sms.provider);
    setSmsSenderId(cfg.sms.senderId);
    setSmsAccountId(cfg.sms.accountId);
    setSmsApiUrl(cfg.sms.apiUrl);
    setSmsApiKey('');
    setClearSmsApiKey(false);
  }, []);

  const loadConfig = useCallback(async () => {
    if (!canManage) {
      setLoading(false);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const data = await otpProvidersClient.getConfig(accessToken);
      setEmailCatalog(data.emailCatalog);
      setSmsCatalog(data.smsCatalog);
      setGmailTemplate(data.gmailAppsScriptTemplate);
      hydrateForm(data.config);
    } catch (err) {
      if (err instanceof AdminApiError && err.statusCode === 401) {
        onSessionExpired(err.message);
        return;
      }
      setError(
        err instanceof Error ? err.message : 'Impossible de charger la configuration OTP.',
      );
    } finally {
      setLoading(false);
    }
  }, [accessToken, canManage, hydrateForm, onSessionExpired, otpProvidersClient]);

  useEffect(() => {
    void loadConfig();
  }, [loadConfig]);

  const selectedEmailCatalog = useMemo(
    () => emailCatalog.find((e) => e.code === emailProvider),
    [emailCatalog, emailProvider],
  );
  const selectedSmsCatalog = useMemo(
    () => smsCatalog.find((s) => s.code === smsProvider),
    [smsCatalog, smsProvider],
  );

  const handleSave = async () => {
    setSaving(true);
    setError(null);
    setFeedback(null);
    try {
      const updated = await otpProvidersClient.updateConfig(accessToken, {
        registrationChannelMode,
        defaultChannel:
          registrationChannelMode === 'email'
            ? 'email'
            : registrationChannelMode === 'sms'
              ? 'sms'
              : defaultChannel,
        emailEnabled,
        emailProvider,
        emailFromName: emailFromName.trim() || 'NRISA',
        emailFromAddress: emailFromAddress.trim() || undefined,
        emailApiUrl: emailApiUrl.trim() || undefined,
        emailApiKey: emailApiKey.trim() || undefined,
        clearEmailApiKey: clearEmailApiKey || undefined,
        smsEnabled,
        smsProvider,
        smsSenderId: smsSenderId.trim() || 'NRISA',
        smsAccountId: smsAccountId.trim() || undefined,
        smsApiUrl: smsApiUrl.trim() || undefined,
        smsApiKey: smsApiKey.trim() || undefined,
        clearSmsApiKey: clearSmsApiKey || undefined,
      });
      hydrateForm(updated);
      setFeedback('Configuration des codes OTP (E-mail & SMS) enregistrée et chiffrée avec succès.');
    } catch (err) {
      if (err instanceof AdminApiError) {
        if (err.statusCode === 401) {
          onSessionExpired(err.message);
          return;
        }
        if (err.code === 'ADMIN_REAUTH_REQUIRED') {
          onRequireReauth(() => void handleSave());
          return;
        }
      }
      setError(err instanceof Error ? err.message : 'Erreur lors de la sauvegarde.');
    } finally {
      setSaving(false);
    }
  };

  const handleTestDispatch = async (channel: OtpChannel) => {
    const dest = channel === 'email' ? testEmailDest.trim() : testSmsDest.trim();
    if (!dest) {
      setError(
        channel === 'email'
          ? 'Saisissez une adresse e-mail de destination pour le test.'
          : 'Saisissez un numéro de téléphone de destination pour le test.',
      );
      return;
    }

    setTestingChannel(channel);
    setError(null);
    setFeedback(null);
    setLastTestResult(null);
    try {
      const result = await otpProvidersClient.testDispatch(accessToken, channel, dest);
      setLastTestResult(result);
      if (result.ok) {
        setFeedback(result.message);
      } else {
        setError(result.message);
      }
      await loadConfig();
    } catch (err) {
      if (err instanceof AdminApiError) {
        if (err.statusCode === 401) {
          onSessionExpired(err.message);
          return;
        }
        if (err.code === 'ADMIN_REAUTH_REQUIRED') {
          onRequireReauth(() => void handleTestDispatch(channel));
          return;
        }
      }
      setError(err instanceof Error ? err.message : "Erreur lors du test d'envoi OTP.");
    } finally {
      setTestingChannel(null);
    }
  };

  const handleCopyGmailScript = async () => {
    try {
      await navigator.clipboard.writeText(gmailTemplate);
      setCopiedScript(true);
      setTimeout(() => setCopiedScript(false), 2500);
    } catch {
      setCopiedScript(false);
    }
  };

  if (!canManage) {
    return (
      <StateView
        title="Accès réservé au Super-admin"
        description="La configuration des fournisseurs E-mail et SMS pour les codes OTP d'inscription est réservée au Super-admin."
      />
    );
  }

  if (loading) {
    return (
      <StateView
        title="Chargement des paramètres OTP…"
        description="Récupération de la configuration E-mail et SMS."
      />
    );
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-5)' }}>
      <div>
        <h2 style={{ margin: 0, fontSize: 'var(--font-title-2)' }}>
          Codes OTP d’inscription (E-mail & SMS)
        </h2>
        <p style={{ margin: '4px 0 0', color: 'var(--color-text-secondary)', fontSize: 14 }}>
          Configurez comment les utilisateurs reçoivent leur code à 6 chiffres avant d’activer leur
          compte. Les clés API et secrets sont chiffrés AES-256-GCM en base.
        </p>
      </div>

      {error && (
        <div
          role="alert"
          style={{
            padding: '12px 14px',
            borderRadius: 'var(--radius-sm)',
            background: 'rgba(215, 0, 21, 0.1)',
            border: '1px solid rgba(215, 0, 21, 0.3)',
            color: 'var(--color-danger)',
            fontSize: 14,
            fontWeight: 500,
          }}
        >
          {error}
        </div>
      )}

      {feedback && (
        <div
          role="status"
          style={{
            padding: '12px 14px',
            borderRadius: 'var(--radius-sm)',
            background: 'rgba(29, 122, 54, 0.1)',
            border: '1px solid rgba(29, 122, 54, 0.3)',
            color: 'var(--color-success)',
            fontSize: 14,
            fontWeight: 500,
            display: 'flex',
            alignItems: 'center',
            gap: 8,
          }}
        >
          <CheckCircle2 size={18} />
          <span>{feedback}</span>
        </div>
      )}

      {/* 1. Politique d'inscription */}
      <GroupedList title="1. Choix du canal d'inscription (application mobile & web)">
        <div style={{ padding: '16px', display: 'flex', flexDirection: 'column', gap: 14 }}>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))', gap: 14 }}>
            <label style={{ display: 'flex', flexDirection: 'column', gap: 6, fontSize: 14 }}>
              <span style={{ fontWeight: 600 }}>Mode proposé aux nouveaux utilisateurs</span>
              <select
                aria-label="Mode de canal d'inscription"
                value={registrationChannelMode}
                onChange={(e) => {
                  const next = e.target.value as RegistrationChannelMode;
                  setRegistrationChannelMode(next);
                  if (next === 'email') {
                    setDefaultChannel('email');
                    setEmailEnabled(true);
                  } else if (next === 'sms') {
                    setDefaultChannel('sms');
                    setSmsEnabled(true);
                  }
                }}
                style={{
                  padding: '10px 12px',
                  borderRadius: 'var(--radius-sm)',
                  border: '1px solid var(--color-separator)',
                  background: 'var(--color-surface)',
                  color: 'var(--color-text-primary)',
                }}
              >
                <option value="email">E-mail uniquement (le plus simple & 100 % gratuit)</option>
                <option value="both">E-mail ou SMS au choix de l’utilisateur</option>
                <option value="sms">SMS uniquement</option>
              </select>
            </label>

            {registrationChannelMode === 'both' && (
              <label style={{ display: 'flex', flexDirection: 'column', gap: 6, fontSize: 14 }}>
                <span style={{ fontWeight: 600 }}>Canal présélectionné par défaut</span>
                <select
                  aria-label="Canal par défaut"
                  value={defaultChannel}
                  onChange={(e) => setDefaultChannel(e.target.value as OtpChannel)}
                  style={{
                    padding: '10px 12px',
                    borderRadius: 'var(--radius-sm)',
                    border: '1px solid var(--color-separator)',
                    background: 'var(--color-surface)',
                    color: 'var(--color-text-primary)',
                  }}
                >
                  <option value="email">E-mail (recommandé)</option>
                  <option value="sms">SMS</option>
                </select>
              </label>
            )}
          </div>
          <p style={{ margin: 0, fontSize: 13, color: 'var(--color-text-secondary)' }}>
            L’application Flutter lit automatiquement ce réglage via <code>/v1/meta</code> pour
            afficher soit le champ E-mail uniquement, soit le sélecteur E-mail / SMS.
          </p>
        </div>
      </GroupedList>

      {/* 2. Configuration E-mail OTP */}
      <GroupedList title="2. Fournisseur E-mail OTP (Gmail gratuit, Brevo, Resend ou HTTP)">
        <div style={{ padding: '16px', display: 'flex', flexDirection: 'column', gap: 14 }}>
          <label style={{ display: 'flex', alignItems: 'center', gap: 10, fontSize: 14 }}>
            <input
              type="checkbox"
              checked={emailEnabled}
              onChange={(e) => setEmailEnabled(e.target.checked)}
            />
            <Mail size={16} />
            <span style={{ fontWeight: 600 }}>Activer l’envoi des codes OTP par e-mail</span>
          </label>

          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))', gap: 14 }}>
            <label style={{ display: 'flex', flexDirection: 'column', gap: 6, fontSize: 14 }}>
              <span style={{ fontWeight: 600 }}>Fournisseur E-mail</span>
              <select
                aria-label="Fournisseur E-mail OTP"
                value={emailProvider}
                onChange={(e) => {
                  const code = e.target.value as EmailOtpProviderCode;
                  setEmailProvider(code);
                  const entry = emailCatalog.find((item) => item.code === code);
                  if (entry?.defaultApiUrl) {
                    setEmailApiUrl(entry.defaultApiUrl);
                  }
                }}
                style={{
                  padding: '10px 12px',
                  borderRadius: 'var(--radius-sm)',
                  border: '1px solid var(--color-separator)',
                  background: 'var(--color-surface)',
                  color: 'var(--color-text-primary)',
                }}
              >
                {emailCatalog.map((entry) => (
                  <option key={entry.code} value={entry.code}>
                    {entry.name}
                    {entry.recommended ? ' ★ Recommandé' : ''}
                  </option>
                ))}
              </select>
            </label>

            <label style={{ display: 'flex', flexDirection: 'column', gap: 6, fontSize: 14 }}>
              <span style={{ fontWeight: 600 }}>Nom de l’expéditeur</span>
              <input
                type="text"
                value={emailFromName}
                onChange={(e) => setEmailFromName(e.target.value)}
                placeholder="NRISA"
                style={{
                  padding: '10px 12px',
                  borderRadius: 'var(--radius-sm)',
                  border: '1px solid var(--color-separator)',
                  background: 'var(--color-surface)',
                  color: 'var(--color-text-primary)',
                }}
              />
            </label>
          </div>

          {selectedEmailCatalog && (
            <div
              style={{
                padding: '10px 12px',
                borderRadius: 'var(--radius-sm)',
                background: 'var(--color-bg-secondary)',
                fontSize: 13,
                color: 'var(--color-text-secondary)',
                display: 'flex',
                alignItems: 'flex-start',
                gap: 8,
              }}
            >
              <Sparkles size={16} style={{ flexShrink: 0, marginTop: 2, color: 'var(--color-accent)' }} />
              <span>{selectedEmailCatalog.description}</span>
            </div>
          )}

          {emailProvider !== 'mock' && (
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))', gap: 14 }}>
              {(selectedEmailCatalog?.requiresFromAddress || emailProvider === 'custom_http') && (
                <label style={{ display: 'flex', flexDirection: 'column', gap: 6, fontSize: 14 }}>
                  <span style={{ fontWeight: 600 }}>Adresse e-mail expéditrice</span>
                  <input
                    type="email"
                    value={emailFromAddress}
                    onChange={(e) => setEmailFromAddress(e.target.value)}
                    placeholder="noreply@nrisa.bf"
                    style={{
                      padding: '10px 12px',
                      borderRadius: 'var(--radius-sm)',
                      border: '1px solid var(--color-separator)',
                      background: 'var(--color-surface)',
                      color: 'var(--color-text-primary)',
                    }}
                  />
                </label>
              )}

              <label style={{ display: 'flex', flexDirection: 'column', gap: 6, fontSize: 14 }}>
                <span style={{ fontWeight: 600 }}>
                  {emailProvider === 'gmail_apps_script'
                    ? 'URL Web App Google Apps Script (HTTPS)'
                    : 'URL API E-mail (HTTPS)'}
                </span>
                <input
                  type="url"
                  value={emailApiUrl}
                  onChange={(e) => setEmailApiUrl(e.target.value)}
                  placeholder={
                    emailProvider === 'gmail_apps_script'
                      ? 'https://script.google.com/macros/s/.../exec'
                      : selectedEmailCatalog?.defaultApiUrl || 'https://...'
                  }
                  style={{
                    padding: '10px 12px',
                    borderRadius: 'var(--radius-sm)',
                    border: '1px solid var(--color-separator)',
                    background: 'var(--color-surface)',
                    color: 'var(--color-text-primary)',
                  }}
                />
              </label>

              <label style={{ display: 'flex', flexDirection: 'column', gap: 6, fontSize: 14 }}>
                <span style={{ fontWeight: 600 }}>
                  {selectedEmailCatalog?.apiKeyLabel || 'Clé API / Secret E-mail'}
                  {config?.email.hasApiKey && config.email.apiKeyHint ? (
                    <span style={{ fontWeight: 400, color: 'var(--color-text-secondary)' }}>
                      {' '}
                      (actuelle : {config.email.apiKeyHint})
                    </span>
                  ) : null}
                </span>
                <input
                  type="password"
                  autoComplete="new-password"
                  value={emailApiKey}
                  onChange={(e) => {
                    setEmailApiKey(e.target.value);
                    if (e.target.value) setClearEmailApiKey(false);
                  }}
                  placeholder={
                    config?.email.hasApiKey
                      ? 'Laisser vide pour conserver le secret actuel'
                      : 'Collez votre clé API ou secret partagé'
                  }
                  style={{
                    padding: '10px 12px',
                    borderRadius: 'var(--radius-sm)',
                    border: '1px solid var(--color-separator)',
                    background: 'var(--color-surface)',
                    color: 'var(--color-text-primary)',
                  }}
                />
              </label>
            </div>
          )}

          {config?.email.hasApiKey && (
            <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13 }}>
              <input
                type="checkbox"
                checked={clearEmailApiKey}
                onChange={(e) => setClearEmailApiKey(e.target.checked)}
              />
              <span>Effacer le secret E-mail enregistré</span>
            </label>
          )}

          {emailProvider === 'gmail_apps_script' && gmailTemplate && (
            <div
              style={{
                padding: 14,
                borderRadius: 'var(--radius-sm)',
                background: 'var(--color-bg-secondary)',
                border: '1px solid var(--color-separator)',
                display: 'flex',
                flexDirection: 'column',
                gap: 8,
              }}
            >
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10 }}>
                <strong style={{ fontSize: 13 }}>
                  Mise en place Gmail en 3 étapes (100 % gratuit, sans carte bancaire)
                </strong>
                <HigButton
                  variant="secondary"
                  onClick={() => void handleCopyGmailScript()}
                >
                  <Copy size={14} />
                  <span>{copiedScript ? 'Script copié !' : 'Copier le script Gmail'}</span>
                </HigButton>
              </div>
              <ol style={{ margin: 0, paddingLeft: 18, fontSize: 13, color: 'var(--color-text-secondary)' }}>
                <li>
                  Ouvrez <strong>script.google.com</strong> avec votre compte Gmail et collez le
                  script ci-dessous (remplacez <code>EXPECTED_SECRET</code> par votre mot secret).
                </li>
                <li>
                  Cliquez sur <strong>Déployer → Nouveau déploiement → Application Web</strong> (accès
                  : <em>Tout le monde</em>) puis copiez l’URL <code>https://script.google.com/macros/s/.../exec</code>.
                </li>
                <li>
                  Collez l’URL et le même mot secret dans les champs ci-dessus, enregistrez, puis
                  cliquez sur <strong>Envoyer un e-mail de test</strong>.
                </li>
              </ol>
              <pre
                style={{
                  margin: 0,
                  padding: 10,
                  borderRadius: 8,
                  background: 'var(--color-surface)',
                  fontSize: 12,
                  overflowX: 'auto',
                  border: '1px solid var(--color-separator)',
                }}
              >
                <code>{gmailTemplate}</code>
              </pre>
            </div>
          )}
        </div>
      </GroupedList>

      {/* 3. Configuration SMS OTP */}
      <GroupedList title="3. Fournisseur SMS OTP (Twilio, Infobip, Orange SMS, Africa's Talking ou HTTP)">
        <div style={{ padding: '16px', display: 'flex', flexDirection: 'column', gap: 14 }}>
          <label style={{ display: 'flex', alignItems: 'center', gap: 10, fontSize: 14 }}>
            <input
              type="checkbox"
              checked={smsEnabled}
              onChange={(e) => setSmsEnabled(e.target.checked)}
            />
            <MessageSquare size={16} />
            <span style={{ fontWeight: 600 }}>Activer l’envoi des codes OTP par SMS</span>
          </label>

          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))', gap: 14 }}>
            <label style={{ display: 'flex', flexDirection: 'column', gap: 6, fontSize: 14 }}>
              <span style={{ fontWeight: 600 }}>Fournisseur SMS</span>
              <select
                aria-label="Fournisseur SMS OTP"
                value={smsProvider}
                onChange={(e) => {
                  const code = e.target.value as SmsOtpProviderCode;
                  setSmsProvider(code);
                  const entry = smsCatalog.find((item) => item.code === code);
                  if (entry?.defaultApiUrl) {
                    setSmsApiUrl(entry.defaultApiUrl);
                  }
                }}
                style={{
                  padding: '10px 12px',
                  borderRadius: 'var(--radius-sm)',
                  border: '1px solid var(--color-separator)',
                  background: 'var(--color-surface)',
                  color: 'var(--color-text-primary)',
                }}
              >
                {smsCatalog.map((entry) => (
                  <option key={entry.code} value={entry.code}>
                    {entry.name}
                  </option>
                ))}
              </select>
            </label>

            <label style={{ display: 'flex', flexDirection: 'column', gap: 6, fontSize: 14 }}>
              <span style={{ fontWeight: 600 }}>Nom expéditeur / Numéro SMS (Sender ID)</span>
              <input
                type="text"
                value={smsSenderId}
                onChange={(e) => setSmsSenderId(e.target.value)}
                placeholder="NRISA ou +1..."
                style={{
                  padding: '10px 12px',
                  borderRadius: 'var(--radius-sm)',
                  border: '1px solid var(--color-separator)',
                  background: 'var(--color-surface)',
                  color: 'var(--color-text-primary)',
                }}
              />
            </label>
          </div>

          {selectedSmsCatalog && (
            <p style={{ margin: 0, fontSize: 13, color: 'var(--color-text-secondary)' }}>
              {selectedSmsCatalog.description}
            </p>
          )}

          {smsProvider !== 'mock' && (
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))', gap: 14 }}>
              {selectedSmsCatalog?.requiresAccountId && (
                <label style={{ display: 'flex', flexDirection: 'column', gap: 6, fontSize: 14 }}>
                  <span style={{ fontWeight: 600 }}>
                    {selectedSmsCatalog.accountIdLabel || 'Identifiant compte'}
                  </span>
                  <input
                    type="text"
                    value={smsAccountId}
                    onChange={(e) => setSmsAccountId(e.target.value)}
                    placeholder="Ex. ACxxxxxxxxxxxxxxxx"
                    style={{
                      padding: '10px 12px',
                      borderRadius: 'var(--radius-sm)',
                      border: '1px solid var(--color-separator)',
                      background: 'var(--color-surface)',
                      color: 'var(--color-text-primary)',
                    }}
                  />
                </label>
              )}

              {(selectedSmsCatalog?.requiresApiUrl || smsApiUrl) && (
                <label style={{ display: 'flex', flexDirection: 'column', gap: 6, fontSize: 14 }}>
                  <span style={{ fontWeight: 600 }}>URL API SMS (HTTPS)</span>
                  <input
                    type="url"
                    value={smsApiUrl}
                    onChange={(e) => setSmsApiUrl(e.target.value)}
                    placeholder={selectedSmsCatalog?.defaultApiUrl || 'https://...'}
                    style={{
                      padding: '10px 12px',
                      borderRadius: 'var(--radius-sm)',
                      border: '1px solid var(--color-separator)',
                      background: 'var(--color-surface)',
                      color: 'var(--color-text-primary)',
                    }}
                  />
                </label>
              )}

              <label style={{ display: 'flex', flexDirection: 'column', gap: 6, fontSize: 14 }}>
                <span style={{ fontWeight: 600 }}>
                  {selectedSmsCatalog?.apiKeyLabel || 'Clé API / Auth Token SMS'}
                  {config?.sms.hasApiKey && config.sms.apiKeyHint ? (
                    <span style={{ fontWeight: 400, color: 'var(--color-text-secondary)' }}>
                      {' '}
                      (actuelle : {config.sms.apiKeyHint})
                    </span>
                  ) : null}
                </span>
                <input
                  type="password"
                  autoComplete="new-password"
                  value={smsApiKey}
                  onChange={(e) => {
                    setSmsApiKey(e.target.value);
                    if (e.target.value) setClearSmsApiKey(false);
                  }}
                  placeholder={
                    config?.sms.hasApiKey
                      ? 'Laisser vide pour conserver le secret actuel'
                      : 'Collez votre Auth Token ou clé API SMS'
                  }
                  style={{
                    padding: '10px 12px',
                    borderRadius: 'var(--radius-sm)',
                    border: '1px solid var(--color-separator)',
                    background: 'var(--color-surface)',
                    color: 'var(--color-text-primary)',
                  }}
                />
              </label>
            </div>
          )}

          {config?.sms.hasApiKey && (
            <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13 }}>
              <input
                type="checkbox"
                checked={clearSmsApiKey}
                onChange={(e) => setClearSmsApiKey(e.target.checked)}
              />
              <span>Effacer la clé API SMS enregistrée</span>
            </label>
          )}
        </div>
      </GroupedList>

      <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap' }}>
        <HigButton variant="primary" disabled={saving} onClick={() => void handleSave()}>
          {saving ? 'Enregistrement…' : 'Enregistrer la configuration OTP'}
        </HigButton>
      </div>

      {/* 4. Tests d'envoi réels */}
      <GroupedList title="4. Tester l’envoi d’un code OTP à 6 chiffres">
        <div style={{ padding: '16px', display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(280px, 1fr))', gap: 16 }}>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            <strong style={{ fontSize: 14 }}>Test E-mail OTP</strong>
            <input
              type="email"
              aria-label="Adresse e-mail de test"
              value={testEmailDest}
              onChange={(e) => setTestEmailDest(e.target.value)}
              placeholder="votre.nom@gmail.com"
              style={{
                padding: '10px 12px',
                borderRadius: 'var(--radius-sm)',
                border: '1px solid var(--color-separator)',
                background: 'var(--color-surface)',
                color: 'var(--color-text-primary)',
              }}
            />
            <HigButton
              variant="secondary"
              disabled={testingChannel !== null}
              onClick={() => void handleTestDispatch('email')}
            >
              <Send size={14} />
              <span>
                {testingChannel === 'email' ? 'Envoi en cours…' : 'Envoyer un e-mail de test'}
              </span>
            </HigButton>
            {config?.email.lastTestMessage && (
              <span style={{ fontSize: 12, color: 'var(--color-text-secondary)' }}>
                Dernier test : {config.email.lastTestStatus} — {config.email.lastTestMessage}
              </span>
            )}
          </div>

          <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            <strong style={{ fontSize: 14 }}>Test SMS OTP</strong>
            <input
              type="tel"
              aria-label="Numéro SMS de test"
              value={testSmsDest}
              onChange={(e) => setTestSmsDest(e.target.value)}
              placeholder="+226 70 00 00 00"
              style={{
                padding: '10px 12px',
                borderRadius: 'var(--radius-sm)',
                border: '1px solid var(--color-separator)',
                background: 'var(--color-surface)',
                color: 'var(--color-text-primary)',
              }}
            />
            <HigButton
              variant="secondary"
              disabled={testingChannel !== null}
              onClick={() => void handleTestDispatch('sms')}
            >
              <Send size={14} />
              <span>
                {testingChannel === 'sms' ? 'Envoi en cours…' : 'Envoyer un SMS de test'}
              </span>
            </HigButton>
            {config?.sms.lastTestMessage && (
              <span style={{ fontSize: 12, color: 'var(--color-text-secondary)' }}>
                Dernier test : {config.sms.lastTestStatus} — {config.sms.lastTestMessage}
              </span>
            )}
          </div>
        </div>
        {lastTestResult && (
          <div
            style={{
              padding: '0 16px 14px',
              fontSize: 13,
              color: lastTestResult.ok ? 'var(--color-success)' : 'var(--color-danger)',
            }}
          >
            Résultat ({lastTestResult.channel} / {lastTestResult.provider}) :{' '}
            {lastTestResult.message}
          </div>
        )}
      </GroupedList>
    </div>
  );
}
