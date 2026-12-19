// Offline shell migration, not a media, Windows-host or physical-iPad test.
// No historical binaries, backups, real device profiles or public endpoints.
import { strict as assert } from 'node:assert'
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { _electron as electron } from 'playwright-core'
import { tsImport } from 'tsx/esm/api'

const { startLocal } = await tsImport('../services/signaling/local.ts', import.meta.url)
const { securityHeaders } = await tsImport('../services/signaling/room.ts', import.meta.url)
const origin = 'http://127.0.0.1:8787'
const root = origin + '/'
const sha = value => createHash('sha256').update(value).digest('hex')
const prefix = 'campusdesk-shell-'

// Build a tiny earlier release in memory using the real cache/install logic.
// Only the shell changes; both releases use the exact same loopback origin.
const oldHTML = '<!doctype html><title>Test release</title><p id="old">Previous shell</p>'
const oldVersion = sha(oldHTML)
const template = await readFile('apps/ipad-web/sw.js', 'utf8')
const oldWorker = template.replace('__SHELL_VERSION__', oldVersion)
  .replace('__PUBLIC_ASSETS__', JSON.stringify({ '/': sha(oldHTML) }))
const currentWorker = await readFile('dist/web/sw.js', 'utf8')
assert.ok(currentWorker.includes(prefix) && !currentWorker.includes('__PUBLIC_ASSETS__'), 'Build the web client first')

// A minimal, hidden browser only. Never launch the desktop host, even in test
// mode. Keep all data under a new temporary directory on the project drive.
async function openBrowser() {
  const tmp = resolve('.tools/tmp')
  if (process.platform !== 'win32' || !/^[DE]:/i.test(tmp)) throw Error('Use a Windows D: or E: checkout')
  await mkdir(tmp, { recursive: true })
  const profile = await mkdtemp(join(tmp, 'upgrade-'))
  const main = join(profile, 'browser.cjs')
  await writeFile(join(profile, 'package.json'), JSON.stringify({
    name: 'campusdesk-upgrade-fixture', version: '1.0.0', main: 'browser.cjs'
  }), { flag: 'wx' })
  await writeFile(main, `
    const {app, BrowserWindow, session} = require('electron')
    app.setPath('userData', __dirname)
    app.setPath('sessionData', __dirname)
    app.whenReady().then(() => {
      const isolated = session.fromPartition('upgrade')
      isolated.setPermissionRequestHandler((_wc, _permission, done) => done(false))
      isolated.setPermissionCheckHandler(() => false)
      isolated.webRequest.onBeforeRequest(({url}, done) => {
        const allowed = url.startsWith('${root}') || url.startsWith('ws://127.0.0.1:8787/') || url === 'about:blank'
        done({cancel: !allowed})
      })
      const win = globalThis.testWindow = new BrowserWindow({
        show: false, webPreferences: {session: isolated, sandbox: true,
          contextIsolation: true, nodeIntegration: false, backgroundThrottling: false}
      })
      win.loadURL('about:blank')
    })
  `, { flag: 'wx' })
  return electron.launch({
    executablePath: resolve('node_modules/electron/dist/electron.exe'),
    args: [profile, '--user-data-dir=' + profile, '--disable-background-networking'],
    env: { ...process.env, TEMP: profile, TMP: profile, TMPDIR: profile, HOME: profile,
      APPDATA: profile, LOCALAPPDATA: profile, USERPROFILE: profile },
    timeout: 25000
  })
}

