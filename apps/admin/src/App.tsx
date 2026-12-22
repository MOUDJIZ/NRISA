import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  BarChart3,
  Bell,
  ClipboardList,
  CreditCard,
  FileText,
  Flag,
  KeyRound,
  Landmark,
  LayoutDashboard,
  LogOut,
  MailCheck,
  MapPin,
  Package,
  Palette,
  RotateCcw,
  Settings,
  Shield,
  ShieldAlert,
  ShieldCheck,
  UserCheck,
  Users,
  Wallet,
} from 'lucide-react';
import {
  HttpAdminAuditLogsClient,
  type AdminAuditLogsClient,
} from './api/adminAuditLogs';
import {
  AdminApiError,
  clearStoredAdminSession,
  HttpAdminAuthClient,
  readStoredAdminSession,
  saveStoredAdminSession,
  type AdminAuthClient,
  type AdminAuthSession,
  type AdminInternalRole,
} from './api/adminAuth';
import { adminFetch } from './api/adminHttp';
import {
  HttpAdminDeliveriesClient,
  type AdminDeliveriesClient,
} from './api/adminDeliveries';
import {
  HttpAdminBrandingClient,
  type AdminBrandingClient,
} from './api/adminBranding';
import {
  HttpAdminDisputesClient,
  type AdminDisputesClient,
} from './api/adminDisputes';
import {
  HttpAdminDocumentsClient,
  type AdminDocumentsClient,
} from './api/adminDocuments';
import {
  HttpAdminFinanceClient,
  type AdminFinanceClient,
} from './api/adminFinance';
import {
  HttpAdminNotificationsClient,
  type AdminNotificationsClient,
} from './api/adminNotifications';
import {
  HttpAdminOrdersClient,
  type AdminOrdersClient,
} from './api/adminOrders';
import {
  HttpAdminOtpProvidersClient,
  type AdminOtpProvidersClient,
} from './api/adminOtpProviders';
import {
  HttpAdminPaymentProvidersClient,
  type AdminPaymentProvidersClient,
} from './api/adminPaymentProviders';
import {
  HttpAdminPlansClient,
  type AdminPlansClient,
} from './api/adminPlans';
import {
  HttpAdminRefundsClient,
  type AdminRefundsClient,
} from './api/adminRefunds';
import {
  HttpAdminReportsClient,
  type AdminReportsClient,
} from './api/adminReports';
import {
  HttpAdminRoleRequestsClient,
  type AdminRoleRequestsClient,
} from './api/adminRoleRequests';
import {
  HttpAdminSecurityClient,
  type AdminSecurityClient,
} from './api/adminSecurity';
import {
  HttpAdminSecurityAlertsClient,
  type AdminSecurityAlertsClient,
} from './api/adminSecurityAlerts';
import {
  HttpAdminSettingsClient,
  type AdminSettingsClient,
} from './api/adminSettings';
import {
  HttpAdminStatsClient,
  type AdminStatsClient,
} from './api/adminStats';
import {
  HttpAdminSubscriptionsClient,
  type AdminSubscriptionsClient,
} from './api/adminSubscriptions';
import {
  HttpAdminTeamClient,
  type AdminTeamClient,
} from './api/adminTeam';
import {
  HttpAdminUsersClient,
  type AdminUsersClient,
} from './api/adminUsers';
import {
  HttpAdminWithdrawalsClient,
  type AdminWithdrawalsClient,
} from './api/adminWithdrawals';
import { AdminChangePasswordModal } from './components/AdminChangePasswordModal';
import { AdminLoginScreen } from './components/AdminLoginScreen';
import { AdminReauthModal } from './components/AdminReauthModal';
import { AdminSettingsCenterPanel } from './components/AdminSettingsCenterPanel';
import { AuditLogsPanel } from './components/AuditLogsPanel';
import { BrandingPanel } from './components/BrandingPanel';
import { ContentReportsPanel } from './components/ContentReportsPanel';
import { DocumentsModerationPanel } from './components/DocumentsModerationPanel';
import { FinancePanel } from './components/FinancePanel';
import { GroupedList, GroupedRow, HigButton, StateView } from './components/HigComponents';
import { LiveDeliveriesMapPanel } from './components/LiveDeliveriesMapPanel';
import { NotificationsBroadcastPanel } from './components/NotificationsBroadcastPanel';
import { OrdersManagementPanel } from './components/OrdersManagementPanel';
import { OtpProvidersPanel } from './components/OtpProvidersPanel';
import { PaymentProvidersPanel } from './components/PaymentProvidersPanel';
import { RefundsPanel } from './components/RefundsPanel';
import { RoleRequestsPanel } from './components/RoleRequestsPanel';
import { SecurityLogsPanel } from './components/SecurityLogsPanel';
import { StatisticsPanel } from './components/StatisticsPanel';
import { SubscriptionPlansPanel } from './components/SubscriptionPlansPanel';
import { TeamRolesPanel } from './components/TeamRolesPanel';
import { UsersManagementPanel } from './components/UsersManagementPanel';
import { WithdrawalsPanel } from './components/WithdrawalsPanel';

