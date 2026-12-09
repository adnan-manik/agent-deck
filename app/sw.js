// Keeps a copy of the app so it opens even when the laptop it came from is off, and shows notifications.
const CACHE = 'agent-deck-1';
const APP = ['/', '/app.js', '/ui.js', '/lib.js', '/secure.js', '/md.js', '/voice.js', '/call.js', '/talk.js', '/relaylist.js', '/ui.css', '/manifest.webmanifest', '/icon-192.png',
  ...['preact.mjs', 'hooks.mjs', 'htm.mjs', 'xterm.mjs', 'xterm.css', 'fit.mjs', 'text.woff2', 'mono.woff2'].map((f) => `/vendor/${f}`)];
self.addEventListener('install', (e) => { self.skipWaiting(); e.waitUntil(caches.open(CACHE).then((c) => c.addAll(APP))); });
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));
self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  // The app and its build numbers always come from the network: a stale number would hide an update.
  if (e.request.method !== 'GET' || url.origin !== location.origin || /\.apk$|^\/(apk|version)\.json$/.test(url.pathname)) return;
  e.respondWith((async () => {
    const cache = await caches.open(CACHE);
    const fresh = fetch(e.request).then((r) => { if (r.ok) cache.put(e.request, r.clone()); return r; });
    fresh.catch(() => {});
    const late = new Promise((r) => setTimeout(r, 2500));
    try {
      const first = await Promise.race([fresh, late]);
      if (first) return first;
    } catch { /* offline: use the copy */ }
    return (await cache.match(e.request, { ignoreSearch: true })) || fresh;
  })());
});
self.addEventListener('push', (e) => {
  const m = e.data.json();
  // A call stays on screen and vibrates like one; the phone's browser can't ring for longer than that.
  const call = m.kind === 'call' ? { requireInteraction: true, vibrate: [800, 400, 800, 400, 800, 400, 800], tag: m.call } : {};
  e.waitUntil(self.registration.showNotification(m.title, { body: m.body, tag: m.text || m.chatId, renotify: true, icon: '/icon-192.png', badge: '/badge.png', data: m.text ? '/#/' : `/#/chat/${m.deviceId}/${m.chatId}`, ...call }));
});
self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  e.waitUntil((async () => {
    const open = (await self.clients.matchAll({ type: 'window', includeUncontrolled: true }))[0];
    if (!open) return self.clients.openWindow(e.notification.data);
    open.postMessage({ go: e.notification.data.slice(1) });
    return open.focus();
  })());
});
