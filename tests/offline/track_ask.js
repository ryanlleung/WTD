// End to end: a flight with no flown paths on the site asks GitHub to collect them (track.yml), once,
// then picks the file up when it appears. Synthetic only: flight TST555 LHR-FRA, GitHub mocked.
//   node tests/offline/track_ask.js [http://127.0.0.1:8765] [fixture dir]   (prints PASS/FAIL lines; takes about 2 min)
const { chromium } = require("playwright");
const fs = require("fs"), path = require("path"), seal = require("./seal.js");
const BASE = process.argv[2] || "http://127.0.0.1:8765", DIR = process.argv[3] || "/tmp/wtd-offline";
const NOW = new Date("2030-01-15T07:00:00Z");
const sleep = ms => new Promise(r => setTimeout(r, ms));
const tdir = path.join(DIR, "WTD", "data", "tracks"), file = seal(tdir, "TST555", {});
fs.unlinkSync(file);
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
        if (/\/runs\?/.test(u)) return r.fulfill({ json: { workflow_runs: [{ path: ".github/workflows/track.yml", status: "completed", conclusion: "success", event: "workflow_dispatch", created_at: NOW.toISOString(), updated_at: NOW.toISOString() },
          { path: ".github/workflows/forecast.yml", status: "in_progress", created_at: NOW.toISOString(), run_started_at: new Date(NOW - 100000).toISOString() }] }, headers: { "access-control-allow-origin": "*" } });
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
  check(!bar.hidden && /Fetching past routes \d+%/.test(bar.text) && parseInt(bar.w) >= 70 && parseInt(bar.w) <= 75, "a progress bar shows how far the GitHub runs are", bar);
  await o.page.reload(); await sleep(4000);
  check(asks.length === 1, "a reload doesn't ask again", asks);
  const pts = []; for (let i = 0; i <= 20; i++) { const f = i / 20; pts.push([+(51.47 - 1.44 * f + 1.5 * Math.sin(Math.PI * f)).toFixed(2), +(-0.46 + 9.03 * f).toFixed(2)]); }
  seal(tdir, "TST555", { flight: "TST555", from: "LHR", to: "FRA", levels: [], flown: [], fetched: 1, tracks: [{ day: Date.parse("2030-01-14T08:00:00Z"), src: "adsb.lol", pts }] });
  await sleep(70000);
  check(await o.kind() === "track", "the new file is picked up and followed", { kind: await o.kind(), msg: await o.msg() });
  check(await o.page.evaluate(() => document.getElementById("trkProg").hidden), "the bar goes once the routes are in");
  check(fresh.length === 1 && /forecast\.yml\/dispatches/.test(fresh[0]), "asks once for a fresh copy of the site (its warnings are missing here)", fresh);
  check(!o.errors.length, "no page errors", o.errors);
  fs.unlinkSync(file); await browser.close();
  console.log(bad ? `${bad} FAILED` : "all passed"); process.exit(bad ? 1 : 0);
})();
