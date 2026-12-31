// What the map needs while a slider moves: the jet stream's values against reading them plainly, one wind image standing in for
// another, and which forecast maps are fetched and kept on a drag through All times. Made-up winds, read out of site/app.js.
//   node tests/slider.mjs   (prints PASS/FAIL lines)
import fs from "node:fs";
const src = fs.readFileSync(new URL("../site/app.js", import.meta.url), "utf8");
const cut = (a, b) => { const i = src.indexOf(a), j = src.indexOf(b, i); if (i < 0 || j < 0) throw new Error("not found in app.js: " + (i < 0 ? a : b)); return src.slice(i, j); };
let bad = 0; const check = (ok, what, extra) => { console.log((ok ? "PASS " : "FAIL ") + what + (ok ? "" : "  " + JSON.stringify(extra))); if (!ok) bad++; };
const bracketSrc = cut("function bracket(", "// EDR at any flight level");

// ---------- the jet stream
const W = 360, H = 181, L = [300, 340, 390], WN = { size: [W, H], levels_fl: L, zero: 128, knots_per_step: 2 }, rad = Math.PI / 180;
const img = ph => { const o = new Uint8ClampedArray(W * H * 3 * 4); for (let j = 0; j < 3; j++) for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
  const g = Math.exp(-(((y - 45 - 8 * Math.sin(x * rad * 3 + ph + j * .2)) / 6) ** 2)), i = ((j * H + y) * W + x) * 4; o[i] = 128 + Math.round(75 * g); o[i + 1] = 128 + Math.round(35 * g * Math.cos(x * rad * 3 + ph)); } return o; };
const J = new Function("WN", "ov", "loadWind", "mapSoon", "windTileFor", bracketSrc + cut("const JET_FL =", "// The wind at a place, level and moment") + "; return { jetPlane, JETPX };")(WN, () => true, () => new Promise(() => {}), () => {}, t => "f" + t);
const im = [img(0), img(.4)], lay = { id: 1, T: [0, 1], nx: 720, ny: 300, lo0: -10, la0: -75, step: .5 };
J.JETPX.set("f0", im[0]);
check(J.jetPlane(lay, .5, 340), "a wind image not in yet: the other one stands in", null);
J.JETPX.set("f1", im[1]);
const plain = (q, k, y, x) => { const lo = (lay.lo0 + (x + .5) * .5 + 360) % 360, fr = 90 - (lay.la0 + (y + .5) * .5), c = Math.floor(lo), r = Math.floor(fr), t = lo - c, s = fr - r;
  let j = k < L[1] ? 0 : 1; const f = Math.max(0, Math.min(1, (k - L[j]) / (L[j + 1] - L[j]))); let u = 0, v = 0;
  for (const [p, a] of [[im[0], 1 - q], [im[1], q]]) for (const [jj, b] of [[j, 1 - f], [j + 1, f]]) for (const [rr, d] of [[r, 1 - s], [r + 1, s]]) for (const [cc, e] of [[c, 1 - t], [(c + 1) % W, t]]) {
    const i = ((jj * H + rr) * W + cc) * 4, w = a * b * d * e * 2; u += (p[i] - 128) * w; v += (p[i + 1] - 128) * w; } return Math.hypot(u, v); };
let shown = 0, off = 0;
for (const k of [250, 322, 390, 450]) for (const q of [0, .5, .9]) { const v = J.jetPlane(lay, q, k);
  for (let y = 1; y < 299; y += 3) for (let x = 1; x < 719; x++) { if (plain(q, k, y, x) < 80) continue; shown++;
    for (const [dy, dx] of [[0, 0], [1, 1], [-1, -1], [1, -1], [-1, 1]]) if (Math.abs(v[(y + dy) * 720 + x + dx] - plain(q, k, y + dy, x + dx)) > 1.01) off++; } }
check(shown > 5000 && !off, "the jet's speed is right where it shows and just outside", [shown, off]);

