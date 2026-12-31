// Runway pairing and ILS approaches at the route's ends (rwyPick, rwyPath, ilsSync). Synthetic airports and winds only.
// Run: node tests/ils.mjs (prints PASS lines).
import vm from "node:vm";
import { fileURLToPath } from "node:url";
import { extractFunction, extractConst, readApp } from "../replay/lib/extract.mjs";

const src = readApp(fileURLToPath(new URL("../site/app.js", import.meta.url)));
const ctx = { Math, Date };
vm.createContext(ctx);
vm.runInContext(["const rad = Math.PI / 180;", extractConst(src, "PROF_UP"), ...["xyz", "angle", "gcKm", "ILS", "trackOn", "rampFl", "rwyKey", "rwyWant", "FLY", "bearingTo", "flownTo", "tOf"].map(n => extractConst(src, n)),
  ...["bracket", "planFl", "capFl", "altSteps", "altFrom", "altAt", "altFl", "herePace", "apWind", "rwyPick", "rwyPath", "rounded", "flownUse", "wayOdds", "endPath", "ilsSync"].map(n => extractFunction(src, n)),
  "const obsFor = () => true;",
  "var ALTK = null, F = null, R = {}, S = {}, D = null, AWX = null, LIVE_ENDS = null, RWO = {}, RWG = {}, INFO = {}, FLOWN = {};",
  "const flownGet = c => FLOWN[c], rwGeo = c => RWG[c], apInfo = c => INFO[c], tafAt = () => null;",
  "const liveSum = c => LIVE_ENDS && LIVE_ENDS[c] ? { L: { t: Date.now() }, ends: LIVE_ENDS[c] } : null;",
  "this.run = (d, awx, live, tk) => { D = d; AWX = awx; LIVE_ENDS = live || null; return ilsSync({ tk: tk ?? Date.now() }); };",
  "this.set = (g, o, info) => { RWG = g; RWO = o; INFO = info; }; this.gcKm = gcKm; this.S = S; this.altFl = altFl; this.path = rwyPath; this.odds = wayOdds; this.fly = f => { FLOWN = f; };"].join("\n"), ctx);
let bad = 0;
const check = (ok, what) => { console.log((ok ? "PASS " : "FAIL ") + what); if (!ok) bad++; };

// Two airports on the equator, 10° apart, each with one east-west runway 09/27 (3 km), elevation 100 ft
const rw = { AAA: [["09", "27", -1500, 0, 1500, 0, 150]], BBB: [["09", "27", -1500, 0, 1500, 0, 150]] };
ctx.set(rw, { AAA: [0, 100], BBB: [0, 110] }, { AAA: [100], BBB: [100] });
const flight = () => {
  const pts = [];
  for (let t = 0; t <= 120; t += 5) pts.push({ t, lat: 0, lon: 100 + 10 * t / 120, fl: Math.round(t <= 0 || t >= 120 ? 0 : Math.min(350, 350 * t / 25, 350 * (120 - t) / 30)), edr: [0.1] });
  return { from: { code: "AAA", lat: 0, lon: 100 }, to: { code: "BBB", lat: 0, lon: 110 }, duration_min: 120, points: pts, base: pts };
};
const obs = (dir, spd) => ({ airports: { AAA: { obs: { wdir: dir, wspd: spd, obsTime: Date.now() / 1000 } }, BBB: { obs: { wdir: dir, wspd: spd, obsTime: Date.now() / 1000 } } } });

// how usual the way drawn is, and the others worth drawing: not rare ones, those from elsewhere, or rounds of the field
{ const W = (n, dir, P) => { const s = Array(24).fill(0); s[dir / 15] = n; return [n, P, s]; }, arc = (deg, r) => Array.from({ length: 21 }, (_, i) => [r * Math.sin(deg * i / 20 * Math.PI / 180), r * Math.cos(deg * i / 20 * Math.PI / 180), 0, 0]);
  const main = W(60, 90, arc(20, 9e4)), second = W(25, 90, arc(90, 5e4)), round = W(20, 90, arc(400, 1e4)), rare = W(5, 90, arc(60, 5e4)), away = W(500, 270, arc(30, 5e4)), few = W(8, 90, arc(20, 9e4));
  ctx.fly({ AAA: { in: { "09": [away, main, second, round, rare], "27": [few] }, out: {} } }); const o = ctx.odds({ code: "AAA", end: "09", brg: 90, way: main }, true), f = ctx.odds({ code: "AAA", end: "27", brg: 90, way: few }, true), g = ctx.odds({ code: "AAA", end: "09", brg: 90, way: null }, true);
  check(o.tenths === 5 && o.others.length === 1 && o.others[0] === second, "the way drawn says how many fly it; only another common one is drawn beside it");
  check(f.tenths === null && !f.others.length && g.tenths === null && !g.others.length, "too few flights, or a guess: no figure"); ctx.fly({}); }