interface MetaResponse {
  app: string;
  defaultCountry: string;
  defaultCurrency: string;
  defaultLocale: string;
  apiVersion: string;
}

type AdminSection =
  | 'overview'
  | 'security'
  | 'audit'
  | 'team'
  | 'users'
  | 'requests'
  | 'documents'
  | 'orders'
  | 'deliveries'
  | 'reports'
  | 'notifications'
  | 'finance'
  | 'payment_providers'
  | 'otp_providers'
  | 'branding'
  | 'stats'
  | 'withdrawals'
  | 'refunds'
  | 'plans'
  | 'settings';

const NAV_ITEMS: Array<{ id: AdminSection; label: string; icon: typeof LayoutDashboard }> = [
  { id: 'overview', label: 'Tableau de bord', icon: LayoutDashboard },
  { id: 'users', label: 'Utilisateurs', icon: UserCheck },
  { id: 'requests', label: 'Demandes', icon: Users },
  { id: 'documents', label: 'Documents', icon: FileText },
  { id: 'orders', label: 'Commandes', icon: Package },
  { id: 'deliveries', label: 'Livraisons en direct', icon: MapPin },
  { id: 'plans', label: 'Abonnements', icon: CreditCard },
  { id: 'reports', label: 'Signalements & Litiges', icon: Flag },
  { id: 'notifications', label: 'Notifications', icon: Bell },
  { id: 'finance', label: 'Finances', icon: Landmark },
  { id: 'payment_providers', label: 'API Paiements', icon: KeyRound },
  { id: 'otp_providers', label: 'Codes OTP (E-mail/SMS)', icon: MailCheck },
  { id: 'branding', label: 'Apparence', icon: Palette },
  { id: 'stats', label: 'Statistiques', icon: BarChart3 },
  { id: 'withdrawals', label: 'Retraits', icon: Wallet },
  { id: 'refunds', label: 'Remboursements', icon: RotateCcw },
  { id: 'security', label: 'Sécurité', icon: ShieldAlert },
  { id: 'audit', label: 'Journal admin', icon: ClipboardList },
  { id: 'team', label: 'Équipe & Rôles', icon: Shield },
  { id: 'settings', label: 'Paramètres', icon: Settings },
];

const ROLE_LABELS: Record<AdminInternalRole, string> = {
  super_admin: 'Super-admin',
  moderator: 'Modérateur',
  finance: 'Finance',
};