// ---------- the forecast maps on a drag through All times: 17 of them, the flight on maps 3 to 5
const M = new Function("allTab", "loadTile", "mapSoon", "v3Soon", bracketSrc + "let LAYER = null;" + cut("function layerWant(", "const nearTile") + "; return { layerWant, set: l => { LAYER = l; } };");
let open = 0, most = 0, asked = 0; const wait = [], load = f => { asked++; most = Math.max(most, ++open); return new Promise(r => wait.push(() => { open--; r(f); })); };
let now = 0, l; const m = M(() => true, load, () => m.layerWant(l, now), () => {}), settle = async () => { for (let i = 0; i < 40; i++) { const f = wait.shift(); if (f) f(); await new Promise(r => setTimeout(r)); } };
l = { T: Array.from({ length: 17 }, (_, i) => i), files: Array.from({ length: 17 }, (_, i) => "m" + i), fA: 3, fB: 5, busy: 0 }; l.tl = l.files.map((f, i) => i >= 3 && i <= 5 ? f : null); l.ask = l.tl.map(t => t ? 1 : 0); m.set(l);
let gaps = 0;
for (const dir of [1, -1]) for (let i = 0; i <= 64; i++) { now = dir > 0 ? i / 4 : 16 - i / 4; m.layerWant(l, now); if (i > 4 && !(l.tl[Math.floor(now)] && l.tl[Math.ceil(now)])) gaps++; const f = wait.shift(); if (f) f(); await new Promise(r => setTimeout(r)); }
check(!gaps, "a drag there and back never waits for a map", gaps);
await settle(); const n = asked; for (const t of [8, 8.01, 8, 7.99, 8]) { now = t; m.layerWant(l, t); await settle(); }
const kept = l.tl.filter((t, i) => t && (i < 3 || i > 5)).length; asked = 0; for (let i = 0; i < 5; i++) { m.layerWant(l, now); await settle(); }
check(!asked && !wait.length && kept <= 4, "held still, it stops fetching and keeps 4 maps besides the flight's", [n, asked, kept]);
now = 0; m.layerWant(l, 0); for (const t of [2, 6, 9, 12, 15.5]) { now = t; m.layerWant(l, t); } check(most <= 2, "two maps at a time", most); await settle();
check(l.tl[15] && l.tl[16], "a quick drag ends on the maps it stopped at", l.tl);

// ---------- between two maps rough air moves (flowGrid, layPair, layPlace, layRead) and calm air counts the same everywhere
const K = new Function("nearTile", "const rad = Math.PI / 180;" + bracketSrc + cut("// ---------- how the rough air moves", "// ---------- interpolation over") + cut("function layPair(", "// Winds on a 2 degree grid") + "; return { flowGrid, flowRead, flowRow, layPair, layPlace, layRead, betweenMaps, CALM };")(() => null);
const wayTo = (e, n) => { const b = new Uint8Array(25 * 60 * 2); for (let i = 0; i < b.length; i += 2) { b[i] = 128 + 16 * e; b[i + 1] = 128 + 16 * n; } return Buffer.from(b).toString("base64"); };
const gx = 720, gy = 300, band = s => { const a = new Uint8Array(gx * gy); for (let y = 140 + s / 5; y < 180 + s / 5; y++) for (let x = 0; x < 4; x++) a[y * gx + (717 + s + x) % gx] = 30; return a; };   // 2 degrees wide, across the grid's edge
const ly = { T: [0, 180], tl: [band(0), band(10)], nx: gx, ny: gy, la0: -75, lo0: -180, step: .5, rowOff: Int32Array.from({ length: gy }, (_, y) => y * gx), cols: Int32Array.from({ length: gx }, (_, x) => x), flow: [K.flowGrid(wayTo(5, 1)), null] };
const rd = (t, k, y, x) => { const Q = K.layPair(ly, t, k), m = K.layPlace(ly, Q, x, y, new Float64Array(12)); return K.betweenMaps(K.layRead(Q.A, 0, m, 0, 12), K.layRead(Q.B, 0, m, 6, 12), Q.wt); };
const middle = (t, k) => { let s = 0, n = 0; for (let x = -20; x < 40; x++) if (rd(t, k, 160, (x + gx) % gx) >= 20) { s += x; n++; } return [n, n ? s / n : 0]; };
{ const [n, at] = middle(90, 340); check(n >= 3 && n <= 5 && Math.abs(at - 3.5) < .6, "half way between the maps a narrow band is half way there, as wide as on them", [n, at]); }
{ let worst = 0, last = middle(0, 340)[1]; for (let t = 5; t <= 180; t += 5) { const v = middle(t, 340)[1]; worst = Math.max(worst, Math.abs(v - last)); last = v; } check(worst <= 1.01 && Math.abs(last - 8.5) < .1, "it gets there without a jump", [worst, last]); }
check(rd(0, 340, 160, 0) === 30 && rd(180, 340, 160, 7) === 30, "at a map's own hour it is that map", [rd(0, 340, 160, 0), rd(180, 340, 160, 7)]);
check(middle(90, 60)[0] === 8 && rd(90, 60, 160, 7) === rd(90, 60, 160, 717), "near the ground nothing is moved", middle(90, 60));
{ const F = K.flowGrid(wayTo(3, -2)), m = K.flowRead(F, 80, 179.9, [0, 0]); check(Math.abs(m[0] - 3) < 1e-5 && Math.abs(m[1] + 2) < 1e-5 && K.flowGrid(wayTo(0, 0)) === null && K.flowGrid(undefined) === null, "the way is read past its last node and across 180 degrees; none is none", m); }

