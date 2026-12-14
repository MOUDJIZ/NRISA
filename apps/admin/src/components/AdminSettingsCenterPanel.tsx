import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import {
  BookOpen,
  Clock,
  CreditCard,
  Eye,
  FileText,
  Globe,
  History,
  Percent,
  Plus,
  RefreshCw,
  RotateCcw,
  Save,
  ShoppingBag,
  Trash2,
  Truck,
  Undo2,
  UserCheck,
  Wallet,
} from 'lucide-react';
import { AdminApiError, type AdminInternalRole } from '../api/adminAuth';
import type {
  AdminSettingHistoryEntry,
  AdminSettingRecord,
  AdminSettingsClient,
  CommissionsRatesSetting,
  ContentNotificationsSetting,
  CountrySetting,
  DeliveryRulesSetting,
  OnboardingRulesSetting,
  PaymentMethodCountryConfig,
  SalesRulesSetting,
  SettingKey,
  SettingValueMap,
  SubscriptionRevenueShareSetting,
  SubscriptionsRulesSetting,
  VisitorCatalogRulesSetting,
  WalletRulesSetting,
} from '../api/adminSettings';
import { GroupedList, GroupedRow, HigButton, StateView } from './HigComponents';

interface AdminSettingsCenterPanelProps {
  settingsClient: AdminSettingsClient;
  accessToken: string;
  internalRole: AdminInternalRole;
  onSessionExpired: (message: string) => void;
  onRequireReauth: (pendingAction: () => void) => void;
  onOpenPlans?: () => void;
}

interface DomainMeta {
  key: SettingKey;
  shortTitle: string;
  description: string;
  icon: typeof Globe;
}

const DOMAIN_CATALOG: DomainMeta[] = [
  {
    key: 'countries.enabled',
    shortTitle: 'Pays et devises',
    description: 'Pays ouverts, devise, indicatif téléphonique, langues et taux de TVA.',
    icon: Globe,
  },
  {
    key: 'payments.methods',
    shortTitle: 'Moyens de paiement',
    description: 'Activation et frais Mobile Money, carte bancaire et portefeuille par pays.',
    icon: CreditCard,
  },
  {
    key: 'commissions.rates',
    shortTitle: 'Commissions',
    description: 'Taux plateforme sur ventes physiques, abonnements, livraisons et surcharges par catégorie ou vendeur.',
    icon: Percent,
  },
  {
    key: 'sales.rules',
    shortTitle: 'Types de vente',
    description: 'Autorisation des ventes physiques / numériques et modération obligatoire des documents.',
    icon: ShoppingBag,
  },
  {
    key: 'subscriptions.rules',
    shortTitle: 'Abonnements',
    description: 'Essai gratuit, délai de grâce, renouvellement automatique, rappels et TTL des liens lecteur.',
    icon: BookOpen,
  },
  {
    key: 'subscriptions.revenue_share',
    shortTitle: 'Répartition abonnements',
    description: 'Mode de calcul des droits vendeurs (pages lues, lectures, forfait) et périodicité de versement.',
    icon: Percent,
  },
  {
    key: 'delivery.rules',
    shortTitle: 'Livraison & GPS',
    description: 'Tarification forfaitaire ou par distance, rayon de recherche, délais, fréquence GPS, part livreur et annulations.',
    icon: Truck,
  },
  {
    key: 'wallet.rules',
    shortTitle: 'Portefeuille',
    description: 'Montants minimums de recharge et retrait, plafonds journaliers, délai et validation des retraits.',
    icon: Wallet,
  },
  {
    key: 'onboarding.rules',
    shortTitle: 'Vendeurs et livreurs',
    description: 'Validation manuelle ou automatique, pièces justificatives livreur et champs vendeur requis.',
    icon: UserCheck,
  },
  {
    key: 'catalog.visitor_rules',
    shortTitle: 'Catalogue visiteurs',
    description: 'Longueur maximale du résumé public et nombre de documents visibles sans connexion.',
    icon: Eye,
  },
  {
    key: 'content.notifications',
    shortTitle: 'Contenu et notifications',
    description: 'Version des CGU, langue par défaut et modèles de messages SMS / notifications.',
    icon: FileText,
  },
];

function cloneValue<T>(val: T): T {
  return JSON.parse(JSON.stringify(val)) as T;
}

function isScheduledFuture(iso: string): boolean {
  const ms = Date.parse(iso);
  return Number.isFinite(ms) && ms > Date.now() + 5_000;
}

function formatDateTime(iso: string | null): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString('fr-FR', {
    dateStyle: 'medium',
    timeStyle: 'short',
  });
}

function parseOverrideLines(text: string): Record<string, number> {
  const out: Record<string, number> = {};
  for (const line of text.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const sep = trimmed.indexOf('=');
    if (sep <= 0) continue;
    const k = trimmed.slice(0, sep).trim();
    const v = Number(trimmed.slice(sep + 1).trim());
    if (k && Number.isFinite(v)) {
      out[k] = v;
    }
  }
  return out;
}

function formatOverrideLines(map: Record<string, number> | undefined): string {
  if (!map) return '';
  return Object.entries(map)
    .map(([k, v]) => `${k}=${v}`)
    .join('\n');
}

function formatCompactValue(value: unknown): string {
  if (value === null || value === undefined) return '—';
  if (typeof value === 'boolean') return value ? 'Oui' : 'Non';
  if (typeof value === 'number' || typeof value === 'string') return String(value);
  try {
    const raw = JSON.stringify(value);
    return raw.length > 140 ? `${raw.slice(0, 137)}…` : raw;
  } catch {
    return String(value);
  }
}

interface SettingDiffItem {
  field: string;
  before: string;
  after: string;
}

function summarizeSettingDiff(previousValue: unknown, newValue: unknown): SettingDiffItem[] {
  if (
    previousValue &&
    newValue &&
    typeof previousValue === 'object' &&
    typeof newValue === 'object' &&
    !Array.isArray(previousValue) &&
    !Array.isArray(newValue)
  ) {
    const prevRec = previousValue as Record<string, unknown>;
    const nextRec = newValue as Record<string, unknown>;
    const keys = Array.from(new Set([...Object.keys(prevRec), ...Object.keys(nextRec)]));
    const diffs: SettingDiffItem[] = [];
    for (const k of keys) {
      if (JSON.stringify(prevRec[k]) !== JSON.stringify(nextRec[k])) {
        diffs.push({
          field: k,
          before: formatCompactValue(prevRec[k]),
          after: formatCompactValue(nextRec[k]),
        });
      }
    }
    return diffs;
  }
  if (JSON.stringify(previousValue) !== JSON.stringify(newValue)) {
    return [
      {
        field: 'valeur',
        before: formatCompactValue(previousValue),
        after: formatCompactValue(newValue),
      },
    ];
  }
  return [];
}

