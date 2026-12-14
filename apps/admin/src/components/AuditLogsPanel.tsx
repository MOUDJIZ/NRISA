import { useCallback, useEffect, useState } from 'react';
import { Download, RefreshCw } from 'lucide-react';
import { AdminApiError, type AdminInternalRole } from '../api/adminAuth';
import type { AdminAuditLogsClient, AuditLogsResponse } from '../api/adminAuditLogs';
import { GroupedList, GroupedRow, HigButton, HigTextField, StateView } from './HigComponents';

interface AuditLogsPanelProps {
  auditLogsClient: AdminAuditLogsClient;
  accessToken: string;
  internalRole: AdminInternalRole;
  onSessionExpired: (message: string) => void;
  onRequireReauth: (pendingAction: () => void) => void;
}

const PAGE_SIZE = 20;

const ACTION_LABELS: Record<string, string> = {
  admin_2fa_enabled: 'Activation 2FA administrateur',
  role_request_attachment_viewed: 'Consultation pièce KYC chiffrée',
  role_request_approved: 'Validation demande vendeur/livreur',
  role_request_rejected: 'Refus demande vendeur/livreur',
  role_request_suspended: 'Suspension accès vendeur/livreur',
  setting_updated: 'Modification de paramètre',
  setting_reset_to_default: 'Réinitialisation de paramètre',
  setting_rolled_back: 'Retour en arrière paramètre',
  security_logs_exported: 'Export journal de sécurité',
  audit_logs_exported: 'Export journal actions admin',
};

