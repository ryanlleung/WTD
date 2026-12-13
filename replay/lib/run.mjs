// Replays one scenario: walks the fake clock through the timeline, hands each event to
// the page's code, and writes down after each step what the page would show and where
// the aircraft really is.
import { FakeClock } from "./clock.mjs";
import { loadApp } from "./app.mjs";
import { materialize, indexAt, runField, runLabel, localIso } from "./fixture.mjs";
import { gcKm } from "./geo.mjs";

const M = 60e3;
export const THRESHOLDS = { light: 0.14, moderate: 0.20, severe: 0.45 };   // gtg_route.DEFAULT_THRESHOLDS
const catOf = e => e == null ? null : e >= THRESHOLDS.severe ? 3 : e >= THRESHOLDS.moderate ? 2 : e >= THRESHOLDS.light ? 1 : 0;

// Category at a place, level and time from the forecast the phone holds: null when it has no map for that time.
function forecastAt(m, held, p, fl, ms) {
  if (!held || fl < 100) return { cat: fl < 100 ? 0 : null, run: null };
  const near = held.times.filter(x => Math.abs(x.valid - ms) <= 1.5 * 3600e3).sort((a, b) => Math.abs(a.valid - ms) - Math.abs(b.valid - ms))[0];
  if (!near) return { cat: null, run: null };
  let e = 0;
  for (const q of runField(m, near.run, near.valid)) if (fl >= q.fl[0] && fl <= q.fl[1] && gcKm(p, q) <= q.r_km) e = Math.max(e, q.edr);
  return { cat: catOf(e), run: runLabel(near.run) };
}

