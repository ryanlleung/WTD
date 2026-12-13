// Turns a fixture (replay/fixtures/*.json: every time relative to the scheduled
// departure or the actual takeoff) into a concrete timeline on a chosen calendar day.
// The fixtures use airports whose zones have no daylight saving, so any day gives the
// same flight; the replay checks that by running two days and comparing.
import { readFileSync } from "node:fs";
import { gcKm, gcPoint, offsetRight, destination, wrap, prng } from "./geo.mjs";

const H = 3600e3, M = 60e3;

// "+08:00" -> minutes east of UTC
export const tzMin = tz => { const m = /^([+-])(\d\d):(\d\d)$/.exec(tz); if (!m) throw new Error("bad zone " + tz); return (m[1] === "-" ? -1 : 1) * (Number(m[2]) * 60 + Number(m[3])); };
export const localIso = (ms, tz) => new Date(ms + tzMin(tz) * M).toISOString().slice(0, 16).replace("T", " ") + " " + tz;

// "sched+95", "takeoff-2h", "sched+1h30", "land+5" -> ms, given the named marks
export function at(expr, marks) {
  const m = /^([a-z_][a-z0-9_.]*)(?:([+-])(\d+(?:\.\d+)?)(h|d)?(\d+)?)?$/.exec(String(expr).trim());
  if (!m) throw new Error("bad time " + expr);
  if (!(m[1] in marks)) throw new Error(`unknown mark "${m[1]}" in "${expr}"`);
  let v = 0;
  if (m[2]) v = Number(m[3]) * (m[4] === "h" ? 60 : m[4] === "d" ? 1440 : 1) + (m[5] ? Number(m[5]) : 0);
  return marks[m[1]] + (m[2] === "-" ? -v : v) * M;
}

export const loadFixture = path => JSON.parse(readFileSync(path, "utf8"));

// A scenario is the fixture with some events dropped (by id), some added and some fields replaced.
export function scenario(fx, name) {
  if (!name || name === "main") return { ...fx, scenario: "main", expect: fx.expect || [] };
  const v = (fx.scenarios || {})[name];
  if (!v) throw new Error(`${fx.id} has no scenario "${name}" (has: main, ${Object.keys(fx.scenarios || {}).join(", ")})`);
  const deep = o => JSON.parse(JSON.stringify(o)), out = deep(fx);
  for (const [path, val] of Object.entries(v.set || {})) {   // "flight.sched_local": "07:30"
    const keys = path.split("."), last = keys.pop(); let o = out; for (const k of keys) o = o[k]; o[last] = deep(val);
  }
  for (const [id, fields] of Object.entries(v.patch || {})) {   // "gps_a": {"alt": false}
    const e = out.events.find(x => x.id === id); if (!e) throw new Error(`scenario ${name} patches unknown event ${id}`); Object.assign(e, deep(fields));
  }
  const drop = new Set(v.drop || []);
  out.events = out.events.filter(e => !drop.has(e.id)).concat(deep(v.add || []));
  out.expect = (v.replace_expect ? [] : (fx.expect || []).filter(e => !drop.has(e.id) && !(v.drop_expect || []).includes(e.id))).concat(deep(v.expect || []));
  out.scenario = name; out.scenario_note = v.note;
  return out;
}

// The flown path: the planned great circle (through any VIA points), pushed sideways by
// `off_km` (interpolated over the share of the flight, positive = right of track).
function truthAt(fx, plan, airMin) {
  const A = fx.actual, g = Math.max(0, Math.min(1, airMin / A.air_min));
  const p = alongPlan(plan, g), off = interp(A.path || [[0, 0], [1, 0]], g);
  const a = alongPlan(plan, Math.max(0, g - 0.002)), b = alongPlan(plan, Math.min(1, g + 0.002));
  const q = offsetRight(p, a, b, off);
  return { lat: q.lat, lon: q.lon, fl: flownFl(A, airMin) };
}
const interp = (pairs, x) => {
  if (x <= pairs[0][0]) return pairs[0][1];
  for (let i = 1; i < pairs.length; i++) if (x <= pairs[i][0]) { const [x0, y0] = pairs[i - 1], [x1, y1] = pairs[i]; return y0 + (y1 - y0) * (x - x0) / ((x1 - x0) || 1); }
  return pairs[pairs.length - 1][1];
};
function flownFl(A, t) {
  if (t <= 0 || t >= A.air_min) return 0;
  let lv = A.profile[0][1]; for (const [m, fl] of A.profile) if (t >= m) lv = fl;
  const climb = A.climb_min || 22, descent = A.descent_min || 28;
  return Math.round(Math.min(lv, A.profile[0][1] * t / climb, A.profile[A.profile.length - 1][1] * (A.air_min - t) / descent));
}
// A place given as {lat, lon}, or as {route_f, side_km}: a share of the way along the plan, then sideways (right +).
function placeOf(c, plan) {
  if (c.lat != null) return { lat: c.lat, lon: c.lon };
  const g = c.route_f, p = alongPlan(plan, g), a = alongPlan(plan, Math.max(0, g - 0.002)), b = alongPlan(plan, Math.min(1, g + 0.002));
  return offsetRight(p, a, b, c.side_km || 0);
}
function alongPlan(plan, g) {
  const s = g * plan.total; let j = 1; while (j < plan.cum.length - 1 && plan.cum[j] < s) j++;
  const seg = plan.cum[j] - plan.cum[j - 1];
  return gcPoint(plan.pts[j - 1], plan.pts[j], seg > 0 ? (s - plan.cum[j - 1]) / seg : 0);
}

