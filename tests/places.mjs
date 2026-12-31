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
vm.createContext(ctx); vm.runInContext(src.match(/const AP_NEAR = .*?;/)[0] + extractFunction(src, "apNames") + "; this.names = apNames;", ctx);
const g = { measureText: t => ({ width: 7 * t.length }) }; let shown = [0, 0], touch = 0;
// how many of the names shown at a scale touch another
const touching = (sel, s) => { const b = sel.filter(a => a.at <= s).map(a => { const w = 7 * a.n.length; return a.k === "t" ? [a.x * s - 4, -a.y * s - 8, a.x * s + w + 8, -a.y * s + 8] : [a.x * s - w / 2, -a.y * s - 8, a.x * s + w / 2, -a.y * s + 8]; }); let n = 0; b.forEach((p, i) => b.forEach((q, k) => { if (k > i && p[0] < q[2] && p[2] > q[0] && p[1] < q[3] && p[3] > q[1]) n++; })); return n; };
const swept = (a, i, lim) => { let x = 0, y = 0; for (; i < a.length; i += 2) { x += a[i]; y += a[i + 1]; if (!(Math.abs(x) <= lim && Math.abs(y) <= lim)) return false; } return i === a.length; };
for (const f of list) {
  const raw = fs.readFileSync(dir + f), j = JSON.parse(zlib.gunzipSync(raw)), lim = 90100 / j.q; big = Math.max(big, raw.length); total += raw.length;
  const run = (a, i) => { let x = 0, y = 0; for (; i < a.length; i += 2) { x += a[i]; y += a[i + 1]; if (!(Math.abs(x) <= lim && Math.abs(y) <= lim)) return false; } return i === a.length; };
  if (!["r", "w", "v", "u", "t", "p", "i"].every(k => Array.isArray(j[k])) || !j.r.every(a => a[0] >= 0 && a[0] < 3 && run(a, 1)) || !j.v.every(a => run(a, 1)) || !j.w.every(a => a.slice(3).every(h => run(h, 0))) || ![...j.u, ...(j.s || [])].every(a => a.every(h => run(h, 0))) || !j.t.every(a => a[0] && a[1] > 0)) bad.push(f);
  const names = j.t.map(([n, v, x, y]) => ({ k: "t", n, x: x * j.q, y: y * j.q, v: Math.log10(v) })), sel = [...ctx.names(g, [names])];
  for (const s of [0.0025, 0.01]) shown[s > 0.005 ? 1 : 0] += sel.filter(a => a.at <= s).length, touch += touching(sel, s);
}
check(list.length >= 2898 && !bad.length, `${list.length} airports' files read, all inside their square`, bad.slice(0, 9));
check(big < 150000 && total < 90e6, `largest ${Math.round(big / 1000)} KB, together ${(total / 1e6).toFixed(1)} MB`, [big, total]);
check(!touch && shown[1] > shown[0], `no two names touch, more of them zoomed in (${(shown[0] / list.length).toFixed(0)} an airport, then ${(shown[1] / list.length).toFixed(0)})`, [touch, shown]);
const laid = [];
// how the airports are laid out (site/layout/, tools/airport_layout.py): the same for terminals, taxiways and gates, close up
{
  let most = 0, sum = 0;
  const at = fileURLToPath(new URL("../site/layout/", import.meta.url)), files = fs.readdirSync(at).flatMap(f => { const raw = fs.readFileSync(at + f); most = Math.max(most, raw.length); sum += raw.length; return Object.entries(JSON.parse(zlib.gunzipSync(raw))).map(([c, j]) => [c, j, c.slice(0, 2) + ".gz" === f]); }), wrong = [], n = { halls: 0, gates: 0, some: 0 }; let hit = 0; shown = [0, 0];
  vm.runInContext(src.match(/const apSets = .*;/)[0] + " this.sets = apSets;", ctx);
  for (const [f, j, home] of files) {
    laid.push(f + ".gz"); if (!home) wrong.push(f); const lim = 9000 / j.q;
    const run = (a, i) => { let x = 0, y = 0; for (; i < a.length; i += 2) { x += a[i]; y += a[i + 1]; if (!(Math.abs(x) <= lim && Math.abs(y) <= lim)) return false; } return i === a.length; };
    if (!["b", "a", "x", "t", "g"].every(k => Array.isArray(j[k])) || ![...j.b, ...j.a].every(a => a.every(h => run(h, 0))) || !j.x.every(a => run(a, 0)) || !j.t.every(a => typeof a[0] === "string" && a.length > 3 && a.slice(3).every(h => run(h, 0))) || !j.g.every(a => a[0] && Math.abs(a[1]) <= lim && Math.abs(a[2]) <= lim)) wrong.push(f);
    n.halls += j.t.length; n.gates += j.g.length; if (j.t.length) n.some++;
    const ly = { names: [...j.t.filter(a => a[0]).map(([n, x, y]) => ({ k: "h", n, x: x * j.q, y: y * j.q })), ...j.g.map(([n, x, y]) => ({ k: "g", n, x: x * j.q, y: y * j.q }))] };
    const sel = [...ctx.names(g, ctx.sets(null, null, ly))]; for (const s of [0.06, 0.5]) { shown[s > 0.1 ? 1 : 0] += sel.filter(a => a.at <= s).length; hit += touching(sel, s); }
  }
  check(files.length > 2500 && !wrong.length && n.some > 1500, `${files.length} airports' layouts read: ${n.halls} terminals at ${n.some} of them, ${n.gates} gates`, [wrong.slice(0, 9), n]);
  check(most < 60000 && sum < 12e6, `largest ${Math.round(most / 1000)} KB, together ${(sum / 1e6).toFixed(1)} MB`, [most, sum]);
  check(!hit && shown[1] > 2 * shown[0], "no two of their names touch, gates only close up", [hit, shown]);
}
// the small streets and buildings round them (site/streets/, tools/airport_streets.py)
{
  const at = fileURLToPath(new URL("../site/streets/", import.meta.url)), files = fs.readdirSync(at), wrong = [], n = { s: 0, b: 0 }; let most = 0, sum = 0;
  for (const f of files) {
    const raw = fs.readFileSync(at + f), j = JSON.parse(zlib.gunzipSync(raw)), run = (a, i, lim) => { let x = 0, y = 0; for (; i < a.length; i += 2) { x += a[i]; y += a[i + 1]; if (!(Math.abs(x) <= lim && Math.abs(y) <= lim)) return false; } return i === a.length; };
    most = Math.max(most, raw.length); sum += raw.length; n.s += j.s.length; n.b += j.b.length;
    if (!(j.s.length || j.b.length) || !j.s.every(a => a[0] === 3 && a.length > 4 && run(a, 1, 7504 / j.q)) || !j.b.every(a => a.length > 5 && run(a, 0, 10504 / j.q))) wrong.push(f);   // a building across the edge is kept whole
  }
  const none = laid.filter(f => !files.includes(f)); check(files.length >= 2898 && !wrong.length && !none.length, `${files.length} airports' streets read, for every airport with a layout: ${n.s} streets, ${n.b} buildings`, [wrong.slice(0, 9), none.slice(0, 20)]);
  check(most < 400000 && sum < 130e6, `largest ${Math.round(most / 1000)} KB, together ${(sum / 1e6).toFixed(1)} MB`, [most, sum]);
}
// the ground between the two (site/ground/, tools/airport_ground.py): sea, water, roads, built-up areas and districts
{
  const at = fileURLToPath(new URL("../site/ground/", import.meta.url)), files = fs.readdirSync(at), wrong = [], n = { r: 0, s: 0, n: 0 }; let most = 0, sum = 0, hit = 0;
  for (const f of files) {
    const raw = fs.readFileSync(at + f), j = JSON.parse(zlib.gunzipSync(raw)), lim = 25100 / j.q, some = k => Array.isArray(j[k]); most = Math.max(most, raw.length); sum += raw.length;
    if (!["s", "w", "v", "r", "l", "u", "n"].every(some) || !j.r.every(a => a[0] >= 0 && a[0] < 5 && a.length > 4 && swept(a, 1, lim)) || ![...j.v, ...j.l].every(a => swept(a, 0, lim)) || ![...j.s, ...j.w, ...j.u].every(a => a.every(h => h.length > 5 && swept(h, 0, lim))) || !j.n.every(a => a[0] && a[1] > 0)) wrong.push(f);
    n.r += j.r.length; n.s += j.s.length > 0; n.n += j.n.length;
    const sel = [...ctx.names(g, ctx.sets(null, { names: j.n.map(([n, v, x, y]) => ({ k: v >= 4 ? "t" : "d", n, x: x * j.q, y: y * j.q, v })) }, null))]; for (const s of [0.01, 0.03, 0.2]) hit += touching(sel, s);
  }
  const none = laid.filter(f => !files.includes(f)); check(files.length >= 2898 && !wrong.length && !none.length && !hit, `${files.length} airports' ground read: ${n.r} roads, the sea at ${n.s}, ${n.n} districts whose names don't touch`, [wrong.slice(0, 9), none.slice(0, 20), hit]);
  check(most < 700000 && sum < 220e6, `largest ${Math.round(most / 1000)} KB, together ${(sum / 1e6).toFixed(1)} MB`, [most, sum]);
}
process.exit(fail ? 1 : 0);