// calm: the runway in line with the route: take off on 09 (eastbound), land on 09 (coming from the west)
let d = flight(); ctx.run(d, null);
check(d.ils && d.ils.dep.end === "09" && d.ils.arr.end === "09" && d.ils.arr.why === "route", "no wind: runways in line with the route (09 out, 09 in)");
const P = d.points, last = P[P.length - 1], first = P[0];
check(Math.abs(last.lon - (110 - 1500 / 111320)) < 1e-4 && Math.abs(first.lon - (100 - 1500 / 111320)) < 1e-4, "takeoff from the 09 threshold, landing on the 09 threshold");
check(P.every((p, i) => !i || p.t >= P[i - 1].t) && first.t === 0 && last.t === 120, "times run in order from 0 to landing");
// on final: on the centreline (lat 0), 3° glide: 10 nm out about 100 + 3,180 ft
const fin = P.filter(p => p.rw && p.t > 100 && Math.abs(p.lat) < 1e-9);
const at10 = fin.reduce((a, p) => Math.abs(ctx.gcKm(p, { lat: 0, lon: 110 - 1500 / 111320 }) - 18.52) < Math.abs(ctx.gcKm(a, { lat: 0, lon: 110 - 1500 / 111320 }) - 18.52) ? p : a);
check(Math.abs(at10.fl * 100 - 3280) <= 150, `glide path: ${at10.fl * 100} ft about 10 nm out (3° from 100 ft)`);
check(P.filter(p => p.t > 116).every(p => p.fl <= 33), "the last 4 min (under 10 nm at 140 kt) all under 3,300 ft");

// a west wind (270, 15 kt): take off and land on 27. Landing on 27 coming from the west means a downwind and base
d = flight(); ctx.run(d, obs(270, 15));
check(d.ils.dep.end === "27" && d.ils.arr.end === "27" && d.ils.arr.why === "wind", "west wind: 27 at both ends");
const P2 = d.points, l2 = P2[P2.length - 1];
check(Math.abs(l2.lon - (110 + 1500 / 111320)) < 1e-4, "lands on the 27 threshold (east end)");
const east = P2.filter(p => p.t > 100).reduce((m, p) => Math.max(m, p.lon), 0);
check(east > 110 + 14 * 1.852 / 111.32 * 0.95, "flies past the airport to join the 27 final 14 nm east");
check(P2.filter(p => p.t > 100).some(p => Math.abs(p.lat) > 4 * 1.852 / 111.32), "downwind leg about 5 nm off the centreline");
check(P2.every((p, i) => !i || p.t >= P2[i - 1].t), "times still in order");

// live aircraft beat the wind
d = flight(); ctx.run(d, obs(270, 15), { BBB: [["09", { arr: 3, dep: 0, roll: 0 }]] }, Date.now() - 100 * 60000);
check(d.ils.arr.end === "09" && d.ils.arr.why === "live", "runway seen in use live wins over the wind");

// a runway chosen by hand beats both, for that flight only
d = flight(); ctx.S.rwy = { k: "AAABBB", 1: "27" }; ctx.run(d, null);
check(d.ils.arr.end === "27" && d.ils.arr.why === "you" && d.ils.dep.end === "09" && d.ils.arr.all[0].end === "09", "chosen by hand: 27 landed on, 09 still the suggestion");
ctx.S.rwy.k = "AAACCC"; d = flight(); ctx.run(d, null); check(d.ils.arr.end === "09", "another flight's choice isn't used"); delete ctx.S.rwy;

