// The world's coastlines on the flat map: a coast over the 180th meridian must not cut a band out of the land, and one round
// the pole is closed over it. Made-up coasts, read out of site/app.js.
//   node tests/land.mjs   (prints PASS/FAIL lines)
import fs from "node:fs";
const src = fs.readFileSync(new URL("../site/app.js", import.meta.url), "utf8"), i = src.indexOf("function unwrapRing("), j = src.indexOf("// ---------- finer coastlines", i);
let bad = 0; const check = (ok, what, extra) => { console.log((ok ? "PASS " : "FAIL ") + what + (ok ? "" : "  " + JSON.stringify(extra))); if (!ok) bad++; };
class Path2D { constructor() { this.r = []; } moveTo(x, y) { this.r.push([[x, y]]); } lineTo(x, y) { this.r[this.r.length - 1].push([x, y]); } closePath() {} }
const land = [
  [[[100, 50], [100, 72], [179, 70], [180, 69], [-180, 69], [-170, 66], [-180, 65], [180, 65], [170, 60], [100, 50]]],   // over it eastwards, both ways along the line
  [[[-120, 50], [-120, 70], [-60, 70], [-60, 50], [-120, 50]], [[-100, 58], [-90, 58], [-90, 62], [-100, 62], [-100, 58]]],   // an ordinary one with a lake
  [[[-180, -80], [-90, -70], [0, -70], [90, -70], [180, -80]]]];                                                           // round the pole
const p = new Function("land", "Path2D", src.slice(i, j) + "; return landPath();")(land, Path2D);
const at = (x, y) => { let n = 0; for (const r of p.r) for (let a = 0, b = r.length - 1; a < r.length; b = a++) { const [x0, y0] = r[a], [x1, y1] = r[b]; if (y0 > y !== y1 > y && x < x0 + (y - y0) / (y1 - y0) * (x1 - x0)) n++; } return n % 2; };   // even-odd, as it is filled
check(at(150, 67) && at(179, 67) && at(-179, 67) && at(-172, 66.2), "land on both sides of the 180th meridian");
check(!at(-140, 67) && !at(0, 67) && at(-110, 67) && !at(-95, 60), "no band across the rest of the world; lakes stay lakes", [at(-140, 67), at(0, 67), at(-110, 67), at(-95, 60)]);
check(at(10, -88) && at(-170, -85) && !at(10, -60), "Antarctica reaches the pole");
process.exit(bad ? 1 : 0);
