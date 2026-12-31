// A flight months away: how bumpy it usually is there at that time of year (site/usual/) instead of the last forecast map carried forward.
// Synthetic only (make_fixture.py's copy, served by serve.py), with made-up chances of its own. Prints PASS/FAIL lines.
//   node tests/offline/usual.js [http://127.0.0.1:8765] [out dir]
const { chromium } = require("playwright"), zlib = require("zlib");
const BASE = process.argv[2] || "http://127.0.0.1:8765", OUT = process.argv[3] || "";
const H = 3600e3, NOW = Date.parse("2030-01-15T07:00:00Z"), sleep = ms => new Promise(r => setTimeout(r, ms));
let bad = 0; const check = (ok, what, extra) => { console.log((ok ? "PASS " : "FAIL ") + what + (ok ? "" : "  " + JSON.stringify(extra))); if (!ok) bad++; };
const WF = { name: "TST123", from: { code: "LAX", icao: "KLAX", name: "Los Angeles", lat: 33.943, lon: -118.408, tz: 2 },
  to: { code: "NRT", icao: "RJAA", name: "Tokyo", lat: 35.765, lon: 140.386, tz: 230 }, dur: 640, cruise: 370, follow: false, src: "public" };
// made-up chances: light and moderate the same at every height and place
const chances = (light, mod) => { const n = 7 * 101 * 240, b = Buffer.alloc(2 * n, light); b.fill(mod, n); return zlib.gzipSync(b); };
(async () => {
  if (OUT) require("fs").mkdirSync(OUT, { recursive: true });
  const browser = await chromium.launch();
  const open = async (depMs, light, mod) => {
    const ctx = await browser.newContext({ viewport: { width: 360, height: 780 }, serviceWorkers: "block", timezoneId: "UTC", locale: "en-US", colorScheme: "dark" }); await ctx.clock.setFixedTime(NOW);
    const p = await ctx.newPage(); p.errs = []; p.asked = []; p.on("pageerror", e => p.errs.push(String(e)));
    await ctx.route("https://**", r => r.abort()); await ctx.route("**/usual/*.gz", r => { p.asked.push(r.request().url().split("/usual/")[1]); return r.fulfill({ body: chances(light, mod), contentType: "application/gzip" }); });
    await p.addInitScript(`localStorage.getItem("wtd:wf") || localStorage.setItem("wtd:wf", ${JSON.stringify(JSON.stringify({ ...WF, depMs }))})`);
    await p.goto(BASE + "/WTD/"); await p.waitForSelector("#stage", { state: "visible", timeout: 60000 }); await sleep(2500); return p;
  };
  const text = (p, id) => p.evaluate(i => document.getElementById(i).textContent.replace(/[\s\u202f]+/g, " ").trim(), id), seen = (p, id) => p.evaluate(i => !document.getElementById(i).hidden, id);
  const colours = (p, id) => p.evaluate(i => document.getElementById(i).style.background, id), done = async p => { check(!p.errs.length, "no page errors", p.errs); await p.context().close(); };
  const tap = async p => { const b = await p.locator("#map").boundingBox(); await p.mouse.click(b.x + b.width * .4, b.y + b.height * .6); await sleep(900); return (await p.innerText("#pickBody")).split("\n"); };
  await Promise.all([
    (async () => {   // hardly ever rough
      const p = await open(Date.parse("2030-07-16T10:00:00Z"), 2, 1), s = [await text(p, "nowCat"), await text(p, "nextHour"), await text(p, "nowLeft")];
      check(s[0] === "Smooth" && s[1] === "Usual in July: moderate 2 days in 10, ~25 min" && s[2] === "in 182 days", "the status: what is usual, on how many days, how long", s);
      check(p.asked.length && p.asked.every(x => x === "12.gz"), "the right half of the month is read", p.asked);
      check(!await seen(p, "xtIco") && !await seen(p, "lgJet"), "nothing of the last forecast or today's jet stream", await text(p, "route"));
      const t = await tap(p); check(t[0] === "Usually smooth" && t[1] === "Moderate 1 day in 100", "a tap says how often", t);
      await p.click('nav [data-go="wx"]'); await sleep(400); check((await p.innerText("#sh-wx")).includes("No forecast yet"), "Weather has no forecast for it", (await p.innerText("#sh-wx")).slice(0, 120)); await done(p);
    })(),
    (async () => {   // often rough
      const p = await open(Date.parse("2030-04-02T10:00:00Z"), 50, 30), s = [await text(p, "nowCat"), await text(p, "nextHour")];
      check(s[0] === "Bumps possible" && s[1].startsWith("Usual in April: moderate nearly every day, ~2 h 55"), "rough on most days: said so", s);
      check(!await seen(p, "lgSev") && await text(p, "lgMod") === "≥1 in 5" && await text(p, "lgLight") === "≥1 in 4", "the key says how often each colour means", [await text(p, "lgMod"), await text(p, "lgLight")]);
      const c = await colours(p, "mapTG"), t = await tap(p); check(new Set(c.match(/rgb\([^)]*\)|#[0-9a-f]+/g)).size === 2, "the time slider: moderate, and no data in the lowest part of the climb and descent", c); check(t[0] === "Moderate at times" && t[1] === "Moderate 3 days in 10", "a tap there too", t);
      if (OUT) await p.screenshot({ path: OUT + "/map.png" }); await p.click('nav [data-go="prof"]'); await sleep(800); check(await seen(p, "lgNone"), "the profile: no data below 18,000 ft"); if (OUT) await p.screenshot({ path: OUT + "/profile.png" });
      await p.click('nav [data-go=""]'); await p.click("#tabAll"); await sleep(1500); check(await seen(p, "lgSev") && await text(p, "lgMod") === "Mod", "2 days still shows the forecast maps", await text(p, "lgMod"));
      const max = await p.evaluate(() => document.getElementById("mapTOut").textContent); check(!/Apr/.test(max), "and ends with them", max);
      await p.reload(); await sleep(2500); check((await text(p, "nextHour")).startsWith("Usual in April"), "the same after a reload", await text(p, "nextHour")); await done(p);
    })(),
    (async () => {   // up to a day past the last map the last map is still the better guide
      const p = await open(NOW + 60 * H, 50, 30); check(!p.asked.length && !/Usual/.test(await text(p, "nextHour")) && await seen(p, "xtIco"), "just past the last map: that map, carried forward", [p.asked, await text(p, "nextHour")]); await done(p);
    })(),
  ]);
  await browser.close(); process.exit(bad ? 1 : 0);
})();
