// End to end: a flight number the public route list gives one route for while the site flies it
// on another. Synthetic only: flight TST123, listed by the site as LAX-NRT with a made-up flown
// path bowed north; the public list (mocked) says LAX-HNL. Needs make_fixture.py's copy and serve.py.
//   node tests/offline/route_pick.js [http://127.0.0.1:8765] [fixture dir]   (prints PASS/FAIL lines)
const { chromium } = require("playwright");
const path = require("path"), seal = require("./seal.js");
const BASE = process.argv[2] || "http://127.0.0.1:8765", DIR = process.argv[3] || "/tmp/wtd-offline";
const NOW = new Date("2030-01-15T07:00:00Z");
const sleep = ms => new Promise(r => setTimeout(r, ms));
const tdir = path.join(DIR, "WTD", "data", "tracks");
const day = Date.parse("2030-01-13T20:00:00Z");
const pts = []; for (let i = 0; i <= 40; i++) { const f = i / 40; pts.push([+(33.9 + (35.8 - 33.9) * f + 22 * Math.sin(Math.PI * f)).toFixed(2), +(-118.4 - (360 - 140.4 - 118.4) * f).toFixed(2)]); }
const odd = [[33.9, -118.4], [27, -140], [21.3, -157.9]];          // a day the number went to HNL: must not be followed
seal(tdir, "TST123", { flight: "TST123", from: "LAX", to: "NRT", callsign: "TST123", levels: [], flown: [],
  tracks: [{ day: day + 864e5, src: "adsb.lol", pts: odd }, { day, src: "adsb.lol", pts }] });
seal(tdir, "LAX-NRT", { flight: "TST123" });
// a pair whose paths receivers saw only near the ends and once in the middle (as over China): still followed
const gappy = [[37.7, -122.6], [38.3, -124], [39, -126], [55.5, -172], [56, -175], [56.2, -178], [36, 141.5], [35.9, 140.9], [35.8, 140.5]];
seal(tdir, "TST456", { flight: "TST456", from: "SFO", to: "NRT", levels: [], flown: [[Date.parse("2030-01-14T10:00:00Z") / 1000, null]], pair: true, fetched: 1, tracks: [{ day, src: "adsb.lol", pts: gappy }] });
seal(tdir, "SFO-NRT", { flight: "TST456" });
const pub = { response: { flightroute: { callsign: "TST123", callsign_iata: "TST123", callsign_icao: "TST123",
  origin: { iata_code: "LAX", icao_code: "KLAX", latitude: 33.94, longitude: -118.41, name: "Los Angeles" },
  destination: { iata_code: "HNL", icao_code: "PHNL", latitude: 21.32, longitude: -157.92, name: "Honolulu" } } } };
let bad = 0; const check = (ok, what, extra) => { console.log((ok ? "PASS " : "FAIL ") + what + (ok ? "" : "  " + JSON.stringify(extra))); if (!ok) bad++; };
const built = page => page.evaluate(() => { const d = JSON.parse(localStorage.getItem("wtd:data") || "null"), wf = JSON.parse(localStorage.getItem("wtd:wf") || "null");
  return d && { sub: [...document.querySelectorAll("#route [title]")].map(e => e.title).join(" · "), from: d.from.code, to: d.to.code, kind: d.route_kind, maxLat: Math.max(...d.route.map(p => p.lat)), how: d.how, alts: d.alts.length, flown: d.flown.length, wf: wf && wf.to.code, msg: document.getElementById("qMsg").textContent }; });

