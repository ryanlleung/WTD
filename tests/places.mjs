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
// how the airports are laid out (site/layout/, tools/airport_layout.py): the same for terminals, taxiways and gates, close up
{
  const at = fileURLToPath(new URL("../site/layout/", import.meta.url)), files = fs.readdirSync(at), wrong = [], n = { halls: 0, gates: 0, some: 0 }; let most = 0, sum = 0, hit = 0; shown = [0, 0];
  vm.runInContext("const AP_LAY = " + src.match(/AP_LAY = ([\d.]+)/)[1] + ";" + extractFunction(src, "apLabels") + "; this.labels = apLabels;", ctx);
  for (const f of files) {
    const raw = fs.readFileSync(at + f), j = JSON.parse(zlib.gunzipSync(raw)), lim = 9000 / j.q; most = Math.max(most, raw.length); sum += raw.length;
    const run = (a, i) => { let x = 0, y = 0; for (; i < a.length; i += 2) { x += a[i]; y += a[i + 1]; if (!(Math.abs(x) <= lim && Math.abs(y) <= lim)) return false; } return i === a.length; };
    if (!["b", "a", "x", "t", "g"].every(k => Array.isArray(j[k])) || ![...j.b, ...j.a].every(a => a.every(h => run(h, 0))) || !j.x.every(a => run(a, 0)) || !j.t.every(a => typeof a[0] === "string" && a.length > 3 && a.slice(3).every(h => run(h, 0))) || !j.g.every(a => a[0] && Math.abs(a[1]) <= lim && Math.abs(a[2]) <= lim)) wrong.push(f);
    n.halls += j.t.length; n.gates += j.g.length; if (j.t.length) n.some++;
    const ly = { names: [...j.t.filter(a => a[0]).map(([n, x, y]) => ({ k: "h", n, x: x * j.q, y: y * j.q })), ...j.g.map(([n, x, y]) => ({ k: "g", n, x: x * j.q, y: y * j.q }))] };
    for (const s of [0.06, 0.5]) {
      const sel = [...ctx.names(ctx.labels(null, ly, s), g, s, [])], b = sel.map(a => { const w = 7 * a.n.length / 2; return [a.x * s - w, -a.y * s - 8, a.x * s + w, -a.y * s + 8]; }); shown[s > 0.1 ? 1 : 0] += sel.length;
      b.forEach((p, i) => b.forEach((q, k) => { if (k > i && p[0] < q[2] && p[2] > q[0] && p[1] < q[3] && p[3] > q[1]) hit++; }));
    }
  }
  check(files.length > 1000 && !wrong.length && n.some > 900, `${files.length} airports' layouts read: ${n.halls} terminals at ${n.some} of them, ${n.gates} gates`, [wrong.slice(0, 9), n]);
  check(most < 60000 && sum < 12e6, `largest ${Math.round(most / 1000)} KB, together ${(sum / 1e6).toFixed(1)} MB`, [most, sum]);
  check(!hit && shown[1] > 2 * shown[0], "no two of their names touch, gates only close up", [hit, shown]);
}
// the streets, railways and buildings round them (site/streets/, tools/airport_streets.py)
{
  const at = fileURLToPath(new URL("../site/streets/", import.meta.url)), files = fs.readdirSync(at), laid = new Set(fs.readdirSync(fileURLToPath(new URL("../site/layout/", import.meta.url)))), wrong = [], n = { s: 0, b: 0 }; let most = 0, sum = 0;
  for (const f of files) {
    const raw = fs.readFileSync(at + f), j = JSON.parse(zlib.gunzipSync(raw)), run = (a, i, lim) => { let x = 0, y = 0; for (; i < a.length; i += 2) { x += a[i]; y += a[i + 1]; if (!(Math.abs(x) <= lim && Math.abs(y) <= lim)) return false; } return i === a.length; };
    most = Math.max(most, raw.length); sum += raw.length; n.s += j.s.length; n.b += j.b.length;
    if (!j.s.length || !j.s.every(a => a[0] >= 0 && a[0] < 4 && a.length > 4 && run(a, 1, 7504 / j.q)) || !j.l.every(a => run(a, 0, 7504 / j.q)) || !j.b.every(a => a.length > 5 && run(a, 0, 10504 / j.q))) wrong.push(f);   // a building across the edge is kept whole
  }
  const none = [...laid].filter(f => !files.includes(f)); check(files.length > 1300 && !wrong.length && !none.length, `${files.length} airports' streets read, for every airport with a layout: ${n.s} streets, ${n.b} buildings`, [wrong.slice(0, 9), none.slice(0, 20)]);
  check(most < 400000 && sum < 90e6, `largest ${Math.round(most / 1000)} KB, together ${(sum / 1e6).toFixed(1)} MB`, [most, sum]);
}
process.exit(fail ? 1 : 0);
