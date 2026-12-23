// The Weather and Airports sheets with everything they can show: the flight as a scene, tiles of one fact each and the detail
// a tap opens, past flights as bars; takeoff's airport above landing's. Synthetic only (make_fixture.py's "extra").
//   node tests/offline/weather_sheet.js [http://127.0.0.1:8765] [fixture dir] [out dir]   (prints PASS/FAIL lines)
const { chromium } = require("playwright");
const path = require("path"), fs = require("fs"), seal = require("./seal.js");
const BASE = process.argv[2] || "http://127.0.0.1:8765", DIR = process.argv[3] || "/tmp/wtd-offline", OUT = process.argv[4] || "/tmp/wtd-out";
const NOW = Date.parse("2030-01-15T07:00:00Z"), sec = NOW / 1000, H = 3600, DAY = 864e5, d0 = Date.parse("2030-01-14T05:00:00Z"), sleep = ms => new Promise(r => setTimeout(r, ms));
let bad = 0; const check = (ok, what, extra) => { console.log((ok ? "PASS " : "FAIL ") + what + (ok ? "" : "  " + JSON.stringify(extra))); if (!ok) bad++; };
const WF = { name: "TST123", from: { code: "LAX", icao: "KLAX", name: "Los Angeles", lat: 33.943, lon: -118.408, tz: 2 }, to: { code: "NRT", icao: "RJAA", name: "Tokyo", lat: 35.765, lon: 140.386, tz: 230 }, depMs: NOW - 2 * H * 1000, dur: 640, cruise: 370, follow: true, src: "public" };
const pts = []; for (let i = 0; i <= 40; i++) { const f = i / 40; pts.push([+(33.9 + 1.9 * f + 14 * Math.sin(Math.PI * f)).toFixed(2), +(-118.4 - 101.2 * f).toFixed(2)]); }
const box = (a, b) => [[62, a], [62, b], [28, b], [28, a]], SIG = { fetched: sec - 600, sigmets: [
  { hazard: "TURB", qual: "SEV", base: 30000, top: 40000, from: sec - H, to: sec + 4 * H, pts: box(-165, -140) }, { hazard: "TS", qual: "EMBD", base: null, top: 45000, from: sec - H, to: sec + 9 * H, pts: box(172, 180) }] };
const sky = (wx, clouds, more) => ({ wdir: 250, wspd: 14, visib: "6+", wxString: wx, clouds, ...more });
const AWX = { fetched: sec - 600, airports: {
  LAX: { obs: { obsTime: sec - 1800, temp: 17, dewp: 9, altim: 1016, ...sky(null, [["FEW", 2500]]) }, taf: { from: sec - 6 * H, to: sec + 24 * H, fcsts: [{ timeFrom: sec - 6 * H, timeTo: sec + 24 * H, ...sky(null, [["SCT", 3000]]) }] } },
  NRT: { obs: { obsTime: sec - 1800, temp: 6, dewp: 5, altim: 1008, ...sky("-RA", [["OVC", 1800]]) }, taf: { from: sec - 6 * H, to: sec + 24 * H, fcsts: [{ timeFrom: sec - 6 * H, timeTo: sec + 24 * H, ...sky("RA", [["OVC", 1500]], { wdir: 20, wspd: 22, wgst: 34 }) },
    { timeFrom: sec, timeTo: sec + 20 * H, fcstChange: "TEMPO", ...sky("+TSRA", [["BKN", 900]]) }] } } } };