// from every side: no turn sharper than an airliner makes, always settled on the centreline 10 nm out; takeoffs straight for 5 nm
{ let worst = 0, lined = true, out = true;
  for (let b = 0; b < 360; b += 5) for (const land of [true, false]) {
    const r = Math.PI / 180, p = { ax: -1500, ay: 0, bx: 1500, by: 0, ux: 1, uy: 0, L: 3000, ex: 46300 * Math.sin(b * r), ey: 46300 * Math.cos(b * r) }, P = ctx.path(p, land);
    for (let i = 1; i < P.length - 1; i++) { const h = (q, z) => Math.atan2(z[1] - q[1], z[0] - q[0]), d = h(P[i], P[i + 1]) - h(P[i - 1], P[i]); worst = Math.max(worst, Math.abs(Math.atan2(Math.sin(d), Math.cos(d))) / r); }
    if (land) lined = lined && P.some(q => Math.abs(q[1]) < 1 && Math.abs(q[0] + 1500 + 18520) < 1); else out = out && Math.abs(P[2][1]) < 1 && Math.abs(P[2][0] - 1500 - 9260) < 1;
  }
  check(worst < 35 && lined && out, `routes from every side: turns in steps of ${worst.toFixed(0)}° at most, on the centreline by 10 nm, straight out for 5 nm`); }

// pick changes only rebuild when needed
d = flight(); ctx.run(d, null);
check(ctx.run(d, null) === false, "same pick: points left alone");
check(ctx.run(d, obs(270, 15)) === true && d.ils.arr.end === "27", "new wind: rebuilt");

