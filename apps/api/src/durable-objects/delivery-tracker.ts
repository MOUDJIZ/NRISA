import { DurableObject } from 'cloudflare:workers';
import {
  DeliveryTrackerCore,
  type GpsTrailPoint,
  type LiveGpsPosition,
} from '../lib/delivery-tracker-core';
import type { EnvBindings } from '../types/env';

export type { GpsTrailPoint, LiveGpsPosition };

/**
 * Durable Object dédié au suivi GPS en direct d'une course (1 instance par course).
 * Utilise la WebSocket Hibernation API de Cloudflare Workers pour diffuser la position
 * en temps réel sans persister d'historique GPS brut dans D1.
 */
export class DeliveryTracker extends DurableObject<EnvBindings> {
  private readonly core: DeliveryTrackerCore;

  constructor(ctx: DurableObjectState, env: EnvBindings) {
    super(ctx, env);
    this.core = new DeliveryTrackerCore({
      storage: {
        get: <T>(key: string) => this.ctx.storage.get<T>(key),
        put: <T>(key: string, value: T) => this.ctx.storage.put<T>(key, value),
      },
      getWebSockets: () => this.ctx.getWebSockets(),
      acceptUpgrade: () => {
        const pair = new WebSocketPair();
        const client = pair[0];
        const server = pair[1];
        this.ctx.acceptWebSocket(server);
        return {
          response: new Response(null, { status: 101, webSocket: client }),
          serverSocket: server,
        };
      },
    });
  }

  override async fetch(request: Request): Promise<Response> {
    return this.core.handleFetch(request);
  }

  override async webSocketMessage(ws: WebSocket, message: string | ArrayBuffer): Promise<void> {
    this.core.handleWebSocketMessage(ws, message);
  }

  override async webSocketClose(ws: WebSocket, code: number, reason: string): Promise<void> {
    try {
      ws.close(code, reason);
    } catch {
      // Déjà fermé
    }
  }
}
