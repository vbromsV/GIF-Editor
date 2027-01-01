// Nätet först (så att uppdateringar slår igenom direkt), cachen när man är offline.
const CACHE = 'app-v1';
const SHARED = 'shared-file';
const FILES = [
  './', 'css/app.css', 'manifest.webmanifest',
  'js/app.js', 'js/source.js', 'js/pipeline.js', 'js/encoder.js', 'js/timeline.js', 'js/cropper.js',
  'js/gif-worker.js', 'js/gif-image.js', 'js/gif-decode.js',
  'vendor/mediabunny.min.js', 'vendor/gifenc.js',
  'icons/icon-192.png', 'icons/icon-512.png', 'icons/maskable-512.png', 'icons/apple-touch-icon.png', 'icons/icon.svg',
];

self.addEventListener('install', (e) => {
  self.skipWaiting();
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(FILES)));
});

self.addEventListener('activate', (e) => {
  e.waitUntil((async () => {
    for (const key of await caches.keys()) if (key !== CACHE && key !== SHARED) await caches.delete(key);
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', (e) => {
  const { request } = e;
  const url = new URL(request.url);
  if (url.origin !== location.origin) return;
  if (request.method === 'POST' && url.pathname.endsWith('/share')) return e.respondWith(receive(request));
  if (request.method !== 'GET') return;
  e.respondWith((async () => {
    const cache = await caches.open(CACHE);
    const cached = await cache.match(request, { ignoreSearch: true });
    const network = fetch(request, { cache: 'no-cache' }).then(async (r) => {
      if (r.ok) await cache.put(url.origin + url.pathname, r.clone());
      return r;
    });
    if (!cached) return network;
    // Segt nät ska inte få appen att hänga.
    network.catch(() => {});
    const slow = new Promise((r) => setTimeout(r, 2500, cached));
    return Promise.race([network.catch(() => cached), slow]);
  })());
});

// Filer som delas till appen från t.ex. galleriet.
async function receive(request) {
  const file = (await request.formData()).get('file');
  if (file) {
    const cache = await caches.open(SHARED);
    await cache.put('shared-file', new Response(file, {
      headers: { 'content-type': file.type, 'x-name': encodeURIComponent(file.name || 'delad') },
    }));
  }
  return Response.redirect('./?delad', 303);
}
