// The altitude profile's turbulence picture (xsField), on a made-up flight. Run: node tests/profile.mjs (prints PASS lines).
import vm from "node:vm";
import { fileURLToPath } from "node:url";
import { extractFunction, readApp } from "../replay/lib/extract.mjs";

const src = readApp(fileURLToPath(new URL("../site/app.js", import.meta.url)));
const line = s => { const i = src.indexOf(s); return src.slice(i, src.indexOf("\n", i)); };
const COL = { 1: [0, 0, 255], 2: [255, 160, 0], 3: [255, 0, 0] };
const L = [10, 30, 60, 100, 140, 180, 240, 270, 300, 340, 390, 450], T = { light: .14, moderate: .2, severe: .45 }, dur = 500;
const ctx = { Math, Float32Array, Float64Array, Uint8Array, Array, JSON, console, catColor: q => q, rgbOf: q => COL[q] || [9, 9, 9], css: () => "", darkNow: () => true, ov: () => false,
  edrLut: () => ({ key: 1, rgb: Array.from({ length: 256 }, (_, v) => COL[v >= 45 ? 3 : v >= 20 ? 2 : 1].map(c => c * (1 - (v % 5) / 50))), sure: [0, 0xffffffff], est: [0, 0x80ffffff], halo: [0, 0x30ffffff] }),   // each step its own shade
  document: { createElement: () => { const c = {}; c.getContext = () => ({ createImageData: (w, h) => (c.im = { data: new Uint8ClampedArray(w * h * 4) }), putImageData() {} }); return c; } } };
vm.createContext(ctx);
vm.runInContext(["let D = null; const CALM = 0.12; let XSF = null;", line("const STRIPE ="), line("const xsOn ="), ...["bracket", "edrFl", "cat", "xsCurve", "xsField", "xsBlur"].map(f => extractFunction(src, f)),
  "this.go = (d, W, A) => { D = d; return xsField(W, A); };"].join("\n"), ctx);
let bad = 0;
const check = (ok, what) => { console.log((ok ? "PASS " : "FAIL ") + what); if (!ok) bad++; };

const W = 412, hgt = 600, f0 = 0, f1 = 470, A = { t: 0, pb: hgt, f0, f1, X: t => t / dur * W, T: x => x / W * dur };
const run = edr => { const points = []; for (let t = 0; t <= dur; t += 5) { const e = edr(t); points.push({ t, edr: e, pc: L.map(() => 9) }); }
  const f = ctx.go({ points, levels_fl: L, duration_min: dur, thresholds: T }, W, A), d = f.c.im.data, w = f.c.width / 2, h = f.c.height / 4;   // drawn at 2 samples per point along, 4 per row up and down
  const one = k => d[k + 3] > 100 ? (d[k + 2] > 127 ? 1 : d[k + 1] > 70 ? 2 : 3) : 0;
  return { points, f, w, h, at: (x, r) => { let m = 0; for (let a = 0; a < 2; a++) for (let b = 0; b < 4; b++) m = Math.max(m, one(((r * 4 + b) * w * 2 + x * 2 + a) * 4)); return m; } }; };
const rowOf = (q, fl) => Math.max(0, Math.min(q.h - 1, Math.floor((f1 - fl) / (f1 - f0) * q.h)));

// a layer of rough air whose top climbs along the flight: its edge must climb with it, not in steps the width of a bar
const slope = run(t => L.map(l => { const v = .3 - Math.abs(l - 200 - t * .3) / 400; return v < .14 ? 0 : v; }));
const top = x => { for (let r = 0; r < slope.h; r++) if (slope.at(x, r)) return r; return slope.h; };
let big = 0, ups = 0; for (let x = 41; x < W - 60; x++) { const d = Math.abs(top(x) - top(x - 1)); big = Math.max(big, d); if (d) ups++; }
check(big <= 6 && ups > 25, `the edge of a sloping layer moves gradually (largest step ${big * 2} px, moves at ${ups} places)`);

// no rough air may be lost: each route point's own category shows within a few px of its place
let lost = 0, all = 0; const spots = [[100, 340, .5], [200, 240, .16], [205, 100, .22], [300, 30, .3], [400, 390, .46], [500, 60, .15]];
const spike = run(t => L.map(l => (spots.find(s => s[0] === t && s[1] === l) || [0, 0, 0])[2]));
for (const [t, l, v] of spots) { all++; const want = v >= .45 ? 3 : v >= .2 ? 2 : 1, x0 = Math.min(W - 1, Math.round(A.X(t))), r0 = rowOf(spike, l); let m = 0;
  for (let x = Math.max(0, x0 - 2); x <= Math.min(W - 1, x0 + 2); x++) for (let r = Math.max(0, r0 - 2); r <= Math.min(spike.h - 1, r0 + 2); r++) m = Math.max(m, spike.at(x, r) === 0 ? 0 : spike.at(x, r));
  if (m < want) { lost++; console.log("  lost", t, l, v, m); } }
check(!lost, `single rough points of 5 minutes all show (${all - lost} of ${all})`);

