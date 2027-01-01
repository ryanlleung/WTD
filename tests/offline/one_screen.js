// The one-screen layout: nothing scrolls at phone sizes either way up, the chart and both sliders share their columns, the
// three views and the sheets work, a warning on the route shows on the screen, and pressing every control breaks nothing.
// Synthetic only (make_fixture.py's copy, served by serve.py). Prints PASS/FAIL lines.
//   node tests/offline/one_screen.js [http://127.0.0.1:8765] [out dir]
const { chromium } = require("playwright");
const BASE = process.argv[2] || "http://127.0.0.1:8765", OUT = process.argv[3] || "";
const NOW = Date.parse("2030-01-15T07:00:00Z"), sleep = ms => new Promise(r => setTimeout(r, ms));
let bad = 0; const check = (ok, what, extra) => { console.log((ok ? "PASS " : "FAIL ") + what + (ok ? "" : "  " + JSON.stringify(extra))); if (!ok) bad++; };
const WF = { name: "TST123", from: { code: "LAX", icao: "KLAX", name: "Los Angeles", lat: 33.943, lon: -118.408, tz: 2 },
  to: { code: "NRT", icao: "RJAA", name: "Tokyo", lat: 35.765, lon: 140.386, tz: 230 }, depMs: NOW - 2 * 3600e3, dur: 640, cruise: 370, follow: false, src: "public" };
