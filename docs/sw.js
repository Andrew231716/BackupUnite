"use strict";

// Bump together with APP_VERSION in js/app.js.
const CACHE_NAME = "backup-unite-2026-12-18a";
const APP_SHELL = [
  "./",
  "./index.html",
  "./styles.css",
  "./manifest.json",
  "./icon.svg",
  "./icon-192.png",
  "./icon-512.png",
  "./apple-touch-icon.png",
  "./js/theme-init.js",
  "./js/storage.js",
  "./js/app.js",
  "./js/merge-worker.js",
  "./js/sqlite.js",
  "./js/archive.js",
  "./js/merge-engine.js",
  "./vendor/jszip.min.js",
  "./vendor/sql-wasm.js",
  "./vendor/sql-wasm.wasm"
];

self.addEventListener("install", function (event) {
  event.waitUntil(
    caches.open(CACHE_NAME)
      .then(function (cache) { return cache.addAll(APP_SHELL); })
      .then(function () { return self.skipWaiting(); })
  );
});

self.addEventListener("activate", function (event) {
  event.waitUntil(
    caches.keys()
      .then(function (names) {
        return Promise.all(names.map(function (name) {
          return name === CACHE_NAME ? null : caches.delete(name);
        }));
      })
      .then(function () { return self.clients.claim(); })
  );
});

self.addEventListener("fetch", function (event) {
  const request = event.request;
  if (request.method !== "GET") return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  // Test fixtures and the self-test page are never part of the offline app.
  if (url.pathname.indexOf("/fixtures/") !== -1 || url.pathname.endsWith("/self-test.html")) return;

  // Network first: a new release is seen immediately when online, while the
  // last working copy remains available offline. IndexedDB data is untouched.
  event.respondWith(
    fetch(request)
      .then(function (response) {
        if (response && response.ok) {
          const copy = response.clone();
          caches.open(CACHE_NAME).then(function (cache) { return cache.put(request, copy); });
        }
        return response;
      })
      .catch(function () {
        return caches.match(request, { ignoreSearch: true }).then(function (cached) {
          if (cached) return cached;
          if (request.mode === "navigate") return caches.match("./index.html");
          throw new Error("Offline e file non presente nella copia locale.");
        });
      })
  );
});
