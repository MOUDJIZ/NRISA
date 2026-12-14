import { useCallback, useEffect, useMemo, useState } from 'react';
import { MapPin, RefreshCw, RotateCcw } from 'lucide-react';
import { AdminApiError, type AdminInternalRole } from '../api/adminAuth';
import type {
  AdminDeliveriesClient,
  AdminLiveDeliveriesResponse,
  AdminLiveDeliveryItem,
  MapPoint,
} from '../api/adminDeliveries';
import { GroupedList, GroupedRow, HigButton, StateView } from './HigComponents';

interface LiveDeliveriesMapPanelProps {
  deliveriesClient: AdminDeliveriesClient;
  accessToken: string;
  internalRole: AdminInternalRole;
  onSessionExpired: (message: string) => void;
  onRequireReauth: (pendingAction: () => void) => void;
}

const DELIVERY_STATUS_LABELS: Record<string, string> = {
  searching: 'Recherche livreur',
  accepted: 'Acceptée',
  picked_up: 'Récupérée',
  en_route: 'En route',
  arrived: 'Arrivé sur place',
  no_courier: 'Aucun livreur',
  delivered: 'Livrée',
  cancelled: 'Annulée',
};

const MAP_WIDTH = 760;
const MAP_HEIGHT = 360;
const MAP_PADDING = 38;

interface Bounds {
  minLat: number;
  maxLat: number;
  minLng: number;
  maxLng: number;
}

function computeMapBounds(data: AdminLiveDeliveriesResponse): Bounds {
  const points: MapPoint[] = [data.mapCenter];

  for (const d of data.deliveries) {
    points.push(d.pickupLocation, d.dropoffLocation);
    if (d.livePosition) {
      points.push({ latitude: d.livePosition.latitude, longitude: d.livePosition.longitude });
    }
    for (const pt of d.trail) {
      points.push({ latitude: pt.latitude, longitude: pt.longitude });
    }
  }
  for (const c of data.onlineCouriers) {
    if (c.latitude !== null && c.longitude !== null) {
      points.push({ latitude: c.latitude, longitude: c.longitude });
    }
  }

  let minLat = points[0]!.latitude;
  let maxLat = points[0]!.latitude;
  let minLng = points[0]!.longitude;
  let maxLng = points[0]!.longitude;

  for (const p of points) {
    if (p.latitude < minLat) minLat = p.latitude;
    if (p.latitude > maxLat) maxLat = p.latitude;
    if (p.longitude < minLng) minLng = p.longitude;
    if (p.longitude > maxLng) maxLng = p.longitude;
  }

  const latSpan = Math.max(0.025, maxLat - minLat);
  const lngSpan = Math.max(0.035, maxLng - minLng);
  const latPad = latSpan * 0.16;
  const lngPad = lngSpan * 0.16;

  return {
    minLat: minLat - latPad,
    maxLat: maxLat + latPad,
    minLng: minLng - lngPad,
    maxLng: maxLng + lngPad,
  };
}

function projectPoint(point: MapPoint, bounds: Bounds): { x: number; y: number } {
  const xRatio = (point.longitude - bounds.minLng) / Math.max(1e-6, bounds.maxLng - bounds.minLng);
  const yRatio = (bounds.maxLat - point.latitude) / Math.max(1e-6, bounds.maxLat - bounds.minLat);
  return {
    x: MAP_PADDING + xRatio * (MAP_WIDTH - MAP_PADDING * 2),
    y: MAP_PADDING + yRatio * (MAP_HEIGHT - MAP_PADDING * 2),
  };
}

