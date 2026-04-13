// ============================================================
// Bean & Byte — Service Worker
// Strategies:
//   Shell assets  → Cache-First (install-time precache)
//   Product list  → Stale-While-Revalidate (instant + fresh)
//   API POST      → Network-Only (never cache mutations)
//   Navigation    → Network-First, fallback to cached shell
// ============================================================

const CACHE_SHELL   = 'bb-shell-v2';
const CACHE_RUNTIME = 'bb-runtime-v2';

const SHELL_ASSETS = [
  '/',
  '/index.html',
  '/styles.css',
  '/app.js',
  '/manifest.json',
  '/icon-192.png',
  '/icon-512.png',
];

// Supabase REST endpoint pattern for products
const PRODUCTS_PATTERN = /\/rest\/v1\/products/;

// ---- Install: precache shell ----
self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_SHELL).then((cache) => {
      console.log('[SW] Precaching shell assets');
      return cache.addAll(SHELL_ASSETS);
    })
  );
  self.skipWaiting();
});

// ---- Activate: purge old caches ----
self.addEventListener('activate', (event) => {
  const keep = new Set([CACHE_SHELL, CACHE_RUNTIME]);
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(
        keys.filter((k) => !keep.has(k)).map((k) => caches.delete(k))
      )
    )
  );
  self.clients.claim();
});

// ---- Fetch ----
self.addEventListener('fetch', (event) => {
  const { request } = event;
  const url = new URL(request.url);

  // Never cache POST / non-GET (order submissions, auth)
  if (request.method !== 'GET') return;

  // Never cache /api/* serverless functions
  if (url.pathname.startsWith('/api/')) return;

  // Stale-While-Revalidate for Supabase product queries
  if (PRODUCTS_PATTERN.test(url.pathname)) {
    event.respondWith(staleWhileRevalidate(request));
    return;
  }

  // Navigation requests: network-first, fallback to shell
  if (request.mode === 'navigate') {
    event.respondWith(networkFirst(request));
    return;
  }

  // Everything else (shell assets, fonts, images): cache-first
  event.respondWith(cacheFirst(request));
});

// ---- Strategy: Stale-While-Revalidate ----
async function staleWhileRevalidate(request) {
  const cache = await caches.open(CACHE_RUNTIME);
  const cached = await cache.match(request);

  // Fire network request in background regardless
  const networkPromise = fetch(request)
    .then((response) => {
      if (response && response.ok) {
        cache.put(request, response.clone());
      }
      return response;
    })
    .catch(() => null);

  // Return cached immediately if available, otherwise wait for network
  if (cached) {
    // Background update happens via networkPromise (fire-and-forget)
    networkPromise;
    return cached;
  }

  const networkResponse = await networkPromise;
  if (networkResponse) return networkResponse;

  // Both failed
  return new Response(JSON.stringify({ error: 'Offline, no cached menu' }), {
    status: 503,
    headers: { 'Content-Type': 'application/json' },
  });
}

// ---- Strategy: Network-First ----
async function networkFirst(request) {
  try {
    const response = await fetch(request);
    if (response && response.ok) {
      const cache = await caches.open(CACHE_SHELL);
      cache.put(request, response.clone());
    }
    return response;
  } catch {
    const cached = await caches.match(request);
    return cached || caches.match('/index.html');
  }
}

// ---- Strategy: Cache-First ----
async function cacheFirst(request) {
  const cached = await caches.match(request);
  if (cached) return cached;

  try {
    const response = await fetch(request);
    if (response && response.ok) {
      const cache = await caches.open(CACHE_SHELL);
      cache.put(request, response.clone());
    }
    return response;
  } catch {
    if (request.mode === 'navigate') {
      return caches.match('/index.html');
    }
    return new Response('Offline', { status: 503 });
  }
}