export function AdminSettingsCenterPanel({
  settingsClient,
  accessToken,
  internalRole,
  onSessionExpired,
  onRequireReauth,
  onOpenPlans,
}: AdminSettingsCenterPanelProps) {
  const canManageSettings = internalRole === 'super_admin';

  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [records, setRecords] = useState<AdminSettingRecord[]>([]);
  const [selectedKey, setSelectedKey] = useState<SettingKey>('countries.enabled');
  const selectedKeyRef = useRef<SettingKey>('countries.enabled');
  const onSessionExpiredRef = useRef(onSessionExpired);
  const onRequireReauthRef = useRef(onRequireReauth);
  onSessionExpiredRef.current = onSessionExpired;
  onRequireReauthRef.current = onRequireReauth;
  const [draft, setDraft] = useState<unknown>(null);

  // Date d'effet (immédiate ou planifiée) & historique/rollback (Étape 10.5)
  const [effectiveMode, setEffectiveMode] = useState<'immediate' | 'scheduled'>('immediate');
  const [scheduledEffectiveAt, setScheduledEffectiveAt] = useState('');
  const [history, setHistory] = useState<AdminSettingHistoryEntry[]>([]);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [historyError, setHistoryError] = useState<string | null>(null);
  const [rollingBackId, setRollingBackId] = useState<string | null>(null);

  // États auxiliaires pour éditeurs texte structurés
  const [categoryOverridesText, setCategoryOverridesText] = useState('');
  const [sellerOverridesText, setSellerOverridesText] = useState('');
  const [newPaymentCountryCode, setNewPaymentCountryCode] = useState('');
  const [courierDocsText, setCourierDocsText] = useState('');
  const [sellerFieldsText, setSellerFieldsText] = useState('');

  const selectedRecord = useMemo(
    () => records.find((r) => r.key === selectedKey) ?? null,
    [records, selectedKey],
  );
  const selectedMeta = useMemo(
    () => DOMAIN_CATALOG.find((d) => d.key === selectedKey) ?? DOMAIN_CATALOG[0]!,
    [selectedKey],
  );

  const syncDraftFromRecord = useCallback((record: AdminSettingRecord | null) => {
    if (!record) {
      setDraft(null);
      return;
    }
    const cloned = cloneValue(record.value);
    setDraft(cloned);
    if (record.key === 'commissions.rates') {
      const c = cloned as CommissionsRatesSetting;
      setCategoryOverridesText(formatOverrideLines(c.categoryOverrides));
      setSellerOverridesText(formatOverrideLines(c.sellerOverrides));
    }
    if (record.key === 'onboarding.rules') {
      const o = cloned as OnboardingRulesSetting;
      setCourierDocsText(o.requiredCourierDocs.join(', '));
      setSellerFieldsText((o.requiredSellerFields ?? []).join(', '));
    }
  }, []);

  const loadHistory = useCallback(
    async (key: SettingKey) => {
      if (!canManageSettings) return;
      setHistoryLoading(true);
      setHistoryError(null);
      try {
        const res = await settingsClient.getSetting(accessToken, key);
        if (selectedKeyRef.current !== key) return;
        if (res && Array.isArray(res.history)) {
          setHistory(res.history);
        } else {
          setHistory([]);
        }
      } catch (err) {
        if (err instanceof AdminApiError && err.statusCode === 401) {
          onSessionExpiredRef.current(err.message);
          return;
        }
        if (selectedKeyRef.current === key) {
          setHistoryError(
            err instanceof AdminApiError
              ? err.message
              : 'Impossible de charger l’historique de ce paramètre.',
          );
        }
      } finally {
        if (selectedKeyRef.current === key) {
          setHistoryLoading(false);
        }
      }
    },
    [accessToken, canManageSettings, settingsClient],
  );

  const loadSettings = useCallback(async () => {
    if (!canManageSettings) {
      setLoading(false);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const res = await settingsClient.listSettings(accessToken);
      setRecords(res.settings);
      const currentKey = selectedKeyRef.current;
      const active = res.settings.find((r) => r.key === currentKey) ?? res.settings[0] ?? null;
      if (active && active.key !== currentKey) {
        selectedKeyRef.current = active.key;
        setSelectedKey(active.key);
      }
      syncDraftFromRecord(active);
      if (active) {
        void loadHistory(active.key);
      }
    } catch (err) {
      if (err instanceof AdminApiError && err.statusCode === 401) {
        onSessionExpiredRef.current(err.message);
        return;
      }
      setError(
        err instanceof AdminApiError
          ? err.message
          : 'Impossible de charger le centre de paramètres.',
      );
    } finally {
      setLoading(false);
    }
  }, [accessToken, canManageSettings, loadHistory, settingsClient, syncDraftFromRecord]);

  useEffect(() => {
    void loadSettings();
  }, [loadSettings]);

  const handleSelectDomain = (key: SettingKey) => {
    selectedKeyRef.current = key;
    setSelectedKey(key);
    setError(null);
    setNotice(null);
    setEffectiveMode('immediate');
    setScheduledEffectiveAt('');
    const rec = records.find((r) => r.key === key) ?? null;
    syncDraftFromRecord(rec);
    void loadHistory(key);
  };

  const resolveOptionalEffectiveAt = useCallback((): { ok: true; iso?: string } | { ok: false; error: string } => {
    if (effectiveMode === 'immediate') {
      return { ok: true };
    }
    if (!scheduledEffectiveAt.trim()) {
      return { ok: false, error: 'Veuillez choisir une date et heure d’effet planifiée.' };
    }
    const parsedMs = Date.parse(scheduledEffectiveAt);
    if (!Number.isFinite(parsedMs)) {
      return { ok: false, error: 'Date d’effet planifiée invalide.' };
    }
    return { ok: true, iso: new Date(parsedMs).toISOString() };
  }, [effectiveMode, scheduledEffectiveAt]);

  const buildSubmissionValue = useCallback((): unknown => {
    if (selectedKey === 'commissions.rates') {
      const base = draft as CommissionsRatesSetting;
      const catOverrides = parseOverrideLines(categoryOverridesText);
      const sellerOverrides = parseOverrideLines(sellerOverridesText);
      return {
        physicalPercent: Number(base.physicalPercent),
        subscriptionPercent: Number(base.subscriptionPercent),
        deliveryPercent: Number(base.deliveryPercent),
        ...(Object.keys(catOverrides).length > 0 ? { categoryOverrides: catOverrides } : {}),
        ...(Object.keys(sellerOverrides).length > 0 ? { sellerOverrides } : {}),
      } satisfies CommissionsRatesSetting;
    }
    if (selectedKey === 'onboarding.rules') {
      const base = draft as OnboardingRulesSetting;
      const docs = courierDocsText
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
      const fields = sellerFieldsText
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
      return {
        sellerApproval: base.sellerApproval,
        courierApproval: base.courierApproval,
        requiredCourierDocs: docs,
        ...(fields.length > 0 ? { requiredSellerFields: fields } : {}),
      } satisfies OnboardingRulesSetting;
    }
    return draft;
  }, [
    categoryOverridesText,
    courierDocsText,
    draft,
    selectedKey,
    sellerFieldsText,
    sellerOverridesText,
  ]);

  const performSave = useCallback(async () => {
    if (!selectedRecord) return;
    const eff = resolveOptionalEffectiveAt();
    if (!eff.ok) {
      setError(eff.error);
      return;
    }
    setSaving(true);
    setError(null);
    setNotice(null);
    try {
      const valueToSave = buildSubmissionValue();
      const res = eff.iso
        ? await settingsClient.updateSetting(
            accessToken,
            selectedRecord.key,
            valueToSave as SettingValueMap[typeof selectedRecord.key],
            eff.iso,
          )
        : await settingsClient.updateSetting(
            accessToken,
            selectedRecord.key,
            valueToSave as SettingValueMap[typeof selectedRecord.key],
          );
      setRecords((prev) =>
        prev.map((item) => (item.key === res.setting.key ? res.setting : item)),
      );
      syncDraftFromRecord(res.setting);
      setEffectiveMode('immediate');
      setScheduledEffectiveAt('');
      setNotice(
        eff.iso && isScheduledFuture(res.setting.effectiveAt)
          ? `Paramètre « ${res.setting.label} » planifié pour le ${formatDateTime(res.setting.effectiveAt)}.`
          : `Paramètre « ${res.setting.label} » enregistré et propagé au cache KV.`,
      );
      await loadHistory(res.setting.key);
    } catch (err) {
      if (err instanceof AdminApiError && err.statusCode === 401) {
        onSessionExpiredRef.current(err.message);
        return;
      }
      if (err instanceof AdminApiError && err.code === 'ADMIN_REAUTH_REQUIRED') {
        onRequireReauthRef.current(() => {
          void performSave();
        });
        return;
      }
      setError(
        err instanceof AdminApiError
          ? err.message
          : 'Impossible d’enregistrer ce paramètre.',
      );
    } finally {
      setSaving(false);
    }
  }, [
    accessToken,
    buildSubmissionValue,
    loadHistory,
    resolveOptionalEffectiveAt,
    selectedRecord,
    settingsClient,
    syncDraftFromRecord,
  ]);

  const performReset = useCallback(async () => {
    if (!selectedRecord) return;
    const eff = resolveOptionalEffectiveAt();
    if (!eff.ok) {
      setError(eff.error);
      return;
    }
    setSaving(true);
    setError(null);
    setNotice(null);
    try {
      const res = eff.iso
        ? await settingsClient.resetSetting(accessToken, selectedRecord.key, eff.iso)
        : await settingsClient.resetSetting(accessToken, selectedRecord.key);
      setRecords((prev) =>
        prev.map((item) => (item.key === res.setting.key ? res.setting : item)),
      );
      syncDraftFromRecord(res.setting);
      setEffectiveMode('immediate');
      setScheduledEffectiveAt('');
      setNotice(
        eff.iso && isScheduledFuture(res.setting.effectiveAt)
          ? `Réinitialisation de « ${res.setting.label} » planifiée pour le ${formatDateTime(res.setting.effectiveAt)}.`
          : `Paramètre « ${res.setting.label} » réinitialisé à sa valeur par défaut.`,
      );
      await loadHistory(res.setting.key);
    } catch (err) {
      if (err instanceof AdminApiError && err.statusCode === 401) {
        onSessionExpiredRef.current(err.message);
        return;
      }
      if (err instanceof AdminApiError && err.code === 'ADMIN_REAUTH_REQUIRED') {
        onRequireReauthRef.current(() => {
          void performReset();
        });
        return;
      }
      setError(
        err instanceof AdminApiError
          ? err.message
          : 'Impossible de réinitialiser ce paramètre.',
      );
    } finally {
      setSaving(false);
    }
  }, [
    accessToken,
    loadHistory,
    resolveOptionalEffectiveAt,
    selectedRecord,
    settingsClient,
    syncDraftFromRecord,
  ]);

  const performRollback = useCallback(
    async (historyId: string, target: 'new' | 'previous') => {
      if (!selectedRecord) return;
      const eff = resolveOptionalEffectiveAt();
      if (!eff.ok) {
        setError(eff.error);
        return;
      }
      setSaving(true);
      setRollingBackId(historyId);
      setError(null);
      setNotice(null);
      try {
        const res = await settingsClient.rollbackSetting(
          accessToken,
          selectedRecord.key,
          historyId,
          {
            target,
            ...(eff.iso ? { effectiveAt: eff.iso } : {}),
          },
        );
        setRecords((prev) =>
          prev.map((item) => (item.key === res.setting.key ? res.setting : item)),
        );
        syncDraftFromRecord(res.setting);
        setEffectiveMode('immediate');
        setScheduledEffectiveAt('');
        setNotice(
          eff.iso && isScheduledFuture(res.setting.effectiveAt)
            ? `Retour en arrière sur « ${res.setting.label} » planifié pour le ${formatDateTime(res.setting.effectiveAt)}.`
            : `Retour en arrière appliqué sur « ${res.setting.label} » et propagé au cache KV.`,
        );
        await loadHistory(res.setting.key);
      } catch (err) {
        if (err instanceof AdminApiError && err.statusCode === 401) {
          onSessionExpiredRef.current(err.message);
          return;
        }
        if (err instanceof AdminApiError && err.code === 'ADMIN_REAUTH_REQUIRED') {
          onRequireReauthRef.current(() => {
            void performRollback(historyId, target);
          });
          return;
        }
        setError(
          err instanceof AdminApiError
            ? err.message
            : 'Impossible d’effectuer le retour en arrière sur ce paramètre.',
        );
      } finally {
        setSaving(false);
        setRollingBackId(null);
      }
    },
    [
      accessToken,
      loadHistory,
      resolveOptionalEffectiveAt,
      selectedRecord,
      settingsClient,
      syncDraftFromRecord,
    ],
  );

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    void performSave();
  };

  if (!canManageSettings) {
    return (
      <StateView
        title="Accès réservé au Super-admin"
        description="La gestion du centre de paramètres plateforme nécessite la permission settings:manage."
      />
    );
  }

  if (loading) {
    return (
      <StateView
        title="Chargement du centre de paramètres…"
        description="Récupération des 11 domaines de configuration plateforme."
      />
    );
  }

  const renderDomainEditor = () => {
    if (!selectedRecord || draft === null) return null;

    switch (selectedKey) {
      case 'countries.enabled': {
        const countries = draft as CountrySetting[];
        const updateCountry = (index: number, patch: Partial<CountrySetting>) => {
          const next = countries.map((c, i) => (i === index ? { ...c, ...patch } : c));
          setDraft(next);
        };
        const addCountry = () => {
          setDraft([
            ...countries,
            {
              code: 'CI',
              name: "Côte d'Ivoire",
              currency: 'XOF',
              dialCode: '+225',
              locales: ['fr'],
              taxRate: 0.18,
              active: true,
            },
          ]);
        };
        const removeCountry = (index: number) => {
          if (countries.length <= 1) return;
          setDraft(countries.filter((_, i) => i !== index));
        };

        return (
          <div style={{ display: 'grid', gap: 14 }}>
            {countries.map((country, idx) => (
              <div
                key={`${country.code}-${idx}`}
                style={{
                  border: '1px solid var(--nrisa-separator)',
                  borderRadius: 12,
                  padding: 14,
                  background: 'var(--nrisa-bg-primary)',
                  display: 'grid',
                  gap: 10,
                }}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                  <strong>Pays #{idx + 1} ({country.code || 'Nouveau'})</strong>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
                    <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 13 }}>
                      <input
                        type="checkbox"
                        checked={country.active}
                        onChange={(e) => updateCountry(idx, { active: e.target.checked })}
                      />
                      Actif
                    </label>
                    {countries.length > 1 && (
                      <HigButton
                        type="button"
                        variant="secondary"
                        style={{ color: 'var(--nrisa-danger)' }}
                        onClick={() => removeCountry(idx)}
                      >
                        <Trash2 size={14} /> Retirer
                      </HigButton>
                    )}
                  </div>
                </div>
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(140px, 1fr))', gap: 10 }}>
                  <label className="nrisa-field">
                    <span>Code ISO</span>
                    <input
                      className="nrisa-input"
                      value={country.code}
                      onChange={(e) => updateCountry(idx, { code: e.target.value.toUpperCase() })}
                    />
                  </label>
                  <label className="nrisa-field">
                    <span>Nom</span>
                    <input
                      className="nrisa-input"
                      value={country.name}
                      onChange={(e) => updateCountry(idx, { name: e.target.value })}
                    />
                  </label>
                  <label className="nrisa-field">
                    <span>Devise</span>
                    <input
                      className="nrisa-input"
                      value={country.currency}
                      onChange={(e) => updateCountry(idx, { currency: e.target.value.toUpperCase() })}
                    />
                  </label>
                  <label className="nrisa-field">
                    <span>Indicatif</span>
                    <input
                      className="nrisa-input"
                      value={country.dialCode}
                      onChange={(e) => updateCountry(idx, { dialCode: e.target.value })}
                    />
                  </label>
                  <label className="nrisa-field">
                    <span>Langues (ex: fr, en)</span>
                    <input
                      className="nrisa-input"
                      value={country.locales.join(', ')}
                      onChange={(e) =>
                        updateCountry(idx, {
                          locales: e.target.value
                            .split(',')
                            .map((s) => s.trim().toLowerCase())
                            .filter(Boolean),
                        })
                      }
                    />
                  </label>
                  <label className="nrisa-field">
                    <span>Taxe / TVA (0 à 1)</span>
                    <input
                      className="nrisa-input"
                      type="number"
                      step="0.01"
                      min="0"
                      max="1"
                      value={country.taxRate}
                      onChange={(e) => updateCountry(idx, { taxRate: Number(e.target.value) })}
                    />
                  </label>
                </div>
              </div>
            ))}
            <div>
              <HigButton type="button" variant="secondary" onClick={addCountry}>
                <Plus size={15} /> Ajouter un pays
              </HigButton>
            </div>
          </div>
        );
      }

      case 'payments.methods': {
        const methodsMap = draft as Record<string, PaymentMethodCountryConfig>;
        const updateMethod = (
          country: string,
          method: 'mobile_money' | 'card' | 'wallet',
          patch: Partial<{ enabled: boolean; feePercent: number }>,
        ) => {
          setDraft({
            ...methodsMap,
            [country]: {
              ...methodsMap[country]!,
              [method]: {
                ...methodsMap[country]![method],
                ...patch,
              },
            },
          });
        };
        const addCountryMethods = () => {
          const code = newPaymentCountryCode.trim().toUpperCase();
          if (!code || methodsMap[code]) return;
          setDraft({
            ...methodsMap,
            [code]: {
              mobile_money: { enabled: true, feePercent: 1.5 },
              card: { enabled: true, feePercent: 2.5 },
              wallet: { enabled: true, feePercent: 0 },
            },
          });
          setNewPaymentCountryCode('');
        };
        const removeCountryMethods = (code: string) => {
          const keys = Object.keys(methodsMap);
          if (keys.length <= 1) return;
          const next = { ...methodsMap };
          delete next[code];
          setDraft(next);
        };

        return (
          <div style={{ display: 'grid', gap: 14 }}>
            {Object.entries(methodsMap).map(([countryCode, cfg]) => (
              <div
                key={countryCode}
                style={{
                  border: '1px solid var(--nrisa-separator)',
                  borderRadius: 12,
                  padding: 14,
                  background: 'var(--nrisa-bg-primary)',
                  display: 'grid',
                  gap: 10,
                }}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                  <strong>Pays : {countryCode}</strong>
                  {Object.keys(methodsMap).length > 1 && (
                    <HigButton
                      type="button"
                      variant="secondary"
                      style={{ color: 'var(--nrisa-danger)' }}
                      onClick={() => removeCountryMethods(countryCode)}
                    >
                      <Trash2 size={14} /> Retirer
                    </HigButton>
                  )}
                </div>
                {(
                  [
                    ['mobile_money', 'Mobile Money'],
                    ['card', 'Carte bancaire'],
                    ['wallet', 'Portefeuille NRISA'],
                  ] as const
                ).map(([methodKey, label]) => (
                  <div
                    key={methodKey}
                    style={{
                      display: 'grid',
                      gridTemplateColumns: '1fr auto 140px',
                      gap: 12,
                      alignItems: 'center',
                    }}
                  >
                    <span>{label}</span>
                    <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 13 }}>
                      <input
                        type="checkbox"
                        checked={cfg[methodKey].enabled}
                        onChange={(e) =>
                          updateMethod(countryCode, methodKey, { enabled: e.target.checked })
                        }
                      />
                      Activé
                    </label>
                    <label className="nrisa-field" style={{ margin: 0 }}>
                      <span>Frais (%)</span>
                      <input
                        className="nrisa-input"
                        type="number"
                        step="0.1"
                        min="0"
                        max="50"
                        value={cfg[methodKey].feePercent}
                        onChange={(e) =>
                          updateMethod(countryCode, methodKey, {
                            feePercent: Number(e.target.value),
                          })
                        }
                      />
                    </label>
                  </div>
                ))}
              </div>
            ))}
            <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
              <input
                className="nrisa-input"
                placeholder="Code pays (ex: SN, CI)"
                value={newPaymentCountryCode}
                onChange={(e) => setNewPaymentCountryCode(e.target.value.toUpperCase())}
                style={{ maxWidth: 200 }}
              />
              <HigButton type="button" variant="secondary" onClick={addCountryMethods}>
                <Plus size={15} /> Ajouter un pays
              </HigButton>
            </div>
          </div>
        );
      }

      case 'commissions.rates': {
        const c = draft as CommissionsRatesSetting;
        return (
          <div style={{ display: 'grid', gap: 14 }}>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: 12 }}>
              <label className="nrisa-field">
                <span>Commission ventes physiques (%)</span>
                <input
                  className="nrisa-input"
                  type="number"
                  step="0.5"
                  min="0"
                  max="100"
                  aria-label="Commission ventes physiques (%)"
                  value={c.physicalPercent}
                  onChange={(e) => setDraft({ ...c, physicalPercent: Number(e.target.value) })}
                />
              </label>
              <label className="nrisa-field">
                <span>Commission abonnements (%)</span>
                <input
                  className="nrisa-input"
                  type="number"
                  step="0.5"
                  min="0"
                  max="100"
                  aria-label="Commission abonnements (%)"
                  value={c.subscriptionPercent}
                  onChange={(e) => setDraft({ ...c, subscriptionPercent: Number(e.target.value) })}
                />
              </label>
              <label className="nrisa-field">
                <span>Commission livraisons (%)</span>
                <input
                  className="nrisa-input"
                  type="number"
                  step="0.5"
                  min="0"
                  max="100"
                  aria-label="Commission livraisons (%)"
                  value={c.deliveryPercent}
                  onChange={(e) => setDraft({ ...c, deliveryPercent: Number(e.target.value) })}
                />
              </label>
            </div>
            <label className="nrisa-field">
              <span>Taux spécifiques par catégorie (optionnel — 1 par ligne : categorie=taux)</span>
              <textarea
                className="nrisa-input"
                rows={3}
                placeholder={'education=8\ndroit=12'}
                value={categoryOverridesText}
                onChange={(e) => setCategoryOverridesText(e.target.value)}
              />
            </label>
            <label className="nrisa-field">
              <span>Taux spécifiques par vendeur (optionnel — 1 par ligne : userId=taux)</span>
              <textarea
                className="nrisa-input"
                rows={3}
                placeholder={'usr_seller_1=7'}
                value={sellerOverridesText}
                onChange={(e) => setSellerOverridesText(e.target.value)}
              />
            </label>
          </div>
        );
      }

      case 'sales.rules': {
        const s = draft as SalesRulesSetting;
        return (
          <GroupedList>
            <GroupedRow
              label="Autoriser la vente de documents physiques"
              value={
                <label style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                  <input
                    type="checkbox"
                    aria-label="Autoriser la vente de documents physiques"
                    checked={s.allowPhysical}
                    onChange={(e) => setDraft({ ...s, allowPhysical: e.target.checked })}
                  />
                  {s.allowPhysical ? 'Activé' : 'Désactivé'}
                </label>
              }
            />
            <GroupedRow
              label="Autoriser les documents numériques (abonnement)"
              value={
                <label style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                  <input
                    type="checkbox"
                    aria-label="Autoriser les documents numériques"
                    checked={s.allowDigital}
                    onChange={(e) => setDraft({ ...s, allowDigital: e.target.checked })}
                  />
                  {s.allowDigital ? 'Activé' : 'Désactivé'}
                </label>
              }
            />
            <GroupedRow
              label="Validation admin obligatoire des nouveaux documents"
              value={
                <label style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                  <input
                    type="checkbox"
                    aria-label="Validation admin obligatoire des nouveaux documents"
                    checked={s.requireDocumentApproval}
                    onChange={(e) =>
                      setDraft({ ...s, requireDocumentApproval: e.target.checked })
                    }
                  />
                  {s.requireDocumentApproval ? 'Obligatoire' : 'Publication directe'}
                </label>
              }
            />
          </GroupedList>
        );
      }

      case 'subscriptions.rules': {
        const sub = draft as SubscriptionsRulesSetting;
        return (
          <div style={{ display: 'grid', gap: 14 }}>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: 12 }}>
              <label className="nrisa-field">
                <span>Délai de grâce (jours)</span>
                <input
                  className="nrisa-input"
                  type="number"
                  min="0"
                  max="60"
                  value={sub.gracePeriodDays}
                  onChange={(e) => setDraft({ ...sub, gracePeriodDays: Number(e.target.value) })}
                />
              </label>
              <label className="nrisa-field">
                <span>Rappel avant expiration (jours)</span>
                <input
                  className="nrisa-input"
                  type="number"
                  min="0"
                  max="30"
                  value={sub.reminderDaysBefore}
                  onChange={(e) =>
                    setDraft({ ...sub, reminderDaysBefore: Number(e.target.value) })
                  }
                />
              </label>
              <label className="nrisa-field">
                <span>Essai gratuit par défaut (jours)</span>
                <input
                  className="nrisa-input"
                  type="number"
                  min="0"
                  max="90"
                  value={sub.freeTrialDays ?? 0}
                  onChange={(e) => setDraft({ ...sub, freeTrialDays: Number(e.target.value) })}
                />
              </label>
              <label className="nrisa-field">
                <span>Durée lien temporaire lecteur (sec)</span>
                <input
                  className="nrisa-input"
                  type="number"
                  min="30"
                  max="600"
                  value={sub.tempLinkTtlSeconds ?? 120}
                  onChange={(e) =>
                    setDraft({ ...sub, tempLinkTtlSeconds: Number(e.target.value) })
                  }
                />
              </label>
            </div>
            <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 14 }}>
              <input
                type="checkbox"
                checked={sub.autoRenewDefault}
                onChange={(e) => setDraft({ ...sub, autoRenewDefault: e.target.checked })}
              />
              Activer le renouvellement automatique par défaut lors d’une nouvelle souscription
            </label>
            {onOpenPlans && (
              <div>
                <HigButton type="button" variant="secondary" onClick={onOpenPlans}>
                  Gérer les formules, prix et durées d’abonnement
                </HigButton>
              </div>
            )}
          </div>
        );
      }

      case 'subscriptions.revenue_share': {
        const rev = draft as SubscriptionRevenueShareSetting;
        return (
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: 12 }}>
            <label className="nrisa-field">
              <span>Mode de calcul de la répartition</span>
              <select
                className="nrisa-input"
                value={rev.mode}
                onChange={(e) =>
                  setDraft({
                    ...rev,
                    mode: e.target.value as SubscriptionRevenueShareSetting['mode'],
                  })
                }
              >
                <option value="pages_read">Proportionnel aux pages lues (pages_read)</option>
                <option value="reads">Proportionnel au nombre de lectures (reads)</option>
                <option value="flat">Forfait égal par document lu (flat)</option>
              </select>
            </label>
            <label className="nrisa-field">
              <span>Périodicité de versement aux vendeurs</span>
              <select
                className="nrisa-input"
                value={rev.payoutCycle}
                onChange={(e) =>
                  setDraft({
                    ...rev,
                    payoutCycle: e.target.value as SubscriptionRevenueShareSetting['payoutCycle'],
                  })
                }
              >
                <option value="monthly">Mensuelle (monthly)</option>
                <option value="weekly">Hebdomadaire (weekly)</option>
              </select>
            </label>
          </div>
        );
      }

      case 'delivery.rules': {
        const d = draft as DeliveryRulesSetting;
        return (
          <div style={{ display: 'grid', gap: 14 }}>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: 12 }}>
              <label className="nrisa-field">
                <span>Mode tarifaire</span>
                <select
                  className="nrisa-input"
                  value={d.pricingMode}
                  onChange={(e) =>
                    setDraft({
                      ...d,
                      pricingMode: e.target.value as DeliveryRulesSetting['pricingMode'],
                    })
                  }
                >
                  <option value="distance">Par distance (base + tarif/km)</option>
                  <option value="flat">Tarif forfaitaire unique</option>
                </select>
              </label>
              <label className="nrisa-field">
                <span>Tarif forfaitaire (XOF)</span>
                <input
                  className="nrisa-input"
                  type="number"
                  min="0"
                  value={d.flatFeeXof}
                  onChange={(e) => setDraft({ ...d, flatFeeXof: Number(e.target.value) })}
                />
              </label>
              <label className="nrisa-field">
                <span>Tarif de base distance (XOF)</span>
                <input
                  className="nrisa-input"
                  type="number"
                  min="0"
                  value={d.baseFeeXof}
                  onChange={(e) => setDraft({ ...d, baseFeeXof: Number(e.target.value) })}
                />
              </label>
              <label className="nrisa-field">
                <span>Tarif par km (XOF)</span>
                <input
                  className="nrisa-input"
                  type="number"
                  min="0"
                  value={d.perKmXof}
                  onChange={(e) => setDraft({ ...d, perKmXof: Number(e.target.value) })}
                />
              </label>
              <label className="nrisa-field">
                <span>Rayon de recherche (km)</span>
                <input
                  className="nrisa-input"
                  type="number"
                  step="0.5"
                  min="0.5"
                  max="200"
                  value={d.searchRadiusKm}
                  onChange={(e) => setDraft({ ...d, searchRadiusKm: Number(e.target.value) })}
                />
              </label>
              <label className="nrisa-field">
                <span>Délai d’acceptation livreur (sec)</span>
                <input
                  className="nrisa-input"
                  type="number"
                  min="10"
                  max="600"
                  value={d.acceptTimeoutSec}
                  onChange={(e) => setDraft({ ...d, acceptTimeoutSec: Number(e.target.value) })}
                />
              </label>
              <label className="nrisa-field">
                <span>Fréquence GPS (sec)</span>
                <input
                  className="nrisa-input"
                  type="number"
                  min="3"
                  max="120"
                  value={d.gpsIntervalSec}
                  onChange={(e) => setDraft({ ...d, gpsIntervalSec: Number(e.target.value) })}
                />
              </label>
              <label className="nrisa-field">
                <span>Part du livreur (%)</span>
                <input
                  className="nrisa-input"
                  type="number"
                  min="0"
                  max="100"
                  value={d.courierSharePercent}
                  onChange={(e) => setDraft({ ...d, courierSharePercent: Number(e.target.value) })}
                />
              </label>
              <label className="nrisa-field">
                <span>Tentatives de dispatch max</span>
                <input
                  className="nrisa-input"
                  type="number"
                  min="1"
                  max="5"
                  value={d.maxDispatchAttempts ?? 3}
                  onChange={(e) =>
                    setDraft({ ...d, maxDispatchAttempts: Number(e.target.value) })
                  }
                />
              </label>
              <label className="nrisa-field">
                <span>Facteur élargissement rayon</span>
                <input
                  className="nrisa-input"
                  type="number"
                  step="0.1"
                  min="1"
                  max="3"
                  value={d.radiusExpansionFactor ?? 1.5}
                  onChange={(e) =>
                    setDraft({ ...d, radiusExpansionFactor: Number(e.target.value) })
                  }
                />
              </label>
              <label className="nrisa-field">
                <span>Fenêtre d’annulation gratuite (min)</span>
                <input
                  className="nrisa-input"
                  type="number"
                  min="0"
                  max="1440"
                  value={d.freeCancelWindowMinutes ?? 10}
                  onChange={(e) =>
                    setDraft({ ...d, freeCancelWindowMinutes: Number(e.target.value) })
                  }
                />
              </label>
              <label className="nrisa-field">
                <span>Pénalité d’annulation tardive (%)</span>
                <input
                  className="nrisa-input"
                  type="number"
                  step="0.5"
                  min="0"
                  max="50"
                  value={d.cancellationPenaltyPercent ?? 0}
                  onChange={(e) =>
                    setDraft({ ...d, cancellationPenaltyPercent: Number(e.target.value) })
                  }
                />
              </label>
            </div>
            <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 14 }}>
              <input
                type="checkbox"
                checked={d.allowClientCancelBeforePickup ?? true}
                onChange={(e) =>
                  setDraft({ ...d, allowClientCancelBeforePickup: e.target.checked })
                }
              />
              Autoriser l’annulation client avant la récupération du colis
            </label>
            <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 14 }}>
              <input
                type="checkbox"
                checked={d.refundDeliveryFeeAfterCourierAssigned ?? false}
                onChange={(e) =>
                  setDraft({ ...d, refundDeliveryFeeAfterCourierAssigned: e.target.checked })
                }
              />
              Rembourser les frais de livraison si un livreur est déjà assigné
            </label>
          </div>
        );
      }

      case 'wallet.rules': {
        const w = draft as WalletRulesSetting;
        return (
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(190px, 1fr))', gap: 12 }}>
            <label className="nrisa-field">
              <span>Recharge minimum (XOF)</span>
              <input
                className="nrisa-input"
                type="number"
                min="100"
                value={w.minTopupXof}
                onChange={(e) => setDraft({ ...w, minTopupXof: Number(e.target.value) })}
              />
            </label>
            <label className="nrisa-field">
              <span>Retrait minimum (XOF)</span>
              <input
                className="nrisa-input"
                type="number"
                min="100"
                value={w.minWithdrawalXof}
                onChange={(e) => setDraft({ ...w, minWithdrawalXof: Number(e.target.value) })}
              />
            </label>
            <label className="nrisa-field">
              <span>Plafond journalier par défaut (XOF)</span>
              <input
                className="nrisa-input"
                type="number"
                min="1000"
                value={w.dailyLimitXof}
                onChange={(e) => setDraft({ ...w, dailyLimitXof: Number(e.target.value) })}
              />
            </label>
            <label className="nrisa-field">
              <span>Délai avant versement retrait (heures)</span>
              <input
                className="nrisa-input"
                type="number"
                min="0"
                max="720"
                value={w.withdrawalDelayHours}
                onChange={(e) => setDraft({ ...w, withdrawalDelayHours: Number(e.target.value) })}
              />
            </label>
            <label className="nrisa-field">
              <span>Validation des retraits</span>
              <select
                className="nrisa-input"
                value={w.withdrawalApproval}
                onChange={(e) =>
                  setDraft({
                    ...w,
                    withdrawalApproval: e.target.value as WalletRulesSetting['withdrawalApproval'],
                  })
                }
              >
                <option value="manual">Manuelle (équipe Finance)</option>
                <option value="auto">Automatique</option>
              </select>
            </label>
          </div>
        );
      }

      case 'onboarding.rules': {
        const o = draft as OnboardingRulesSetting;
        return (
          <div style={{ display: 'grid', gap: 14 }}>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: 12 }}>
              <label className="nrisa-field">
                <span>Validation des demandes vendeur</span>
                <select
                  className="nrisa-input"
                  value={o.sellerApproval}
                  onChange={(e) =>
                    setDraft({
                      ...o,
                      sellerApproval: e.target.value as OnboardingRulesSetting['sellerApproval'],
                    })
                  }
                >
                  <option value="manual">Manuelle par l’équipe admin</option>
                  <option value="auto">Automatique</option>
                </select>
              </label>
              <label className="nrisa-field">
                <span>Validation des demandes livreur</span>
                <select
                  className="nrisa-input"
                  value={o.courierApproval}
                  onChange={(e) =>
                    setDraft({
                      ...o,
                      courierApproval: e.target.value as OnboardingRulesSetting['courierApproval'],
                    })
                  }
                >
                  <option value="manual">Manuelle par l’équipe admin</option>
                  <option value="auto">Automatique</option>
                </select>
              </label>
            </div>
            <label className="nrisa-field">
              <span>Pièces justificatives livreur demandées (séparées par virgules)</span>
              <input
                className="nrisa-input"
                value={courierDocsText}
                onChange={(e) => setCourierDocsText(e.target.value)}
                placeholder="id_card, driver_license, vehicle_registration"
              />
            </label>
            <label className="nrisa-field">
              <span>Champs / pièces vendeur demandés (optionnel, séparés par virgules)</span>
              <input
                className="nrisa-input"
                value={sellerFieldsText}
                onChange={(e) => setSellerFieldsText(e.target.value)}
                placeholder="shop_name, id_card, payout_phone"
              />
            </label>
          </div>
        );
      }

      case 'catalog.visitor_rules': {
        const v = draft as VisitorCatalogRulesSetting;
        return (
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: 12 }}>
            <label className="nrisa-field">
              <span>Longueur maximale du résumé visiteur (caractères)</span>
              <input
                className="nrisa-input"
                type="number"
                min="40"
                max="1000"
                aria-label="Longueur maximale du résumé visiteur"
                value={v.summaryMaxChars}
                onChange={(e) => setDraft({ ...v, summaryMaxChars: Number(e.target.value) })}
              />
            </label>
            <label className="nrisa-field">
              <span>Nombre max de documents visibles sans connexion</span>
              <input
                className="nrisa-input"
                type="number"
                min="1"
                max="200"
                aria-label="Nombre max de documents visibles sans connexion"
                value={v.maxPublicDocuments}
                onChange={(e) => setDraft({ ...v, maxPublicDocuments: Number(e.target.value) })}
              />
            </label>
          </div>
        );
      }

      case 'content.notifications': {
        const cn = draft as ContentNotificationsSetting;
        return (
          <div style={{ display: 'grid', gap: 14 }}>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: 12 }}>
              <label className="nrisa-field">
                <span>Version des Conditions Générales d’Utilisation</span>
                <input
                  className="nrisa-input"
                  value={cn.termsVersion}
                  onChange={(e) => setDraft({ ...cn, termsVersion: e.target.value })}
                />
              </label>
              <label className="nrisa-field">
                <span>Langue par défaut de la plateforme</span>
                <input
                  className="nrisa-input"
                  value={cn.defaultLocale}
                  onChange={(e) => setDraft({ ...cn, defaultLocale: e.target.value.toLowerCase() })}
                />
              </label>
            </div>
            <label className="nrisa-field">
              <span>Résumé des CGU affiché aux utilisateurs</span>
              <textarea
                className="nrisa-input"
                rows={2}
                value={cn.termsSummary ?? ''}
                onChange={(e) => setDraft({ ...cn, termsSummary: e.target.value })}
              />
            </label>
            <label className="nrisa-field">
              <span>Modèle SMS de bienvenue</span>
              <textarea
                className="nrisa-input"
                rows={2}
                placeholder="Bienvenue sur NRISA !"
                value={cn.welcomeSmsTemplate ?? ''}
                onChange={(e) => setDraft({ ...cn, welcomeSmsTemplate: e.target.value })}
              />
            </label>
            <label className="nrisa-field">
              <span>Modèle SMS commande confirmée</span>
              <textarea
                className="nrisa-input"
                rows={2}
                placeholder="Votre commande {{orderId}} est confirmée."
                value={cn.orderConfirmedSmsTemplate ?? ''}
                onChange={(e) => setDraft({ ...cn, orderConfirmedSmsTemplate: e.target.value })}
              />
            </label>
            <label className="nrisa-field">
              <span>Modèle SMS arrivée livreur</span>
              <textarea
                className="nrisa-input"
                rows={2}
                placeholder="Votre livreur est arrivé. Présentez votre code à 4 chiffres."
                value={cn.deliveryArrivedSmsTemplate ?? ''}
                onChange={(e) => setDraft({ ...cn, deliveryArrivedSmsTemplate: e.target.value })}
              />
            </label>
          </div>
        );
      }
    }
  };

  return (
    <div style={{ display: 'grid', gap: 20 }}>
      <div
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'flex-start',
          gap: 16,
          flexWrap: 'wrap',
        }}
      >
        <div>
          <h2 style={{ margin: 0, fontSize: 22 }}>Centre de paramètres plateforme</h2>
          <p style={{ margin: '4px 0 0', color: 'var(--nrisa-text-secondary)', fontSize: 14 }}>
            11 domaines configurables à chaud (propagés immédiatement via D1 et cache KV, avec audit et ré-authentification 2FA).
          </p>
        </div>
        <HigButton type="button" variant="secondary" onClick={() => void loadSettings()}>
          <RefreshCw size={15} /> Actualiser
        </HigButton>
      </div>

      {error && (
        <div role="alert" className="nrisa-alert-error" style={{ marginBottom: 0 }}>
          {error}
        </div>
      )}

      {notice && (
        <div
          role="status"
          style={{
            padding: '12px 14px',
            borderRadius: 10,
            background: 'color-mix(in srgb, var(--nrisa-success) 14%, transparent)',
            border: '1px solid color-mix(in srgb, var(--nrisa-success) 40%, transparent)',
            color: 'var(--nrisa-success)',
            fontSize: 14,
            fontWeight: 500,
          }}
        >
          {notice}
        </div>
      )}

      <div
        style={{
          display: 'grid',
          gridTemplateColumns: 'minmax(240px, 290px) 1fr',
          gap: 20,
          alignItems: 'start',
        }}
      >
        {/* Navigation des 11 domaines de la section 9 */}
        <nav
          aria-label="Domaines de paramètres"
          style={{
            background: 'var(--nrisa-bg-elevated)',
            border: '1px solid var(--nrisa-separator)',
            borderRadius: 14,
            padding: 8,
            display: 'grid',
            gap: 4,
          }}
        >
          {DOMAIN_CATALOG.map((item) => {
            const Icon = item.icon;
            const rec = records.find((r) => r.key === item.key);
            const active = item.key === selectedKey;
            const scheduled = rec ? isScheduledFuture(rec.effectiveAt) : false;
            return (
              <button
                key={item.key}
                type="button"
                onClick={() => handleSelectDomain(item.key)}
                aria-current={active ? 'page' : undefined}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 10,
                  width: '100%',
                  minHeight: 'var(--nrisa-touch-min)',
                  textAlign: 'left',
                  padding: '8px 12px',
                  borderRadius: 10,
                  border: 'none',
                  cursor: 'pointer',
                  background: active ? 'var(--nrisa-accent)' : 'transparent',
                  color: active ? 'var(--nrisa-accent-contrast)' : 'var(--nrisa-text-primary)',
                  font: 'inherit',
                  fontWeight: active ? 600 : 500,
                  fontSize: 13.5,
                }}
              >
                <span style={{ display: 'flex', alignItems: 'center', gap: 9 }}>
                  <Icon size={16} aria-hidden="true" />
                  {item.shortTitle}
                </span>
                {rec && (
                  <span
                    style={{
                      fontSize: 11,
                      padding: '2px 7px',
                      borderRadius: 999,
                      background: active
                        ? 'rgba(255,255,255,0.22)'
                        : scheduled
                          ? 'color-mix(in srgb, var(--nrisa-warning) 16%, transparent)'
                          : rec.isDefault
                            ? 'var(--nrisa-bg-secondary)'
                            : 'color-mix(in srgb, var(--nrisa-accent) 14%, transparent)',
                      color: active
                        ? 'var(--nrisa-accent-contrast)'
                        : scheduled
                          ? 'var(--nrisa-warning)'
                          : rec.isDefault
                            ? 'var(--nrisa-text-secondary)'
                            : 'var(--nrisa-accent)',
                    }}
                  >
                    {scheduled ? 'Planifié' : rec.isDefault ? 'Défaut' : 'Modifié'}
                  </span>
                )}
              </button>
            );
          })}
        </nav>

        {/* Éditeur du domaine sélectionné + Historique / Rollback (Étape 10.5) */}
        {selectedRecord && (
          <div style={{ display: 'grid', gap: 18 }}>
            <form
              onSubmit={handleSubmit}
              style={{
                background: 'var(--nrisa-bg-elevated)',
                border: '1px solid var(--nrisa-separator)',
                borderRadius: 14,
                padding: 20,
                display: 'grid',
                gap: 18,
              }}
            >
              <div>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12 }}>
                  <h3 style={{ margin: 0, fontSize: 18 }}>{selectedMeta.shortTitle}</h3>
                  <code style={{ fontSize: 12, color: 'var(--nrisa-text-secondary)' }}>{selectedRecord.key}</code>
                </div>
                <p style={{ margin: '4px 0 0', fontSize: 13.5, color: 'var(--nrisa-text-secondary)' }}>
                  {selectedMeta.description}
                </p>
              </div>

              {isScheduledFuture(selectedRecord.effectiveAt) && (
                <div
                  role="note"
                  style={{
                    padding: '12px 14px',
                    borderRadius: 10,
                    background: 'color-mix(in srgb, var(--nrisa-warning) 14%, transparent)',
                    border: '1px solid color-mix(in srgb, var(--nrisa-warning) 40%, transparent)',
                    display: 'grid',
                    gap: 6,
                    fontSize: 13.5,
                  }}
                >
                  <strong style={{ display: 'flex', alignItems: 'center', gap: 6, color: 'var(--nrisa-warning)' }}>
                    <Clock size={15} aria-hidden="true" />
                    Modification planifiée pour le {formatDateTime(selectedRecord.effectiveAt)}
                  </strong>
                  <div style={{ color: 'var(--nrisa-text-primary)' }}>
                    <strong>Valeur actuellement active :</strong>{' '}
                    <code>{formatCompactValue(selectedRecord.effectiveValue)}</code>
                  </div>
                  <div style={{ color: 'var(--nrisa-text-secondary)', fontSize: 12.5 }}>
                    La valeur configurée ci-dessous prendra automatiquement effet à la date indiquée.
                  </div>
                </div>
              )}

              {renderDomainEditor()}

              {/* Contrôle de date d'effet (Étape 10.5) */}
              <div
                style={{
                  border: '1px solid var(--nrisa-separator)',
                  borderRadius: 12,
                  padding: 14,
                  background: 'var(--nrisa-bg-primary)',
                  display: 'grid',
                  gap: 10,
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontWeight: 600, fontSize: 13.5 }}>
                  <Clock size={15} aria-hidden="true" />
                  Date d’effet de l’enregistrement ou du retour en arrière
                </div>
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 16, fontSize: 13.5 }}>
                  <label style={{ display: 'flex', alignItems: 'center', gap: 6, cursor: 'pointer' }}>
                    <input
                      type="radio"
                      name="effective-mode"
                      aria-label="Application immédiate"
                      checked={effectiveMode === 'immediate'}
                      onChange={() => {
                        setEffectiveMode('immediate');
                        setError(null);
                      }}
                    />
                    Application immédiate
                  </label>
                  <label style={{ display: 'flex', alignItems: 'center', gap: 6, cursor: 'pointer' }}>
                    <input
                      type="radio"
                      name="effective-mode"
                      aria-label="Planifier une date d’effet"
                      checked={effectiveMode === 'scheduled'}
                      onChange={() => {
                        setEffectiveMode('scheduled');
                        setError(null);
                      }}
                    />
                    Planifier une date d’effet
                  </label>
                </div>
                {effectiveMode === 'scheduled' && (
                  <label className="nrisa-field" style={{ maxWidth: 320 }}>
                    <span>Date et heure d’entrée en vigueur</span>
                    <input
                      className="nrisa-input"
                      type="datetime-local"
                      aria-label="Date d’effet planifiée"
                      value={scheduledEffectiveAt}
                      onChange={(e) => setScheduledEffectiveAt(e.target.value)}
                    />
                  </label>
                )}
              </div>

              <div
                style={{
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  flexWrap: 'wrap',
                  gap: 12,
                  paddingTop: 12,
                  borderTop: '1px solid var(--nrisa-separator)',
                }}
              >
                <div style={{ fontSize: 12.5, color: 'var(--nrisa-text-secondary)' }}>
                  Date d’effet : <strong>{formatDateTime(selectedRecord.effectiveAt)}</strong>
                  {selectedRecord.updatedAt && (
                    <> · Dernière modification : {formatDateTime(selectedRecord.updatedAt)}</>
                  )}
                </div>
                <div style={{ display: 'flex', gap: 10 }}>
                  <HigButton
                    type="button"
                    variant="secondary"
                    disabled={saving || selectedRecord.isDefault}
                    onClick={() => void performReset()}
                  >
                    <RotateCcw size={15} /> Réinitialiser par défaut
                  </HigButton>
                  <HigButton type="submit" disabled={saving}>
                    <Save size={15} />{' '}
                    {saving
                      ? 'Enregistrement…'
                      : effectiveMode === 'scheduled'
                        ? 'Planifier'
                        : 'Enregistrer'}
                  </HigButton>
                </div>
              </div>
            </form>

            {/* Historique et retour en arrière (Étape 10.5) */}
            <section
              aria-label="Historique des modifications du paramètre"
              style={{
                background: 'var(--nrisa-bg-elevated)',
                border: '1px solid var(--nrisa-separator)',
                borderRadius: 14,
                padding: 20,
                display: 'grid',
                gap: 14,
              }}
            >
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12 }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                  <History size={18} aria-hidden="true" />
                  <h4 style={{ margin: 0, fontSize: 16 }}>
                    Historique et retour en arrière ({history.length})
                  </h4>
                </div>
                <HigButton
                  type="button"
                  variant="secondary"
                  disabled={historyLoading}
                  onClick={() => void loadHistory(selectedRecord.key)}
                >
                  <RefreshCw size={14} /> Actualiser l’historique
                </HigButton>
              </div>

              {historyError && (
                <div role="alert" className="nrisa-alert-error" style={{ marginBottom: 0 }}>
                  {historyError}
                </div>
              )}

              {historyLoading ? (
                <p style={{ margin: 0, fontSize: 13.5, color: 'var(--nrisa-text-secondary)' }}>
                  Chargement de l’historique…
                </p>
              ) : history.length === 0 ? (
                <p style={{ margin: 0, fontSize: 13.5, color: 'var(--nrisa-text-secondary)' }}>
                  Aucune modification enregistrée pour ce paramètre (valeur par défaut active).
                </p>
              ) : (
                <div style={{ display: 'grid', gap: 10 }}>
                  {history.map((entry) => {
                    const diffs = summarizeSettingDiff(entry.previousValue, entry.newValue);
                    const entryScheduled = isScheduledFuture(entry.effectiveAt);
                    const author =
                      entry.changedByName ||
                      entry.changedByEmail ||
                      entry.changedBy ||
                      'Système';
                    return (
                      <div
                        key={entry.id}
                        style={{
                          border: '1px solid var(--nrisa-separator)',
                          borderRadius: 12,
                          padding: 14,
                          background: 'var(--nrisa-bg-primary)',
                          display: 'grid',
                          gap: 10,
                        }}
                      >
                        <div
                          style={{
                            display: 'flex',
                            justifyContent: 'space-between',
                            alignItems: 'center',
                            flexWrap: 'wrap',
                            gap: 8,
                          }}
                        >
                          <div style={{ fontSize: 13.5 }}>
                            <strong>{author}</strong>
                            {entry.changedByName && entry.changedByEmail && (
                              <span style={{ color: 'var(--nrisa-text-secondary)' }}>
                                {' '}
                                ({entry.changedByEmail})
                              </span>
                            )}
                            <span style={{ color: 'var(--nrisa-text-secondary)' }}>
                              {' '}
                              · modifié le {formatDateTime(entry.changedAt)}
                            </span>
                          </div>
                          <span
                            style={{
                              fontSize: 11.5,
                              fontWeight: 600,
                              padding: '3px 9px',
                              borderRadius: 999,
                              background: entryScheduled
                                ? 'color-mix(in srgb, var(--nrisa-warning) 16%, transparent)'
                                : 'color-mix(in srgb, var(--nrisa-success) 16%, transparent)',
                              color: entryScheduled
                                ? 'var(--nrisa-warning)'
                                : 'var(--nrisa-success)',
                            }}
                          >
                            {entryScheduled ? 'Planifié' : 'Effectif'} : {formatDateTime(entry.effectiveAt)}
                          </span>
                        </div>

                        {diffs.length > 0 ? (
                          <ul
                            style={{
                              margin: 0,
                              paddingLeft: 18,
                              display: 'grid',
                              gap: 4,
                              fontSize: 13,
                            }}
                          >
                            {diffs.map((d) => (
                              <li key={d.field}>
                                <code>{d.field}</code> :{' '}
                                <span style={{ color: 'var(--nrisa-text-secondary)' }}>
                                  {d.before}
                                </span>{' '}
                                → <strong>{d.after}</strong>
                              </li>
                            ))}
                          </ul>
                        ) : (
                          <div style={{ fontSize: 12.5, color: 'var(--nrisa-text-secondary)' }}>
                            Valeur enregistrée : <code>{formatCompactValue(entry.newValue)}</code>
                          </div>
                        )}

                        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
                          <HigButton
                            type="button"
                            variant="secondary"
                            disabled={saving}
                            onClick={() => void performRollback(entry.id, 'new')}
                          >
                            <Undo2 size={14} />{' '}
                            {rollingBackId === entry.id
                              ? 'Restauration…'
                              : 'Restaurer cette version'}
                          </HigButton>
                          {entry.previousValue !== null && (
                            <HigButton
                              type="button"
                              variant="secondary"
                              disabled={saving}
                              onClick={() => void performRollback(entry.id, 'previous')}
                            >
                              <RotateCcw size={14} /> Revenir avant cette modif
                            </HigButton>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </section>
          </div>
        )}
      </div>
    </div>
  );
}