{ const b = new Uint8Array(3000).map((_, i) => 60 + (i * 7919) % 140), F = K.flowGrid(Buffer.from(b).toString("base64")), U = new Float32Array(gx), V = new Float32Array(gx), m = [0, 0]; let off = 0;
  for (const y of [0, 37, 151, 299]) { K.flowRow(ly, { F, sh: 2 }, y, 0, gx, U, V); for (let x = 0; x < gx; x++) { K.flowRead(F, -75 + (y + .5) / 2, -180 + (x + .5) / 2, m); off = Math.max(off, Math.abs(U[x] - 2 * m[0]), Math.abs(V[x] - 2 * m[1])); } } check(off < 1e-2, "a row of it at once is the same", off); }

// ---------- a map half way between them: it is that map there, the band goes on moving on either side, and a map's own hour stays its own
{ const l2 = { ...ly, th: [band(5), null] };
  const rh = (t, k, x) => { const Q = K.layPair(l2, t, k), m = K.layPlace(l2, Q, x, 160, new Float64Array(12)); return K.betweenMaps(K.layRead(Q.A, 0, m, 0, 12), K.layRead(Q.B, 0, m, 6, 12), Q.wt); };
  let same = true; for (let x = 0; x < gx; x++) if (rh(90, 340, x) !== (l2.th[0][160 * gx + x] || 12) || rh(0, 340, x) !== rd(0, 340, 160, x) || rh(180, 340, x) !== rd(180, 340, 160, x)) same = false;
  check(same, "with a map half way, each of the three is itself at its own time", null);
  const at = t => { let s = 0, n = 0; for (let x = -20; x < 40; x++) if (rh(t, 340, (x + gx) % gx) >= 20) { s += x; n++; } return n ? s / n : NaN; }; let worst = 0, last = at(0); for (let t = 5; t <= 180; t += 5) { const v = at(t); worst = Math.max(worst, Math.abs(v - last)); last = v; }
  check(worst <= 1.6, "and the band moves on through it without a jump", worst);
  const a = K.layPair(l2, 40, 340), b = K.layPair(l2, 140, 340); check(a.a === ly.tl[0] && a.b === ly.tl[1] && a.first && !b.first && Math.abs(b.w - 140 / 180) < 1e-9 && a.B === l2.th[0] && b.A === l2.th[0] && Math.abs(b.wt - 5 / 9) < 1e-9, "storms, cloud and how sure still come from NOAA's own maps", null); }

// ---------- the status and the map say the same between two maps: both count calm air as CALM
{ const B = new Function("WX", "rad", "D", bracketSrc + cut("// ---------- how the rough air moves", "// ---------- interpolation over") + cut("function edrFl(", "function edrAt(") + cut("function tileValue(", "// The largest value within r pixels") + "; return { stepsBetween, edrFl, tileBumps };");
  const [w, h] = [900, 600], tile = v => new Uint8Array(w * h * 2).fill(v), wx = { size: [w, h], lat: 75.94, lon: 179.98, no_data: 255, thresholds: { moderate: .2 }, levels_fl: [340, 390], est_below_fl: 140 }, P = [{ lat: 40, lon: 10 }], f = B(wx, rad, { levels_fl: [340, 390] });
  const [one, two] = f.stepsBetween(tile(0), tile(21), null, P, [340, 390]), want = q => K.betweenMaps(.12, .21, q);
  check(Math.abs(one[0][0] - want(1 / 3)) < 1e-3 && Math.abs(two[0][0] - want(2 / 3)) < 1e-3, "the route's steps between two maps follow the map's rule", [one, two]);
  const q3 = f.stepsBetween(tile(0), tile(21), null, P, [340, 390], tile(30));
  check(q3.length === 3 && q3[1][0][0] === .3 && Math.abs(q3[0][0][0] - K.betweenMaps(.12, .3, .5)) < 1e-3 && Math.abs(q3[2][0][0] - K.betweenMaps(.3, .21, .5)) < 1e-3, "with a map half way the route's steps go through it", q3);
  check(f.edrFl([.21, 0], 360) <= f.edrFl([.21, .13], 360) + 1e-9, "a calm level is never rougher than one with a little in it", null);
  const spot = (vals, fl = 340) => { const t = tile(0), c = Math.floor((10 + wx.lon) / (2 * wx.lon) * w), mc = la => Math.log(Math.tan(Math.PI / 4 + la * rad / 2)), r = Math.floor((mc(wx.lat) - mc(40)) / (2 * mc(wx.lat)) * h); vals.forEach((v, i) => { t[(r - 1 + Math.floor(i / 3)) * w + c - 1 + i % 3] = v; }); wx.levels_fl = [fl, 390]; return f.tileBumps(t, 0, 40, 10); };
  check(spot([21, 0, 0, 0, 0, 0, 0, 0, 0]) === .21, "moderate anywhere near the route counts", null);
  check(spot([15, 0, 0, 0, 0, 0, 0, 0, 0]) < .14 && spot(Array(9).fill(15)) === .15, "a touch of light beside the route is smooth, light all round is light", spot([15, 0, 0, 0, 0, 0, 0, 0, 0]));
  check(spot(Array(9).fill(0)) === 0 && spot([15, 0, 0, 0, 0, 0, 0, 0, 0], 60) === .15, "calm stays calm; WTD's estimate low down counts at its worst", null); }
