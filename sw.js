// Hive service worker: lets Hive install as an app and open offline.
// Network first (so updates show right away), cached copy when offline.
const CACHE = 'hive-v18';
const SHELL = ['./', 'index.html', 'styles.css', 'config.js', 'js/app.js', 'js/store.js', 'js/util.js', 'js/ui.js', 'js/editor.js', 'js/database.js',
  'js/meetings.js', 'js/importer.js', 'js/files.js', 'js/comments.js', 'js/templates.js', 'js/calsync.js', 'js/ai.js', 'js/formula.js', 'js/crm.js', 'js/account.js', 'js/appui.js', 'js/crmviews.js', 'vendor/supabase.js', 'assets/logo.svg', 'manifest.webmanifest'];

self.addEventListener('install', (e) => { e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).catch(() => {})); self.skipWaiting(); });
self.addEventListener('activate', (e) => { e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k !== CACHE).map((k) => caches.delete(k))))); self.clients.claim(); });
self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin) return; // Supabase, Cloudflare etc. go straight to the network
  e.respondWith(fetch(e.request).then((res) => {
    if (res.ok) { const copy = res.clone(); caches.open(CACHE).then((c) => c.put(e.request, copy)); }
    return res;
  }).catch(() => caches.match(e.request, { ignoreSearch: true }).then((r) => r || caches.match('index.html'))));
});
