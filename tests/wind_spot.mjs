// The wind arrow in the runway drawing covers no runway, number or path in use and always stands in the same place (apRunways): the page's own drawing
// code on a stand-in canvas, for every eighth airport and the largest, both pages and several screen shapes.
// Run: node tests/wind_spot.mjs (prints PASS lines).
import vm from "node:vm";
import fs from "node:fs";
import { fileURLToPath } from "node:url";
import { extractFunction, readApp } from "../replay/lib/extract.mjs";

const at = f => fileURLToPath(new URL("../site/" + f, import.meta.url)), src = readApp(at("app.js")), geo = JSON.parse(fs.readFileSync(at("rwgeo.json")));
const seen = { boxes: [], lines: [], arcs: [] };
const g = new Proxy({ measureText: t => ({ width: 9 * t.length }), rect: (x, y, w, h) => seen.boxes.push([x, y, x + w, y + h]), arc: (x, y, r) => seen.arcs.push([x, y, r]) }, { get: (o, k) => k in o ? o[k] : () => {}, set: () => true });
const ctx = { Math, g, size: [411, 187], seen };
vm.createContext(ctx);
vm.runInContext(["const rad = Math.PI / 180; var APHIT, RWG = {}; const css = () => '', apBeam = () => {};",
  "const apView = (cv, p, pts, pad) => { const [W, H] = size, xs = pts.map(q => q[0]), ys = pts.map(q => q[1]), x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys), s = Math.min((W - pad[1] - pad[3]) / Math.max(1, x1 - x0), (H - pad[0] - pad[2]) / Math.max(1, y1 - y0)), ox = (pad[3] + W - pad[1]) / 2 - (x0 + x1) / 2 * s, oy = (pad[0] + H - pad[2]) / 2 + (y0 + y1) / 2 * s, X = x => ox + x * s, Y = y => oy - y * s; return { g, W, H, X, Y, s, planes() {}, line: P => seen.lines.push([X(P[0][0]), Y(P[0][1]), X(P[1][0]), Y(P[1][1])]) }; };",
  src.match(/^const WCOL = .*$/m)[0], extractFunction(src, "apRunways"), "this.draw = (p, n) => apRunways(null, n, p, 240); this.set = r => { RWG = r; };"].join("\n"), ctx);
ctx.set(geo.runways);
const list = Object.entries(geo.runways).filter(([c, r], i) => i % 8 === 0 || r.length > 3 || c === "LHR");
// the part of a line right of the arrow's column: the page clips the rest
const COL = +src.match(/^const WCOL = (\d+)/m)[1], cut = ([x0, y0, x1, y1]) => { if (x0 < COL && x1 < COL) return []; const at = y0 + (y1 - y0) * (COL - x0) / (x1 - x0 || 1); return [[x0 < COL ? COL : x0, x0 < COL ? at : y0, x1 < COL ? COL : x1, x1 < COL ? at : y1]]; };
let bad = 0;
const check = (ok, what) => { console.log((ok ? "PASS " : "FAIL ") + what); if (!ok) bad++; };
for (const size of [[411, 187], [360, 130], [360, 260], [330, 200]]) {
  ctx.size = size;
  let total = 0, worst = [99, ""]; const hit = [], at1 = new Set();
  for (const [code, rows] of list) for (const q of rows) for (const [end, ax, ay, bx, by] of [[q[0], q[2], q[3], q[4], q[5]], [q[1], q[4], q[5], q[2], q[3]]]) for (const n of [0, 1]) {
    const L = Math.hypot(bx - ax, by - ay) || 1; seen.boxes.length = seen.lines.length = seen.arcs.length = 0;
    ctx.draw({ code, end, ax, ay, bx, by, ux: (bx - ax) / L, uy: (by - ay) / L, L }, n);
    const [x, y, r] = seen.arcs[0];
    const d = Math.min(...seen.boxes.map(b => Math.hypot(Math.max(b[0] - x, 0, x - b[2]), Math.max(b[1] - y, 0, y - b[3]))), ...seen.lines.flatMap(cut).map(l => { const dx = l[2] - l[0], dy = l[3] - l[1], t = Math.max(0, Math.min(1, ((x - l[0]) * dx + (y - l[1]) * dy) / (dx * dx + dy * dy || 1))); return Math.hypot(x - l[0] - t * dx, y - l[1] - t * dy); })) - r;
    total++; at1.add([x, y, r].join()); if (d < 0) hit.push(code); if (d < worst[0]) worst = [d, code];
    if (x < r || y < r || x > size[0] - r || y > size[1] - r) hit.push(code + " off the picture");
  }
  check(total > 3000 && !hit.length && at1.size === 1, `${size.join(" x ")}: clear of runways and numbers in ${total} drawings` + (hit.length ? `, not in ${hit.length}: ${[...new Set(hit)].slice(0, 12)}` : ` (one place, closest ${worst[0].toFixed(1)} px)`));
}
process.exit(bad ? 1 : 0);
