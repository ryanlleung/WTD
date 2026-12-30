// A 4K screen (Ryan, 30 Dec: "really slow on my desktop"): the flat map's ground is a picture moved with the map, not drawn again for each
// step; where pictures keep coming late the maps are drawn with fewer points, and stay so; never where they are quick, nor on a phone. Synthetic flight.
//   node tests/offline/big_screen.js [http://127.0.0.1:8765]   (prints PASS/FAIL lines)
const { chromium } = require("playwright");
const BASE = process.argv[2] || "http://127.0.0.1:8765", NOW = Date.parse("2030-01-15T07:00:00Z"), sleep = ms => new Promise(r => setTimeout(r, ms));
let bad = 0; const check = (ok, what, extra) => { console.log((ok ? "PASS " : "FAIL ") + what + (ok ? "" : "  " + JSON.stringify(extra))); if (!ok) bad++; };
const WF = { name: "TST123", from: { code: "KIX", icao: "RJBB", name: "Osaka", lat: 34.434, lon: 135.233, tz: "Asia/Tokyo" }, to: { code: "HKG", icao: "VHHH", name: "Hong Kong", lat: 22.309, lon: 113.915, tz: "Asia/Hong_Kong" }, depMs: NOW + 2 * 3600e3, dur: 240, cruise: 370, follow: false, src: "public" };
(async () => {
  const browser = await chromium.launch({ args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"] }), errs = [];
  // software graphics at 4K can hold the page up for 10 to 45 s after a drag on GitHub's machine, in the version before this one as well (30 Dec)
  const up = p => p.waitForSelector("#stage", { state: "visible", timeout: 120000 }).catch(async e => { console.log("no map after 120 s; still waiting for", [...p.asked], await p.evaluate(() => document.querySelector("main").className + " " + document.body.innerText.slice(0, 300))); throw e; });
  const open = async (width, height, dpr) => {
    const ctx = await browser.newContext({ reducedMotion: "reduce", viewport: { width, height }, deviceScaleFactor: dpr, serviceWorkers: "block" }); await ctx.clock.setFixedTime(NOW); await ctx.route("https://**", r => r.abort());
    const p = await ctx.newPage(); p.on("pageerror", e => errs.push(String(e))); p.asked = new Set(); p.on("request", r => p.asked.add(r.url())); for (const k of ["requestfinished", "requestfailed"]) p.on(k, r => p.asked.delete(r.url()));
    // the time a picture's turn comes is made up, so the check doesn't hang on how fast this machine is; ground: how often the land's shape is filled
    await p.addInitScript(w => { localStorage.setItem("wtd:wf", w); window.STEP = 16; window.GROUND = 0; let t = 1000; const raf = window.requestAnimationFrame.bind(window), C = CanvasRenderingContext2D.prototype, fill = C.fill;
      window.requestAnimationFrame = f => raf(() => f(t)); (function tick() { raf(() => { t += window.STEP; tick(); }); })();
      C.fill = function (...a) { if (a[0] instanceof Path2D && a[1] === "evenodd") window.GROUND++; return fill.apply(this, a); }; }, JSON.stringify(WF));
    await p.goto(BASE + "/WTD/"); await up(p); await p.click('[data-view="flat"]'); await sleep(2500); return p;
  };
  const drag = (p, step, n = 40) => p.evaluate(async ([step, n]) => {
    const el = document.getElementById("map"), r = el.getBoundingClientRect(), x = r.left + r.width / 2, y = r.top + r.height / 2, ev = (t, x, y) => el.dispatchEvent(new PointerEvent(t, { pointerId: 1, pointerType: "mouse", isPrimary: true, button: t === "pointermove" ? -1 : 0, buttons: t === "pointerup" ? 0 : 1, clientX: x, clientY: y, bubbles: true, cancelable: true }));
    el.setPointerCapture = () => {}; window.STEP = step; ev("pointerdown", x, y); const g0 = window.GROUND; for (let i = 0; i < n; i++) { ev("pointermove", x + Math.sin(i / 5) * 60, y + (i % 7)); await new Promise(r => requestAnimationFrame(r)); } const g = window.GROUND - g0; ev("pointerup", x, y); window.STEP = 16; return g; }, [step, n]);
  const share = p => p.evaluate(() => { const c = document.getElementById("map"); return +(c.width / c.getBoundingClientRect().width).toFixed(2); });
  const p = await open(2560, 1300, 1.5); check(await share(p) === 1.5, "every point of the screen at first", await share(p));
  const g = await drag(p, 16); check(g <= 6, "dragging the map moves the ground's picture, it isn't drawn again each step", g); check(await share(p) === 1.5, "quick: it stays at every point", await share(p));
  await drag(p, 80); await sleep(300); check(await share(p) === 1, "pictures 80 ms apart: fewer points, but one a point at least", await share(p));
  await p.reload({ waitUntil: "commit", timeout: 120000 }); await up(p); await sleep(1500); check(await share(p) === 1, "and still so when the page is opened again", await share(p));
  const q = await open(412, 820, 2.625); await drag(q, 80); await sleep(300); check(Math.abs(await share(q) - 2.63) < 0.02, "a phone always has every point", await share(q));
  check(!errs.length, "no page errors", errs); await browser.close(); process.exit(bad ? 1 : 0);
})();
