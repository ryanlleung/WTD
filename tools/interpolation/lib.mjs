// Reads the page's own functions out of site/app.js and scores filled-in maps against real ones, on the map layer's 0.5 degree cells,
// 70S to 70N, by area. The files hold EDR x 200; the official maps' steps are EDR x 100, 0 where blank.
import fs from "node:fs";
const src = fs.readFileSync(new URL("../../site/app.js", import.meta.url), "utf8");
const cut = (a, b) => { const i = src.indexOf(a), j = src.indexOf(b, i); if (i < 0 || j < 0) throw new Error("not found in app.js: " + a); return src.slice(i, j); };
export const { flowGrid, flowRead, CALM, betweenMaps } = new Function("const rad = Math.PI / 180;" + cut("const CALM =", "function edrFl(") + cut("// ---------- how the rough air moves", "// ---------- end of the moves") + "; return { flowGrid, flowRead, CALM, betweenMaps };")();
export const W = 900, H = 600, PL = W * H, rad = Math.PI / 180, LAT = 75.940536, LON = 179.983902, step = .5;
const merc = la => Math.log(Math.tan(Math.PI / 4 + la * rad / 2)), top = merc(LAT);
export const nx = 720, ny = Math.floor(2 * LAT / step), la0 = -ny * step / 2, lo0 = -180, N = nx * ny;
const rows = Array.from({ length: ny }, (_, y) => Math.min(H - 1, Math.max(0, Math.floor((top - merc(la0 + (y + .5) * step)) / (2 * top) * H))));
const cols = Array.from({ length: nx }, (_, x) => Math.min(W - 1, Math.max(0, Math.floor((lo0 + (x + .5) * step + LON) / (2 * LON) * W))));
export const cosw = Float64Array.from({ length: ny }, (_, y) => { const la = la0 + (y + .5) * step; return Math.abs(la) > 70 ? 0 : Math.cos(la * rad); });
export const npy = f => { const b = fs.readFileSync(f), n = b.readUInt16LE(8); return new Uint8Array(b.buffer, b.byteOffset + 10 + n); };
export const quant = v => v >= 28 ? (v >> 2) * 2 + 1 : 0;
export const plane = (t, k, q = quant) => { const o = new Uint8Array(PL); for (let i = 0; i < PL; i++) o[i] = q(t[k * PL + i]); return o; };
export const grid = p => { const o = new Float32Array(N); for (let y = 0; y < ny; y++) for (let x = 0; x < nx; x++) o[y * nx + x] = p[rows[y] * W + cols[x]]; return o; };
export const max3 = p => { const o = new Uint8Array(PL); for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) { let m = 0; for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++) { const v = p[Math.min(H - 1, Math.max(0, y + a)) * W + (x + b + W) % W]; if (v > m) m = v; } o[y * W + x] = m; } return o; };   // the box the route is read with
const bil = (f, x, y) => { y = Math.max(0, Math.min(ny - 1.001, y)); const x0 = Math.floor(x), y0 = Math.floor(y), a = x - x0, b = y - y0, X = ((x0 % nx) + nx) % nx, X1 = (X + 1) % nx; return (f[y0 * nx + X] * (1 - a) + f[y0 * nx + X1] * a) * (1 - b) + (f[(y0 + 1) * nx + X] * (1 - a) + f[(y0 + 1) * nx + X1] * a) * b; };
// two maps joined a share w of the way: calm counted as `calm`, moved along the flow or not (null), f(a, b, w) puts the two together
export const join = (A, B, w, calm, F, f) => { const a = A.map(v => v || calm), b = B.map(v => v || calm), o = new Float32Array(N), m = [0, 0]; for (let y = 0; y < ny; y++) for (let x = 0; x < nx; x++) { const i = y * nx + x; if (F) { flowRead(F, la0 + (y + .5) * step, lo0 + (x + .5) * step, m); const u = m[0] / step, v = m[1] / step; o[i] = u || v ? f(bil(a, x - u * w, y - v * w), bil(b, x + u * (1 - w), y + v * (1 - w)), w) : f(a[i], b[i], w); } else o[i] = f(a[i], b[i], w); } return o; };
const S = {}, by = {}, says = {};
export const score = (name, f, t) => { const s = S[name] ||= [[0, 0, 0], [0, 0, 0]]; for (let y = 0; y < ny; y++) { const w = cosw[y]; if (w) for (let i = y * nx; i < (y + 1) * nx; i++) for (const c of [0, 1]) { const T = c ? 20 : 14, a = f[i] >= T, b = t[i] >= T; if (a && b) s[c][0] += w; else if (a) s[c][1] += w; else if (b) s[c][2] += w; } } };
export const perRun = (run, what, f, t) => { const s = (by[what] ||= {})[run] ||= [[0, 0], [0, 0]]; for (let y = 0; y < ny; y++) for (let i = y * nx; i < (y + 1) * nx; i++) for (const c of [0, 1]) { const T = c ? 20 : 14, a = f[i] >= T, b = t[i] >= T; if (a && b) s[c][0] += cosw[y]; if (a || b) s[c][1] += cosw[y]; } };
export const said = (name, f, t) => { const s = says[name] ||= [0, 0, 0]; for (let y = 0; y < ny; y++) for (let i = y * nx; i < (y + 1) * nx; i++) if (t[i] >= 20) s[f[i] < 14 ? 0 : f[i] < 20 ? 1 : 2] += cosw[y]; };
export const show = () => {
  console.log("each line: light or worse | moderate or worse");
  for (const [n, s] of Object.entries(S)) console.log(n.padEnd(44), s.map(([h, f, m]) => `finds ${(100 * h / (h + m)).toFixed(1).padStart(5)} right ${(100 * h / (h + f)).toFixed(1).padStart(5)} overlap ${(100 * h / (h + f + m)).toFixed(1).padStart(5)} area ${(100 * (h + f) / (h + m)).toFixed(0).padStart(4)}%`).join("  |  "));
  for (const [n, o] of Object.entries(by)) console.log(`by run, ${n}: ` + Object.values(o).map(s => s.map(([a, b]) => (100 * a / b).toFixed(1)).join("/")).join("  "));
  for (const [n, s] of Object.entries(says)) console.log(`moderate on the route, ${n} says smooth / light / moderate: ` + s.map(v => (100 * v / (s[0] + s[1] + s[2])).toFixed(1)).join(" / "));
};
