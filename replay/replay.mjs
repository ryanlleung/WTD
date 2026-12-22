#!/usr/bin/env node
// Replays the synthetic flights in replay/fixtures through the page's position code
// (site/app.js) with a fake clock, in seconds. See replay/README.md.
//
//   node replay/replay.mjs                         every fixture and scenario: checks and a summary
//   node replay/replay.mjs oceanic_overnight       one fixture, all its scenarios
//   node replay/replay.mjs short_intl:utc_midnight --timeline 10   one scenario, a row every 10 min
//   node replay/replay.mjs --json out/             write each full trace as JSON
//   node replay/replay.mjs --check                 fail if anything differs from replay/baseline.json,
//                                                  if two runs differ, or if the day changes the result
//   node replay/replay.mjs --record                write replay/baseline.json from this run
//   node replay/replay.mjs --export out/ --anchor 2031-05-02   the oceanic past tracks as sealed data/tracks files
import { readdirSync, writeFileSync, readFileSync, mkdirSync, existsSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import { loadFixture, scenario, materialize, localIso } from "./lib/fixture.mjs";
import { replay } from "./lib/run.mjs";
import { runChecks } from "./lib/checks.mjs";

const seal = createRequire(import.meta.url)("../tests/offline/seal.js");
const here = dirname(fileURLToPath(import.meta.url)), root = join(here, "..");
const args = process.argv.slice(2), opt = k => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : null; }, flag = k => args.includes(k);
const appPath = opt("--app") || join(root, "site", "app.js");
const ANCHORS = ["2031-03-14", "2033-10-02"];   // two arbitrary days, for checking the result doesn't depend on the date
const anchor = opt("--anchor") || ANCHORS[0];
const want = args.filter((a, i) => !a.startsWith("--") && !(i && ["--json", "--anchor", "--timeline", "--export", "--app"].includes(args[i - 1])));

const fixtures = readdirSync(join(here, "fixtures")).filter(f => f.endsWith(".json")).sort().map(f => loadFixture(join(here, "fixtures", f)));
const jobs = [];
for (const fx of fixtures) for (const sc of ["main", ...Object.keys(fx.scenarios || {})]) {
  const name = `${fx.id}:${sc}`;
  if (!want.length || want.some(w => w === fx.id || w === name)) jobs.push({ fx, sc, name });
}
if (!jobs.length) { console.error("No such fixture or scenario. Have: " + fixtures.map(f => f.id).join(", ")); process.exit(2); }

if (opt("--export")) {                     // synthetic data/tracks files, for a local copy of the site
  const dir = opt("--export"); mkdirSync(join(dir, "data", "tracks"), { recursive: true });
  for (const fx of fixtures) { const m = materialize(fx, anchor); if (m.tracks) seal(join(dir, "data", "tracks"), fx.flight.name, m.tracks); }
  console.log(`Wrote synthetic tracks for ${anchor} to ${dir}/data/tracks`);
  process.exit(0);
}

// The part of a trace that must not depend on the calendar day: everything but the clock labels.
const relative = res => JSON.stringify({ rows: res.rows.map(({ utc, dep_local, arr_local, ...r }) => r), log: res.log });
const sym = p => p === true ? "pass" : p === false ? "FAIL" : "hook";

