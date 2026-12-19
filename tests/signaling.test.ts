import { strict as assert } from 'node:assert';
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { once, on } from 'node:events';
import { test, type TestContext } from 'node:test';
import WebSocket from 'ws';
import { startLocal } from '../services/signaling/local';
import { route } from '../services/signaling/room';

function identity() {
  const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const spki = publicKey.export({ format: 'der', type: 'spki' });
  return {
    id: createHash('sha256').update(spki).digest('base64url'),
    register(nonce: string) {
      const sig = sign('sha256', Buffer.from('campusdesk-host-v1:' + nonce),
        { key: privateKey, dsaEncoding: 'ieee-p1363' });
      return { type: 'register', pub: spki.toString('base64url'), sig: sig.toString('base64url') };
    }
  };
}

async function fixture(t: TestContext) {
  const http = await startLocal(0);
  const addr = http.address();
  if (!addr || typeof addr === 'string') throw new Error('No loopback address');
  const origin = 'http://127.0.0.1:' + addr.port;
  const sockets: WebSocket[] = [];
  t.after(async () => {
    for (const ws of sockets) if (ws.readyState === WebSocket.OPEN) ws.terminate();
    await new Promise<void>(resolve => http.close(() => resolve()));
  });
  function open(id: string, role: 'host' | 'client') {
    const ws = new WebSocket(origin.replace('http:', 'ws:') + '/v1/ws/' + id + '?role=' + role,
      role === 'client' ? { origin } : {});
    sockets.push(ws);
    const messages = on(ws, 'message', { signal: AbortSignal.timeout(8_000) });
    return {
      ws,
      send(data: unknown) { ws.send(JSON.stringify(data)); },
      async next() { return JSON.parse((await messages.next()).value![0].toString()); }
    };
  }
  return { origin, open };
}

test('authenticated device, targeted routing, disconnects and presence', { timeout: 12_000 }, async t => {
  const { open, origin } = await fixture(t);
  const res = await fetch(origin + '/healthz');
  assert.deepEqual(await res.json(), { ok: true });
  assert.equal(res.headers.get('referrer-policy'), 'no-referrer');
  const key = identity(), client = open(key.id, 'client');
  assert.deepEqual(await client.next(), { type: 'ready', online: false });
  const host = open(key.id, 'host');
  const challenge = await host.next();
  assert.equal(challenge.type, 'challenge');
  host.send(key.register(challenge.nonce));
  assert.deepEqual(await host.next(), { type: 'ready', online: true });
  assert.deepEqual(await client.next(), { type: 'presence', online: true });
  const second = open(key.id, 'client');
  assert.deepEqual(await second.next(), { type: 'ready', online: true });
  client.send({ type: 'send', peer: 'forged', data: { type: 'hello' } });
  const from = await host.next();
  assert.equal(from.type, 'message');
  assert.deepEqual(from.data, { type: 'hello' });
  assert.notEqual(from.peer, 'forged');
  host.send({ type: 'send', peer: from.peer, data: { type: 'answer' } });
  assert.deepEqual(await client.next(), { type: 'message', data: { type: 'answer' } });
  client.ws.close();
  assert.deepEqual(await host.next(), { type: 'gone', peer: from.peer });
  host.ws.close();
  assert.deepEqual(await second.next(), { type: 'presence', online: false });
});

test('an unverified host or replayed signature cannot displace an online host', { timeout: 12_000 }, async t => {
  const { open } = await fixture(t);
  const key = identity(), host = open(key.id, 'host');
  const first = key.register((await host.next()).nonce);
  host.send(first);
  assert.equal((await host.next()).online, true);
  for (const replay of [true, false]) {
    const fake = open(key.id, 'host');
    const challenge = await fake.next();
    const closed = once(fake.ws, 'close');
    fake.send(replay ? first : identity().register(challenge.nonce));
    assert.equal((await closed)[0], 4003);
  }
  host.send({ type: 'ping' });
  assert.deepEqual(await host.next(), { type: 'pong' });
  const second = open(key.id, 'host');
  const replaced = once(host.ws, 'close');
  second.send(key.register((await second.next()).nonce));
  assert.equal((await second.next()).online, true);
  assert.equal((await replaced)[0], 4001);
});

test('invalid client frames are rejected without affecting other rooms', { timeout: 12_000 }, async t => {
  const { open } = await fixture(t);
  const a = open(identity().id, 'client'), b = open(identity().id, 'client');
  await Promise.all([a.next(), b.next()]);
  const closed = once(a.ws, 'close');
  a.ws.send('not-json');
  assert.equal((await closed)[0], 4002);
  b.send({ type: 'ping' });
  assert.deepEqual(await b.next(), { type: 'pong' });
});

test('only same-origin browser connections and native hosts can enter', () => {
  const url = new URL('https://example.invalid/v1/ws/' + identity().id + '?role=client');
  assert.equal(route(url, url.origin)?.role, 'client');
  assert.equal(route(url, null), null);
  assert.equal(route(url, 'https://untrusted.invalid'), null);
  url.search = '?role=host';
  assert.equal(route(url, null)?.role, 'host');
  assert.equal(route(url, 'null'), null);
  url.pathname = '/v1/ws/short';
  assert.equal(route(url, null), null);
});
