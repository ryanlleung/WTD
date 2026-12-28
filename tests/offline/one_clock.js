// Every screen tells the same time: a time left typed in, a flight past the last forecast map, undo after I'm here. Also what the
// position button, the altitude beside the slider, a slow list of flights and the saved-for-offline line say.
// Synthetic only (make_fixture.py's copy, served by serve.py). Prints PASS/FAIL lines.
//   node tests/offline/one_clock.js [http://127.0.0.1:8765] [out dir]
const { chromium } = require("playwright");
const BASE = process.argv[2] || "http://127.0.0.1:8765", OUT = process.argv[3] || "";
const H = 3600e3, NOW = Date.parse("2030-01-15T07:00:00Z"), sleep = ms => new Promise(r => setTimeout(r, ms));
let bad = 0; const check = (ok, what, extra) => { console.log((ok ? "PASS " : "FAIL ") + what + (ok ? "" : "  " + JSON.stringify(extra))); if (!ok) bad++; };
const WF = { name: "TST123", from: { code: "LAX", icao: "KLAX", name: "Los Angeles", lat: 33.943, lon: -118.408, tz: 2 },
  to: { code: "NRT", icao: "RJAA", name: "Tokyo", lat: 35.765, lon: 140.386, tz: 230 }, depMs: NOW - 2 * H, dur: 640, cruise: 370, follow: false, src: "public" };
