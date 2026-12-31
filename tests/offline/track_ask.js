// End to end: a flight nobody has a path of says so; with the GitHub token GitHub is asked once to look further (track.yml), with
// a progress bar, and what it saves on the branch "state" is followed without the site being built again. Synthetic only: flight TST555 LHR-FRA, GitHub mocked.
//   node tests/offline/track_ask.js [http://127.0.0.1:8765] [fixture dir]   (prints PASS/FAIL lines)
const { chromium } = require("playwright");
const fs = require("fs"), path = require("path"), seal = require("./seal.js");
const BASE = process.argv[2] || "http://127.0.0.1:8765", DIR = process.argv[3] || "/tmp/wtd-offline";
const NOW = new Date("2030-01-15T07:00:00Z"), sleep = ms => new Promise(r => setTimeout(r, ms)), cors = { "access-control-allow-origin": "*" };
const tdir = path.join(DIR, "WTD", "data", "tracks"), file = seal(tdir, "TST555", {});
fs.unlinkSync(file);
let state = null, ended = false, reads = 0;   // the branch's file, whether the run is over, how often the file was asked for
let bad = 0; const check = (ok, what, extra) => { console.log((ok ? "PASS " : "FAIL ") + what + (ok ? "" : "  " + JSON.stringify(extra))); if (!ok) bad++; };
const wf = { name: "TST555", from: { code: "LHR", icao: "EGLL", name: "London", lat: 51.471, lon: -0.462, tz: 0 },
  to: { code: "FRA", icao: "EDDF", name: "Frankfurt", lat: 50.033, lon: 8.571, tz: 0 }, depMs: Date.parse("2030-01-15T09:00:00Z"), dur: 80, cruise: 370, follow: true, guess: true };
(async () => {
  const browser = await chromium.launch(), away = [];
  const open = async token => {
    const ctx = await browser.newContext({ viewport: { width: 412, height: 915 }, serviceWorkers: "block" }), runs = [];
    await ctx.clock.setFixedTime(NOW);
    ctx.on("request", r => { const h = new URL(r.url()).hostname; if (!/^(127\.0\.0\.1|api\.github\.com|cdn\.jsdelivr\.net|)$/.test(h)) away.push(h); });
    await ctx.route("https://api.github.com/**", r => { const u = r.request().url();
      if (/\/contents\/tracks\//.test(u)) reads++;
      if (/\/runs\?/.test(u)) return r.fulfill({ json: { workflow_runs: [{ path: ".github/workflows/track.yml", status: ended ? "completed" : "in_progress", conclusion: ended ? "success" : null, event: "workflow_dispatch" }] }, headers: cors });
      if (/\/contents\/tracks\//.test(u)) return state ? r.fulfill({ body: state, contentType: "application/octet-stream", headers: cors }) : r.fulfill({ status: 404, json: {}, headers: cors });
      if (/dispatches/.test(u)) runs.push(u + " " + (r.request().postData() || "")); return r.fulfill({ status: 204, headers: cors }); });
    await ctx.addInitScript(`localStorage.setItem("wtd:wf", ${JSON.stringify(JSON.stringify(wf))}); ${token ? `localStorage.setItem("wtd:ghtoken", "t");` : ""}`);
    const page = await ctx.newPage(), errors = []; page.on("pageerror", e => errors.push(String(e))); await page.goto(BASE + "/WTD/");
    const msg = () => page.evaluate(() => document.getElementById("qMsg").textContent), kind = () => page.evaluate(() => (JSON.parse(localStorage.getItem("wtd:data") || "null") || {}).route_kind);
    for (let i = 0; i < 80 && !await kind(); i++) await sleep(250);
    return { ctx, page, errors, runs, msg, kind };
  };
  let o = await open(false);
  check(await o.kind() === "direct" && /No recent path seen\. Shortest path/.test(await o.msg()), "no path known: says so, shortest path", await o.msg());
  check(!o.runs.length, "and without a token nothing is asked for", o.runs); await o.ctx.close();
  const asks = () => o.runs.filter(u => /track\.yml/.test(u)), bar = () => o.page.evaluate(() => { const e = document.getElementById("trkProg"); return { hidden: e.hidden, text: e.innerText, w: parseInt(e.querySelector("i").style.width) }; });
  o = await open(true); for (let i = 0; i < 40 && !asks().length; i++) await sleep(250); let b = await bar();
  check(asks().length === 1 && /"flight":"TST555","from":"LHR","to":"FRA"/.test(asks()[0]), "with a token: track.yml is asked for the flight", o.runs);
  check(await o.kind() === "direct" && !b.hidden && /Fetching past routes \d+%/.test(b.text) && b.w >= 5 && b.w < 97, "the shortest path shows meanwhile, with a progress bar", b);
  await o.page.reload(); await sleep(3000); b = await bar();
  check(asks().length === 1 && !b.hidden, "a reload doesn't ask again and goes on waiting", { runs: o.runs, b });
  const pts = []; for (let i = 0; i <= 20; i++) { const f = i / 20; pts.push([+(51.47 - 1.44 * f + 1.5 * Math.sin(Math.PI * f)).toFixed(2), +(-0.46 + 9.03 * f).toFixed(2)]); }
  const made = seal(tdir, "TST555", { flight: "TST555", from: "LHR", to: "FRA", levels: [], flown: [], fetched: 1, sky: NOW / 1000, tracks: [{ day: Date.parse("2030-01-14T08:00:00Z"), src: "adsb.lol", pts }] });
  state = fs.readFileSync(made); fs.unlinkSync(made);   // on the branch, not on the site
  for (let i = 0; i < 48 && await o.kind() !== "track"; i++) await sleep(250);
  check(await o.kind() === "track" && (await bar()).hidden, "the new file is followed within 12 s and the bar goes", { kind: await o.kind(), msg: await o.msg(), b: await bar() });
  check(!o.errors.length, "no page errors", o.errors); await o.ctx.close();
  o = await open(false);
  check(await o.kind() === "track", "a file only on the branch is read from there and followed", { kind: await o.kind(), msg: await o.msg() });
  check(await o.page.evaluate(async () => (await (await caches.open("wtd-data")).keys()).some(r => /\/WTD\/data\/tracks\/\w+\.bin$/.test(r.url))), "and kept on the phone for offline"); await o.ctx.close();
  state = null; ended = true; o = await open(true); await sleep(9000); const n = reads; await sleep(4000);
  check(await o.kind() === "direct" && reads === n && (await bar()).hidden, "a run that finds nothing: the bar goes and it stops looking", { n, reads, b: await bar() }); await o.ctx.close();
  check(!away.length, "no other site is asked anything", [...new Set(away)]);
  await browser.close();
  console.log(bad ? `${bad} FAILED` : "all passed"); process.exit(bad ? 1 : 0);
})();
