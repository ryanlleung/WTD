// Keeps the page, the last forecast and the coastline file available offline.
// The page itself and the data are kept apart, so a new version of the page doesn't throw the saved forecast away.
const V = "22b275d4d5", APP = "wtd-app-v" + V, DATA = "wtd-data";   // V: set when the site is published (tools/stamp.py), also in index.html (app.js?v=…)
const CORE = ["./", "./index.html", "./app.js?v=" + V, "./manifest.webmanifest", "./icon.svg", "./b612.woff2", "./b612-bold.woff2", "./b612-mono-bold.woff2"];   // kept at install, so Chrome also keeps app.js compiled

self.addEventListener("install", e => {
  e.waitUntil(caches.open(APP).then(c => c.addAll(CORE.map(u => new Request(u, { cache: "reload" })))).then(() => self.skipWaiting()));
});

// Caches from older versions of the page: their saved data is moved across before they go. Only WTD's own
// (wtd-*): other pages on the same origin (every <user>.github.io/<repo>/ shares it) keep theirs.
async function tidy() {
  const data = await caches.open(DATA);
  for (const k of await caches.keys()) {
    if (k === APP || k === DATA || !/^wtd-/.test(k)) continue;
    const old = await caches.open(k);
    for (const req of await old.keys()) {
      if (!/\/data\/|\/geo\/|cdn\.jsdelivr\.net/.test(req.url) || await data.match(req)) continue;
      const res = await old.match(req); if (res) await data.put(req, res);
    }
    await caches.delete(k);
  }
}
self.addEventListener("activate", e => { e.waitUntil(tidy().catch(() => {}).then(() => self.clients.claim())); });

// Forecast and wind files are dropped only when the page says a list is complete: never just because a new
// list arrived, so a refresh cut off part way leaves the saved flight's files alone. The page sends
// { prune: "data/wafs/", keep: [files of the list in use], need: [files that must all be here] }; nothing is
// deleted unless every needed file is in the store.
async function prune(dir, keep, need) {
  dir = new URL(dir, self.registration.scope).href;
  const data = await caches.open(DATA), have = new Set((await data.keys()).map(r => r.url.split("?")[0]));
  if (!need.every(f => have.has(dir + f))) return false;
  const k = new Set(keep.map(f => dir + f));
  for (const req of await data.keys()) {
    const u = req.url.split("?")[0];
    if (u.startsWith(dir) && /\.(png|gz)$/.test(u) && !k.has(u)) await data.delete(req);
  }
  return true;
}
self.addEventListener("message", e => {
  const m = e.data;
  if (m && typeof m.prune === "string" && /^data\/(wafs|wind)\/$/.test(m.prune) && Array.isArray(m.keep) && m.keep.length && Array.isArray(m.need))
    e.waitUntil(prune(m.prune, m.keep, m.need).catch(() => false));
});
// When a new coastline or terrain tile list arrives, tiles from older builds (another ?v=) are dropped.
async function pruneLand(url, res) {
  const j = await res.json(); if (!j || !j.id) return;
  const dir = url.href.slice(0, url.href.lastIndexOf("/") + 1), data = await caches.open(DATA);
  for (const req of await data.keys()) if (req.url.startsWith(dir) && /\.(json|bin)\?v=/.test(req.url) && !req.url.endsWith("?v=" + j.id)) await data.delete(req);
}
const keepCopy = (req, res, url) => {
  const copy = res.clone(), isData = url.origin !== self.location.origin || /\/(data|geo)\//.test(url.pathname);   // map files outlive page versions
  const done = caches.open(isData ? DATA : APP).then(c => c.put(req, copy));
  if (isData && /\/geo\/(land|terrain|airports)\/index\.json$/.test(url.pathname)) { const again = res.clone(); done.then(() => pruneLand(url, again)).catch(() => {}); }
};

let stuck = 0;                             // when the network last failed to answer in time: for a minute after that, wait less
self.addEventListener("fetch", e => {
  const req = e.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  if (/\/sw\.js$/.test(url.pathname) || url.searchParams.has("check")) return;   // ?check: checkNew asks what the site has, never the phone's copy   // asked for to see what the site has (refreshNow, hardReload): never from the phone's copy
  if (url.origin === self.location.origin && (/\/data\/wafs\/[^/]+\.gz$|\.woff2$/.test(url.pathname) || (/\/(app\.js|geo\/land\/.+\.json|geo\/(terrain|airports)\/.+\.bin)$/.test(url.pathname) && url.search && url.search !== "?v=dev" && !/index\.json$/.test(url.pathname)))) {
    // Fonts come new with each version of the page (CORE). Forecast files are named by run, app.js by version (not in a local preview, ?v=dev) and coastline and terrain tiles by build, so they never change: from the phone when it has them.
    e.respondWith(caches.match(req).then(hit => hit || fetch(req).then(res => {
      if (res.ok) keepCopy(req, res, url);
      return res;
    })));
  } else if (url.origin === self.location.origin && (req.mode === "navigate" || /\/(index\.html)?$/.test(url.pathname))) {
    // The page itself: from the phone at once, and fetched again behind it for next time. A new version of the
    // page comes with a new sw.js, whose install takes over and makes the open page reload (see index.html).
    e.respondWith(caches.open(APP).then(async c => {
      const hit = await c.match(req, { ignoreSearch: true }) || await c.match("./index.html");
      const net = fetch(req.url, { cache: "no-cache", credentials: "same-origin" }).then(res => { if (res.ok) c.put(req, res.clone()).catch(() => {}); return res; });
      if (hit) { e.waitUntil(net.catch(() => {})); return hit; }
      return net.catch(() => Response.error());
    }));
  } else if (url.origin === self.location.origin) {
    // Network first so new forecasts arrive; the phone's copy in the air, when the site has trouble (5xx), or when the
    // connection is there but nothing comes back (weak Wi-Fi on board): then after 4 s (1 s while it lasts), and a late answer is
    // kept for next time. With no copy it waits five times as long before saying so.
    const saved = () => caches.match(req, { ignoreSearch: true });
    const net = fetch(req).then(res => { stuck = 0; if (res.ok) keepCopy(req, res, url); return res; });
    e.waitUntil(net.catch(() => {}));
    const wait = Date.now() - stuck < 60000 ? 1000 : 4000, late = ms => new Promise(r => setTimeout(() => r("late"), ms));
    e.respondWith(Promise.race([net.catch(() => null), late(wait)]).then(async res => {
      if (res === "late") { stuck = Date.now(); res = null; }
      if (res && res.status < 500) return res;
      return await saved() || res || Promise.race([net.catch(() => "late"), late(4 * wait)]).then(r => r === "late" ? Response.error() : r);
    }));
  } else if (url.hostname === "cdn.jsdelivr.net") {
    e.respondWith(caches.match(req).then(hit => hit || fetch(req).then(res => {
      if (res.ok) keepCopy(req, res, url);
      return res;
    })));
  }
});
