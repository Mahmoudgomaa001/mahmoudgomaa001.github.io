/* RLS Uploader â€” Service Worker
 * 1) Receives files shared from Android (WhatsApp / Files app) via Web Share Target
 * 2) Keeps an offline app shell for the PWA
 * Note: it NEVER touches cross-origin requests (Google Apps Script / Drive),
 *       so uploads are always handled by the page itself.
 */

const SHARE_DB_NAME = 'watodrive-share-db';   // same DB as previous version -> pending shares survive updates
const SHARE_STORE   = 'pending-files';
const CACHE_NAME    = 'rls-pwa-shell-v55';

/* v1.1: OneSignal web-push handler lives INSIDE our service worker (one worker
 * for the whole origin scope). IMPORTANT: this must be OneSignalSDK.sw.js
 * (the service-worker build) â€” OneSignalSDK.page.js is the main-thread SDK
 * and does nothing inside a worker. Wrapped in try/catch so the offline
 * shell still installs if the OneSignal CDN is unreachable. */
try { importScripts('https://cdn.onesignal.com/sdks/web/v16/OneSignalSDK.sw.js'); }
catch (e) { /* offline or CDN blocked â€” push handlers just won't register */ }

const SHELL_ASSETS = [
  '/',
  '/index.html',
  '/app.js',
  '/qr.js',
  '/manifest.json',
  '/icon-192.png',
  '/icon-512.png',
  '/icon.svg',
  /* v1.5: the legal pages â€” cached so the privacy policy / terms are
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


/* â”€â”€â”€â”€â”€â”€â”€â”€â”€ v1.6.0 â€” RELIABLE REMINDER ENGINE (service-worker side) â”€â”€â”€â”€â”€â”€â”€â”€â”€
 * A web app has no real alarm clock, so the worker keeps its OWN copy of the
 * upcoming reminders in IndexedDB and fires anything that is due the moment
 * it gets a chance to run: a push from the school server, a periodic
 * background sync, the app opening, or a notification tap. Nothing here
 * needs internet. Every event is written to a small log the page merges
 * into Settings â†’ Diagnostics. */
const STATE_DB = 'rls-sw-state';
function stateDB() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(STATE_DB, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains('kv'))  db.createObjectStore('kv');
      if (!db.objectStoreNames.contains('log')) db.createObjectStore('log', { autoIncrement: true });
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}
async function kvGet(key) {
  try {
    const db = await stateDB();
    return await new Promise((res) => {
      const r = db.transaction('kv').objectStore('kv').get(key);
      r.onsuccess = () => res(r.result); r.onerror = () => res(undefined);
    });
  } catch (e) { return undefined; }
}
async function kvSet(key, val) {
  try {
    const db = await stateDB();
    await new Promise((res) => {
      const tx = db.transaction('kv', 'readwrite');
      tx.objectStore('kv').put(val, key);
      tx.oncomplete = res; tx.onerror = res; tx.onabort = res;
    });
  } catch (e) {}
}
async function swLog(kind, msg) {
  try {
    const db = await stateDB();
    await new Promise((res) => {
      const tx = db.transaction('log', 'readwrite');
      const st = tx.objectStore('log');
      st.add({ ts: Date.now(), k: kind, m: 'sw: ' + String(msg).slice(0, 240) });
      /* keep the worker log tiny â€” the page drains it on every open */
      const c = st.count();
      c.onsuccess = () => { if (c.result > 80) { const cur = st.openCursor(); cur.onsuccess = () => { if (cur.result) cur.result.delete(); }; } };
      tx.oncomplete = res; tx.onerror = res; tx.onabort = res;
    });
  } catch (e) {}
}
/* page â†’ worker: the list of upcoming reminders [{ts,title,body,late}] */
async function swCheckDue(why) {
  const list = (await kvGet('rem')) || [];
  const shown = (await kvGet('shown')) || [];
  const now = Date.now();
  const due = list.filter((r) => r && r.ts <= now && r.ts >= now - 30 * 60000 && shown.indexOf(r.ts) === -1);
  if (!due.length) return 0;
  /* v1.8.0: EVERY due class gets its OWN notification â€” a teacher with 3
   * classes sees 3 notifications, one per class, never merged into one. */
  for (const r of due.slice(0, 6)) {
    try {
      const opts = {
        body: (now - r.ts > 90000 && r.late ? r.late + ' â€” ' : '') + (r.body || ''),
        tag: 'rls-class-' + r.ts,
        renotify: false,
        requireInteraction: false,
        icon: '/icon-192.png',
        badge: '/icon-192.png',
        vibrate: [280, 120, 280],
        data: { phone: r.phone || '', tag: 'rls-class-' + r.ts }
      };
      if (r.phone) {
        opts.actions = [
          { action: 'call', title: 'ًں“‍ Call' },
          { action: 'copy', title: 'â§‰ Copy' }
        ];
      }
      await self.registration.showNotification(r.title || 'Class reminder', opts);
      await swLog('info', 'reminder shown by worker (' + why + ') ts=' + r.ts + ' late=' + Math.round((now - r.ts) / 1000) + 's');
    } catch (e) { await swLog('err', 'showNotification failed: ' + (e && e.message)); }
  }
  due.forEach((d) => shown.push(d.ts));
  await kvSet('shown', shown.slice(-100));
  return due.length;
}
self.addEventListener('message', (event) => {
  const d = event.data || {};
  if (d.type === 'rem-sync') {
    event.waitUntil((async () => {
      /* keep entries that are already due but not yet shown, so a worker
       * wake-up can still catch them; drop everything else that is old */
      const prev = (await kvGet('rem')) || [];
      const now = Date.now();
      const keep = prev.filter((r) => r && r.ts <= now && r.ts >= now - 30 * 60000);
      const next = (d.list || []).concat(keep.filter((k) => !(d.list || []).some((n) => n.ts === k.ts)));
      await kvSet('rem', next);
      await swLog('info', 'timetable synced: ' + (d.list || []).length + ' upcoming reminder(s)');
      await swCheckDue('sync');
    })());
  } else if (d.type === 'rem-shown') {
    event.waitUntil((async () => {
      const shown = (await kvGet('shown')) || [];
      if (shown.indexOf(d.ts) === -1) shown.push(d.ts);
      await kvSet('shown', shown.slice(-100));
    })());
  }
});
/* wake-ups: any of these gives the worker a moment to run */
self.addEventListener('periodicsync', (event) => {
  if (event.tag === 'rls-reminders') event.waitUntil(swLog('info', 'periodic sync wake-up').then(() => swCheckDue('periodicsync')));
});
self.addEventListener('push', (event) => {
  /* OneSignal's own push handler runs too â€” this only adds the due-check */
  event.waitUntil(swCheckDue('push'));
});
self.addEventListener('activate', (event) => { event.waitUntil(swLog('info', 'service worker activated (' + CACHE_NAME + ')')); });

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

