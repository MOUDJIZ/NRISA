import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { Eye, RefreshCw, ShieldBan, UserCheck } from 'lucide-react';
import { AdminApiError, type AdminInternalRole } from '../api/adminAuth';
import type {
  AdminUserDetailResponse,
  AdminUserItem,
  AdminUsersClient,
  AdminUsersListResponse,
  AdminUserStatus,
} from '../api/adminUsers';
import { GroupedList, GroupedRow, HigButton, HigTextField, StateView } from './HigComponents';

interface UsersManagementPanelProps {
  usersClient: AdminUsersClient;
  accessToken: string;
  internalRole: AdminInternalRole;
  onSessionExpired: (message: string) => void;
  onRequireReauth: (pendingAction: () => void) => void;
}

const STATUS_LABELS: Record<AdminUserStatus, string> = {
  active: 'Actif',
  suspended: 'Suspendu',
  deleted: 'Supprimé',
};

const ROLE_LABELS: Record<string, string> = {
  client: 'Client',
  seller: 'Vendeur',
  courier: 'Livreur',
  admin: 'Admin',
};

export function UsersManagementPanel({
  usersClient,
  accessToken,
  internalRole,
  onSessionExpired,
  onRequireReauth,
}: UsersManagementPanelProps) {
  const canView = internalRole === 'super_admin' || internalRole === 'moderator';
  const canManage = internalRole === 'super_admin';

  const [roleFilter, setRoleFilter] = useState('');
  const [statusFilter, setStatusFilter] = useState<AdminUserStatus | ''>('');
  const [searchText, setSearchText] = useState('');
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [data, setData] = useState<AdminUsersListResponse | null>(null);

  const [detailData, setDetailData] = useState<AdminUserDetailResponse | null>(null);
  const [suspendTarget, setSuspendTarget] = useState<AdminUserItem | null>(null);
  const [suspendReason, setSuspendReason] = useState('');
  const [suspendError, setSuspendError] = useState<string | null>(null);

  const [rolesTarget, setRolesTarget] = useState<AdminUserItem | null>(null);
  const [roleSeller, setRoleSeller] = useState(false);
  const [roleCourier, setRoleCourier] = useState(false);
  const [rolesReason, setRolesReason] = useState('');

  const loadUsers = useCallback(async () => {
    if (!canView) {
      setLoading(false);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const res = await usersClient.list(accessToken, {
        ...(roleFilter ? { role: roleFilter } : {}),
        ...(statusFilter ? { status: statusFilter } : {}),
        ...(searchText.trim() ? { q: searchText.trim() } : {}),
      });
      setData(res);
    } catch (err) {
      if (err instanceof AdminApiError && err.statusCode === 401) {
        onSessionExpired(err.message);
        return;
      }
      setError(
        err instanceof AdminApiError ? err.message : 'Impossible de charger les utilisateurs.',
      );
    } finally {
      setLoading(false);
    }
  }, [accessToken, canView, onSessionExpired, roleFilter, searchText, statusFilter, usersClient]);

  useEffect(() => {
    void loadUsers();
  }, [loadUsers]);

  const runMutation = useCallback(
    async (
      userId: string,
      action: () => Promise<unknown>,
      successMessage: string,
      retryFactory: () => void,
    ) => {
      setBusyId(userId);
      setError(null);
      setNotice(null);
      try {
        await action();
        setNotice(successMessage);
        await loadUsers();
      } catch (err) {
        if (err instanceof AdminApiError && err.statusCode === 401) {
          onSessionExpired(err.message);
          return;
        }
        if (err instanceof AdminApiError && err.code === 'ADMIN_REAUTH_REQUIRED') {
          onRequireReauth(retryFactory);
          return;
        }
        setError(err instanceof AdminApiError ? err.message : 'Opération impossible.');
      } finally {
        setBusyId(null);
      }
    },
    [loadUsers, onRequireReauth, onSessionExpired],
  );

  async function handleInspect(userId: string) {
    setBusyId(userId);
    setError(null);
    try {
      const detail = await usersClient.getDetail(accessToken, userId);
      setDetailData(detail);
    } catch (err) {
      if (err instanceof AdminApiError && err.statusCode === 401) {
        onSessionExpired(err.message);
        return;
      }
      setError(
        err instanceof AdminApiError
          ? err.message
          : 'Impossible de charger le détail du compte.',
      );
    } finally {
      setBusyId(null);
    }
  }

  function handleSuspendSubmit(event: FormEvent) {
    event.preventDefault();
    if (!suspendTarget) return;
    const cleanReason = suspendReason.trim();
    if (cleanReason.length < 5) {
      setSuspendError('Veuillez saisir un motif d’au moins 5 caractères.');
      return;
    }
    const target = suspendTarget;
    setSuspendTarget(null);
    setSuspendReason('');
    setSuspendError(null);

    const retry = () => {
      void runMutation(
        target.id,
        () => usersClient.suspend(accessToken, target.id, cleanReason),
        `Compte de ${target.fullName} suspendu.`,
        retry,
      );
    };
    retry();
  }

  function handleReactivate(user: AdminUserItem) {
    const retry = () => {
      void runMutation(
        user.id,
        () => usersClient.reactivate(accessToken, user.id, 'Réactivation depuis le panneau admin'),
        `Compte de ${user.fullName} réactivé.`,
        retry,
      );
    };
    retry();
  }

  function handleRolesSubmit(event: FormEvent) {
    event.preventDefault();
    if (!rolesTarget) return;
    const target = rolesTarget;
    const nextRoles = ['client'];
    if (roleSeller) nextRoles.push('seller');
    if (roleCourier) nextRoles.push('courier');
    const cleanReason = rolesReason.trim() || undefined;
    setRolesTarget(null);
    setRolesReason('');

    const retry = () => {
      void runMutation(
        target.id,
        () => usersClient.updateRoles(accessToken, target.id, nextRoles, cleanReason),
        `Rôles de ${target.fullName} mis à jour.`,
        retry,
      );
    };
    retry();
  }

  if (!canView) {
    return (
      <StateView
        title="Accès réservé Super-admin et Modérateur"
        description="Votre rôle interne ne permet pas de consulter le répertoire des utilisateurs."
      />
    );
  }

  return (
    <div style={{ display: 'grid', gap: 16 }}>
      {data && (
        <GroupedList title="Synthèse des comptes utilisateurs">
          <GroupedRow label="Comptes actifs" value={data.countsByStatus.active} />
          <GroupedRow label="Comptes suspendus" value={data.countsByStatus.suspended} />
          <GroupedRow
            label="Répartition par rôle"
            value={`${data.countsByRole.client} clients · ${data.countsByRole.seller} vendeurs · ${data.countsByRole.courier} livreurs`}
          />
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
            aria-label="Filtrer par rôle utilisateur"
            className="nrisa-input"
            style={{ width: 'auto', minWidth: 150 }}
            value={roleFilter}
            onChange={(e) => setRoleFilter(e.target.value)}
          >
            <option value="">Tous les rôles</option>
            <option value="client">Client</option>
            <option value="seller">Vendeur</option>
            <option value="courier">Livreur</option>
            <option value="admin">Admin</option>
          </select>

          <select
            aria-label="Filtrer par statut utilisateur"
            className="nrisa-input"
            style={{ width: 'auto', minWidth: 150 }}
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value as AdminUserStatus | '')}
          >
            <option value="">Tous les statuts</option>
            <option value="active">Actifs</option>
            <option value="suspended">Suspendus</option>
            <option value="deleted">Supprimés</option>
          </select>

          <input
            aria-label="Rechercher un utilisateur"
            className="nrisa-input"
            style={{ width: 240 }}
            placeholder="Nom, e-mail, téléphone ou ID…"
            value={searchText}
            onChange={(e) => setSearchText(e.target.value)}
          />
        </div>

        <HigButton
          type="button"
          variant="secondary"
          disabled={loading}
          onClick={() => void loadUsers()}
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
        <StateView title="Utilisateurs" description="Chargement des comptes utilisateurs…" />
      ) : !data || data.users.length === 0 ? (
        <StateView
          title="Aucun utilisateur"
          description="Aucun compte ne correspond aux filtres sélectionnés."
        />
      ) : (
        <GroupedList title={`Utilisateurs (${data.total})`}>
          {data.users.map((user) => {
            const isBusy = busyId === user.id;
            const isAdminAccount = user.roles.includes('admin');
            return (
              <div
                key={user.id}
                className="nrisa-row"
                style={{ alignItems: 'flex-start', flexWrap: 'wrap', gap: 12 }}
              >
                <div style={{ display: 'grid', gap: 4, flex: '1 1 300px' }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                    <strong style={{ fontSize: 15 }}>{user.fullName}</strong>
                    <span className="nrisa-role-badge">
                      {STATUS_LABELS[user.status]}
                    </span>
                    {user.roles.map((r) => (
                      <span
                        key={r}
                        className="nrisa-role-badge"
                        style={{
                          background: 'var(--nrisa-bg-secondary)',
                          color: 'var(--nrisa-text-primary)',
                        }}
                      >
                        {ROLE_LABELS[r] ?? r}
                      </span>
                    ))}
                    {user.courierOnline && (
                      <span
                        className="nrisa-role-badge"
                        style={{
                          background: 'color-mix(in srgb, var(--nrisa-success) 16%, transparent)',
                          color: 'var(--nrisa-success)',
                        }}
                      >
                        En ligne
                      </span>
                    )}
                  </div>
                  <span style={{ fontSize: 13, color: 'var(--nrisa-text-secondary)' }}>
                    {user.phone ?? 'Sans téléphone'}
                    {user.email ? ` · ${user.email}` : ''} · Pays {user.countryCode}
                  </span>
                  <span style={{ fontSize: 12, color: 'var(--nrisa-text-secondary)' }}>
                    Portefeuille : {user.wallet.balance.toLocaleString('fr-FR')}{' '}
                    {user.wallet.currency} · {user.ordersCount} commande
                    {user.ordersCount > 1 ? 's' : ''} · {user.documentsCount} document
                    {user.documentsCount > 1 ? 's' : ''}
                    {user.activeSubscriptionStatus
                      ? ` · Abonnement : ${user.activeSubscriptionStatus}`
                      : ''}
                  </span>
                </div>

                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
                  <HigButton
                    type="button"
                    variant="secondary"
                    disabled={isBusy}
                    onClick={() => void handleInspect(user.id)}
                  >
                    <Eye size={15} aria-hidden="true" />
                    <span>Fiche</span>
                  </HigButton>

                  {canManage && !isAdminAccount && user.status !== 'deleted' && (
                    <HigButton
                      type="button"
                      variant="secondary"
                      disabled={isBusy}
                      onClick={() => {
                        setRolesTarget(user);
                        setRoleSeller(user.roles.includes('seller'));
                        setRoleCourier(user.roles.includes('courier'));
                        setRolesReason('');
                      }}
                    >
                      Rôles
                    </HigButton>
                  )}

                  {canManage && !isAdminAccount && user.status === 'active' && (
                    <HigButton
                      type="button"
                      variant="secondary"
                      disabled={isBusy}
                      onClick={() => {
                        setSuspendTarget(user);
                        setSuspendReason('');
                        setSuspendError(null);
                      }}
                    >
                      <ShieldBan size={15} aria-hidden="true" />
                      <span>Suspendre</span>
                    </HigButton>
                  )}

                  {canManage && !isAdminAccount && user.status === 'suspended' && (
                    <HigButton
                      type="button"
                      disabled={isBusy}
                      onClick={() => handleReactivate(user)}
                    >
                      <UserCheck size={15} aria-hidden="true" />
                      <span>Réactiver</span>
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
          aria-labelledby="user-detail-title"
        >
          <div className="nrisa-modal-sheet" style={{ maxWidth: 560 }}>
            <h2 id="user-detail-title" style={{ margin: '0 0 8px', fontSize: 20, fontWeight: 700 }}>
              Fiche utilisateur — {detailData.user.fullName}
            </h2>
            <p className="nrisa-subtitle" style={{ marginBottom: 14 }}>
              ID : {detailData.user.id} · Statut : {STATUS_LABELS[detailData.user.status]}
            </p>
            <GroupedList>
              <GroupedRow label="Téléphone" value={detailData.user.phone ?? '—'} />
              <GroupedRow label="E-mail" value={detailData.user.email ?? '—'} />
              <GroupedRow
                label="Rôles"
                value={detailData.user.roles.map((r) => ROLE_LABELS[r] ?? r).join(', ')}
              />
              <GroupedRow
                label="Solde portefeuille"
                value={`${detailData.user.wallet.balance.toLocaleString('fr-FR')} ${detailData.user.wallet.currency}`}
              />
              <GroupedRow
                label="Appareils connectés"
                value={detailData.activity.activeDevicesCount}
              />
              <GroupedRow
                label="Demandes de rôle en attente"
                value={detailData.activity.pendingRoleRequestsCount}
              />
            </GroupedList>
            {detailData.activity.recentOrders.length > 0 && (
              <GroupedList title="Commandes récentes">
                {detailData.activity.recentOrders.map((ord) => (
                  <GroupedRow
                    key={ord.id}
                    label={`${ord.documentTitle} (${ord.status})`}
                    value={`${ord.totalAmount.toLocaleString('fr-FR')} ${ord.currency}`}
                  />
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

      {suspendTarget && (
        <div
          className="nrisa-modal-backdrop"
          role="dialog"
          aria-modal="true"
          aria-labelledby="user-suspend-title"
        >
          <div className="nrisa-modal-sheet">
            <h2 id="user-suspend-title" style={{ margin: '0 0 8px', fontSize: 20, fontWeight: 700 }}>
              Suspendre le compte
            </h2>
            <p className="nrisa-subtitle" style={{ marginBottom: 14 }}>
              La suspension de {suspendTarget.fullName} révoque immédiatement ses sessions et liens
              de lecture actifs.
            </p>
            {suspendError && (
              <div role="alert" className="nrisa-alert-error">
                {suspendError}
              </div>
            )}
            <form onSubmit={handleSuspendSubmit} style={{ display: 'grid', gap: 14 }}>
              <HigTextField
                label="Motif obligatoire"
                placeholder="Ex. Activité frauduleuse détectée sur les paiements"
                value={suspendReason}
                onChange={(e) => setSuspendReason(e.target.value)}
              />
              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 10 }}>
                <HigButton
                  type="button"
                  variant="secondary"
                  onClick={() => setSuspendTarget(null)}
                >
                  Annuler
                </HigButton>
                <HigButton type="submit">Confirmer la suspension</HigButton>
              </div>
            </form>
          </div>
        </div>
      )}

      {rolesTarget && (
        <div
          className="nrisa-modal-backdrop"
          role="dialog"
          aria-modal="true"
          aria-labelledby="user-roles-title"
        >
          <div className="nrisa-modal-sheet">
            <h2 id="user-roles-title" style={{ margin: '0 0 8px', fontSize: 20, fontWeight: 700 }}>
              Modifier les rôles — {rolesTarget.fullName}
            </h2>
            <p className="nrisa-subtitle" style={{ marginBottom: 14 }}>
              Le rôle Client reste toujours actif. Cochez les rôles complémentaires autorisés.
            </p>
            <form onSubmit={handleRolesSubmit} style={{ display: 'grid', gap: 12 }}>
              <label style={{ display: 'flex', alignItems: 'center', gap: 10, fontSize: 15 }}>
                <input
                  type="checkbox"
                  checked={roleSeller}
                  onChange={(e) => setRoleSeller(e.target.checked)}
                />
                <span>Vendeur</span>
              </label>
              <label style={{ display: 'flex', alignItems: 'center', gap: 10, fontSize: 15 }}>
                <input
                  type="checkbox"
                  checked={roleCourier}
                  onChange={(e) => setRoleCourier(e.target.checked)}
                />
                <span>Livreur</span>
              </label>
              <HigTextField
                label="Motif (optionnel)"
                placeholder="Ex. Validation directe après contrôle pièce d'identité"
                value={rolesReason}
                onChange={(e) => setRolesReason(e.target.value)}
              />
              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 10 }}>
                <HigButton type="button" variant="secondary" onClick={() => setRolesTarget(null)}>
                  Annuler
                </HigButton>
                <HigButton type="submit">Enregistrer les rôles</HigButton>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
