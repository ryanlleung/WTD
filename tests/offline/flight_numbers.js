// The flight search: two airports, the flights between them by airline, and a number on its own. Synthetic only: made-up airlines ZZ, YY and XX.
//   node tests/offline/flight_numbers.js [http://127.0.0.1:8765] [fixture dir] [screenshot folder]   (prints PASS/FAIL lines)
const { chromium } = require("playwright");
const fs = require("fs"), path = require("path"), seal = require("./seal.js");
const BASE = process.argv[2] || "http://127.0.0.1:8765", DIR = process.argv[3] || "/tmp/wtd-offline", OUT = process.argv[4] || "";
const NOW = new Date("2030-01-15T07:00:00Z"), sleep = ms => new Promise(r => setTimeout(r, ms));
const dir = path.join(DIR, "WTD", "data", "flights"); fs.mkdirSync(dir, { recursive: true });
const run = (a, n) => Array.from({ length: n }, (_, i) => a + i * 2).join(",");
fs.writeFileSync(path.join(dir, "L.json"), JSON.stringify({ airlines: { TSA: ["ZZ", "Test Air"], TSB: ["YY", "Example Airways"], TSC: ["XX", "Sample Jet"] },
  from: { LHR: { FRA: `TSB${run(7000, 20)}|TSA${run(100, 15)},8001|TSC5` }, LAX: { NRT: "TSA61,62|TSC7" } } }));