const tokyo = ms => new Date(ms).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit", timeZone: "Asia/Tokyo" }), utc = ms => new Date(ms).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit", timeZone: "UTC" });
const flat = s => s.replace(/\s+/g, " ");
(async () => {
  if (OUT) require("fs").mkdirSync(OUT, { recursive: true });
  const browser = await chromium.launch();
  const open = async (flight = {}, route) => {
    const ctx = await browser.newContext({ viewport: { width: 360, height: 780 }, serviceWorkers: "block", timezoneId: "UTC", locale: "en-US", colorScheme: "dark" }); await ctx.clock.setFixedTime(NOW);
    await ctx.route("https://**", r => r.abort()); if (route) await route(ctx);
    const p = await ctx.newPage(); p.errs = []; p.on("pageerror", e => p.errs.push(String(e)));
    await p.addInitScript(`localStorage.getItem("wtd:wf") || localStorage.setItem("wtd:wf", ${JSON.stringify(JSON.stringify({ ...WF, ...flight }))}); localStorage.getItem("wtd:flights") || localStorage.setItem("wtd:flights", ${JSON.stringify(JSON.stringify([{ ...WF, ...flight }]))})`);
    await p.goto(BASE + "/WTD/"); await p.waitForSelector("#stage", { state: "visible", timeout: 60000 }); await sleep(2500); return p;
  };
  const text = (p, id) => p.evaluate(i => document.getElementById(i).textContent.replace(/[\s\u202f]+/g, " ").trim(), id), state = p => p.evaluate(() => JSON.parse(localStorage.getItem("wtd:state") || "{}"));
  const at = async (p, ms) => { await p.clock.setFixedTime(ms); await p.evaluate(() => dispatchEvent(new Event("resize"))); await sleep(500); };
  const sheet = async (p, k) => { await p.click(`nav [data-go="${k}"]`); await sleep(500); const t = flat(await p.innerText("#sh-" + k)); await p.click('nav [data-go=""]'); return t; };
  const left = async (p, v) => { await p.click("#posBtn"); await p.fill("#ifeLeft", v); await p.click("#ifeGo"); await sleep(700); };
  const done = async p => { check(!p.errs.length, "no page errors", p.errs); await p.context().close(); };
  const slide = async (p, id, v) => { await p.$eval(id, (e, v) => { e.value = v; e.dispatchEvent(new Event("input", { bubbles: true })); }, v); await sleep(400); };
  await Promise.all([
    (async () => {   // the second entry has the flight behind the plan
      const p = await open({ depMs: NOW - 9 * H }); await left(p, "1:40"); await at(p, NOW + 10 * 60000); await left(p, "3:00");
      const land = NOW + 10 * 60000 + 3 * H, s = [await text(p, "nowLeft"), await text(p, "nowEnd")], w = await sheet(p, "wx"), a = await sheet(p, "air");
      check(s[0] === "3 h" && s[1] === "lands " + utc(land), "time left: the status lands when the screen says", s);
      check(w.includes(tokyo(land)) && a.includes(tokyo(land)), "so do Weather and Airports", [tokyo(land), w.slice(0, 80), a.slice(0, 80)]);
      await slide(p, "#mapT", 1000); check((await text(p, "mapTOut")).endsWith(utc(land)), "and the end of the time slider", await text(p, "mapTOut"));
      await at(p, land - 16 * 60000); check(await text(p, "nowLeft") === "16 min", "still in the air 16 min before", await text(p, "nowLeft"));
      await p.reload(); await sleep(2500); check(await text(p, "nowEnd") === "lands " + utc(land), "the same after a reload", await text(p, "nowEnd"));
      await at(p, land + 5 * 60000); check(await text(p, "nowCat") === "Landed" && await text(p, "nextHour") === "5 min ago", "landed after it", await text(p, "nextHour")); await done(p);
    })(),
    (async () => {   // past the last map: the real times everywhere, no turbulence missing
      const p = await open({ depMs: NOW + 5 * 24 * H }), tk = NOW + 5 * 24 * H + 20 * 60000, a = await sheet(p, "air");
      const s = { route: await text(p, "route"), end: await text(p, "nowEnd"), slider: await text(p, "mapTOut"), left: await text(p, "nowLeft"), cat: await text(p, "nowCat") };
      check([s.route, s.end, s.slider].every(x => x.includes(utc(tk))) && s.left === "in 5 days", "past the forecast: header, status and slider have the real takeoff", s);
      check(a.includes(tokyo(tk + 610 * 60000)) && s.cat !== "No data" && await p.isVisible("#xtIco"), "Airports too, with the forecast's last turbulence and the mark", [a.slice(0, 80), s.cat]);
      const cut = await p.evaluate(() => { const e = document.getElementById("route").parentNode; return e.scrollWidth - e.clientWidth; }); check(cut <= 0, "the header fits at 360", cut);
      if (OUT) await p.screenshot({ path: OUT + "/far.png" }); await done(p);
    })(),
    (async () => {   // undo gives the clock back
      const p = await open({ depMs: NOW - 20 * 60000 }), cut = await p.evaluate(() => { const e = document.getElementById("route").parentNode; return e.scrollWidth - e.clientWidth; }); check(cut <= 0, "the header fits at 360 with the flight's number", cut); await p.click("#posBtn"); await p.click("#tookOff"); const was = (await state(p)).takeoff; await at(p, NOW + H); await p.click('nav [data-go=""]');
      const b = await p.locator("#map").boundingBox(); await p.mouse.click(b.x + b.width * .3, b.y + b.height * .45); await sleep(400); await p.click("#pickHere"); await sleep(700); const mid = (await state(p)).takeoff;
      await p.click("#updMsg button.primary"); await sleep(700); const s = await state(p), n = await p.evaluate(() => Object.values(JSON.parse(localStorage.getItem("wtd:here") || "{}")).flat().length);
      check(was === NOW && mid !== was && s.takeoff === was && !n, "Undo after I'm here keeps the takeoff you gave", { was, mid, now: s.takeoff, n }); await done(p);
    })(),
    (async () => {   // an altitude set before takeoff; the one beside the slider is set as shown
      const p = await open({ depMs: NOW + 3 * H }); await p.click("#posBtn"); await p.locator("#altQuick button", { hasText: "36" }).click(); await sleep(300);
      check(await text(p, "posBtn") === "Clock", "the position button says where the position comes from", await text(p, "posBtn"));
      const row = await p.evaluate(() => new Set([...document.querySelectorAll("#altQuick button")].map(b => Math.round(b.getBoundingClientRect().top))).size); check(row === 1, "the levels are on one row", row);
      if (OUT) await p.screenshot({ path: OUT + "/position.png" });
      await p.click('nav [data-go=""]'); await slide(p, "#layerFl", 352); if (OUT) await p.screenshot({ path: OUT + "/fly.png" });
      const hit = await p.$eval(".fly", b => { const r = b.getBoundingClientRect(); let ok = r.width >= 44; for (let y = r.top + 1; y < r.bottom - 1; y += 2) ok = ok && b.contains(document.elementFromPoint(r.left + r.width / 2, y)); return ok; });
      check(hit, "the slider doesn't cover the button beside its altitude"); await p.click(".fly"); await sleep(300); check((await state(p)).fl === 352, "it sets the altitude shown", (await state(p)).fl);
      await p.click("#updMsg button.primary"); await sleep(300); check((await state(p)).fl === 360, "and Undo puts the one before back", (await state(p)).fl); await done(p);
    })(),
    (async () => {   // a list that takes 5 s; the flight on screen can be forgotten; nothing known of the aircraft
      const p = await open({ name: "" }, c => c.route("**/data/flights/L.json", async r => { await sleep(5000); await r.fulfill({ json: { airlines: { TSA: ["ZZ", "Example Air"] }, from: { LAX: { NRT: "TSA61,62" } } } }).catch(() => {}); }));
      await p.click("#flyBtn"); check(await p.isVisible("#acCard") && /Not known yet/.test(await text(p, "acBox")), "Aircraft says when nothing is known");
      check(await p.locator("#qSaved .del").count() === 1, "the flight on screen is in Recent, with its ×");
      await p.locator("#qFly button", { hasText: "Other" }).click(); await p.locator("#qFly button", { hasText: "ZZ61" }).waitFor({ timeout: 9000 }).catch(() => {}); check(/ZZ61/.test(await text(p, "qFly")), "a slow list of flights still arrives", await text(p, "qFly")); await done(p);
    })()
  ]);
  await browser.close(); process.exit(bad ? 1 : 0);
})();