// ---------- the official maps' patches: smooth edges, as large as they were, and none lost
{ const R = new Function(cut("let RND = [];", "function layerFine(") + "; return { patchRound, mixPx };")(), w = 40, h = 40, I = new Float32Array(w * h), put = (y0, x0, a, b) => { for (let y = y0; y < y0 + a; y++) for (let x = x0; x < x0 + b; x++) I[y * w + x] = 1; };
  for (let y = 5; y < 25; y++) put(y, 5, 1, y); put(32, 5, 1, 1); put(36, 5, 1, 20); const S = R.patchRound(I, w, h), at = (y, x) => S[y * w + x]; let n = 0, m = 0;
  for (let y = 4; y < 27; y++) for (let x = 0; x < w; x++) { n += I[y * w + x]; m += at(y, x) >= .5; }
  check(Math.abs(m / n - 1) < .05, "a rounded patch is as large as before", [n, m]);
  let step = 0; const edge = y => { let x = 6; while (at(y, x + 1) >= .5) x++; return x + (at(y, x) - .5) / (at(y, x) - at(y, x + 1)); }; for (let y = 9; y < 20; y++) step = Math.max(step, Math.abs(edge(y + 1) - edge(y) - 1)); check(step < .05, "a slanting edge is straight, not stairs", step);
  check(at(32, 5) > .8 && at(36, 12) > .7, "a patch of one cell and a strip one cell wide stay", [at(32, 5), at(36, 12)]);
  const J = I.slice(); let worst = 0, last = S; for (let q = 1; q <= 10; q++) { J[32 * w + 5] = 1 - q / 10; const T = R.patchRound(J, w, h); for (let i = 0; i < T.length; i++) worst = Math.max(worst, Math.abs(T[i] - last[i])); last = T; } check(worst < .11, "one that fades goes without a jump", worst);
  check(R.mixPx(0, 0x80ffffff | 0, .5) >>> 24 === 64 && R.mixPx(0xff0000ff, 0xffff0000, .5) === 0xff800080, "an edge's colour is half way", [R.mixPx(0xff0000ff, 0xffff0000, .5).toString(16)]); }
