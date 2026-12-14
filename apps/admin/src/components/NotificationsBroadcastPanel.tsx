import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { RefreshCw, Send } from 'lucide-react';
import { AdminApiError, type AdminInternalRole } from '../api/adminAuth';
import type {
  AdminAudiencePreviewResponse,
  AdminBroadcastChannel,
  AdminBroadcastGroup,
  AdminCampaignsListResponse,
  AdminNotificationsClient,
} from '../api/adminNotifications';
import { GroupedList, GroupedRow, HigButton, HigTextField, StateView } from './HigComponents';

interface NotificationsBroadcastPanelProps {
  notificationsClient: AdminNotificationsClient;
  accessToken: string;
  internalRole: AdminInternalRole;
  onSessionExpired: (message: string) => void;
  onRequireReauth: (pendingAction: () => void) => void;
}

const GROUP_LABELS: Record<AdminBroadcastGroup, string> = {
  all: 'Tous les utilisateurs',
  clients: 'Clients',
  sellers: 'Vendeurs',
  couriers: 'Livreurs',
  subscribers: 'Abonnés actifs',
  country: 'Utilisateurs par pays',
};

const CHANNEL_LABELS: Record<AdminBroadcastChannel, string> = {
  push: 'Notification push',
  in_app: 'In-app uniquement',
  sms: 'SMS + notification',
};

