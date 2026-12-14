import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { CalendarPlus, Play, RefreshCw, XCircle } from 'lucide-react';
import { AdminApiError, type AdminInternalRole } from '../api/adminAuth';
import type {
  AdminPlanBillingPeriod,
  AdminPlansClient,
  AdminPlansResponse,
  AdminSubscriptionPlan,
} from '../api/adminPlans';
import {
  HttpAdminSubscriptionsClient,
  type AdminSubscriberItem,
  type AdminSubscriptionsClient,
  type AdminSubscriptionsListResponse,
  type AdminSubscriptionStatus,
} from '../api/adminSubscriptions';
import { GroupedList, GroupedRow, HigButton, HigTextField, StateView } from './HigComponents';

interface SubscriptionPlansPanelProps {
  plansClient: AdminPlansClient;
  subscriptionsClient?: AdminSubscriptionsClient;
  accessToken: string;
  internalRole: AdminInternalRole;
  onSessionExpired: (message: string) => void;
  onRequireReauth: (pendingAction: () => void) => void;
}

const PERIOD_LABELS: Record<AdminPlanBillingPeriod, string> = {
  monthly: 'Mensuelle',
  annual: 'Annuelle',
  trial: 'Essai gratuit',
  custom: 'Personnalisée',
};

const SUB_STATUS_LABELS: Record<AdminSubscriptionStatus, string> = {
  active: 'Actif',
  grace_period: 'Délai de grâce',
  expired: 'Expiré',
  cancelled: 'Annulé',
};

