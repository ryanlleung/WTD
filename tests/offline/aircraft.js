// The aircraft card: the usual type, its size, and which aircraft flew on recent days. Synthetic only: flight TST123
// LAX-NRT with made-up registrations (X-…).
//   node tests/offline/aircraft.js [http://127.0.0.1:8765] [fixture dir] [out dir]   (prints PASS/FAIL lines)
const { chromium } = require("playwright");
const path = require("path"), fs = require("fs"), seal = require("./seal.js");
const BASE = process.argv[2] || "http://127.0.0.1:8765", DIR = process.argv[3] || "/tmp/wtd-offline", OUT = process.argv[4] || "/tmp/wtd-out";
const NOW = new Date("2030-01-15T07:00:00Z"), tdir = path.join(DIR, "WTD", "data", "tracks"), DAY = 864e5, d0 = Date.parse("2030-01-14T20:00:00Z");
const sleep = ms => new Promise(r => setTimeout(r, ms));
const pts = []; for (let i = 0; i <= 40; i++) { const f = i / 40; pts.push([+(33.9 + 1.9 * f + 22 * Math.sin(Math.PI * f)).toFixed(2), +(-118.4 - 101.2 * f).toFixed(2)]); }
const file = extra => ({ flight: "TST123", from: "LAX", to: "NRT", levels: [], flown: [], fetched: 1, tracks: [{ day: d0, src: "adsb.lol", ac: "B789 X-OLD", pts }], ...extra });
const wf = { name: "TST123", from: { code: "LAX", icao: "KLAX", name: "Los Angeles", lat: 33.943, lon: -118.408, tz: 2 }, to: { code: "NRT", icao: "RJAA", name: "Tokyo", lat: 35.765, lon: 140.386, tz: 230 },
  depMs: Date.parse("2030-01-15T09:00:00Z"), dur: 640, cruise: 370, follow: true, guess: true };
let bad = 0; const check = (ok, what, extra) => { console.log((ok ? "PASS " : "FAIL ") + what + (ok ? "" : "  " + JSON.stringify(extra))); if (!ok) bad++; };
(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  const browser = await chromium.launch();
  const run = async (f, { width = 412, dark = false, name = "TST123", baro = "", over = {} } = {}) => {
    seal(tdir, "TST123", f); seal(tdir, "LAX-NRT", { flight: "TST123" });
    const ctx = await browser.newContext({ viewport: { width, height: 915 }, deviceScaleFactor: 2, serviceWorkers: "block", colorScheme: dark ? "dark" : "light" });
    await ctx.clock.setFixedTime(NOW);
    const page = await ctx.newPage(), errors = []; page.on("pageerror", e => errors.push(String(e)));
    await page.addInitScript(`localStorage.setItem("wtd:wf", ${JSON.stringify(JSON.stringify({ ...wf, name, ...over }))})`);
    await page.goto(BASE + "/WTD/"); await sleep(4000); await page.click("#flyBtn"); await sleep(400);
    const r = await page.evaluate(() => { const c = document.getElementById("acCard"); return { hidden: c.hidden, fits: c.scrollHeight <= c.clientHeight + 1 && [...c.querySelectorAll("a")].every(a => a.getBoundingClientRect().bottom <= c.getBoundingClientRect().bottom + 0.5), text: c.innerText.replace(/\s+/g, " "), svg: !!c.querySelector(".acs"), chips: [...c.querySelectorAll(".acf a")].map(a => a.innerText.replace(/\s+/g, " ")),
      href: (c.querySelector(".acf a") || {}).href, wide: document.documentElement.scrollWidth - innerWidth, out: [...c.querySelectorAll("*")].some(e => e.getBoundingClientRect().right > c.getBoundingClientRect().right + 0.5) }; });
    if (!r.hidden) await page.locator("#acCard").screenshot({ path: path.join(OUT, `aircraft_${width}_${dark ? "dark" : "light"}_${r.chips.length}.png`) });
    if (baro) { await page.click("#flyBtn"); await page.click("#posBtn"); await page.click("#baroMore summary"); await page.fill("#baro", baro); await page.press("#baro", "Enter"); await sleep(300); r.baro = await page.textContent("#baroMsg"); }
    r.errors = errors; await ctx.close(); return r;
  };
  const planes = [["A359 X-AAA"], ["A359 X-AAB"], ["B77W X-WWW"], ["A359 X-AAC"], ["A359 X-AAA"], ["B77W X-WWV"], ["A359 X-AAD"]].map(([a], i) => [d0 - i * DAY, a]);
  for (const o of [{ width: 360 }, { width: 412, dark: true }]) {
    const r = await run(file({ planes }), o), w = o.width + " px: ";
    check(!r.hidden && /Airbus A350-900/.test(r.text) && r.svg, w + "the type flown most, with its drawing", r);
    check(/5 of 7 days/.test(r.text) && /67 × 65 m/.test(r.text) && /283 t/.test(r.text), w + "how often, size and weight", r);
    check(r.chips.length === 6 && /X-AAA$/.test(r.chips[0]) && /X-WWW B77W$/.test(r.chips[2]), w + "the last six aircraft, another type marked", r.chips);
    check(/\/X-AAA$/.test(r.href), w + "a tap opens photos of the aircraft", r.href);
    check(r.fits, w + "every aircraft stays above the next heading", r); check(r.wide <= 0 && !r.out && !r.errors.length, w + "nothing overflows, no page errors", r);
  }
  const none = r => !r.chips.length && !r.svg && (r.hidden || /Not known yet/.test(r.text));
  let r = await run(file({})); check(!r.hidden && /Boeing 787-9/.test(r.text) && r.chips.length === 1 && !/of \d+ days/.test(r.text), "an older route file: the aircraft on its paths", r);
  r = await run(file({ planes: [[d0, "ZZ9 X-<b>"]] })); check(!r.hidden && /ZZ9/.test(r.text) && !r.svg && /X-<b>/.test(r.text), "an unknown type shows its code", r);
  r = await run(file({ planes, pair: true })); check(none(r), "other flights' aircraft on the pair aren't shown as this one's", r);
  r = await run(file({ planes }), { name: "TST999" }); check(none(r), "nor for another number followed on the pair's paths", r);
  r = await run(file({ tracks: [{ day: d0, src: "adsb.lol", pts }] })); check(none(r), "nothing known: says so", r);
  const air = { baro: "800", over: { depMs: +NOW - 3 * 3600e3 } };
  r = await run(file({ planes }), air); check(/· A359$/.test(r.baro) && !r.errors.length, "an altitude from cabin pressure uses the card's type", r);
  r = await run(file({ planes, pair: true }), air); check(/^±[\d,]+ ft$/.test(r.baro), "and no type when the aircraft are another flight's", r);
  await browser.close(); console.log(bad ? `${bad} FAILED` : "all passed"); process.exit(bad ? 1 : 0);
})();
