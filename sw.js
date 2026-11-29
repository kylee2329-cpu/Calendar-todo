/* ===========================================================
   sw.js — 앱 셸은 캐시, Firebase RTDB 는 캐시하지 않는다
   · 페이지 이동은 네트워크 우선(실패하면 캐시된 셸)
   · 오프라인에서도 마지막으로 받은 화면은 열린다
   =========================================================== */

const VERSION = 'v1.1.4';
const SHELL_CACHE = `ct-shell-${VERSION}`;

const SHELL = [
  './',
  './index.html',
  './css/styles.css?v=1104',
  './js/app.js?v=1104',
  './js/crypto.js?v=1104',
  './js/store.js?v=1104',
  './js/sync.js?v=1104',
  './manifest.webmanifest',
  './assets/icon-192.png?v=2',
  './assets/icon-512.png?v=2',
  './assets/icon-180.png?v=2',
  './assets/favicon.png?v=2',
];

self.addEventListener('install', (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(SHELL_CACHE);
    await Promise.all(SHELL.map(async (url) => {
      try {
        const res = await fetch(new Request(url, { cache: 'reload' }));
        if (res.ok) await cache.put(url, res);
      } catch { /* 설치 시 오프라인이면 건너뛴다 */ }
    }));
    self.skipWaiting();
  })());
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys
      .filter((k) => k.startsWith('ct-shell-') && k !== SHELL_CACHE)
      .map((k) => caches.delete(k)));
    await self.clients.claim();
  })());
});

const isCloud = (url) => /(^|\.)firebaseio\.com$/i.test(url.hostname)
  || /(^|\.)firebasedatabase\.app$/i.test(url.hostname);

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (isCloud(url)) return; // 동기화 요청은 항상 네트워크로
  if (url.origin !== self.location.origin) return;

  if (req.mode === 'navigate') {
    event.respondWith((async () => {
      try {
        const fresh = await fetch(req);
        const cache = await caches.open(SHELL_CACHE);
        cache.put('./index.html', fresh.clone()).catch(() => {});
        return fresh;
      } catch {
        const cache = await caches.open(SHELL_CACHE);
        return (await cache.match('./index.html')) || (await cache.match('./')) || Response.error();
      }
    })());
    return;
  }

  event.respondWith((async () => {
    const cache = await caches.open(SHELL_CACHE);
    const hit = await cache.match(req);
    const isCode = /\.(?:js|css)$/i.test(url.pathname);
    if (isCode) {
      // 코드는 네트워크 우선 → 새 버전이 첫 실행에 반영, 오프라인이면 캐시
      try {
        const res = await fetch(req, { cache: 'no-store' });
        if (res && res.ok) cache.put(req, res.clone()).catch(() => {});
        return res;
      } catch {
        return hit || Response.error();
      }
    }
    const network = fetch(req).then((res) => {
      if (res.ok) cache.put(req, res.clone()).catch(() => {});
      return res;
    }).catch(() => null);
    if (hit) { network; return hit; }
    const res = await network;
    return res || Response.error();
  })());
});
