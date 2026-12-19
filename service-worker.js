const CACHE_NAME = 'speed-arrow-rider-domain-0.5.0';
const IS_RIDER_HOST = ['repartidores.ofertzone.com', 'speedarrow.ofertzone.com'].includes(self.location.hostname);
const APP_SHELL = IS_RIDER_HOST
  ? ['./rider.html', './rider.webmanifest', './src/styles.css', './src/rider-portal.js', './src/supabase-client.js', './assets/speed-arrow-logo.svg', './assets/icon.svg']
  : [
  './', './index.html', './manifest.webmanifest', './src/styles.css', './src/app.js',
  './src/store.js', './src/domain.js', './src/smart-dispatch.js', './src/route-adapter.js',
  './src/route-diagnostics.js', './src/live-grouping.js', './src/notifications.js',
  './src/sync-outbox.js', './src/supabase-client.js', './src/push-client.js',
  './src/backend-contract.js', './src/grouping.js', './assets/icon-192.png',
  './assets/icon-512.png', './assets/badge.svg'
];
self.addEventListener('message', event => { if (event.data?.type === 'SKIP_WAITING') self.skipWaiting(); });
self.addEventListener('install', event => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE_NAME);
    await cache.addAll(APP_SHELL);
    await self.skipWaiting();
  })());
});
self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    for (const key of await caches.keys()) if (key !== CACHE_NAME) await caches.delete(key);
    await self.clients.claim();
    if (IS_RIDER_HOST) {
      const clients = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    }
  })());
});
self.addEventListener('fetch', event => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  if (url.pathname.includes('/rest/v1/') || url.pathname.includes('/auth/v1/') || url.pathname.includes('/functions/v1/')) return;
  // Los módulos de la consola administrativa deben venir siempre de producción;
  // no servir bundles JS antiguos desde Cache Storage.
  if (url.pathname.endsWith('.js') || url.pathname.endsWith('.html')) { event.respondWith(fetch(req, { cache: 'no-store' })); return; }
  if (IS_RIDER_HOST && (url.pathname === '/' || url.pathname.endsWith('/index.html'))) { event.respondWith(fetch(new URL('/rider.html', self.location.origin), { cache: 'no-store' })); return; }
  if (url.pathname.endsWith('/rider.html') || url.pathname.endsWith('/rider.webmanifest') || url.pathname.endsWith('/src/rider-portal.js') || url.pathname.endsWith('/assets/speed-arrow-logo.svg')) { event.respondWith(fetch(req, { cache: 'no-store' })); return; }
  event.respondWith((async () => {
    const cached = await caches.match(req);
    if (cached) return cached;
    try {
      const response = await fetch(req);
      if (response.ok && response.type === 'basic') {
        const cache = await caches.open(CACHE_NAME);
        cache.put(req, response.clone());
      }
      return response;
    } catch {
      return (await caches.match('./index.html')) || new Response('Sin conexión', { status: 503 });
    }
  })());
});
self.addEventListener('push', event => {
  let payload = {};
  try { payload = event.data ? event.data.json() : {}; } catch { payload = { body: event.data?.text() ?? '' }; }
  event.waitUntil((async () => {
    const nested = payload.data && typeof payload.data === 'object' ? payload.data : {};
    // Accept both legacy top-level fields and the current nested notification.data contract.
    const data = { ...payload, ...nested };
    delete data.data;
    delete data.title;
    delete data.body;
    const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    const visible = windows.filter(client => client.visibilityState === 'visible');
    if (visible.length) {
      for (const client of visible) client.postMessage({ type: 'SPEED_ARROW_PUSH_RECEIVED', data });
      return; // Foreground inbox handles the offer and its in-app alert.
    }
    await self.registration.showNotification(payload.title || 'SPEED ARROW', {
      body: payload.body || 'Tienes una nueva oferta de entrega. Toca para verla y responder.',
      data, tag: data.offerId || data.orderId || 'speed-arrow-update',
      timestamp: Date.now(), renotify: true, requireInteraction: true,
      vibrate: [250, 120, 250, 120, 450],
      actions: [{ action: 'open-delivery', title: 'Ver y aceptar' }, { action: 'dismiss', title: 'Cerrar' }],
      icon: './assets/icon-192.png', badge: './assets/badge.svg'
    });
  })());
});
self.addEventListener('notificationclick', event => {
  const data = event.notification.data || {};
  event.notification.close();
  if (event.action === 'dismiss') return;
  event.waitUntil((async () => {
    const adminAlert = data.kind === 'new_order' || data.kind === 'rider_registration';
    const targetUrl = new URL(adminAlert ? '/index.html' : '/rider.html', self.location.origin);
    if (data.offerId) targetUrl.searchParams.set('offer', String(data.offerId));
    if (data.orderId) targetUrl.searchParams.set('order', String(data.orderId));
    const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    const existing = windows.find(client => new URL(client.url).origin === self.location.origin);
    if (existing) {
      try { await existing.navigate(targetUrl.href); }
      catch { existing.postMessage({ type: 'SPEED_ARROW_OPEN_OFFER', data }); }
      await existing.focus();
    } else {
      await self.clients.openWindow(targetUrl.href);
    }
  })());
});