interface AppProps {
  authClient?: AdminAuthClient;
  securityClient?: AdminSecurityClient;
  securityAlertsClient?: AdminSecurityAlertsClient;
  auditLogsClient?: AdminAuditLogsClient;
  usersClient?: AdminUsersClient;
  roleRequestsClient?: AdminRoleRequestsClient;
  documentsClient?: AdminDocumentsClient;
  ordersClient?: AdminOrdersClient;
  deliveriesClient?: AdminDeliveriesClient;
  reportsClient?: AdminReportsClient;
  disputesClient?: AdminDisputesClient;
  notificationsClient?: AdminNotificationsClient;
  financeClient?: AdminFinanceClient;
  paymentProvidersClient?: AdminPaymentProvidersClient;
  otpProvidersClient?: AdminOtpProvidersClient;
  brandingClient?: AdminBrandingClient;
  statsClient?: AdminStatsClient;
  withdrawalsClient?: AdminWithdrawalsClient;
  refundsClient?: AdminRefundsClient;
  plansClient?: AdminPlansClient;
  subscriptionsClient?: AdminSubscriptionsClient;
  teamClient?: AdminTeamClient;
  settingsClient?: AdminSettingsClient;
  turnstileSiteKey?: string;
}

export function App({
  authClient: customAuthClient,
  securityClient: customSecurityClient,
  securityAlertsClient: customSecurityAlertsClient,
  auditLogsClient: customAuditLogsClient,
  usersClient: customUsersClient,
  roleRequestsClient: customRoleRequestsClient,
  documentsClient: customDocumentsClient,
  ordersClient: customOrdersClient,
  deliveriesClient: customDeliveriesClient,
  reportsClient: customReportsClient,
  disputesClient: customDisputesClient,
  notificationsClient: customNotificationsClient,
  financeClient: customFinanceClient,
  paymentProvidersClient: customPaymentProvidersClient,
  otpProvidersClient: customOtpProvidersClient,
  brandingClient: customBrandingClient,
  statsClient: customStatsClient,
  withdrawalsClient: customWithdrawalsClient,
  refundsClient: customRefundsClient,
  plansClient: customPlansClient,
  subscriptionsClient: customSubscriptionsClient,
  teamClient: customTeamClient,
  settingsClient: customSettingsClient,
  turnstileSiteKey,
}: AppProps = {}) {
  const authClient = useMemo(
    () => customAuthClient ?? new HttpAdminAuthClient(),
    [customAuthClient],
  );
  const securityClient = useMemo(
    () => customSecurityClient ?? new HttpAdminSecurityClient(),
    [customSecurityClient],
  );
  const securityAlertsClient = useMemo(
    () => customSecurityAlertsClient ?? new HttpAdminSecurityAlertsClient(),
    [customSecurityAlertsClient],
  );
  const auditLogsClient = useMemo(
    () => customAuditLogsClient ?? new HttpAdminAuditLogsClient(),
    [customAuditLogsClient],
  );
  const usersClient = useMemo(
    () => customUsersClient ?? new HttpAdminUsersClient(),
    [customUsersClient],
  );
  const roleRequestsClient = useMemo(
    () => customRoleRequestsClient ?? new HttpAdminRoleRequestsClient(),
    [customRoleRequestsClient],
  );
  const documentsClient = useMemo(
    () => customDocumentsClient ?? new HttpAdminDocumentsClient(),
    [customDocumentsClient],
  );
  const ordersClient = useMemo(
    () => customOrdersClient ?? new HttpAdminOrdersClient(),
    [customOrdersClient],
  );
  const deliveriesClient = useMemo(
    () => customDeliveriesClient ?? new HttpAdminDeliveriesClient(),
    [customDeliveriesClient],
  );
  const reportsClient = useMemo(
    () => customReportsClient ?? new HttpAdminReportsClient(),
    [customReportsClient],
  );
  const disputesClient = useMemo(
    () => customDisputesClient ?? new HttpAdminDisputesClient(),
    [customDisputesClient],
  );
  const notificationsClient = useMemo(
    () => customNotificationsClient ?? new HttpAdminNotificationsClient(),
    [customNotificationsClient],
  );
  const financeClient = useMemo(
    () => customFinanceClient ?? new HttpAdminFinanceClient(),
    [customFinanceClient],
  );
  const paymentProvidersClient = useMemo(
    () => customPaymentProvidersClient ?? new HttpAdminPaymentProvidersClient(),
    [customPaymentProvidersClient],
  );
  const otpProvidersClient = useMemo(
    () => customOtpProvidersClient ?? new HttpAdminOtpProvidersClient(),
    [customOtpProvidersClient],
  );
  const brandingClient = useMemo(
    () => customBrandingClient ?? new HttpAdminBrandingClient(),
    [customBrandingClient],
  );
  const statsClient = useMemo(
    () => customStatsClient ?? new HttpAdminStatsClient(),
    [customStatsClient],
  );
  const withdrawalsClient = useMemo(
    () => customWithdrawalsClient ?? new HttpAdminWithdrawalsClient(),
    [customWithdrawalsClient],
  );
  const refundsClient = useMemo(
    () => customRefundsClient ?? new HttpAdminRefundsClient(),
    [customRefundsClient],
  );
  const plansClient = useMemo(
    () => customPlansClient ?? new HttpAdminPlansClient(),
    [customPlansClient],
  );
  const subscriptionsClient = useMemo(
    () => customSubscriptionsClient ?? new HttpAdminSubscriptionsClient(),
    [customSubscriptionsClient],
  );
  const teamClient = useMemo(
    () => customTeamClient ?? new HttpAdminTeamClient(),
    [customTeamClient],
  );
  const settingsClient = useMemo(
    () => customSettingsClient ?? new HttpAdminSettingsClient(),
    [customSettingsClient],
  );

  const [section, setSection] = useState<AdminSection>('overview');
  const [darkMode, setDarkMode] = useState(false);
  const [apiMeta, setApiMeta] = useState<MetaResponse | null>(null);
  const [apiStatus, setApiStatus] = useState<'idle' | 'loading' | 'ready' | 'offline'>('idle');

  const [session, setSession] = useState<AdminAuthSession | null>(null);
  const [restoringSession, setRestoringSession] = useState(true);
  const [authNotice, setAuthNotice] = useState<string | null>(null);
  const [showReauthModal, setShowReauthModal] = useState(false);
  const [showChangePasswordModal, setShowChangePasswordModal] = useState(false);
  const [passwordChangeNotice, setPasswordChangeNotice] = useState<string | null>(null);
  const pendingReauthActionRef = useRef<(() => void) | null>(null);
  const lastActivityRef = useRef<number>(Date.now());

  useEffect(() => {
    document.documentElement.dataset.theme = darkMode ? 'dark' : 'light';
  }, [darkMode]);

  const handleLogout = useCallback(
    async (notice: string | null = null) => {
      const token = session?.accessToken;
      clearStoredAdminSession();
      setSession(null);
      setShowReauthModal(false);
      setAuthNotice(notice);
      if (token) {
        try {
          await authClient.logout(token);
        } catch {
          // Déconnexion locale déjà effectuée
        }
      }
    },
    [authClient, session?.accessToken],
  );

  // Restauration sécurisée de session depuis sessionStorage + vérification serveur
  useEffect(() => {
    let cancelled = false;
    const stored = readStoredAdminSession();
    if (!stored) {
      setRestoringSession(false);
      return;
    }

    authClient
      .me(stored.accessToken)
      .then((res) => {
        if (cancelled) return;
        const updated: AdminAuthSession = {
          ...stored,
          user: res.user,
          sessionExpiresAt: res.session.expiresAt ?? stored.sessionExpiresAt,
          lastReauthAt: res.session.lastReauthAt,
          inactivityTimeoutSeconds: res.session.inactivityTimeoutSeconds,
          reauthMaxAgeSeconds: res.session.reauthMaxAgeSeconds,
        };
        saveStoredAdminSession(updated);
        lastActivityRef.current = Date.now();
        setSession(updated);
      })
      .catch((err) => {
        if (cancelled) return;
        clearStoredAdminSession();
        setSession(null);
        if (err instanceof AdminApiError && err.statusCode === 401) {
          setAuthNotice(err.message);
        }
      })
      .finally(() => {
        if (!cancelled) {
          setRestoringSession(false);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [authClient]);

  // Suivi d'inactivité et expiration courte de session administrateur
  useEffect(() => {
    if (!session) return;
    lastActivityRef.current = Date.now();

    const markActivity = () => {
      lastActivityRef.current = Date.now();
    };

    window.addEventListener('pointerdown', markActivity, { passive: true });
    window.addEventListener('keydown', markActivity, { passive: true });
    window.addEventListener('click', markActivity, { passive: true });

    const intervalMs = Math.min(5000, Math.max(250, session.inactivityTimeoutSeconds * 250));
    const timer = window.setInterval(() => {
      const now = Date.now();
      const idleMs = now - lastActivityRef.current;
      if (idleMs >= session.inactivityTimeoutSeconds * 1000) {
        void handleLogout('Déconnexion automatique après inactivité.');
        return;
      }
      const expiresMs = Date.parse(session.sessionExpiresAt);
      if (Number.isFinite(expiresMs) && now >= expiresMs) {
        void handleLogout('Session administrateur expirée. Veuillez vous reconnecter.');
      }
    }, intervalMs);

    return () => {
      window.removeEventListener('pointerdown', markActivity);
      window.removeEventListener('keydown', markActivity);
      window.removeEventListener('click', markActivity);
      window.clearInterval(timer);
    };
  }, [session, handleLogout]);

  useEffect(() => {
    if (!session) return;
    const apiBase = import.meta.env.VITE_API_URL || 'http://127.0.0.1:8787';
    let cancelled = false;
    setApiStatus('loading');

    adminFetch(`${apiBase}/v1/meta`)
      .then((res) => {
        if (!res.ok) throw new Error('API unreachable');
        return res.json() as Promise<MetaResponse>;
      })
      .then((data) => {
        if (!cancelled) {
          setApiMeta(data);
          setApiStatus('ready');
        }
      })
      .catch(() => {
        if (!cancelled) {
          setApiStatus('offline');
        }
      });

    return () => {
      cancelled = true;
    };
  }, [session]);

  if (restoringSession) {
    return (
      <div className="nrisa-auth-shell">
        <div className="nrisa-auth-card">
          <StateView
            title="NRISA Admin"
            description="Vérification de votre session administrateur…"
          />
        </div>
      </div>
    );
  }

  if (!session) {
    return (
      <AdminLoginScreen
        authClient={authClient}
        darkMode={darkMode}
        onToggleDarkMode={() => setDarkMode((prev) => !prev)}
        initialNotice={authNotice}
        turnstileSiteKey={turnstileSiteKey}
        onAuthenticated={(newSession) => {
          saveStoredAdminSession(newSession);
          lastActivityRef.current = Date.now();
          setAuthNotice(null);
          setSession(newSession);
        }}
      />
    );
  }

  const reauthRecent =
    Date.now() - Date.parse(session.lastReauthAt) <= session.reauthMaxAgeSeconds * 1000;

  return (
    <div className="nrisa-shell">
      <a href="#main-content" className="nrisa-skip-link">
        Aller au contenu principal
      </a>
      <aside className="nrisa-sidebar" aria-label="Navigation principale">
        <div className="nrisa-brand">
          <span>NRISA Admin</span>
          <ShieldCheck size={20} aria-hidden="true" />
        </div>

        <div className="nrisa-card-group" style={{ padding: 12, marginBottom: 4 }}>
          <div style={{ fontWeight: 600, fontSize: 14 }}>{session.user.fullName}</div>
          <div style={{ fontSize: 12, color: 'var(--nrisa-text-secondary)', marginBottom: 8 }}>
            {session.user.email}
          </div>
          <span className="nrisa-role-badge">{ROLE_LABELS[session.user.internalRole]}</span>
        </div>

        <nav className="nrisa-nav" aria-label="Sections d'administration">
          {NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            return (
              <button
                key={item.id}
                type="button"
                className="nrisa-nav-item"
                aria-current={section === item.id ? 'page' : undefined}
                onClick={() => setSection(item.id)}
              >
                <Icon size={18} aria-hidden="true" />
                <span>{item.label}</span>
              </button>
            );
          })}
        </nav>

        <div style={{ marginTop: 'auto', display: 'grid', gap: 8 }}>
          <HigButton
            type="button"
            variant="secondary"
            style={{ width: '100%' }}
            onClick={() => setDarkMode((prev) => !prev)}
          >
            {darkMode ? 'Mode clair' : 'Mode sombre'}
          </HigButton>
          <HigButton
            type="button"
            variant="secondary"
            style={{ width: '100%' }}
            onClick={() => void handleLogout(null)}
          >
            <LogOut size={16} aria-hidden="true" />
            <span>Déconnexion</span>
          </HigButton>
        </div>
      </aside>

      <main id="main-content" className="nrisa-main" tabIndex={-1}>
        <h1 className="nrisa-large-title">
          {NAV_ITEMS.find((item) => item.id === section)?.label}
        </h1>
        <p className="nrisa-subtitle">
          Session sécurisée par double authentification (2FA TOTP) — NRISA Administration.
        </p>

        {section === 'overview' && (
          <>
            <GroupedList title="Configuration par défaut">
              <GroupedRow label="Plateforme" value={apiMeta?.app ?? 'NRISA'} />
              <GroupedRow label="Pays de départ" value={apiMeta?.defaultCountry ?? 'BF'} />
              <GroupedRow label="Devise par défaut" value={apiMeta?.defaultCurrency ?? 'XOF'} />
              <GroupedRow label="Langue" value={apiMeta?.defaultLocale ?? 'fr'} />
              <GroupedRow
                label="État API Workers"
                value={
                  apiStatus === 'ready'
                    ? 'Connectée'
                    : apiStatus === 'loading'
                      ? 'Vérification…'
                      : 'Hors ligne (mode local sans API)'
                }
              />
            </GroupedList>

            <GroupedList title="Sécurité de session administrateur">
              {passwordChangeNotice && (
                <div
                  role="status"
                  style={{
                    padding: '12px 16px',
                    fontSize: 13,
                    fontWeight: 600,
                    color: 'var(--color-success, #1a7f37)',
                    background: 'rgba(52, 199, 89, 0.12)',
                  }}
                >
                  {passwordChangeNotice}
                </div>
              )}
              <GroupedRow label="Double authentification (2FA)" value="Active (TOTP)" />
              <GroupedRow
                label="Délai d'inactivité"
                value={`${Math.round(session.inactivityTimeoutSeconds / 60)} min`}
              />
              <GroupedRow
                label="Confirmation actions sensibles"
                value={reauthRecent ? 'Confirmée récemment' : 'Nouvelle confirmation requise'}
              />
              <GroupedRow
                label="Action sensible"
                value={
                  <HigButton
                    type="button"
                    variant="secondary"
                    onClick={() => setShowReauthModal(true)}
                  >
                    Confirmer mon identité
                  </HigButton>
                }
              />
              <GroupedRow
                label="Mot de passe du compte"
                value={
                  <HigButton
                    type="button"
                    variant="secondary"
                    onClick={() => {
                      setPasswordChangeNotice(null);
                      setShowChangePasswordModal(true);
                    }}
                  >
                    Changer mon mot de passe
                  </HigButton>
                }
              />
            </GroupedList>
          </>
        )}

        {section === 'security' && (
          <SecurityLogsPanel
            securityClient={securityClient}
            securityAlertsClient={securityAlertsClient}
            accessToken={session.accessToken}
            internalRole={session.user.internalRole}
            onSessionExpired={(msg) => void handleLogout(msg)}
            onRequireReauth={(action) => {
              pendingReauthActionRef.current = action;
              setShowReauthModal(true);
            }}
          />
        )}

        {section === 'audit' && (
          <AuditLogsPanel
            auditLogsClient={auditLogsClient}
            accessToken={session.accessToken}
            internalRole={session.user.internalRole}
            onSessionExpired={(msg) => void handleLogout(msg)}
            onRequireReauth={(action) => {
              pendingReauthActionRef.current = action;
              setShowReauthModal(true);
            }}
          />
        )}

        {section === 'users' && (
          <UsersManagementPanel
            usersClient={usersClient}
            accessToken={session.accessToken}
            internalRole={session.user.internalRole}
            onSessionExpired={(msg) => void handleLogout(msg)}
            onRequireReauth={(action) => {
              pendingReauthActionRef.current = action;
              setShowReauthModal(true);
            }}
          />
        )}

        {section === 'requests' && (
          <RoleRequestsPanel
            roleRequestsClient={roleRequestsClient}
            accessToken={session.accessToken}
            internalRole={session.user.internalRole}
            onSessionExpired={(msg) => void handleLogout(msg)}
            onRequireReauth={(action) => {
              pendingReauthActionRef.current = action;
              setShowReauthModal(true);
            }}
          />
        )}

        {section === 'documents' && (
          <DocumentsModerationPanel
            documentsClient={documentsClient}
            accessToken={session.accessToken}
            internalRole={session.user.internalRole}
            onSessionExpired={(msg) => void handleLogout(msg)}
            onRequireReauth={(action) => {
              pendingReauthActionRef.current = action;
              setShowReauthModal(true);
            }}
          />
        )}

        {section === 'orders' && (
          <OrdersManagementPanel
            ordersClient={ordersClient}
            accessToken={session.accessToken}
            internalRole={session.user.internalRole}
            onSessionExpired={(msg) => void handleLogout(msg)}
            onRequireReauth={(action) => {
              pendingReauthActionRef.current = action;
              setShowReauthModal(true);
            }}
          />
        )}

        {section === 'deliveries' && (
          <LiveDeliveriesMapPanel
            deliveriesClient={deliveriesClient}
            accessToken={session.accessToken}
            internalRole={session.user.internalRole}
            onSessionExpired={(msg) => void handleLogout(msg)}
            onRequireReauth={(action) => {
              pendingReauthActionRef.current = action;
              setShowReauthModal(true);
            }}
          />
        )}

        {section === 'reports' && (
          <ContentReportsPanel
            reportsClient={reportsClient}
            disputesClient={disputesClient}
            accessToken={session.accessToken}
            internalRole={session.user.internalRole}
            onSessionExpired={(msg) => void handleLogout(msg)}
            onRequireReauth={(action) => {
              pendingReauthActionRef.current = action;
              setShowReauthModal(true);
            }}
          />
        )}

        {section === 'notifications' && (
          <NotificationsBroadcastPanel
            notificationsClient={notificationsClient}
            accessToken={session.accessToken}
            internalRole={session.user.internalRole}
            onSessionExpired={(msg) => void handleLogout(msg)}
            onRequireReauth={(action) => {
              pendingReauthActionRef.current = action;
              setShowReauthModal(true);
            }}
          />
        )}

        {section === 'finance' && (
          <FinancePanel
            financeClient={financeClient}
            accessToken={session.accessToken}
            internalRole={session.user.internalRole}
            onSessionExpired={(msg) => void handleLogout(msg)}
            onRequireReauth={(action) => {
              pendingReauthActionRef.current = action;
              setShowReauthModal(true);
            }}
            onOpenWithdrawals={() => setSection('withdrawals')}
            onOpenRefunds={() => setSection('refunds')}
          />
        )}

        {section === 'payment_providers' && (
          <PaymentProvidersPanel
            client={paymentProvidersClient}
            accessToken={session.accessToken}
            internalRole={session.user.internalRole}
            onSessionExpired={(msg) => void handleLogout(msg)}
            onRequireReauth={(action) => {
              pendingReauthActionRef.current = action;
              setShowReauthModal(true);
            }}
          />
        )}

        {section === 'otp_providers' && (
          <OtpProvidersPanel
            otpProvidersClient={otpProvidersClient}
            accessToken={session.accessToken}
            internalRole={session.user.internalRole}
            onSessionExpired={(msg) => void handleLogout(msg)}
            onRequireReauth={(action) => {
              pendingReauthActionRef.current = action;
              setShowReauthModal(true);
            }}
          />
        )}

        {section === 'branding' && (
          <BrandingPanel
            brandingClient={brandingClient}
            accessToken={session.accessToken}
            internalRole={session.user.internalRole}
            onSessionExpired={(msg) => void handleLogout(msg)}
            onRequireReauth={(action) => {
              pendingReauthActionRef.current = action;
              setShowReauthModal(true);
            }}
          />
        )}

        {section === 'stats' && (
          <StatisticsPanel
            statsClient={statsClient}
            accessToken={session.accessToken}
            internalRole={session.user.internalRole}
            onSessionExpired={(msg) => void handleLogout(msg)}
            onRequireReauth={(action) => {
              pendingReauthActionRef.current = action;
              setShowReauthModal(true);
            }}
          />
        )}

        {section === 'withdrawals' && (
          <WithdrawalsPanel
            withdrawalsClient={withdrawalsClient}
            accessToken={session.accessToken}
            internalRole={session.user.internalRole}
            onSessionExpired={(msg) => void handleLogout(msg)}
            onRequireReauth={(action) => {
              pendingReauthActionRef.current = action;
              setShowReauthModal(true);
            }}
          />
        )}

        {section === 'refunds' && (
          <RefundsPanel
            refundsClient={refundsClient}
            accessToken={session.accessToken}
            internalRole={session.user.internalRole}
            onSessionExpired={(msg) => void handleLogout(msg)}
            onRequireReauth={(action) => {
              pendingReauthActionRef.current = action;
              setShowReauthModal(true);
            }}
          />
        )}

        {section === 'plans' && (
          <SubscriptionPlansPanel
            plansClient={plansClient}
            subscriptionsClient={subscriptionsClient}
            accessToken={session.accessToken}
            internalRole={session.user.internalRole}
            onSessionExpired={(msg) => void handleLogout(msg)}
            onRequireReauth={(action) => {
              pendingReauthActionRef.current = action;
              setShowReauthModal(true);
            }}
          />
        )}

        {section === 'team' && (
          <TeamRolesPanel
            teamClient={teamClient}
            accessToken={session.accessToken}
            currentAdminId={session.user.id}
            internalRole={session.user.internalRole}
            onSessionExpired={(msg) => void handleLogout(msg)}
            onRequireReauth={(action) => {
              pendingReauthActionRef.current = action;
              setShowReauthModal(true);
            }}
          />
        )}

        {section === 'settings' && (
          <AdminSettingsCenterPanel
            settingsClient={settingsClient}
            accessToken={session.accessToken}
            internalRole={session.user.internalRole}
            onSessionExpired={(msg) => void handleLogout(msg)}
            onRequireReauth={(action) => {
              pendingReauthActionRef.current = action;
              setShowReauthModal(true);
            }}
            onOpenPlans={() => setSection('plans')}
          />
        )}
      </main>

      {showReauthModal && (
        <AdminReauthModal
          authClient={authClient}
          accessToken={session.accessToken}
          onConfirmed={(nextReauthAt) => {
            const updated: AdminAuthSession = {
              ...session,
              lastReauthAt: nextReauthAt,
            };
            saveStoredAdminSession(updated);
            setSession(updated);
            setShowReauthModal(false);
            const pending = pendingReauthActionRef.current;
            pendingReauthActionRef.current = null;
            pending?.();
          }}
          onCancel={() => {
            pendingReauthActionRef.current = null;
            setShowReauthModal(false);
          }}
        />
      )}

      {showChangePasswordModal && (
        <AdminChangePasswordModal
          authClient={authClient}
          accessToken={session.accessToken}
          totpEnabled={session.user.totpEnabled}
          onSuccess={({ revokedOtherSessions, lastReauthAt }) => {
            const updated: AdminAuthSession = {
              ...session,
              lastReauthAt,
            };
            saveStoredAdminSession(updated);
            setSession(updated);
            setShowChangePasswordModal(false);
            setPasswordChangeNotice(
              revokedOtherSessions > 0
                ? `Mot de passe administrateur modifié avec succès (${revokedOtherSessions} autre(s) session(s) révoquée(s)).`
                : 'Mot de passe administrateur modifié avec succès.',
            );
          }}
          onCancel={() => setShowChangePasswordModal(false)}
        />
      )}
    </div>
  );
}

export default App;
