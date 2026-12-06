/* Vision AI Studio service worker v7
 * App-shell/offline caching only. User projects and in-progress editor state are
 * stored by the page in IndexedDB (not Cache Storage), so SW updates do not
 * clear project records or source media. */
const VERSION = 'vision-ai-studio-pwa-v7';
const CORE_CACHE = VERSION + '-core';
const RUNTIME_CACHE = VERSION + '-runtime';
const CDN_CACHE = VERSION + '-cdn';
const CORE = ['./','./index.html','./index_fixed.html','./sw_10.js','./manifest.webmanifest','./icon.svg'];
const CDN_HOSTS = new Set(['cdn.jsdelivr.net','esm.sh','unpkg.com','staticimgly.com']);
const CDN_MAX_ENTRIES = 400;
const RUNTIME_MAX_ENTRIES = 60;

self.addEventListener('install', event => {
  event.waitUntil((async()=>{
    const cache=await caches.open(CORE_CACHE);
    await Promise.all(CORE.map(path=>cache.add(new Request(path,{cache:'reload'})).catch(()=>{})));
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', event => {
  event.waitUntil((async()=>{
    const keep=new Set([CORE_CACHE,RUNTIME_CACHE,CDN_CACHE]);
    const keys=await caches.keys();
    await Promise.all(keys.filter(k=>k.startsWith('vision-ai-studio-pwa-')&&!keep.has(k)).map(k=>caches.delete(k)));
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', event => {
  const req=event.request;
  if(req.method!=='GET')return;
  const url=new URL(req.url);
  if(url.protocol!=='http:'&&url.protocol!=='https:')return;
  if(/\/sw(?:_\d+)?\.js$/.test(url.pathname))return;
  // Never intercept media byte-range requests; native video seeking needs them.
  if(req.headers.has('range'))return;
  if(req.mode==='navigate'){event.respondWith(navigate(req));return;}
  if(url.origin===self.location.origin){event.respondWith(staleWhileRevalidate(req,RUNTIME_CACHE,RUNTIME_MAX_ENTRIES));return;}
  if(CDN_HOSTS.has(url.hostname))event.respondWith(cacheFirst(req,CDN_CACHE,CDN_MAX_ENTRIES));
});

async function navigate(req){
  try{
    const fresh=await fetch(req);
    if(fresh&&fresh.ok){const cache=await caches.open(CORE_CACHE);cache.put(new Request('./index.html'),fresh.clone()).catch(()=>{});return fresh;}
    throw new Error('navigation response unavailable');
  }catch(_){
    const cache=await caches.open(CORE_CACHE);
    return (await cache.match(req))||(await cache.match('./index_fixed.html'))||(await cache.match('./index.html'))||(await cache.match('./'))||offlinePage();
  }
}
async function staleWhileRevalidate(req,name,max){
  const cache=await caches.open(name),cached=await cache.match(req);
  const network=fetch(req).then(res=>{if(res&&(res.ok||res.type==='opaque'))cache.put(req,res.clone()).then(()=>trim(name,max)).catch(()=>{});return res}).catch(()=>null);
  if(cached)return cached;
  const res=await network;if(res)return res;
  const core=await caches.open(CORE_CACHE);return (await core.match(req))||new Response('',{status:504,statusText:'Offline'});
}
async function cacheFirst(req,name,max){
  const cache=await caches.open(name),cached=await cache.match(req);if(cached)return cached;
  try{const res=await fetch(req);if(res&&(res.ok||res.type==='opaque'))cache.put(req,res.clone()).then(()=>trim(name,max)).catch(()=>{});return res}
  catch(_){return new Response('',{status:504,statusText:'Offline'})}
}
async function trim(name,max){const cache=await caches.open(name),keys=await cache.keys();if(keys.length>max)await Promise.all(keys.slice(0,keys.length-max).map(k=>cache.delete(k)));}
function offlinePage(){return new Response('<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Offline — Vision AI Studio</title><body style="background:#101114;color:#f5f3ef;font:16px system-ui;padding:24px"><h1>Vision AI Studio</h1><p>Reconnect to load the app shell. Your locally saved projects remain in device storage.</p></body>',{status:200,headers:{'Content-Type':'text/html; charset=utf-8'}})}
