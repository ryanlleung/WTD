// Altitude from a typed cabin pressure (cabinFl, cabinDp). Run: node tests/baro.mjs (prints PASS lines).
import vm from "node:vm";
import { fileURLToPath } from "node:url";
import { extractFunction, readApp } from "../replay/lib/extract.mjs";

const src = readApp(fileURLToPath(new URL("../site/app.js", import.meta.url)));
const block = src.slice(src.indexOf("const CABIN ="), src.indexOf("function cabinDp"));
const ctx = { Math }; vm.createContext(ctx);
vm.runInContext([block, extractFunction(src, "cabinDp"), extractFunction(src, "cabinFl"),
  "this.stdHpa = stdHpa; this.stdFl = stdFl; this.go = (hpa, ac, cruise, cal) => cabinFl(hpa, ...cabinDp(ac, cruise, cal));"].join("\n"), ctx);
let bad = 0;
const check = (ok, what) => { console.log((ok ? "PASS " : "FAIL ") + what); if (!ok) bad++; };
const near = (a, b, d) => Math.abs(a - b) <= d, { stdHpa, stdFl, go } = ctx;

check(near(stdHpa(0), 1013.25, 0.1) && near(stdHpa(350), 238.4, 0.5) && near(stdHpa(390), 196.8, 0.5), "standard atmosphere: sea level, FL350, FL390");
check([100, 300, 360, 361, 400].every(f => near(stdFl(stdHpa(f)), f, 0.5)), "pressure to level and back");
// published pairs: cabin altitude (ft), aircraft level
for (const [ac, cabin, fl, cruise] of [["A321", 8000, 390, 390], ["B77W", 5200, 340, 340], ["B763", 7000, 370, 370], ["B738", 8000, 410, 410]]) {
  const g = go(stdHpa(cabin / 100), ac, cruise);
  check(g && near(g.fl, fl, g.err), `${ac}: ${cabin} ft cabin gives FL${g && Math.round(g.fl)} ±${g && Math.round(g.err)} (published FL${fl})`);
}
const a = go(780, "", 370), b = go(780, "A320", 370), c = go(780, "A320", 370, 8.05);
check(a.err > b.err && b.err > c.err, `less sure without the type (±${Math.round(a.err)}), surest once calibrated (±${Math.round(c.err)})`);
check(go(1010, "A320", 370) === null && go(600, "A320", 370) === null, "a ground reading or an impossible one gives nothing");
process.exit(bad ? 1 : 0);
