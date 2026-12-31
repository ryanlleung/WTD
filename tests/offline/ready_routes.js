// End to end: past routes collected ahead (data/ways, tools/all_routes.py) show without asking GitHub; and leaving the page
// while something loads doesn't leave it stuck on coming back. Synthetic only: flights TST777 and TST555, LHR-FRA, GitHub mocked.
//   node tests/offline/ready_routes.js [http://127.0.0.1:8765] [fixture dir]   (prints PASS/FAIL lines)
const { chromium } = require("playwright");
const fs = require("fs"), path = require("path"), seal = require("./seal.js");
const BASE = process.argv[2] || "http://127.0.0.1:8765", DIR = process.argv[3] || "/tmp/wtd-offline";
const T0 = Date.parse("2030-01-15T07:00:00Z"), sleep = ms => new Promise(r => setTimeout(r, ms));
let bad = 0; const check = (ok, what, extra) => { console.log((ok ? "PASS " : "FAIL ") + what + (ok ? "" : "  " + JSON.stringify(extra))); if (!ok) bad++; };
const line = rows => { let s = "", last = [0, 0]; for (const r of rows) { for (let k = 0; k < 2; k++) { let d = r[k] - last[k]; d = d < 0 ? -2 * d - 1 : 2 * d; while (d >= 32) { s += String.fromCharCode((32 | d & 31) + 63); d >>= 5; } s += String.fromCharCode(d + 63); } last = r; } return s; };
const bow = up => { const p = []; for (let i = 0; i <= 20; i++) { const f = i / 20; p.push([Math.round(100 * (51.47 - 1.44 * f + up * Math.sin(Math.PI * f))), Math.round(100 * (-0.46 + 9.03 * f))]); } return line(p); };
let h = 0; for (const c of "LHRFRA") h = (h * 31 + c.charCodeAt(0)) % 1000003;
const wdir = path.join(DIR, "WTD", "data", "ways"), off = Date.parse("2030-01-14T09:20:00Z") / 1000, flat = line([[0, 0], [200, 35], [800, 35], [1000, 0]]);
fs.mkdirSync(wdir, { recursive: true });
const wfile = path.join(wdir, h % 2048 + ".json");
fs.writeFileSync(wfile, JSON.stringify({ LHRFRA: { TST777: [[off, off + 4800, "A320 X-TEST", bow(1.5), flat]], "": [[off + 9000, 0, "A320 X-TESU", bow(-1), flat]] } }));
const tdir = path.join(DIR, "WTD", "data", "tracks"), sealed = (() => { const pts = []; for (let i = 0; i <= 20; i++) pts.push([+(51.47 - 1.44 * i / 20 + Math.sin(Math.PI * i / 20)).toFixed(2), +(-0.46 + 9.03 * i / 20).toFixed(2)]);
  const f = seal(tdir, "TST555", { flight: "TST555", from: "LHR", to: "FRA", levels: [], flown: [], fetched: 1, tracks: [{ day: off * 1000, src: "adsb.lol", pts }] }), b = fs.readFileSync(f); fs.unlinkSync(f); return b; })();
