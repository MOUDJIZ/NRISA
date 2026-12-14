import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { RefreshCw } from 'lucide-react';
import { AdminApiError, type AdminInternalRole } from '../api/adminAuth';
import type {
  AdminRefundsClient,
  AdminRefundSourceType,
  AdminRefundsResponse,
} from '../api/adminRefunds';
import { GroupedList, GroupedRow, HigButton, HigTextField, StateView } from './HigComponents';

interface RefundsPanelProps {
  refundsClient: AdminRefundsClient;
  accessToken: string;
  internalRole: AdminInternalRole;
  onSessionExpired: (message: string) => void;
  onRequireReauth: (pendingAction: () => void) => void;
}

const SOURCE_LABELS: Record<AdminRefundSourceType, string> = {
  order_cancellation: 'Annulation de commande',
  dispute: 'Litige',
  payment_adjustment: 'Ajustement paiement',
  subscription_cancellation: 'Annulation abonnement',
};

export function RefundsPanel({
  refundsClient,
  accessToken,
  internalRole,
  onSessionExpired,
  onRequireReauth,
}: RefundsPanelProps) {
  const [sourceFilter, setSourceFilter] = useState<AdminRefundSourceType | ''>('');
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [data, setData] = useState<AdminRefundsResponse | null>(null);

  const [userId, setUserId] = useState('');
  const [amount, setAmount] = useState('');
  const [sourceType, setSourceType] = useState<AdminRefundSourceType>('dispute');
  const [sourceId, setSourceId] = useState('');
  const [originalLedgerEntryId, setOriginalLedgerEntryId] = useState('');
  const [reason, setReason] = useState('');

  const canManageRefunds = internalRole === 'super_admin' || internalRole === 'finance';

  const loadRefunds = useCallback(async () => {
    if (!canManageRefunds) {
      setLoading(false);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const res = await refundsClient.list(accessToken, {
        ...(sourceFilter ? { sourceType: sourceFilter } : {}),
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
        err instanceof AdminApiError ? err.message : 'Impossible de charger les remboursements.',
      );
    } finally {
      setLoading(false);
    }
  }, [accessToken, canManageRefunds, onSessionExpired, refundsClient, sourceFilter]);

  useEffect(() => {
    void loadRefunds();
  }, [loadRefunds]);

  const performIssue = useCallback(async () => {
    const parsedAmount = Number.parseInt(amount.trim(), 10);
    if (!userId.trim() || !sourceId.trim() || !Number.isSafeInteger(parsedAmount) || parsedAmount <= 0) {
      setError('Veuillez renseigner utilisateur, référence source et montant valide.');
      return;
    }
    if (reason.trim().length < 5) {
      setError('Veuillez saisir un motif explicite (au moins 5 caractères).');
      return;
    }

    setSubmitting(true);
    setError(null);
    setNotice(null);
    try {
      const res = await refundsClient.issue(accessToken, {
        userId: userId.trim(),
        amount: parsedAmount,
        sourceType,
        sourceId: sourceId.trim(),
        reason: reason.trim(),
        ...(originalLedgerEntryId.trim()
          ? { originalLedgerEntryId: originalLedgerEntryId.trim() }
          : {}),
      });
      setNotice(
        `Remboursement de ${res.refund.amount} ${res.refund.currency} crédité (nouveau solde : ${res.balanceAfter} ${res.refund.currency}).`,
      );
      setUserId('');
      setAmount('');
      setSourceId('');
      setOriginalLedgerEntryId('');
      setReason('');
      await loadRefunds();
    } catch (err) {
      if (err instanceof AdminApiError && err.statusCode === 401) {
        onSessionExpired(err.message);
        return;
      }
      if (err instanceof AdminApiError && err.code === 'ADMIN_REAUTH_REQUIRED') {
        onRequireReauth(() => {
          void performIssue();
        });
        return;
      }
      setError(err instanceof AdminApiError ? err.message : 'Échec du remboursement.');
    } finally {
      setSubmitting(false);
    }
  }, [
    accessToken,
    amount,
    loadRefunds,
    onRequireReauth,
    onSessionExpired,
    originalLedgerEntryId,
    reason,
    refundsClient,
    sourceId,
    sourceType,
    userId,
  ]);

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    void performIssue();
  };

  if (!canManageRefunds) {
    return (
      <StateView
        title="Accès réservé à l'équipe Finance"
        description="Seuls les comptes Finance et Super-admin peuvent émettre ou consulter les remboursements portefeuille."
      />
    );
  }

  return (
    <div style={{ display: 'grid', gap: 16 }}>
      {data && (
        <GroupedList title="Synthèse des remboursements">
          <GroupedRow label="Nombre total de remboursements" value={data.summary.totalCount} />
          <GroupedRow label="Montant cumulé remboursé" value={`${data.summary.totalAmount} XOF`} />
        </GroupedList>
      )}

      <form
        className="nrisa-card-group"
        style={{ padding: 16, display: 'grid', gap: 12 }}
        onSubmit={handleSubmit}
      >
        <strong style={{ fontSize: 15 }}>Émettre un remboursement dans le portefeuille</strong>
        <div
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))',
            gap: 12,
          }}
        >
          <HigTextField
            label="ID utilisateur bénéficiaire"
            placeholder="usr_..."
            value={userId}
            onChange={(e) => setUserId(e.target.value)}
          />
          <HigTextField
            label="Montant à créditer (XOF)"
            type="number"
            placeholder="5000"
            value={amount}
            onChange={(e) => setAmount(e.target.value)}
          />
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            <label htmlFor="refund-source-type" style={{ fontSize: 13, fontWeight: 600 }}>
              Origine
            </label>
            <select
              id="refund-source-type"
              className="nrisa-input"
              value={sourceType}
              onChange={(e) => setSourceType(e.target.value as AdminRefundSourceType)}
            >
              <option value="dispute">Litige</option>
              <option value="order_cancellation">Annulation de commande</option>
              <option value="payment_adjustment">Ajustement paiement</option>
              <option value="subscription_cancellation">Annulation abonnement</option>
            </select>
          </div>
          <HigTextField
            label="Référence source (commande / litige)"
            placeholder="dsp_... ou ord_..."
            value={sourceId}
            onChange={(e) => setSourceId(e.target.value)}
          />
          <HigTextField
            label="ID paiement d'origine (optionnel)"
            placeholder="ldg_..."
            value={originalLedgerEntryId}
            onChange={(e) => setOriginalLedgerEntryId(e.target.value)}
          />
        </div>
        <HigTextField
          label="Motif du remboursement"
          placeholder="Ex. Commande annulée — aucun livreur disponible"
          value={reason}
          onChange={(e) => setReason(e.target.value)}
        />
        <div>
          <HigButton type="submit" disabled={submitting}>
            {submitting ? 'Traitement…' : 'Créditer le remboursement'}
          </HigButton>
        </div>
      </form>

      <div
        className="nrisa-card-group"
        style={{ padding: 16, display: 'flex', flexWrap: 'wrap', gap: 12, alignItems: 'flex-end' }}
      >
        <div style={{ flex: '1 1 200px', display: 'flex', flexDirection: 'column', gap: 6 }}>
          <label htmlFor="refund-filter" style={{ fontSize: 13, fontWeight: 600 }}>
            Filtrer par origine
          </label>
          <select
            id="refund-filter"
            className="nrisa-input"
            value={sourceFilter}
            onChange={(e) => setSourceFilter(e.target.value as AdminRefundSourceType | '')}
          >
            <option value="">Toutes les origines</option>
            <option value="order_cancellation">Annulation de commande</option>
            <option value="dispute">Litige</option>
            <option value="payment_adjustment">Ajustement paiement</option>
            <option value="subscription_cancellation">Annulation abonnement</option>
          </select>
        </div>

        <HigButton
          type="button"
          variant="secondary"
          onClick={() => void loadRefunds()}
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

      {loading ? (
        <StateView title="Remboursements" description="Chargement de l'historique…" />
      ) : !data || data.refunds.length === 0 ? (
        <StateView
          title="Aucun remboursement"
          description="Aucun remboursement enregistré pour ce filtre."
        />
      ) : (
        <GroupedList title={`Remboursements (${data.total})`}>
          {data.refunds.map((item) => (
            <div key={item.id} className="nrisa-row" style={{ alignItems: 'flex-start' }}>
              <div style={{ display: 'grid', gap: 4 }}>
                <strong style={{ fontSize: 15 }}>
                  +{item.amount} {item.currency} — {item.userFullName ?? item.userId}
                </strong>
                <span style={{ fontSize: 13, color: 'var(--nrisa-text-secondary)' }}>
                  {SOURCE_LABELS[item.sourceType]} ({item.sourceId}) · {item.reason}
                </span>
                <span style={{ fontSize: 12, color: 'var(--nrisa-text-secondary)' }}>
                  Écriture registre : {item.refundLedgerEntryId}
                </span>
              </div>
              <span style={{ fontSize: 12, color: 'var(--nrisa-text-secondary)', whiteSpace: 'nowrap' }}>
                {item.createdAt}
              </span>
            </div>
          ))}
        </GroupedList>
      )}
    </div>
  );
}
