// Runtime-independent signaling. Session authorization and WebRTC are end-to-end.
export const MAX_FRAME = 96 * 1024;
const utf8 = new TextEncoder();

export interface Route { hostId: string; role: 'client' | 'host' }
export function route(url: URL, origin: string | null): Route | null {
  const match = /^\/v1\/ws\/([A-Za-z0-9_-]{43})$/.exec(url.pathname);
  const role = url.searchParams.get('role');
  if (!match || !match[1] || (role !== 'host' && role !== 'client')) return null;
  // Only the native Windows host may omit Origin.
  if (origin !== url.origin && !(origin === null && role === 'host')) return null;
  return { hostId: match[1], role };
}

export function securityHeaders(origin: string): Record<string, string> {
  return {
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
    'Permissions-Policy': 'camera=(self), microphone=(), display-capture=()',
    'Content-Security-Policy': "default-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; media-src 'self' blob:; connect-src 'self' " + origin.replace(/^http/, 'ws')
  };
}

type Session = {
  role: 'pending' | 'checking' | 'host' | 'client' | 'closed';
  id: string;
  proof?: { hostId: string; nonce: string; expires: number };
  window: number;
  count: number;
  bytes: number;
};

// The Cloudflare socket attachment survives Durable Object hibernation.
export interface Peer {
  readonly readyState: number;
  send(data: string): void;
  close(code: number, reason: string): void;
  serializeAttachment(value: Session): void;
  deserializeAttachment(): Session | null;
}

function encode(data: Uint8Array): string {
  return btoa(String.fromCharCode(...data)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
function decode(s: string) {
  return Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), x => x.charCodeAt(0));
}
async function validProof(expected: NonNullable<Session['proof']>, frame: Record<string, unknown>) {
  if (frame.type !== 'register' || typeof frame.pub !== 'string' || typeof frame.sig !== 'string' ||
      !/^[\w-]{122}$/.test(frame.pub) || !/^[\w-]{86}$/.test(frame.sig) || Date.now() > expected.expires) return false;
  try {
    const spki = decode(frame.pub);
    const hash = await crypto.subtle.digest('SHA-256', spki);
    if (encode(new Uint8Array(hash)) !== expected.hostId) return false;
    const key = await crypto.subtle.importKey('spki', spki, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify']);
    return await crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, key, decode(frame.sig),
      utf8.encode('campusdesk-host-v1:' + expected.nonce));
  } catch { return false; }
}
function object(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}
function close(peer: Peer, code: number, reason: string) {
  try { peer.close(code, reason); } catch { /* peer already left */ }
}
function send(peer: Peer, packet: object) {
  if (peer.readyState !== 1) return;
  try { peer.send(JSON.stringify(packet)); } catch { close(peer, 4000, 'send failed'); }
}

export class Room {
  constructor(private readonly sockets: () => Peer[]) {}
  private active(role: Session['role']) {
    return this.sockets().filter(s => s.readyState === 1 && s.deserializeAttachment()?.role === role);
  }
  private presence(online: boolean) {
    for (const client of this.active('client')) send(client, { type: 'presence', online });
  }
  canJoin(role: Route['role']): boolean {
    // Lazy cleanup bounds unauthenticated sockets without keeping idle DOs awake.
    for (const ws of this.sockets()) {
      const proof = ws.deserializeAttachment()?.proof;
      if (proof && proof.expires < Date.now()) close(ws, 4003, 'challenge expired');
    }
    return role === 'client' ? this.active('client').length < 12 :
      this.active('pending').length + this.active('checking').length < 4;
  }
  join(ws: Peer, endpoint: Route) {
    const host = endpoint.role === 'host';
    const state: Session = {
      role: host ? 'pending' : 'client', id: crypto.randomUUID(),
      window: Date.now(), count: 0, bytes: 0
    };
    if (host) state.proof = {
      nonce: encode(crypto.getRandomValues(new Uint8Array(32))),
      hostId: endpoint.hostId, expires: Date.now() + 15_000
    };
    ws.serializeAttachment(state);
    if (state.proof) send(ws, { type: 'challenge', nonce: state.proof.nonce });
    else send(ws, { type: 'ready', online: this.active('host').length > 0 });
  }
  async message(ws: Peer, raw: string | ArrayBuffer) {
    const state = ws.deserializeAttachment();
    if (!state || state.role === 'closed' || ws.readyState !== 1) return;
    if (typeof raw !== 'string' || raw.length > MAX_FRAME) return close(ws, 4002, 'text required or frame too large');
    const size = utf8.encode(raw).byteLength;
    const now = Date.now();
    if (now - state.window >= 5_000) { state.window = now; state.count = 0; state.bytes = 0; }
    state.bytes += size;
    if (size > MAX_FRAME || ++state.count > 160 || state.bytes > 512 * 1024) return close(ws, 4008, 'rate limit');
    ws.serializeAttachment(state);
    let frame: unknown;
    try { frame = JSON.parse(raw); } catch { return close(ws, 4002, 'invalid JSON'); }
    if (!object(frame)) return close(ws, 4002, 'invalid envelope');
    if (state.role === 'checking') return close(ws, 4003, 'registration pending');
    if (state.role === 'pending' && state.proof) {
      state.role = 'checking';
      ws.serializeAttachment(state);
      if (!await validProof(state.proof, frame)) return close(ws, 4003, 'invalid proof');
      if (ws.readyState !== 1 || ws.deserializeAttachment()?.role !== 'checking') return;
      for (const old of this.active('host')) close(old, 4001, 'replaced');
      delete state.proof;
      state.role = 'host';
      ws.serializeAttachment(state);
      send(ws, { type: 'ready', online: true });
      this.presence(true);
      return;
    }
    if (frame.type === 'ping') return send(ws, { type: 'pong' });
    if (frame.type !== 'send' || !object(frame.data)) return close(ws, 4002, 'invalid message');
    if (state.role === 'client') {
      const host = this.active('host')[0];
      if (!host) return send(ws, { type: 'presence', online: false });
      send(host, { type: 'message', peer: state.id, data: frame.data });
    } else if (state.role === 'host' && typeof frame.peer === 'string') {
      const client = this.active('client').find(c => c.deserializeAttachment()?.id === frame.peer);
      if (client) send(client, { type: 'message', data: frame.data });
    } else close(ws, 4002, 'invalid destination');
  }
  leave(ws: Peer) {
    const state = ws.deserializeAttachment();
    if (!state || state.role === 'closed') return;
    const role = state.role;
    state.role = 'closed';
    ws.serializeAttachment(state);
    const host = this.active('host')[0];
    if (role === 'host' && !host) this.presence(false);
    if (role === 'client' && host) send(host, { type: 'gone', peer: state.id });
  }
}
