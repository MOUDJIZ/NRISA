import { useCallback, useEffect, useState } from 'react';
import { Download, RefreshCw } from 'lucide-react';
import { AdminApiError, type AdminInternalRole } from '../api/adminAuth';
import type { AdminSecurityClient, SecurityLogsResponse } from '../api/adminSecurity';
import {
  HttpAdminSecurityAlertsClient,
  type AdminSecurityAlertsClient,
} from '../api/adminSecurityAlerts';
import { GroupedList, GroupedRow, HigButton, HigTextField, StateView } from './HigComponents';
import { SecurityAlertsConfigPanel } from './SecurityAlertsConfigPanel';

interface SecurityLogsPanelProps {
  securityClient: AdminSecurityClient;
  securityAlertsClient?: AdminSecurityAlertsClient;
  accessToken: string;
  internalRole: AdminInternalRole;
  onSessionExpired: (message: string) => void;
  onRequireReauth: (pendingAction: () => void) => void;
}

const PAGE_SIZE = 20;

export function SecurityLogsPanel({
  securityClient,
  securityAlertsClient,
  accessToken,
  internalRole,
  onSessionExpired,
  onRequireReauth,
}: SecurityLogsPanelProps) {
  const [activeTab, setActiveTab] = useState<'logs' | 'alerts'>('logs');
  const [resolvedAlertsClient] = useState<AdminSecurityAlertsClient>(
    () => securityAlertsClient ?? new HttpAdminSecurityAlertsClient(),
  );
  const [eventType, setEventType] = useState('');
  const [userIdFilter, setUserIdFilter] = useState('');
  const [offset, setOffset] = useState(0);
  const [loading, setLoading] = useState(true);
  const [exporting, setExporting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [exportSuccess, setExportSuccess] = useState<string | null>(null);
  const [data, setData] = useState<SecurityLogsResponse | null>(null);

  const loadLogs = useCallback(async () => {
    if (internalRole !== 'super_admin') {
      setLoading(false);
      return;
    }

    setLoading(true);
    setError(null);
    try {
      const res = await securityClient.listLogs(accessToken, {
        ...(eventType ? { eventType } : {}),
        ...(userIdFilter.trim() ? { userId: userIdFilter.trim() } : {}),
        limit: PAGE_SIZE,
        offset,
      });
      setData(res);
    } catch (err) {
      if (err instanceof AdminApiError && err.statusCode === 401) {
        onSessionExpired(err.message);
        return;
      }
      setError(
        err instanceof AdminApiError
          ? err.message
          : 'Impossible de charger le journal de sécurité.',
      );
    } finally {
      setLoading(false);
    }
  }, [accessToken, eventType, internalRole, offset, onSessionExpired, securityClient, userIdFilter]);

  useEffect(() => {
    void loadLogs();
  }, [loadLogs]);

  const performExport = useCallback(async () => {
    setExporting(true);
    setError(null);
    setExportSuccess(null);
    try {
      const csv = await securityClient.exportCsv(accessToken, {
        ...(eventType ? { eventType } : {}),
        ...(userIdFilter.trim() ? { userId: userIdFilter.trim() } : {}),
      });
      const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = 'nrisa-security-logs.csv';
      anchor.click();
      URL.revokeObjectURL(url);
      setExportSuccess('Export CSV généré.');
    } catch (err) {
      if (err instanceof AdminApiError && err.statusCode === 401) {
        onSessionExpired(err.message);
        return;
      }
      if (err instanceof AdminApiError && err.code === 'ADMIN_REAUTH_REQUIRED') {
        onRequireReauth(() => {
          void performExport();
        });
        return;
      }
      setError(err instanceof AdminApiError ? err.message : "Échec de l'export.");
    } finally {
      setExporting(false);
    }
  }, [accessToken, eventType, onRequireReauth, onSessionExpired, securityClient, userIdFilter]);

  if (internalRole !== 'super_admin') {
    return (
      <StateView
        title="Accès réservé au super-administrateur"
        description="Seul un compte disposant du rôle super-admin peut consulter et exporter le journal de sécurité."
      />
    );
  }

  return (
    <div style={{ display: 'grid', gap: 16 }}>
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
        <HigButton
          type="button"
          variant={activeTab === 'logs' ? 'primary' : 'secondary'}
          onClick={() => setActiveTab('logs')}
        >
          Journal de sécurité
        </HigButton>
        <HigButton
          type="button"
          variant={activeTab === 'alerts' ? 'primary' : 'secondary'}
          onClick={() => setActiveTab('alerts')}
        >
          Alertes Telegram, WhatsApp & SOAR
        </HigButton>
      </div>

      {activeTab === 'alerts' ? (
        <SecurityAlertsConfigPanel
          client={securityAlertsClient ?? resolvedAlertsClient}
          accessToken={accessToken}
          internalRole={internalRole}
          onSessionExpired={onSessionExpired}
          onRequireReauth={onRequireReauth}
        />
      ) : (
        <>
      {data && (
        <GroupedList title="Activité de sécurité (24 dernières heures)">
          <GroupedRow label="Connexions réussies" value={data.summary24h.loginSuccess} />
          <GroupedRow label="Échecs d'authentification / 2FA" value={data.summary24h.loginFailures} />
          <GroupedRow label="Limitations de débit (429)" value={data.summary24h.rateLimited} />
          <GroupedRow
            label="Alertes réutilisation de jeton"
            value={data.summary24h.tokenReuseAlerts}
          />
          <GroupedRow
            label="Appareils compromis détectés"
            value={data.summary24h.compromisedDevices}
          />
        </GroupedList>
      )}

      <div
        className="nrisa-card-group"
        style={{ padding: 16, display: 'flex', flexWrap: 'wrap', gap: 12, alignItems: 'flex-end' }}
      >
        <div style={{ flex: '1 1 200px', display: 'flex', flexDirection: 'column', gap: 6 }}>
          <label htmlFor="sec-event-filter" style={{ fontSize: 13, fontWeight: 600 }}>
            Type d&apos;événement
          </label>
          <select
            id="sec-event-filter"
            className="nrisa-input"
            value={eventType}
            onChange={(e) => {
              setOffset(0);
              setEventType(e.target.value);
            }}
          >
            <option value="">Tous les événements</option>
            {(data?.eventTypes ?? []).map((type) => (
              <option key={type} value={type}>
                {type}
              </option>
            ))}
          </select>
        </div>

        <div style={{ flex: '1 1 200px' }}>
          <HigTextField
            label="Identifiant utilisateur (ID)"
            placeholder="usr_..."
            value={userIdFilter}
            onChange={(e) => {
              setOffset(0);
              setUserIdFilter(e.target.value);
            }}
          />
        </div>

        <HigButton type="button" variant="secondary" onClick={() => void loadLogs()} disabled={loading}>
          <RefreshCw size={16} aria-hidden="true" />
          <span>Actualiser</span>
        </HigButton>

        <HigButton
          type="button"
          onClick={() => void performExport()}
          disabled={loading || exporting}
        >
          <Download size={16} aria-hidden="true" />
          <span>{exporting ? 'Export…' : 'Exporter CSV'}</span>
        </HigButton>
      </div>

      {error && (
        <div role="alert" className="nrisa-alert-error">
          {error}
        </div>
      )}

      {exportSuccess && (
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
          {exportSuccess}
        </div>
      )}

      {loading ? (
        <StateView
          title="Journal de sécurité"
          description="Chargement des événements de sécurité…"
        />
      ) : !data || data.logs.length === 0 ? (
        <StateView
          title="Aucun événement"
          description="Aucun événement de sécurité ne correspond aux filtres actuels."
        />
      ) : (
        <>
          <GroupedList title={`Événements récents (${data.total})`}>
            {data.logs.map((entry) => (
              <div key={entry.id} className="nrisa-row" style={{ alignItems: 'flex-start' }}>
                <div style={{ display: 'grid', gap: 4 }}>
                  <strong style={{ fontSize: 14 }}>{entry.eventType}</strong>
                  <span style={{ fontSize: 13, color: 'var(--nrisa-text-secondary)' }}>
                    {entry.userEmail ?? entry.userPhone ?? entry.userId ?? 'Anonyme'}
                    {entry.ipAddress ? ` • IP ${entry.ipAddress}` : ''}
                    {entry.deviceInfo ? ` • ${entry.deviceInfo}` : ''}
                  </span>
                </div>
                <span style={{ fontSize: 12, color: 'var(--nrisa-text-secondary)', whiteSpace: 'nowrap' }}>
                  {entry.createdAt}
                </span>
              </div>
            ))}
          </GroupedList>

          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <HigButton
              type="button"
              variant="secondary"
              disabled={offset === 0}
              onClick={() => setOffset((prev) => Math.max(0, prev - PAGE_SIZE))}
            >
              Précédent
            </HigButton>
            <span style={{ fontSize: 13, color: 'var(--nrisa-text-secondary)' }}>
              {offset + 1} – {Math.min(offset + data.logs.length, data.total)} sur {data.total}
            </span>
            <HigButton
              type="button"
              variant="secondary"
              disabled={offset + PAGE_SIZE >= data.total}
              onClick={() => setOffset((prev) => prev + PAGE_SIZE)}
            >
              Suivant
            </HigButton>
          </div>
        </>
      )}
        </>
      )}
    </div>
  );
}
