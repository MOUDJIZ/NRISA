import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { AdminApiError, type AdminInternalRole } from '../api/adminAuth';
import type {
  AdminPaymentProvidersClient,
  PaymentProviderCatalogEntry,
  PaymentProviderCode,
  PaymentProviderConfigView,
  PaymentProviderMode,
  PendingManualPaymentView,
  TopupPaymentMethod,
} from '../api/adminPaymentProviders';
import { GroupedList, HigButton, StateView } from './HigComponents';

interface PaymentProvidersPanelProps {
  client: AdminPaymentProvidersClient;
  accessToken: string;
  internalRole: AdminInternalRole;
  onSessionExpired: (message: string) => void;
  onRequireReauth: (pendingAction: () => void) => void;
}

const PURPOSE_LABELS: Record<PendingManualPaymentView['purpose'], string> = {
  wallet_topup: 'Recharge portefeuille',
  order_payment: 'Commande physique',
  subscription_payment: 'Abonnement numérique',
};

export function PaymentProvidersPanel({
  client,
  accessToken,
  internalRole,
  onSessionExpired,
  onRequireReauth,
}: PaymentProvidersPanelProps) {
  const canManageConfig = internalRole === 'super_admin';
  const canApprovePayments = internalRole === 'super_admin' || internalRole === 'finance';

  const onSessionExpiredRef = useRef(onSessionExpired);
  const onRequireReauthRef = useRef(onRequireReauth);
  useEffect(() => {
    onSessionExpiredRef.current = onSessionExpired;
    onRequireReauthRef.current = onRequireReauth;
  }, [onSessionExpired, onRequireReauth]);

  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [actionBusyId, setActionBusyId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [catalog, setCatalog] = useState<PaymentProviderCatalogEntry[]>([]);
  const [config, setConfig] = useState<PaymentProviderConfigView | null>(null);
  const [pendingPayments, setPendingPayments] = useState<PendingManualPaymentView[]>([]);

  // Champs du formulaire de configuration API
  const [providerCode, setProviderCode] = useState<PaymentProviderCode>('ligdicash');
  const [displayName, setDisplayName] = useState('');
  const [mode, setMode] = useState<PaymentProviderMode>('sandbox');
  const [isActive, setIsActive] = useState(true);
  const [baseUrl, setBaseUrl] = useState('');
  const [publicKey, setPublicKey] = useState('');
  const [apiSecret, setApiSecret] = useState('');
  const [webhookSecret, setWebhookSecret] = useState('');
  const [callbackUrl, setCallbackUrl] = useState('');
  const [supportsMobileMoney, setSupportsMobileMoney] = useState(true);
  const [supportsCard, setSupportsCard] = useState(true);

  // Politique stricte « zéro opération automatique sur l'argent »
  const [requireManualPaymentApproval, setRequireManualPaymentApproval] = useState(true);
  const [enforceManualWithdrawals, setEnforceManualWithdrawals] = useState(true);
  const [disableAutoRenewSubscriptions, setDisableAutoRenewSubscriptions] = useState(true);

  // Notes / motifs de validation manuelle par transaction
  const [reviewNotes, setReviewNotes] = useState<Record<string, string>>({});

  const hydrateFormFromConfig = useCallback((cfg: PaymentProviderConfigView) => {
    setConfig(cfg);
    setProviderCode(cfg.providerCode);
    setDisplayName(cfg.displayName);
    setMode(cfg.mode);
    setIsActive(cfg.isActive);
    setBaseUrl(cfg.baseUrl);
    setPublicKey(cfg.publicKey);
    setApiSecret('');
    setWebhookSecret('');
    setCallbackUrl(cfg.callbackUrl);
    setSupportsMobileMoney(cfg.supportedMethods.includes('mobile_money'));
    setSupportsCard(cfg.supportedMethods.includes('card'));
    setRequireManualPaymentApproval(cfg.manualMoneyPolicy.requireManualPaymentApproval);
    setEnforceManualWithdrawals(cfg.manualMoneyPolicy.enforceManualWithdrawals);
    setDisableAutoRenewSubscriptions(cfg.manualMoneyPolicy.disableAutoRenewSubscriptions);
  }, []);

  const loadAll = useCallback(async () => {
    if (!canManageConfig && !canApprovePayments) {
      setLoading(false);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      if (canManageConfig) {
        const res = await client.getConfig(accessToken);
        setCatalog(res.catalog);
        hydrateFormFromConfig(res.config);
      }
      if (canApprovePayments) {
        const pendingRes = await client.listPendingPayments(accessToken);
        setPendingPayments(pendingRes.payments);
      }
    } catch (err) {
      if (err instanceof AdminApiError && err.statusCode === 401) {
        onSessionExpiredRef.current(err.message);
        return;
      }
      setError(
        err instanceof AdminApiError
          ? err.message
          : 'Impossible de charger la configuration des passerelles de paiement.',
      );
    } finally {
      setLoading(false);
    }
  }, [accessToken, canApprovePayments, canManageConfig, client, hydrateFormFromConfig]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  function handleProviderChange(nextCode: PaymentProviderCode) {
    setProviderCode(nextCode);
    const entry = catalog.find((c) => c.code === nextCode);
    if (entry) {
      setDisplayName(entry.name);
      setBaseUrl(entry.defaultBaseUrl);
      if (nextCode === 'sandbox') {
        setMode('sandbox');
      }
    }
  }

  async function executeSaveConfig() {
    setSaving(true);
    setError(null);
    setNotice(null);

    const methods: TopupPaymentMethod[] = [];
    if (supportsMobileMoney) methods.push('mobile_money');
    if (supportsCard) methods.push('card');
    if (methods.length === 0) {
      setSaving(false);
      setError('Sélectionnez au moins un moyen de paiement (Mobile Money ou Carte).');
      return;
    }

    try {
      const res = await client.updateConfig(accessToken, {
        providerCode,
        displayName,
        mode,
        isActive,
        baseUrl,
        publicKey,
        ...(apiSecret.trim() ? { apiSecret: apiSecret.trim() } : {}),
        ...(webhookSecret.trim() ? { webhookSecret: webhookSecret.trim() } : {}),
        callbackUrl,
        supportedMethods: methods,
        requireManualPaymentApproval,
        enforceManualWithdrawals,
        disableAutoRenewSubscriptions,
      });
      hydrateFormFromConfig(res.config);
      setNotice(
        'Configuration API de paiement et verrouillage manuel enregistrés (clés secrètes chiffrées en base).',
      );
    } catch (err) {
      if (err instanceof AdminApiError) {
        if (err.statusCode === 401) {
          onSessionExpiredRef.current(err.message);
          return;
        }
        if (err.code === 'ADMIN_REAUTH_REQUIRED') {
          onRequireReauthRef.current(() => void executeSaveConfig());
          return;
        }
        setError(err.message);
      } else {
        setError('Impossible d’enregistrer la configuration de la passerelle.');
      }
    } finally {
      setSaving(false);
    }
  }

  function handleSubmitConfig(e: FormEvent) {
    e.preventDefault();
    void executeSaveConfig();
  }

  async function executeTestConnection() {
    setTesting(true);
    setError(null);
    setNotice(null);
    try {
      const { result } = await client.testConnection(accessToken);
      if (result.ok) {
        setNotice(`Test réussi : ${result.message}`);
      } else {
        setError(`Test en échec : ${result.message}`);
      }
      const refreshed = await client.getConfig(accessToken);
      hydrateFormFromConfig(refreshed.config);
    } catch (err) {
      if (err instanceof AdminApiError) {
        if (err.statusCode === 401) {
          onSessionExpiredRef.current(err.message);
          return;
        }
        if (err.code === 'ADMIN_REAUTH_REQUIRED') {
          onRequireReauthRef.current(() => void executeTestConnection());
          return;
        }
        setError(err.message);
      } else {
        setError('Test de connexion impossible.');
      }
    } finally {
      setTesting(false);
    }
  }

  async function executeApprovePayment(txId: string) {
    setActionBusyId(txId);
    setError(null);
    setNotice(null);
    try {
      const note = reviewNotes[txId]?.trim() || undefined;
      await client.approvePendingPayment(accessToken, txId, note);
      setNotice(`Paiement ${txId} validé manuellement et crédité/activé.`);
      const pendingRes = await client.listPendingPayments(accessToken);
      setPendingPayments(pendingRes.payments);
    } catch (err) {
      if (err instanceof AdminApiError) {
        if (err.statusCode === 401) {
          onSessionExpiredRef.current(err.message);
          return;
        }
        if (err.code === 'ADMIN_REAUTH_REQUIRED') {
          onRequireReauthRef.current(() => void executeApprovePayment(txId));
          return;
        }
        setError(err.message);
      } else {
        setError('Validation manuelle impossible.');
      }
    } finally {
      setActionBusyId(null);
    }
  }

  async function executeRejectPayment(txId: string) {
    const reason = (reviewNotes[txId] ?? '').trim();
    if (reason.length < 5) {
      setError('Indiquez un motif de refus (5 caractères minimum) dans le champ de contrôle.');
      return;
    }
    setActionBusyId(txId);
    setError(null);
    setNotice(null);
    try {
      await client.rejectPendingPayment(accessToken, txId, reason);
      setNotice(`Paiement ${txId} refusé manuellement.`);
      const pendingRes = await client.listPendingPayments(accessToken);
      setPendingPayments(pendingRes.payments);
    } catch (err) {
      if (err instanceof AdminApiError) {
        if (err.statusCode === 401) {
          onSessionExpiredRef.current(err.message);
          return;
        }
        if (err.code === 'ADMIN_REAUTH_REQUIRED') {
          onRequireReauthRef.current(() => void executeRejectPayment(txId));
          return;
        }
        setError(err.message);
      } else {
        setError('Refus impossible.');
      }
    } finally {
      setActionBusyId(null);
    }
  }

  if (!canManageConfig && !canApprovePayments) {
    return (
      <StateView
        title="Accès restreint"
        description="Seuls les profils Super-admin et Finance peuvent gérer les passerelles API de paiement et la validation manuelle des encaissements."
      />
    );
  }

  if (loading) {
    return (
      <StateView
        title="Passerelles API de paiement"
        description="Chargement de la configuration et des paiements en attente…"
      />
    );
  }

  const selectedCatalog = catalog.find((c) => c.code === providerCode);

  return (
    <div style={{ display: 'grid', gap: 20 }}>
      {error && (
        <div role="alert" className="nrisa-alert-error">
          {error}
        </div>
      )}
      {notice && (
        <div
          role="status"
          aria-live="polite"
          className="nrisa-card-group"
          style={{
            padding: '12px 16px',
            borderColor: 'var(--nrisa-success)',
            color: 'var(--nrisa-success)',
            fontWeight: 600,
          }}
        >
          {notice}
        </div>
      )}

      {canManageConfig && (
        <form onSubmit={handleSubmitConfig} style={{ display: 'grid', gap: 20 }}>
          <GroupedList title="1. Sécurité financière — Zéro opération automatique sur l'argent">
            <div style={{ padding: 16, display: 'grid', gap: 14 }}>
              <p style={{ margin: 0, fontSize: 14, color: 'var(--nrisa-text-secondary)' }}>
                Activez ces 3 verrous pour garantir qu&apos;aucun crédit, retrait ou prélèvement
                d&apos;abonnement ne soit jamais déclenché automatiquement sans contrôle humain.
              </p>

              <label style={{ display: 'flex', alignItems: 'center', gap: 10, minHeight: 44 }}>
                <input
                  type="checkbox"
                  checked={requireManualPaymentApproval}
                  onChange={(e) => setRequireManualPaymentApproval(e.target.checked)}
                />
                <span>
                  <strong>Validation manuelle obligatoire des paiements &amp; recharges</strong> — les
                  encaissements restent en attente jusqu&apos;à approbation manuelle par la Finance.
                </span>
              </label>

              <label style={{ display: 'flex', alignItems: 'center', gap: 10, minHeight: 44 }}>
                <input
                  type="checkbox"
                  checked={enforceManualWithdrawals}
                  onChange={(e) => setEnforceManualWithdrawals(e.target.checked)}
                />
                <span>
                  <strong>Validation manuelle obligatoire de tous les retraits</strong> — bloque tout
                  virement automatique vendeur/livreur.
                </span>
              </label>

              <label style={{ display: 'flex', alignItems: 'center', gap: 10, minHeight: 44 }}>
                <input
                  type="checkbox"
                  checked={disableAutoRenewSubscriptions}
                  onChange={(e) => setDisableAutoRenewSubscriptions(e.target.checked)}
                />
                <span>
                  <strong>Interdire le renouvellement automatique des abonnements</strong> — aucun
                  débit automatique à l&apos;échéance, le client paie lui-même s&apos;il souhaite
                  prolonger.
                </span>
              </label>
            </div>
          </GroupedList>

          <GroupedList title="2. Configuration de l'API de paiement (Clés chiffrées AES-256-GCM)">
            <div style={{ padding: 16, display: 'grid', gap: 16 }}>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 14 }}>
                <label className="nrisa-field">
                  <span>Agrégateur de paiement</span>
                  <select
                    className="nrisa-input"
                    value={providerCode}
                    onChange={(e) => handleProviderChange(e.target.value as PaymentProviderCode)}
                  >
                    {catalog.map((p) => (
                      <option key={p.code} value={p.code}>
                        {p.name} — {p.region}
                      </option>
                    ))}
                  </select>
                </label>

                <label className="nrisa-field">
                  <span>Mode d&apos;exécution</span>
                  <select
                    className="nrisa-input"
                    value={mode}
                    onChange={(e) => setMode(e.target.value as PaymentProviderMode)}
                  >
                    <option value="sandbox">Test / Bac à sable (sans débit réel)</option>
                    <option value="live" disabled={providerCode === 'sandbox'}>
                      Production (paiements réels)
                    </option>
                  </select>
                </label>
              </div>

              {selectedCatalog && (
                <p style={{ margin: 0, fontSize: 13, color: 'var(--nrisa-text-secondary)' }}>
                  {selectedCatalog.setupSummary}
                </p>
              )}

              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 14 }}>
                <label className="nrisa-field">
                  <span>Nom affiché</span>
                  <input
                    className="nrisa-input"
                    type="text"
                    value={displayName}
                    onChange={(e) => setDisplayName(e.target.value)}
                    placeholder="Ex: LigdiCash Burkina"
                  />
                </label>

                <label className="nrisa-field">
                  <span>URL HTTPS de l&apos;API</span>
                  <input
                    className="nrisa-input"
                    type="url"
                    value={baseUrl}
                    onChange={(e) => setBaseUrl(e.target.value)}
                    placeholder="https://app.ligdicash.com/pay/v01"
                  />
                </label>
              </div>

              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 14 }}>
                <label className="nrisa-field">
                  <span>Clé publique / Site ID / App Key</span>
                  <input
                    className="nrisa-input"
                    type="text"
                    value={publicKey}
                    onChange={(e) => setPublicKey(e.target.value)}
                    placeholder="Identifiant public ou Site ID"
                  />
                </label>

                <label className="nrisa-field">
                  <span>URL Webhook / Callback NRISA</span>
                  <input
                    className="nrisa-input"
                    type="url"
                    value={callbackUrl}
                    onChange={(e) => setCallbackUrl(e.target.value)}
                    placeholder="https://api.nrisa.bf/v1/webhooks/payments"
                  />
                </label>
              </div>

              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 14 }}>
                <label className="nrisa-field">
                  <span>
                    Clé secrète API{' '}
                    {config?.hasApiSecret && (
                      <small style={{ color: 'var(--nrisa-success)', fontWeight: 500 }}>
                        (Chiffrée : {config.apiSecretHint})
                      </small>
                    )}
                  </span>
                  <input
                    className="nrisa-input"
                    type="password"
                    autoComplete="new-password"
                    value={apiSecret}
                    onChange={(e) => setApiSecret(e.target.value)}
                    placeholder={
                      config?.hasApiSecret
                        ? 'Laisser vide pour conserver la clé enregistrée'
                        : 'Collez votre clé secrète API'
                    }
                  />
                </label>

                <label className="nrisa-field">
                  <span>
                    Secret de signature Webhook{' '}
                    {config?.hasWebhookSecret && (
                      <small style={{ color: 'var(--nrisa-success)', fontWeight: 500 }}>
                        (Chiffré : {config.webhookSecretHint})
                      </small>
                    )}
                  </span>
                  <input
                    className="nrisa-input"
                    type="password"
                    autoComplete="new-password"
                    value={webhookSecret}
                    onChange={(e) => setWebhookSecret(e.target.value)}
                    placeholder={
                      config?.hasWebhookSecret
                        ? 'Laisser vide pour conserver le secret actuel'
                        : 'Minimum 12 caractères'
                    }
                  />
                </label>
              </div>

              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 16 }}>
                <label style={{ display: 'flex', alignItems: 'center', gap: 8, minHeight: 44 }}>
                  <input
                    type="checkbox"
                    checked={supportsMobileMoney}
                    onChange={(e) => setSupportsMobileMoney(e.target.checked)}
                  />
                  <span>Mobile Money (Orange / Moov / Wave)</span>
                </label>
                <label style={{ display: 'flex', alignItems: 'center', gap: 8, minHeight: 44 }}>
                  <input
                    type="checkbox"
                    checked={supportsCard}
                    onChange={(e) => setSupportsCard(e.target.checked)}
                  />
                  <span>Carte bancaire (Visa / Mastercard)</span>
                </label>
                <label style={{ display: 'flex', alignItems: 'center', gap: 8, minHeight: 44 }}>
                  <input
                    type="checkbox"
                    checked={isActive}
                    onChange={(e) => setIsActive(e.target.checked)}
                  />
                  <span>Passerelle active</span>
                </label>
              </div>

              {config?.lastTestedAt && (
                <div style={{ fontSize: 13, color: 'var(--nrisa-text-secondary)' }}>
                  Dernier test ({config.lastTestStatus === 'ok' ? 'OK' : 'Erreur'}) :{' '}
                  {config.lastTestMessage}
                </div>
              )}

              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10 }}>
                <HigButton type="submit" disabled={saving || testing}>
                  {saving ? 'Enregistrement…' : 'Enregistrer la configuration (2FA)'}
                </HigButton>
                <HigButton
                  type="button"
                  variant="secondary"
                  disabled={saving || testing}
                  onClick={() => void executeTestConnection()}
                >
                  {testing ? 'Test en cours…' : 'Tester la connexion'}
                </HigButton>
              </div>
            </div>
          </GroupedList>
        </form>
      )}

      {canApprovePayments && (
        <GroupedList
          title={`3. Paiements en attente de validation manuelle (${pendingPayments.length})`}
        >
          {pendingPayments.length === 0 ? (
            <div style={{ padding: 20, color: 'var(--nrisa-text-secondary)', fontSize: 14 }}>
              Aucun paiement en attente de validation manuelle pour le moment.
            </div>
          ) : (
            pendingPayments.map((tx) => (
              <div
                key={tx.id}
                className="nrisa-row"
                style={{ flexDirection: 'column', alignItems: 'stretch', gap: 10 }}
              >
                <div
                  style={{
                    display: 'flex',
                    justifyContent: 'space-between',
                    flexWrap: 'wrap',
                    gap: 8,
                  }}
                >
                  <div>
                    <strong>
                      {PURPOSE_LABELS[tx.purpose]} — {tx.amount.toLocaleString('fr-FR')}{' '}
                      {tx.currency}
                    </strong>{' '}
                    <span style={{ color: 'var(--nrisa-text-secondary)', fontSize: 13 }}>
                      (facturé {tx.totalCharged.toLocaleString('fr-FR')} {tx.currency} via{' '}
                      {tx.paymentMethod === 'mobile_money' ? 'Mobile Money' : 'Carte'})
                    </span>
                    <div style={{ fontSize: 13, color: 'var(--nrisa-text-secondary)' }}>
                      Client : {tx.userFullName} ({tx.userPhone || tx.userEmail || tx.userId}) ·
                      Réf : {tx.providerReference || tx.id}
                    </div>
                  </div>
                  <span className="nrisa-role-badge">
                    {tx.webhookConfirmedAt
                      ? 'Confirmé agrégateur — À valider'
                      : 'En attente de contrôle'}
                  </span>
                </div>

                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center' }}>
                  <input
                    className="nrisa-input"
                    style={{ flex: '1 1 240px' }}
                    type="text"
                    aria-label={`Note de contrôle ou motif pour ${tx.id}`}
                    placeholder="Référence reçue / note de contrôle (ou motif en cas de refus)"
                    value={reviewNotes[tx.id] ?? ''}
                    onChange={(e) =>
                      setReviewNotes((prev) => ({ ...prev, [tx.id]: e.target.value }))
                    }
                    disabled={actionBusyId === tx.id}
                  />
                  <HigButton
                    type="button"
                    disabled={actionBusyId === tx.id}
                    onClick={() => void executeApprovePayment(tx.id)}
                  >
                    {actionBusyId === tx.id ? 'Traitement…' : 'Valider et créditer'}
                  </HigButton>
                  <HigButton
                    type="button"
                    variant="secondary"
                    disabled={actionBusyId === tx.id}
                    onClick={() => void executeRejectPayment(tx.id)}
                  >
                    Refuser
                  </HigButton>
                </div>
              </div>
            ))
          )}
        </GroupedList>
      )}
    </div>
  );
}
