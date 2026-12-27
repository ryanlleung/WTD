// Altitudes set by hand, each kept from when it was set (altSteps, altFl, altPush), and the route through every entered
// position (hereBend, bendBy). Made-up flight only. Run: node tests/altitudes.mjs (prints PASS lines).
import vm from "node:vm";
import { fileURLToPath } from "node:url";
import { extractFunction, extractConst, readApp } from "../replay/lib/extract.mjs";

const src = readApp(fileURLToPath(new URL("../site/app.js", import.meta.url))), ctx = { Math, Date };
vm.createContext(ctx);
vm.runInContext(["const rad = Math.PI / 180;", ...["PROF_UP", "rampFl", "xyz", "angle", "gcKm"].map(n => extractConst(src, n)),
  ...["bracket", "planFl", "capFl", "altSteps", "altFrom", "altAt", "altFl", "altPush", "herePace", "trackAt", "flyPts", "nearestOn", "hereBend", "bendBy"].map(n => extractFunction(src, n)),
  "var D = null, S = {}, R = {}, ALTK = null; Object.assign(this, { gcKm }); this.set = (d, s) => { D = d; S = s; }; this.S = () => S;"].join("\n"), ctx);
let bad = 0; const check = (ok, what, x) => { console.log((ok ? "PASS " : "FAIL ") + what + (ok ? "" : "  " + JSON.stringify(x))); if (!ok) bad++; };

// 10 h, cruise FL360: climb to it by minute 25, down from minute 565 to FL100 at 578, then the way in
const T0 = Date.parse("2030-01-15T00:00:00Z"), dur = 600, ts = m => T0 + m * 60000;
const plan = t => t < 25 ? 360 * t / 25 : t < 565 ? 360 : t < 578 ? 360 - 20 * (t - 565) : 100 * (600 - t) / 22;
const pts = Array.from({ length: 121 }, (_, i) => ({ t: i * 5, lat: 0, lon: i / 2, fl: plan(i * 5) }));
for (const t of [578]) pts.push({ t, lat: 0, lon: t / 10, fl: plan(t) }); pts.sort((a, b) => a.t - b.t);
const D = { points: pts, ramp: [[10, plan(10)], [578, 100]], duration_min: dur, dep_utc: new Date(T0).toISOString() };
const set = (alts, more) => { ctx.set(D, { alt: "fixed", alts, takeoff: T0, ...more }); return ctx.altFl; };
const near = (a, b, e = 1) => Math.abs(a - b) <= e;

let f = set([{ ts: ts(200), fl: 320 }, { ts: ts(400), fl: 380 }]);
check([60, 180].every(t => near(f(t), 360)) && near(f(200), 320) && near(f(300), 320) && near(f(390), 320) && near(f(400), 380) && near(f(500), 380), "each altitude holds from when it was set; the plan before the first", [60, 200, 300, 400, 500].map(t => f(t)));
let P = ctx.flyPts(), ok = P.every((p, i) => !i || p.t > P[i - 1].t), worst = 0;
for (let t = 0; t <= dur; t++) { const i = P.findIndex(p => p.t >= t), b = P[i], a = P[Math.max(0, i - 1)]; worst = Math.max(worst, Math.abs(f(t) - (b.t > a.t ? ctx.altFl(a.t) + (ctx.altFl(b.t) - ctx.altFl(a.t)) * (t - a.t) / (b.t - a.t) : ctx.altFl(b.t)))); }
check(ok && worst < 12, "the drawn line has points where the level changes", worst);

const runs = (name, alts, t0, want) => { const f = set(alts); let up = 0, jump = 0; for (let t = t0; t < dur; t += 0.5) { up = Math.max(up, f(t + 0.5) - f(t)); jump = Math.max(jump, Math.abs(f(t + 0.5) - f(t))); } check(up < 0.01 && f(dur) < 1 && near(f(300), 360) && want.every(([t, v]) => near(f(t), v)), name, { up, jump, got: want.map(([t]) => f(t)) }); };
runs("lower altitudes in the descent leave the cruise alone", [{ ts: ts(560), fl: 300 }, { ts: ts(575), fl: 150 }], 300, [[560, 300], [575, 150]]);
runs("later than planned: still at the cruise after the plan went down, then down to the runway", [{ ts: ts(573), fl: 360 }], 300, [[573, 360]]);
runs("higher than planned close to the runway", [{ ts: ts(590), fl: 80 }], 300, [[590, 80]]);
runs("lower than planned close to the runway", [{ ts: ts(590), fl: 20 }], 300, [[590, 20]]);
runs("Descending: starts down at once, evenly, to the way in", [{ ts: ts(538), fl: 360, dn: 1 }], 300, [[538, 360], [558, 230], [578, 100]]);
runs("a level set while descending keeps going down", [{ ts: ts(538), fl: 360, dn: 1 }, { ts: ts(548), fl: 250, dn: 1 }], 300, [[548, 250], [563, 175]]);

