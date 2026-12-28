// The page's reading of the routes collected ahead (waysUrl, waysOf), on the made-up files test_routes_of_every_flight writes.
//   node tests/ways.mjs FOLDER   (prints PASS lines)
import vm from "node:vm";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { extractFunction, readApp } from "../replay/lib/extract.mjs";

const src = readApp(fileURLToPath(new URL("../site/app.js", import.meta.url))), ctx = {};
vm.createContext(ctx);
vm.runInContext(["waysUrl", "unline", "waysOf"].map(n => extractFunction(src, n)).join("\n") + "; this.f = { waysUrl, waysOf };", ctx);
const { waysUrl, waysOf } = ctx.f, get = (no, a, b) => waysOf(JSON.parse(readFileSync(process.argv[2] + "/" + waysUrl(a, b).split("/").pop())), no, a, b);
let bad = 0;
const check = (ok, what, x) => { console.log((ok ? "PASS " : "FAIL ") + what + (ok ? "" : " " + JSON.stringify(x))); if (!ok) bad++; };
const near = (p, q) => Math.abs(p[0] - q[0]) < 0.2 && Math.abs(p[1] - q[1]) < 0.2;

let w = get("ZZ123", "LHR", "JFK"), t = w && w.tracks;
check(w && !w.pair && w.flown.length === 2 && w.planes.length === 2, "a number's own flights, with their times and aircraft", w);
check(t && t.length === 3 && !t[0].other && t[2].other, "its own paths first, another flight on the route after", t);
check(t && near(t[0].pts[0], [51.47, -0.46]) && near(t[0].pts.at(-1), [40.64, -73.78]), "the path runs from airport to airport", t && t[0].pts);
check(t && t[0].prof.some(p => p[1] === 370) && t[0].prof.at(-1)[0] > 0.95, "with its levels", t && t[0].prof);
w = get("ZZ999", "LHR", "JFK");
check(w && w.pair && !w.flown.length && !w.planes.length && w.tracks.every(x => x.other), "an unknown number gets the others on the route, not their times", w);
w = get("", "LHR", "JFK"); check(w && w.pair, "no number: the others on the route", w);
w = get("ZZ55", "LAX", "NRT");
check(w && w.flown[0][1] === null && w.tracks[0].pts.some(p => p[1] > 150) && w.tracks[0].pts.every(p => Math.abs(p[1]) <= 180), "over the date line, landing not seen", w);
check(get("ZZ55", "NRT", "LAX") === null, "nothing the other way round");
process.exit(bad ? 1 : 0);
