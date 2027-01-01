// The "+3h" labels along the route and under the profile stay put: turning the globe swaps none (one may fade where it would
// run into the next), the time slider changes none, and zooming in only adds. Synthetic 15 h flight.
//   node tests/offline/hour_labels.js [http://127.0.0.1:8765] [out dir]   (prints PASS/FAIL lines)
const { chromium } = require("playwright");
const BASE = process.argv[2] || "http://127.0.0.1:8765", OUT = process.argv[3] || "", NOW = Date.parse("2030-01-15T07:00:00Z"), sleep = ms => new Promise(r => setTimeout(r, ms));
const idle = (p, id) => p.$eval(id, e => e.classList.contains("idle")), inMenu = async (p, id) => { await p.click("#ovBtn"); await p.click(id); if (await p.locator("#ovMenu").isVisible()) await p.click("#ovBtn"); };   // the map's buttons fade, they don't go; the view's own switches are in the layers menu
let bad = 0; const check = (ok, what, extra) => { console.log((ok ? "PASS " : "FAIL ") + what + (ok ? "" : "  " + JSON.stringify(extra))); if (!ok) bad++; };
const WF = { name: "TST123", from: { code: "LAX", icao: "KLAX", name: "Los Angeles", lat: 33.943, lon: -118.408, tz: 2 }, to: { code: "HKG", icao: "VHHH", name: "Hong Kong", lat: 22.31, lon: 113.92, tz: 230 }, depMs: NOW + 2 * 3600e3, dur: 900, cruise: 370, follow: false, src: "public" };
const spy = () => {                          // per picture of each canvas: the hour dots and the labels with where and how strong
  const C = CanvasRenderingContext2D.prototype, F = window.F = { map: [], xs: [] }, now = c => F[c.id] && F[c.id][F[c.id].length - 1], wrap = (k, f) => { const o = C[k]; if (o) C[k] = function (...a) { f(this, a); return o.apply(this, a); }; };
  for (const k of ["clearRect", "reset"]) wrap(k, g => { if (F[g.canvas.id]) F[g.canvas.id].push({ dots: 0, l: {} }); });
  wrap("arc", (g, a) => { const f = now(g.canvas); if (f && a[2] === 2.5) f.dots++; }); wrap("fillText", (g, a) => { const f = now(g.canvas), m = /^\+(\d+)h$/.exec(a[0]); if (f && m) f.l[m[1]] = [a[1], a[2], g.globalAlpha]; });
};
(async () => {
  const browser = await chromium.launch({ args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"] });
  const open = async () => { const ctx = await browser.newContext({ reducedMotion: "reduce", viewport: { width: 412, height: 820 }, serviceWorkers: "block" }); await ctx.clock.setFixedTime(NOW); await ctx.route("https://**", r => r.abort());
    const p = await ctx.newPage(); p.errs = []; p.on("pageerror", e => p.errs.push(String(e))); await p.addInitScript(spy); await p.addInitScript(`localStorage.setItem("wtd:wf", ${JSON.stringify(JSON.stringify(WF))})`);
    await p.goto(BASE + "/WTD/"); await p.waitForSelector("#stage", { state: "visible", timeout: 60000 }); await sleep(2000); return p; };
  const film = async (p, id, act) => { await p.evaluate(id => { F[id].length = 0; }, id); await act(); await sleep(400); return (await p.evaluate(id => F[id], id)).filter(f => Object.keys(f.l).length); };
  const drag = (p, dx, dy, n = 40) => async () => { const q = await p.locator("#map").boundingBox(), x = q.x + (q.width - dx) / 2, y = q.y + (q.height - dy) / 2; await p.mouse.move(x, y); await p.mouse.down(); for (let i = 1; i <= n; i++) { await p.mouse.move(x + dx * i / n, y + dy * i / n); await sleep(25); } await p.mouse.up(); };
  const wheel = (p, id, n, d) => async () => { const q = await p.locator(id).boundingBox(); await p.mouse.move(q.x + q.width / 2, q.y + q.height / 2); for (let i = 0; i < n; i++) { await p.mouse.wheel(0, d); await sleep(30); } };
  const slide = p => async () => { for (let i = 0; i <= 20; i++) { await p.$eval("#mapT", (e, v) => { e.value = v; e.dispatchEvent(new Event("input", { bubbles: true })); }, i * 50); await sleep(30); } };
  // labels that jump in strength by over half from one picture to the next, but for an hour going round the back
  const jumps = f => { let n = 0; for (let i = 1; i < f.length; i++) if (f[i].dots === f[i - 1].dots) for (const h of new Set([...Object.keys(f[i].l), ...Object.keys(f[i - 1].l)])) if (Math.abs((f[i].l[h] || [0, 0, 0])[2] - (f[i - 1].l[h] || [0, 0, 0])[2]) > .5) n++; return n; };
  // two readable labels printed over each other
  const over = f => f.reduce((n, { l }) => { const a = Object.values(l).filter(q => q[2] > .5); return n + a.filter((q, i) => a.some((o, j) => j > i && Math.abs(q[0] - o[0]) < 18 && Math.abs(q[1] - o[1]) < 8)).length; }, 0);
  const lost = (f, W, H) => { let n = 0; for (let i = 1; i < f.length; i++) for (const h in f[i - 1].l) { const q = f[i - 1].l[h]; if (!f[i].l[h] && q[0] > 60 && q[0] < W - 60 && q[1] > 60 && q[1] < H - 60) n++; } return n; };
  const sets = f => [...new Set(f.map(x => Object.keys(x.l).join()))];
  const globe = async tilt => { const p = await open(), name = tilt ? "tilted globe" : "globe from above"; await p.click('[data-view="globe"]'); await sleep(500); if (!tilt) await inMenu(p, "#gTilt"); await p.click("#zWorld"); await sleep(400);
    if (OUT) await p.screenshot({ path: `${OUT}/hours-${tilt ? "tilted" : "above"}.png` });
    for (const [dx, dy] of [[260, 0], [-290, 0], [80, 200]]) { const f = await film(p, "map", drag(p, dx, dy)); check(f.length > 15 && !jumps(f) && !over(f), `${name}: a turn of ${dx}, ${dy} swaps no hour label and prints none over another`, [f.length, jumps(f), over(f), sets(f)]); }
    if (OUT) await p.screenshot({ path: `${OUT}/hours-${tilt ? "tilted" : "above"}-turned.png` });
    check(!p.errs.length, `${name}: no page errors`, p.errs); await p.context().close(); };
  const flat = async () => { const p = await open(), q = await p.locator("#map").boundingBox(); let f = await film(p, "map", slide(p)); check(f.length > 10 && sets(f).length === 1, "flat map: the time slider changes no hour label", sets(f));
    f = await film(p, "map", wheel(p, "#map", 20, -25)); check(f.length > 10 && !lost(f, q.width, q.height), "flat map: zooming in only adds hours", sets(f)); if (OUT) await p.screenshot({ path: `${OUT}/hours-flat.png` }); check(!p.errs.length, "flat map: no page errors", p.errs); await p.context().close(); };
  const prof = async () => { const p = await open(); await p.click('nav [data-go="prof"]'); await sleep(900); const q = await p.locator("#xs").boundingBox(); if (OUT) await p.screenshot({ path: `${OUT}/hours-profile.png` });
    const f = await film(p, "xs", wheel(p, "#xs", 24, -25)), H = 1e9; for (const x of f) for (const h in x.l) x.l[h][1] = 100; check(f.length > 10 && !lost(f, q.width, H), "profile: zooming in only adds hours", sets(f)); check(!p.errs.length, "profile: no page errors", p.errs); await p.context().close(); };
  await Promise.all([globe(true), globe(false), flat(), prof()]); await browser.close(); process.exit(bad ? 1 : 0);
})();
