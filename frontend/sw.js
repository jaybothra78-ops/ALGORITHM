/* STRATLAB Progressive Web App Service Worker (Android & iOS) */
const CACHE_NAME = 'stratlab-shell-v3';
const APP_SHELL_URLS = [
  '/manifest.webmanifest',
  '/static/icons/icon-192.png',
  '/static/icons/icon-512.png',
  '/static/icons/apple-touch-icon.png',
];

const API_PREFIXES = [
  '/api/',
  '/auth/',
  '/signals/',
  '/scan/',
  '/watchlist/',
  '/universe/',
  '/market/',
  '/news/',
  '/paper/',
  '/backtest/',
  '/zerodha/',
  '/health',
  '/mobile/',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(APP_SHELL_URLS)).catch(() => {})
  );
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(
        keys
          .filter((key) => key.startsWith('stratlab-shell-') && key !== CACHE_NAME)
          .map((key) => caches.delete(key))
      )
    )
  );
  self.clients.claim();
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (!req || req.method !== 'GET') return;

  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;

  if (API_PREFIXES.some((prefix) => url.pathname.startsWith(prefix))) {
    return;
  }

  if (req.mode === 'navigate') {
    event.respondWith(
      fetch(req).catch(async () => {
        const cached = await caches.match(url.pathname);
        if (cached) return cached;
        return new Response(
          '<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover"><title>STRATLAB — Offline</title><style>body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;background:#06070a;color:#f1f5f9;font-family:-apple-system,BlinkMacSystemFont,sans-serif;padding:24px;text-align:center}.card{max-width:380px;background:#0d1017;border:1px solid #282f3f;border-radius:16px;padding:24px}h2{margin:0 0 8px}p{color:#94a3b8;font-size:14px;line-height:1.5}button{margin-top:14px;padding:10px 18px;border:none;border-radius:8px;background:#22c55e;color:#052e16;font-weight:700;font-size:14px}</style></head><body><div class="card"><h2>STRATLAB Server Unreachable</h2><p>Unable to reach the trading server right now. Check your internet/Wi-Fi connection or make sure the server is running.</p><button onclick="location.reload()">Retry Connection</button></div></body></html>',
          { status: 503, headers: { 'Content-Type': 'text/html; charset=utf-8' } }
        );
      })
    );
    return;
  }

  if (url.pathname.startsWith('/static/') || url.pathname === '/manifest.webmanifest') {
    event.respondWith(
      fetch(req)
        .then((res) => {
          if (res && res.ok) {
            const copy = res.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put(req, copy)).catch(() => {});
          }
          return res;
        })
        .catch(() => caches.match(req))
    );
  }
});
