// Where no receiver hears a flight over the North Pacific or North Atlantic, the page takes the quickest way for the winds, marked
// as a guess (windOcean, windWay, windField, windFill, dashOf). Made-up winds only. Run: node tests/wind_route.mjs (prints PASS lines)
import { fileURLToPath } from "node:url";
import { extractFunction, extractConst, readApp } from "../replay/lib/extract.mjs";

const src = readApp(fileURLToPath(new URL("../site/app.js", import.meta.url)));
const o = new Function(["const rad = Math.PI / 180; let WN = null;", ...["xyz", "angle", "gcKm", "UNHEARD", "EASE", "JOIN_KM", "guessed", "trackOk"].map(n => extractConst(src, n)),
  ...["bracket", "gcPoint", "densify", "trackGap", "windOcean", "windWay", "windField", "easeGap", "headTo", "heardHead", "windFill", "borrow", "dashOf"].map(n => extractFunction(src, n)),
  "return { gcKm, gcPoint, densify, trackOk, windOcean, windWay, windFill, borrow, dashOf, winds: w => { WN = w; } };"].join("\n"))();
let bad = 0; const check = (ok, what, x) => { console.log((ok ? "PASS " : "FAIL ") + what + (ok ? "" : "  " + JSON.stringify(x))); if (!ok) bad++; };
const HND = { lat: 35.55, lon: 139.78 }, LAX = { lat: 33.94, lon: -118.4 }, JFK = { lat: 40.64, lon: -73.78 }, LHR = { lat: 51.47, lon: -0.46 }, SIN = { lat: 1.36, lon: 103.99 }, SYD = { lat: -33.95, lon: 151.18 }, FRA = { lat: 50.03, lon: 8.57 };
const near = (p, a, b) => Math.min(...Array.from({ length: 401 }, (_, i) => o.gcKm(p, o.gcPoint(a, b, i / 400)))), off = (P, a, b) => Math.max(...P.map(p => near(p, a, b)));

check(o.windOcean(HND, LAX) && o.windOcean(LAX, HND) && o.windOcean(JFK, LHR), "used over the North Pacific and North Atlantic");
check(!o.windOcean(SIN, SYD) && !o.windOcean(LHR, SIN) && !o.windOcean(LHR, FRA) && !o.windOcean(JFK, LAX) && !o.windOcean(LHR, HND), "and nowhere else");

const calm = (la, lo, s, w) => { w[0] = w[1] = 0; }, jet = (la, lo, s, w) => { w[0] = 75 * Math.exp(-(((la - 38) / 5) ** 2)); w[1] = 0; };
check(off(o.windWay(HND, LAX, calm), HND, LAX) < 30, "no wind: the shortest path", off(o.windWay(HND, LAX, calm), HND, LAX));
const east = o.windWay(HND, LAX, jet), west = o.windWay(LAX, HND, jet), top = P => Math.max(...P.map(p => p.lat)), G = Math.max(...Array.from({ length: 101 }, (_, i) => o.gcPoint(HND, LAX, i / 100).lat));
check(top(east) < G - 3 && top(west) > G - 1, "with a jet stream: eastbound in it, westbound north of it", { east: top(east), west: top(west), shortest: G });
// how long a way takes, by small steps: nothing near it may be quicker by more than half a minute
const mins = (P, wind) => { const Q = o.densify(P, 25), w = [0, 0]; let s = 0; for (let i = 1; i < Q.length; i++) { const a = Q[i - 1], b = Q[i], d = o.gcKm(a, b), m = o.gcPoint(a, b, .5), dn = (b.lat - a.lat) * 111.2 / d, de = Math.sqrt(Math.max(0, 1 - dn * dn)) * Math.sign(((b.lon - a.lon + 540) % 360) - 180);
  wind(m.lat, m.lon, s, w); const al = w[0] * de + w[1] * dn, cr = w[0] * dn - w[1] * de; s += d * 1000 / (Math.sqrt(62500 - cr * cr) + al); } return s / 60; };
const best = mins([HND, ...east, LAX], jet), bent = [];
for (const k of [1, 2, 3]) for (const h of [-3, -1.5, -.7, .7, 1.5, 3]) bent.push(mins([HND, ...east.map((p, i) => ({ lat: p.lat + h * Math.sin(Math.PI * k * (i + 1) / (east.length + 1)), lon: p.lon })), LAX], jet));
check(best < mins([HND, LAX], jet) - 5 && Math.min(...bent) > best - .5, "quicker than the shortest path, and no bend of it is quicker", { best, straight: mins([HND, LAX], jet), bent: Math.min(...bent) });
let turn = 0; const E = [HND, ...east, LAX]; for (let i = 2; i < E.length; i++) { const a = o.gcKm(E[i - 2], E[i - 1]), b = o.gcKm(E[i - 1], E[i]), c = o.gcKm(E[i - 2], E[i]); turn = Math.max(turn, 180 - Math.acos(Math.max(-1, (a * a + b * b - c * c) / (2 * a * b))) * 180 / Math.PI); }
check(turn < 12, "no sharp turns", turn);

