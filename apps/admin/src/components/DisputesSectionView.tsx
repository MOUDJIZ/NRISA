import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { Clock, Gavel, MessageSquarePlus, RefreshCw } from 'lucide-react';
import { AdminApiError } from '../api/adminAuth';
import type {
  AdminDisputeDetailResponse,
  AdminDisputeItem,
  AdminDisputeOutcome,
  AdminDisputesClient,
  AdminDisputesListResponse,
  AdminDisputeStatus,
} from '../api/adminDisputes';
import { GroupedList, GroupedRow, HigButton, HigTextField, StateView } from './HigComponents';

interface DisputesSectionViewProps {
  disputesClient: AdminDisputesClient;
  accessToken: string;
  onSessionExpired: (message: string) => void;
  onRequireReauth: (pendingAction: () => void) => void;
}

const DISPUTE_STATUS_LABELS: Record<AdminDisputeStatus, string> = {
  open: 'Ouvert',
  in_review: 'En examen',
  resolved: 'Résolu',
  dismissed: 'Classé sans suite',
};

const DISPUTE_CATEGORY_LABELS: Record<string, string> = {
  client_absent: 'Client absent',
  damaged_document: 'Document endommagé',
  wrong_document: 'Mauvais document',
  never_received: 'Non reçu',
  courier_issue: 'Incident livreur',
  other: 'Autre',
};

const OUTCOME_LABELS: Record<string, string> = {
  refund_buyer_full: 'Remboursement intégral acheteur',
  refund_buyer_partial: 'Remboursement partiel acheteur',
  release_to_seller: 'Maintien / règlement vendeur',
  dismissed: 'Classé sans suite',
};

