// End to end: the accuracy score in Setup (data/accuracy/index.json, tools/accuracy.py). Synthetic counts, LHR-FRA.
//   node tests/offline/accuracy.js [http://127.0.0.1:8765] [fixture dir] [out dir]   (prints PASS/FAIL lines)
const { chromium } = require("playwright"), fs = require("fs"), path = require("path");
const BASE = process.argv[2] || "http://127.0.0.1:8765", DIR = process.argv[3] || "/tmp/wtd-offline", OUT = process.argv[4];
const T0 = Date.parse("2030-01-15T07:00:00Z"), dir = path.join(DIR, "WTD", "data", "accuracy"), file = path.join(dir, "index.json");
let bad = 0; const check = (ok, what, extra) => { console.log((ok ? "PASS " : "FAIL ") + what + (ok ? "" : "  " + JSON.stringify(extra))); if (!ok) bad++; };
const none = [[0, 0, 0, 0], [0, 0, 0, 0], [0, 0, 0, 0], [0, 0, 0, 0]], route = [[9, 1, 0, 0], [2, 5, 3, 0], [10, 20, 60, 0], [0, 0, 8, 2]];
const doc = { from: "2029-12-17", to: "2030-01-13", days: 28, reports: 61234, tied: 120, flights: 1034, point: [[50, 30, 20, 0], [10, 40, 50, 0], [5, 20, 74, 1], [0, 0, 3, 7]], route };
(async () => {
  const browser = await chromium.launch(), f = (code, icao, name, lat, lon) => ({ code, icao, name, lat, lon, tz: 0 });
  const wf = JSON.stringify({ name: "", from: f("LHR", "EGLL", "London", 51.471, -0.462), to: f("FRA", "EDDF", "Frankfurt", 50.033, 8.571), depMs: T0 + 7200e3, dur: 80, cruise: 370, follow: true });
  const open = async width => {
    const ctx = await browser.newContext({ viewport: { width, height: 760 }, serviceWorkers: "block", locale: "en-GB" }), page = await ctx.newPage(), errors = []; await ctx.clock.setFixedTime(T0); page.on("pageerror", e => errors.push(String(e)));
    await page.addInitScript(w => localStorage.setItem("wtd:wf", w), wf); await page.goto(BASE + "/WTD/"); await page.waitForSelector("#stage", { state: "visible" }); await page.click('nav [data-go="set"]'); await page.waitForTimeout(800);
    const see = await page.evaluate(() => ({ hidden: document.getElementById("accBox").hidden, text: document.getElementById("accBox").innerText, pct: [...document.querySelectorAll(".acr b")].map(b => b.textContent), said: [...document.querySelectorAll(".acr")].map(r => r.getAttribute("aria-label")), wide: document.documentElement.scrollWidth - innerWidth, line: document.querySelector("#accBox .row") && document.querySelector("#accBox .row").offsetHeight }));
    if (OUT) { fs.mkdirSync(OUT, { recursive: true }); await page.screenshot({ path: `${OUT}/accuracy_${width}.png` }); } await ctx.close(); return { ...see, errors };
  };
  fs.rmSync(file, { force: true }); let r = await open(412);
  check(r.hidden && !r.errors.length, "without a score nothing shows", r);
  fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(file, JSON.stringify(doc)); r = await open(360);
  check(!r.hidden && r.pct.join() === "50%,40%,77%", "smooth, light, and moderate or worse, each with the share the forecast had the same", r);
  check(/61,234 reports, 17 Dec–13 Jan/.test(r.text) && /1,034 flights: 70% of moderate/.test(r.text), "how many reports and when, and the score at takeoff", r.text);
  check(r.said[2] === "Pilots said moderate+: WTD showed smooth 5%, light 18%, moderate 70%, severe 7%", "each bar is read out", r.said);
  check(r.wide <= 0 && r.line < 30 && !r.errors.length, "fits 360 px", r);
  fs.writeFileSync(file, JSON.stringify({ ...doc, to: doc.from, flights: 0, route: none })); r = await open(412);
  check(!/flights/.test(r.text) && /reports, 17 Dec$/m.test(r.text), "no flights scored yet: not mentioned; one day has one date", r.text);
  await browser.close(); console.log(bad ? `${bad} FAILED` : "all passed"); process.exit(bad ? 1 : 0);
})();
