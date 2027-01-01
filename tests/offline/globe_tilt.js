// The globe seen at an angle: the flight and the turbulence stand on it at their heights, change with the time slider and end at
// the altitude slider; the World button
// shows the whole globe with its turbulence; one finger moves it, two tilt and zoom, and north stays up; the tilt button goes back to straight down. Synthetic flights.
//   node tests/offline/globe_tilt.js [http://127.0.0.1:8765] [out dir]   (prints PASS/FAIL lines)
const { chromium } = require("playwright");
const BASE = process.argv[2] || "http://127.0.0.1:8765", OUT = process.argv[3] || "", NOW = Date.parse("2030-01-15T07:00:00Z"), sleep = ms => new Promise(r => setTimeout(r, ms));
const idle = (p, id) => p.$eval(id, e => e.classList.contains("idle")), inMenu = async (p, id) => { await p.click("#ovBtn"); await p.click(id); if (await p.locator("#ovMenu").isVisible()) await p.click("#ovBtn"); };   // the map's buttons fade, they don't go; the view's own switches are in the layers menu
let bad = 0; const check = (ok, what, extra) => { console.log((ok ? "PASS " : "FAIL ") + what + (ok ? "" : "  " + JSON.stringify(extra))); if (!ok) bad++; };
const A = { LAX: { code: "LAX", icao: "KLAX", name: "Los Angeles", lat: 33.943, lon: -118.408, tz: 2 }, NRT: { code: "NRT", icao: "RJAA", name: "Tokyo", lat: 35.765, lon: 140.386, tz: 230 }, LHR: { code: "LHR", icao: "EGLL", name: "London", lat: 51.47, lon: -0.45, tz: 1 }, IST: { code: "IST", icao: "LTFM", name: "Istanbul", lat: 41.27, lon: 28.75, tz: 1 }, JFK: { code: "JFK", icao: "KJFK", name: "New York", lat: 40.64, lon: -73.78, tz: 2 }, QQA: { code: "QQA", icao: "QQQA", name: "North", lat: 14, lon: 10, tz: 1 }, QQB: { code: "QQB", icao: "QQQB", name: "South", lat: -14, lon: 10, tz: 1 }, HKG: { code: "HKG", icao: "VHHH", name: "Hong Kong", lat: 22.31, lon: 113.92, tz: 230 } };
const spy = () => { const C = CanvasRenderingContext2D.prototype, S = window.SPY = { hours: [] }, wrap = (k, f) => { const o = C[k]; C[k] = function (...a) { if (this.canvas.id === "map") f(a, this); return o.apply(this, a); }; };
  const start = () => { S.hours = []; S.rim = S.ring = null; }; wrap("clearRect", start); if (C.reset) wrap("reset", start); wrap("arc", a => { if (a[2] === 2.5) S.hours.push([a[0], a[1]]); if (a[2] === 8 && !S.ring) S.ring = [a[0], a[1]]; if (a[2] > 60) S.rim = [a[0], a[1], a[2]]; });
  if (window.NOGL) { const g = HTMLCanvasElement.prototype.getContext; HTMLCanvasElement.prototype.getContext = function (k, ...a) { return /webgl/.test(k) ? null : g.call(this, k, ...a); }; } };