// ---------- storms: the satellites' picture near now, NOAA's forecast of storm cloud at every other time and where they don't see
{ const st = { nx: 720, ny: 300, la0: -75, lo0: -180, step: .5, id: 1, T: [0, 180, 360, 540].map(t => t * 60000), plane: 720 * 300, rowOff: Int32Array.from({ length: 300 }, (_, y) => y * 720), cols: Int32Array.from({ length: 720 }, (_, x) => x) }, HR = 3600e3, top = new Uint8Array(720 * 360), flat = v => new Uint8Array(2 * st.plane).fill(v, st.plane);
  const SAT = { meta: { images: { "Himawari-9": "" } }, w: 720, h: 360, step: .5, top, fl: [], at: 3 * HR }; for (let y = 160; y < 200; y++) for (let x = 600; x < 640; x++) top[y * 720 + x] = 45;   // 10N-10S, 120-140E
  const Z = new Function("SAT0", "D", "ov", "rad", "const mapSoon = () => {};" + cut("let SAT = null", "function boltAt(") + "; SAT = SAT0; return { stormInk, coverOf, inkRound };")(SAT, { levels_fl: [340] }, () => true, rad);
  const cell = (la, lo) => Math.floor((la + 75) * 2) * 720 + Math.floor((lo + 180) * 2), Q = (a, b, w) => ({ a, b, w }), ink = (q, h, n) => Z.stormInk(st, q, h * HR)(n), A = flat(36), here = cell(0, 130), clear = cell(0, 160), india = cell(10, 60);
  check(Z.coverOf(20) === 100 && Z.coverOf(100) === 20 && !Z.coverOf(0) && !Z.coverOf(255), "storm cover: NOAA's lightest grey is the most", [20, 100, 0, 255].map(Z.coverOf));
  check([0, 1, 5, 6, 8].every(h => ink(Q(A, A, 0), h, here) > 50 && ink(Q(A, A, 0), h, here) === ink(Q(A, A, 0), h, clear)), "away from now the forecast's storms show, wherever you are", [0, 1, 5, 6, 8].map(h => ink(Q(A, A, 0), h, here)));
  check(ink(Q(flat(0), flat(0), 0), 3, here) === 170 && ink(Q(A, A, 0), 3, clear) === 0 && ink(Q(A, A, 0), 3, india) > 50, "now: what the satellites see, and the forecast where they don't", [ink(Q(flat(0), flat(0), 0), 3, here), ink(Q(A, A, 0), 3, clear), ink(Q(A, A, 0), 3, india)]);
  let jump = 0; for (const n of [here, clear, india]) for (let t = 60, was = ink(Q(A, A, 0), 1, n); t <= 360; t++) { const v = ink(Q(A, A, 0), t / 60, n); jump = Math.max(jump, Math.abs(v - was)); was = v; } check(jump <= 4, "a minute at a time, no storm jumps in or out", jump);
  check(ink(Q(A, flat(255), .5), 8, here) === ink(Q(A, A, 0), 8, here) && Z.stormInk(st, Q(flat(255), flat(255), 0), 8 * HR) === null && ink(Q(A, A, 0), 10, here) < ink(Q(A, A, 0), 8, here), "a map without its storm picture yet leaves it to the other; past the last map it is paler");
  const g = new Uint8Array(st.plane), sq = (y0, x0, n) => { for (let y = y0; y < y0 + n; y++) for (let x = x0; x < x0 + n; x++) g[y * 720 + x % 720] = 120; }; sq(100, 716, 8); sq(200, 300, 1); const v = Z.inkRound(g.slice(), 720, 300), at = (y, x) => v[y * 720 + x % 720];
  check(at(104, 720) === 120 && at(100, 716) < at(100, 720) && at(100, 720) < 120 && at(99, 715) < 28 && at(104, 714) < 28, "a square of storm cells gets round corners and keeps its size, over the map's edge too", [at(104, 720), at(100, 716), at(100, 720), at(99, 715), at(104, 714)]);
  check(at(200, 300) > 28 && at(200, 302) < 28, "a storm of one cell stays", [at(200, 300), at(200, 302)]); }
// ---------- WTD's estimate below the official maps: its patches rounded, none of it lost
{ const R = new Function(cut("let RND = [];", "function layerFine(") + "; return { cellRound, estRound };")(), w = 30, h = 20, V = new Float32Array(w * h).fill(12), put = (y0, x0, n, v) => { for (let y = y0; y < y0 + n; y++) for (let x = x0; x < x0 + n; x++) V[y * w + x] = v; };
  put(3, 3, 12, 17); put(8, 8, 1, 12); put(10, 24, 1, 21); const at = (v, y, x) => v[y * w + x], one = R.estRound(V.slice(), w, h, 1), half = R.estRound(V.slice(), w, h, .5);
  check(one.every((v, i) => v >= V[i]) && at(one, 10, 24) === 21, "low down nothing the estimate has is lost, a patch of one cell included", at(one, 10, 24));
  check(at(one, 8, 8) >= 14 && at(one, 2, 8) < 14 && at(one, 2, 2) < at(one, 2, 8), "a hole of one cell closes, and a patch grows by less than a cell", [at(one, 8, 8), at(one, 2, 8), at(one, 2, 2)]);
  check(Math.abs(at(half, 8, 8) - (12 + at(one, 8, 8)) / 2) < 1e-4 && R.estRound(V.slice(), w, h, 0).every((v, i) => v === V[i]), "less and less of it up to the official maps", at(half, 8, 8));
  const F = new Float32Array(20).fill(7); check(R.cellRound(F, 5, 4).every(v => Math.abs(v - 7) < 1e-5), "level ground stays level, at the edges too", F[0]); }
process.exit(bad ? 1 : 0);
