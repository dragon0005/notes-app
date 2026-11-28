// Service worker: lets the app open offline.
// Network-first: when online you always get the latest deployed files (bypassing
// the browser's HTTP cache, which GitHub Pages sets to 10 minutes); the cache is
// only used when offline. Bump CACHE when shipping changes.
const CACHE = 'notes-app-v11';
const ASSETS = [
  './',
  'index.html',
  'css/app.css',
  'js/app.js',
  'js/store.js',
  'js/crypto.js',
  'js/github.js',
  'js/sync.js',
  'js/markdown.js',
  'js/editor.js',
  'js/folders.js',
  'vendor/editor.min.js',
  'vendor/qrcode.min.js',
  'vendor/marked.min.js',
  'vendor/purify.min.js',
  'vendor/diff.min.js',
  'manifest.webmanifest',
  'icon.svg',
];

self.addEventListener('install', e => {
  e.waitUntil(
    caches.open(CACHE)
      .then(c => c.addAll(ASSETS.map(u => new Request(u, { cache: 'reload' }))))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', e => {
  e.waitUntil(
    caches.keys()
      .then(keys => Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

// GitHub API calls (other origin) are never intercepted.
self.addEventListener('fetch', e => {
  const req = e.request;
  if (req.method !== 'GET' || new URL(req.url).origin !== self.location.origin) return;
  e.respondWith((async () => {
    const cache = await caches.open(CACHE);
    try {
      const res = await fetch(req, { cache: 'no-cache' });
      if (res.ok) cache.put(req, res.clone());
      return res;
    } catch {
      const cached = await cache.match(req, { ignoreSearch: true });
      return cached || Response.error();
    }
  })());
});
