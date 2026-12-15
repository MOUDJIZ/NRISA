import { useCallback, useEffect, useState } from 'react';
import { RefreshCw } from 'lucide-react';
import { AdminApiError, type AdminInternalRole } from '../api/adminAuth';
import type {
  AdminWithdrawalItem,
  AdminWithdrawalsClient,
  AdminWithdrawalsResponse,
  AdminWithdrawalStatus,
} from '../api/adminWithdrawals';
import { GroupedList, GroupedRow, HigButton, HigTextField, StateView } from './HigComponents';

interface WithdrawalsPanelProps {
  withdrawalsClient: AdminWithdrawalsClient;
  accessToken: string;
  internalRole: AdminInternalRole;
  onSessionExpired: (message: string) => void;
  onRequireReauth: (pendingAction: () => void) => void;
}

const STATUS_LABELS: Record<AdminWithdrawalStatus, string> = {
  pending: 'En attente',
  approved: 'Approuvé',
  completed: 'Versé',
  rejected: 'Refusé',
  cancelled: 'Annulé',
};

const ROLE_LABELS: Record<'seller' | 'courier', string> = {
  seller: 'Vendeur',
  courier: 'Livreur',
};

export function WithdrawalsPanel({
  withdrawalsClient,
  accessToken,
  internalRole,
  onSessionExpired,
  onRequireReauth,
}: WithdrawalsPanelProps) {
  const [statusFilter, setStatusFilter] = useState<AdminWithdrawalStatus | ''>('pending');
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [data, setData] = useState<AdminWithdrawalsResponse | null>(null);
  const [rejectTarget, setRejectTarget] = useState<AdminWithdrawalItem | null>(null);
  const [rejectReason, setRejectReason] = useState('');
  const [payoutRefs, setPayoutRefs] = useState<Record<string, string>>({});

  const canManageWithdrawals = internalRole === 'super_admin' || internalRole === 'finance';

  const loadWithdrawals = useCallback(async () => {
    if (!canManageWithdrawals) {
      setLoading(false);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const res = await withdrawalsClient.list(accessToken, {
        ...(statusFilter ? { status: statusFilter } : {}),
        limit: 30,
        offset: 0,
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
          : 'Impossible de charger les demandes de retrait.',
      );
    } finally {
      setLoading(false);
    }
  }, [accessToken, canManageWithdrawals, onSessionExpired, statusFilter, withdrawalsClient]);

  useEffect(() => {
    void loadWithdrawals();
  }, [loadWithdrawals]);

  const handleApprove = useCallback(
    async (item: AdminWithdrawalItem, bypassDelay = false) => {
      setBusyId(item.id);
      setError(null);
      setNotice(null);
      try {
        const manualRef = (payoutRefs[item.id] ?? '').trim();
        await withdrawalsClient.approve(accessToken, item.id, {
          bypassDelay,
          ...(manualRef ? { payoutReference: manualRef } : {}),
        });
        setPayoutRefs((prev) => {
          const next = { ...prev };
          delete next[item.id];
          return next;
        });
        setNotice(`Retrait de ${item.amount} ${item.currency} validé et versé.`);
        await loadWithdrawals();
      } catch (err) {
        if (err instanceof AdminApiError && err.statusCode === 401) {
          onSessionExpired(err.message);
          return;
        }
        if (err instanceof AdminApiError && err.code === 'ADMIN_REAUTH_REQUIRED') {
          onRequireReauth(() => {
            void handleApprove(item, bypassDelay);
          });
          return;
        }
        setError(err instanceof AdminApiError ? err.message : 'Échec de validation du retrait.');
      } finally {
        setBusyId(null);
      }
    },
    [accessToken, loadWithdrawals, onRequireReauth, onSessionExpired, payoutRefs, withdrawalsClient],
  );

  const handleConfirmReject = useCallback(async () => {
    if (!rejectTarget) return;
    if (rejectReason.trim().length < 5) {
      setError('Veuillez saisir un motif de refus (au moins 5 caractères).');
      return;
    }
    setBusyId(rejectTarget.id);
    setError(null);
    setNotice(null);
    try {
      await withdrawalsClient.reject(accessToken, rejectTarget.id, rejectReason.trim());
      setNotice(
        `Retrait refusé : ${rejectTarget.amount} ${rejectTarget.currency} recrédités sur le portefeuille.`,
      );
      setRejectTarget(null);
      setRejectReason('');
      await loadWithdrawals();
    } catch (err) {
      if (err instanceof AdminApiError && err.statusCode === 401) {
        onSessionExpired(err.message);
        return;
      }
      if (err instanceof AdminApiError && err.code === 'ADMIN_REAUTH_REQUIRED') {
        onRequireReauth(() => {
          void handleConfirmReject();
        });
        return;
      }
      setError(err instanceof AdminApiError ? err.message : 'Échec du refus de retrait.');
    } finally {
      setBusyId(null);
    }
  }, [
    accessToken,
    loadWithdrawals,
    onRequireReauth,
    onSessionExpired,
    rejectReason,
    rejectTarget,
    withdrawalsClient,
  ]);

  if (!canManageWithdrawals) {
    return (
      <StateView
        title="Accès réservé à l'équipe Finance"
        description="Seuls les comptes Finance et Super-admin peuvent valider ou refuser les demandes de retrait."
      />
    );
  }

  return (
    <div style={{ display: 'grid', gap: 16 }}>
      {data && (
        <GroupedList title="Synthèse des retraits">
          <GroupedRow label="Demandes en attente" value={data.summary.pendingCount} />
          <GroupedRow
            label="Montant total en attente"
            value={`${data.summary.pendingAmount} XOF`}
          />
          <GroupedRow label="Retraits versés" value={data.summary.completedCount} />
          <GroupedRow label="Retraits refusés" value={data.summary.rejectedCount} />
        </GroupedList>
      )}

      <div
        className="nrisa-card-group"
        style={{ padding: 16, display: 'flex', flexWrap: 'wrap', gap: 12, alignItems: 'flex-end' }}
      >
        <div style={{ flex: '1 1 200px', display: 'flex', flexDirection: 'column', gap: 6 }}>
          <label htmlFor="withdrawal-status-filter" style={{ fontSize: 13, fontWeight: 600 }}>
            Statut
          </label>
          <select
            id="withdrawal-status-filter"
            className="nrisa-input"
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value as AdminWithdrawalStatus | '')}
          >
            <option value="">Tous les statuts</option>
            <option value="pending">En attente</option>
            <option value="approved">Approuvés</option>
            <option value="completed">Versés</option>
            <option value="rejected">Refusés</option>
            <option value="cancelled">Annulés</option>
          </select>
        </div>

        <HigButton
          type="button"
          variant="secondary"
          onClick={() => void loadWithdrawals()}
          disabled={loading}
        >
          <RefreshCw size={16} aria-hidden="true" />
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

      {rejectTarget && (
        <div className="nrisa-card-group" style={{ padding: 16, display: 'grid', gap: 12 }}>
          <strong style={{ fontSize: 15 }}>
            Refuser le retrait de {rejectTarget.amount} {rejectTarget.currency} (
            {rejectTarget.userFullName ?? rejectTarget.userId})
          </strong>
          <HigTextField
            label="Motif du refus (visible par le bénéficiaire)"
            placeholder="Ex. Numéro Mobile Money non concordant"
            value={rejectReason}
            onChange={(e) => setRejectReason(e.target.value)}
          />
          <div style={{ display: 'flex', gap: 8 }}>
            <HigButton
              type="button"
              onClick={() => void handleConfirmReject()}
              disabled={busyId === rejectTarget.id}
            >
              Confirmer le refus et recréditer
            </HigButton>
            <HigButton
              type="button"
              variant="secondary"
              onClick={() => {
                setRejectTarget(null);
                setRejectReason('');
              }}
            >
              Annuler
            </HigButton>
          </div>
        </div>
      )}

      {loading ? (
        <StateView title="Demandes de retrait" description="Chargement des demandes…" />
      ) : !data || data.withdrawals.length === 0 ? (
        <StateView
          title="Aucune demande de retrait"
          description="Aucune demande ne correspond au filtre sélectionné."
        />
      ) : (
        <GroupedList title={`Demandes (${data.total})`}>
          {data.withdrawals.map((item) => (
            <div
              key={item.id}
              className="nrisa-row"
              style={{ alignItems: 'flex-start', flexWrap: 'wrap', gap: 12 }}
            >
              <div style={{ display: 'grid', gap: 4, flex: '1 1 280px' }}>
                <strong style={{ fontSize: 15 }}>
                  {item.amount} {item.currency} — {item.userFullName ?? item.userId} (
                  {ROLE_LABELS[item.requesterRole]})
                </strong>
                <span style={{ fontSize: 13, color: 'var(--nrisa-text-secondary)' }}>
                  Mobile Money : {item.destinationPhone}
                  {item.operatorName ? ` (${item.operatorName})` : ''} · Statut :{' '}
                  {STATUS_LABELS[item.status]}
                </span>
                <span style={{ fontSize: 12, color: 'var(--nrisa-text-secondary)' }}>
                  Demandé le {item.createdAt} · Éligible le {item.eligibleAt} (délai {item.delayHours}{' '}
                  h)
                </span>
                {item.payoutReference && (
                  <span style={{ fontSize: 12, color: 'var(--nrisa-text-secondary)' }}>
                    Réf. versement : {item.payoutReference}
                  </span>
                )}
                {item.rejectionReason && (
                  <span style={{ fontSize: 12, color: 'var(--nrisa-danger)' }}>
                    Motif refus : {item.rejectionReason}
                  </span>
                )}
              </div>

              {(item.status === 'pending' || item.status === 'approved') && (
                <div style={{ display: 'grid', gap: 8, minWidth: 240 }}>
                  <HigTextField
                    id={`payout-ref-${item.id}`}
                    label="Référence virement réel (optionnel)"
                    placeholder="Ex. OM-BF-2026-88912 ou FedaPay"
                    value={payoutRefs[item.id] ?? ''}
                    onChange={(e) =>
                      setPayoutRefs((prev) => ({ ...prev, [item.id]: e.target.value }))
                    }
                  />
                  <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                    <HigButton
                      type="button"
                      disabled={busyId === item.id}
                      onClick={() => void handleApprove(item, false)}
                    >
                      Valider le versement
                    </HigButton>
                    <HigButton
                      type="button"
                      variant="secondary"
                      disabled={busyId === item.id}
                      onClick={() => {
                        setRejectTarget(item);
                        setRejectReason('');
                      }}
                    >
                      Refuser
                    </HigButton>
                  </div>
                </div>
              )}
            </div>
          ))}
        </GroupedList>
      )}
    </div>
  );
}
