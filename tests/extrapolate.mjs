// A flight after the last forecast map: the page carries the last map forward along the route (extrapolator).
// Synthetic fields only. Run: node tests/extrapolate.mjs (prints PASS lines).
import vm from "node:vm";
import { fileURLToPath } from "node:url";
import { extractFunction, extractConst, readApp } from "../replay/lib/extract.mjs";

const src = readApp(fileURLToPath(new URL("../site/app.js", import.meta.url)));
const ctx = { Math };
vm.createContext(ctx);
vm.runInContext(["const rad = Math.PI / 180;", ...["xyz", "angle", "gcKm", "EXTRA", "TAXI_OUT", "CALM"].map(n => extractConst(src, n)),
  ...["bracket", "extrapolator", "fcDep"].map(n => extractFunction(src, n)),
  "const soon = () => 42;", "this.extrapolator = extrapolator; this.fcDep = fcDep;"].join("\n"), ctx);
const { extrapolator, fcDep } = ctx;
let bad = 0;
const check = (ok, what) => { console.log((ok ? "PASS " : "FAIL ") + what); if (!ok) bad++; };

// a route along the equator, a point every 0.5 degrees (about 55.6 km), 2 levels
const n = 81, route = Array.from({ length: n }, (_, i) => ({ lat: 0, lon: 100 + i * 0.5 }));
const H = 3.6e6, T = [0, 3 * H, 6 * H];
const patch = c => Array.from({ length: n }, (_, i) => [Math.abs(i - c) <= 2 ? 0.3 : 0, Math.abs(i - c) <= 1 ? 0.18 : 0]);
// the patch moves 2 points (about 111 km) per 3 h, so 37 km/h
let x = extrapolator(route, [patch(36), patch(38), patch(40)], null, T);
check(x(0, 40, 0)[0] === 0.3, "at the last map: its own value");
check(x(0, 46, 9)[0] > 0.25 && x(0, 40, 9)[0] < 0.01, "9 h on: the patch has moved on about 330 km");
check(x(0, 46, 9)[0] === 0.3, "and is not weakened");
check(x(0, 51, 9)[1] >= 0.3 && x(0, 51, 9)[0] < 0.01, "the could-be band reaches past it");
check(x(0, 52, 1)[1] < 0.01, "an hour on, the band is still narrow");
// a patch that only changes shape: no move is made up
x = extrapolator(route, [patch(40).map((p, i) => i === 40 ? [0.2, 0] : p), patch(40), patch(40)], null, T);
check(x(0, 40, 6)[0] === 0.3, "a still patch stays put");
// the last map missing: nothing
check(extrapolator(route, [patch(40), Array.from({ length: n }, () => [null, null])], null, T.slice(0, 2)) === null, "no last map, no extrapolation");
// a speed past 60 km/h is not believed
x = extrapolator(route, [patch(20), patch(20), patch(40)], null, T);
check(x(0, 40, 6)[0] === 0.3, "a jump too fast to be a move stays put");

// departures
const now = Date.now(), TT = [now, now + 24 * H, now + 48 * H], t1 = TT[2];
check(fcDep(TT, now + 2 * H, 60) === now + 2 * H, "inside the forecast: its own departure");
check(fcDep(TT, t1 + 30 * H, 60) === t1 - 20 * 60000, "after the last map: taking off at it");
check(fcDep(TT, now - 5 * 24 * H, 60) === 42, "long past: leaving now");
process.exit(bad ? 1 : 0);