// the images: 3 levels of 360 x 181, 2 kt a step from 128; twice as strong 6 h later
const img = kt => { const P = new Uint8ClampedArray(360 * 181 * 3 * 4).fill(128); for (let k = 0; k < 3; k++) for (let r = 0; r < 181; r++) for (let c = 0; c < 360; c++) if (90 - r > 33 && 90 - r < 43) P[((k * 181 + r) * 360 + c) * 4] = 128 + kt / 2; return P; };
o.winds({ size: [360, 181], levels_fl: [300, 340, 390], knots_per_step: 2, zero: 128 });
const T0 = Date.UTC(2030, 0, 15), wd = { T: [T0, T0 + 216e5], px: [img(80), img(160)] };
const a = { lat: 41, lon: 143 }, b = { lat: 40, lon: -125 }, path = [HND, { lat: 38, lon: 141.5 }, a, b, { lat: 37.6, lon: -122.8 }, { lat: 35.6, lon: -120.6 }, LAX], f = o.windFill(path, wd, T0, T0 + 36e6, 370);
const i0 = f.path.findIndex(p => p.lat === a.lat && p.lon === a.lon), i1 = f.path.findIndex(p => p.lat === b.lat && p.lon === b.lon);
check(f.used && i0 === 2 && i1 > i0 + 20 && f.path.length - i1 === 4, "only the unheard stretch is filled", [i0, i1, f.path.length]);
check(f.path.every((p, i) => !!p.gs === (i >= i0 && i < i1)), "and only it is marked as a guess");
const d = o.densify(f.path), gs = d.map(p => p.gs ? 1 : 0).join("");
check(/^0+1+0+$/.test(gs), "the mark stays on it along the route", gs);
check(o.trackOk(path), "a path heard only near land is followed over that ocean"); check(!o.trackOk([SIN, { lat: -3, lon: 107 }, { lat: -31, lon: 148 }, SYD]), "but not elsewhere");
const g = o.windFill(path, null, T0, T0 + 36e6, 370); check(!g.used && g.path[2].gs === 1 && Math.max(...g.path.slice(2, -4).map(p => near(p, a, b))) < 130, "without the winds: about the shortest path between, still a guess", Math.max(...g.path.slice(2, -4).map(p => near(p, a, b))));
const h = o.windFill([LHR, FRA], wd, T0, T0 + 36e6, 370); check(!h.used && h.path.length === 2 && h.path[0].gs === 1, "a route nobody was heard on is a guess all the way");

// no corner where the guess begins or ends: it leaves and arrives on the headings that were heard
const turns = P => { const Q = o.densify(P); let m = 0; for (let i = 2; i < Q.length; i++) { const a = o.gcKm(Q[i - 2], Q[i - 1]), b = o.gcKm(Q[i - 1], Q[i]), c = o.gcKm(Q[i - 2], Q[i]); m = Math.max(m, 180 - Math.acos(Math.max(-1, (a * a + b * b - c * c) / (2 * a * b))) * 180 / Math.PI); } return m; };
const sea = [...o.densify([LHR, { lat: 48, lon: 14 }, { lat: 43.5, lon: 32 }, { lat: 41.2, lon: 45 }, { lat: 40.7, lon: 50.7 }], 150), { lat: 40.5, lon: 114.2 }, { lat: 39.2, lon: 117 }], e0 = sea.length - 3, sm = o.windFill(sea, null, T0, T0 + 36e6, 370).path, c0 = turns([...sea]), c1 = turns(sm);
check(c0 > 20 && c1 < 9, "a guess over land begins and ends without a corner", [c0, c1]);
const in0 = sm.indexOf(sm.find(p => p.gs)), in1 = sm.findIndex(p => p.lat === 40.5);
check(in0 === e0 && in1 > 50 && sm.slice(in0, in1).every(p => p.gs) && !sm[in1].gs && sea.every(q => sm.some(p => p.lat === q.lat && p.lon === q.lon)), "what was heard stays where it was", [in0, in1]);
check(Math.max(...sm.slice(in0, in1).map(p => near(p, sea[e0], sea[e0 + 1]))) < 80, "and the guess stays near the shortest path", Math.max(...sm.slice(in0, in1).map(p => near(p, sea[e0], sea[e0 + 1]))));
const few = o.windFill([LHR, { lat: 48, lon: 14 }, { lat: 43, lon: 24 }, { lat: 42.9, lon: 24.2 }, { lat: 45, lon: 40 }, { lat: 45.2, lon: 42 }, { lat: 45, lon: 45 }], null, T0, T0 + 36e6, 370).path;
check(turns(few) < 20, "nor where it was heard for a few kilometres only", turns(few));
const back = o.windFill([LHR, { lat: 48, lon: 14 }, { lat: 50, lon: 11 }, { lat: 41, lon: 30 }, { lat: 40, lon: 33 }], null, T0, T0 + 36e6, 370).path;
check(back.every(p => isFinite(p.lat) && isFinite(p.lon) && p.lat > 39 && p.lat < 52.5), "a path heard turning away comes round close by", back.map(p => p.lat.toFixed(1)).join(" "));
const polar = o.windFill([LHR, { lat: 75, lon: 20 }, { lat: 84, lon: 60 }, { lat: 70, lon: 175 }, { lat: 60, lon: -178 }, { lat: 40, lon: -178 }], null, T0, T0 + 36e6, 370).path;
check(turns(polar) < 25 && polar.every(p => isFinite(p.lat + p.lon)), "also over the pole and across the 180th meridian", turns(polar));

