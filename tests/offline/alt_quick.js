// The Alt button: a stepper and the usual cruise levels, each tap applied at once; Auto goes back to GPS/plan.
// Synthetic only (make_fixture.py's copy, served by serve.py). Prints PASS/FAIL lines.
//   node tests/offline/alt_quick.js [http://127.0.0.1:8765] [out dir]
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
  for (const width of [360, 412]) {
    const ctx = await browser.newContext({ viewport: { width, height: 915 }, serviceWorkers: "block" });
    await ctx.clock.setFixedTime(NOW);
    const page = await ctx.newPage(), errors = [];
    page.on("pageerror", e => errors.push(String(e)));
    await page.addInitScript(`if (!localStorage.getItem("wtd:wf")) localStorage.setItem("wtd:wf", ${JSON.stringify(JSON.stringify(WF))})`);
    await page.goto(BASE + "/WTD/"); await sleep(3000);
    const st = () => page.evaluate(() => ({ S: JSON.parse(localStorage.getItem("wtd:state") || "{}"), val: document.getElementById("altVal").textContent,
      btn: document.getElementById("altBtn").textContent, pop: !document.getElementById("altPop").hidden, sel: document.getElementById("alt").value,
      wide: document.documentElement.scrollWidth > innerWidth }));
    await page.click("#altBtn"); await sleep(200); let s = await st();
    check(s.pop && /ft/.test(s.val) && s.S.alt !== "fixed", `${width}: Alt opens the stepper showing the current level`, s);
    await page.click("#altQuick button:has-text('38')"); await sleep(300); s = await st();
    check(s.S.alt === "fixed" && s.S.fl === 380 && s.sel === "fixed" && /38k/.test(s.btn) && s.val === "38,000 ft", `${width}: one tap on 38 sets 38,000 ft`, s);
    await page.click("#altUp"); await page.click("#altUp"); await page.click("#altDn"); await sleep(300); s = await st();
    check(s.S.fl === 390 && s.val === "39,000 ft", `${width}: + + − steps by 1,000 ft`, s);
    if (width === 360) await page.locator(".acts").evaluate(e => e.parentElement.scrollIntoView());
    if (width === 360) await page.screenshot({ path: OUT + "/alt_pop.png", clip: await page.locator("#altPop").evaluate(e => { const r = e.parentElement.getBoundingClientRect(); return { x: r.x, y: r.y, width: r.width, height: r.height }; }) });
    await page.reload(); await sleep(2500); s = await st();
    check(s.S.fl === 390 && /39k/.test(s.btn), `${width}: kept after a reload`, s);
    await page.click("#altBtn"); await page.click("#altQuick button:has-text('Auto')"); await sleep(300); s = await st();
    check(s.S.alt === "auto" && s.sel === "auto" && s.btn.trim() === "Alt", `${width}: Auto goes back to GPS or plan`, s);
    const baro = async v => { await page.fill("#baro", v); await page.press("#baro", "Enter"); await sleep(300); return { ...await st(), msg: await page.textContent("#baroMsg") }; };
    s = await baro("1010");
    check(s.S.alt === "auto" && /fit/.test(s.msg), `${width}: a ground-level pressure sets nothing`, s);
    s = await baro("790"); const fl = s.S.fl;
    check(s.S.alt === "fixed" && fl >= 330 && fl <= 390 && /≈/.test(s.btn) && /^±\d,000 ft/.test(s.msg), `${width}: 790 hPa gives an estimate (FL${fl}, ${s.msg})`, s);
    if (width === 360) await page.locator("#altPop").evaluate(e => e.parentElement.scrollIntoView());
    if (width === 360) await page.screenshot({ path: OUT + "/alt_baro.png" });
    s = await baro("23.33");
    check(s.S.fl === fl, `${width}: the same in inHg`, s);
    await page.click("#altUp"); await sleep(300); s = { ...await st(), msg: await page.textContent("#baroMsg") };
    check(!/≈/.test(s.btn) && s.msg === "", `${width}: a level set by hand is no longer an estimate`, s);
    await page.click("#altQuick button:has-text('Auto')");
    // GPS with an altitude: the reading calibrates, and GPS stays in charge; without GPS the next reading uses it
    await ctx.grantPermissions(["geolocation"]);
    await page.evaluate(now => { navigator.geolocation.watchPosition = ok => { ok({ timestamp: now, coords: { latitude: 41.5, longitude: -139.5, accuracy: 20, altitude: 11278, speed: 240, heading: 290 } }); return 1; }; }, NOW);
    await page.click("#gpsBtn"); await sleep(500); s = await baro("800");
    check(s.S.alt === "auto" && s.S.baro && s.S.baro.cal > 8 && s.S.baro.cal < 9 && /Calibrated/.test(s.msg), `${width}: with GPS the reading only calibrates`, s);
    await ctx.clock.setFixedTime(NOW + 40 * 60000); await page.reload(); await sleep(2500);
    if (await page.locator("#altPop").isHidden()) await page.click("#altBtn");
    s = await baro("800");
    check(s.S.fl === 370 && /calibrated/.test(s.msg), `${width}: without GPS, the same reading gives the calibrated level`, s);
    check(!s.wide && !errors.length, `${width}: no sideways scroll, no page errors`, { wide: s.wide, errors });
    await ctx.close();
  }
  await browser.close(); process.exit(bad ? 1 : 0);
})();
