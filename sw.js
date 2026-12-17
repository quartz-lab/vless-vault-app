// Cache the application shell. Network and IndexedDB handle the encrypted payload.
const files = [
  './', './index.html', './style.css', './app.mjs', './model.mjs', './storage.mjs', './bridge.mjs',
  './manifest.webmanifest', './icon.svg', './favicon.png', './icon-192.png',
  './icon-512.png', './maskable-192.png', './maskable-512.png',
];
const prefix = `vless-vault:${self.registration.scope}:`;
const cacheName = prefix + '4';
const shell = new Set(files.map(path => new URL(path, self.registration.scope).href));
self.addEventListener('install', event => {
  event.waitUntil(caches.open(cacheName).then(cache => cache.addAll(files)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', event => {
  event.waitUntil(caches.keys().then(keys => Promise.all(
    keys.filter(key => key.startsWith(prefix) && key !== cacheName).map(key => caches.delete(key)),
  )).then(() => self.clients.claim()));
});
self.addEventListener('fetch', event => {
  const { request } = event;
  if (request.method !== 'GET' || !shell.has(request.url)) return;
  event.respondWith(fetch(request, { cache: 'no-cache' })
    .catch(async () => (await (await caches.open(cacheName)).match(request)) ?? Response.error()));
});
