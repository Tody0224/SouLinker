const CACHE_VERSION = 'soulinker-shell-v5';
const PRECACHE_URLS = [
  '/',
  '/play',
  '/mobile',
  '/privacy.html',
  '/legal.html',
  '/manifest.webmanifest',
  '/mobile/manifest.webmanifest',
  '/downloads-manifest.json',
  '/css/styles.css',
  '/css/portal.css',
  '/mobile/mobile.css',
  '/mobile/mobile.js',
  '/js/utils/pwa-client.js',
  '/js/utils/portal-downloads.js',
  '/assets/soulinker-icon.png',
  '/assets/soulinker-logo-full.png',
  '/pwa-192x192.png',
  '/pwa-512x512.png',
  '/pwa-maskable-512x512.png',
  '/apple-touch-icon.png',
];

function withIsolationHeaders(response) {
  if (!response || response.type === 'opaque') return response;
  const headers = new Headers(response.headers);
  if (!headers.has('Cross-Origin-Opener-Policy')) {
    headers.set('Cross-Origin-Opener-Policy', 'same-origin');
  }
  if (!headers.has('Cross-Origin-Embedder-Policy')) {
    headers.set('Cross-Origin-Embedder-Policy', 'require-corp');
  }
  if (!headers.has('Cross-Origin-Resource-Policy')) {
    headers.set('Cross-Origin-Resource-Policy', 'same-origin');
  }
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_VERSION)
      .then((cache) => Promise.allSettled(PRECACHE_URLS.map((url) => cache.add(url))))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(
        keys.filter((key) => key !== CACHE_VERSION).map((key) => caches.delete(key)),
      ))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  if (url.pathname.startsWith('/api/') || url.pathname.startsWith('/ws')) return;

  if (request.mode === 'navigate') {
    event.respondWith(
      fetch(request)
        .then((response) => {
          if (response && response.ok) {
            const copy = response.clone();
            caches.open(CACHE_VERSION).then((cache) => cache.put(request, copy)).catch(() => {});
          }
          return withIsolationHeaders(response);
        })
        .catch(async () => {
          const cached = await caches.match(request);
          if (cached) return withIsolationHeaders(cached);
          const fallbackUrl = url.pathname.startsWith('/mobile') ? '/mobile' : '/play';
          const fallback = await caches.match(fallbackUrl) || await caches.match('/');
          return fallback
            ? withIsolationHeaders(fallback)
            : new Response('Offline — conecte-se para carregar esta página.', {
              status: 503,
              headers: { 'Content-Type': 'text/plain; charset=utf-8' },
            });
        }),
    );
    return;
  }

  event.respondWith(
    caches.match(request).then((cached) => {
      if (cached) return withIsolationHeaders(cached);
      return fetch(request).then((response) => {
        if (response && response.ok) {
          const copy = response.clone();
          caches.open(CACHE_VERSION).then((cache) => cache.put(request, copy)).catch(() => {});
        }
        return withIsolationHeaders(response);
      });
    }),
  );
});
