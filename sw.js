const CACHE_NAME = 'today-english-v2';
const CORE_ASSETS = [
  './index.html',
  './styles.css',
  './manifest.json',
  './src/app.js',
  './src/lib/tts.js',
  './src/lib/speech-score.js',
  './src/lib/srs.js',
  './src/lib/safety.js',
  './src/lib/store.js',
  './src/data/seed-lessons.js',
];

self.addEventListener('install', event => {
  event.waitUntil(
    caches.open(CACHE_NAME).then(cache => cache.addAll(CORE_ASSETS)).catch(() => {})
  );
  self.skipWaiting();
});

self.addEventListener('activate', event => {
  event.waitUntil(
    caches.keys().then(keys => Promise.all(
      keys.filter(k => k !== CACHE_NAME).map(k => caches.delete(k))
    ))
  );
  self.clients.claim();
});

self.addEventListener('fetch', event => {
  if (event.request.method !== 'GET') return;
  event.respondWith(
    caches.match(event.request).then(cached => cached || fetch(event.request))
  );
});
