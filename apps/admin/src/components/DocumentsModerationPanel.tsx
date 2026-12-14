import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { Eye, FileText, RefreshCw } from 'lucide-react';
import { AdminApiError, type AdminInternalRole } from '../api/adminAuth';
import type {
  AdminDocumentItem,
  AdminDocumentsClient,
  AdminDocumentsResponse,
  DocumentType,
  DocumentValidationStatus,
} from '../api/adminDocuments';
import { GroupedList, GroupedRow, HigButton, HigTextField, StateView } from './HigComponents';

interface DocumentsModerationPanelProps {
  documentsClient: AdminDocumentsClient;
  accessToken: string;
  internalRole: AdminInternalRole;
  onSessionExpired: (message: string) => void;
  onRequireReauth: (pendingAction: () => void) => void;
}

const STATUS_LABELS: Record<DocumentValidationStatus, string> = {
  pending: 'En attente',
  approved: 'Publié',
  rejected: 'Refusé',
  withdrawn: 'Retiré',
};

const TYPE_LABELS: Record<DocumentType, string> = {
  physical: 'Physique',
  digital: 'Numérique',
};

function formatPrice(amount: number, currency: string): string {
  if (amount <= 0) return 'Gratuit';
  return `${amount.toLocaleString('fr-FR')} ${currency}`;
}

