// Hive moved to https://hive.arsaflex.com. This version removes the old site's offline copy and itself.
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys()
    .then((ks) => Promise.all(ks.filter((k) => k.startsWith('hive-')).map((k) => caches.delete(k)))) // other sites share this address
    .then(() => self.registration.unregister()));
});
