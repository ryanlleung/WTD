// End to end: over the North Pacific a stretch no receiver heard goes by the winds and is dashed on the maps; without the winds it is
// the shortest path, tried again next time; elsewhere nothing changes. Synthetic only (make_fixture.py's "extra" winds: strongest at 38-48N).
//   node tests/offline/wind_route.js [http://127.0.0.1:8765] [fixture dir] [screenshot folder]   (prints PASS/FAIL lines)
const { chromium } = require("playwright"), fs = require("fs"), path = require("path");
const BASE = process.argv[2] || "http://127.0.0.1:8765", DIR = process.argv[3] || "/tmp/wtd-offline", SHOTS = process.argv[4];
const T0 = Date.parse("2030-01-15T07:00:00Z"), sleep = ms => new Promise(r => setTimeout(r, ms));
let bad = 0; const check = (ok, what, extra) => { console.log((ok ? "PASS " : "FAIL ") + what + (ok ? "" : "  " + JSON.stringify(extra))); if (!ok) bad++; };
const line = rows => { let s = "", last = [0, 0]; for (const r of rows) { for (let k = 0; k < 2; k++) { let d = r[k] - last[k]; d = d < 0 ? -2 * d - 1 : 2 * d; while (d >= 32) { s += String.fromCharCode((32 | d & 31) + 63); d >>= 5; } s += String.fromCharCode(d + 63); } last = r; } return s; };
const AP = { HND: ["RJTT", "Tokyo", 35.55, 139.78], LAX: ["KLAX", "Los Angeles", 33.94, -118.4], SIN: ["WSSS", "Singapore", 1.36, 103.99], SYD: ["YSSY", "Sydney", -33.95, 151.18] }, end = c => ({ code: c, icao: AP[c][0], name: AP[c][1], lat: AP[c][2], lon: AP[c][3], tz: 0 });
let h = 0; for (const c of "HNDLAX") h = (h * 31 + c.charCodeAt(0)) % 1000003;
const wfile = path.join(DIR, "WTD", "data", "ways", h % 2048 + ".json"), off = Date.parse("2030-01-14T09:20:00Z") / 1000; fs.mkdirSync(path.dirname(wfile), { recursive: true });
fs.writeFileSync(wfile, JSON.stringify({ HNDLAX: { TST700: [[off, off + 33000, "B789 X-TEST", line([[3560, 14000], [3700, 14250], [3800, 14450], [3850, -12600], [3650, -12300], [3540, -12100], [3420, -11900]]), line([[0, 0], [30, 35], [970, 35], [1000, 0]])]] } }));
(async () => {
  const browser = await chromium.launch();
  const open = async (name, a, b, winds = true) => {
    const ctx = await browser.newContext({ viewport: { width: 412, height: 915 }, serviceWorkers: "block" }), errors = []; await ctx.clock.setFixedTime(T0);
    await ctx.route("https://api.github.com/**", r => r.fulfill({ status: 404, json: {}, headers: { "access-control-allow-origin": "*" } }));
    await ctx.route(/\/data\/wind\/[^?]*/, r => { const f = new URL(r.request().url()).pathname.split("/").pop(); return winds || f === "index.json" ? r.fulfill({ path: path.join(DIR, "extra", "wind", f) }) : r.abort(); });
    await ctx.addInitScript(w => { localStorage.setItem("wtd:wf", w); localStorage.setItem("wtd:state", JSON.stringify({ g3: false })); }, JSON.stringify({ name, from: end(a), to: end(b), depMs: T0 + 7200e3, dur: 600, cruise: 370, follow: true }));
    const page = await ctx.newPage(); page.on("pageerror", e => errors.push(String(e))); await page.goto(BASE + "/WTD/");
    const d = () => page.evaluate(() => JSON.parse(localStorage.getItem("wtd:data") || "null") || {}); for (let i = 0; i < 100 && !(await d()).route; i++) await sleep(200);
    return { ctx, page, errors, d: await d(), title: () => page.evaluate(() => document.getElementById("route").innerHTML) };
  };
  const mid = d => d.route[d.route.length >> 1].lat, mark = d => d.route.map(p => p.gs ? 1 : 0).join("");
  const [t, e, w, n, s] = await Promise.all([open("TST700", "HND", "LAX"), open("TST701", "HND", "LAX"), open("TST702", "LAX", "HND"), open("TST702", "LAX", "HND", false), open("TST703", "SIN", "SYD")]);
  check(t.d.route_kind === "track" && /as TST700 flew.*Dashed: a guess from the winds\.$/.test(t.d.how) && /^0+1+0+$/.test(mark(t.d)) && t.d.sig, "a flight heard only near land is followed, its ocean part a guess", { k: t.d.route_kind, how: t.d.how, m: mark(t.d) });
  check(w.d.route_kind === "wind" && /A guess from the winds\.$/.test(w.d.how) && !/hortest/.test(w.d.how) && /Guess from the winds/.test(await w.title()) && /^1+$/.test(mark(w.d)), "a route nobody was heard on goes by the winds", { k: w.d.route_kind, how: w.d.how });
  check(mid(e.d) > 38 && mid(e.d) < 48 && (mid(w.d) < 38 || mid(w.d) > 48), "eastbound in the strong west wind, westbound out of it", { west: mid(w.d), east: mid(e.d), shortest: mid(n.d) });
  check(n.d.route_kind === "direct" && /hortest path/.test(n.d.how) && !n.d.sig, "without the winds: the shortest path, tried again next time", { k: n.d.route_kind, how: n.d.how, sig: !!n.d.sig });
  check(s.d.route_kind === "direct" && /hortest path/.test(s.d.how) && s.d.sig, "elsewhere: the shortest path as before", { k: s.d.route_kind, how: s.d.how });
  if (SHOTS) for (const v of ["globe", "3d", "flat"]) { await t.page.click(`[data-view="${v}"]`); await sleep(1500); await t.page.screenshot({ path: path.join(SHOTS, `wind_${v}.png`) }); }
  const errs = [t, e, w, n, s].flatMap(o => o.errors); check(!errs.length, "no page errors", errs);
  await browser.close(); fs.unlinkSync(wfile); console.log(bad ? `${bad} FAILED` : "all passed"); process.exit(bad ? 1 : 0);
})();
