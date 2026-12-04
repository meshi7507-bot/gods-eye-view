// Service worker for the installed flight game. It keeps the game's own files
// (page, scripts, styles, models, icons) so the app opens fast and survives a
// weak connection. Map tiles and live data always come from the network.
const CACHE = 'flight-v1';
const OWN =
  /\/(assets|models|flight-icons)\/|\/flight\.html$|\/flight\.webmanifest$/;

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) =>
  e.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys.filter((k) => k !== CACHE).map((k) => caches.delete(k)),
        ),
      )
      .then(() => self.clients.claim()),
  ),
);

self.addEventListener('fetch', (e) => {
  const req = e.request;
  const url = new URL(req.url);
  if (
    req.method !== 'GET' ||
    url.origin !== location.origin ||
    !OWN.test(url.pathname)
  )
    return;
  if (req.mode === 'navigate') {
    // The page: newest from the network, the saved copy when offline.
    e.respondWith(
      fetch(req)
        .then((res) => {
          const copy = res.clone();
          caches.open(CACHE).then((c) => c.put(req, copy));
          return res;
        })
        .catch(() => caches.match(req)),
    );
    return;
  }
  // Hashed build files and models: the saved copy first.
  e.respondWith(
    caches.match(req).then(
      (hit) =>
        hit ||
        fetch(req).then((res) => {
          if (res.ok) {
            const copy = res.clone();
            caches.open(CACHE).then((c) => c.put(req, copy));
          }
          return res;
        }),
    ),
  );
});
