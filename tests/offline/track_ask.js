// End to end: a flight with no flown paths on the site asks GitHub to collect them (track.yml), once,
// then picks the file up when it appears. Synthetic only: flight TST555 LHR-FRA, GitHub mocked.
//   node tests/offline/track_ask.js [http://127.0.0.1:8765] [fixture dir]   (prints PASS/FAIL lines; takes about 40 s)
const { chromium } = require("playwright");
const fs = require("fs"), path = require("path"), seal = require("./seal.js");
const BASE = process.argv[2] || "http://127.0.0.1:8765", DIR = process.argv[3] || "/tmp/wtd-offline";
const NOW = new Date("2030-01-15T07:00:00Z");
const sleep = ms => new Promise(r => setTimeout(r, ms));
const tdir = path.join(DIR, "WTD", "data", "tracks"), file = seal(tdir, "TST555", {});
fs.unlinkSync(file);
let state = null, ended = false, reads = 0;   // the branch's file, whether the run is over, how often the file was asked for
let bad = 0; const check = (ok, what, extra) => { console.log((ok ? "PASS " : "FAIL ") + what + (ok ? "" : "  " + JSON.stringify(extra))); if (!ok) bad++; };
const wf = { name: "TST555", from: { code: "LHR", icao: "EGLL", name: "London", lat: 51.471, lon: -0.462, tz: 0 },
  to: { code: "FRA", icao: "EDDF", name: "Frankfurt", lat: 50.033, lon: 8.571, tz: 0 }, depMs: Date.parse("2030-01-15T09:00:00Z"), dur: 80, cruise: 370, follow: true, guess: true };
(async () => {
  const browser = await chromium.launch(), asks = [], fresh = [];
  const open = async (token, ctxIn) => {
    const ctx = ctxIn || await browser.newContext({ viewport: { width: 412, height: 915 }, serviceWorkers: "block" });
    if (!ctxIn) {
      await ctx.clock.setFixedTime(NOW);
      await ctx.route("https://api.github.com/**", r => {
        const u = r.request().url();
        if (/\/contents\/tracks\//.test(u)) { reads++; return state ? r.fulfill({ body: state, contentType: "application/octet-stream", headers: { "access-control-allow-origin": "*" } }) : r.fulfill({ status: 404, json: {}, headers: { "access-control-allow-origin": "*" } }); }
        if (/\/runs\?/.test(u)) return r.fulfill({ json: { workflow_runs: [{ path: ".github/workflows/track.yml", status: ended ? "completed" : "in_progress", conclusion: ended ? "success" : null, event: "workflow_dispatch", created_at: NOW.toISOString(), updated_at: NOW.toISOString() }] }, headers: { "access-control-allow-origin": "*" } });
        (/track\.yml/.test(u) ? asks : fresh).push(u + " " + (r.request().postData() || "")); return r.fulfill({ status: 204, headers: { "access-control-allow-origin": "*" } }); });
      await ctx.addInitScript(`if (!sessionStorage.getItem("x")) { sessionStorage.setItem("x", 1); localStorage.setItem("wtd:wf", ${JSON.stringify(JSON.stringify(wf))}); ${token ? `localStorage.setItem("wtd:ghtoken", "t");` : ""} }`);
    }
    const page = await ctx.newPage(), errors = []; page.on("pageerror", e => errors.push(String(e)));
    await page.goto(BASE + "/WTD/"); await sleep(4000);
    return { ctx, page, errors, msg: () => page.evaluate(() => document.getElementById("qMsg").textContent), kind: () => page.evaluate(() => (JSON.parse(localStorage.getItem("wtd:data") || "null") || {}).route_kind) };
  };
  let o = await open(false);
  for (let i = 0; i < 40 && !/token/.test(await o.msg()); i++) await sleep(250);   // a busy machine can take longer than the 4 s to get there
  check(/token/.test(await o.msg()) && !asks.length, "without a token: says to add one, asks nothing", await o.msg()); await o.ctx.close();
  o = await open(true);
  check(/Fetching past routes/.test(await o.msg()), "with a token: says the routes are being fetched", await o.msg());
  check(asks.length === 1 && /track\.yml\/dispatches/.test(asks[0]) && /"flight":"TST555","from":"LHR","to":"FRA"/.test(asks[0]), "asks track.yml for the flight", asks);
  const bar = await o.page.evaluate(() => { const e = document.getElementById("trkProg"); return { hidden: e.hidden, text: e.innerText, w: e.querySelector("i").style.width }; });
  check(!bar.hidden && /Fetching past routes \d+%/.test(bar.text) && parseInt(bar.w) >= 5 && parseInt(bar.w) < 97, "a progress bar shows that they are on the way", bar);
  await o.page.reload(); await sleep(4000);
  check(asks.length === 1, "a reload doesn't ask again", asks);
  const pts = []; for (let i = 0; i <= 20; i++) { const f = i / 20; pts.push([+(51.47 - 1.44 * f + 1.5 * Math.sin(Math.PI * f)).toFixed(2), +(-0.46 + 9.03 * f).toFixed(2)]); }
  const made = seal(tdir, "TST555", { flight: "TST555", from: "LHR", to: "FRA", levels: [], flown: [], fetched: 1, tracks: [{ day: Date.parse("2030-01-14T08:00:00Z"), src: "adsb.lol", pts }] });
  state = fs.readFileSync(made); fs.unlinkSync(made);   // on the branch, not on the site
  for (let i = 0; i < 40 && await o.kind() !== "track"; i++) await sleep(250);
  check(await o.kind() === "track", "the new file is read from the branch within 10 s, without the site being built, and followed", { kind: await o.kind(), msg: await o.msg() });
  check(await o.page.evaluate(() => document.getElementById("trkProg").hidden), "the bar goes once the routes are in");
  for (let i = 0; i < 40 && !fresh.length; i++) await sleep(250);   // asked 8 s after the page opens
  check(fresh.length === 1 && /forecast\.yml\/dispatches/.test(fresh[0]), "asks once for a fresh copy of the site (its warnings are missing here)", fresh);
  check(!o.errors.length, "no page errors", o.errors);
  const kept = await o.page.evaluate(async () => (await (await caches.open("wtd-data")).keys()).some(r => /\/WTD\/data\/tracks\/\w+\.bin$/.test(r.url)));
  check(kept, "and kept on the phone for offline"); await o.ctx.close();
  state = null; ended = true; o = await open(true); await sleep(9000);   // a run that ends without finding anything
  const n = reads; await sleep(6000);
  check(/No recent path/.test(await o.msg()) && reads === n && await o.page.evaluate(() => document.getElementById("trkProg").hidden), "a run that finds nothing: says so and stops asking", { msg: await o.msg(), n, reads });
  await browser.close();
  console.log(bad ? `${bad} FAILED` : "all passed"); process.exit(bad ? 1 : 0);
})();
