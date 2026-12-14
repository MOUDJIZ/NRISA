import { useCallback, useEffect, useState } from 'react';
import { Download, RefreshCw } from 'lucide-react';
import { AdminApiError, type AdminInternalRole } from '../api/adminAuth';
import type {
  AdminCommissionsResponse,
  AdminFinanceClient,
  AdminFinanceSummaryResponse,
  AdminFinanceTransactionsResponse,
  AdminPaymentTransactionsResponse,
  LedgerEntryTypeFilter,
} from '../api/adminFinance';
import { GroupedList, GroupedRow, HigButton, StateView } from './HigComponents';

interface FinancePanelProps {
  financeClient: AdminFinanceClient;
  accessToken: string;
  internalRole: AdminInternalRole;
  onSessionExpired: (message: string) => void;
  onRequireReauth: (pendingAction: () => void) => void;
  onOpenWithdrawals?: () => void;
  onOpenRefunds?: () => void;
}

const ENTRY_TYPE_LABELS: Record<LedgerEntryTypeFilter, string> = {
  topup: 'Recharge',
  payment: 'Paiement',
  earning: 'Gain',
  withdrawal: 'Retrait',
  refund: 'Remboursement',
  commission: 'Commission',
};

const PAYMENT_STATUS_LABELS: Record<string, string> = {
  pending: 'En attente',
  succeeded: 'Confirmé',
  failed: 'Échoué',
  cancelled: 'Annulé',
  expired: 'Expiré',
};

const PAYMENT_METHOD_LABELS: Record<string, string> = {
  mobile_money: 'Mobile Money',
  card: 'Carte bancaire',
};

const PURPOSE_LABELS: Record<string, string> = {
  wallet_topup: 'Recharge portefeuille',
  order_payment: 'Commande physique',
  subscription_payment: 'Abonnement',
};

function formatMoney(amount: number, currency: string): string {
  return `${amount.toLocaleString('fr-FR')} ${currency}`;
}

