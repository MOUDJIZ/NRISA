import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { Eye, RefreshCw } from 'lucide-react';
import { AdminApiError, type AdminInternalRole } from '../api/adminAuth';
import type {
  AdminRoleAttachment,
  AdminRoleRequestItem,
  AdminRoleRequestsClient,
  AdminRoleRequestsResponse,
  RequestedRole,
  RoleRequestStatus,
} from '../api/adminRoleRequests';
import { GroupedList, GroupedRow, HigButton, HigTextField, StateView } from './HigComponents';

interface RoleRequestsPanelProps {
  roleRequestsClient: AdminRoleRequestsClient;
  accessToken: string;
  internalRole: AdminInternalRole;
  onSessionExpired: (message: string) => void;
  onRequireReauth: (pendingAction: () => void) => void;
}

const STATUS_LABELS: Record<RoleRequestStatus, string> = {
  pending: 'En attente',
  approved: 'Acceptée',
  rejected: 'Refusée',
  suspended: 'Suspendue',
};

const ROLE_LABELS: Record<RequestedRole, string> = {
  seller: 'Vendeur',
  courier: 'Livreur',
};

export function RoleRequestsPanel({
  roleRequestsClient,
  accessToken,
  internalRole,
  onSessionExpired,
  onRequireReauth,
}: RoleRequestsPanelProps) {
  const canReview = internalRole === 'super_admin' || internalRole === 'moderator';

  const [statusFilter, setStatusFilter] = useState<RoleRequestStatus | ''>('');
  const [roleFilter, setRoleFilter] = useState<RequestedRole | ''>('');
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [data, setData] = useState<AdminRoleRequestsResponse | null>(null);

  const [reasonModal, setReasonModal] = useState<{
    mode: 'reject' | 'suspend';
    item: AdminRoleRequestItem;
  } | null>(null);
  const [reasonText, setReasonText] = useState('');
  const [reasonError, setReasonError] = useState<string | null>(null);

  const [previewAttachment, setPreviewAttachment] = useState<{
    fileName: string;
    mimeType: string;
    url: string;
  } | null>(null);

  useEffect(() => {
    return () => {
      if (previewAttachment) {
        URL.revokeObjectURL(previewAttachment.url);
      }
    };
  }, [previewAttachment]);

  const loadRequests = useCallback(async () => {
    if (!canReview) {
      setLoading(false);
      return;
    }

    setLoading(true);
    setError(null);
    try {
      const res = await roleRequestsClient.list(accessToken, {
        ...(statusFilter ? { status: statusFilter } : {}),
        ...(roleFilter ? { role: roleFilter } : {}),
      });
      setData(res);
    } catch (err) {
      if (err instanceof AdminApiError && err.statusCode === 401) {
        onSessionExpired(err.message);
        return;
      }
      setError(
        err instanceof AdminApiError ? err.message : 'Impossible de charger les demandes.',
      );
    } finally {
      setLoading(false);
    }
  }, [accessToken, canReview, onSessionExpired, roleFilter, roleRequestsClient, statusFilter]);

  useEffect(() => {
    void loadRequests();
  }, [loadRequests]);

  const runDecision = useCallback(
    async (
      requestId: string,
      action: () => Promise<AdminRoleRequestItem>,
      retryFactory: () => void,
    ) => {
      setBusyId(requestId);
      setError(null);
      try {
        await action();
        await loadRequests();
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
    [loadRequests, onRequireReauth, onSessionExpired],
  );

  function handleApprove(item: AdminRoleRequestItem) {
    const retry = () => handleApprove(item);
    void runDecision(item.id, () => roleRequestsClient.approve(accessToken, item.id), retry);
  }

  function handleReasonSubmit(event: FormEvent) {
    event.preventDefault();
    if (!reasonModal) return;

    const cleanReason = reasonText.trim();
    if (cleanReason.length < 5) {
      setReasonError('Veuillez saisir un motif détaillé (5 caractères minimum).');
      return;
    }

    const modalSnapshot = reasonModal;
    setReasonModal(null);
    setReasonText('');
    setReasonError(null);

    const exec = () => {
      void runDecision(
        modalSnapshot.item.id,
        () =>
          modalSnapshot.mode === 'reject'
            ? roleRequestsClient.reject(accessToken, modalSnapshot.item.id, cleanReason)
            : roleRequestsClient.suspend(accessToken, modalSnapshot.item.id, cleanReason),
        exec,
      );
    };
    exec();
  }

  async function handleViewAttachment(item: AdminRoleRequestItem, att: AdminRoleAttachment) {
    setError(null);
    try {
      const blob = await roleRequestsClient.fetchAttachmentBlob(accessToken, item.id, att.id);
      const url = URL.createObjectURL(blob);
      setPreviewAttachment((prev) => {
        if (prev) URL.revokeObjectURL(prev.url);
        return { fileName: att.fileName, mimeType: att.mimeType, url };
      });
    } catch (err) {
      if (err instanceof AdminApiError && err.statusCode === 401) {
        onSessionExpired(err.message);
        return;
      }
      setError(err instanceof AdminApiError ? err.message : "Impossible d'ouvrir la pièce.");
    }
  }

  if (!canReview) {
    return (
      <StateView
        title="Accès réservé à la modération"
        description="Seuls les administrateurs super-admin ou modérateur peuvent valider les demandes vendeur et livreur."
      />
    );
  }

  return (
    <div style={{ display: 'grid', gap: 16 }}>
      {data && (
        <GroupedList title="Répartition des demandes">
          <GroupedRow label="En attente" value={data.countsByStatus.pending} />
          <GroupedRow label="Acceptées" value={data.countsByStatus.approved} />
          <GroupedRow label="Refusées" value={data.countsByStatus.rejected} />
          <GroupedRow label="Suspendues" value={data.countsByStatus.suspended} />
        </GroupedList>
      )}

      <div
        className="nrisa-card-group"
        style={{ padding: 16, display: 'flex', flexWrap: 'wrap', gap: 12, alignItems: 'flex-end' }}
      >
        <div style={{ flex: '1 1 180px', display: 'flex', flexDirection: 'column', gap: 6 }}>
          <label htmlFor="req-status-filter" style={{ fontSize: 13, fontWeight: 600 }}>
            Statut
          </label>
          <select
            id="req-status-filter"
            className="nrisa-input"
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value as RoleRequestStatus | '')}
          >
            <option value="">Tous les statuts</option>
            <option value="pending">En attente</option>
            <option value="approved">Acceptées</option>
            <option value="rejected">Refusées</option>
            <option value="suspended">Suspendues</option>
          </select>
        </div>

        <div style={{ flex: '1 1 180px', display: 'flex', flexDirection: 'column', gap: 6 }}>
          <label htmlFor="req-role-filter" style={{ fontSize: 13, fontWeight: 600 }}>
            Type de demande
          </label>
          <select
            id="req-role-filter"
            className="nrisa-input"
            value={roleFilter}
            onChange={(e) => setRoleFilter(e.target.value as RequestedRole | '')}
          >
            <option value="">Vendeurs et livreurs</option>
            <option value="seller">Vendeur</option>
            <option value="courier">Livreur</option>
          </select>
        </div>

        <HigButton type="button" variant="secondary" onClick={() => void loadRequests()} disabled={loading}>
          <RefreshCw size={16} aria-hidden="true" />
          <span>Actualiser</span>
        </HigButton>
      </div>

      {error && (
        <div role="alert" className="nrisa-alert-error">
          {error}
        </div>
      )}

      {loading ? (
        <StateView title="Demandes" description="Chargement des dossiers vendeur et livreur…" />
      ) : !data || data.requests.length === 0 ? (
        <StateView
          title="Aucune demande"
          description="Aucune demande vendeur ou livreur ne correspond aux filtres sélectionnés."
        />
      ) : (
        <div style={{ display: 'grid', gap: 14 }}>
          {data.requests.map((item) => {
            const isBusy = busyId === item.id;
            return (
              <div key={item.id} className="nrisa-card-group" style={{ padding: 16, marginBottom: 0 }}>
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
                    <div style={{ fontSize: 16, fontWeight: 700 }}>{item.userFullName}</div>
                    <div style={{ fontSize: 13, color: 'var(--nrisa-text-secondary)' }}>
                      {item.userEmail ?? item.userPhone ?? item.userId}
                    </div>
                  </div>
                  <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                    <span className="nrisa-role-badge">{ROLE_LABELS[item.requestedRole]}</span>
                    <span className="nrisa-role-badge">{STATUS_LABELS[item.status]}</span>
                  </div>
                </div>

                <div
                  style={{
                    marginTop: 12,
                    fontSize: 13,
                    color: 'var(--nrisa-text-secondary)',
                    display: 'grid',
                    gap: 4,
                  }}
                >
                  {Object.entries(item.payload).map(([k, v]) => (
                    <div key={k}>
                      <strong style={{ color: 'var(--nrisa-text-primary)' }}>{k} :</strong>{' '}
                      {String(v)}
                    </div>
                  ))}
                  {item.rejectionReason && (
                    <div style={{ color: 'var(--nrisa-danger)', marginTop: 4 }}>
                      <strong>Motif :</strong> {item.rejectionReason}
                    </div>
                  )}
                </div>

                {item.attachments.length > 0 && (
                  <div style={{ marginTop: 12, display: 'flex', flexWrap: 'wrap', gap: 8 }}>
                    {item.attachments.map((att) => (
                      <HigButton
                        key={att.id}
                        type="button"
                        variant="secondary"
                        disabled={isBusy}
                        onClick={() => void handleViewAttachment(item, att)}
                      >
                        <Eye size={15} aria-hidden="true" />
                        <span>
                          {att.docType} ({att.fileName})
                        </span>
                      </HigButton>
                    ))}
                  </div>
                )}

                <div style={{ marginTop: 14, display: 'flex', flexWrap: 'wrap', gap: 8 }}>
                  {(item.status === 'pending' || item.status === 'suspended') && (
                    <HigButton
                      type="button"
                      disabled={isBusy}
                      onClick={() => handleApprove(item)}
                    >
                      {item.status === 'suspended' ? 'Réactiver' : 'Accepter'}
                    </HigButton>
                  )}

                  {item.status === 'pending' && (
                    <HigButton
                      type="button"
                      variant="secondary"
                      disabled={isBusy}
                      onClick={() => {
                        setReasonText('');
                        setReasonError(null);
                        setReasonModal({ mode: 'reject', item });
                      }}
                    >
                      Refuser
                    </HigButton>
                  )}

                  {(item.status === 'pending' || item.status === 'approved') && (
                    <HigButton
                      type="button"
                      variant="secondary"
                      disabled={isBusy}
                      onClick={() => {
                        setReasonText('');
                        setReasonError(null);
                        setReasonModal({ mode: 'suspend', item });
                      }}
                    >
                      Suspendre
                    </HigButton>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}

      {reasonModal && (
        <div className="nrisa-modal-backdrop" role="dialog" aria-modal="true" aria-labelledby="reason-title">
          <div className="nrisa-modal-sheet">
            <h2 id="reason-title" style={{ margin: '0 0 8px', fontSize: 20, fontWeight: 700 }}>
              {reasonModal.mode === 'reject'
                ? 'Refuser la demande'
                : 'Suspendre cet accès'}
            </h2>
            <p className="nrisa-subtitle" style={{ marginBottom: 14 }}>
              Indiquez le motif communiqué à {reasonModal.item.userFullName}.
            </p>
            {reasonError && (
              <div role="alert" className="nrisa-alert-error">
                {reasonError}
              </div>
            )}
            <form onSubmit={handleReasonSubmit} style={{ display: 'grid', gap: 14 }}>
              <HigTextField
                label="Motif obligatoire"
                placeholder="Pièce d'identité illisible ou expirée"
                value={reasonText}
                onChange={(e) => setReasonText(e.target.value)}
              />
              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 10 }}>
                <HigButton
                  type="button"
                  variant="secondary"
                  onClick={() => setReasonModal(null)}
                >
                  Annuler
                </HigButton>
                <HigButton type="submit">
                  {reasonModal.mode === 'reject' ? 'Confirmer le refus' : 'Confirmer la suspension'}
                </HigButton>
              </div>
            </form>
          </div>
        </div>
      )}

      {previewAttachment && (
        <div className="nrisa-modal-backdrop" role="dialog" aria-modal="true" aria-labelledby="preview-title">
          <div className="nrisa-modal-sheet" style={{ maxWidth: 640 }}>
            <h2 id="preview-title" style={{ margin: '0 0 12px', fontSize: 18, fontWeight: 700 }}>
              Pièce justificative : {previewAttachment.fileName}
            </h2>
            {previewAttachment.mimeType.startsWith('image/') ? (
              <img
                src={previewAttachment.url}
                alt={previewAttachment.fileName}
                style={{ width: '100%', maxHeight: 420, objectFit: 'contain', borderRadius: 8 }}
              />
            ) : (
              <p className="nrisa-subtitle">
                Document déchiffré ({previewAttachment.mimeType}) prêt à être consulté.
              </p>
            )}
            <div style={{ marginTop: 14, display: 'flex', justifyContent: 'flex-end', gap: 10 }}>
              <a
                href={previewAttachment.url}
                download={previewAttachment.fileName}
                className="nrisa-btn nrisa-btn-secondary"
                style={{ textDecoration: 'none' }}
              >
                Télécharger
              </a>
              <HigButton
                type="button"
                onClick={() => {
                  URL.revokeObjectURL(previewAttachment.url);
                  setPreviewAttachment(null);
                }}
              >
                Fermer
              </HigButton>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
