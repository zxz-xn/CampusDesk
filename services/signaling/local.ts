import { createServer, type IncomingMessage, type Server } from 'node:http';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { WebSocketServer } from 'ws';
import { MAX_FRAME, Room, route, securityHeaders, type Peer } from './room';

function localURL(req: IncomingMessage): URL | null {
  const host = req.headers.host;
  if (!host || !/^(?:127\.0\.0\.1|localhost)(?::\d{1,5})?$/.test(host)) return null;
  try {
    const origin = new URL('http://' + host);
    const url = new URL(req.url || '/', origin);
    return url.origin === origin.origin ? url : null;
  } catch { return null; }
}

const assets: Record<string, string> = {
  '/index.html': 'text/html; charset=utf-8', '/ui.js': 'text/javascript; charset=utf-8',
  '/style.css': 'text/css; charset=utf-8', '/icon.png': 'image/png',
  '/manifest.webmanifest': 'application/manifest+json', '/sw.js': 'text/javascript; charset=utf-8',
  '/reader.js': 'text/javascript; charset=utf-8'
};

// Development-only loopback transport; iPad uses the same protocol on hosted HTTPS.
export async function startLocal(port = 8787): Promise<Server> {
  const http = createServer(async (req, res) => {
    const url = localURL(req);
    if (!url || req.method !== 'GET') { res.writeHead(400).end(); return; }
    const headers = securityHeaders(url.origin);
    if (url.pathname === '/healthz') {
      res.writeHead(200, { ...headers, 'Content-Type': 'application/json' }).end('{"ok":true}'); return;
    }
    const path = url.pathname === '/' ? '/index.html' : url.pathname;
    if (Object.hasOwn(assets, path)) {
      try {
        const body = await readFile(resolve('dist/web', path.slice(1)));
        res.writeHead(200, { ...headers, 'Content-Type': assets[path] }).end(body);
        return;
      } catch { /* static client not built yet */ }
    }
    res.writeHead(404, headers).end('Not found. Run npm run build from the project root.');
  });
  const wss = new WebSocketServer({ noServer: true, maxPayload: MAX_FRAME, perMessageDeflate: false });
  const rooms = new Map<string, Set<Peer>>();
  http.on('upgrade', (req, socket, head) => {
    const url = localURL(req);
    const endpoint = url && route(url, req.headers.origin ?? null);
    if (!endpoint || req.method !== 'GET') {
      socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n'); return;
    }
    const id = endpoint.hostId;
    const peers = rooms.get(id) ?? new Set<Peer>();
    const room = new Room(() => Array.from(peers));
    if (wss.clients.size >= 64 || !room.canJoin(endpoint.role)) {
      socket.end('HTTP/1.1 429 Too Many Requests\r\nConnection: close\r\n\r\n'); return;
    }
    wss.handleUpgrade(req, socket, head, ws => {
      rooms.set(id, peers);
      let state: ReturnType<Peer['deserializeAttachment']> = null;
      const peer: Peer = {
        get readyState() { return ws.readyState; },
        send(text) { if (ws.bufferedAmount > MAX_FRAME * 8) ws.terminate(); else ws.send(text); },
        close(code, reason) { ws.close(code, reason); },
        serializeAttachment(value) { state = value; },
        deserializeAttachment() { return state; }
      };
      peers.add(peer);
      ws.on('error', () => ws.terminate());
      ws.on('close', () => {
        peers.delete(peer);
        room.leave(peer);
        if (!peers.size) rooms.delete(id);
      });
      ws.on('message', (data, binary) => {
        if (binary) { ws.close(4002, 'expected text'); return; }
        room.message(peer, data.toString()).catch(() => ws.close(4011, 'signal error'));
      });
      room.join(peer, endpoint);
    });
  });
  await new Promise<void>((accept, reject) => {
    http.once('error', reject);
    http.listen(port, '127.0.0.1', () => { http.off('error', reject); accept(); });
  });
  return http;
}

if (/(?:^|[\\/])local\.(?:ts|[cm]?js)$/.test(process.argv[1] ?? '')) {
  startLocal().then(() => console.log('CampusDesk: http://127.0.0.1:8787 (local preview only)'))
    .catch(err => { console.error('Cannot start local server:', err.message); process.exitCode = 1; });
}
