import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { RefreshCw } from 'lucide-react';
import { AdminApiError, type AdminInternalRole } from '../api/adminAuth';
import {
  HttpAdminDisputesClient,
  type AdminDisputesClient,
} from '../api/adminDisputes';
import type {
  AdminContentReportItem,
  AdminReportsClient,
  AdminReportsResponse,
  ReportCategory,
  ReportStatus,
} from '../api/adminReports';
import { DisputesSectionView } from './DisputesSectionView';
import { GroupedList, GroupedRow, HigButton, HigTextField, StateView } from './HigComponents';

interface ContentReportsPanelProps {
  reportsClient: AdminReportsClient;
  disputesClient?: AdminDisputesClient;
  accessToken: string;
  internalRole: AdminInternalRole;
  onSessionExpired: (message: string) => void;
  onRequireReauth: (pendingAction: () => void) => void;
}

const STATUS_LABELS: Record<ReportStatus, string> = {
  open: 'Ouvert',
  in_review: 'En examen',
  resolved: 'Résolu',
  dismissed: 'Classé sans suite',
};

const CATEGORY_LABELS: Record<ReportCategory, string> = {
  copyright: "Droits d'auteur / plagiat",
  illegal_content: 'Contenu illicite',
  misleading: 'Informations trompeuses',
  inappropriate: 'Contenu inapproprié',
  spam: 'Spam',
  other: 'Autre',
};

type DecisionKind = 'resolve_withdraw' | 'resolve_keep' | 'dismiss';

