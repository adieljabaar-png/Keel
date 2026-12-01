/* Vision AI Studio — Service Worker
 *
 * v6 changes:
 *  - Background removal: model files come from staticimgly.com, which is now
 *    cached too, and the CDN cache can hold the whole model (was capped at 40
 *    entries, which could evict model chunks mid-download).
 *  - A failed/oversized CDN response can no longer break the page.
 * v5 changes:
 *  - Bumped cache version so the new manifest + updated app replace old caches.
 * v4 changes:
 *  - Bumped cache version so old v3 caches are cleared.
 *  - Caches index_fixed.html (the real app file), not just index.html.
 *  - Never intercepts sw_10.js itself, so the worker can update.
 * v3 changes:
 *  - Network-first for navigations, so the app actually updates.
 *  - Stale-while-revalidate for same-origin assets.
 *  - Cache-first runtime cache for the CDN modules/model files used by
 *    @imgly/background-removal (cdn.jsdelivr.net, esm.sh, unpkg.com).
 *  - Range requests (video seeking) and non-GET requests are never touched.
 *  - The old "fall back to index.html for ANY failed fetch" bug is gone;
 *    that fallback now applies to navigations only.
 *  - A real offline page instead of a broken app shell.
 */

const VERSION       = 'vision-ai-studio-pwa-v6';
const CORE_CACHE    = VERSION + '-core';
const RUNTIME_CACHE = VERSION + '-runtime';
const CDN_CACHE     = VERSION + '-cdn';

const CORE = [
  './',
  './index.html',
  './index_fixed.html',
  './sw_10.js',
  './manifest.webmanifest',
  './icon.svg'
];

/* Hosts whose responses we keep for offline / repeat use.
 * cdn.jsdelivr.net serves both the engine module and its WASM/ONNX weights,
 * which is why the first background-removal run is slow and later ones are not. */
const CDN_HOSTS = new Set([
  'cdn.jsdelivr.net',
  'esm.sh',
  'unpkg.com',
  'staticimgly.com'
]);

const CDN_MAX_ENTRIES     = 400;
const RUNTIME_MAX_ENTRIES = 60;

/* ------------------------------------------------------------------ */
/* Install — precache the shell, tolerate individual failures          */
/* ------------------------------------------------------------------ */
self.addEventListener('install', event => {
  event.waitUntil((async () => {
    const cache = await caches.open(CORE_CACHE);
    await Promise.all(CORE.map(url =>
      cache.add(new Request(url, { cache: 'reload' })).catch(() => {})
    ));
    await self.skipWaiting();
  })());
});

/* ------------------------------------------------------------------ */
/* Activate — drop caches from previous versions                       */
/* ------------------------------------------------------------------ */
self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    const keep = new Set([CORE_CACHE, RUNTIME_CACHE, CDN_CACHE]);
    const keys = await caches.keys();
    await Promise.all(
      keys.filter(k => !keep.has(k)).map(k => caches.delete(k))
    );
    await self.clients.claim();
  })());
});

/* ------------------------------------------------------------------ */
/* Fetch routing                                                       */
/* ------------------------------------------------------------------ */
self.addEventListener('fetch', event => {
  const req = event.request;

  // Only GETs are cacheable here.
  if (req.method !== 'GET') return;

  const url = new URL(req.url);
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return;

  // Never intercept the worker itself, or it can never update.
  if (url.pathname.endsWith('/sw.js') || url.pathname.endsWith('/sw_10.js') || url.pathname.endsWith('/sw_5.js')) return;

  // Range requests = video/audio streaming; let the browser handle them.
  if (req.headers.has('range')) return;

  // App navigations: always try the network first.
  if (req.mode === 'navigate') {
    event.respondWith(handleNavigate(req));
    return;
  }

  // Same-origin assets (icon, manifest, any local files).
  if (url.origin === self.location.origin) {
    event.respondWith(staleWhileRevalidate(req, RUNTIME_CACHE, RUNTIME_MAX_ENTRIES));
    return;
  }

  // CDN modules and model files used by the on-device AI features.
  if (CDN_HOSTS.has(url.hostname)) {
    event.respondWith(cacheFirst(req, CDN_CACHE, CDN_MAX_ENTRIES));
  }

  // Anything else: normal network behaviour, no interception.
});

/* ------------------------------------------------------------------ */
/* Strategies                                                          */
/* ------------------------------------------------------------------ */

async function handleNavigate(req) {
  try {
    const fresh = await fetch(req);
    if (fresh && fresh.ok) {
      const cache = await caches.open(CORE_CACHE);
      cache.put(new Request('./index.html'), fresh.clone()).catch(() => {});
      return fresh;
    }
    throw new Error('bad navigation response');
  } catch (err) {
    const cache = await caches.open(CORE_CACHE);
    return (await cache.match(req)) ||
           (await cache.match(new Request('./index_fixed.html'))) ||
           (await cache.match(new Request('./index.html'))) ||
           (await cache.match(new Request('./'))) ||
           offlinePage();
  }
}

async function staleWhileRevalidate(req, cacheName, maxEntries) {
  const cache  = await caches.open(cacheName);
  const cached = await cache.match(req);

  const network = fetch(req).then(res => {
    if (res && (res.ok || res.type === 'opaque')) {
      cache.put(req, res.clone())
        .then(() => trimCache(cacheName, maxEntries))
        .catch(() => {});
    }
    return res;
  }).catch(() => null);

  if (cached) return cached;          // serve immediately, refresh in background

  const res = await network;
  if (res) return res;

  const core = await caches.open(CORE_CACHE);
  return (await core.match(req)) ||
         new Response('', { status: 504, statusText: 'Offline' });
}

async function cacheFirst(req, cacheName, maxEntries) {
  const cache  = await caches.open(cacheName);
  const cached = await cache.match(req);
  if (cached) return cached;

  try {
    const res = await fetch(req);
    if (res && (res.ok || res.type === 'opaque')) {
      // Model weights are large; if we blow the storage quota we just skip caching.
      cache.put(req, res.clone())
        .then(() => trimCache(cacheName, maxEntries))
        .catch(() => {});
    }
    return res;
  } catch (err) {
    return new Response('', { status: 504, statusText: 'Offline' });
  }
}

/* ------------------------------------------------------------------ */
/* Utilities                                                           */
/* ------------------------------------------------------------------ */

async function trimCache(cacheName, maxEntries) {
  const cache = await caches.open(cacheName);
  const keys  = await cache.keys();
  if (keys.length <= maxEntries) return;
  await Promise.all(
    keys.slice(0, keys.length - maxEntries).map(k => cache.delete(k))
  );
}

function offlinePage() {
  const html =
    '<!doctype html><meta charset="utf-8">' +
    '<meta name="viewport" content="width=device-width,initial-scale=1">' +
    '<meta name="theme-color" content="#101114">' +
    '<title>Offline — Vision AI Studio</title>' +
    '<body style="margin:0;min-height:100vh;display:grid;place-items:center;' +
    'background:#101114;color:#f5f3ef;font-family:system-ui,-apple-system,sans-serif;' +
    'text-align:center;padding:24px">' +
    '<div><h1 style="color:#d6b46b;margin:0 0 8px;font-size:22px">You are offline</h1>' +
    '<p style="color:#a5a5ae;margin:0;font-size:14px;line-height:1.6">' +
    'Reconnect to load Vision AI Studio.</p></div>';

  return new Response(html, {
    status: 200,
    headers: { 'Content-Type': 'text/html; charset=utf-8' }
  });
}