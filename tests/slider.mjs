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

// ---------- the way rough air moves from one map to the next: a narrow band that jumps its own width in three hours
const gFlow = new Function(cut("function gFlow(", "let gbWk") + "; return gFlow;")(), band = s => { const a = new Float32Array(360 * 75); for (let y = 30; y < 50; y++) for (let x = 0; x < 3; x++) a[y * 360 + (357 + s + x) % 360] = 40; return a; };
const fl = gFlow({ a: band(0), b: band(5), mw: 360, mh: 75, la0: -75 }), fi = (6 * fl.w + 60) * 4, fv = [0, 1].map(c => (fl.out[fi + c] - 128) / 8);
check(Math.abs(fv[0] - 10) < 1 && Math.abs(fv[1]) < 0.5, "a band's way from one map to the next, across the edge of the map", fv);
const st = gFlow({ a: band(0), b: band(0), mw: 360, mh: 75, la0: -75 }); check(st.out.every((v, i) => i % 4 > 1 || v === 128), "nothing moved: no way found", null);
process.exit(bad ? 1 : 0);
