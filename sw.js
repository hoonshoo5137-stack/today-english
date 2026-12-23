/* Today English service worker (v4)
 * - 코드 파일(html/js/css/json)은 항상 네트워크에서 새로 받음 (브라우저 캐시도 건너뜀)
 * - 오프라인일 때만 저장해 둔 사본 사용
 * - 캐시 이름을 올려서 옛 캐시는 자동 삭제
 */
const CACHE_NAME = 'today-english-v4';

const CORE_ASSETS = [
  './',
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
  './src/data/roleplay-data.js',
  './src/data/mini-dict.js',
];

self.addEventListener('install', event => {
  event.waitUntil(
    caches.open(CACHE_NAME)
      .then(cache => Promise.all(
        CORE_ASSETS.map(url =>
          fetch(url, { cache: 'no-store' })
            .then(res => (res.ok ? cache.put(url, res) : null))
            .catch(() => null)
        )
      ))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', event => {
  event.waitUntil(
    caches.keys()
      .then(keys => Promise.all(keys.filter(k => k !== CACHE_NAME).map(k => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', event => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;

  const isCode = /\.(html|js|css|json)$/i.test(url.pathname) || url.pathname.endsWith('/');

  if (isCode) {
    event.respondWith((async () => {
      try {
        // navigate 요청에는 옵션을 붙일 수 없어서 URL로 새로 요청
        const res = await fetch(url.href, { cache: 'no-store', credentials: 'same-origin' });
        if (res && res.ok) {
          const copy = res.clone();
          caches.open(CACHE_NAME).then(c => c.put(req, copy)).catch(() => {});
        }
        return res;
      } catch {
        const cached = await caches.match(req, { ignoreSearch: true });
        if (cached) return cached;
        if (req.mode === 'navigate') {
          const home = await caches.match('./index.html');
          if (home) return home;
        }
        return Response.error();
      }
    })());
    return;
  }

  event.respondWith(
    caches.match(req).then(cached => cached || fetch(req).then(res => {
      if (res && res.ok) {
        const copy = res.clone();
        caches.open(CACHE_NAME).then(c => c.put(req, copy)).catch(() => {});
      }
      return res;
    }))
  );
});
