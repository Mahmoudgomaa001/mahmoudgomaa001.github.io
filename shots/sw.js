/* RLS Uploader — Service Worker
 * 1) Receives files shared from Android (WhatsApp / Files app) via Web Share Target
 * 2) Keeps an offline app shell for the PWA
 * Note: it NEVER touches cross-origin requests (Google Apps Script / Drive),
 *       so uploads are always handled by the page itself.
 */

const SHARE_DB_NAME = 'watodrive-share-db';   // same DB as previous version -> pending shares survive updates
const SHARE_STORE   = 'pending-files';
const CACHE_NAME    = 'rls-pwa-shell-v28';

const SHELL_ASSETS = [
  '/',
  '/index.html',
  '/app.js',
  '/manifest.json',
  '/icon-192.png',
  '/icon-512.png',
  '/icon.svg'
];

function openShareDB() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(SHARE_DB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(SHARE_STORE)) {
        db.createObjectStore(SHARE_STORE, { autoIncrement: true });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function saveSharedFiles(files) {
  const db = await openShareDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(SHARE_STORE, 'readwrite');
    const store = tx.objectStore(SHARE_STORE);
    files.forEach((f) => store.add({
      name: f.name || ('shared-' + Date.now()),
      type: f.type || 'application/octet-stream',
      file: f
    }));
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

async function saveSharedLink(text) {
  if (!text) return;
  const db = await openShareDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(SHARE_STORE, 'readwrite');
    const store = tx.objectStore(SHARE_STORE);
    const blob = new Blob([String(text)], { type: 'text/plain' });
    const file = new File([blob], 'link-' + Date.now() + '.txt', { type: 'text/plain' });
    store.add({ name: file.name, type: file.type, file: file });
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME)
      .then((cache) => cache.addAll(SHELL_ASSETS))
      .then(() => self.skipWaiting())
      .catch(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  const url = new URL(req.url);

  // ── Share target: POST / (manifest v2.9, PairDrop-style) or POST /share-receiver
  //    (kept for PWAs installed with the previous manifest) ──
  if (req.method === 'POST' && (url.pathname === '/' || url.pathname === '/share-receiver')) {
    event.respondWith(
      (async () => {
        try {
          const formData = await req.formData();
          const files = formData.getAll('shared_files')
            .filter((v) => v && typeof v === 'object' && 'size' in v);
          if (files && files.length > 0) {
            await saveSharedFiles(files);
          } else {
            const link = formData.get('url') || formData.get('text') || formData.get('title') || '';
            await saveSharedLink(link);
          }
          return Response.redirect(new URL('/?shared=1', self.location.origin).href, 303);
        } catch (err) {
          return Response.redirect(new URL('/?error=share_failed', self.location.origin).href, 303);
        }
      })()
    );
    return;
  }

  if (url.origin !== self.location.origin) return; // let GAS/Drive requests pass untouched

  // ── Navigations: network first, offline fallback to cached shell ──
  if (req.mode === 'navigate') {
    event.respondWith(
      fetch(req)
        .then((res) => {
          const copy = res.clone();
          caches.open(CACHE_NAME).then((c) => c.put('/index.html', copy)).catch(() => {});
          return res;
        })
        .catch(() => caches.match('/index.html'))
    );
    return;
  }

  // ── Static assets: stale-while-revalidate ──
  if (req.method === 'GET' && (url.pathname === '/' || SHELL_ASSETS.includes(url.pathname))) {
    event.respondWith(
      caches.match(req).then((cached) => {
        const net = fetch(req)
          .then((res) => {
            if (res && res.ok) {
              const copy = res.clone();
              caches.open(CACHE_NAME).then((c) => c.put(req, copy)).catch(() => {});
            }
            return res;
          })
          .catch(() => cached);
        return cached || net;
      })
    );
  }
});