// and none made up: nothing shows where the forecast is calm
const calm = run(() => L.map(() => 0)); let any = 0; for (let x = 0; x < W; x++) for (let r = 0; r < calm.h; r++) if (calm.at(x, r)) any++;
let far = 0; for (let x = 0; x < W; x++) for (let r = 0; r < spike.h; r++) if (spike.at(x, r) && !spots.some(s => Math.abs(A.X(s[0]) - x) < 12)) far++;
check(!any && !far, "calm air stays clear");

// air the forecast before this one had smooth keeps its full colour, with light stripes; past the last map it is paler, without
const thick = (extra, d2 = {}) => { const points = []; for (let t = 0; t <= dur; t += 5) points.push({ t, edr: L.map(l => l >= 180 && l <= 300 ? .5 : 0), pc: L.map(() => 0), ...extra });
  const f = ctx.go({ points, levels_fl: L, duration_min: dur, thresholds: T, ...d2 }, W, A), d = f.c.im.data, w = f.c.width, y = Math.round((f1 - 240) / (f1 - f0) * f.c.height), o = []; for (let x = 300; x < 400; x++) { const k = (y * w + x) * 4; o.push([d[k], d[k + 1], d[k + 2], d[k + 3]]); } return o; };
{ const u = thick({}), lit = u.filter(c => c[1] > 100).length, full = u.filter(c => c[0] === 255 && !c[1] && !c[2]).length;
  check(u.every(c => c[3] === 255) && lit > 15 && lit < 45 && full > 45, `less sure air keeps its colour, with stripes (${lit} light and ${full} full of 100)`);
  check(thick({ xt: 1 }).every(c => !c[1]) && thick({}, { est_below_fl: 400 }).every(c => !c[1]), "no stripes past the last map or in WTD's own estimate"); }

// the same value has the same colour as on the maps, and zoomed in a patch keeps its shape
{ const lut = ctx.edrLut(), wrong = [.16, .18, .24, .3, .44, .5].filter(e => { const points = []; for (let t = 0; t <= dur; t += 5) points.push({ t, edr: L.map(() => e), pc: L.map(() => 9) });
    const f = ctx.go({ points, levels_fl: L, duration_min: dur, thresholds: T }, W, A), d = f.c.im.data, k = (600 * f.c.width + 400) * 4, c = lut.rgb[Math.round(e * 100)]; return [0, 1, 2].some(n => Math.abs(d[k + n] - c[n]) > 1.01) && [0, 1, 2].some(n => Math.abs(d[k + n] - lut.rgb[Math.round(e * 100) - 1][n]) > 1.01); });
  check(!wrong.length, "each value has the maps' own colour" + (wrong.length ? " " + wrong : "")); }
{ const patchy = t => L.map((l, j) => { const v = .1 + .14 * Math.sin(t / 23 + j) * Math.cos(t / 9 - j * 1.7) + .1 * Math.sin(t / 41) + (t === 250 && l === 340 ? .5 : 0); return v < .14 ? 0 : Math.round(v * 50) / 50; });
  const whole = run(patchy), points = whole.points, one = (d, k) => d[k + 3] > 127 ? (d[k + 2] > 127 ? 1 : d[k + 1] > 70 ? 2 : 3) : 0, all = whole.f.c.im.data, aw = whole.f.c.width;
  for (const z of [2, 5, 8]) for (const [u, v] of [[.3, .1], [.33, .4]]) {
    const w = W + 100, h = hgt, x0 = Math.round(u * W * z), y0 = Math.round(v * hgt * z / 2) * 2, m = Math.ceil(7 * z), fl = y => f1 - y / (hgt * z) * (f1 - f0), a = x0 - 2 * m, b = y0 - 2 * m;
    const f = ctx.go({ points, levels_fl: L, duration_min: dur, thresholds: T }, w + 4 * m, { t: 0, pb: h + 4 * m, f0: fl(b + h + 4 * m), f1: fl(b), X: t => t / dur * W * z - a, T: x => (x + a) / z / W * dur, z, crop: [2 * m, 2 * m + w, m, m + h / 2] });
    let off = 0, n = 0; for (let X = 1; X < w; X += 3) for (let Y = 1; Y < h; Y += 3) { const p = Math.floor((x0 + X) / z * 2), q = Math.floor((y0 + Y) / z * 2), c = one(f.c.im.data, (Y * 2 * f.c.width + X * 2) * 4); n++;
      let near = false; for (let i = -2; i <= 2 && !near; i++) for (let j = -2; j <= 2 && !near; j++) near = one(all, ((q + j) * aw + p + i) * 4) === c; if (!near) off++; }   // within a screen point of the whole chart
    check(f.c.width === 2 * w && off / n < .003, `${z} times closer, the patches keep their shape (${(off / n * 100).toFixed(2)}% off)`); } }

const gap = run(t => t > 200 && t < 300 ? null : L.map(() => .16)), g = gap.f.none;
check(g.length === 1 && Math.abs(g[0][0] - A.X(202.5)) < 3 && Math.abs(g[0][1] - A.X(297.5)) < 3 && !gap.at(Math.round(A.X(250)), 50), "a stretch without a forecast is left for the hatching");
process.exit(bad ? 1 : 0);
