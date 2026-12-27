// The page's own position code, run in a sandbox with a fake clock. Functions are read
// out of site/app.js by name (extract.mjs); the few steps that live inside larger UI
// functions (the ifeFix and GPS handlers, the bend in buildWorld, the cut in buildFlight)
// are repeated here line for line and marked "mirrors". When app.js gains the hooks in
// replay/README.md, these mirrors can be replaced by calls to the hooks.
import vm from "node:vm";
import { extractFunction, extractConst, readApp } from "./extract.mjs";
import { fakeDate } from "./clock.mjs";

const FUNCS = ["bracket", "planFl", "capFl", "altSteps", "altFrom", "altAt", "altFl", "altPush", "hereBend", "bendBy", "gcPoint", "densify", "timing", "locate", "nearestOn", "follow", "trackAt", "fixKind", "takeFix", "clockReset", "herePace", "hereFit", "leftAt", "tooFar", "current", "ifeSolve"];
const CONSTS = ["PROF_UP", "rampFl", "xyz", "angle", "gcKm", "ptKm", "TAXI_OUT", "median", "FRESH", "fixNow", "IFE_RMS"];

export function loadApp(appPath, clock) {
  const src = readApp(appPath);
  const code = [
    "var D = null, R = null, F = null, S = null, pos = null, WF = null, WX = null, bend = null, fixWas = null, ALTK = null;",
    "const rad = Math.PI / 180, pad = n => String(n).padStart(2, '0');",
    "const fmtDur = m => { m = Math.round(m); return `${Math.floor(m / 60)}h${pad(m % 60)}`; };",
    ...CONSTS.map(n => extractConst(src, n)),
    ...FUNCS.map(n => extractFunction(src, n)),
  ].join("\n");
  const ctx = { Math, JSON, Number, String, Array, Object, Set, Map, isFinite, Infinity, console, Date: fakeDate(clock), rebuilds: 0, buildWorld: null };
  vm.createContext(ctx);
  vm.runInContext(code, ctx, { filename: "app.js (extracted)" });
  return new App(ctx, clock);
}

class App {
  constructor(ctx, clock) { this.c = ctx; this.clock = clock; this.rebuilds = 0; ctx.buildWorld = () => this.rebuild(); }

  setup(m) {
    const f = m.fx.flight, c = this.c;
    c.F = { name: f.name, depMs: m.sched, dur: f.block_min, cruise: f.plan_fl, rev: false };
    c.WF = { name: f.name, from: f.from, to: f.to, depMs: m.sched, dur: f.block_min };
    c.WX = { times: [] };
    c.S = { mode: "auto", alt: "auto", fl: f.plan_fl, takeoff: null, takeoffHow: null, manualT: 0, gps: true };
    c.R = { world: true, flown: [], climb_min: 25, descent_min: 30, path: [f.from, ...(f.via || []).map(([lat, lon]) => ({ lat, lon })), f.to] };
    c.pos = null; c.bend = null;
    this.rebuild(); this.rebuilds = 0; this.plan0 = c.D.points;
  }

  // mirrors buildWorld (the bend) and buildFlight's cut (time, place and planned level of each point; no weather)
  rebuild() {
    const c = this.c, now = this.clock.now();
    if (c.bend && (c.bend.key !== c.WF.from.code + c.WF.to.code || now - c.bend.ts > 30 * 60000)) c.bend = null;
    let route = c.densify(c.R.path), base = null, bent = null;
    const went = c.hereBend(route, this.here || []); route = went.route;
    if (c.bend) {
      const b = c.bend; base = route; bent = { d: b.d, f: b.f };
      route = c.bendBy(route, b, Math.max(0, ...went.at.filter(a => a.f < b.f - 0.002).map(a => a.f)));
    } else if (went.at.length) bent = { d: went.at[went.at.length - 1].d };
    c.R.route = route; c.R.base = base; c.R.bend = bent;
    const tm = c.timing(), dur = tm.up, steps = Math.max(2, Math.ceil(dur / 5)), lvl = c.F.cruise, pts = [];
    for (let q = 0; q <= steps; q++) {
      const t = Math.min(dur, q * 5), x = (t / dur) * (route.length - 1);
      const i0 = Math.min(route.length - 1, Math.floor(x)), i1 = Math.min(route.length - 1, i0 + 1), wi = x - i0, a = route[i0], b = route[i1];
      const dl = ((b.lon - a.lon + 540) % 360) - 180;
      pts.push({ t, lat: a.lat + (b.lat - a.lat) * wi, lon: a.lon + dl * wi, fl: t <= 0 || t >= dur ? 0 : Math.round(Math.min(lvl, lvl * t / c.R.climb_min, lvl * (dur - t) / c.R.descent_min)) });
    }
    c.D = { duration_min: dur, dep_utc: new Date(c.F.depMs + tm.out * 60000).toISOString(), points: pts, from: c.WF.from, to: c.WF.to };
    this.rebuilds++;
  }

