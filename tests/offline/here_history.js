// Positions entered by hand are kept per flight with the time of entry, drawn on the map, used for the clock
// (the newest sets it; two 20+ min apart give the pace), and can be deleted from the map or the list.
// Synthetic only (make_fixture.py's copy, served by serve.py). Prints PASS/FAIL lines.
//   node tests/offline/here_history.js [http://127.0.0.1:8765] [out dir]
const { chromium } = require("playwright");
const BASE = process.argv[2] || "http://127.0.0.1:8765", OUT = process.argv[3] || "/tmp/wtd-out";
const NOW = Date.parse("2030-01-15T07:00:00Z");
const sleep = ms => new Promise(r => setTimeout(r, ms));
let bad = 0; const check = (ok, what, extra) => { console.log((ok ? "PASS " : "FAIL ") + what + (ok ? "" : "  " + JSON.stringify(extra))); if (!ok) bad++; };
const WF = { name: "", from: { code: "LAX", icao: "KLAX", name: "Los Angeles", lat: 33.943, lon: -118.408, tz: 2 },
  to: { code: "NRT", icao: "RJAA", name: "Tokyo", lat: 35.765, lon: 140.386, tz: 230 }, depMs: NOW - 2 * 3600e3, dur: 640, cruise: 370, follow: false };
(async () => {
  require("fs").mkdirSync(OUT, { recursive: true });
  const browser = await chromium.launch();
  const ctx = await browser.newContext({ viewport: { width: 412, height: 915 }, serviceWorkers: "block" });
  await ctx.clock.setFixedTime(NOW);
  const page = await ctx.newPage(), errors = [];
  page.on("pageerror", e => errors.push(String(e)));
  await page.addInitScript(`if (!localStorage.getItem("wtd:wf")) localStorage.setItem("wtd:wf", ${JSON.stringify(JSON.stringify(WF))})`);
  await page.goto(BASE + "/WTD/"); await sleep(3000);
  const st = () => page.evaluate(() => ({ here: JSON.parse(localStorage.getItem("wtd:here") || "{}"), S: JSON.parse(localStorage.getItem("wtd:state") || "{}"),
    rows: document.querySelectorAll("#hereList .row").length, pick: !document.getElementById("pickBox").hidden, del: !document.getElementById("pickDel").hidden,
    lines: document.getElementById("pickBody").children.length, body: document.getElementById("pickBody").textContent }));
  const entries = s => Object.values(s.here)[0] || [];
  const tap = async (fx, fy, dy = 0) => { const b = await page.locator("#map").boundingBox(); await page.mouse.click(b.x + b.width * fx, b.y + b.height * fy + dy); await sleep(400); await page.waitForSelector("#pickBox", { state: "visible", timeout: 5000 }).catch(() => {}); };   // the card waits 0.28 s for a second tap, then for a drawing
  await tap(0.3, 0.45); let s = await st();
  check(s.pick && !s.del && s.lines <= 3 && !entries(s).length, "a tap on the map says what is there in three lines at most, and sets nothing", s);
  await page.click("#pickX"); await page.click("#posBtn"); await page.click("#hereMap"); await sleep(200);
  check(await page.isVisible("#updMsg") && !await page.isVisible("#sh-pos"), "Position > On map goes to the map and asks for a tap", await page.innerText("#updMsg"));
  await page.click("#updMsg .nx"); await tap(0.3, 0.45); s = await st(); check(s.pick && !entries(s).length, "closed, a tap is only a look again", s); await page.click("#pickX");
  await page.click("#posBtn"); await page.click("#hereMap"); const mb = await page.locator("#map").boundingBox(); await page.mouse.click(mb.x + mb.width * 0.3, mb.y + mb.height * 0.45); await sleep(900); s = await st();
  const e1 = entries(s)[0];
  check(entries(s).length === 1 && e1.ts === NOW && e1.how === "map tap", "the entry is kept with the time it was entered", s.here);
  check(e1 && Math.abs(s.S.takeoff - (e1.ts - e1.t * 60000)) < 1, "the clock is worked back from the entry's time", { tk: s.S.takeoff, e1 });
  check(s.rows === 1, "the Seat-back card lists it", s.rows);
  await page.clock.setFixedTime(NOW + 30 * 60000);
  await page.click("#posBtn");
  if (!await page.isVisible("#ifeXY")) await page.click("#ifeMore summary"); await page.fill("#ifeXY", `${e1.lat + 1.5}, ${e1.lon - 6}`); await page.click("#ifeGo"); await sleep(600); s = await st();
  const E = entries(s), e2 = E[1];
  check(E.length === 2 && e2.ts === NOW + 30 * 60000 && e2.how === "coordinates", "a second entry, 30 min later, from coordinates", E);
  const k = Math.max(0.8, Math.min(1.25, (e2.t - e1.t) / 30));
  check(Math.abs(k - 1) < 0.03 ? !s.S.pace : s.S.pace && Math.abs(s.S.pace.k - k) < 0.01 && s.S.pace.at === e2.ts, "the two entries' times give the pace", { pace: s.S.pace, k });
  console.log("  pace", JSON.stringify(s.S.pace), "k", k.toFixed(3));
  check(s.rows === 3, "two rows and a delete-all button", s.rows);
  await sleep(1500);
  const offRoute = E => page.evaluate(E => { const r = JSON.parse(localStorage.getItem("wtd:data")).route; return E.map(e => { let d = 1e9; for (let i = 0; i + 1 < r.length; i++) for (let w = 0; w < 1; w += 0.1) { const lon = r[i].lon + (((r[i + 1].lon - r[i].lon + 540) % 360) - 180) * w; d = Math.min(d, Math.hypot((((lon - e.lon) + 540) % 360 - 180) * Math.cos(e.lat * Math.PI / 180), r[i].lat + (r[i + 1].lat - r[i].lat) * w - e.lat) * 111.2); } return Math.round(d); }); }, E);
  let near = await offRoute(E); check(near.every(d => d < 15), "the route goes through both, the older one too (km off)", near);
  await page.click("#posBtn"); await page.locator("#ifeCard").screenshot({ path: OUT + "/here_list.png" });
  await page.reload(); await sleep(3000); s = await st();
  check(entries(s).length === 2 && s.rows === 3, "kept after a reload", s.rows);
  near = await offRoute(E); check(near.every(d => d < 15), "and so does the route", near);
  await sleep(300);
  await page.screenshot({ path: OUT + "/here_map.png", clip: await page.locator("#map").boundingBox() });
  await tap(0.5, 0.5, 26); s = await st();   // following the position: the newest entry is at the map's middle (MTOP lower, clear of the buttons)
  check(s.pick && s.del && /\+\d+ (h|min)/.test(s.body), "tapping an entry shows when it was entered, with Delete", s);
  await page.click("#pickDel"); await sleep(500); s = await st();
  check(entries(s).length === 1 && entries(s)[0].ts === NOW && !s.pick, "Delete removes that entry", entries(s));
  check(Math.abs(s.S.takeoff - (e1.ts - e1.t * 60000)) < 1 && !s.S.pace, "the clock goes back to the remaining entry", s.S);
  await page.click("#posBtn");
  await page.click("#hereList button"); await sleep(500); s = await st();
  check(!entries(s).length && s.rows === 0 && !s.S.takeoff, "the list's × removes the last one and the clock returns to the schedule", s);
  check(!errors.length, "no page errors", errors);
  await browser.close(); process.exit(bad ? 1 : 0);
})();
