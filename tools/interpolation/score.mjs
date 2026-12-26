// How well WTD fills the gaps between the forecast's times and heights: a map (or level) that is really there is held back, worked
// out from the ones either side as the page does and in other ways, and compared. The gaps are twice the page's own, because the
// official maps have nothing finer to check with; the same is done on the GFS estimate, to see how far its results carry over.
//   python tools/interpolation/fetch.py <folder> && node tools/interpolation/score.mjs <folder>
import fs from "node:fs";
import * as L from "./lib.mjs";
const { grid, plane, max3, score, mix, along } = L, dir = process.argv[2], FL = [240, 270, 300, 340, 390, 450], ks = [0, 1, 2, 3, 4, 5];
const c = (v, k) => v || k, mean = k => (a, b, w) => c(a, k) * (1 - w) + c(b, k) * w, boost = (a, b, w) => mean(10)(a, b, w) + .6 * w * (1 - w) * Math.abs(c(a, 10) - c(b, 10));
const runs = [...new Set(fs.readdirSync(dir).map(f => f.split("_")[0]))], load = (r, h, n) => L.npy(`${dir}/${r}_${h}_${n}.npy`), half = v => v / 2;
for (const r of runs) for (const kind of ["off", "est"]) {
  const T = {}, E = {}, B = {}; for (const h of [12, 15, 18, 24, 27, 30]) { T[h] = load(r, h, kind); E[h] = load(r, h, "est"); }
  for (const h of [12, 18, 24, 30]) B[h] = L.bake(T[h], ks);
  // official where it shows any, else the estimate held below the maps' lowest colour
  const full = (h, k) => { const o = grid(plane(T[h], k)), e = grid(plane(E[h], k, half)); return o.map((v, i) => v || Math.min(e[i], 13)); }, est = (h, k) => grid(plane(E[h], k, half));
  for (const [a, m, b] of [[12, 15, 18], [24, 27, 30]]) {
    const fl = L.flowAt(L.gFlow({ a: B[a].sum, b: B[b].sum, mw: B[a].mw, mh: B[a].mh, la0: L.la0 }));
    for (const k of [1, 3, 4]) {
      const pa = plane(T[a], k), pb = plane(T[b], k), pt = plane(T[m], k), A = grid(pa), Z = grid(pb), t = grid(pt), Am = grid(max3(pa)), Zm = grid(max3(pb)), tm = grid(max3(pt)), s = (n, f, th) => score(`${kind} TIME ${n}`, f, t, th), q = (n, f) => score(`${kind} TIME route: ${n}`, f, tm), z = (f, v) => f.map(x => x || v);
      s("nearest", A); s("flat map: mean, calm 10", mix(A, Z, .5, mean(10))); s("mean, calm 11", mix(A, Z, .5, mean(11))); s("mean, calm 12", mix(A, Z, .5, mean(12))); s("larger", mix(A, Z, .5, Math.max));
      s("moved, calm 10", along(z(A, 10), z(Z, 10), .5, fl, mean(10))); s("moved, calm 12", along(z(A, 12), z(Z, 12), .5, fl, mean(12))); s("moved + boost", along(z(A, 10), z(Z, 10), .5, fl, boost)); s("globe as drawn", along(B[a].level(k), B[b].level(k), .5, fl, boost), [13.5, 19.5]);
      q("status now, calm 0", mix(Am, Zm, .5, mean(0))); q("calm 10", mix(Am, Zm, .5, mean(10))); q("calm 12", mix(Am, Zm, .5, mean(12))); q("larger", mix(Am, Zm, .5, Math.max));
      if (kind === "off") { const X = full(a, k), Y = full(b, k), ea = est(a, k), eb = est(b, k), em = est(m, k); s("estimate alone", em); s("official, estimate where blank", mix(X, Y, .5, (x, y) => (x + y) / 2)); for (const g of [.5, 1]) s(`guided by GFS x ${g}`, X.map((x, i) => (x + Y[i]) / 2 + g * (em[i] - (ea[i] + eb[i]) / 2))); }
    }
  }
  for (const h of [12, 18, 24, 30]) for (const k of [2, 3, 4]) {
    const w = (FL[k] - FL[k - 1]) / (FL[k + 1] - FL[k - 1]), pa = plane(T[h], k - 1), pb = plane(T[h], k + 1), pt = plane(T[h], k), A = grid(pa), Z = grid(pb), t = grid(pt), Am = grid(max3(pa)), Zm = grid(max3(pb)), tm = grid(max3(pt)), s = (n, f) => score(`${kind} HEIGHT ${n}`, f, t), q = (n, f) => score(`${kind} HEIGHT route: ${n}`, f, tm);
    s("nearest", w < .5 ? A : Z); s("line, calm 10", mix(A, Z, w, mean(10))); s("line, calm 12", mix(A, Z, w, mean(12))); s("larger", mix(A, Z, w, Math.max)); q("line, calm 10", mix(Am, Zm, w, mean(10))); q("line, calm 12", mix(Am, Zm, w, mean(12))); q("larger", mix(Am, Zm, w, Math.max));
    if (kind === "off") { const X = full(h, k - 1), Y = full(h, k + 1), ea = est(h, k - 1), eb = est(h, k + 1), em = est(h, k), f = (x, y) => x * (1 - w) + y * w; s("estimate alone", em); s("official, estimate where blank", mix(X, Y, w, f)); for (const g of [.5, 1]) s(`guided by GFS x ${g}`, X.map((x, i) => f(x, Y[i]) + g * (em[i] - f(ea[i], eb[i])))); }
  }
  let n = 0, sum = [0, 0]; for (const h of [12, 24]) { const g = grid(plane(T[h], 3)); for (let y = 0; y < L.ny; y++) for (let x = 0; x < L.nx; x++) { n += L.cosw[y]; for (const j of [0, 1]) if (g[y * L.nx + x] >= [14, 20][j]) sum[j] += L.cosw[y]; } }
  console.log(`${r} ${kind} FL340: light or worse ${(100 * sum[0] / n).toFixed(1)}%, moderate or worse ${(100 * sum[1] / n).toFixed(1)}% of 70S-70N`);
}
console.log("each line: light or worse | moderate or worse"); L.show();
