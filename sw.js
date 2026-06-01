const APP_VERSION = new URL(self.location.href).searchParams.get("v") || "0";
const CACHE_NAME = `antigravity-v${APP_VERSION}`;
const ASSETS = [
  "./",
  "./index.html",
  "./app.css",
  "./app.js",
  "./engine.js",
  "./compliance.js",
  "./manifest.json",
  "./assets/PWH_mark_full.jpg"
];

// Install Service Worker and Cache Assets
self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => {
      return cache.addAll(ASSETS);
    })
  );
  self.skipWaiting();
});

// Activate Service Worker and Clean Up Old Caches
self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys().then((keys) => {
      return Promise.all(
        keys.map((key) => {
          if (key !== CACHE_NAME) {
            return caches.delete(key);
          }
        })
      );
    })
  );
  self.clients.claim();
});

// Fetch Interceptor: Cache First, Fallback to Network
self.addEventListener("fetch", (event) => {
  event.respondWith(
    caches.match(event.request).then((cachedResponse) => {
      if (cachedResponse) {
        return cachedResponse;
      }
      return fetch(event.request).then((response) => {
        // Cache new dynamic resources if needed, otherwise just return response
        return response;
      });
    })
  );
});