export function LiveDeliveriesMapPanel({
  deliveriesClient,
  accessToken,
  internalRole,
  onSessionExpired,
  onRequireReauth,
}: LiveDeliveriesMapPanelProps) {
  const canView = internalRole === 'super_admin' || internalRole === 'moderator';
  const canRetry = internalRole === 'super_admin';

  const [statusFilter, setStatusFilter] = useState('');
  const [autoRefresh, setAutoRefresh] = useState(true);
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [data, setData] = useState<AdminLiveDeliveriesResponse | null>(null);
  const [selectedDeliveryId, setSelectedDeliveryId] = useState<string | null>(null);

  const loadLive = useCallback(async () => {
    if (!canView) {
      setLoading(false);
      return;
    }
    setError(null);
    try {
      const res = await deliveriesClient.listLive(accessToken, {
        ...(statusFilter ? { status: statusFilter } : {}),
      });
      setData(res);
      setSelectedDeliveryId((prev) => {
        if (prev && res.deliveries.some((d) => d.deliveryId === prev)) {
          return prev;
        }
        return res.deliveries[0]?.deliveryId ?? null;
      });
    } catch (err) {
      if (err instanceof AdminApiError && err.statusCode === 401) {
        onSessionExpired(err.message);
        return;
      }
      setError(
        err instanceof AdminApiError
          ? err.message
          : 'Impossible de charger les livraisons en direct.',
      );
    } finally {
      setLoading(false);
    }
  }, [accessToken, canView, deliveriesClient, onSessionExpired, statusFilter]);

  useEffect(() => {
    setLoading(true);
    void loadLive();
  }, [loadLive]);

  useEffect(() => {
    if (!canView || !autoRefresh) return;
    const intervalMs = Math.max(5000, (data?.gpsIntervalSec ?? 10) * 1000);
    const timer = window.setInterval(() => {
      void loadLive();
    }, intervalMs);
    return () => window.clearInterval(timer);
  }, [autoRefresh, canView, data?.gpsIntervalSec, loadLive]);

  const handleRetrySearch = useCallback(
    async (delivery: AdminLiveDeliveryItem) => {
      setBusyId(delivery.deliveryId);
      setError(null);
      setNotice(null);
      try {
        const res = await deliveriesClient.retrySearch(accessToken, delivery.deliveryId);
        setNotice(
          `Recherche de livreur relancée pour « ${delivery.documentTitle} » (rayon ${res.delivery.searchRadiusKm} km).`,
        );
        await loadLive();
      } catch (err) {
        if (err instanceof AdminApiError && err.statusCode === 401) {
          onSessionExpired(err.message);
          return;
        }
        if (err instanceof AdminApiError && err.code === 'ADMIN_REAUTH_REQUIRED') {
          onRequireReauth(() => {
            void handleRetrySearch(delivery);
          });
          return;
        }
        setError(err instanceof AdminApiError ? err.message : 'Relance impossible.');
      } finally {
        setBusyId(null);
      }
    },
    [accessToken, deliveriesClient, loadLive, onRequireReauth, onSessionExpired],
  );

  const bounds = useMemo(() => (data ? computeMapBounds(data) : null), [data]);
  const selectedDelivery = useMemo(
    () => data?.deliveries.find((d) => d.deliveryId === selectedDeliveryId) ?? null,
    [data, selectedDeliveryId],
  );

  if (!canView) {
    return (
      <StateView
        title="Accès réservé Super-admin et Modérateur"
        description="Votre rôle interne ne permet pas de consulter la carte des livraisons en direct."
      />
    );
  }

  return (
    <div style={{ display: 'grid', gap: 16 }}>
      {data && (
        <GroupedList title="Supervision temps réel des livraisons">
          <GroupedRow label="Courses en cours" value={data.summary.inProgressCount} />
          <GroupedRow label="En recherche de livreur" value={data.summary.searchingCount} />
          <GroupedRow label="Sans livreur (alerte)" value={data.summary.noCourierCount} />
          <GroupedRow label="Livreurs en ligne" value={data.summary.onlineCouriersCount} />
          <GroupedRow label="Livrées aujourd'hui" value={data.summary.deliveredTodayCount} />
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
            aria-label="Filtrer les livraisons par statut"
            className="nrisa-input"
            style={{ width: 'auto', minWidth: 185 }}
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value)}
          >
            <option value="">Toutes les courses actives</option>
            <option value="searching">Recherche livreur</option>
            <option value="accepted">Acceptée</option>
            <option value="picked_up">Récupérée</option>
            <option value="en_route">En route</option>
            <option value="arrived">Arrivé sur place</option>
            <option value="no_courier">Aucun livreur</option>
          </select>

          <HigButton
            type="button"
            variant="secondary"
            onClick={() => setAutoRefresh((prev) => !prev)}
          >
            {autoRefresh
              ? `Actualisation auto (${data?.gpsIntervalSec ?? 10}s)`
              : 'Actualisation manuelle'}
          </HigButton>
        </div>

        <HigButton
          type="button"
          variant="secondary"
          disabled={loading}
          onClick={() => void loadLive()}
        >
          <RefreshCw size={15} aria-hidden="true" />
          <span>Actualiser la carte</span>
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

      {loading && !data ? (
        <StateView
          title="Carte des livraisons en direct"
          description="Connexion aux positions GPS temps réel…"
        />
      ) : data && bounds ? (
        <div className="nrisa-card-group" style={{ padding: 16 }}>
          <div
            style={{
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              marginBottom: 10,
              flexWrap: 'wrap',
              gap: 8,
            }}
          >
            <strong style={{ fontSize: 15, display: 'inline-flex', alignItems: 'center', gap: 6 }}>
              <MapPin size={16} aria-hidden="true" />
              <span>Carte GPS en direct</span>
            </strong>
            <span style={{ fontSize: 12, color: 'var(--nrisa-text-secondary)' }}>
              Vendeur (bleu) · Destination client (vert) · Livreur actif (orange) · Livreur libre
              (gris)
            </span>
          </div>

          <svg
            role="img"
            aria-label="Carte des livraisons en direct"
            viewBox={`0 0 ${MAP_WIDTH} ${MAP_HEIGHT}`}
            style={{
              width: '100%',
              height: 'auto',
              display: 'block',
              borderRadius: 'var(--nrisa-radius-sm)',
              background: 'var(--nrisa-bg-primary)',
              border: '1px solid var(--nrisa-separator)',
            }}
          >
            {[0.2, 0.4, 0.6, 0.8].map((ratio) => (
              <g key={ratio}>
                <line
                  x1={MAP_WIDTH * ratio}
                  y1={0}
                  x2={MAP_WIDTH * ratio}
                  y2={MAP_HEIGHT}
                  stroke="var(--nrisa-separator)"
                  strokeDasharray="4 4"
                />
                <line
                  x1={0}
                  y1={MAP_HEIGHT * ratio}
                  x2={MAP_WIDTH}
                  y2={MAP_HEIGHT * ratio}
                  stroke="var(--nrisa-separator)"
                  strokeDasharray="4 4"
                />
              </g>
            ))}

            {/* Livreurs en ligne disponibles (sans course active) */}
            {data.onlineCouriers
              .filter((c) => !c.activeDeliveryId && c.latitude !== null && c.longitude !== null)
              .map((c) => {
                const pos = projectPoint(
                  { latitude: c.latitude!, longitude: c.longitude! },
                  bounds,
                );
                return (
                  <g key={`idle_${c.userId}`}>
                    <circle cx={pos.x} cy={pos.y} r={6} fill="var(--nrisa-text-secondary)" opacity={0.75} />
                    <text
                      x={pos.x + 9}
                      y={pos.y + 4}
                      fontSize="11"
                      fill="var(--nrisa-text-secondary)"
                    >
                      {c.fullName}
                    </text>
                  </g>
                );
              })}

            {/* Courses actives : trajet, trace GPS et marqueurs */}
            {data.deliveries.map((d) => {
              const pickup = projectPoint(d.pickupLocation, bounds);
              const dropoff = projectPoint(d.dropoffLocation, bounds);
              const isSelected = d.deliveryId === selectedDeliveryId;
              const courierPt = d.livePosition
                ? projectPoint(
                    { latitude: d.livePosition.latitude, longitude: d.livePosition.longitude },
                    bounds,
                  )
                : null;
              const trailPoints = d.trail
                .map((pt) => {
                  const proj = projectPoint(
                    { latitude: pt.latitude, longitude: pt.longitude },
                    bounds,
                  );
                  return `${proj.x.toFixed(1)},${proj.y.toFixed(1)}`;
                })
                .join(' ');

              return (
                <g
                  key={d.deliveryId}
                  onClick={() => setSelectedDeliveryId(d.deliveryId)}
                  style={{ cursor: 'pointer' }}
                >
                  <line
                    x1={pickup.x}
                    y1={pickup.y}
                    x2={dropoff.x}
                    y2={dropoff.y}
                    stroke="var(--nrisa-accent)"
                    strokeWidth={isSelected ? 2.5 : 1.5}
                    strokeDasharray="6 4"
                    opacity={isSelected ? 0.9 : 0.45}
                  />

                  {d.trail.length >= 2 && (
                    <polyline
                      points={trailPoints}
                      fill="none"
                      stroke="var(--nrisa-warning)"
                      strokeWidth={isSelected ? 3 : 2}
                    />
                  )}

                  <circle
                    cx={pickup.x}
                    cy={pickup.y}
                    r={isSelected ? 7 : 5}
                    fill="var(--nrisa-accent)"
                  />
                  <circle
                    cx={dropoff.x}
                    cy={dropoff.y}
                    r={isSelected ? 7 : 5}
                    fill="var(--nrisa-success)"
                  />

                  {courierPt && (
                    <g>
                      <circle
                        cx={courierPt.x}
                        cy={courierPt.y}
                        r={isSelected ? 13 : 9}
                        fill="var(--nrisa-warning)"
                        opacity={0.25}
                      />
                      <circle
                        cx={courierPt.x}
                        cy={courierPt.y}
                        r={isSelected ? 7 : 5.5}
                        fill="var(--nrisa-warning)"
                      />
                      {isSelected && (
                        <text
                          x={courierPt.x + 11}
                          y={courierPt.y - 8}
                          fontSize="12"
                          fontWeight="600"
                          fill="var(--nrisa-text-primary)"
                        >
                          {d.courier?.fullName ?? 'Livreur'}
                          {d.livePosition && d.livePosition.etaMinutes > 0
                            ? ` · ${d.livePosition.etaMinutes} min`
                            : ''}
                        </text>
                      )}
                    </g>
                  )}
                </g>
              );
            })}
          </svg>

          {selectedDelivery && (
            <div
              style={{
                marginTop: 12,
                padding: 12,
                borderRadius: 'var(--nrisa-radius-sm)',
                background: 'var(--nrisa-bg-primary)',
                display: 'grid',
                gap: 4,
                fontSize: 13,
              }}
            >
              <strong>
                Course sélectionnée : {selectedDelivery.documentTitle} (
                {DELIVERY_STATUS_LABELS[selectedDelivery.deliveryStatus] ??
                  selectedDelivery.deliveryStatus}
                )
              </strong>
              <span style={{ color: 'var(--nrisa-text-secondary)' }}>
                Client : {selectedDelivery.buyer.fullName} · Destination :{' '}
                {selectedDelivery.dropoffAddress}
                {selectedDelivery.dropoffCity ? `, ${selectedDelivery.dropoffCity}` : ''}
              </span>
              <span style={{ color: 'var(--nrisa-text-secondary)' }}>
                Livreur :{' '}
                {selectedDelivery.courier
                  ? `${selectedDelivery.courier.fullName} (${selectedDelivery.courier.vehicleType})`
                  : 'Aucun livreur attribué'}
                {selectedDelivery.livePosition
                  ? ` · GPS : ${selectedDelivery.livePosition.latitude.toFixed(4)}, ${selectedDelivery.livePosition.longitude.toFixed(4)} · ETA ${selectedDelivery.livePosition.etaMinutes} min (${selectedDelivery.livePosition.remainingDistanceKm.toFixed(1)} km)`
                  : ''}
              </span>
            </div>
          )}
        </div>
      ) : null}

      {data && data.deliveries.length === 0 ? (
        <StateView
          title="Aucune course active"
          description="Aucune livraison ne correspond au filtre actuel."
        />
      ) : data ? (
        <GroupedList title={`Courses suivies (${data.deliveries.length})`}>
          {data.deliveries.map((d) => {
            const isSelected = d.deliveryId === selectedDeliveryId;
            return (
              <div
                key={d.deliveryId}
                className="nrisa-row"
                style={{
                  alignItems: 'flex-start',
                  flexWrap: 'wrap',
                  gap: 12,
                  background: isSelected
                    ? 'color-mix(in srgb, var(--nrisa-accent) 8%, transparent)'
                    : undefined,
                }}
              >
                <div style={{ display: 'grid', gap: 4, flex: '1 1 320px' }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                    <strong style={{ fontSize: 15 }}>{d.documentTitle}</strong>
                    <span className="nrisa-role-badge">
                      {DELIVERY_STATUS_LABELS[d.deliveryStatus] ?? d.deliveryStatus}
                    </span>
                    {d.livePosition && (
                      <span
                        className="nrisa-role-badge"
                        style={{
                          background: 'color-mix(in srgb, var(--nrisa-warning) 16%, transparent)',
                          color: 'var(--nrisa-warning)',
                        }}
                      >
                        ETA {d.livePosition.etaMinutes} min ·{' '}
                        {d.livePosition.remainingDistanceKm.toFixed(1)} km
                      </span>
                    )}
                  </div>
                  <span style={{ fontSize: 13, color: 'var(--nrisa-text-secondary)' }}>
                    Course {d.deliveryId} · Client : {d.buyer.fullName} · Vendeur :{' '}
                    {d.seller.fullName}
                  </span>
                  <span style={{ fontSize: 12, color: 'var(--nrisa-text-secondary)' }}>
                    {d.dropoffAddress}
                    {d.courier ? ` · Livreur : ${d.courier.fullName}` : ''}
                    {d.incidentNote ? ` · Incident : ${d.incidentNote}` : ''}
                  </span>
                </div>

                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
                  <HigButton
                    type="button"
                    variant="secondary"
                    onClick={() => setSelectedDeliveryId(d.deliveryId)}
                  >
                    Centrer sur carte
                  </HigButton>

                  {canRetry && d.deliveryStatus === 'no_courier' && (
                    <HigButton
                      type="button"
                      disabled={busyId === d.deliveryId}
                      onClick={() => void handleRetrySearch(d)}
                    >
                      <RotateCcw size={15} aria-hidden="true" />
                      <span>Relancer la recherche</span>
                    </HigButton>
                  )}
                </div>
              </div>
            );
          })}
        </GroupedList>
      ) : null}
    </div>
  );
}