const avoid = (l, m, dl, dm) => ({ flown: { light: l, moderate: m }, direct: { light: dl, moderate: dm }, extra_km: 210, off_km: 420 });
(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  seal(path.join(DIR, "WTD", "data", "tracks"), "TST123", { flight: "TST123", from: "LAX", to: "NRT", levels: [], flown: [], fetched: 1, planes: [[d0, "A359 X-AAA"]],
    tracks: [avoid(95, 10, 150, 40), avoid(60, 0, 80, 5), avoid(30, 0, 25, 0)].map((a, i) => ({ day: d0 - i * DAY, src: "adsb.lol", pts, avoid: a })) });
  const browser = await chromium.launch();
  for (const [width, scheme] of [[360, "light"], [412, "dark"], [1280, "dark"]]) {
    const ctx = await browser.newContext({ viewport: { width, height: 820 }, colorScheme: scheme, serviceWorkers: "block", deviceScaleFactor: 2 }); await ctx.clock.setFixedTime(NOW);
    const page = await ctx.newPage(), errs = []; page.on("pageerror", e => errs.push(String(e)));
    await ctx.route("https://**", r => r.abort());
    await ctx.route(/\/data\/(wafs|wind)\/[^?]*/, r => { const [, d, f] = new URL(r.request().url()).pathname.match(/\/data\/(wafs|wind)\/(.*)/); r.fulfill({ path: path.join(DIR, "extra", d, f), contentType: f.endsWith("json") ? "application/json" : f.endsWith("png") ? "image/png" : "application/octet-stream" }); });
    await ctx.route("**/data/sigmet/latest.json", r => r.fulfill({ json: SIG })); await ctx.route("**/data/wx/airports.json", r => r.fulfill({ json: AWX }));
    await page.addInitScript(`localStorage.setItem("wtd:wf", ${JSON.stringify(JSON.stringify(WF))})`);
    await page.goto(BASE + "/WTD/"); await page.waitForSelector("#stage", { state: "visible", timeout: 60000 }); await sleep(3500);
    const w = width + " px: ", inside = id => page.evaluate(id => { const s = document.getElementById(id), r = s.getBoundingClientRect(); return [...s.querySelectorAll("*")].filter(e => !e.ownerSVGElement && (e.getBoundingClientRect().right > r.right + 1 || e.scrollWidth > e.clientWidth + 1 && getComputedStyle(e).display === "block" && e.clientWidth)).map(e => e.className.baseVal || e.className || e.tagName).slice(0, 5); }, id);
    await page.click('nav [data-go="wx"]'); await sleep(500);
    // at a glance: the scene (storm walls, warnings, you) and six tiles; a tap on a tile opens its detail, the next one closes it
    const text = async s => (await page.innerText(s)).replace(/\s+/g, " "), clean = t => !/NaN|undefined|null|Infinity/.test(t);
    const t = await text("#wxFig"), n = await page.evaluate(() => ({ tiles: [...document.querySelectorAll("#wxFig .tl")].map(e => e.dataset.t).join(), bolts: document.querySelectorAll('.wxsc [fill="#ffd34d"]').length, you: document.querySelectorAll(".wxsc .wxyou").length, det: document.querySelectorAll("#wxFig .det").length }));
    if (OUT) await page.screenshot({ path: path.join(OUT, `weather_${width}.png`) });
    check(n.tiles === "wind,storm,view,temp,sun,warn" && n.bolts && n.you === 1 && !n.det && !await page.locator("#sigMsg").isVisible(), w + "a picture and six tiles, no detail", n);
    check(/Headwind/.test(t) && /Your height/.test(t) && /View down/.test(t) && /\u2212\d+°C/.test(t) && /2 ahead/.test(t) && clean(t), w + "what they say", t);
    const cut = await page.evaluate(() => [...document.querySelectorAll("#wxFig .tl > b, #wxFig .tl > small")].filter(e => e.scrollWidth > e.clientWidth + 1).map(e => e.textContent)); check(!cut.length, w + "no tile is cut short", cut);
    for (const [k, re] of [["wind", /Jet stream.*Strongest wind/], ["storm", /Tropopause.*Highest cloud/], ["view", /In cloud/], ["temp", /°C/], ["sun", /Takeoff.*Landing/], ["warn", null]]) {
      await page.click(`#wxFig [data-t=${k}]`); await sleep(80); const d = re ? await text("#wxFig .det") : await text("#sigMsg"), o = await inside("sh-wx");
      check((re || /Severe turbulence/).test(d) && clean(d) && !o.length && await page.locator("#wxFig [aria-expanded=true]").count() === 1, w + k + ": its detail", [d, o]);
    }
    await page.click("#wxFig [data-t=warn]"); check(!await page.locator("#sigMsg").isVisible(), w + "a second tap closes it");
    await page.click("#avoidWrap summary"); check(await page.locator(".avb:visible").count() === 6, w + "past flights as bars");
    await page.click('nav [data-go="air"]'); await sleep(700);
    const a = await page.evaluate(() => { const [p, q] = [...document.querySelectorAll("#apBox > div")].map(e => e.getBoundingClientRect()); return { below: q.top >= p.bottom, left: p.left === q.left, wide: document.documentElement.scrollWidth - innerWidth }; });
    if (OUT) await page.screenshot({ path: path.join(OUT, `airports_${width}.png`) });
    check(a.below && a.left && a.wide <= 0, w + "landing's airport under takeoff's", a); const oa = await inside("sh-air"); check(!oa.length, w + "Airports: nothing overflows", oa);
    const ta = await text("#sh-air"); check(/Fair/.test(ta) && /Rain/.test(ta) && /cross \d+ kt/.test(ta) && /into wind/.test(ta) && clean(ta), w + "sky, wind and runway at both ends", ta);
    for (const [e, k, re] of [[0, "sky", /At takeoff.*Sunrise.*Elevation/], [1, "wind", /Gusts 34 kt/], [1, "rwy", /Why.* ft/]]) { await page.click(`[data-end="${e}"] [data-t=${k}]`); await sleep(80); const d = await text(`[data-end="${e}"] .det`), o = await inside("sh-air"); check(re.test(d) && clean(d) && !o.length, w + k + ": its detail", [d, o]); }
    await page.click("#flyBtn"); await sleep(300); check(/A350/.test(await page.innerText("#acCard")), w + "the aircraft is on the Flight sheet"); if (OUT) await page.screenshot({ path: path.join(OUT, `flight_${width}.png`) });
    check(!errs.length, w + "no page errors", errs); await ctx.close();
  }
  await browser.close(); process.exit(bad ? 1 : 0);
})();
