// A flight number listed for more than one route: the page must follow the route the site
// keeps flown paths for, not the public route list, and never a flown path that went
// elsewhere. Synthetic flights only (TST…). Run: node tests/route_pick.mjs (prints PASS lines).
import vm from "node:vm";
import { fileURLToPath } from "node:url";
import { extractFunction, extractConst, readApp } from "../replay/lib/extract.mjs";

const src = readApp(fileURLToPath(new URL("../site/app.js", import.meta.url)));
const ctx = { Math };
vm.createContext(ctx);
vm.runInContext(["const rad = Math.PI / 180;", ...["xyz", "angle", "gcKm"].map(n => extractConst(src, n)),
  ...["chooseEnds", "fitsEnds"].map(n => extractFunction(src, n)), "this.chooseEnds = chooseEnds; this.fitsEnds = fitsEnds;"].join("\n"), ctx);
const { chooseEnds, fitsEnds } = ctx;
let bad = 0;
const check = (ok, what) => { console.log((ok ? "PASS " : "FAIL ") + what); if (!ok) bad++; };

// the public list says TST123 is SIN-HKT; the site flies it SIN-BKK
const listed = { from: "SIN", to: "BKK", tracks: [] };
let c = chooseEnds(listed, { from: "SIN", to: "HKT" });
check(c.from === "SIN" && c.to === "BKK" && c.src === "listed", "the site's listed route wins over the public list");
check(c.other && c.other.to === "HKT", "the other public route is reported");
c = chooseEnds(listed, null);
check(c && c.to === "BKK", "the listed route works without the public list (offline or not found)");
c = chooseEnds(null, { from: "SIN", to: "HKT" });
check(c.to === "HKT" && c.src === "public", "an unlisted number uses the public list");
check(chooseEnds(null, null) === null, "nothing found gives nothing");
c = chooseEnds(listed, { from: "SIN", to: "BKK" });
check(c.other === null, "no note when both agree");

const SIN = { lat: 1.36, lon: 103.99 }, BKK = { lat: 13.69, lon: 100.75 };
const flown = { day: 1, pts: [[1.4, 103.9], [7.5, 102.2], [13.6, 100.8]] };
const went = { day: 2, pts: [[1.4, 103.9], [5.0, 100.0], [8.1, 98.3]] };   // the same number to Phuket that day
check(fitsEnds(flown, SIN, BKK), "a path from SIN to BKK is followed");
check(!fitsEnds(went, SIN, BKK), "a path that ended elsewhere is dropped");
check(!fitsEnds({ day: 3, pts: [[13.6, 100.8], [1.4, 103.9]] }, SIN, BKK), "a path flown the other way is dropped");
check(fitsEnds({ hand: true, pts: [[7, 102]] }, SIN, BKK), "a path entered by hand is kept");
check(!fitsEnds({ day: 4, pts: [] }, SIN, BKK), "an empty path is dropped");
process.exit(bad ? 1 : 0);
