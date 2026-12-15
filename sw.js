const CACHE_NAME = 'lp-extractor-v1';
const APP_SHELL = [
  '/',
  '/index.html',
  '/styles.css',
  '/app.js',
  '/manifest.json',
  '/icon-192.svg',
  '/icon-512.svg',
];

// CDN scripts that should be cached for offline use.
const CDN_SCRIPTS = [
  'https://cdn.jsdelivr.net/npm/live-photo@latest/+esm',
  'https://cdn.jsdelivr.net/npm/jszip@3.10.1/+esm',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then(async (cache) => {
      await cache.addAll(APP_SHELL);
      // Cache CDN scripts — ignore failures so installation is not blocked.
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

self.addEventListener('fetch', (event) => {
  const { request } = event;

  // For navigation requests, serve the app shell.
  if (request.mode === 'navigate') {
    event.respondWith(
      caches.match('/index.html').then((cached) => cached || fetch(request))
    );
    return;
  }

  // Cache-first for same-origin and CDN scripts.
  event.respondWith(
    caches.match(request).then((cached) => {
      if (cached) return cached;

      return fetch(request).then((response) => {
        // Cache successful GET requests (including CDN scripts).
        if (response.ok && request.method === 'GET') {
          const clone = response.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(request, clone));
        }
        return response;
      }).catch(() => {
        // Offline fallback for non-navigation requests.
        return caches.match('/index.html');
      });
    })
  );
});