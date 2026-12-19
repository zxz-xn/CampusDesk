// Populated at build time. The cache never sees a key, signal or media packet.
// Install the whole verified release before changing the active shell.
const prefix = 'campusdesk-shell-'
const version = prefix + '__SHELL_VERSION__'
const resources = __PUBLIC_ASSETS__

self.addEventListener('install', event => {
  event.waitUntil((async () => {
    const snapshot = await Promise.all(Object.entries(resources).map(async ([path, expected]) => {
      const res = await fetch(new URL(path, self.location.origin), {
        cache: 'no-store', credentials: 'omit', redirect: 'error', referrerPolicy: 'no-referrer'
      })
      if (res.status !== 200 || res.type !== 'basic') throw Error('Incomplete public shell')
      const bytes = await res.clone().arrayBuffer()
      const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))
      const hex = Array.from(hash, b => b.toString(16).padStart(2, '0')).join('')
      if (hex !== expected) throw Error('New public shell not ready')
      return [path, res]
    }))
    const cache = await caches.open(version)
    await Promise.all(snapshot.map(([path, res]) => cache.put(path, res)))
    await self.skipWaiting()
  })())
})
self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    const names = await caches.keys()
    await Promise.all(names.filter(k => k.startsWith(prefix) && k !== version).map(k => caches.delete(k)))
    await self.clients.claim()
  })())
})
self.addEventListener('fetch', event => {
  const req = event.request
  if (req.method !== 'GET' || req.headers.has('range') || req.headers.has('authorization')) return
  const url = new URL(req.url)
  if (url.origin !== self.location.origin || url.search || url.username || url.password) return
  // URL fragments never enter the key. Keep the existing page URL for local
  // processing of a one-time invite. No catch-all fallback for the API.
  const path = url.pathname
  if (!Object.hasOwn(resources, path)) return
  event.respondWith((async () => {
    let hit
    try {
      const cache = await caches.open(version)
      hit = await cache.match(path)
    } catch { /* private browsing or OS eviction: use normal fetch */ }
    return hit || fetch(req)
  })())
})