const t0 = performance.now(), summary = {}, problems = [];
for (const j of jobs) {
  const fx = scenario(j.fx, j.sc), s0 = performance.now();
  const res = replay(fx, anchor, { appPath }), ms = performance.now() - s0, checks = runChecks(res);
  summary[j.name] = Object.fromEntries(checks.map(c => [c.id, sym(c.pass)]));
  if (flag("--check")) {
    const again = replay(fx, anchor, { appPath });
    if (relative(again) !== relative(res)) problems.push(`${j.name}: two runs on the same day differ`);
    const other = replay(fx, ANCHORS[1], { appPath });
    if (relative(other) !== relative(res)) problems.push(`${j.name}: the result changes with the calendar day (${anchor} vs ${ANCHORS[1]})`);
  }
  const m = res.m, air = res.rows.filter(r => r.phase === "air" && !r.asleep), maxErr = Math.max(...air.map(r => Math.abs(r.err_min)));
  console.log(`\n== ${j.name}  (${(ms / 1000).toFixed(2)} s, ${res.rows.length} min simulated)`);
  if (fx.scenario_note) console.log("   " + fx.scenario_note);
  console.log(`   scheduled ${localIso(m.sched, fx.flight.from.tz)}, took off ${localIso(m.marks.takeoff, fx.flight.from.tz)}, landed ${localIso(m.marks.land, fx.flight.to.tz)}`);
  console.log(`   largest progress error in the air: ${maxErr} min; route rebuilt ${res.rebuilds} times`);
  console.log(`   forecast ${res.forecast}`);
  for (const c of checks) console.log(`   ${sym(c.pass).padEnd(4)}  ${c.id.padEnd(28)} ${c.detail}`);
  const every = Number(opt("--timeline"));
  if (every) {
    console.log("\n   events:"); for (const l of res.log) console.log(`     takeoff${l.tk >= 0 ? "+" : ""}${l.tk}  ${l.what}`);
    console.log("\n   tk(min)  local(dep)         truth(plan min, FL)  page(min, FL, how)                                   err(min, km)  forecast(run cat/truth)");
    for (const r of res.rows) {
      if (r.asleep || Math.round(r.rel) % every) continue;
      console.log(`   ${String(r.tk).padStart(6)}  ${r.dep_local.slice(5, 16)}  ${String(r.truth.plan_t).padStart(6)} FL${String(r.truth.fl).padStart(3, "0")}       ${String(r.app.tc).padStart(6)} FL${String(r.app.fl).padStart(3, "0")} ${(r.app.how + (r.app.bent ? " [bent]" : "")).slice(0, 44).padEnd(44)} ${String(r.err_min).padStart(6)} ${String(r.err_km).padStart(5)}   ${r.forecast.run ?? "--"} ${r.forecast.cat ?? "-"}/${r.forecast.cat_truth ?? "-"}`);
    }
  }
  if (opt("--json")) { mkdirSync(opt("--json"), { recursive: true }); writeFileSync(join(opt("--json"), j.name.replace(":", "__") + ".json"), JSON.stringify({ fixture: fx.id, scenario: j.sc, anchor, synthetic: true, marks: Object.fromEntries(Object.entries(m.marks).map(([k, v]) => [k, (v - m.sched) / 60e3])), checks, log: res.log, rows: res.rows }, null, 1)); }
}
console.log(`\n${jobs.length} scenarios in ${((performance.now() - t0) / 1000).toFixed(1)} s` + (flag("--check") ? " (each run three times)" : ""));

const basePath = join(here, "baseline.json");
if (flag("--record")) { writeFileSync(basePath, JSON.stringify({ note: "Check results of the page's current position code on the synthetic fixtures (node replay/replay.mjs --record). pass/FAIL/hook (the page doesn't report it yet).", app: "site/app.js", results: summary }, null, 1) + "\n"); console.log("Recorded " + basePath); }
if (flag("--check")) {
  const base = existsSync(basePath) ? JSON.parse(readFileSync(basePath, "utf8")).results : {};
  for (const [name, res] of Object.entries(summary)) for (const [id, s] of Object.entries(res)) {
    const b = (base[name] || {})[id];
    if (b !== s) problems.push(`${name} ${id}: ${b || "not in baseline"} -> ${s}` + (s === "pass" ? " (better: re-record with --record)" : ""));
  }
  if (problems.length) { console.log("\nDifferences:\n  " + problems.join("\n  ")); process.exit(1); }
  console.log("Same as the baseline, deterministic, and independent of the day.");
}