/* v1.5.2: OUR notifications â€” offline class reminders (tag "rls-class-*")
 * and the Settings self-test (tag "rls-test").
 * v1.8.0: reminders that carry a phone number get CALL and COPY buttons â€”
 *   â€¢ Call  â†’ opens the phone dialer (tel:) â€” Android fires it directly,
 *     iPhone falls back to opening the app which forwards to tel:;
 *   â€¢ Copy  â†’ the number lands on the clipboard (via the open app, or a
 *     tiny deep-link /#copy=<number> when no window was open);
 *   â€¢ plain tap â†’ open/focus the app, as before.
 * OneSignal's imported SDK handles its own push notifications and ignores
 * ours, and we ignore its: early-return on any tag that is not one of ours. */
self.addEventListener('notificationclick', (event) => {
  const tag = String((event.notification && event.notification.tag) || '');
  if (tag.indexOf('rls-class-') !== 0 && tag.indexOf('rls-test') !== 0) return;
  const notif = event.notification;
  const data = (notif && notif.data) || {};
  const phone = String(data.phone || '').trim();
  const action = String(event.action || '');
  notif.close();
  event.waitUntil((async () => {
    /* CALL â†’ dialer (the one tap the school asked for) */
    if (action === 'call' && phone) {
      await swLog('info', 'notification action CALL ' + phone);
      try { await self.clients.openWindow('tel:' + phone); } catch (eT) {}
      return;
    }
    /* COPY â†’ clipboard through the open app; deep-link when none exists */
    if (action === 'copy' && phone) {
      await swLog('info', 'notification action COPY ' + phone);
      const all = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
      for (const c of all) {
        try {
          if (new URL(c.url).origin === self.location.origin) {
            c.postMessage({ type: 'copy-phone', phone: phone });
            await c.focus();
            return;
          }
        } catch (eU) {}
      }
      try { await self.clients.openWindow('/#copy=' + encodeURIComponent(phone)); } catch (eO) {}
      return;
    }
    /* plain tap â€” tel: numbers in the body are still long-press-copyable */
    await swLog('info', 'notification tapped (' + tag + ')');
    if (action === '' && phone && /Android/i.test(navigator.userAgent || '')) {
      /* nothing extra â€” tapping opens the app where the number is visible */
    }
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

  // â”€â”€ Share target: POST / (manifest v2.9, PairDrop-style) or POST /share-receiver
  //    (kept for PWAs installed with the previous manifest) â”€â”€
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

  // â”€â”€ Navigations: network first, offline fallback to cached shell â”€â”€
  if (req.mode === 'navigate') {
    event.waitUntil(swCheckDue('open'));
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

  // â”€â”€ Static assets: stale-while-revalidate â”€â”€
  // ignoreSearch: the page requests "/app.js?v=32" but the cache stores
  // "/app.js" â€” without it the app shell could never load app.js offline.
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