// a gap goes the way others on the route were heard to fly there, joined without a corner
const line = (...P) => o.densify(P, 150), own = [LHR, ...sea.slice(1, -1), ...line({ lat: 39.2, lon: 117 }, { lat: 36.5, lon: 130 }, HND)], A1 = { lat: 47, lon: 72 }, A2 = { lat: 46, lon: 90 }, fillAs = w => { const b = o.borrow(own, w), r = o.windFill(b.path, null, T0, T0 + 36e6, 370).path; return { used: b.used, r, to: (x, y) => Math.max(...line(x, y).map(q => Math.min(...o.densify(r, 20).map(p => o.gcKm(p, q))))) }; };
const other = [LHR, ...line({ lat: 50, lon: 5 }, { lat: 42, lon: 46 }), ...line(A1, A2), HND], one = fillAs([other, other, own]), none = fillAs([]), sides = P => { const i = P.findIndex(p => p.gs), j = P.length - 1 - [...P].reverse().findIndex(p => p.gs); return [i, j + 1]; };
check(one.used && one.to(A1, A2) < 60 && none.to(A1, A2) > 150 && !none.used, "a gap goes where another flight was heard", [one.to(A1, A2), none.to(A1, A2)]);
{ const [i, j] = sides(one.r); check(one.r.slice(i, j).every(p => p.gs) && own.slice(0, -2).every(q => one.r.some(p => p.lat === q.lat && p.lon === q.lon)) && o.densify(one.r).some(p => !p.gs), "all of it still a guess, and this flight's own part stays", [i, j]); }
check(turns(one.r) < 15, "with no corner where it joins", turns(one.r));
const nigh = line({ lat: 50, lon: 5 }, { lat: 42, lon: 46 }); check(!fillAs([other, own]).used && !fillAs([other, other, own, own, own]).used, "but only where at least half of them were heard, and two");
const two = fillAs([[LHR, ...nigh, ...line({ lat: 47, lon: 66 }, { lat: 47.3, lon: 76 }), HND], [LHR, ...nigh, ...line({ lat: 46.5, lon: 84 }, { lat: 45, lon: 98 }), HND]].flatMap(w => [w, w]));
check(two.to({ lat: 47, lon: 68 }, { lat: 47.3, lon: 75 }) < 60 && two.to({ lat: 46.3, lon: 86 }, { lat: 45.3, lon: 95 }) < 60, "one flight for one part, another for the next", [two.to({ lat: 47, lon: 68 }, { lat: 47.3, lon: 75 }), two.to({ lat: 46.3, lon: 86 }, { lat: 45.3, lon: 95 })]);
const round = [LHR, ...line({ lat: 65, lon: 5 }, { lat: 82, lon: 30 }, { lat: 78, lon: 170 }, { lat: 60, lon: -175 }, { lat: 45, lon: 160 }), HND], pole = fillAs([round, round]), sea2 = [HND, ...line({ lat: 42, lon: 150 }, { lat: 52, lon: 180 }, { lat: 45, lon: -140 }), LAX];
check(!pole.used && !fillAs([[LHR, { lat: 48, lon: 14 }, { lat: 41, lon: 110 }, HND]]).used, "not one that went the other way round, nor where nobody was heard");
check(!o.borrow(path, [sea2, sea2]).used, "over the two oceans the winds decide");

// the dashes: whole where heard, fixed to the minutes, and zooming in only doubles or halves them
const P = d.map((p, i) => ({ ...p, t: i * 5 })), at = km => { const q = o.dashOf(P, km); return P.slice(1).flatMap((_, i) => q(i).map(([x, y]) => [(i + x) * 5, (i + y) * 5])); };
const starts = km => new Set(at(km).filter(([x]) => P[Math.floor(x / 5 + 1e-9)].gs).map(([x]) => x.toFixed(3)));
check(o.dashOf(P, 20)(0).join() === "0,1", "solid where it was heard"); const A = [...starts(20)].filter(x => +x % 5), B = starts(20 / 1.02);
check(at(20).length > 5 && A.every(x => B.has(x)), "a little zoom moves no dash", [A.length, B.size]);
process.exit(bad ? 1 : 0);
