const CACHE_NAME = 'nox-tracker-shell-v3';
const MANIFEST_CACHE = 'nox-tracker-manifest-v1';
const MANIFEST_KEY = './dynamic-manifest.json';
const SHELL_ASSETS = [
  './manifest.webmanifest',
  './icon-192.png',
  './icon-512.png',
  './icon-maskable-192.png',
  './icon-maskable-512.png',
  './nox-tracker-logo.jpg',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(SHELL_ASSETS).catch(() => {}))
  );
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(
        keys
          .filter((k) => k !== CACHE_NAME && k !== MANIFEST_CACHE)
          .map((k) => caches.delete(k))
      )
    )
  );
  self.clients.claim();
});

self.addEventListener('message', (event) => {
  const data = event?.data || {};
  if (data.type === 'SET_MANIFEST' && typeof data.manifestJson === 'string') {
    event.waitUntil(
      caches.open(MANIFEST_CACHE).then((cache) =>
        cache.put(
          MANIFEST_KEY,
          new Response(data.manifestJson, {
            headers: { 'Content-Type': 'application/manifest+json; charset=utf-8' },
          })
        )
      )
    );
  } else if (data.type === 'CLEAR_MANIFEST') {
    event.waitUntil(
      caches.open(MANIFEST_CACHE).then((cache) => cache.delete(MANIFEST_KEY))
    );
  }
});

self.addEventListener('fetch', (event) => {
  if (event.request.method !== 'GET') return;
  const reqUrl = new URL(event.request.url);
  if (reqUrl.origin !== self.location.origin) return;

  if (reqUrl.pathname.endsWith('/manifest.webmanifest') || reqUrl.pathname === '/manifest.webmanifest') {
    event.respondWith(
      caches.open(MANIFEST_CACHE).then(async (cache) => {
        const dynamicMatch = await cache.match(MANIFEST_KEY);
        if (dynamicMatch) return dynamicMatch.clone();
        try {
          const networkResp = await fetch(event.request);
          if (networkResp && networkResp.ok) return networkResp;
        } catch {}
        return caches.match('./manifest.webmanifest');
      })
    );
    return;
  }

  event.respondWith(
    fetch(event.request)
      .then((response) => {
        if (response && response.ok && (event.request.mode === 'navigate' || SHELL_ASSETS.some((a) => reqUrl.pathname.endsWith(a.replace('./', ''))))) {
          const copy = response.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(event.request, copy)).catch(() => {});
        }
        return response;
      })
      .catch(() => caches.match(event.request))
  );
});
