export interface LiveGpsPosition {
  deliveryId: string;
  courierId: string;
  latitude: number;
  longitude: number;
  heading: number | null;
  speedKmh: number | null;
  accuracyMeters: number | null;
  remainingDistanceKm: number | null;
  etaMinutes: number | null;
  recordedAt: string;
}

export interface GpsTrailPoint {
  latitude: number;
  longitude: number;
  recordedAt: string;
}

interface StoredTrackerState {
  closed: boolean;
  closedReason: string | null;
  lastPosition: LiveGpsPosition | null;
  trail: GpsTrailPoint[];
}

export interface TrackerStorageAdapter {
  get<T>(key: string): Promise<T | undefined>;
  put<T>(key: string, value: T): Promise<void>;
}

export interface TrackerSocketAdapter {
  send(data: string): void;
  close(code?: number, reason?: string): void;
}

export interface TrackerRuntimeAdapter {
  storage: TrackerStorageAdapter;
  getWebSockets(): TrackerSocketAdapter[];
  acceptUpgrade?(): { response: Response; serverSocket: TrackerSocketAdapter };
}

const STATE_KEY = 'tracker_state';
export const MAX_TRAIL_POINTS = 30;

/**
 * Moteur métier pur du Durable Object DeliveryTracker (1 instance par course).
 * Découplé de `cloudflare:workers` pour permettre les tests unitaires et d'intégration complets.
 */
export class DeliveryTrackerCore {
  constructor(private readonly runtime: TrackerRuntimeAdapter) {}

  private async loadState(): Promise<StoredTrackerState> {
    const saved = await this.runtime.storage.get<StoredTrackerState>(STATE_KEY);
    if (saved) return saved;
    return {
      closed: false,
      closedReason: null,
      lastPosition: null,
      trail: [],
    };
  }

  private broadcast(payload: Record<string, unknown>): number {
    const sockets = this.runtime.getWebSockets();
    const serialized = JSON.stringify(payload);
    let delivered = 0;
    for (const ws of sockets) {
      try {
        ws.send(serialized);
        delivered += 1;
      } catch {
        try {
          ws.close(1011, 'Send failed');
        } catch {
          // Déjà fermé
        }
      }
    }
    return delivered;
  }

  async handleFetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const state = await this.loadState();

    if (request.method === 'GET' && url.pathname === '/status') {
      return Response.json({
        ok: true,
        tracker: 'ready',
        active: !state.closed,
        hasPosition: state.lastPosition !== null,
        subscribers: this.runtime.getWebSockets().length,
      });
    }

    if (request.method === 'GET' && url.pathname === '/position') {
      return Response.json({
        active: !state.closed,
        closedReason: state.closedReason,
        position: state.closed ? null : state.lastPosition,
        trail: state.closed ? [] : state.trail,
        subscribers: this.runtime.getWebSockets().length,
      });
    }

