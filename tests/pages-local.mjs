// Offline only: the .invalid origin is passed to Miniflare.dispatchFetch, never to fetch().
import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, randomUUID, sign } from 'node:crypto';
import { on } from 'node:events';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { Miniflare, convertV4MiniflareOptions } from 'miniflare';

const root = fileURLToPath(new URL('../', import.meta.url));
const read = path => readFileSync(path, 'utf8');
const hostConfig = JSON.parse(read(join(root, 'wrangler.jsonc')));
const bundle = async options => (await build({
  absWorkingDir: root, platform: 'browser', bundle: true, write: false, target: 'es2022',
  format: 'esm', ...options
})).outputFiles[0].text;
hostConfig.name = (await import('../scripts/cloud-target.mjs')).worker;
const oldWorker = await bundle({ entryPoints: [hostConfig.main] });
let script, publicDir, binding;
if (!process.argv.includes('--bundle-only') && existsSync(join(root, 'scripts/pages.mjs'))) {
  const { stagePages } = await import('../scripts/pages.mjs');
  const stage = join(root, '.tools', 'tmp', 'pages-test-' + randomUUID());
  await stagePages(root, stage);
  const config = JSON.parse(read(join(stage, 'wrangler.json')));
  binding = config.durable_objects.bindings.find(item => item.name === 'ROOMS');
  assert.equal(binding?.script_name, hostConfig.name);
  assert.equal(binding?.class_name, 'SignalRoom');
  assert.ok(!config.migrations && !config.main && !config.assets);
  publicDir = join(stage, 'public');
  script = read(join(publicDir, '_worker.js'));
  console.log('Pages: using stagePages output');
} else {
  binding = { script_name: hostConfig.name, class_name: 'SignalRoom' };
  publicDir = join(root, 'dist', 'web');
  script = await bundle({ stdin: {
    contents: "export {default} from './services/signaling/worker.ts';", resolveDir: root
  } });
  console.log('Pages: in-memory default-only adapter; no staging script exercised');
}
const inspection = await build({
  stdin: { contents: script, resolveDir: publicDir }, write: false, format: 'esm', metafile: true
});
assert.deepEqual(Object.values(inspection.metafile.outputs)[0].exports, ['default']);

const origin = 'https://campusdesk-pages.invalid';
const offline = () => new Response('No external requests permitted', { status: 502 });
const assets = request => {
  const path = new URL(request.url).pathname;
  const item = path === '/' ? 'index.html' : path.slice(1);
  if (!['index.html', 'ui.js', 'style.css', 'manifest.webmanifest', 'icon.png', 'sw.js', 'reader.js'].includes(item)) return new Response(null, { status: 404 });
  return new Response(read(join(publicDir, item)));
};
const common = { compatibilityDate: hostConfig.compatibility_date, modules: true, outboundService: offline };
const mf = new Miniflare(convertV4MiniflareOptions({
  host: '127.0.0.1', port: 0, workers: [
    { ...common, name: 'pages-local', script, serviceBindings: { ASSETS: assets },
      durableObjects: { ROOMS: { className: binding.class_name, scriptName: binding.script_name, useSQLite: true } } },
    { ...common, name: hostConfig.name, script: oldWorker,
      durableObjects: { ROOMS: { className: 'SignalRoom', useSQLite: true } } }
  ]
}));
const sockets = [];
try {
  await mf.ready;
  const home = await mf.dispatchFetch(origin + '/');
  assert.equal(home.status, 200);
  assert.match(await home.text(), /ui\.js/);
  assert.ok(home.headers.get('content-security-policy')?.includes(origin.replace('https:', 'wss:')));
  assert.equal(home.headers.get('referrer-policy'), 'no-referrer');
  for (const name of ['style.css', 'ui.js', 'manifest.webmanifest', 'sw.js', 'reader.js']) {
    const resource = await mf.dispatchFetch(origin + '/' + name);
    assert.equal(resource.status, 200);
    assert.equal(await resource.text(), read(join(publicDir, name)));
  }
  assert.equal(home.headers.get('permissions-policy'),'camera=(self), microphone=(), display-capture=()');
  assert.match(read(join(publicDir, 'reader.js')),/Apache License/);
  const sw = read(join(publicDir, 'sw.js'));
  const manifest = JSON.parse(sw.match(/const resources = (\{.+\})/)[1]);
  assert.deepEqual(Object.keys(manifest).sort(), ['/', '/icon.png', '/manifest.webmanifest', '/style.css', '/ui.js']);
  for (const [path, hash] of Object.entries(manifest)) {
    assert.equal(hash, createHash('sha256').update(readFileSync(join(publicDir, path === '/' ? 'index.html' : path.slice(1)))).digest('hex'));
  }
  assert.deepEqual(await (await mf.dispatchFetch(origin + '/healthz')).json(), { ok: true });
  console.log('PASS default export, assets, health, same-origin WSS CSP');

  const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const pub = publicKey.export({ format: 'der', type: 'spki' });
  const id = createHash('sha256').update(pub).digest('base64url');
  const request = (role, from) => mf.dispatchFetch(origin + '/v1/ws/' + id + '?role=' + role, {
    headers: { Upgrade: 'websocket', ...(from ? { Origin: from } : {}) }
  });
  async function open(role, from) {
    const res = await request(role, from);
    assert.equal(res.status, 101);
    const ws = res.webSocket;
    assert.ok(ws);
    sockets.push(ws);
    const messages = on(ws, 'message', { signal: AbortSignal.timeout(8_000) });
    ws.accept();
    return {
      send(data) { ws.send(JSON.stringify(data)); },
      async next() { return JSON.parse((await messages.next()).value[0].data); }
    };
  }
  for (const role of ['client', 'host']) {
    assert.equal((await request(role, 'https://other.invalid')).status, 403);
  }
  assert.equal((await request('client')).status, 403);
  const client = await open('client', origin);
  assert.deepEqual(await client.next(), { type: 'ready', online: false });
  const host = await open('host');
  const challenge = await host.next();
  assert.equal(challenge.type, 'challenge');
  const sig = sign('sha256', Buffer.from('campusdesk-host-v1:' + challenge.nonce),
    { key: privateKey, dsaEncoding: 'ieee-p1363' });
  host.send({ type: 'register', pub: pub.toString('base64url'), sig: sig.toString('base64url') });
  assert.deepEqual(await host.next(), { type: 'ready', online: true });
  assert.deepEqual(await client.next(), { type: 'presence', online: true });
  client.send({ type: 'send', data: { kind: 'hello' } });
  const message = await host.next();
  assert.equal(message.type, 'message');
  assert.ok(message.peer);
  assert.deepEqual(message.data, { kind: 'hello' });
  host.send({ type: 'send', peer: message.peer, data: { kind: 'answer' } });
  assert.deepEqual(await client.next(), { type: 'message', data: { kind: 'answer' } });
  console.log('PASS foreign origins rejected, 101, cross-script DO, signed registration, bidirectional signaling');
} finally {
  for (const socket of sockets) { try { socket.close(1000, 'done'); } catch {} }
  await mf.dispose();
}
