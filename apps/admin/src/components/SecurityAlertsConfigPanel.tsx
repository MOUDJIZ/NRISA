import { useCallback, useEffect, useState } from 'react';
import { BellRing, RefreshCw, Send, ShieldCheck, Webhook } from 'lucide-react';
import { AdminApiError, type AdminInternalRole } from '../api/adminAuth';
import type {
  AdminSecurityAlertsClient,
  SecurityAlertChannel,
  SecurityAlertConfigView,
  SecurityAlertDeliveryItem,
  SecurityAlertSeverity,
} from '../api/adminSecurityAlerts';
import { HigButton, HigTextField, StateView } from './HigComponents';

interface SecurityAlertsConfigPanelProps {
  client: AdminSecurityAlertsClient;
  accessToken: string;
  internalRole: AdminInternalRole;
  onSessionExpired: (message: string) => void;
  onRequireReauth: (pendingAction: () => void) => void;
}

const STATUS_LABELS: Record<'sent' | 'failed' | 'throttled', string> = {
  sent: 'Envoyée',
  failed: 'Échec',
  throttled: 'Anti-spam',
};

export function SecurityAlertsConfigPanel({
  client,
  accessToken,
  internalRole,
  onSessionExpired,
  onRequireReauth,
}: SecurityAlertsConfigPanelProps) {
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [testingChannel, setTestingChannel] = useState<SecurityAlertChannel | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);

  const [config, setConfig] = useState<SecurityAlertConfigView | null>(null);
  const [deliveries, setDeliveries] = useState<SecurityAlertDeliveryItem[]>([]);
  const [channelFilter, setChannelFilter] = useState('');

  // Form states
  const [minSeverity, setMinSeverity] = useState<SecurityAlertSeverity>('high');
  const [cooldownSeconds, setCooldownSeconds] = useState('120');
  const [burstThreshold, setBurstThreshold] = useState('5');
  const [burstWindowSeconds, setBurstWindowSeconds] = useState('300');

  const [tgEnabled, setTgEnabled] = useState(false);
  const [tgChatId, setTgChatId] = useState('');
  const [tgBotToken, setTgBotToken] = useState('');

  const [waEnabled, setWaEnabled] = useState(false);
  const [waPhoneNumberId, setWaPhoneNumberId] = useState('');
  const [waRecipientPhone, setWaRecipientPhone] = useState('');
  const [waTemplateName, setWaTemplateName] = useState('');
  const [waAccessToken, setWaAccessToken] = useState('');

  const [whEnabled, setWhEnabled] = useState(false);
  const [whUrl, setWhUrl] = useState('');
  const [whSecret, setWhSecret] = useState('');

  const syncForm = useCallback((cfg: SecurityAlertConfigView) => {
    setConfig(cfg);
    setMinSeverity(cfg.minSeverity);
    setCooldownSeconds(String(cfg.cooldownSeconds));
    setBurstThreshold(String(cfg.burstThreshold));
    setBurstWindowSeconds(String(cfg.burstWindowSeconds));

    setTgEnabled(cfg.telegram.enabled);
    setTgChatId(cfg.telegram.chatId);
    setTgBotToken('');

    setWaEnabled(cfg.whatsapp.enabled);
    setWaPhoneNumberId(cfg.whatsapp.phoneNumberId);
    setWaRecipientPhone(cfg.whatsapp.recipientPhone);
    setWaTemplateName(cfg.whatsapp.templateName);
    setWaAccessToken('');

    setWhEnabled(cfg.webhook.enabled);
    setWhUrl(cfg.webhook.url);
    setWhSecret('');
  }, []);

  const loadAll = useCallback(async () => {
    if (internalRole !== 'super_admin') {
      setLoading(false);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const [cfgRes, delRes] = await Promise.all([
        client.getConfig(accessToken),
        client.listDeliveries(accessToken, {
          ...(channelFilter ? { channel: channelFilter } : {}),
          limit: 20,
          offset: 0,
        }),
      ]);
      syncForm(cfgRes.config);
      setDeliveries(delRes.items);
    } catch (err) {
      if (err instanceof AdminApiError && err.statusCode === 401) {
        onSessionExpired(err.message);
        return;
      }
      setError(
        err instanceof AdminApiError
          ? err.message
          : 'Impossible de charger la configuration des alertes.',
      );
    } finally {
      setLoading(false);
    }
  }, [accessToken, channelFilter, client, internalRole, onSessionExpired, syncForm]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const handleSave = useCallback(async () => {
    setSaving(true);
    setError(null);
    setFeedback(null);
    try {
      const res = await client.updateConfig(accessToken, {
        minSeverity,
        cooldownSeconds: Number(cooldownSeconds) || 120,
        burstThreshold: Number(burstThreshold) || 5,
        burstWindowSeconds: Number(burstWindowSeconds) || 300,
        telegram: {
          enabled: tgEnabled,
          chatId: tgChatId.trim(),
          ...(tgBotToken.trim() ? { botToken: tgBotToken.trim() } : {}),
        },
        whatsapp: {
          enabled: waEnabled,
          phoneNumberId: waPhoneNumberId.trim(),
          recipientPhone: waRecipientPhone.trim(),
          templateName: waTemplateName.trim(),
          ...(waAccessToken.trim() ? { accessToken: waAccessToken.trim() } : {}),
        },
        webhook: {
          enabled: whEnabled,
          url: whUrl.trim(),
          ...(whSecret.trim() ? { secret: whSecret.trim() } : {}),
        },
      });
      syncForm(res.config);
      setFeedback('Configuration des alertes temps réel enregistrée et chiffrée (AES-256-GCM).');
    } catch (err) {
      if (err instanceof AdminApiError && err.statusCode === 401) {
        onSessionExpired(err.message);
        return;
      }
      if (err instanceof AdminApiError && err.code === 'ADMIN_REAUTH_REQUIRED') {
        onRequireReauth(() => {
          void handleSave();
        });
        return;
      }
      setError(
        err instanceof AdminApiError
          ? err.message
          : 'Impossible d’enregistrer la configuration des alertes.',
      );
    } finally {
      setSaving(false);
    }
  }, [
    accessToken,
    burstThreshold,
    burstWindowSeconds,
    client,
    cooldownSeconds,
    minSeverity,
    onRequireReauth,
    onSessionExpired,
    syncForm,
    tgBotToken,
    tgChatId,
    tgEnabled,
    waAccessToken,
    waEnabled,
    waPhoneNumberId,
    waRecipientPhone,
    waTemplateName,
    whEnabled,
    whSecret,
    whUrl,
  ]);

  const handleTest = useCallback(
    async (channel: SecurityAlertChannel) => {
      setTestingChannel(channel);
      setError(null);
      setFeedback(null);
      try {
        const res = await client.testChannel(accessToken, channel);
        setFeedback(res.result.message);
        await loadAll();
      } catch (err) {
        if (err instanceof AdminApiError && err.statusCode === 401) {
          onSessionExpired(err.message);
          return;
        }
        if (err instanceof AdminApiError && err.code === 'ADMIN_REAUTH_REQUIRED') {
          onRequireReauth(() => {
            void handleTest(channel);
          });
          return;
        }
        setError(
          err instanceof AdminApiError
            ? err.message
            : `Échec du test sur le canal ${channel}.`,
        );
      } finally {
        setTestingChannel(null);
      }
    },
    [accessToken, client, loadAll, onRequireReauth, onSessionExpired],
  );

  if (internalRole !== 'super_admin') {
    return (
      <StateView
        title="Accès réservé au super-administrateur"
        description="Seul un super-administrateur peut configurer les canaux d’alertes Telegram, WhatsApp et SOAR."
      />
    );
  }

  if (loading && !config) {
    return (
      <StateView
        title="Chargement des canaux d’alerte…"
        description="Récupération sécurisée de la configuration Telegram, WhatsApp et SOAR."
      />
    );
  }

  return (
    <div style={{ display: 'grid', gap: 16 }}>
      {error && (
        <div role="alert" className="nrisa-alert nrisa-alert-danger">
          {error}
        </div>
      )}
      {feedback && (
        <div role="status" className="nrisa-alert nrisa-alert-success">
          {feedback}
        </div>
      )}

      {/* Politique globale anti-spam & rafales */}
      <div className="nrisa-card-group" style={{ padding: 16, display: 'grid', gap: 12 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <ShieldCheck size={18} />
          <h3 style={{ margin: 0, fontSize: 16 }}>
            Politique de détection 360°, anti-spam et sas DLP
          </h3>
        </div>
        <p style={{ margin: 0, fontSize: 13, color: 'var(--nrisa-text-secondary)' }}>
          Tous les événements critiques (Auth, Admin CSRF/2FA, Paiements/Webhooks, Mobile rooté,
          Lecteur numérique) sont nettoyés (sas DLP) avant envoi. En cas de rafale depuis une même
          IP, la gravité passe automatiquement en <strong>CRITIQUE</strong>.
        </p>

        <div
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))',
            gap: 12,
          }}
        >
          <label style={{ display: 'grid', gap: 4, fontSize: 13 }}>
            <span>Gravité minimale</span>
            <select
              aria-label="Gravité minimale"
              value={minSeverity}
              onChange={(e) => setMinSeverity(e.target.value as SecurityAlertSeverity)}
              className="nrisa-input"
            >
              <option value="critical">Critique uniquement</option>
              <option value="high">Élevée et Critique (recommandé)</option>
              <option value="medium">Moyenne, Élevée et Critique</option>
            </select>
          </label>

          <HigTextField
            id="alert-cooldown"
            label="Cooldown anti-spam (sec)"
            value={cooldownSeconds}
            onChange={(e) => setCooldownSeconds(e.target.value)}
          />
          <HigTextField
            id="alert-burst-threshold"
            label="Seuil de rafale (nb incidents)"
            value={burstThreshold}
            onChange={(e) => setBurstThreshold(e.target.value)}
          />
          <HigTextField
            id="alert-burst-window"
            label="Fenêtre de rafale (sec)"
            value={burstWindowSeconds}
            onChange={(e) => setBurstWindowSeconds(e.target.value)}
          />
        </div>
      </div>

      {/* Telegram Bot */}
      <div className="nrisa-card-group" style={{ padding: 16, display: 'grid', gap: 12 }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <BellRing size={18} />
            <h3 style={{ margin: 0, fontSize: 16 }}>Telegram Bot API (alertes instantanées)</h3>
          </div>
          <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 13 }}>
            <input
              type="checkbox"
              aria-label="Activer Telegram"
              checked={tgEnabled}
              onChange={(e) => setTgEnabled(e.target.checked)}
            />
            <span>Activer Telegram</span>
          </label>
        </div>

        <p style={{ margin: 0, fontSize: 12, color: 'var(--nrisa-text-secondary)' }}>
          1. Créez un bot via <strong>@BotFather</strong> sur Telegram et copiez son jeton. 2.
          Envoyez <code>/start</code> à votre bot et récupérez votre <code>chat_id</code> (via{' '}
          <code>@userinfobot</code>).
        </p>

        <div
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))',
            gap: 12,
          }}
        >
          <HigTextField
            id="tg-chat-id"
            label="Telegram Chat ID"
            placeholder="Ex: 123456789 ou -1001234567890"
            value={tgChatId}
            onChange={(e) => setTgChatId(e.target.value)}
          />
          <HigTextField
            id="tg-bot-token"
            label={
              config?.telegram.hasBotToken
                ? `Jeton Bot Telegram (enregistré : ${config.telegram.botTokenHint})`
                : 'Jeton Bot Telegram (@BotFather)'
            }
            type="password"
            placeholder="Laisser vide pour conserver le jeton chiffré"
            value={tgBotToken}
            onChange={(e) => setTgBotToken(e.target.value)}
          />
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
          <HigButton
            type="button"
            variant="secondary"
            disabled={testingChannel !== null}
            onClick={() => void handleTest('telegram')}
          >
            <Send size={14} />{' '}
            {testingChannel === 'telegram' ? 'Test en cours…' : 'Tester Telegram'}
          </HigButton>
          {config?.telegram.lastTestMessage && (
            <span style={{ fontSize: 12, color: 'var(--nrisa-text-secondary)' }}>
              Dernier test ({config.telegram.lastTestStatus}) : {config.telegram.lastTestMessage}
            </span>
          )}
        </div>
      </div>

      {/* WhatsApp Meta Cloud API */}
      <div className="nrisa-card-group" style={{ padding: 16, display: 'grid', gap: 12 }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <BellRing size={18} />
            <h3 style={{ margin: 0, fontSize: 16 }}>WhatsApp (Meta Cloud API)</h3>
          </div>
          <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 13 }}>
            <input
              type="checkbox"
              aria-label="Activer WhatsApp"
              checked={waEnabled}
              onChange={(e) => setWaEnabled(e.target.checked)}
            />
            <span>Activer WhatsApp</span>
          </label>
        </div>

        <div
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))',
            gap: 12,
          }}
        >
          <HigTextField
            id="wa-phone-id"
            label="Phone Number ID (Meta)"
            placeholder="Ex: 109876543210987"
            value={waPhoneNumberId}
            onChange={(e) => setWaPhoneNumberId(e.target.value)}
          />
          <HigTextField
            id="wa-recipient"
            label="Numéro destinataire (international)"
            placeholder="Ex: 22670000000"
            value={waRecipientPhone}
            onChange={(e) => setWaRecipientPhone(e.target.value)}
          />
          <HigTextField
            id="wa-template"
            label="Modèle approuvé (optionnel)"
            placeholder="Ex: nrisa_security_alert"
            value={waTemplateName}
            onChange={(e) => setWaTemplateName(e.target.value)}
          />
          <HigTextField
            id="wa-access-token"
            label={
              config?.whatsapp.hasAccessToken
                ? `Access Token Meta (enregistré : ${config.whatsapp.accessTokenHint})`
                : 'Access Token Meta Cloud API'
            }
            type="password"
            placeholder="Laisser vide pour conserver le jeton chiffré"
            value={waAccessToken}
            onChange={(e) => setWaAccessToken(e.target.value)}
          />
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
          <HigButton
            type="button"
            variant="secondary"
            disabled={testingChannel !== null}
            onClick={() => void handleTest('whatsapp')}
          >
            <Send size={14} />{' '}
            {testingChannel === 'whatsapp' ? 'Test en cours…' : 'Tester WhatsApp'}
          </HigButton>
          {config?.whatsapp.lastTestMessage && (
            <span style={{ fontSize: 12, color: 'var(--nrisa-text-secondary)' }}>
              Dernier test ({config.whatsapp.lastTestStatus}) : {config.whatsapp.lastTestMessage}
            </span>
          )}
        </div>
      </div>

      {/* Webhook SOAR HMAC */}
      <div className="nrisa-card-group" style={{ padding: 16, display: 'grid', gap: 12 }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <Webhook size={18} />
            <h3 style={{ margin: 0, fontSize: 16 }}>
              Webhook SOAR signé HMAC-SHA256 (prêt pour n8n / Phase 4)
            </h3>
          </div>
          <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 13 }}>
            <input
              type="checkbox"
              aria-label="Activer Webhook SOAR"
              checked={whEnabled}
              onChange={(e) => setWhEnabled(e.target.checked)}
            />
            <span>Activer Webhook SOAR</span>
          </label>
        </div>

        <p style={{ margin: 0, fontSize: 12, color: 'var(--nrisa-text-secondary)' }}>
          Envoie chaque incident qualifié en JSON signé via{' '}
          <code>X-NRISA-Alert-Signature</code> et <code>X-NRISA-Alert-Timestamp</code> vers votre
          orchestrateur n8n (HTTPS public obligatoire, anti-SSRF).
        </p>

        <div
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))',
            gap: 12,
          }}
        >
          <HigTextField
            id="wh-url"
            label="URL HTTPS du Webhook SOAR"
            placeholder="https://n8n.votre-domaine.com/webhook/nrisa-soar"
            value={whUrl}
            onChange={(e) => setWhUrl(e.target.value)}
          />
          <HigTextField
            id="wh-secret"
            label={
              config?.webhook.hasSecret
                ? `Secret HMAC (enregistré : ${config.webhook.secretHint})`
                : 'Secret HMAC-SHA256 (16+ caractères)'
            }
            type="password"
            placeholder="Laisser vide pour conserver le secret chiffré"
            value={whSecret}
            onChange={(e) => setWhSecret(e.target.value)}
          />
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
          <HigButton
            type="button"
            variant="secondary"
            disabled={testingChannel !== null}
            onClick={() => void handleTest('webhook')}
          >
            <Send size={14} />{' '}
            {testingChannel === 'webhook' ? 'Test en cours…' : 'Tester Webhook SOAR'}
          </HigButton>
          {config?.webhook.lastTestMessage && (
            <span style={{ fontSize: 12, color: 'var(--nrisa-text-secondary)' }}>
              Dernier test ({config.webhook.lastTestStatus}) : {config.webhook.lastTestMessage}
            </span>
          )}
        </div>
      </div>

      <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
        <HigButton type="button" disabled={saving} onClick={() => void handleSave()}>
          {saving ? 'Enregistrement…' : 'Enregistrer les canaux d’alerte'}
        </HigButton>
      </div>

      {/* Historique des alertes */}
      <div className="nrisa-card-group" style={{ padding: 16, display: 'grid', gap: 12 }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
          <h3 style={{ margin: 0, fontSize: 16 }}>Historique des alertes expédiées</h3>
          <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
            <select
              aria-label="Filtrer par canal"
              value={channelFilter}
              onChange={(e) => setChannelFilter(e.target.value)}
              className="nrisa-input"
            >
              <option value="">Tous les canaux</option>
              <option value="telegram">Telegram</option>
              <option value="whatsapp">WhatsApp</option>
              <option value="webhook">Webhook SOAR</option>
            </select>
            <HigButton type="button" variant="secondary" onClick={() => void loadAll()}>
              <RefreshCw size={14} /> Actualiser
            </HigButton>
          </div>
        </div>

        {deliveries.length === 0 ? (
          <p style={{ margin: 0, fontSize: 13, color: 'var(--nrisa-text-secondary)' }}>
            Aucune alerte envoyée pour le moment.
          </p>
        ) : (
          <div style={{ overflowX: 'auto' }}>
            <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13 }}>
              <thead>
                <tr style={{ textAlign: 'left', borderBottom: '1px solid var(--nrisa-border)' }}>
                  <th style={{ padding: '8px 6px' }}>Date</th>
                  <th style={{ padding: '8px 6px' }}>Canal</th>
                  <th style={{ padding: '8px 6px' }}>Gravité</th>
                  <th style={{ padding: '8px 6px' }}>Côté</th>
                  <th style={{ padding: '8px 6px' }}>Incident</th>
                  <th style={{ padding: '8px 6px' }}>IP</th>
                  <th style={{ padding: '8px 6px' }}>Statut</th>
                </tr>
              </thead>
              <tbody>
                {deliveries.map((item) => (
                  <tr key={item.id} style={{ borderBottom: '1px solid var(--nrisa-border)' }}>
                    <td style={{ padding: '8px 6px', whiteSpace: 'nowrap' }}>{item.createdAt}</td>
                    <td style={{ padding: '8px 6px', textTransform: 'uppercase' }}>{item.channel}</td>
                    <td style={{ padding: '8px 6px', fontWeight: 600 }}>{item.severity}</td>
                    <td style={{ padding: '8px 6px' }}>{item.surface}</td>
                    <td style={{ padding: '8px 6px' }}>
                      <div>{item.summary}</div>
                      <small style={{ color: 'var(--nrisa-text-secondary)' }}>{item.eventType}</small>
                    </td>
                    <td style={{ padding: '8px 6px' }}>{item.ipAddress || '—'}</td>
                    <td style={{ padding: '8px 6px' }}>
                      {STATUS_LABELS[item.status]}
                      {item.httpStatus ? ` (${item.httpStatus})` : ''}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
