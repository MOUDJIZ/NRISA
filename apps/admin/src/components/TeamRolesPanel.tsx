import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { KeyRound, RefreshCw, Shield, SlidersHorizontal, UserPlus } from 'lucide-react';
import { AdminApiError, type AdminInternalRole } from '../api/adminAuth';
import type {
  AdminPermissionsMatrixResponse,
  AdminTeamClient,
  AdminTeamListResponse,
  AdminTeamMemberItem,
} from '../api/adminTeam';
import { GroupedList, GroupedRow, HigButton, HigTextField, StateView } from './HigComponents';

interface TeamRolesPanelProps {
  teamClient: AdminTeamClient;
  accessToken: string;
  currentAdminId: string;
  internalRole: AdminInternalRole;
  onSessionExpired: (message: string) => void;
  onRequireReauth: (pendingAction: () => void) => void;
}

const ROLE_LABELS: Record<AdminInternalRole, string> = {
  super_admin: 'Super-admin',
  moderator: 'Modérateur',
  finance: 'Finance',
};

export function TeamRolesPanel({
  teamClient,
  accessToken,
  currentAdminId,
  internalRole,
  onSessionExpired,
  onRequireReauth,
}: TeamRolesPanelProps) {
  const canManageTeam = internalRole === 'super_admin';

  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [teamData, setTeamData] = useState<AdminTeamListResponse | null>(null);
  const [matrix, setMatrix] = useState<AdminPermissionsMatrixResponse | null>(null);

  // Formulaire création membre admin
  const [fullName, setFullName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [newRole, setNewRole] = useState<AdminInternalRole>('moderator');

  // Modale droits fins
  const [permTarget, setPermTarget] = useState<AdminTeamMemberItem | null>(null);
  const [selectedPerms, setSelectedPerms] = useState<Set<string>>(new Set());

  // Modale suspension
  const [suspendTarget, setSuspendTarget] = useState<AdminTeamMemberItem | null>(null);
  const [suspendReason, setSuspendReason] = useState('');

  const loadData = useCallback(async () => {
    if (!canManageTeam) {
      setLoading(false);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const [teamRes, matrixRes] = await Promise.all([
        teamClient.listMembers(accessToken),
        teamClient.getPermissionsMatrix(accessToken),
      ]);
      setTeamData(teamRes);
      setMatrix(matrixRes);
    } catch (err) {
      if (err instanceof AdminApiError && err.statusCode === 401) {
        onSessionExpired(err.message);
        return;
      }
      setError(
        err instanceof AdminApiError
          ? err.message
          : 'Impossible de charger l’équipe et la matrice de droits.',
      );
    } finally {
      setLoading(false);
    }
  }, [accessToken, canManageTeam, onSessionExpired, teamClient]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  const performCreate = useCallback(async () => {
    if (fullName.trim().length < 2 || !email.includes('@') || password.length < 12) {
      setError('Nom (2+ car.), e-mail valide et mot de passe fort (12+ car.) requis.');
      return;
    }
    setSubmitting(true);
    setError(null);
    setNotice(null);
    try {
      const res = await teamClient.createMember(accessToken, {
        fullName: fullName.trim(),
        email: email.trim(),
        password,
        internalRole: newRole,
      });
      setNotice(
        `Compte ${ROLE_LABELS[res.member.internalRole]} créé pour ${res.member.fullName} (enrôlement 2FA obligatoire à la première connexion).`,
      );
      setFullName('');
      setEmail('');
      setPassword('');
      await loadData();
    } catch (err) {
      if (err instanceof AdminApiError && err.statusCode === 401) {
        onSessionExpired(err.message);
        return;
      }
      if (err instanceof AdminApiError && err.code === 'ADMIN_REAUTH_REQUIRED') {
        onRequireReauth(() => {
          void performCreate();
        });
        return;
      }
      setError(err instanceof AdminApiError ? err.message : 'Création impossible.');
    } finally {
      setSubmitting(false);
    }
  }, [accessToken, email, fullName, loadData, newRole, onRequireReauth, onSessionExpired, password, teamClient]);

  const handleChangeRole = useCallback(
    async (member: AdminTeamMemberItem, nextRole: AdminInternalRole) => {
      if (nextRole === member.internalRole) return;
      setBusyId(member.id);
      setError(null);
      setNotice(null);
      try {
        await teamClient.updateRole(accessToken, member.id, nextRole);
        setNotice(`Rôle de ${member.fullName} modifié vers ${ROLE_LABELS[nextRole]}.`);
        await loadData();
      } catch (err) {
        if (err instanceof AdminApiError && err.statusCode === 401) {
          onSessionExpired(err.message);
          return;
        }
        if (err instanceof AdminApiError && err.code === 'ADMIN_REAUTH_REQUIRED') {
          onRequireReauth(() => {
            void handleChangeRole(member, nextRole);
          });
          return;
        }
        setError(err instanceof AdminApiError ? err.message : 'Modification de rôle impossible.');
      } finally {
        setBusyId(null);
      }
    },
    [accessToken, loadData, onRequireReauth, onSessionExpired, teamClient],
  );

  const handleSavePermissions = useCallback(async () => {
    if (!permTarget || !matrix) return;
    const roleDefaults = new Set(matrix.roles[permTarget.internalRole].defaultPermissions);
    const grant: string[] = [];
    const revoke: string[] = [];

    for (const desc of matrix.permissions) {
      const hasDefault = roleDefaults.has(desc.key);
      const isChecked = selectedPerms.has(desc.key);
      if (!hasDefault && isChecked) grant.push(desc.key);
      if (hasDefault && !isChecked) revoke.push(desc.key);
    }

    const target = permTarget;
    setBusyId(target.id);
    setError(null);
    setNotice(null);
    try {
      await teamClient.updatePermissions(accessToken, target.id, { grant, revoke });
      setPermTarget(null);
      setNotice(`Droits fins enregistrés pour ${target.fullName}.`);
      await loadData();
    } catch (err) {
      if (err instanceof AdminApiError && err.statusCode === 401) {
        onSessionExpired(err.message);
        return;
      }
      if (err instanceof AdminApiError && err.code === 'ADMIN_REAUTH_REQUIRED') {
        onRequireReauth(() => {
          void handleSavePermissions();
        });
        return;
      }
      setError(err instanceof AdminApiError ? err.message : 'Enregistrement des droits impossible.');
    } finally {
      setBusyId(null);
    }
  }, [accessToken, loadData, matrix, onRequireReauth, onSessionExpired, permTarget, selectedPerms, teamClient]);

  const handleStatusChange = useCallback(
    async (member: AdminTeamMemberItem, status: 'active' | 'suspended', reason?: string) => {
      setBusyId(member.id);
      setError(null);
      setNotice(null);
      try {
        await teamClient.updateStatus(accessToken, member.id, { status, reason });
        setSuspendTarget(null);
        setSuspendReason('');
        setNotice(
          `Compte de ${member.fullName} ${status === 'suspended' ? 'suspendu' : 'réactivé'}.`,
        );
        await loadData();
      } catch (err) {
        if (err instanceof AdminApiError && err.statusCode === 401) {
          onSessionExpired(err.message);
          return;
        }
        if (err instanceof AdminApiError && err.code === 'ADMIN_REAUTH_REQUIRED') {
          onRequireReauth(() => {
            void handleStatusChange(member, status, reason);
          });
          return;
        }
        setError(err instanceof AdminApiError ? err.message : 'Changement de statut impossible.');
      } finally {
        setBusyId(null);
      }
    },
    [accessToken, loadData, onRequireReauth, onSessionExpired, teamClient],
  );

  const handleResetMfa = useCallback(
    async (member: AdminTeamMemberItem) => {
      setBusyId(member.id);
      setError(null);
      setNotice(null);
      try {
        await teamClient.resetMfa(accessToken, member.id);
        setNotice(`Double authentification 2FA réinitialisée pour ${member.fullName}.`);
        await loadData();
      } catch (err) {
        if (err instanceof AdminApiError && err.statusCode === 401) {
          onSessionExpired(err.message);
          return;
        }
        if (err instanceof AdminApiError && err.code === 'ADMIN_REAUTH_REQUIRED') {
          onRequireReauth(() => {
            void handleResetMfa(member);
          });
          return;
        }
        setError(err instanceof AdminApiError ? err.message : 'Réinitialisation 2FA impossible.');
      } finally {
        setBusyId(null);
      }
    },
    [accessToken, loadData, onRequireReauth, onSessionExpired, teamClient],
  );

  if (!canManageTeam) {
    return (
      <StateView
        title="Accès réservé au Super-admin"
        description="Seul un Super-admin peut gérer les membres de l'équipe administrative, leurs rôles internes et leurs droits fins."
      />
    );
  }

  return (
    <div style={{ display: 'grid', gap: 16 }}>
      {teamData && (
        <GroupedList title="Équipe administrative par rôle interne">
          <GroupedRow label="Super-admins" value={teamData.countsByRole.super_admin} />
          <GroupedRow label="Modérateurs" value={teamData.countsByRole.moderator} />
          <GroupedRow label="Finance" value={teamData.countsByRole.finance} />
        </GroupedList>
      )}

      <form
        className="nrisa-card-group"
        style={{ padding: 16, display: 'grid', gap: 12 }}
        onSubmit={(e: FormEvent) => {
          e.preventDefault();
          void performCreate();
        }}
      >
        <strong style={{ fontSize: 15, display: 'inline-flex', alignItems: 'center', gap: 6 }}>
          <UserPlus size={16} aria-hidden="true" />
          <span>Ajouter un membre à l&apos;équipe admin</span>
        </strong>
        <div
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fit, minmax(190px, 1fr))',
            gap: 12,
          }}
        >
          <HigTextField
            label="Nom complet"
            placeholder="Ex. Fatoumata Finance"
            value={fullName}
            onChange={(e) => setFullName(e.target.value)}
          />
          <HigTextField
            label="E-mail professionnel"
            type="email"
            placeholder="fatoumata@nrisa.bf"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
          />
          <HigTextField
            label="Mot de passe initial (12+ car.)"
            type="password"
            placeholder="Mot de passe fort"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
          />
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            <label htmlFor="new-admin-role" style={{ fontSize: 13, fontWeight: 600 }}>
              Rôle interne
            </label>
            <select
              id="new-admin-role"
              className="nrisa-input"
              value={newRole}
              onChange={(e) => setNewRole(e.target.value as AdminInternalRole)}
            >
              <option value="moderator">Modérateur</option>
              <option value="finance">Finance</option>
              <option value="super_admin">Super-admin</option>
            </select>
          </div>
        </div>
        <div>
          <HigButton type="submit" disabled={submitting}>
            {submitting ? 'Création…' : 'Créer le compte administrateur'}
          </HigButton>
        </div>
      </form>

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

      <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
        <HigButton
          type="button"
          variant="secondary"
          disabled={loading}
          onClick={() => void loadData()}
        >
          <RefreshCw size={15} aria-hidden="true" />
          <span>Actualiser</span>
        </HigButton>
      </div>

      {loading && !teamData ? (
        <StateView title="Équipe & Rôles" description="Chargement des comptes administrateurs…" />
      ) : teamData ? (
        <GroupedList title={`Membres de l'équipe (${teamData.total})`}>
          {teamData.members.map((member) => {
            const isSelf = member.id === currentAdminId;
            const isBusy = busyId === member.id;
            const hasOverrides =
              member.permissionsOverride.grant.length > 0 ||
              member.permissionsOverride.revoke.length > 0;

            return (
              <div
                key={member.id}
                className="nrisa-row"
                style={{ alignItems: 'flex-start', flexWrap: 'wrap', gap: 12 }}
              >
                <div style={{ display: 'grid', gap: 4, flex: '1 1 300px' }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                    <strong style={{ fontSize: 15 }}>
                      {member.fullName}
                      {isSelf ? ' (Vous)' : ''}
                    </strong>
                    <span className="nrisa-role-badge">{ROLE_LABELS[member.internalRole]}</span>
                    {member.status !== 'active' && (
                      <span
                        className="nrisa-role-badge"
                        style={{
                          background: 'color-mix(in srgb, var(--nrisa-danger) 14%, transparent)',
                          color: 'var(--nrisa-danger)',
                        }}
                      >
                        Suspendu
                      </span>
                    )}
                    {hasOverrides && (
                      <span
                        className="nrisa-role-badge"
                        style={{
                          background: 'color-mix(in srgb, var(--nrisa-warning) 16%, transparent)',
                          color: 'var(--nrisa-warning)',
                        }}
                      >
                        Droits personnalisés (+{member.permissionsOverride.grant.length} / -
                        {member.permissionsOverride.revoke.length})
                      </span>
                    )}
                  </div>
                  <span style={{ fontSize: 13, color: 'var(--nrisa-text-secondary)' }}>
                    {member.email ?? '—'} · 2FA : {member.totpEnabled ? 'Active' : 'En attente'} ·{' '}
                    {member.effectivePermissions.length} permissions actives ·{' '}
                    {member.activeSessionsCount} session(s)
                  </span>
                </div>

                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center' }}>
                  {!isSelf && (
                    <select
                      aria-label={`Changer le rôle de ${member.fullName}`}
                      className="nrisa-input"
                      style={{ width: 'auto', minWidth: 140 }}
                      value={member.internalRole}
                      disabled={isBusy}
                      onChange={(e) =>
                        void handleChangeRole(member, e.target.value as AdminInternalRole)
                      }
                    >
                      <option value="super_admin">Super-admin</option>
                      <option value="moderator">Modérateur</option>
                      <option value="finance">Finance</option>
                    </select>
                  )}

                  <HigButton
                    type="button"
                    variant="secondary"
                    disabled={isBusy}
                    onClick={() => {
                      setPermTarget(member);
                      setSelectedPerms(new Set(member.effectivePermissions));
                    }}
                  >
                    <SlidersHorizontal size={15} aria-hidden="true" />
                    <span>Droits fins</span>
                  </HigButton>

                  {!isSelf && (
                    <HigButton
                      type="button"
                      variant="secondary"
                      disabled={isBusy}
                      onClick={() => void handleResetMfa(member)}
                    >
                      <KeyRound size={15} aria-hidden="true" />
                      <span>Réinit. 2FA</span>
                    </HigButton>
                  )}

                  {!isSelf && member.status === 'active' && (
                    <HigButton
                      type="button"
                      variant="secondary"
                      disabled={isBusy}
                      onClick={() => {
                        setSuspendTarget(member);
                        setSuspendReason('');
                      }}
                    >
                      Suspendre
                    </HigButton>
                  )}

                  {!isSelf && member.status === 'suspended' && (
                    <HigButton
                      type="button"
                      disabled={isBusy}
                      onClick={() => void handleStatusChange(member, 'active')}
                    >
                      Réactiver
                    </HigButton>
                  )}
                </div>
              </div>
            );
          })}
        </GroupedList>
      ) : null}

      {matrix && (
        <GroupedList title="Matrice des permissions par rôle interne">
          {matrix.permissions.map((perm) => {
            const rolesWithPerm = (['super_admin', 'moderator', 'finance'] as const)
              .filter((r) => matrix.roles[r].defaultPermissions.includes(perm.key))
              .map((r) => ROLE_LABELS[r])
              .join(', ');
            return (
              <GroupedRow
                key={perm.key}
                label={`${perm.domain} — ${perm.label}`}
                value={rolesWithPerm || 'Sur attribution'}
              />
            );
          })}
        </GroupedList>
      )}

      {permTarget && matrix && (
        <div
          className="nrisa-modal-backdrop"
          role="dialog"
          aria-modal="true"
          aria-labelledby="fine-perms-title"
        >
          <div
            className="nrisa-modal-sheet"
            style={{ maxWidth: 580, maxHeight: '85vh', overflowY: 'auto' }}
          >
            <h2
              id="fine-perms-title"
              style={{
                margin: '0 0 8px',
                fontSize: 20,
                fontWeight: 700,
                display: 'flex',
                alignItems: 'center',
                gap: 8,
              }}
            >
              <Shield size={18} aria-hidden="true" />
              <span>Droits fins — {permTarget.fullName}</span>
            </h2>
            <p className="nrisa-subtitle" style={{ marginBottom: 14 }}>
              Rôle de base : {ROLE_LABELS[permTarget.internalRole]}. Cochez ou décochez chaque droit
              pour appliquer des surcharges immédiates.
            </p>
            <div style={{ display: 'grid', gap: 8, marginBottom: 16 }}>
              {matrix.permissions.map((perm) => {
                const locked =
                  permTarget.internalRole === 'super_admin' && perm.key === 'team:manage';
                const checked = selectedPerms.has(perm.key);
                return (
                  <label
                    key={perm.key}
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: 10,
                      fontSize: 14,
                      opacity: locked ? 0.7 : 1,
                    }}
                  >
                    <input
                      type="checkbox"
                      checked={checked}
                      disabled={locked}
                      onChange={(e) => {
                        setSelectedPerms((prev) => {
                          const next = new Set(prev);
                          if (e.target.checked) next.add(perm.key);
                          else next.delete(perm.key);
                          return next;
                        });
                      }}
                    />
                    <span>
                      <strong>{perm.domain} :</strong> {perm.label}
                    </span>
                  </label>
                );
              })}
            </div>
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 10 }}>
              <HigButton
                type="button"
                variant="secondary"
                onClick={() => setPermTarget(null)}
              >
                Annuler
              </HigButton>
              <HigButton
                type="button"
                disabled={busyId === permTarget.id}
                onClick={() => void handleSavePermissions()}
              >
                Enregistrer les droits fins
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
          aria-labelledby="team-suspend-title"
        >
          <div className="nrisa-modal-sheet">
            <h2 id="team-suspend-title" style={{ margin: '0 0 8px', fontSize: 20, fontWeight: 700 }}>
              Suspendre {suspendTarget.fullName}
            </h2>
            <p className="nrisa-subtitle" style={{ marginBottom: 14 }}>
              Toutes ses sessions administrateur actives seront révoquées immédiatement.
            </p>
            <form
              onSubmit={(e) => {
                e.preventDefault();
                if (suspendReason.trim().length < 5) {
                  setError('Veuillez indiquer un motif d’au moins 5 caractères.');
                  return;
                }
                void handleStatusChange(suspendTarget, 'suspended', suspendReason.trim());
              }}
              style={{ display: 'grid', gap: 12 }}
            >
              <HigTextField
                label="Motif obligatoire"
                placeholder="Ex. Départ de l'équipe modération"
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
    </div>
  );
}
