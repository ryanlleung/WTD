// The globe's zoom: in as far as the flat map, on the place under the pointer; dragging follows the finger up north; the
// route and world buttons; its view is kept while another one is shown. Read from the hour dots it draws. Synthetic flights.
//   node tests/offline/globe_zoom.js [http://127.0.0.1:8765]   (prints PASS/FAIL lines)
const { chromium } = require("playwright");
const BASE = process.argv[2] || "http://127.0.0.1:8765", NOW = Date.parse("2030-01-15T07:00:00Z"), sleep = ms => new Promise(r => setTimeout(r, ms));
const idle = (p, id) => p.$eval(id, e => e.classList.contains("idle")), inMenu = async (p, id) => { await p.click("#ovBtn"); await p.click(id); if (await p.locator("#ovMenu").isVisible()) await p.click("#ovBtn"); };   // the map's buttons fade, they don't go; the view's own switches are in the layers menu
let bad = 0; const check = (ok, what, extra) => { console.log((ok ? "PASS " : "FAIL ") + what + (ok ? "" : "  " + JSON.stringify(extra))); if (!ok) bad++; };
const A = { LAX: { code: "LAX", icao: "KLAX", name: "Los Angeles", lat: 33.943, lon: -118.408, tz: 2 }, NRT: { code: "NRT", icao: "RJAA", name: "Tokyo", lat: 35.765, lon: 140.386, tz: 230 }, JFK: { code: "JFK", icao: "KJFK", name: "New York", lat: 40.64, lon: -73.78, tz: 2 }, KIX: { code: "KIX", icao: "RJBB", name: "Osaka", lat: 34.43, lon: 135.24, tz: 230 }, HKG: { code: "HKG", icao: "VHHH", name: "Hong Kong", lat: 22.31, lon: 113.92, tz: 230 } };
const spy = () => { const C = CanvasRenderingContext2D.prototype, S = window.SPY = { hours: [] }, wrap = (k, f) => { const o = C[k]; C[k] = function (...a) { if (this.canvas.id === "map") f(a); return o.apply(this, a); }; };
  const start = () => { S.hours = []; }; wrap("clearRect", start); if (C.reset) wrap("reset", start); wrap("arc", a => { if (a[2] === 2.5) S.hours.push([a[0], a[1]]); }); };
(async () => {
  const browser = await chromium.launch({ args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"] });
  const open = async (from, to, hours, dur) => {   // hours: how long ago it was due out
    const ctx = await browser.newContext({ reducedMotion: "reduce", viewport: { width: 412, height: 820 }, serviceWorkers: "block" }); await ctx.clock.setFixedTime(NOW); await ctx.route("https://**", r => r.abort());
    const p = await ctx.newPage(); p.errs = []; p.on("pageerror", e => p.errs.push(String(e))); await p.addInitScript(spy);
    const WF = { name: "TST123", from: A[from], to: A[to], depMs: NOW - hours * 3600e3, dur, cruise: 370, follow: false, src: "public" };
    await p.addInitScript(`localStorage.setItem("wtd:wf", ${JSON.stringify(JSON.stringify(WF))})`);
    await p.goto(BASE + "/WTD/"); await p.waitForSelector("#stage", { state: "visible", timeout: 60000 }); await sleep(1500); await p.click('[data-view="globe"]'); await sleep(500);
    await inMenu(p, "#gTilt"); await p.click("#zWorld"); await sleep(300);   // straight down, the whole globe (the tilted one: globe_tilt.js)
    p.box = await p.locator("#map").boundingBox(); return p;
  };
  const dots = p => p.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(() => r(SPY.hours)))));
  const gap = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
  const wheel = async (p, at, n, d) => { await p.mouse.move(p.box.x + at[0], p.box.y + at[1]); for (let i = 0; i < n; i++) { await p.mouse.wheel(0, d); await sleep(20); } await sleep(200); };
  const long = async () => {                 // before takeoff, so nothing is followed
    const p = await open("LAX", "NRT", -2, 640); let s = await dots(p); const i = 4, at = s[i], k = gap(s[4], s[5]);
    await wheel(p, at, 6, -100); s = await dots(p); check(gap(s[i], at) < gap(s[4], s[5]) / k /* the browser reports whole pixels, times the zoom */ && gap(s[4], s[5]) > 3 * k, "zooming in keeps the place under the pointer there", [at, s[i]]);
    const s1 = s; await wheel(p, at, 30, -100); s = await dots(p); const km = p.box.width / gap(s[i], s[i + 1]) * 880, m = gap(s[i], s[i + 1]) / gap(s1[i], s1[i + 1]);
    const still = [0, 1].map(j => (m * s1[i][j] - s[i][j]) / (m - 1));   // the point that stayed: the pointer, to the whole pixel the browser reports
    check(gap(still, at) < 1.5 && km > 25 && km < 60, `it goes in to about ${Math.round(km)} km across`, [km, at, still]);
    await p.click('[data-view="flat"]'); await sleep(300); await p.click('[data-view="globe"]'); await sleep(300); const s2 = await dots(p); check(gap(s[i], s2[i]) < 1, "another view and back: the same place and zoom", [s[i], s2[i]]);
    await p.click("#zWorld"); s = await dots(p); check(Math.abs(gap(s[4], s[5]) / k - 1) < .2 && await idle(p, "#zWorld"), "World shows the whole globe", gap(s[4], s[5]) / k); check(!p.errs.length, "no page errors", p.errs); await p.context().close();
  };
  const short = async () => {
    const p = await open("KIX", "HKG", -2, 240); const a = await dots(p); await p.click("#zFit"); const b = await dots(p), n = b.length - 1;
    check(gap(b[0], b[n]) > 3 * gap(a[0], a[n]) && b.every(q => q[0] > 0 && q[0] < p.box.width && q[1] > 60 && q[1] < p.box.height), "the route button fills the screen with a short route", [a, b]); check(await idle(p, "#zFit"), "and fades once it has"); await p.context().close();
  };
  const north = async () => {
    const p = await open("JFK", "HKG", 5, 930); let s = await dots(p); const mid = [p.box.width / 2, p.box.height / 2 + 26];
    await wheel(p, mid, 9, -100); s = await dots(p); const i = s.map((q, j) => [gap(q, mid), j]).sort((a, b) => a[0] - b[0])[0][1], q = s[i];
    await p.mouse.move(p.box.x + mid[0], p.box.y + mid[1]); await p.mouse.down(); for (let j = 1; j <= 10; j++) await p.mouse.move(p.box.x + mid[0] + 6 * j, p.box.y + mid[1]); await p.mouse.up();
    s = await dots(p); check(Math.abs(s[i][0] - q[0] - 60) < 12, "far north, the globe moves as far as the finger", [q, s[i]]); check(!p.errs.length, "far north: no page errors", p.errs); await p.context().close();
  };
  await Promise.all([long(), short(), north()]); await browser.close(); process.exit(bad ? 1 : 0);
})();
