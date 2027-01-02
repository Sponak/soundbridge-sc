// SoundBridge lightweight PWA Service Worker
// Intentionally avoids caching audio streams/API so Range requests & live proxy always stay fast and low-RAM.
self.addEventListener('install', (event) => {
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(self.clients.claim());
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.pathname.startsWith('/api/') || url.pathname.startsWith('/uploads/') || url.pathname === '/ws') {
    return;
  }
  event.respondWith(fetch(req));
});