f = set([{ ts: ts(8), fl: 150 }]); check(near(f(8), 150) && near(f(16), 270) && near(f(100), 360), "set in the climb: still climbs to the cruise", [f(8), f(16), f(100)]);
f = set([{ ts: ts(-30), fl: 320 }]); check(near(f(100), 320) && f(5) < 80 && near(f(560), 320), "set before takeoff: the cruise", [f(5), f(100)]);
f = set([{ ts: ts(5), fl: 340 }]); check(near(f(5), plan(5)) && near(f(100), 340), "a cruise level set early in the climb", [f(5), f(100)]);
f = set([{ ts: ts(200), fl: 320 }, { ts: ts(300), fl: null }], { alt: "auto" }); check(near(f(250), 320) && near(f(310), 360) && f(301) < 340, "Auto: the plan from then on, the level before it kept", [f(250), f(301), f(310)]);
f = set(null, { fl: 380 }); check(near(f(300), 380) && near(f(50), 380), "a level saved before levels had times is the cruise", f(300));
f = set([{ ts: ts(200), fl: 320 }], { takeoff: T0 + 20 * 60000 }); check(near(f(180), 320) && near(f(170), 360), "the times follow a corrected clock", [f(170), f(180)]);

let A = ctx.altPush([], { fl: 370 }, ts(100)); A = ctx.altPush(A, { fl: 380 }, ts(100) + 2000); A = ctx.altPush(A, { fl: 390 }, ts(100) + 4000);
check(A.length === 1 && A[0].fl === 390 && A[0].ts === ts(100), "quick taps are one setting", A);
A = ctx.altPush(A, { fl: 350 }, ts(110)); check(A.length === 2, "ten minutes later is another", A);
check(ctx.altPush(A, { fl: null }, ts(110) + 5000).at(-1).fl === null && ctx.altPush([], { fl: null }, ts(1)).length === 0, "Auto adds nothing when nothing was set");

// a route along the equator, positions north and south of it
const route = Array.from({ length: 101 }, (_, i) => ({ lat: 0, lon: i })), E = (lon, lat, m) => ({ lat, lon, ts: ts(m) }), off = (r, e) => { let d = 1e9; for (let i = 0; i < 100; i++) for (let w = 0; w < 1; w += 0.1) d = Math.min(d, ctx.gcKm({ lat: r[i].lat + (r[i + 1].lat - r[i].lat) * w, lon: r[i].lon + (r[i + 1].lon - r[i].lon) * w }, e)); return d; };
const es = [E(30, 2, 180), E(60, -1.5, 380), E(75, 0, 480)], b = ctx.hereBend(route, es);
check(b.at.length === 3 && es.every(e => off(b.route, e) < 12) && Math.abs(b.route[100].lat) < 1e-9 && b.route[0].lat === 0 && Math.abs(b.route[90].lat) < 1e-9, "the route goes through every entered position, old ones too", es.map(e => off(b.route, e)));
const c = ctx.hereBend(route, [E(60, 3, 200), E(40, 1, 201)]); check(c.at.length === 1 && off(c.route, E(40, 1)) < 12 && c.route[60].lat < 1, "a corrected position replaces the one before it", c.at.length);
const g = ctx.bendBy(b.route, { f: 0.8, dlat: 1, dlon: 0 }, 0.75); check(es.every(e => off(g, e) < 12) && Math.abs(g[80].lat - 1) < 1e-6, "a GPS fix off the route moves only the part after the last entered position", g[80]);
check(ctx.hereBend(route, []).route === route, "nothing entered: the route as it was");
process.exit(bad ? 1 : 0);
