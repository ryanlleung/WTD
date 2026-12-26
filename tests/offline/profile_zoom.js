// The altitude profile zoomed by hand: pinch, drag, double tap and wheel, the whole flight again with the button, the time line
// kept in view when the slider moves, and nothing changing by itself when a view is left and come back to. Synthetic only (make_fixture.py's "extra").
//   node tests/offline/profile_zoom.js [http://127.0.0.1:8765] [fixture dir] [out dir]   (prints PASS/FAIL lines)
const { chromium } = require("playwright");
const path = require("path"), fs = require("fs");
const BASE = process.argv[2] || "http://127.0.0.1:8765", DIR = process.argv[3] || "/tmp/wtd-offline", OUT = process.argv[4] || "/tmp/wtd-out";
const NOW = Date.parse("2030-01-15T07:00:00Z"), sec = NOW / 1000, sleep = ms => new Promise(r => setTimeout(r, ms));
let bad = 0; const check = (ok, what, extra) => { console.log((ok ? "PASS " : "FAIL ") + what + (ok ? "" : "  " + JSON.stringify(extra))); if (!ok) bad++; };
const WF = { name: "TST123", from: { code: "LAX", icao: "KLAX", name: "Los Angeles", lat: 33.943, lon: -118.408, tz: 2 }, to: { code: "NRT", icao: "RJAA", name: "Tokyo", lat: 35.765, lon: 140.386, tz: 230 }, depMs: NOW - 2 * 3600e3, dur: 640, cruise: 370, follow: false, src: "public" };
const SIG = { fetched: sec - 600, sigmets: [{ hazard: "TURB", qual: "SEV", base: 30000, top: 40000, from: sec - 3600, to: sec + 4 * 3600, pts: [[62, -165], [62, -140], [28, -140], [28, -165]] }] };
(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  const browser = await chromium.launch(), ctx = await browser.newContext({ viewport: { width: 412, height: 820 }, colorScheme: "dark", serviceWorkers: "block", deviceScaleFactor: 2, hasTouch: true, isMobile: true }); await ctx.clock.setFixedTime(NOW);
  const page = await ctx.newPage(), errs = []; page.on("pageerror", e => errs.push(String(e)));
  await ctx.route("https://**", r => r.abort()); await ctx.route("**/data/sigmet/latest.json", r => r.fulfill({ json: SIG }));
  await ctx.route(/\/data\/(wafs|wind)\/[^?]*/, r => { const [, d, f] = new URL(r.request().url()).pathname.match(/\/data\/(wafs|wind)\/(.*)/); r.fulfill({ path: path.join(DIR, "extra", d, f) }); });
  await page.addInitScript(`localStorage.getItem("wtd:wf") || localStorage.setItem("wtd:wf", ${JSON.stringify(JSON.stringify(WF))})`);
  await page.goto(BASE + "/WTD/"); await page.waitForSelector("#stage", { state: "visible" }); await sleep(2500);
  await page.click('nav [data-go="prof"]'); await sleep(900);
  const cdp = await ctx.newCDPSession(page), box = await page.locator("#xs").boundingBox(), touch = (type, pts) => cdp.send("Input.dispatchTouchEvent", { type, touchPoints: pts.map(([x, y], id) => ({ x: box.x + x, y: box.y + y, id })) });
  const fingers = async (from, to, n = 12) => { await touch("touchStart", from); for (let i = 1; i <= n; i++) { await touch("touchMove", from.map((p, j) => p.map((v, k) => v + (to[j][k] - v) * i / n))); await sleep(16); } await touch("touchEnd", []); };
  const pic = () => page.evaluate(() => document.getElementById("xs").toDataURL()), shot = n => page.screenshot({ path: `${OUT}/${n}.png` });
  const diff = (a, b) => page.evaluate(async ([a, b]) => { const px = async u => { const i = new Image(); i.src = u; await i.decode(); const c = document.createElement("canvas"); c.width = i.width; c.height = i.height; const g = c.getContext("2d"); g.drawImage(i, 0, 0); return g.getImageData(0, 0, c.width, c.height).data; };
    const p = await px(a), q = await px(b); let n = 0; for (let i = 0; i < p.length; i += 4) if (Math.abs(p[i] - q[i]) + Math.abs(p[i + 1] - q[i + 1]) + Math.abs(p[i + 2] - q[i + 2]) > 60) n++; return n / (p.length / 4); }, [a, b]);
  const line = () => page.evaluate(() => { const e = document.getElementById("xsT"), r = e.getBoundingClientRect(); return e.hidden ? null : r.left + 1; });
  const slide = f => page.$eval("#mapT", (e, f) => { e.value = 1000 * f; e.dispatchEvent(new Event("input", { bubbles: true })); }, f), h = box.height;
  const whole = await pic(); await shot("whole"); check(!await page.locator("#xsFit").isVisible(), "the whole flight at first, no button");
  await fingers([[200, 200]], [[80, 120]]); await sleep(300); check(await pic() === whole, "a drag of the whole chart moves nothing");

  await slide(.5); await sleep(200); const x0 = await line();
  await fingers([[166, 150], [246, 150]], [[86, 150], [326, 150]]); await sleep(500); const x1 = await line();   // three times closer about the middle
  check(Math.abs(x0 - 206) < 2 && Math.abs(x1 - 206) < 6 && await page.locator("#xsFit").isVisible(), "a pinch zooms about the fingers", [x0, x1]); await shot("pinched");
  await fingers([[200, 150]], [[260, 150]]); await sleep(500); const x2 = await line(); check(Math.abs(x2 - x1 - 60) < 12, "a drag moves it with the finger", [x1, x2]);
  const here = await pic(); await fingers([[200, 150]], [[100, 190]]); await sleep(400); await fingers([[100, 190]], [[200, 150]]); await sleep(500);
  const back = await diff(here, await pic()); check(back < .002, "there and back gives the same picture", back);
  for (const f of [.02, .3, .55, .98]) { await slide(f); await sleep(250); const x = await line(); check(x != null && x > 30 && x < 382, `the slider at ${f}: its line is in view`, x); if (f === .02 || f === .98) { await sleep(300); await shot("at" + f); } }
  await page.click("#xsFit"); await page.click("#mapNow"); await sleep(400); check(await diff(whole, await pic()) === 0 && !await page.locator("#xsFit").isVisible(), "the button shows the whole flight again");

  await page.touchscreen.tap(box.x + 200, box.y + 150); await page.touchscreen.tap(box.x + 200, box.y + 150); await sleep(500); check(await page.locator("#xsFit").isVisible(), "a double tap zooms in");
  await page.mouse.move(box.x + 200, box.y + 120); for (let i = 0; i < 12; i++) await page.mouse.wheel(0, -300); await sleep(700); await shot("deep");
  for (let i = 0; i < 30; i++) await page.mouse.wheel(0, 300); await sleep(500); check(!await page.locator("#xsFit").isVisible() && await diff(whole, await pic()) === 0, "zoomed all the way out it is the whole flight");
  if (process.env.TIME) { await cdp.send("Emulation.setCPUThrottlingRate", { rate: 4 }); const cost = async (n, f) => { await cdp.send("Performance.enable"); const m = async () => Object.fromEntries((await cdp.send("Performance.getMetrics")).metrics.map(x => [x.name, x.value])), a = await m(); await f(); const b = await m(); console.log(n, "script ms", Math.round((b.ScriptDuration - a.ScriptDuration) * 1000)); };
    await cost("pinch, 40 steps", () => fingers([[166, 150], [246, 150]], [[86, 150], [326, 150]], 40)); await cost("settling", () => sleep(1500)); await cost("drag, 40 steps", () => fingers([[200, 150]], [[230, 170]], 40)); }
  check(!errs.length, "no page errors", errs);
  await browser.close(); process.exit(bad ? 1 : 0);
})();
