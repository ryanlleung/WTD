// WTD on Cloudflare. The page and its data are plain files (host/publish.sh) that Cloudflare serves without running this.
// This runs for what isn't a file: the page's own address, a relay for live aircraft near an airport, and every five
// minutes a look whether NOAA has something newer than the site, which then asks GitHub for a refresh. A schedule that is
// kept, unlike GitHub's own, so no machine has to wait there for the next hour (what .github/workflows/watch.yml does).
//
// Secret GITHUB_TOKEN (this repository only, Actions: read and write): without it nothing is asked for.
const NOAA = "https://aviationweather.gov/data/products/wafs/", GH = "https://api.github.com";
const HOUR = 3600e3, READY = 4 * HOUR + 35 * 60e3;   // the earliest a NOAA run has been complete after its own time, as in tools/watch_runs.py
const FIRST = 6, LAST = 48, STEP = 3;                // forecast hours NOAA draws (WAFS_HOURS in gtg_route.py)
const LISTS_OLD = 50 * 60e3;                         // the page calls a warnings list over 2 hours old unknown
const plain = (text, status) => new Response(text, { status, headers: { "Cache-Control": "no-store" } });

export default {
  async fetch(req, env, ctx) {
    const url = new URL(req.url);
    if (req.method !== "GET" && req.method !== "HEAD") return plain("Not allowed", 405);
    if (url.pathname === "/") return env.ASSETS.fetch(new Request(new URL("/index.html", url), req));
    if (url.pathname === "/api/near") return near(req, url, ctx);
    return plain("Not found", 404);
  },
  async scheduled(event, env) { console.log(await watch(env, event.scheduledTime || Date.now())); },
};

// Aircraft within 7 nautical miles, from adsb.lol (ODbL), which sends no CORS header, so the page can't ask it itself.
// Only for the page: a request from another site is refused. The same place is asked for once in 10 seconds at most.
export async function near(req, url, ctx) {
  const from = req.headers.get("Sec-Fetch-Site"); if (from && from !== "same-origin") return plain("Not allowed", 403);
  const [la, lo] = ["lat", "lon"].map(k => /^-?\d{1,3}(\.\d{1,8})?$/.test(url.searchParams.get(k) || "") ? Number(url.searchParams.get(k)) : NaN);
  if (!(Math.abs(la) <= 90 && Math.abs(lo) <= 180)) return plain("Which place?", 400);
  const src = `https://api.adsb.lol/v2/point/${la.toFixed(2)}/${lo.toFixed(2)}/8`, store = globalThis.caches && caches.default;   // rounded, so a mile more
  const kept = store && await store.match(src); if (kept) return kept;
  let j;
  try {
    const r = await fetch(src, { headers: { "User-Agent": "wtd-relay/1" }, signal: AbortSignal.timeout(8000) });
    if (!r.ok) return plain(`adsb.lol answered ${r.status}`, 502);
    j = await r.json();
  } catch (e) { return plain("adsb.lol didn't answer", 502); }
  const ac = (j.ac || []).filter(a => a.lat != null && a.lon != null).slice(0, 200)
    .map(({ hex, lat, lon, alt_baro, gs, track, true_heading, baro_rate, geom_rate, seen_pos }) => ({ hex, lat, lon, alt_baro, gs, track, true_heading, baro_rate, geom_rate, seen_pos }));
  const res = Response.json({ src: "adsb.lol", t: Math.round(Date.now() / 1000), ac }, { headers: { "Cache-Control": "public, max-age=10" } });
  if (store) ctx.waitUntil(store.put(src, res.clone()));
  return res;
}

const runAt = s => Date.parse(s.replace(/T(\d\d)Z$/, "T$1:00:00Z"));   // "2026-12-29T18Z"
const imageOf = run => { const s = new Date(run).toISOString(), d = s.slice(0, 10).replace(/-/g, ""), h = s.slice(11, 13); return `${NOAA}${d}/${h}/${d}_${h}_F${LAST}_wafs_whole_cbhe_m.png`; };   // the last of a run to come out

// How many times of the published copy the run `noaa` could improve: from an older run, or without their storm cover; and the hours past its end.
export function lacking(index, noaa) {
  if (!index || !index.times || !index.times.length) return 1;
  let n = 0, last = 0;
  for (const t of index.times) {
    const at = Date.parse(t.utc), h = (at - noaa) / HOUR; last = Math.max(last, at);
    if (h >= FIRST && h <= LAST && h % STEP === 0 && (runAt(t.run) < noaa || !t.storms)) n++;
  }
  return n + (last < noaa + LAST * HOUR ? 1 : 0);
}

// One look. Says what it did, in a line.
export async function watch(env, now) {
  const file = async p => { try { const r = await env.ASSETS.fetch(new Request("https://site" + p)); return r.ok ? await r.json() : null; } catch (e) { return null; } };
  const [index, lists] = await Promise.all([file("/data/wafs/index.json"), file("/data/sigmet/latest.json")]);
  let run = Math.floor((now - READY) / (6 * HOUR)) * 6 * HOUR, n = 0;
  for (let k = 0; k < 2 && !n; k++, run -= 6 * HOUR) {   // the run that should be out by now, else the one before it
    const could = lacking(index, run); if (!could) break;
    const r = await fetch(imageOf(run), { method: "HEAD", signal: AbortSignal.timeout(15000) }).catch(() => null);
    if (r && r.ok) n = could;
  }
  const age = lists && lists.fetched ? now - lists.fetched * 1000 : 0;
  if (!n && age <= LISTS_OLD) return "nothing newer";
  const why = n ? `${n} times to renew` : `lists ${Math.round(age / 60e3)} min old`;
  if (!env.GITHUB_TOKEN) return why + ", no token";
  // Whoever asked last, one refresh at a time: a new one goes live a few minutes after it starts, and one that failed isn't repeated at once.
  const api = `${GH}/repos/${env.REPO}/actions/workflows/forecast.yml/`, headers = { Authorization: `Bearer ${env.GITHUB_TOKEN}`, Accept: "application/vnd.github+json", "User-Agent": "wtd-watch" };
  const r = await fetch(api + "runs?per_page=1", { headers, signal: AbortSignal.timeout(15000) }); if (!r.ok) return `${why}, GitHub answered ${r.status}`;
  const before = (await r.json()).workflow_runs[0];
  if (before) {
    const since = now - Date.parse(before.created_at), wait = n && before.conclusion === "success" ? 12 : 25;
    if (before.status !== "completed" && since < HOUR) return why + ", one is running";
    if (since < wait * 60e3) return why + ", asked a moment ago";
  }
  const ask = await fetch(api + "dispatches", { method: "POST", headers, body: JSON.stringify({ ref: "main" }), signal: AbortSignal.timeout(15000) });
  return why + (ask.ok ? ", refresh asked" : `, GitHub answered ${ask.status}`);
}
