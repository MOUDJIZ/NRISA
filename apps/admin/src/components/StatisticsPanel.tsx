import { useCallback, useEffect, useState } from 'react';
import { Download, RefreshCw } from 'lucide-react';
import { AdminApiError, type AdminInternalRole } from '../api/adminAuth';
import type { AdminStatsClient, AdminStatsOverviewResponse } from '../api/adminStats';
import { GroupedList, GroupedRow, HigButton, StateView } from './HigComponents';

interface StatisticsPanelProps {
  statsClient: AdminStatsClient;
  accessToken: string;
  internalRole: AdminInternalRole;
  onSessionExpired: (message: string) => void;
  onRequireReauth: (pendingAction: () => void) => void;
}

function formatMoney(amount: number, currency: string): string {
  return `${amount.toLocaleString('fr-FR')} ${currency}`;
}

export function StatisticsPanel({
  statsClient,
  accessToken,
  internalRole,
  onSessionExpired,
  onRequireReauth,
}: StatisticsPanelProps) {
  const canViewStats = internalRole === 'super_admin' || internalRole === 'finance';

  const [days, setDays] = useState<number>(30);
  const [countryCode, setCountryCode] = useState('');
  const [loading, setLoading] = useState(true);
  const [exporting, setExporting] = useState<'csv' | 'json' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [data, setData] = useState<AdminStatsOverviewResponse | null>(null);

  const loadStats = useCallback(async () => {
    if (!canViewStats) {
      setLoading(false);
      return;
    }
    const cleanCountry = countryCode.trim().toUpperCase();
    if (cleanCountry && cleanCountry.length !== 2) {
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const res = await statsClient.getOverview(accessToken, {
        days,
        ...(cleanCountry ? { countryCode: cleanCountry } : {}),
      });
      setData(res);
    } catch (err) {
      if (err instanceof AdminApiError && err.statusCode === 401) {
        onSessionExpired(err.message);
        return;
      }
      setError(
        err instanceof AdminApiError ? err.message : 'Impossible de charger les statistiques.',
      );
    } finally {
      setLoading(false);
    }
  }, [accessToken, canViewStats, countryCode, days, onSessionExpired, statsClient]);

  useEffect(() => {
    void loadStats();
  }, [loadStats]);

  const handleExport = useCallback(
    async (format: 'csv' | 'json') => {
      const cleanCountry = countryCode.trim().toUpperCase();
      setExporting(format);
      setError(null);
      setNotice(null);
      try {
        const content = await statsClient.exportReport(accessToken, {
          format,
          days,
          ...(cleanCountry ? { countryCode: cleanCountry } : {}),
        });
        const mime =
          format === 'csv' ? 'text/csv;charset=utf-8' : 'application/json;charset=utf-8';
        const blob = new Blob([content], { type: mime });
        const url = URL.createObjectURL(blob);
        const link = document.createElement('a');
        link.href = url;
        link.download = `nrisa-statistiques-${days}j.${format}`;
        link.click();
        URL.revokeObjectURL(url);
        setNotice(`Rapport statistiques (${format.toUpperCase()}) téléchargé.`);
      } catch (err) {
        if (err instanceof AdminApiError && err.statusCode === 401) {
          onSessionExpired(err.message);
          return;
        }
        if (err instanceof AdminApiError && err.code === 'ADMIN_REAUTH_REQUIRED') {
          onRequireReauth(() => {
            void handleExport(format);
          });
          return;
        }
        setError(err instanceof AdminApiError ? err.message : 'Export statistiques impossible.');
      } finally {
        setExporting(null);
      }
    },
    [accessToken, countryCode, days, onRequireReauth, onSessionExpired, statsClient],
  );

  if (!canViewStats) {
    return (
      <StateView
        title="Accès réservé Super-admin et Finance"
        description="Seuls les comptes Super-admin et Finance peuvent consulter et exporter les statistiques de ventes, d'abonnés, de livraisons et de revenus."
      />
    );
  }

  const currency = data?.currency ?? 'XOF';
  const maxDailySales = data
    ? Math.max(1, ...data.dailySeries.map((d) => d.salesAmount))
    : 1;

  return (
    <div style={{ display: 'grid', gap: 16 }}>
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
            aria-label="Période des statistiques"
            className="nrisa-input"
            style={{ width: 'auto', minWidth: 165 }}
            value={String(days)}
            onChange={(e) => setDays(Number(e.target.value))}
          >
            <option value="7">7 derniers jours</option>
            <option value="30">30 derniers jours</option>
            <option value="90">90 derniers jours</option>
            <option value="365">12 derniers mois</option>
          </select>

          <input
            aria-label="Filtrer par pays ISO"
            className="nrisa-input"
            style={{ width: 130 }}
            placeholder="Pays (ex. BF)"
            maxLength={2}
            value={countryCode}
            onChange={(e) => setCountryCode(e.target.value)}
          />
        </div>

        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
          <HigButton
            type="button"
            variant="secondary"
            disabled={exporting !== null}
            onClick={() => void handleExport('csv')}
          >
            <Download size={15} aria-hidden="true" />
            <span>{exporting === 'csv' ? 'Export…' : 'Exporter CSV'}</span>
          </HigButton>
          <HigButton
            type="button"
            variant="secondary"
            disabled={exporting !== null}
            onClick={() => void handleExport('json')}
          >
            <Download size={15} aria-hidden="true" />
            <span>{exporting === 'json' ? 'Export…' : 'Exporter JSON'}</span>
          </HigButton>
          <HigButton
            type="button"
            variant="secondary"
            disabled={loading}
            onClick={() => void loadStats()}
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

      {loading && !data ? (
        <StateView title="Statistiques" description="Calcul des indicateurs de la plateforme…" />
      ) : data ? (
        <>
          <GroupedList title="Revenus & Volume d'affaires">
            <GroupedRow
              label="Revenus nets plateforme (commissions)"
              value={formatMoney(data.revenue.totalPlatformRevenue, currency)}
            />
            <GroupedRow
              label="Volume brut global (GMV physique + abonnements)"
              value={formatMoney(data.revenue.totalGrossMerchandiseVolume, currency)}
            />
            <GroupedRow
              label="Commissions physiques / livraisons / abonnements"
              value={`${formatMoney(data.revenue.physicalCommissions, currency)} · ${formatMoney(data.revenue.deliveryCommissions, currency)} · ${formatMoney(data.revenue.subscriptionCommissions, currency)}`}
            />
            <GroupedRow
              label="Remboursements / Retraits versés"
              value={`${formatMoney(data.revenue.refundsTotal, currency)} (${data.revenue.refundsCount}) · ${formatMoney(data.revenue.withdrawalsCompletedTotal, currency)} (${data.revenue.withdrawalsCompletedCount})`}
            />
          </GroupedList>

          <GroupedList title="Ventes de documents physiques">
            <GroupedRow
              label="Commandes payées / Livrées / Annulées"
              value={`${data.sales.paidOrdersCount} payées · ${data.sales.deliveredOrdersCount} livrées · ${data.sales.cancelledOrdersCount} annulées`}
            />
            <GroupedRow label="Exemplaires vendus" value={data.sales.unitsSold} />
            <GroupedRow
              label="Chiffre d'affaires physique"
              value={formatMoney(data.sales.grossSalesAmount, currency)}
            />
            <GroupedRow
              label="Panier moyen"
              value={formatMoney(data.sales.averageOrderValue, currency)}
            />
          </GroupedList>

          <GroupedList title="Abonnés actifs & Lectures numériques">
            <GroupedRow
              label="Abonnés actifs (dont délai de grâce)"
              value={`${data.subscriptions.activeCount} actifs (+${data.subscriptions.gracePeriodCount} grâce)`}
            />
            <GroupedRow
              label="Nouveaux abonnements sur la période"
              value={data.subscriptions.newInPeriodCount}
            />
            <GroupedRow
              label="Taux de renouvellement automatique"
              value={`${data.subscriptions.autoRenewRatePercent} %`}
            />
            <GroupedRow
              label="Lectures numériques / Pages lues"
              value={`${data.subscriptions.readingEventsCount} sessions · ${data.subscriptions.pagesReadInPeriod.toLocaleString('fr-FR')} pages`}
            />
          </GroupedList>

          <GroupedList title="Performance des livraisons">
            <GroupedRow
              label="Courses livrées / Totales"
              value={`${data.deliveries.deliveredCount} / ${data.deliveries.totalCount} (${data.deliveries.completionRatePercent} %)`}
            />
            <GroupedRow
              label="Temps moyen de livraison"
              value={
                data.deliveries.averageDeliveryMinutes !== null
                  ? `${data.deliveries.averageDeliveryMinutes} min`
                  : '—'
              }
            />
            <GroupedRow
              label="Courses en cours / Sans livreur"
              value={`${data.deliveries.inProgressCount} en cours · ${data.deliveries.noCourierCount} sans livreur`}
            />
            <GroupedRow
              label="Livreurs actuellement en ligne"
              value={data.deliveries.activeCouriersOnlineCount}
            />
          </GroupedList>

          {data.dailySeries.length > 0 && (
            <div className="nrisa-card-group" style={{ padding: 16 }}>
              <strong style={{ display: 'block', fontSize: 15, marginBottom: 10 }}>
                Évolution quotidienne des ventes ({currency})
              </strong>
              <svg
                role="img"
                aria-label="Graphique quotidien des ventes"
                viewBox="0 0 680 180"
                style={{ width: '100%', height: 'auto', display: 'block' }}
              >
                {data.dailySeries.map((point, idx) => {
                  const slotW = 640 / Math.max(1, data.dailySeries.length);
                  const barW = Math.max(8, Math.min(36, slotW * 0.62));
                  const barH = Math.max(4, Math.round((point.salesAmount / maxDailySales) * 124));
                  const x = 20 + idx * slotW + (slotW - barW) / 2;
                  const y = 148 - barH;
                  return (
                    <g key={point.date}>
                      <rect
                        x={x}
                        y={y}
                        width={barW}
                        height={barH}
                        rx={4}
                        fill="var(--nrisa-accent)"
                      />
                      <text
                        x={x + barW / 2}
                        y={168}
                        textAnchor="middle"
                        fontSize="10"
                        fill="var(--nrisa-text-secondary)"
                      >
                        {point.date.slice(5)}
                      </text>
                    </g>
                  );
                })}
              </svg>
            </div>
          )}

          {data.sales.topDocuments.length > 0 && (
            <GroupedList title="Meilleures ventes (documents)">
              {data.sales.topDocuments.map((doc) => (
                <GroupedRow
                  key={doc.id}
                  label={`${doc.title} (${doc.unitsSold} ex. · ${doc.ordersCount} cmd)`}
                  value={formatMoney(doc.revenueAmount, currency)}
                />
              ))}
            </GroupedList>
          )}

          {data.subscriptions.plansBreakdown.length > 0 && (
            <GroupedList title="Répartition des abonnés par formule">
              {data.subscriptions.plansBreakdown.map((plan) => (
                <GroupedRow
                  key={plan.id}
                  label={`${plan.name} (${plan.code})`}
                  value={`${plan.activeCount} abonné${plan.activeCount > 1 ? 's' : ''}`}
                />
              ))}
            </GroupedList>
          )}
        </>
      ) : null}
    </div>
  );
}
