const CACHE_NAME = 'today-english-__BUILD_SHA__';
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
  './src/lib/daily-feed.js',
  './src/data/seed-lessons.js',
  './src/data/roleplay-data.js',
  './src/data/mini-dict.js',
];

self.addEventListener('install', event => {
  event.waitUntil(
    caches.open(CACHE_NAME)
      .then(cache => cache.addAll(CORE_ASSETS.map(path => new Request(path, { cache: 'no-cache' }))))
      .catch(err => {
        console.warn('[SW] CORE_ASSETS pre-cache failed:', err);
      })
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

// Network-first for app files & daily feed so updates always appear immediately
// without getting stuck on stale browser cache; offline fallback uses cache.
self.addEventListener('fetch', event => {
  if (event.request.method !== 'GET') return;
  const req = event.request;
  const url = new URL(req.url);
  const isCode = /\.(html|js|css|json)$/i.test(url.pathname) || url.pathname.endsWith('/');
  if (isCode) {
    // GitHub Pages는 파일을 10분간 브라우저에 보관시킨다. 새 버전이 바로 보이도록 매번 서버에 확인한다.
    const fresh = url.origin === self.location.origin
      ? new Request(req, { cache: 'no-cache' })
      : req;
    event.respondWith(
      fetch(fresh)
        .then(res => {
          if (res && res.ok) {
            const copy = res.clone();
            caches.open(CACHE_NAME)
              .then(cache => cache.put(req, copy))
              .catch(err => console.warn('[SW] cache.put failed:', err));
          }
          return res;
        })
        .catch(async () => (await caches.match(req))
          || (req.mode === 'navigate' ? caches.match('./index.html') : Response.error()))
    );
    return;
  }
  event.respondWith(
    caches.match(req).then(cached => cached || fetch(req))
  );
});
