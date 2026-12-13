// Keeps the page, the last forecast and the coastline file available offline.
// The page itself and the data are kept apart, so a new version of the page doesn't throw the saved forecast away.
const V = 48, APP = "wtd-app-v" + V, DATA = "wtd-data";   // V: bump when the page changes; index.html loads app.js?v=V
const CORE = ["./", "./index.html", "./app.js?v=" + V, "./manifest.webmanifest", "./icon.svg"];   // kept at install, so Chrome also keeps app.js compiled

self.addEventListener("install", e => {
  e.waitUntil(caches.open(APP).then(c => c.addAll(CORE)).then(() => self.skipWaiting()));
});

// Caches from older versions of the page: their saved data is moved across before they go.
async function tidy() {
  const data = await caches.open(DATA);
  for (const k of await caches.keys()) {
    if (k === APP || k === DATA) continue;
    const old = await caches.open(k);
    for (const req of await old.keys()) {
      if (!/\/data\/|\/geo\/|cdn\.jsdelivr\.net/.test(req.url) || await data.match(req)) continue;
      const res = await old.match(req); if (res) await data.put(req, res);
    }
    await caches.delete(k);
  }
}
self.addEventListener("activate", e => { e.waitUntil(tidy().catch(() => {}).then(() => self.clients.claim())); });

// When a new list of forecast images arrives, images it no longer names are dropped.
async function prune(url, res) {
  const j = await res.json(); if (!j || !Array.isArray(j.times) || !j.times.length) return;
  const dir = url.href.slice(0, url.href.lastIndexOf("/") + 1), keep = new Set(j.times.map(t => dir + t.file));
  const data = await caches.open(DATA);
  for (const req of await data.keys()) {
    const u = req.url.split("?")[0];
    if (u.startsWith(dir) && /\.(png|gz)$/.test(u) && !keep.has(u)) await data.delete(req);
  }
}
// When a new coastline tile list arrives, tiles from older builds (another ?v=) are dropped.
async function pruneLand(url, res) {
  const j = await res.json(); if (!j || !j.id) return;
  const dir = url.href.slice(0, url.href.lastIndexOf("/") + 1), data = await caches.open(DATA);
  for (const req of await data.keys()) if (req.url.startsWith(dir) && /\.json\?v=/.test(req.url) && !req.url.endsWith("?v=" + j.id)) await data.delete(req);
}
const keepCopy = (req, res, url) => {
  const copy = res.clone(), isData = url.origin !== self.location.origin || /\/(data|geo)\//.test(url.pathname);   // map files outlive page versions
  const done = caches.open(isData ? DATA : APP).then(c => c.put(req, copy));
  if (isData && /\/data\/(wafs|wind)\/index\.json$/.test(url.pathname)) { const again = res.clone(); done.then(() => prune(url, again)).catch(() => {}); }
  if (isData && /\/geo\/land\/index\.json$/.test(url.pathname)) { const again = res.clone(); done.then(() => pruneLand(url, again)).catch(() => {}); }
};

self.addEventListener("fetch", e => {
  const req = e.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  if (url.origin === self.location.origin && (/\/data\/wafs\/[^/]+\.gz$/.test(url.pathname) || (/\/(app\.js|geo\/land\/.+\.json)$/.test(url.pathname) && url.search && !/index\.json$/.test(url.pathname)))) {
    // Forecast files are named by run, app.js by version and coastline tiles by build, so they never change: from the phone when it has them.
    e.respondWith(caches.match(req).then(hit => hit || fetch(req).then(res => {
      if (res.ok) keepCopy(req, res, url);
      return res;
    })));
  } else if (url.origin === self.location.origin && (req.mode === "navigate" || /\/(index\.html)?$/.test(url.pathname))) {
    // The page itself: from the phone at once, and fetched again behind it for next time. A new version of the
    // page comes with a new sw.js, whose install takes over and makes the open page reload (see index.html).
    e.respondWith(caches.open(APP).then(async c => {
      const hit = await c.match(req, { ignoreSearch: true }) || await c.match("./index.html");
      const net = fetch(req).then(res => { if (res.ok) c.put(req, res.clone()).catch(() => {}); return res; });
      if (hit) { e.waitUntil(net.catch(() => {})); return hit; }
      return net.catch(() => Response.error());
    }));
  } else if (url.origin === self.location.origin) {
    // Network first so new forecasts arrive; fall back to the cache in the air.
    e.respondWith(fetch(req).then(res => {
      if (res.ok) keepCopy(req, res, url);
      return res;
    }).catch(() => caches.match(req, { ignoreSearch: true })
      .then(hit => hit || (req.mode === "navigate" ? caches.match("./index.html") : Response.error()))));
  } else if (url.hostname === "cdn.jsdelivr.net") {
    e.respondWith(caches.match(req).then(hit => hit || fetch(req).then(res => {
      if (res.ok) keepCopy(req, res, url);
      return res;
    })));
  }
});
