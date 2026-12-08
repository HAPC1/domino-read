const CACHE_NAME = 'domino-read-shell-v8';
const APP_SHELL = ['/', '/index.html', '/manifest.webmanifest', '/icon-v2.svg'];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(CACHE_NAME)
      .then((cache) => cache.addAll(APP_SHELL))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter((key) => key !== CACHE_NAME)
            .map((key) => caches.delete(key)),
        ),
      )
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;

  const url = new URL(req.url);
  // Only cache same-origin static assets & shell; never intercept BYOK AI calls or /api/
  if (url.origin !== self.location.origin) return;
  if (url.pathname.startsWith('/api/')) return;

  // Cache-first for Vite content-hashed immutable /assets/* chunks (<5ms repeat & lazy tab switches)
  if (url.pathname.startsWith('/assets/')) {
    event.respondWith(
      caches.match(req).then((cached) => {
        if (cached) return cached;
        return fetch(req)
          .then((res) => {
            if (res.ok) {
              const copy = res.clone();
              event.waitUntil(
                caches.open(CACHE_NAME).then((cache) => cache.put(req, copy)),
              );
            }
            return res;
          })
          .catch(() => Response.error());
      }),
    );
    return;
  }

  // Network-first for HTML navigation so fresh deploys take effect immediately
  if (req.mode === 'navigate') {
    event.respondWith(
      fetch(req)
        .then((res) => {
          if (res.ok) {
            const copy = res.clone();
            const htmlCopy = res.clone();
            event.waitUntil(
              caches.open(CACHE_NAME).then((cache) =>
                Promise.all([
                  cache.put(req, copy),
                  cache.put('/index.html', htmlCopy),
                ]),
              ),
            );
          }
          return res;
        })
        .catch(async () => {
          const cached = await caches.match(req);
          if (cached) return cached;
          return (await caches.match('/index.html')) || Response.error();
        }),
    );
    return;
  }

  // Stale-while-revalidate for icons, manifest & other same-origin static files
  event.respondWith(
    caches.match(req).then((cached) => {
      const networkFetch = fetch(req)
        .then((res) => {
          if (res.ok) {
            const copy = res.clone();
            event.waitUntil(
              caches.open(CACHE_NAME).then((cache) => cache.put(req, copy)),
            );
          }
          return res;
        })
        .catch(() => cached || Response.error());

      if (cached) {
        event.waitUntil(networkFetch.catch(() => undefined));
        return cached;
      }
      return networkFetch;
    }),
  );
});
