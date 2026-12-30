// Which terrain tiles a view draws: one sharpness for the whole of it, never sharp and blurred squares side by side for good
// (Ryan on a 4K screen, 30 Dec). Made-up tiles, read out of site/app.js.
//   node tests/terrain.mjs   (prints PASS/FAIL lines)
import fs from "node:fs";
const src = fs.readFileSync(new URL("../site/app.js", import.meta.url), "utf8"), cut = (a, b) => { const i = src.indexOf(a), j = src.indexOf(b, i); if (i < 0 || j < 0) throw new Error("not found: " + a); return src.slice(i, j); };
let bad = 0; const check = (ok, what, extra) => { console.log((ok ? "PASS " : "FAIL ") + what + (ok ? "" : "  " + JSON.stringify(extra))); if (!ok) bad++; };
const code = cut("const TDPP = ", "const texag = ") + cut("function terrTile(", "// Finer ground round an airport") + cut("function terrKeys(", "// The shaded picture") + cut("const TVIEW = {}", "// Draws it; tf(shift)");
const world = wide => {
  const all = d => { const out = []; for (let lo = -180; lo < 180; lo += d) for (let la = -90; la < 90; la += d) out.push(lo + "_" + la); return out; };
  const TIX = { id: "x", by: {} }; for (const [lv, d] of [[1, 90], [2, 10]]) TIX.by[lv] = { lv, d, n: 4, q: 1, set: new Set(all(d)) };   // land everywhere: the most tiles there can be
  const asked = [], fail = new Set(), wait = [];
  const fetch = url => { const id = /terrain\/(.*)\.bin/.exec(url)[1]; asked.push(id); return new Promise((ok, no) => wait.push([id, () => fail.has(id) ? no(new Error("no")) : ok({ ok: true, arrayBuffer: async () => 0 })])); };
  const f = new Function("fetch", "IX", "WIDE", "S", "setTimeout", `let TGEN = 0, TBAD = 0, SHEET = ""; const terrIx = () => IX, terrDecode = async () => new Int16Array(36), mapSoon = () => {}, v3Soon = mapSoon, xsSoon = mapSoon, drawAirportsSoon = mapSoon; ${code}; TIX = IX; return { terrWant, TT, TMAX };`)(fetch, TIX, { matches: wide }, {}, () => 1);
  const come = async (which = () => true) => { const now = wait.filter(x => which(x[0])); for (const x of now) { wait.splice(wait.indexOf(x), 1); x[1](); } await new Promise(r => setTimeout(r, 0)); await new Promise(r => setTimeout(r, 0)); };
  return { ...f, asked, fail, wait, come };
};
const kinds = w => { let fine = 0, coarse = 0; for (const b of w.by) { fine += b.fine.length; coarse += b.coarse.length; } return [fine, coarse]; };
const view = [0.045, 60, 180, 10, 60];     // 12 by 5 tiles: a 4K map just past the change of level
{ const w = world(true); let n1 = 0; const first = id => id[0] === "1", some = id => id[0] === "2" && n1++ < 20;
  w.terrWant("map", ...view); await w.come(some); w.terrWant("map", ...view); await w.come(first);
  let k = kinds(w.terrWant("map", ...view)); check(k[0] === 0 && k[1] > 0, "while tiles are still coming the whole view is at one level", k);
  await w.come(); k = kinds(w.terrWant("map", ...view)); check(k[0] === 60 && k[1] === 0, "sharp all over once they are here, also at 4K", k);
  const n = w.asked.length; for (let i = 0; i < 20; i++) { w.terrWant("map", ...view); w.terrWant("air", 0.01, 110, 128, 20, 38); w.terrWant("globe", 0.04, -30, 40, 20, 70); await w.come(); }
  check(new Set(w.asked).size === w.asked.length && w.asked.length - n < 50, "three views at once push no tile out: none is fetched twice", w.asked.length);
  w.terrWant("map", 0.045, 70, 190, 10, 60); await w.come(first); k = kinds(w.terrWant("map", 0.045, 70, 190, 10, 60)); check(k[0] > 0 && k[1] > 0, "moved on, it stays sharp, with the coarse level under the tiles on their way", k); }
{ const w = world(true), v = [0.045, 140, 260, 20, 70]; for (let i = 0; i < 4; i++) { w.terrWant("map", ...v); await w.come(); }
  const by = w.terrWant("map", ...v).by, s = by.map(b => b.fine.length > 0 && !b.coarse.length); check(by.length === 2 && s[0] && s[1], "the same level on both sides of the 180th meridian", s);
  const x = [0.045, 150, 330, 10, 80]; for (let i = 0; i < 4; i++) { w.terrWant("map", ...x); await w.come(); }
  const l = w.terrWant("map", ...x).by.map(b => b.fine.length); check(l.every(q => !q), "too many tiles for the view: coarse on both sides, not on one", l); }
{ const w = world(true); w.fail.add("2/90_30"); for (let i = 0; i < 4; i++) { w.terrWant("map", ...view); await w.come(); }
  const k = kinds(w.terrWant("map", ...view)); check(k[0] === 59 && k[1] > 0, "a tile that fails holds up nothing else", k); }
{ const w = world(false); check(w.TMAX() === 40, "a phone keeps to 40 tiles"); }
process.exit(bad ? 1 : 0);