export function AuditLogsPanel({
  auditLogsClient,
  accessToken,
  internalRole,
  onSessionExpired,
  onRequireReauth,
}: AuditLogsPanelProps) {
  const [actionFilter, setActionFilter] = useState('');
  const [targetTypeFilter, setTargetTypeFilter] = useState('');
  const [adminIdFilter, setAdminIdFilter] = useState('');
  const [offset, setOffset] = useState(0);
  const [loading, setLoading] = useState(true);
  const [exporting, setExporting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [exportSuccess, setExportSuccess] = useState<string | null>(null);
  const [data, setData] = useState<AuditLogsResponse | null>(null);

  const loadLogs = useCallback(async () => {
    if (internalRole !== 'super_admin') {
      setLoading(false);
      return;
    }

    setLoading(true);
    setError(null);
    try {
      const res = await auditLogsClient.listLogs(accessToken, {
        ...(actionFilter ? { action: actionFilter } : {}),
        ...(targetTypeFilter ? { targetType: targetTypeFilter } : {}),
        ...(adminIdFilter.trim() ? { adminId: adminIdFilter.trim() } : {}),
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
          : "Impossible de charger le journal des actions administrateur.",
      );
    } finally {
      setLoading(false);
    }
  }, [
    accessToken,
    actionFilter,
    adminIdFilter,
    auditLogsClient,
    internalRole,
    offset,
    onSessionExpired,
    targetTypeFilter,
  ]);

  useEffect(() => {
    void loadLogs();
  }, [loadLogs]);

  const performExport = useCallback(async () => {
    setExporting(true);
    setError(null);
    setExportSuccess(null);
    try {
      const csv = await auditLogsClient.exportCsv(accessToken, {
        ...(actionFilter ? { action: actionFilter } : {}),
        ...(targetTypeFilter ? { targetType: targetTypeFilter } : {}),
        ...(adminIdFilter.trim() ? { adminId: adminIdFilter.trim() } : {}),
      });
      const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = 'nrisa-admin-audit-logs.csv';
      anchor.click();
      URL.revokeObjectURL(url);
      setExportSuccess('Export CSV du journal admin généré.');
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
  }, [
    accessToken,
    actionFilter,
    adminIdFilter,
    auditLogsClient,
    onRequireReauth,
    onSessionExpired,
    targetTypeFilter,
  ]);

  if (internalRole !== 'super_admin') {
    return (
      <StateView
        title="Accès réservé au super-administrateur"
        description="Seul un compte disposant du rôle super-admin peut consulter et exporter le journal des actions administrateur."
      />
    );
  }

  return (
    <div style={{ display: 'grid', gap: 16 }}>
      {data && (
        <GroupedList title="Actions administratives (24 dernières heures)">
          <GroupedRow label="Total des actions enregistrées" value={data.summary24h.totalActions} />
          <GroupedRow
            label="Décisions demandes vendeur / livreur"
            value={data.summary24h.roleRequestActions}
          />
          <GroupedRow
            label="Consultations pièces KYC chiffrées"
            value={data.summary24h.kycAttachmentViews}
          />
          <GroupedRow label="Modifications de paramètres" value={data.summary24h.settingChanges} />
          <GroupedRow label="Exports de journaux" value={data.summary24h.exports} />
        </GroupedList>
      )}

      <div
        className="nrisa-card-group"
        style={{ padding: 16, display: 'flex', flexWrap: 'wrap', gap: 12, alignItems: 'flex-end' }}
      >
        <div style={{ flex: '1 1 180px', display: 'flex', flexDirection: 'column', gap: 6 }}>
          <label htmlFor="audit-action-filter" style={{ fontSize: 13, fontWeight: 600 }}>
            Action
          </label>
          <select
            id="audit-action-filter"
            className="nrisa-input"
            value={actionFilter}
            onChange={(e) => {
              setOffset(0);
              setActionFilter(e.target.value);
            }}
          >
            <option value="">Toutes les actions</option>
            {(data?.actions ?? []).map((act) => (
              <option key={act} value={act}>
                {ACTION_LABELS[act] ?? act}
              </option>
            ))}
          </select>
        </div>

        <div style={{ flex: '1 1 160px', display: 'flex', flexDirection: 'column', gap: 6 }}>
          <label htmlFor="audit-target-filter" style={{ fontSize: 13, fontWeight: 600 }}>
            Type de cible
          </label>
          <select
            id="audit-target-filter"
            className="nrisa-input"
            value={targetTypeFilter}
            onChange={(e) => {
              setOffset(0);
              setTargetTypeFilter(e.target.value);
            }}
          >
            <option value="">Toutes les cibles</option>
            {(data?.targetTypes ?? []).map((t) => (
              <option key={t} value={t}>
                {t}
              </option>
            ))}
          </select>
        </div>

        <div style={{ flex: '1 1 180px' }}>
          <HigTextField
            label="Identifiant admin (ID)"
            placeholder="adm_..."
            value={adminIdFilter}
            onChange={(e) => {
              setOffset(0);
              setAdminIdFilter(e.target.value);
            }}
          />
        </div>

        <HigButton
          type="button"
          variant="secondary"
          onClick={() => void loadLogs()}
          disabled={loading}
        >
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
          title="Journal des actions admin"
          description="Chargement de l'historique d'audit…"
        />
      ) : !data || data.logs.length === 0 ? (
        <StateView
          title="Aucune action enregistrée"
          description="Aucune action administrateur ne correspond aux filtres actuels."
        />
      ) : (
        <>
          <GroupedList title={`Journal d'audit (${data.total})`}>
            {data.logs.map((entry) => (
              <div key={entry.id} className="nrisa-row" style={{ alignItems: 'flex-start' }}>
                <div style={{ display: 'grid', gap: 4 }}>
                  <strong style={{ fontSize: 14 }}>
                    {ACTION_LABELS[entry.action] ?? entry.action}
                  </strong>
                  <span style={{ fontSize: 13, color: 'var(--nrisa-text-secondary)' }}>
                    {entry.adminFullName ?? entry.adminEmail ?? entry.adminId}
                    {entry.adminInternalRole ? ` (${entry.adminInternalRole})` : ''}
                    {` • Cible : ${entry.targetType} / ${entry.targetId}`}
                  </span>
                  {Object.keys(entry.details).length > 0 && (
                    <span style={{ fontSize: 12, color: 'var(--nrisa-text-secondary)' }}>
                      {JSON.stringify(entry.details)}
                    </span>
                  )}
                </div>
                <span
                  style={{ fontSize: 12, color: 'var(--nrisa-text-secondary)', whiteSpace: 'nowrap' }}
                >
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
    </div>
  );
}
