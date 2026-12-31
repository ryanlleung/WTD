// The Weather and Airports sheets with everything they can show: where you land and its next hours, a line each for the way
// there, past flights as bars; airports from above, a page for takeoff and one for landing, with a runway to choose. Synthetic only (make_fixture.py's "extra").
//   node tests/offline/weather_sheet.js [http://127.0.0.1:8765] [fixture dir] [out dir]   (prints PASS/FAIL lines)
const { chromium } = require("playwright");
const path = require("path"), fs = require("fs"), seal = require("./seal.js");
const BASE = process.argv[2] || "http://127.0.0.1:8765", DIR = process.argv[3] || "/tmp/wtd-offline", OUT = process.argv[4] || "/tmp/wtd-out";
const NOW = Date.parse("2030-01-15T07:00:00Z"), sec = NOW / 1000, H = 3600, DAY = 864e5, d0 = Date.parse("2030-01-14T05:00:00Z"), sleep = ms => new Promise(r => setTimeout(r, ms));
let bad = 0; const check = (ok, what, extra) => { console.log((ok ? "PASS " : "FAIL ") + what + (ok ? "" : "  " + JSON.stringify(extra))); if (!ok) bad++; };
const WF = { name: "TST123", from: { code: "LAX", icao: "KLAX", name: "Los Angeles", lat: 33.943, lon: -118.408, tz: 2 }, to: { code: "NRT", icao: "RJAA", name: "Tokyo", lat: 35.765, lon: 140.386, tz: 230 }, depMs: NOW - 2 * H * 1000, dur: 640, cruise: 370, follow: true, src: "public" };
const pts = []; for (let i = 0; i <= 40; i++) { const f = i / 40; pts.push([+(33.9 + 1.9 * f + 14 * Math.sin(Math.PI * f)).toFixed(2), +(-118.4 - 101.2 * f).toFixed(2)]); }
const IN = Array.from({ length: 40 }, (_, i) => [+(35.35 + 0.0105 * i).toFixed(3), +(140.62 - 0.0058 * i).toFixed(3)]);   // made up: a past landing from the south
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
    tracks: [avoid(95, 10, 150, 40), avoid(60, 0, 80, 5), avoid(30, 0, 25, 0)].map((a, i) => ({ day: d0 - i * DAY, src: "adsb.lol", pts, avoid: a, ...(i ? {} : { in: IN }) })) });
  const browser = await chromium.launch();
  for (const [width, scheme] of [[360, "light"], [412, "dark"], [1280, "dark"]]) {
    const ctx = await browser.newContext({ reducedMotion: "reduce", viewport: { width, height: 820 }, colorScheme: scheme, serviceWorkers: "block", deviceScaleFactor: 2 }); await ctx.clock.setFixedTime(NOW);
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
    check(/^Tokyo when you land, 12:30 AM local$/.test(title) && /^6\u00b0 Rain, windy$/.test(top), w + "where you land, big", [title, top]);   // landing 15:30Z: between 6 and 5 degrees
    check(hrs.length === 7 && hrs[0] === "1 AM 5\u00b0" && hrs[1] === "2 4\u00b0" && hrs[6] === "9 \u22123\u00b0", w + "its next hours, on its own clock", hrs);
    check(/Storms at your height in /.test(way) && /Severe turbulence .*30\u201340k ft/.test(way) && /Thunderstorms/.test(way) && /(Sunrise|Sunset|Daylight|Night)/.test(way) && /below/.test(way) && /(Head|Tail)wind .*(quicker|slower)/.test(way) && !/Los Angeles/.test(way) && clean(way), w + "the way there", way);
    const lines = await page.evaluate(() => [...document.querySelectorAll(".wxl b")].filter(e => e.getClientRects().length && e.offsetHeight > 30).map(e => e.textContent)); check(!o.length && !lines.length, w + "nothing overflows, a line each", [o, lines]);
    await page.click("#avoidWrap summary"); check(await page.locator(".avb:visible").count() === 6, w + "past flights as bars");
    await page.click('nav [data-go="air"]'); await sleep(700);
    // airports: landing's page once in the air, takeoff's a tap away; the route near the airport, the runways, every end to choose from
    const air = () => page.evaluate(() => { const s = document.getElementById("sh-air"), ink = [...s.querySelectorAll("canvas")].map(c => { const p = c.getContext("2d").getImageData(0, 0, c.width, c.height).data, seen = new Set(); for (let i = 0; i < p.length; i += 4) { seen.add(p[i] << 16 | p[i + 1] << 8 | p[i + 2]); } return seen.size; });
      const B = [...s.querySelectorAll(".aph,.rwlive,.apsrc,.apf>div,.apt button")].filter(e => e.innerText.trim()).map(e => e.getBoundingClientRect()), hit = B.some((p, i) => B.some((q, j) => j > i && p.left < q.right - 1 && q.left < p.right - 1 && p.top < q.bottom - 1 && q.top < p.bottom - 1));
      return { ink, hit, wide: document.documentElement.scrollWidth - innerWidth, scroll: s.scrollHeight - s.clientHeight, page: s.querySelector(".apt [aria-pressed=true]").innerText.replace(/\s+/g, " "), rw: [...s.querySelectorAll(".rwc button")].map(e => [e.dataset.rw, e.getAttribute("aria-pressed"), e.getAttribute("aria-label")]), label: s.querySelector("canvas").getAttribute("aria-label") }; });
    const fits = a => a.wide <= 0 && a.scroll <= 0 && !a.hit && a.ink.every(n => n > 8), on = a => a.rw.filter(r => r[1] === "true").map(r => r[0]).join(), shot = n => page.screenshot({ path: path.join(OUT, `airports_${n}_${width}.png`) });
    const src = (await page.locator(".apsrc").innerText()).trim(); check(/^(Guess|Usual(, ~\d0%)?(\s+Also flown)?(\s+Guess)?)$/.test(src), w + "Airports: the path says how usual it is, or that it is a guess", src);
    const oa = (await inside("sh-air")).filter(x => x !== "bad" && x !== "BUTTON" && x !== "B" && x !== "SMALL"); check(!oa.length, w + "Airports: nothing overflows but the row of runways", oa);
    { const s = await page.evaluate(() => { const s = document.getElementById("sh-air"); return [s.querySelectorAll("canvas").length, s.querySelector(".apm").clientHeight / s.clientHeight]; }); check(s[0] === 1 && s[1] > 0.6, w + "Airports: one map, most of the sheet, no runway drawing", s); }
    const L = await air(), lt = await text("#sh-air"); await shot("landing");
    check(/^NRT 12:30 AM local$/.test(L.page) && /^(34|16)[LR]$/.test(on(L)) && /headwind \d+ knots, suggested$/.test(L.rw[0][2]) && on(L) === L.rw[0][0] && L.rw.length === 4 && L.label === `ILS approach to runway ${on(L)}, from above` && fits(L), w + "landing first in the air: the runway into the wind, all four ends", L);
    check(/Storms at times/.test(lt) && /6° Rain/.test(lt) && /22 kt cross 1\d/.test(lt) && /descent|bumps/.test(lt) && clean(lt), w + "landing: sky, wind and descent, storms at times", lt);
    { const t = await page.getAttribute('#sh-air .apf svg[aria-label="Wind from 20 degrees"] path', "transform", { timeout: 2000 }).catch(() => null); check(t === "rotate(200 12 12)", w + "the wind's arrow stands beside its speed and points the way it blows", t); }
    const other = L.rw[3][0]; await page.click(`[data-rw="${other}"]`); await sleep(300); const L2 = await air();
    check(on(L2) === other && L2.label.includes(other) && L2.rw[0][0] === L.rw[0][0], w + "another runway is one tap", L2);
    await page.click('[data-end="0"]'); await sleep(300); const T = await air(), tt = await text("#sh-air"); await shot("takeoff");
    check(/^LAX 9:20 PM/.test(T.page) && /^2[45][LR]$/.test(on(T)) && T.rw.length === 8 && T.label === `Takeoff from runway ${on(T)}, from above` && fits(T), w + "takeoff's page: the runway into the wind of eight ends", T);
    check(/Partly cloudy/.test(tt) && /14 kt cross \d/.test(tt) && /climb|bumps/.test(tt) && clean(tt), w + "takeoff: sky, wind and climb", tt);
    { const t = await page.getAttribute('#sh-air .apf svg[aria-label="Wind from 250 degrees"] path', "transform", { timeout: 2000 }).catch(() => null); check(t === "rotate(70 12 12)", w + "the wind's arrow stands beside its speed and points the way it blows", t); }
    if (width === 412) { await page.reload(); await page.waitForSelector("#stage", { state: "visible", timeout: 60000 }); await sleep(2500); await page.click('nav [data-go="air"]'); await sleep(500); check(on(await air()) === other, w + "the chosen runway is kept after a reload"); }
    await page.click('[data-end="1"]'); await page.click(`[data-rw="${L.rw[0][0]}"]`); await sleep(200); check(await page.evaluate(() => !(JSON.parse(localStorage.getItem("wtd:state")).rwy || {})[1]), w + "back to the suggestion follows the wind again");
    check(await page.locator(".apo").isVisible(), w + "what is on the ground is drawn, with its credit");
    // the routes' map: a drag moves everything by as much, two fingers and the wheel zoom about where they are, the button brings it back
    { const cv = page.locator(".apm canvas"), bx = await cv.boundingBox(), cx = Math.round(bx.x + bx.width / 2), cy = Math.round(bx.y + bx.height / 2), fit = page.locator("[data-fit]");
      const grab = k => page.evaluate(k => { const c = document.querySelector(".apm canvas"); (window.PIC = window.PIC || {})[k] = c.getContext("2d").getImageData(0, 0, c.width, c.height); }, k);
      const same = (a, b, dx, dy) => page.evaluate(([a, b, dx, dy]) => { const A = PIC[a], B = PIC[b], W = A.width, H = A.height; let n = 0, ok = 0; for (let y = Math.max(0, dy); y < Math.min(H, H + dy); y += 2) for (let x = Math.max(0, dx); x < Math.min(W, W + dx); x += 2) { const i = (y * W + x) * 4, j = ((y - dy) * W + x - dx) * 4; n++; if (Math.abs(B.data[i] - A.data[j]) + Math.abs(B.data[i + 1] - A.data[j + 1]) + Math.abs(B.data[i + 2] - A.data[j + 2]) < 24) ok++; } return +(ok / n).toFixed(3); }, [a, b, dx, dy]);
      await grab("a"); const hid = await fit.isHidden();
      await page.mouse.move(cx, cy); await page.mouse.down(); for (let i = 1; i <= 10; i++) await page.mouse.move(cx + 6 * i, cy - 4 * i); await page.mouse.up(); await sleep(150); await grab("b"); if (OUT) await shot("dragged");
      const moved = await same("a", "b", 120, -80), still = await same("a", "b", 0, 0); check(hid && await fit.isVisible() && moved > .97 && still < moved, w + "the airport map follows a drag", [hid, moved, still]);
      const cdp = await ctx.newCDPSession(page), touch = (type, d) => cdp.send("Input.dispatchTouchEvent", { type, touchPoints: d ? [{ x: cx - d, y: cy, id: 1 }, { x: cx + d, y: cy, id: 2 }] : [] });
      await touch("touchStart", 30); for (let d = 35; d <= 75; d += 5) await touch("touchMove", d); await touch("touchEnd"); await sleep(150); await grab("c"); if (OUT) await shot("zoomed");
      await page.mouse.move(cx, cy); await page.mouse.wheel(0, 100); await sleep(150); await grab("d");
      check(await same("b", "c", 0, 0) < .99 && await same("c", "d", 0, 0) < .995, w + "two fingers and the wheel zoom it", [await same("b", "c", 0, 0), await same("c", "d", 0, 0)]);
      await fit.click(); await sleep(150); await grab("e"); check(await fit.isHidden() && await same("a", "e", 0, 0) === 1, w + "a tap brings the airport back to the middle", await same("a", "e", 0, 0));
      const rw = await page.evaluate(() => { const c = document.querySelector(".apm canvas"), k = devicePixelRatio, n = Math.round(24 * k), d = c.getContext("2d").getImageData(c.width / 2 - n, c.height / 2 - n, 2 * n, 2 * n).data, ink = getComputedStyle(document.body).color.match(/\d+/g).map(Number); let m = 0; for (let i = 0; i < d.length; i += 4) if (ink.every((v, j) => Math.abs(d[i + j] - v) < 12)) m++; return m; }); check(rw > 20, w + "the airport's runways are in the middle", rw);
      for (let i = 0; i < 12; i++) await page.mouse.wheel(0, 100); const pull = async k => { for (let i = 0; i < 3; i++) { await page.mouse.move(bx.x + 20, bx.y + 60); await page.mouse.down(); await page.mouse.move(bx.x + bx.width - 20, bx.y + bx.height - 60, { steps: 4 }); await page.mouse.up(); } await sleep(150); await grab(k); };
      await pull("f"); if (OUT) await shot("edge"); await pull("g"); check(await same("f", "g", 0, 0) === 1, w + "it stops where the detail ends"); await fit.click(); await sleep(100);
      // close up: terminals, taxiways and gates, and back
      const near = page.locator("[data-in]"), hall = () => page.evaluate(() => { const c = document.querySelector(".apm canvas"), g = document.createElement("canvas").getContext("2d"); g.fillStyle = getComputedStyle(Object.assign(document.body.appendChild(document.createElement("i")), { style: "color:var(--hall)" })).color; g.fillRect(0, 0, 1, 1); const h = g.getImageData(0, 0, 1, 1).data, d = c.getContext("2d").getImageData(0, 0, c.width, c.height).data; let n = 0; for (let i = 0; i < d.length; i += 4) if (d[i] === h[0] && d[i + 1] === h[1] && d[i + 2] === h[2]) n++; return n / d.length * 400; });
      const h0 = await hall(), was = await near.isVisible(); await near.click(); await sleep(200); const h1 = await hall(); await shot("close"); check(was && h0 === 0 && h1 > 0.08 && await near.isHidden() && await fit.isVisible(), w + "one tap shows the airport close up, with its terminals", [was, h0, h1]);
      await page.mouse.move(cx, cy); for (let i = 0; i < 6; i++) await page.mouse.wheel(0, -300); await sleep(200); await shot("gates");
      // the streets go on past the airport's fence, and where they end the map goes no closer
      const count = (name, near, part) => page.evaluate(([name, near, part]) => { const c = document.querySelector(".apm canvas"), g = document.createElement("canvas").getContext("2d"); g.fillStyle = getComputedStyle(Object.assign(document.body.appendChild(document.createElement("i")), { style: `color:var(${name})` })).color; g.fillRect(0, 0, 1, 1); const h = g.getImageData(0, 0, 1, 1).data, d = c.getContext("2d").getImageData(0, 0, c.width, Math.round(c.height * part)).data; let n = 0; for (let i = 0; i < d.length; i += 4) if (Math.abs(d[i] - h[0]) + Math.abs(d[i + 1] - h[1]) + Math.abs(d[i + 2] - h[2]) <= near) n++; return n / d.length * 400; }, [name, near, part]);
      await fit.click(); await sleep(150); const s0 = await count("--block", 0, 1); await near.click(); await page.mouse.move(cx, cy); for (let i = 0; i < 6; i++) await page.mouse.wheel(0, -100); await sleep(700); const s2 = await count("--block", 0, 1); check(s0 < 0.02 && s2 > 0.3, w + "buildings and streets are drawn round the airport close up", [s0, s2]);
      const down = async () => { for (let k = 0; k < 6; k++) { await page.mouse.move(cx, cy - 100); await page.mouse.down(); await page.mouse.move(cx, cy + 120, { steps: 3 }); await page.mouse.up(); } await sleep(400); };
      await down(); await down(); await grab("i"); await shot("streets_end"); const s3 = await count("--street", 12, 0.3); await down(); await grab("j"); check(s3 > 0.05 && await same("i", "j", 0, 0) === 1, w + "a drag stops where the streets end", s3);
      // zooming in on a place far from the airport goes on, back towards it, and on the way in the roads never go missing
      await fit.click(); await sleep(150); const road = []; for (let i = 0; i < 9; i++) { await page.mouse.move(bx.x + 40, bx.y + bx.height - 90); await page.mouse.wheel(0, -100); await page.mouse.wheel(0, -100); await sleep(450); road.push(await count("--road", 30, 1)); if (i === 3) await shot("between"); }
      check(Math.min(...road) > 0.1, w + "main roads at every step in, also away from the airport", road.map(v => +v.toFixed(2)));
      await fit.click(); await sleep(150); await grab("h"); check(await same("a", "h", 0, 0) === 1 && await near.isVisible(), w + "and one tap goes back"); }
    check(await page.evaluate(() => !document.querySelector("#sh-air [aria-expanded], #sh-air details")), w + "nothing opens on a tap");
    await page.click("#flyBtn"); await sleep(300); check(/A350/.test(await page.innerText("#acCard")), w + "the aircraft is on the Flight sheet"); if (OUT) await page.screenshot({ path: path.join(OUT, `flight_${width}.png`) });
    check(!errs.length, w + "no page errors", errs); await ctx.close();
  }
  await browser.close(); process.exit(bad ? 1 : 0);
})();