const ends = { from: { code: "LHR", icao: "EGLL", name: "London", lat: 51.471, lon: -0.462, tz: 0 }, to: { code: "FRA", icao: "EDDF", name: "Frankfurt", lat: 50.033, lon: 8.571, tz: 0 } };
const cors = { "access-control-allow-origin": "*" };
(async () => {
  const browser = await chromium.launch();
  const open = async (name, git, before) => {
    const ctx = await browser.newContext({ viewport: { width: 412, height: 915 }, serviceWorkers: "block" }), asks = []; await ctx.clock.setFixedTime(T0);
    await ctx.route("https://api.github.com/**", r => { const u = r.request().url(); if (/dispatches/.test(u)) asks.push(u); return git ? git(r, u) : r.fulfill({ status: 404, json: {}, headers: cors }); });
    await ctx.addInitScript(`if (!localStorage.getItem("wtd:wf")) { localStorage.setItem("wtd:wf", ${JSON.stringify(JSON.stringify({ name, ...ends, depMs: T0 + 7200e3, dur: 80, cruise: 370, follow: true, guess: true }))}); localStorage.setItem("wtd:ghtoken", "t"); }
      window.__vis = "visible"; Object.defineProperty(document, "visibilityState", { get: () => window.__vis });`);
    if (before) await before(ctx);
    const page = await ctx.newPage(), errors = []; page.on("pageerror", e => errors.push(String(e))); await page.goto(BASE + "/WTD/");
    const d = () => page.evaluate(() => JSON.parse(localStorage.getItem("wtd:data") || "null") || {}), msg = () => page.evaluate(() => document.getElementById("qMsg").textContent);
    const until = async (f, s) => { for (let i = 0; i < s * 5; i++) { if (await f()) return true; await sleep(200); } return false; };
    const away = async min => { await page.evaluate(() => { window.__vis = "hidden"; document.dispatchEvent(new Event("visibilitychange", { bubbles: true })); }); await sleep(300); await ctx.clock.setFixedTime(T0 + min * 60000); await page.evaluate(() => { window.__vis = "visible"; document.dispatchEvent(new Event("visibilitychange", { bubbles: true })); }); };
    return { ctx, page, errors, asks, d, msg, until, away };
  };
  let o = await open("TST777"); await o.until(async () => (await o.d()).route_kind === "track", 15); let d = await o.d();
  check(d.route_kind === "track" && /as TST777 flew/.test(d.how), "the flight's own path is there at once", { k: d.route_kind, how: d.how });
  check(d.alts.length === 2 && d.flown.length === 1 && d.planes.length === 1, "with another flight's path, its times and its aircraft", { a: d.alts.length, f: d.flown, p: d.planes });
  check(!o.asks.some(u => /track\.yml/.test(u)), "GitHub isn't asked to collect it", o.asks); check(!o.errors.length, "no page errors", o.errors); await o.ctx.close();
  o = await open("TST888"); await o.until(async () => (await o.d()).route_kind === "track", 15); d = await o.d();
  check(d.route_kind === "track" && /others on this route/.test(d.how) && !d.flown.length && !o.asks.some(u => /track\.yml/.test(u)), "a number not seen lately follows the others on the route", { k: d.route_kind, how: d.how }); await o.ctx.close();

  // its own flight was heard only near the airports: follow another flight that was heard, with this one's times
  const all = fs.readFileSync(wfile), few = line([[5147, -46], [5140, -20], [5010, 830], [5003, 857]]);
  fs.writeFileSync(wfile, JSON.stringify({ LHRFRA: { TST777: [[off, off + 4800, "A320 X-TEST", few, ""]], TST778: [[off - 9000, off - 4200, "A320 X-TESU", bow(1.5), flat]] } }));
  o = await open("TST777"); await o.until(async () => (await o.d()).route_kind, 15); d = await o.d();
  check(d.route_kind === "track" && /others on this route/.test(d.how) && d.flown.length === 1 && d.flown[0][0] === off, "a flight hardly heard follows another on the route, with its own times", { k: d.route_kind, how: d.how, f: d.flown }); await o.ctx.close();
  fs.writeFileSync(wfile, all);
  // a file kept for the flight that only has another flight's path: the ones on the site join it, each once
  const kept = seal(tdir, "TST779", { flight: "TST779", from: "LHR", to: "FRA", levels: [], flown: [], fetched: 1, tracks: [{ day: (off + 9000) * 1000, src: "adsb.lol", other: true, pts: [[51.47, -0.46], [50.6, 5], [50.03, 8.57]] }] });
  o = await open("TST779"); await o.until(async () => (await o.d()).route_kind, 15); d = await o.d();
  check(d.route_kind === "track" && d.alts.length === 2, "a kept file without a path of its own gains the others heard on the route", { k: d.route_kind, a: d.alts.map(a => a.day) }); await o.ctx.close(); fs.unlinkSync(kept);

  // nobody flies the pair, but flights between airports near both ends were heard: made-up LHR-NRT flights, for LGW-HND
  const nfile = c => { let k = 0; for (const x of c) k = (k * 31 + x.charCodeAt(0)) % 1000003; return path.join(wdir, k % 2048 + ".json"); }, over = []; for (let i = 0; i <= 60; i++) over.push([Math.round(5147 - 1570 * i / 60 + 1800 * Math.sin(Math.PI * i / 60)), Math.round(-46 + 14085 * i / 60)]);
  fs.writeFileSync(nfile("LHRNRT"), JSON.stringify({ LHRNRT: { TST1: [[off, off + 45000, "B789 X-TEST", line(over), flat]] } })); fs.writeFileSync(path.join(wdir, "pairs.json"), JSON.stringify("LHRFRA9LHRNRT9SYDMEL9"));
  o = await open("TST999", null, ctx => ctx.addInitScript(() => { const w = JSON.parse(localStorage.getItem("wtd:wf")); if (w.name === "TST999" && w.to.code === "FRA") { w.from = { code: "LGW", icao: "EGKK", name: "London", lat: 51.148, lon: -0.19, tz: 0 }; w.to = { code: "HND", icao: "RJTT", name: "Tokyo", lat: 35.552, lon: 139.78, tz: 0 }; w.dur = 780; localStorage.setItem("wtd:wf", JSON.stringify(w)); } }));
  await o.until(async () => (await o.d()).route_kind, 15); d = await o.d();
  check(d.route_kind === "track" && /as flights LHR → NRT flew/.test(d.how) && !d.flown.length && !d.planes.length, "nobody on the pair: flights between airports nearby are followed, never their times or aircraft", { k: d.route_kind, how: d.how, f: d.flown, p: d.planes });
  check(d.route[0].gs && !d.route[Math.round(d.route.length / 2)].gs && Math.abs(d.route[0].lat - 51.148) < 0.01 && Math.abs(d.route.at(-1).lon - 139.78) < 0.01, "from and to this flight's own airports, where joining them is marked a guess", [d.route[0], d.route.at(-1)]);
  await o.ctx.close();

  fs.unlinkSync(wfile);                    // from here on the path is only on the branch
  const git = (r, u) => /\/contents\/tracks\//.test(u) ? r.fulfill({ body: sealed, contentType: "application/octet-stream", headers: cors }) : r.fulfill({ status: 204, headers: cors });
  let hang = true; o = await open("TST555", git, ctx => ctx.route("**/data/wafs/*.gz", r => hang ? undefined : r.continue())); await sleep(4000); hang = false; const was = (await o.d()).route_kind; await o.away(1);
  check(!was && await o.until(async () => (await o.d()).route_kind === "track", 12), "left while the forecast was loading: it loads on coming back", { was, msg: await o.msg() }); await o.ctx.close();
  await browser.close(); console.log(bad ? `${bad} FAILED` : "all passed"); process.exit(bad ? 1 : 0);
})();
