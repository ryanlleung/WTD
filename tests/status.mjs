// The status before takeoff: the worst category of the flight, and its longest spell. Read out of site/app.js.
//   node tests/status.mjs   (prints PASS/FAIL lines)
import fs from "node:fs";
const src = fs.readFileSync(new URL("../site/app.js", import.meta.url), "utf8"), i = src.indexOf("function worstSpell("), j = src.indexOf("const hm = m =>", i);
const worst = new Function(src.slice(i, j) + "; return worstSpell;")();
let bad = 0; const check = (what, cats, want, dur = (cats.length - 1) * 5) => { const got = worst(t => cats[t / 5], dur), ok = got.join() === want.join(); console.log((ok ? "PASS " : "FAIL ") + what + (ok ? "" : "  " + JSON.stringify([got, want]))); if (!ok) bad++; };
check("a short spell at takeoff, a longer one later: the longer", [2, 2, 0, 1, 2, 2, 2, 2, 1, 0], [2, 20, 40]);
check("two as long: the first", [0, 2, 2, 0, 2, 2, 0], [2, 5, 15]);
check("worse but shorter wins over longer and milder", [2, 2, 2, 2, 0, 3, 0], [3, 25, 30]);
check("a longer spell of the same after it", [1, 1, 3, 0, 3, 3, 0], [3, 20, 30]);
check("up to landing, not past it", [0, 0, 1, 1], [1, 10, 17], 17);
check("smooth all the way", [0, 0, 0], [0, 0, 10]);
check("no forecast", [-1, -1], [-1, 0, 0]);
process.exit(bad ? 1 : 0);