// WAFS runs come every 6 h; a run's images appear from about 4 h after its time and are all out by about 7 h
// (each forecast hour in turn, as on aviationweather.gov). Each run sees the weather slightly wrong:
// patches shifted and scaled by an amount that grows with lead time, from the fixture's seed.
export function runsBetween(t0, t1) {
  const out = []; for (let t = Math.floor(t0 / (6 * H)) * 6 * H; t <= t1; t += 6 * H) out.push(t); return out;
}
export const runLabel = ms => String(new Date(ms).getUTCHours()).padStart(2, "0") + "Z";
export function imageOut(issue, valid, now) {
  const lead = (valid - issue) / H; if (lead < 6 || lead > 48 || lead % 3) return false;
  return now >= issue + 4 * H + (lead - 6) / 42 * 3 * H;
}
// The forecast index a phone would hold after a refresh at `now`: one entry per 3-hourly valid time, from the newest run that has it.
export function indexAt(now, runs) {
  const times = [];
  for (let v = Math.floor((now - 3 * H) / (3 * H)) * 3 * H; v <= now + 51 * H; v += 3 * H) {
    const r = runs.filter(r => imageOut(r, v, now)).sort((a, b) => b - a)[0];
    if (r != null) times.push({ valid: v, run: r });
  }
  return { fetched: now, times };
}
export function runField(m, issue, valid) {
  const { fx, marks, plan } = m, lead = (valid - issue) / H, out = [];
  (fx.forecast.patches || []).forEach((p, k) => {
    const v0 = at(p.valid[0], marks), v1 = at(p.valid[1], marks);
    if (valid < v0 || valid > v1) return;
    const R = prng((fx.seed * 7919 + k * 104729 + Math.round((issue - m.sched) / H) + 1000) >>> 0), err = 25 + 3 * lead;
    let c = destination(placeOf(p, plan), p.drift ? p.drift[0] : 0, p.drift ? p.drift[1] * (valid - v0) / H : 0);   // the real patch moves
    c = destination(c, R.next() * 360, Math.abs(R.gauss()) * err);                                                           // where this run puts it
    out.push({ lat: c.lat, lon: c.lon, r_km: p.r_km, fl: p.fl, edr: Math.round(p.edr * (1 + 0.12 * R.gauss()) * 50) / 50 });
  });
  return out;
}

