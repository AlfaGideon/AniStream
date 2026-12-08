// AniStream service worker.
//
// Two jobs:
//  1. The app shell (HTML/JS/CSS) is served from cache first, so a cold start
//     paints instantly instead of waiting for the network — the catalogue
//     itself comes from localStorage and refreshes in the background.
//  2. Manga pages are cached on demand, so re-opening a chapter (or scrolling
//     back) does not download the same images twice.

const SHELL_CACHE = 'anistream-shell-v3';
const PAGE_CACHE = 'anistream-manga-pages-v1';
const SHELL = ['/', '/manifest.webmanifest', '/anistream-icon-1024.png', '/hero-cinematic.jpg'];
const MANGA_HOSTS = /(mangadex\.network|uploads\.mangadex\.org)/;

self.addEventListener('install', event => {
  event.waitUntil(
    caches.open(SHELL_CACHE)
      .then(cache => cache.addAll(SHELL))
      .catch(() => undefined)
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', event => {
  event.waitUntil(
    caches.keys()
      .then(keys => Promise.all(keys
        .filter(key => key !== SHELL_CACHE && key !== PAGE_CACHE)
        .map(key => caches.delete(key))))
      .then(() => self.clients.claim()),
  );
});

/** Hashed build assets never change under the same URL: cache them forever. */
const isImmutableAsset = url => /\/assets\/.+-[A-Za-z0-9_]{8}\.(js|css|wasm)$/.test(url.pathname)
  || /\.(woff2?|png|jpe?g|svg|webp|avif)$/.test(url.pathname);

self.addEventListener('fetch', event => {
  const request = event.request;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);

  // Manga pages: cache-first, capped by the browser's own per-origin quota.
  if (MANGA_HOSTS.test(url.hostname)) {
    event.respondWith(
      caches.open(PAGE_CACHE).then(async cache => {
        const hit = await cache.match(request);
        if (hit) return hit;
        const response = await fetch(request);
        if (response.ok || response.type === 'opaque') cache.put(request, response.clone()).catch(() => undefined);
        return response;
      }).catch(() => fetch(request)),
    );
    return;
  }

  if (url.origin !== self.location.origin) return;

  // HTML navigations: network first with a cached shell so a release update
  // still lands, but an offline start works.
  if (request.mode === 'navigate') {
    event.respondWith(
      fetch(request)
        .then(response => {
          if (response.ok) caches.open(SHELL_CACHE).then(cache => cache.put('/', response.clone())).catch(() => undefined);
          return response;
        })
        .catch(() => caches.match('/').then(cached => cached || caches.match(request))),
    );
    return;
  }

  // Static assets: cache first (they are content-addressed), fall back to network.
  event.respondWith(
    caches.open(SHELL_CACHE).then(async cache => {
      const hit = await cache.match(request);
      if (hit && isImmutableAsset(url)) return hit;
      try {
        const response = await fetch(request);
        if (response.ok) cache.put(request, response.clone()).catch(() => undefined);
        return response;
      } catch (error) {
        if (hit) return hit;
        throw error;
      }
    }),
  );
});
