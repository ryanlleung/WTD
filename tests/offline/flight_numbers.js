// Flight numbers suggested once both airports are typed. Synthetic only: made-up airlines ZZ, YY and XX.
//   node tests/offline/flight_numbers.js [http://127.0.0.1:8765] [fixture dir] [screenshot folder]   (prints PASS/FAIL lines)
const { chromium } = require("playwright");
const fs = require("fs"), path = require("path"), seal = require("./seal.js");
const BASE = process.argv[2] || "http://127.0.0.1:8765", DIR = process.argv[3] || "/tmp/wtd-offline", OUT = process.argv[4] || "";
const NOW = new Date("2030-01-15T07:00:00Z"), sleep = ms => new Promise(r => setTimeout(r, ms));
const dir = path.join(DIR, "WTD", "data", "flights"); fs.mkdirSync(dir, { recursive: true });
const run = (a, n) => Array.from({ length: n }, (_, i) => a + i * 2).join(",");
fs.writeFileSync(path.join(dir, "L.json"), JSON.stringify({ airlines: { TSA: ["ZZ", "Test Air"], TSB: ["YY", "Example Airways"], TSC: ["XX", "Sample Jet"] },
  from: { LHR: { FRA: `TSB${run(7000, 20)}|TSA${run(100, 15)},8001|TSC5` }, LAX: { NRT: "TSA61,62|TSC7" } } }));
seal(path.join(DIR, "WTD", "data", "tracks"), "LAX-NRT", { flight: "XX7" });
let bad = 0; const check = (ok, what, extra) => { console.log((ok ? "PASS " : "FAIL ") + what + (ok ? "" : "  " + JSON.stringify(extra))); if (!ok) bad++; };
(async () => {
  const browser = await chromium.launch(), ctx = await browser.newContext({ viewport: { width: 360, height: 780 }, deviceScaleFactor: 2, serviceWorkers: "block" });
  await ctx.clock.setFixedTime(NOW);
  const page = await ctx.newPage(), errors = []; page.on("pageerror", e => errors.push(String(e)));
  await page.goto(BASE + "/WTD/"); await sleep(1500);
  const chips = () => page.evaluate(() => document.getElementById("qNums").hidden ? null : [...document.querySelectorAll("#qNums button")].map(b => b.textContent || b.title));
  const tap = async i => { await page.locator("#qNums button").nth(i).click(); await sleep(300); };
  await page.fill("#qFrom", "LHR"); await sleep(300);
  check(await chips() === null, "nothing with one airport", await chips());
  await page.fill("#qTo", "FRA"); await sleep(1200); let c = await chips();
  check(c && c.join() === "ZZTest Air,XX5,YYExample Airways", "many numbers: airlines, the one with most ordinary numbers first", c);
  check(await page.evaluate(() => getComputedStyle(document.getElementById("sug")).display === "none"), "the place list doesn't cover them");
  if (OUT) await page.screenshot({ path: OUT + "/airlines.png" });
  await tap(0); c = await chips();
  check(c && c[0] === "All airlines" && c[1] === "ZZ100" && c.length === 17 && c[16] === "ZZ8001", "an airline opens its numbers, four figures last", c);
  check(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), "the page doesn't scroll sideways");
  if (OUT) await page.screenshot({ path: OUT + "/numbers.png" });
  await tap(0); check((await chips()).length === 3, "× goes back to the airlines", await chips());
  await page.fill("#qNo", "zz 12"); await sleep(200); c = await chips();
  check(c && c.join() === "ZZ120,ZZ122,ZZ124,ZZ126,ZZ128", "typing narrows them", c);
  await page.fill("#qNo", "BA117"); await sleep(200); check(await chips() === null, "a number not on the list hides them", await chips());
  await page.fill("#qTo", "NRT"); await page.fill("#qFrom", "LAX"); await sleep(1200); c = await chips();
  check(c && c.join() === "XX7,ZZ61,ZZ62", "new airports: a number left over doesn't matter, the flight with past routes comes first", c);
  await tap(2); await sleep(3000);
  const wf = await page.evaluate(() => JSON.parse(localStorage.getItem("wtd:wf")));
  check(wf && wf.name === "ZZ62" && wf.callsign === "TSA62" && wf.from.code === "LAX" && wf.to.code === "NRT", "a tap shows that flight", wf);
  check(await chips() === null, "and the suggestions go", await chips());
  await page.evaluate(() => { document.getElementById("findCard").open = true; });
  await page.fill("#qFrom", "FRA"); await sleep(1200); check(await chips() === null && !errors.length, "no list for this airport: nothing, no errors", [await chips(), errors]);
  await browser.close(); process.exit(bad ? 1 : 0);
})();