    if (request.method === 'POST' && url.pathname === '/position') {
      if (state.closed) {
        return Response.json(
          { error: 'TRACKER_CLOSED', message: 'Le suivi GPS de cette course est clôturé.' },
          { status: 409 },
        );
      }

      let body: Partial<LiveGpsPosition>;
      try {
        body = (await request.json()) as Partial<LiveGpsPosition>;
      } catch {
        return Response.json({ error: 'INVALID_JSON' }, { status: 400 });
      }

      if (
        typeof body.deliveryId !== 'string' ||
        typeof body.courierId !== 'string' ||
        typeof body.latitude !== 'number' ||
        typeof body.longitude !== 'number' ||
        !Number.isFinite(body.latitude) ||
        !Number.isFinite(body.longitude)
      ) {
        return Response.json({ error: 'INVALID_POSITION' }, { status: 400 });
      }

      const recordedAt =
        typeof body.recordedAt === 'string' && body.recordedAt.length > 0
          ? body.recordedAt
          : new Date().toISOString();

      const position: LiveGpsPosition = {
        deliveryId: body.deliveryId,
        courierId: body.courierId,
        latitude: body.latitude,
        longitude: body.longitude,
        heading:
          typeof body.heading === 'number' && Number.isFinite(body.heading) ? body.heading : null,
        speedKmh:
          typeof body.speedKmh === 'number' && Number.isFinite(body.speedKmh)
            ? body.speedKmh
            : null,
        accuracyMeters:
          typeof body.accuracyMeters === 'number' && Number.isFinite(body.accuracyMeters)
            ? body.accuracyMeters
            : null,
        remainingDistanceKm:
          typeof body.remainingDistanceKm === 'number' && Number.isFinite(body.remainingDistanceKm)
            ? body.remainingDistanceKm
            : null,
        etaMinutes:
          typeof body.etaMinutes === 'number' && Number.isFinite(body.etaMinutes)
            ? body.etaMinutes
            : null,
        recordedAt,
      };

      const nextTrail: GpsTrailPoint[] = [
        ...state.trail,
        { latitude: position.latitude, longitude: position.longitude, recordedAt },
      ].slice(-MAX_TRAIL_POINTS);

      const nextState: StoredTrackerState = {
        closed: false,
        closedReason: null,
        lastPosition: position,
        trail: nextTrail,
      };
      await this.runtime.storage.put(STATE_KEY, nextState);

      const subscribers = this.broadcast({
        type: 'location_update',
        position,
      });

      return Response.json({
        position,
        trailCount: nextTrail.length,
        subscribers,
      });
    }

    if (request.method === 'POST' && url.pathname === '/close') {
      let reason = 'completed';
      try {
        const raw = (await request.json()) as { reason?: unknown };
        if (typeof raw?.reason === 'string' && raw.reason.trim().length > 0) {
          reason = raw.reason.trim().slice(0, 80);
        }
      } catch {
        // Corps optionnel
      }

      const nextState: StoredTrackerState = {
        closed: true,
        closedReason: reason,
        lastPosition: null,
        trail: [],
      };
      await this.runtime.storage.put(STATE_KEY, nextState);

      const sockets = this.runtime.getWebSockets();
      const closeMsg = JSON.stringify({ type: 'delivery_closed', reason });
      for (const ws of sockets) {
        try {
          ws.send(closeMsg);
          ws.close(1000, 'Delivery tracking closed');
        } catch {
          // Déjà fermé
        }
      }

      return Response.json({ closed: true, reason, disconnected: sockets.length });
    }

    if (request.method === 'GET' && url.pathname === '/ws') {
      const upgradeHeader = request.headers.get('Upgrade');
      if (!upgradeHeader || upgradeHeader.toLowerCase() !== 'websocket') {
        return Response.json(
          { error: 'UPGRADE_REQUIRED', message: 'Connexion WebSocket requise.' },
          { status: 426 },
        );
      }

      if (state.closed) {
        return Response.json(
          { error: 'TRACKER_CLOSED', message: 'Le suivi GPS de cette course est clôturé.' },
          { status: 409 },
        );
      }

      if (!this.runtime.acceptUpgrade) {
        return Response.json({ error: 'WEBSOCKET_UNSUPPORTED' }, { status: 501 });
      }

      const { response, serverSocket } = this.runtime.acceptUpgrade();
      serverSocket.send(
        JSON.stringify({
          type: 'snapshot',
          active: true,
          position: state.lastPosition,
          trail: state.trail,
        }),
      );
      return response;
    }

    return Response.json({ error: 'NOT_FOUND' }, { status: 404 });
  }

  handleWebSocketMessage(ws: TrackerSocketAdapter, message: string | ArrayBuffer): void {
    if (typeof message !== 'string') return;
    if (message === 'ping') {
      ws.send(JSON.stringify({ type: 'pong', ts: new Date().toISOString() }));
      return;
    }
    try {
      const parsed = JSON.parse(message) as { type?: string };
      if (parsed.type === 'ping') {
        ws.send(JSON.stringify({ type: 'pong', ts: new Date().toISOString() }));
      }
    } catch {
      // Ignorer les trames non JSON
    }
  }
}