export function DisputesSectionView({
  disputesClient,
  accessToken,
  onSessionExpired,
  onRequireReauth,
}: DisputesSectionViewProps) {
  const [statusFilter, setStatusFilter] = useState<AdminDisputeStatus | ''>('');
  const [categoryFilter, setCategoryFilter] = useState('');
  const [searchText, setSearchText] = useState('');
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [data, setData] = useState<AdminDisputesListResponse | null>(null);

  const [detailData, setDetailData] = useState<AdminDisputeDetailResponse | null>(null);
  const [newNoteText, setNewNoteText] = useState('');

  const [decideTarget, setDecideTarget] = useState<AdminDisputeItem | null>(null);
  const [outcome, setOutcome] = useState<AdminDisputeOutcome>('refund_buyer_full');
  const [partialAmount, setPartialAmount] = useState('');
  const [decisionNote, setDecisionNote] = useState('');
  const [decisionError, setDecisionError] = useState<string | null>(null);

  const loadDisputes = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await disputesClient.list(accessToken, {
        scope: 'order',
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
      setError(err instanceof AdminApiError ? err.message : 'Impossible de charger les litiges.');
    } finally {
      setLoading(false);
    }
  }, [accessToken, categoryFilter, disputesClient, onSessionExpired, searchText, statusFilter]);

  useEffect(() => {
    void loadDisputes();
  }, [loadDisputes]);

  const loadDetail = useCallback(
    async (disputeId: string) => {
      setBusyId(disputeId);
      setError(null);
      try {
        const res = await disputesClient.getDetail(accessToken, disputeId);
        setDetailData(res);
      } catch (err) {
        if (err instanceof AdminApiError && err.statusCode === 401) {
          onSessionExpired(err.message);
          return;
        }
        setError(
          err instanceof AdminApiError ? err.message : 'Impossible de charger l’historique du litige.',
        );
      } finally {
        setBusyId(null);
      }
    },
    [accessToken, disputesClient, onSessionExpired],
  );

  const handleMarkInReview = useCallback(
    async (dispute: AdminDisputeItem) => {
      setBusyId(dispute.id);
      setError(null);
      setNotice(null);
      try {
        await disputesClient.markInReview(
          accessToken,
          dispute.id,
          'Dossier pris en charge par la modération',
        );
        setNotice(`Litige ${dispute.id} passé en examen.`);
        await loadDisputes();
      } catch (err) {
        if (err instanceof AdminApiError && err.statusCode === 401) {
          onSessionExpired(err.message);
          return;
        }
        if (err instanceof AdminApiError && err.code === 'ADMIN_REAUTH_REQUIRED') {
          onRequireReauth(() => {
            void handleMarkInReview(dispute);
          });
          return;
        }
        setError(err instanceof AdminApiError ? err.message : 'Passage en examen impossible.');
      } finally {
        setBusyId(null);
      }
    },
    [accessToken, disputesClient, loadDisputes, onRequireReauth, onSessionExpired],
  );

  const handleAddNote = useCallback(
    async (event: FormEvent) => {
      event.preventDefault();
      if (!detailData) return;
      const clean = newNoteText.trim();
      if (clean.length < 5) {
        setError('Veuillez saisir une note d’au moins 5 caractères.');
        return;
      }
      const id = detailData.dispute.id;
      setBusyId(id);
      setError(null);
      try {
        await disputesClient.addNote(accessToken, id, clean);
        setNewNoteText('');
        await loadDetail(id);
        await loadDisputes();
      } catch (err) {
        if (err instanceof AdminApiError && err.statusCode === 401) {
          onSessionExpired(err.message);
          return;
        }
        if (err instanceof AdminApiError && err.code === 'ADMIN_REAUTH_REQUIRED') {
          onRequireReauth(() => {
            void disputesClient.addNote(accessToken, id, clean).then(() => loadDetail(id));
          });
          return;
        }
        setError(err instanceof AdminApiError ? err.message : 'Ajout de note impossible.');
      } finally {
        setBusyId(null);
      }
    },
    [accessToken, detailData, disputesClient, loadDetail, loadDisputes, newNoteText, onRequireReauth, onSessionExpired],
  );

  const executeDecide = useCallback(
    async (
      target: AdminDisputeItem,
      payload: { outcome: AdminDisputeOutcome; note: string; refundAmount?: number },
    ) => {
      setBusyId(target.id);
      setError(null);
      setNotice(null);
      try {
        const res = await disputesClient.decide(accessToken, target.id, payload);
        setNotice(
          `Décision enregistrée pour ${target.id} : ${OUTCOME_LABELS[res.decision.outcome] ?? res.decision.outcome}${res.decision.refundAmount > 0 ? ` (${res.decision.refundAmount.toLocaleString('fr-FR')} XOF remboursés)` : ''}.`,
        );
        await loadDisputes();
      } catch (err) {
        if (err instanceof AdminApiError && err.statusCode === 401) {
          onSessionExpired(err.message);
          return;
        }
        if (err instanceof AdminApiError && err.code === 'ADMIN_REAUTH_REQUIRED') {
          onRequireReauth(() => {
            void executeDecide(target, payload);
          });
          return;
        }
        setError(err instanceof AdminApiError ? err.message : 'Arbitrage impossible.');
      } finally {
        setBusyId(null);
      }
    },
    [accessToken, disputesClient, loadDisputes, onRequireReauth, onSessionExpired],
  );

  function handleDecideSubmit(event: FormEvent) {
    event.preventDefault();
    if (!decideTarget) return;

    const cleanNote = decisionNote.trim();
    if (cleanNote.length < 5) {
      setDecisionError('Veuillez saisir une note de décision d’au moins 5 caractères.');
      return;
    }

    let parsedPartial: number | undefined;
    if (outcome === 'refund_buyer_partial') {
      parsedPartial = Number.parseInt(partialAmount.trim(), 10);
      if (!Number.isSafeInteger(parsedPartial) || parsedPartial <= 0) {
        setDecisionError('Veuillez saisir un montant partiel entier positif.');
        return;
      }
    }

    const target = decideTarget;
    const payload = {
      outcome,
      note: cleanNote,
      ...(parsedPartial !== undefined ? { refundAmount: parsedPartial } : {}),
    };
    setDecideTarget(null);
    setDecisionNote('');
    setPartialAmount('');
    setDecisionError(null);

    void executeDecide(target, payload);
  }

  return (
    <div style={{ display: 'grid', gap: 16 }}>
      <GroupedList title="File des litiges commandes & livraisons">
        <GroupedRow label="Ouverts" value={data?.countsByStatus.open ?? 0} />
        <GroupedRow label="En examen" value={data?.countsByStatus.in_review ?? 0} />
        <GroupedRow label="Résolus" value={data?.countsByStatus.resolved ?? 0} />
        <GroupedRow label="Classés sans suite" value={data?.countsByStatus.dismissed ?? 0} />
      </GroupedList>

      <div
        className="nrisa-card-group"
        style={{
          padding: 16,
          display: 'flex',
          flexWrap: 'wrap',
          gap: 10,
          alignItems: 'center',
          justifyContent: 'space-between',
        }}
      >
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10, alignItems: 'center' }}>
          <select
            aria-label="Filtrer les litiges par statut"
            className="nrisa-input"
            style={{ width: 'auto', minWidth: 160 }}
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value as AdminDisputeStatus | '')}
          >
            <option value="">Tous les statuts</option>
            <option value="open">Ouverts</option>
            <option value="in_review">En examen</option>
            <option value="resolved">Résolus</option>
            <option value="dismissed">Classés sans suite</option>
          </select>

          <select
            aria-label="Filtrer les litiges par catégorie"
            className="nrisa-input"
            style={{ width: 'auto', minWidth: 180 }}
            value={categoryFilter}
            onChange={(e) => setCategoryFilter(e.target.value)}
          >
            <option value="">Toutes les catégories</option>
            <option value="client_absent">Client absent</option>
            <option value="damaged_document">Document endommagé</option>
            <option value="wrong_document">Mauvais document</option>
            <option value="never_received">Non reçu</option>
            <option value="courier_issue">Incident livreur</option>
            <option value="other">Autre</option>
          </select>

          <input
            aria-label="Rechercher un litige"
            className="nrisa-input"
            style={{ width: 220 }}
            placeholder="N° litige, commande, motif…"
            value={searchText}
            onChange={(e) => setSearchText(e.target.value)}
          />
        </div>

        <HigButton
          type="button"
          variant="secondary"
          disabled={loading}
          onClick={() => void loadDisputes()}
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

      {loading ? (
        <StateView title="Litiges" description="Chargement des litiges commandes et livraisons…" />
      ) : !data || data.disputes.length === 0 ? (
        <StateView
          title="Aucun litige"
          description="Aucun litige de commande ou de livraison ne correspond aux filtres."
        />
      ) : (
        <GroupedList title={`Litiges (${data.total})`}>
          {data.disputes.map((dispute) => {
            const isBusy = busyId === dispute.id;
            const isOpen = dispute.status === 'open' || dispute.status === 'in_review';
            return (
              <div
                key={dispute.id}
                className="nrisa-row"
                style={{ alignItems: 'flex-start', flexWrap: 'wrap', gap: 12 }}
              >
                <div style={{ display: 'grid', gap: 4, flex: '1 1 320px' }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                    <strong style={{ fontSize: 15 }}>
                      {dispute.documentTitle} ({dispute.orderId ?? dispute.id})
                    </strong>
                    <span className="nrisa-role-badge">
                      {DISPUTE_CATEGORY_LABELS[dispute.category] ?? dispute.category}
                    </span>
                    <span className="nrisa-role-badge">
                      {DISPUTE_STATUS_LABELS[dispute.status]}
                    </span>
                  </div>
                  <span style={{ fontSize: 13, color: 'var(--nrisa-text-secondary)' }}>
                    Déclarant : {dispute.reporter.fullName}
                    {dispute.reporter.role ? ` (${dispute.reporter.role})` : ''}
                    {dispute.order
                      ? ` · Montant : ${dispute.order.totalAmount.toLocaleString('fr-FR')} ${dispute.order.currency}`
                      : ''}
                    {dispute.delivery?.courierName
                      ? ` · Livreur : ${dispute.delivery.courierName}`
                      : ''}
                  </span>
                  <span style={{ fontSize: 13 }}>{dispute.reason}</span>
                  {dispute.decisionOutcome && (
                    <span style={{ fontSize: 12, color: 'var(--nrisa-accent)', fontWeight: 600 }}>
                      Décision : {OUTCOME_LABELS[dispute.decisionOutcome] ?? dispute.decisionOutcome}
                      {dispute.resolutionNote ? ` — ${dispute.resolutionNote}` : ''}
                    </span>
                  )}
                </div>

                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
                  <HigButton
                    type="button"
                    variant="secondary"
                    disabled={isBusy}
                    onClick={() => void loadDetail(dispute.id)}
                  >
                    <Clock size={15} aria-hidden="true" />
                    <span>Historique ({dispute.eventsCount + 1})</span>
                  </HigButton>

                  {dispute.status === 'open' && (
                    <HigButton
                      type="button"
                      variant="secondary"
                      disabled={isBusy}
                      onClick={() => void handleMarkInReview(dispute)}
                    >
                      Prendre en examen
                    </HigButton>
                  )}

                  {isOpen && (
                    <HigButton
                      type="button"
                      disabled={isBusy}
                      onClick={() => {
                        setDecideTarget(dispute);
                        setOutcome('refund_buyer_full');
                        setPartialAmount('');
                        setDecisionNote('');
                        setDecisionError(null);
                      }}
                    >
                      <Gavel size={15} aria-hidden="true" />
                      <span>Arbitrer</span>
                    </HigButton>
                  )}
                </div>
              </div>
            );
          })}
        </GroupedList>
      )}

      {detailData && (
        <div
          className="nrisa-modal-backdrop"
          role="dialog"
          aria-modal="true"
          aria-labelledby="dispute-history-title"
        >
          <div className="nrisa-modal-sheet" style={{ maxWidth: 640, maxHeight: '85vh', overflowY: 'auto' }}>
            <h2 id="dispute-history-title" style={{ margin: '0 0 8px', fontSize: 20, fontWeight: 700 }}>
              Historique du litige {detailData.dispute.id}
            </h2>
            <p className="nrisa-subtitle" style={{ marginBottom: 14 }}>
              {detailData.dispute.documentTitle} · Statut :{' '}
              {DISPUTE_STATUS_LABELS[detailData.dispute.status]}
            </p>

            <GroupedList title="Chronologie des événements et décisions">
              {detailData.history.map((evt) => (
                <div key={evt.id} className="nrisa-row" style={{ alignItems: 'flex-start' }}>
                  <div style={{ display: 'grid', gap: 3 }}>
                    <strong style={{ fontSize: 14 }}>
                      {evt.eventType} — {evt.actorName} ({evt.actorRole})
                    </strong>
                    <span style={{ fontSize: 13 }}>{evt.note}</span>
                    {evt.refundAmount && evt.refundAmount > 0 && (
                      <span style={{ fontSize: 12, color: 'var(--nrisa-success)', fontWeight: 600 }}>
                        Remboursement crédité : {evt.refundAmount.toLocaleString('fr-FR')} XOF
                      </span>
                    )}
                  </div>
                  <span style={{ fontSize: 12, color: 'var(--nrisa-text-secondary)', whiteSpace: 'nowrap' }}>
                    {evt.createdAt}
                  </span>
                </div>
              ))}
            </GroupedList>

            {detailData.deliveryMessages.length > 0 && (
              <GroupedList title="Échanges livraison (client / livreur / vendeur)">
                {detailData.deliveryMessages.map((msg) => (
                  <GroupedRow
                    key={msg.id}
                    label={`${msg.senderName} (${msg.senderRole})`}
                    value={msg.body}
                  />
                ))}
              </GroupedList>
            )}

            <form onSubmit={(e) => void handleAddNote(e)} style={{ display: 'grid', gap: 10, marginBottom: 14 }}>
              <HigTextField
                label="Ajouter une note d'enquête"
                placeholder="Ex. Appel passé au livreur et au client, preuve vérifiée"
                value={newNoteText}
                onChange={(e) => setNewNoteText(e.target.value)}
              />
              <div style={{ display: 'flex', justifyContent: 'space-between', gap: 10 }}>
                <HigButton type="submit" variant="secondary">
                  <MessageSquarePlus size={15} aria-hidden="true" />
                  <span>Ajouter la note</span>
                </HigButton>
                <HigButton type="button" onClick={() => setDetailData(null)}>
                  Fermer
                </HigButton>
              </div>
            </form>
          </div>
        </div>
      )}

      {decideTarget && (
        <div
          className="nrisa-modal-backdrop"
          role="dialog"
          aria-modal="true"
          aria-labelledby="dispute-decide-title"
        >
          <div className="nrisa-modal-sheet">
            <h2 id="dispute-decide-title" style={{ margin: '0 0 8px', fontSize: 20, fontWeight: 700 }}>
              Décision d&apos;arbitrage — {decideTarget.id}
            </h2>
            <p className="nrisa-subtitle" style={{ marginBottom: 14 }}>
              Commande {decideTarget.orderId} ·{' '}
              {decideTarget.order
                ? `${decideTarget.order.totalAmount.toLocaleString('fr-FR')} ${decideTarget.order.currency}`
                : ''}
            </p>
            {decisionError && (
              <div role="alert" className="nrisa-alert-error">
                {decisionError}
              </div>
            )}
            <form onSubmit={handleDecideSubmit} style={{ display: 'grid', gap: 12 }}>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                <label htmlFor="dispute-outcome-select" style={{ fontSize: 13, fontWeight: 600 }}>
                  Décision à appliquer
                </label>
                <select
                  id="dispute-outcome-select"
                  className="nrisa-input"
                  value={outcome}
                  onChange={(e) => setOutcome(e.target.value as AdminDisputeOutcome)}
                >
                  <option value="refund_buyer_full">
                    Annuler la commande et rembourser intégralement le client
                  </option>
                  <option value="refund_buyer_partial">
                    Rembourser partiellement le client (portefeuille)
                  </option>
                  <option value="release_to_seller">
                    Trancher en faveur du vendeur (commande livrée)
                  </option>
                  <option value="dismissed">Classer le litige sans suite</option>
                </select>
              </div>

              {outcome === 'refund_buyer_partial' && (
                <HigTextField
                  label="Montant du remboursement partiel (XOF)"
                  type="number"
                  placeholder="2500"
                  value={partialAmount}
                  onChange={(e) => setPartialAmount(e.target.value)}
                />
              )}

              <HigTextField
                label="Motif de la décision (obligatoire)"
                placeholder="Ex. Document endommagé confirmé par photos — remboursement client"
                value={decisionNote}
                onChange={(e) => setDecisionNote(e.target.value)}
              />

              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 10 }}>
                <HigButton
                  type="button"
                  variant="secondary"
                  onClick={() => setDecideTarget(null)}
                >
                  Annuler
                </HigButton>
                <HigButton type="submit">Confirmer la décision</HigButton>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
