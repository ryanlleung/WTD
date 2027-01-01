// Warnings and lightning on the globe (and the flat map) don't blink: while it is still, turned, zoomed or redrawn, an icon only goes at the
// rim, by zooming out, or when its warning ends, and an area shrinks smoothly as it goes round the back. 60 made-up warnings, made-up lightning, synthetic flight.
//   node tests/offline/globe_warnings.js [http://127.0.0.1:8765] [out dir]   (prints PASS/FAIL lines)
const { chromium } = require("playwright");
const BASE = process.argv[2] || "http://127.0.0.1:8765", OUT = process.argv[3] || "";
const NOW = Date.parse("2030-01-15T07:00:00Z"), sec = NOW / 1000, H = 3600, sleep = ms => new Promise(r => setTimeout(r, ms));
const idle = (p, id) => p.$eval(id, e => e.classList.contains("idle")), inMenu = async (p, id) => { await p.click("#ovBtn"); await p.click(id); if (await p.locator("#ovMenu").isVisible()) await p.click("#ovBtn"); };   // the map's buttons fade, they don't go; the view's own switches are in the layers menu
let bad = 0; const check = (ok, what, extra) => { console.log((ok ? "PASS " : "FAIL ") + what + (ok ? "" : "  " + JSON.stringify(extra))); if (!ok) bad++; };
const WF = { name: "TST123", from: { code: "LAX", icao: "KLAX", name: "Los Angeles", lat: 33.943, lon: -118.408, tz: 2 }, to: { code: "NRT", icao: "RJAA", name: "Tokyo", lat: 35.765, lon: 140.386, tz: 230 }, depMs: NOW - 2 * H * 1000, dur: 640, cruise: 370, follow: false, src: "public" };
let seed = 7; const rnd = () => (seed = seed * 16807 % 2147483647) / 2147483647, kinds = ["TS", "TS", "TS", "TURB", "ICE", "VA"], sigmets = [];
for (let i = 0; i < 60; i++) {               // clusters, as real lists have, each area four to seven corners
  const la = -45 + 100 * rnd(), lo = -180 + 360 * rnd(), a = 2 + 9 * rnd(), n = 4 + Math.floor(4 * rnd());
  sigmets.push({ hazard: kinds[i % 6], qual: "EMBD", base: null, top: 40000, from: sec - H, to: sec + 5 * H, pts: Array.from({ length: n }, (_, k) => [+(la + a * Math.sin(-2 * Math.PI * k / n)).toFixed(2), +((lo + a * 1.6 * Math.cos(-2 * Math.PI * k / n) + 540) % 360 - 180).toFixed(2)]) });
}
// lightning: a made-up picture in the site's format (0.5 degree cells, green = flashes), storms of crowded cells
const zlib = require("zlib"), sat = (() => { const w = 720, h = 360, raw = Buffer.alloc(h * (w * 3 + 1));
  for (let s = 0; s < 70; s++) { const y = 80 + Math.floor(200 * rnd()), x = Math.floor(720 * rnd()); for (let k = 0; k < 45; k++) { const yy = y + Math.round(9 * (rnd() - rnd())), xx = (x + Math.round(12 * (rnd() - rnd())) + w) % w; raw[yy * (w * 3 + 1) + 1 + xx * 3 + 1] = 1 + Math.floor(200 * rnd()); } }
  const chunk = (t, d) => { const b = Buffer.concat([Buffer.from(t), d]), o = Buffer.alloc(8); o.writeUInt32BE(d.length); o.writeUInt32BE(zlib.crc32(b), 4); return Buffer.concat([o.subarray(0, 4), b, o.subarray(4)]); };
  const hd = Buffer.alloc(13); hd.writeUInt32BE(w); hd.writeUInt32BE(h, 4); hd[8] = 8; hd[9] = 2;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", hd), chunk("IDAT", zlib.deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]); })();
const spy = () => {                          // notes each icon and each faint area drawn on the map since the last clear
  const C = CanvasRenderingContext2D.prototype, S = window.SPY = { icons: [], areas: [], bolts: [], n: 0 }; let path = [];
  const wrap = (k, f) => { const o = C[k]; C[k] = function (...a) { if (this.canvas.id === "map") f.call(this, a); return o.apply(this, a); }; };
  const start = () => { S.icons = []; S.areas = []; S.bolts = []; S.n++; };
  wrap("clearRect", start); if (C.reset) wrap("reset", start); wrap("beginPath", () => { path = []; }); wrap("moveTo", a => path.push(a)); wrap("lineTo", a => path.push(a));
  wrap("arc", function (a) { if (a[0] === 0 && a[1] === 0 && a[2] === 9) { const m = this.getTransform(), d = devicePixelRatio; S.icons.push([m.e / d, m.f / d, this.fillStyle, this.globalAlpha]); } });
  wrap("fill", function () { if (this.fillStyle === "#facc15" && path.length === 6) S.bolts.push([path[0][0] - 1.5, path[0][1] + 5, "", this.globalAlpha]); if (Math.abs(this.globalAlpha - .08) < .001) { let s = 0; path.forEach(([x, y], i) => { const [u, v] = path[(i + 1) % path.length]; s += x * v - u * y; }); S.areas.push(Math.abs(s / 2)); } });
};
(async () => {
  const browser = await chromium.launch({ args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"] });
  const open = async globe => {
    const ctx = await browser.newContext({ reducedMotion: "reduce", viewport: { width: 412, height: 820 }, colorScheme: "dark", serviceWorkers: "block" }); await ctx.clock.setFixedTime(NOW);
    await ctx.route("**/data/sigmet/latest.json", r => r.fulfill({ json: { fetched: sec - 600, sigmets } })); await ctx.route("**/data/sat/index.json", r => r.fulfill({ json: { made: new Date(NOW - 600e3).toISOString(), step: .5 } })); await ctx.route("**/data/sat/now.png*", r => r.fulfill({ contentType: "image/png", body: sat })); await ctx.route("https://**", r => r.abort());
    const p = await ctx.newPage(); p.errs = []; p.on("pageerror", e => p.errs.push(String(e))); await p.addInitScript(spy);
    await p.addInitScript(`localStorage.setItem("wtd:wf", ${JSON.stringify(JSON.stringify(WF))})`);
    await p.goto(BASE + "/WTD/"); await p.waitForSelector("#stage", { state: "visible", timeout: 60000 }); await sleep(2500);
    if (globe) { await p.click('[data-view="globe"]'); await sleep(600); await p.click("#ovBtn", { timeout: 90000 }); await p.click("#gTilt"); await p.click("#zWorld"); await sleep(300); } return p;   // straight down, the whole globe
  };
  const snap = p => p.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(() => r({ icons: SPY.icons, areas: SPY.areas, bolts: SPY.bolts, n: SPY.n })))));
  // icons in one picture with no icon of the same colour near in the other, leaving out what is near the globe's rim or the map's edge
  const gone = (a, b, inside, reach) => a.icons.filter(i => inside(i) && !b.icons.some(j => j[2] === i[2] && Math.hypot(i[0] - j[0], i[1] - j[1]) < reach)).length;
  const bolts = s => ({ icons: s.bolts });
  const globe = (async () => {
    const p = await open(true), box = await p.locator("#map").boundingBox(), cx = box.width / 2, cy = box.height / 2 + 26, R = Math.min(box.width - 16, box.height - 64) / 2, mx = box.x + cx, my = box.y + cy;
    const inside = i => Math.hypot(i[0] - cx, i[1] - cy) < R * .93;
    const s0 = await snap(p); await sleep(2500); const s1 = await snap(p);
    check(s0.icons.length > 5 && JSON.stringify([s0.icons, s0.areas]) === JSON.stringify([s1.icons, s1.areas]), "globe, still: nothing changes", [s0.icons.length, s1.icons.length]);
    if (OUT) await p.screenshot({ path: OUT + "/globe_warnings.png" }).catch(e => console.log("no picture kept: " + e.message.split("\n")[0]));   // for looking at, not a check; a busy machine can be too slow for it
    let was = s1, icons = 0, zaps = 0, jump = 0, frames = 0;
    for (const [dx, dy, n] of [[3, 0, 60], [0, 2, 25], [-3, -1, 60]]) {   // turned a degree or so a frame
      await p.mouse.move(mx, my); await p.mouse.down(); await p.mouse.move(mx + dx * 3, my + dy * 3); was = await snap(p);
      for (let i = 4; i < n; i++) { await p.mouse.move(mx + dx * i, my + dy * i); const s = await snap(p); frames++; icons += gone(was, s, inside, 12) + gone(s, was, inside, 12);
        zaps += gone(bolts(was), bolts(s), inside, 6) + gone(bolts(s), bolts(was), inside, 6);
        jump = Math.max(jump, Math.abs(s.areas.reduce((a, b) => a + b, 0) - was.areas.reduce((a, b) => a + b, 0)) / (Math.PI * R * R)); was = s; }
      await p.mouse.up();
    }
    check(icons === 0, `globe, turned through ${frames} pictures: no icon comes or goes away from the rim`, icons);
    check(s1.bolts.length > 20 && !zaps, "globe, turned: no lightning bolt comes or goes away from the rim", [s1.bolts.length, zaps]);
    console.log("biggest change of area in one picture, share of the globe: " + jump.toFixed(4)); check(jump < .003, "globe, turned: the areas change smoothly at the rim", +jump.toFixed(4));
    let lost = 0, seen = 0; was = await snap(p);   // zooming in on the middle: icons spread out, and none goes while still on the globe's face
    for (let i = 0; i < 12; i++) { await p.mouse.move(mx, my); await p.mouse.wheel(0, -100); await sleep(30); const s = await snap(p), k = c => s.icons.filter(i => i[2] === c).length;
      const near = i => Math.hypot(i[0] - cx, i[1] - cy) < R * .5; lost += was.icons.filter(near).filter(i => !s.icons.some(j => j[2] === i[2] && Math.hypot((i[0] - cx) - (j[0] - cx) * Math.hypot(i[0] - cx, i[1] - cy) / (Math.hypot(j[0] - cx, j[1] - cy) || 1), (i[1] - cy) - (j[1] - cy) * Math.hypot(i[0] - cx, i[1] - cy) / (Math.hypot(j[0] - cx, j[1] - cy) || 1)) < 8)).length; seen++; was = s; }
    check(!lost, `globe, zoomed in ${seen} steps: no icon goes`, lost); check(!p.errs.length, "globe: no page errors", p.errs); await p.context().close();
  })();
  const flat = (async () => {
    const p = await open(false), box = await p.locator("#map").boundingBox(), mx = box.x + box.width / 2, my = box.y + box.height / 2; await p.click("#zWorld"); await sleep(400);
    const inside = i => i[0] > 25 && i[0] < box.width - 25 && i[1] > 25 && i[1] < box.height - 25; let was = await snap(p), icons = 0, zaps = 0, n = 0, m = 0;
    await p.mouse.move(mx, my); await p.mouse.down(); await p.mouse.move(mx - 9, my); was = await snap(p);
    for (let i = 4; i < 40; i++) { await p.mouse.move(mx - 3 * i, my); const s = await snap(p); n += s.icons.length; icons += gone(was, s, inside, 8) + gone(s, was, inside, 8); m += s.bolts.length; zaps += gone(bolts(was), bolts(s), inside, 5) + gone(bolts(s), bolts(was), inside, 5); was = s; }
    await p.mouse.up(); check(n && !icons, "flat map, dragged: no icon comes or goes", [n, icons]); check(m && !zaps, "flat map, dragged: no lightning bolt comes or goes", [m, zaps]); 
    { const s = await snap(p), i = s.icons.find(i => i[0] > 60 && i[0] < box.width - 90 && i[1] > 90 && i[1] < box.height - 60 && !s.icons.some(j => j !== i && Math.hypot(i[0] - j[0], i[1] - j[1]) < 40)), look = async (x, y) => { await p.mouse.click(box.x + x, box.y + y); await sleep(700); return (await p.innerText("#pickBody")).trim().split("\n"); };
      const t = i ? await look(i[0] + 9, i[1] - 9) : ["no icon"], names = /^(Thunderstorms|Severe turbulence|Severe icing|Volcanic ash)/; check(names.test(t[0]) && /^Up to 40k ft, until /.test(t[1]) && t.length <= 3, "a tap on a warning's icon says what it is, how high and until when", t);
      await p.click("#pickX"); const free = []; for (let y = 100; y < box.height - 60; y += 20) for (let x = 30; x < box.width - 90; x += 20) if (!s.icons.some(j => Math.hypot(x - j[0], y - j[1]) < 40)) free.push([x, y]); const u = await look(...free[free.length >> 1]); check(!names.test(u[0]) && u.length <= 3, "a tap elsewhere says what is there, in three lines at most", u); }
    check(!p.errs.length, "flat map: no page errors", p.errs); await p.context().close();
  })();
  await Promise.all([globe, flat]); await browser.close(); process.exit(bad ? 1 : 0);
})();