export function ContentReportsPanel({
  reportsClient,
  disputesClient: customDisputesClient,
  accessToken,
  internalRole,
  onSessionExpired,
  onRequireReauth,
}: ContentReportsPanelProps) {
  const [disputesClient] = useState<AdminDisputesClient>(
    () => customDisputesClient ?? new HttpAdminDisputesClient(),
  );
  const [activeTab, setActiveTab] = useState<'reports' | 'disputes'>('reports');
  const canResolve = internalRole === 'super_admin' || internalRole === 'moderator';

  const [statusFilter, setStatusFilter] = useState<ReportStatus | ''>('');
  const [categoryFilter, setCategoryFilter] = useState<ReportCategory | ''>('');
  const [searchText, setSearchText] = useState('');
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [data, setData] = useState<AdminReportsResponse | null>(null);

  const [decisionModal, setDecisionModal] = useState<{
    report: AdminContentReportItem;
    kind: DecisionKind;
  } | null>(null);
  const [decisionNote, setDecisionNote] = useState('');
  const [decisionError, setDecisionError] = useState<string | null>(null);

  const loadReports = useCallback(async () => {
    if (!canResolve) {
      setLoading(false);
      return;
    }

    setLoading(true);
    setError(null);
    try {
      const res = await reportsClient.list(accessToken, {
        ...(statusFilter ? { status: statusFilter } : {}),
        ...(categoryFilter ? { category: categoryFilter } : {}),
        ...(searchText.trim() ? { q: searchText.trim() } : {}),
      });
      setData(res);
    } catch (err) {
      if (err instanceof AdminApiError && err.statusCode === 401) {
        onSessionExpired(err.message);
        return;
      }
      setError(
        err instanceof AdminApiError ? err.message : 'Impossible de charger les signalements.',
      );
    } finally {
      setLoading(false);
    }
  }, [accessToken, canResolve, categoryFilter, onSessionExpired, reportsClient, searchText, statusFilter]);

  useEffect(() => {
    void loadReports();
  }, [loadReports]);

  const runDecision = useCallback(
    async (reportId: string, action: () => Promise<unknown>, retryFactory: () => void) => {
      setBusyId(reportId);
      setError(null);
      try {
        await action();
        await loadReports();
      } catch (err) {
        if (err instanceof AdminApiError && err.statusCode === 401) {
          onSessionExpired(err.message);
          return;
        }
        if (err instanceof AdminApiError && err.code === 'ADMIN_REAUTH_REQUIRED') {
          onRequireReauth(retryFactory);
          return;
        }
        setError(err instanceof AdminApiError ? err.message : 'Action impossible.');
      } finally {
        setBusyId(null);
      }
    },
    [loadReports, onRequireReauth, onSessionExpired],
  );

  function handleDecisionSubmit(event: FormEvent) {
    event.preventDefault();
    if (!decisionModal) return;

    const cleanNote = decisionNote.trim();
    if (cleanNote.length < 5) {
      setDecisionError('Veuillez saisir une note de décision d’au moins 5 caractères.');
      return;
    }

    const { report, kind } = decisionModal;
    setDecisionModal(null);
    setDecisionNote('');
    setDecisionError(null);

    const exec = () => {
      if (kind === 'dismiss') {
        return reportsClient.dismiss(accessToken, report.id, cleanNote);
      }
      return reportsClient.resolve(accessToken, report.id, {
        note: cleanNote,
        withdrawDocument: kind === 'resolve_withdraw',
      });
    };

    const retry = () => {
      void runDecision(report.id, exec, retry);
    };

    void runDecision(report.id, exec, retry);
  }

  if (!canResolve) {
    return (
      <StateView
        title="Accès réservé à la modération"
        description="Seuls les rôles Super-admin et Modérateur peuvent traiter les signalements de contenu et retirer un document."
      />
    );
  }

  return (
    <div style={{ display: 'grid', gap: 18 }}>
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }} role="tablist" aria-label="Vues signalements et litiges">
        <HigButton
          type="button"
          variant={activeTab === 'reports' ? 'primary' : 'secondary'}
          role="tab"
          aria-selected={activeTab === 'reports'}
          onClick={() => setActiveTab('reports')}
        >
          Signalements de contenu
        </HigButton>
        <HigButton
          type="button"
          variant={activeTab === 'disputes' ? 'primary' : 'secondary'}
          role="tab"
          aria-selected={activeTab === 'disputes'}
          onClick={() => setActiveTab('disputes')}
        >
          Litiges commandes &amp; livraisons
        </HigButton>
      </div>

      {activeTab === 'disputes' ? (
        <DisputesSectionView
          disputesClient={disputesClient}
          accessToken={accessToken}
          onSessionExpired={onSessionExpired}
          onRequireReauth={onRequireReauth}
        />
      ) : (
        <>
      <GroupedList title="File des signalements de contenu">
        <GroupedRow label="Ouverts" value={String(data?.countsByStatus.open ?? 0)} />
        <GroupedRow label="En examen" value={String(data?.countsByStatus.in_review ?? 0)} />
        <GroupedRow label="Résolus" value={String(data?.countsByStatus.resolved ?? 0)} />
        <GroupedRow label="Classés sans suite" value={String(data?.countsByStatus.dismissed ?? 0)} />
      </GroupedList>

      <div
        style={{
          display: 'flex',
          flexWrap: 'wrap',
          gap: 10,
          alignItems: 'center',
          justifyContent: 'space-between',
        }}
      >
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10, alignItems: 'center' }}>
          <select
            aria-label="Filtrer les signalements par statut"
            className="nrisa-input"
            style={{ width: 'auto', minWidth: 160 }}
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value as ReportStatus | '')}
          >
            <option value="">Tous les statuts</option>
            <option value="open">Ouverts</option>
            <option value="in_review">En examen</option>
            <option value="resolved">Résolus</option>
            <option value="dismissed">Classés sans suite</option>
          </select>

          <select
            aria-label="Filtrer par catégorie de signalement"
            className="nrisa-input"
            style={{ width: 'auto', minWidth: 180 }}
            value={categoryFilter}
            onChange={(e) => setCategoryFilter(e.target.value as ReportCategory | '')}
          >
            <option value="">Toutes les catégories</option>
            <option value="copyright">Droits d&apos;auteur / plagiat</option>
            <option value="illegal_content">Contenu illicite</option>
            <option value="misleading">Informations trompeuses</option>
            <option value="inappropriate">Contenu inapproprié</option>
            <option value="spam">Spam</option>
            <option value="other">Autre</option>
          </select>

          <input
            aria-label="Rechercher un signalement"
            className="nrisa-input"
            style={{ width: 220 }}
            placeholder="Document, motif ou auteur…"
            value={searchText}
            onChange={(e) => setSearchText(e.target.value)}
          />
        </div>

        <HigButton
          type="button"
          variant="secondary"
          disabled={loading}
          onClick={() => void loadReports()}
        >
          <RefreshCw size={15} aria-hidden="true" />
          <span>Actualiser</span>
        </HigButton>
      </div>

      {error && (
        <div role="alert" className="nrisa-alert-error">
          {error}
        </div>
      )}

      {loading ? (
        <StateView
          title="Chargement des signalements…"
          description="Récupération des signalements de contenu en cours."
        />
      ) : !data || data.reports.length === 0 ? (
        <StateView
          title="Aucun signalement"
          description="Aucun signalement de contenu ne correspond aux filtres sélectionnés."
        />
      ) : (
        <div style={{ display: 'grid', gap: 12 }}>
          {data.reports.map((report) => {
            const isBusy = busyId === report.id;
            const isOpen = report.status === 'open' || report.status === 'in_review';

            return (
              <div
                key={report.id}
                style={{
                  background: 'var(--nrisa-surface)',
                  borderRadius: 'var(--nrisa-radius-md)',
                  border: '1px solid var(--nrisa-separator)',
                  padding: 16,
                }}
              >
                <div
                  style={{
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'flex-start',
                    gap: 12,
                    flexWrap: 'wrap',
                  }}
                >
                  <div>
                    <div style={{ fontSize: 16, fontWeight: 700 }}>{report.document.title}</div>
                    <div style={{ fontSize: 13, color: 'var(--nrisa-text-secondary)', marginTop: 2 }}>
                      Vendeur : {report.document.sellerName} · Signalé par : {report.reporter.fullName}
                      {report.reporter.email ? ` (${report.reporter.email})` : ''}
                    </div>
                  </div>
                  <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
                    <span className="nrisa-badge">
                      {CATEGORY_LABELS[report.category] ?? report.category}
                    </span>
                    <span className="nrisa-badge">{STATUS_LABELS[report.status]}</span>
                  </div>
                </div>

                <div
                  style={{
                    marginTop: 10,
                    fontSize: 13,
                    color: 'var(--nrisa-text-secondary)',
                    display: 'grid',
                    gap: 4,
                  }}
                >
                  <div>
                    <strong style={{ color: 'var(--nrisa-text-primary)' }}>Motif :</strong>{' '}
                    {report.reason}
                  </div>
                  {report.details && (
                    <div>
                      <strong style={{ color: 'var(--nrisa-text-primary)' }}>Précisions :</strong>{' '}
                      {report.details}
                    </div>
                  )}
                  <div>
                    <strong style={{ color: 'var(--nrisa-text-primary)' }}>Statut du document :</strong>{' '}
                    {report.document.validationStatus === 'withdrawn' ? 'Retiré du catalogue' : report.document.validationStatus}
                  </div>
                  {report.resolutionNote && (
                    <div>
                      <strong style={{ color: 'var(--nrisa-text-primary)' }}>Décision :</strong>{' '}
                      {report.resolutionNote}
                      {report.resolvedBy ? ` — ${report.resolvedBy.fullName}` : ''}
                    </div>
                  )}
                </div>

                {isOpen && (
                  <div style={{ marginTop: 12, display: 'flex', flexWrap: 'wrap', gap: 8 }}>
                    {report.document.validationStatus !== 'withdrawn' && (
                      <HigButton
                        type="button"
                        disabled={isBusy}
                        onClick={() => {
                          setDecisionNote('');
                          setDecisionError(null);
                          setDecisionModal({ report, kind: 'resolve_withdraw' });
                        }}
                      >
                        Retirer le document et résoudre
                      </HigButton>
                    )}

                    <HigButton
                      type="button"
                      variant="secondary"
                      disabled={isBusy}
                      onClick={() => {
                        setDecisionNote('');
                        setDecisionError(null);
                        setDecisionModal({ report, kind: 'resolve_keep' });
                      }}
                    >
                      Résoudre sans retrait
                    </HigButton>

                    <HigButton
                      type="button"
                      variant="secondary"
                      disabled={isBusy}
                      onClick={() => {
                        setDecisionNote('');
                        setDecisionError(null);
                        setDecisionModal({ report, kind: 'dismiss' });
                      }}
                    >
                      Classer sans suite
                    </HigButton>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}

      {decisionModal && (
        <div
          className="nrisa-modal-backdrop"
          role="dialog"
          aria-modal="true"
          aria-labelledby="report-decision-title"
        >
          <div className="nrisa-modal-sheet">
            <h2 id="report-decision-title" style={{ margin: '0 0 8px', fontSize: 20, fontWeight: 700 }}>
              {decisionModal.kind === 'resolve_withdraw'
                ? 'Retirer le document et résoudre'
                : decisionModal.kind === 'resolve_keep'
                  ? 'Résoudre le signalement'
                  : 'Classer le signalement sans suite'}
            </h2>
            <p className="nrisa-subtitle" style={{ marginBottom: 14 }}>
              Document concerné : « {decisionModal.report.document.title} ».
            </p>
            {decisionError && (
              <div role="alert" className="nrisa-alert-error">
                {decisionError}
              </div>
            )}
            <form onSubmit={handleDecisionSubmit} style={{ display: 'grid', gap: 14 }}>
              <HigTextField
                label="Note de décision obligatoire"
                placeholder="Ex. Contrefaçon confirmée — retrait immédiat du document"
                value={decisionNote}
                onChange={(e) => setDecisionNote(e.target.value)}
              />
              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 10 }}>
                <HigButton
                  type="button"
                  variant="secondary"
                  onClick={() => setDecisionModal(null)}
                >
                  Annuler
                </HigButton>
                <HigButton type="submit">Confirmer la décision</HigButton>
              </div>
            </form>
          </div>
        </div>
      )}
        </>
      )}
    </div>
  );
}
