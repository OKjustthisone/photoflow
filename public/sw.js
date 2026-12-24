// Photo Flow is a local-only app backed by a live Node server.
// This worker is intentionally a pass-through: it satisfies browser PWA
// installability checks without caching or serving stale app assets.
self.addEventListener('install', () => {
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(self.clients.claim());
});

self.addEventListener('fetch', () => {
  // No respondWith(): every request goes straight to the local server.
});
