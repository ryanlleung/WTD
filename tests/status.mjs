// The status before takeoff: the worst category of the flight, and its longest spell; and the give or take on times ahead. Read out of site/app.js.
//   node tests/status.mjs   (prints PASS/FAIL lines)
import fs from "node:fs";
const src = fs.readFileSync(new URL("../site/app.js", import.meta.url), "utf8"), i = src.indexOf("function worstSpell("), j = src.indexOf("const hm = m =>", i);
const { worstSpell: worst, offMin, roughSpells, trackCat } = new Function(src.slice(i, j) + "; return { worstSpell, offMin, roughSpells, trackCat };")();
let bad = 0; const check = (what, cats, want, dur = (cats.length - 1) * 5) => { const got = worst(t => cats[t / 5], dur), ok = got.join() === want.join(); console.log((ok ? "PASS " : "FAIL ") + what + (ok ? "" : "  " + JSON.stringify([got, want]))); if (!ok) bad++; };
check("a short spell at takeoff, a longer one later: the longer", [2, 2, 0, 1, 2, 2, 2, 2, 1, 0], [2, 20, 40]);
check("two as long: the first", [0, 2, 2, 0, 2, 2, 0], [2, 5, 15]);
check("worse but shorter wins over longer and milder", [2, 2, 2, 2, 0, 3, 0], [3, 25, 30]);
check("a longer spell of the same after it", [1, 1, 3, 0, 3, 3, 0], [3, 20, 30]);
check("up to landing, not past it", [0, 0, 1, 1], [1, 10, 17], 17);
check("smooth all the way", [0, 0, 0], [0, 0, 10]);
check("no forecast", [-1, -1], [-1, 0, 0]);
{ // the give or take: as measured for the maps alone (a run against the one 6, 18 and 42 h later) and for the flight alone (1.5, 5 and 14 h in the air), and only ever larger later on
  const say = (what, ok, got) => { console.log((ok ? "PASS " : "FAIL ") + what + (ok ? "" : "  " + JSON.stringify(got))); if (!ok) bad++; };
  const maps = [6, 18, 42].map(h => offMin(h, 0)), way = [1.5, 5, 14].map(h => offMin(0, h)), all = []; for (let h = 0; h <= 15; h++) all.push(offMin(8 + h, h));
  say("give or take of the maps and of the flight as measured", maps.every((v, k) => Math.abs(v - [10, 25, 35][k]) <= 5) && way.every((v, k) => Math.abs(v - [8, 20, 25][k]) <= 5), [maps, way]);
  say("it grows along a long flight and never shrinks", all.every((v, k) => !k || v >= all[k - 1]) && all[15] >= all[0] + 15, all);
  const cats = [2, 0, 0, 1, 1, 0, 1, 0, 0, 0, 1], sp = c => JSON.stringify(roughSpells(t => c[t / 5], (c.length - 1) * 5));
  say("with moderate air only that is marked", sp(cats) === "[[0,5]]", sp(cats)); say("else light, a short gap within a spell", sp([0, ...cats.slice(1)]) === "[[15,35],[50,50]]", sp([0, ...cats.slice(1)]));
}
{ // the time slider's track in 90 stretches of a 15 h flight, about 10 min each: a 5 min moderate spell anywhere shows, a light one only where it stands
  const n = 90, dur = 900, track = at => Array.from({ length: n }, (_, k) => trackCat(at, k / n * dur, (k + 1) / n * dur)), miss = [];
  for (let m = 0; m < dur; m += 5) if (track(t => Math.abs(t - m) < 2.5 ? 2 : 0).filter(c => c === 2).length !== 1) miss.push(m);
  const ok = !miss.length && track(t => t >= 100 && t <= 200 ? 1 : 0).filter(c => c).length === 10 && track(t => t > 450 ? -1 : 0).filter(c => c < 0).length === 45;
  console.log((ok ? "PASS " : "FAIL ") + "a short moderate spell is on the time slider's track" + (ok ? "" : "  " + JSON.stringify(miss))); if (!ok) bad++;
}
process.exit(bad ? 1 : 0);
