import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { Eye, RefreshCw, XCircle } from 'lucide-react';
import { AdminApiError, type AdminInternalRole } from '../api/adminAuth';
import type {
  AdminOrderDetailResponse,
  AdminOrderItem,
  AdminOrdersClient,
  AdminOrdersListResponse,
  AdminOrderStatus,
} from '../api/adminOrders';
import { GroupedList, GroupedRow, HigButton, HigTextField, StateView } from './HigComponents';

interface OrdersManagementPanelProps {
  ordersClient: AdminOrdersClient;
  accessToken: string;
  internalRole: AdminInternalRole;
  onSessionExpired: (message: string) => void;
  onRequireReauth: (pendingAction: () => void) => void;
}

const ORDER_STATUS_LABELS: Record<AdminOrderStatus, string> = {
  pending_payment: 'En attente de paiement',
  paid: 'Payée',
  awaiting_courier: 'Recherche de livreur',
  courier_assigned: 'Livreur attribué',
  picked_up: 'Récupérée',
  in_transit: 'En route',
  delivered: 'Livrée',
  cancelled: 'Annulée',
  disputed: 'Litige',
};

const PAYMENT_METHOD_LABELS: Record<string, string> = {
  wallet: 'Portefeuille NRISA',
  mobile_money: 'Mobile Money',
  card: 'Carte bancaire',
};