// ways really flown: the one for flights that way is followed, with its heights, and joined to the route further on
{ const east = Array(24).fill(0), west = Array(24).fill(0); east[6] = 20; west[18] = 90;
  const toEast = [[-1500, 0, 0, 0], [1500, 0, 100, 0], [9000, 0, 2500, 0], [20000, -9000, 6000, 0], [70000, -44600, 15000, 1]], toWest = [[-1500, 0, 0, 0], [1500, 0, 100, 0], [9000, 9000, 3000, 0], [-82000, 12000, 16000, 0]];
  const flown = { AAA: { in: {}, out: { "09": [[90, toWest, west], [20, toEast, east]] } } };
  ctx.fly(flown); d = flight(); ctx.run(d, null); const P = d.points, km = q => [q.lon - 100, q.lat].map(v => v * 111.32);
  const near = (x, y) => Math.min(...P.map(q => Math.hypot(km(q)[0] - x, q.lat * 110.574 - y)));
  check(d.ils.dep.way && d.ils.dep.way[0] === 20 && near(20, -9) < 0.1 && near(70, -44.6) < 0.1, "takeoff flown the way flights to the east go, not the busier way west");
  const q = P.find(z => Math.hypot(km(z)[0] - 20, z.lat * 110.574 + 9) < 0.1); check(q.fl === 61, `at the height flown there: FL${q.fl}`);
  check(P.some(z => z.gap && z.rw) && P.some(z => z.gap && !z.rw), "unheard stretches and the join to the route are marked as guesses");
  check(P.every((z, i) => !i || (z.t >= P[i - 1].t && Math.abs(z.fl - P[i - 1].fl) <= 100)), "times in order, no jump in height where the plan takes over");
  // the join never makes a climb descend or a descent climb, whatever height the way ends at, how long the flight is, or a level set by hand
  { let dips = [], steep = 0, n = 0;
    const one = (what, dur, cr, prof) => { const d = flight(); d.duration_min = dur; d.points = d.base = []; for (let i = 0, k = Math.ceil(dur / 5); i <= k; i++) { const t = Math.min(dur, i * 5); d.base.push({ t, lat: 0, lon: 100 + 10 * t / dur, fl: prof ? prof(t, dur) : Math.round(Math.max(0, Math.min(cr, cr * t / 25, cr * (dur - t) / 30))), edr: [0.1] }); }
      ctx.run(d, null); const Q = d.points, top = Math.max(...Q.map(q => q.fl)), a = Q.findIndex(q => q.fl === top), b = Q.length - 1 - [...Q].reverse().findIndex(q => q.fl === top); n++;
      if (Q.some((q, i) => i && (i <= a && q.fl < Q[i - 1].fl || i > b && q.fl > Q[i - 1].fl))) dips.push(what);
      if (Q.some((q, i) => i && q.t < Q[i - 1].t)) dips.push(what + " time");
      if (dur > 70) for (let i = 1; i < Q.length; i++) steep = Math.max(steep, Math.abs(Q[i].fl - Q[i - 1].fl) / Math.max(0.5, Q[i].t - Q[i - 1].t));
      for (const L of [100, 250, 400]) { ctx.S.alt = "fixed"; ctx.S.fl = L; const A = []; for (let t = 0; t <= dur; t += 0.25) A.push(ctx.altFl(t)); ctx.S.alt = "auto"; const m = Math.max(...A), i0 = A.findIndex(v => v > m - 0.5); let turn = 0; A.forEach((v, i) => { if (i && (i <= i0 && v < A[i - 1] - 0.6)) turn++; }); let j = A.length - 1; while (A[j] < m - 0.5) j--; for (let i = j + 1; i < A.length; i++) if (A[i] > A[i - 1] + 0.6) turn++; if (turn) dips.push(what + " set FL" + L); } };
    const inn = (h, bump) => [[-1500, 0, 0, 0], [-20000, 0, 3200, 0], [-40000, 9000, 7000, 0], [-50000, 12000, 7000 - bump, 0], [-82000, 12000, h, 0]], out = h => [[-1500, 0, 0, 0], [1500, 0, 100, 0], [20000, -9000, 6000, 0], [82000, -9000, h, 0]];
    for (const h of [8000, 13200, 16000]) for (const bump of [0, 400]) for (const [dur, cr] of [[634, 370], [120, 350], [75, 240], [60, 120]]) for (const way of [0, 1, 2, 3]) {
      ctx.fly({ AAA: { in: {}, out: way & 1 ? { "09": [[20, out(h), east]] } : {} }, BBB: { out: {}, in: way & 2 ? { "09": [[20, inn(h, bump), west]] } : {} } }); one([h, bump, dur, cr, way].join("/"), dur, cr); }
    one("recorded", 634, 0, (t, dur) => t <= 0 || t >= dur ? 0 : t < 20 ? 60 : t < 200 ? 330 : t < dur - 40 ? 370 : t < dur - 15 ? 170 : 40);
    check(!dips.length, `${n} flights: climbs only climb, descents only descend` + (dips.length ? ": " + dips.slice(0, 6).join(", ") : ""));
    check(steep <= 60, `no steps in height (steepest ${Math.round(steep) * 100} ft a minute)`); ctx.fly(flown); }
  let worst = 0; for (let i = 6; i < P.length - 1; i++) { const h = (a, b) => Math.atan2(b.lat - a.lat, b.lon - a.lon), t = h(P[i], P[i + 1]) - h(P[i - 1], P[i]); if (!P[i].rw) worst = Math.max(worst, Math.abs(Math.atan2(Math.sin(t), Math.cos(t))) * 57.3); }
  check(worst < 25, `joined without a sharp turn (${worst.toFixed(0)}° at most)`);
  d = flight(); ctx.run(d, obs(270, 4)); check(d.ils.dep.end === "09", "a light tailwind doesn't move takeoffs off the runway really used");
  d = flight(); ctx.run(d, obs(270, 15)); check(d.ils.dep.end === "27" && !d.ils.dep.way, "a strong one does; no way flown from it: the standard path"); ctx.fly({}); }

// a runway much shorter than the longest, where nobody was heard: only for a strong wind along it
ctx.set({ AAA: [["09", "27", -1500, 0, 1500, 0, 148], ["18", "36", 0, 900, 0, -900, 148]], BBB: rw.BBB }, { AAA: [0, 100], BBB: [0, 110] }, { AAA: [100], BBB: [100] });
d = flight(); ctx.run(d, obs(0, 8)); check(d.ils.dep.end === "09", "8 kt across the long runway: not the short one");
d = flight(); ctx.run(d, obs(0, 20)); check(d.ils.dep.end === "36", "20 kt: the short one into the wind");

// no runway data: plain route
ctx.set({}, {}, {}); d = flight();
check(ctx.run(d, null) === false && d.points === d.base, "no runways known: the plain route");
if (bad) process.exit(1);
