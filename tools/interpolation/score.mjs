// How well WTD fills the gaps between the forecast's times and heights: an official map (or level) is held back, worked out from the
// ones either side as the site does and in other ways, and compared. The gaps are twice the site's own, because the official maps
// have nothing finer to check with.
//   python tools/interpolation/fetch.py <folder> && node tools/interpolation/score.mjs <folder>
import fs from "node:fs";
import * as L from "./lib.mjs";
const { grid, plane, max3, join, score, perRun, said } = L, dir = process.argv[2], FL = [240, 270, 300, 340, 390, 450], CALM = L.CALM * 100;
const mean = (a, b, w) => a * (1 - w) + b * w, page = L.betweenMaps;
const VARIANTS = ["as the site does", "gain 0.75", "gain 0.5, est 3x3", "gain 0.75, est 3x3", "gain 1, est 3x3", "gain 0.75, est 5x5", "gain 1, est 5x5"];
for (const r of new Set(fs.readdirSync(dir).map(f => f.split("_")[0]))) {
  const T = {}, M = {}, flow = JSON.parse(fs.readFileSync(`${dir}/${r}_flow.json`)); for (const h of [12, 15, 18, 24, 27, 30]) { T[h] = L.npy(`${dir}/${r}_${h}_off.npy`); M[h] = L.npy(`${dir}/${r}_${h}_mid.npy`); }
  for (const [a, m, b] of [[12, 15, 18], [24, 27, 30]]) {
    const F = L.flowGrid(flow[`${a}-${b}`]);
    for (const k of [1, 3, 4]) {
      const [pa, pt, pb] = [a, m, b].map(h => plane(T[h], k)), [A, t, Z] = [pa, pt, pb].map(grid), [Am, tm, Zm] = [pa, pt, pb].map(p => grid(max3(p))), old = join(A, Z, .5, 10, null, mean), now = join(A, Z, .5, CALM, F, page), oldR = join(Am, Zm, .5, 0, null, mean), nowR = join(Am, Zm, .5, CALM, F, page);
      score("TIME map, before", old, t); score("TIME moved, calm 0.12, plain mean", join(A, Z, .5, 12, F, mean), t); score("TIME map, as the page does", now, t); score("TIME route, before", oldR, tm); score("TIME route, as the page does", nowR, tm);
      perRun(r, "time before", old, t); perRun(r, "time now", now, t); said("time before", oldR, tm); said("time now", nowR, tm);
    }
  }
  for (const h of [12, 18, 24, 30]) for (const k of [2, 3, 4]) {
    const w = (FL[k] - FL[k - 1]) / (FL[k + 1] - FL[k - 1]), [pa, pt, pb] = [k - 1, k, k + 1].map(j => plane(T[h], j)), [A, t, Z] = [pa, pt, pb].map(grid), [Am, tm, Zm] = [pa, pt, pb].map(p => grid(max3(p))), old = join(A, Z, w, 10, null, mean), oldR = join(Am, Zm, w, 10, null, mean), pm = plane(M[h], k - 2), now = grid(pm), nowR = grid(max3(pm));
    score("HEIGHT map, before", old, t); score("HEIGHT line, calm 0.12", join(A, Z, w, 12, null, mean), t); VARIANTS.forEach((n, v) => score(`HEIGHT ${n}`, grid(plane(M[h], 3 * v + k - 2)), t));
    score("HEIGHT route, before", oldR, tm); score("HEIGHT route, as the site does", nowR, tm); perRun(r, "height before", old, t); perRun(r, "height now", now, t); said("height before", oldR, tm); said("height now", nowR, tm);
  }
}
L.show();