export function DocumentsModerationPanel({
  documentsClient,
  accessToken,
  internalRole,
  onSessionExpired,
  onRequireReauth,
}: DocumentsModerationPanelProps) {
  const canModerate = internalRole === 'super_admin' || internalRole === 'moderator';

  const [statusFilter, setStatusFilter] = useState<DocumentValidationStatus | ''>('');
  const [typeFilter, setTypeFilter] = useState<DocumentType | ''>('');
  const [searchText, setSearchText] = useState('');
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [data, setData] = useState<AdminDocumentsResponse | null>(null);

  const [rejectModalDoc, setRejectModalDoc] = useState<AdminDocumentItem | null>(null);
  const [rejectReason, setRejectReason] = useState('');
  const [rejectError, setRejectError] = useState<string | null>(null);

  const [withdrawModalDoc, setWithdrawModalDoc] = useState<AdminDocumentItem | null>(null);
  const [withdrawReason, setWithdrawReason] = useState('');
  const [withdrawError, setWithdrawError] = useState<string | null>(null);

  const [previewMedia, setPreviewMedia] = useState<{
    title: string;
    kind: 'cover' | 'pdf';
    url: string;
  } | null>(null);

  useEffect(() => {
    return () => {
      if (previewMedia) {
        URL.revokeObjectURL(previewMedia.url);
      }
    };
  }, [previewMedia]);

  const loadDocuments = useCallback(async () => {
    if (!canModerate) {
      setLoading(false);
      return;
    }

    setLoading(true);
    setError(null);
    try {
      const res = await documentsClient.list(accessToken, {
        ...(statusFilter ? { status: statusFilter } : {}),
        ...(typeFilter ? { type: typeFilter } : {}),
        ...(searchText.trim() ? { q: searchText.trim() } : {}),
      });
      setData(res);
    } catch (err) {
      if (err instanceof AdminApiError && err.statusCode === 401) {
        onSessionExpired(err.message);
        return;
      }
      setError(
        err instanceof AdminApiError ? err.message : 'Impossible de charger les documents.',
      );
    } finally {
      setLoading(false);
    }
  }, [accessToken, canModerate, documentsClient, onSessionExpired, searchText, statusFilter, typeFilter]);

  useEffect(() => {
    void loadDocuments();
  }, [loadDocuments]);

  const runDecision = useCallback(
    async (
      docId: string,
      action: () => Promise<AdminDocumentItem>,
      retryFactory: () => void,
    ) => {
      setBusyId(docId);
      setError(null);
      try {
        await action();
        await loadDocuments();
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
    [loadDocuments, onRequireReauth, onSessionExpired],
  );

  function handleApprove(doc: AdminDocumentItem) {
    const retry = () => handleApprove(doc);
    void runDecision(doc.id, () => documentsClient.approve(accessToken, doc.id), retry);
  }

  function handleRejectSubmit(event: FormEvent) {
    event.preventDefault();
    if (!rejectModalDoc) return;

    const cleanReason = rejectReason.trim();
    if (cleanReason.length < 5) {
      setRejectError('Veuillez saisir un motif d’au moins 5 caractères.');
      return;
    }

    const target = rejectModalDoc;
    setRejectModalDoc(null);
    setRejectReason('');
    setRejectError(null);

    const retry = () => {
      void runDecision(
        target.id,
        () => documentsClient.reject(accessToken, target.id, cleanReason),
        retry,
      );
    };

    void runDecision(
      target.id,
      () => documentsClient.reject(accessToken, target.id, cleanReason),
      retry,
    );
  }

  function handleWithdrawSubmit(event: FormEvent) {
    event.preventDefault();
    if (!withdrawModalDoc) return;

    const cleanReason = withdrawReason.trim();
    if (cleanReason.length < 5) {
      setWithdrawError('Veuillez saisir un motif de retrait d’au moins 5 caractères.');
      return;
    }

    const target = withdrawModalDoc;
    setWithdrawModalDoc(null);
    setWithdrawReason('');
    setWithdrawError(null);

    const retry = () => {
      void runDecision(
        target.id,
        () => documentsClient.withdraw(accessToken, target.id, cleanReason),
        retry,
      );
    };

    void runDecision(
      target.id,
      () => documentsClient.withdraw(accessToken, target.id, cleanReason),
      retry,
    );
  }

  async function handlePreview(doc: AdminDocumentItem, kind: 'cover' | 'pdf') {
    setBusyId(doc.id);
    setError(null);
    try {
      const blob =
        kind === 'cover'
          ? await documentsClient.fetchCoverBlob(accessToken, doc.id)
          : await documentsClient.fetchPdfBlob(accessToken, doc.id);
      const url = URL.createObjectURL(blob);
      setPreviewMedia((prev) => {
        if (prev) URL.revokeObjectURL(prev.url);
        return { title: doc.title, kind, url };
      });
    } catch (err) {
      if (err instanceof AdminApiError && err.statusCode === 401) {
        onSessionExpired(err.message);
        return;
      }
      setError(
        err instanceof AdminApiError
          ? err.message
          : 'Impossible de prévisualiser le fichier.',
      );
    } finally {
      setBusyId(null);
    }
  }

  if (!canModerate) {
    return (
      <StateView
        title="Accès réservé à la modération"
        description="Seuls les rôles Super-admin et Modérateur peuvent valider ou refuser les documents des vendeurs."
      />
    );
  }

  return (
    <div style={{ display: 'grid', gap: 18 }}>
      <GroupedList title="Réglage et file de modération">
        <GroupedRow
          label="Mode de validation actif"
          value={
            data?.salesRules.requireDocumentApproval
              ? 'Validation manuelle obligatoire'
              : 'Publication automatique active'
          }
        />
        <GroupedRow label="En attente" value={String(data?.countsByStatus.pending ?? 0)} />
        <GroupedRow label="Publiés" value={String(data?.countsByStatus.approved ?? 0)} />
        <GroupedRow label="Refusés" value={String(data?.countsByStatus.rejected ?? 0)} />
        <GroupedRow label="Retirés" value={String(data?.countsByStatus.withdrawn ?? 0)} />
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
            aria-label="Filtrer par statut"
            className="nrisa-input"
            style={{ width: 'auto', minWidth: 160 }}
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value as DocumentValidationStatus | '')}
          >
            <option value="">Tous les statuts</option>
            <option value="pending">En attente</option>
            <option value="approved">Publiés</option>
            <option value="rejected">Refusés</option>
            <option value="withdrawn">Retirés</option>
          </select>

          <select
            aria-label="Filtrer par format"
            className="nrisa-input"
            style={{ width: 'auto', minWidth: 150 }}
            value={typeFilter}
            onChange={(e) => setTypeFilter(e.target.value as DocumentType | '')}
          >
            <option value="">Tous les formats</option>
            <option value="physical">Physique</option>
            <option value="digital">Numérique</option>
          </select>

          <input
            aria-label="Rechercher un document ou vendeur"
            className="nrisa-input"
            style={{ width: 220 }}
            placeholder="Titre ou vendeur…"
            value={searchText}
            onChange={(e) => setSearchText(e.target.value)}
          />
        </div>

        <HigButton
          type="button"
          variant="secondary"
          disabled={loading}
          onClick={() => void loadDocuments()}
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
          title="Chargement des documents…"
          description="Récupération des documents vendeurs en cours."
        />
      ) : !data || data.documents.length === 0 ? (
        <StateView
          title="Aucun document"
          description="Aucun document ne correspond aux filtres sélectionnés."
        />
      ) : (
        <div style={{ display: 'grid', gap: 12 }}>
          {data.documents.map((doc) => {
            const isBusy = busyId === doc.id;
            const missingPdf = doc.docType === 'digital' && !doc.digitalFile;

            return (
              <div
                key={doc.id}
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
                    <div style={{ fontSize: 16, fontWeight: 700 }}>{doc.title}</div>
                    <div style={{ fontSize: 13, color: 'var(--nrisa-text-secondary)', marginTop: 2 }}>
                      Vendeur : {doc.seller.fullName}
                      {doc.seller.email ? ` · ${doc.seller.email}` : ''}
                      {doc.seller.phone ? ` · ${doc.seller.phone}` : ''}
                    </div>
                  </div>
                  <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
                    {typeof doc.openReportsCount === 'number' && doc.openReportsCount > 0 && (
                      <span
                        className="nrisa-badge"
                        style={{ color: 'var(--nrisa-danger)', fontWeight: 600 }}
                      >
                        {doc.openReportsCount} signalement{doc.openReportsCount > 1 ? 's' : ''}
                      </span>
                    )}
                    <span className="nrisa-badge">{TYPE_LABELS[doc.docType]}</span>
                    <span className="nrisa-badge">{STATUS_LABELS[doc.validationStatus]}</span>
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
                    <strong style={{ color: 'var(--nrisa-text-primary)' }}>Catégorie :</strong>{' '}
                    {doc.category.name} ·{' '}
                    <strong style={{ color: 'var(--nrisa-text-primary)' }}>Prix :</strong>{' '}
                    {formatPrice(doc.priceAmount, doc.currency)} ·{' '}
                    {doc.docType === 'physical'
                      ? `Stock : ${doc.stockQuantity}`
                      : doc.digitalFile
                        ? `PDF : ${doc.digitalFile.pageCount} pages`
                        : 'PDF manquant'}
                  </div>
                  <div>
                    <strong style={{ color: 'var(--nrisa-text-primary)' }}>Résumé :</strong>{' '}
                    {doc.shortSummary}
                  </div>
                  <div>
                    <strong style={{ color: 'var(--nrisa-text-primary)' }}>Description :</strong>{' '}
                    {doc.fullDescription}
                  </div>
                  {missingPdf && (
                    <div style={{ color: 'var(--nrisa-danger)', fontWeight: 500 }}>
                      Fichier PDF non encore téléversé par le vendeur (approbation bloquée tant que le PDF est absent).
                    </div>
                  )}
                  {doc.rejectionReason && (
                    <div style={{ color: 'var(--nrisa-danger)' }}>
                      <strong>
                        {doc.validationStatus === 'withdrawn'
                          ? 'Motif de retrait :'
                          : 'Motif de refus :'}
                      </strong>{' '}
                      {doc.rejectionReason}
                    </div>
                  )}
                </div>

                <div style={{ marginTop: 12, display: 'flex', flexWrap: 'wrap', gap: 8 }}>
                  {doc.hasCover && (
                    <HigButton
                      type="button"
                      variant="secondary"
                      disabled={isBusy}
                      onClick={() => void handlePreview(doc, 'cover')}
                    >
                      <Eye size={15} aria-hidden="true" />
                      <span>Voir la couverture</span>
                    </HigButton>
                  )}

                  {doc.digitalFile && (
                    <HigButton
                      type="button"
                      variant="secondary"
                      disabled={isBusy}
                      onClick={() => void handlePreview(doc, 'pdf')}
                    >
                      <FileText size={15} aria-hidden="true" />
                      <span>Inspecter le PDF ({doc.digitalFile.pageCount} p.)</span>
                    </HigButton>
                  )}

                  {doc.validationStatus !== 'approved' && (
                    <HigButton
                      type="button"
                      disabled={isBusy || missingPdf}
                      onClick={() => handleApprove(doc)}
                    >
                      Approuver et publier
                    </HigButton>
                  )}

                  {doc.validationStatus !== 'withdrawn' && (
                    <HigButton
                      type="button"
                      variant="secondary"
                      disabled={isBusy}
                      onClick={() => {
                        setRejectReason('');
                        setRejectError(null);
                        setRejectModalDoc(doc);
                      }}
                    >
                      Refuser avec motif
                    </HigButton>
                  )}

                  {doc.validationStatus !== 'withdrawn' && (
                    <HigButton
                      type="button"
                      variant="secondary"
                      disabled={isBusy}
                      onClick={() => {
                        setWithdrawReason('');
                        setWithdrawError(null);
                        setWithdrawModalDoc(doc);
                      }}
                    >
                      Retirer du catalogue
                    </HigButton>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}

      {rejectModalDoc && (
        <div
          className="nrisa-modal-backdrop"
          role="dialog"
          aria-modal="true"
          aria-labelledby="doc-reject-title"
        >
          <div className="nrisa-modal-sheet">
            <h2 id="doc-reject-title" style={{ margin: '0 0 8px', fontSize: 20, fontWeight: 700 }}>
              Refuser le document
            </h2>
            <p className="nrisa-subtitle" style={{ marginBottom: 14 }}>
              Indiquez le motif communiqué au vendeur pour « {rejectModalDoc.title} ».
            </p>
            {rejectError && (
              <div role="alert" className="nrisa-alert-error">
                {rejectError}
              </div>
            )}
            <form onSubmit={handleRejectSubmit} style={{ display: 'grid', gap: 14 }}>
              <HigTextField
                label="Motif obligatoire"
                placeholder="Ex. Couverture floue ou pages illisibles dans le PDF"
                value={rejectReason}
                onChange={(e) => setRejectReason(e.target.value)}
              />
              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 10 }}>
                <HigButton
                  type="button"
                  variant="secondary"
                  onClick={() => setRejectModalDoc(null)}
                >
                  Annuler
                </HigButton>
                <HigButton type="submit">Confirmer le refus</HigButton>
              </div>
            </form>
          </div>
        </div>
      )}

      {withdrawModalDoc && (
        <div
          className="nrisa-modal-backdrop"
          role="dialog"
          aria-modal="true"
          aria-labelledby="doc-withdraw-title"
        >
          <div className="nrisa-modal-sheet">
            <h2 id="doc-withdraw-title" style={{ margin: '0 0 8px', fontSize: 20, fontWeight: 700 }}>
              Retirer le document du catalogue
            </h2>
            <p className="nrisa-subtitle" style={{ marginBottom: 14 }}>
              Le document « {withdrawModalDoc.title} » sera immédiatement masqué du catalogue et ne pourra plus être modifié par le vendeur.
            </p>
            {withdrawError && (
              <div role="alert" className="nrisa-alert-error">
                {withdrawError}
              </div>
            )}
            <form onSubmit={handleWithdrawSubmit} style={{ display: 'grid', gap: 14 }}>
              <HigTextField
                label="Motif de retrait obligatoire"
                placeholder="Ex. Contenu litigieux / violation de droits d’auteur avérée"
                value={withdrawReason}
                onChange={(e) => setWithdrawReason(e.target.value)}
              />
              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 10 }}>
                <HigButton
                  type="button"
                  variant="secondary"
                  onClick={() => setWithdrawModalDoc(null)}
                >
                  Annuler
                </HigButton>
                <HigButton type="submit">Confirmer le retrait</HigButton>
              </div>
            </form>
          </div>
        </div>
      )}

      {previewMedia && (
        <div
          className="nrisa-modal-backdrop"
          role="dialog"
          aria-modal="true"
          aria-labelledby="doc-preview-title"
        >
          <div className="nrisa-modal-sheet" style={{ maxWidth: 680 }}>
            <h2 id="doc-preview-title" style={{ margin: '0 0 12px', fontSize: 18, fontWeight: 700 }}>
              {previewMedia.kind === 'cover' ? 'Couverture' : 'Aperçu PDF'} : {previewMedia.title}
            </h2>
            {previewMedia.kind === 'cover' ? (
              <img
                src={previewMedia.url}
                alt={previewMedia.title}
                style={{ width: '100%', maxHeight: 420, objectFit: 'contain', borderRadius: 8 }}
              />
            ) : (
              <p className="nrisa-subtitle">
                Fichier PDF privé chargé pour inspection par la modération.
              </p>
            )}
            <div style={{ marginTop: 14, display: 'flex', justifyContent: 'flex-end', gap: 10 }}>
              <a
                href={previewMedia.url}
                target="_blank"
                rel="noreferrer"
                className="nrisa-btn nrisa-btn-secondary"
                style={{ textDecoration: 'none' }}
              >
                Ouvrir dans un onglet
              </a>
              <HigButton
                type="button"
                onClick={() => {
                  URL.revokeObjectURL(previewMedia.url);
                  setPreviewMedia(null);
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
