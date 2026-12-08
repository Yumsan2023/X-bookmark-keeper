const SHELL_CACHE = 'xt-mobile-shell-v3'
const API_CACHE = 'xt-mobile-api-v1'
const MAX_API_ENTRIES = 80

const SHELL_URLS = ['/', '/manifest.webmanifest', '/icons/icon.svg']

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(SHELL_CACHE)
      .then((cache) => cache.addAll(SHELL_URLS).catch(() => {}))
      .then(() => self.skipWaiting()),
  )
})

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter((k) => k !== SHELL_CACHE && k !== API_CACHE)
            .map((k) => caches.delete(k)),
        ),
      )
      .then(() => self.clients.claim()),
  )
})

async function trimCache(cacheName, maxEntries) {
  const cache = await caches.open(cacheName)
  const keys = await cache.keys()
  if (keys.length > maxEntries) {
    await Promise.all(keys.slice(0, keys.length - maxEntries).map((k) => cache.delete(k)))
  }
}

self.addEventListener('fetch', (event) => {
  const req = event.request
  if (req.method !== 'GET') return
  const url = new URL(req.url)
  if (url.origin !== self.location.origin) return

  // Cache bookmark details, daily review, and facets with Network-First + Offline Fallback
  if (
    url.pathname.startsWith('/api/bookmarks/') ||
    url.pathname === '/api/daily-review' ||
    url.pathname === '/api/facets'
  ) {
    event.respondWith(
      fetch(req)
        .then((res) => {
          if (res.ok) {
            const clone = res.clone()
            caches
              .open(API_CACHE)
              .then((c) => c.put(req, clone))
              .then(() => trimCache(API_CACHE, MAX_API_ENTRIES))
              .catch(() => {})
          }
          return res
        })
        .catch(async () => {
          const cached = await caches.match(req)
          if (cached) return cached
          return new Response(JSON.stringify({ ok: false, error: '当前离线且无本地缓存' }), {
            status: 503,
            headers: { 'Content-Type': 'application/json' },
          })
        }),
    )
    return
  }

  // Never cache auth or dynamic search lists
  if (url.pathname.startsWith('/api/')) return

  // Static app shell: stale-while-revalidate
  event.respondWith(
    caches.match(req).then((cached) => {
      const network = fetch(req)
        .then((res) => {
          if (res.ok) {
            const clone = res.clone()
            caches.open(SHELL_CACHE).then((c) => c.put(req, clone)).catch(() => {})
          }
          return res
        })
        .catch(() => cached)
      return cached || network
    }),
  )
})
