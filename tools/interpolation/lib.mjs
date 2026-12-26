// Reads the page's own functions out of site/app.js and scores filled-in maps against real ones, on the map layer's 0.5 degree cells, 70S to 70N, by area.
import fs from "node:fs";
const src = fs.readFileSync(new URL("../../site/app.js", import.meta.url), "utf8");
const cut = (a, b) => { const i = src.indexOf(a), j = src.indexOf(b, i); if (i < 0 || j < 0) throw new Error("no " + a); return src.slice(i, j); };
export const gBake = new Function(cut("function gBake(", "// How the rough air moves") + "; return gBake;")();
export const gFlow = new Function(cut("function gFlow(", "let gbWk") + "; return gFlow;")();
export const xs = new Function(cut("function xsCurve(", "let XSF") + "; return { xsCurve, xsOn };")();
export const W = 900, H = 600, PL = W * H, rad = Math.PI / 180, LAT = 75.940536, LON = 179.983902, step = .5;
const merc = la => Math.log(Math.tan(Math.PI / 4 + la * rad / 2)), top = merc(LAT);
export const nx = 720, ny = Math.floor(2 * LAT / step), la0 = -ny * step / 2, lo0 = -180;
export const rows = Array.from({ length: ny }, (_, y) => Math.min(H - 1, Math.max(0, Math.floor((top - merc(la0 + (y + .5) * step)) / (2 * top) * H))));
export const cols = Array.from({ length: nx }, (_, x) => Math.min(W - 1, Math.max(0, Math.floor((lo0 + (x + .5) * step + LON) / (2 * LON) * W))));
export const rowOff = Int32Array.from(rows, r => r * W);
export const cosw = Float64Array.from({ length: ny }, (_, y) => { const la = la0 + (y + .5) * step; return Math.abs(la) > 70 ? 0 : Math.cos(la * rad); });
export const npy = f => { const b = fs.readFileSync(f), n = b.readUInt16LE(8); return new Uint8Array(b.buffer, b.byteOffset + 10 + n); };
export const quant = v => v >= 28 ? (v >> 2) * 2 + 1 : 0;            // EDR x 200 -> the official maps' steps, EDR x 100
export const plane = (t, k, q = quant) => { const o = new Uint8Array(PL); for (let i = 0; i < PL; i++) o[i] = q(t[k * PL + i]); return o; };
export const grid = p => { const o = new Float32Array(nx * ny); for (let y = 0; y < ny; y++) for (let x = 0; x < nx; x++) o[y * nx + x] = p[rowOff[y] + cols[x]]; return o; };
export const max3 = p => { const o = new Uint8Array(PL); for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) { let m = 0; for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++) { const v = p[Math.min(H - 1, Math.max(0, y + a)) * W + (x + b + W) % W]; if (v > m) m = v; } o[y * W + x] = m; } return o; };
export const S = {};
export const score = (name, f, truth, T = [14, 20], TT = [14, 20]) => { const s = S[name] || (S[name] = [[0, 0, 0], [0, 0, 0], [0, 0, 0]]); for (let y = 0; y < ny; y++) { const w = cosw[y]; if (!w) continue; for (let x = 0; x < nx; x++) { const i = y * nx + x; for (let c = 0; c < 2; c++) { const a = f[i] >= T[c], b = truth[i] >= TT[c]; if (a && b) s[c][0] += w; else if (a) s[c][1] += w; else if (b) s[c][2] += w; } } } };
export const show = (pre = "") => { for (const [n, s] of Object.entries(S)) if (n.startsWith(pre)) console.log(n.padEnd(46), s.slice(0, 2).map(([h, f, m]) => `finds ${(100 * h / (h + m)).toFixed(1).padStart(5)} right ${(100 * h / (h + f)).toFixed(1).padStart(5)} overlap ${(100 * h / (h + f + m)).toFixed(1).padStart(5)} area ${(100 * (h + f) / (h + m)).toFixed(0).padStart(4)}%`).join("  |  ")); };
export const mix = (a, b, w, f) => { const o = new Float32Array(a.length); for (let i = 0; i < o.length; i++) o[i] = f(a[i], b[i], w); return o; };
// flow: shift for every grid cell (half-degree cells), and a field read along it
export const flowAt = fl => { const U = new Float32Array(nx * ny), V = new Float32Array(nx * ny); for (let y = 0; y < ny; y++) for (let x = 0; x < nx; x++) { const cx = (x + .5) / 12 + .5, cy = Math.max(0, Math.min(fl.h - 1, (y + .5) / 12 - .5)), x0 = Math.floor(cx), y0 = Math.min(fl.h - 2, Math.floor(cy)), a = cx - x0, b = cy - y0, g = (X, Y, c) => fl.out[(Y * fl.w + Math.min(fl.w - 1, X)) * 4 + c]; for (const [o, c] of [[U, 0], [V, 1]]) o[y * nx + x] = (((g(x0, y0, c) * (1 - a) + g(x0 + 1, y0, c) * a) * (1 - b) + (g(x0, y0 + 1, c) * (1 - a) + g(x0 + 1, y0 + 1, c) * a) * b) - 128) / 8; } return [U, V]; };
export const bil = (f, x, y) => { y = Math.max(0, Math.min(ny - 1.001, y)); const x0 = Math.floor(x), y0 = Math.floor(y), a = x - x0, b = y - y0, X = ((x0 % nx) + nx) % nx, X1 = (X + 1) % nx; return (f[y0 * nx + X] * (1 - a) + f[y0 * nx + X1] * a) * (1 - b) + (f[(y0 + 1) * nx + X] * (1 - a) + f[(y0 + 1) * nx + X1] * a) * b; };
export const along = (A, B, w, [U, V], f) => { const o = new Float32Array(nx * ny); for (let y = 0; y < ny; y++) for (let x = 0; x < nx; x++) { const i = y * nx + x, ax = x - U[i] * w, ay = y - V[i] * w; o[i] = f(bil(A, ax, ay), bil(B, ax + U[i], ay + V[i]), w); } return o; };
export const bake = (t, ks, q = quant) => { const px = new Uint8Array(ks.length * PL); ks.forEach((k, j) => px.set(plane(t, k, q), j * PL)); const r = gBake({ px, rowOff, cols: Int32Array.from(cols), L: ks.length, plane: PL, nd: 255, calm: 10, T: [14, 20, 45] }); const tw = nx + 2; r.level = j => { const o = new Float32Array(nx * ny), nt = Math.max(1, Math.ceil((ks.length - 1) / 3)), tt = Math.min(nt - 1, Math.floor(j / 3)), ch = j - 3 * tt, x0 = (tt % 2) * tw + 1, y0 = (tt >> 1) * ny; for (let y = 0; y < ny; y++) for (let x = 0; x < nx; x++) o[y * nx + x] = r.out[((y0 + y) * r.w + x0 + x) * 4 + ch] / 4; return o; }; return r; };
