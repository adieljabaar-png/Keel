const CACHE_NAME = 'lp-extractor-v3';

const APP_SHELL = [
  './',
  './index.html',
  './styles.css',
  './app.js',
  './manifest.json',
  './icon-192.svg',
  './icon-512.svg',
];

const CDN_SCRIPTS = [
  'https://cdn.jsdelivr.net/npm/jszip@3.10.1/+esm',
  'https://cdn.jsdelivr.net/npm/live-photo@latest/+esm',
];

// ===== Install: pre-cache app shell + CDN libraries =====
self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then(async (cache) => {
      await cache.addAll(APP_SHELL);

      await Promise.allSettled(
        CDN_SCRIPTS.map((url) =>
          fetch(url)
            .then((res) => {
              if (res.ok) return cache.put(url, res);
              throw new Error(`Failed to fetch ${url}: ${res.status}`);
            })
            .catch((err) => console.warn('CDN cache warning:', err))
        )
      );
    })
  );
  self.skipWaiting();
});

// ===== Activate: remove old caches =====
self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(
        keys
          .filter((key) => key !== CACHE_NAME)
          .map((key) => caches.delete(key))
      )
    )
  );
  self.clients.claim();
});

// ===== Fetch strategies =====
async function networkFirst(request, fallbackUrl) {
  try {
    const response = await fetch(request);

    if (response && response.ok && request.method === 'GET') {
      const cache = await caches.open(CACHE_NAME);
      cache.put(request, response.clone());
    }

    return response;
  } catch (err) {
    const cached = await caches.match(request);
    if (cached) return cached;

    if (fallbackUrl) {
      const fallback = await caches.match(fallbackUrl);
      if (fallback) return fallback;
    }

    return new Response('Offline', { status: 503, statusText: 'Offline' });
  }
}

async function cacheFirst(request) {
  const cached = await caches.match(request);
  if (cached) return cached;

  try {
    const response = await fetch(request);

    if (response && response.ok) {
      const cache = await caches.open(CACHE_NAME);
      cache.put(request, response.clone());
    }

    return response;
  } catch (err) {
    return new Response('Offline', { status: 503, statusText: 'Offline' });
  }
}

self.addEventListener('fetch', (event) => {
  const { request } = event;

  if (request.method !== 'GET') return;

  const url = new URL(request.url);

  // Never intercept Web Share or blob URLs.
  if (url.protocol === 'blob:' || url.protocol === 'data:') return;

  const isSameOrigin = url.origin === self.location.origin;

  // Navigation requests: network-first with app shell fallback
  if (request.mode === 'navigate') {
    event.respondWith(networkFirst(request, './index.html'));
    return;
  }

  // Same-origin assets: network-first (keeps updates fresh, works offline)
  if (isSameOrigin) {
    event.respondWith(networkFirst(request));
    return;
  }

  // Cross-origin CDN libraries: cache-first (URLs are version-pinned)
  event.respondWith(cacheFirst(request));
});