export function OrdersManagementPanel({
  ordersClient,
  accessToken,
  internalRole,
  onSessionExpired,
  onRequireReauth,
}: OrdersManagementPanelProps) {
  // super_admin, moderator et finance ont tous orders:view ; seul super_admin a orders:manage
  const canManage = internalRole === 'super_admin';

  const [statusFilter, setStatusFilter] = useState<AdminOrderStatus | ''>('');
  const [paymentFilter, setPaymentFilter] = useState('');
  const [searchText, setSearchText] = useState('');
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [data, setData] = useState<AdminOrdersListResponse | null>(null);

  const [detailData, setDetailData] = useState<AdminOrderDetailResponse | null>(null);
  const [cancelTarget, setCancelTarget] = useState<AdminOrderItem | null>(null);
  const [cancelReason, setCancelReason] = useState('');
  const [cancelError, setCancelError] = useState<string | null>(null);

  const loadOrders = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await ordersClient.list(accessToken, {
        ...(statusFilter ? { status: statusFilter } : {}),
        ...(paymentFilter ? { paymentMethod: paymentFilter } : {}),
        ...(searchText.trim() ? { q: searchText.trim() } : {}),
      });
      setData(res);
    } catch (err) {
      if (err instanceof AdminApiError && err.statusCode === 401) {
        onSessionExpired(err.message);
        return;
      }
      setError(
        err instanceof AdminApiError ? err.message : 'Impossible de charger les commandes.',
      );
    } finally {
      setLoading(false);
    }
  }, [accessToken, onSessionExpired, ordersClient, paymentFilter, searchText, statusFilter]);

  useEffect(() => {
    void loadOrders();
  }, [loadOrders]);

  async function handleInspect(orderId: string) {
    setBusyId(orderId);
    setError(null);
    try {
      const detail = await ordersClient.getDetail(accessToken, orderId);
      setDetailData(detail);
    } catch (err) {
      if (err instanceof AdminApiError && err.statusCode === 401) {
        onSessionExpired(err.message);
        return;
      }
      setError(
        err instanceof AdminApiError ? err.message : 'Impossible de charger le suivi commande.',
      );
    } finally {
      setBusyId(null);
    }
  }

  const executeCancel = useCallback(
    async (order: AdminOrderItem, reason: string) => {
      setBusyId(order.id);
      setError(null);
      setNotice(null);
      try {
        const res = await ordersClient.cancel(accessToken, order.id, reason);
        setNotice(
          `Commande ${order.id} annulée. Remboursement portefeuille : ${res.cancellation.refundAmount.toLocaleString('fr-FR')} ${res.cancellation.currency}.`,
        );
        await loadOrders();
      } catch (err) {
        if (err instanceof AdminApiError && err.statusCode === 401) {
          onSessionExpired(err.message);
          return;
        }
        if (err instanceof AdminApiError && err.code === 'ADMIN_REAUTH_REQUIRED') {
          onRequireReauth(() => {
            void executeCancel(order, reason);
          });
          return;
        }
        setError(err instanceof AdminApiError ? err.message : 'Annulation impossible.');
      } finally {
        setBusyId(null);
      }
    },
    [accessToken, loadOrders, onRequireReauth, onSessionExpired, ordersClient],
  );

  function handleCancelSubmit(event: FormEvent) {
    event.preventDefault();
    if (!cancelTarget) return;
    const cleanReason = cancelReason.trim();
    if (cleanReason.length < 5) {
      setCancelError('Veuillez indiquer un motif d’au moins 5 caractères.');
      return;
    }
    const target = cancelTarget;
    setCancelTarget(null);
    setCancelReason('');
    setCancelError(null);
    void executeCancel(target, cleanReason);
  }

  const activeCount = data
    ? data.countsByStatus.paid +
      data.countsByStatus.awaiting_courier +
      data.countsByStatus.courier_assigned +
      data.countsByStatus.picked_up +
      data.countsByStatus.in_transit
    : 0;

  return (
    <div style={{ display: 'grid', gap: 16 }}>
      {data && (
        <GroupedList title="Synthèse des commandes physiques">
          <GroupedRow label="Commandes en cours" value={activeCount} />
          <GroupedRow label="Livrées" value={data.countsByStatus.delivered} />
          <GroupedRow label="En litige" value={data.countsByStatus.disputed} />
          <GroupedRow label="Annulées" value={data.countsByStatus.cancelled} />
        </GroupedList>
      )}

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
            aria-label="Filtrer par statut de commande"
            className="nrisa-input"
            style={{ width: 'auto', minWidth: 180 }}
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value as AdminOrderStatus | '')}
          >
            <option value="">Tous les statuts</option>
            <option value="paid">Payée</option>
            <option value="awaiting_courier">Recherche de livreur</option>
            <option value="courier_assigned">Livreur attribué</option>
            <option value="picked_up">Récupérée</option>
            <option value="in_transit">En route</option>
            <option value="delivered">Livrée</option>
            <option value="disputed">Litige</option>
            <option value="cancelled">Annulée</option>
          </select>

          <select
            aria-label="Filtrer par moyen de paiement"
            className="nrisa-input"
            style={{ width: 'auto', minWidth: 170 }}
            value={paymentFilter}
            onChange={(e) => setPaymentFilter(e.target.value)}
          >
            <option value="">Tous les paiements</option>
            <option value="wallet">Portefeuille NRISA</option>
            <option value="mobile_money">Mobile Money</option>
            <option value="card">Carte bancaire</option>
          </select>

          <input
            aria-label="Rechercher une commande"
            className="nrisa-input"
            style={{ width: 240 }}
            placeholder="N° commande, document, client…"
            value={searchText}
            onChange={(e) => setSearchText(e.target.value)}
          />
        </div>

        <HigButton
          type="button"
          variant="secondary"
          disabled={loading}
          onClick={() => void loadOrders()}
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
        <StateView title="Commandes" description="Chargement des commandes physiques…" />
      ) : !data || data.orders.length === 0 ? (
        <StateView
          title="Aucune commande"
          description="Aucune commande ne correspond aux filtres sélectionnés."
        />
      ) : (
        <GroupedList title={`Commandes (${data.total})`}>
          {data.orders.map((order) => {
            const isBusy = busyId === order.id;
            return (
              <div
                key={order.id}
                className="nrisa-row"
                style={{ alignItems: 'flex-start', flexWrap: 'wrap', gap: 12 }}
              >
                <div style={{ display: 'grid', gap: 4, flex: '1 1 320px' }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                    <strong style={{ fontSize: 15 }}>
                      {order.document.title} (x{order.quantity})
                    </strong>
                    <span className="nrisa-role-badge">{ORDER_STATUS_LABELS[order.status]}</span>
                    {order.openDisputesCount > 0 && (
                      <span
                        className="nrisa-role-badge"
                        style={{
                          background: 'color-mix(in srgb, var(--nrisa-danger) 14%, transparent)',
                          color: 'var(--nrisa-danger)',
                        }}
                      >
                        {order.openDisputesCount} litige{order.openDisputesCount > 1 ? 's' : ''}
                      </span>
                    )}
                  </div>
                  <span style={{ fontSize: 13, color: 'var(--nrisa-text-secondary)' }}>
                    {order.id} · Client : {order.buyer.fullName}
                    {order.buyer.phone ? ` (${order.buyer.phone})` : ''} · Vendeur :{' '}
                    {order.seller.fullName}
                  </span>
                  <span style={{ fontSize: 12, color: 'var(--nrisa-text-secondary)' }}>
                    Total : {order.totalAmount.toLocaleString('fr-FR')} {order.currency} (livraison{' '}
                    {order.deliveryFee.toLocaleString('fr-FR')} {order.currency}, commission{' '}
                    {order.commissionAmount.toLocaleString('fr-FR')} {order.currency}) ·{' '}
                    {PAYMENT_METHOD_LABELS[order.paymentMethod] ?? order.paymentMethod}
                    {order.delivery?.courierName ? ` · Livreur : ${order.delivery.courierName}` : ''}
                  </span>
                </div>

                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
                  <HigButton
                    type="button"
                    variant="secondary"
                    disabled={isBusy}
                    onClick={() => void handleInspect(order.id)}
                  >
                    <Eye size={15} aria-hidden="true" />
                    <span>Suivi</span>
                  </HigButton>

                  {canManage && order.canCancel && (
                    <HigButton
                      type="button"
                      variant="secondary"
                      disabled={isBusy}
                      onClick={() => {
                        setCancelTarget(order);
                        setCancelReason('');
                        setCancelError(null);
                      }}
                    >
                      <XCircle size={15} aria-hidden="true" />
                      <span>Annuler & rembourser</span>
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
          aria-labelledby="order-detail-title"
        >
          <div className="nrisa-modal-sheet" style={{ maxWidth: 620, maxHeight: '85vh', overflowY: 'auto' }}>
            <h2 id="order-detail-title" style={{ margin: '0 0 8px', fontSize: 20, fontWeight: 700 }}>
              Commande {detailData.order.id}
            </h2>
            <p className="nrisa-subtitle" style={{ marginBottom: 14 }}>
              {detailData.order.document.title} · Statut :{' '}
              {ORDER_STATUS_LABELS[detailData.order.status]}
            </p>

            <GroupedList title="Détails financiers & livraison">
              <GroupedRow
                label="Client"
                value={`${detailData.order.buyer.fullName} ${detailData.order.buyer.phone ? `(${detailData.order.buyer.phone})` : ''}`}
              />
              <GroupedRow label="Vendeur" value={detailData.order.seller.fullName} />
              <GroupedRow
                label="Adresse"
                value={`${detailData.order.deliveryAddress.address}${detailData.order.deliveryAddress.city ? `, ${detailData.order.deliveryAddress.city}` : ''}`}
              />
              <GroupedRow
                label="Montant total"
                value={`${detailData.order.totalAmount.toLocaleString('fr-FR')} ${detailData.order.currency}`}
              />
              {detailData.order.delivery && (
                <GroupedRow
                  label="Livreur"
                  value={
                    detailData.order.delivery.courierName
                      ? `${detailData.order.delivery.courierName} (${detailData.order.delivery.status})`
                      : `En attente (${detailData.order.delivery.status})`
                  }
                />
              )}
            </GroupedList>

            <GroupedList title="Progression">
              {detailData.steps.map((step) => (
                <GroupedRow
                  key={step.code}
                  label={step.label}
                  value={
                    step.current
                      ? 'En cours'
                      : step.completed
                        ? step.reachedAt ?? 'Validée'
                        : 'À venir'
                  }
                />
              ))}
            </GroupedList>

            {detailData.disputes.length > 0 && (
              <GroupedList title="Litiges associés">
                {detailData.disputes.map((d) => (
                  <GroupedRow key={d.id} label={`${d.category} (${d.status})`} value={d.reason} />
                ))}
              </GroupedList>
            )}

            <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
              <HigButton type="button" onClick={() => setDetailData(null)}>
                Fermer
              </HigButton>
            </div>
          </div>
        </div>
      )}

      {cancelTarget && (
        <div
          className="nrisa-modal-backdrop"
          role="dialog"
          aria-modal="true"
          aria-labelledby="order-cancel-title"
        >
          <div className="nrisa-modal-sheet">
            <h2 id="order-cancel-title" style={{ margin: '0 0 8px', fontSize: 20, fontWeight: 700 }}>
              Annuler la commande
            </h2>
            <p className="nrisa-subtitle" style={{ marginBottom: 14 }}>
              La commande {cancelTarget.id} ({cancelTarget.totalAmount.toLocaleString('fr-FR')}{' '}
              {cancelTarget.currency}) sera annulée et remboursée dans le portefeuille du client.
            </p>
            {cancelError && (
              <div role="alert" className="nrisa-alert-error">
                {cancelError}
              </div>
            )}
            <form onSubmit={handleCancelSubmit} style={{ display: 'grid', gap: 14 }}>
              <HigTextField
                label="Motif d'annulation obligatoire"
                placeholder="Ex. Incident de livraison confirmé par le support"
                value={cancelReason}
                onChange={(e) => setCancelReason(e.target.value)}
              />
              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 10 }}>
                <HigButton
                  type="button"
                  variant="secondary"
                  onClick={() => setCancelTarget(null)}
                >
                  Annuler
                </HigButton>
                <HigButton type="submit">Confirmer l&apos;annulation</HigButton>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