export function FinancePanel({
  financeClient,
  accessToken,
  internalRole,
  onSessionExpired,
  onRequireReauth,
  onOpenWithdrawals,
  onOpenRefunds,
}: FinancePanelProps) {
  const canViewFinance = internalRole === 'super_admin' || internalRole === 'finance';

  const [activeTab, setActiveTab] = useState<'ledger' | 'aggregator' | 'commissions'>('ledger');
  const [loading, setLoading] = useState(true);
  const [exporting, setExporting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [summary, setSummary] = useState<AdminFinanceSummaryResponse | null>(null);
  const [ledgerData, setLedgerData] = useState<AdminFinanceTransactionsResponse | null>(null);
  const [paymentData, setPaymentData] = useState<AdminPaymentTransactionsResponse | null>(null);
  const [commissionsData, setCommissionsData] = useState<AdminCommissionsResponse | null>(null);

  // Filtres registre portefeuille
  const [entryTypeFilter, setEntryTypeFilter] = useState<LedgerEntryTypeFilter | ''>('');
  const [directionFilter, setDirectionFilter] = useState<'credit' | 'debit' | ''>('');
  const [ledgerSearch, setLedgerSearch] = useState('');

  // Filtres agrégateur
  const [payStatusFilter, setPayStatusFilter] = useState('');
  const [payMethodFilter, setPayMethodFilter] = useState('');

  const loadFinanceData = useCallback(async () => {
    if (!canViewFinance) {
      setLoading(false);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const [sumRes, ledRes, payRes, comRes] = await Promise.all([
        financeClient.getSummary(accessToken),
        financeClient.listTransactions(accessToken, {
          ...(entryTypeFilter ? { entryType: entryTypeFilter } : {}),
          ...(directionFilter ? { direction: directionFilter } : {}),
          ...(ledgerSearch.trim() ? { q: ledgerSearch.trim() } : {}),
          limit: 30,
        }),
        financeClient.listPaymentTransactions(accessToken, {
          ...(payStatusFilter ? { status: payStatusFilter } : {}),
          ...(payMethodFilter ? { paymentMethod: payMethodFilter } : {}),
          limit: 30,
        }),
        financeClient.getCommissions(accessToken, 20),
      ]);
      setSummary(sumRes);
      setLedgerData(ledRes);
      setPaymentData(payRes);
      setCommissionsData(comRes);
    } catch (err) {
      if (err instanceof AdminApiError && err.statusCode === 401) {
        onSessionExpired(err.message);
        return;
      }
      setError(
        err instanceof AdminApiError
          ? err.message
          : 'Impossible de charger les données financières.',
      );
    } finally {
      setLoading(false);
    }
  }, [
    accessToken,
    canViewFinance,
    directionFilter,
    entryTypeFilter,
    financeClient,
    ledgerSearch,
    onSessionExpired,
    payMethodFilter,
    payStatusFilter,
  ]);

  useEffect(() => {
    void loadFinanceData();
  }, [loadFinanceData]);

  const handleExportCsv = useCallback(async () => {
    setExporting(true);
    setError(null);
    setNotice(null);
    try {
      const csvText = await financeClient.exportTransactionsCsv(accessToken, {
        ...(entryTypeFilter ? { entryType: entryTypeFilter } : {}),
        ...(directionFilter ? { direction: directionFilter } : {}),
        ...(ledgerSearch.trim() ? { q: ledgerSearch.trim() } : {}),
      });
      const blob = new Blob([csvText], { type: 'text/csv;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = 'nrisa-finance-transactions.csv';
      a.click();
      URL.revokeObjectURL(url);
      setNotice('Export CSV des transactions financières téléchargé.');
    } catch (err) {
      if (err instanceof AdminApiError && err.statusCode === 401) {
        onSessionExpired(err.message);
        return;
      }
      if (err instanceof AdminApiError && err.code === 'ADMIN_REAUTH_REQUIRED') {
        onRequireReauth(() => {
          void handleExportCsv();
        });
        return;
      }
      setError(err instanceof AdminApiError ? err.message : 'Échec de l’export CSV.');
    } finally {
      setExporting(false);
    }
  }, [
    accessToken,
    directionFilter,
    entryTypeFilter,
    financeClient,
    ledgerSearch,
    onRequireReauth,
    onSessionExpired,
  ]);

  if (!canViewFinance) {
    return (
      <StateView
        title="Accès réservé à l'équipe Finance"
        description="Seuls les comptes Super-admin et Finance peuvent consulter les transactions, commissions perçues et rapports financiers."
      />
    );
  }

  const currency = summary?.currency ?? 'XOF';

  return (
    <div style={{ display: 'grid', gap: 16 }}>
      {summary && (
        <>
          <GroupedList title="Commissions perçues par la plateforme">
            <GroupedRow
              label="Total des commissions perçues"
              value={formatMoney(summary.commissions.totalCommissions, currency)}
            />
            <GroupedRow
              label={`Ventes physiques (${summary.commissionRates.physicalPercent} % · ${summary.commissions.physicalOrdersCount} cmd)`}
              value={formatMoney(summary.commissions.physicalSalesAmount, currency)}
            />
            <GroupedRow
              label={`Livraisons (${summary.commissionRates.deliveryPercent} % · ${summary.commissions.deliveriesCount} courses)`}
              value={formatMoney(summary.commissions.deliveryAmount, currency)}
            />
            <GroupedRow
              label={`Abonnements (${summary.commissionRates.subscriptionPercent} % · ${summary.commissions.subscriptionCyclesCount} cycles)`}
              value={formatMoney(summary.commissions.subscriptionAmount, currency)}
            />
          </GroupedList>

          <GroupedList title="Flux financiers & contrôle du registre">
            <GroupedRow
              label="Volume encaissé via agrégateur"
              value={`${formatMoney(summary.aggregator.succeededAmount, currency)} (${summary.aggregator.succeededCount} confirmés · ${summary.aggregator.failedCount} échoués)`}
            />
            <GroupedRow
              label="Retraits en attente de validation"
              value={
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 10 }}>
                  <span>
                    {summary.withdrawals.pendingCount} ({formatMoney(summary.withdrawals.pendingAmount, currency)})
                  </span>
                  {onOpenWithdrawals && (
                    <HigButton type="button" variant="secondary" onClick={onOpenWithdrawals}>
                      Traiter les retraits
                    </HigButton>
                  )}
                </span>
              }
            />
            <GroupedRow
              label="Remboursements émis"
              value={
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 10 }}>
                  <span>
                    {summary.refunds.totalCount} ({formatMoney(summary.refunds.totalAmount, currency)})
                  </span>
                  {onOpenRefunds && (
                    <HigButton type="button" variant="secondary" onClick={onOpenRefunds}>
                      Gérer les remboursements
                    </HigButton>
                  )}
                </span>
              }
            />
            <GroupedRow
              label="Intégrité du registre immuable"
              value={
                summary.ledgerHealth.valid
                  ? `Sain (${summary.ledgerHealth.walletsChecked} portefeuilles · encours ${formatMoney(summary.ledgerHealth.totalNetBalance, currency)})`
                  : `Alerte (${summary.ledgerHealth.invalidWallets} anomalie(s))`
              }
            />
          </GroupedList>
        </>
      )}

      <div
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          flexWrap: 'wrap',
          gap: 10,
        }}
      >
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }} role="tablist" aria-label="Vues finances">
          <HigButton
            type="button"
            variant={activeTab === 'ledger' ? 'primary' : 'secondary'}
            role="tab"
            aria-selected={activeTab === 'ledger'}
            onClick={() => setActiveTab('ledger')}
          >
            Transactions portefeuille ({ledgerData?.total ?? 0})
          </HigButton>
          <HigButton
            type="button"
            variant={activeTab === 'aggregator' ? 'primary' : 'secondary'}
            role="tab"
            aria-selected={activeTab === 'aggregator'}
            onClick={() => setActiveTab('aggregator')}
          >
            Paiements agrégateur ({paymentData?.total ?? 0})
          </HigButton>
          <HigButton
            type="button"
            variant={activeTab === 'commissions' ? 'primary' : 'secondary'}
            role="tab"
            aria-selected={activeTab === 'commissions'}
            onClick={() => setActiveTab('commissions')}
          >
            Détail commissions
          </HigButton>
        </div>

        <HigButton
          type="button"
          variant="secondary"
          disabled={loading}
          onClick={() => void loadFinanceData()}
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

      {loading && !summary ? (
        <StateView title="Finances" description="Chargement des indicateurs financiers…" />
      ) : activeTab === 'ledger' ? (
        <>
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
                aria-label="Filtrer par type de transaction"
                className="nrisa-input"
                style={{ width: 'auto', minWidth: 165 }}
                value={entryTypeFilter}
                onChange={(e) => setEntryTypeFilter(e.target.value as LedgerEntryTypeFilter | '')}
              >
                <option value="">Tous les types</option>
                <option value="topup">Recharge</option>
                <option value="payment">Paiement</option>
                <option value="earning">Gain</option>
                <option value="withdrawal">Retrait</option>
                <option value="refund">Remboursement</option>
                <option value="commission">Commission</option>
              </select>

              <select
                aria-label="Filtrer par sens"
                className="nrisa-input"
                style={{ width: 'auto', minWidth: 140 }}
                value={directionFilter}
                onChange={(e) => setDirectionFilter(e.target.value as 'credit' | 'debit' | '')}
              >
                <option value="">Crédit & Débit</option>
                <option value="credit">Crédit (+)</option>
                <option value="debit">Débit (-)</option>
              </select>

              <input
                aria-label="Rechercher une transaction"
                className="nrisa-input"
                style={{ width: 220 }}
                placeholder="ID, référence, utilisateur…"
                value={ledgerSearch}
                onChange={(e) => setLedgerSearch(e.target.value)}
              />
            </div>

            <HigButton
              type="button"
              variant="secondary"
              disabled={exporting}
              onClick={() => void handleExportCsv()}
            >
              <Download size={15} aria-hidden="true" />
              <span>{exporting ? 'Export…' : 'Exporter CSV'}</span>
            </HigButton>
          </div>

          {!ledgerData || ledgerData.transactions.length === 0 ? (
            <StateView
              title="Aucune transaction"
              description="Aucun mouvement financier ne correspond aux filtres sélectionnés."
            />
          ) : (
            <GroupedList title={`Registre immuable (${ledgerData.total})`}>
              {ledgerData.transactions.map((tx) => (
                <div
                  key={tx.id}
                  className="nrisa-row"
                  style={{ alignItems: 'flex-start', flexWrap: 'wrap', gap: 12 }}
                >
                  <div style={{ display: 'grid', gap: 4, flex: '1 1 300px' }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                      <strong
                        style={{
                          fontSize: 15,
                          color:
                            tx.direction === 'credit'
                              ? 'var(--nrisa-success)'
                              : 'var(--nrisa-text-primary)',
                        }}
                      >
                        {tx.direction === 'credit' ? '+' : '-'}
                        {formatMoney(tx.amount, tx.currency)}
                      </strong>
                      <span className="nrisa-role-badge">
                        {ENTRY_TYPE_LABELS[tx.entryType] ?? tx.entryType}
                      </span>
                    </div>
                    <span style={{ fontSize: 13, color: 'var(--nrisa-text-secondary)' }}>
                      {tx.user.fullName}
                      {tx.user.phone ? ` (${tx.user.phone})` : ''} · Réf. {tx.referenceType} :{' '}
                      {tx.referenceId}
                    </span>
                    <span style={{ fontSize: 12, color: 'var(--nrisa-text-secondary)' }}>
                      Écriture {tx.id}
                    </span>
                  </div>
                  <span style={{ fontSize: 12, color: 'var(--nrisa-text-secondary)' }}>
                    {tx.createdAt}
                  </span>
                </div>
              ))}
            </GroupedList>
          )}
        </>
      ) : activeTab === 'aggregator' ? (
        <>
          <div
            className="nrisa-card-group"
            style={{ padding: 16, display: 'flex', flexWrap: 'wrap', gap: 10, alignItems: 'center' }}
          >
            <select
              aria-label="Filtrer par statut agrégateur"
              className="nrisa-input"
              style={{ width: 'auto', minWidth: 165 }}
              value={payStatusFilter}
              onChange={(e) => setPayStatusFilter(e.target.value)}
            >
              <option value="">Tous les statuts</option>
              <option value="succeeded">Confirmé</option>
              <option value="pending">En attente</option>
              <option value="failed">Échoué</option>
              <option value="expired">Expiré</option>
              <option value="cancelled">Annulé</option>
            </select>

            <select
              aria-label="Filtrer par moyen agrégateur"
              className="nrisa-input"
              style={{ width: 'auto', minWidth: 165 }}
              value={payMethodFilter}
              onChange={(e) => setPayMethodFilter(e.target.value)}
            >
              <option value="">Tous les moyens</option>
              <option value="mobile_money">Mobile Money</option>
              <option value="card">Carte bancaire</option>
            </select>
          </div>

          {!paymentData || paymentData.paymentTransactions.length === 0 ? (
            <StateView
              title="Aucun paiement agrégateur"
              description="Aucune transaction Mobile Money ou carte ne correspond au filtre."
            />
          ) : (
            <GroupedList title={`Transactions agrégateur (${paymentData.total})`}>
              {paymentData.paymentTransactions.map((pt) => (
                <div
                  key={pt.id}
                  className="nrisa-row"
                  style={{ alignItems: 'flex-start', flexWrap: 'wrap', gap: 12 }}
                >
                  <div style={{ display: 'grid', gap: 4, flex: '1 1 300px' }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                      <strong style={{ fontSize: 15 }}>
                        {formatMoney(pt.amount, pt.currency)} —{' '}
                        {PURPOSE_LABELS[pt.purpose] ?? pt.purpose}
                      </strong>
                      <span className="nrisa-role-badge">
                        {PAYMENT_STATUS_LABELS[pt.status] ?? pt.status}
                      </span>
                    </div>
                    <span style={{ fontSize: 13, color: 'var(--nrisa-text-secondary)' }}>
                      {pt.user.fullName} ·{' '}
                      {PAYMENT_METHOD_LABELS[pt.paymentMethod] ?? pt.paymentMethod} (frais{' '}
                      {formatMoney(pt.feeAmount, pt.currency)})
                    </span>
                    <span style={{ fontSize: 12, color: 'var(--nrisa-text-secondary)' }}>
                      Réf. agrégateur : {pt.providerReference ?? 'En attente'}
                      {pt.failureReason ? ` · Échec : ${pt.failureReason}` : ''}
                    </span>
                  </div>
                  <span style={{ fontSize: 12, color: 'var(--nrisa-text-secondary)' }}>
                    {pt.createdAt}
                  </span>
                </div>
              ))}
            </GroupedList>
          )}
        </>
      ) : (
        <div style={{ display: 'grid', gap: 16 }}>
          {commissionsData && (
            <>
              <GroupedList
                title={`Commissions ventes physiques (${formatMoney(commissionsData.totals.physicalSales, currency)})`}
              >
                {commissionsData.recentPhysicalCommissions.length === 0 ? (
                  <GroupedRow label="Aucune vente physique commissionnée" value="—" />
                ) : (
                  commissionsData.recentPhysicalCommissions.map((item) => (
                    <GroupedRow
                      key={item.orderId}
                      label={`${item.documentTitle} · ${item.sellerName} (${item.orderId})`}
                      value={`+${formatMoney(item.commissionAmount, item.currency)}`}
                    />
                  ))
                )}
              </GroupedList>

              <GroupedList
                title={`Commissions livraisons (${formatMoney(commissionsData.totals.deliveries, currency)})`}
              >
                {commissionsData.recentDeliveryCommissions.length === 0 ? (
                  <GroupedRow label="Aucune course livrée commissionnée" value="—" />
                ) : (
                  commissionsData.recentDeliveryCommissions.map((item) => (
                    <GroupedRow
                      key={item.deliveryId}
                      label={`Course ${item.deliveryId} · ${item.courierName} (frais ${formatMoney(item.deliveryFee, item.currency)})`}
                      value={`+${formatMoney(item.commissionAmount, item.currency)}`}
                    />
                  ))
                )}
              </GroupedList>

              <GroupedList
                title={`Commissions abonnements (${formatMoney(commissionsData.totals.subscriptions, currency)})`}
              >
                {commissionsData.recentSubscriptionCycles.length === 0 ? (
                  <GroupedRow label="Aucun cycle d'abonnement distribué" value="—" />
                ) : (
                  commissionsData.recentSubscriptionCycles.map((cycle) => (
                    <GroupedRow
                      key={cycle.id}
                      label={`Période ${cycle.periodKey} (${cycle.allocationMode} · ${cycle.commissionPercent} % sur ${formatMoney(cycle.grossPoolAmount, cycle.currency)})`}
                      value={`+${formatMoney(cycle.commissionAmount, cycle.currency)}`}
                    />
                  ))
                )}
              </GroupedList>
            </>
          )}
        </div>
      )}
    </div>
  );
}