export function replay(fx, anchor, { appPath, stepMin = 1 } = {}) {
  const m = materialize(fx, anchor), clock = new FakeClock(m.events.length ? Math.min(m.events[0].ms, m.sched) : m.sched);
  const app = loadApp(appPath, clock); app.setup(m);
  const rows = [], log = [];
  let held = null, asleep = false, ev = 0;
  const rel = ms => Math.round((ms - m.sched) / M * 10) / 10;
  const online = ms => m.online.some(([a, b]) => ms >= a && ms <= b);
  const note = (ms, what, extra = {}) => log.push({ rel: rel(ms), tk: Math.round((ms - m.marks.takeoff) / M * 10) / 10, what, ...extra });
  const handle = e => {
    const ms = e.ms;
    if (e.type === "sleep") { asleep = true; note(ms, "screen off", { id: e.id }); return; }
    if (e.type === "wake") { asleep = false; note(ms, "screen on", { id: e.id }); return; }
    if (e.type === "refresh") {
      if (!online(ms)) { note(ms, "refresh: offline, kept " + (held ? "the saved forecast" : "nothing"), { id: e.id }); return; }
      if (e.interrupted) { note(ms, "refresh: interrupted, kept the saved forecast", { id: e.id }); return; }
      held = indexAt(ms, m.runs);
      const runs = [...new Set(held.times.map(x => runLabel(x.run)))];
      note(ms, `refresh: ${held.times.length} times, runs ${runs.join(" + ")}, maps to schedule+${Math.round((held.times[held.times.length - 1].valid - m.sched) / 3600e3)} h`, { id: e.id });
      return;
    }
    if (e.type === "mark") return;
    if (asleep && e.type === "fix") { note(ms, "fix dropped: screen off", { id: e.id }); return; }   // watchPosition doesn't call back while asleep
    if (e.type === "fix") { const b = app.rebuilds; app.gpsFix(e.fix, e.ts); if (e.single || e.tag || app.rebuilds > b) note(ms, `fix${e.ts < ms ? ` (${Math.round((ms - e.ts) / M)} min old)` : ""}${app.rebuilds > b ? ", route rebuilt" : ""}`, { id: e.id, tag: e.tag, acc: e.fix.acc }); return; }
    if (e.type === "took_off_button") { app.tookOff(); note(ms, "pressed Took off now", { id: e.id }); return; }
    if (e.type === "seatback") { const r = app.seatback(e.cities); note(ms, "seat-back distances " + e.cities.map(c => `${c.name} ${c.km} km`).join(", ") + (r.rejected ? `: rejected (off by ${r.rms} km)` : `: set ${r.t} min in, ${r.off_km} km off plan, fit ${r.rms} km`), { id: e.id }); return; }
    if (e.type === "seatback_left") { const r = app.seatbackLeft(e.left_min); note(ms, `seat-back time to destination ${e.left_min} min: set ${Math.round(r.t)} min in`, { id: e.id }); return; }
    if (e.type === "set_alt") { app.setAlt(e.ft); note(ms, `altitude set by hand: ${e.ft} ft`, { id: e.id }); return; }
  };
  for (let t = clock.now(); t <= m.end; t += stepMin * M) {
    while (ev < m.events.length && m.events[ev].ms <= t) { clock.set(Math.max(clock.now(), m.events[ev].ms)); handle(m.events[ev++]); }
    clock.set(t);
    if (t < m.sched - 30 * M) continue;                                    // rows from half an hour before departure
    if (asleep) { rows.push({ rel: rel(t), tk: Math.round((t - m.marks.takeoff) / M), asleep: true }); continue; }   // nothing is drawn while the screen is off   // nothing is drawn while the screen is off
    const T = m.truth(t), st = app.state(), onPlan = app.planTime(T), dur = app.plan0[app.plan0.length - 1].t;
    const truthT = T.phase === "ground" ? 0 : T.phase === "landed" ? dur : onPlan.t;
    const pageT = st.tc <= 0 ? 0 : st.tc >= st.dur ? dur : app.planTime(st.at).t;   // the page's answer, measured the same way
    const fA = forecastAt(m, held, st.at, st.fl, t), fT = forecastAt(m, held, T, T.fl, t);
    rows.push({
      rel: rel(t), tk: Math.round((t - m.marks.takeoff) / M), utc: localIso(t, "+00:00"), dep_local: localIso(t, m.fx.flight.from.tz), arr_local: localIso(t, m.fx.flight.to.tz),
      phase: T.phase, bends: app.rebuilds, truth: { air: Math.round(T.air), plan_t: Math.round(truthT * 10) / 10, fl: T.fl, lat: +T.lat.toFixed(3), lon: +T.lon.toFixed(3), off_plan_km: Math.round(onPlan.d) },
      app: { t: Math.round(st.t * 10) / 10, tc: Math.round(st.tc * 10) / 10, coverage: st.coverage, how: st.how.replace(/, \d+ km from the planned track$/, ""), off: st.off == null ? null : Math.round(st.off), fl: Math.round(st.fl), flHow: st.flHow, bent: st.bent, unc: st.unc, source: st.source },
      page_plan_t: Math.round(pageT * 10) / 10, err_min: Math.round((pageT - truthT) * 10) / 10, err_km: Math.round(gcKm(st.at, T)), err_fl: Math.round(st.fl - T.fl),
      forecast: { run: fA.run, cat: fA.cat, cat_truth: fT.cat, fetched: held ? rel(held.fetched) : null },
    });
  }
  // what forecast the phone carried into the air, and which newer runs it never saw
  const inAir = held && held.times.filter(x => x.valid >= m.marks.takeoff - 1.5 * 3600e3 && x.valid <= m.marks.land + 1.5 * 3600e3);
  const newer = m.runs.filter(r => held && r > Math.max(...held.times.map(x => x.run)) && r + 4 * 3600e3 <= m.marks.land);
  const forecast = !held ? "no forecast saved" : !inAir.length ? `saved ${rel(held.fetched)} min from schedule, with nothing for the flight` :
    `in the air: runs ${[...new Set(inAir.map(x => runLabel(x.run)))].join(" + ") || "none"}, saved ${rel(held.fetched)} min from schedule, ` +
    (inAir.length && inAir[inAir.length - 1].valid >= m.marks.land ? "covering the whole flight" : `ending at takeoff+${inAir.length ? Math.round((inAir[inAir.length - 1].valid + 1.5 * 3600e3 - m.marks.takeoff) / M) : 0} min`) +
    (newer.length ? `; newer run${newer.length > 1 ? "s" : ""} ${newer.map(runLabel).join(", ")} came out after the phone went offline` : "");
  return { m, rows, log, rebuilds: app.rebuilds, forecast };
}