fs.writeFileSync(path.join(dir, "F.json"), JSON.stringify({ airlines: { TSB: ["YY", "Example Airways"] }, from: { FRA: { LHR: "TSB1,2,3", LGW: "TSB9" } } }));
fs.writeFileSync(path.join(dir, "noZ.json"), JSON.stringify({ TSA: ["ZZ", "Test Air", "61LAXNRT,62LAXNRT,120LHRFRA,122LHRFRA,1200LHRFRA"] }));
fs.writeFileSync(path.join(dir, "index.json"), JSON.stringify({ codes: { TSA: "ZZ", TSB: "YY", TSC: "XX" } }));
const wdir = path.join(DIR, "WTD", "data", "ways"); fs.mkdirSync(wdir, { recursive: true });
fs.writeFileSync(path.join(wdir, "noZ.json"), JSON.stringify({ ZZ: "61LAXHND,500FRALGW" }));   // what really flew last week: 61 to the other airport of the city, 500 not on the list
seal(path.join(DIR, "WTD", "data", "tracks"), "LAX-NRT", { flight: "XX7" });
let bad = 0; const check = (ok, what, extra) => { console.log((ok ? "PASS " : "FAIL ") + what + (ok ? "" : "  " + JSON.stringify(extra))); if (!ok) bad++; };
(async () => {
  const browser = await chromium.launch(), ctx = await browser.newContext({ viewport: { width: 360, height: 780 }, deviceScaleFactor: 2, serviceWorkers: "block" });
  await ctx.clock.setFixedTime(NOW);
  const page = await ctx.newPage(), errors = []; page.on("pageerror", e => errors.push(String(e)));
  await page.goto(BASE + "/WTD/"); await sleep(1500); await page.click("#findGo");   // the world map comes first
  const fly = () => page.evaluate(() => [...document.querySelectorAll("#qFly .sub, #qFly .fb")].filter(b => b.offsetParent).map(b => b.textContent));
  const rows = () => page.evaluate(() => [...document.querySelectorAll("#qOut .q1")].map(b => [...b.querySelectorAll("b,small,em")].map(x => x.textContent).join(" ")));
  const shot = n => OUT ? page.screenshot({ path: `${OUT}/${n}.png` }) : null, wide = () => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth);
  const wf = () => page.evaluate(() => JSON.parse(localStorage.getItem("wtd:wf")));
  const end = async (id, t) => { await page.fill(id, t); await page.press(id, "Enter"); await sleep(600); };
  await shot("empty"); check(!(await fly()).length, "no flights before two airports", await fly());
  await end("#qTo", "FRA"); await page.fill("#qFrom", "london"); let r = []; for (let i = 0; i < 20 && (await sleep(250), r = await rows(), i < 1 || !r.length); i++);
  check(r[0] === "London LON · LHR LGW STN LTN LCY SEN 4 flights" && r[1] === "London LHR 3 flights" && r[2] === "London LGW 1 flight", "airports with flights to the other one come first", r);
  await shot("places"); await page.locator("#qOut .q1").nth(1).click(); let c = []; for (let i = 0; i < 20 && (await sleep(250), c = await fly(), i < 2 || c.length < 2); i++);
  check(c[0] === "Test Air" && c[1] === "ZZ100" && c[9] === "+8" && c[10] === "Sample Jet" && c[11] === "XX5" && c[12] === "Example Airways" && c.at(-1) === "Any flight", "flights by airline, the one with most ordinary numbers first", c);
  check(await wide(), "the page doesn't scroll sideways"); await shot("flights");
  await page.locator("#qFly .more").first().click(); await sleep(300); c = await fly();
  check(c[9] === "ZZ116" && c[16] === "ZZ8001", "+8 shows the rest of an airline, four figures last", c);
  await page.click("#qSwap"); for (let i = 0; i < 20 && (await sleep(250), c = await fly(), i < 1 || c.length < 2); i++);   // the list comes from a file
  check(c.join() === "Example Airways,YY1,YY2,YY3,Any flight", "swap turns the route round", c);
  await page.fill("#qNo", "zz 12"); for (let i = 0; i < 20 && (await sleep(250), r = await rows(), i < 1 || !r.length); i++);   // a busy machine takes longer than half a second
  check(r.join("|") === "ZZ120 LHR → FRA · Test Air|ZZ122 LHR → FRA · Test Air|ZZ1200 LHR → FRA · Test Air", "the start of a number lists its flights", r); await shot("number");
  const typed = async (t, ok) => { await page.fill("#qNo", t); for (let i = 0; i < 20 && (await sleep(250), r = await rows(), i < 1 || !ok(r)); i++); return r; };
  await typed("QQ117", r => !r.length); check(!r.length && /Nothing found\. Try its two airports/.test(await page.textContent("#qOut")), "a number nobody has says so", await page.textContent("#qOut"));
  await typed("zz61", r => r.length > 1); check(r.join("|") === "ZZ61 LAX → HND · Test Air|ZZ61 LAX → NRT · Test Air", "the way a number really flew comes before the list's", r);
  await typed("TSA500", r => r.length && !r[0].startsWith("ZZ61"));   // on a busy machine the rows before are still there
   check(r.join() === "ZZ500 FRA → LGW · Test Air", "a number not on the list is found if it flew, by its callsign too", r);
  await page.fill("#qNo", "zz"); for (let i = 0; i < 20 && (await sleep(250), r = await rows(), i < 1 || r.length < 2); i++); check((await rows()).length === 7, "an airline code alone lists its flights", await rows());
  await page.click("#qX"); await page.locator("#sh-fly .sh").click(); await sleep(200);
  for (const [q, first, not] of [["singapore", /SIN/, /QPG|TGA/], ["okinawa", /OKA/, /DNA/], ["bali", /DPS/, null], ["QPG", /QPG/, null]]) {   // where airlines fly, the main airport first; an air base only by its code
    await page.fill("#qFrom", q); for (let i = 0; i < 20 && (await sleep(250), r = await rows(), i < 2 || !r.length); i++); check(first.test(r[0]) && !(not && not.test(r.join())), `"${q}" finds ${first.source} first`, r); }
  await end("#qFrom", "LAX"); await end("#qTo", "NRT"); for (let i = 0; i < 20 && (await sleep(250), c = await fly(), i < 1 || c.length < 2); i++);
  check(c.slice(0, 2).join() === "Sample Jet,XX7" && c.includes("ZZ62"), "the flight with past routes comes first", c);
  await page.locator("#qFly .fb", { hasText: "ZZ62" }).click(); await sleep(3000); let w = await wf();
  check(w && w.name === "ZZ62" && w.callsign === "TSA62" && w.from.code === "LAX" && w.to.code === "NRT", "a tap shows that flight", w);
  await page.click("#flyBtn"); await sleep(400); c = await fly(); check(c.join() === "ZZ62,Other flights", "opened again: the flight on screen, not the whole list", c); await shot("again");
  await page.fill("#qTo", "qqqq"); await sleep(400); check(/Nothing found/.test(await page.textContent("#qOut")), "nothing found says so");
  await page.locator("#sh-fly .sh").click(); await sleep(300); check(await page.inputValue("#qTo") === "NRT" && (await fly()).length === 2, "leaving a box without a choice puts its airport back", await fly());
  await end("#qFrom", "SFO"); check((await fly()).join() === "Any flight" && !errors.length, "no list for this airport: any flight only, no errors", [await fly(), errors]);
  await page.click("#qAny"); await sleep(3000); w = await wf(); check(w.name === "SFO-NRT" || !/\d/.test(w.name), "any flight shows the route", w);
  await page.click("#flyBtn"); await sleep(300); const n = await page.locator("#qSaved .qr").count(); await page.locator("#qSaved .del").last().click(); await sleep(300);
  check(await page.locator("#qSaved .qr").count() === n - 1, "a recent flight can be deleted", n);
  // another number: the airports follow, and the last one picked wins
  seal(path.join(DIR, "WTD", "data", "tracks"), "ZZ300", { flight: "ZZ300", from: "LHR", to: "FRA", fetched: 1, flown: [], tracks: [{ day: NOW - 864e5, pts: [[51.4, 0], [51, 2], [50.5, 5], [50.2, 8]] }] });
  let slow = 0; await ctx.route("**/data/tracks/*.bin", async x => { if (slow) await sleep(slow); await x.continue().catch(() => {}); });
  const pick = async n => { await page.fill("#qNo", n); await page.locator("#qOut .q1", { hasText: n }).first().click(); }, title = () => page.evaluate(() => document.getElementById("title").textContent.replace(/\s+/g, " "));
  if (!await page.isVisible("#qNo")) await page.click("#flyBtn"); await pick("ZZ300"); for (let i = 0; i < 24 && (await sleep(250), !/LHR → FRA/.test(await title())); i++);
  check(await title() === "LHR → FRA" && (await wf()).name === "ZZ300", "another number changes the airports", [await title(), await page.textContent("#qMsg")]);
  slow = 1500; if (!await page.isVisible("#qNo")) await page.click("#flyBtn"); await pick("ZZ300"); await sleep(200); await pick("ZZ62"); await sleep(4000);
  check(await title() === "LAX → NRT" && (await wf()).name === "ZZ62", "the last flight picked wins over a look-up that answers late", [await title(), (await wf()).name]);
  // whole cities, towns and countries
  const type = async (id, t, ok) => { await page.fill(id, t); for (let i = 0; i < 20 && (await sleep(250), r = await rows(), i < 1 || !ok(r)); i++); return r; };
  if (!await page.isVisible("#qTo")) await page.click("#flyBtn"); await sleep(300); await end("#qTo", "LON"); await end("#qFrom", "FRA"); for (let i = 0; i < 20 && (await sleep(250), c = await fly(), i < 1 || c.length < 2); i++);
  check(c.join() === "FRA → LHR,YY1,YY2,YY3,Any flight,FRA → LGW,YY9,Any flight" && await page.textContent("#qToN") === "All London", "a city's code finds the flights to all its airports", c); await shot("city");
  await page.click("#qSwap"); for (let i = 0; i < 20 && (await sleep(250), c = await fly(), i < 1 || c.length < 9); i++);
  check(c[0] === "LHR → FRA" && c[9] === "+29" && c[10] === "Any flight" && await wide(), "the same from a city", c);
  await page.locator("#qFly .fb", { hasText: "ZZ100" }).click(); await sleep(3000); w = await wf(); check(w.name === "ZZ100" && w.from.code === "LHR" && w.to.code === "FRA", "a tap shows that flight between its own airports", w);
  await page.click("#flyBtn"); await sleep(300); check(await page.inputValue("#qFrom") === "LHR", "the airport stands in the box afterwards");
  await type("#qTo", "narita", r => r.length); check(/^Tokyo NRT/.test(r[0]), "a town finds its airport", r);
  await type("#qTo", "japan", r => r.length > 9); check(r.length > 9 && r.slice(0, 5).some(x => / HND/.test(x)) && r.slice(0, 5).some(x => / NRT/.test(x)), "a country lists its airports, large ones first", r.slice(0, 6)); await shot("country");
  await type("#qTo", "sha", r => r.length); check(/ SHA/.test(r[0]), "an airport's own code still comes first", r); await type("#qTo", "shanghai", r => r.length); check(/SHA\+ · PVG SHA/.test(r[0]) && !errors.length, "a city whose code is an airport's is found by name", [r, errors]);
  await browser.close(); process.exit(bad ? 1 : 0);
})();