export function SubscriptionPlansPanel({
  plansClient,
  subscriptionsClient: customSubscriptionsClient,
  accessToken,
  internalRole,
  onSessionExpired,
  onRequireReauth,
}: SubscriptionPlansPanelProps) {
  const [subscriptionsClient] = useState<AdminSubscriptionsClient>(
    () => customSubscriptionsClient ?? new HttpAdminSubscriptionsClient(),
  );
  const [activeTab, setActiveTab] = useState<'plans' | 'subscribers'>('plans');

  const [periodFilter, setPeriodFilter] = useState<AdminPlanBillingPeriod | ''>('');
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [data, setData] = useState<AdminPlansResponse | null>(null);

  // État onglet Abonnés
  const [subStatusFilter, setSubStatusFilter] = useState<AdminSubscriptionStatus | ''>('');
  const [subSearch, setSubSearch] = useState('');
  const [subsLoading, setSubsLoading] = useState(false);
  const [subsData, setSubsData] = useState<AdminSubscriptionsListResponse | null>(null);
  const [cancelSubTarget, setCancelSubTarget] = useState<AdminSubscriberItem | null>(null);
  const [cancelSubReason, setCancelSubReason] = useState('');
  const [cancelSubError, setCancelSubError] = useState<string | null>(null);
  const [extendSubTarget, setExtendSubTarget] = useState<AdminSubscriberItem | null>(null);
  const [extendDays, setExtendDays] = useState('7');
  const [extendReason, setExtendReason] = useState('');
  const [extendError, setExtendError] = useState<string | null>(null);

  const [code, setCode] = useState('');
  const [name, setName] = useState('');
  const [billingPeriod, setBillingPeriod] = useState<AdminPlanBillingPeriod>('monthly');
  const [durationDays, setDurationDays] = useState('30');
  const [priceAmount, setPriceAmount] = useState('2500');
  const [countryCode, setCountryCode] = useState('BF');
  const [categoryFilter, setCategoryFilter] = useState('');
  const [description, setDescription] = useState('');

  const canView = internalRole === 'super_admin' || internalRole === 'finance';
  const canManage = internalRole === 'super_admin';

  const loadPlans = useCallback(async () => {
    if (!canView) {
      setLoading(false);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const res = await plansClient.list(accessToken, {
        ...(periodFilter ? { billingPeriod: periodFilter } : {}),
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
          : 'Impossible de charger les formules d’abonnement.',
      );
    } finally {
      setLoading(false);
    }
  }, [accessToken, canView, onSessionExpired, periodFilter, plansClient]);

  useEffect(() => {
    void loadPlans();
  }, [loadPlans]);

  const loadSubscribers = useCallback(async () => {
    if (!canView) return;
    setSubsLoading(true);
    setError(null);
    try {
      const res = await subscriptionsClient.list(accessToken, {
        ...(subStatusFilter ? { status: subStatusFilter } : {}),
        ...(subSearch.trim() ? { search: subSearch.trim() } : {}),
      });
      setSubsData(res);
    } catch (err) {
      if (err instanceof AdminApiError && err.statusCode === 401) {
        onSessionExpired(err.message);
        return;
      }
      setError(
        err instanceof AdminApiError ? err.message : 'Impossible de charger les abonnés.',
      );
    } finally {
      setSubsLoading(false);
    }
  }, [accessToken, canView, onSessionExpired, subSearch, subStatusFilter, subscriptionsClient]);

  useEffect(() => {
    if (activeTab === 'subscribers') {
      void loadSubscribers();
    }
  }, [activeTab, loadSubscribers]);

  const handleRunLifecycle = useCallback(async () => {
    setBusyId('lifecycle');
    setError(null);
    setNotice(null);
    try {
      const res = await subscriptionsClient.runLifecycle(accessToken, true);
      setNotice(
        `Cycle exécuté : ${res.report.processed} traités, ${res.report.renewed} renouvelés, ${res.report.movedToGrace} en délai de grâce, ${res.report.expired} expirés.`,
      );
      await loadSubscribers();
      await loadPlans();
    } catch (err) {
      if (err instanceof AdminApiError && err.statusCode === 401) {
        onSessionExpired(err.message);
        return;
      }
      if (err instanceof AdminApiError && err.code === 'ADMIN_REAUTH_REQUIRED') {
        onRequireReauth(() => {
          void handleRunLifecycle();
        });
        return;
      }
      setError(err instanceof AdminApiError ? err.message : 'Exécution du cycle impossible.');
    } finally {
      setBusyId(null);
    }
  }, [accessToken, loadPlans, loadSubscribers, onRequireReauth, onSessionExpired, subscriptionsClient]);

  const executeCancelSub = useCallback(
    async (sub: AdminSubscriberItem, reason: string) => {
      setBusyId(sub.id);
      setError(null);
      setNotice(null);
      try {
        await subscriptionsClient.cancel(accessToken, sub.id, reason);
        setNotice(`Abonnement de ${sub.userFullName ?? sub.userId} annulé.`);
        await loadSubscribers();
        await loadPlans();
      } catch (err) {
        if (err instanceof AdminApiError && err.statusCode === 401) {
          onSessionExpired(err.message);
          return;
        }
        if (err instanceof AdminApiError && err.code === 'ADMIN_REAUTH_REQUIRED') {
          onRequireReauth(() => {
            void executeCancelSub(sub, reason);
          });
          return;
        }
        setError(err instanceof AdminApiError ? err.message : 'Annulation impossible.');
      } finally {
        setBusyId(null);
      }
    },
    [accessToken, loadPlans, loadSubscribers, onRequireReauth, onSessionExpired, subscriptionsClient],
  );

  const executeExtendSub = useCallback(
    async (sub: AdminSubscriberItem, extraDays: number, reason: string) => {
      setBusyId(sub.id);
      setError(null);
      setNotice(null);
      try {
        await subscriptionsClient.extend(accessToken, sub.id, extraDays, reason);
        setNotice(
          `Abonnement de ${sub.userFullName ?? sub.userId} prolongé de ${extraDays} jours.`,
        );
        await loadSubscribers();
        await loadPlans();
      } catch (err) {
        if (err instanceof AdminApiError && err.statusCode === 401) {
          onSessionExpired(err.message);
          return;
        }
        if (err instanceof AdminApiError && err.code === 'ADMIN_REAUTH_REQUIRED') {
          onRequireReauth(() => {
            void executeExtendSub(sub, extraDays, reason);
          });
          return;
        }
        setError(err instanceof AdminApiError ? err.message : 'Prolongation impossible.');
      } finally {
        setBusyId(null);
      }
    },
    [accessToken, loadPlans, loadSubscribers, onRequireReauth, onSessionExpired, subscriptionsClient],
  );

  function handleCancelSubSubmit(event: FormEvent) {
    event.preventDefault();
    if (!cancelSubTarget) return;
    const cleanReason = cancelSubReason.trim();
    if (cleanReason.length < 5) {
      setCancelSubError('Veuillez saisir un motif d’au moins 5 caractères.');
      return;
    }
    const target = cancelSubTarget;
    setCancelSubTarget(null);
    setCancelSubReason('');
    setCancelSubError(null);
    void executeCancelSub(target, cleanReason);
  }

  function handleExtendSubSubmit(event: FormEvent) {
    event.preventDefault();
    if (!extendSubTarget) return;
    const parsedDays = Number.parseInt(extendDays.trim(), 10);
    const cleanReason = extendReason.trim();
    if (!Number.isInteger(parsedDays) || parsedDays < 1 || parsedDays > 365) {
      setExtendError('Saisissez entre 1 et 365 jours.');
      return;
    }
    if (cleanReason.length < 5) {
      setExtendError('Veuillez saisir un motif d’au moins 5 caractères.');
      return;
    }
    const target = extendSubTarget;
    setExtendSubTarget(null);
    setExtendDays('7');
    setExtendReason('');
    setExtendError(null);
    void executeExtendSub(target, parsedDays, cleanReason);
  }

  const performCreate = useCallback(async () => {
    const parsedDuration = Number.parseInt(durationDays.trim(), 10);
    const parsedPrice = Number.parseInt(priceAmount.trim(), 10);
    if (!code.trim() || !name.trim() || !Number.isSafeInteger(parsedDuration) || parsedDuration < 1) {
      setError('Veuillez renseigner code, nom et durée en jours valides.');
      return;
    }
    if (!Number.isSafeInteger(parsedPrice) || parsedPrice < 0) {
      setError('Veuillez renseigner un prix entier positif ou nul.');
      return;
    }

    setSubmitting(true);
    setError(null);
    setNotice(null);
    try {
      const res = await plansClient.create(accessToken, {
        code: code.trim().toUpperCase(),
        name: name.trim(),
        billingPeriod,
        durationDays: parsedDuration,
        priceAmount: billingPeriod === 'trial' ? 0 : parsedPrice,
        countryCode: countryCode.trim().toUpperCase() || 'BF',
        ...(categoryFilter.trim() ? { categoryFilter: categoryFilter.trim().toLowerCase() } : {}),
        ...(description.trim() ? { description: description.trim() } : {}),
      });
      setNotice(`Formule « ${res.plan.name} » (${res.plan.code}) créée avec succès.`);
      setCode('');
      setName('');
      setCategoryFilter('');
      setDescription('');
      await loadPlans();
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
      setError(err instanceof AdminApiError ? err.message : 'Échec de création de la formule.');
    } finally {
      setSubmitting(false);
    }
  }, [
    accessToken,
    billingPeriod,
    categoryFilter,
    code,
    countryCode,
    description,
    durationDays,
    loadPlans,
    name,
    onRequireReauth,
    onSessionExpired,
    plansClient,
    priceAmount,
  ]);

  const handleToggleStatus = useCallback(
    async (plan: AdminSubscriptionPlan) => {
      setBusyId(plan.id);
      setError(null);
      setNotice(null);
      try {
        await plansClient.setStatus(accessToken, plan.id, !plan.isActive);
        setNotice(
          `Formule « ${plan.name} » ${plan.isActive ? 'désactivée' : 'réactivée'} avec succès.`,
        );
        await loadPlans();
      } catch (err) {
        if (err instanceof AdminApiError && err.statusCode === 401) {
          onSessionExpired(err.message);
          return;
        }
        if (err instanceof AdminApiError && err.code === 'ADMIN_REAUTH_REQUIRED') {
          onRequireReauth(() => {
            void handleToggleStatus(plan);
          });
          return;
        }
        setError(err instanceof AdminApiError ? err.message : 'Modification impossible.');
      } finally {
        setBusyId(null);
      }
    },
    [accessToken, loadPlans, onRequireReauth, onSessionExpired, plansClient],
  );

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    void performCreate();
  };

  if (!canView) {
    return (
      <StateView
        title="Accès réservé Super-admin et Finance"
        description="Seuls les comptes Super-admin (gestion) et Finance (consultation) peuvent accéder aux formules d'abonnement."
      />
    );
  }

  return (
    <div style={{ display: 'grid', gap: 16 }}>
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }} role="tablist" aria-label="Vues abonnements">
        <HigButton
          type="button"
          variant={activeTab === 'plans' ? 'primary' : 'secondary'}
          role="tab"
          aria-selected={activeTab === 'plans'}
          onClick={() => setActiveTab('plans')}
        >
          Formules d&apos;abonnement
        </HigButton>
        <HigButton
          type="button"
          variant={activeTab === 'subscribers' ? 'primary' : 'secondary'}
          role="tab"
          aria-selected={activeTab === 'subscribers'}
          onClick={() => setActiveTab('subscribers')}
        >
          Abonnés ({data?.summary.activeSubscribersTotal ?? subsData?.counts.active ?? 0})
        </HigButton>
      </div>

      {activeTab === 'subscribers' ? (
        <>
          {subsData && (
            <GroupedList title="Suivi des abonnés">
              <GroupedRow label="Actifs" value={subsData.counts.active} />
              <GroupedRow label="En délai de grâce" value={subsData.counts.grace_period} />
              <GroupedRow label="Expirés" value={subsData.counts.expired} />
              <GroupedRow label="Annulés" value={subsData.counts.cancelled} />
              <GroupedRow
                label="Règles actives"
                value={`Grâce : ${subsData.rules.graceDays} j · Rappel : J-${subsData.rules.reminderDaysBefore}`}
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
                aria-label="Filtrer les abonnés par statut"
                className="nrisa-input"
                style={{ width: 'auto', minWidth: 165 }}
                value={subStatusFilter}
                onChange={(e) => setSubStatusFilter(e.target.value as AdminSubscriptionStatus | '')}
              >
                <option value="">Tous les statuts</option>
                <option value="active">Actifs</option>
                <option value="grace_period">Délai de grâce</option>
                <option value="expired">Expirés</option>
                <option value="cancelled">Annulés</option>
              </select>

              <input
                aria-label="Rechercher un abonné"
                className="nrisa-input"
                style={{ width: 220 }}
                placeholder="Nom, téléphone, formule…"
                value={subSearch}
                onChange={(e) => setSubSearch(e.target.value)}
              />
            </div>

            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              {canManage && (
                <HigButton
                  type="button"
                  variant="secondary"
                  disabled={busyId === 'lifecycle'}
                  onClick={() => void handleRunLifecycle()}
                >
                  <Play size={15} aria-hidden="true" />
                  <span>Exécuter les renouvellements</span>
                </HigButton>
              )}
              <HigButton
                type="button"
                variant="secondary"
                disabled={subsLoading}
                onClick={() => void loadSubscribers()}
              >
                <RefreshCw size={15} aria-hidden="true" />
                <span>Actualiser</span>
              </HigButton>
            </div>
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

          {subsLoading ? (
            <StateView title="Abonnés" description="Chargement des abonnements clients…" />
          ) : !subsData || subsData.subscriptions.length === 0 ? (
            <StateView
              title="Aucun abonné"
              description="Aucun abonnement ne correspond aux filtres sélectionnés."
            />
          ) : (
            <GroupedList title={`Abonnements clients (${subsData.subscriptions.length})`}>
              {subsData.subscriptions.map((sub) => (
                <div
                  key={sub.id}
                  className="nrisa-row"
                  style={{ alignItems: 'flex-start', flexWrap: 'wrap', gap: 12 }}
                >
                  <div style={{ display: 'grid', gap: 4, flex: '1 1 300px' }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                      <strong style={{ fontSize: 15 }}>
                        {sub.userFullName ?? sub.userId} — {sub.planName ?? sub.planCode ?? sub.planId}
                      </strong>
                      <span className="nrisa-role-badge">{SUB_STATUS_LABELS[sub.status]}</span>
                    </div>
                    <span style={{ fontSize: 13, color: 'var(--nrisa-text-secondary)' }}>
                      {sub.userPhone ?? sub.userEmail ?? sub.userId} · Renouvellement auto :{' '}
                      {sub.autoRenew ? 'Activé' : 'Désactivé'}
                    </span>
                    <span style={{ fontSize: 12, color: 'var(--nrisa-text-secondary)' }}>
                      Début : {sub.startsAt} · Fin : {sub.endsAt}
                      {sub.graceEndsAt ? ` · Fin grâce : ${sub.graceEndsAt}` : ''}
                    </span>
                  </div>

                  {canManage && (
                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
                      <HigButton
                        type="button"
                        variant="secondary"
                        disabled={busyId === sub.id}
                        onClick={() => {
                          setExtendSubTarget(sub);
                          setExtendDays('7');
                          setExtendReason('');
                          setExtendError(null);
                        }}
                      >
                        <CalendarPlus size={15} aria-hidden="true" />
                        <span>Prolonger</span>
                      </HigButton>
                      {sub.status !== 'cancelled' && (
                        <HigButton
                          type="button"
                          variant="secondary"
                          disabled={busyId === sub.id}
                          onClick={() => {
                            setCancelSubTarget(sub);
                            setCancelSubReason('');
                            setCancelSubError(null);
                          }}
                        >
                          <XCircle size={15} aria-hidden="true" />
                          <span>Annuler</span>
                        </HigButton>
                      )}
                    </div>
                  )}
                </div>
              ))}
            </GroupedList>
          )}

          {cancelSubTarget && (
            <div
              className="nrisa-modal-backdrop"
              role="dialog"
              aria-modal="true"
              aria-labelledby="sub-cancel-title"
            >
              <div className="nrisa-modal-sheet">
                <h2 id="sub-cancel-title" style={{ margin: '0 0 8px', fontSize: 20, fontWeight: 700 }}>
                  Annuler l&apos;abonnement
                </h2>
                <p className="nrisa-subtitle" style={{ marginBottom: 14 }}>
                  L&apos;accès lecture de {cancelSubTarget.userFullName ?? cancelSubTarget.userId}{' '}
                  sera immédiatement coupé et tous ses liens temporaires révoqués.
                </p>
                {cancelSubError && (
                  <div role="alert" className="nrisa-alert-error">
                    {cancelSubError}
                  </div>
                )}
                <form onSubmit={handleCancelSubSubmit} style={{ display: 'grid', gap: 14 }}>
                  <HigTextField
                    label="Motif obligatoire"
                    placeholder="Ex. Demande de résiliation support client"
                    value={cancelSubReason}
                    onChange={(e) => setCancelSubReason(e.target.value)}
                  />
                  <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 10 }}>
                    <HigButton
                      type="button"
                      variant="secondary"
                      onClick={() => setCancelSubTarget(null)}
                    >
                      Fermer
                    </HigButton>
                    <HigButton type="submit">Confirmer l&apos;annulation</HigButton>
                  </div>
                </form>
              </div>
            </div>
          )}

          {extendSubTarget && (
            <div
              className="nrisa-modal-backdrop"
              role="dialog"
              aria-modal="true"
              aria-labelledby="sub-extend-title"
            >
              <div className="nrisa-modal-sheet">
                <h2 id="sub-extend-title" style={{ margin: '0 0 8px', fontSize: 20, fontWeight: 700 }}>
                  Prolonger l&apos;abonnement
                </h2>
                <p className="nrisa-subtitle" style={{ marginBottom: 14 }}>
                  Ajoutez des jours d&apos;accès pour{' '}
                  {extendSubTarget.userFullName ?? extendSubTarget.userId}.
                </p>
                {extendError && (
                  <div role="alert" className="nrisa-alert-error">
                    {extendError}
                  </div>
                )}
                <form onSubmit={handleExtendSubSubmit} style={{ display: 'grid', gap: 14 }}>
                  <HigTextField
                    label="Jours supplémentaires"
                    type="number"
                    value={extendDays}
                    onChange={(e) => setExtendDays(e.target.value)}
                  />
                  <HigTextField
                    label="Motif obligatoire"
                    placeholder="Ex. Geste commercial suite à un incident réseau"
                    value={extendReason}
                    onChange={(e) => setExtendReason(e.target.value)}
                  />
                  <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 10 }}>
                    <HigButton
                      type="button"
                      variant="secondary"
                      onClick={() => setExtendSubTarget(null)}
                    >
                      Annuler
                    </HigButton>
                    <HigButton type="submit">Confirmer la prolongation</HigButton>
                  </div>
                </form>
              </div>
            </div>
          )}
        </>
      ) : (
        <>
          {data && (
            <GroupedList title="Synthèse des formules d'abonnement">
              <GroupedRow label="Formules actives" value={data.summary.activeCount} />
              <GroupedRow label="Formules désactivées" value={data.summary.inactiveCount} />
              <GroupedRow label="Abonnés actifs" value={data.summary.activeSubscribersTotal} />
            </GroupedList>
          )}

      {canManage && (
        <form
          className="nrisa-card-group"
          style={{ padding: 16, display: 'grid', gap: 12 }}
          onSubmit={handleSubmit}
        >
          <strong style={{ fontSize: 15 }}>Créer une formule d&apos;abonnement</strong>
          <div
            style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(auto-fit, minmax(190px, 1fr))',
              gap: 12,
            }}
          >
            <HigTextField
              label="Code unique"
              placeholder="NRISA_TRIAL_7D"
              value={code}
              onChange={(e) => setCode(e.target.value)}
            />
            <HigTextField
              label="Nom de la formule"
              placeholder="Essai gratuit 7 jours"
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              <label htmlFor="plan-period-select" style={{ fontSize: 13, fontWeight: 600 }}>
                Type de formule
              </label>
              <select
                id="plan-period-select"
                className="nrisa-input"
                value={billingPeriod}
                onChange={(e) => {
                  const next = e.target.value as AdminPlanBillingPeriod;
                  setBillingPeriod(next);
                  if (next === 'monthly') setDurationDays('30');
                  else if (next === 'annual') setDurationDays('365');
                  else if (next === 'trial') {
                    setDurationDays('7');
                    setPriceAmount('0');
                  }
                }}
              >
                <option value="monthly">Mensuelle</option>
                <option value="annual">Annuelle</option>
                <option value="trial">Essai gratuit</option>
                <option value="custom">Personnalisée</option>
              </select>
            </div>
            <HigTextField
              label="Durée (jours)"
              type="number"
              value={durationDays}
              onChange={(e) => setDurationDays(e.target.value)}
            />
            <HigTextField
              label="Prix (XOF)"
              type="number"
              value={priceAmount}
              onChange={(e) => setPriceAmount(e.target.value)}
              disabled={billingPeriod === 'trial'}
            />
            <HigTextField
              label="Pays (ISO)"
              placeholder="BF"
              value={countryCode}
              onChange={(e) => setCountryCode(e.target.value)}
            />
            <HigTextField
              label="Catégorie (optionnel)"
              placeholder="droit"
              value={categoryFilter}
              onChange={(e) => setCategoryFilter(e.target.value)}
            />
          </div>
          <HigTextField
            label="Description (optionnel)"
            placeholder="Accès illimité aux documents numériques en lecture intégrée"
            value={description}
            onChange={(e) => setDescription(e.target.value)}
          />
          <div>
            <HigButton type="submit" disabled={submitting}>
              {submitting ? 'Création…' : 'Créer la formule'}
            </HigButton>
          </div>
        </form>
      )}

      <div
        className="nrisa-card-group"
        style={{ padding: 16, display: 'flex', flexWrap: 'wrap', gap: 12, alignItems: 'flex-end' }}
      >
        <div style={{ flex: '1 1 200px', display: 'flex', flexDirection: 'column', gap: 6 }}>
          <label htmlFor="plans-period-filter" style={{ fontSize: 13, fontWeight: 600 }}>
            Filtrer par type
          </label>
          <select
            id="plans-period-filter"
            className="nrisa-input"
            value={periodFilter}
            onChange={(e) => setPeriodFilter(e.target.value as AdminPlanBillingPeriod | '')}
          >
            <option value="">Tous les types</option>
            <option value="monthly">Mensuelle</option>
            <option value="annual">Annuelle</option>
            <option value="trial">Essai gratuit</option>
            <option value="custom">Personnalisée</option>
          </select>
        </div>

        <HigButton
          type="button"
          variant="secondary"
          onClick={() => void loadPlans()}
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
        <StateView title="Formules d'abonnement" description="Chargement des formules…" />
      ) : !data || data.plans.length === 0 ? (
        <StateView
          title="Aucune formule"
          description="Aucune formule d'abonnement ne correspond au filtre sélectionné."
        />
      ) : (
        <GroupedList title={`Formules (${data.total})`}>
          {data.plans.map((plan) => (
            <div
              key={plan.id}
              className="nrisa-row"
              style={{ alignItems: 'flex-start', flexWrap: 'wrap', gap: 12 }}
            >
              <div style={{ display: 'grid', gap: 4, flex: '1 1 280px' }}>
                <strong style={{ fontSize: 15 }}>
                  {plan.name} ({plan.code}) — {plan.priceAmount} {plan.currency} /{' '}
                  {plan.durationDays} j
                </strong>
                <span style={{ fontSize: 13, color: 'var(--nrisa-text-secondary)' }}>
                  {PERIOD_LABELS[plan.billingPeriod]} · Pays {plan.countryCode}
                  {plan.categoryFilter ? ` · Catégorie : ${plan.categoryFilter}` : ' · Tout le catalogue'}
                  {' · '}
                  {plan.isActive ? 'Active' : 'Désactivée'}
                </span>
                {plan.description && (
                  <span style={{ fontSize: 12, color: 'var(--nrisa-text-secondary)' }}>
                    {plan.description}
                  </span>
                )}
              </div>

              {canManage && (
                <HigButton
                  type="button"
                  variant="secondary"
                  disabled={busyId === plan.id}
                  onClick={() => void handleToggleStatus(plan)}
                >
                  {plan.isActive ? 'Désactiver' : 'Réactiver'}
                </HigButton>
              )}
            </div>
          ))}
        </GroupedList>
      )}
        </>
      )}
    </div>
  );
}