(async () => {
  if (OUT) require("fs").mkdirSync(OUT, { recursive: true });
  const browser = await chromium.launch({ args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"] });
  const open = async (from, to, hours, dur, nogl, low) => {   // seven pages in software graphics at once: on a busy machine a click can take over 30 s
    const ctx = await browser.newContext({ reducedMotion: "reduce", viewport: { width: 412, height: 820 }, colorScheme: "dark", hasTouch: true, serviceWorkers: "block" }); await ctx.clock.setFixedTime(NOW); await ctx.route("https://**", r => r.abort());
    const p = await ctx.newPage(); p.setDefaultTimeout(90000); p.errs = []; p.on("pageerror", e => p.errs.push(String(e))); if (nogl) await p.addInitScript("window.NOGL = 1"); if (low) await p.addInitScript(() => { const P = WebGLRenderingContext.prototype, f = P.shaderSource; P.shaderSource = function (s, t) { if (t.includes("vec2(255.0, 3.0)")) window.LOW = 1; return f.call(this, s, t.replace("vec2(255.0, 3.0)", "vec2(254.9999, 3.0)")); }; }); await p.addInitScript(spy);
    const WF = { name: "TST123", from: A[from], to: A[to], depMs: NOW - hours * 3600e3, dur, cruise: 370, follow: false, src: "public" };
    await p.addInitScript(`localStorage.setItem("wtd:wf", ${JSON.stringify(JSON.stringify(WF))})`);
    await p.goto(BASE + "/WTD/"); await p.waitForSelector("#stage", { state: "visible", timeout: 60000 }); await sleep(1500); await p.click('[data-view="globe"]'); await sleep(900);
    p.box = await p.locator("#map").boundingBox(); p.cdp = await ctx.newCDPSession(p); return p;
  };
  const seen = p => p.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(() => r({ hours: SPY.hours, rim: SPY.rim })))));
  const gap = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
  const rough = p => p.evaluate(() => { const c = document.getElementById("map"), d = c.getContext("2d").getImageData(0, 0, c.width, c.height).data; let n = 0, h = 0; for (let i = 0; i < d.length; i += 4) if (d[i] > 130 && d[i] - d[i + 2] > 60) { n++; h = (h * 31 + i) % 1e9; } return [n, h]; });   // orange pixels
  const set = (p, id, f) => p.$eval("#" + id, (e, f) => { e.value = +e.min + (e.max - e.min) * f; e.dispatchEvent(new Event("input", { bubbles: true })); }, f);
  const fingers = async (p, from, to) => { const at = q => q.map((v, id) => ({ x: p.box.x + v[0], y: p.box.y + v[1], id })), send = (type, q) => p.cdp.send("Input.dispatchTouchEvent", { type, touchPoints: q });
    await send("touchStart", at(from)); for (let i = 1; i <= 12; i++) await send("touchMove", at(from.map((v, k) => [0, 1].map(j => v[j] + (to[k][j] - v[j]) * i / 12)))); await send("touchEnd", []); await sleep(200); };
  const short = async () => {
    const p = await open("LHR", "IST", -2, 220), s = await seen(p), hidden = id => p.$eval("#" + id, e => e.hidden);
    check(await p.getAttribute("#gTilt", "aria-pressed") === "true" && !await hidden("v3Box") && await hidden("layerBox"), "the globe opens at an angle, with the altitude cut");
    check(s.hours.every(q => q[0] > 0 && q[0] < p.box.width && q[1] > 52 && q[1] < p.box.height), "the whole flight is on the screen", s.hours);
    await set(p, "mapT", 0.5); await sleep(400); const a = await rough(p); if (OUT) await p.screenshot({ path: OUT + "/tilt.png" });
    await set(p, "mapT", 1); await sleep(400); const b = await rough(p); check(a[0] > 300 && a[1] !== b[1], "the turbulence stands there and changes with the time", [a, b]);
    await set(p, "v3Top", 0); await sleep(300); const c = await rough(p); check(c[0] < b[0] / 2, "the altitude slider cuts it off", [b, c]); await p.click("#v3All");
    await set(p, "mapT", 0.5); await sleep(500); await p.click("#zWorld"); await sleep(500); const w = await rough(p), k = await seen(p); if (OUT) await p.screenshot({ path: OUT + "/world.png" });
    check(await p.getAttribute("#gTilt", "aria-pressed") === "true" && await idle(p, "#zWorld") && k.rim[0] - k.rim[2] > 0 && k.rim[0] + k.rim[2] < p.box.width && k.rim[1] + k.rim[2] < p.box.height, "World: the whole globe, still at an angle", k.rim);
    await inMenu(p, "#gNear"); await sleep(500); const nr = await rough(p); check(w[0] > nr[0] * 3, "turbulence all over the globe; Near route keeps only the flight's", [w, nr]); await inMenu(p, "#gNear"); await p.click("#zFit"); await sleep(300); await set(p, "mapT", 1); await sleep(300);
    { const at = []; for (const f of [0.3, 0.45, 0.6, 0.75]) { await set(p, "mapT", f); await sleep(150); at.push((await seen(p)).hours[0]); } check(at.every(q => gap(q, at[0]) < 0.5), "the time slider: the globe stays still under the turbulence", at); await set(p, "mapT", 1); await sleep(300); }
    await inMenu(p, "#gTall"); await sleep(200); const t = await seen(p); check(t.hours[1][1] < s.hours[1][1] - 5, "the heights button makes it taller", [s.hours, t.hours]);
    await p.click("#tabAll"); await sleep(300); await set(p, "mapT", 0.9); await sleep(700); check((await rough(p))[1] !== b[1], "2 days: it follows the moment shown"); await p.click("#tabFlight");
    await inMenu(p, "#gTilt"); await sleep(300); const f = await seen(p); check(await hidden("v3Box") && !await hidden("layerBox") && f.hours.length > 1, "the tilt button: straight down, with the altitude slider", f);
    check(!p.errs.length, "no page errors", p.errs); await p.context().close();
  };
  const touch = async () => {
    const p = await open("LAX", "NRT", -2, 640), mid = [p.box.width / 2, p.box.height / 2 + 26], h0 = (await seen(p)).hours, on = h0[h0.length >> 1]; await p.mouse.move(p.box.x + on[0], p.box.y + on[1]); for (let i = 0; i < 6; i++) { await p.mouse.wheel(0, -100); await sleep(20); }
    let s = await seen(p); const i = s.hours.map((q, j) => [gap(q, mid), j]).sort((a, b) => a[0] - b[0])[0][1]; let was = s;
    await fingers(p, [mid], [[mid[0] + 60, mid[1] + 40]]); s = await seen(p); check(gap([was.hours[i][0] + 60, was.hours[i][1] + 40], s.hours[i]) < 20, "one finger: the ground moves with it", [was.hours[i], s.hours[i]]);
    was = s; const down = r => r[1] - p.box.height / 2 - 26;   // how far the globe's middle is below the screen's: more, the more it is tilted
    await fingers(p, [[150, 330], [250, 330]], [[150, 250], [250, 250]]); s = await seen(p); check(down(s.rim) / s.rim[2] > down(was.rim) / was.rim[2] + 0.1 && Math.abs(s.rim[2] - was.rim[2]) < 1, "two fingers up: it tilts, and doesn't zoom", [was.rim, s.rim]);
    was = s; await fingers(p, [[140, 260], [260, 260]], [[90, 260], [310, 260]]); s = await seen(p); check(s.rim[2] / was.rim[2] > 1.4 && Math.abs(down(s.rim) / s.rim[2] - down(was.rim) / was.rim[2]) < 0.01, "apart: it zooms, and doesn't tilt", [was.rim, s.rim]);
    was = s; const dir = h => Math.atan2(h[i + 1][1] - h[i][1], h[i + 1][0] - h[i][0]); await fingers(p, [[140, 260], [260, 260]], [[170, 200], [230, 320]]); s = await seen(p);
    check(Math.abs(Math.sin(dir(s.hours) - dir(was.hours))) < 0.03, "round: it doesn't turn", [dir(was.hours), dir(s.hours)]); await p.click("#zFit"); await sleep(200); check(await idle(p, "#zFit"), "the route button goes back to the whole flight");
    check(!p.errs.length, "gestures: no page errors", p.errs); await p.context().close();
  };
  const pole = async () => {                 // in the air, over the top of the world
    const p = await open("JFK", "HKG", 5, 930), m = [p.box.x + 200, p.box.y + 260]; await p.mouse.move(...m); for (let j = 0; j < 40; j++) { if (j % 2) await p.mouse.wheel(0, j < 24 ? -100 : 100); else { await p.mouse.down(); await p.mouse.move(m[0] + 30, m[1] + 60, { steps: 2 }); await p.mouse.up(); await p.mouse.move(...m); } }
    const s = await seen(p); check(s.rim && s.rim.every(Number.isFinite) && s.hours.flat().every(Number.isFinite) && !p.errs.length, "dragged and zoomed over the pole: nothing breaks", [s, p.errs]); await p.context().close();
  };
  const upright = async () => {              // a flight straight down a meridian: that stays upright on the screen while the globe is in the middle
    const p = await open("QQA", "QQB", -2, 240), W = p.box.width, m = [W / 2, p.box.height / 2 + 26], lean = s => { const h = s.hours, a = h[0], b = h[h.length - 1]; return [Math.abs(a[0] - W / 2), Math.abs(b[0] - W / 2), b[1] - a[1]]; }, ok = (l, t) => l[0] < t && l[1] < t && l[2] > 40;
    let l = lean(await seen(p)); check(ok(l, 2), "it opens with north up", l); if (OUT) await p.screenshot({ path: OUT + "/upright.png" });
    const go = (dx, dy) => fingers(p, [[m[0] - dx / 2, m[1] - dy / 2]], [[m[0] + dx / 2, m[1] + dy / 2]]);
    for (const [dx, dy] of [[90, 0], [0, 60], [-90, 0], [0, -60]]) await go(dx, dy); l = lean(await seen(p)); check(ok(l, 8), "dragged round in a square: north is still up", l);
    await p.click("#zFit"); await fingers(p, [[m[0] - 60, m[1]], [m[0] + 60, m[1]]], [[m[0] - 20, m[1] - 60], [m[0] + 20, m[1] + 60]]); l = lean(await seen(p)); check(ok(l, 8), "two fingers twisted: north is still up", l);
    await inMenu(p, "#gTilt"); await sleep(200); await fingers(p, [[m[0] - 60, m[1]], [m[0] + 60, m[1]]], [[m[0] - 20, m[1] - 60], [m[0] + 20, m[1] + 60]]); check(await p.getAttribute("#gTilt", "aria-pressed") === "false", "straight down, twisted: it doesn't tilt by itself");
    check(!p.errs.length, "north up: no page errors", p.errs); await p.context().close();
  };
  const top = async () => {                  // over the top of the world: it opens with both ends in sight and keeps the aircraft in view
    const p = await open("JFK", "HKG", 5, 930), W = p.box.width, H = p.box.height, on = q => q && q[0] > 10 && q[0] < W - 10 && q[1] > 10 && q[1] < H; let s = await seen(p); check(s.hours.length > 13 && s.hours.every(on), "over the pole: the whole flight is on the screen", s.hours); if (OUT) await p.screenshot({ path: OUT + "/top.png" });
    const m = [W / 2, H / 2]; await p.click("#zMe"); await sleep(200); await p.mouse.move(p.box.x + m[0], p.box.y + m[1]); for (let i = 0; i < 5; i++) { await p.mouse.wheel(0, -100); await sleep(20); }
    const out = []; for (let f = 0.1; f < 0.95; f += 0.05) { await set(p, "mapT", f); await sleep(60); const q = await p.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(() => r(SPY.ring))))); if (!on(q)) out.push([f, q]); }
    check(!out.length, "over the pole, zoomed in: the time slider keeps the aircraft on the screen", out); check(!p.errs.length, "over the pole: no page errors", p.errs); await p.context().close();
  };
  const plain = async () => { const p = await open("LHR", "IST", -2, 220, true); check(await p.$eval("#layerBox", e => !e.hidden) && await p.$eval("#gTilt", e => e.hidden) && !p.errs.length, "without a graphics chip: straight down, no tilt switch", p.errs); await p.context().close(); };
  const phone = async () => {                // a phone's chip reads whole numbers a hair low: that once drew one meridian's weather all round the world
    const q = await Promise.all([false, true].map(async low => { const p = await open("LAX", "NRT", -2, 640, false, low); await set(p, "mapT", 0.5); await p.click("#zWorld"); await sleep(1500);
      const d = await p.evaluate(() => { const c = document.getElementById("map"); return [...c.getContext("2d").getImageData(0, 0, c.width, c.height).data]; }), was = await p.evaluate(() => window.LOW); await p.context().close(); return [d, was]; }));
    let n = 0; for (let i = 0; i < q[0][0].length; i += 4) if (Math.abs(q[0][0][i] - q[1][0][i]) + Math.abs(q[0][0][i + 2] - q[1][0][i + 2]) > 40) n++;
    check(q[1][1] === 1 && n < 200, "a chip that rounds a little low draws the same picture", [q[1][1], n]); };
  const air = async () => {                  // in the air it opens on the whole flight too, not round the aircraft
    const p = await open("LHR", "JFK", 2, 480), s = await seen(p), on = q => q[0] > 30 && q[0] < p.box.width - 30 && q[1] > 52 && q[1] < p.box.height; if (OUT) await p.screenshot({ path: OUT + "/air.png" });
    check(s.hours.length === 7 && s.hours.every(on) && await idle(p, "#zFit"), "in the air: the whole flight is on the screen", s.hours);
    await p.click("#zMe"); await sleep(300); const m = await seen(p); check(gap(s.hours[3], m.hours[3]) > 40 && await idle(p, "#zMe"), "Me: round the aircraft", [s.hours, m.hours]); check(!p.errs.length, "in the air: no page errors", p.errs); await p.context().close();
  };
  await Promise.all([short(), touch(), pole(), air(), plain(), upright(), top()]); await phone(); await browser.close(); process.exit(bad ? 1 : 0);
})();
