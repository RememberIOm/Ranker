declare const version: string;
declare const files: string[];
declare const self: ServiceWorkerGlobalScope;
const assets = new Set(files);

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches
      .open(version)
      .then((cache) => cache.addAll(files.map((file) => new Request(file, { cache: "reload" })))),
  );
});
self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      for (const key of await caches.keys())
        if (key.startsWith("ranker-") && key !== version) await caches.delete(key);
      await self.clients.claim();
    })(),
  );
});
self.addEventListener("fetch", (event) => {
  const url = new URL(event.request.url);
  const path = url.pathname === "/" ? "/index.html" : url.pathname;
  if (event.request.method === "GET" && url.origin === self.location.origin && assets.has(path)) {
    event.respondWith(
      caches.open(version).then(async (cache) => (await cache.match(path)) ?? fetch(event.request)),
    );
  }
});