export function NotificationsBroadcastPanel({
  notificationsClient,
  accessToken,
  internalRole,
  onSessionExpired,
  onRequireReauth,
}: NotificationsBroadcastPanelProps) {
  const canBroadcast = internalRole === 'super_admin' || internalRole === 'moderator';

  const [targetGroup, setTargetGroup] = useState<AdminBroadcastGroup>('all');
  const [countryCode, setCountryCode] = useState('');
  const [channel, setChannel] = useState<AdminBroadcastChannel>('push');
  const [title, setTitle] = useState('');
  const [body, setBody] = useState('');

  const [audience, setAudience] = useState<AdminAudiencePreviewResponse | null>(null);
  const [campaignsData, setCampaignsData] = useState<AdminCampaignsListResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const loadCampaigns = useCallback(async () => {
    if (!canBroadcast) {
      setLoading(false);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const res = await notificationsClient.listCampaigns(accessToken, { limit: 30 });
      setCampaignsData(res);
    } catch (err) {
      if (err instanceof AdminApiError && err.statusCode === 401) {
        onSessionExpired(err.message);
        return;
      }
      setError(
        err instanceof AdminApiError ? err.message : 'Impossible de charger les campagnes.',
      );
    } finally {
      setLoading(false);
    }
  }, [accessToken, canBroadcast, notificationsClient, onSessionExpired]);

  const loadAudiencePreview = useCallback(async () => {
    if (!canBroadcast) return;
    const cleanCountry = countryCode.trim().toUpperCase();
    if (targetGroup === 'country' && cleanCountry.length !== 2) {
      setAudience(null);
      return;
    }
    if (cleanCountry && cleanCountry.length !== 2) {
      return;
    }
    try {
      const res = await notificationsClient.previewAudience(accessToken, {
        targetGroup,
        ...(cleanCountry ? { countryCode: cleanCountry } : {}),
      });
      setAudience(res);
    } catch {
      setAudience(null);
    }
  }, [accessToken, canBroadcast, countryCode, notificationsClient, targetGroup]);

  useEffect(() => {
    void loadCampaigns();
  }, [loadCampaigns]);

  useEffect(() => {
    void loadAudiencePreview();
  }, [loadAudiencePreview]);

  const performSend = useCallback(async () => {
    const cleanTitle = title.trim();
    const cleanBody = body.trim();
    const cleanCountry = countryCode.trim().toUpperCase();

    if (cleanTitle.length < 3 || cleanBody.length < 5) {
      setError('Veuillez saisir un titre (3+ caractères) et un message (5+ caractères).');
      return;
    }
    if (targetGroup === 'country' && !/^[A-Z]{2}$/.test(cleanCountry)) {
      setError('Veuillez saisir un code pays ISO à 2 lettres (ex. BF).');
      return;
    }

    setSending(true);
    setError(null);
    setNotice(null);
    try {
      const res = await notificationsClient.sendBroadcast(accessToken, {
        title: cleanTitle,
        body: cleanBody,
        channel,
        targetGroup,
        ...(cleanCountry ? { countryCode: cleanCountry } : {}),
      });
      setNotice(
        `Campagne « ${res.campaign.title} » envoyée à ${res.campaign.recipientsCount} destinataire${res.campaign.recipientsCount > 1 ? 's' : ''}${res.campaign.smsSentCount > 0 ? ` (${res.campaign.smsSentCount} SMS)` : ''}.`,
      );
      setTitle('');
      setBody('');
      await loadCampaigns();
    } catch (err) {
      if (err instanceof AdminApiError && err.statusCode === 401) {
        onSessionExpired(err.message);
        return;
      }
      if (err instanceof AdminApiError && err.code === 'ADMIN_REAUTH_REQUIRED') {
        onRequireReauth(() => {
          void performSend();
        });
        return;
      }
      setError(err instanceof AdminApiError ? err.message : 'Échec de l’envoi de la campagne.');
    } finally {
      setSending(false);
    }
  }, [
    accessToken,
    body,
    channel,
    countryCode,
    loadCampaigns,
    notificationsClient,
    onRequireReauth,
    onSessionExpired,
    targetGroup,
    title,
  ]);

  function handleSubmit(event: FormEvent) {
    event.preventDefault();
    void performSend();
  }

  if (!canBroadcast) {
    return (
      <StateView
        title="Accès réservé Super-admin et Modérateur"
        description="Votre rôle interne ne permet pas d'envoyer des notifications groupées aux utilisateurs."
      />
    );
  }

  return (
    <div style={{ display: 'grid', gap: 16 }}>
      {campaignsData && (
        <GroupedList title="Synthèse des campagnes envoyées">
          <GroupedRow label="Campagnes envoyées" value={campaignsData.summary.totalCampaigns} />
          <GroupedRow
            label="Notifications délivrées"
            value={campaignsData.summary.totalRecipientsReached}
          />
          <GroupedRow label="SMS envoyés" value={campaignsData.summary.totalSmsSent} />
        </GroupedList>
      )}

      <form
        className="nrisa-card-group"
        style={{ padding: 16, display: 'grid', gap: 12 }}
        onSubmit={handleSubmit}
      >
        <strong style={{ fontSize: 15 }}>Envoyer une notification à tous ou à un groupe</strong>

        <div
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fit, minmax(190px, 1fr))',
            gap: 12,
          }}
        >
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            <label htmlFor="broadcast-group-select" style={{ fontSize: 13, fontWeight: 600 }}>
              Groupe cible
            </label>
            <select
              id="broadcast-group-select"
              className="nrisa-input"
              value={targetGroup}
              onChange={(e) => setTargetGroup(e.target.value as AdminBroadcastGroup)}
            >
              <option value="all">Tous les utilisateurs</option>
              <option value="clients">Clients</option>
              <option value="sellers">Vendeurs</option>
              <option value="couriers">Livreurs</option>
              <option value="subscribers">Abonnés actifs</option>
              <option value="country">Utilisateurs par pays</option>
            </select>
          </div>

          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            <label htmlFor="broadcast-channel-select" style={{ fontSize: 13, fontWeight: 600 }}>
              Canal d&apos;envoi
            </label>
            <select
              id="broadcast-channel-select"
              className="nrisa-input"
              value={channel}
              onChange={(e) => setChannel(e.target.value as AdminBroadcastChannel)}
            >
              <option value="push">Notification push</option>
              <option value="in_app">In-app uniquement</option>
              <option value="sms">SMS + notification</option>
            </select>
          </div>

          <HigTextField
            label={targetGroup === 'country' ? 'Code pays ISO (obligatoire)' : 'Filtre pays ISO (optionnel)'}
            placeholder="BF"
            value={countryCode}
            onChange={(e) => setCountryCode(e.target.value)}
          />
        </div>

        {audience && (
          <div style={{ fontSize: 13, color: 'var(--nrisa-accent)', fontWeight: 600 }}>
            Audience estimée : {audience.recipientsCount} destinataire
            {audience.recipientsCount > 1 ? 's' : ''} actif
            {audience.recipientsCount > 1 ? 's' : ''} ({audience.withPhoneCount} joignable
            {audience.withPhoneCount > 1 ? 's' : ''} par SMS)
          </div>
        )}

        <HigTextField
          label="Titre de la notification"
          placeholder="Ex. Nouveaux documents disponibles cette semaine"
          value={title}
          onChange={(e) => setTitle(e.target.value)}
        />

        <HigTextField
          label="Message"
          placeholder="Rédigez le contenu clair et concis du message envoyé aux utilisateurs…"
          value={body}
          onChange={(e) => setBody(e.target.value)}
        />

        <div>
          <HigButton type="submit" disabled={sending}>
            <Send size={15} aria-hidden="true" />
            <span>{sending ? 'Envoi en cours…' : 'Envoyer la campagne'}</span>
          </HigButton>
        </div>
      </form>

      {error && (
        <div role="alert" className="nrisa-alert-error">
          {error}
        </div>
      )}

      {notice && (
        <div
          style={{
            padding: '10px 14px',
            borderRadius: 'var(--nrisa-radius-sm)',
            background: 'color-mix(in srgb, var(--nrisa-success) 14%, transparent)',
            color: 'var(--nrisa-success)',
            fontSize: 14,
            fontWeight: 500,
          }}
        >
          {notice}
        </div>
      )}

      <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
        <HigButton
          type="button"
          variant="secondary"
          disabled={loading}
          onClick={() => void loadCampaigns()}
        >
          <RefreshCw size={15} aria-hidden="true" />
          <span>Actualiser l&apos;historique</span>
        </HigButton>
      </div>

      {loading ? (
        <StateView title="Campagnes" description="Chargement de l'historique des envois…" />
      ) : !campaignsData || campaignsData.campaigns.length === 0 ? (
        <StateView
          title="Aucune campagne envoyée"
          description="Utilisez le formulaire ci-dessus pour notifier tous les utilisateurs ou un groupe précis."
        />
      ) : (
        <GroupedList title={`Historique des campagnes (${campaignsData.total})`}>
          {campaignsData.campaigns.map((cmp) => (
            <div
              key={cmp.id}
              className="nrisa-row"
              style={{ alignItems: 'flex-start', flexWrap: 'wrap', gap: 12 }}
            >
              <div style={{ display: 'grid', gap: 4, flex: '1 1 300px' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                  <strong style={{ fontSize: 15 }}>{cmp.title}</strong>
                  <span className="nrisa-role-badge">
                    {GROUP_LABELS[cmp.targetGroup]}
                    {cmp.targetCountry ? ` (${cmp.targetCountry})` : ''}
                  </span>
                  <span
                    className="nrisa-role-badge"
                    style={{
                      background: 'var(--nrisa-bg-secondary)',
                      color: 'var(--nrisa-text-primary)',
                    }}
                  >
                    {CHANNEL_LABELS[cmp.channel]}
                  </span>
                </div>
                <span style={{ fontSize: 13 }}>{cmp.body}</span>
                <span style={{ fontSize: 12, color: 'var(--nrisa-text-secondary)' }}>
                  {cmp.recipientsCount} destinataire{cmp.recipientsCount > 1 ? 's' : ''}
                  {cmp.smsSentCount > 0 ? ` · ${cmp.smsSentCount} SMS` : ''} · Par{' '}
                  {cmp.createdBy.fullName}
                </span>
              </div>
              <span style={{ fontSize: 12, color: 'var(--nrisa-text-secondary)' }}>
                {cmp.createdAt}
              </span>
            </div>
          ))}
        </GroupedList>
      )}
    </div>
  );
}
