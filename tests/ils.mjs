// Runway pairing and ILS approaches at the route's ends (rwyPick, rwyPath, ilsSync). Synthetic airports and winds only.
// Run: node tests/ils.mjs (prints PASS lines).
import vm from "node:vm";
import { fileURLToPath } from "node:url";
import { extractFunction, extractConst, readApp } from "../replay/lib/extract.mjs";

const src = readApp(fileURLToPath(new URL("../site/app.js", import.meta.url)));
const ctx = { Math, Date };
vm.createContext(ctx);
vm.runInContext(["const rad = Math.PI / 180;", ...["xyz", "angle", "gcKm", "ILS", "trackOn"].map(n => extractConst(src, n)),
  ...["bracket", "apWind", "rwyPick", "rwyPath", "ilsSync"].map(n => extractFunction(src, n)),
  "var D = null, AWX = null, LIVE_ENDS = null, RWO = {}, RWG = {}, INFO = {};",
  "const rwGeo = c => RWG[c], apInfo = c => INFO[c], tafAt = () => null;",
  "const liveSum = c => LIVE_ENDS && LIVE_ENDS[c] ? { L: { t: Date.now() }, ends: LIVE_ENDS[c] } : null;",
  "this.run = (d, awx, live, tk) => { D = d; AWX = awx; LIVE_ENDS = live || null; return ilsSync({ tk: tk ?? Date.now() }); };",
  "this.set = (g, o, info) => { RWG = g; RWO = o; INFO = info; }; this.gcKm = gcKm;"].join("\n"), ctx);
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

// pick changes only rebuild when needed
d = flight(); ctx.run(d, null);
check(ctx.run(d, null) === false, "same pick: points left alone");
check(ctx.run(d, obs(270, 15)) === true && d.ils.arr.end === "27", "new wind: rebuilt");

// no runway data: plain route
ctx.set({}, {}, {}); d = flight();
check(ctx.run(d, null) === false && d.points === d.base, "no runways known: the plain route");
if (bad) process.exit(1);
