// The 3D view stands on the sphere: the shortest path between two airports is straight from above, whichever way it goes (over
// the pole, over the date line), the turbulence lies along it, and without a graphics chip it is as straight. Synthetic flights.
//   node tests/offline/flight3d.js [http://127.0.0.1:8765] [out dir]   (prints PASS/FAIL lines)
const { chromium } = require("playwright");
const BASE = process.argv[2] || "http://127.0.0.1:8765", OUT = process.argv[3] || "", NOW = Date.parse("2030-01-15T07:00:00Z"), sleep = ms => new Promise(r => setTimeout(r, ms));
let bad = 0; const check = (ok, what, extra) => { console.log((ok ? "PASS " : "FAIL ") + what + (ok ? "" : "  " + JSON.stringify(extra))); if (!ok) bad++; };
const A = { PEK: { code: "PEK", icao: "ZBAA", name: "Beijing", lat: 40.08, lon: 116.58, tz: 0 }, LHR: { code: "LHR", icao: "EGLL", name: "London", lat: 51.47, lon: -0.45, tz: 1 }, JFK: { code: "JFK", icao: "KJFK", name: "New York", lat: 40.64, lon: -73.78, tz: 2 }, HKG: { code: "HKG", icao: "VHHH", name: "Hong Kong", lat: 22.31, lon: 113.92, tz: 0 }, LAX: { code: "LAX", icao: "KLAX", name: "Los Angeles", lat: 33.943, lon: -118.408, tz: 2 }, NRT: { code: "NRT", icao: "RJAA", name: "Tokyo", lat: 35.765, lon: 140.386, tz: 0 } };
// notes the flight's track on the ground (the only line 1.5 wide) as it is drawn
const spy = () => { const C = CanvasRenderingContext2D.prototype, S = window.SPY = { track: [] }; let pts = []; const wrap = (k, f) => { const o = C[k]; C[k] = function (...a) { if (this.canvas.id === "v3") f(a, this); return o.apply(this, a); }; };
  wrap("beginPath", () => { pts = []; }); wrap("moveTo", a => pts.push(a)); wrap("lineTo", a => pts.push(a)); wrap("stroke", (a, g) => { if (g.lineWidth === 1.5) S.track = pts; });
  const g = HTMLCanvasElement.prototype.getContext; HTMLCanvasElement.prototype.getContext = function (k, o) { return /webgl/.test(k) ? window.NOGL ? null : g.call(this, k, Object.assign({}, o, { preserveDrawingBuffer: true })) : g.call(this, k, o); }; };
// how far a track strays from the straight line between its ends, as a share of its length
const bow = q => { const a = q[0], b = q[q.length - 1], n = Math.hypot(b[0] - a[0], b[1] - a[1]); return Math.max(...q.map(p => Math.abs((p[0] - a[0]) * (b[1] - a[1]) - (p[1] - a[1]) * (b[0] - a[0])))) / n / n; };
(async () => {
  if (OUT) require("fs").mkdirSync(OUT, { recursive: true });
  const browser = await chromium.launch({ args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"] });
  const run = async (from, to, dur, nogl) => {
    const what = `${from}-${to}${nogl ? " without a graphics chip" : ""}`, ctx = await browser.newContext({ reducedMotion: "reduce", viewport: { width: 412, height: 820 }, colorScheme: "dark", hasTouch: true, serviceWorkers: "block" }); await ctx.clock.setFixedTime(NOW); await ctx.route("https://**", r => r.abort());
    const p = await ctx.newPage(), errs = []; p.on("pageerror", e => errs.push(String(e))); if (nogl) await p.addInitScript("window.NOGL = 1"); await p.addInitScript(spy);
    await p.addInitScript(`localStorage.setItem("wtd:wf", ${JSON.stringify(JSON.stringify({ name: "TST123", from: A[from], to: A[to], depMs: NOW + 2 * 3600e3, dur, cruise: 370, follow: false, src: "public" }))})`);
    await p.goto(BASE + "/WTD/"); await p.waitForSelector("#stage", { state: "visible", timeout: 60000 }); await sleep(1500); await p.click('[data-view="3d"]'); await sleep(1500);
    const box = await p.locator("#v3").boundingBox(), track = () => p.evaluate(() => SPY.track), first = await track();
    check(first.length > 20 && first.every(q => q[0] > 0 && q[0] < box.width && q[1] > 0 && q[1] < box.height), what + ": the whole flight is on the screen", first);
    await p.mouse.move(box.x + 200, box.y + 200); await p.mouse.down({ button: "right" }); await p.mouse.move(box.x + 200, box.y + 380, { steps: 4 }); await p.mouse.up({ button: "right" }); await sleep(400);   // seen from above
    const top = await track(); if (OUT) await p.screenshot({ path: `${OUT}/3d-${from}-${to}${nogl ? "-flat" : ""}.png` });
    check(bow(top) < 0.02, what + ": straight from above", bow(top));
    if (from === "LAX") {                  // the forecast's rough air is drawn along the route, not beside it
      const far = await p.evaluate(({ t }) => { const c = document.getElementById("v3gl"), k = c.width / c.clientWidth, gl = c.getContext("webgl"), d = new Uint8Array(c.width * c.height * 4); gl.readPixels(0, 0, c.width, c.height, gl.RGBA, gl.UNSIGNED_BYTE, d); let n = 0, m = 0;
        for (let i = 0; i < d.length; i += 4) if (d[i] > 130 && d[i] - d[i + 2] > 60) { const x = (i / 4 % c.width) / k, y = c.clientHeight - (i / 4 / c.width | 0) / k; n++; m = Math.max(m, Math.min(...t.map(q => Math.hypot(q[0] - x, q[1] - y)))); } return [n, m]; }, { t: top });
      check(far[0] > 200 && far[1] < 25, what + ": the turbulence lies along the flight", far); }
    check(!errs.length, what + ": no page errors", errs); await ctx.close();
  };
  await Promise.all([run("PEK", "LHR", 640), run("JFK", "HKG", 930), run("LAX", "NRT", 640), run("PEK", "LHR", 640, true)]);
  await browser.close(); process.exit(bad ? 1 : 0);
})();
