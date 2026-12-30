// End to end: the accuracy score in Setup (data/accuracy/index.json, tools/accuracy.py). Synthetic counts, LHR-FRA.
//   node tests/offline/accuracy.js [http://127.0.0.1:8765] [fixture dir] [out dir]   (prints PASS/FAIL lines)
const { chromium } = require("playwright"), fs = require("fs"), path = require("path");
const BASE = process.argv[2] || "http://127.0.0.1:8765", DIR = process.argv[3] || "/tmp/wtd-offline", OUT = process.argv[4];
const T0 = Date.parse("2030-01-15T07:00:00Z"), dir = path.join(DIR, "WTD", "data", "accuracy"), file = path.join(dir, "index.json");
let bad = 0; const check = (ok, what, extra) => { console.log((ok ? "PASS " : "FAIL ") + what + (ok ? "" : "  " + JSON.stringify(extra))); if (!ok) bad++; };
const route = [[9, 1, 0, 0], [2, 5, 3, 0], [10, 20, 60, 0], [0, 0, 8, 2]];
const doc = { from: "2029-12-17", to: "2030-01-13", days: 28, reports: 61234, tied: 120, flights: 1034, point: [[50, 30, 20, 0], [10, 40, 50, 0], [5, 20, 74, 1], [0, 0, 3, 7]], route };
(async () => {
  const browser = await chromium.launch(), f = (code, icao, name, lat, lon) => ({ code, icao, name, lat, lon, tz: 0 });
  const wf = JSON.stringify({ name: "", from: f("LHR", "EGLL", "London", 51.471, -0.462), to: f("FRA", "EDDF", "Frankfurt", 50.033, 8.571), depMs: T0 + 7200e3, dur: 80, cruise: 370, follow: true });
  const open = async width => {
    const ctx = await browser.newContext({ viewport: { width, height: 760 }, serviceWorkers: "block", locale: "en-GB" }), page = await ctx.newPage(), errors = []; await ctx.clock.setFixedTime(T0); page.on("pageerror", e => errors.push(String(e)));
    await page.addInitScript(w => localStorage.setItem("wtd:wf", w), wf); await page.goto(BASE + "/WTD/"); await page.waitForSelector("#stage", { state: "visible" }); await page.click('nav [data-go="set"]'); await page.waitForTimeout(800);
    const see = await page.evaluate(() => ({ hidden: document.getElementById("accBox").hidden, text: document.getElementById("accBox").innerText, rows: [...document.querySelectorAll(".acr")].map(r => [...r.children].map(e => e.textContent).filter(Boolean).join(": ")), high: Math.max(0, ...[...document.querySelectorAll(".acr")].map(r => r.offsetHeight)), wide: document.documentElement.scrollWidth - innerWidth, line: document.querySelector("#accBox .row") && document.querySelector("#accBox .row").offsetHeight }));
    if (OUT) { fs.mkdirSync(OUT, { recursive: true }); await page.screenshot({ path: `${OUT}/accuracy_${width}.png` }); } await ctx.close(); return { ...see, errors };
  };
  fs.rmSync(file, { force: true }); let r = await open(412);
  check(r.hidden && !r.errors.length, "without a score nothing shows", r);
  fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(file, JSON.stringify(doc)); r = await open(360);
  check(!r.hidden && r.rows.join() === "Real bumps we forecast: 8 in 10,Smooth air we called smooth: 5 in 10", "how many in ten of the bumps and of the smooth air", r.rows);
  check(/Pilot reports, 17 Dec–13 Jan/.test(r.text) && !/Often/.test(r.text), "since when; no word about too many warnings at half", r.text);
  check(r.wide <= 0 && r.line < 30 && r.high < 32 && !r.errors.length, "fits 360 px, a line each", r);
  fs.writeFileSync(file, JSON.stringify({ ...doc, to: doc.from, point: [[4, 4, 3, 0], ...doc.point.slice(1)] })); r = await open(412);
  check(/Often smoother than forecast/.test(r.text) && /reports, 17 Dec$/m.test(r.text) && /4 in 10/.test(r.text), "it says so when it warns too often; one day has one date", r.text);
  await browser.close(); console.log(bad ? `${bad} FAILED` : "all passed"); process.exit(bad ? 1 : 0);
})();
