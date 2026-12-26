// The files behind the Airports sheet's map (site/places/, tools/airport_places.py) and which names it shows (apNames):
// every file can be read, nothing lies outside its square, names don't touch, and there are more zoomed in.
// Run: node tests/places.mjs (prints PASS lines).
import fs from "node:fs";
import vm from "node:vm";
import zlib from "node:zlib";
import { fileURLToPath } from "node:url";
import { extractFunction, readApp } from "../replay/lib/extract.mjs";

const dir = fileURLToPath(new URL("../site/places/", import.meta.url)), src = readApp(fileURLToPath(new URL("../site/app.js", import.meta.url)));
const list = fs.readdirSync(dir).filter(f => f.endsWith(".gz")), bad = [], ctx = { Math }; let fail = 0, big = 0, total = 0;
const check = (ok, what, extra) => { console.log((ok ? "PASS " : "FAIL ") + what + (ok ? "" : "  " + JSON.stringify(extra))); if (!ok) fail++; };
vm.createContext(ctx); vm.runInContext(extractFunction(src, "apNames") + "; this.names = apNames;", ctx);
const g = { measureText: t => ({ width: 7 * t.length }) }; let shown = [0, 0], touch = 0, moved = 0;
for (const f of list) {
  const raw = fs.readFileSync(dir + f), j = JSON.parse(zlib.gunzipSync(raw)), lim = 90100 / j.q; big = Math.max(big, raw.length); total += raw.length;
  const run = (a, i) => { let x = 0, y = 0; for (; i < a.length; i += 2) { x += a[i]; y += a[i + 1]; if (!(Math.abs(x) <= lim && Math.abs(y) <= lim)) return false; } return i === a.length; };
  if (!["r", "w", "v", "u", "t", "p", "i"].every(k => Array.isArray(j[k])) || !j.r.every(a => a[0] >= 0 && a[0] < 3 && run(a, 1)) || !j.v.every(a => run(a, 1)) || !j.w.every(a => a.slice(3).every(h => run(h, 0))) || !j.u.every(a => a.every(h => run(h, 0))) || !j.t.every(a => a[0] && a[1] > 0)) bad.push(f);
  const t = { names: j.t.map(([n, v, x, y]) => ({ k: "t", n, x: x * j.q, y: y * j.q, v: Math.log10(v) })) }, box = (a, s) => [a.x * s - 4, -a.y * s - 8, a.x * s + 7 * a.n.length + 8, -a.y * s + 8];
  for (const s of [0.0025, 0.01]) {
    const sel = [...ctx.names(t, g, s, [])], b = sel.map(a => box(a, s)); shown[s > 0.005 ? 1 : 0] += sel.length;
    b.forEach((p, i) => b.forEach((q, k) => { if (k > i && p[0] < q[2] && p[2] > q[0] && p[1] < q[3] && p[3] > q[1]) touch++; }));
  }
  if (ctx.names(t, g, 0.01, []) !== ctx.names(t, g, 0.01, [])) moved++;
}
check(list.length > 1000 && !bad.length, `${list.length} airports' files read, all inside their square`, bad.slice(0, 9));
check(big < 90000 && total < 45e6, `largest ${Math.round(big / 1000)} KB, together ${(total / 1e6).toFixed(1)} MB`, [big, total]);
check(!touch && !moved && shown[1] > shown[0], `no two names touch, more of them zoomed in (${(shown[0] / list.length).toFixed(0)} an airport, then ${(shown[1] / list.length).toFixed(0)})`, [touch, moved, shown]);
process.exit(fail ? 1 : 0);
