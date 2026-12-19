import type * as CF from '@cloudflare/workers-types';
import { Room, route, securityHeaders } from './room';

declare const WebSocketPair: typeof CF.WebSocketPair;
declare const Response: typeof CF.Response;
interface Env { ROOMS: CF.DurableObjectNamespace; ASSETS: CF.Fetcher }

export default {
  async fetch(request: CF.Request, env: Env): Promise<CF.Response> {
    if (request.method !== 'GET' && request.method !== 'HEAD') return new Response(null, { status: 405 });
    const url = new URL(request.url);
    if (url.pathname.startsWith('/v1/ws/')) {
      const endpoint = route(url, request.headers.get('Origin'));
      if (!endpoint) return new Response(null, { status: 403 });
      if (request.headers.get('Upgrade')?.toLowerCase() !== 'websocket')
        return new Response(null, { status: 426 });
      const room = env.ROOMS.get(env.ROOMS.idFromName(endpoint.hostId));
      return room.fetch(request);
    }
    const headers = securityHeaders(url.origin);
    if (url.pathname === '/healthz') {
      return new Response('{"ok":true}', { headers: { ...headers, 'Content-Type': 'application/json' } });
    }
    const asset = await env.ASSETS.fetch(request);
    const response = new Response(asset.body, asset);
    for (const [key, value] of Object.entries(headers)) response.headers.set(key, value);
    return response;
  }
};

// One room per public-key hash. Never persist signaling frames or SDP.
export class SignalRoom {
  private readonly room: Room;
  constructor(private readonly ctx: CF.DurableObjectState) {
    this.room = new Room(() => ctx.getWebSockets());
  }
  async fetch(request: CF.Request) {
    const endpoint = route(new URL(request.url), request.headers.get('Origin'));
    if (!endpoint) return new Response(null, { status: 403 });
    if (!this.room.canJoin(endpoint.role)) return new Response(null, { status: 429 });
    const pair = new WebSocketPair();
    this.ctx.acceptWebSocket(pair[1]);
    this.room.join(pair[1], endpoint);
    return new Response(null, { status: 101, webSocket: pair[0] });
  }
  async webSocketMessage(ws: CF.WebSocket, data: string | ArrayBuffer) {
    await this.room.message(ws, data);
  }
  webSocketClose(ws: CF.WebSocket, code: number) {
    this.room.leave(ws);
    if (code !== 1006) {
      try { ws.close(1000, 'bye'); } catch { /* already closed */ }
    }
  }
  webSocketError(ws: CF.WebSocket) {
    this.room.leave(ws);
    try { ws.close(4011, 'connection error'); } catch { /* already closed */ }
  }
}