const sec = NOW / 1000, SIG = { fetched: sec - 600, sigmets: [{ hazard: "TURB", qual: "SEV", base: 30000, top: 40000, from: sec - 3600, to: sec + 4 * 3600, pts: [[60, -165], [60, -140], [30, -140], [30, -165]] }] };
(async () => {
  if (OUT) require("fs").mkdirSync(OUT, { recursive: true });
  const browser = await chromium.launch({ args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"] });
  const open = async (width, height, scheme, flight = WF, sig = SIG) => {
    const ctx = await browser.newContext({ reducedMotion: "reduce", viewport: { width, height }, colorScheme: scheme, serviceWorkers: "block" }); await ctx.clock.setFixedTime(NOW);
    await ctx.route("**/data/sigmet/latest.json", r => r.fulfill({ json: sig })); await ctx.route("https://**", r => r.abort());
    const page = await ctx.newPage(); page.setDefaultTimeout(90000); page.errs = []; page.on("pageerror", e => page.errs.push(String(e)));
    if (flight) await page.addInitScript(`localStorage.getItem("wtd:wf") || localStorage.setItem("wtd:wf", ${JSON.stringify(JSON.stringify(flight))})`);
    else await page.addInitScript(() => { const f = window.setTimeout; window.setTimeout = (g, ms, ...r) => f(g, ms === 2500 ? 60000 : ms, ...r); });   // the search stands in when the forecast takes over 2.5 s, which a busy machine can need (HOLD)
    await page.goto(BASE + "/WTD/"); if (flight) await page.waitForSelector("#stage", { state: "visible", timeout: 60000 }); await sleep(3000); return page;
  };
  const size = page => page.evaluate(() => {
    const r = s => document.querySelector(s).getBoundingClientRect(), nav = r("nav"), e = document.documentElement;
    return { side: e.scrollWidth - innerWidth, down: e.scrollHeight - innerHeight, nav: Math.round(innerHeight - nav.bottom), stage: Math.round(r("#stage").height), chart: Math.round(r("#chart").height), gap: Math.round(nav.top - r("#sliders").bottom),
      cut: [...document.querySelectorAll("#home button, .top button, nav button")].filter(b => b.getClientRects().length && (b.getBoundingClientRect().right > innerWidth + .5 || b.getBoundingClientRect().left < -.5)).map(b => b.id || b.textContent) };
  });
  const fits = async (w, h, scheme) => {
    const page = await open(w, h, scheme), s = await size(page);
    const ok = s => s.side <= 0 && s.down <= 0 && !s.nav && !s.gap && !s.cut.length, wide = w > h;   // on its side the profile is beside the map as well
    check(ok(s) && s.stage >= 120 && (wide && h > 480 ? s.chart >= 60 : !s.chart), `${w}×${h}: the map's screen fits`, s);
    if (OUT) await page.screenshot({ path: `${OUT}/${w}x${h}.png` });
    await page.click('nav [data-go="prof"]'); await sleep(400);
    const q = { ...await size(page), wide: await page.evaluate(() => document.getElementById("xs").clientWidth / innerWidth), map: await page.locator("#map").isVisible() };
    check(ok(q) && q.wide > .99 && q.chart >= 90 && !q.map, `${w}×${h}: the profile's screen is as wide as the phone and fits`, q);
    if (OUT) await page.screenshot({ path: `${OUT}/${w}x${h}_profile.png` });
    await page.click('nav [data-go=""]'); await sleep(300);
    const spot = {}; for (const [k, b] of [["map", 'nav [data-go=""]'], ["prof", 'nav [data-go="prof"]'], ["air", 'nav [data-go="air"]'], ["wx", 'nav [data-go="wx"]'], ["set", 'nav [data-go="set"]'], ["fly", "#flyBtn"], ["pos", "#posBtn"]]) {
      await page.click(b); await sleep(150);
      const o = await page.evaluate(() => { const e = ["updMsg"].map(i => document.getElementById(i)), h = e.map(x => x.hidden), box = x => { const r = x.getBoundingClientRect(); return [r.left, r.right, r.top, r.bottom].map(Math.round); };
        e.forEach(x => { x.hidden = false; }); const at = e.map(box).join(); e.forEach((x, i) => { x.hidden = h[i]; }); return at; });
      (spot[o] = spot[o] || []).push(k); }
    check(Object.keys(spot).length === 1, `${w}×${h}: the notices are in one place and one size on every tab`, spot);
    await page.click('nav [data-go=""]'); await sleep(300);
    return page;
  };
  const jobs = [[360, 640, "light"], [800, 360, "dark"], [411, 731, "light"]].map(async a => { const p = await fits(...a); check(!p.errs.length, `${a[0]}×${a[1]}: no page errors`, p.errs); await p.context().close(); });
  // a laptop: a panel on the left with one page always open, the map never covered, the profile under it, the altitude slider upright at the profile's heights
  for (const [w, h] of [[900, 640], [1280, 800], [1920, 1000]]) jobs.push((async () => {
    const p = await open(w, h, "light"), seen = [], tag = `${w}×${h} laptop: `;
    const look = () => p.evaluate(() => { const r = s => { const b = document.querySelector(s).getBoundingClientRect(); return { l: b.left, r: b.right, t: b.top, b: b.bottom }; }, e = document.documentElement, st = r("#stage"), sh = [...document.querySelectorAll(".sheet")].filter(x => x.getClientRects().length), q = sh[0] && sh[0].getBoundingClientRect();
      return { on: document.querySelector("main").dataset.sheet, n: sh.length, st, over: q ? q.right - st.l : 0, foot: q ? innerHeight - q.bottom : 9, scroll: [e.scrollWidth - innerWidth, e.scrollHeight - innerHeight], side: sh[0] ? sh[0].scrollWidth - sh[0].clientWidth : 9, chart: r("#chart"), mapT: r("#mapTG"), alt: r("#layerFlG"), inert: document.getElementById("home").inert,
        cut: [...document.querySelectorAll("main button")].filter(b => b.getClientRects().length && !b.closest(".sheet") && (b.getBoundingClientRect().right > innerWidth + .5 || b.getBoundingClientRect().left < -.5)).map(b => b.id || b.textContent) }; });
    const pages = [["wx", null], ["air", 'nav [data-go="air"]'], ["set", 'nav [data-go="set"]'], ["fly", "#flyBtn"], ["pos", "#posBtn"], ["set", "#posBtn"]];   // the last: closing Position goes back to the page before it
    for (const [k, b] of pages) { if (b) { await p.click(b); await sleep(400); } const o = await look(); seen.push(o);
      check(o.on === k && o.n === 1 && Math.abs(o.over) < 1 && Math.abs(o.foot) < 1 && o.side <= 0 && !o.inert && !o.cut.length && o.scroll.every(v => v <= 0) && o.st.l === seen[0].st.l && o.st.b === seen[0].st.b, tag + k + " stands beside the map", o); if (OUT) await p.screenshot({ path: `${OUT}/laptop_${w}_${k}.png` }); }
    const o = seen[0]; check(o.st.r === w && o.st.t === 0 && o.chart.t >= o.st.b - 1 && o.chart.l === o.st.l && Math.abs(o.mapT.l - o.chart.l - 12) < 1 && Math.abs(o.chart.r - o.mapT.r - 12) < 1 && o.alt.l >= o.chart.r && o.alt.b - o.alt.t > o.alt.r - o.alt.l, tag + "the profile is under the map, the time slider under it, the altitude slider upright beside it", o);
    await p.locator("#layerFl").focus(); await p.keyboard.press("ArrowDown"); const a = o.alt; await p.mouse.click((a.l + a.r) / 2, (a.t + a.b) / 2); await sleep(300);
    const y = await p.evaluate(() => { const e = document.getElementById("layerFl"), r = i => document.getElementById(i).getBoundingClientRect(), t = r("layerFlG"), l = r("xsA"); return { v: (e.value - e.min) / (e.max - e.min), line: l.top - (t.bottom - (e.value - e.min) / (e.max - e.min) * (t.bottom - t.top)) }; });
    check(Math.abs(y.v - .5) < .04 && Math.abs(y.line) < 2.5, tag + "the chart's altitude line stands at the slider's thumb", y);
    await p.click("#flyBtn"); await p.keyboard.press("Escape"); await sleep(300); check((await look()).on === "set", tag + "Escape closes Flight, not the page under it"); await p.keyboard.press("Escape"); await sleep(200); check((await look()).on === "set", tag + "Escape leaves the page open");
    for (const v of ["globe", "3d", "flat"]) { await p.click(`[data-view="${v}"]`); await sleep(400); } await p.click("#ovBtn"); check(await p.locator(".ov:visible").count() === 13, tag + "views and layers menu work"); await p.click("#ovBtn");
    const n = await p.evaluate(() => { const w = document.getElementById("warnTop").getBoundingClientRect(), s = document.getElementById("stage").getBoundingClientRect(), c = document.getElementById("mapCtl").getBoundingClientRect(); return [w.height, w.left - s.left, s.bottom - w.bottom, c.left - w.right]; }); check(n[0] >= 44 && n[1] >= 0 && n[2] > 0 && n[3] >= 0, tag + "the warning stands at the foot of the map", n);
    await p.setViewportSize({ width: 412, height: 820 }); check(await p.waitForFunction(() => !document.querySelector("main").dataset.sheet, null, { timeout: 40000 }).then(() => true, () => false) && await p.locator("#map").isVisible(), tag + "made narrow, it is the phone's map", await p.evaluate(() => [document.querySelector("main").dataset.sheet, innerWidth, innerHeight, matchMedia("(min-width:900px) and (min-height:601px)").matches, document.getElementById("stage").dataset.v])); check(!p.errs.length, tag + "no page errors", p.errs); await p.context().close();
  })());
  jobs.push((async () => {
    // no flight yet: the world's turbulence, a way to find a flight, and nothing that needs one
    const look = p => p.evaluate(() => { const v = s => [...document.querySelectorAll(s)].filter(b => b.getClientRects().length), c = document.getElementById("map"), g = c.getContext("2d").getImageData(0, 0, c.width, c.height).data; let blue = 0;
      for (let i = 0; i < g.length; i += 4) blue += g[i + 2] > 150 && g[i + 2] > g[i] + 50; const e = document.documentElement;
      return { nav: v("nav button").map(b => b.textContent.trim()).join(), sheet: v(".sheet").map(b => b.id).join(), gone: v("#status, #chart, #tabAll, [data-view='3d'], #zFit").map(b => b.id || b.dataset.view), blue, scroll: [e.scrollWidth - innerWidth, e.scrollHeight - innerHeight], text: /NaN|undefined/.test(document.body.innerText), title: document.getElementById("title").textContent }; });
    const small = async (w, h) => { const p = await open(w, h, "dark", null); let s = await look(p); for (let i = 0; i < 40 && (s.sheet || s.blue <= 500); i++) { await sleep(500); s = await look(p); }   // a busy machine takes longer than 3 s
      check(s.nav === "Map,Flight,Setup" && !s.sheet && !s.gone.length && s.blue > 500 && s.scroll.every(x => x <= 0) && !s.text, `${w}×${h}, no flight yet: the world map, with the search above it`, s); return p; };
    const p = await small(412, 820); await (await small(360, 640)).context().close();
    await p.click('nav [data-go="set"]:visible'); check(await p.locator("#updNow").isVisible(), "Setup opens without a flight"); await p.click('nav [data-go=""]:visible');
    const box = await p.locator("#map").boundingBox(); await p.mouse.click(box.x + 200, box.y + 250); await sleep(600); check(await p.locator("#pickBox").isVisible(), "a tap on the world map says what is there");
    await p.click('[data-view="globe"]'); await sleep(1500); check(await p.locator("#map").isVisible() && !p.errs.length, "the globe works without a flight", p.errs);
    await p.click("#findGo"); check(await p.locator("#qFrom").isVisible(), "the search opens the Flight sheet");
    await p.fill("#qFrom", "LAX"); await p.press("#qFrom", "Enter"); await p.fill("#qTo", "NRT"); await p.press("#qTo", "Enter"); await p.click("#qAny"); await p.waitForSelector("#status", { state: "visible", timeout: 30000 }); await sleep(1500);
    const f = await look(p); check(/LAX.*NRT/.test(f.title) && !f.sheet && !await p.locator("#findGo").isVisible() && !p.errs.length, "a flight chosen takes the world map's place", [f, p.errs]); await p.context().close();
    const l = await open(1440, 800, "light", null), t = await look(l); check(t.nav === "Flight,Setup" && t.sheet === "sh-fly" && !t.gone.length && t.scroll.every(x => x <= 0) && !l.errs.length, "laptop, no flight yet: the search in the panel, the world map beside it", [t, l.errs]); await l.context().close();
  })());
  jobs.push((async () => {   // no takeoff time given: a small mark on the time in the header, no bar; a tap on it opens Flight
    const p = await open(412, 820, "dark", { ...WF, guess: true }), g = p.locator("#route .guess"), m = await p.evaluate(() => { const x = s => { const r = document.querySelector(s).getBoundingClientRect(); return [r.left, innerWidth - r.right]; };
      return [x("#flyBtn")[0], x("#fresh")[1], x("#dial")[0], x(".ctl")[0], x("#mapCtl")[1], x("#mapTG")[0], x("#mapTG")[1], x("#mapNow")[1]]; });
    check(await p.innerText("#nowLeft") === "Takeoff?", "and not counted down to", await p.innerText("#status"));
    check(/\?$/.test(await g.innerText()) && !/example/i.test(await p.innerText("main")), "a guessed takeoff time is marked in the header only");
    check(m.every(v => Math.abs(v - m[0]) < .6), "one margin for the header, status, map buttons and sliders", m);
    if (OUT) await p.screenshot({ path: `${OUT}/guess.png` });
    await g.click(); check(await p.locator(".f.guess #fDep").isVisible(), "a tap on it opens Flight, the time marked"); await p.context().close();
  })());
  jobs.push((async () => {   // a zoomed map keeps its size when what fits the whole route changes under it (past routes arriving, another runway; here the screen's width)
    const p = await open(412, 820, "dark", { ...WF, depMs: NOW + 5 * 3600e3 }), at = () => p.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(() => r(window.SCALE)))));
    await p.addInitScript(() => { const P = CanvasRenderingContext2D.prototype, T = P.transform; P.transform = function (...a) { if (this.canvas.id === "map") window.SCALE = -a[3]; return T.apply(this, a); };
      localStorage.setItem("wtd:land", "[[[[100,30],[100,60],[140,60],[140,30],[100,30]]]]"); });   // pixels per degree, read from how it draws a made-up land
    await p.reload(); await p.waitForSelector("#stage", { state: "visible" }); await sleep(1500);
    const fit = await at(), m = await p.locator("#map").boundingBox(); await p.mouse.move(m.x + 200, m.y + 250); for (let i = 0; i < 3; i++) await p.mouse.wheel(0, -100); await sleep(300);
    const a = await at(); await p.setViewportSize({ width: 340, height: 820 }); await sleep(500); const b = await at(); await p.click("#zFit"); await sleep(300); const c = await at();
    check(a > 1.5 * fit && Math.abs(b / a - 1) < .001 && c < fit, "a zoomed map keeps its size when the route's own fit changes; the route button fits it again", [fit, a, b, c]); await p.context().close();
  })());
  await Promise.all(jobs);

  const page = await fits(412, 820, "dark");
  const set = (id, f) => page.$eval("#" + id, (e, f) => { e.value = +e.min + (e.max - e.min) * f; e.dispatchEvent(new Event("input", { bubbles: true })); }, f);
  await page.click('nav [data-go="prof"]'); await sleep(300); await set("mapT", 0.4); await set("layerFl", 0.5); await sleep(400);
  const al = await page.evaluate(() => { const r = i => document.getElementById(i).getBoundingClientRect(), t = r("mapTG"), a = r("layerFlG"), x = r("xsT"), h = r("xsA");
    return { line: x.left + x.width / 2 - (t.left + 0.4 * t.width), left: h.left, right: h.right - innerWidth, same: [a.left - t.left, a.width - t.width], ends: r("mapNow").width - r("layerMine").width }; });
  check(Math.abs(al.line) < 1.5 && Math.abs(al.left) < 1 && Math.abs(al.right) < 1 && !al.same[0] && !al.same[1] && !al.ends, "the chart's time line stands over the slider's thumb, and the tracks match", al);
  const col = await page.evaluate(() => ["mapTG", "layerFlG"].map(i => (document.getElementById(i).style.background.match(/rgb/g) || []).length)); check(col.every(n => n > 2), "the tracks are coloured by turbulence", col);
  { const on = []; for (const k of ["prof", "air", "wx", "set"]) { await page.dblclick(`nav [data-go="${k}"]`); on.push(await page.evaluate(() => document.querySelector("main").dataset.sheet)); }
    check(on.join() === "prof,air,wx,set", "a second tap on a tab leaves it open", on); await page.click('nav [data-go="prof"]'); await sleep(300); }
  await page.click("#mapNow"); await page.click("#layerMine"); await sleep(300);
  check(await page.evaluate(() => document.getElementById("xsT").hidden && document.getElementById("xsA").hidden), "back to now and my altitude: the lines go");
  await page.keyboard.press("Escape"); await sleep(300); check(await page.locator("#map").isVisible() && !await page.locator("#xs").isVisible(), "Escape (Android's back) goes from the profile to the map");
  check(/turbulence/i.test(await page.locator("#warnTop").textContent()) && await page.locator("#warnTop").isVisible(), "a warning ahead shows on the screen", await page.locator("#warnTop").textContent());
  { const p = await open(412, 820, "light", { ...WF, depMs: NOW - 3.5 * 3600e3 }), w = await p.evaluate(() => [document.getElementById("nowCat").textContent, document.getElementById("nextHour").textContent, document.querySelectorAll("#mapTW i").length]);
    check(w[0] === "Severe possible" && /^forecast/.test(w[1]) && w[2] === 1, "inside a warning the big status and the time slider say so too", w); await p.context().close(); }
  { const p = await open(360, 640, "dark", { ...WF, depMs: NOW + 3 * 3600e3 }, { ...SIG, sigmets: [] }), w = await p.evaluate(() => { const r = i => document.getElementById(i).getBoundingClientRect(); return [nowCat.textContent, nextHour.textContent, r("nowCat").right - document.getElementById("nowLeft").parentNode.getBoundingClientRect().left, r("nowCat").height, document.querySelectorAll("#status svg").length]; });
    check(w[0] === "Bumps possible" && /^moderate (at takeoff|after .+), ~\d/.test(w[1]) && w[2] < 0 && w[3] < 30 && !w[4], "a moderate patch is bumps possible on one line, with how strong and about how long, and no icon", w); await p.context().close(); }
  { const p = await open(360, 640, "light", { ...WF, depMs: NOW - 0.7 * 3600e3 }, { ...SIG, sigmets: [] }), w = await p.innerText("#nextHour"); await p.click('nav [data-go="prof"]'); await sleep(400); if (OUT) await p.screenshot({ path: `${OUT}/give_or_take.png` });
    console.log("  status in flight: " + w); check(!/\d h/.test(w) || /±\d+/.test(w), "a change an hour or more ahead has its give or take", w); check(!p.errs.length, "and the profile with it", p.errs); await p.context().close(); }
  { const o = await page.evaluate(() => { const r = i => document.getElementById(i).getBoundingClientRect(), w = r("warnTop"); return [w.top - r("status").bottom, r("sliders").top - w.bottom, r("mapCtl").left - w.right]; });
    check(o[0] > 100 && o[1] >= 0 && o[1] < 20 && o[2] >= 0, "it stands at the foot of the map, clear of the status, the sliders and the map's buttons", o);
    const at = () => page.evaluate(() => { const e = ["updMsg"].map(i => document.getElementById(i)), h = e.map(x => x.hidden), w = document.getElementById("warnTop").getBoundingClientRect(), c = [...document.querySelectorAll("#stage .ctl")].filter(x => x.getClientRects().length).map(x => x.getBoundingClientRect());
      e.forEach(x => { x.hidden = false; }); const hs = [document.getElementById("warnTop"), ...e].map(x => x.offsetHeight); e.forEach((x, k) => { x.hidden = h[k]; });
      return { y: Math.round(w.bottom), hs, clash: c.some(b => b.left < w.right && b.right > w.left && b.top < w.bottom && b.bottom > w.top) }; });
    const all = []; for (const v of ["globe", "3d", "flat"]) { await page.click(`[data-view="${v}"]`); await sleep(300); all.push(await at()); }
    check(all.every(a => a.y === all[0].y && !a.clash && a.hs.every(h => h === 44)), "every notice is as high as the buttons and at the same place in all three views", all); }
  await page.click("#warnTop"); check(await page.locator("#wxFig .wxl.hot").first().waitFor({ timeout: 2000 }).then(() => true, () => false), "a tap on it opens Weather");
  await page.keyboard.press("Escape"); await sleep(200); check(await page.locator("#stage").isVisible() && !await page.locator(".sheet:visible").count(), "Escape (Android's back) closes the sheet");
  // 2 days: the whole route, and moving the time leaves the view and the altitude alone
  const spot = async () => { await page.mouse.click(150, 420); await sleep(450); const at = await page.getAttribute("#pickBody", "data-at"); await page.click("#pickX"); return { at, fl: await page.inputValue("#layerFl"), alt: await page.innerText("#layerOut") }; };
  if (OUT) await page.screenshot({ path: `${OUT}/flight_tab.png` }); await page.click("#tabAll"); await sleep(400); const two = []; for (const f of [0.1, 0.17, 0.3, 0.9]) { await set("mapT", f); await sleep(200); two.push(await spot()); }
  check(two.every(t => JSON.stringify(t) === JSON.stringify(two[0])) && /cruise/.test(two[0].alt), "2 days: moving the time moves neither the map nor the altitude", two);
  if (OUT) await page.screenshot({ path: `${OUT}/two_days.png` }); await page.click("#tabFlight"); await sleep(300); if (OUT) await page.screenshot({ path: `${OUT}/flight_tab2.png` });
  const ink = id => page.evaluate(id => { const c = document.getElementById(id), d = c.getContext("2d").getImageData(0, 0, c.width, c.height).data; let n = 0; for (let i = 3; i < d.length; i += 4) n += d[i] > 0; return n; }, id);
  for (const [v, id] of [["globe", "map"], ["3d", "v3"], ["flat", "map"]]) {
    await page.click(`[data-view="${v}"]`); await sleep(700);
    const s = await page.evaluate(() => ({ map: getComputedStyle(document.getElementById("mapFig")).visibility, d3: getComputedStyle(document.getElementById("v3Card")).visibility, cut: !document.getElementById("v3Box").hidden, near: !document.getElementById("v3Ctl").hidden }));
    check(await ink(id) > 1000 && (v === "3d") === (s.d3 === "visible") && (v === "3d") === (s.map === "hidden") && s.cut === (v !== "flat") && s.near === (v === "3d"), v + ": drawn, with its own controls", s);
    if (OUT) await page.screenshot({ path: `${OUT}/view_${v}.png` });
    await page.click("#ovBtn"); const n = await page.locator(".ov:visible").count(); check(v === "3d" ? n === 6 : v === "globe" ? n === 13 : n === 13, `${v}: the layers menu lists what can be seen (${n})`); await page.click("#ovBtn");
  }
  // the buttons over the map: the same places in every view, zoomed in or not, before a flight and in the air (1 Jan 2027, Ryan: "some e buttons also appear and disappear")
  await Promise.all([[412, 820, 5], [360, 640, -3], [800, 360, -3]].map(async ([w, h, ago]) => { const p = await open(w, h, "light", { ...WF, depMs: NOW - ago * 3600e3 }), seen = [];
    const at = () => p.evaluate(() => [...document.querySelectorAll("#stage>.ctl>*")].map(e => e.getBoundingClientRect()).filter(q => q.width).map(q => [q.left, q.top, q.width, q.height].map(Math.round).join()).join(" "));
    for (const v of ["flat", "globe", "3d"]) { await p.click(`[data-view="${v}"]`); await sleep(500); seen.push(await at()); const m = await p.locator("#stage").boundingBox(); await p.mouse.move(m.x + m.width / 2, m.y + m.height / 2);
      for (let i = 0; i < 3; i++) await p.mouse.wheel(0, -240); await sleep(500); seen.push(await at()); const c = v === "3d" ? ["#v3Me", "#v3Reset"] : ["#zMe", "#zFit"];
      for (const b of c) { await p.click(b); await sleep(700); seen.push(await at()); check(await p.$eval(b, e => e.classList.contains("idle")), `${w}×${h} ${v}: ${b} fades once it is done`); } }
    check(seen[0].split(" ").length === 6 && seen.every(x => x === seen[0]), `${w}×${h}: the map's buttons stay where they are in every view`, seen); check(!p.errs.length, `${w}×${h}: no page errors`, p.errs); await p.context().close(); }));
  // every control there is, in every view and sheet
  const skip = new Set(["hereMap", "hardReload", "updNow", "keep", "full", "install", "file"]);
  for (const v of ["flat", "globe", "3d"]) { await page.click(`[data-view="${v}"]`); await page.click("#ovBtn");
    for (const b of await page.locator("#ovMenu button:visible, .ctl button:visible:not([data-view]):not(#ovBtn)").elementHandles()) if (await sleep(60), await b.isVisible()) await b.click({ timeout: 3000 }).catch(e => page.errs.push(v + " " + String(e).split("\n")[0]));
    await page.click("#tabFlight"); await set("mapT", 1); await set("mapT", 0); if (v === "3d") await set("v3Top", 0.6); else { await page.mouse.click(200, 300); await page.mouse.wheel(0, -300); } await sleep(150); }
  for (const k of ["fly", "pos", "air", "wx", "set"]) { await page.evaluate(() => { const b = document.querySelector(".sheet:not([hidden]) [data-close]"); if (b) b.click(); }); await page.click(k === "fly" ? "#flyBtn" : k === "pos" ? "#posBtn" : `nav [data-go="${k}"]:visible`);
    for (const b of await page.locator(`#sh-${k} summary:visible, #sh-${k} button:visible:not([data-close]):not(.rf):not([aria-label="Forget this flight"])`).all()) { const id = await b.getAttribute("id").catch(() => null); if (!skip.has(id) && await b.isVisible() && await b.isEnabled({ timeout: 500 }).catch(() => false)) await b.click({ timeout: 3000 }).catch(() => {}); }
    const s = await page.evaluate(k => { const e = document.getElementById("sh-" + k); return { side: e.scrollWidth - e.clientWidth, text: /NaN|undefined|\[object/.test(document.body.innerText) }; }, k); check(s.side <= 0 && !s.text, `${k}: every button pressed, nothing sideways or garbled`, s); }
  check(!page.errs.length, "no page errors", page.errs);
  await browser.close(); process.exit(bad ? 1 : 0);
})();