(async () => {
  const browser = await chromium.launch();
  const run = async (prep, act) => {
    const ctx = await browser.newContext({ viewport: { width: 412, height: 915 }, serviceWorkers: "block" });
    await ctx.clock.setFixedTime(NOW);
    await ctx.route("https://api.adsbdb.com/**", r => r.fulfill({ json: pub, headers: { "access-control-allow-origin": "*" } }));
    const page = await ctx.newPage(), errors = [];
    page.on("pageerror", e => errors.push(String(e)));
    if (prep) await page.addInitScript(prep);
    await page.goto(BASE + "/WTD/"); await sleep(1500);
    if (act) await act(page);
    for (let i = 0; i < 80 && !await built(page); i++) await sleep(250);   // a busy machine can take longer to build the flight
    await sleep(3000);
    const b = await built(page) || {}; b.errors = errors; await ctx.close(); return b;
  };
  let b = await run(null, async p => { await p.fill("#qNo", "TST123"); await p.press("#qNo", "Enter"); });
  check(b && b.to === "NRT" && b.wf === "NRT", "Look up follows the site's listed route, not the public list's", b);
  check(b && b.kind === "track" && b.maxLat > 50, "the route is the flown path, not a straight line", b);
  check(b && b.alts === 1, "the day the number flew elsewhere is left out", b);
  check(b && /also listed LAX → HNL/.test(b.msg), "the page says the number is also listed for another route", b);
  check(b && !b.errors.length, "no page errors", b);
  // a flight saved before this fix, looked up as LAX-HNL
  b = await run(`localStorage.setItem("wtd:wf", JSON.stringify({ name: "TST123", callsign: "TST123", from: { code: "LAX", icao: "KLAX", name: "Los Angeles", lat: 33.943, lon: -118.408, tz: 2 },
    to: { code: "HNL", icao: "PHNL", name: "Honolulu", lat: 21.319, lon: -157.922, tz: 219 }, depMs: ${Date.parse("2030-01-15T09:00:00Z")}, dur: 365, cruise: 370, follow: true, guess: true }))`);
  check(b && b.to === "NRT" && b.kind === "track", "a saved flight from the wrong public route is corrected on opening", b);
  check(b && /Flown route/.test(b.sub), "the heading says the route is the flown one", b);
  const base = { name: "TST123", from: { code: "LAX", icao: "KLAX", name: "Los Angeles", lat: 33.943, lon: -118.408, tz: 2 },
    to: { code: "NRT", icao: "RJAA", name: "Tokyo", lat: 35.765, lon: 140.386, tz: 230 }, depMs: Date.parse("2030-01-15T09:00:00Z"), dur: 640, cruise: 370, follow: true, guess: true };
  const saved = extra => `localStorage.setItem("wtd:wf", ${JSON.stringify(JSON.stringify(Object.assign({}, base, extra)))})`;
  b = await run(saved({ name: "tst 123" }));
  check(b && b.kind === "track", "a flight number typed in lower case or with a space still follows", b);
  b = await run(saved({ follow: undefined }));
  check(b && b.kind === "track", "a flight saved without the follow setting follows", b);
  b = await run(saved({ name: "TST999" }));
  check(b && b.kind === "track" && b.maxLat > 50, "a number with no paths on this pair falls back to the listed flight for the pair", b);
  b = await run(saved({ name: "TST999", from: { code: "SFO", icao: "KSFO", name: "San Francisco", lat: 37.619, lon: -122.375, tz: 2 } }));
  check(b && b.kind === "track" && b.flown === 0, "a number borrowing another flight's paths doesn't take its departure times", b);
  b = await run(saved({ follow: false }));
  check(b && b.kind === "direct" && /Straight line/.test(b.sub), "with past routes turned off, the heading says straight line", b);
  b = await run(null, async p => { await p.fill("#qFrom", "LAX"); await p.press("#qFrom", "Enter"); await p.fill("#qTo", "NRT"); await p.press("#qTo", "Enter"); await p.click("#qAny"); });
  check(b && b.to === "NRT" && b.kind === "track" && b.maxLat > 50, "typing only the airports follows the listed flight", b);
  b = await run(null, async p => { await p.fill("#qFrom", "SFO"); await p.press("#qFrom", "Enter"); await p.fill("#qTo", "NRT"); await p.press("#qTo", "Enter"); await p.click("#qAny"); });
  check(b && b.kind === "track" && b.maxLat > 55 && /others on this route/.test(b.how), "a path with long unseen stretches is still followed, joined across the gaps", b);
  await browser.close(); process.exit(bad ? 1 : 0);
})();
