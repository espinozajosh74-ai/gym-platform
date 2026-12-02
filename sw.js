/* Apollo service worker: lets the site install like an app and keeps the shell
   (not data) available offline. API calls are never cached. */
var CACHE = 'apollo-shell-v2';
var SHELL = ['/app.html', '/shop.html', '/schedule.html', '/client-account.html', '/manifest.webmanifest', '/pwa.js', '/icons/icon-192.png'];
self.addEventListener('install', function (e) { e.waitUntil(caches.open(CACHE).then(function (c) { return c.addAll(SHELL); }).then(function () { return self.skipWaiting(); })); });
self.addEventListener('activate', function (e) { e.waitUntil(caches.keys().then(function (ks) { return Promise.all(ks.filter(function (k) { return k !== CACHE; }).map(function (k) { return caches.delete(k); })); }).then(function () { return self.clients.claim(); })); });
self.addEventListener('fetch', function (e) {
  var u = new URL(e.request.url);
  if (e.request.method !== 'GET' || u.origin !== location.origin || u.pathname.indexOf('/api/') === 0) return;
  // Network first, fall back to cache when offline.
  e.respondWith(fetch(e.request).then(function (r) { if (r.ok && SHELL.indexOf(u.pathname) !== -1) { var c = r.clone(); caches.open(CACHE).then(function (ch) { ch.put(e.request, c); }); } return r; }).catch(function () { return caches.match(e.request).then(function (m) { return m || new Response('You are offline. Reconnect to book or view your schedule.', { status: 503, headers: { 'content-type': 'text/plain' } }); }); }));
});