  // ---- what the page does on each kind of event
  gpsFix(fix, ts) {                    // mirrors the watchPosition callback in gpsStart
    return this.c.takeFix({ latitude: fix.lat, longitude: fix.lon, altitude: fix.alt, accuracy: fix.acc, speed: fix.speed }, ts);
  }
  tookOff() { this.c.clockReset(); this.c.S.takeoff = this.clock.now(); }   // mirrors the "Took off now" button
  seatback(cities) {                   // mirrors ifeFix with distances
    const c = this.c, now = this.clock.now(), obs = cities.map(x => ({ p: { lat: x.lat, lon: x.lon }, km: x.km }));
    const st = c.current(), fix = c.ifeSolve(obs, st.tc), L = c.locate(fix.lat, fix.lon);
    if (fix.rms > c.IFE_RMS || c.tooFar(fix.lat, fix.lon)) return { rejected: true, rms: Math.round(fix.rms) };
    c.pos = { lat: fix.lat, lon: fix.lon, alt: null, ts: now, ife: true };
    c.S.takeoff = now - L.t * 60000; c.S.takeoffHow = "seat-back map distances"; c.S.pace = null;
    (this.here = this.here || []).push({ lat: fix.lat, lon: fix.lon, ts: now }); c.bend = null; this.rebuild();   // mirrors hereUse
    return { rejected: false, rms: Math.round(fix.rms), t: Math.round(L.t), off_km: Math.round(L.d) };
  }
  seatbackLeft(left) {                 // mirrors ifeFix with time to destination
    const c = this.c, now = this.clock.now(), t = c.leftAt(left);
    if (c.pos && c.pos.ife) c.pos = null;
    c.S.takeoff = now - t * 60000; c.S.takeoffHow = "seat-back time to destination"; c.S.pace = null;
    return { t };
  }
  setAlt(ft) { const S = this.c.S; S.alt = "fixed"; S.fl = Math.max(10, Math.min(450, Math.round(ft / 1000) * 10)); S.alts = this.c.altPush(S.alts || [], { fl: S.fl }, this.clock.now()); }   // mirrors ifeFix with an altitude

  // the page's own answer to "where am I", plus the place on the plan that answer stands for
  state() {
    const c = this.c, st = c.current(), P = c.D.points;
    const [i0, i1, w] = c.bracket(P, st.tc, "t"), a = P[i0], b = P[i1], dl = ((b.lon - a.lon + 540) % 360) - 180;
    const at = st.at || { lat: a.lat + (b.lat - a.lat) * w, lon: a.lon + dl * w };
    return { t: st.t, tc: st.tc, dur: st.dur, how: st.how, off: st.off, fl: st.fl, flHow: st.flHow, at, bent: !!c.R.bend,
      unc: st.unc === undefined ? undefined : st.unc, source: st.source === undefined ? undefined : st.source, coverage: st.coverage === undefined ? undefined : st.coverage };
  }
  // where a position falls on the unbent plan, in minutes into the planned flight: the yardstick for
  // both the truth and the page's answer, so a route bent through a bad fix can't hide the error
  planTime(p) { const c = this.c, keep = c.D.points; c.D.points = this.plan0; try { return c.locate(p.lat, p.lon); } finally { c.D.points = keep; } }
}