export function materialize(fx0, anchor) {
  const fx = fx0, f = fx.flight;
  if (!/^\d{4}-\d\d-\d\d$/.test(anchor)) throw new Error("anchor must be YYYY-MM-DD");
  const [hh, mm] = f.sched_local.split(":").map(Number);
  const sched = Date.parse(anchor + "T00:00:00Z") + (hh * 60 + mm - tzMin(f.from.tz)) * M;
  const marks = { sched };
  marks.takeoff = at(fx.actual.takeoff, marks);
  marks.land = marks.takeoff + fx.actual.air_min * M;
  const pts = [f.from, ...(f.via || []).map(([lat, lon]) => ({ lat, lon })), f.to], cum = [0];
  for (let i = 1; i < pts.length; i++) cum.push(cum[i - 1] + gcKm(pts[i - 1], pts[i]));
  const plan = { pts, cum, total: cum[cum.length - 1] };
  const truth = ms => {
    const air = (ms - marks.takeoff) / M;
    if (air <= 0) return { ...f.from, fl: 0, air: Math.max(air, 0), phase: "ground" };
    if (air >= fx.actual.air_min) return { ...f.to, fl: 0, air: fx.actual.air_min, phase: "landed" };
    return { ...truthAt(fx, plan, air), air, phase: "air" };
  };
  // ids of events (and the ends of ranges) become marks other events and checks can use
  for (const e of fx.events) if (e.id && e.at) marks[e.id] = at(e.at, marks);
  for (const e of fx.events) if (e.id && e.from) { marks[e.id] = at(e.from, marks); marks[e.id + "_end"] = at(e.to, marks); }

  const R = prng(fx.seed >>> 0), events = [];
  const fixAt = (ms, o = {}) => {
    const T = truth(ms); let p = { lat: T.lat, lon: T.lon };
    const acc = o.acc_m != null ? o.acc_m : 10 + R.next() * 40;
    p = destination(p, R.next() * 360, Math.abs(R.gauss()) * acc / 1000);
    if (o.jump_km) p = destination(p, o.jump_brg || 0, o.jump_km);
    const alt = o.alt === false || T.fl <= 0 ? null : Math.round(T.fl * 100 / 3.28084 + R.gauss() * 30);
    return { lat: +p.lat.toFixed(5), lon: +p.lon.toFixed(5), alt, acc: Math.round(acc) };
  };
  const cityKm = (c, ms) => {
    const T = truth(ms), place = placeOf(c, plan);
    const km = Math.max(0, Math.round((gcKm(T, place) + (c.err_km || 0)) / 10) * 10);   // seat-back maps round
    return { name: c.name, lat: +place.lat.toFixed(4), lon: +place.lon.toFixed(4), km };
  };
  for (const e of fx.events) {
    const base = { type: e.type, id: e.id || null, tag: e.tag || null };
    if (e.type === "gps") {                            // a stream of fixes while the phone can see the sky
      const t0 = at(e.from, marks), t1 = at(e.to, marks), step = (e.every_s || 60) * 1000;
      for (let t = t0; t <= t1; t += step) events.push({ ...base, type: "fix", ms: t, ts: t, fix: fixAt(t, e) });
    } else if (e.type === "fix") {                     // one fix, maybe delivered late (ts before ms) or wrong
      const ms = at(e.at, marks), ts = e.ts ? at(e.ts, marks) : ms;
      events.push({ ...base, ms, ts, single: true, fix: fixAt(ts, e) });
    } else if (e.type === "sleep") {
      events.push({ ...base, type: "sleep", ms: at(e.from, marks) }, { ...base, type: "wake", ms: at(e.to, marks) });
    } else if (e.type === "seatback") {
      const ms = at(e.at, marks); events.push({ ...base, ms, cities: e.cities.map(c => cityKm(c, ms)) });
    } else if (e.type === "seatback_left") {
      const ms = at(e.at, marks), T = truth(ms);
      events.push({ ...base, ms, left_min: Math.max(0, Math.round((fx.actual.air_min - T.air + (e.err_min || 0)) / 5) * 5) });
    } else if (e.type === "set_alt") {
      events.push({ ...base, ms: at(e.at, marks), ft: e.ft });
    } else if (e.type === "refresh" || e.type === "took_off_button" || e.type === "mark" || e.type === "clear_fix") {
      events.push({ ...base, ms: at(e.at, marks), interrupted: !!e.interrupted });
    } else throw new Error("unknown event type " + e.type);
  }
  events.sort((a, b) => a.ms - b.ms || (a.type === "fix" ? 1 : 0) - (b.type === "fix" ? 1 : 0));

  const online = (fx.network || []).map(([a, b]) => [at(a, marks), at(b, marks)]);
  const runs = runsBetween(sched - 60 * H, marks.land + 6 * H);
  // automatic marks: local and UTC midnights, and the antimeridian, so checks can name them
  const day = 1440 * M;
  for (const [k, tz] of [["midnight_dep", f.from.tz], ["midnight_arr", f.to.tz], ["midnight_utc", "+00:00"]]) {
    const off = tzMin(tz) * M, first = Math.ceil((sched - 2 * H + off) / day) * day - off;
    if (first < marks.land + H) marks[k] = first;
  }
  for (let t = marks.takeoff; t < marks.land; t += M) { const a = truth(t), b = truth(t + M); if (Math.abs(b.lon - a.lon) > 180) { marks.antimeridian = t; break; } }
  return { fx, anchor, sched, marks, plan, truth, events, online, runs, tracks: pastTracks(fx, sched, plan), end: marks.land + (fx.tail_min || 20) * M };
}

// Past flown paths in the shape tools/tracks.py writes to data/tracks/<FLIGHT>.json, but
// only the parts a receiver on the ground would have seen (within seen_km of an airport).
export function pastTracks(fx, sched, plan) {
  const T = fx.tracks; if (!T) return null;
  const f = fx.flight, flown = [], tracks = [];
  T.days.forEach((d, i) => {
    const off = sched - d * 1440 * M + T.late_min[i] * M, on = off + T.air_min[i] * M, pts = [];
    for (let g = 0; g <= 1.0001; g += 0.005) {
      const p = alongPlan(plan, Math.min(1, g));
      if (gcKm(p, f.from) <= T.seen_km || gcKm(p, f.to) <= T.seen_km) pts.push([+p.lat.toFixed(3), +p.lon.toFixed(3)]);
    }
    flown.push([Math.round(off / 1000), Math.round(on / 1000)]);
    tracks.push({ day: off, src: "adsb.lol", synthetic: true, pts });
  });
  return { synthetic: true, flown, tracks };
}
