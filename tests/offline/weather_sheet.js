// The Weather and Airports sheets with everything they can show: where you land and its next hours, a line each for the way
// there, past flights as bars; airports as the runway ahead at each end, the same size, nothing to open. Synthetic only (make_fixture.py's "extra").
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
const CITY = { t0: sec, a: { NRT: [Array.from({ length: 40 }, (_, i) => 14 - i), Array.from({ length: 40 }, (_, i) => i < 11 ? "5" : i < 13 ? "3" : i < 15 ? "1" : "0").join(""), Array(40).fill(55)] } };   // made up: a degree colder an hour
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
    await ctx.route("**/data/city/N.json", r => r.fulfill({ json: CITY })); await page.addInitScript(`localStorage.setItem("wtd:wf", ${JSON.stringify(JSON.stringify(WF))})`);
    await page.goto(BASE + "/WTD/"); await page.waitForSelector("#stage", { state: "visible", timeout: 60000 }); await sleep(3500);
    const w = width + " px: ", inside = id => page.evaluate(id => { const s = document.getElementById(id), r = s.getBoundingClientRect(); return [...s.querySelectorAll("*")].filter(e => !e.ownerSVGElement && (e.getBoundingClientRect().right > r.right + 1 || e.scrollWidth > e.clientWidth + 1 && getComputedStyle(e).display === "block" && e.clientWidth)).map(e => e.className.baseVal || e.className || e.tagName).slice(0, 5); }, id);
    await page.click('nav [data-go="wx"]'); await sleep(500);
    // where you land on top with its next hours, then a line each for the way there
    const text = async s => (await page.innerText(s)).replace(/\s+/g, " "), clean = t => !/NaN|undefined|null|Infinity/.test(t);
    const title = await text("#wxTitle"), top = await text("#wxFig .wxh"), hrs = await page.evaluate(() => [...document.querySelectorAll("#wxFig .wxhr > div")].map(e => e.innerText.replace(/\s+/g, " "))), way = await text("#wxFig .wxls"), o = await inside("sh-wx");
    if (OUT) await page.screenshot({ path: path.join(OUT, `weather_${width}.png`) });
    check(/^Tokyo when you land, 12:30 AM local$/.test(title) && /^6\u00b0 Heavy rain, windy$/.test(top), w + "where you land, big", [title, top]);   // landing 15:30Z: between 6 and 5 degrees
    check(hrs.length === 7 && hrs[0] === "1 AM 5\u00b0" && hrs[1] === "2 4\u00b0" && hrs[6] === "9 \u22123\u00b0", w + "its next hours, on its own clock", hrs);
    check(/Storms at your height in /.test(way) && /Severe turbulence .*30\u201340k ft/.test(way) && /Thunderstorms/.test(way) && /(Sunrise|Sunset|Daylight|Night)/.test(way) && /below/.test(way) && /(Head|Tail)wind .*(quicker|slower)/.test(way) && !/Los Angeles/.test(way) && clean(way), w + "the way there", way);
    const lines = await page.evaluate(() => [...document.querySelectorAll(".wxl b")].filter(e => e.getClientRects().length && e.offsetHeight > 30).map(e => e.textContent)); check(!o.length && !lines.length, w + "nothing overflows, a line each", [o, lines]);
    await page.click("#avoidWrap summary"); check(await page.locator(".avb:visible").count() === 6, w + "past flights as bars");
    await page.click('nav [data-go="air"]'); await sleep(700);
    const a = await page.evaluate(() => { const [p, q] = [...document.querySelectorAll("#apBox > div")].map(e => e.getBoundingClientRect()), s = document.getElementById("sh-air"); return { below: q.top >= p.bottom, same: p.height === q.height && p.width === q.width && p.left === q.left, wide: document.documentElement.scrollWidth - innerWidth, scroll: s.scrollHeight - s.clientHeight, svg: [...document.querySelectorAll("#apBox > div > svg")].every(e => Math.abs(e.getBoundingClientRect().width - p.width) < 1.5) }; });
    if (OUT) await page.screenshot({ path: path.join(OUT, `airports_${width}.png`) });
    check(a.below && a.same && a.wide <= 0 && a.scroll <= 0 && a.svg, w + "landing's airport under takeoff's, the same size, no scrolling", a); const oa = await inside("sh-air"); check(!oa.length, w + "Airports: nothing overflows", oa);
    const end = n => text(`[data-end="${n}"]`), e0 = await end(0), e1 = await end(1), hit = await page.evaluate(() => { const B = [...document.querySelectorAll(".aph,.rwlive,.apf>div")].map(e => e.getBoundingClientRect()); return B.some((p, i) => B.some((q, j) => j > i && p.left < q.right && q.left < p.right && p.top < q.bottom && q.top < p.bottom)); });
    check(/Los Angeles Take off 9:20 PM/.test(e0) && /Fair/.test(e0) && /14 kt cross \d/.test(e0) && /climb|bumps/.test(e0) && clean(e0), w + "takeoff: when, sky, wind and climb", e0);
    check(/Tokyo Land 12:30 AM local Storms at times/.test(e1) && /6° Rain/.test(e1) && /22 kt/.test(e1) && /descent|bumps/.test(e1) && clean(e1) && !hit, w + "landing: the same, and storms at times", [e1, hit]);
    const sc = await page.evaluate(() => [...document.querySelectorAll("#apBox > div > svg")].map(e => [e.querySelector("text") && e.querySelector("text").textContent, (/rotate\((\d+)\)/.exec((e.querySelector(".wa") || { getAttribute: () => "" }).getAttribute("transform")) || [])[1], e.getAttribute("aria-label")]));
    check(/^2[45][LR]$/.test(sc[0][0]) && sc[0][1] > 150 && sc[0][1] < 210 && /^(34|16)[LR]$/.test(sc[1][0]) && +sc[1][1] >= 90 && +sc[1][1] <= 270 && /^Runway .* ahead, wind 22 knots, rain$/.test(sc[1][2]), w + "the runway into the wind, and the wind ahead of it", sc);
    check(await page.evaluate(() => !document.querySelector("#sh-air [aria-expanded], #sh-air details") && document.querySelectorAll("#sh-air button").length === 2), w + "nothing opens on a tap");
    await page.click("#flyBtn"); await sleep(300); check(/A350/.test(await page.innerText("#acCard")), w + "the aircraft is on the Flight sheet"); if (OUT) await page.screenshot({ path: path.join(OUT, `flight_${width}.png`) });
    check(!errs.length, w + "no page errors", errs); await ctx.close();
  }
  await browser.close(); process.exit(bad ? 1 : 0);
})();
