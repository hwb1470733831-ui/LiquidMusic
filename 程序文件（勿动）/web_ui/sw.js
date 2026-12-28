const CACHE_NAME = 'liquidmusic-shell-v300';

self.addEventListener('install', () => {
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) => Promise.all(keys.map((k) => caches.delete(k))))
  );
  self.clients.claim();
});

self.addEventListener('fetch', (event) => {
  // 始终直连本地/局域网实时服务，不缓存旧壳导致版本错配或离线假死
  return;
});
