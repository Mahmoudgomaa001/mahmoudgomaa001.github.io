/* RLS Uploader — Service Worker
 * 1) Receives files shared from Android (WhatsApp / Files app) via Web Share Target
 * 2) Keeps an offline app shell for the PWA
 * Note: it NEVER touches cross-origin requests (Google Apps Script / Drive),
 *       so uploads are always handled by the page itself.
 */

const SHARE_DB_NAME = 'watodrive-share-db';   // same DB as previous version -> pending shares survive updates
const SHARE_STORE   = 'pending-files';
const CACHE_NAME    = 'rls-pwa-shell-v49';

/* v1.1: OneSignal web-push handler lives INSIDE our service worker (one worker
 * for the whole origin scope). IMPORTANT: this must be OneSignalSDK.sw.js
 * (the service-worker build) — OneSignalSDK.page.js is the main-thread SDK
 * and does nothing inside a worker. Wrapped in try/catch so the offline
 * shell still installs if the OneSignal CDN is unreachable. */
try { importScripts('https://cdn.onesignal.com/sdks/web/v16/OneSignalSDK.sw.js'); }
catch (e) { /* offline or CDN blocked — push handlers just won't register */ }

const SHELL_ASSETS = [
  '/',
  '/index.html',
  '/app.js',
  '/qr.js',
  '/manifest.json',
  '/icon-192.png',
  '/icon-512.png',
  '/icon.svg',
  /* v1.5: the legal pages — cached so the privacy policy / terms are
     reachable even offline (app-store & OAuth reviewers expect them up) */
  '/privacy.html',
  '/terms.html'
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

/* v1.5.2: OUR notifications — offline class reminders (tag "rls-class-*")
 * and the Settings self-test (tag "rls-test") — open/focus the app when
 * tapped. OneSignal's imported SDK handles its own push notifications and
 * ignores ours, and we ignore its: early-return on any tag that is not
 * one of ours. */
self.addEventListener('notificationclick', (event) => {
  const tag = String((event.notification && event.notification.tag) || '');
  if (tag.indexOf('rls-class-') !== 0 && tag.indexOf('rls-test') !== 0) return;
  event.notification.close();
  event.waitUntil((async () => {
    const all = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    for (const c of all) {
      try { if (new URL(c.url).origin === self.location.origin) { await c.focus(); return; } } catch (eU) {}
    }
    await self.clients.openWindow('/');
  })());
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
  // ignoreSearch: the page requests "/app.js?v=32" but the cache stores
  // "/app.js" — without it the app shell could never load app.js offline.
  // The fresh response is stored under the BARE path: if it went under the
  // full "?v=" URL the original shell entry would win every ignoreSearch
  // match forever and the app would never actually update.
  if (req.method === 'GET' && (url.pathname === '/' || SHELL_ASSETS.includes(url.pathname))) {
    event.respondWith(
      caches.match(req, { ignoreSearch: true }).then((cached) => {
        const net = fetch(req)
          .then((res) => {
            if (res && res.ok) {
              const copy = res.clone();
              caches.open(CACHE_NAME)
                .then((c) => Promise.all([
                  c.put(url.pathname === '/' ? '/index.html' : url.pathname, copy),
                  url.search ? c.delete(req) : Promise.resolve()
                ])).catch(() => {});
            }
            return res;
          })
          .catch(() => cached);
        return cached || net;
      })
    );
  }
});