// Run in the isolated renderer. The private key stays non-exportable and is
// never returned to the test runner. A signature verifies the IDB round-trip.
async function device(previous) {
  const ec = { name: 'ECDSA', namedCurve: 'P-256' }
  const make = async () => {
    const pair = await crypto.subtle.generateKey(ec, false, ['sign', 'verify'])
    const bytes = new Uint8Array(await crypto.subtle.exportKey('spki', pair.publicKey))
    const pub = btoa(String.fromCharCode(...bytes)).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '')
    return { pub, key: pair.privateKey }
  }
  const initial = previous ? null : { host: (await make()).pub, name: 'Synthetic PC', me: await make() }
  const saved = await new Promise((resolve, reject) => {
    const request = indexedDB.open('campusdesk-v1', 1)
    request.onupgradeneeded = () => request.result.createObjectStore('devices')
    request.onerror = () => reject(request.error)
    request.onsuccess = () => {
      const db = request.result
      const tx = db.transaction('devices', initial ? 'readwrite' : 'readonly')
      const store = tx.objectStore('devices')
      if (initial) store.add(initial, 'host')
      const read = store.get('host')
      tx.onabort = () => { db.close(); reject(tx.error) }
      tx.oncomplete = () => { db.close(); resolve(read.result) }
    }
  })
  if (!saved || saved.provisional || saved.me.key.extractable) throw Error('Device state lost')
  const publicBytes = saved.me.pub.replaceAll('-', '+').replaceAll('_', '/')
  const key = await crypto.subtle.importKey('spki', Uint8Array.from(atob(publicBytes), c => c.charCodeAt(0)), ec, false, ['verify'])
  const message = new TextEncoder().encode('offline migration fixture')
  const algorithm = { name: 'ECDSA', hash: 'SHA-256' }
  const signature = await crypto.subtle.sign(algorithm, saved.me.key, message)
  if (!await crypto.subtle.verify(algorithm, key, signature, message)) throw Error('Saved key mismatch')
  return { host: saved.host, name: saved.name, pub: saved.me.pub }
}

let mode = 'old'
const server = await startLocal(8787)
const [normal] = server.listeners('request')
server.off('request', normal)
server.on('request', (req, res) => {
  if (mode === 'offline') return res.writeHead(503, { 'Cache-Control': 'no-store' }).end()
  if (req.headers.host !== '127.0.0.1:8787' || req.method !== 'GET') return res.writeHead(400).end()
  if (mode === 'old' && (req.url === '/' || req.url === '/sw.js')) {
    const html = req.url === '/'
    res.writeHead(200, { ...securityHeaders(origin), 'Content-Type': html ? 'text/html' : 'text/javascript' })
    return res.end(html ? oldHTML : oldWorker)
  }
  return normal(req, res)
})

let app
try {
  app = await openBrowser()
  const page = await app.firstWindow({ timeout: 15000 })
  page.setDefaultTimeout(15000)
  const waitForShell = old => page.waitForFunction(async ({prefix, oldName, old}) => {
    const workers = navigator.serviceWorker
    const registration = await workers.getRegistration()
    const active = registration?.active
    if (!active || active.state !== 'activated' || active !== workers.controller) return false
    const names = (await caches.keys()).filter(name => name.startsWith(prefix))
    return names.length === 1 && (names[0] === oldName) === old
  }, {prefix, oldName: prefix + oldVersion, old}, { polling: 100 })
  const reopenOffline = async () => {
    mode = 'offline'
    await page.goto('about:blank')
    const response = await page.goto(root)
    assert.equal(response?.status(), 200)
    assert.equal(response.fromServiceWorker(), true, 'HTML must be served from the installed shell')
  }

  await page.goto(root)
  const identity = await page.evaluate(device, false)
  await page.evaluate(async () => { await navigator.serviceWorker.register('/sw.js', { updateViaCache: 'none' }) })
  await waitForShell(true)
  mode = 'offline'
  const offlineHTML = await page.evaluate(async () => (await fetch('/')).text())
  assert.equal(offlineHTML, oldHTML, 'The installed worker should serve the old release')
  assert.equal(await page.locator('#old').count(), 1)
  assert.equal(await page.locator('#settingsButton').count(), 0)
  assert.deepEqual(await page.evaluate(device, true), identity)
  console.log('PASS previous offline shell and synthetic non-exportable device key')

  mode = 'current'
  await page.evaluate(async () => { await (await navigator.serviceWorker.ready).update() })
  await waitForShell(false)
  assert.equal(await page.locator('#old').count(), 1, 'Activation does not replace an already open document')
  assert.deepEqual(await page.evaluate(device, true), identity)
  console.log('PASS same-origin shell activation keeps the existing document and binding')

  await reopenOffline()
  await page.waitForFunction(() => document.querySelector('#title')?.textContent === 'Synthetic PC', undefined, { polling: 100 })
  assert.equal(await page.locator('#old').count(), 0)
  assert.equal(await page.locator('#settingsButton').count(), 1)
  assert.equal(await page.locator('#sessionPanel').count(), 1)
  assert.deepEqual(await page.evaluate(device, true), identity)
  console.log('PASS new offline shell runs the current UI, includes the session controls and retains the same key')
} finally {
  try { await app?.close() }
  finally { server.closeAllConnections(); server.close() }
}
