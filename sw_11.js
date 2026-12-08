/* Vision AI Studio — sw_11.js
   FIX for: "Response served by service worker is opaque" -> ONNX "no available backend found"
   Rule: ORT wasm/mjs + model files must NEVER go through the cache.
   This bypass MUST be the first check in the fetch handler, before any
   cache / method check. Reversing the order re-breaks iOS Safari.
*/
const CACHE = 'vision-ai-studio-v12';
const APP_SHELL = ['./', './index.html', './manifest.webmanifest', './icon.svg'];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE).then((c) => c.addAll(APP_SHELL).catch(() => {})).then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter((k) => k !== CACHE && k !== 'vision-ai-models-v1').map((k) => caches.delete(k)))
    ).then(() => self.clients.claim())
  );
});

function mustBypass(url) {
  return (
    url.includes('cdn.jsdelivr.net/npm/onnxruntime-web') ||
    url.includes('huggingface.co') ||
    url.includes('pollinations.ai') ||
    url.endsWith('.wasm') || url.endsWith('.mjs') || url.endsWith('.onnx') ||
    url.includes('.wasm?') || url.includes('.mjs?') || url.includes('.onnx?')
  );
}

self.addEventListener('fetch', (event) => {
  const url = event.request.url;
  // 1. HARD BYPASS FIRST — network only, never cache.put(), never cache.match()
  if (mustBypass(url)) {
    event.respondWith(fetch(event.request));
    return;
  }
  // 2. Only same-origin GET app-shell requests go through the cache
  if (event.request.method !== 'GET') return;
  if (new URL(url).origin !== self.location.origin) {
    event.respondWith(fetch(event.request));
    return;
  }
  event.respondWith(
    caches.match(event.request).then((hit) => {
      if (hit) return hit;
      return fetch(event.request).then((res) => {
        // Only cache successful same-origin responses; never opaque ones
        if (res && res.status === 200 && res.type !== 'opaque') {
          const copy = res.clone();
          caches.open(CACHE).then((c) => c.put(event.request, copy)).catch(() => {});
        }
        return res;
      });
    }).catch(() => caches.match('./index.html'))
  );
});
