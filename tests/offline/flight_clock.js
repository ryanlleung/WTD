// The flight's clock, GPS and official warnings, each on a made-up flight (make_fixture.py's copy, served by serve.py):
// - the takeoff time and set altitude stay with their flight when another is opened, and come back with it;
// - GPS counts only on the flight: not at home before it, "at LHR" at the gate, "landed" at the far end; it sets the clock,
//   which carries on when GPS stops;
// - "no official warnings" is said only from a fresh list that reaches the flight, and a warning shows only while in force;
// - turning round a flight across the date line keeps the 3D view.
// Prints PASS/FAIL lines.   node tests/offline/flight_clock.js [http://127.0.0.1:8765]
const { chromium } = require("playwright");
const BASE = process.argv[2] || "http://127.0.0.1:8765", NOW = Date.parse("2030-01-15T07:00:00Z"), H = 3600e3, M = 60e3;
const sleep = ms => new Promise(r => setTimeout(r, ms));
let bad = 0; const check = (ok, what, extra) => { console.log((ok ? "PASS " : "FAIL ") + what + (ok ? "" : "  " + JSON.stringify(extra))); if (!ok) bad++; };
const A = { LHR: ["London", 51.47, -0.4543], FRA: ["Frankfurt", 50.03, 8.57], LAX: ["Los Angeles", 33.943, -118.408], NRT: ["Tokyo", 35.765, 140.386] };
const ap = c => ({ code: c, icao: "X" + c, name: A[c][0], lat: A[c][1], lon: A[c][2], tz: 0 });
const wf = (name, f, t, depMs, dur) => ({ name, from: ap(f), to: ap(t), depMs, dur, cruise: 370, follow: false, src: "public" });
// GPS that the test drives: window.gpsAt(lat, lon, alt m, speed m/s)
const FAKE_GPS = `navigator.geolocation.watchPosition = ok => { window.gpsAt = (latitude, longitude, altitude, speed) => ok({ coords: { latitude, longitude, altitude, speed, accuracy: 15 }, timestamp: Date.now() }); return 1; }; navigator.geolocation.clearWatch = () => {};`;
let browser;
async function open(flight, store = {}, sigmet) {
  const ctx = await browser.newContext({ viewport: { width: 412, height: 860 }, serviceWorkers: "block" }); await ctx.clock.setFixedTime(NOW);
  const page = await ctx.newPage(); page.errs = []; page.on("pageerror", e => page.errs.push(String(e)));
  await ctx.route("**/data/sigmet/latest.json", r => sigmet ? r.fulfill({ json: sigmet }) : r.fulfill({ status: 404, body: "" }));
  await page.addInitScript(FAKE_GPS + `if (!localStorage.getItem("wtd:wf")) for (const [k, v] of ${JSON.stringify(Object.entries({ "wtd:wf": flight, ...store }))}) localStorage.setItem(k, JSON.stringify(v));`);
  await page.goto(BASE + "/WTD/"); await page.waitForFunction(() => document.getElementById("nowDetail").textContent, null, { timeout: 15000 }); await page.waitForFunction(() => document.getElementById("sigMsg").textContent, null, { timeout: 5000 }).catch(() => {}); await sleep(900); return page;   // the warnings load last (none once a flight is over)
}
const look = p => p.evaluate(() => { const g = i => document.getElementById(i).textContent.replace(/\s+/g, " ").trim(); return { cat: document.getElementById("status").dataset.phase, det: g("nowDetail"), where: g("nowWhere"), gps: g("gpsMsg"), sig: g("sigMsg"), alt: document.getElementById("altVal").title === "Set by you" ? g("altVal") : "", S: JSON.parse(localStorage.getItem("wtd:state") || "{}") }; });
const tests = {
  async clock() {
    const f1 = wf("SYN1", "LHR", "FRA", NOW - 30 * M, 110), f2 = wf("SYN2", "LAX", "NRT", NOW + 20 * H, 640), p = await open(f1, { "wtd:flights": [f1, f2] });
    const chip = async (n, want) => {   // until that flight is on screen and the sheet is shut: a busy machine takes longer
      if (!await p.locator("#sh-fly").isVisible()) await p.click("#flyBtn"); await p.click(`#qSaved button.rf:has-text("${n}")`);
      await p.waitForFunction(w => new RegExp(w).test(document.getElementById("nowDetail").textContent.trim()) && !document.getElementById("sh-fly").offsetParent, want, { timeout: 15000 }).catch(() => {}); await sleep(300);
    };
    await p.click("#posBtn"); await p.click('#altQuick button:has-text("32")'); await p.evaluate(() => document.getElementById("tookOff").click()); await sleep(200);
    let s = await look(p); check(/^0 min after takeoff/.test(s.det) && s.alt === "32,000 ft", "Took off and an altitude are set on the first flight", s);
    await chip("SYN2", "^Takes off"); s = await look(p); check(s.cat === "before" && /^Takes off in 20 h/.test(s.det) && s.alt === "", "another flight starts from its own schedule and plan", s);
    await chip("SYN1", "^0 min after takeoff"); s = await look(p); check(/^0 min after takeoff/.test(s.det) && s.alt === "32,000 ft", "the first flight gets its takeoff time and altitude back", s);
    check(!p.errs.length, "no page errors", p.errs);
  },
  async stale() {                          // a takeoff time left from an earlier flight, saved by a version that didn't know whose it was
    const p = await open(wf("SYN2", "LAX", "NRT", NOW + 20 * H, 640), { "wtd:state": { takeoff: NOW - 30 * H, alt: "auto" } }), s = await look(p);
    check(/^Takes off in 20 h/.test(s.det), "an old takeoff time from another day is dropped", s);
  },
  async ground() {
    let p = await open(wf("SYN1", "LHR", "FRA", NOW + 5 * H, 90)), s; await p.click("#posBtn"); await p.click("#gpsBtn");
    await p.evaluate(() => gpsAt(51.9, 0.6, 30, 0)); await sleep(150); s = await look(p);
    check(/^Takes off in 5 h/.test(s.det) && /not on this flight/.test(s.gps) && !s.S.takeoff, "GPS at home, 5 h before: still before takeoff", s);
    await p.evaluate(() => gpsAt(51.471, -0.45, 30, 1)); await sleep(150); s = await look(p);
    check(/^Takes off in 5 h/.test(s.det) && /at LHR/.test(s.gps), "GPS at the departure airport: still before takeoff", s);
    p = await open(wf("SYN1", "LHR", "FRA", NOW - 60 * M, 90)); await p.click("#posBtn"); await p.click("#gpsBtn");
    await p.evaluate(() => gpsAt(51.471, -0.45, 30, 1)); await sleep(150); s = await look(p);
    check(s.cat === "before" && /^Late: due off/.test(s.det), "GPS at the gate 40 min after the due time: late, not flying", s);
    p = await open(wf("SYN1", "LHR", "FRA", NOW - 6 * H, 90)); await p.click("#posBtn"); await p.click("#gpsBtn");
    await p.evaluate(() => gpsAt(50.04, 8.56, 110, 0)); await sleep(150); s = await look(p);
    check(s.cat === "over", "GPS at the destination hours after landing: flight over", s);
  },
  async air() {
    const p = await open(wf("SYN2", "LAX", "NRT", NOW - 90 * M, 640)); await p.click("#posBtn"); await p.click("#gpsBtn");
    await p.evaluate(() => gpsAt(36.2, -125, 10600, 240)); await sleep(200); let s = await look(p);   // well behind the schedule's clock
    const t0 = parseInt(s.det) || 0; check(/after takeoff/.test(s.det) && /from GPS/.test(s.where) && s.S.takeoffHow === "last position fix", "GPS in the air sets the position and the clock", s);
    await p.clock.setFixedTime(NOW + 40 * M); await p.evaluate(() => dispatchEvent(new Event("resize"))); await sleep(400); s = await look(p);
    const t1 = (([, h, m]) => (h || 0) * 60 + +m)(/^(?:(\d+) h )?(\d+) min/.exec(s.det) || [0, 0, 0]);
    check(Math.abs(t1 - t0 - 40) <= 1 && /last GPS fix/.test(s.where), "40 min without GPS: carries on from the last fix", { t0, t1, s });
  },
  async warnings() {
    const box = { hazard: "TS", qual: "EMBD", base: 0, top: 42000, pts: [[52, 5], [52, 12], [48, 12], [48, 5]] }, sec = NOW / 1000;
    const near = wf("SYN1", "LHR", "FRA", NOW - 10 * M, 90), far = wf("SYN1", "LHR", "FRA", NOW + 24 * H, 90);
    let s = await look(await open(near, {}, { fetched: sec - 600, sigmets: [] })); check(/^No official warnings on your route\. 10 min old/.test(s.sig), "a fresh, empty list: none", s.sig);
    s = await look(await open(near, {}, { fetched: sec - 5 * 3600, sigmets: [{ ...box, from: sec - 9 * 3600, to: sec - 3600 }] })); check(/unknown: the list is 5 h old/.test(s.sig), "a list 5 h old: unknown, not none", s.sig);
    s = await look(await open(near, {}, null)); check(/didn't load/.test(s.sig), "no list at all: says so", s.sig);
    s = await look(await open(near, {}, { fetched: sec - 600, sigmets: [{ ...box, from: sec - 3600, to: sec + 7200 }] })); check(/on your route:.*Thunderstorms/.test(s.sig), "one in force on the route is listed", s.sig);
    const p = await open(far, {}, { fetched: sec - 600, sigmets: [{ ...box, from: sec - 3600, to: sec + 7200 }] }); s = await look(p);
    const card = await p.locator("#apBox").textContent(); check(/last hours before takeoff/.test(s.sig) && !/thunderstorms/i.test(card), "tomorrow's flight: today's warning isn't put on it", { sig: s.sig, card: /thunderstorms/i.test(card) });
  },
  async reverse() {
    const p = await open(wf("SYN2", "LAX", "NRT", NOW - H, 640)); await p.click('[data-view="3d"]'); await sleep(500);
    await p.evaluate(() => { const s = document.getElementById("fDir"); s.selectedIndex = 1; s.dispatchEvent(new Event("change", { bubbles: true })); }); await sleep(2500);
    const got = await p.evaluate(() => { const w = JSON.parse(localStorage.getItem("wtd:wf")), c = document.getElementById("v3"), d = c.getContext("2d").getImageData(0, 0, c.width, c.height).data; let n = 0; for (let i = 3; i < d.length; i += 4) n += d[i] > 0; return { flight: w.from.code + "-" + w.to.code, drawn: n }; });
    check(got.flight === "NRT-LAX" && got.drawn > 1000 && !p.errs.length, "a flight across the date line turned round: saved and drawn in 3D", { got, errs: p.errs });
  },
};
(async () => {
  browser = await chromium.launch({ args: ["--disable-gpu", "--disable-3d-apis"] });
  await Promise.all(Object.entries(tests).map(async ([k, f]) => { try { await f(); } catch (e) { check(false, k + " stopped", String(e).slice(0, 300)); } }));
  await browser.close(); process.exit(bad ? 1 : 0);
})();
