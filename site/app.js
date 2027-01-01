// The page's code, kept out of index.html so the browser can keep it compiled between visits.
// Its address carries the version in sw.js (app.js?v=N), so a page and its code always match.
{
const $ = id => document.getElementById(id);
const CATS = ["Smooth", "Light", "Moderate", "Severe"];
// What a forecast is called on screen. Inside a moderate patch most minutes aren't moderate, so there it is "possible" (30 Dec).
const SAYS = ["Smooth", "Light bumps", "Moderate bumps possible", "Severe"], SAYS2 = ["smooth", "light bumps", "maybe moderate", "severe"];   // the second: inside a line
const LAND_URL = "https://cdn.jsdelivr.net/npm/world-atlas@2/land-110m.json";
const load = k => { try { return JSON.parse(localStorage.getItem(k)); } catch (e) { return null; } };
const save = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) {} };
// The site's own address (WTD_HOME when it is published; tools/stamp.py). At first the site was on github.io: that copy hands over what was
// saved there (moveAsk), in the part of the link after #, which goes to no server. Taken only when the link really comes from there.
const HOME = "__HOME__", OLD = "https://ryanlleung.github.io", MOVES = ["state", "wf", "flights", "clocks", "here"];
if (location.hash.startsWith("#moved=")) {
  try {
    if (new URL(document.referrer).origin === OLD) {
      const j = JSON.parse(decodeURIComponent(location.hash.slice(7))), list = Array.isArray(j.flights) ? j.flights : [];
      if (!load("wtd:wf")) { for (const k of MOVES) if (j[k] != null) save("wtd:" + k, j[k]); }
      else { save("wtd:flights", [...load("wtd:flights") || [], ...list]); save("wtd:here", { ...j.here, ...load("wtd:here") }); }   // flights saved here already: added to them
    }
  } catch (e) {}
  history.replaceState(null, "", location.pathname);
}
const S = Object.assign({ mode: "auto", alt: "auto", fl: 370, takeoff: null, manualT: 0, gps: false }, load("wtd:state") || {});
let D = null, R = null, F = null, pos = null, watchId = null, land = load("wtd:land");

// Canvas can't read light-dark() variables, so resolve them through a hidden element.
const probe = document.createElement("span");
probe.style.cssText = "position:absolute;visibility:hidden;pointer-events:none";
document.body.appendChild(probe);
// Colours from the style sheet. Reading one makes the browser work out styles again, so each
// is read once per full redraw (render clears the cache), not once per line drawn.
const CSSC = new Map();
const css = n => { let v = CSSC.get(n); if (v === undefined) { probe.style.color = `var(${n})`; v = getComputedStyle(probe).color; CSSC.set(n, v); } return v; };
const catColor = c => css(["--c0", "--c1", "--c2", "--c3"][c] || "--na");
// map overlays the user turns on and off (the layers menu); S.ov holds the choices, these are the defaults
const OV_DEFAULT = { terrain: true, borders: true, regions: true, cities: true, warn: true, maybe: false, paths: false, cloud: true, jet: true, reps: true, storm: true };   // jet: the jet stream, wind of 80 kt or more at the layer's level   // cloud: cloud and icing below 16,000 ft (map and chart)   // paths: past flown paths and the shortest path
const ov = k => k === "wind" ? !!S.windOn : (S.ov && k in S.ov ? !!S.ov[k] : OV_DEFAULT[k]);
const pad = n => String(n).padStart(2, "0");
const setProp = (el, k, v) => { if (el[k] !== v) el[k] = v; };   // only when it changes: every change makes the browser lay the page out again
const fmtT = m => { const s = m < 0 ? "−" : "+"; m = Math.abs(Math.round(m)); return `${s}${Math.floor(m / 60)}h${pad(m % 60)}`; };
const clock = ms => new Date(ms).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
const wkClock = ms => new Date(ms).toLocaleString([], { weekday: "short", hour: "numeric", minute: "2-digit" });
const dayOnly = ms => new Date(ms).toLocaleDateString([], { day: "numeric", month: "short" });
const day = ms => new Date(ms).toLocaleString([], { weekday: "short", day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });
// When this version of the page was published: the workflow writes the commit time over the placeholder when it deploys
{ const b = "__BUILD_UTC__", t = Date.parse(b); if (isFinite(t)) $("build").textContent = "Build " + day(t); }
// One way of writing each kind of number, in words a passenger uses.
const span = m => { m = Math.max(0, Math.round(m)); const h = Math.floor(m / 60), r = m % 60; return h ? (r ? `${h} h ${r} min` : `${h} h`) : `${r} min`; };
const feet = fl => `${(Math.round(fl) * 100).toLocaleString()} ft`;
// A moment of the flight (minutes after takeoff) said from where you are now: "in 35 min", "20 min ago", or "2 h after takeoff" on the ground.
const rel = (st, m) => st.t < 0 || st.t > st.dur ? (m < 3 ? "at takeoff" : `${span(m)} after takeoff`) : m - st.t >= 1 ? `in ${span(m - st.t)}` : m - st.t <= -1 ? `${span(st.t - m)} ago` : "now";

// Two kinds of forecast file. Version 1 is one flight. Version 2 is the whole route for
// several days, and the flight (direction, departure, duration) is chosen on this page.
function validFlight(d) {
  return d && d.version === 1 && Array.isArray(d.points) && d.points.length > 1 &&
    Array.isArray(d.levels_fl) && d.levels_fl.length > 0 && typeof d.dep_utc === "string";
}
function validRoute(d) {
  return d && d.version === 2 && Array.isArray(d.route) && d.route.length > 1 && Array.isArray(d.times_utc) &&
    d.times_utc.length > 0 && Array.isArray(d.edr) && d.edr.length === d.times_utc.length &&
    Array.isArray(d.levels_fl) && d.levels_fl.length > 0 && d.from && d.to;
}
const valid = d => validFlight(d) || validRoute(d);
function setData(d, from) {
  if (!valid(d)) throw new Error("That isn't a WTD forecast file.");
  save("wtd:data", d);
  if (D && D.none) { D = R = null; S.layerFl = S.v3top = null; MAPA = null; save("wtd:state", S); }   // the first flight over the world's map: at its own altitude and time
  if (validRoute(d)) { R = d; pickFlight(); }
  else { R = null; D = d; $("flightCard").hidden = true; $("manualT").max = String(Math.ceil(d.duration_min)); }
  if (from) $("dataMsg").textContent = `Loaded from ${from}.`;
  render();
}

// ---------- choosing a flight on a route file
// Wall-clock time at an airport <-> UTC, without a time zone library.
function tzOffsetMin(ms, tz) {
  const f = new Intl.DateTimeFormat("en-US", { timeZone: tz, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" });
  const p = {}; f.formatToParts(ms).forEach(x => p[x.type] = x.value);
  return (Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - Math.floor(ms / 1000) * 1000) / 60000;
}
function zoneOk(tz) { try { tzOffsetMin(0, tz); return true; } catch (e) { return false; } }
function wallToUtc(str, tz) {
  const naive = Date.parse(str.slice(0, 16) + ":00Z");
  if (!tz || isNaN(naive)) return naive;
  const guess = naive - tzOffsetMin(naive, tz) * 60000;
  return naive - tzOffsetMin(guess, tz) * 60000;
}
const utcToWall = (ms, tz) => new Date(ms + (tz ? tzOffsetMin(ms, tz) : 0) * 60000).toISOString().slice(0, 16);
function parseDur(str) {
  const s = String(str).trim().toLowerCase().replace(/\s/g, "");
  let m = s.match(/^(\d+(?:\.\d+)?)h(?:(\d+)m?)?$/); if (m) return m[1] * 60 + Number(m[2] || 0);
  m = s.match(/^(\d+):(\d{2})$/); if (m) return m[1] * 60 + Number(m[2]);
  m = s.match(/^(\d+)m(?:in)?$/); if (m) return Number(m[1]);
  m = s.match(/^\d+(?:\.\d+)?$/); if (m) return s * 60;
  return NaN;
}
const fmtDur = m => { m = Math.round(m); return `${Math.floor(m / 60)}h${pad(m % 60)}`; };
const routeKey = () => "wtd:flight:" + [R.from.code, R.to.code].sort().join("-");
const depPlace = () => F.rev ? R.to : R.from;
const depTz = () => { const tz = depPlace().tz; return tz && zoneOk(tz) ? tz : null; };

// The saved flight for this pair of airports, else the one the file suggests, else one leaving now.
let swapped = null;
function pickFlight() {
  const df = R.default_flight, t0 = Date.parse(R.times_utc[0]), t1 = Date.parse(R.times_utc[R.times_utc.length - 1]);
  // a flight after the last forecast time is kept: buildFlight reads it as taking off then and extrapolates the rest
  const ok = f => f && isFinite(f.depMs) && f.dur > 0 && f.depMs + f.dur * 60000 > Math.max(t0, Date.now() - 864e5);
  const fromFile = df ? { rev: df.from === R.to.code, depMs: Date.parse(df.dep_utc), dur: df.duration_min, cruise: df.cruise_fl || 370, name: df.flight || "", ...(df.guess ? { guess: true } : {}) } : null;
  const savedF = load(routeKey());
  F = ok(savedF) ? savedF : ok(fromFile) ? fromFile
    : { rev: !!(savedF || {}).rev, depMs: Math.ceil(Date.now() / 3e5) * 3e5, dur: (savedF || fromFile || {}).dur || 540, cruise: (savedF || fromFile || {}).cruise || 370, name: (savedF || {}).name || "", guess: true };
  swapped = null;
  showFlight(); buildFlight();
}
function showFlight() {
  $("flightCard").hidden = false;
  const sel = $("fDir"); sel.textContent = "";
  [[R.from, R.to], [R.to, R.from]].forEach(([a, b], i) => { const o = document.createElement("option"); o.value = String(i); o.textContent = `${a.code} → ${b.code}`; sel.appendChild(o); });
  const f = swapped || F;                   // while your flight is too far ahead, the form keeps showing it, not the example
  sel.value = f.rev ? "1" : "0";
  $("fDep").parentNode.classList.toggle("guess", !!F.guess);   // nobody set it: marked here and in the header
  $("fDepLabel").textContent = `Departs (${depTz() ? depPlace().name + " time" : "UTC"})`;
  $("fDep").value = utcToWall(f.depMs, depTz());
  setProp($("fNameRow"), "hidden", !!R.world);   // a flight from the maps has its number in the box above
  $("fDur").value = fmtDur(f.dur); $("fCruise").value = f.cruise; $("fName").value = f.name || "";
}
function readFlight(changed) {
  const wasTz = depTz(), wall = $("fDep").value;
  F.rev = $("fDir").value === "1";
  const ms = wallToUtc(wall, changed === "fDir" ? depTz() : wasTz), dur = parseDur($("fDur").value), rawCr = Number($("fCruise").value), cr = rawCr >= 10000 && rawCr <= 50000 ? Math.round(rawCr / 100) : rawCr;
  if (isFinite(ms)) F.depMs = ms;
  if (dur >= 20 && dur <= 1440) F.dur = dur;
  if (cr >= 100 && cr <= 500) { F.cruise = cr; if (rawCr !== cr) $("fCruise").value = cr; }
  F.name = flightNo($("fName").value).slice(0, 12); delete F.guess; $("fDep").parentNode.classList.remove("guess");
  swapped = null;
  if (changed === "fDir" || changed === "fDep") clockReset(); save("wtd:state", S); save(routeKey(), F);
  if (changed === "fDir") showFlight();
  buildFlight(); render();
}
// Cut one flight out of the route file, in the shape of a version 1 file.
// Scheduled times are gate to gate. Takeoff and time in the air come from how this flight
// actually ran on recent days when the site has that (R.flown: [[takeoff, landing] in
// seconds]), else from typical taxi times.
const TAXI_OUT = 20, TAXI_IN = 10;
const median = a => { const b = a.slice().sort((x, y) => x - y), m = b.length >> 1; return b.length % 2 ? b[m] : (b[m - 1] + b[m]) / 2; };
function timing() {
  const sched = F.dur, flown = (R.world && !F.rev && R.flown) || [], late = [], air = [];
  for (const [off, on] of flown) {
    const d = ((((off * 1000 - F.depMs) / 60000) % 1440) + 1440 + 360) % 1440 - 360;   // minutes after the scheduled time of day
    if (d > -20 && d < 240) late.push(d);
    if (on && on > off) { const a = (on - off) / 60; if (a > sched * 0.6 && a < sched * 1.3) air.push(a); }
  }
  const out = late.length ? Math.round(median(late)) : TAXI_OUT;
  const up = air.length ? Math.round(median(air)) : Math.max(15, sched - Math.min(out, TAXI_OUT) - TAXI_IN);   // leaving late doesn't make the flight shorter
  const span = a => { const lo = Math.round(Math.min(...a)), hi = Math.round(Math.max(...a)); return lo === hi ? `${lo}` : `${lo}–${hi}`; };
  const note = late.length
    ? `On ${late.length} recent day${late.length > 1 ? "s" : ""} this flight took off ${span(late)} min after its scheduled departure` +
      (air.length ? ` and was in the air ${fmtDur(Math.min(...air))}${air.length > 1 && Math.round(Math.max(...air)) !== Math.round(Math.min(...air)) ? "–" + fmtDur(Math.max(...air)) : ""}` : "") +
      `. Using takeoff ${out} min after schedule and ${fmtDur(up)} in the air.`
    : `Takeoff taken as ${TAXI_OUT} min after the scheduled departure, landing ${TAXI_IN} min before the scheduled arrival.`;
  return { out, up, note, measured: late.length > 0 };
}
const PROF_UP = 15, PROF_DN = 20;          // FL a minute: 1,500 ft/min up, 2,000 down
function buildFlight() {
  const tm = timing(), T = R.times_utc.map(s => Date.parse(s)), tEnd = T[T.length - 1];
  // taking off after the last forecast time: read as taking off then, the rest extrapolated (EXTRA)
  const real = F.depMs + tm.out * 60000, shift = real > tEnd ? real - tEnd : 0, offMs = real - shift;
  const dur = tm.up, climb = R.climb_min || 25, descent = R.descent_min || 30;
  const mix = (get, i0, i1, wi, k0, k1, wk) => {
    let s = 0, w = 0;
    for (const [k, a] of [[k0, 1 - wk], [k1, wk]]) for (const [i, b] of [[i0, 1 - wi], [i1, wi]]) {
      const v = get(k, i); if (v == null || a * b === 0) continue; s += v * a * b; w += a * b;
    }
    return w ? s / w : null;
  };
  // the turbulence at a moment: the maps either side, or the even steps worked out between them (R.mv, stepsBetween)
  const frames = (edr, mv, k0, k1, wk) => { const m = mv && k1 === k0 + 1 && mv[k0]; if (!m) return [edr[k0], edr[k1], wk]; const F = [edr[k0], ...m, edr[k1]], q = Math.min(F.length - 2, Math.floor(wk * (F.length - 1))); return [F[q], F[q + 1], wk * (F.length - 1) - q]; };
  const orCalm = v => v == null ? null : v > 0 ? v : CALM;
  // the cruise levels this flight flew before, when the site has them: [[share of the flight, FL]]
  const prof = R.world && !F.rev && Array.isArray(R.profile) && R.profile.length ? R.profile : null;
  // between two recorded points: a straight line when they are close; across a gap where no receiver saw the aircraft
  // (often over the sea), the earlier level is held and the change flown at a usual rate, so that it ends at the later
  // point: climbs at once (PROF_UP FL a minute), descents as late as they can (PROF_DN). Before 19 Dec the level was held
  // to the next point and then dropped: from FL380 to FL170 in one 5-minute step.
  const level = f => {
    if (!prof) return F.cruise;
    let i = 0; while (i < prof.length - 1 && prof[i + 1][0] <= f + 1e-9) i++;
    const [fa, la] = prof[i]; if (i === prof.length - 1 || f <= fa) return la;
    const [fb, lb] = prof[i + 1], dt = (fb - fa) * dur, x = (f - fa) * dur, lin = la + (lb - la) * x / (dt || 1);
    return lb < la ? Math.max(lin, Math.min(la, lb + PROF_DN * (dt - x))) : Math.max(lin, Math.min(lb, la + PROF_UP * x));
  };
  const ownRamp = !!prof && prof[0][1] < 100;   // a recorded profile already has its climb and descent
  const steps = Math.max(2, Math.ceil(dur / 5));
  const cut = (route, edr, cb, wind, sky, hi, pc, wx, air, mv) => {
    const n = route.length, pts = [], xp = extrapolator(route, edr, hi, T);
    for (let q = 0; q <= steps; q++) {
      const t = Math.min(dur, q * 5), f = t / dur, x = (F.rev ? 1 - f : f) * (n - 1);
      const i0 = Math.min(n - 1, Math.floor(x)), i1 = Math.min(n - 1, i0 + 1), wi = x - i0;
      const a = route[i0], b = route[i1], dl = ((b.lon - a.lon + 540) % 360) - 180;
      const when = offMs + t * 60000, past = when > tEnd && xp, inside = when >= T[0] && (when <= tEnd || !!past);   // past the end: the rest held at the last map
      const [k0, k1, wk] = bracket(T, when), xv = past ? R.levels_fl.map((_, j) => xp(j, x, (when - tEnd) / 3.6e6)) : null;
      const [e0, e1, we] = frames(edr, mv, k0, k1, wk), E = [e0, e1];
      pts.push({ ...(past ? { xt: 1 } : {}),
        ...(R.usual && route === R.route ? { us: R.usual[wi > .5 ? i1 : i0] } : {}),
        ...(a.gs ? { gs: 1 } : {}),   // nobody heard the flight here: drawn as a guess
        t, lat: a.lat + (b.lat - a.lat) * wi, lon: a.lon + dl * wi,
        fl: t <= 0 || t >= dur ? 0 : Math.round(ownRamp ? level(f) : Math.min(level(f), level(0) * t / climb, level(1) * (dur - t) / descent)),
        edr: R.levels_fl.map((_, j) => { const v = xv ? xv[j][0] : inside ? mix((k, i) => orCalm(E[k][i][j]), i0, i1, wi, 0, 1, we) : null; return v == null ? null : Math.round(v * 1000) / 1000; }),
        cb: inside && cb ? mix((k, i) => cb[k][i], i0, i1, wi, k0, k1, wk) : null,
        // how sure: the worst within about 100 km at either time, and the forecast before this one's category (nearer time)
        hi: xv ? xv.map(a => a[1]) : inside && hi && hi[k0] && hi[k1] ? R.levels_fl.map((_, j) => Math.max(hi[k0][i0][j] ?? 0, hi[k0][i1][j] ?? 0, hi[k1][i0][j] ?? 0, hi[k1][i1][j] ?? 0)) : null,
        wx: (() => { const k = wk < 0.5 ? k0 : k1, a = inside && wx && wx[k] && wx[k][i0], b = a && wx[k][i1]; return a && b ? a.map((v, j) => Math.max(v, b[j])) : null; })(),
        pc: xv ? xv.map(() => 0) : (() => { const k = wk < 0.5 ? k0 : k1, a = inside && pc && pc[k] && pc[k][i0], b = a && pc[k][i1]; return a && b ? a.map((v, j) => Math.max(v, b[j])) : null; })(),
        trop: inside && sky && sky[k0] && sky[k1] ? Math.round(mix((k, i) => sky[k][i][0], i0, i1, wi, k0, k1, wk)) : null,
        top: inside && sky && sky[k0] && sky[k1] ? Math.max(sky[k0][i0][1], sky[k0][i1][1], sky[k1][i0][1], sky[k1][i1][1]) : null,   // storm tops: the highest nearby
        air: inside && air && air[k0] && air[k1] ? air[k0][i0].map((_, j) => Math.round(mix((k, i) => air[k][i][j], i0, i1, wi, k0, k1, wk))) : null,   // airPx
        wind: (() => {                     // [east, north] kt at the planned level
          if (!wind || !inside || !WN || !wind[k0] || !wind[k1]) return null;
          const lv = WN.levels_fl.map((_, j) => [0, 1].map(c => mix((k, i) => wind[k][i][j][c], i0, i1, wi, k0, k1, wk)));
          return lv.some(x => x[0] == null) ? null : windMix(lv, Math.max(WN.levels_fl[0], level(f))).map(x => Math.round(x));
        })()
      });
    }
    return pts;
  };
  const pts = cut(R.route, R.edr, R.cb, R.world && !F.rev ? R.wind : null, R.world && !F.rev ? R.sky : null, R.hi, R.pc, R.wx, R.world && !F.rev ? R.air : null, R.mv);
  const alts = R.world && !F.rev && Array.isArray(R.alts) ? R.alts.map(a => ({ day: a.day, hand: a.hand, points: cut(a.route, a.edr, null) })) : [];
  const levelNote = prof ? ` Altitudes from past flights: ${[...new Set(prof.map(q => "FL" + q[1]))].slice(0, 5).join(", ")}.` : "";
  D = {
    version: 1, flight: F.name, from: F.rev ? R.to : R.from, to: F.rev ? R.from : R.to,
    dep_utc: new Date(offMs).toISOString(), sched_utc: new Date(F.depMs - shift).toISOString(), shift_min: Math.round(shift / 60000), sched_min: F.dur, timing_note: tm.note, duration_min: dur, cruise_fl: F.cruise, corridor_km: R.corridor_km,
    thresholds: R.thresholds, levels_fl: R.levels_fl, wx_levels_fl: R.wx_levels_fl || null, est_below_fl: R.est_below_fl || null, points: pts, base: pts, alts, source: R.source, generated_utc: R.generated_utc
  };
  $("manualT").max = String(Math.ceil(dur));
  const arr = F.depMs + F.dur * 60000, t0 = T[0], t1 = T[T.length - 1];
  const offTo = R.source && R.source.official_to_utc ? Date.parse(R.source.official_to_utc) : null;
  const stops = offTo != null && offTo >= t1;   // the file ends where the NOAA forecast does
  const official = stops ? (arr <= offTo ? "" : "It ends where the NOAA forecast does, about two days ahead. ")
    : offTo == null ? "None of it is NOAA's forecast: its maps couldn't be read, so it is all WTD's estimate. "
    : arr <= offTo ? ""
    : F.depMs >= offTo ? `The NOAA forecast ends ${day(offTo)}, before this flight, so this is WTD's estimate. Run the workflow again within two days of departure. `
    : `The NOAA forecast ends ${day(offTo)}, part-way through this flight. The rest is WTD's estimate. `;
  const again = R.world ? "Open this page again within two days of departure." : "Run the workflow again within two days of departure.";
  const later = swapped ? `${swapped.name || "Your flight"} on ${day(swapped.depMs)} is still beyond the forecast, so this shows a flight leaving now instead. ${again} ` : "";
  $("fMore").textContent = tm.note + levelNote + ` Forecast covers ${day(t0)} to ${day(t1)}.`;
  $("fMsg").textContent = later + official +
    (shift ? `Beyond the forecast: read as taking off ${day(tEnd)}, extrapolated after. ` + again
      : arr <= t0 ? "This flight is outside it, so there is nothing to show. " + again
      : F.depMs < t0 ? "Part of this flight is outside it. " + again.replace("within two days of", "closer to")
      : real + dur * 60000 > tEnd ? `Extrapolated after ${day(tEnd)}. ` + again.replace("within two days of", "closer to") : "");
}

// ---------- after the last forecast time
// Beyond the official maps nothing is forecast, so the last map is carried forward, along the route:
// - moved at the speed its patches moved between the last two maps (the along-route shift that best lays the
//   one before onto the last, over every level; kept only if it fits clearly better than no move, at most 60 km/h),
//   since rough air moves with the jet streams and fronts that make it;
// - not weakened: fading it toward an average would turn a moderate patch light within hours and hide it;
// - with a "could be bumpy" band that widens 20 km/h either way (at most 400 km) for where the patch may really be;
// - all of it drawn "less sure" (pc 0: as if the forecast before had it smooth); the map does the same.
// Returns (level, fractional route index, hours past the last map) -> [EDR, worst nearby], or null without the maps.
const EXTRA = { kmh: 60, spread: 20, maxSpread: 400, step: 15 };
function extrapolator(route, edr, hi, T) {
  const nT = T.length, B = edr && edr[nT - 1], A = nT > 1 ? edr[nT - 2] : null, n = route.length;
  if (!B || !B.some(p => p && p.some(v => v != null))) return null;
  const km = [0]; for (let i = 1; i < n; i++) km.push(km[i - 1] + gcKm(route[i - 1], route[i]));
  const L = B[0].length, H = hi && hi[nT - 1];
  const at = (F, j, x) => {                 // a map's value at x km along the route (straight line between points; calm off the ends)
    if (x < 0 || x > km[n - 1]) return CALM;
    let i = bracket(km, x)[0]; const i1 = Math.min(n - 1, i + 1), w = km[i1] > km[i] ? (x - km[i]) / (km[i1] - km[i]) : 0;
    return (F[i][j] || CALM) * (1 - w) + (F[i1][j] || CALM) * w;
  };
  let u = 0;                                // km/h along the route
  if (A && A.some(p => p && p.some(v => v != null))) {
    const dh = (T[nT - 1] - T[nT - 2]) / 3.6e6, lim = Math.min(EXTRA.kmh * dh, 300), err = s => {
      let e = 0, c = 0;
      for (let i = 0; i < n; i++) { const x = km[i] - s; if (x < 0 || x > km[n - 1]) continue;
        for (let j = 0; j < L; j++) { const d = (B[i][j] || CALM) - at(A, j, x); e += d * d; } c++; }
      return c > n / 2 ? e / c : Infinity;
    };
    const e0 = err(0); let best = 0, eb = e0;
    for (let s = -lim; s <= lim; s += EXTRA.step) { const e = err(s); if (e < eb) { eb = e; best = s; } }
    if (dh > 0 && e0 > 0 && eb < 0.8 * e0) u = best / dh;
  }
  return (j, x, h) => {
    const p = km[Math.min(n - 1, Math.floor(x))] + (x % 1) * ((km[Math.min(n - 1, Math.floor(x) + 1)] - km[Math.min(n - 1, Math.floor(x))]) || 0);
    const src = p - u * h, r = Math.min(EXTRA.maxSpread, EXTRA.spread * h + 30);
    let mx = 0;
    for (let i = 0; i < n; i++) if (Math.abs(km[i] - src) <= r) { mx = Math.max(mx, B[i][j] || 0, H && H[i] ? H[i][j] || 0 : 0); }
    const a = at(B, j, src), v = a > CALM + 1e-9 ? a : 0;
    return [Math.round(v * 1000) / 1000, Math.max(v, mx)];
  };
}

// ---------- how the rough air moves from one map to the next (worked out with the maps: flow in gtg_route.py)
// The text: a byte east and a byte north, 128 + 16 a degree, for a node every 6 degrees from 180W and 75S, rows from the south.
// A place c at share w of the way shows the earlier map at c - w m and the later one at c + (1 - w) m, m the way there.
const FLOWQ = 6, FLOWW = 360 / FLOWQ, FLOWLA = 75;
function flowGrid(text) {
  if (!text) return null;
  const b = atob(text), o = new Float32Array(b.length); let any = false; for (let i = 0; i < b.length; i++) if ((o[i] = (b.charCodeAt(i) - 128) / 16)) any = true;
  return any ? { o, h: b.length / 2 / FLOWW, b } : null;
}
function flowRead(F, lat, lon, m) {         // m: degrees east and north
  const y = Math.max(0, Math.min(F.h - 1, (lat + FLOWLA) / FLOWQ - .5)), x = ((lon + 180) / FLOWQ - .5 + 2 * FLOWW) % FLOWW, y0 = Math.min(F.h - 2, Math.floor(y)), x0 = Math.floor(x), b = y - y0, a = x - x0, x1 = (x0 + 1) % FLOWW, o = F.o;
  const i = 2 * (y0 * FLOWW + x0), j = 2 * (y0 * FLOWW + x1), d = 2 * FLOWW, w0 = (1 - a) * (1 - b), w1 = a * (1 - b), w2 = (1 - a) * b, w3 = a * b;
  m[0] = o[i] * w0 + o[j] * w1 + o[i + d] * w2 + o[j + d] * w3; m[1] = o[i + 1] * w0 + o[j + 1] * w1 + o[i + d + 1] * w2 + o[j + d + 1] * w3; return m;
}
// How much of it counts at a flight level: all from FL140; none up to 10,000 ft, where the ground and the sun make the rough air.
const flowShare = fl => Math.max(0, Math.min(1, (fl - 100) / 40));
// ---------- end of the moves

// ---------- interpolation over (time, flight level)
function bracket(arr, v, key) {
  const n = arr.length, g = i => key ? arr[i][key] : arr[i];
  if (v <= g(0)) return [0, 0, 0];
  if (v >= g(n - 1)) return [n - 1, n - 1, 0];
  let lo = 0, hi = n - 1;
  while (hi - lo > 1) { const m = (lo + hi) >> 1; if (g(m) <= v) lo = m; else hi = m; }
  return [lo, hi, (v - g(lo)) / ((g(hi) - g(lo)) || 1)];
}
// The official maps only say "below 0.14" where it is calm, so a calm place counts as CALM wherever two values are put
// together: between places, levels and times alike. 0.12 gives back about as much light turbulence as the official maps have
// when one of them is held back (tools/interpolation); with zero, a patch would vanish as soon as you left its level or hour.
const CALM = 0.12;
// ---------- flights no forecast reaches: how bumpy it usually is
// From a day after NOAA's last map on, that map carried forward is no better a guide than what is usual there (December 2026: tools/usual.py),
// so the flight is read from site/usual/ instead: for each half month, how many days in a hundred WTD would have shown light and moderate
// (or worse) at each place and height, from 25 years of past weather. They stand in as two more "maps" at the end of the list, one before
// the flight and one after, so the map, globe, 3D and profile work as ever. There a colour means "often": blue where it is light or worse on
// USUAL.light % of days, orange where moderate or worse on USUAL.moderate %. The status counts the days on the whole route (usualDays).
const USUAL = { after: 24 * 36e5, fl: [180, 240, 270, 300, 340, 390, 450], la: 75, step: 1.5, light: 25, moderate: 20, tau: [21, 22] };
const NOAAS = (j = WX) => j.times.filter(x => !x.usual), lastMap = () => NOAAS().pop();
const usualOn = () => !!(R && R.usual);
function usualList(j, wf) {                // NOAA's times, and the two of the usual when the flight is that far off
  const T = NOAAS(j), end = Date.parse(T[T.length - 1].utc), out = { ...j, times: T }; if (!wf || !(wf.depMs > end + USUAL.after)) return out;
  const d = new Date(wf.depMs), n = Math.min(23, Math.floor((d - Date.UTC(d.getUTCFullYear(), 0, 1)) / 864e5 / 365.25 * 24)), at = ms => ({ utc: new Date(ms).toISOString(), run: T[T.length - 1].run, file: `../../usual/${pad(n)}.gz`, usual: true });
  out.times = [...T, at(wf.depMs - 3 * 36e5), at(wf.depMs + wf.dur * 60000 + 3 * 36e5)]; return out;
}
const UCH = new Map();                     // file -> the chances, [light, moderate] x heights x rows from the north x columns from 180 W
async function usualTile(file) {
  const r = await fetch("data/wafs/" + file, { signal: live(60000) }); if (!r.ok) throw new Error("The usual bumps didn't load (HTTP " + r.status + ").");
  const c = new Uint8Array(await new Response(r.body.pipeThrough(new DecompressionStream("gzip"))).arrayBuffer()), nx = 360 / USUAL.step, ny = 2 * USUAL.la / USUAL.step + 1, nl = USUAL.fl.length; UCH.set(file, c);
  const [w, h] = WX.size, out = new Uint8Array(tileSize(file)), n = nl * ny * nx, v = new Float32Array(n), top = Math.log(Math.tan(Math.PI / 4 + WX.lat * rad / 2));
  for (let i = 0; i < n; i++) { const l = c[i], m = c[n + i]; v[i] = m >= USUAL.moderate ? Math.min(34, 20 + (m - USUAL.moderate) / 2) : Math.min(19.4, 14 * l / USUAL.light); }
  const X = new Int32Array(w), A = new Float32Array(w), row = new Float32Array(nx + 1); for (let x = 0; x < w; x++) { const q = (WX.lon * (2 * (x + .5) / w - 1) + 180) / USUAL.step; X[x] = Math.floor(q) % nx; A[x] = q - Math.floor(q); }
  WX.levels_fl.forEach((fl, k) => {
    const o = k * w * h; if (fl < USUAL.fl[0]) return;   // not worked out so low: nothing drawn, and the sliders and profile say no data
    const [l0, l1, wl] = bracket(USUAL.fl, fl);
    for (let y = 0; y < h; y++) {
      const la = (2 * Math.atan(Math.exp(top * (1 - 2 * (y + .5) / h))) - Math.PI / 2) / rad, q = Math.max(0, Math.min(ny - 1.001, (USUAL.la - la) / USUAL.step)), r0 = Math.floor(q), b = q - r0, at = (l, r) => (l * ny + r) * nx, i0 = at(l0, r0), i1 = at(l0, r0 + 1), j0 = at(l1, r0), j1 = at(l1, r0 + 1);
      for (let x = 0; x < nx; x++) row[x] = (v[i0 + x] * (1 - b) + v[i1 + x] * b) * (1 - wl) + (v[j0 + x] * (1 - b) + v[j1 + x] * b) * wl; row[nx] = row[0];
      for (let x = 0; x < w; x++) out[o + y * w + x] = row[X[x]] * (1 - A[x]) + row[X[x] + 1] * A[x] + .5;
    }
  });
  return out;
}
// The chances at a place, [light, moderate] a height after the other, in days in a hundred.
function usualAt(c, lat, lon) {
  const nx = 360 / USUAL.step, ny = 2 * USUAL.la / USUAL.step + 1, nl = USUAL.fl.length, y = Math.max(0, Math.min(ny - 1.001, (USUAL.la - lat) / USUAL.step)), x = (((lon + 180) % 360 + 360) % 360) / USUAL.step, r = Math.floor(y), q = Math.floor(x) % nx, b = y - r, a = x - Math.floor(x), out = [];
  for (let l = 0; l < 2 * nl; l++) { const g = (dy, dx) => c[(l * ny + r + dy) * nx + (q + dx) % nx]; out.push(Math.round((g(0, 0) * (1 - a) + g(0, 1) * a) * (1 - b) + (g(1, 0) * (1 - a) + g(1, 1) * a) * b)); }
  return out;
}
// On how many days in ten light (k 0) or moderate (k 1) shows somewhere on the flight, and the minutes of it when it does.
// fl(t): the height at a minute. Minutes with a chance add up; a spell lasts a while, so they don't count as separate throws (tau: fitted so that the days said match 65 of December 2026's maps on 900 pairs of airports).
function usualDays(P, dur, fl, k) {
  const nl = USUAL.fl.length; let sum = 0;
  for (let t = 0; t <= dur; t += 5) {
    const f = fl(t), u = P[bracket(P, t, "t")[0]].us; if (!u || f < USUAL.fl[0] - 20) continue;
    const [a, b, w] = bracket(USUAL.fl, f), c = (u[k * nl + a] * (1 - w) + u[k * nl + b] * w) / 100; sum += c * 5;
  }
  const p = 1 - Math.exp(-sum / USUAL.tau[k]); return { p, days: Math.round(10 * p), min: p > 0 ? sum / p : 0 };
}
// Two maps' values a share w of the way from one to the next, in every view: half way a little nearer the rougher of the two, since
// a plain mean is smoother than either map and moderate patches would shrink and swell once a map.
const MORE = 0.6, betweenMaps = (a, b, w) => a * (1 - w) + b * w + MORE * w * (1 - w) * Math.abs(a - b);
// EDR at any flight level from one point's values at the forecast's levels: a straight line between the level below and the level above.
function edrFl(e, fl) {
  const [j0, j1, wj] = bracket(D.levels_fl, fl), a = e[j0], b = e[j1];
  if (a == null || b == null || j0 === j1 || wj === 0) return a == null ? b : a;
  const up = v => v > 0 ? v : CALM;        // a real low value (from an estimate) is kept as it is
  return up(a) * (1 - wj) + up(b) * wj;
}
function edrAt(t, fl) {
  const P = D.points, [i0, i1, wi] = bracket(P, t, "t");
  let s = 0, w = 0;
  for (const [i, a] of [[i0, 1 - wi], [i1, wi]]) {
    const v = edrFl(P[i].edr, fl); if (v == null || a === 0) continue; s += v * a; w += a;
  }
  return w ? s / w : null;
}
// EDR at a flight level between two neighbouring points of any cut route (the higher of the two).
function edrAt2(P, i, fl) {
  let m = null;
  for (const p of [P[i], P[i + 1]]) {
    const v = edrFl(p.edr, fl);
    if (v != null && (m == null || v > m)) m = v;
  }
  return m;
}
function planFl(t) { const P = D.points, [i0, i1, w] = bracket(P, t, "t"); return P[i0].fl * (1 - w) + P[i1].fl * w; }
// The heights between the two ends' paths (D.ramp, from ilsSync: [minute, FL] where the way out ends and the way in begins):
// the highest you can be, climbing from the one at PROF_UP and coming down to the other at PROF_DN, so a climb only climbs
// and a descent only descends. Steeper when the time between is too short for that.
const rampFl = ([[ta, ha], [tb, hb]], t) => { const g = (hb - ha) / Math.max(0.1, tb - ta); return Math.min(ha + Math.max(PROF_UP, g) * (t - ta), hb + Math.max(PROF_DN, -g) * (tb - t)); };
// a cruise level with the climb and descent kept round it
function capFl(fl, t) {
  if (D.ramp) return Math.min(fl, t > D.ramp[0][0] && t < D.ramp[1][0] ? rampFl(D.ramp, t) : planFl(t));
  const dur = D.duration_min, climb = (R && R.climb_min) || 25, descent = (R && R.descent_min) || 30;
  return t <= 0 || t >= dur ? 0 : Math.min(fl, fl * t / climb, fl * (dur - t) / descent);
}
// Altitudes set by hand are kept with the time each was set (S.alts, oldest first: ts; fl, or null for "the plan again"; dn: going
// down from here on; m: the minute of the flight, when the clock itself is set by hand). Each holds until the next; before the
// first it is the plan. Their minutes follow the flight's clock, so they move with it when a position corrects it.
let ALTK = null;
function altSteps() {
  const A = S.alts && S.alts.length ? S.alts : null, tk = S.takeoff || Date.parse(D.dep_utc) + (D.shift_min || 0) * 60000, P = D.points, was = ALTK;
  if (was && was.P === P && was.ramp === D.ramp && was.A === A && was.alt === S.alt && was.fl === S.fl && was.tk === tk && was.pace === S.pace) return was;
  const dur = D.duration_min, pc = A && herePace(), top = (Q, last) => { const m = Math.max(...Q.map(p => p.fl)), W = Q.filter(p => p.fl >= m - 1); return [(last ? W[W.length - 1] : W[0]).t, m]; };
  const [toc, c0] = top(P.filter(p => p.t <= Math.max(P[0].t, Math.min(40, dur / 2)))), [tod] = top(P.filter(p => p.t >= Math.min(dur, Math.max(dur - 45, dur / 2))), true);
  const at = e => !e.ts ? -1 : e.m != null ? e.m : pc ? (pc.at - tk) / 60000 + (e.ts - pc.at) / 60000 * pc.k : (e.ts - tk) / 60000;
  const L = (A || (S.alt === "fixed" ? [{ ts: 0, fl: S.fl }] : [])).map(e => ({ fl: e.fl, dn: e.dn, t: Math.max(-1, Math.min(dur, at(e))) })).sort((a, b) => a.t - b.t);
  // set before takeoff, or in the climb far above where the plan has you: the cruise you will climb to, not where you are
  for (const e of L) e.cruise = e.fl != null && !e.dn && (e.t <= 0 || e.t < toc && e.fl > planFl(e.t) + 60);
  const K = ALTK = { P, ramp: D.ramp, A, alt: S.alt, fl: S.fl, tk, pace: S.pace, L, dur, toc, c0, tod, pts: null };
  L.forEach((e, i) => { e.v = e.fl == null ? altAt(K, i - 1, e.t) : altFrom(K, i, e.t); });
  return K;
}
// The height at minute t from step i alone (-1: the plan). hold: as if the descent hadn't started.
function altFrom(K, i, t, hold) {
  const u = hold ? Math.min(t, K.tod) : t, e = K.L[i]; if (!e) return planFl(u);
  const T = e.t, dur = K.dur;
  if (e.fl == null) return Math.max(e.v - Math.max(PROF_DN, e.v / Math.max(0.1, dur - T)) * (t - T), Math.min(e.v + PROF_UP * (t - T), planFl(u)));
  if (e.cruise) return capFl(e.fl, u);
  const v = !e.dn && T < K.toc && e.fl < K.c0 - 40 ? Math.min(K.c0, e.fl + PROF_UP * (t - T)) : e.fl; if (hold) return v;   // set in the climb: still climbing
  const [tb, hb] = D.ramp ? D.ramp[1] : [dur, 0], need = (e.fl - hb) / Math.max(0.1, tb - T);
  if (T < tb) return Math.min(v, t > tb ? planFl(t) : hb + Math.max(e.dn ? 0 : D.ramp ? PROF_DN : e.fl / ((R && R.descent_min) || 30), need) * (tb - t));
  const end = planFl(dur); return Math.min(v, end + (planFl(t) - end) * Math.max(1, (e.fl - end) / Math.max(1, planFl(T) - end)));   // on the way in: as the plan, from this height
}
// The same, reaching the next step's height by the time it was set: a change of level is flown just before it, at the usual rates.
function altAt(K, i, t) {
  const n = K.L[i + 1]; if (!n || n.fl == null || n.cruise) return altFrom(K, i, t);
  const e = K.L[i], T = e ? e.t : 0, k = Math.abs(n.fl - (e ? e.v : planFl(0))) / Math.max(0.1, n.t - T), left = Math.max(0, n.t - t);
  return Math.max(n.fl - Math.max(PROF_UP, k) * left, Math.min(n.fl + Math.max(PROF_DN, k) * left, altFrom(K, i, t, n.fl > altFrom(K, i, n.t))));
}
// the level used along the flight: the plan, with the altitudes set by hand in it
function altFl(t) {
  if (D.none) return D.cruise_fl;
  const K = altSteps(); if (!K.L.length) return planFl(t);
  let i = K.L.length - 1; while (i >= 0 && K.L[i].t > t) i--;
  return altAt(K, i, t);
}
const altHand = () => altSteps().L.length > 0;
const altKey = () => [S.alt, S.fl, S.alts && S.alts.length ? JSON.stringify(S.alts) + S.takeoff : ""].join();
// The route's points, with one more wherever the altitudes set by hand bend the path, for drawing its height
function flyPts() {
  const K = altSteps(), P = D.points; if (!K.L.length) return P; if (K.pts) return K.pts;
  const T = K.L.map(e => e.t).filter(t => t > 0 && t < K.dur); let a = altFl(0), b = altFl(1);
  for (let t = 1; t < K.dur - 1; t++) { const c = altFl(t + 1); if (Math.abs(c - 2 * b + a) > 0.6) T.push(t); a = b; b = c; }
  const has = new Set(P.map(p => Math.round(p.t * 4)));
  return K.pts = [...P, ...[...new Set(T)].filter(t => !has.has(Math.round(t * 4))).map(t => { const [i0, i1, w] = bracket(P, t, "t"); return { ...P[w < 0.5 ? i0 : i1], ...trackAt(t), t }; })].sort((x, y) => x.t - y.t);
}
// One more altitude in the list. Within a minute of the last tap it is still the same setting (stepping to the right one).
function altPush(A, e, now) {
  A = A.slice(); const last = A[A.length - 1];
  if (last && last.ts && now - last.u < 60000) { e = { ...e, ts: last.ts, m: last.m }; A.pop(); }
  const b = A[A.length - 1]; if (e.fl == null && (!b || b.fl == null)) return A;   // the plan already
  A.push({ ts: now, ...e, u: now }); return A.slice(-40);
}
// Where you are (or were, or will be) at minute tv: the route, shifted by how far your position is off it now.
function youAt(st, tv) {
  const q = trackAt(tv); if (!st.at) return q;
  const n = trackAt(st.tc), dlon = (((st.at.lon - n.lon) + 540) % 360) - 180;
  return { lat: q.lat + st.at.lat - n.lat, lon: q.lon + dlon };
}
function trackAt(t) {
  const P = D.points, [i0, i1, w] = bracket(P, t, "t");
  let dl = P[i1].lon - P[i0].lon; dl = ((dl + 540) % 360) - 180;
  return { lat: P[i0].lat + (P[i1].lat - P[i0].lat) * w, lon: P[i0].lon + dl * w };
}
function cat(v) {
  if (v == null) return -1;
  const T = D.thresholds || { light: .14, moderate: .2, severe: .45 };
  return v >= T.severe ? 3 : v >= T.moderate ? 2 : v >= T.light ? 1 : 0;
}

// ---------- where on the route is a GPS fix?
function locate(lat, lon) {
  const P = D.points, R = 111.2;
  let best = { d: Infinity, t: 0 };
  for (let i = 0; i < P.length - 1; i++) {
    const a = P[i], b = P[i + 1], k = Math.cos(a.lat * Math.PI / 180);
    const dx = l => ((((l - a.lon) + 540) % 360) - 180) * k * R;
    const bx = dx(b.lon), by = (b.lat - a.lat) * R, px = dx(lon), py = (lat - a.lat) * R;
    const L2 = bx * bx + by * by, f = L2 ? Math.max(0, Math.min(1, (px * bx + py * by) / L2)) : 0;
    const d = Math.hypot(px - f * bx, py - f * by);
    if (d < best.d) best = { d, t: a.t + f * (b.t - a.t) };
  }
  return best;
}

// The nearest place on a list of {lat, lon}: how far (km), where, and how far along (index, with a fraction).
function nearestOn(P, lat, lon) {
  let best = { d: Infinity, x: 0, lat: P[0].lat, lon: P[0].lon };
  for (let i = 0; i < P.length - 1; i++) {
    const a = P[i], b = P[i + 1], k = Math.cos(a.lat * Math.PI / 180), dx = l => ((((l - a.lon) + 540) % 360) - 180) * k * 111.2;
    const bx = dx(b.lon), by = (b.lat - a.lat) * 111.2, px = dx(lon), py = (lat - a.lat) * 111.2;
    const L2 = bx * bx + by * by, f = L2 ? Math.max(0, Math.min(1, (px * bx + py * by) / L2)) : 0, d = Math.hypot(px - f * bx, py - f * by);
    if (d < best.d) best = { d, x: i + f, lat: a.lat + (b.lat - a.lat) * f, lon: a.lon + ((((b.lon - a.lon) + 540) % 360) - 180) * f };
  }
  return best;
}
// When a position fix is well off the planned route, the forecast is read again along a
// route bent through the fix: the gap to the plan grows from the departure airport to
// where you are and closes again by the destination. Works offline from the saved maps.
let bend = null;
// The route moved through a fix: b.f (share of the way along) by dlat, dlon, closing again by the destination. f0: where the
// move starts, the departure airport or the last position entered before it.
function bendBy(route, b, f0) {
  return route.map((p, i) => { const x = i / (route.length - 1), w = x <= f0 ? 0 : x <= b.f ? (x - f0) / (b.f - f0) : (1 - x) / (1 - b.f); return { ...p, lat: Math.max(-89, Math.min(89, p.lat + b.dlat * w)), lon: p.lon + b.dlon * w }; });
}
// The route through every position entered by hand (E, oldest first), however old: between two of them the move goes evenly from
// one to the other. A later one wins over an earlier one it can't follow (further along, or too far away for the time between).
// Returns { route, at: [{ f, d }] }.
function hereBend(route, E) {
  const n = route.length, A = [];
  for (const e of E) {
    const N = nearestOn(route, e.lat, e.lon), f = N.x / (n - 1); if (f < 0.02 || f > 0.98) continue;
    while (A.length) { const a = A[A.length - 1]; if (a.f < f - 0.002 && gcKm(a.e, e) <= 1400 * (e.ts - a.e.ts) / 3.6e6) break; A.pop(); }
    A.push({ f, d: N.d, dlat: e.lat - N.lat, dlon: (((e.lon - N.lon) + 540) % 360) - 180, e });
  }
  if (!A.length) return { route, at: A };
  const K = [{ f: 0, dlat: 0, dlon: 0 }, ...A, { f: 1, dlat: 0, dlon: 0 }];
  return { at: A, route: route.map((p, i) => { const [a, b, w] = bracket(K, i / (n - 1), "f"), m = k => K[a][k] * (1 - w) + K[b][k] * w; return { ...p, lat: Math.max(-89, Math.min(89, p.lat + m("dlat"))), lon: p.lon + m("dlon") }; }) };
}
function follow() {
  if (!R || !R.world || !WF || !WX || !F || F.rev || pos && pos.ife || fixNow() !== "air") return;   // a position you entered: hereUse
  const base = R.base || R.route, key = WF.from.code + WF.to.code, mine = bend && bend.key === key;
  const N = nearestOn(base, pos.lat, pos.lon), f = N.x / (base.length - 1);
  if (N.d < (mine ? 25 : 40) || f < 0.02 || f > 0.98) { if (mine && N.d < 25) { bend = null; buildWorld(); } return; }
  const dlat = pos.lat - N.lat, dlon = (((pos.lon - N.lon) + 540) % 360) - 180, age = mine ? Date.now() - bend.ts : Infinity;
  if (mine && !pos.ife && age < 5 * 60000 && (age < 20000 || gcKm({ lat: N.lat + bend.dlat, lon: N.lon + bend.dlon }, pos) < 20)) return;
  bend = { key, f, dlat, dlon, d: N.d, ts: Date.now() };
  buildWorld();
}

// ---------- GPS fixes and the flight's clock
const FRESH = 10 * 60000;                  // a fix is the position for this long, moving on with the clock; after that the clock it set carries on
let fixWas = null;                         // an earlier fix, for the speed when the phone gives none
// What a fix says. "air": on this flight. "gate": still at the departure airport. "landed": at the destination, the flight
// over. null: not on this flight (at home, on a train, on another flight), so the clock is used. One you enter always counts.
function fixKind(p) {
  if (!D || D.none || !p) return null;
  if (p.ife) return "air";
  const dep = Date.parse(D.dep_utc) + (D.shift_min || 0) * 60000, tk = S.takeoff || dep, dur = D.duration_min * 60000, late = p.ts - dep;
  const flying = p.v != null && p.v >= 60 || p.alt != null && p.alt > 4500;   // 60 m/s is 216 km/h
  if (!flying && gcKm(p, D.from) < 12) return S.takeoff ? null : "gate";
  if (!flying && gcKm(p, D.to) < 15) return p.ts > tk + dur / 2 ? "landed" : null;
  if (late < (flying ? -3 : -0.5) * 3600e3 || late > dur + 12 * 3600e3 || !flying && p.v != null) return null;
  return locate(p.lat, p.lon).d > Math.max(500, 0.15 * gcKm(D.from, D.to)) ? null : "air";
}
const fixNow = () => pos && Date.now() - pos.ts < FRESH ? fixKind(pos) : null;
// A fix from the phone (coords as the browser gives them). In the air each one sets the clock (takeoff worked back from its
// minute on the route) and, once there is half an hour of them, the pace through the plan, so when GPS stops the position
// moves on from the last fix. Returns fixKind's answer, or "poor" for one that can't be used: a guess from Wi-Fi or phone
// masts, an old one, or one from before a position you entered.
function takeFix(c, ts) {
  if (c.accuracy > 3000 || Date.now() - ts >= FRESH || pos && ts < pos.ts) return "poor";
  const p = { lat: c.latitude, lon: c.longitude, alt: c.altitude == null ? null : c.altitude, acc: c.accuracy, ts, v: c.speed == null ? null : c.speed };
  const gap = fixWas ? ts - fixWas.ts : Infinity;
  if (p.v == null && gap < FRESH) p.v = gap >= 20000 ? gcKm(fixWas, p) * 1e6 / gap : fixWas.v;
  if (gap >= 20000) fixWas = p;
  pos = p; const kind = fixKind(p); if (kind !== "air") return kind;
  follow();
  const t = locate(p.lat, p.lon).t, climb = (R && R.climb_min) || 25, descent = (R && R.descent_min) || 30;
  const X = S.fixes = (S.fixes || []).filter(e => e.ts < ts && ts - e.ts < 4 * 3600e3);
  if (t > climb && t < D.duration_min - descent && !(X.length && ts - X[X.length - 1].ts < 4 * 60000)) X.push({ ts, t: Math.round(t * 10) / 10 });
  const k = X.length ? hereFit(X) : 1;
  S.gpsLast = { lat: p.lat, lon: p.lon, ts };
  S.takeoff = ts - t * 60000; S.takeoffHow = "last position fix"; S.hereTk = null; S.pace = k !== 1 ? { tk: S.takeoff, at: ts, k } : null;
  return kind;
}
function clockReset() { S.takeoff = null; S.takeoffHow = null; S.hereTk = null; S.pace = null; S.fixes = null; S.gpsLast = null; S.manualT = 0; }
// The clock and a set altitude belong to one flight: put away when another is opened (wtd:clocks), and back when you return to it.
const CLOCK = ["takeoff", "takeoffHow", "hereTk", "pace", "fixes", "gpsLast", "alt", "fl", "alts", "baro"];
function flightClock() {
  if (!WF || !WF.from || !WF.to) return;
  const k = wfKey(WF), dep = WF.depMs, was = S.flt, same = e => e.k === k && Math.abs(e.dep - dep) < 12 * 3600e3, off = () => S.takeoff && Math.abs(S.takeoff - dep) > 14 * 3600e3;
  if (was && same(was) || !was && !off()) { S.flt = { k, dep }; save("wtd:state", S); return; }
  const all = (load("wtd:clocks") || []).filter(e => e && e.k && !(was && e.k === was.k && Math.abs(e.dep - was.dep) < 12 * 3600e3)), back = all.find(same);
  if (was && (S.takeoff || S.alt === "fixed" || S.alts && S.alts.length)) all.unshift({ ...was, ...Object.fromEntries(CLOCK.map(x => [x, S[x]])) });
  save("wtd:clocks", all.slice(0, 6));
  clockReset(); S.alt = "auto"; S.alts = null; S.baro = null; if (back) CLOCK.forEach(x => { if (x in back) S[x] = back[x]; });
  if (off()) clockReset();
  if (S.mode === "manual") S.mode = "auto";
  for (const [id, v] of [["alt", S.alt], ["mode", S.mode]]) $(id).value = v;
  if (pos && pos.ife) pos = null;
  bend = null; MAPT = null; MAPA = null; HERE_K = null; S.flt = { k, dep }; save("wtd:state", S);
}

// ---------- current state
function current() {
  if (D.none) return { t: -1, tc: 0, dur: D.duration_min, how: "", off: null, at: null, gate: false, fl: D.cruise_fl, flHow: "planned", gpsFl: null, depMs: Infinity, tk: 9e15, k: 1, sh: 0 };   // no flight: the world's map alone (worldShow)
  const now = Date.now(), dur = D.duration_min, shift = (D.shift_min || 0) * 60000, depMs = Date.parse(D.dep_utc) + shift, tk = S.takeoff || depMs, fix = S.mode === "auto" ? fixNow() : null, pc = herePace();
  let t = pc ? (pc.at - tk) / 60000 + (now - pc.at) / 60000 * pc.k : (now - tk) / 60000, off = null, at = null;   // the clock; two or more fixes far enough apart give the flight's own pace
  let how = S.takeoff ? (S.takeoffHow || "time since you took off") + (pc ? `, ${pc.k > 1 ? "ahead of" : "behind"} plan ×${pc.k.toFixed(2)}` : "") : "time since expected takeoff";
  if (S.mode === "manual") { t = S.manualT; how = "set by hand"; }
  else if (fix === "air") {                // where the fix was, moved on along the route by the time since
    const L = locate(pos.lat, pos.lon), a = trackAt(L.t);
    t = L.t + Math.max(0, now - pos.ts) / 60000 * (pc ? pc.k : 1); if (L.t < dur) t = Math.min(t, dur); off = L.d;
    const b = trackAt(Math.max(0, Math.min(dur, t))); at = { lat: pos.lat + b.lat - a.lat, lon: pos.lon + ((b.lon - a.lon + 540) % 360) - 180 };
    how = (pos.ife ? (pos.how || "seat-back map distances") : "GPS") + (R && R.world && R.bend ? "" : `, ${Math.round(L.d)} km from the planned track`);
  } else if (fix === "gate") { t = Math.min(t, -1); at = pos; how = "at the airport"; }
  else if (fix === "landed") { t = Math.max(t, dur + 1); at = pos; how = "landed"; }
  const tc = Math.max(0, Math.min(dur, t));
  let fl, flHow, gpsFl = null;
  if (fix === "air" && pos.alt != null && pos.alt > 1500) gpsFl = pos.alt * 3.28084 / 100;
  if (S.alt === "fixed") { const L = altSteps().L; fl = altFl(S.mode === "manual" ? tc : Math.max(tc, L[L.length - 1].t)); flHow = "fixed"; }   // never from before it was set
  else if (S.alt === "auto" && gpsFl != null) { fl = gpsFl; flHow = "GPS altitude"; }
  else { fl = altFl(tc); flHow = "planned"; }
  // takeoff is worked back from the minute shown, so every clock time on the page (the map's label, landing, the
  // forecast's moment) agrees with the phone's clock
  return { t, tc, dur, how, off, at, gate: fix === "gate", fl, flHow, gpsFl, depMs, tk: now - t * 60000, k: pc && S.mode !== "manual" ? pc.k : 1, sh: S.takeoff || S.mode === "manual" ? 0 : shift };   // k: minutes of the plan per minute; sh: how much earlier the maps are read, for a flight past the last one
}
// The time of day at minute m of the plan, at the flight's own pace, and the minute at a time of day. Every clock time shown comes from here.
const tOf = (st, m) => !st.k || st.k === 1 ? st.tk + m * 60000 : st.tk + (st.t + (m - st.t) / st.k) * 60000;
const mOf = (st, ms) => !st.k || st.k === 1 ? (ms - st.tk) / 60000 : st.t + ((ms - st.tk) / 60000 - st.t) * st.k;
function futureFl(st, tt) {
  const p = altFl(tt); if (S.alt === "fixed") return p;
  if (st.flHow === "GPS altitude" && p >= st.fl - 20) return st.fl;
  return p;
}

// ---------- one screen: the map (flat, globe or 3D) and sliders, or the altitude profile in the map's place; everything else is a sheet over them
let SHEET = "", watcher = null;            // the sheet open now ("" = none: the map): prof (not a sheet: the profile's screen), fly, pos, air, wx, set
const WIDE = matchMedia("(min-width:900px) and (min-height:601px)");   // a laptop: the sheets are a panel beside the map (the same query in index.html)
let PAGE = "wx";                           // there one of the pages is always open; Flight and Position go back to this one
const home = k => WIDE.matches && D && (!k || k === "prof") ? (D.none ? "fly" : PAGE) : k || "";   // with no flight the search is the page that is always there
let HOLD = !load("wtd:wf") && !load("wtd:data");   // a first visit: the world's map is on its way, so the Flight sheet doesn't flash up before it
function sheetSync() {                     // with no flight and no forecast the Flight sheet stands in for the screen
  SHEET = home(SHEET); if (["air", "wx", "set"].includes(SHEET)) PAGE = SHEET;
  const m = document.querySelector("main"), on = SHEET || (D || HOLD ? "" : "fly");
  if (m.dataset.sheet !== on) m.dataset.sheet = on;
  for (const el of document.querySelectorAll(".sheet")) setProp(el, "hidden", el.id !== "sh-" + on);
  for (const b of document.querySelectorAll("nav button")) b.setAttribute("aria-current", String(b.dataset.go === on));
  setProp($("home"), "inert", !!on && on !== "prof" && !WIDE.matches);
  if (on === "set") accLoad();
}
// How often the forecast was right (tools/accuracy.py), as two lines anyone can read: of the bumps pilots reported (moderate or worse) and of the smooth air they reported, how many in ten the forecast had.
let accAt = 0;
async function accLoad() {
  if (Date.now() - accAt < 3600e3) return; accAt = Date.now();
  let a; try { const r = await fetch("data/accuracy/index.json", { cache: "no-cache", signal: AbortSignal.timeout(15000) }); if (!r.ok) throw 0; a = await r.json(); } catch (e) { accAt = 0; return; }
  const day = s => new Date(s + "T12:00Z").toLocaleDateString([], { day: "numeric", month: "short", timeZone: "UTC" }), sum = r => r.reduce((x, y) => x + y, 0);
  const P = a.point, rough = P[2].map((v, k) => v + P[3][k]); if (!sum(rough) || !sum(P[0])) return;
  const found = (rough[2] + rough[3]) / sum(rough), calm = P[0][0] / sum(P[0]), row = (c, t, v) => `<div class="acr"><i style="background:var(--c${c})"></i><span>${t}</span><b>${Math.round(10 * v)} in 10</b></div>`;
  $("accBox").innerHTML = `<div class="row"><h2 style="flex:1">Accuracy</h2><span class="sub" title="${a.reports.toLocaleString()} pilot reports, mostly North America">Pilot reports, ${(a.from === a.to ? "" : day(a.from) + "–") + day(a.to)}</span></div>` +
    row(2, "Real bumps we forecast", found) + row(0, "Smooth air we called smooth", calm) + (calm < .5 && found > calm ? `<div class="sub">Often smoother than forecast.</div>` : "");
  $("accBox").hidden = false;
}
function openSheet(k) {
  const was = SHEET; SHEET = k || ""; sheetSync(); if (k && hereAsking()) $("updMsg").hidden = true; const top = SHEET && !(WIDE.matches && D && (D.none || SHEET === PAGE));   // top: something over the screen that Escape closes
  if (SHEET === "fly" && was !== "fly" && WF) { qClear(); qSync(true); }
  if (D && SHEET !== was && (SHEET === "prof" || was === "prof" || SHEET === "wx" || SHEET === "air")) renderSoon();   // the weather and the runways are drawn only while open; the map and the profile are sized to the screen they get
  if (SHEET && SHEET !== was && SHEET !== "prof") { const el = $("sh-" + SHEET); el.scrollTop = 0; el.focus({ preventScroll: true }); }
  if (top && !watcher && "CloseWatcher" in window) {   // Android's back gesture (and Escape) closes the sheet, not the page
    try { watcher = new CloseWatcher(); watcher.onclose = () => { watcher = null; openSheet(""); }; } catch (e) { watcher = null; }
  } else if (!top && watcher) { const w = watcher; watcher = null; w.onclose = null; w.destroy(); }
}
document.querySelectorAll("nav button").forEach(b => b.addEventListener("click", () => openSheet(b.dataset.go)));   // the one open stays open: closing it threw a second tap, made because the first was slow to show, back to the map
document.querySelectorAll("[data-close]").forEach(b => b.addEventListener("click", () => openSheet("")));
for (const [id, k] of [["flyBtn", "fly"], ["findGo", "fly"], ["posBtn", "pos"], ["warnTop", "wx"]]) $(id).addEventListener("click", () => { openSheet(SHEET === k ? "" : k); });
if (!("CloseWatcher" in window)) addEventListener("keydown", e => { if (e.key === "Escape" && SHEET && $("sug").style.display !== "block") openSheet(""); });
WIDE.addEventListener("change", () => { openSheet(!WIDE.matches && (SHEET === PAGE || D && D.none) ? "" : SHEET); if (D) renderSoon(); });
const viewNow = () => S.view3 && !(D && D.none) ? "3d" : S.globe ? "globe" : "flat";
const g3 = () => !!(viewNow() === "globe" && S.g3 !== false && !GG.failed && R && R.world && !(R.none && GG.wd === null));   // the globe seen at an angle, the turbulence and the flight standing on it
const up3 = () => viewNow() === "3d" || g3();       // a view that shows every height: its altitude slider cuts the top off
const cut3 = () => up3() && SHEET !== "prof";   // Profile always uses the single-altitude slider, even when Map is in 3D/tilted globe
function viewSync() {
  const v = viewNow(); $("stage").dataset.v = v;
  document.querySelectorAll("[data-view]").forEach(b => b.setAttribute("aria-pressed", String(b.dataset.view === v)));
  $("mapFig").classList.toggle("off", v === "3d"); $("v3Card").classList.toggle("off", v !== "3d");
  const high = v === "3d" || g3();         // the view's own switches are in the layers menu, so the buttons over the map are the same in every view
  setProp($("gTilt"), "hidden", v !== "globe" || !(R && R.world) || GG.failed); setProp($("gTall"), "hidden", !high); setProp($("gNear"), "hidden", !high || !!(R && R.none));
  $("gTilt").setAttribute("aria-pressed", String(g3())); $("gNear").setAttribute("aria-pressed", String(v === "3d" ? v3Near() : !!S.g3near));
  setProp($("mapCtl"), "hidden", v === "3d"); setProp($("v3Ctl"), "hidden", v !== "3d");
}
// A button over the map never comes or goes (1 Jan 2027, Ryan): with nothing to do it is faded.
const idle = (id, on) => { const c = $(id).classList; if (c.contains("idle") !== !!on) c.toggle("idle", !!on); };
// a notice over the foot of the map: an icon and one line of text; a tap opens the sheet it is about
const note = (id, icon, text) => { const el = $(id); setProp(el, "hidden", !text); if (text && el.dataset.v !== text) { el.dataset.v = text; el.title = text; el.innerHTML = `<svg class="i" aria-hidden="true"><use href="#i-${icon}"/></svg>`; const t = document.createElement("span"); t.textContent = text; el.append(t); } };
// The worst category of the flight and its longest spell, the first of equals: [category, from, to] in minutes.
function worstSpell(at, dur) {
  let c = -1, a = 0, b = 0, t0 = null;
  for (let t = 0; t <= dur; t += 5) {
    const q = at(t); if (q > c) { c = q; a = b = t; t0 = null; }
    if (q < c || c < 0) t0 = null; else { if (t0 == null) t0 = t; const e = Math.min(dur, t + 5); if (e - t0 > b - a) { a = t0; b = e; } }
  }
  return [c, a, b];
}
// How far off a time ahead may be: right to within this many minutes four times in five, and more the further ahead it is. Two things
// grow, each like a random walk, so their squares add: where the maps have a patch, with the hours since their run was made (one run's
// map against a later run's, on 377 long routes over 27 December days: 10 min after 6 h more, 25 after 18, 35 after 42), and how far
// along the flight is, with the hours since its place was last known (one flight number's time in the air from day to day).
const OFFBY = { map: 29, way: 49 };         // minutes squared, per hour
const offMin = (run, way) => Math.max(5, 5 * Math.round(Math.sqrt(OFFBY.map * Math.max(0, run) + OFFBY.way * Math.max(0, way)) / 5));
function offBy(st, m) {                     // at minute m of the plan; null when the maps' runs aren't known
  if (!R || !R.world || !R.runs) return null;
  const at = tOf(st, m), T = R.times_utc.map(t => Date.parse(t)), [i, j, w] = bracket(T, at - st.sh), run = Date.parse(R.runs[w > .5 ? j : i].replace(/Z$/, ":00Z"));
  return offMin((at - run) / 3.6e6, (m - knownAt(st)) / 60);
}
function knownAt(st) {                      // the minute of the plan at which the flight's place was last known: takeoff, a GPS fix, a position entered
  if (st.t <= 0) return 0; if (S.mode === "manual") return st.tc;
  const E = S.takeoff && S.hereTk === S.takeoff ? hereList() : [], ts = Math.max(S.takeoff && S.gpsLast ? S.gpsLast.ts : 0, E.length ? E[E.length - 1].ts : 0);
  return ts ? Math.max(0, Math.min(st.tc, mOf(st, ts))) : 0;
}
// A time from now or from takeoff with its give or take, from an hour on: "3 h 10 ±20", "3 h ±20 min". m: the minute of the plan it stands for.
const aheadBy = (st, d, m, say) => { const e = d >= 60 ? offBy(st, m) : null, r = 5 * Math.round(d / 5); return e ? `${hm(r)}\u00a0±${e}${r % 60 ? "" : "\u00a0min"}` : say(d); };
// The spells the chart marks with it: moderate or worse, or light ones on a flight with no worse; gaps up to 10 min are not a new spell.
function roughSpells(at, dur) {
  const c = []; for (let t = 0; t <= dur; t += 5) c.push(at(t));
  const lo = Math.max(...c) >= 2 ? 2 : 1, out = [];
  c.forEach((q, i) => { if (q < lo) return; const l = out[out.length - 1], t = i * 5; if (l && t - l[1] <= 10) l[1] = Math.min(dur, t + 5); else out.push([t, Math.min(dur, t + 5)]); });
  return out;
}
// The category for one stretch of the time slider's track, a to b: the middle's, or the worst from moderate up at any of the 5-minute
// steps the status goes by, so that nothing it names is missing from the track. at(t): the category at a minute, -1 without a forecast.
function trackCat(at, a, b) {
  const mid = at((a + b) / 2); if (mid < 0) return mid;
  let c = mid; for (let t = Math.ceil(a / 5) * 5; t < b; t += 5) { const q = at(t); if (q >= 2 && q > c) c = q; } return c;
}
// Whether hour h of a flight has room for its label: every hour, else every 2nd, 4th, 8th, each kept clear of the rounder hours
// either side (takeoff and landing count), whether or not those show. So zooming in only adds labels. far(a, b): points between two minutes.
const hourFits = (h, dur, gap, far) => { const k = h & -h; return far((h - k) * 60, h * 60) >= gap && far(h * 60, Math.min(dur, (h + k) * 60)) >= gap; };
const hm = m => { m = Math.max(0, Math.round(m)); return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h` + (m % 60 ? " " + pad(m % 60) : ""); };   // "2 h 05", for tight places; never 2:05, which reads as a time of day
// ---------- rendering
let rq = 0, mq = 0;                        // redraws asked for by things arriving in the background: one per frame
const renderSoon = () => { if (!rq) rq = requestAnimationFrame(() => { rq = 0; render(); }); };
// Dragging, zooming, the map's sliders and taps change only the map: it alone is drawn
// again, once per frame, without the chart and the text under it.
const mapSoon = () => { if (!mq && !rq) mq = requestAnimationFrame(t => { mq = 0; if (!D) return; drawMap(current(), true); slowWatch(t); }); };
function dataSync() {                      // the forecast's age on the refresh button, and what Setup says about it
  const T = D.thresholds, runMs = Date.parse(D.source.run_utc.replace(/Z$/, ":00Z")), ageH = (Date.now() - runMs) / 3.6e6;
  { const ok = load("wtd:offok") === offKey(), known = isFinite(ageH) && ageH >= 0, f = $("fresh"), age = known ? `${Math.round(ageH)} h` : "—";   // the refresh button: the forecast's age, and a green tick once this flight is saved for offline
    ico(f, "refresh", age, `Refresh. Forecast ${known ? age + " old" : ""}${ok ? ", saved offline" : ", not saved offline"}${navigator.onLine ? "" : ". You're offline"}`);
    f.className = "ib" + (ok ? " ok" : "") + (ageH > 24 ? " warn" : "") + (navigator.onLine ? "" : " off"); setProp(f, "hidden", false);
    $("freshOut").textContent = known ? `${wkClock(runMs)}, ${age} old` : "";
    ico($("keep"), ok ? "check" : "download", "Offline", ok ? "Saved for offline (tap to save again)" : "Download for offline"); $("keep").classList.toggle("good", ok); }
  $("thr").textContent = `Categories by EDR: light from ${T.light}, moderate from ${T.moderate}, severe from ${T.severe}. ` +
    `Moderate or worse counts from anywhere within ${D.corridor_km} km of the track, light from the average there. Model run ${D.source.run_utc}, made ${D.generated_utc.replace("T", " ").replace("Z", " UTC")}.`;

  $("source").textContent = D.source.note || "Turbulence: " + (D.source.provider || "forecast") + ".";
}
function render() {
  CSSC.clear(); if (mq) { cancelAnimationFrame(mq); mq = 0; }
  { const c = document.querySelector("main").classList; c.toggle("empty", !D || !!D.none); c.toggle("world", !!D && !!D.none); } sheetSync(); viewSync();
  if (!D) return;
  if (D.none) { dataSync(); drawMap(current()); return; }
  hereSync(); hereListDraw();
  ilsSync(current());                       // the runways at each end, once known (changes the route's ends)
  const st = current();
  const ex = R && swapped ? swapped : null;   // your flight is beyond the forecast: what shows is an example leaving now
  $("title").textContent = `${D.from.code}\u00a0→\u00a0${D.to.code}`;
  { const xs = D.points.find(p => p.xt), xi = $("xtIco"), sh = D.shift_min || 0;   // past the forecast: a mark, the details in its title
    setProp(xi, "hidden", !xs);
    if (xs) xi.title = (sh ? `Beyond the forecast: the turbulence is the forecast's last, ${span(sh)} before you leave. ` : "") + `From +${span(xs.t)} extrapolated, less sure.`; }
  { const guess = !!(R && F && F.guess && !S.takeoff), u = (i, t, tl, q) => `<span${q ? ' class="guess"' : ""} title="${tl}" aria-label="${tl}"><svg class="i" aria-hidden="true"><use href="#i-${i}"/></svg>${t}${q ? "?" : ""}</span>`;   // short tokens, each kept on one line; words in the titles
    const k = R && R.world ? (R.route_kind === "track" ? u("track", "", "Flown route") : R.route_kind === "wind" ? u("wind", "", "Guess from the winds") : u("line", "", "Straight line")) : "";
    const name = (ex && ex.name) || D.flight, depShow = S.takeoff && !ex ? S.takeoff : st.depMs, off = Math.abs(depShow - Date.now()) / 36e5;
    const h = (name ? `<span title="Flight">${String(name).replace(/[<&]/g, "")}</span>` : "") + u("takeoff", (off < 12 ? clock : off < 144 ? wkClock : dayOnly)(depShow), (ex ? "Example leaving" : S.takeoff ? "Took off" : D.sched_utc ? "Takeoff" : "Departs") + ", phone time" + (guess ? ". A guess: tap to set yours" : ""), guess) + u("time", hm(D.duration_min), "Flight time") + k;
    const r = $("route"); r.classList.toggle("far", off >= 12); if (r.dataset.h !== h) { r.dataset.h = h; r.innerHTML = h; } }
  dataSync();

  const over = st.t > st.dur, flying = st.t >= 0 && !over, late = st.t < 0 && st.gate && st.depMs < Date.now();
  const land = tOf(st, st.dur), left = (land - Date.now()) / 60000;
  $("status").dataset.phase = ex ? "example" : st.t < 0 ? "before" : flying ? "air" : "over";
  let warned = false;
  { // in flight: how it is now and for how long. Before: the worst of the flight, when its longest spell is and for how long
    // An official warning of severe turbulence at your height counts too, said as "possible" beside what the forecast has:
    // the bar saying "Severe turbulence now" over a big "Smooth" was two answers at once (25 Dec)
    const at = t => cat(edrAt(t, futureFl(st, t))), lc = c => c < 0 ? "no data" : SAYS2[c]; let c, line;
    const W = warnsAhead(st).filter(w => (w.s.hazard === "TURB" || w.s.hazard === "MTW") && w.level), w = W[0], big = (a, b, q) => `${a < 3 ? "at takeoff" : "after " + aheadBy(st, a, a, hm)}, ${q === 2 ? "~" : "for "}${hm(b - a)}`;
    if (flying) {
      c = cat(edrAt(st.tc, st.fl)); let t = st.t + 5; while (t < st.dur && at(t) === c) t += 5;
      if (w && w.t0 <= st.tc && c < 3) { warned = true; line = `forecast ${lc(c)}${w.t1 > st.tc ? ` · ${hm(w.t1 - st.t)}` : ""}`; }
      else if (c === 3 && w && w.t0 <= st.tc && w.t1 > t) line = `${hm(t - st.t)} · warn ${hm(w.t1 - st.t)}`;
      else {
        line = w && w.t0 > st.tc && w.t0 < t && c < 3 ? `${span(w.t0 - st.t)}, then a warning` : t >= st.dur ? "to landing" : `${c > 1 && t - st.t < 60 ? "~" : ""}${at(t) < 0 ? span(t - st.t) : aheadBy(st, t - st.t, t, span)}, then ${lc(at(t))}`;
        if (c < 2 && t < st.dur && at(t) < 2 && !(w && w.t0 > st.tc && w.t0 < t)) {
          let tw = null, wc = 0; for (let u = t + 5; u <= st.dur; u += 5) { const q = at(u); if (q >= 2) { tw = u; wc = q; break; } }
          if (tw != null) line = `${lc(wc)} in ${aheadBy(st, tw - st.t, tw, hm)}`;   // only what matters next: with the lighter spell before it, the line was cut off before the time
        }
      }
    } else {
      const [q, t0, t1] = worstSpell(at, st.dur); c = q;
      if (w && c < 3) { warned = true; line = `${w.t0 < 3 ? "at takeoff" : "after " + hm(w.t0)}, forecast ${lc(c)}`; }
      else line = c < 0 ? "" : !c ? "all the way" : big(t0, t1, q);
    }
    if (warned) c = 3; else if (c === 2 && line) line = (flying ? "moderate, " : "moderate ") + line;   // the big words say it kindly, the line how strong
    const col = c >= 0 && !over ? catColor(c) : css("--sub");
    $("nowCat").textContent = over ? "Landed" : c < 0 ? "No data" : warned ? "Severe possible" : c === 2 ? "Bumps possible" : SAYS[c]; $("nowCat").classList.toggle("pos", c === 2 && !over); $("nowCat").style.color = c > 0 && !over ? col : "";
    $("nextHour").textContent = (over ? `${span(-left)} ago` : line).replace(/(\d) (h|min)\b(?: (\d\d)\b)?/g, (_, n, u, m) => `${n}\u00a0${u}${m ? "\u00a0" + m : ""}`);   // a time isn't broken over two lines
    [...$("dial").children].forEach((b, i) => { b.style.background = !over && i < c ? col : ""; });
    $("nowLeft").textContent = over ? "" : flying ? span(left) : late ? "late" : "in " + (st.t < -4320 ? `${Math.round(-st.t / 1440)} days` : st.t > -60 || st.t < -1440 ? span(-st.t < 1440 ? -st.t : Math.round(-st.t / 60) * 60) : hm(-st.t));
    // a takeoff time nobody set is not counted down to: it asks for the time instead (a tap opens Flight)
    const made = !over && F && F.guess && !(WF && WF.usual) && !S.takeoff && !/^(GPS|last position)/.test(st.how); $("status").classList.toggle("guess", !!made); if (made) $("nowLeft").textContent = "Takeoff?";
    $("nowEnd").textContent = made ? "guess " + clock(st.tk) : over ? "" : flying ? "lands " + clock(land) : late ? "due off " + clock(st.depMs) : "takeoff " + clock(st.tk);
  }
  if (usualOn() && !over) {                 // no forecast reaches it: on how many days it is bumpy there at that time of year, and for how long then
    const [l, m] = [0, 1].map(k => usualDays(D.points, st.dur, t => futureFl(st, t), k)), c = m.p >= .5 ? 2 : l.p >= .5 ? 1 : 0, q = c === 1 || !m.days ? l : m, often = q.days >= 10 ? "nearly every day" : `${q.days} day${q.days === 1 ? "" : "s"} in 10`;
    $("nowCat").textContent = c === 2 ? "Bumps possible" : SAYS[c]; $("nowCat").classList.toggle("pos", c === 2); $("nowCat").style.color = c ? catColor(c) : "";
    $("nextHour").textContent = `Usual in ${new Date(st.depMs).toLocaleDateString("en", { month: "long" })}: ` + (q.days ? `${q === m ? "moderate" : "light"} ${often}, ~${hm(5 * Math.max(1, Math.round(q.min / 5)))}` : "smooth");
    [...$("dial").children].forEach((b, i) => { b.style.background = i < c ? catColor(c) : ""; });
  }
  const src = st.how.startsWith("GPS") ? "from GPS" : st.how.startsWith("last position") ? "from your last GPS fix" : st.how.startsWith("map tap") ? "from your map tap" : st.how.startsWith("coordinates") ? "from coordinates" : st.how.startsWith("seat-back") ? "from the seat-back map" : st.how === "set by hand" ? "set by hand" : S.takeoff ? "from your takeoff time" : "guess from the schedule";
  $("nowDetail").textContent = ex ? "A flight leaving now, not yours" : $("status").classList.contains("guess") ? "Takeoff time not set" : st.t < 0 ? (st.gate && st.depMs < Date.now() ? `Late: due off at ${clock(st.depMs)}` : `Takes off in ${span(-st.t)}`) : st.t > st.dur ? `Landed ${span(-left)} ago` : `${span(st.t)} after takeoff · ${feet(st.fl)}`;
  const me0 = st.at || trackAt(st.tc), gone = gcKm(D.from, me0), bent = R && R.world && R.bend;
  $("nowWhere").textContent = !flying ? "" : `${(Math.round(gone / 10) * 10).toLocaleString()} km from ${D.from.name} · ${span(left)} to go · ${src}` +
    (bent ? " · off the planned route, forecast re-read" : st.off != null && st.off > 150 ? " · well off the planned route" : "");
  { const p = $("posBtn"), live = st.how.startsWith("GPS"), t = live ? "GPS" : watchId != null ? "GPS…" : S.mode === "manual" ? "Hand" : /seat-back|last position|set by hand|map tap|coordinates/.test(st.how) || S.takeoff ? "Set" : "Clock";
    ico(p, live || watchId != null ? "gps" : "pin", t, "Position and altitude: " + src); p.classList.toggle("live", live); }

  $("manualOut").textContent = `${span(S.manualT)} after takeoff`;
  $("tkOut").textContent = S.takeoff ? `Took off ${clock(S.takeoff)}${S.takeoffHow ? " (worked out from the " + S.takeoffHow + ")" : ""}`
    : `Takeoff ${clock(st.depMs)}${D.sched_utc ? " (scheduled " + clock(Date.parse(D.sched_utc) + (D.shift_min || 0) * 60000) + ")" : ""}`;
  $("manualT").hidden = S.mode !== "manual"; $("manualOut").hidden = S.mode !== "manual";
  setProp($("resetTk"), "hidden", !S.takeoff); setProp($("tookOff"), "hidden", st.t >= 30 && !over);   // well into the flight it could only undo a good clock
  setProp($("fDir"), "hidden", !!(R && R.world));   // the arrows between the airports turn a looked-up flight round
  altPopDraw();

  ifeDefaults();
  sectionIfSeen(st); drawMap(st); listPatches(st);
}

// How many pixels a point the maps are drawn with. A computer with a 4K screen and slow graphics can't fill all of them many times a
// second (30 Dec): there, where pictures keep coming late, they are drawn with fewer, a step at a time, and stay so for a day on that
// screen. Never while they are quick, and never on a phone. The words keep at least one pixel a point; what the graphics chip draws can have fewer.
const QL = { n: 0, gaps: [], last: 0, k: "wtd:slow", id: () => screen.width + "x" + screen.height + "x" + (devicePixelRatio || 1) }, QSTEP = [1, 2 / 3, 0.5, 0.35];
try { const q = JSON.parse(localStorage.getItem(QL.k)); if (q && q.id === QL.id() && Date.now() - q.at < 864e5) QL.n = Math.max(0, Math.min(QSTEP.length - 1, q.n | 0)); } catch (e) { }
const slowNow = () => WIDE.matches && QL.n > 0, manyPx = () => WIDE.matches && innerWidth * innerHeight * Math.pow(devicePixelRatio || 1, 2) > 4e6;   // the chip works out each point four times for smooth edges: too much at this size, and points this small hardly need it
const dprNow = chip => { const d = devicePixelRatio || 1; return slowNow() ? Math.max(chip ? 0.5 : Math.min(1, d), d * QSTEP[QL.n]) : d; };
function slowWatch(t) {                    // t: when this picture's turn came. Only pictures right after one another count, as in a drag
  if (!WIDE.matches || t === QL.last || QL.n >= (viewNow() === "flat" || GG.failed ? 1 : QSTEP.length - 1)) return;   // the flat map has only the first step to give
  const gap = t - QL.last; QL.last = t; if (QL.on) { if (gap < 1500) QL.gaps.push(gap); } QL.on = false; requestAnimationFrame(() => { QL.on = true; });
  if (QL.gaps.length < 15) return;
  const mid = QL.gaps.sort((a, b) => a - b)[7]; QL.gaps = []; if (mid <= 50) return;
  QL.n++; try { localStorage.setItem(QL.k, JSON.stringify({ id: QL.id(), at: Date.now(), n: QL.n })); } catch (e) { } mapSoon(); v3Soon();
}
function sizeCanvas(cv, dpr = window.devicePixelRatio || 1) {   // a fresh drawing surface; the memory behind it is only replaced when the size changes
  const r = cv.parentElement.getBoundingClientRect(), w = Math.round(r.width * dpr), h = Math.round(r.height * dpr);
  const g = cv.getContext("2d");
  if (cv.width !== w || cv.height !== h) { cv.width = w; cv.height = h; cv.style.height = r.height + "px"; }
  else if (g.reset) g.reset(); else { cv.width = w; }
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  return [g, r.width, r.height];
}

// The altitude chart, drawn only while it is on screen (again as it comes into view).
let XS_STALE = false;
function sectionIfSeen(st) {
  const r = $("xs").getBoundingClientRect(); if (!r.height || (r.bottom < -80 || r.top > innerHeight + 80)) { XS_STALE = true; return; }
  XS_STALE = false; drawSection(st); xsLines(mapMoment(st)); legendSync(st);
}
if ("IntersectionObserver" in window) new IntersectionObserver(es => { if (XS_STALE && D && es.some(x => x.isIntersecting)) { XS_STALE = false; drawSection(current()); } }).observe($("xs"));
// Ground height (m) along the route at 240 points from takeoff to landing, once the tiles under it are here.
let GALONG = null;
function groundAlong() {
  // the coarse level only (0.2°, the world in 8 tiles): plenty for a strip a few hundred points wide, and asking for
  // every fine tile under a long route pushed the map's own tiles out of memory, so they were fetched again and again
  const key = D.from.code + D.to.code + "|" + D.points.length + "|" + D.points[0].lon + "|" + D.points[D.points.length - 1].lat;
  if (GALONG && GALONG.key === key && (GALONG.v && GALONG.v.ok || GALONG.g === TGEN)) return GALONG.v;
  const n = 240, h = new Float32Array(n); let ok = true, max = 0, im = 0;
  for (let i = 0; i < n; i++) { const p = trackAt(i / (n - 1) * D.duration_min), v = terrAt(p.lat, p.lon, true, [1]); if (v == null) { ok = false; continue; } h[i] = v; if (v > max) { max = v; im = i; } }
  const v = TIX === false ? null : { h, max, im, ok };
  GALONG = { key, v, g: TGEN }; return v;
}
// The chart's axes: it is as wide as the slider tracks (--pad in index.html either side), and along it runs the time slider's
// own stretched scale, so a place on the slider is right under the same time on the chart. The shading runs on to the screen's
// edges, as the map does; the altitudes stand inside it.
const XPAD = 12;
// The chart zoomed by hand: z times closer, x and y the left and top edge of what shows as a share of the whole chart. Time and
// altitude zoom together; the ground strip and the hours keep their height and zoom along the flight only. Whole again for another flight.
const XV = { k: "", z: 1, x: 0, y: 0, at: 0, timer: 0, down: new Set() }, XVMAX = 8;
function xvMove(dx, dy, f, px, py) {       // by dx, dy pixels, then f times closer about the point px, py
  const W = $("xs").clientWidth, H = $("xs").clientHeight; if (!D || !W || !H) return;
  const h = xsAxes(W, H).pb, z = Math.max(1, Math.min(XVMAX, XV.z * f)), k = 1 / XV.z - 1 / z, lim = v => Math.max(0, Math.min(1 - 1 / z, v));
  XV.x = lim(XV.x - dx / W / XV.z + px / W * k); XV.y = lim(XV.y - dy / h / XV.z + Math.min(py, h) / h * k); XV.z = z; XV.at = performance.now(); xsSoon();
}
function xvShow(t, fl) {                   // zoomed in, a moment or an altitude set elsewhere is brought back into view
  if (XV.z === 1 || !D || !$("xs").clientHeight) return;
  const W = $("xs").clientWidth, A = xsAxes(W, $("xs").clientHeight), by = (v, n) => v < n * .12 ? n * .12 - v : v > n * .88 ? n * .88 - v : 0;
  const dx = t == null ? 0 : by(A.X(t), W), dy = fl == null ? 0 : by(A.Y(Math.max(A.f0, fl)), A.pb); if (dx || dy) xvMove(dx, dy, 1, 0, 0);
}
function xsAxes(W, H) {
  const L = D.levels_fl, dur = D.duration_min, step = L.length > 1 ? (L[L.length - 1] - L[0]) / (L.length - 1) : 50, w = W - 2 * XPAD, t = 0, b = 17, wx = D.wx_levels_fl && D.points.some(p => p.wx && p.wx[D.wx_levels_fl.length]) ? 15 : 0, gs = 24 + wx, pb = H - b - gs;   // gs: the ground strip under the chart, wx: a row above it for the weather on the ground
  const f0 = L[0] <= 30 ? 0 : L[0] - step / 2, f1 = L[L.length - 1] + step / 2;   // with the levels below FL140, from the ground
  const z = XV.z, e0 = -XV.x * W * z, y0 = -XV.y * (pb - t) * z;   // e0, e1: where the whole chart's edges are, off the screen when zoomed in
  return { l: XPAD, r: XPAD, t, b, wx, pb, f0, f1, dur, z, e0, e1: e0 + W * z, y0, X: m => e0 + (XPAD + tsFrac(m, dur) * w) * z, T: x => tsMin(((x - e0) / z - XPAD) / w * TS_N, dur), Y: f => t + y0 + (1 - (f - f0) / (f1 - f0)) * (pb - t) * z };
}
// The sliders' tracks, coloured by the turbulence along them, and their lines on the chart: the time shown, an altitude set by hand.
let TRACKS = "";
function tracks(st, mm) {
  const LL = D.levels_fl, lo = LL[0], hi = LL[LL.length - 1], set = S.layerFl, key = [R && R.sig, D.generated_utc, D.dep_utc, D.points.length, D.from.code, altKey(), set, S.v3top, cut3(), warnsAhead(st).map(w => w.s.hazard + w.t0 + "-" + w.t1).join("/"), Math.round(st.t), Math.round(mm.tv), mm.ring, mm.all, viewNow(), darkNow(), $("xs").clientWidth, $("xs").clientHeight].join();
  xsLines(mm); if (TRACKS === key) return; TRACKS = key;
  const grad = (n, f) => { const out = []; let was = null, i0 = 0; for (let i = 0; i <= n; i++) { const c = i < n ? f((i + .5) / n) : null; if (c !== was) { if (was) out.push(`${was} ${i0 / n * 100}% ${i / n * 100}%`); was = c; i0 = i; } } return `linear-gradient(90deg,${out.join()})`; };
  const catOf = (t, fl) => t < 0 || t > st.dur || usualOn() && !mm.all && fl < USUAL.fl[0] ? -1 : cat(edrAt(t, fl)), paint = c => c < 0 ? css("--na") : catColor(c), col = (t, fl) => paint(catOf(t, fl)), all = set != null ? set : mm.all ? layerLevel(st) : null;
  const minOf = f => mm.all ? mOf(st, mm.T0 + f * (mm.T1 - mm.T0)) : tsMin(f * TS_N, st.dur), at = t => catOf(t, all != null ? all : futureFl(st, Math.max(0, Math.min(st.dur, t))));
  $("mapTG").style.background = grad(90, f => paint(trackCat(at, minOf(f - .5 / 90), minOf(f + .5 / 90))));
  { const at = t => (mm.all ? (tOf(st, t) - mm.T0) / (mm.T1 - mm.T0) : tsFrac(t, st.dur)) * 100;   // warnings: a dashed line over the time they cover
    $("mapTW").innerHTML = warnsAhead(st).map(w => { const a = Math.max(0, at(w.t0)), b = Math.min(100, at(w.t1)); return b < 0 || a > 100 ? "" : `<i style="left:${a}%;width:${Math.max(1.5, b - a)}%;--h:${HAZ[w.s.hazard][1]}"></i>`; }).join(""); }
  $("layerFlG").style.background = $("v3TopG").style.background = grad(48, f => col(mm.all && !mm.ring ? -1 : mm.tv, lo + f * (hi - lo)));
}
function xsLines(mm) {
  const W = $("xs").clientWidth, H = $("xs").clientHeight, A = xsAxes(W, H), a = $("xsT"), b = $("xsA"), at = mm.set && mm.ring ? A.X(mm.tv) : null, fl = cut3() ? S.v3top : S.layerFl, y = fl == null ? null : A.Y(Math.max(A.f0, fl));
  if (WIDE.matches) { const L = D.levels_fl, y = f => A.t + (1 - (f - A.f0) / (A.f1 - A.f0)) * (A.pb - A.t), q = $("sliders").style, hi = y(L[L.length - 1]); q.setProperty("--vy", hi.toFixed(1) + "px"); q.setProperty("--vh", (y(L[0]) - hi).toFixed(1) + "px"); }   // the upright altitude slider stands at the chart's heights
  const noT = at == null || at < 0 || at > W, noA = y == null || y < A.t || y > A.pb + .5;   // zoomed in they can be off the chart
  setProp(a, "hidden", noT); if (!noT) a.style.cssText = `transform:translate(${at.toFixed(1)}px,${A.t}px);height:${H - A.b - A.t}px`;
  setProp(b, "hidden", noA); if (!noA) b.style.cssText = `transform:translate(0,${y.toFixed(1)}px);width:${W}px`;
}
let XSH = null;
function xsHatch(g, col) {                 // diagonal lines, one tile repeated, made once per colour
  if (XSH && XSH.col === col) return XSH.p;
  const c = document.createElement("canvas"), dpr = window.devicePixelRatio || 1, n = Math.round(6 * dpr); c.width = c.height = n;
  const x = c.getContext("2d"); x.strokeStyle = col; x.globalAlpha = .7; x.lineWidth = 1.2 * dpr;
  x.beginPath(); for (const o of [-n, 0, n]) { x.moveTo(o, n); x.lineTo(o + n, 0); } x.stroke();
  const p = g.createPattern(c, "repeat"); p.setTransform && p.setTransform(new DOMMatrix([1 / dpr, 0, 0, 1 / dpr, 0, 0]));
  XSH = { col, p }; return p;
}
// the weather at the ground (low_fields in gtg_route.py): words for the tap card, colour, legend key
const GND = [null, ["Rain", "#3b82f6", "rain"], ["Heavy rain", "#1d4ed8", "rain"], ["Snow", "#a5b4fc", "snow"], ["Freezing rain", "#ec4899", "frz"], ["Thunderstorms", "#8b5cf6", "ts"]];
// small drawn icons (no fonts, so they look the same on every phone): a snowflake, and the ground weather
function xsFlake(g, x, y, s, col) {
  g.save(); g.strokeStyle = css("--card"); g.lineCap = "round";
  for (const [lw, c] of [[3.2, null], [1.4, col]]) {
    g.lineWidth = lw; if (c) g.strokeStyle = c; g.beginPath();
    for (let k = 0; k < 3; k++) { const a = k * Math.PI / 3; g.moveTo(x - s * Math.cos(a), y - s * Math.sin(a)); g.lineTo(x + s * Math.cos(a), y + s * Math.sin(a)); }
    g.stroke();
  }
  g.restore();
}
function xsWxIcon(g, c, x, y) {
  const col = c === 3 && !darkNow() ? "#4f46e5" : GND[c][1], card = css("--card");
  g.save(); g.lineJoin = "round"; g.lineCap = "round";
  const drop = (dx, sz) => { g.beginPath(); g.moveTo(x + dx, y - sz * 1.3); g.bezierCurveTo(x + dx + sz, y - sz * .2, x + dx + sz, y + sz, x + dx, y + sz); g.bezierCurveTo(x + dx - sz, y + sz, x + dx - sz, y - sz * .2, x + dx, y - sz * 1.3); g.closePath();
    g.lineWidth = 2; g.strokeStyle = card; g.stroke(); g.fillStyle = col; g.fill(); };
  if (c === 1 || c === 4) drop(0, 3.6);
  else if (c === 2) { drop(-3.5, 3.2); drop(3.5, 3.2); }
  else if (c === 3) xsFlake(g, x, y, 4.2, col);
  else if (c === 5) { g.beginPath(); g.moveTo(x + 1.5, y - 6); g.lineTo(x - 3, y + 1); g.lineTo(x, y + 1); g.lineTo(x - 1.5, y + 6); g.lineTo(x + 3.5, y - 1.5); g.lineTo(x + .5, y - 1.5); g.closePath();
    g.lineWidth = 2; g.strokeStyle = card; g.stroke(); g.fillStyle = col; g.fill(); }
  g.restore();
}
// The turbulence on the chart as one smooth picture (before 23 Dec a bar per 5-minute route point, which looked like blocks,
// most of all in the stretched climb and descent). The forecast's values at the route points and levels are joined by curves
// that pass through every value and never go past it (xsCurve), so a patch is no larger or stronger than the forecast says.
// Worked out once per flight, size and colours, at one sample per screen point across and one per two up. Zoomed in (A.z times) the
// rounding is as wide on the chart as on the whole one, not on the screen, so a patch has the same shape at every zoom.
// A.crop: the samples to draw (first and last across, then up and down); those round them are only there for the rounding.
function xsCurve(x, v) {                    // slopes at the points of a curve through them that doesn't overshoot
  const n = x.length, d = new Float64Array(n), s = i => (v[i + 1] - v[i]) / (x[i + 1] - x[i] || 1);
  for (let i = 1; i < n - 1; i++) { const a = s(i - 1), b = s(i); d[i] = a * b > 0 ? 2 * a * b / (a + b) : 0; }
  return d;
}
const xsOn = (a, b, da, db, h, w) => { const u = w * w, c = u * w; return a * (2 * c - 3 * u + 1) + b * (3 * u - 2 * c) + h * (da * (c - 2 * u + w) + db * (c - u)); };
let XSF = null, XSZ = null;                // the whole chart, and the part in view at the zoom it was made for
function xsField(W, A, was) {
  W = Math.round(W);
  const P = D.points, L = D.levels_fl, H = Math.round((A.pb - A.t) / 2), T = D.thresholds, maybe = ov("maybe"), lut = edrLut(), zm = A.z || 1, [cx0, cx1, cy0, cy1] = A.crop || [0, W, 0, H], key = [W, H, D.duration_min, maybe, lut.key, A.f0, A.f1, A.T(0), A.T(W)].join();
  if (was && was.P === P && was.key === key) return was;
  const n = P.length, fl = r => A.f1 - (r + .5) / H * (A.f1 - A.f0), B = Array.from({ length: H }, (_, r) => bracket(L, fl(r)));
  const V = new Float32Array(n * H).fill(NaN), Q = new Float32Array(n * H), M = maybe ? new Float32Array(n * H) : null, X = P.map(p => A.X(p.t));
  P.forEach((p, i) => {                     // each route point's own column, between the levels
    const x = [], v = []; L.forEach((f, j) => { const e = p.edr && p.edr[j]; if (e != null) { x.push(f); v.push(e > 0 ? e : CALM); } }); if (!x.length) return;
    const d = xsCurve(x, v), own = x.length === L.length;
    for (let r = 0; r < H; r++) {
      const z = fl(r), [a, b, w] = own ? B[r] : bracket(x, z); V[i * H + r] = a === b ? v[a] : xsOn(v[a], v[b], d[a], d[b], x[b] - x[a], w);
      const [j0, j1, wj] = B[r]; Q[i * H + r] = p.pc ? p.pc[j0] * (1 - wj) + p.pc[j1] * wj : 9;
      if (M) { let m = 0; if (p.hi) for (const y of [z - 20, z, z + 20]) m = Math.max(m, edrFl(p.hi, y) || 0); M[i * H + r] = Math.max(m, p.pc && Q[i * H + r] >= .5 ? [0, T.light, T.moderate, T.severe][Math.min(3, Math.round(Q[i * H + r]))] : 0); }
    }
  });
  const dT = new Float32Array(n * H), t = P.map(p => p.t), row = new Float64Array(n);
  for (let r = 0; r < H; r++) { for (let i = 0; i < n; i++) row[i] = V[i * H + r]; const d = xsCurve(t, row); for (let i = 0; i < n; i++) dT[i * H + r] = d[i] || 0; }
  // the same on every screen point (a column of H values per x), and which columns have no forecast
  const F = new Float32Array(W * H), G = new Float32Array(W * H), U = M && new Float32Array(W * H), none = [], bad = new Uint8Array(W); let k = 0, any = false;
  for (let x = 0; x < W; x++) {
    const m = Math.max(0, Math.min(P[n - 1].t, A.T(x + .5))); while (k < n - 2 && t[k + 1] <= m) k++;
    const a = k * H, k1 = Math.min(n - 1, k + 1), b = k1 * H, h = t[k1] - t[k], w = h ? Math.min(1, (m - t[k]) / h) : 0, na = V[a] !== V[a], nb = V[b] !== V[b], o = x * H;
    if (w < .5 ? na : nb) { bad[x] = 1; const u = none[none.length - 1]; if (u && u[1] === x) u[1]++; else none.push([x, x + 1]); if (x) { F.copyWithin(o, o - H, o); G.copyWithin(o, o - H, o); } continue; }
    const near = []; for (const i of [k - 1, k, k + 1, k + 2]) if (i >= 0 && i < n && V[i * H] === V[i * H] && Math.abs(X[i] - x - .5) <= 1.5 * zm) near.push([i * H, Math.abs(X[i] - x - .5) <= zm]);   // a short patch still gets two or three points of width
    for (let r = 0; r < H; r++) {
      let v = na ? V[b + r] : nb ? V[a + r] : xsOn(V[a + r], V[b + r], dT[a + r], dT[b + r], h, w); for (const [i, one] of near) { const u = V[i + r]; if (u > v && (one || u >= T.moderate)) v = u; }
      F[o + r] = v; G[o + r] = Q[a + r] * (1 - w) + Q[b + r] * w; if (U) U[o + r] = M[a + r] * (1 - w) + M[b + r] * w;
    }
    if (!any) { any = true; for (let y = 0; y < x; y++) { F.copyWithin(y * H, o, o + H); G.copyWithin(y * H, o, o + H); } }
  }
  // rounded off over a few screen points, since the maps' own cells (40 km, 0.02 steps) are as wide as that; a patch too small to
  // survive it keeps its own shape
  const soft = (a, r, q) => xsBlur(a, W, H, ((2 * r + 1) * zm - 1) / 2, ((2 * q + 1) * zm - 1) / 2), S2 = soft(soft(F, 3, 1), 3, 2), G2 = soft(G, 3, 2), U2 = U && soft(soft(U, 4, 2), 4, 2), K = new Uint8Array(W * H), K2 = new Uint8Array(W * H);
  const lev = v => v < T.light ? 0 : v < T.moderate ? 1 : v < T.severe ? 2 : 3, N = K.length, near6 = (a, b, step, len, z) => {   // the roughest within z samples either way
    for (let o = 0; o < N; o += step === 1 ? H : 1) { if (step > 1 && o >= H) break;
      for (let c = 1; c < 4; c++) for (const [i0, by] of [[0, 1], [len - 1, -1]]) for (let q = 0, i = i0, last = -1e9; q < len; q++, i += by) { const n = o + i * step; if (a[n] >= c) last = q; if (q - last <= z && b[n] < c) b[n] = c; } } };
  let some = false; for (let i = 0; i < N; i++) if ((K[i] = lev(S2[i])) || F[i] >= T.light) some = true;
  if (some) { const K1 = new Uint8Array(N); near6(K, K1, H, W, Math.round(6 * zm)); near6(K1, K2, 1, H, Math.round(3 * zm)); for (let i = 0; i < N; i++) if (F[i] >= T.light && lev(F[i]) > K2[i]) S2[i] = F[i]; }
  // drawn two samples per screen point, in the flat map's and globe's own colours (edrLut) as they look on the land there, up to a
  // clean edge; light stripes where the forecast before this one had it smoother, paler past the last map and for WTD's estimate
  const OW = 2 * (cx1 - cx0), OH = 4 * (cy1 - cy0), c = document.createElement("canvas"); c.width = OW; c.height = OH;
  const g = c.getContext("2d"), im = g.createImageData(OW, OH), d = im.data, C = [0, 1, 2, 3].map(q => rgbOf(catColor(q))), ink = rgbOf(css("--ink")), TT = [0, T.light, T.moderate, T.severe], TI = [0, T.light, T.moderate, T.severe, 2.55].map(v => Math.round(v * 100));
  const alpha = a => (a[1] >>> 24) / 255, sure = alpha(lut.sure), faint = alpha(lut.est), hal = alpha(lut.halo), land = rgbOf(css("--land")), full = lut.rgb.map(a => a.map((v, n) => land[n] + (v - land[n]) * sure));
  const shade = (pal, v, q) => { const f = Math.max(TI[q], Math.min(TI[q + 1] - 1, v * 100)), i = Math.floor(f), a = pal[i], b = pal[Math.min(255, i + 1)], w = f - i; return w ? [a[0] + (b[0] - a[0]) * w, a[1] + (b[1] - a[1]) * w, a[2] + (b[2] - a[2]) * w] : a; };   // a value's colour, kept inside category q; between the maps' steps blended, or they show as rings
  const xp = P.find(p => p.xt), xt = xp ? xp.t : null, sx = (A.sx || 0) + (A.sy || 0), estR = D.est_below_fl ? (A.f1 - D.est_below_fl) / (A.f1 - A.f0) * H : Infinity;   // from that row down it is WTD's estimate
  for (let X3 = 0; X3 < OW; X3++) {
    const X2 = X3 + 2 * cx0, x = X2 >> 1; if (bad[x]) continue; const past = xt != null && A.T(x + .5) >= xt;
    const fx = Math.max(0, Math.min(W - 1, X2 / 2 - .25)), x0 = Math.min(W - 2, Math.floor(fx)), u = fx - x0, i0 = x0 * H, i1 = i0 + H;
    for (let Y3 = 0; Y3 < OH; Y3++) {
      const Y2 = Y3 + 4 * cy0, fy = Math.max(0, Math.min(H - 1, Y2 / 4 - .375)), y0 = Math.min(H - 2, Math.floor(fy)), w = fy - y0, a = S2[i0 + y0], b = S2[i1 + y0], a1 = S2[i0 + y0 + 1], b1 = S2[i1 + y0 + 1];
      const near = i0 + y0 + (u > .5 ? H : 0) + (w > .5 ? 1 : 0), m = U2 ? lev(U2[near]) : 0; if (!m && a < T.light && b < T.light && a1 < T.light && b1 < T.light) continue;
      const v = (a * (1 - u) + b * u) * (1 - w) + (a1 * (1 - u) + b1 * u) * w, o = (Y3 * OW + X3) * 4;
      const dx = ((b - a) * (1 - w) + (b1 - a1) * w) / 2, dy = ((a1 - a) * (1 - u) + (b1 - b) * u) / 4, sl = Math.max(1e-5, Math.hypot(dx, dy)), on = q => Math.max(0, Math.min(1, .5 + (v - TT[q]) / sl));   // how much of the sample is past the threshold
      const k = on(1), top = Math.max(1, lev(v)), less = top - G2[near] >= .5, pale = past || less && fy >= estR, pal = pale ? lut.rgb : full; let col = shade(pal, v, 1);
      for (let q = 2; q < 4; q++) { const z = on(q); if (z > 0) { const w = shade(pal, v, q); col = [0, 1, 2].map(n => col[n] + (w[n] - col[n]) * z); } }
      if (v >= T.severe && (v - T.severe) / sl < 2) col = ink;   // severe has an edge too, so it isn't told by colour alone
      if (less && !past && fy < estR) {        // less sure: light stripes, 10 points apart, fixed to the chart
        const p = 10, e = Math.abs(((sx + X2 / 2 + Y2 / 2) % p) - p / 2) * Math.SQRT1_2, s = Math.max(0, Math.min(1, (p * STRIPE.w / 2 * Math.SQRT1_2 - e) * 2 + .5)) * STRIPE.a; if (s) col = col.map(c => c + (255 - c) * s); }
      const al = k * (pale ? faint : 1); if (al < hal && m) { col = C[m]; }
      d[o] = col[0]; d[o + 1] = col[1]; d[o + 2] = col[2]; d[o + 3] = 255 * Math.max(al, m ? hal : 0);
    }
  }
  g.putImageData(im, 0, 0); return { P, key, c, none: none.map(([a, b]) => [Math.max(a, cx0) - cx0, Math.min(b, cx1) - cx0]).filter(([a, b]) => b > a) };
}
// The turbulence on the chart. Zoomed in, the part in view and some way round it is worked out again at that zoom, a moment
// after the fingers have left it; until then the pictures there are stand in, stretched.
function xsPaint(g, W, A, hatch) {
  const { t, pb, f0, f1, z, e0, y0 } = A, h = pb - t, X1 = m => (A.X(m) - e0) / z, T1 = x => A.T(e0 + x * z); let none = false;
  XSF = xsField(W, { X: X1, T: T1, t, pb, f0, f1 }, XSF);
  const put = (F, x, y, w, hh, k) => { g.drawImage(F.c, x, y, w, hh); g.fillStyle = hatch; for (const [a, b] of F.none) { none = true; g.fillRect(x + a * k, y, (b - a) * k, hh); } };
  g.imageSmoothingEnabled = true; g.imageSmoothingQuality = "high";
  if (z === 1) { XSZ = null; put(XSF, 0, t, W, h, 1); return none; }
  const vx = -e0, vy = -y0, U = W * z, V = h * z, out = m => !XSZ || XSZ.z !== z || XSZ.F.P !== XSF.P || XSZ.base !== XSF.key || XSZ.u0 > Math.max(0, vx - m * W) || XSZ.u1 < Math.min(U, vx + W + m * W) - 1 || XSZ.v0 > Math.max(0, vy - m * h) || XSZ.v1 < Math.min(V, vy + h + m * h) - 1;
  if (out(.12)) {
    const still = performance.now() - XV.at; clearTimeout(XV.timer);
    if (!XV.down.size && still < 140) XV.timer = setTimeout(xsSoon, 150 - still);
    else if (!XV.down.size) {
      const u0 = Math.max(0, Math.floor(vx - W * .4)), u1 = Math.min(Math.ceil(U), Math.ceil(vx + W * 1.4)), v0 = Math.max(0, Math.floor((vy - h * .3) / 2) * 2), v1 = v0 + Math.ceil((Math.min(V, vy + h * 1.3) - v0) / 2) * 2, fl = v => f1 - v / V * (f1 - f0);
      const m = Math.ceil(7 * z), a0 = Math.max(0, u0 - 2 * m), a1 = Math.min(Math.ceil(U), u1 + 2 * m), b0 = Math.max(0, v0 - 2 * m), b1 = v1 >= V ? v1 : v1 + 2 * m;   // as far as the rounding reaches
      XSZ = { z, base: XSF.key, u0, u1, v0, v1, F: xsField(a1 - a0, { X: m => X1(m) * z - a0, T: x => T1((x + a0) / z), t: 0, pb: b1 - b0, f0: fl(b1), f1: fl(b0), sx: a0, sy: b0, z, crop: [u0 - a0, u1 - a0, (v0 - b0) / 2, (v1 - b0) / 2] }) };
    }
  }
  const Q = XSZ && XSZ.F.P === XSF.P && XSZ.base === XSF.key ? XSZ : null, k = Q && z / Q.z, r = Q && [e0 + Q.u0 * k, t + y0 + Q.v0 * k, (Q.u1 - Q.u0) * k, (Q.v1 - Q.v0) * k];
  if (out(0)) { g.save(); g.beginPath(); g.rect(0, t, W, h); if (r) g.rect(...r); g.clip("evenodd"); put(XSF, e0, t + y0, U, V, z); g.restore(); }
  if (r) put(Q.F, ...r, k);
  return none;
}
function xsBlur(a, W, H, r, q) {            // the mean of 2r + 1 values along, then 2q + 1 up and down (columns of H); with r or q not whole, the ends count in part
  const run = (a, n, m, s, e, r) => {       // n lines, e apart, of m values, s apart
    const b = new Float32Array(a.length), R = Math.floor(r + 1e-6), f = Math.max(0, r - R), k = 1 / (2 * r + 1), cl = v => v < 0 ? 0 : v >= m ? m - 1 : v;
    for (let j = 0; j < n; j++) { const o = j * e; let t = 0; for (let i = -R; i <= R; i++) t += a[o + cl(i) * s];
      for (let i = 0; i < m; i++) { const u = a[o + cl(i + R + 1) * s]; b[o + i * s] = (t + (f && f * (u + a[o + cl(i - R - 1) * s]))) * k; t += u - a[o + cl(i - R) * s]; } }
    return b; };
  return run(run(a, H, W, H, 1, r), W, H, 1, H, q);
}
const LG = {};                              // what the chart shows that needs a key
function legendSync(st) {                  // the second key: only what the screen you are on shows
  const chart = $("xs").clientHeight > 0, stage = SHEET !== "prof";
  for (const [id, k] of [["lgStorm", "storm"], ["lgNone", "none"], ["lgCloud", "cloud"], ["lgIce", "ice"]]) setProp($(id), "hidden", !(chart && LG[k]));
  { const u = usualOn() && !allTab(), a = $("lgMod"), b = $("lgLight"), n = (w, x) => `${innerWidth < 480 ? "" : w + " "}≥1 in ${Math.round(100 / x)}`; setProp($("lgSev"), "hidden", u); $("lgSev").parentNode.classList.toggle("often", u); setProp(a, "textContent", u ? n("Mod", USUAL.moderate) : "Mod"); setProp(b, "textContent", u ? n("Light", USUAL.light) : "Light"); }
  setProp($("lgJet"), "hidden", !(stage && !cut3() && WN && LAYER && ov("jet") && layerLevel(st) >= JET_FL && !(usualOn() && !allTab())));
}
function drawSection(st) {
  { const k = D.from.code + D.to.code + D.dep_utc.slice(0, 10); if (XV.k !== k) Object.assign(XV, { k, z: 1, x: 0, y: 0 }); setProp($("xsFit"), "hidden", XV.z === 1); }
  const [g, W, H] = sizeCanvas($("xs")), P = D.points, L = D.levels_fl, dur = D.duration_min;
  const ink = css("--ink"), sub = css("--sub"), line = css("--line"), A = xsAxes(W, H), { l, r, t, b, wx, pb, f0, f1, X, Y, T: Tx, z, e0, e1 } = A;
  const z2 = 2 ** Math.floor(Math.log2(z) + 1e-6), clip = () => { g.save(); if (z > 1) { g.beginPath(); g.rect(0, t, W, pb - t); g.clip(); } };   // z2: icons on a grid halve its squares at each doubling, so zooming only adds
  const xa = i => i ? X((P[i - 1].t + P[i].t) / 2) : e0, xb = i => i < P.length - 1 ? X((P[i].t + P[i + 1].t) / 2) : e1;   // a point's column; the first and last reach the edges
  g.clearRect(0, 0, W, H); clip();
  // cloud and icing below the official maps, under the turbulence: soft shapes, read between the wx levels every
  // 250 ft into a small picture (a column per route point) that is drawn stretched and smoothed
  const WL = D.wx_levels_fl, seen = { cloud: false, ice: false, storm: false, gnd: new Set() }, ICE = [], PB = D.base || P;   // the cloud picture: a column per plain route point (evenly spaced)
  let iceTop = 0;
  if (WL && ov("cloud") && PB.some(p => p.wx)) {
    const top = WL[WL.length - 1] + 15, nr = Math.ceil(top / 2.5), dark = darkNow();
    const c = document.createElement("canvas"); c.width = PB.length; c.height = nr;
    const x = c.getContext("2d"), im = x.createImageData(PB.length, nr), d = im.data;
    const cl = dark ? [226, 232, 240, 85] : [100, 116, 139, 85], ic = dark ? [186, 230, 253, 95] : [71, 85, 105, 95];
    for (let i = 0; i < PB.length; i++) {
      const w = PB[i].wx; ICE.push(null); if (!w) continue; const col = new Float32Array(nr);
      for (let r = 0; r < nr; r++) {
        const f = top - (r + .5) * 2.5, [j0, j1, wj] = bracket(WL, f);
        const a = w[j0] > 0 ? 1 : 0, b = w[j1] > 0 ? 1 : 0, cv = f > WL[WL.length - 1] ? a * Math.max(0, 1 - (f - WL[WL.length - 1]) / 15) : a + (b - a) * wj;
        const ia = w[j0] === 2 ? 1 : 0, ib = w[j1] === 2 ? 1 : 0, iv = f > WL[WL.length - 1] ? ia * Math.max(0, 1 - (f - WL[WL.length - 1]) / 15) : ia + (ib - ia) * wj;
        const k = (r * PB.length + i) * 4, s = iv > 0 ? ic : cl, v = Math.max(cv, iv);
        if (v > 0) { d[k] = s[0]; d[k + 1] = s[1]; d[k + 2] = s[2]; d[k + 3] = Math.round(s[3] * Math.min(1, v * 1.4)); seen.cloud = true; }
        col[r] = iv; if (iv > .5) seen.ice = true;
      }
      ICE[i] = col;
    }
    { const n = PB.length, al = new Float32Array(n); for (let r = 0; r < nr; r++) { for (let i = 0; i < n; i++) al[i] = d[(r * n + i) * 4 + 3];
      for (let i = 0; i < n; i++) { const k = (r * n + i) * 4, a = al[Math.max(0, i - 1)], b = al[Math.min(n - 1, i + 1)], v = (a + 2 * al[i] + b) / 4; if (v && !al[i]) { const s = a ? k - 4 : k + 4; d[k] = d[s] || cl[0]; d[k + 1] = d[s + 1] || cl[1]; d[k + 2] = d[s + 2] || cl[2]; } d[k + 3] = v; } } }   // softer along the route
    x.putImageData(im, 0, 0); iceTop = top;
    const e = tsEnds(dur), cuts = e ? [0, e[0], dur - e[1], dur] : [0, dur], cx = m => .5 + m / dur * (PB.length - 1);   // the scale is straight between these
    const q = document.createElement("canvas"), y0 = Y(top), hq = Math.max(1, Math.round(Y(0) - y0)); q.width = W; q.height = hq; const o = q.getContext("2d"); o.imageSmoothingQuality = "high";
    for (let i = 0; i < cuts.length - 1; i++) { const a = Math.round(X(cuts[i])); o.drawImage(c, cx(cuts[i]), 0, cx(cuts[i + 1]) - cx(cuts[i]), nr, a, 0, Math.round(X(cuts[i + 1])) - a, hq); }
    o.drawImage(c, 0, 0, 1, nr, e0, 0, l * z, hq); o.drawImage(c, PB.length - 1, 0, 1, nr, e1 - r * z, 0, r * z, hq);
    g.save(); g.beginPath(); g.rect(0, t, W, pb - t); g.clip(); g.filter = "blur(4px)";   // soft edges (left out where the browser can't)
    g.drawImage(q, 0, y0, W, Y(0) - y0); g.restore();
  }
  // storm clouds: a flat tower with a round head at each forecast top, fading out at its foot (its base isn't in the forecast), behind the turbulence so that keeps its colours
  for (let i = 0; i < P.length; i++) if (P[i].top >= 250) {
    let j = i; while (j < P.length - 1 && P[j + 1].top >= 250) j++;
    const pt = []; for (let q = i; q <= j; q++) pt.push([X(P[q].t), Y(Math.min(f1, P[q].top))]);
    const x0 = Math.min(xa(i), pt[0][0] - 4), x1 = Math.max(xb(j), pt[pt.length - 1][0] + 4), yt = Math.min(...pt.map(q => q[1])), low = Math.min(Y(f0), Math.max(...pt.map(q => q[1])) + (Y(0) - Y(110))), k = Math.min(7, (x1 - x0) / 2);
    const gr = g.createLinearGradient(0, yt, 0, low); gr.addColorStop(0, "rgba(139,92,246,.45)"); gr.addColorStop(.7, "rgba(139,92,246,.45)"); gr.addColorStop(1, "rgba(139,92,246,0)");
    g.beginPath(); g.moveTo(x0, low); g.lineTo(x0, pt[0][1] + k); g.quadraticCurveTo(x0, pt[0][1], Math.max(x0 + k, pt[0][0]), pt[0][1]);
    for (let q = 1; q < pt.length; q++) { const m = (pt[q - 1][0] + pt[q][0]) / 2; g.bezierCurveTo(m, pt[q - 1][1], m, pt[q][1], pt[q][0], pt[q][1]); }
    const e = pt[pt.length - 1][1]; g.lineTo(Math.max(pt[pt.length - 1][0], x1 - k), e); g.quadraticCurveTo(x1, e, x1, e + k); g.lineTo(x1, low); g.closePath(); g.fillStyle = gr; g.fill(); seen.storm = true; i = j;
  }
  const lowest = usualOn() && Y(USUAL.fl[0]), none = !!lowest | xsPaint(g, W, A, xsHatch(g, sub)); if (lowest) { g.fillStyle = xsHatch(g, sub); g.fillRect(0, lowest, W, Math.max(0, A.pb - lowest)); }   // no forecast for a time: hatched, not a colour
  g.globalAlpha = 1; LG.none = none;
  { const xs = P.find(p => p.xt);            // from here on: the last map carried forward
    if (xs) { const x = Math.round(X(xs.t)) + .5; g.save(); g.setLineDash([2, 3]); g.strokeStyle = sub; g.globalAlpha = .7; g.lineWidth = 1;
      g.beginPath(); g.moveTo(x, Y(f1)); g.lineTo(x, Y(f0)); g.stroke(); g.restore(); } }
  if (D.est_below_fl && D.est_below_fl > f0) {   // below this line: WTD's estimate, not the official forecast
    const y = Math.round(Y(D.est_below_fl)) + .5; g.save(); g.setLineDash([2, 3]); g.strokeStyle = sub; g.globalAlpha = .7; g.lineWidth = 1;
    g.beginPath(); g.moveTo(0, y); g.lineTo(W, y); g.stroke(); g.restore();
  }
  if (seen.ice) {                            // icing: snowflakes on a grid wherever the cloud is icy
    const nr = ICE.find(Boolean).length, dark = darkNow();
    const sy = 20 * z / z2, sx = 30 * z / z2, m0 = Math.max(0, Math.floor((-20 - Y(iceTop) - 8 * z) / sy)), n0 = Math.max(0, Math.floor((-40 - e0 - (l + 12) * z) / sx));   // the grid stays with the chart, whatever part shows
    for (let m = m0, y; (y = Y(iceTop) + 8 * z + m * sy) < Math.min(pb + 10, Y(f0) - 4); m++) for (let n = n0, xx; (xx = e0 + (l + 12) * z + n * sx) < Math.min(W + 10, e1 - r * z - 4); n++) {
      const tm = Tx(xx), i = bracket(PB, tm, "t")[0], col = ICE[Math.round(Math.min(PB.length - 1, i))];
      const ff = f0 + (Y(f0) - y) / (Y(f0) - Y(f1)) * (f1 - f0), rr = Math.floor((iceTop - ff) / 2.5);
      if (col && rr >= 0 && rr < nr && col[rr] > .5) xsFlake(g, xx + m % 2 * sx / 2, y, 3.2, dark ? "#7dd3fc" : "#0369a1");
    }
  }
  // storm-cloud strip
  const cbMax = Math.max(0, ...P.map(p => p.cb || 0)), cbScale = cbMax > 1.5 ? 100 : 1;
  if (cbMax > 0) {
    const gr = g.createLinearGradient(e0, 0, e1, 0); P.forEach(p => { const v = (p.cb || 0) / cbScale; gr.addColorStop(Math.max(0, Math.min(1, (X(p.t) - e0) / (e1 - e0))), `rgba(139,92,246,${v > 0 ? Math.min(1, .25 + v) : 0})`); });
    g.fillStyle = gr; g.fillRect(0, 0, W, 7); seen.storm = true;
  }
  g.globalAlpha = 1;
  // axes
  g.font = "12px B612,system-ui,sans-serif"; g.fillStyle = sub; g.strokeStyle = line; g.lineWidth = 1;
  const fs = z === 1 ? 100 : [10, 20, 50, 100].find(f => Y(0) - Y(f) >= 60) || 100;   // a line every so many hundred feet
  for (let f = fs; f <= f1; f += fs) if (f > f0) { g.beginPath(); g.moveTo(0, Y(f)); g.lineTo(W, Y(f)); g.globalAlpha = .6; g.stroke(); g.globalAlpha = 1; }
  { const se = tsEnds(dur); if (se) { g.save(); g.setLineDash([2, 4]); g.strokeStyle = sub; g.globalAlpha = .25; g.lineWidth = 1;   // climb and descent are stretched to 20% each
    for (const m of [se[0], dur - se[1]]) { const x = Math.round(X(m)) + .5; g.beginPath(); g.moveTo(x, t); g.lineTo(x, pb); g.stroke(); } g.restore(); } }
  g.restore(); g.font = "12px B612,system-ui,sans-serif"; g.fillStyle = sub; g.textAlign = "center"; g.textBaseline = "top";
  { const end = X(dur), had = [X(0) + 8, end + 14]; g.textAlign = "left"; g.fillText("0", X(0), H - b + 4); g.textAlign = "center";   // hours, where there is room
    for (let h = 1; h * 60 < dur; h++) { const x = X(h * 60); if (x > end - 8 || !hourFits(h, dur, 30, (a, b) => Math.abs(X(a) - X(b)))) continue; g.fillText(`+${h}h`, x, H - b + 4); had.push(x); }
    if (z > 1) for (const q of [30, 10, 5]) for (let m = q; m < dur; m += q) {   // and parts of an hour between them as they come apart
      const x = X(m); if (had.some(o => Math.abs(o - x) < 52)) continue; had.push(x); if (x > -40 && x < W + 40) g.fillText(m < 60 ? `+${m}m` : `+${m / 60 | 0}h${String(m % 60).padStart(2, "0")}`, x, H - b + 4); } }
  // the tropopause (dotted) and night (dark strip under the chart)
  for (let i = 0; i < P.length; i++) {
    const x0 = xa(i), x1 = xb(i);
    if (!sunUp(P[i], tOf(st, P[i].t))) { g.fillStyle = ink; g.globalAlpha = .55; g.fillRect(x0, pb, x1 - x0 + .6, 3); g.globalAlpha = 1; }
  }
  clip();
  if (P.some(p => p.trop != null && p.trop < f1)) {
    g.setLineDash([1, 4]); g.strokeStyle = sub; g.lineWidth = 2; g.beginPath(); let pen = false;
    P.forEach(p => { if (p.trop == null || p.trop >= f1) { pen = false; return; } const y = Y(Math.max(f0, p.trop)); pen ? g.lineTo(X(p.t), y) : g.moveTo(X(p.t), y); pen = true; });
    g.stroke(); g.setLineDash([]);
    const q = P.filter(p => p.trop != null && p.trop < f1), tx = "Tropopause", far = p => { const x = X(p.t); let d = x - e0 < 84 || x > e1 - 40 ? 0 : 99; for (const o of P) if (Math.abs(X(o.t) - x) < 44) d = Math.min(d, Math.abs(Y(altFl(o.t)) - Y(p.trop) + 9)); return d; };   // the name goes where the path isn't
    let m = q[q.length >> 1], md = far(m); if (md < 16) for (const p of q) { const d = far(p); if (d > md + 1) { m = p; md = d; } } g.save(); g.font = "10px B612,system-ui,sans-serif"; g.textAlign = "center"; g.textBaseline = "bottom"; g.lineWidth = 3; g.lineJoin = "round"; g.strokeStyle = css("--bg"); g.fillStyle = sub;
    const hw = g.measureText(tx).width / 2 + 2, x = Math.max(l + hw + (z > 1 ? 26 : 0), Math.min(W - r - hw, X(m.t))), [i0, i1, wi] = z > 1 ? bracket(q, Tx(x), "t") : [0, 0, 0], y = z > 1 ? Y(q[i0].trop * (1 - wi) + q[i1].trop * wi) - 3 : Math.max(t + 11, Y(m.trop) - 3);   // zoomed in it slides along the line, so it stays in view
    g.strokeText(tx, x, y); g.fillText(tx, x, y); g.restore();
  }
  { // where the tropopause is above the chart's top: small up-arrows along the top edge, with its height once per stretch
    const runs = []; let cur = null;
    P.forEach(p => { if (p.trop != null && p.trop >= f1) { if (!cur) runs.push(cur = { a: p.t, b: p.t, hi: p.trop }); cur.b = p.t; cur.hi = Math.max(cur.hi, p.trop); } else cur = null; });
    const yt = Y(f1);
    g.save(); g.strokeStyle = sub; g.fillStyle = sub; g.lineWidth = 1.5; g.lineJoin = "round"; g.font = "10px B612,system-ui,sans-serif"; g.textAlign = "center"; g.textBaseline = "top";
    for (const u of runs) {
      const xa = X(u.a), xb = X(u.b), w = xb - xa, n = Math.max(1, Math.floor(w / 36));
      for (let k = 0; k < n; k++) { const x = n === 1 ? (xa + xb) / 2 : xa + 8 + (w - 16) * k / (n - 1); g.beginPath(); g.moveTo(x - 4, yt + 8); g.lineTo(x, yt + 4); g.lineTo(x + 4, yt + 8); g.stroke(); }
      if (w >= 60) { const t = Math.round(u.hi / 10) + "k", x = (xa + xb) / 2 + (n % 2 ? 18 : 0); g.lineWidth = 3; g.strokeStyle = css("--bg"); g.strokeText(t, x, yt + 3); g.fillText(t, x, yt + 3); g.strokeStyle = sub; g.lineWidth = 1.5; }
    }
    g.restore();
  }
  g.restore();
  // the ground along the route, in a strip of its own under the chart, stretched to fill it (the forecast starts
  // far above most ground, so at the chart's scale it would be a hairline)
  { const G = ov("terrain") ? groundAlong() : null, y0 = pb + 5, y1 = y0 + wx, y2 = H - b - 1;
    g.strokeStyle = line; g.beginPath(); g.moveTo(0, y2 + .5); g.lineTo(W, y2 + .5); g.stroke();
    if (G && G.max > 0) {
      const top = Math.max(1500, G.max), gy = m => y2 - m / top * (y2 - y1), n = G.h.length, dark = darkNow();
      g.beginPath(); g.moveTo(e0, y2); g.lineTo(e0, gy(G.h[0])); for (let i = 0; i < n; i++) g.lineTo(X(i / (n - 1) * dur), gy(G.h[i])); g.lineTo(e1, gy(G.h[n - 1])); g.lineTo(e1, y2); g.closePath();
      g.fillStyle = dark ? "#9c8462" : "#a08058"; g.globalAlpha = .85; g.fill(); g.globalAlpha = 1;
      const im = G.im, xm = X(im / (n - 1) * dur), lab = (Math.round(G.max * 3.28084 / 100) * 100).toLocaleString() + " ft";
      g.font = "11px B612,system-ui,sans-serif"; g.fillStyle = sub; g.textBaseline = "middle";
      g.textAlign = xm > e1 - r * z - 70 ? "right" : "left"; const lx = xm + (xm > e1 - r * z - 70 ? -6 : 6), ly = y1 + 4;
      g.lineJoin = "round"; g.lineWidth = 3; g.strokeStyle = css("--bg"); g.strokeText(lab, lx, ly); g.fillText(lab, lx, ly); g.lineWidth = 1;
    }

    // the weather at the ground: a row of its own above the ground (it covered the height written there), with an icon every 20 px where it applies
    if (WL) {
      const at = xx => { const i = bracket(P, Tx(xx), "t")[0], w = P[Math.round(i)].wx; return w ? w[WL.length] : 0; };
      const band = {};
      for (let i = 0; i < P.length; i++) {
        const c = P[i].wx ? P[i].wx[WL.length] : 0; if (!c || !GND[c]) continue;
        let j = i; while (j < P.length - 1 && P[j + 1].wx && P[j + 1].wx[WL.length] === c) j++;
        const x0 = Math.round(xa(i)), w = Math.max(2, Math.round(xb(j)) - x0 - 1), q = band[c] = band[c] || new Path2D(); q.roundRect ? q.roundRect(x0, y0, w, 14, 4) : q.rect(x0, y0, w, 14); seen.gnd.add(GND[c][2]); i = j;
      }
      g.globalAlpha = .3; for (const c in band) { g.fillStyle = GND[c][1]; g.fill(band[c]); } g.globalAlpha = 1;
      for (let n = Math.max(0, Math.floor((-20 - e0 - (l + 8) * z) / (20 * z / z2))), xx; (xx = e0 + (l + 8) * z + n * 20 * z / z2) < Math.min(W + 10, e1 - r * z - 4); n++) { const c = at(xx); if (c && GND[c]) xsWxIcon(g, c, xx, y0 + 7); }
    }
  }
  Object.assign(LG, { storm: seen.storm, cloud: seen.cloud, ice: seen.ice });
  clip();
  // official warnings: a dashed box over the time and heights they cover, with their name
  const named = [];
  for (const h of R && R.world && SG ? sigOnRoute(st).filter(h => tOf(st, h.t0) <= h.s.to * 1000) : []) {
    const x0 = X(h.t0), w = Math.max(6, X(h.t1) - x0), y0 = Y(Math.min(f1, h.s.top == null ? f1 : h.s.top / 100)) + 1, y1 = Y(Math.max(f0, (h.s.base || 0) / 100)) - 1, [name, col0] = HAZ[h.s.hazard], col = darkNow() ? (h.s.hazard === "TURB" ? "#ff6b6b" : h.s.hazard === "TS" ? "#c4b5fd" : col0) : col0; if (x0 + w < 0 || x0 > W) continue;
    g.save(); g.fillStyle = col; g.strokeStyle = col; g.globalAlpha = .1; g.fillRect(x0, y0, w, y1 - y0); g.globalAlpha = 1; g.lineWidth = 1.5; g.setLineDash([5, 4]); g.strokeRect(x0, y0, w, y1 - y0); g.setLineDash([]);
    g.font = "600 11px B612,system-ui,sans-serif"; g.textAlign = "left"; g.textBaseline = "top"; const tw = g.measureText(name).width, at = Math.max(l + 26, Math.min(W - r - tw, x0 + 5)), tx = z > 1 ? Math.min(at, Math.max(x0 + 5, x0 + w - tw - 5)) : at; let ty = z > 1 ? Math.max(y0, Math.min(t + 6, y1 - 20)) + 5 : y0 + 5;
    // two that meet: the same kind is named once, another kind goes on the next line. Zoomed in a name slides along its box, so there the whole box counts
    const a = z > 1 ? x0 : tx, q = { name, a, b: Math.max(a + tw + 5, z > 1 ? x0 + w : 0) }, met = named.filter(n => n.a < q.b && n.b > q.a); let same = false;
    for (let k = 0; k <= met.length; k++) for (const n of met) if (Math.abs(n.ty - ty) < 13) { if (n.name === name && Math.abs(n.a - a) < tw + 5) same = true; else ty = n.ty + 13; }
    if (!same) { named.push({ ...q, ty }); g.lineWidth = 4; g.lineJoin = "round"; g.strokeStyle = css("--bg"); g.strokeText(name, tx, ty); g.fillText(name, tx, ty); } g.restore();
  }
  // planned profile
  g.lineJoin = "round"; g.beginPath();
  flyPts().forEach((p, i) => { const y = Y(Math.max(f0, altFl(p.t))); i ? g.lineTo(X(p.t), y) : g.moveTo(X(p.t), y); });
  g.strokeStyle = css("--bg"); g.globalAlpha = .55; g.lineWidth = 4.5; g.stroke(); g.globalAlpha = 1;   // clear of the colours under it
  g.setLineDash([6, 4]); g.strokeStyle = ink; g.lineWidth = 2; g.stroke(); g.setLineDash([]);
  // where each rough spell in the cruise may really be: a bar on the path past both its ends by the give or take there (offBy), so longer the further ahead
  if (R && R.world && R.runs && st.t < dur) {
    let c0 = R.climb_min || 25, c1 = dur - (R.descent_min || 30); const h = m => futureFl(st, m); while (c0 < 60 && h(c0 + 5) - h(c0) > 10) c0 += 5; while (c1 > dur - 60 && h(c1 - 5) - h(c1) > 10) c1 -= 5;
    const from = Math.max(c0, st.t), Q = roughSpells(m => m < from - 5 || m > c1 ? 0 : cat(edrAt(m, futureFl(st, m))), dur).map(([a, b]) => [Math.max(c0, a - offBy(st, a)), Math.min(c1, b + offBy(st, b)), offBy(st, (a + b) / 2)]);
    const J = []; for (const q of Q) { const l = J[J.length - 1]; if (l && q[0] <= l[1]) { l[1] = Math.max(l[1], q[1]); l[2] = Math.max(l[2], q[2]); } else J.push(q); }   // two that may touch are one bar
    const y = m => Y(Math.max(f0, futureFl(st, m))), bar = () => { g.beginPath(); for (const [a, b] of J) { const n = Math.max(1, Math.ceil((b - a) / 5)); for (let i = 0; i <= n; i++) { const m = a + (b - a) * i / n; i ? g.lineTo(X(m), y(m)) : g.moveTo(X(m), y(m)); } for (const m of [a, b]) { g.moveTo(X(m), y(m) - 6); g.lineTo(X(m), y(m) + 6); } } g.stroke(); };
    g.save(); g.lineCap = "round"; g.strokeStyle = css("--bg"); g.globalAlpha = .55; g.lineWidth = 5; bar(); g.globalAlpha = 1; g.strokeStyle = ink; g.lineWidth = 2; bar();
    g.font = "11px B612,system-ui,sans-serif"; g.textAlign = "center"; g.textBaseline = "bottom"; g.lineWidth = 3.5; g.strokeStyle = css("--bg"); g.fillStyle = ink;
    let last = -1e9; for (const [a, b, e] of J) { const m = (a + b) / 2, x = X(m); if (x - last < 56) continue; last = x; const s = `±${e} min`; g.strokeText(s, x, y(m) - 8); g.fillText(s, x, y(m) - 8); }
    g.restore();
  }
  // altitudes, on top of the shading at the left edge
  g.save(); g.font = "12px B612,system-ui,sans-serif"; g.textAlign = "left"; g.textBaseline = "middle"; g.lineWidth = 3.5; g.lineJoin = "round"; g.strokeStyle = css("--bg"); g.fillStyle = ink;
  for (let f = fs; f <= f1 - 10; f += fs) if (f > f0 && (f % 200 === 0 || Y(0) - Y(100) > 13)) { g.strokeText(f / 10 + "k", l, Y(f)); g.fillText(f / 10 + "k", l, Y(f)); }
  g.restore(); g.restore();
  // you
  if (st.t >= 0 && st.t <= dur) {
    const x = X(st.t), y = Y(Math.max(f0, Math.min(f1, st.fl)));
    g.strokeStyle = css("--you"); g.lineWidth = 2; g.beginPath(); g.moveTo(x, t); g.lineTo(x, H - b); g.stroke(); clip();
    g.fillStyle = css("--you"); g.beginPath(); g.arc(x, y, 6, 0, 7); g.fill();
    g.strokeStyle = css("--bg"); g.lineWidth = 2; g.stroke(); g.restore();
  }
}

// ---------- airport weather: NOAA's latest observation (METAR) and forecast (TAF), mirrored by the site
let AWX = load("wtd:awx");
async function loadAirportWx() {
  try { const r = await fetch("data/wx/airports.json", { cache: "no-store" }); if (!r.ok) return; const j = await r.json(); if (j && j.airports) { AWX = j; WXR.clear(); save("wtd:awx", j); renderSoon(); } } catch (e) {}
}
// Airports beyond the site's main list: one file per first letter of the ICAO code (data/wx/r/), fetched when
// an end of the flight isn't in the main list and merged into it.
const WXR = new Set();
function wxMore() {
  if (!AWX || !AWX.airports || !D || !AP) return;
  for (const a of [D.from, D.to]) {
    const ap = AP.get(a.code), L = ap && ap.icao && /^[A-Z]{4}$/.test(ap.icao) ? ap.icao[0] : null;
    if (!L || AWX.airports[a.code] || WXR.has(L)) continue;
    WXR.add(L);
    fetch("data/wx/r/" + L + ".json").then(r => r.ok ? r.json() : null).then(j => { if (j && j.airports && AWX && AWX.airports) { Object.assign(AWX.airports, j.airports); renderSoon(); } }).catch(() => {});
  }
}
// What the forecast says for one time: the standing conditions, and anything expected at times.
function tafAt(taf, sec) {
  if (!taf || !Array.isArray(taf.fcsts) || !(sec >= taf.from && sec <= taf.to)) return null;
  const base = {}, temp = [];
  for (const f of taf.fcsts) {
    if (f.timeFrom > sec) continue;
    const ch = f.fcstChange || "";
    if (ch === "TEMPO" || ch === "PROB" || f.probability) { if (sec < f.timeTo) temp.push(f); continue; }
    if (ch === "BECMG") { for (const k of ["wdir", "wspd", "wgst", "visib", "wxString"]) if (f[k] != null) base[k] = f[k]; if (f.clouds && f.clouds.length) base.clouds = f.clouds; if (f.wspd != null && f.wgst == null) delete base.wgst; }
    else { for (const k of Object.keys(base)) delete base[k]; Object.assign(base, f); }
  }
  return { base, temp };
}
// ---------- the airports card: both ends, from the site's own lists (no keys, all cached for offline)
let API = null, APIQ = null;              // site/apinfo.json: elevation, town, country (OurAirports)
function apInfoLoad() {                    // asked for once; again if it failed
  return APIQ = APIQ || fetch("apinfo.json").then(r => { if (!r.ok) throw new Error("HTTP " + r.status); return r.json(); }).then(j => { API = j.airports; renderSoon(); return API; }).catch(() => { APIQ = null; return null; });
}
function apInfo(code) {
  if (!API) apInfoLoad();
  return API && API[code];
}
const AP_ICO = {   // for the aircraft card
  size: '<path d="M3 17 17 3l4 4L7 21z"/><path d="M7 13l2 2M10 10l2.5 2.5M13 7l2 2"/>',
  mass: '<path d="M5 9h14l2 11H3z"/><circle cx="12" cy="6" r="3"/>' };
const apIco = k => '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + AP_ICO[k] + "</svg>";
// A time at an airport, marked when that isn't the phone's own time (the header, status and sliders are phone time)
const apClock = (ms, tz) => { const t = tz ? tzClock(ms, tz) : clock(ms); return t === clock(ms) ? t : t + " local"; };
const esc = t => String(t).replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
const tzClock = (ms, tz) => { try { return new Date(ms).toLocaleTimeString([], { hour: "numeric", minute: "2-digit", timeZone: tz }); } catch (e) { return clock(ms); } };
let RWG = null, RWGQ = false, RWO = {};              // site/rwgeo.json: where each runway lies (metres east and north of the airport's middle)
function rwGeo(code) {
  if (!RWG && !RWGQ) { RWGQ = true; fetch("rwgeo.json").then(r => r.ok ? r.json() : null).then(j => { if (j && j.runways) { RWG = j.runways; RWO = j.origin || {}; renderSoon(); } }).catch(() => { RWGQ = false; }); }
  return RWG && RWG[code];
}
// ---------- runway approaches: each end of the route paired with the runway likely in use; landings flown as an ILS
// (straight in on the runway's extended centreline, 3° glide path), takeoffs straight out along the runway.
// Which runways have an ILS isn't in any open worldwide list, so every runway is given the standard one.
const ILS = { gs: 318, faf: 10, icpt: 14, join: 25, fin: 140, man: 210, roll: 90, climb: 180, out: 5, turn: 2 };   // ft per nm (3°); nm out; kt
const obsFor = when => when - Date.now() < 48 * 36e5;   // today's report says nothing about a day further off
function apWind(code, when) {             // wind at an airport at a moment: the TAF, else the latest METAR
  const w = AWX && AWX.airports && AWX.airports[code]; if (!w) return null;
  const fc = w.taf && tafAt(w.taf, when / 1000); if (fc) return fc.base;
  return obsFor(when) && w.obs || null;     // as the airports card does, so the two agree
}
// The ways aircraft really flew into and out of an airport on thirteen days spread over a year, from 83 km (45 nm) out:
// site/flown/<first two letters>.json (tools/flown_routes.py), { in: { end: [[flights, [[x, y, ft, gap], ...], sectors], ...] }, out: ... }
const FLW = {};
const FLY = 83;
function flownGet(code) {
  const k = code.slice(0, 2);
  if (!(k in FLW)) { FLW[k] = null; fetch("flown/" + k + ".json").then(r => r.ok ? r.json() : r.status === 404 ? {} : Promise.reject()).then(j => { FLW[k] = j; renderSoon(); }).catch(() => { setTimeout(() => { delete FLW[k]; }, 15000); }); }
  return FLW[k] && FLW[k][code];
}
// How much a way was flown by flights whose other airport lies in about this direction (brg, degrees)
function flownUse(w, brg) {
  let n = 0; w[2].forEach((c, i) => { if (c) { const d = ((i * 15 - brg + 540) % 360) - 180; n += c * (Math.exp(-d * d / 120) + 1e-4); } });
  return n || w[0] * 1e-6;
}
// Whether any of them did, within 30 degrees or so; a way only flown to somewhere else is no better than a guess
const flownTo = (w, brg) => w[2].some((c, i) => c && Math.abs(((i * 15 - brg + 540) % 360) - 180) < 38);
const bearingTo = (a, b) => { const f = a.lat * rad, g = b.lat * rad, d = (b.lon - a.lon) * rad; return (Math.atan2(Math.sin(d) * Math.cos(g), Math.cos(f) * Math.sin(g) - Math.sin(f) * Math.cos(g) * Math.cos(d)) / rad + 360) % 360; };
// The runway end used: seen in use live (a Live tap within 30 min, for a moment within the hour), else the end facing
// the wind, else the end most in line with the route. toward: where the route is about 25 nm out. land: arriving.
// want: the end chosen by hand on the Airports sheet, used whatever the score. The answer's all: every end, best first.
// other: the airport at the other end. Which of the runways facing the wind (or within about 5 kt of it) is really used
// for flights that way comes from the flown ways; the busiest of them is the end's way.
function rwyPick(code, when, toward, land, want, other) {
  const g = rwGeo(code), o = RWO[code]; if (!g || !g.length || !o) return null;
  const kx = Math.cos(o[0] * rad) * 111320, ky = 110574, ex = ((((toward.lon - o[1]) + 540) % 360) - 180) * kx, ey = (toward.lat - o[0]) * ky;
  const f = apWind(code, when), wind = f && f.wspd >= 3 && f.wdir != null && f.wdir !== "VRB" ? f : null;
  const lv = typeof liveSum === "function" ? liveSum(code) : null, live = lv && lv.L.t && Date.now() - lv.L.t < 30 * 60000 && Math.abs(when - Date.now()) < 3.6e6 ? new Map(lv.ends) : null;
  const all = [], fw = (flownGet(code) || {})[land ? "in" : "out"] || {}, brg = other ? bearingTo({ lat: o[0], lon: o[1] }, other) : 0, used = {}, way = {};
  for (const e in fw) { let m = 0; used[e] = 0; for (const w of fw[e]) { const u = flownUse(w, brg); used[e] += u; if (u > m && flownTo(w, brg)) { m = u; way[e] = w; } } }
  const top = Math.max(1e-9, ...Object.values(used)), most = Math.max(...g.map(r => Math.hypot(r[4] - r[2], r[5] - r[3])));
  // nobody heard here: a runway under 3/4 of the longest needs 10 kt more headwind (at 366 of 453 airports with one it has under a tenth of the flights)
  const small = L => top < 1e-6 && L < 0.75 * most ? 200 : 0;
  for (const r of g) for (const [end, ax, ay, bx, by] of [[r[0], r[2], r[3], r[4], r[5]], [r[1], r[4], r[5], r[2], r[3]]]) {
    const L = Math.hypot(bx - ax, by - ay) || 1, ux = (bx - ax) / L, uy = (by - ay) / L, hd = (Math.atan2(ux, uy) / rad + 360) % 360;
    // in line: landing, the route comes from behind the threshold; taking off, it goes on past the far end
    const dx = ex - (ax + bx) / 2, dy = ey - (ay + by) / 2, line = (land ? -1 : 1) * (dx * ux + dy * uy) / (Math.hypot(dx, dy) || 1);
    const head = wind ? wind.wspd * Math.cos((wind.wdir - hd) * rad) : 0, c = live && live.get(end), seen = c ? (land ? c.arr : c.dep) + c.roll : 0;
    const score = seen * 1e4 + head * 20 + line * 3 + L / 1000 + 200 * (used[end] || 0) / top - small(L);
    all.push({ code, end, why: seen ? "live" : wind ? "wind" : "route", score, hd, head, ax, ay, bx, by, ux, uy, L, o, kx, ky, ex, ey, wind: !!wind, brg, way: way[end] || null });
  }
  all.sort((a, b) => b.score - a.score);
  const mine = want && all.find(p => p.end === want);
  return { ...(mine ? { ...mine, why: "you" } : all[0]), all };
}
// The path near an airport as [x, y, kt] in metres from its middle, from the route's side to the runway (landing) or
// from the runway to the route's side (takeoff). Landing: joins the localiser 14 nm out at about 30°; from the side, on a
// base leg; from the far side, a downwind 5 nm off the centreline and a base. Glide path from 10 nm. Takeoff: straight
// out, then one turn towards the route. Turns are rounded.
function rwyPath(p, land) {
  const nm = 1852, nx = p.uy, ny = -p.ux, rx = land ? p.ax : p.bx, ry = land ? p.ay : p.by, k = land ? -1 : 1;
  const at = (a, c, kt) => [rx + k * a * nm * p.ux + c * nm * nx, ry + k * a * nm * p.uy + c * nm * ny, kt];
  const ae = k * ((p.ex - rx) * p.ux + (p.ey - ry) * p.uy) / nm, ce = ((p.ex - rx) * nx + (p.ey - ry) * ny) / nm, s = ce < 0 ? -1 : 1;
  if (!land) {                             // in nm along (a) and right of (c) the runway, turning in 10° steps until the route is ahead
    const out = [[p.ax, p.ay, ILS.roll], at(0, 0, ILS.climb), at(ILS.out, 0, ILS.climb)], st = 10 * rad; let a = ILS.out, c = 0, h = 0;
    for (let i = 0; i < 35; i++) {
      const left = Math.atan2(ce - c, ae - a) - h, d = Math.atan2(Math.sin(left), Math.cos(left)); if (d * s < st) break;
      h += s * st; a += ILS.turn * st * Math.cos(h - s * st / 2); c += ILS.turn * st * Math.sin(h - s * st / 2); out.push(at(a, c, ILS.climb));
    }
    return [...out, [p.ex, p.ey, ILS.climb]];
  }
  const out = [[p.ex, p.ey, ILS.man]], off = Math.abs(ce);   // outermost first; each point's kt is for the leg that ends at it
  if (off <= 1.5 && ae >= ILS.icpt * 0.6) { /* already lined up */ }
  else if (ae > ILS.icpt + 3 && off - 1.7 < (ae - ILS.icpt - 3) * 1.7) out.push(at(ILS.icpt + 3, s * 1.7, ILS.man));
  else { if (ae < ILS.icpt && off < 8) out.push(at(-2, s * 5, ILS.man)); out.push(at(ILS.icpt, s * 5, ILS.man)); }
  out.push(at(ILS.icpt, 0, ILS.man), at(ILS.faf, 0, ILS.man), at(0, 0, ILS.fin));
  return rounded(out, ILS.turn * nm);
}
// The path near an airport for the end picked, as rwyPath gives it: the way really flown there when there is one, each
// point then [x, y, kt, ft above the field, 1 where nothing was heard on the leg that ends at it], else the standard one.
// How usual the way drawn is among flights to or from about the same direction, in tenths (null when too few were seen), and up to two
// others at least a tenth of them flew, most flown first. Not holds or rounds of the field (300 degrees of turning): anyone may be sent on one.
function wayOdds(p, land) {
  const W = p.way ? ((flownGet(p.code) || {})[land ? "in" : "out"] || {})[p.end] || [] : [], use = W.map(w => flownUse(w, p.brg)), all = use.reduce((a, b) => a + b, 0);
  const turns = P => { let t = 0; for (let i = 2; i < P.length; i++) { const a = Math.atan2(P[i][1] - P[i - 1][1], P[i][0] - P[i - 1][0]) - Math.atan2(P[i - 1][1] - P[i - 2][1], P[i - 1][0] - P[i - 2][0]); t += Math.abs(Math.atan2(Math.sin(a), Math.cos(a))); } return t / rad; };
  const others = W.map((w, i) => [use[i] / all, w]).filter(([s, w]) => w !== p.way && s >= 0.1 && flownTo(w, p.brg) && turns(w[1]) < 300).sort((a, b) => b[0] - a[0]).slice(0, 2).map(q => q[1]);
  return { tenths: all >= 20 ? Math.max(1, Math.min(9, Math.round(use[W.indexOf(p.way)] / all * 10))) : null, others };
}
function endPath(p, land) {
  if (!p.way) return rwyPath(p, land);
  // heights evened out so they only rise with the distance from the runway (midway between the highest so far and the lowest still to come)
  const H = p.way[1].map(q => q[2]), up = H.map((_, i) => Math.max(...H.slice(0, i + 1))), dn = H.map((_, i) => Math.min(...H.slice(i)));
  const w = p.way[1].map((q, i) => [q[0], q[1], (up[i] + dn[i]) / 2, q[3]]), kt = ft => land ? (ft < 3000 ? 150 : ft < 10000 ? 220 : 290) : ft < 1 ? ILS.roll : ft < 1500 ? 165 : ft < 10000 ? 240 : 320;
  const out = w.map((q, i) => [q[0], q[1], kt(w[Math.max(0, i - 1)][2]), q[2], q[3]]);
  if (!land) return out;
  return out.map((q, i) => [q[0], q[1], i + 1 < w.length ? out[i + 1][2] : 0, q[3], i + 1 < w.length ? w[i + 1][3] : 0]).reverse();
}
// A path with its corners turned at radius r (metres), less where a leg is too short for it
function rounded(P, r) {
  const out = [P[0]];
  for (let i = 1; i < P.length - 1; i++) {
    const [a, b, c] = [P[i - 1], P[i], P[i + 1]], l1 = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1, l2 = Math.hypot(c[0] - b[0], c[1] - b[1]) || 1;
    const ux = (b[0] - a[0]) / l1, uy = (b[1] - a[1]) / l1, vx = (c[0] - b[0]) / l2, vy = (c[1] - b[1]) / l2, th = Math.acos(Math.max(-1, Math.min(1, ux * vx + uy * vy)));
    if (th < 0.05) { out.push(b); continue; }
    const t = Math.min(r * Math.tan(Math.min(th, 2.8) / 2), l1 / 2, l2 / 2), n = Math.max(2, Math.ceil(th / 0.2));
    for (let j = 0; j <= n; j++) { const w = j / n, e = (1 - w) * (1 - w) * t, f = w * w * t; out.push([b[0] - ux * e + vx * f, b[1] - uy * e + vy * f, w < 0.5 ? b[2] : c[2]]); }
  }
  return [...out, P[P.length - 1]];
}
// The runway end chosen by hand for takeoff (0) or landing (1) of this flight, or null
const rwyKey = () => D.from.code + D.to.code + (F && F.depMs ? new Date(F.depMs).toISOString().slice(0, 10) : "");
const rwyWant = n => S.rwy && S.rwy.k === rwyKey() ? S.rwy[n] : null;
const trackOn = (P, t) => { const [i0, i1, w] = bracket(P, t, "t"); let dl = P[i1].lon - P[i0].lon; dl = ((dl + 540) % 360) - 180; return { lat: P[i0].lat + (P[i1].lat - P[i0].lat) * w, lon: P[i0].lon + dl * w }; };
// Puts the two ends' paths into the route (D.points, from the plain route D.base) once the runways are known, and again
// when the pick changes (wind for the new moment, a Live tap). Returns true when the points changed.
function ilsSync(st) {
  if (!D || !D.base || !D.from || !D.to) return false;
  const B = D.base, dur = D.duration_min, jk = ILS.join * 1.852, all = gcKm(D.from, D.to);
  const cross = (km, end) => { for (let t = 0; t <= dur; t += 0.25) { const m = end ? dur - t : t; if (gcKm(trackOn(B, m), end ? D.to : D.from) >= km) return m; } return null; };
  if (!D.ilsT) {                            // where the plain route is 25 nm from each end
    const tx = cross(jk, 0), te = cross(jk, 1);
    D.ilsT = tx != null && te != null && te - tx > 10 && all > 2.5 * jk ? [tx, te] : [];
  }
  if (!D.ilsT.length) return false;
  let [tx, te] = D.ilsT; const land = tOf(st, dur);
  const dep = rwyPick(D.from.code, tOf(st, 0), trackOn(B, tx), false, rwyWant(0), D.to), arr = rwyPick(D.to.code, land, trackOn(B, te), true, rwyWant(1), D.from);
  if (all < 3.5 * FLY) for (const p of [dep, arr]) if (p) p.way = null;   // too short a flight for ways that long
  const el = c => { const i = apInfo(c); return i && i[0] != null ? i[0] : 0; }, eA = el(D.to.code), eD = el(D.from.code);
  const key = [B.length, dep && dep.end, arr && arr.end, arr && Math.round(arr.ex), eA, dep && !!dep.way, arr && !!arr.way].join("|");
  if (D.ilsK === key) { if (D.ils) { D.ils.dep = dep; D.ils.arr = arr; } return false; }   // the same runways: only the winds on them may be newer
  D.ilsK = key;
  if (!dep && !arr) { const ch = D.points !== B; D.points = B; D.ils = null; D.ramp = null; return ch; }
  const ll = (p, x, y) => ({ lat: p.o[0] + y / p.ky, lon: p.o[1] + x / p.kx });
  const near = t => { const [i0, i1, w] = bracket(B, t, "t"); return B[w < 0.5 ? i0 : i1]; };
  const lift = t => { const [i0, i1, w] = bracket(B, t, "t"); return B[i0].fl * (1 - w) + B[i1].fl * w; };
  // a path's points: legs at their speeds from t0; dn: nm flown from the start (takeoff) or still to fly (landing)
  const timed = (path, t0, land) => {
    const raw = [0], len = [0], out = [];
    for (let i = 1; i < path.length; i++) { const m = Math.hypot(path[i][0] - path[i - 1][0], path[i][1] - path[i - 1][1]); len.push(len[i - 1] + m); raw.push(raw[i - 1] + m / 1852 / path[i][2] * 60); }
    const total = len[len.length - 1];
    for (let i = 1; i < path.length; i++) {
      const n = Math.max(1, Math.ceil((len[i] - len[i - 1]) / 2500));   // a point every 2.5 km or less
      for (let j = i === 1 ? 0 : 1; j <= n; j++) {
        const w = j / n, x = path[i - 1][0] + (path[i][0] - path[i - 1][0]) * w, y = path[i - 1][1] + (path[i][1] - path[i - 1][1]) * w, l = len[i - 1] + (len[i] - len[i - 1]) * w;
        out.push({ x, y, ft: path[i][3] == null ? null : path[i - 1][3] + (path[i][3] - path[i - 1][3]) * w, gap: path[i][4], t: t0 + raw[i - 1] + (raw[i] - raw[i - 1]) * w, dn: (land ? total - l : l) / 1852 });
      }
    }
    return { out, mins: raw[raw.length - 1] };
  };
  // the plain route is flown at its average speed, too fast near the ends: the paths take their own time, and the
  // rest of the route is fitted in between (a few minutes over hours of cruise)
  const pathD = dep && endPath(dep, false), pathA = arr && endPath(arr, true);
  const far = 380;                          // kt on the way from there to the route
  // A flown way ends 83 km out, seldom right on the route: a smooth curve joins it to the route further on.
  const join = (p, path, end) => {
    if (!p.way) return [];
    const P = end ? [...path].reverse() : path, e = P[P.length - 1], b = P[P.length - 2], xy = q => [((((q.lon - p.o[1]) + 540) % 360) - 180) * p.kx, (q.lat - p.o[0]) * p.ky];
    const q = xy(trackOn(B, cross(FLY, end))), t = cross(Math.min(0.45 * all, FLY + 20 + Math.hypot(q[0] - e[0], q[1] - e[1]) * 1.3e-3), end), j = xy(trackOn(B, t)), f = xy(trackOn(B, t + (end ? -1 : 1)));
    if (end) te = t; else tx = t;
    const L = Math.hypot(j[0] - e[0], j[1] - e[1]), u = (a, b) => { const h = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1; return [(b[0] - a[0]) / h * L, (b[1] - a[1]) / h * L]; }, v0 = u(b, e), v1 = u(j, f), out = [];
    for (let i = 1; i <= 12; i++) { const w = i / 12, a = (1 + 2 * w) * (1 - w) ** 2, c = w * (1 - w) ** 2, d = w * w * (3 - 2 * w), g = w * w * (w - 1); out.push([0, 1].map(k => a * e[k] + c * v0[k] + d * j[k] + g * v1[k])); }
    return out;
  };
  const jd = dep ? join(dep, pathD, 0) : [], ja = arr ? join(arr, pathA, 1).reverse() : [];
  const pd = dep && timed(pathD.concat(jd.map(q => [q[0], q[1], far, 0, 2])), 0, false);
  const pa = arr && timed(ja.map(q => [q[0], q[1], far, 0, 2]).concat(pathA.map((q, i) => i ? q : [q[0], q[1], far, q[3], ja.length ? 2 : 0])), 0, true);
  let d0 = pd ? pd.mins : 0, d1 = pa ? pa.mins : 0;
  const c0 = dep ? tx : 0, c1 = arr ? te : dur;
  if (d0 + d1 > 0.5 * dur) { const f = 0.5 * dur / (d0 + d1); d0 *= f; d1 *= f; }   // a short flight: the paths faster, never more than half of it
  const s0 = pd ? d0 / pd.mins : 1, s1 = pa ? d1 / pa.mins : 1, a0 = d0, a1 = dur - d1;
  const map = t => a0 + (t - c0) * (a1 - a0) / ((c1 - c0) || 1);   // plain route time -> new time
  const mk = (q, from, fl, p) => ({ ...near(from), t: Math.round(q.t * 100) / 100, ...ll(p, q.x, q.y), fl: Math.max(0, Math.round(fl)), rw: q.gap === 2 ? 0 : 1, gap: q.gap ? 1 : 0 });
  // The cruise levels alone, without the plain route's own climb and descent: those run by its clock, not by the paths'
  const peak = (P, last) => P.reduce((m, q) => q.fl > m.fl || last && q.fl === m.fl ? q : m), p0 = peak(B.filter(q => q.t <= Math.max(5, Math.min(40, dur / 2)))), p1 = peak(B.filter(q => q.t >= Math.min(dur - 5, Math.max(dur - 45, dur / 2))), true);
  const cruise = t => t <= p0.t ? p0.fl : t >= p1.t ? p1.fl : lift(t);
  // On a path: the heights flown there, else climbing about 500 ft a nm once off the runway, or down the 3° glide path
  const on = dep ? Math.hypot(dep.bx - dep.ax, dep.by - dep.ay) / 1852 : 0, back = t => c0 + (t - a0) * (c1 - c0) / ((a1 - a0) || 1);
  const high = (q, p, e, land) => (e + (p.way ? Math.max(0, q.ft) : land ? ILS.gs * q.dn : 500 * Math.max(0, q.dn - on))) / 100;
  const qd = pd ? pd.out.map(q => ({ ...q, from: tx * q.t / (pd.mins || 1), t: q.t * s0 })) : [], qa = pa ? pa.out.map(q => ({ ...q, from: te + (dur - te) * q.t / (pa.mins || 1), t: a1 + q.t * s1 })) : [];
  const e0 = qd.filter(q => q.gap !== 2).pop(), e1 = [...qa].reverse().find((q, i, A) => i === A.length - 1 || q.gap === 2);   // where they meet the climb and the descent
  const R0 = [[e0 ? e0.t : 0, e0 ? Math.min(cruise(e0.from), high(e0, dep, eD)) : 0], [e1 ? e1.t : dur, e1 ? Math.min(cruise(e1.from), high(e1, arr, eA, 1)) : 0]];
  const mid = (t, from) => Math.max(0, Math.min(cruise(from), rampFl(R0, t)));
  const fl = (q, p, e, land) => q.gap === 2 && q !== e1 ? mid(q.t, q.from) : Math.min(cruise(q.from), high(q, p, e, land));
  let pts = B.filter(q => (dep ? q.t > c0 : q.t >= c0) && (arr ? q.t < c1 : q.t <= c1)).map(q => { const t = map(q.t); return { ...q, t: Math.round(t * 100) / 100, fl: Math.round(mid(t, q.t)) }; });
  // and a point where the climb reaches the cruise and where the descent leaves it
  for (let t = a0 + 0.25, was = null; t < a1; t += 0.25) {
    const now = rampFl(R0, t) < cruise(back(t)); if (was !== null && now !== was && !pts.some(q => Math.abs(q.t - t) < 0.3)) pts.push({ ...near(back(t)), ...trackOn(B, back(t)), t: Math.round(t * 100) / 100, fl: Math.round(mid(t, back(t))) });
    was = now;
  }
  pts.sort((a, b) => a.t - b.t);
  pts = [...qd.map(q => mk(q, q.from, fl(q, dep, eD), dep)), ...pts, ...qa.map(q => mk(q, q.from, fl(q, arr, eA, 1), arr))];
  D.ramp = R0;
  pts[0].t = 0; pts[pts.length - 1].t = dur;   // exactly takeoff and landing
  D.points = pts;
  D.ils = { dep, arr, eA, t1: a1 };
  return true;
}
// ---------- which runway is in use now, from live aircraft positions, only when asked (a tap; never in the background)
// From adsb.lol (ODbL), whose live feed sends no CORS header, so a browser can't read it: GitHub does (liveViaGitHub).
const LIVE = {};                           // IATA code: { busy, t, err, src, seen: Map(id -> {end, ph, t, x, y, trk}) }
// Each aircraft lined up with a runway end, near the ground: on approach to it, rolling on it, or climbing out from it.
function liveMatch(code, list) {
  const g = RWG && RWG[code], o = RWO[code], info = apInfo(code), elev = info && info[0] != null ? info[0] : 0, hits = [];
  if (!g || !o) return hits;
  const kx = Math.cos(o[0] * rad) * 111320;
  for (const a of list) {
    if (a.lat == null || a.lon == null || a.trk == null || a.age > 60) continue;
    const x = (a.lon - o[1]) * kx, y = (a.lat - o[0]) * 110574, h = a.gnd ? 0 : a.ft != null ? a.ft - elev : null;
    if (h == null || h > 3000 || (a.gnd && !(a.kt > 40))) continue;   // taxiing aircraft say nothing
    let best = null;
    for (const r of g) {
      const L = Math.hypot(r[4] - r[2], r[5] - r[3]) || 1, ux = (r[4] - r[2]) / L, uy = (r[5] - r[3]) / L, hd = (Math.atan2(ux, uy) / rad + 360) % 360;
      const dt = ((a.trk - hd + 540) % 360) - 180, fwd = Math.abs(dt) <= 15, back = Math.abs(dt) >= 165; if (!fwd && !back) continue;
      const al = (x - r[2]) * ux + (y - r[3]) * uy, off = Math.abs(-(x - r[2]) * uy + (y - r[3]) * ux);   // along from the low end, off the centreline
      const out = al < 0 ? -al : al > L ? al - L : 0; if (out > 14000 || off > 150 + out * 0.06) continue;
      // moving low end -> high end means the low end is the one in use (landing on it or taking off from it)
      const end = fwd ? r[0] : r[1], before = fwd ? al < 0 : al > L, after = fwd ? al > L : al < 0;
      const ph = a.gnd ? "roll" : before || (a.fpm != null && a.fpm < -250) ? "arr" : after || (a.fpm != null && a.fpm > 250) ? "dep" : "roll";
      if (!best || off < best.off) best = { id: a.id, end, ph, off, x, y, trk: a.trk };
    }
    if (best) hits.push(best);
  }
  return hits;
}
async function liveRunway(code) {
  const L = LIVE[code] || (LIVE[code] = { seen: new Map() }); if (L.busy) return;
  rwGeo(code); apInfo(code);
  L.busy = true; L.err = ""; drawAirportsSoon();
  try {
    for (let i = 0; i < 40 && !(RWG && API); i++) await new Promise(r => setTimeout(r, 100));
    const o = RWO[code]; if (!o) throw new Error("no runway positions for " + code);
    if (!navigator.onLine) throw new Error("Offline");
    if (!ghTok()) throw new Error("Live needs the GitHub token (Setup)");
    L.wait = Date.now(); drawAirportsSoon();   // about 30 s
    const got = await liveViaGitHub(o[0], o[1], () => drawAirportsSoon()); L.wait = 0;
    if (got.err) throw new Error("Live aircraft unavailable (" + got.err + ")");
    const list = got.ac.map(a => ({ id: a[0], lat: a[1], lon: a[2], ft: a[3], gnd: !!a[4], kt: a[5], trk: a[6], fpm: a[7], age: a[8] })); L.src = got.src;
    const now = Date.now();
    for (const [id, v] of L.seen) if (now - v.t > 30 * 60000) L.seen.delete(id);   // keep the last 30 min of taps
    for (const h of liveMatch(code, list)) L.seen.set(h.id + h.end, { ...h, t: now });
    L.n = list.length; L.t = now;
  } catch (e) { L.err = e.message; }
  L.busy = false; drawAirportsSoon();
}
// Run .github/workflows/live.yml (tools/live_near.py) and read its answer back from the run's notice.
async function liveViaGitHub(lat, lon, tick) {
  const req = Math.random().toString(36).slice(2, 10), asked = Date.now(), api = async p => {   // the token first; the repository is public, so without it if the token may not read checks
    for (const h of [{ Authorization: "Bearer " + ghTok() }, {}]) { const r = await fetch("https://api.github.com/repos/" + REPO + p, { cache: "no-store", headers: { Accept: "application/vnd.github+json", ...h } }); if (r.ok) return r.json(); }
    throw new Error("GitHub refused the answer"); };
  try {
    await gh("/workflows/live.yml/dispatches", { method: "POST", body: JSON.stringify({ ref: "main", inputs: { lat: lat.toFixed(4), lon: lon.toFixed(4), req } }) });
    let run = null;
    while (Date.now() - asked < 180000) {
      await new Promise(r => setTimeout(r, run ? 3000 : 4000)); tick();
      const j = await gh(`/workflows/live.yml/runs?event=workflow_dispatch&per_page=10`);
      run = (j.workflow_runs || []).find(x => (x.display_title || "").endsWith(req)) || null;
      if (run && run.status === "completed") break;
    }
    if (!run || run.status !== "completed") return { err: "GitHub took too long" };
    const jobs = await gh(`/runs/${run.id}/jobs`), job = jobs.jobs && jobs.jobs[0]; if (!job) return { err: "no job" };
    const an = await api(`/check-runs/${job.id}/annotations`), a = an.find(x => (x.title || "").endsWith(req));
    if (!a) return { err: "GitHub run " + run.conclusion };
    const doc = JSON.parse(a.message); if (doc.err) return { err: doc.err };
    for (const p of doc.ac) { p[1] += lat; p[2] += lon; }   // positions come as steps from the airport, which the public notice doesn't name
    return doc;
  } catch (e) { return { err: e.message }; }
}
let APSOON = 0;
function drawAirportsSoon() { if (APSOON) return; APSOON = requestAnimationFrame(() => { APSOON = 0; if (D) drawAirports(current()); }); }
// { ends: [[end, {arr, dep, roll}]] most first, planes, since } from what the taps have seen
function liveSum(code) {
  const L = LIVE[code]; if (!L) return null;
  const by = new Map(); let t0 = Infinity;
  for (const v of L.seen.values()) { const e = by.get(v.end) || { arr: 0, dep: 0, roll: 0 }; e[v.ph]++; by.set(v.end, e); t0 = Math.min(t0, v.t); }
  return { L, ends: [...by].sort((a, b) => (b[1].arr + b[1].dep + b[1].roll) - (a[1].arr + a[1].dep + a[1].roll)), since: t0 };
}
// ---------- the Airports sheet: takeoff and landing, a page each, from above, north up: the routes near the airport with the
// likely one drawn in, the runways close up, every runway end to choose from (best first), and the sky, wind and climb or descent
let APV = null, APCITY = {};   // the page chosen by hand { k: flight, n: 0 takeoff | 1 landing }; its city names
const apPage = st => APV && APV.k === rwyKey() ? APV.n : st.t > 10 ? 1 : 0;   // landing once in the air
function rwySet(n, end) {                  // fly this runway end; the suggested one again when it is that
  const p = D.ils && (n ? D.ils.arr : D.ils.dep), w = S.rwy && S.rwy.k === rwyKey() ? { ...S.rwy } : { k: rwyKey() }; if (!p) return;
  if (end === p.all[0].end) delete w[n]; else w[n] = end;
  S.rwy = w; save("wtd:state", S); render();
}
// The routes' map moved by hand: how far its middle is from the fitted one's (metres east, north) and how much closer, until another
// page or runway is opened. at: the view last drawn { s0 its scale when fitted, W, H, ground: there is a file of it }; draw: draws it again.
const APM = { k: "", z: 1, x: 0, y: 0, at: null, draw: null, raf: 0 };
const apMoved = () => APM.z !== 1 || APM.x !== 0 || APM.y !== 0;
function apMove(dx, dy, f, px, py) {       // by dx, dy pixels, then f times closer about the point px, py
  const a = APM.at; if (!a) return;
  const s = a.s0 * APM.z, z = Math.max(a.z0 / a.s0, Math.min(Math.max(1, AP_NEAR / a.s0), APM.z * f)), k = 1 / s - 1 / (a.s0 * z);
  // the closer in, the nearer to the airport the detail ends: the view slides back to where there is some instead of stopping the zoom
  const r = a.ground ? apReach(Math.max(a.W, a.H) / a.s0 / z) : AP_REACH, tx = Math.max(0, r - a.W / 2 / a.s0 / z), ty = Math.max(0, r - a.H / 2 / a.s0 / z);
  APM.x = Math.max(-tx, Math.min(tx, a.lim(APM.x, a.W / 2) - dx / s + (px - a.W / 2) * k)); APM.y = Math.max(-ty, Math.min(ty, a.lim(APM.y, a.H / 2) + dy / s - (py - a.H / 2) * k)); APM.z = z;
  if (!APM.raf) APM.raf = requestAnimationFrame(() => { APM.raf = 0; if (APM.draw) APM.draw(); });
}
// ---------- hands on a map, the same on the flat map, the globe, the 3D view and the airports' map, as in Google Maps and Earth.
// One finger or the mouse moves it, and it glides on. Two fingers zoom, turn and move it, or both up or down tilt it; a mouse tilts and
// turns with the right button, Shift or Ctrl. A double tap zooms in, held it zooms by the finger, two fingers tapped zoom out.
// A camera c: move(dx, dy) in pixels; zoom(f, px, py), about the middle without a point; turn(db, dp), the compass direction that is up
// and the tilt from straight down, in radians, while turns() says so; north(): where north points, clockwise from up; tap(x, y).
const CAMS = {}, STILL = matchMedia("(prefers-reduced-motion:reduce)"), KEYS = new Set();
let CAMON = null, MO = null;               // the camera last touched; what is moving by itself
function moGo(c) { if (!MO || MO.c !== c || MO.fly) { moStop(); MO = { c, vx: 0, vy: 0, vb: 0, vp: 0, lz: 0, t: null }; } if (!MO.raf) MO.raf = requestAnimationFrame(moStep); return MO; }
function moStop() { if (MO && MO.raf) cancelAnimationFrame(MO.raf); MO = null; }
function moStep(now) {
  const m = MO, c = m.c; m.raf = 0;
  if (m.fly) { if (m.t == null) m.t = now; const k = Math.min(1, (now - m.t) / 450); m.fly(k < 0.5 ? 4 * k ** 3 : 1 - (2 - 2 * k) ** 3 / 2); if (k >= 1) { MO = null; if (m.done) m.done(); } else m.raf = requestAnimationFrame(moStep); return; }
  const dt = m.t == null ? 16 : Math.max(1, Math.min(60, now - m.t)); m.t = now;
  if (KEYS.size) { const on = k => KEYS.has(k) ? 1 : 0, x = on("ArrowRight") - on("ArrowLeft"), y = on("ArrowDown") - on("ArrowUp"), t = m.turn && c.turns && c.turns(); Object.assign(m, t ? { vb: x * 0.0014, vp: -y * 0.001, vx: 0, vy: 0 } : { vx: -x * 0.55, vy: -y * 0.55, vb: 0, vp: 0 }); }
  const T = 230, k = Math.exp(-dt / T), s = KEYS.size ? dt : T * (1 - k), z = m.lz * (1 - Math.exp(-dt / 70));
  if (m.vx || m.vy) c.move(m.vx * s, m.vy * s); if (m.vb || m.vp) c.turn(m.vb * s, m.vp * s);
  if (m.lz) { c.zoom(Math.exp(z), m.px, m.py); m.lz -= z; if (Math.abs(m.lz) < 0.003) m.lz = 0; }
  if (!KEYS.size) { for (const v of ["vx", "vy", "vb", "vp"]) m[v] *= k; if (Math.hypot(m.vx, m.vy) < 0.02) m.vx = m.vy = 0; if (Math.hypot(m.vb, m.vp) < 6e-5) m.vb = m.vp = 0; }
  if (KEYS.size || m.vx || m.vy || m.vb || m.vp || m.lz) m.raf = requestAnimationFrame(moStep); else MO = null;
}
function moZoom(c, f, px, py) { if (STILL.matches) { c.zoom(f, px, py); return; } const m = moGo(c); m.lz += Math.log(f); m.px = px; m.py = py; }
function moFly(c, fly, done) { moStop(); if (STILL.matches) { fly(1); if (done) done(); return; } MO = { c, fly, done, t: null, raf: requestAnimationFrame(moStep) }; }   // fly(0 to 1), eased
function moNorth(c) { let b = Math.atan2(Math.sin(c.north()), Math.cos(c.north())), was = 0; moFly(c, e => { c.turn((e - was) * b, 0); was = e; }); }
// How much closer one step of the wheel goes: a mouse's step a quarter, a trackpad's many small ones as far together, a pinch on it as the fingers do.
function wheelBy(e) { const d = Math.max(-300, Math.min(300, e.deltaY * (e.deltaMode === 1 ? 33 : e.deltaMode ? 300 : 1))); return Math.exp(-d * (e.ctrlKey && Math.abs(d) < 50 ? 0.01 : 0.00223)); }
function mapHands(cv, c) {
  const pts = new Map(), at = (x, y) => { const b = cv.getBoundingClientRect(); return [x - b.left, y - b.top]; }, turns = () => !!(c.turns && c.turns());
  let two = null, many = false, tap = null, last = null, hold = null, trail = [];
  const pose = () => { const [a, b] = [...pts.values()]; return { d: Math.hypot(a.x - b.x, a.y - b.y), x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, a: Math.atan2(b.y - a.y, b.x - a.x) }; };
  const tapped = () => { const t = tap; tap = null; if (t) { clearTimeout(t.id); if (c.tap) c.tap(t.x, t.y); } };
  cv.style.touchAction = "none"; cv.style.cursor = "grab";
  cv.addEventListener("pointerdown", e => {
    moStop(); CAMON = c; try { cv.setPointerCapture(e.pointerId); } catch (x) {}
    if (last && !pts.size && e.button === 0 && e.timeStamp - last.t < 300 && Math.hypot(e.clientX - last.x, e.clientY - last.y) < 30) {   // by the taps' own times: on a busy phone the timer can go off first
      if (tap) clearTimeout(tap.id); else if (c.untap) c.untap(); tap = null; hold = [e.clientX, e.clientY]; } else tapped(); last = null;
    pts.set(e.pointerId, { x: e.clientX, y: e.clientY, x0: e.clientX, y0: e.clientY, t: e.timeStamp, b: e.button, on: pts.size > 0 }); trail = [[e.timeStamp, e.clientX, e.clientY]];
    if (pts.size === 1) many = false; else { many = true; hold = null; for (const q of pts.values()) q.on = true; }
    if (pts.size === 2) two = Object.assign(pose(), { t: e.timeStamp, how: "" });
  });
  cv.addEventListener("pointermove", e => {
    const p = pts.get(e.pointerId); if (!p || (!p.on && Math.hypot(e.clientX - p.x0, e.clientY - p.y0) < 6)) return;   // still a tap
    p.on = true; const dx = e.clientX - p.x, dy = e.clientY - p.y; p.x = e.clientX; p.y = e.clientY;
    if (pts.size === 1) {
      cv.style.cursor = "grabbing";
      if (hold) c.zoom(Math.exp(dy * 0.008), ...at(...hold));
      else if (turns() && (p.b === 2 || e.shiftKey || e.ctrlKey)) { c.turn(dx * 0.008, -dy * 0.006); trail = []; }
      else { c.move(dx, dy); for (const q of (e.getCoalescedEvents && e.getCoalescedEvents().length ? e.getCoalescedEvents() : [e])) trail.push([q.timeStamp, q.clientX, q.clientY]); while (trail.length > 2 && e.timeStamp - trail[0][0] > 120) trail.shift(); }
      return;
    }
    if (pts.size !== 2 || !two) return;
    const q = pose(), da = ((q.a - two.a + 3 * Math.PI) % (2 * Math.PI)) - Math.PI;
    if (!two.how) {                        // tilt, or zoom, turn and move: one or the other, until they lift
      two.how = Math.abs(q.d - two.d) > 12 || Math.abs(da) > 0.14 ? "zoom" : Math.abs(q.y - two.y) > 14 ? turns() ? "tilt" : "zoom" : Math.abs(q.x - two.x) > 14 ? "zoom" : "";
      if (two.how) Object.assign(two, q, { x0: q.x, y0: q.y }); return;
    }
    if (two.how === "tilt") c.turn(0, (two.y - q.y) * 0.006);
    else {
      if (!two.go && Math.hypot(q.x - two.x0, q.y - two.y0) > 16) two.go = true;   // only fingers that travel move it: a plain pinch in flight keeps following you
      if (two.go) c.move(q.x - two.x, q.y - two.y);
      if (two.d > 10 && q.d > 10) c.zoom(q.d / two.d, ...at(q.x, q.y)); if (da && turns()) c.turn(-da, 0);
    }
    Object.assign(two, q);
  });
  for (const ev of ["pointerup", "pointercancel"]) cv.addEventListener(ev, e => {
    const p = pts.get(e.pointerId); if (!p) return; pts.delete(e.pointerId);
    if (pts.size === 1 && two && !two.how && ev === "pointerup" && e.timeStamp - two.t < 300) moZoom(c, 0.5, ...at(two.x, two.y));
    two = null; if (pts.size) return; cv.style.cursor = "grab"; const h = hold; hold = null; if (ev !== "pointerup") return;
    if (!p.on) { if (p.b !== 0 || e.timeStamp - p.t > 600) return;
      if (h) moZoom(c, 2, ...at(...h)); else { last = { x: e.clientX, y: e.clientY, t: e.timeStamp }; tap = { ...last, id: setTimeout(tapped, 280) }; }   // a second tap may follow
    } else if (trail.length > 1 && e.timeStamp - trail[trail.length - 1][0] < 80 && !STILL.matches) {   // let go while moving: it glides on
      const a = trail[0], b = trail[trail.length - 1], t = Math.max(16, b[0] - a[0]), vx = (b[1] - a[1]) / t, vy = (b[2] - a[2]) / t, v = Math.hypot(vx, vy), k = Math.min(1, 3 / v);
      if (v > 0.12) Object.assign(moGo(c), { vx: vx * k, vy: vy * k });
    }
  });
  cv.addEventListener("wheel", e => { e.preventDefault(); CAMON = c; moZoom(c, wheelBy(e), ...at(e.clientX, e.clientY)); }, { passive: false });
  cv.addEventListener("contextmenu", e => { if (turns()) e.preventDefault(); });
}
// The buttons: closer, further, and the compass, which shows north, turns the view when dragged round and brings north up when pressed.
function camButtons(get, plus, minus, n) {
  if (plus) plus.addEventListener("click", () => moZoom(get(), 2)); if (minus) minus.addEventListener("click", () => moZoom(get(), 0.5)); if (!n) return;
  let a = null, far = 0; const ang = e => { const b = n.getBoundingClientRect(); return Math.atan2(e.clientY - b.top - b.height / 2, e.clientX - b.left - b.width / 2); }; n.style.touchAction = "none";
  n.addEventListener("pointerdown", e => { if (e.button) return; moStop(); n.setPointerCapture(e.pointerId); a = [ang(e), e.clientX, e.clientY]; far = 0; });
  n.addEventListener("pointermove", e => { if (!a) return; far = Math.max(far, Math.hypot(e.clientX - a[1], e.clientY - a[2])); const q = ang(e); if (far > 8) { get().turn(-Math.atan2(Math.sin(q - a[0]), Math.cos(q - a[0])), 0); a[0] = q; } });
  for (const ev of ["pointerup", "pointercancel"]) n.addEventListener(ev, () => { a = null; });
  n.addEventListener("click", () => { if (far > 8) { far = 0; return; } moNorth(get()); });
}
const needle = (id, a) => { const el = $(id).firstElementChild, v = `rotate(${(a / rad).toFixed(1)}deg)`; if (el.style.transform !== v) el.style.transform = v; };
// Arrows move, with Shift they turn and tilt, + and - zoom, N north up, R the first view again.
addEventListener("keydown", e => {
  const t = e.target instanceof Element ? e.target : document.body, arrow = e.key.startsWith("Arrow"), k = e.key.toLowerCase();
  if (!D || e.altKey || e.metaKey || e.ctrlKey || t.matches("input:not([type=range]),textarea,select") || (arrow && t.matches("input"))) return;
  const air = CAMON && CAMON === CAMS.air && CAMON.cv.isConnected && CAMON.cv.offsetParent ? CAMON : SHEET === "air" && !WIDE.matches ? CAMS.air : null;
  if (!air && ((SHEET && !WIDE.matches) || (arrow && t.closest(".sheet,#ovMenu,#sug")))) return;
  const c = air || (S.view3 ? CAMS.v3 : CAMS.map); if (!c) return;
  if (arrow) {
    if (STILL.matches) { const x = (k === "arrowright") - (k === "arrowleft"), y = (k === "arrowdown") - (k === "arrowup"); if (e.shiftKey && c.turns && c.turns()) c.turn(x * 0.15, -y * 0.1); else c.move(-x * 80, -y * 80); }
    else { const m = moGo(c); KEYS.add(e.key); m.turn = e.shiftKey; if (!e.repeat) { const s = moKey(e.key, m.turn && c.turns && c.turns()); Object.assign(m, s); } }
  } else if (k === "+" || k === "=") moZoom(c, 1.6); else if (k === "-" || k === "_") moZoom(c, 1 / 1.6);
  else if (k === "n" && c.turns && c.turns()) moNorth(c); else if (k === "r") c.home(); else return;
  e.preventDefault();
});
const moKey = (key, t) => { const x = (key === "ArrowRight") - (key === "ArrowLeft"), y = (key === "ArrowDown") - (key === "ArrowUp"); return t ? { vb: x * 0.0014, vp: -y * 0.001 } : { vx: -x * 0.55, vy: -y * 0.55 }; };   // a press too short for a frame still moves it
addEventListener("keyup", e => KEYS.delete(e.key)); addEventListener("blur", () => KEYS.clear());
function apGestures(cv, move) {                  // the profile: a finger or the mouse drags, two fingers pinch, the wheel and a double tap zoom
  const pts = new Map(), at = (x, y) => { const b = cv.getBoundingClientRect(); return [x - b.left, y - b.top]; }; let tap = null;
  const mid = () => { const [a, b] = [...pts.values()]; return [(a.x + b.x) / 2, (a.y + b.y) / 2, Math.hypot(a.x - b.x, a.y - b.y)]; };
  cv.addEventListener("pointerdown", e => { cv.setPointerCapture(e.pointerId); pts.set(e.pointerId, { x: e.clientX, y: e.clientY, x0: e.clientX, y0: e.clientY, on: pts.size > 0 }); for (const q of pts.values()) if (pts.size > 1) q.on = true; });
  cv.addEventListener("pointermove", e => {
    const q = pts.get(e.pointerId); if (!q || (!q.on && Math.hypot(e.clientX - q.x0, e.clientY - q.y0) < 6)) return;   // still a tap
    q.on = true; const was = pts.size > 1 && mid(), dx = e.clientX - q.x, dy = e.clientY - q.y; q.x = e.clientX; q.y = e.clientY;
    if (pts.size === 1) move(dx, dy, 1, 0, 0); else if (pts.size === 2) { const m = mid(); move(m[0] - was[0], m[1] - was[1], was[2] > 10 ? m[2] / was[2] : 1, ...at(m[0], m[1])); }
  });
  for (const ev of ["pointerup", "pointercancel"]) cv.addEventListener(ev, e => {
    const q = pts.get(e.pointerId); pts.delete(e.pointerId); if (!q || q.on || ev !== "pointerup") { tap = null; return; }
    if (tap && e.timeStamp - tap.t < 350 && Math.hypot(e.clientX - tap.x, e.clientY - tap.y) < 30) { move(0, 0, 2, ...at(e.clientX, e.clientY)); tap = null; } else tap = { t: e.timeStamp, x: e.clientX, y: e.clientY };
  });
  cv.addEventListener("wheel", e => { e.preventDefault(); move(0, 0, wheelBy(e), ...at(e.clientX, e.clientY)); }, { passive: false });
}
// A view from above in metres from the airport, which is in the middle until moved by hand: the canvas ready with land drawn, close enough
// to show the points given (not those far off, or the airport would be a speck).
// What is on the ground round an airport (tools/airport_places.py, from OpenStreetMap): places/<code>.gz, or null until it is here.
// { r: roads, w: lakes and wide rivers, v: rivers, u: built-up areas: drawn shapes; t, p, i: towns, peaks and islands }, in metres.
const PLC = new Map(), LAY = new Map();
const apFile = (dir, code) => fetch(`${dir}/${code}.gz`).then(r => r.ok ? r.arrayBuffer() : r.status === 404 ? null : Promise.reject()).then(async b => b && JSON.parse(await new Response(new Blob([b]).stream().pipeThrough(new DecompressionStream("gzip"))).text()));
const apRun = q => (P, a, from) => { let x = 0, y = 0; for (let i = from; i < a.length; i += 2) { x += a[i]; y += a[i + 1]; if (i === from) P.moveTo(x * q, y * q); else P.lineTo(x * q, y * q); } };   // a line kept as steps of q metres
// How the airport is laid out (tools/airport_layout.py): layout/<first two letters>.gz has by code { b: its ground, a: aprons, x: taxiways, h: terminals, as shapes; names: terminals, then gates }
function apLayout(code) {
  const t = LAY.get(code); if (t) return t.paths ? t : null;
  LAY.set(code, {});
  apFile("layout", code.slice(0, 2)).then(all => {
    const j = all && all[code]; if (!j) return;
    const q = j.q, run = apRun(q), area = hs => { const P = new Path2D(); for (const h of hs) { run(P, h, 0); P.closePath(); } return P; };
    const paths = { b: j.b.map(area), a: j.a.map(area), x: new Path2D(), h: j.t.map(a => area(a.slice(3))) };   // each a shape of its own: where two overlapped in one, both vanished (Heathrow 5)
    for (const a of j.x) run(paths.x, a, 0);
    const names = [...j.t.filter(a => a[0]).map(([n, x, y]) => ({ k: "h", n, x: x * q, y: y * q })), ...j.g.map(([n, x, y]) => ({ k: "g", n, x: x * q, y: y * q }))];
    for (const k of LAY.keys()) if (LAY.size > 4 && k !== code) LAY.delete(k);
    LAY.set(code, { paths, names }); drawAirportsSoon();
  }).catch(() => { setTimeout(() => LAY.delete(code), 30000); });
  return null;
}
// The ground at views 5 to 50 km wide (tools/airport_ground.py): ground/<code>.gz, AP_MID metres each way, and closer in the small streets
// and larger buildings within AP_ST metres (tools/airport_streets.py): streets/<code>.gz. In squares, so that only those on screen are drawn:
// { x0, y0, x1, y1, <layer>: its shape }. Each file is fetched when a view comes near it.
const GRD = new Map(), STR = new Map(), AP_MID = 25000, AP_ST = 7500, AP_ST_FADE = 1200;
function apCells(q, size, sets) {           // sets: [layer, lines or shapes as steps of q metres, closed]
  const by = new Map();
  for (const [name, list, from, closed] of sets) for (const a of list) {
    const rings = closed === 2 ? a : [a]; let x0 = 1e9, y0 = 1e9, x1 = -1e9, y1 = -1e9;
    { const r = rings[0]; let x = 0, y = 0; for (let i = from; i < r.length; i += 2) { x += r[i]; y += r[i + 1]; if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; } }
    const k = Math.round((x0 + x1) * q / 2 / size) + "," + Math.round((y0 + y1) * q / 2 / size), layer = typeof name === "string" ? name : name[a[0]]; let c = by.get(k); if (!layer) continue;
    if (!c) by.set(k, c = { x0: 1e9, y0: 1e9, x1: -1e9, y1: -1e9 });
    c.x0 = Math.min(c.x0, x0 * q); c.y0 = Math.min(c.y0, y0 * q); c.x1 = Math.max(c.x1, x1 * q); c.y1 = Math.max(c.y1, y1 * q);
    const P = c[layer] || (c[layer] = new Path2D()); for (const r of rings) { apRun(q)(P, r, from); if (closed) P.closePath(); }
  }
  return [...by.values()];
}
function apGet(map, dir, code, make) {      // the file once it is here, else null; gone: there is none
  const t = map.get(code); if (t) return t.cells ? t : null;
  map.set(code, {});
  apFile(dir, code).then(j => { if (!j) { map.set(code, { gone: true }); return; } for (const k of map.keys()) if (map.size > 2 && k !== code) map.delete(k); map.set(code, make(j)); drawAirportsSoon(); }).catch(() => { setTimeout(() => map.delete(code), 30000); });
  return null;
}
const apGround = code => apGet(GRD, "ground", code, j => ({ cells: apCells(j.q, 6000, [["u", j.u, 0, 2], ["s", j.s, 0, 2], ["w", j.w, 0, 2], ["v", j.v, 0, 0], [["r0", "r1", "r2", "r3", "r4"], j.r, 1, 0], ["l", j.l, 0, 0]]), names: j.n.map(([n, v, x, y]) => ({ k: v >= 4 ? "t" : "d", n, x: x * j.q, y: y * j.q, v })) }));
const apStreets = code => apGet(STR, "streets", code, j => ({ cells: apCells(j.q, 3000, [[["", "", "", "s"], j.s, 1, 0], ["b", j.b, 0, 1]]) }));
const apReach = L => { const mix = (a, b, l0, l1) => a * (b / a) ** Math.max(0, Math.min(1, Math.log(l0 / L) / Math.log(l0 / l1))); return L > 2 * AP_ST ? mix(AP_REACH, AP_MID, 3 * AP_MID, 2 * AP_ST) : mix(AP_MID, AP_ST, 2 * AP_ST, AP_ST); };   // how far from the airport a view L metres long may show
// What is on the ground is kept as a picture somewhat larger than the view, or a drag would draw thousands of lines each time. Zooming
// stretches it a little at first; it is drawn again when it is off by a third, when the view leaves it, and sharp once the fingers rest.
let ASP = null, ASP2 = null;
function apGroundPic(code, s, x, y, W, H, d, on) {
  const look = [code, css("--street"), css("--town"), W, H, d, on.pl ? on.pl.id : 0, !!on.gr, !!on.str, !!on.ly].join(), hw = W / 2 / s, hh = H / 2 / s, a = ASP, out = (v, h, c, k) => Math.min(v + h, AP_REACH) > c + k + 1 || Math.max(v - h, -AP_REACH) < c - k - 1;
  clearTimeout(apGroundPic.t);
  if (a && a.look === look && Math.abs(Math.log(a.s / s)) < 0.3 && !out(x, hw, a.x, a.hw) && !out(y, hh, a.y, a.hh)) {
    if (a.s !== s) apGroundPic.t = setTimeout(() => { if (ASP) ASP.s = 0; drawAirportsSoon(); }, 180);
    return a;
  }
  const q = ASP = { look, s, x, y, hw: 1.4 * hw, hh: 1.4 * hh, cv: a ? a.cv : document.createElement("canvas") }, w = Math.round(2 * q.hw * s * d), h = Math.round(2 * q.hh * s * d);
  apGroundDraw(q, w, h, d * s, s, Math.max(W, H) / s, on);
  return q;
}
// Everything comes in little by little as the view gets smaller, each thing from one file at a time. L: the view's longer side in metres.
function apGroundDraw(q, w, h, k, s, L, { pl, gr, str, ly }) {
  const x0 = q.x - q.hw, x1 = q.x + q.hw, y0 = q.y - q.hh, y1 = q.y + q.hh, start = cv => { if (cv.width !== w || cv.height !== h) { cv.width = w; cv.height = h; } const g = cv.getContext("2d"); g.setTransform(1, 0, 0, 1, 0, 0); g.globalCompositeOperation = "source-over"; g.globalAlpha = 1; g.clearRect(0, 0, w, h); g.setTransform(k, 0, 0, -k, -x0 * k, y1 * k); g.lineCap = "round"; g.lineJoin = "round"; return g; };
  const g = start(q.cv), up = (a, b) => Math.max(0, Math.min(1, Math.log(a * 1000 / L) / Math.log(a / b))), px = (a, b, t) => (a + (b - a) * t) / s, mid = !!gr && L < 2.6 * AP_MID, seen = c => c.x1 > x0 && c.x0 < x1 && c.y1 > y0 && c.y0 < y1, cells = mid ? gr.cells.filter(seen) : [];
  const box = f => { g.save(); g.beginPath(); g.rect(-AP_MID, -AP_MID, 2 * AP_MID, 2 * AP_MID); g.clip(); f(); g.restore(); }, rest = (f, lap = 0) => { if (!pl) return; g.save(); if (mid) { const e = AP_MID - lap; g.beginPath(); g.rect(x0, y0, x1 - x0, y1 - y0); g.rect(-e, -e, 2 * e, 2 * e); g.clip("evenodd"); } f(pl.paths); g.restore(); };
  const fill = (c, name) => { g.fillStyle = css(name); if (c) for (const o of cells) if (o[c]) g.fill(o[c], "evenodd"); }, line = (c, wide, al = 1) => { if (al <= 0) return; g.globalAlpha = al; g.lineWidth = wide; for (const o of cells) if (o[c]) g.stroke(o[c]); g.globalAlpha = 1; };
  if (mid && L < 2 * AP_MID) { box(() => fill("u", "--town")); rest(p => { g.fillStyle = css("--town"); g.fill(p.u, "evenodd"); }); } else if (pl) { g.fillStyle = css("--town"); g.fill(pl.paths.u, "evenodd"); }
  if (ly && s > AP_LAY) { g.fillStyle = css("--land"); g.globalAlpha = Math.min(1, s / AP_LAY - 1); for (const P of ly.paths.b) g.fill(P, "evenodd"); g.globalAlpha = 1; }
  // one colour for all water; the edge keeps a wide river at least as wide as its line
  const wet = px(1.6, 2.4, up(90, 15)); g.strokeStyle = css("--sea"); g.fillStyle = css("--sea");
  rest(p => { if (p.s) g.fill(p.s, "evenodd"); g.fill(p.w, "evenodd"); g.lineWidth = wet; g.stroke(p.w); g.stroke(p.v); }, 2 / s);   // a little over the edge, or it shows as a line
  if (mid) box(() => { fill("s", "--sea"); fill("w", "--sea"); g.strokeStyle = css("--sea"); line("w", 0.8 / s); line("v", wet); });
  const small = str ? up(17, 10) : 0;
  if (small) {                              // small streets and buildings, thinning out towards their edge
    const near = str.cells.filter(seen), o = start((ASP2 = ASP2 || document.createElement("canvas"))), blocks = up(12, 7);
    if (blocks) { o.globalAlpha = blocks; o.fillStyle = css("--block"); for (const c of near) if (c.b) o.fill(c.b); }
    o.globalAlpha = small; o.strokeStyle = css("--street"); o.lineWidth = Math.max(6, px(0.4, 0.9, up(17, 8))); for (const c of near) if (c.s) o.stroke(c.s);
    o.globalAlpha = 1; o.globalCompositeOperation = "destination-in";
    for (const e of [[-AP_ST, 0, AP_ST, 0], [0, -AP_ST, 0, AP_ST]]) { const r = o.createLinearGradient(...e), f = AP_ST_FADE / 2 / AP_ST; r.addColorStop(0, "transparent"); r.addColorStop(f, "#000"); r.addColorStop(1 - f, "#000"); r.addColorStop(1, "transparent"); o.fillStyle = r; o.fillRect(x0, y0, x1 - x0, y1 - y0); }
    g.save(); g.setTransform(1, 0, 0, 1, 0, 0); g.drawImage(ASP2, 0, 0); g.restore();
  }
  const main = Math.max(13, px(1.5, 2.4, up(90, 15)));
  rest(p => { g.strokeStyle = css("--road"); [1, 0.6, 0.45].forEach((f, i) => { g.globalAlpha = i ? 0.7 : 1; g.lineWidth = main * f; g.stroke(p.r[i]); }); });
  if (mid) box(() => {
    g.strokeStyle = css("--street"); line("r3", Math.max(8, px(0.5, 1.3, up(30, 12))), up(30, 20));
    g.strokeStyle = css("--rail"); line("l", Math.max(3, 1 / s), up(36, 22));
    g.strokeStyle = css("--road"); line("r4", Math.max(6, px(0.5, 1.1, up(20, 8))), 0.8 * up(20, 13));
    line("r2", Math.max(9, px(0.5, 1.3, up(48, 14))), 0.6 * up(48, 32)); line("r1", Math.max(11, px(0.6, 1.7, up(72, 14))), 0.8 * up(72, 46)); line("r0", main);
  });
}
function apPlaces(code) {
  const t = PLC.get(code); if (t) return t.paths ? t : null;
  PLC.set(code, {});
  apFile("places", code).then(j => {
    if (!j) return;
    const q = j.q, run = apRun(q);
    const paths = { r: [new Path2D(), new Path2D(), new Path2D()], w: new Path2D(), v: new Path2D(), u: new Path2D(), s: j.s ? new Path2D() : null }, names = [];
    for (const a of j.s || []) for (const h of a) { run(paths.s, h, 0); paths.s.closePath(); }
    for (const a of j.r) run(paths.r[a[0]], a, 1);
    for (const a of j.u) for (const h of a) { run(paths.u, h, 0); paths.u.closePath(); }
    for (const a of j.w) { for (const h of a.slice(3)) { run(paths.w, h, 0); paths.w.closePath(); } if (a[0]) names.push({ k: "w", n: a[0], x: a[1] * q, y: a[2] * q, v: 4 }); }
    const ends = [];                       // a river comes in pieces with short gaps: each end is joined to the nearest other piece of the same river within 1.6 km
    for (const a of j.v) { let x = 0, y = 0; for (let i = 1; i < a.length; i += 2) { x += a[i]; y += a[i + 1]; } if (a[0] || !ends.length) ends.push([]); const e = ends[ends.length - 1]; e.push([a[1], a[2], e.length >> 1], [x, y, e.length >> 1]); }
    for (const e of ends) for (const p of e) { let o = null, d = 1600 / q; for (const z of e) if (z[2] !== p[2]) { const m = Math.hypot(z[0] - p[0], z[1] - p[1]); if (m < d) { d = m; o = z; } } if (o && d > 0) { paths.v.moveTo(p[0] * q, p[1] * q); paths.v.lineTo(o[0] * q, o[1] * q); } }
    for (const a of j.v) { run(paths.v, a, 1); if (a[0]) { let x = 0, y = 0; const mid = Math.floor((a.length - 1) / 4) * 2; for (let i = 1; i <= mid; i += 2) { x += a[i]; y += a[i + 1]; } names.push({ k: "w", n: a[0], x: x * q, y: y * q, v: 3.2 }); } }
    for (const [n, v, x, y] of j.t) names.push({ k: "t", n, x: x * q, y: y * q, v: Math.log10(v) });
    for (const [n, v, x, y] of j.i) names.push({ k: "i", n, x: x * q, y: y * q, v: v > 60 ? 5 : 4 });
    j.p.forEach(([n, v, x, y], i) => names.push({ k: "p", n: `${n}  ${v.toLocaleString("en")} ft`, x: x * q, y: y * q, v: i < 2 ? 4.9 : i < 8 ? 3.9 : 3.3 }));
    names.sort((a, b) => b.v - a.v);
    for (const k of PLC.keys()) if (PLC.size > 4 && k !== code) PLC.delete(k);
    PLC.set(code, { paths, names, id: code }); drawAirportsSoon();
  }).catch(() => { setTimeout(() => PLC.delete(code), 30000); });
  return null;
}
// The names on the map, the most important first: towns, terminals, districts, gates. Each gets the scale (px a metre) from which it
// shows, worked out once on the ground: where it no longer touches a more important one that is there too. So zooming in only
// ever adds names, and none comes or goes while the map is dragged. { k, n, x, y, v, from: not before that scale } -> a.at
function apNames(g, sets, air0) {
  const all = [], put = []; g.font = "12px B612,system-ui,sans-serif";
  for (const a of sets.flat()) if (!all.some(o => o.n === a.n && Math.hypot(o.x - a.x, o.y - a.y) < 4000)) all.push(a);
  const w = all.map(a => { const v = g.measureText(a.n).width, dot = a.k === "t" || a.k === "p"; return dot ? [-4, v + 8] : [-v / 2, v / 2]; });
  const hit = (i, j, s) => { const air = Math.max(4, Math.min(26, 0.07 / s)) * (all[i].k === "d" ? 1.7 : 1), dx = (all[i].x - all[j].x) * s, dy = Math.abs(all[i].y - all[j].y) * s; return dy < 16 + 0.6 * air && dx + w[i][0] - air < w[j][1] && dx + w[i][1] + air > w[j][0]; };
  all.forEach((a, i) => {
    let s = a.from || 0.0005; const h = a.k === "h" || a.k === "g";
    if (!h && air0) { const r = Math.hypot(a.x, a.y); if (r * s < 30) s = Math.min(1, 30 / Math.max(1, r)); }     // clear of the airport itself
    for (const j of put) { if (s > AP_NEAR) break; const from = Math.max(s, all[j].at); if (!hit(i, j, from)) continue; let lo = from, hi = 1; if (hit(i, j, hi)) { s = 9; break; } for (let n = 0; n < 10; n++) { const m = Math.sqrt(lo * hi); if (hit(i, j, m)) lo = m; else hi = m; } s = hi; }
    if (s <= AP_NEAR) { put.push(i); a.at = s; }
  });
  return put.map(i => all[i]);
}
const apSets = (pl, gr, ly) => [pl ? pl.names.filter(a => a.k !== "i" || Math.hypot(a.x, a.y) > 5000) : [], ly ? ly.names.filter(a => a.k === "h").map(a => ({ ...a, from: 2 * AP_LAY })) : [], gr ? gr.names.map(a => ({ ...a, from: a.v >= 4 ? 0.008 : a.v >= 2.5 ? 0.014 : a.v >= 2 ? 0.02 : 0.03 })) : [], ly ? ly.names.filter(a => a.k === "g").map(a => ({ ...a, from: 0.12 })) : []];
let APN = null;                            // the names worked out last { pl, gr, ly, list }
const AP_NEAR = 0.5, AP_LAY = 0.016;       // px a metre: closest in, where gates can be told apart; and from where the airport's layout comes in
const AP_REACH = 88000;                    // metres each way with roads, towns and fine terrain (90 km in the files): the view stays inside
function apView(cv, p, pts) {
  const [g, W, H] = sizeCanvas(cv); if (!(W > 0 && H > 0)) return null;
  const far = k => Math.max(1, ...pts.map(q => Math.abs(q[k]))), z0 = Math.max(W, H) / 2 / AP_REACH;   // furthest out
  const s0 = Math.max(H / 120000, W / 150000, Math.min((W / 2 - 34) / far(0), (H / 2 - 58) / far(1))), s = s0 * APM.z, lim = (v, half) => { const m = Math.max(0, AP_REACH - half / s); return Math.max(-m, Math.min(m, v)); };
  APM.at = { s0, z0, W, H, lim }; const cx = lim(APM.x, W / 2), cy = lim(APM.y, H / 2), ox = W / 2 - cx * s, oy = H / 2 + cy * s, kx = p.kx * s, ky = p.ky * s;
  const X = x => ox + x * s, Y = y => oy - y * s, m = (la, lo) => [(((lo - p.o[1] + 540) % 360) - 180) * p.kx, (la - p.o[0]) * p.ky];
  const box = [1 / ky, p.o[1] - ox / kx, p.o[1] + (W - ox) / kx, p.o[0] - (H - oy) / ky, p.o[0] + oy / ky], tf = shift => g.transform(kx, 0, 0, -ky, ox + (shift - p.o[1]) * kx, oy + p.o[0] * ky);
  const pl = apPlaces(p.code), ly = apLayout(p.code), L = Math.max(W, H) / s, gr = L < 4 * AP_MID ? apGround(p.code) : (GRD.get(p.code) || {}).cells ? GRD.get(p.code) : null, str = L < 3 * AP_ST ? apStreets(p.code) : null, seen = ly ? Math.max(0, Math.min(1, s / AP_LAY - 1)) : 0;
  APM.at.ground = !(GRD.get(p.code) || {}).gone;
  if (pl && pl.paths.s) { g.fillStyle = css("--land"); g.fillRect(0, 0, W, H); } else { g.fillStyle = css("--sea"); g.fillRect(0, 0, W, H); g.fillStyle = css("--land"); landFill(g, ...box, tf); }
  if (ov("terrain")) {
    terrFill("air", g, ...box, tf);
    const t = apTerr(p.code);              // finer round the airport, over the map's own
    if (t) { g.imageSmoothingQuality = "high"; g.drawImage(terrShade(t), 1, 1, t.n, t.n, X(-t.m), Y(t.m), 2 * t.m * s, 2 * t.m * s); }
  }
  if (!pl) waterFill(g, ...box, tf);
  const laid = f => { if (!seen) return; g.save(); g.transform(s, 0, 0, -s, ox, oy); g.lineCap = "round"; g.lineJoin = "round"; g.globalAlpha = seen; f(ly.paths); g.restore(); };
  if (pl || gr) { const q = apGroundPic(p.code, s, cx, cy, W, H, cv.width / W, { pl, gr, str, ly }); g.imageSmoothingQuality = "high"; g.drawImage(q.cv, X(q.x - q.hw), Y(q.y + q.hh), 2 * q.hw * s, 2 * q.hh * s); }
  laid(q => { g.fillStyle = css("--apron"); for (const P of q.a) g.fill(P, "evenodd"); g.strokeStyle = css("--taxi"); g.lineWidth = Math.max(1 / s, 20); g.stroke(q.x); g.fillStyle = css("--hall"); for (const P of q.h) g.fill(P, "evenodd"); });
  g.lineCap = "round"; g.lineJoin = "round"; g.textBaseline = "middle";
  const line = (P, col, w, dash) => { g.strokeStyle = col; g.lineWidth = w; g.setLineDash(dash || []); g.beginPath(); P.forEach((q, i) => i ? g.lineTo(X(q[0]), Y(q[1])) : g.moveTo(X(q[0]), Y(q[1]))); g.stroke(); g.setLineDash([]); };
  const words = (t, x, y, col, font) => { g.font = font || "12px B612,system-ui,sans-serif"; g.lineWidth = 4; g.strokeStyle = css("--land"); g.strokeText(t, x, y); g.fillStyle = col; g.fillText(t, x, y); };
  const planes = c => { for (const v of LIVE[c] ? LIVE[c].seen.values() : []) { if (Date.now() - v.t > 30 * 60000) continue;   // seen by Live
    g.save(); g.translate(X(v.x), Y(v.y)); g.rotate(v.trk * rad); g.fillStyle = css("--good"); g.strokeStyle = css("--land"); g.lineWidth = 2; g.beginPath(); g.moveTo(0, -8); g.lineTo(6, 7); g.lineTo(0, 4); g.lineTo(-6, 7); g.closePath(); g.stroke(); g.fill(); g.restore(); } };
  return { g, W, H, X, Y, m, line, words, planes, s, fit: (x, y) => [W / 2 + x * s0, H / 2 - y * s0], sc: s0 * 2 ** (Math.floor(Math.log2(APM.z) * 4 + 1e-6) / 4) };   // fit: where a place is when fitted; sc: the scale in steps
}
// The ILS beam: from the threshold out along the approach, len metres, the wedge pilots know from charts
function apBeam(v, p, len, half) {
  const e = [p.ax - p.ux * len, p.ay - p.uy * len], { g, X, Y } = v, a = css("--acc");
  for (const [k, al] of [[1, 0.28], [-1, 0.14]]) { g.fillStyle = a; g.globalAlpha = al; g.beginPath(); g.moveTo(X(p.ax), Y(p.ay)); g.lineTo(X(e[0]), Y(e[1])); g.lineTo(X(e[0] - p.ux * half + k * p.uy * half), Y(e[1] - p.uy * half - k * p.ux * half)); g.closePath(); g.fill(); }
  g.globalAlpha = 1;
}
function apClose() {                        // fly in until the runways and terminals fill the map
  const a = APM.at, code = (apPage(current()) ? D.to : D.from).code, rw = a && D.ils && RWG[code]; if (!rw) return;
  const h = ((LAY.get(code) || {}).names || []).filter(q => q.k === "h"), xs = [...rw.flatMap(q => [q[2], q[4]]), ...h.flatMap(q => [q.x - 300, q.x + 300])], ys = [...rw.flatMap(q => [q[3], q[5]]), ...h.map(q => q.y)], mid = v => (Math.min(...v) + Math.max(...v)) / 2, wide = v => Math.max(...v) - Math.min(...v) + 600;
  const s1 = Math.min(AP_NEAR, Math.max(2.5 * AP_LAY, Math.min((a.W - 24) / wide(xs), (a.H - 120) / wide(ys)))), z1 = Math.max(1, s1 / a.s0), x0 = APM.x, y0 = APM.y, z0 = APM.z, x1 = mid(xs), y1 = mid(ys);
  moFly(CAMS.air, e => { APM.z = z0 * (z1 / z0) ** e; const k = z1 > z0 ? (1 / z0 - 1 / APM.z) / (1 / z0 - 1 / z1) : e; APM.x = x0 + (x1 - x0) * k; APM.y = y0 + (y1 - y0) * k; APM.draw(); });
}
function apRoutes(cv, st, n, p) {          // the route near the airport, and faintly the one or two others it could well be (all the ways flown made a tangle)
  const nm = 1852, v = apView(cv, p, endPath(p, !!n)); if (!v) return;
  const { g, W, H, X, Y } = v, acc = css("--acc"), ink = css("--ink");
  const all = D.points.map(q => v.m(q.lat, q.lon)), near = all.filter((q, i) => D.points[i].rw && (n ? D.points[i].t > D.duration_min / 2 : D.points[i].t < D.duration_min / 2));
  // heights along it: where it joins or leaves the route, and landing at 10 nm to go, takeoff at the first turn
  const N = near.length, cum = [0]; for (let i = 1; i < N; i++) cum.push(cum[i - 1] + Math.hypot(near[i][0] - near[i - 1][0], near[i][1] - near[i - 1][1]) / nm);
  const pts = D.points.filter(q => q.rw && (n ? q.t > D.duration_min / 2 : q.t < D.duration_min / 2)), put = [], tags = [], marks = n ? [[0, ""], [cum[N - 1] - 10, "10 nm"]] : [[cum[N - 1], ""], [p.L / nm + ILS.out, ""]];
  for (const [d, t] of N > 1 ? marks : []) {
    const [i, j, w] = bracket(cum, d), q = [0, 1].map(k => near[i][k] + (near[j][k] - near[i][k]) * w), fl = pts[i].fl + (pts[j].fl - pts[i].fl) * w, x = X(q[0]), y = Y(q[1]), text = (t ? t + "  " : "") + feet(fl);
    g.font = "12px B612,system-ui,sans-serif"; const tw = g.measureText(text).width, fx = v.fit(q[0], q[1])[0] - x, fy = v.fit(q[0], q[1])[1] - y;   // the edges count as when fitted, so a label keeps its side while the map is dragged
    const hit = b => put.some(o => b[0] < o[2] && b[2] > o[0] && b[1] < o[3] && b[3] > o[1]) || b[0] + fx < 4 || b[2] + fx > W - 4 || b[1] + fy < 4 || b[3] + fy > H - 4;
    const over = b => near.filter((z, k) => k % 2 === 0 && X(z[0]) > b[0] && X(z[0]) < b[2] && Y(z[1]) > b[1] && Y(z[1]) < b[3]).length;   // off the route's own line where there is room
    const b = [[x + 11, y], [x - 11 - tw, y], [x - tw / 2, y - 17], [x - tw / 2, y + 17]].map(([a, c]) => [a, c - 8, a + tw, c + 8]).filter(b => !hit(b)).sort((a, c) => over(a) - over(c))[0];
    if (b) put.push(b); tags.push([x, y, text, b]);
  }
  const pl = apPlaces(p.code), ly = apLayout(p.code), gr = (GRD.get(p.code) || {}).cells ? GRD.get(p.code) : null, on = ov("cities");
  if (!APN || APN.pl !== pl || APN.gr !== gr || APN.ly !== ly || APN.on !== on) APN = { pl, gr, ly, on, list: apNames(g, apSets(on && pl, on && gr, ly), true) };
  if (APN.list.length) {
    g.save(); g.font = "12px B612,system-ui,sans-serif"; g.lineWidth = 3; g.lineJoin = "round"; g.strokeStyle = css("--card"); g.textBaseline = "middle";
    for (const a of APN.list) {
      const x = X(a.x), y = Y(a.y); if (v.s < a.at || x < -200 || x > W + 100 || y < -12 || y > H + 12) continue;
      const w = g.measureText(a.n).width, l = a.k === "t" || a.k === "p" ? x - 4 : x - w / 2; if (tags.some(t => (t[3] && l < t[3][2] + 4 && l + w + 11 > t[3][0] - 4 && y - 8 < t[3][3] && y + 8 > t[3][1]) || (l < t[0] + 8 && l + w + 11 > t[0] - 8 && Math.abs(y - t[1]) < 15))) continue;   // the route's own heights come first
      g.fillStyle = css(a.k === "t" || a.k === "h" ? "--ink" : a.k === "w" ? "--water" : "--sub"); g.globalAlpha = Math.min(1, 0.25 + (v.s / a.at - 1) * 8) * (a.k === "t" && a.v < 5 ? 0.8 : 1);
      if (a.k === "t") { g.beginPath(); g.arc(x, y, 2, 0, 7); g.fill(); } else if (a.k === "p") { g.beginPath(); g.moveTo(x, y - 4); g.lineTo(x + 4, y + 3); g.lineTo(x - 4, y + 3); g.closePath(); g.fill(); }
      g.textAlign = a.k === "t" || a.k === "p" ? "left" : "center"; const tx = g.textAlign === "left" ? x + 7 : x; g.strokeText(a.n, tx, y); g.fillText(a.n, tx, y);
    }
    g.restore();
  }
  if (!pl && ov("cities")) { const keep = CITYSEL, kx = p.kx * v.sc, ky = p.ky * v.sc; CITYSEL = APCITY; const list = citySel(5, (la, lo) => lo * kx, la => -la * ky, "ap" + p.code + v.sc.toFixed(6), [p.o]); APCITY = CITYSEL; CITYSEL = keep;
    g.save(); g.globalAlpha = 1; drawCities(g, W, H, list, (la, lo) => { const q = v.m(la, lo); return [X(q[0]), Y(q[1]), 0.55]; }); g.restore(); }
  // solid where aircraft really flew, dashed where it is a guess
  const drawn = (w, gap, col, wide) => { for (let i = 1, a = 0; i < w.length; i++) if (i === w.length - 1 || gap(w[i + 1]) !== gap(w[i])) { v.line(w.slice(a, i + 1), col, wide, gap(w[i]) ? [wide * 2.5, wide * 2.5] : null); a = i; } };
  g.globalAlpha = 0.6; for (const w of wayOdds(p, !!n).others) drawn(w[1], q => !!q[3], css("--sub"), 1.5); g.globalAlpha = 1;
  if (n) apBeam(v, p, ILS.faf * nm, 700);
  for (const q of RWG[p.code]) v.line([[q[2], q[3]], [q[4], q[5]]], ink, Math.max(3, 45 * v.s));
  v.line(all, css("--card"), 6); drawn(all.map((q, i) => [q[0], q[1], D.points[i]]), q => !!q[2].gap || (!!q[2].rw && !p.way), acc, 3);
  for (const [x, y, text, b] of tags) {
    g.fillStyle = css("--card"); g.strokeStyle = acc; g.lineWidth = 2.5; g.beginPath(); g.arc(x, y, 5, 0, 7); g.fill(); g.stroke();
    if (b) v.words(text, b[0], (b[1] + b[3]) / 2, ink);
  }
  v.planes(p.code);
  if (st.t >= 0 && st.t <= st.dur) {       // you
    const y = st.at || trackAt(st.tc), q = v.m(y.lat, y.lon), x = X(q[0]), z = Y(q[1]);
    g.fillStyle = css("--you"); g.strokeStyle = css("--card"); g.lineWidth = 2.5; g.beginPath(); g.arc(x, z, 7, 0, 7); g.fill(); g.stroke();
  }
}
function drawAirports(st) {
  const card = $("apCard"), box = $("apBox"); if (!D || !D.from || !D.to) { card.hidden = true; return; }
  wxMore(); cityGet(); card.hidden = false; if (!AP) airports().then(renderSoon).catch(() => {});
  rwGeo(D.from.code); rwGeo(D.to.code); if (!box.clientWidth) return;   // drawn only while open
  if (!box.firstChild) {
    box.innerHTML = '<div class="apt" role="group" aria-label="Takeoff or landing"></div><div class="apm"><canvas role="img"></canvas><div class="aph"></div><div class="apl"></div><div class="apsrc"></div><a class="apo" href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener" hidden>© OpenStreetMap</a><div class="ctl"><button type="button" class="zb" data-zout aria-label="Zoom out" title="Zoom out"><svg class="i" aria-hidden="true"><use href="#i-minus"/></svg></button><button type="button" class="zb" data-zin aria-label="Zoom in" title="Zoom in"><svg class="i" aria-hidden="true"><use href="#i-plus"/></svg></button><button type="button" data-in="1" aria-label="Airport close up" title="Airport close up" hidden><svg class="i" aria-hidden="true"><use href="#i-tower"/></svg></button><button type="button" data-fit="1" aria-label="Back to the routes" title="Back to the routes" hidden><svg class="i" aria-hidden="true"><use href="#i-gps"/></svg></button></div></div><div class="rwc" role="group" aria-label="Runway"></div><div class="apf"></div>';
    { const cv = box.querySelector(".apm canvas"), mid = (x, d) => x == null ? d / 2 : x;
      CAMS.air = { cv, move: (dx, dy) => apMove(dx, dy, 1, 0, 0), zoom: (f, x, y) => { const a = APM.at; if (a) apMove(0, 0, f, mid(x, a.W), mid(y, a.H)); }, home: () => box.querySelector("[data-fit]").click() };
      mapHands(cv, CAMS.air); camButtons(() => CAMS.air, box.querySelector("[data-zin]"), box.querySelector("[data-zout]")); }
    box.addEventListener("click", e => {
      const b = e.target.closest("button"), n = apPage(current());
      if (b && b.dataset.fit) { moStop(); APM.z = 1; APM.x = APM.y = 0; APM.draw(); } else if (b && b.dataset.in) apClose(); else if (b && b.dataset.live) liveRunway(b.dataset.live); else if (b && b.dataset.end) { APV = { k: rwyKey(), n: +b.dataset.end }; drawAirports(current()); } else if (b && b.dataset.rw) rwySet(n, b.dataset.rw);
    });
  }
  const set = (k, html) => { const el = box.querySelector(k); if (el.dataset.h === html) return; const f = el.contains(document.activeElement) && document.activeElement, sel = f && ["live", "end", "rw"].filter(x => f.dataset[x]).map(x => `[data-${x}="${f.dataset[x]}"]`)[0], x = el.scrollLeft; el.dataset.h = html; el.innerHTML = html; el.scrollLeft = x; if (sel && el.querySelector(sel)) el.querySelector(sel).focus({ preventScroll: true }); };
  const n = apPage(st), ends = [D.from, D.to], times = [tOf(st, 0), tOf(st, D.duration_min)], tzOf = a => { const q = AP && AP.get(a.code); return q && q.tz; };
  set(".apt", ends.map((a, i) => `<button type="button" data-end="${i}" aria-pressed="${i === n}" aria-label="${i ? "Landing" : "Takeoff"}, ${esc(a.code)}, ${apClock(times[i], tzOf(a))}"><svg class="i" aria-hidden="true"><use href="#i-${i ? "land" : "takeoff"}"/></svg><b>${esc(a.code)}</b><span>${apClock(times[i], tzOf(a))}</span></button>`).join(""));
  const a = ends[n], when = times[n], ap = AP && AP.get(a.code), name = ap ? ap.name : a.name || a.code, s = skyAt(a, when), sky = townAt(a, when), f = s && s.f, pk = D.ils && (n ? D.ils.arr : D.ils.dep), lv = liveSum(a.code), dur = D.duration_min;
  const word = sky ? sky.word : "No forecast yet", temp = sky && sky.temp != null ? deg(sky.temp) : s && s.temp;
  const from = f && f.wspd && f.wdir !== "VRB" && f.wdir != null ? +f.wdir : null, sin = from != null && pk ? Math.abs(Math.sin((from - pk.hd) * rad)) : 0, cross = f && f.wspd ? f.wspd * sin : 0, side = Math.max(cross, (f && f.wgst || 0) * sin);
  const col = !f ? "" : side > 25 ? "var(--c3)" : cross > 15 || f.wgst >= 25 ? "var(--c2)" : "";
  let bump = -1; for (let t = n ? Math.max(0, dur - 30) : 0; !usualOn() && t <= (n ? dur : 30); t += 2) bump = Math.max(bump, cat(edrAt(t, altFl(t))));
  const bad = [...new Set(sigLive(when).filter(x => x.pts && inRing(x.pts, a.lat, a.lon)).map(x => HAZ[x.hazard][0]))];
  if (s && s.fc && s.art !== "storm" && s.fc.temp.some(t => /TS/.test(t.wxString || ""))) bad.push("Storms at times");
  let live = "";                            // what a tap on Live found
  if (lv && lv.L.busy) live = lv.L.wait ? `Asking GitHub… ${Math.round((Date.now() - lv.L.wait) / 1000)} s` : "Looking…";
  else if (lv && lv.L.err) live = esc(lv.L.err);
  else if (lv && lv.L.t) live = (lv.ends.length ? lv.ends.map(([e, c]) => `<b>${esc(e)}</b>` + [c.arr ? ` ↓${c.arr}` : "", c.dep ? ` ↑${c.dep}` : "", c.roll ? ` →${c.roll}` : ""].join("")).join(" · ") : "No landings or takeoffs") + `, ${fromNow(lv.L.t)}`;
  set(".aph", `<h2>${esc(name)}</h2>${bad.length ? `<span class="apw">${uico("warn")}${esc(bad.join(", "))}</span>` : ""}${live ? `<span class="rwlvt" role="status">${live}</span>` : ""}`);
  set(".apl", `<button type="button" class="rwlive" data-live="${esc(a.code)}" aria-label="Which runway is in use now, from live aircraft" title="Runway in use now (live aircraft)"${lv && lv.L.busy ? " disabled" : ""}><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 19a10 10 0 0 1 0-14M19 5a10 10 0 0 1 0 14M8.5 15.5a5 5 0 0 1 0-7M15.5 8.5a5 5 0 0 1 0 7"/><circle cx="12" cy="12" r="1.6"/></svg>Live</button>`);
  set(".rwc", pk ? pk.all.map(q => { const h = Math.round(q.head), t = q.why === "live" ? "in use" : !q.wind ? "" : h < 0 ? `tail ${-h}` : `head ${h}`;
    return `<button type="button" data-rw="${esc(q.end)}" aria-pressed="${q.end === pk.end}" aria-label="Runway ${esc(q.end)}${q.why === "live" ? ", in use now" : t ? `, ${h < 0 ? "tail" : "head"}wind ${Math.abs(h)} knots` : ""}${q === pk.all[0] ? ", suggested" : ""}"><b>${esc(q.end)}</b>${t ? `<small${h <= -5 && q.why !== "live" ? ' class="bad"' : ""}>${t}</small>` : ""}</button>`; }).join("") : "");
  const fact = (icon, val, sub, col) => `<div>${icon}<span><b${col ? ` style="color:${col}"` : ""}>${val}</b><small>${sub || "&nbsp;"}</small></span></div>`;
  set(".apf", fact(wxPic(sky ? sky.art : "cloud"), temp || word, temp ? word : "") +
    (f && f.wspd != null ? fact(from == null ? uico("wind") : `<svg viewBox="0 0 24 24" role="img" aria-label="Wind from ${from} degrees"><path transform="rotate(${(from + 180) % 360} 12 12)" d="M12 21V4M5.500 10.500L12 4l6.500 6.500" fill="none" stroke="var(--c1)" stroke-width="2.600" stroke-linecap="round" stroke-linejoin="round"/></svg>`, f.wspd ? `${f.wspd} kt` : "Calm", !f.wspd ? "" : cross > 15 ? `cross ${Math.round(cross)}${f.wgst ? ` · G${f.wgst}` : ""}` : f.wgst ? `gusts ${f.wgst}` : from == null ? "all round" : pk ? `cross ${Math.round(cross)}` : "", col) : "") +
    (bump >= 0 ? fact(`<svg viewBox="0 0 24 24" aria-hidden="true"><path d="${bump ? "M2 14c2-6 4-6 6 0s4 6 6 0 4-6 6 0" : "M2 12h20"}" fill="none" stroke="var(--c${bump})" stroke-width="2.400" stroke-linecap="round"/></svg>`, CATS[bump], bump ? bump === 2 ? "bumps possible" : "bumps" : n ? "descent" : "climb", bump > 1 ? `var(--c${bump})` : "") : ""));
  const real = pk && pk.way, guess = pk && (!real || real[1].some(q => q[3])), odds = real && wayOdds(pk, !!n), key = (t, how = "") => `<span><svg viewBox="0 0 24 8" aria-hidden="true"><path d="M1 4h22"${how}/></svg>${t}</span>`;
  set(".apsrc", (real ? key(odds.tenths ? `Usual, ~${odds.tenths}0%` : "Usual") + (odds.others.length ? key("Also flown", ' style="stroke:var(--sub);stroke-width:1.5"') : "") : "") + (guess ? key("Guess", ' stroke-dasharray="6 5"') : ""));   // real or made up, and how likely
  setProp(box.querySelector(".apo"), "hidden", ![apPlaces(a.code), apLayout(a.code)].some(Boolean));
  const m = box.querySelector("canvas");
  m.setAttribute("aria-label", pk ? `${n ? "ILS approach to" : "Takeoff from"} runway ${pk.end}, from above` : `${name}, from above`);
  const k = [rwyKey(), n, a.code, pk && pk.end].join(); if (APM.k !== k) Object.assign(APM, { k, z: 1, x: 0, y: 0 });
  APM.draw = () => {
    setProp(box.querySelector("[data-fit]"), "hidden", !apMoved()); setProp(box.querySelector("[data-in]"), "hidden", apMoved() || !pk || !apLayout(a.code)); if (pk) { apRoutes(m, st, n, pk); return; }
    const kx = Math.cos(a.lat * rad) * 111320, v = apView(m, { o: [a.lat, a.lon], kx, ky: 110574 }, [[46000, 46000]]);   // no runways known: the area and the route
    if (v) v.line(D.points.map(q => v.m(q.lat, q.lon)), css("--acc"), 3);
  };
  APM.draw();
}
// ---------- what the Weather and Airports sheets share
const uico = n => `<svg class="i" aria-hidden="true"><use href="#i-${n}"/></svg>`;
const SKY = { sun: "Sunny", moon: "Clear", partday: "Partly cloudy", partnight: "Partly cloudy", cloud: "Cloudy", drizzle: "Light rain", rain: "Rain", heavy: "Heavy rain", snow: "Snow", heavysnow: "Heavy snow", fog: "Mist", storm: "Thunderstorms" };
// The sky at an end of the flight at a moment: the forecast, else the latest report. { f, art, word, temp }
function skyAt(a, when) {
  const w = AWX && AWX.airports && AWX.airports[a.code], fc = w && w.taf && tafAt(w.taf, when / 1000), obs = w && obsFor(when) && w.obs, f = fc ? fc.base : obs; if (!f) return null;
  const w0 = f.wxString || "", kind = wxArt(f, sunElev(a.lat, a.lon, when) > -0.833), art = kind === "rain" ? (/\+(?!FC)/.test(w0) ? "heavy" : /(^|\s)-|DZ/.test(w0) ? "drizzle" : kind) : kind === "snow" && /\+/.test(w0) ? "heavysnow" : kind, near = obs && obs.temp != null && Math.abs(obs.obsTime * 1000 - when) < 3 * 3600e3;
  return { f, fc, obs, art, word: SKY[art], temp: near ? Math.round(obs.temp) + "°" : "" };
}
let WXHITS = [];                           // the warnings ahead on the route, as listed under the picture (sigOnRoute)
const WX_ART = (() => {                    // thin lines in the text's colour, as the app's other icons; only what falls has a colour
  const cl = "M9 23h13a5 5 0 0 0 .6-9.960A7.500 7.500 0 0 0 8.100 14.700 4.200 4.200 0 0 0 9 23z", c = '<path d="' + cl + '"/>', up = `<g transform="translate(0 -5)">${c}</g>`, low = `<g transform="translate(-2 3)">${c}</g>`;
  const fall = (d, col = "var(--c1)") => `<path d="${d}" stroke="${col}"/>`, dots = (d, col) => `<path d="${d}" stroke="${col || "currentColor"}" class="dot"/>`;
  const sun = '<circle cx="16" cy="16" r="5.500"/><path d="M16 4.500v2.500M16 25v2.500M4.500 16H7M25 16h2.500M7.900 7.900l1.700 1.700M22.400 22.400l1.700 1.700M7.900 24.100l1.700-1.700M22.400 9.600l1.700-1.700"/>', moon = '<path d="M25 19.500A10 10 0 0 1 12.500 7a10 10 0 1 0 12.500 12.500z"/>';
  return { sun, moon, cloud: `<g transform="translate(0 -1)">${c}</g>`, partday: low + '<path d="M16.300 8.700a4.800 4.800 0 1 1 7.300 6M20.500 2.500v1.800M28.500 10.500h1.800M14.800 4.800l1.300 1.300M26.200 4.800l-1.300 1.300"/>', partnight: low + '<path d="M16.800 8.300a7 7 0 0 1 4.700-5.300 6 6 0 0 0 7.600 7.700 7 7 0 0 1-4 4.700"/>',
    drizzle: up + fall("M13 22l-1.200 3.500M20 22l-1.200 3.500"), rain: up + fall("M11 22l-2 5.500M17 22l-2 5.500M23 22l-2 5.500"), heavy: up + fall("M9 21.500l-2.500 7M14 21.500l-2.500 7M19 21.500l-2.500 7M24 21.500l-2.500 7"),
    snow: up + dots("M10 23v.1M16 23v.1M22 23v.1M13 27.500v.1M19 27.500v.1"), heavysnow: up + dots("M8 22v.1M13.500 22v.1M19 22v.1M24.500 22v.1M10.700 25.500v.1M16.200 25.500v.1M21.700 25.500v.1M13.500 29v.1M19 29v.1"),
    ice: up + fall("M11 22l-2 5.500M23 22l-2 5.500") + dots("M16.500 23v.1M15.500 27.500v.1", "#ec4899"), fog: up + '<path d="M6 22.500h20M9 27h14"/>', storm: up + fall("M16.500 20.500l-3 4.500h4.500l-3 4.500", "var(--c2)") };
})();
function wxArt(f, day) {                   // the picture for one observation or forecast period
  const w = f.wxString || "", c = (f.clouds || []).map(q => q[0]);
  return /TS/.test(w) ? "storm" : /SN|SG|PL|GS|IC/.test(w) ? "snow" : /RA|DZ|SH|GR/.test(w) ? "rain" : /FG|BR|HZ|FU|DU|SA|VA/.test(w) ? "fog"
    : c.some(q => q === "BKN" || q === "OVC" || q === "VV") ? "cloud" : c.some(q => q === "FEW" || q === "SCT") ? (day ? "partday" : "partnight") : day ? "sun" : "moon";
}
const STORM_FL = 300;                      // GFS cloud built up by rising air counts as a storm from this top; lower ones are showers
// The weather in town by the hour (data/city/, tools/city_wx.py): a file per first letter of the airport code, fetched with the
// flight and again once an hour, so the phone has it offline. A sky digit's picture (or by day and by night) and its word.
const CITY = {}, CSKY = [[["sun", "moon"], ["Sunny", "Clear"]], [["partday", "partnight"], "Partly cloudy"], ["cloud", "Cloudy"], ["drizzle", "Light rain"], ["rain", "Rain"], ["heavy", "Heavy rain"], ["snow", "Snow"], ["heavysnow", "Heavy snow"], ["ice", "Freezing rain"], ["storm", "Thunderstorms"]];
function cityGet() {
  for (const a of D ? [D.from, D.to] : []) {
    const L = (a.code || "")[0], c = CITY[L]; if (!/^[A-Z]$/.test(L || "") || (c && Date.now() - c.at < 3600e3)) continue;
    CITY[L] = { at: Date.now(), j: c && c.j };
    fetch(`data/city/${L}.json`).then(r => r.ok ? r.json() : null).then(j => { if (j && j.a) { CITY[L].j = j; renderSoon(); } }).catch(() => {});
  }
}
// In town at a moment: { temp, art, word, gust km/h }, or null outside the hours the file has. Temperature is read between the hours.
function cityAt(a, ms) {
  const j = CITY[a.code[0]] && CITY[a.code[0]].j, c = j && j.a[a.code], x = c ? (ms / 1000 - j.t0) / 3600 : -1; if (!c || !(x >= 0) || x > c[0].length - 1) return null;
  const i = Math.floor(x), n = Math.round(x), day = sunElev(a.lat, a.lon, ms) > -0.833 ? 0 : 1, [art, word] = CSKY[c[1][n]], of = v => Array.isArray(v) ? v[day] : v;
  return { temp: Math.round(c[0][i] + ((c[0][i + 1] ?? c[0][i]) - c[0][i]) * (x - i)), art: of(art), word: of(word), gust: c[2][n] };
}
// The sky both sheets show: the airport's own forecast while it covers the moment, else GFS for the town, else the latest report; the
// temperature is GFS's. One answer, or Weather says cloudy where Airports says partly cloudy (Ryan, 28 Dec).
function townAt(a, ms) {
  const c = cityAt(a, ms), s = skyAt(a, ms), k = s && (s.fc || !c) ? s : c; return k && { art: k.art, word: k.word, temp: c ? c.temp : null, gust: c ? c.gust : 0 };
}
const deg = v => `${v}\u00b0`.replace("-", "\u2212"), wxPic = k => `<svg class="wxi" viewBox="0 0 32 32" aria-hidden="true">${WX_ART[k]}</svg>`;
// The Weather sheet: where you land (now, once landed) big on top with its next hours, then a line each for what matters on the way.
function drawWeather(st) {
  const P = D.points; if (P.length < 3) return; cityGet();
  const land = tOf(st, st.dur), over = st.t > st.dur, now = Date.now(), at = over && now - land < 864e5 ? Math.max(now, land) : land, tz = (AP && AP.get(D.to.code) || {}).tz, out = [];
  const name = a => esc(a.name || a.code), time = apClock, inn = t => rel(st, t - st.tc > 60 ? st.tc + Math.round((t - st.tc) / 5) * 5 : t).replace(" after takeoff", " in");   // to five minutes when over an hour off
  setProp($("wxTitle"), "textContent", `${D.to.name || D.to.code} ${at > land ? "now" : "when you land"}, ${time(at, tz)}`);
  const s = townAt(D.to, at), c = s && s.temp != null ? s : null;     // the airport's own forecast has no temperature hours ahead: the word is big instead
  if (s) out.push(`<div class="wxh"><div>${c ? `<b>${deg(c.temp)}</b>` : ""}<span${c ? "" : ' class="big"'}>${s.word}${c && c.gust >= 50 ? c.gust >= 75 ? ", very windy" : ", windy" : ""}</span></div>${wxPic(s.art)}</div>`);
  else out.push('<div class="wxh"><div><span class="big">No forecast yet</span></div></div>');
  { // the next hours there, on that town's own full hours
    const mm = +new Date(at).toLocaleTimeString("en-GB", { minute: "numeric", ...(tz && { timeZone: tz }) }), h0 = Math.floor(at / 60000) * 60000 + (mm ? 60 - mm : 0) * 60000, H = []; let was = "";
    for (const k of [0, 1, 2, 3, 4, 6, 8]) {
      const ms = h0 + k * 3600e3, v = townAt(D.to, ms); if (!v || v.temp == null) break;
      const [, n, ap] = new Date(ms).toLocaleTimeString([], { hour: "numeric", ...(tz && { timeZone: tz }) }).match(/^(\d+)\s*(.*)$/) || [0, "", ""]; H.push(`<div><small>${n}${ap && ap !== was ? " " + esc(ap) : ""}</small>${wxPic(v.art)}<b>${deg(v.temp)}</b></div>`); was = ap;
    }
    if (H.length > 2) out.push(`<div class="wxhr">${H.join("")}</div>`);
  }
  const L = [], add = (icon, title, sub, hot) => L.push(`<div class="wxl${hot ? " hot" : ""}">${uico(icon)}<div><b>${title}</b><small>${sub}</small></div></div>`);
  const flying = st.t >= 0 && !over, from = flying ? st.tc : 0, ahead = P.filter(p => p.t >= from - 3), runs = Q => { const r = []; for (const p of Q) { const l = r[r.length - 1]; if (l && p.t - l[1] <= 20) l[1] = p.t; else r.push([p.t, p.t]); } return r; };
  const when = ([a, b]) => `${inn(Math.max(a, from))}${b - Math.max(a, from) >= 10 ? ", for " + span(Math.round((b - Math.max(a, from)) / 5) * 5) : ""}`;
  if (!over && ahead.length) {
    if (ahead.some(p => p.top != null)) {    // storm cloud at your height, or passing under you
      const hi = runs(ahead.filter(p => p.fl >= 250 && p.top >= Math.max(STORM_FL, p.fl - 20))), lo = ahead.filter(p => p.top >= STORM_FL), more = hi.length > 2 ? `, ${hi.length - 1} more later` : hi[1] ? ", then " + when(hi[1]) : "";
      if (hi.length) add("storm", "Storms at your height", when(hi[0]) + more, true);
      else if (lo.length) add("storm", "Storms below you", `${when(runs(lo)[0])}, up to ${feet(Math.max(...lo.map(p => p.top)))}`);
      else add("storm", "No storms", "on your route");
    }
    const ft = v => Math.round(v / 1000);
    for (const { s: w, t0, t1, kind } of WXHITS.slice(0, 4)) add("warn", esc(kind), when([t0, t1]) + (w.top == null ? "" : `, ${w.base ? ft(w.base) + "\u2013" : "to "}${ft(w.top)}k ft`), true);
    if (!WXHITS.length && R && R.world && sgTried && (!SG || sigAge() > SIG_OLD)) add("warn", "Official warnings unknown", SG ? `list ${span(sigAge() / 60)} old` : "didn't load");
    { // the light outside, and what is under you at cruise
      const ms = p => tOf(st, p.t), up = ahead.map(p => sunUp(p, ms(p))), i = up.findIndex((u, k) => k && u !== up[k - 1]), e = i > 0 && ahead[i];
      let clear = 0, all = 0; for (const p of ahead) { const a = airAt(p, altFl(p.t)); if (a) { all++; clear += a.cloud >= 60 || a.under >= 70 ? 0 : a.under >= 30 ? 0.5 : 1; } }
      const f = all ? clear / all : 0, view = !all ? "" : f >= 0.75 ? "Mostly clear below" : f >= 0.35 ? "Some cloud below" : "Mostly cloud below", left = flying ? "to landing" : "all the way";
      const sunAt = e && clock(ms(e)) + (tz && tzClock(ms(e), tz) !== clock(ms(e)) ? " phone" : "");
      add(e ? (up[i] ? "sun" : "moon") : up[0] ? "sun" : "moon", e ? `${up[i] ? "Sunrise" : "Sunset"} ${inn(e.t)}` : `${up[0] ? "Daylight" : "Night"} ${left}`, [sunAt, view].filter(Boolean).join(" \u00b7 ") || "outside");
    }
    { // what the wind does to the flight's length, and a jet stream (100 kt or more)
      let saved = 0, mins = 0; const jet = [];
      for (let i = 0; i < ahead.length - 1; i++) {
        const p = ahead[i], q = ahead[i + 1]; if (!p.wind || p.fl < 250) continue;
        const dl = ((((q.lon - p.lon) + 540) % 360) - 180) * Math.cos(p.lat * rad), b = Math.atan2(dl, q.lat - p.lat), tw = p.wind[0] * Math.sin(b) + p.wind[1] * Math.cos(b), m = q.t - p.t; saved += m * tw / 485; mins += m; if (Math.hypot(...p.wind.slice(0, 2)) >= 100) jet.push(p);
      }
      const n = Math.round(Math.abs(saved)), j = runs(jet)[0]; if (mins >= 15) add("wind", n < 5 ? "Wind makes little difference" : saved > 0 ? "Tailwind" : "Headwind", (n < 3 ? "" : `${span(n)} ${saved > 0 ? "quicker" : "slower"}`) + (j ? `${n < 3 ? "J" : ", j"}et stream ${inn(Math.max(j[0], from))}` : n < 3 ? "on this flight" : ""));
    }
  }
  if (st.t < 0) { const o = townAt(D.from, st.tk), v = o && o.temp != null, z = (AP && AP.get(D.from.code) || {}).tz; if (o) add("takeoff", `${name(D.from)}: ${o.word.toLowerCase()}${v ? ", " + deg(o.temp) : ""}`, `at takeoff, ${time(st.tk, z)}`); }
  const html = out.join("") + (L.length ? `<h2>On the way</h2><div class="wxls">${L.join("")}</div>` : ""), box = $("wxFig");
  if (box.dataset.h !== html) { box.dataset.h = html; box.innerHTML = html; }
}
// ---------- the aircraft card: what flew this flight on recent days (tools/tracks.py, add_planes)
// ICAO type: [name, length m, span m, largest takeoff weight t, engines (p: propellers)]; makers' figures, the heaviest version.
const AC_TYPES = {
  A19N: ["Airbus A319neo", 33.8, 35.8, 76, 2], A20N: ["Airbus A320neo", 37.6, 35.8, 79, 2], A21N: ["Airbus A321neo", 44.5, 35.8, 97, 2],
  A318: ["Airbus A318", 31.4, 34.1, 68, 2], A319: ["Airbus A319", 33.8, 35.8, 76, 2], A320: ["Airbus A320", 37.6, 35.8, 78, 2], A321: ["Airbus A321", 44.5, 35.8, 94, 2],
  A306: ["Airbus A300-600", 54.1, 44.8, 172, 2], A332: ["Airbus A330-200", 58.8, 60.3, 242, 2], A333: ["Airbus A330-300", 63.7, 60.3, 242, 2],
  A338: ["Airbus A330-800neo", 58.8, 64, 251, 2], A339: ["Airbus A330-900neo", 63.7, 64, 251, 2], A343: ["Airbus A340-300", 63.7, 60.3, 277, 4], A346: ["Airbus A340-600", 75.4, 63.5, 380, 4],
  A359: ["Airbus A350-900", 66.8, 64.8, 283, 2], A35K: ["Airbus A350-1000", 73.8, 64.8, 322, 2], A388: ["Airbus A380-800", 72.7, 79.8, 575, 4],
  BCS1: ["Airbus A220-100", 35, 35.1, 63, 2], BCS3: ["Airbus A220-300", 38.7, 35.1, 71, 2],
  B712: ["Boeing 717-200", 37.8, 28.4, 55, 2], B733: ["Boeing 737-300", 33.4, 28.9, 63, 2], B734: ["Boeing 737-400", 36.4, 28.9, 68, 2], B735: ["Boeing 737-500", 31, 28.9, 61, 2],
  B737: ["Boeing 737-700", 33.6, 35.8, 70, 2], B738: ["Boeing 737-800", 39.5, 35.8, 79, 2], B739: ["Boeing 737-900", 42.1, 35.8, 85, 2],
  B37M: ["Boeing 737 MAX 7", 35.6, 35.9, 80, 2], B38M: ["Boeing 737 MAX 8", 39.5, 35.9, 82, 2], B39M: ["Boeing 737 MAX 9", 42.2, 35.9, 88, 2],
  B744: ["Boeing 747-400", 70.7, 64.4, 397, 4], B748: ["Boeing 747-8", 76.3, 68.4, 448, 4], B752: ["Boeing 757-200", 47.3, 38.1, 116, 2], B753: ["Boeing 757-300", 54.4, 38.1, 124, 2],
  B762: ["Boeing 767-200", 48.5, 47.6, 179, 2], B763: ["Boeing 767-300", 54.9, 47.6, 187, 2], B764: ["Boeing 767-400", 61.4, 51.9, 204, 2],
  B772: ["Boeing 777-200", 63.7, 60.9, 298, 2], B77L: ["Boeing 777-200LR", 63.7, 64.8, 348, 2], B773: ["Boeing 777-300", 73.9, 60.9, 299, 2], B77W: ["Boeing 777-300ER", 73.9, 64.8, 352, 2],
  B788: ["Boeing 787-8", 56.7, 60.1, 228, 2], B789: ["Boeing 787-9", 62.8, 60.1, 254, 2], B78X: ["Boeing 787-10", 68.3, 60.1, 254, 2],
  E170: ["Embraer E170", 29.9, 26, 39, 2], E75S: ["Embraer E175", 31.7, 26, 40, 2], E75L: ["Embraer E175", 31.7, 28.7, 40, 2], E190: ["Embraer E190", 36.2, 28.7, 52, 2], E195: ["Embraer E195", 38.7, 28.7, 52, 2],
  E290: ["Embraer E190-E2", 36.2, 33.7, 56, 2], E295: ["Embraer E195-E2", 41.5, 35.1, 62, 2], E145: ["Embraer ERJ-145", 29.9, 20, 24, 2],
  CRJ2: ["Bombardier CRJ200", 26.8, 21.2, 24, 2], CRJ7: ["Bombardier CRJ700", 32.5, 23.2, 34, 2], CRJ9: ["Bombardier CRJ900", 36.4, 24.9, 38, 2], CRJX: ["Bombardier CRJ1000", 39.1, 26.2, 42, 2],
  DH8C: ["Dash 8-300", 25.7, 27.4, 20, 2, "p"], DH8D: ["Dash 8-400", 32.8, 28.4, 30, 2, "p"], AT45: ["ATR 42-500", 22.7, 24.6, 19, 2, "p"], AT75: ["ATR 72-500", 27.2, 27.1, 23, 2, "p"], AT76: ["ATR 72-600", 27.2, 27.1, 23, 2, "p"],
  C919: ["COMAC C919", 38.9, 35.8, 79, 2], AJ27: ["COMAC C909", 33.5, 27.3, 44, 2], SU95: ["Sukhoi Superjet 100", 29.9, 27.8, 49, 2]
};
// [[day ms, type, registration]], newest first, one per flight; older route files only have the aircraft on their paths.
function planesOf(file) {
  if (!file || file.pair) return [];
  const rows = Array.isArray(file.planes) && file.planes.length ? file.planes : (file.tracks || []).filter(t => t.ac && t.day && !t.other).map(t => [t.day, t.ac]);
  return rows.map(([day, ac]) => { const [type, ...reg] = String(ac).split(" "); return [day, type, reg.join(" ")]; }).filter(p => /^[A-Z][A-Z0-9]{1,3}$/.test(p[1])).sort((a, b) => b[0] - a[0]);
}
// The type seen most on recent days (the newest of equals) and on how many of them: [type, days, of days].
function usualPlane(planes) {
  const n = {}; for (const p of planes) n[p[1]] = (n[p[1]] || 0) + 1;
  const top = Object.keys(n).sort((a, b) => n[b] - n[a])[0];   // keys keep the order first met: newest first
  return top ? [top, n[top], planes.length] : null;
}
function planeShape(len, span, eng, prop) {   // from above, to scale: the drawing is 80 m across, so sizes compare
  const L = len, h = span / 2, w = L * 0.045, y = v => (v - L / 2).toFixed(1), x = v => v.toFixed(1), sw = prop ? 0.02 : 0.2, e = [];
  const wing = (s, at, half, root, tip, sweep) => `M0 ${y(at)}L${x(s * half)} ${y(at + sweep)}V${y(at + sweep + tip)}L0 ${y(at + root)}z`;
  const at = prop ? 0.4 : 0.33;
  for (let i = 0; i < eng / 2; i++) for (const s of [-1, 1]) { const f = eng > 2 ? 0.36 + 0.3 * i : 0.32, l = L * 0.075; e.push(`<rect x="${x(s * h * f - w * 0.55)}" y="${y(L * at + sw * L * f - l * 0.6)}" width="${x(w * 1.1)}" height="${x(l)}" rx="${x(w * 0.4)}"/>`); }
  return `<svg class="acs" viewBox="-40 -40 80 80" aria-hidden="true"><path d="M0 ${y(0)}C${x(w)} ${y(L * 0.03)} ${x(w)} ${y(L * 0.08)} ${x(w)} ${y(L * 0.14)}V${y(L * 0.72)}L0 ${y(L)}L${x(-w)} ${y(L * 0.72)}V${y(L * 0.14)}C${x(-w)} ${y(L * 0.08)} ${x(-w)} ${y(L * 0.03)} 0 ${y(0)}z"/>${[-1, 1].map(s => `<path d="${wing(s, L * at, h, L * (prop ? 0.1 : 0.17), L * 0.035, sw * L)}"/><path d="${wing(s, L * 0.86, h * 0.34, L * 0.08, L * 0.03, L * 0.06)}"/>`).join("")}${e.join("")}</svg>`;
}
function drawAircraft() {
  const card = $("acCard"), P = R && R.world && !F.rev && Array.isArray(R.planes) ? R.planes : [], u = usualPlane(P);
  if (!u) { const none = '<div class="sub">Not known yet: no recent flights of this number seen.</div>'; if (card.dataset.h !== none) { card.dataset.h = none; $("acBox").innerHTML = none; } setProp(card, "hidden", !(R && R.world)); return; }
  const [type, n, of] = u, t = AC_TYPES[type], chip = (k, v, title) => `<span class="apk" title="${title}">${apIco(k)}${v}</span>`;
  const html = `<div class="ac1">${t ? planeShape(...t.slice(1, 3), t[4], t[5]) : ""}<div><div class="acn">${esc(t ? t[0] : type)}</div><div class="apc">` +
    (n < of ? `<span class="tag" title="Days on this type, of the recent flights seen">${n} of ${of} days</span>` : "") +
    (t ? chip("size", `${Math.round(t[1])} × ${Math.round(t[2])} m`, "Length × wingspan") + chip("mass", `${t[3]} t`, "Largest takeoff weight: heavier aircraft feel bumps less") : "") + `</div></div></div>` +
    `<div class="acf">` + P.slice(0, 6).map(([day, ty, reg]) => {
      const when = new Date(day).toLocaleDateString([], { weekday: "short", day: "numeric" }), text = `<span class="sub">${esc(when)}</span><b>${esc(reg || ty)}</b>${reg && ty !== type ? `<span class="tag">${esc(ty)}</span>` : ""}`;
      return `<a${reg ? ` href="https://www.jetphotos.com/registration/${encodeURIComponent(reg)}" target="_blank" rel="noopener noreferrer" title="Photos of ${esc(reg)}"` : ""}>${text}</a>`; }).join("") + `</div>`;
  if (card.dataset.h !== html) { card.dataset.h = html; $("acBox").innerHTML = html; }
  setProp(card, "hidden", false);
}
// ---------- map zoom: the buttons, a two-finger pinch, and dragging once zoomed in
let MAPT = null;                           // the minute of the flight the map's time slider is set to; null = now
let MAPA = null, PLAY = null;              // the All times tab: the moment shown (ms; null = now), and the timer while it plays
const allTab = () => !!((S.mapAll || R && R.none) && WX && WX.times && WX.times.length > 1 && R && R.world);
// The moment the map shows. Flight tab: a minute of the flight. All times tab: any moment the forecast covers.
// tv: the minute of the flight (kept within it); ring: whether to mark where the flight is then.
function mapMoment(st) {
  if (allTab()) {
    const T0 = Date.parse(WX.times[0].utc), T1 = Date.parse(lastMap().utc);
    const when = Math.max(T0, Math.min(T1, MAPA != null ? MAPA : Date.now())), tv = mOf(st, when);
    return { all: true, when, T0, T1, tv: Math.max(0, Math.min(st.dur, tv)), ring: tv >= 0 && tv <= st.dur, set: MAPA != null };
  }
  const tv = MAPT != null ? MAPT : st.tc;
  return { all: false, when: tOf(st, tv) - (st.sh || 0), tv, ring: MAPT != null, set: MAPT != null };
}
// The Flight tab's slider is stretched at both ends: the climb and the descent each take a fifth of its length
// (TS_END), however long the flight, so takeoff and landing are as easy to set as the cruise. Positions 0..TS_N.
const TS_N = 1000, TS_END = 0.2;
function tsEnds(dur) {
  const a = Math.min((R && R.climb_min) || 25, dur / 2), b = Math.min((R && R.descent_min) || 30, dur / 2);
  return a / dur >= TS_END || b / dur >= TS_END || dur <= 0 ? null : [a, b];   // a short flight stays even
}
function tsMin(p, dur) {                   // slider position -> minute of the flight
  const e = tsEnds(dur), f = Math.max(0, Math.min(1, p / TS_N));
  if (f >= 1) return dur; if (!e) return f * dur;
  return f < TS_END ? f / TS_END * e[0] : f > 1 - TS_END ? dur - (1 - f) / TS_END * e[1] : e[0] + (f - TS_END) / (1 - 2 * TS_END) * (dur - e[0] - e[1]);
}
function tsPos(t, dur) {                   // minute of the flight -> slider position
  const e = tsEnds(dur); t = Math.max(0, Math.min(dur, t));
  if (!e) return Math.round(dur > 0 ? t / dur * TS_N : 0);
  const f = t < e[0] ? t / e[0] * TS_END : t > dur - e[1] ? 1 - (dur - t) / e[1] * TS_END : TS_END + (t - e[0]) / (dur - e[0] - e[1]) * (1 - 2 * TS_END);
  return Math.round(f * TS_N);
}
const tsFrac = (t, dur) => {                // the same, as an unrounded share of the slider's length
  const e = tsEnds(dur); t = Math.max(0, Math.min(dur, t)); if (!e) return dur > 0 ? t / dur : 0;
  return t < e[0] ? t / e[0] * TS_END : t > dur - e[1] ? 1 - (dur - t) / e[1] * TS_END : TS_END + (t - e[0]) / (dur - e[0] - e[1]) * (1 - 2 * TS_END);
};
const fromNow = ms => { const d = (ms - Date.now()) / 60000; return Math.abs(d) < 1 ? "now" : d > 0 ? `in ${span(d)}` : `${span(-d)} ago`; };
function playStop() { clearTimeout(PLAY); PLAY = null; }
function playStep() {                      // half an hour a step, waiting for each map to come in
  if (PLAY && !allTab() && D) {            // Flight tab: 10 min of the flight a step
    const st = current(), t = Math.min(st.dur, (MAPT != null ? MAPT : st.tc) + 10); MAPT = t; mapSoon();
    if (t >= st.dur) return playStop(); PLAY = setTimeout(playStep, 200); return;
  }
  if (!PLAY || !allTab() || !LAYER) return playStop();
  const mm = mapMoment(current()), next = Math.min(mm.T1, mm.when + 30 * 60000);
  layerWant(LAYER, next); layerWant(LAYER, next + 3 * 3600e3);   // and the map after, ahead of time
  const [a, b] = bracket(LAYER.T, next);
  if (LAYER.tl[a] && LAYER.tl[b]) { MAPA = next; mapSoon(); if (next >= mm.T1) return playStop(); }
  PLAY = setTimeout(playStep, 200);
}
const MTOP = 26;                           // the flat map's middle sits this much lower, clear of the buttons along its top
const MV = { key: "", z: 1, lon: null, lat: null, s: 1, k0: 1, cLon: 0, cLat: 0, follow: true };   // follow: a zoomed map stays centred on you until you drag it
// px, py: the point to zoom on (a pinch's middle, the mouse), in the map's own pixels; else its middle.
// In flight a zoom keeps following you; otherwise it stays on what you are looking at.
function zoomBy(f, px, py) {
  if (S.globe) {
    const z0 = MV.gz || 1, z = Math.max(g3() ? 0.6 : 1, Math.min(gzMax(), z0 * f)); if (z === z0) return; MV.gz = z;
    const st = D ? current() : null; if (!st || st.t < 0 || st.t > st.dur || allTab()) MV.follow = false;
    if (g3()) { if ((!MV.follow || MV.gAll) && px != null) { const at = z => gMid(MV.gR1 * z, MV.gp, MV.gH); gMove((MV.gW / 2 - px) * (z / z0 - 1), py - at(z) - (py - at(z0)) * z / z0, MV.gR1 * z); } mapSoon(); return; }
    if (!MV.follow && MV.ginv && MV.glon != null && px != null) {   // the place under the fingers stays under them; from the view as it is now, as several steps can come before it is drawn
      const a = MV.glat * rad; gHold(px - MV.ginv.cx, MV.ginv.cy - py, { r: MV.gR1 * z0, l0: MV.glon * rad, sp0: Math.sin(a), cp0: Math.cos(a) }, MV.gR1 * z); }
    mapSoon(); return;
  }
  const zMax = MV.s && MV.W ? Math.max(12, MV.W / 0.4 / (MV.s / MV.z * (MV.k0 || 1))) : 12;   // in to 12x the route, or to about 40 km across (an airport's approach)
  const z = Math.max(MV.zMin || 1, Math.min(zMax, MV.z * f)); if (z === MV.z) return;   // out to the whole world
  const st = D ? current() : null, flying = st && st.t >= 0 && st.t <= st.dur, M = MV.inv, r = z / MV.z;
  if (!flying || allTab()) MV.follow = false;
  if (!MV.follow && M && MV.W) {
    if (z <= 1 && r < 1) { MV.lon = null; MV.lat = null; }   // back out to the whole route or the world: centred again
    else {                                 // the place under the point stays under it
      const x = px == null ? MV.W / 2 : px, y = py == null ? MV.H / 2 + MTOP : py, s2 = M.s * r;
      const lo = M.lo0 + (x - M.ox) / (M.k0 * M.s), la = M.la1 - (y - M.oy) / M.s;
      MV.lon = lo - (x - MV.W / 2) / (M.k0 * s2); MV.lat = Math.max(-85, Math.min(85, la + (y - MV.H / 2 - MTOP) / s2));
      if (MV.mLon != null) MV.lon = MV.mLon + ((MV.lon - MV.mLon + 540) % 360) - 180;
    }
  } else if (MV.lon == null && z > 1) { MV.lon = MV.cLon; MV.lat = MV.cLat; }
  MV.z = z; mapSoon();
}
const gzMax = () => MV.gR1 ? Math.max(16, MV.gW / (0.36 * rad) / MV.gR1) : 16;   // the globe goes in as far as the flat map: about 40 km across
// Turns the globe so that what is at u, v (from its middle, y up) in view G is there again with the radius r.
function gHold(u, v, G, r) {
  const X = u / G.r, Y = v / G.r, q = X * X + Y * Y; if (q > 0.95) return;   // off the globe, or at its rim
  const Z = Math.sqrt(1 - q), A = G.cp0 * Y + G.sp0 * Z, C = Math.sqrt(1 - A * A), lon = G.l0 + Math.atan2(X, G.cp0 * Z - G.sp0 * Y);
  const sd = u / r / C, y = v / r; if (!(Math.abs(sd) < 0.98)) return;       // too near a pole
  const B = C * Math.sqrt(1 - sd * sd), n = Math.hypot(A, B); if (Math.abs(y) >= n) return;
  const la = (Math.acos(y / n) - Math.atan2(B, A)) / rad; if (Math.abs(la) > GLAT) return;
  MV.glat = la; MV.glon = (((lon - Math.asin(sd)) / rad) % 360 + 540) % 360 - 180;
}
const GLAT = 88;                           // the globe turns this far north and south
// The globe on the whole route: its middle in the middle, as large as fits between the buttons.
function gFit() {
  if (D.none) return { z: 1, ...D.home };
  const c = trackAt(D.duration_min / 2), r1 = MV.gR1 || 150, s0 = Math.sin(c.lat * rad), c0 = Math.cos(c.lat * rad); let z = gzMax();
  for (const p of D.points) { const a = p.lat * rad, d = (p.lon - c.lon) * rad, k = Math.cos(a) * Math.cos(d);
    if (s0 * Math.sin(a) + c0 * k <= 0.1) { z = 1; break; }
    z = Math.min(z, (MV.gW / 2 - 56) / r1 / Math.abs(Math.cos(a) * Math.sin(d)), (MV.gH / 2 - MTOP - 60) / r1 / Math.abs(c0 * Math.sin(a) - s0 * k)); }
  return { z: Math.max(1, z), lon: c.lon, lat: c.lat };
}
// ---------- the globe seen at an angle (g3): MV.gp is the tilt (0 straight down). North is always up: it spins about its axis like a
// globe on a stand and never rolls. The place looked at (MV.glat, MV.glon) stays in the middle; one finger moves it, two tilt and zoom.
const gTilt0 = () => { gTall(); return Math.max(0.6, 1 - GG3.km / 25000); };   // the first tilt: a long flight, seen from further out, less, or the land beyond it is over the horizon
const GPLIM = [0.25, 1.3], G3H = [0.5, 1, 1.6, 2.4];
// Where the place looked at stands on the screen, from the top: MTOP under the middle, but with the horizon in view the globe moves
// up under the buttons, or to the middle of the space if it would leave more empty below it than above.
function gMid(r, p, H) {
  const m = H / 2 + MTOP, s = r * Math.sin(p), gap = m + s - r * (1 + gTall(r / (MV.gR1 || r))) - 2 * MTOP - 6; return m - Math.max(0, Math.min(gap, (gap - (H - m - s - r)) / 2));
}
// The axes of the screen on the sphere: right, up and towards the viewer (and the ground's own: ahead, and the place looked at).
function gAxes(lat, lon, p) {
  const la = lat * rad, lo = lon * rad, sa = Math.sin(la), ca = Math.cos(la), so = Math.sin(lo), co = Math.cos(lo), sp = Math.sin(p), cp = Math.cos(p);
  const n = [-sa * co, -sa * so, ca], u = [ca * co, ca * so, sa], mix = (a, x, c, y) => a.map((v, i) => v * x + c[i] * y);
  return { R: [-so, co, 0], U: mix(n, cp, u, sp), V: mix(u, cp, n, -sp), u };
}
// The ground moves with the finger. Near a pole a sideways step would spin the whole globe, so there it turns by the finger only so fast.
function gMove(dx, dy, r) {
  const lim = x => Math.max(-0.5, Math.min(0.5, x)), c = Math.max(0.35, Math.cos(g3() ? MV.gp || 0 : 0)), k = Math.max(Math.cos(MV.glat * rad), Math.min(0.5, 0.5 * (MV.gR1 || r) / r));
  MV.glon = ((MV.glon - lim(dx / r) / k / rad) % 360 + 540) % 360 - 180; MV.glat = Math.max(-GLAT, Math.min(GLAT, MV.glat + lim(dy / r / c) / rad));
}
// The latitude to look at so that the place q stands n points higher on the screen: seen at an angle the ground is foreshortened, so step by step.
function gLift(q, n) {
  const la = q.lat * rad, lo = q.lon * rad, v = [Math.cos(la) * Math.cos(lo), Math.cos(la) * Math.sin(lo), Math.sin(la)], r = MV.gR || 150, p = g3() ? MV.gp || 0 : 0, a = MV.glat;
  const y = () => { const U = gAxes(MV.glat, MV.glon, p).U; return -r * (U[0] * v[0] + U[1] * v[1] + U[2] * v[2]); }, y0 = y();
  let b = a, top = y0;                     // at the globe's side edge a place can't be lifted so far: then only as far as it goes
  for (let i = 0; i < 20; i++) { const left = y0 - n - top; if (left > -0.5) break; gMove(0, Math.max(-60, left), r); const t = y(); if (t > top - 0.5) break; top = t; b = MV.glat; }
  MV.glat = a; return b;
}
// Seen at an angle, with the time slider moved: the globe stays still, so that what moves is the turbulence, and only follows once the
// flight would leave the screen.
function gKeep(p, r, W, H) {
  const mx = Math.min(56, W / 5), my = Math.min(70, H / 5), la = p.lat * rad, lo = p.lon * rad, mid = gMid(r, MV.gp, H), v = [Math.cos(la) * Math.cos(lo), Math.cos(la) * Math.sin(lo), Math.sin(la)], dot = a => a[0] * v[0] + a[1] * v[1] + a[2] * v[2];
  const there = () => { MV.glat = Math.max(-GLAT, Math.min(GLAT, p.lat)); MV.glon = p.lon; };
  for (let n = 0; n < 12; n++) {
    const A = gAxes(MV.glat, MV.glon, MV.gp); if (dot(A.V) <= 0.05) return there();
    const x = r * dot(A.R), y = r * (Math.sin(MV.gp) - dot(A.U)), dx = Math.max(mx - W / 2, Math.min(W / 2 - mx, x)) - x, dy = Math.max(my + 2 * MTOP - mid, Math.min(H - mid - my / 2, y)) - y;   // from the middle
    if (Math.abs(dx) + Math.abs(dy) < 0.5) return; gMove(dx, dy, r);
  }
  there();                                 // past a pole, which it can't be moved over
}
const gTurn = dp => { MV.gp = Math.max(GPLIM[0], Math.min(GPLIM[1], (MV.gp || gTilt0()) + dp)); mapSoon(); };
// How far up the top of the forecast stands, as a share of the Earth's radius: at true scale (0.2%) nothing could be seen. More for a
// longer flight, which is seen from further out.
function gTall(z) {
  if (GG3.pts !== D.points) { let km = 0; const P = D.points; for (let i = 1; i < P.length; i++) km += gcKm(P[i - 1], P[i]); GG3.pts = D.points; GG3.km = km; }
  return Math.max((250 + 0.13 * GG3.km) / 6371, z ? 0.13 / Math.max(1, z) : 0) * G3H[S.v3h != null ? S.v3h : 1];   // and enough to see from as far out as the zoom z
}
// The whole globe with the turbulence standing on it, over the place looked at now.
function gWhole() { const p = 0.35; return { p, z: Math.max(0.6, Math.min((MV.gW / 2 - 8) / (1 + gTall(1)), (MV.gH / 2 - MTOP - 8) / (1 + Math.sin(p))) / (MV.gR1 || 150)) }; }
const GG3 = { pts: null, km: 0 };
// The whole flight, with north up. A flight over the top of the world, or one nearly half way round from north to south, would have an end
// behind the globe: then from another side, or less tilted, whichever shows it largest.
function gFit3() {
  if (D.none) return { ...gWhole(), ...D.home };
  const GP = gTilt0(), c = trackAt(D.duration_min / 2), LL = D.levels_fl, r1 = MV.gR1 || 150, w = (MV.gW || 400) / 2 - (MV.gW > 600 ? 70 : 46), up = 20, hh = (MV.gH || 500) / 2 - MTOP - 24 - up, h = gTall() * Math.max(...D.points.map(p => altFl(p.t))) / LL[LL.length - 1];
  const key = [GP, w, hh, r1, h, c.lat, c.lon, gzMax()].join(); if (GG3.fit && GG3.fit.key === key && GG3.fit.pts === D.points) return Object.assign({}, GG3.fit.o);   // asked for at every drawing
  const Q = D.points.map(p => { const la = p.lat * rad, lo = p.lon * rad; return [Math.cos(la) * Math.cos(lo), Math.cos(la) * Math.sin(lo), Math.sin(la)]; });
  const from = (lat, lon, p) => {          // the size that fits, then the middle of what is drawn in the middle, a little up: a notice may stand at the foot
    const o = { lat, lon, p, z: 1, see: 1 };
    for (let n = 0; n < 6; n++) {
      const A = gAxes(o.lat, o.lon, p), dot = (a, q) => a[0] * q[0] + a[1] * q[1] + a[2] * q[2], s0 = Math.sin(p); let x0 = 9, x1 = -9, y0 = 9, y1 = -9; o.see = 1;
      for (const q of Q) { const x = dot(A.R, q), y = dot(A.U, q); o.see = Math.min(o.see, dot(A.V, q)); for (const g of [1, 1 + h]) { x0 = Math.min(x0, x * g); x1 = Math.max(x1, x * g); y0 = Math.min(y0, y * g - s0); y1 = Math.max(y1, y * g - s0); } }
      o.z = Math.max(0.6, Math.min(gzMax(), 2 * w / r1 / Math.max(1e-6, x1 - x0), 2 * hh / r1 / Math.max(1e-6, y1 - y0)));
      if (n < 5) { o.lat = Math.max(-GLAT, Math.min(GLAT, o.lat + ((y0 + y1) / 2 - up / r1 / o.z) / Math.cos(p) / rad)); o.lon = ((o.lon + Math.max(-0.5, Math.min(0.5, (x0 + x1) / 2 / Math.max(0.15, Math.cos(o.lat * rad)))) / rad) % 360 + 540) % 360 - 180; }
    }
    return o;
  };
  let o = from(c.lat, c.lon, GP);
  if (o.see < 0.08) for (const p of [GP, (GP + 0.35) / 2, 0.35]) for (let k = 0; k < 12; k++) { const q = from(c.lat, c.lon + k * 30, p); if (q.see < 0.08 ? q.see > o.see : o.see < 0.08 || q.z > o.z * 1.05) o = q; }
  GG3.fit = { key, pts: D.points, o }; return Object.assign({}, o);
}
const gShow = o => { MV.glat = o.lat; MV.glon = o.lon; MV.gz = o.z; MV.gp = o.p; };
function panBy(dx, dy) {
  MV.follow = false;
  if (S.globe) {                           // turn the globe: drag right and the world turns right
gMove(dx, dy, MV.gR || 150); mapSoon(); return;
  }
  MV.lon = MV.cLon - dx / (MV.k0 * MV.s); if (MV.mLon != null) MV.lon = MV.mLon + ((MV.lon - MV.mLon + 540) % 360) - 180;   // stays within the drawn copies of the world
  MV.lat = Math.max(-85, Math.min(85, MV.cLat + dy / MV.s)); MV.cLon = MV.lon; MV.cLat = MV.lat; mapSoon();
}
{
  const canTilt = () => !!(S.globe && viewNow() === "globe" && !GG.failed && R && R.world);
  CAMS.map = { move: panBy, zoom: zoomBy, turns: canTilt, north: () => 0, tap: pickAt, untap: () => { PICK = null; mapSoon(); }, home: () => $("zFit").click(),
    turn: (db, dp) => { if (!dp) return; if (!g3()) { S.g3 = true; save("wtd:state", S); MV.gp = GPLIM[0]; PICK = null; render(); } gTurn(dp); } };   // tilts only: Ryan disliked it turning. Straight down, tilting it is the tilt button
  mapHands($("map"), CAMS.map); camButtons(() => CAMS.map, $("zIn"), $("zOut"));
  // The flat map to the zoom z, about lon and lat: the middle travels as the scale does, so it zooms on one place.
  const share = (a, b, e) => { const z = a * (b / a) ** e; return [z, Math.abs(b / a - 1) < 0.01 ? e : (1 / z - 1 / a) / (1 / b - 1 / a)]; };
  const flatFly = (z1, lon, lat, done) => { const z0 = MV.z, x = MV.cLon, y = MV.cLat, dx = ((lon - x + 540) % 360 + 360) % 360 - 180; MV.follow = false;
    moFly(CAMS.map, e => { const [z, k] = share(z0, z1, e); MV.z = z; MV.lon = x + dx * k; MV.lat = y + (lat - y) * k; mapSoon(); }, () => { done(); mapSoon(); }); };
  const gFly = (o, done) => {              // the globe to the view o (as gShow's), the shorter way round, north up all the way
    const a = { lat: MV.glat, lon: MV.glon, p: MV.gp || 0, z: MV.gz || 1 }, dl = ((o.lon - a.lon + 540) % 360 + 360) % 360 - 180; MV.follow = false;
    moFly(CAMS.map, e => { const [z, k] = share(a.z, o.z, e); if (e >= 1) gShow(o); else gShow({ lat: a.lat + (o.lat - a.lat) * k, lon: ((a.lon + dl * k + 540) % 360 + 360) % 360 - 180, p: a.p + (o.p - a.p) * e, z }); mapSoon(); }, () => { if (done) done(); mapSoon(); }); };
  $("pickX").addEventListener("click", () => { PICK = null; mapSoon(); });
  $("pickDel").addEventListener("click", () => { if (PICK && PICK.here != null) hereDel(PICK.here); });
  $("hereMap").addEventListener("click", hereAsk);
  $("zFit").addEventListener("click", () => {
    if (g3()) { gFly(gFit3()); return; }
    if (S.globe) { gFly(Object.assign(gFit(), { p: 0 })); return; }
    flatFly(1, MV.mLon, MV.mLat, () => { MV.z = 1; MV.lon = null; MV.lat = null; MV.follow = true; });
  });
  document.querySelectorAll("[data-view]").forEach(b => b.addEventListener("click", () => {
    const v = b.dataset.view; if (v === viewNow()) return; moStop();
    S.view3 = v === "3d"; S.globe = v === "globe"; save("wtd:state", S); PICK = null;
    ovShow(false); render();
  }));
  $("status").addEventListener("click", e => { if ($("status").classList.contains("guess") && e.target.closest(".r")) $("flyBtn").click(); });
  $("zWorld").addEventListener("click", () => { if (S.globe) { const w = g3() ? gWhole() : { z: 1, p: 0 }, f = MV.follow && !g3(); gFly({ lat: MV.glat, lon: MV.glon, z: w.z, p: w.p }, () => { MV.follow = f; }); return; } flatFly(MV.zMin || 1, MV.mLon, 0, () => { MV.z = MV.zMin || 1; MV.lon = null; MV.lat = null; MV.follow = true; }); });
  $("gTilt").addEventListener("click", () => { moStop();   // seen at an angle, or straight down; the same place either way
    S.g3 = S.g3 === false; save("wtd:state", S); PICK = null; ovShow(false);
    if (g3() && MV.glat != null) { if ((MV.gz || 1) > 1.01) { MV.gp = gFit3().p; } else { const c = gFit3(); if (MV.follow) Object.assign(c, { lat: MV.glat, lon: MV.glon }); gShow(c); } }
    else MV.gz = Math.max(1, MV.gz || 1);
    render();
  });
  $("gNear").addEventListener("click", () => { const v3 = viewNow() === "3d"; if (v3) S.v3near = !v3Near(); else S.g3near = !S.g3near; save("wtd:state", S); viewSync(); (v3 ? v3Soon : mapSoon)(); });
  $("gTall").addEventListener("click", () => { S.v3h = ((S.v3h != null ? S.v3h : 1) + 1) % G3H.length; save("wtd:state", S); (viewNow() === "3d" ? v3Soon : mapSoon)(); });
  $("zMe").addEventListener("click", () => { const z = MV.z > 1 ? MV.z : 3;   // from the whole route it goes closer, as Now does
    if (allTab()) { const st = current(), me = st.at || trackAt(st.tc); if (S.globe) gFly({ lat: me.lat, lon: me.lon, p: MV.gp || 0, z: MV.gz || 1 }); else flatFly(z, me.lon, me.lat, () => {}); return; }   // there once, without following
    const m = S.globe ? MV.lastMe : MV.then, on = () => { MV.follow = true; MV.gAll = false; }; if (!m) { on(); mapSoon(); } else if (S.globe) gFly({ lat: m.lat, lon: m.lon, p: MV.gp || 0, z: MV.gz || 1 }, on); else flatFly(z, m.lon, m.lat, on); });
  $("layerMine").addEventListener("click", () => { xvShow(null, current().fl); S.layerFl = null; save("wtd:state", S); mapSoon(); });
  // the layers menu: icons that turn map overlays on and off (saved)
  // which views each layer reaches (data-v in index.html: f flat map, g globe, t the globe seen at an angle, d 3D view, c the altitude chart, which
  // is always on screen): the menu lists only the layers that change something you can see
  const ovSync = () => {
    const cur = viewNow()[0] === "3" ? "d" : g3() ? "t" : viewNow()[0];
    document.querySelectorAll(".ov[data-v]").forEach(b => setProp(b, "hidden", !b.dataset.v.includes(cur) && (D && D.none || !b.dataset.v.includes("c"))));
    document.querySelectorAll(".ov[data-ov]").forEach(b => b.setAttribute("aria-pressed", String(ov(b.dataset.ov))));
    $("ovReliefV").textContent = "×" + texag(); $("ovRelief").setAttribute("aria-pressed", String(ov("terrain")));
  };
  const ovShow = open => { $("ovMenu").hidden = !open; $("ovBtn").setAttribute("aria-expanded", String(open)); if (open) ovSync(); };
  $("ovBtn").addEventListener("click", () => ovShow($("ovMenu").hidden));
  for (const id of ["map", "v3"]) $(id).addEventListener("pointerdown", () => { if (!$("ovMenu").hidden) ovShow(false); });
  $("ovRelief").addEventListener("click", () => {   // steps the terrain's stretch (and turns the terrain on)
    S.texag = ov("terrain") ? ((S.texag != null ? S.texag : 1) + 1) % TEX.length : (S.texag != null ? S.texag : 1);
    S.ov = Object.assign({}, S.ov, { terrain: true }); save("wtd:state", S); ovSync(); render();
  });
  document.querySelectorAll(".ov[data-ov]").forEach(b => b.addEventListener("click", () => {
    const k = b.dataset.ov;
    if (k === "wind") { S.windOn = !S.windOn; if (S.windOn && LAYER) layerWind(LAYER); }
    else S.ov = Object.assign({}, S.ov, { [k]: !ov(k) });
    save("wtd:state", S); ovSync(); if (k === "maybe" || k === "terrain" || k === "cloud" || k === "jet") render(); else mapSoon();
  }));
  $("mapT").addEventListener("input", () => {
    if (allTab()) { playStop(); MAPA = Date.parse(WX.times[0].utc) + Number($("mapT").value) * 60000; }
    else { playStop(); MAPT = tsMin(Number($("mapT").value), current().dur); xvShow(MAPT, altFl(MAPT)); }
    mapSoon();
  });
  let was = null;                          // the Flight tab's zoom, while the 2 days tab shows the whole route
  const tab = all => {
    if (all !== !!S.mapAll) {              // 2 days: the map stays put, and a view that followed you opens out to the route
      if (all && MV.follow) { was = { z: MV.z, key: MV.key }; MV.z = Math.min(1, MV.z); MV.lon = MV.lat = null; MV.follow = false; }
      else if (!all && was && was.key === MV.key) { MV.z = was.z; MV.follow = true; was = null; }
    }
    ovShow(false); S.mapAll = all; save("wtd:state", S); playStop(); MAPA = null; render();
  };
  $("tabFlight").addEventListener("click", () => tab(false));
  $("tabAll").addEventListener("click", () => tab(true));
  // back to the present: the slider returns to now and the map goes to where the clock (or GPS) puts you
  $("mapNow").addEventListener("click", () => {
    if (allTab()) { playStop(); MAPA = null; mapSoon(); return; }
    MAPT = null; MV.follow = true; if (MV.z < 3) MV.z = 3;
    if (S.mode === "manual") { S.mode = "auto"; $("mode").value = "auto"; save("wtd:state", S); }
    { const st = current(); xvShow(st.tc, st.fl); } render();
  });
  apGestures($("xs"), xvMove);
  $("xs").addEventListener("pointerdown", e => XV.down.add(e.pointerId)); for (const ev of ["pointerup", "pointercancel", "lostpointercapture"]) $("xs").addEventListener(ev, e => { if (XV.down.delete(e.pointerId) && XV.z > 1) xsSoon(); });
  $("xsFit").addEventListener("click", () => { XV.z = 1; XV.x = XV.y = 0; xsSoon(); });
}

// quick: a redraw for a gesture on the map, without the text under it. With the globe on,
// only the globe is drawn; the flat map's parts are skipped.
function drawMap(st, quick) {
  const [gMap, W, H] = sizeCanvas($("map"), dprNow()), P = D.points, g = gMap, flat = viewNow() === "flat";
  const lonsU = [P[0].lon]; for (let i = 1; i < P.length; i++) { const d = ((P[i].lon - lonsU[i - 1] + 540) % 360) - 180; lonsU.push(lonsU[i - 1] + d); }
  const lats = P.map(p => p.lat), m = 3;
  const la0 = Math.min(...lats) - m, la1 = Math.max(...lats) + m, lo0 = Math.min(...lonsU) - m, lo1 = Math.max(...lonsU) + m;
  const k0 = Math.cos(((la0 + la1) / 2) * Math.PI / 180), sx = (W - 88) / ((lo1 - lo0) * k0), sy = Math.max(60, H - 2 * MTOP - 24) / (la1 - la0), s1 = D.none ? Math.max(W / 360 / k0, H / 150) : Math.min(sx, sy);   // no flight: the world, filling the screen
  const key = D.from.code + D.to.code; if (MV.key !== key) { MV.key = key; PICK = null; MV.z = 1; MV.lon = null; MV.lat = null; MV.glon = null; MV.gp = null; MV.gz = 1; MV.follow = true; MV.auto = false; }
  if (!MV.auto && !allTab() && st.t >= 0 && st.t <= st.dur) { MV.auto = true; MV.z = Math.max(1, Math.min(6, st.dur / 150)); MV.follow = true; }   // in flight the map opens on you, about two and a half hours wide
  // the zoom counts from the size that fits the route: a zoomed map keeps its size when the route changes (past routes arriving, another runway)
  if (MV.s1 && MV.s1 !== s1 && MV.sKey === key && MV.z !== 1) MV.z *= MV.s1 / s1; MV.s1 = s1; MV.sKey = key;
  const me = st.at || trackAt(st.tc);
  if (MAPT != null && MAPT > st.dur) MAPT = null;
  const mm = mapMoment(st), tv = mm.tv, then = mm.ring ? youAt(st, tv) : me, when = mm.when;   // the moment the map shows
  { const t = $("mapTabs"); setProp(t, "hidden", !(R && R.world && WX) || !!R.none); setProp($("tabFlight"), "ariaSelected", String(!mm.all)); setProp($("tabAll"), "ariaSelected", String(mm.all));
    setProp($("mapNow"), "className", "sb" + (mm.set ? "" : " idle")); }   // always shown, same size; faded when already at now
  if (mm.all) { setProp($("mapT"), "step", "1"); setProp($("mapT"), "max", String(Math.round((mm.T1 - mm.T0) / 60000))); setProp($("mapT"), "value", String(Math.round((when - mm.T0) / 60000))); }
  else { setProp($("mapT"), "step", "1"); setProp($("mapT"), "max", String(TS_N)); setProp($("mapT"), "value", String(tsPos(tv, st.dur))); }
  layerWant(LAYER, when);
  { const out = $("mapTOut");
    // two short lines in a box of fixed size (.sl), so the row never changes height or width
    const top = mm.all ? new Date(when).toLocaleDateString([], { weekday: "short" }) : `+${hm(tv)}`, sub = clock(when + (mm.all ? 0 : st.sh || 0));
    if (out.dataset.v !== top + sub) { out.dataset.v = top + sub; const a = document.createElement("span"), c = document.createElement("span"); c.className = "sub"; a.textContent = top; c.textContent = sub; out.title = top + " · " + sub; out.replaceChildren(a, c); } }
  tracks(st, mm); legendSync(st);
  // zooming out below 1 goes as far as the whole world (the maps reach WX.lat north and south)
  const wLat = WX ? WX.lat : 80, sW = Math.min((W - 16) / (360 * k0), (H - 16) / (2 * wLat));
  MV.zMin = Math.min(1, sW / s1); if (MV.z < MV.zMin) MV.z = MV.zMin;
  if (MV.z > 1 && MV.follow && !mm.all) { MV.lon = then.lon + 360 * Math.round(((lo0 + lo1) / 2 - then.lon) / 360); MV.lat = then.lat; }
  const wf = MV.z < 1 && MV.zMin < 1 ? (MV.z - MV.zMin) / (1 - MV.zMin) : 1;   // 1 at the route's view, 0 at the world's
  const s = s1 * MV.z, cLon = MV.lon == null ? (lo0 + lo1) / 2 : MV.lon, cLat = MV.lat == null ? ((la0 + la1) / 2) * wf : MV.lat;
  MV.s = s; MV.k0 = k0; MV.cLon = cLon; MV.cLat = cLat; MV.mLon = (lo0 + lo1) / 2; MV.mLat = (la0 + la1) / 2; MV.then = then;
  const ox = W / 2 - (cLon - lo0) * k0 * s, oy = H / 2 + MTOP - (la1 - cLat) * s, mid = cLon;
  idle("zFit", MV.z === 1 && MV.lon == null); idle("zWorld", MV.z <= MV.zMin + 1e-6); idle("zMe", MV.z > 1 && MV.follow);
  const X = lo => ox + (lo + 360 * Math.round((mid - lo) / 360) - lo0) * k0 * s, Y = la => oy + (la1 - la) * s;
  const Xraw = lo => ox + (lo - lo0) * k0 * s;
  MV.inv = { ox, oy, lo0, la1, k0, s }; MV.W = W; MV.H = H; MV.pxy = PICK && [PICK.x != null && Math.abs(Xraw(PICK.x) - W / 2) <= W / 2 ? Xraw(PICK.x) : X(PICK.lon), Y(PICK.lat)];   // for taps: screen back to a place
  const lay = R && R.world && LAYER ? LAYER : null;   // always shown: the whole world at the slider's altitude and time
  const flown = ov("paths") && R && R.world && R.tracks ? R.tracks : [];
  setProp($("layerBox"), "hidden", !lay || cut3()); setProp($("v3Box"), "hidden", !lay || !cut3());
  if (lay) {
    const k = layerLevel(st), LL = D.levels_fl, f = $("layerFl"); setProp(f, "min", String(LL[0])); setProp(f, "max", String(LL[LL.length - 1])); setProp(f, "value", String(k));
    const yf = S.layerFl == null ? layerYou(st) : null, low = yf != null && yf < LL[0] - 5;   // under the lowest forecast level: say where you are
    { const a = (k * 100).toLocaleString(), b = "ft" + (S.layerFl != null || D.none ? "" : low ? " · lowest" : !mm.all && (mm.set ? mm.ring : st.t >= 0 && st.t <= st.dur) ? " · you" : " · cruise"), fly = !D.none && S.layerFl != null && k !== Math.round(st.fl), o = $("layerOut");
      if (o.dataset.v !== a + "|" + b + "|" + fly) {
        o.dataset.v = a + "|" + b + "|" + fly; const x = document.createElement("span"), y = document.createElement("span"); y.className = "sub"; x.textContent = a; y.textContent = b; o.title = a + " " + b;
        if (fly) {
          const btn = document.createElement("button"); btn.type = "button"; btn.className = "ib fly"; ico(btn, "check", "", "Fly at " + feet(k));
          btn.addEventListener("click", e => { e.stopPropagation(); const fl = layerLevel(current()), key = offKey(), prev = { alts: S.alts && S.alts.slice(), alt: S.alt, fl: S.fl }; S.layerFl = null; altPut({ fl, ...(altDown() ? { dn: 1 } : {}) }); updUndo(`${feet(fl)} set.`, () => { if (offKey() !== key) return; S.alts = prev.alts; S.alt = prev.alt; S.fl = prev.fl; altSync(prev.alt); }); });
          o.replaceChildren(x, y, btn);
        } else o.replaceChildren(x, y);
      } }
    setProp($("layerMine"), "className", "sb" + (S.layerFl == null ? " idle" : ""));
  }
  if (flat) {
  {                                        // one shape in degrees, drawn scaled for each copy of the world on screen; finer as it zooms in
    g.fillStyle = css("--land");
    if (WIDE.matches) flatGround(g, W, H, s, k0, lo0 - ox / (k0 * s), la1 + oy / s, dprNow()); else {
    const area = [1 / s, lo0 - ox / (k0 * s), lo0 + (W - ox) / (k0 * s), la1 - (H - oy) / s, la1 + oy / s, shift => g.transform(k0 * s, 0, 0, -s, ox + (shift - lo0) * k0 * s, oy + la1 * s)];
    landFill(g, ...area); if (ov("terrain")) terrFill("map", g, ...area); waterFill(g, ...area); }
  }
  const snap = !lay && snapFits(st, when) ? SNAP : null, geo = lay || (snap && snap.meta.geo);
  if (geo) {
    // only the cells on screen, so a zoomed map never stretches the whole world to tens of thousands of pixels
    // (a phone's graphics chip can refuse that), and only those are worked out
    const cw = geo.step * k0 * s, ch = geo.step * s, yT = Y(geo.la1), r0 = Math.max(0, Math.floor(-yT / ch)), r1 = Math.min(geo.ny, Math.ceil((H - yT) / ch));
    const parts = [];
    if (r1 > r0) for (const sh of [-360, 0, 360]) {
      const xL = Xraw(geo.lo0 + sh), c0 = Math.max(0, Math.floor(-xL / cw)), c1 = Math.min(geo.nx, Math.ceil((W - xL) / cw));
      if (c1 > c0) parts.push([xL, c0, c1]);
    }
    const sub = parts.length ? Math.max(1, Math.min(Math.max(2, Math.ceil(cw / 2)), Math.floor(Math.sqrt(2.5e5 / ((parts[0][2] - parts[0][1] + 6) * (r1 - r0 + 6)))))) : 1;   // about a pixel per two on screen, within a budget
    const fine = lay && parts.length === 1 && cw >= FINE ? layerFine(lay, layerLevel(st), when, [parts[0][1], parts[0][2], r0, r1], sub) : null;
    const stripes = (un, rs, put) => { const [a, b, c, d] = un.box; drawStripes(g, W, H, Xraw(0), Y(0), s, rs.map(([x, y, kx, ky]) => [x + a * kx, y + b * ky, x + c * kx, y + d * ky]), put); };
    if (fine) { const a = [parts[0][0] + fine.c0 * cw, yT + fine.r0 * ch, fine.w * cw, fine.h * ch]; g.imageSmoothingEnabled = true; g.drawImage(fine.cv, ...a); if (fine.un.cv) stripes(fine.un, [[a[0], a[1], a[2] / fine.cv.width, a[3] / fine.cv.height]], x => x.drawImage(fine.un.cv, ...a)); }
    const img = fine || !parts.length ? null : lay ? layerImage(lay, layerLevel(st), when, [Math.min(...parts.map(q => q[1])), Math.max(...parts.map(q => q[2])), r0, r1]) : snap.cv;
    if (img) {                             // smoothed, so the 0.5 degree cells read as soft areas rather than blocks
      g.imageSmoothingEnabled = true; g.imageSmoothingQuality = "high";
      const all = (x, im) => { for (const [xL, c0, c1] of parts) x.drawImage(im, c0, r0, c1 - c0, r1 - r0, xL + c0 * cw, yT + r0 * ch, (c1 - c0) * cw, (r1 - r0) * ch); };
      all(g, img); if (lay && LIMG.un.cv) stripes(LIMG.un, parts.map(q => [q[0], yT, cw, ch]), x => all(x, LIMG.un.cv));
      g.imageSmoothingQuality = "low";
    }
  }
  const spanLon = W / (k0 * s);            // degrees across the screen: regions and smaller cities as you zoom in
  for (const [name, on, alpha, width] of [["regions", ov("regions") && spanLon < 70, 0.4, 0.7], ["borders", ov("borders"), 0.75, 1]]) {
    if (!on) continue; geoGet(name); const path = geoPath(name); if (!path) continue;
    g.save(); g.strokeStyle = css("--sub"); g.globalAlpha = alpha;
    for (const shift of [-360, 0, 360]) {
      const xa = Xraw(-180 + shift), xb = Xraw(180 + shift); if (xb < 0 || xa > W) continue;
      g.save(); g.transform(k0 * s, 0, 0, -s, ox + (shift - lo0) * k0 * s, oy + la1 * s); g.lineWidth = width / s; g.stroke(path); g.restore();
    }
    g.restore();
  }
  const sigs = R && R.world && ov("warn") ? sigLive(when) : [];   // warnings in force now, as outlines with an icon
  for (const sg of sigs) {
    const hz = HAZ[sg.hazard]; g.save(); g.strokeStyle = hz[1]; g.fillStyle = hz[1]; g.lineWidth = 1.5; g.setLineDash([5, 3]); g.beginPath();
    const x0 = X(sg.pts[0][1]);
    sg.pts.forEach(([la, lo], i) => { const x = x0 + ((((lo - sg.pts[0][1]) + 540) % 360) - 180) * k0 * s, y = Y(la); i ? g.lineTo(x, y) : g.moveTo(x, y); });
    g.closePath(); g.stroke(); g.globalAlpha = 0.08; g.fill(); g.globalAlpha = 1;
    g.restore();
  }
  MV.sxy = [];                              // the icons on screen: to tap, and for the cities' names to keep off
  for (const sg of sigMarks(sigs, s, () => k0)) {   // icons chosen the same way wherever the map is moved
    const x = X(sg._c[1]), y = Y(sg._c[0]); if (x > -20 && x < W + 20 && y > -20 && y < H + 20) { MV.sxy.push([x, y, sg]); hazIcon(g, sg.hazard, x, y, HAZ[sg.hazard][1]); } }
  drawBolts(g, when, s, (la, lo) => [X(lo), Y(la), 1], W, H);
  { const kR = layerLevel(st); for (const r of repLive(when)) { const x = X(r[1]), y = Y(r[0]); if (x > -8 && x < W + 8 && y > -8 && y < H + 8) repMark(g, x, y, r, kR); } }
  if (ov("cities")) {                       // chosen at a zoom a quarter-step below this one, so a pinch only spreads them
    const sb = Math.pow(2, Math.floor(Math.log2(s) * 4) / 4), sp = W / (k0 * sb), rk = sp > 140 ? 1 : sp > 70 ? 2 : sp > 30 ? 3 : sp > 12 ? 4 : 5;
    drawCities(g, W, H, citySel(rk, (la, lo) => lo * k0 * sb, la => -la * sb, "f" + k0.toFixed(4) + ":" + sb, D.none ? [] : [[P[0].lat, P[0].lon], [P[P.length - 1].lat, P[P.length - 1].lon]]), (la, lo) => [X(lo), Y(la)], MV.sxy);
  }
  const wd0 = lay && R.wind_levels_fl && S.windOn ? windGrid(lay, when) : null;
  if (wd0) {    // wind arrows at the slider's level and moment
    const wd = wd0, WL = R.wind_levels_fl, fl = Math.max(WL[0], Math.min(WL[WL.length - 1], layerLevel(st))), [j0, j1, wj] = bracket(WL, fl);
    const stride = Math.max(1, Math.ceil(30 / (wd.ws * s))), cell = wd.ws * s * stride;
    g.save(); g.strokeStyle = css("--sub"); g.fillStyle = css("--sub"); g.globalAlpha = 0.65; g.lineWidth = 1.2;
    for (let y = 0; y < wd.wy; y += stride) for (let x = 0; x < wd.wx; x += stride) {
      const i = y * wd.wx + x, u = wd.u[j0][i] * (1 - wj) + wd.u[j1][i] * wj, v = wd.v[j0][i] * (1 - wj) + wd.v[j1][i] * wj, sp = Math.hypot(u, v);
      if (sp < 30) continue;
      const px = Xraw(wd.lo0 + (x + 0.5) * wd.ws), py = Y(wd.la0 + (y + 0.5) * wd.ws); if (px < -20 || px > W + 20 || py < -20 || py > H + 20) continue;
      const len = Math.min(cell * 0.95, cell * 0.95 * sp / 150 + 5), ux = u / sp, uy = -v / sp, ex = px + ux * len / 2, ey = py + uy * len / 2;
      g.beginPath(); g.moveTo(px - ux * len / 2, py - uy * len / 2); g.lineTo(ex, ey); g.stroke();
      g.beginPath(); g.moveTo(ex, ey); g.lineTo(ex - ux * 5 - uy * 2.5, ey - uy * 5 + ux * 2.5); g.lineTo(ex - ux * 5 + uy * 2.5, ey - uy * 5 - ux * 2.5); g.closePath(); g.fill();
    }
    g.restore();
  }
  g.strokeStyle = css("--line"); g.lineWidth = 1; g.font = "11px B612,system-ui,sans-serif"; g.fillStyle = css("--sub");
  { // gridlines across whatever is on screen, sparser when zoomed out to the world
    const vL = cLon - W / 2 / (k0 * s), vR = cLon + W / 2 / (k0 * s), vB = Math.max(-80, cLat - H / 2 / s), vT = Math.min(80, cLat + (H / 2 + MTOP) / s), gs = MV.z < 0.6 ? 30 : 10;
    for (let la = Math.ceil(vB / gs) * gs; la <= vT; la += gs) { g.beginPath(); g.moveTo(0, Y(la)); g.lineTo(W, Y(la)); g.stroke(); g.fillText(`${Math.abs(la)}°${la < 0 ? "S" : la > 0 ? "N" : ""}`, 4, Y(la) - 3); }
    for (let lo = Math.ceil(vL / gs) * gs; lo <= vR; lo += gs) { g.beginPath(); g.moveTo(Xraw(lo), 0); g.lineTo(Xraw(lo), H); g.stroke(); }
  }
  const thin = (pts, dash) => {            // a thin line through [lat, lon] points, lifted where it wraps
    g.save(); g.strokeStyle = css("--sub"); g.lineWidth = 1.5; g.globalAlpha = 0.7; g.setLineDash(dash); g.beginPath();
    let px = null;
    for (const [la, lo] of pts) { const x = X(lo); px != null && Math.abs(x - px) < W / 2 ? g.lineTo(x, Y(la)) : g.moveTo(x, Y(la)); px = x; }
    g.stroke(); g.restore();
  };
  if (!D.none) {
  flown.forEach(t => thin(t.pts, []));
  for (const a of ov("paths") ? D.alts || [] : []) {          // the other flown routes, coloured where they would be rough
    g.lineWidth = 2; g.lineCap = "round";
    for (let i = 0; i < a.points.length - 1; i++) {
      const p = a.points[i], q = a.points[i + 1], c = cat(edrAt2(a.points, i, altHand() ? altFl((p.t + q.t) / 2) : (p.fl + q.fl) / 2));
      if (c < 1) continue;
      const x0 = X(p.lon), x1 = X(q.lon); if (Math.abs(x1 - x0) > W / 2) continue;
      g.strokeStyle = catColor(c); g.beginPath(); g.moveTo(x0, Y(p.lat)); g.lineTo(x1, Y(q.lat)); g.stroke();
    }
  }
  if (flown.length) thin(Array.from({ length: 41 }, (_, i) => { const p = gcPoint(D.from, D.to, i / 40); return [p.lat, p.lon]; }), [4, 5]);
  g.lineCap = "round"; g.lineJoin = "round"; g.lineWidth = 6; g.strokeStyle = css("--card");   // a pale edge, so the line stands out from the shading
  g.beginPath(); P.forEach((q, i) => i ? g.lineTo(Xraw(lonsU[i]), Y(q.lat)) : g.moveTo(Xraw(lonsU[i]), Y(q.lat))); g.stroke();
  g.lineWidth = 3.5;
  const dash = dashOf(P, 111.2 / s);
  for (let i = 0; i < P.length - 1; i++) {
    const tm = (P[i].t + P[i + 1].t) / 2, x = Xraw(lonsU[i]), y = Y(P[i].lat), dx = Xraw(lonsU[i + 1]) - x, dy = Y(P[i + 1].lat) - y;
    g.strokeStyle = catColor(Math.max(0, cat(edrAt(tm, altFl(tm))))); g.lineCap = guessed(P[i]) ? "butt" : "round";
    g.beginPath(); for (const [a, b] of dash(i)) { g.moveTo(x + dx * a, y + dy * a); g.lineTo(x + dx * b, y + dy * b); } g.stroke();
  }
  { // hour marks: a tick across the line each hour after takeoff, with the hours gone and, where there is room, the clock time
    const at = m => { const [i0, i1, w] = bracket(P, m, "t"); return [Xraw(lonsU[i0] + (lonsU[i1] - lonsU[i0]) * w), Y(P[i0].lat + (P[i1].lat - P[i0].lat) * w)]; };
    const ends = [at(0), at(st.dur)];
    g.save(); g.strokeStyle = css("--ink"); g.fillStyle = css("--ink"); g.lineWidth = 1.5; g.lineCap = "butt"; g.font = "10px B612,system-ui,sans-serif"; g.textBaseline = "middle";
    for (let h = 1; h * 60 < st.dur; h++) {
      const [x, y] = at(h * 60), [xa, ya] = at(h * 60 - 5), [xb, yb] = at(Math.min(st.dur, h * 60 + 5));
      if (ends.some(e => Math.hypot(e[0] - x, e[1] - y) < 22)) continue;
      let nx = -(yb - ya), ny = xb - xa; const n = Math.hypot(nx, ny) || 1; nx /= n; ny /= n; if (nx < 0) { nx = -nx; ny = -ny; }   // across the line, pointing east
      g.beginPath(); g.moveTo(x - nx * 5, y - ny * 5); g.lineTo(x + nx * 5, y + ny * 5); g.stroke();
      const lx = x + nx * 9, ly = y + ny * 9;
      if (!hourFits(h, st.dur, 24, (a, b) => { const p = at(a), q = at(b); return Math.hypot(p[0] - q[0], p[1] - q[1]); }) || ends.some(e => lx > e[0] - 30 && lx < e[0] + 90 && ly > e[1] - 12 && ly < e[1] + 26)) continue;   // too crowded, or on top of an airport's name and wind
      g.save(); g.lineWidth = 3; g.lineJoin = "round"; g.strokeStyle = css("--card"); g.strokeText(`+${h}h`, lx, ly); g.restore(); g.fillText(`+${h}h`, lx, ly);
    }
    g.restore();
  }
  { const at = (p, i) => [Xraw(lonsU[i]), Y(p.lat)];
    for (const [i, name] of [[0, D.from.code], [P.length - 1, D.to.code]]) apLabel(g, ...at(P[i], i), ...leaves(P, at, i > 0), name, W, H); }
  }
  }
  if (!quick && !D.none) {
  drawAircraft();
  drawAirports(st);
  // warnings on the route, and the wind along it
  const sm = $("sigMsg"), hits = R && R.world ? sigOnRoute(st) : []; sm.textContent = ""; sm.hidden = !(R && R.world && (SG || sgTried)) || st.t > st.dur;
  if (R && R.world && !sm.hidden) {
    const applies = ({ s: sg, t0, t1 }) => (st.t > st.dur || t1 >= st.tc - 2) && tOf(st, t0) <= sg.to * 1000;
    const live = hits.filter(applies), other = hits.length - live.length;
    const alt = sg => sg.top != null ? `, ${sg.base ? feet(sg.base / 100) + " to " : "up to "}${feet(sg.top / 100)}` : "";
    const kind = sigKind;
    for (const q of hits) q.kind = kind(q.s);
    const h = document.createElement("b"), age = sigAge(), old = age > SIG_OLD, ago = span(age / 60) + " old";
    // "none" only from a list that is fresh and reaches the flight: warnings come out a few hours ahead at most
    h.textContent = live.length ? `Official warnings on your route${old ? ` (list ${ago})` : ""}:` : !SG ? "Official warnings didn't load."
      : old ? `Official warnings unknown: the list is ${ago}.` : st.tk > (SG.fetched + 4 * 3600) * 1000 ? "Official warnings come out in the last hours before takeoff." : "No official warnings on your route.";
    sm.appendChild(h); if (!live.length && SG && !old) { const a = document.createElement("span"); a.className = "sub"; a.textContent = " " + ago; sm.appendChild(a); }
    live.slice(0, 6).forEach(({ s: sg, t0, t1 }) => {
      const d = document.createElement("div");
      d.innerHTML = '<svg class="i" aria-hidden="true"><use href="#i-warn"/></svg><span></span>'; d.firstChild.style.color = HAZ[sg.hazard][1];
      d.lastChild.textContent = `${kind(sg)}${alt(sg)} · ${rel(st, Math.max(t0, st.t > st.dur ? t0 : st.tc))}${t1 > t0 ? " for " + span(t1 - Math.max(t0, st.t > st.dur ? t0 : st.tc)) : ""} · in force until ${clock(sg.to * 1000)}`;
      sm.appendChild(d);
    });
    if (other) { const f = document.createElement("div"); f.className = "sub"; f.textContent = `${other} other${other > 1 ? "s" : ""} nearby ${other > 1 ? "are" : "is"} behind you or will have ended before you get there.`; sm.appendChild(f); }
    const x = live[0]; note("warnTop", "warn", x ? `${kind(x.s)} ${st.t >= 0 && x.t0 <= st.tc && x.t1 - st.tc >= 5 ? "for " + span(x.t1 - st.tc) : rel(st, Math.max(x.t0, st.t > st.dur ? x.t0 : st.tc))}${x.s.top == null ? "" : `, ${x.s.base ? Math.round(x.s.base / 1000) + "–" : "to "}${Math.round(x.s.top / 1000)}k ft`}` + (live.length > 1 ? ` +${live.length - 1}` : "") : "");
  } else note("warnTop", "warn", "");
  WXHITS = sm.hidden ? [] : hits.filter(h => (st.t > st.dur || h.t1 >= st.tc - 2) && tOf(st, h.t0) <= h.s.to * 1000);
  if (SHEET === "wx") drawWeather(st);
  // did earlier flights go round the rough air? (scored by the site against the forecast issued before each)
  const av = (R && R.world && R.tracks ? R.tracks : []).filter(t => t.avoid && t.day), ab = $("avoidBox"); ab.textContent = ""; ab.hidden = !av.length; $("avoidWrap").hidden = !av.length;
  if (av.length) {
    let better = 0, worse = 0; const most = Math.max(1, ...av.slice(0, 7).flatMap(t => [t.avoid.flown.light, t.avoid.direct.light])) * 1.35;   // leaves room for the minutes after the longest bar
    ab.innerHTML = '<div>Bumpy minutes forecast: on the path flown (top) and the straight line (bottom)</div>';
    av.slice(0, 7).forEach(t => {
      const a = t.avoid, score = x => x.light + 2 * x.moderate, diff = score(a.direct) - score(a.flown); if (diff >= 15) better++; else if (diff <= -15) worse++;
      const d = document.createElement("div"), bar = x => `<div class="avb"><i style="width:${x.moderate / most * 100}%;background:var(--c2)"></i><i style="width:${Math.max(0, x.light - x.moderate) / most * 100}%;background:var(--c1)"></i><span>${x.light} min</span></div>`;
      d.className = "avr"; d.title = `${a.extra_km} km further than the straight line, up to ${a.off_km} km from it`;
      d.innerHTML = `<b>${esc(new Date(t.day).toLocaleDateString([], { day: "numeric", month: "short", timeZone: "UTC" }))}</b><div>${bar(a.flown)}${bar(a.direct)}</div>`;
      ab.appendChild(d);
    });
    const v = document.createElement("div"); v.style.marginTop = "4px";
    v.textContent = (better > worse && better >= 2 ? "On these days the flown paths were mostly smoother than the straight line in the forecast." : worse > better && worse >= 2 ? "On these days the flown paths were mostly rougher than the straight line, so the route doesn't look chosen for turbulence." : "No clear sign either way yet.") +
      " A few flights can't prove much.";
    ab.appendChild(v);
  }
  }
  if (flat) {
  if (mm.ring) {                            // where the flight is at the slider's time
    g.save(); g.strokeStyle = css("--ink"); g.lineWidth = 2; g.setLineDash([3, 3]); g.beginPath(); g.arc(X(then.lon), Y(then.lat), 8, 0, 7); g.stroke(); g.restore();
  }
  if (!D.none) hereDraw(g, (la, lo) => { const x = X(lo), y = Y(la); return x > -20 && x < W + 20 && y > -20 && y < H + 20 ? [x, y] : null; });
  if (PICK) pickMark(g, ...MV.pxy);
  if (!D.none) { // you: a blue dot with a white edge and a pointer the way the flight is heading
    const x = X(me.lon), y = Y(me.lat), a = trackAt(Math.max(0, st.tc - 3)), b = trackAt(Math.min(st.dur, st.tc + 3));
    const hx = X(b.lon) - X(a.lon), hy = Y(b.lat) - Y(a.lat), hn = Math.hypot(hx, hy);
    g.fillStyle = css("--you"); g.strokeStyle = "#fff"; g.lineWidth = 3; g.lineJoin = "round";
    if (hn > 0.01 && st.t >= 0 && st.t <= st.dur) {
      const ux = hx / hn, uy = hy / hn;
      g.beginPath(); g.moveTo(x + ux * 17, y + uy * 17); g.lineTo(x - uy * 7 + ux * 5, y + ux * 7 + uy * 5); g.lineTo(x + uy * 7 + ux * 5, y - ux * 7 + uy * 5); g.closePath(); g.stroke(); g.fill();
    }
    g.beginPath(); g.arc(x, y, 8, 0, 7); g.stroke(); g.fill();
  }
  }
  if (!quick && $("mapNote")) $("mapNote").textContent = (fresh ? "Blue dot: you (GPS)." : "Blue dot: you (schedule).") + " Ring: you at the slider's time. Shading: blue light, orange moderate, red severe; stripes: less sure. Line: your altitude." +
    (flown.length ? " Thin: recent paths. Dashed: shortest path." : "") + " Dashed outlines: warnings." + (land ? "" : " Coastlines load online.") + (ov("terrain") ? " Terrain ×" + texag() + ": AWS open terrain tiles." : "");
  if (viewNow() === "globe") drawGlobe(gMap, W, H, st, { then, when, me, fresh, ring: mm.ring, tv, flown });
  showPick(st, when, W, H);
  MV.when = when; MV.tv = tv; draw3D(st);
}

// Where no receiver heard the flight, its route is a guess: dashed on the maps, as on the airports' map. The dashes are fixed to the
// flight's minutes and only halve or double with the zoom (km: ground a screen point covers), so none slides while the map moves.
// dash(P, km, i): the parts of the way from P[i] to the next to draw, as shares of it.
const guessed = p => p.rw ? !!p.gap : !!p.gs;
function dashOf(P, km) {
  const n = P.length - 1, d = P[n].t || 1; let len = 0; for (let i = 0; i < n; i += 4) len += gcKm(P[i], P[Math.min(n, i + 4)]);
  let u = 0.625; while (u * len / d / km < 11 && u < 640) u *= 2;
  return i => { const a = P[i].t, b = P[i + 1].t, w = b - a; if (!guessed(P[i]) || !(w > 0)) return [[0, 1]];
    const out = []; for (let k = Math.floor(a / u); k * u < b; k++) { const x = Math.max(0, (k * u - a) / w), y = Math.min(1, ((k + 0.6) * u - a) / w); if (y > x) out.push([x, y]); } return out; };
}
function listPatches(st) {
  const P = D.points, out = [];
  let cur = null;
  for (const p of P) {
    const c = cat(edrAt(p.t, altHand() ? altFl(p.t) : p.fl));
    if (c >= 1 && p.fl > 0) {
      if (cur && cur.c === c && p.t - cur.t1 <= 10) cur.t1 = p.t;
      else { if (cur) out.push(cur); cur = { c, t0: p.t, t1: p.t }; }
    } else if (cur) { out.push(cur); cur = null; }
  }
  if (cur) out.push(cur);
  const el = $("patches"); el.textContent = "";
  const spread = () => {                   // the same question asked of every route this flight flew recently
    const A = (D.alts || []).filter(a => a.points.some(p => p.edr.some(v => v != null))); if (A.length < 2) return;
    const worst = A.map(a => { let m = 0, mins = 0; for (let i = 0; i < a.points.length - 1; i++) { const p = a.points[i]; if (p.fl <= 0) continue; const c = cat(edrAt2(a.points, i, altHand() ? altFl(p.t) : p.fl)); if (c > m) m = c; if (c >= 2) mins += a.points[i + 1].t - p.t; } return { m, mins }; });
    const count = k => worst.filter(w => w.m === k).length, parts = [];
    [[3, "severe at worst"], [2, "moderate at worst"], [1, "light at worst"], [0, "smooth throughout"]].forEach(([k, label]) => { if (count(k)) parts.push(`${label} on ${count(k)}`); });
    const rough = worst.filter(w => w.m >= 2).map(w => w.mins), d = document.createElement("div"); d.style.marginTop = "8px"; d.className = "sub";
    d.textContent = `On the ${A.length} routes this flight took recently: ${parts.join(", ")}.`;
    el.appendChild(d);
  };
  const ahead = [];                         // what is still to come; bumps a few minutes apart are one stretch, called by the worst of it
  for (const o of out) {
    if (st.t <= st.dur && o.t1 < st.t - 2) continue;
    const l = ahead[ahead.length - 1];
    if (l && o.t0 - l.t1 <= 10) { l.t1 = o.t1; l.c = Math.max(l.c, o.c); } else ahead.push({ ...o });
  }
  $("patchH").textContent = R && swapped ? "Example: a flight leaving now" : st.t < 0 || st.t > st.dur ? "Rough patches at your altitude" : "Coming up at your altitude";
  if (!ahead.length) {
    el.textContent = !D.points.some(p => p.edr.some(v => v != null)) ? "No forecast for this flight's time." : out.length ? "Smooth for the rest of the flight." : "Smooth for the whole flight.";
    spread(); return;
  }
  ahead.slice(0, 8).forEach(s => {
    const row = document.createElement("div"), chip = document.createElement("i"), txt = document.createElement("span"), on = st.t >= s.t0 && st.t <= s.t1 && st.t <= st.dur;
    row.className = "p"; chip.style.background = catColor(s.c);
    const b = document.createElement("b"); b.textContent = SAYS[s.c];
    txt.append(b, ` · ${on ? "now, " + span(s.t1 - st.t + 5) + " more" : rel(st, s.t0)} · ${on ? "" : "about " + span(s.t1 - s.t0 + 5) + " · "}${clock(tOf(st, s.t0))}`);
    row.append(chip, txt); el.appendChild(row);
  });
  if (ahead.length > 8) { const m = document.createElement("div"); m.className = "sub"; m.textContent = `…and ${ahead.length - 8} more later.`; el.appendChild(m); }
  spread();
}

// ---------- GPS
let gpsSaved = 0;
function gpsStart() {
  if (!("geolocation" in navigator)) { $("gpsMsg").textContent = "This browser has no GPS access."; return; }
  if (!isSecureContext) { $("gpsMsg").textContent = "GPS needs the https:// version of this page."; return; }
  $("gpsMsg").textContent = "Waiting for GPS… (a window helps)";
  watchId = navigator.geolocation.watchPosition(p => {
    const ts = p.timestamp || Date.now(), kind = takeFix(p.coords, ts), alt = p.coords.altitude;
    $("gpsMsg").textContent = kind === "poor" ? "Weak GPS: try a window." : `GPS ${clock(ts)}` + (kind === "air" ? (alt != null ? ` · ${(Math.round(alt * 3.28084 / 100) * 100).toLocaleString()} ft` : "")
      : kind === "gate" ? ` · at ${D.from.code}` : kind === "landed" ? ` · at ${D.to.code}` : " · not on this flight, so not used");
    ico($("gpsBtn"), "gps", "GPS", "Stop GPS"); $("gpsBtn").classList.toggle("on", kind === "air" || kind === "gate" || kind === "landed");   // green while fixes are used
    if (Date.now() - gpsSaved > 30000) { gpsSaved = Date.now(); save("wtd:state", S); }
    render();
  }, e => {
    $("gpsMsg").textContent = e.code === 1 ? "Location blocked: allow it in Chrome's site settings." :
      e.code === 3 ? "No fix yet: try a window." : "No GPS fix yet.";
    if (e.code === 1) { navigator.geolocation.clearWatch(watchId); watchId = null; S.gps = false; save("wtd:state", S); ico($("gpsBtn"), "gps", "GPS", "Start GPS"); $("gpsBtn").classList.remove("on"); }
  }, { enableHighAccuracy: true, maximumAge: 30000, timeout: 120000 });
  S.gps = true; save("wtd:state", S); ico($("gpsBtn"), "x", "GPS", "Stop GPS");
}
function gpsStop() {
  if (watchId != null) navigator.geolocation.clearWatch(watchId);
  watchId = null; S.gps = false; save("wtd:state", S);
  ico($("gpsBtn"), "gps", "GPS", "Start GPS"); $("gpsBtn").classList.remove("on"); $("gpsMsg").textContent = "";
}
$("gpsBtn").addEventListener("click", () => watchId == null ? gpsStart() : gpsStop());

// ---------- any flight, cut from the official maps that the site mirrors
// data/wafs/ holds one file per forecast time (8 flight levels and the storm cover,
// stacked) plus index.json. The page reads the values along the route itself, so
// choosing a flight needs no workflow run. The files are named by forecast run too, so
// one never changes once written and the phone can keep it.
let WX = null, AP = null, WF = load("wtd:wf"), worldRun = 0;
const tiles = new Map(), rad = Math.PI / 180;
const xyz = p => { const a = p.lat * rad, b = p.lon * rad; return [Math.cos(a) * Math.cos(b), Math.cos(a) * Math.sin(b), Math.sin(a)]; };
const angle = (A, B) => Math.acos(Math.max(-1, Math.min(1, A[0] * B[0] + A[1] * B[1] + A[2] * B[2])));
const gcKm = (a, b) => 6371 * angle(xyz(a), xyz(b));
function gcPoint(a, b, f) {
  const A = xyz(a), B = xyz(b), w = angle(A, B);
  if (w < 1e-9) return { lat: a.lat, lon: a.lon };
  const k0 = Math.sin((1 - f) * w) / Math.sin(w), k1 = Math.sin(f * w) / Math.sin(w), v = [0, 1, 2].map(i => k0 * A[i] + k1 * B[i]);
  return { lat: Math.atan2(v[2], Math.hypot(v[0], v[1])) / rad, lon: Math.atan2(v[1], v[0]) / rad };
}
// Evenly spaced points along a path, so that distance along it stands for time.
function densify(pts, stepKm = 60) {
  const d = [0]; for (let i = 1; i < pts.length; i++) d.push(d[i - 1] + gcKm(pts[i - 1], pts[i]));
  const total = d[d.length - 1], n = Math.max(2, Math.ceil(total / stepKm) + 1), out = [];
  for (let q = 0, j = 1; q < n; q++) {
    const s = total * q / (n - 1); while (j < pts.length - 1 && d[j] < s) j++;
    const seg = d[j] - d[j - 1], p = gcPoint(pts[j - 1], pts[j], seg > 0 ? (s - d[j - 1]) / seg : 0); if (pts[j - 1].gs) p.gs = 1; out.push(p);
  }
  return out;
}
let APP_ = null;                           // the airport list, asked for once
function airports() {
  if (AP) return Promise.resolve(AP);
  return APP_ = APP_ || (async () => {
    const r = await fetch("airports.json"); if (!r.ok) throw new Error("The airport list didn't load.");
    const j = await r.json(), m = new Map(), quiet = new Set((j.quiet || "").split(" "));   // quiet: no airline flies there
    for (const [code, icao, name, lat, lon, z] of j.airports) { const a = { code, icao, name, lat, lon, tz: j.tz[z] }; if (quiet.has(code)) a.quiet = true; m.set(code, a); m.set(icao, a); }
    return AP = m;
  })().catch(e => { APP_ = null; throw e; });
}
// Airports matching what has been typed so far: the code first, then names that are or
// start with it, then names with a later word that starts with it.
const HUBS = new Set("ATL PEK PVG PKX DXB LAX HND NRT ORD LHR LGW HKG CDG AMS DEL CAN FRA DFW ICN IST SIN DEN BKK JFK EWR KUL MAD SFO CTU SZX CGK BCN SEA LAS MCO YYZ YVR YUL MIA CLT MUC SYD MEL BNE PER AKL FCO MNL BOM MEX SHA KIX ITM NGO FUK CTS OKA TPE KHH GRU GIG EZE SCL BOG LIM DOH AUH RUH JED CAI JNB CPT NBO ADD ZRH VIE CPH ARN OSL HEL DUB MAN EDI LIS BRU ATH WAW PRG BUD MXP SVO DME LED SGN HAN DAD DMK HKT DPS CEB PNH RGN DAC CMB KTM MLE BLR MAA HYD CCU ISB KHI LHE TLV AMM BOS IAD DCA PHL PHX IAH MSP DTW SLC SAN HNL ANC YYC BER HAM DUS TXL NCE GVA CMN LOS ACC TAO XIY CKG KMG WUH HGH NKG XMN TSN MFM".split(" "));   // the large airports, so "Sydney" means SYD first
function suggest(ap, text, max, near) {
  const q = String(text || "").trim().toLowerCase(); if (!q) return [];
  const seen = new Set(), hits = [];
  for (const a of ap.values()) {
    if (seen.has(a.code)) continue; seen.add(a.code);
    const n = a.name.toLowerCase(), c = a.code.toLowerCase(), ic = (a.icao || "").toLowerCase();
    const rank = c === q || ic === q ? 0 : n === q ? 1 : n.startsWith(q) ? 2 : q.length <= 3 && c.startsWith(q) ? 3 : q.length >= 2 && n.includes(" " + q) ? 4 : -1;
    if (rank >= 0) hits.push({ a, rank, d: near ? near(a) : 0 });
  }
  return hits.sort((x, y) => x.rank - y.rank || (near ? x.d - y.d : HUBS.has(y.a.code) - HUBS.has(x.a.code)) || x.a.name.length - y.a.name.length || (x.a.code < y.a.code ? -1 : 1)).slice(0, max).map(h => h.a);
}
// The list under a place box while typing. fill(a) gives the text a choice puts in the box.
function autoComplete(id, fill, near) {
  const el = $(id), box = $("sug"); let items = [], on = -1, seq = 0;
  const hide = () => { box.style.display = "none"; items = []; on = -1; };
  const pick = a => { el.value = fill(a); hide(); el.dispatchEvent(new Event("change", { bubbles: true })); };
  const mark = () => [...box.children].forEach((c, i) => c.classList.toggle("on", i === on));
  async function show() {
    const my = ++seq, text = el.value; let ap;
    try { ap = await airports(); } catch (e) { return; }
    if (my !== seq || document.activeElement !== el) return;
    items = suggest(ap, text, 6, near && near());
    if (!items.length || (items.length === 1 && fill(items[0]) === text)) return hide();
    box.textContent = "";
    items.forEach(a => {
      const d = document.createElement("div"), n = document.createElement("span"), c = document.createElement("small");
      n.textContent = a.name; c.textContent = a.code; d.append(n, c);
      d.addEventListener("pointerdown", e => { e.preventDefault(); pick(a); });
      box.append(d);
    });
    const r = el.getBoundingClientRect(), w = Math.max(r.width, 220);
    box.style.width = w + "px"; box.style.top = (r.bottom + scrollY + 4) + "px";
    box.style.left = Math.max(8, Math.min(r.left + scrollX, document.documentElement.clientWidth - w - 8)) + "px";
    box.style.display = "block"; on = -1;
    const vh = window.visualViewport ? visualViewport.height : innerHeight;   // keep the list clear of the keyboard
    if (box.getBoundingClientRect().bottom > vh - 4) scrollBy(0, box.getBoundingClientRect().bottom - vh + 12);
  }
  el.addEventListener("input", show);
  el.addEventListener("focus", () => { if (el.value) show(); });
  el.addEventListener("blur", () => { seq++; hide(); });
  el.addEventListener("keydown", e => {
    if (!items.length) return;
    if (e.key === "ArrowDown" || e.key === "ArrowUp") { e.preventDefault(); on = (on + (e.key === "ArrowDown" ? 1 : items.length - 1) + (on < 0 && e.key === "ArrowUp" ? 1 : 0)) % items.length; mark(); }
    else if (e.key === "Enter" && on >= 0) { e.preventDefault(); e.stopImmediatePropagation(); pick(items[on]); }
    else if (e.key === "Escape") hide();
  });
}
async function place(code) {
  code = String(code || "").trim().toUpperCase();
  if (!code) throw new Error("Type both airports.");
  const a = (await airports()).get(code) || suggest(await airports(), code, 1)[0];
  if (!a) throw new Error(`I don't know the airport "${code}". Type its city or three-letter code.`);
  return a;
}
// One forecast time as bytes, one per map pixel. Asked for once: callers share the promise,
// so a file the route and the map layer both need is fetched and unpacked once.
function loadTile(file) {
  if (tiles.has(file)) { const p = tiles.get(file); tiles.delete(file); tiles.set(file, p); return p; }   // the newest stay
  const p = readTile(file); p.catch(() => { if (tiles.get(file) === p) tiles.delete(file); });
  if (tiles.size >= 12) tiles.delete(tiles.keys().next().value);
  tiles.set(file, p); return p;
}
// A map half way between two of NOAA's ("mid" on the first one's entry in the list) has the levels only.
const tileSize = (file, j = WX) => j.size[0] * j.size[1] * (/h\.gz$/.test(file) && j.mid_planes || j.planes || j.levels_fl.length + 1);
let tileSlots = 2; const tileQueue = [];   // two downloads at a time, in the order asked: each file is unpacked while the next comes in
const tileSlot = () => tileSlots > 0 ? (tileSlots--, Promise.resolve()) : new Promise(r => tileQueue.push(r));
const tileFree = () => { const r = tileQueue.shift(); if (r) r(); else tileSlots++; };
async function readTile(file) {
  if (/usual\//.test(file)) return usualTile(file);
  if (!/\.png$/.test(file) && "caches" in window) try {   // a file the phone already keeps: straight from its store, without waking the service worker
    const hit = await caches.match(new URL("data/wafs/" + file, location.href).href);
    if (hit) return unpack(new Uint8Array(await hit.arrayBuffer()), file);
  } catch (e) {}
  await tileSlot(); let r, b;
  try {
    r = await fetch("data/wafs/" + file, { signal: live(120000) }); if (!r.ok) throw new Error("A forecast file didn't load (HTTP " + r.status + ").");
    b = /\.png$/.test(file) ? await r.blob() : new Uint8Array(await r.arrayBuffer());
  } finally { tileFree(); }
  if (/\.png$/.test(file)) {                // older mirrors: a grey image, read back through a canvas (slow)
    const bmp = await createImageBitmap(b, { colorSpaceConversion: "none", premultiplyAlpha: "none" });
    const cv = document.createElement("canvas"); cv.width = bmp.width; cv.height = bmp.height;
    const g = cv.getContext("2d", { willReadFrequently: true }); g.drawImage(bmp, 0, 0);
    const px = g.getImageData(0, 0, cv.width, cv.height).data, out = new Uint8Array(cv.width * cv.height);
    for (let i = 0; i < out.length; i++) out[i] = px[i * 4];
    return out;
  }
  return unpack(b, file);
}
// Runs of equal values, gzipped (gtg_route.encode_runs): unpacked on a background thread where the
// browser allows it, so the screen never waits; else here.
async function unpack(b, file) {
  if (typeof DecompressionStream === "undefined") throw new Error("This browser is too old to read the forecast. Update Chrome.");
  const size = tileSize(file);
  if (pool !== false) try { return await unpackOff(b.buffer, size); } catch (e) { pool = false; tiles.delete(file); return readTile(file); }   // background threads failed: once more here
  return unpackRuns(b, size);
}
// Shared by the page and its background threads (UNPACK below is this code as text).
async function unpackRuns(b, size) {
  if (b[0] === 0x1f && b[1] === 0x8b) b = new Uint8Array(await new Response(new Blob([b]).stream().pipeThrough(new DecompressionStream("gzip"))).arrayBuffer());
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength), n = dv.getUint32(0, true), out = new Uint8Array(size);
  let pg = 12, pn = 12 + dv.getUint32(4, true), pv = pn + dv.getUint32(8, true), pos = 0;
  for (let k = 0; k < n; k++) {
    let gap = 0, len = 0, sh = 0, c;
    do { c = b[pg++]; gap |= (c & 127) << sh; sh += 7; } while (c & 128);
    sh = 0; do { c = b[pn++]; len |= (c & 127) << sh; sh += 7; } while (c & 128);
    pos += gap; out.fill(b[pv++], pos, pos + len); pos += len;
  }
  if (pos > size) throw new Error("A forecast file is damaged.");
  return out;
}
// Two background threads for unpacking, made from the function above; false once they have failed.
let pool = null, poolNext = 0, poolId = 0; const poolWait = new Map();
function unpackOff(buf, size) {
  warmPool();
  const id = ++poolId, wk = pool[poolNext++ % pool.length];
  return new Promise((res, rej) => { poolWait.set(id, d => d.err ? rej(new Error(d.err)) : res(d.out)); wk.postMessage({ id, buf, size }, [buf]); });
}
function warmPool() {                     // made as early as possible, so they are ready when the first file arrives
  if (!pool) {
    const src = unpackRuns.toString() + "\nonmessage = async e => { const { id, buf, size } = e.data; try { const out = await unpackRuns(new Uint8Array(buf), size); postMessage({ id, out }, [out.buffer]); } catch (err) { postMessage({ id, err: String(err) }); } };";
    const url = URL.createObjectURL(new Blob([src], { type: "text/javascript" }));
    pool = [new Worker(url), new Worker(url)];
    pool.forEach(wk => { wk.onmessage = e => { const f = poolWait.get(e.data.id); if (f) { poolWait.delete(e.data.id); f(e.data); } }; wk.onerror = () => { pool = false; for (const f of poolWait.values()) f({ err: "worker" }); poolWait.clear(); }; });
  }
}
// The highest value in the 3x3 map pixels round a place (about 60 km either side), in
// layer k of a tile. null outside the maps or where there is no storm image.
function tileValue(t, k, lat, lon, storm) {   // storm: the storm cover, turned the right way round (coverOf)
  if (Math.abs(lat) > WX.lat) return null;
  const [w, h] = WX.size, merc = la => Math.log(Math.tan(Math.PI / 4 + la * rad / 2)), top = merc(WX.lat);
  const lo = ((lon + 180) % 360 + 360) % 360 - 180;
  const c = Math.min(w - 1, Math.max(0, Math.floor((lo + WX.lon) / (2 * WX.lon) * w))), r = Math.floor((top - merc(lat)) / (2 * top) * h);
  let m = -1;
  for (let dr = -1; dr <= 1; dr++) for (let dc = -1; dc <= 1; dc++) {
    let v = t[(k * h + Math.min(h - 1, Math.max(0, r + dr))) * w + (c + dc + w) % w]; if (v === WX.no_data) continue;
    if (storm) v = coverOf(v); if (v > m) m = v;
  }
  return m < 0 ? null : m / 100;
}
// The turbulence on the route, in level k. Moderate or worse counts from any of the 3x3 pixels, so little of it is missed; short of
// that it is their average, as the map has it at the spot: the worst of the nine called much smooth air light (30 Dec,
// tools/accuracy.py: reading). Below the official maps it is the worst, as before: no reports to judge that by.
function tileBumps(t, k, lat, lon) {
  const m = tileValue(t, k, lat, lon); if (!m || m >= WX.thresholds.moderate - 1e-6 || WX.levels_fl[k] < (WX.est_below_fl || 0)) return m;
  const [w, h] = WX.size, merc = la => Math.log(Math.tan(Math.PI / 4 + la * rad / 2)), top = merc(WX.lat), lo = ((lon + 180) % 360 + 360) % 360 - 180;
  const c = Math.min(w - 1, Math.max(0, Math.floor((lo + WX.lon) / (2 * WX.lon) * w))), r = Math.floor((top - merc(lat)) / (2 * top) * h);
  let s = 0; for (let dr = -1; dr <= 1; dr++) for (let dc = -1; dc <= 1; dc++) { const v = t[(k * h + Math.min(h - 1, Math.max(0, r + dr))) * w + (c + dc + w) % w]; s += v > 0 && v !== WX.no_data ? v : CALM * 100; }
  return Math.round(s / 9 * 10) / 1000;
}
// The route's turbulence between a map (ta) and the next (tb), moved along the way between them as on the maps: an hour and two
// after ta; with the map half way (th) at a quarter, half and three quarters of the time.
function stepsBetween(ta, tb, flow, route, L, th) {
  const F = flowGrid(flow), m = [0, 0], sh = L.map(flowShare), or = v => v > 0 ? v : CALM;
  const step = (A, B, w, far) => route.map(p => { if (F) flowRead(F, p.lat, p.lon, m); return L.map((_, k) => {   // far: the share of the way there is from A to B
    const u = m[0] * sh[k] * far, v = m[1] * sh[k] * far, a = tileBumps(A, k, p.lat - v * w, p.lon - u * w), b = tileBumps(B, k, p.lat + v * (1 - w), p.lon + u * (1 - w));
    if (a == null || b == null) return a == null ? b : a; const x = betweenMaps(or(a), or(b), w); return a > 0 || b > 0 ? Math.round(x * 1000) / 1000 : 0; }); });
  return th ? [step(ta, th, .5, .5), route.map(p => L.map((_, k) => tileBumps(th, k, p.lat, p.lon))), step(th, tb, .5, .5)] : [step(ta, tb, 1 / 3, 1), step(ta, tb, 2 / 3, 1)];
}
// The largest value within r pixels (one pixel is about 40 km), for the "could be bumpy" zone along the route.
function tileNear(t, k, lat, lon, r) {
  if (Math.abs(lat) > WX.lat) return null;
  const [w, h] = WX.size, merc = la => Math.log(Math.tan(Math.PI / 4 + la * rad / 2)), top = merc(WX.lat);
  const lo = ((lon + 180) % 360 + 360) % 360 - 180;
  const c = Math.min(w - 1, Math.max(0, Math.floor((lo + WX.lon) / (2 * WX.lon) * w))), rw = Math.floor((top - merc(lat)) / (2 * top) * h);
  let m = 0;
  for (let dr = -r; dr <= r; dr++) for (let dc = -r; dc <= r; dc++) {
    const v = t[(k * h + Math.min(h - 1, Math.max(0, rw + dr))) * w + (c + dc + w) % w];
    if (v !== WX.no_data && v > m) m = v;
  }
  return m / 100;
}
// The forecast before this one (NOAA's run 6 h older) at a point: its worst category over the same pixels as
// tileValue (0 smooth to 3 severe), or null when the file has no comparison.
function tilePrev(t, k, lat, lon) {
  const pp = WX.prev_planes, [w, h] = WX.size, L = WX.levels_fl.length;
  if (!pp || t.length < (pp + L) * w * h || Math.abs(lat) > WX.lat) return null;
  const merc = la => Math.log(Math.tan(Math.PI / 4 + la * rad / 2)), top = merc(WX.lat), T = WX.thresholds;
  const lo = ((lon + 180) % 360 + 360) % 360 - 180;
  const c = Math.min(w - 1, Math.max(0, Math.floor((lo + WX.lon) / (2 * WX.lon) * w))), r = Math.floor((top - merc(lat)) / (2 * top) * h);
  let m = 0;
  for (let dr = -1; dr <= 1; dr++) for (let dc = -1; dc <= 1; dc++) {
    const rr = Math.min(h - 1, Math.max(0, r + dr)), cc = (c + dc + w) % w, q = t[((pp + k) * h + rr) * w + cc], v = t[(k * h + rr) * w + cc];
    const x = q ? q - 1 : v >= T.severe * 100 ? 3 : v >= T.moderate * 100 ? 2 : v >= T.light * 100 ? 1 : 0;
    if (x > m) m = x;
  }
  return m;
}
// ---------- winds near cruise level (NOAA's GFS forecast, mirrored by the site as small images)
// One image per time: three flight levels stacked, 1 degree per pixel from 90N and 0E;
// red and green hold the eastward and northward wind.
let WN = null; const windTiles = new Map();
async function loadWinds() {
  try { const r = await fetch("data/wind/index.json", { cache: "no-store", signal: live(10000) }); if (!r.ok) return; const j = await r.json(); if (j && Array.isArray(j.times) && j.times.length) { WN = j; if (R && R.none) { R.wind_levels_fl = j.levels_fl; mapSoon(); } else if (R && R.world && !R.wind) addWinds(R, worldRun); } } catch (e) {}
}
// Winds along the route, added to a built flight once their images are in: the flight is
// shown without them, so the turbulence never waits for the winds.
async function addWinds(d, run) {
  if (!WN || !d || !d.world || d.wind || !d.win) return;
  try {
    const [dep, arr] = d.win, T = d.times_utc.map(x => Date.parse(x));
    const px = await Promise.all(T.map(t => { const f = t < dep - 3 * 3600e3 || t > arr + 3 * 3600e3 ? null : windTileFor(t); return f ? loadWind(f).catch(() => null) : null; }));
    if (run !== worldRun || R !== d) return;
    let sky = px.map(p => p && WN.sky_fl_per_step ? d.route.map(q => skyPx(p, q.lat, q.lon)) : null);
    if (sky.some(x => x && x.some(y => !y))) sky = sky.map(() => null);
    d.wind = px.map(p => p ? d.route.map(q => WN.levels_fl.map((_, k) => windPx(p, k, q.lat, q.lon))) : null);
    const has = T.map(t => { const x = WN.times.find(q => Date.parse(q.utc) === t); return !!(x && x.air); });
    d.air = px.map((p, i) => p && has[i] ? d.route.map(q => airPx(p, q.lat, q.lon)) : null);
    d.sky = sky; d.wind_levels_fl = WN.levels_fl; d.wind_run = WN.run;
    setData(d);
  } catch (e) {}
}
function loadWind(file) {
  if (windTiles.has(file)) return windTiles.get(file);
  const p = readWind(file); p.catch(() => { if (windTiles.get(file) === p) windTiles.delete(file); });
  if (windTiles.size >= 10) windTiles.delete(windTiles.keys().next().value);
  windTiles.set(file, p); return p;
}
async function readWind(file) {
  const r = await fetch("data/wind/" + file, { signal: live(20000) }); if (!r.ok) throw new Error("no wind image");
  const bmp = await createImageBitmap(await r.blob(), { colorSpaceConversion: "none", premultiplyAlpha: "none" });
  const cv = document.createElement("canvas"); cv.width = bmp.width; cv.height = bmp.height;
  const g = cv.getContext("2d", { willReadFrequently: true }); g.drawImage(bmp, 0, 0);
  return g.getImageData(0, 0, cv.width, cv.height).data;
}
// [eastward, northward] wind in knots at one of the stored levels.
function windPx(px, k, lat, lon) {
  const [w, h] = WN.size, r = Math.min(h - 1, Math.max(0, Math.round(90 - lat))), c = ((Math.round(lon) % 360) + 360) % 360, i = ((k * h + r) * w + c) * 4;
  return [(px[i] - WN.zero) * WN.knots_per_step, (px[i + 1] - WN.zero) * WN.knots_per_step];
}
// The same at any flight level, between the stored ones.
function windMix(levels, fl) {
  const L = WN.levels_fl, [j0, j1, w] = bracket(L, fl);
  return [levels[j0][0] * (1 - w) + levels[j1][0] * w, levels[j0][1] * (1 - w) + levels[j1][1] * w];
}
// ---------- the quickest way for the winds, where no receiver heard a flight
// Over the North Pacific and North Atlantic flights go by the winds, some days 1,000 km from the shortest path. Against 294 flights
// there whose heard ocean part was hidden (23-29 Dec), the quickest way lay a median 124 km off, the shortest 254. Elsewhere it was
// no better, so it is used only for a stretch (a to b) whose middle and most of its length are there.
function windOcean(a, b) {
  let n = 0, mid = false;
  for (let i = 0; i <= 20; i++) { const p = gcPoint(a, b, i / 20), lo = ((p.lon + 540) % 360) - 180, y = p.lat > 25 && p.lat < 75 && (lo > 145 || lo < -120 || (lo > -75 && lo < -5)); if (y) n++; if (i === 10) mid = y; }
  return mid && n >= 13;
}
// The quickest way from a to b at 250 m/s through the air. wind(lat, lon, s, out) gives the wind in m/s, east and north, s seconds after
// a. Steps of about 150 km along the shortest path; at each, places every 10 km up to 1,800 km to its sides, and the best way to each
// from up to 150 km across at the step before. The steps across must stay small against those along, or gentle bends are lost.
function windWay(a, b, wind) {
  const RE = 6371, L = gcKm(a, b), S = Math.max(8, Math.round(L / 150)), ds = L / S, dc = 10, m = Math.floor(Math.min(1800, 0.4 * L) / dc / 5) * 5, n = 2 * m + 1, J = 15, TAS = 250;
  const A = xyz(a), B = xyz(b), N = [A[1] * B[2] - A[2] * B[1], A[2] * B[0] - A[0] * B[2], A[0] * B[1] - A[1] * B[0]], q = Math.hypot(...N); if (q < 1e-6) return [];
  for (let i = 0; i < 3; i++) N[i] /= q;
  const E = [N[1] * A[2] - N[2] * A[1], N[2] * A[0] - N[0] * A[2], N[0] * A[1] - N[1] * A[0]], w = [0, 0];   // A, E, N: ahead at a, along, to the left
  const on = (s, c) => { const x = Math.cos(s / RE), y = Math.sin(s / RE), k = Math.cos(c / RE), l = Math.sin(c / RE); return [0, 1, 2].map(i => (A[i] * x + E[i] * y) * k + N[i] * l); };
  let cost = new Float64Array(n).fill(1e18), U = new Float64Array(n), V = new Float64Array(n), next = new Float64Array(n), U1 = new Float64Array(n), V1 = new Float64Array(n);
  const from = new Int16Array((S + 1) * n), cs = Float64Array.from({ length: n }, (_, l) => Math.cos((l - m) * dc / RE));
  const winds = (i, u, v) => { const s = i * ds, x = Math.cos(s / RE), y = Math.sin(s / RE), H = [0, 1, 2].map(k => E[k] * x - A[k] * y);   // along and across at step i: read every 50 km, a line between
    for (let l = 0; l < n; l += 5) {
      const P = on(s, (l - m) * dc), h = Math.hypot(P[0], P[1]) || 1e-9, ex = -P[1] / h, ey = P[0] / h;
      wind(Math.asin(Math.max(-1, Math.min(1, P[2]))) / rad, Math.atan2(P[1], P[0]) / rad, s * 1000 / TAS, w);
      const X = w[0] * ex - w[1] * P[2] * P[0] / h, Y = w[0] * ey - w[1] * P[2] * P[1] / h, Z = w[1] * h;
      u[l] = X * H[0] + Y * H[1] + Z * H[2]; v[l] = X * N[0] + Y * N[1] + Z * N[2];
      if (l) for (let k = 1; k < 5; k++) { u[l - k] = u[l] + (u[l - 5] - u[l]) * k / 5; v[l - k] = v[l] + (v[l - 5] - v[l]) * k / 5; }
    } };
  cost[m] = 0; winds(0, U, V);
  for (let i = 1; i <= S; i++) {
    winds(i, U1, V1); next.fill(1e18);
    for (let l = i === S ? m : 0; l < (i === S ? m + 1 : n); l++) for (let j = Math.max(0, l - J); j <= Math.min(n - 1, l + J); j++) {
      if (cost[j] > 1e17) continue;
      const dx = ds * (cs[l] + cs[j]) / 2, dy = (l - j) * dc, d = Math.sqrt(dx * dx + dy * dy), ex = dx / d, ey = dy / d, u = (U1[l] + U[j]) / 2, v = (V1[l] + V[j]) / 2, x = v * ex - u * ey;
      const c = cost[j] + d * 1000 / (Math.sqrt(Math.max(1, TAS * TAS - x * x)) + u * ex + v * ey);
      if (c < next[l]) { next[l] = c; from[i * n + l] = j; }
    }
    [cost, next] = [next, cost]; [U, U1] = [U1, U]; [V, V1] = [V1, V];
  }
  const o = new Array(S + 1); for (let i = S, l = m; i >= 0; i--) { o[i] = (l - m) * dc; l = from[i * n + l]; }
  for (let k = 0; k < 2; k++) { const p = o.slice(); for (let i = 1; i < S; i++) o[i] = (p[i - 1] + 2 * p[i] + p[i + 1]) / 4; }
  return o.slice(1, -1).map((c, i) => { const P = on((i + 1) * ds, c); return { lat: Math.asin(P[2]) / rad, lon: Math.atan2(P[1], P[0]) / rad }; });
}
// The wind at a flight level from the images, for windWay: between their pixels, levels and times (the last one's past its end).
function windField(T, px, fl, t0) {        // T: the images' times; px: their pixels; t0: when the stretch begins
  const [w, h] = WN.size, [k0, k1, wk] = bracket(WN.levels_fl, fl), f = WN.knots_per_step * 0.514444, z0 = WN.zero;
  return (lat, lon, s, out) => {
    const [i0, i1, wt] = bracket(T, t0 + s * 1000), y = Math.min(h - 1.001, Math.max(0, 90 - lat)), x = (lon + 360) % 360, r = Math.floor(y), c = Math.floor(x), fy = y - r, fx = x - c, c1 = (c + 1) % 360; let u = 0, v = 0;
    for (let q = 0; q < 4; q++) { const g = (q & 1 ? wt : 1 - wt) * (q & 2 ? wk : 1 - wk); if (!g) continue;
      const P = px[q & 1 ? i1 : i0], o = ((q & 2 ? k1 : k0) * h + r) * w, a = (o + c) * 4, b = (o + c1) * 4, d = w * 4;
      const p00 = g * (1 - fy) * (1 - fx), p01 = g * (1 - fy) * fx, p10 = g * fy * (1 - fx), p11 = g * fy * fx;
      u += p00 * P[a] + p01 * P[b] + p10 * P[a + d] + p11 * P[b + d]; v += p00 * P[a + 1] + p01 * P[b + 1] + p10 * P[a + d + 1] + p11 * P[b + d + 1]; }
    out[0] = (u - z0) * f; out[1] = (v - z0) * f;
  };
}
// A guessed stretch from a to b, curved so that the flight leaves a and reaches b on the headings it was heard on, with no corner where
// the guess begins. way: the places between for the winds, [] for the shortest path. ha, hb: the headings there as vectors on the
// sphere, null at an airport. Each bend fades out within EASE km, less for a sharp turn. Hidden stretches of 6,700 paths of an earlier
// day, filled and held against what a later one flew: a median 20 km off instead of 24 (400 to 880 km long), 39 instead of 44 (to
// 2,200 km), no different beyond that and over the two oceans. Fading over the whole stretch was worse for long ones.
const EASE = 1000;
function easeGap(a, b, way, ha, hb) {
  const R = 6371, A = xyz(a), B = xyz(b), N = [A[1] * B[2] - A[2] * B[1], A[2] * B[0] - A[0] * B[2], A[0] * B[1] - A[1] * B[0]], q = Math.hypot(...N); if (q < 1e-6 || !ha && !hb) return way;
  for (let i = 0; i < 3; i++) N[i] /= q;
  const E = [N[1] * A[2] - N[2] * A[1], N[2] * A[0] - N[0] * A[2], N[0] * A[1] - N[1] * A[0]], dot = (u, v) => u[0] * v[0] + u[1] * v[1] + u[2] * v[2];
  const along = s => { const x = Math.cos(s / R), y = Math.sin(s / R); return [0, 1, 2].map(i => E[i] * x - A[i] * y); };   // ahead, s km from a; N is to the left
  const P = [a, ...way, b], d = [0]; for (let i = 1; i < P.length; i++) d.push(d[i - 1] + gcKm(P[i - 1], P[i]));
  const G = d[d.length - 1], unit = (v, H) => { const x = dot(v, H), y = dot(v, N), r = Math.hypot(x, y) || 1; return [x / r, y / r]; };
  const end = (h, p, r, H) => { if (!h) return null;       // from the way's own heading there to the one heard, and how far the bend reaches
    const u = unit(h, H), w = unit(headTo(p, r), H); return { x: u[0] - w[0], y: u[1] - w[1], L: Math.min(G, EASE) * Math.max(0.15, u[0] * w[0] + u[1] * w[1]) }; };
  const e0 = end(ha, P[0], P[1], along(0)), e1 = end(hb, P[P.length - 2], b, along(R * Math.atan2(dot(B, E), dot(B, A)))), bump = (e, s) => { const x = e ? s / e.L : 1; return x < 1 ? e.L * x * (1 - x) ** 2 / (1 + 0.3 * Math.sqrt(x)) : 0; };
  const n = Math.max(2, Math.ceil(G / 30)), out = [];
  for (let k = 1, j = 1; k < n; k++) {
    const s = G * k / n; while (j < P.length - 1 && d[j] < s) j++;
    const Q = xyz(gcPoint(P[j - 1], P[j], (s - d[j - 1]) / (d[j] - d[j - 1] || 1))), H = along(R * Math.atan2(dot(Q, E), dot(Q, A))), b0 = bump(e0, s), b1 = -bump(e1, G - s);
    const x = (e0 ? e0.x * b0 : 0) + (e1 ? e1.x * b1 : 0), y = (e0 ? e0.y * b0 : 0) + (e1 ? e1.y * b1 : 0), V = [0, 1, 2].map(i => Q[i] + (H[i] * x + N[i] * y) / R);
    out.push({ lat: Math.atan2(V[2], Math.hypot(V[0], V[1])) / rad, lon: Math.atan2(V[1], V[0]) / rad });
  }
  return out;
}
// The heading from a to b, at their middle, as a vector on the sphere of length 1 (null when they are one place).
function headTo(a, b) { const A = xyz(a), B = xyz(b), v = [0, 1, 2].map(i => B[i] - A[i]), r = Math.hypot(...v); return r < 1e-7 ? null : v.map(x => x / r); }
// The heading on which a path was heard at point i, over the last 40 km before it (dir -1) or the first 40 after it (dir 1). Heard for
// less than that between two guesses: between the headings of both, nearer the shorter one's. Less than that from an airport: null.
function heardHead(path, guess, i, dir) {  // guess[i]: from path[i - 1] to path[i] nobody heard it
  const leg = k => dir < 0 ? guess[k] : guess[k + 1], on = k => k + dir >= 0 && k + dir < path.length; let k = i, s = 0;
  while (on(k) && !leg(k)) {
    const d = gcKm(path[k], path[k + dir]); if (s + d >= 40) { const p = gcPoint(path[k], path[k + dir], (40 - s) / d); return dir < 0 ? headTo(p, path[i]) : headTo(path[i], p); }
    s += d; k += dir;
  }
  if (!on(k)) return null;
  const [p, q, r, t] = dir < 0 ? [path[k - 1], path[k], path[i], path[i + 1]] : [path[i - 1], path[i], path[k], path[k + 1]], u = headTo(p, q), v = headTo(r, t), a = gcKm(p, q), b = gcKm(r, t);
  return u && v ? u.map((x, j) => (x * b + v[j] * a) / (a + b)) : null;
}
// Where nobody heard this flight over land, the way others between the same airports were heard to fly there. path: the flight's; ways:
// every path heard between them, airport to airport. Only where at least half of them were heard, and two: in some places receivers hear
// whoever comes by, but few do (one in ten of the flights from Tokyo to Los Angeles pass Alaska), and such odd ones were half of what the
// first try took. In each gap the one heard over most of it and passing nearest to its ends; what that leaves open goes to the next. A piece
// begins where the flight can have got to without a sharp turn (JOIN_KM for each degree turned, at most JOIN_MAX at once).
// Tried on gaps in an earlier day's path, held against later flights heard there (Dec 2026): of 557 it changes, a median 46 km off instead
// of 87 where the gap is over 2,500 km, 21 instead of 40 from 1,000; 7% got worse. About two in three later flights went by the pieces
// taken. Over the two oceans under half did, and the winds of the day say more. JOIN_SIDE: km a way may pass beside the gap's ends.
const JOIN_KM = 9, JOIN_MAX = 45, JOIN_MIN = 2, JOIN_PART = 0.5, JOIN_SIDE = 500;
function borrow(path, ways, sets = new Map()) {
  const R = 6371, out = [], ang = (p, q) => Math.atan2(q[1] - p[1], q[0] - p[0]), turn = (x, y) => x === null || y === null ? 0 : Math.abs(Math.atan2(Math.sin(x - y), Math.cos(x - y))) / rad; let used = false;
  const flat = (a, b) => { const A = xyz(a), B = xyz(b), N = [A[1] * B[2] - A[2] * B[1], A[2] * B[0] - A[0] * B[2], A[0] * B[1] - A[1] * B[0]], q = Math.hypot(...N) || 1; for (let i = 0; i < 3; i++) N[i] /= q;
    const E = [N[1] * A[2] - N[2] * A[1], N[2] * A[0] - N[0] * A[2], N[0] * A[1] - N[1] * A[0]], dot = (u, v) => u[0] * v[0] + u[1] * v[1] + u[2] * v[2];
    return P => [R * Math.atan2(dot(P, E), dot(P, A)), R * Math.asin(Math.max(-1, Math.min(1, dot(P, N))))]; };    // km along the shortest path from a to b, and to the left of it
  const fine = P => {                      // a point each 50 km; cut: nobody heard the way to it; air: nor it
    if (sets.has(P)) return sets.get(P); const o = [{ p: P[0], v: xyz(P[0]), cut: true, air: true }];
    for (let i = 1; i < P.length; i++) { const d = gcKm(P[i - 1], P[i]), cut = d >= UNHEARD || i === 1 || i === P.length - 1 && d > 100, n = Math.max(1, Math.ceil(d / 50)); for (let j = 1; j <= n; j++) { const p = j < n ? gcPoint(P[i - 1], P[i], j / n) : P[i]; o.push({ p, v: xyz(p), cut, air: cut && j < n }); } }
    sets.set(P, o); return o;
  };
  const gap = (a, b, pa, pb, deep) => {    // pa, pb: the points heard before a and after b, null at an airport
    const G = gcKm(a, b); if (G < UNHEARD || !deep) return []; const f = flat(a, b), A = [0, 0], B = [G, 0], ha = pa && ang(f(xyz(pa)), A), hb = pb && ang(B, f(xyz(pb))), wide = 0.45 * G, side = Math.min(JOIN_SIDE, wide); let best = null;
    const fits = (p, hp, q, hq) => { const t = ang(p, q), u = turn(t, hp), w = turn(hq, t); return Math.max(u, w) <= JOIN_MAX && JOIN_KM * (u + w) <= Math.hypot(p[0] - q[0], p[1] - q[1]); };
    const like = [], bins = new Map();     // the ways that pass both ends of the gap, and where in it each was heard: [which, km to the left] per 50 km along
    for (const P of ways) {
      const z = fine(P), q = z.map(x => f(x.v)), at = [gcKm(P[0], a) < 50 ? 0 : null, gcKm(P[P.length - 1], b) < 50 ? 0 : null];   // at: how far from a and b it passes
      for (let i = 1; i < q.length; i++) for (const e of [0, 1]) { const s = e * G, [x, y] = q[i - 1], [x1, y1] = q[i]; if (x <= s && x1 > s && x1 - x < 5000) { const o = Math.abs(y + (s - x) / (x1 - x) * (y1 - y)); if (o < side && (at[e] === null || o < at[e])) at[e] = o; } }
      if (at[0] === null || at[1] === null) continue;
      q.forEach(([x, y], i) => { if (x <= 0 || x >= G || z[i].air) return; const k = Math.round(x / 50); if (!bins.has(k)) bins.set(k, []); bins.get(k).push([like.length, y]); });
      like.push({ z, q, at });
    }
    const least = Math.max(JOIN_MIN, like.length * JOIN_PART), usual = ([x, y]) => { const k = Math.round(x / 50), on = new Set(); for (let i = k - 1; i <= k + 1; i++) for (const [n, o] of bins.get(i) || []) if (Math.abs(o - y) < 100) on.add(n); return on.size >= least; };   // is that where they fly?
    if (like.length >= least) for (const { z, q, at } of like) {
      const runs = [], cuts = []; let r = null, km = 0;
      z.forEach((x, i) => { if (x.cut) r = null; if (x.air || q[i][0] < 60 || q[i][0] > G - 60 || Math.abs(q[i][1]) > wide || !usual(q[i])) { r = null; return; } if (!r) runs.push(r = [i, i]); r[1] = i; });
      for (let [i, j] of runs) {
        if (i === j) { const t = ang(A, q[i]), u = ang(q[i], B); if (fits(A, ha, q[i], u) && fits(q[i], t, B, hb)) { cuts.push([i, i]); km += 50; } continue; }   // heard for a moment only
        while (i < j && !fits(A, ha, q[i], ang(q[i], q[i + 1]))) i++; while (j > i && !fits(q[j], ang(q[j - 1], q[j]), B, hb)) j--;
        if (j > i && q[j][0] - q[i][0] >= 80) { cuts.push([i, j]); km += q[j][0] - q[i][0]; }
      }
      const s = km / G - (at[0] + at[1]) / 600; if (cuts.length && (!best || s > best.s)) best = { s, z, cuts };
    }
    if (!best) return []; const res = []; let p = a, before = pa;
    for (const [i, j] of best.cuts) { const Q = best.z.slice(i, j + 1).map(x => x.p); res.push(...gap(p, Q[0], before, Q[1] || b, deep - 1)); Q.forEach((x, k) => res.push({ lat: x.lat, lon: x.lon, gs: k < Q.length - 1 ? 2 : 1 })); before = Q[Q.length - 2] || p; p = Q[Q.length - 1]; }
    res.push(...gap(p, b, before, pb, deep - 1)); used = true; return res;
  };
  path.forEach((p, i) => { const q = path[i + 1], w = q && gcKm(p, q) >= UNHEARD && !windOcean(p, q) ? gap(p, q, i > 1 ? path[i - 1] : null, i + 2 < path.length - 1 ? path[i + 2] : null, 3) : []; out.push(w.length ? { ...p, gs: 1 } : p, ...w); });
  return { path: out, used };
}
// A path's unheard stretches: over those two oceans filled with the quickest way for the winds, and eased into what was heard (easeGap).
// gs marks a guess, from a point to the next (2: another flight's path, kept as it is; see borrow). off, on: takeoff and landing. Without the winds (wd null) they stay the shortest path.
const UNHEARD = 400;                       // km between two points of a flown path that count as not heard
function windFill(path, wd, off, on, fl) {
  const d = path.map((p, i) => i ? gcKm(path[i - 1], p) : 0), all = d.reduce((a, b) => a + b, 0) || 1, out = [], guess = path.map((p, i) => i > 0 && (d[i] >= UNHEARD || path[i - 1].gs === 1)); let s = 0, used = false;
  path.forEach((p, i) => {
    const q = path[i + 1], far = q && d[i + 1] >= UNHEARD; s += d[i]; out.push(far || path.length === 2 ? { ...p, gs: 1 } : p); if (!q || !guess[i + 1]) return;
    const windy = far && wd && windOcean(p, q), way = windy ? windWay(p, q, windField(wd.T, wd.px, fl, off + (on - off) * s / all)) : []; if (windy) used = true;
    easeGap(p, q, way, heardHead(path, guess, i, -1), heardHead(path, guess, i + 1, 1)).forEach(x => out.push({ ...x, gs: 1 }));
  });
  return { path: out, used };
}
// The wind images for a flight, or null when they aren't all here in time.
let windsIn = null;                        // the list of images, while it is being fetched
async function windsFor(dep, arr) {
  try {
    if (!WN && windsIn) await windsIn; if (!WN) return null;
    const T = WN.times.map(x => Date.parse(x.utc)), a = bracket(T, dep)[0], b = bracket(T, arr)[1];   // the ones either side of it all
    return { T: T.slice(a, b + 1), px: await Promise.all(WN.times.slice(a, b + 1).map(x => loadWind(x.file))) };
  } catch (e) { return null; }
}
// [tropopause flight level, storm-cloud top flight level or 0] from the same image's fourth block.
function skyPx(px, lat, lon) {
  const [w, h] = WN.size, r = Math.min(h - 1, Math.max(0, Math.round(90 - lat))), c = ((Math.round(lon) % 360) + 360) % 360, i = ((WN.levels_fl.length * h + r) * w + c) * 4;
  return i + 1 < px.length ? [px[i] * WN.sky_fl_per_step, px[i + 1] * WN.sky_fl_per_step] : null;
}
// From the image's last blocks, one per wind level: [temperature C at each level, cloud cover % at each, cover % below about FL270].
function airPx(px, lat, lon) {
  const [w, h] = WN.size, n = WN.levels_fl.length, r = Math.min(h - 1, Math.max(0, Math.round(90 - lat))), c = ((Math.round(lon) % 360) + 360) % 360, at = j => (((n + 1 + j) * h + r) * w + c) * 4;
  return [...WN.levels_fl.map((_, j) => px[at(j)] - 100), ...WN.levels_fl.map((_, j) => px[at(j) + 1]), px[at(0) + 2]];
}
// Outside at a cruise altitude: { temp C, cloud % there, under % below you }; null where the forecast has nothing (below about FL290).
function airAt(p, fl) {
  if (!p.air || !WN || fl < 290) return null;
  const L = WN.levels_fl, n = L.length, [a, b, w] = bracket(L, fl), at = o => p.air[o + a] * (1 - w) + p.air[o + b] * w;
  return { temp: at(0), cloud: at(n), under: Math.max(p.air[2 * n], ...L.map((l, j) => l <= fl - 20 ? p.air[n + j] : 0)) };
}
// The sun's height above the horizon in degrees (good to a fraction of a degree).
function sunElev(lat, lon, ms) {
  const d = ms / 864e5 - 10957.5, g = (357.529 + 0.98560028 * d) * rad, q = 280.459 + 0.98564736 * d, L = (q + 1.915 * Math.sin(g) + 0.02 * Math.sin(2 * g)) * rad, e = (23.439 - 3.6e-7 * d) * rad;
  const ra = Math.atan2(Math.cos(e) * Math.sin(L), Math.cos(L)), dec = Math.asin(Math.sin(e) * Math.sin(L)), H = ((18.697374558 + 24.06570982441908 * d) * 15 + lon) * rad - ra;
  return Math.asin(Math.sin(lat * rad) * Math.sin(dec) + Math.cos(lat * rad) * Math.cos(dec) * Math.cos(H)) / rad;
}
const sunUp = (p, ms) => sunElev(p.lat, p.lon, ms) > (p.fl > 250 ? -3.2 : -0.8);   // from cruise level the horizon is about 3 degrees lower
const windTileFor = ms => { const x = WN && WN.times.find(t => Date.parse(t.utc) === ms); return x ? x.file : null; };

// ---------- SIGMETs: official warnings to aircraft in force now (mirrored by the site)
let SG = load("wtd:sigmets"), sgTried = false;
async function loadSigmets() {
  try { const r = await fetch("data/sigmet/latest.json", { cache: "no-store" }); if (!r.ok) return; const j = await r.json(); if (j && Array.isArray(j.sigmets) && !(SG && SG.fetched > j.fetched)) { SG = j; save("wtd:sigmets", j); } } catch (e) {}
  finally { sgTried = true; renderSoon(); }
}
const sigAge = () => SG && SG.fetched ? Date.now() / 1000 - SG.fetched : Infinity;   // seconds since the list was read from NOAA
const SIG_OLD = 2 * 3600;                  // a list older than this can't say there are none: most warnings last 4 h and are replaced as they end
const HAZ = { TS: ["Thunderstorms", "#8b5cf6", "storms"], TURB: ["Severe turbulence", "#dc2626", "turbulence"], MTW: ["Mountain waves", "#b45309", "mountain waves"], ICE: ["Severe icing", "#0891b2", "icing"], VA: ["Volcanic ash", "#737373", "ash"], TC: ["Tropical cyclone", "#be123c", "cyclone"] };
const sigKind = sg => HAZ[sg.hazard][0] + (sg.vaa ? ` (${sg.volcano})` : "") + (sg.hazard === "TS" && sg.qual ? " (" + ({ EMBD: "hidden in cloud", FRQ: "frequent", OBSC: "obscured", SQL: "in a line", OCNL: "occasional" }[sg.qual] || sg.qual.toLowerCase()) + ")" : sg.hazard === "VA" && sg.qual ? " (" + sg.qual.toLowerCase().replace(/eruption |volcan /g, "").replace(/\b[a-z]/g, c => c.toUpperCase()) + ")" : "");
const sigKey = sg => [sg.hazard, sg.from, sg.top, sg.pts[0]].join();   // the same warning in a newer list
function inRing(pts, lat, lon) {           // is a place inside a warning's outline? [[lat, lon]]
  const x = l => ((((l - pts[0][1]) + 540) % 360) - 180); let inside = false; const px = x(lon);
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const yi = pts[i][0], yj = pts[j][0], xi = x(pts[i][1]), xj = x(pts[j][1]);
    if ((yi > lat) !== (yj > lat) && px < (xj - xi) * (lat - yi) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}
// ms: the moment shown. Only the warnings in force then (or starting within the hour: they come out early); without ms,
// all of those not over yet. Volcanic ash clouds from the Tokyo VAAC (vaa) come as the cloud seen and forecast +6, +12 and
// +18 h, each valid about 3 h either side of its time, so only the one for the moment shows.
const sigLive = ms => (SG && SG.sigmets || []).filter(s => HAZ[s.hazard] && (ms == null ? s.to * 1000 > Date.now() : (s.from || 0) * 1000 - (s.vaa ? 0 : 3600e3) <= ms && ms < s.to * 1000));
// ---------- turbulence reports from aircraft (pilot reports and AIREPs, last 6 h, mirrored by tools/pireps.py):
// [lat, lon, flight level, time s, category 0 smooth..3 severe, raw]. Shown within 3 h of the map's moment, a small
// triangle in the category's colour (smooth: hollow), faint when more than 4,000 ft from the slider's level.
let REP = load("wtd:reps");
async function loadReports() {
  try { const r = await fetch("data/pirep/latest.json", { cache: "no-store" }); if (!r.ok) return; const j = await r.json(); if (j && Array.isArray(j.reports)) { REP = j; save("wtd:reps", j); mapSoon(); } } catch (e) {}
}
const repLive = ms => ov("reps") && REP && REP.reports ? REP.reports.filter(r => Math.abs(r[3] * 1000 - ms) <= 3 * 3600e3) : [];
function repMark(g, x, y, r, k) {
  const near = r[2] == null || Math.abs(r[2] - k) <= 40;
  g.save(); g.globalAlpha = near ? 1 : 0.35; g.beginPath(); g.moveTo(x, y - 5); g.lineTo(x + 4.5, y + 3.5); g.lineTo(x - 4.5, y + 3.5); g.closePath();
  g.lineWidth = 1.5; g.strokeStyle = r[4] ? css("--card") : catColor(0); if (r[4]) { g.fillStyle = catColor(r[4]); g.fill(); } g.stroke(); g.restore();
}
// Warnings the planned route passes through: [{ s, t0, t1 }] with flight minutes.
function sigOnRoute(st) {
  const out = []; if (D.none) return out;
  for (const s of sigLive()) {
    let t0 = null, t1 = null;
    for (const p of D.points) if ((!s.vaa || !st || (tOf(st, p.t) >= s.from * 1000 && tOf(st, p.t) < s.to * 1000)) && inRing(s.pts, p.lat, p.lon)) { if (t0 == null) t0 = p.t; t1 = p.t; }
    if (t0 != null) out.push({ s, t0, t1 });
  }
  return out.sort((a, b) => a.t0 - b.t0);
}
// Those still ahead (or here) that will be in force as you pass; level: whether they reach the height you fly there.
let WAH = { key: "" };                      // kept for the minute: the sliders ask on every step
function warnsAhead(st) {
  if (!R || !R.world || !SG || st.t > st.dur) return [];
  const key = [SG.fetched, SG.sigmets.length, Math.round(st.tk / 60000), st.k, Math.round(st.tc), Math.round(st.fl), st.dur, altKey()].join();
  if (WAH.key === key && WAH.P === D.points) return WAH.v;
  WAH = { key, P: D.points }; return WAH.v = sigOnRoute(st).filter(h => h.t1 >= st.tc - 2 && tOf(st, h.t0) <= h.s.to * 1000).map(h => ({ ...h,
    level: D.points.some(p => p.t >= Math.max(h.t0, st.tc - 2) && p.t <= h.t1 && (h.s.top == null || futureFl(st, p.t) <= h.s.top / 100 + 10) && futureFl(st, p.t) >= (h.s.base || 0) / 100 - 10) }));
}
const flOf = ft => ft == null ? null : ft <= 0 ? "the surface" : "FL" + String(Math.round(ft / 100)).padStart(3, "0");

// The official maps of the whole world as a grid, for the map's turbulence layer: one value
// (EDR x 100) per 0.5 degree cell and flight level (then the storm cover), one grid per forecast time. The
// flight's times are fetched at once; the others (the All times tab) when shown, and only a few kept.
// Longitudes run 180 degrees either side of the route, so they join the map's.
let LAYER = null;
async function makeLayer(run) {
  LAYER = null;
  if (!WX || !D || !R || !R.world) return;
  const P = D.points, T = WX.times.map(x => Date.parse(x.utc)), L = WX.levels_fl.length, step = 0.5, off = Date.parse(D.dep_utc);
  const lonsU = [P[0].lon]; for (let i = 1; i < P.length; i++) lonsU.push(lonsU[i - 1] + ((P[i].lon - lonsU[i - 1] + 540) % 360) - 180);
  const lats = P.map(p => p.lat), cl = Math.round((Math.min(...lonsU) + Math.max(...lonsU)) / 2);
  const lo0 = cl - 180, nx = Math.round(360 / step), ny = Math.floor(2 * WX.lat / step), la0 = -ny * step / 2, la1 = ny * step / 2;
  const [w, h] = WX.size, merc = la => Math.log(Math.tan(Math.PI / 4 + la * rad / 2)), top = merc(WX.lat);
  const rows = Array.from({ length: ny }, (_, y) => Math.min(h - 1, Math.max(0, Math.floor((top - merc(la0 + (y + 0.5) * step)) / (2 * top) * h))));
  const cols = Array.from({ length: nx }, (_, x) => Math.min(w - 1, Math.max(0, Math.floor(((((lo0 + (x + 0.5) * step + 180) % 360) + 360) % 360 - 180 + WX.lon) / (2 * WX.lon) * w))));
  // the forecast files from the map before takeoff to the map after landing, read in place
  // (cell to file pixel through rowOff and cols); the map blends between them
  const fA = bracket(T, off)[0], fB = bracket(T, off + D.duration_min * 60000)[1], Tl = T, files = WX.times.map(x => x.file);
  const shown = () => bracket(Tl, mapMoment(current()).when).slice(0, 2);   // the two maps the layer blends now
  const tl = files.map(() => null), [n0, n1] = shown();
  [tl[n0], tl[n1]] = await Promise.all([n0, n1].map(k => loadTile(files[k]).catch(() => null)));   // those first, the rest after
  if (run !== worldRun) return;
  SNAP = null;                             // the real shading from here on
  const lay = LAYER = { id: Math.random(), la0, la1, lo0, step, nx, ny, T: Tl, tl, plane: w * h, L, nd: WX.no_data,
            files, fA, fB, ask: files.map((_, k) => tl[k] || (k >= fA && k <= fB) ? 1 : 0),
            pp: WX.prev_planes || 0, prev: WX.times.map(x => !!x.prev_run), flow: WX.times.map(x => flowGrid(x.flow)),
            rowOff: Int32Array.from(rows, r => r * w), cols: Int32Array.from(cols), wind: null, busy: 0,
            mids: WX.times.map(x => x.mid || null), th: files.map(() => null), hask: files.map(() => 0) };   // the maps half way to the next one
  files.forEach((f, k) => { if (!tl[k] && k >= fA && k <= fB) loadTile(f).then(t => { if (LAYER !== lay) return; tl[k] = t; if (shown().includes(k)) renderSoon(); }).catch(() => { lay.ask[k] = 0; }); });
  for (let k = fA; k < fB; k++) layerHalf(lay, k);
  if (S.windOn) layerWind(LAYER);
}
// The maps a moment needs, fetched if they aren't here, the nearest first and two at a time: on a quick drag the ones already
// passed are not queued up in front of the one it stopped at. All times: the next two the way the slider is going as well.
function layerWant(lay, when) {
  if (!lay || !lay.files) return;
  const [a, b] = bracket(lay.T, when), d = lay.dir = when > lay.when ? 1 : when < lay.when ? -1 : lay.dir || 1;
  const want = lay.want = !allTab() ? [a, b] : d > 0 ? [a, b, b + 1, b + 2] : [b, a, a - 1, a - 2]; lay.when = when;
  if (b > a && lay.tl[a] && lay.tl[b]) layerHalf(lay, a);
  for (const k of want) if (lay.files[k] && !lay.tl[k] && !lay.ask[k]) {
    if (lay.busy >= 2) return;
    lay.ask[k] = 1; lay.busy++;
    loadTile(lay.files[k]).then(t => { lay.busy--; if (LAYER !== lay) return; lay.tl[k] = t; layerTrim(lay); mapSoon(); v3Soon(); }, () => { lay.busy--; lay.ask[k] = 0; });
  }
}
function layerHalf(lay, k) {               // the map half way from map k to the next; without it the two fill the time as well as they can
  if (!lay.mids || !lay.mids[k] || lay.th[k] || lay.hask[k]) return; lay.hask[k] = 1;
  loadTile(lay.mids[k]).then(t => { if (LAYER !== lay) return; lay.th[k] = t; mapSoon(); v3Soon(); }, () => { setTimeout(() => { lay.hask[k] = 0; }, 30000); });
}
function layerTrim(lay) {                  // besides the flight's own maps, 4 are kept (each is several MB unpacked): the ones wanted, then the nearest the moment shown now
  const o = [], far = k => lay.want.includes(k) ? -1 : Math.abs(lay.T[k] - lay.when); lay.tl.forEach((t, k) => { if (t && (k < lay.fA || k > lay.fB)) o.push(k); });
  o.sort((x, y) => far(x) - far(y));
  for (const k of o.slice(4)) { lay.tl[k] = null; lay.ask[k] = 0; }
  if (lay.th) lay.th.forEach((t, k) => { if (t && !(lay.tl[k] && lay.tl[k + 1])) { lay.th[k] = null; lay.hask[k] = 0; } });
}
const nearTile = (lay, ms) => { let best = null, bd = Infinity; const z = usualOn() ? Date.parse(lastMap().utc) : Infinity; lay.tl.forEach((t, k) => { const d = Math.abs(lay.T[k] - ms); if (t && d < bd && lay.T[k] > z === ms > z) { bd = d; best = t; } }); return best; };   // stands in while a map comes
const layHas = lay => lay.tl.map((t, k) => (t ? 1 : 0) + (lay.th && lay.th[k] ? 2 : 0)).join("");   // which maps are here, for the keys of kept pictures
// The two maps round a minute, the share of the later one, and the way between them at level k in cells (null: they fade). One of them
// may be a map half way (lay.th). Those have the turbulence only: for storms, cloud and how sure, a, b, w are NOAA's own two, and first: a is nearer.
function layPair(lay, minute, k) {
  const [t0, t1, w] = bracket(lay.T, minute), a = lay.tl[t0], b = lay.tl[t1], A = a || b || nearTile(lay, minute), B = b || A, wt = A === B ? 0 : w, sh = flowShare(k), F = a && b && t1 === t0 + 1 && wt > 0 && sh > 0 && lay.flow && lay.flow[t0];
  const Q = { A, B, wt, F: F || null, sh: sh / lay.step, a: A, b: B, w: wt, first: wt < .5 }, h = a && b && t1 === t0 + 1 && lay.th && lay.th[t0];
  if (h && wt > 0) { Q.sh /= 2; if (Q.first) { Q.B = h; Q.wt = 2 * wt; } else { Q.A = h; Q.wt = 2 * wt - 1; } }
  return Q;
}
// flowRead for a whole row of the layer at once, in cells (U east, V north), columns c0 to c1: about a quarter of the work.
function flowRow(lay, Q, y, c0, c1, U, V) {
  const F = Q.F, o = F.o, X = lay.fx || (lay.fx = Float32Array.from({ length: lay.nx }, (_, x) => ((lay.lo0 + (x + .5) * lay.step + 180) / FLOWQ - .5 + 2 * FLOWW) % FLOWW));
  const r = Math.max(0, Math.min(F.h - 1, (lay.la0 + (y + .5) * lay.step + FLOWLA) / FLOWQ - .5)), r0 = Math.min(F.h - 2, Math.floor(r)), b = r - r0, i = 2 * r0 * FLOWW, d = 2 * FLOWW, N = lay.fn || (lay.fn = new Float32Array(2 * FLOWW + 2));
  for (let n = 0; n < d; n++) N[n] = (o[i + n] * (1 - b) + o[i + d + n] * b) * Q.sh; N[d] = N[0]; N[d + 1] = N[1];
  for (let x = c0; x < c1; x++) { const f = X[x], n = f | 0, a = f - n; U[x] = N[2 * n] + (N[2 * n + 2] - N[2 * n]) * a; V[x] = N[2 * n + 1] + (N[2 * n + 3] - N[2 * n + 1]) * a; }
}
const MV2 = [0, 0];
// Where cell (x, y) of the layer is on the two maps: the four file pixels round it on each and their weights, into m (12 numbers).
function layPlace(lay, Q, x, y, m, sh = Q.sh) {
  const { ny, nx, rowOff: ro, cols: co } = lay; let u = 0, v = 0;
  if (Q.F && sh) { flowRead(Q.F, lay.la0 + (y + .5) * lay.step, lay.lo0 + (x + .5) * lay.step, MV2); u = MV2[0] * sh; v = MV2[1] * sh; }
  if (!u && !v) { m[0] = m[1] = m[2] = m[3] = m[6] = m[7] = m[8] = m[9] = ro[y] + co[x]; m[4] = m[5] = m[10] = m[11] = 0; return m; }
  for (let q = 0; q < 12; q += 6) {
    const s = q ? 1 - Q.wt : -Q.wt, X = x + u * s, Y = Math.max(0, Math.min(ny - 1, y + v * s)), x0 = Math.floor(X), y0 = Math.min(ny - 2, Math.floor(Y)), a = co[(x0 + nx) % nx], b = co[(x0 + 1 + nx) % nx];
    m[q] = ro[y0] + a; m[q + 1] = ro[y0] + b; m[q + 2] = ro[y0 + 1] + a; m[q + 3] = ro[y0 + 1] + b; m[q + 4] = X - x0; m[q + 5] = Y - y0;
  }
  return m;
}
// The value there on one map (q 0 the earlier, 6 the later) with its level's offset o, blended between the four; calm for none.
function layRead(T, o, m, q, calm) {
  const a = T[o + m[q]], b = T[o + m[q + 1]], c = T[o + m[q + 2]], d = T[o + m[q + 3]]; if ((a | b | c | d) === 0) return calm;
  const x = m[q + 4], y = m[q + 5]; return ((a || calm) * (1 - x) + (b || calm) * x) * (1 - y) + ((c || calm) * (1 - x) + (d || calm) * x) * y;
}
const layNear = (m, q) => m[q + (m[q + 4] >= .5 ? 1 : 0) + (m[q + 5] >= .5 ? 2 : 0)];   // the nearest of the four
// Winds on a 2 degree grid round the route, for the map's arrows: only built when the arrows are on.
// Wind arrows round the route, at the map's moment (blended between the wind images either side, as the
// turbulence is), every 2 degrees. The area is worked out once per flight; the grid again when the minute changes.
function layerWind(lay) {
  if (!WN || !D || lay.wreg) return;
  const P = D.points, lonsU = [P[0].lon]; for (let i = 1; i < P.length; i++) lonsU.push(lonsU[i - 1] + ((P[i].lon - lonsU[i - 1] + 540) % 360) - 180);
  const lats = P.map(p => p.lat), la0 = Math.max(-WX.lat, Math.min(...lats) - 14), la1 = Math.min(WX.lat, Math.max(...lats) + 14);
  const lo0 = Math.min(...lonsU) - 22, lo1 = Math.min(lo0 + 359, Math.max(...lonsU) + 22), ws = 2;
  lay.wreg = { ws, wx: Math.ceil((lo1 - lo0) / ws), wy: Math.ceil((la1 - la0) / ws), la0, lo0 };
}
function windGrid(lay, ms) {
  if (!WN) return null; if (!lay.wreg) layerWind(lay); const g = lay.wreg; if (!g) return null;
  const f = jetFiles(lay, ms); if (!f) return null;
  const wt = Math.round(f[2] * 180) / 180, key = f[0] + "|" + f[1] + "|" + wt;
  if (lay.wind && lay.wind.key === key) return lay.wind;
  const pa = jetPx(f[0]), pb = f[1] === f[0] ? pa : jetPx(f[1]); if (!pa || !pb) return lay.wind || null;   // the last grid stands in while an image comes
  const L = WN.levels_fl, u = L.map(() => new Float32Array(g.wx * g.wy)), v = L.map(() => new Float32Array(g.wx * g.wy));
  for (let y = 0; y < g.wy; y++) for (let x = 0; x < g.wx; x++) {
    const la = g.la0 + (y + 0.5) * g.ws, lo = g.lo0 + (x + 0.5) * g.ws, i = y * g.wx + x;
    L.forEach((_, j) => { const a = windPx(pa, j, la, lo), b = windPx(pb, j, la, lo); u[j][i] = a[0] + (b[0] - a[0]) * wt; v[j][i] = a[1] + (b[1] - a[1]) * wt; });
  }
  return (lay.wind = { key, ...g, u, v });
}
// The layer at one flight level and moment as a small image (a pixel per cell, north up),
// blended between the maps before and after and between the levels either side.
// Built again only when the level, the minute or the colours change.
// Where cloud shows on the map at level k: the offset of the nearest wx level's plane in a file, or -1 (none in the
// file, the Cloud layer off, or the level above the wx levels).
function cloudOff(lay, k, Tn) {
  const WL = WX && WX.wx_planes && WX.wx_levels_fl; if (!WL || !ov("cloud") || !Tn || k > WL[WL.length - 1] + 15) return -1;
  if (Tn.length < (WX.wx_planes + WL.length + 1) * lay.plane) return -1;
  let j = 0; for (let n = 1; n < WL.length; n++) if (Math.abs(WL[n] - k) < Math.abs(WL[j] - k)) j = n;
  return (WX.wx_planes + j) * lay.plane;
}
// ---------- the jet stream on the map: wind speed at the layer's level, from the wind images (GFS at FL300, 340 and 390),
// one value (knots) per layer cell, read between the 1 degree pixels so it is smooth. Shown from JET_FL up, under the
// turbulence; 80 kt and more is shaded, deeper as it gets faster.
const JET_FL = 250, JET_KT = 80, JETPX = new Map(); let JET = { key: "" }, JGEN = 0;
function jetPx(file) {                   // a wind image if it is here, else null (and asked for)
  if (JETPX.has(file)) { const px = JETPX.get(file); if (px) { JETPX.delete(file); JETPX.set(file, px); } return px || null; }   // the newest used stay
  JETPX.set(file, null);
  loadWind(file).then(px => { JETPX.delete(file); JETPX.set(file, px); while (JETPX.size > 6) JETPX.delete(JETPX.keys().next().value); JGEN++; mapSoon(); }).catch(() => JETPX.set(file, false));
  return null;
}
// The two wind images either side of a moment and how far between them it is, as the turbulence is blended:
// every forecast layer follows the slider minute by minute, not the nearest three-hourly map.
function jetFiles(lay, ms) {
  if (!WN) return null; const [t0, t1, wt] = bracket(lay.T, ms), fa = windTileFor(lay.T[t0]), fb = windTileFor(lay.T[t1]);
  if (!fa && !fb) return null; return !fa ? [fb, fb, 0] : !fb || fb === fa ? [fa, fa, 0] : [fa, fb, wt];
}
// The wind is blended between the two images and the two stored levels at the images' own 1 degree, then read once per
// layer cell, only near where it is fast enough to show. Before 24 Dec each image was read per cell first, and kept: a
// new image or altitude held the map still for a moment (Ryan: "the turbulence patches freezes and unfreezes").
function jetPlane(lay, ms, k) {          // Uint8Array, rows from the south as the layer's cells (0 well away from a jet), or null
  if (!WN || !ov("jet") || k < JET_FL) return null;
  const f = jetFiles(lay, ms); if (!f) return null;
  let A = jetPx(f[0]), B = f[1] === f[0] ? A : jetPx(f[1]); if (!A && !B) return null;
  const wt = !A || !B || A === B ? 0 : Math.round(f[2] * 180) / 180; A = A || B; B = B || A;   // an image not in yet: the other one stands in
  const key = [lay.id, f[0], f[1], wt, k, JGEN].join("|"); if (JET.key === key) return JET.v;
  const [w, h] = WN.size, [j0, j1, wj] = bracket(WN.levels_fl, k), nx = lay.nx, ny = lay.ny, z = WN.zero, s = WN.knots_per_step, N = w * h;
  const mix = [];                          // [picture, first byte of the level, share]
  for (const [px, p] of [[A, 1 - wt], [B, wt]]) for (const [j, q] of [[j0, 1 - wj], [j1, wj]]) if (p * q > 0) mix.push([px, j * N * 4, p * q * s]);
  const U = new Float32Array(N), V = new Float32Array(N), hot = new Uint8Array(N);
  for (const [px, o, q] of mix) for (let i = 0, p = o; i < N; i++, p += 4) { U[i] += (px[p] - z) * q; V[i] += (px[p + 1] - z) * q; }
  for (let y = 0, i = 0; y < h; y++) for (let x = 0; x < w; x++, i++) {   // a fast place marks the squares up to two away, so edges still blend with true values
    if (U[i] * U[i] + V[i] * V[i] < JET_KT * JET_KT) continue;
    for (let yy = Math.max(0, y - 2), y1 = Math.min(h - 1, y + 1); yy <= y1; yy++) for (let d = -2; d < 2; d++) hot[yy * w + (x + d + w) % w] = 1;
  }
  const c0 = new Int32Array(nx), c1 = new Int32Array(nx), tc = new Float32Array(nx), v = new Uint8Array(nx * ny);
  for (let x = 0; x < nx; x++) { const lo = (((lay.lo0 + (x + 0.5) * lay.step) % 360) + 360) % 360, c = Math.floor(lo); c0[x] = c % w; c1[x] = (c + 1) % w; tc[x] = lo - c; }
  for (let y = 0; y < ny; y++) {
    const fr = Math.min(h - 1.001, Math.max(0, 90 - (lay.la0 + (y + 0.5) * lay.step))), r0 = Math.floor(fr), tr = fr - r0, o = y * nx, a = r0 * w, b = a + w;
    for (let x = 0; x < nx; x++) {
      const p = c0[x]; if (!hot[a + p]) continue;
      const q = c1[x], t = tc[x], w01 = t * (1 - tr), w00 = 1 - tr - w01, w11 = t * tr, w10 = tr - w11;
      const u = U[a + p] * w00 + U[a + q] * w01 + U[b + p] * w10 + U[b + q] * w11, n = V[a + p] * w00 + V[a + q] * w01 + V[b + p] * w10 + V[b + q] * w11, sp = Math.sqrt(u * u + n * n);
      v[o + x] = sp > 255 ? 255 : sp;
    }
  }
  JET = { key, v }; return v;
}
// The wind at a place, level and moment, and the vertical shear (kt per 1,000 ft) between the stored levels round it, for the tap card.
function windBlend(lay, ms, lat, lon) {   // per stored level [u, v], blended between the images either side of ms, or null
  const f = jetFiles(lay, ms), pa = f && JETPX.get(f[0]), pb = f && JETPX.get(f[1]); if (!pa || !pb) return null;
  return WN.levels_fl.map((_, j) => { const a = windPx(pa, j, lat, lon), b = windPx(pb, j, lat, lon); return [a[0] + (b[0] - a[0]) * f[2], a[1] + (b[1] - a[1]) * f[2]]; });
}
function jetAt(lay, ms, k, lat, lon) {
  const lv = windBlend(lay, ms, lat, lon); if (!lv) return null;
  const L = WN.levels_fl, [u, v] = windMix(lv, k);
  let [j0, j1] = bracket(L, k); if (j0 === j1) { if (j0 > 0) j0--; else j1++; }
  const sh = Math.hypot(lv[j1][0] - lv[j0][0], lv[j1][1] - lv[j0][1]) / ((L[j1] - L[j0]) / 10);
  return { kt: Math.hypot(u, v), from: (Math.atan2(-u, -v) / rad + 360) % 360, shear: sh };
}
// ---------- storm tops from satellites and lightning, now (tools/satellite.py): a 0.5 degree picture of the world from
// 90N and 180W, red = the coldest cloud top in kelvin - 150 where colder than about -48 C, green = GOES lightning flashes in
// the last 30 min. The lightning shows when the map's moment is within 90 min of the pictures. The purple goes over to NOAA's
// forecast storm cloud (the plane after the levels in each forecast file) from 30 to 90 min away, and is the forecast alone at
// every other time and where these satellites don't see (Ryan, 30 Dec: "The purple only appears when the slider is ... near that area").
let SAT = null, SGEN = 0;
async function loadSat() {
  try {
    const r = await fetch("data/sat/index.json", { cache: "no-store" }); if (!r.ok) return; const j = await r.json(); if (!j || !j.made) return;
    if (SAT && SAT.meta.made === j.made) return;
    const im = await fetch("data/sat/now.png?" + encodeURIComponent(j.made)); if (!im.ok) return;
    const bmp = await createImageBitmap(await im.blob(), { colorSpaceConversion: "none", premultiplyAlpha: "none" });
    const cv = document.createElement("canvas"); cv.width = bmp.width; cv.height = bmp.height;
    const g = cv.getContext("2d", { willReadFrequently: true }); g.drawImage(bmp, 0, 0);
    const px = g.getImageData(0, 0, cv.width, cv.height).data, n = cv.width * cv.height, top = new Uint8Array(n), fl = [];
    for (let i = 0; i < n; i++) { top[i] = px[i * 4]; if (px[i * 4 + 1]) fl.push(i, px[i * 4 + 1]); }
    SAT = { meta: j, w: cv.width, h: cv.height, step: j.step || 0.5, top, fl, at: Date.parse(j.made) }; SGEN++; mapSoon();
  } catch (e) {}
}
const satOn = ms => ov("storm") && SAT && Math.abs(ms - SAT.at) <= 90 * 60000;
const satIx = (la, lo) => Math.min(SAT.h - 1, Math.max(0, Math.floor((90 - la) / SAT.step))) * SAT.w + (Math.floor((((lo + 180) % 360) + 360) % 360 / SAT.step) % SAT.w);
const satShare = ms => satOn(ms) ? Math.min(1, (90 - Math.abs(ms - SAT.at) / 60000) / 60) : 0;   // how much of the purple is the satellites', the rest is the forecast
// What each satellite sees: up to 75 degrees from straight above, as tools/satellite.py keeps it, which is 66.6 degrees along the ground from the place under it.
const SATLON = { "Himawari-9": 140.7, "GOES-19": -75.2, "GOES-18": -137.2 }, satSees = (la, lo) => Object.keys(SAT.meta.images || SATLON).some(n => n in SATLON && Math.cos(la * rad) * Math.cos((lo - SATLON[n]) * rad) > .397);
// How strongly storms are drawn, 0 to 170 (U.storm): by the coldness of the top, or by the forecast's cover. In NOAA's picture of
// that cover the light greys are the most and the dark ones the least, the reverse of what the files say (20 to 100): on 30 Dec
// the satellites saw a cold top in 66% of the cells marked 20 in the tropics, 46% of those marked 36 and 20% of those marked 60 to 100.
const topInk = v => 50 + Math.round(Math.min(1, Math.max(0, (75 - v) / 30)) * 120), coverOf = v => v && v !== 255 ? 120 - v : 0, COVERINK = Uint8Array.from({ length: 256 }, (_, v) => { const c = coverOf(v); return c ? 40 + (c - 20) * .8 : 0; });
// Round shapes instead of the 0.5 degree squares (Ryan, 30 Dec: "quite blocky"): each cell with the ones round it (1 2 1, twice).
// A storm of one cell would be lost in that: once round is kept where it is more. U.storm then gives the shape its edge.
function inkRound(v, nx, ny) {
  let a = v, one = null; const b = new Uint16Array(nx * ny);
  for (let q = 0; q < 2; q++) { const o = new Uint8Array(nx * ny); b.fill(0);
    for (let y = 0, i = 0; y < ny; y++) for (let x = 0; x < nx; x++, i++) { const c = a[i]; if (!c) continue; b[i] += 2 * c; b[x ? i - 1 : i + nx - 1] += c; b[x < nx - 1 ? i + 1 : i - nx + 1] += c; }
    for (let y = 0, i = 0; y < ny; y++) for (let x = 0; x < nx; x++, i++) { const t = (y ? b[i - nx] : b[i]) + 2 * b[i] + (y < ny - 1 ? b[i + nx] : b[i]); if (t) o[i] = t >> 4; }
    one = a; a = o; }
  for (let i = 0; i < a.length; i++) if (one[i] > a[i]) a[i] = one[i];
  return a;
}
const FCINK = new WeakMap();
function coverPlane(lay, T) {           // a forecast map's storms, per layer cell, rows from the south; worked out once a map
  let c = FCINK.get(T); if (c && c.id === lay.id) return c.v;
  const o = D.levels_fl.length * lay.plane; if (!T || T.length < o + lay.plane || T[o] === 255) return null;
  const v = new Uint8Array(lay.nx * lay.ny); for (let y = 0, n = 0; y < lay.ny; y++) { const rb = o + lay.rowOff[y]; for (let x = 0; x < lay.nx; x++, n++) v[n] = COVERINK[T[rb + lay.cols[x]]]; }
  c = { id: lay.id, v: inkRound(v, lay.nx, lay.ny) }; FCINK.set(T, c); return c.v;
}
let SATP = { key: "" };
function satPlane(lay, ms) {            // per layer cell, rows from the south: 0 not seen, 1 seen and no storm, else topInk
  if (!satOn(ms)) return null;
  const key = lay.id + "|" + SGEN; if (SATP.key === key) return SATP.v;
  const { nx, ny } = lay, u = new Uint8Array(nx * ny), at = (y, x) => [lay.la0 + (y + 0.5) * lay.step, lay.lo0 + (x + 0.5) * lay.step];
  for (let y = 0; y < ny; y++) for (let x = 0; x < nx; x++) { const t = SAT.top[satIx(...at(y, x))]; if (t) u[y * nx + x] = topInk(t); }
  const v = inkRound(u, nx, ny); for (let y = 0; y < ny; y++) for (let x = 0; x < nx; x++) if (!v[y * nx + x] && satSees(...at(y, x))) v[y * nx + x] = 1;
  SATP = { key, v }; return v;
}
// The storms of a moment, for layerImage and layerFine: a function of a layer cell (rows from the south), or null.
// Q: layPair's. The forecast fades from one map to the next; a map without its storm picture yet (all 255) leaves it to the other.
function stormInk(lay, Q, ms) {
  if (!ov("storm")) return null;
  const a = Q.a && coverPlane(lay, Q.a), b = Q.b && coverPlane(lay, Q.b), A = a || b, B = b || a, w = a && b ? Q.w : 0, S = satPlane(lay, ms), s = S ? satShare(ms) : 0, far = ms > lay.T[lay.T.length - 1] ? .5 : 1;   // past the last map it is held, so paler
  if (!A && !S) return null;
  return n => { const t = S ? S[n] : 0, x = A ? A[n] : 0, y = B ? B[n] : 0, f = (x + (y - x) * w) * far; return t ? f + ((t > 1 ? t : 0) - f) * s : f; };
}
function boltAt(g, x, y) {               // a small lightning bolt
  g.beginPath(); g.moveTo(x + 1.5, y - 5); g.lineTo(x - 2.5, y + 0.8); g.lineTo(x, y + 0.8); g.lineTo(x - 1.5, y + 5); g.lineTo(x + 2.5, y - 0.8); g.lineTo(x, y - 0.8); g.closePath(); g.fill(); g.stroke();
}
// Which flashes get a bolt where they crowd: the strongest in each square of the ground, 11 to 22 px wide at this zoom (ky, px
// a degree) and halving as it grows. Never from what is on screen, so moving the map can't swap them, and zooming in only adds.
let BOLTS = { key: "" };
function boltPick(ky) {
  const z = Math.floor(Math.log2(ky / 11)), key = SGEN + "|" + z; if (BOLTS.key === key) return BOLTS.list;
  const c = Math.pow(2, -z), best = new Map();
  for (let k = 0; k < SAT.fl.length; k += 2) {
    const i = SAT.fl[k], n = SAT.fl[k + 1], la = 90 - (Math.floor(i / SAT.w) + 0.5) * SAT.step, lo = -180 + (i % SAT.w + 0.5) * SAT.step, q = Math.floor(la / c) + "," + Math.floor(lo / c), b = best.get(q);
    if (!b || n > b[2]) best.set(q, [la, lo, n]);
  }
  BOLTS = { key, list: [...best.values()] }; return BOLTS.list;
}
function drawBolts(g, ms, ky, at, W, H) {   // at(lat, lon) -> [x, y, how solid 0-1]
  if (!satOn(ms) || !SAT.fl.length) return;
  g.save(); g.fillStyle = "#facc15"; g.strokeStyle = "rgba(0,0,0,.55)"; g.lineWidth = 0.8;
  for (const [la, lo] of boltPick(ky)) {
    const [x, y, a] = at(la, lo); if (a <= 0 || x < -6 || x > W + 6 || y < -6 || y > H + 6) continue;
    g.globalAlpha = Math.min(1, a); boltAt(g, x, y);
  }
  g.restore();
}
let LIMG = { key: "", cv: null }, GBUF = null, TBUF = null;
const rgbOf = c => { const n = (String(c).match(/-?\d*\.?\d+/g) || [0, 0, 0]).slice(0, 3).map(Number); return /^color\(/.test(c) ? n.map(v => Math.round(v * 255)) : n; };
// win: [c0, c1, r0, r1], the cells wanted (columns, and rows from the north), or none for the whole
// world (the globe needs it all). Only those cells, plus a quarter as much again round them so small
// drags don't rebuild it, are worked out; the rest of the picture is left empty.
const layerKey = (lay, k, when) => [lay.id, k, Math.round(when / 60000) * 60000, [1, 2, 3].map(c => catColor(c)).join(), layHas(lay), ov("maybe"), ov("cloud"), ov("jet") && k >= JET_FL ? "j" + JGEN : "", ov("storm") ? "s" + SGEN : ""].join("|");
// Colours by EDR x 100 (0-255), shaded within each category as Turbli shades its map, with the steps
// between categories kept. Air the forecast before this one had smoother ("less sure") keeps its colour and gets
// light stripes (paler, before 27 Dec, it looked like a hole in the patch). Paler: past the last map ("less"), WTD's own
// estimate ("est") and the "could be bumpy" zone round rough air (within about 100 km, an hour or a forecast level, or
// rough in the forecast before). Packed as 32-bit pixels for layerImage.
let LUT = { key: "" };
function edrLut() {
  const T = D.thresholds, c = [1, 2, 3].map(k => rgbOf(catColor(k))), key = c.join() + [T.light, T.moderate, T.severe].join() + darkNow();
  if (LUT.key === key) return LUT;
  const l0 = T.light * 100, l1 = T.moderate * 100, l2 = T.severe * 100, white = [255, 255, 255], dk = darkNow();
  const mix = (a, b, f) => a.map((x, i) => x + (b[i] - x) * f), dark = a => a.map(x => x * 0.62);
  // light in blues (pale to deep), moderate in oranges, severe in reds, as Turbli: light recedes, the rest stands out
  const stops = [[l0, mix(c[0], white, 0.55)], [l1 - 1, c[0]], [l1, mix(c[1], white, 0.3)], [(l1 + l2) / 2, c[1]], [l2, c[2]], [l2 + 25, dark(c[2])]];
  const rgb = [];
  for (let v = 0; v < 256; v++) {
    let k = 0; while (k < stops.length - 1 && v > stops[k + 1][0]) k++;
    const [va, ca] = stops[k], [vb, cb] = stops[Math.min(k + 1, stops.length - 1)];
    rgb.push((v <= va ? ca : v >= vb ? cb : mix(ca, cb, (v - va) / (vb - va))).map(Math.round));
  }
  const pack = (a, al) => ((al << 24) | (a[2] << 16) | (a[1] << 8) | a[0]) >>> 0;
  // stronger on a dark map, where see-through colours turn muddy
  LUT = { key, rgb, sure: Uint32Array.from(rgb, a => pack(a, dk ? 205 : 170)), less: Uint32Array.from(rgb, a => pack(a, dk ? 72 : 56)), est: Uint32Array.from(rgb, a => pack(a, dk ? 150 : 125)),   // est: WTD's estimate below the official maps
          halo: Uint32Array.from([[0, 0, 0], ...c], (a, k) => k ? pack(a, dk ? 60 : 45) : 0),
          cloud: Uint32Array.from([0, dk ? [203, 213, 225] : [100, 116, 139], dk ? [186, 230, 253] : [71, 85, 105]], (a, k) => k ? pack(a, dk ? 95 : 120) : 0),   // 1 cloud, 2 icy cloud
          storm: Uint32Array.from({ length: 256 }, (_, v) => v ? pack(dk ? [240, 171, 252] : [192, 38, 211], Math.round(Math.min(1, Math.max(0, (v - 28) / 10)) * (dk ? v + 20 : v))) : 0),   // by stormInk; nothing up to 28 and all of it from 38, a clean edge as the turbulence has
          /* faint, from nothing at its edge: it isn't turbulence */ jet: Uint32Array.from({ length: 256 }, (_, v) => v < JET_KT ? 0 : pack(dk ? [196, 181, 253] : [124, 58, 237], Math.round(6 + Math.min(1, (v - JET_KT) / 80) * (dk ? 80 : 66)))) };
  return LUT;
}
const edrRgb = v => { const a = edrLut().rgb[Math.max(0, Math.min(255, Math.round(v)))]; return `rgb(${a[0]},${a[1]},${a[2]})`; };
// The largest value within r cells, across then down; only cells with something spread, as most are empty.
function spread2(M, w, h, r) {
  const t = new Uint8Array(w * h), o = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {           // across: a run of equal values only spreads from its two ends
    const b = y * w;
    for (let x = 0; x < w; x++) {
      const v = M[b + x]; if (!v) continue;
      let e = x; while (e + 1 < w && M[b + e + 1] === v) e++;
      for (let xx = Math.max(0, x - r), x1 = Math.min(w - 1, e + r); xx <= x1; xx++) if (t[b + xx] < v) t[b + xx] = v;
      x = e;
    }
  }
  for (let x = 0; x < w; x++) {           // down, the same way
    for (let y = 0; y < h; y++) {
      const v = t[y * w + x]; if (!v) continue;
      let e = y; while (e + 1 < h && t[(e + 1) * w + x] === v) e++;
      for (let yy = Math.max(0, y - r), y1 = Math.min(h - 1, e + r); yy <= y1; yy++) { const n = yy * w + x; if (o[n] < v) o[n] = v; }
      y = e;
    }
  }
  return o;
}
function layerImage(lay, k, when, win) {
  const LL = D.levels_fl, T = D.thresholds, U = edrLut(), minute = Math.round(when / 60000) * 60000, nx = lay.nx, ny = lay.ny;
  const key = layerKey(lay, k, when), L = LIMG.win;
  if (LIMG.key === key && LIMG.cv && (LIMG.full || (win && win[0] >= L[0] && win[1] <= L[1] && win[2] >= L[2] && win[3] <= L[3]))) return LIMG.cv;
  let [c0, c1, r0, r1] = win || [0, nx, 0, ny];
  if (win) { const ew = (c1 - c0) >> 2, eh = (r1 - r0) >> 2; c0 = Math.max(0, c0 - ew); c1 = Math.min(nx, c1 + ew); r0 = Math.max(0, r0 - eh); r1 = Math.min(ny, r1 + eh); }
  const full = !win || (c1 - c0) * (r1 - r0) > 0.6 * nx * ny; if (full) [c0, c1, r0, r1] = [0, nx, 0, ny];
  let [j0, j1, wj] = bracket(LL, k);
  const Q = layPair(lay, minute, k), { A, B, wt } = Q; if (!A) return null;   // a map not in yet: the other one stands in
  if (j0 === j1) wj = 0;
  const calm = CALM * 100, l0 = T.light * 100, l1 = T.moderate * 100, l2 = T.severe * 100, uj = 1 - wj, more = MORE * wt * (1 - wt), F = Q.F, U1 = F && new Float32Array(nx), V1 = F && new Float32Array(nx), wn = 1 - wt;
  const P = lay.plane, o0 = j0 * P, o1 = j1 * P, ro = lay.rowOff, co = lay.cols, w = c1 - c0, h = r1 - r0;
  // the forecast before this one, at the nearer time and level: 0 = same category (or none), else 1 + its category
  const Tn = Q.first ? Q.a : Q.b, pv = lay.pp && Tn.length >= (lay.pp + LL.length) * P ? (lay.pp + (wj < 0.5 ? j0 : j1)) * P : -1;
  const co2 = cloudOff(lay, k, Tn), cl = U.cloud;
  const J = jetPlane(lay, minute, k), jl = U.jet, SI = stormInk(lay, Q, minute), sl = U.storm;
  const cv = LIMG.cv || document.createElement("canvas"), cx = cv.getContext("2d");
  if (cv.width !== nx || cv.height !== ny) { cv.width = nx; cv.height = ny; } else cx.clearRect(0, 0, nx, ny);
  const im = cx.createImageData(w, h), d = new Uint32Array(im.data.buffer), M = new Uint8Array(w * h), sure = U.sure, est = D.est_below_fl && k < D.est_below_fl; let N = null;
  const xt = minute > lay.T[lay.T.length - 1];   // after the last map: it is held, so paler
  for (let rr = 0; rr < h; rr++) {
    const yy = ny - 1 - r0 - rr, rb = ro[yy], out = rr * w, near = v => { const y = (v + .5) | 0; return y < 0 ? 0 : y >= ny ? ny - 1 : y; };
    if (F) flowRow(lay, Q, yy, c0, c1, U1, V1);
    for (let cc = 0; cc < w; cc++) {
      const i = rb + co[c0 + cc]; let ia = i, ib = i;
      if (F) {                               // moved, to the nearest cell: this picture is only drawn small
        const x = c0 + cc, u = U1[x], v = V1[x], xa = (x - u * wt + nx + .5 | 0) % nx, xb = (x + u * wn + nx + .5 | 0) % nx;
        ia = ro[near(yy - v * wt)] + co[xa]; ib = ro[near(yy + v * wn)] + co[xb];
      }
      const a = A[o0 + ia], b = A[o1 + ia], c = B[o0 + ib], e = B[o1 + ib], q = pv >= 0 ? Tn[pv + (Q.first ? ia : ib)] : 0;
      const cw = co2 >= 0 ? Tn[co2 + i] : 0; if (cw && cw < 3) d[out + cc] = cl[cw];   // cloud, under any turbulence
      if (J) { const jv = J[(ny - 1 - r0 - rr) * nx + c0 + cc]; if (jv >= JET_KT) d[out + cc] = jl[jv]; }   // the jet stream, under it too
      if (SI) { const sv = SI(yy * nx + c0 + cc) | 0; if (sv > 28) d[out + cc] = sl[sv]; }   // storms, over the jet
      if ((a | b | c | e | q) === 0) continue;   // most of the world: nothing at either level or time
      let mx = a > b ? a : b; if (c > mx) mx = c; if (e > mx) mx = e;
      if (mx < l0) { if (q > 1) M[out + cc] = q - 1; continue; }   // the forecast before had rough air here
      const qc = q ? q - 1 : 0, mc = mx >= l2 ? 3 : mx >= l1 ? 2 : 1;
      M[out + cc] = mc > qc ? mc : qc;        // the worst at either time or level, or in the forecast before
      const a1 = a || calm, b1 = b || calm, c1 = c || calm, e1 = e || calm, v = (a1 + (c1 - a1) * wt + more * Math.abs(a1 - c1)) * uj + (b1 + (e1 - b1) * wt + more * Math.abs(b1 - e1)) * wj;   // betweenMaps at either level
      if (v >= l0) { const ls = q && qc < (v >= l2 ? 3 : v >= l1 ? 2 : 1); d[out + cc] = (est ? U.est : xt ? U.less : sure)[v | 0]; if (ls && !xt && !est) (N || (N = new Uint32Array(w * h)))[out + cc] = 0xffffffff; }
    }
  }
  if (ov("maybe")) {                       // "could be bumpy": within 2 cells (about 100 km) of any of that; off unless chosen
    const Z = spread2(M, w, h, 2), halo = U.halo;
    for (let n = 0; n < w * h; n++) if (Z[n] && !d[n]) d[n] = halo[Z[n]];
  }
  cx.putImageData(im, c0, r0); LIMG = { key, cv, un: sureMask(LIMG.un, N, w, h, nx, ny, c0, r0), ux: full ? N : null, px: full ? d : null, win: [c0, c1, r0, r1], full }; return cv;
}
// Zoomed in, the cells on screen at finer than the forecast's 0.5 degrees: each fine pixel blends the four nearest
// cell centres' values, so outlines run smooth (as Turbli's) instead of in steps. Cheap, because the more it
// zooms in the fewer cells are on screen: about one fine pixel per two screen pixels whatever the zoom.
let LFINE = { key: "" }; const FINE = 1.4;   // from this many points a cell: a whole ocean on a small phone is 1.7, and its patches showed stairs
// (further out, layerImage's cells are about a point)
// Where the shading is less sure (d: its pixels, w by h at x, y of the W by H picture), as a white picture the size of the shading's own; null when nowhere.
function sureMask(was, d, w, h, W = w, H = h, x = 0, y = 0) {
  if (!d) return { cv: null, own: was && was.own };
  const cv = (was && was.own) || document.createElement("canvas"), g = cv.getContext("2d"); if (cv.width !== W || cv.height !== H) { cv.width = W; cv.height = H; } else g.clearRect(0, 0, W, H);
  const im = g.createImageData(w, h); new Uint32Array(im.data.buffer).set(d); g.putImageData(im, x, y);
  let a = w, b = 0, t = h, u = 0; for (let j = 0; j < h; j++) { const o = j * w; let i = 0; while (i < w && !d[o + i]) i++; if (i === w) continue; let e = w - 1; while (!d[o + e]) e--; if (i < a) a = i; if (e >= b) b = e + 1; if (j < t) t = j; u = j + 1; }
  return { cv, own: cv, box: [x + a, y + t, x + b, y + u] };   // box: the part of it with anything in
}
// The stripes stay on the ground when the map moves. Their distance is a power of two of the ground, 8 to 16 points on
// screen, so zooming in only puts new ones between those there are. STRIPE: how white they are, and their share of the distance.
const STRIPE = { a: 0.7, w: 0.3 };
const stripeOn = v => { let o = v & 0xff000000; for (const b of [0, 8, 16]) { const c = v >>> b & 255; o |= Math.round(c + (255 - c) * STRIPE.a) << b; } return o >>> 0; };   // one packed pixel under a stripe
let STRIPES = null, STRIPET = null;
function drawStripes(g, W, H, x0, y0, s, rects, put) {   // x0, y0: a place on the ground, on screen; s: points a degree; rects: where there are any; put(c) draws the mask
  let a = W, b = H, e = 0, f = 0; for (const r of rects) { a = Math.min(a, r[0]); b = Math.min(b, r[1]); e = Math.max(e, r[2]); f = Math.max(f, r[3]); }
  a = Math.max(0, Math.floor(a) - 1); b = Math.max(0, Math.floor(b) - 1); e = Math.min(W, Math.ceil(e) + 1); f = Math.min(H, Math.ceil(f) + 1); if (e <= a || f <= b) return;   // only that part of the screen is worked on
  const dpr = Math.min(1.5, dprNow()), c = STRIPES || (STRIPES = document.createElement("canvas")), w = Math.ceil(W * dpr), h = Math.ceil(H * dpr), x = c.getContext("2d"), cw = Math.min(w, Math.ceil((e - a) * dpr)), ch = Math.min(h, Math.ceil((f - b) * dpr));
  if (c.width !== w || c.height !== h) { c.width = w; c.height = h; }
  x.save(); x.beginPath(); x.rect(0, 0, cw, ch); x.clip(); x.clearRect(0, 0, cw, ch);
  x.setTransform(dpr, 0, 0, dpr, -a * dpr, -b * dpr); x.imageSmoothingEnabled = true; put(x);
  const p = s * Math.pow(2, Math.ceil(Math.log2(8 / s))), at = (x0 + y0) % p, n = Math.max(8, Math.round(p * dpr)), T = STRIPET || (STRIPET = {});
  if (T.n !== n) {                         // one square of the stripes, repeated: far less work than drawing each line
    const t = T.c || (T.c = document.createElement("canvas")); t.width = t.height = n; const y = t.getContext("2d"); y.strokeStyle = "#fff"; y.lineWidth = n * STRIPE.w * Math.SQRT1_2; y.beginPath();
    for (const q of [0, n, 2 * n]) { y.moveTo(q + n, -n); y.lineTo(q - 2 * n, 2 * n); } y.stroke(); T.n = n; T.p = x.createPattern(t, "repeat"); }
  T.p.setTransform(new DOMMatrix([p / n, 0, 0, p / n, at, 0]));
  x.globalCompositeOperation = "source-in"; x.fillStyle = T.p; x.fillRect(a, b, e - a, f - b);
  x.restore(); g.save(); g.globalAlpha = STRIPE.a; g.drawImage(c, 0, 0, cw, ch, a, b, cw / dpr, ch / dpr); g.restore();
}
// Each cell's value with the ones round it (1 2 1 across and up, twice), in place, for a window of w by h cells.
let RND = [];
function cellRound(v, w, h) {
  const n = w * h, b = RND.length >= n ? RND : (RND = new Float32Array(n));
  for (let q = 0; q < 2; q++) {
    for (let y = 0, i = 0; y < h; y++) for (let x = 0; x < w; x++, i++) b[i] = v[x ? i - 1 : i] + 2 * v[i] + v[x < w - 1 ? i + 1 : i];
    for (let y = 0, i = 0; y < h; y++) { const u = y ? -w : 0, o = y < h - 1 ? w : 0; for (let x = 0; x < w; x++, i++) v[i] = (b[i + u] + 2 * b[i] + b[i + o]) / 16; }
  }
  return v;
}
// WTD's own estimate changes from cell to cell (coasts, hills), so its patches came out square: rounded with the cells round
// them, never under a cell's own value, so nothing the estimate has is lost. Half a step of the 0.02 off so the area
// drawn grows little (7 to 17% on one map). share: all of it from FL100 down, less up to the official maps, so the altitude slider doesn't jump.
function estRound(V, w, h, share) {
  const S = cellRound(V.slice(), w, h);
  for (let i = 0; i < V.length; i++) { const x = S[i] - .5 - V[i]; if (x > 0) V[i] += x * share; }
  return V;
}
// The official maps' cells rounded with those round them (31 Dec: their patches had stairs for edges). What the rounding would
// wipe out, a patch or a neck one cell wide, stands above everything rounded near it, and gets back by how much it does; so
// nothing on the map is lost, and nothing jumps as the values change with time.
function patchRound(V, w, h) {
  const S = cellRound(V.slice(), w, h), up = [];
  for (let y = 0, i = 0; y < h; y++) for (let x = 0; x < w; x++, i++) {
    const v = V[i]; if (v <= S[i]) continue; let m = S[i];   // only where the rounding took something, along the edges
    for (let b = y ? -w : 0, e = y < h - 1 ? w : 0; b <= e; b += w) for (let a = x ? -1 : 0; a < 2; a++) if (x + a < w && S[i + b + a] > m) m = S[i + b + a];
    if (v > m) up.push(i, v - m);
  }
  for (let k = 0; k < up.length; k += 2) S[up[k]] += up[k + 1];
  return S;
}
// one packed colour going over into another: t of b, 1 - t of a; either may be nothing (0)
function mixPx(a, b, t) {
  const x = (a >>> 24) * (1 - t), y = (b >>> 24) * t, n = x + y; if (n < .5) return 0; const f = y / n; let o = Math.round(n) << 24;
  for (const q of [0, 8, 16]) { const c = a >>> q & 255; o |= Math.round(c + ((b >>> q & 255) - c) * f) << q; } return o >>> 0;
}
function layerFine(lay, k, when, win, sub) {
  const key = layerKey(lay, k, when) + "|" + sub, F = LFINE;
  if (F.key === key && win[0] >= F.c0 && win[1] <= F.c1 && win[2] >= F.r0 && win[3] <= F.r1) return F;
  const LL = D.levels_fl, T = D.thresholds, U = edrLut(), minute = Math.round(when / 60000) * 60000, nx = lay.nx, ny = lay.ny, mg = 4;
  const c0 = Math.max(0, win[0] - mg), c1 = Math.min(nx, win[1] + mg), r0 = Math.max(0, win[2] - mg), r1 = Math.min(ny, win[3] + mg), w = c1 - c0, h = r1 - r0;
  if (w <= 0 || h <= 0) return null;
  let [j0, j1, wj] = bracket(LL, k);
  const Q = layPair(lay, minute, k), { A, B, wt } = Q, m = new Float64Array(12); if (!A) return null;
  if (j0 === j1) wj = 0;
  const calm = CALM * 100, l0 = T.light * 100, l1 = T.moderate * 100, l2 = T.severe * 100;
  const P = lay.plane, o0 = j0 * P, o1 = j1 * P, ro = lay.rowOff, co = lay.cols;
  const Tn = Q.first ? Q.a : Q.b, pv = lay.pp && Tn.length >= (lay.pp + LL.length) * P ? (lay.pp + (wj < 0.5 ? j0 : j1)) * P : -1, maybe = ov("maybe");
  const V = new Float32Array(w * h).fill(calm), LS = new Uint8Array(w * h), M = maybe ? new Uint8Array(w * h) : null, xt = minute > lay.T[lay.T.length - 1], est = D.est_below_fl && k < D.est_below_fl;
  // cloud blended in time too: how much of it is there (0-255) between the two maps, and its kind at the nearer one
  const co2 = cloudOff(lay, k, Tn), coA = cloudOff(lay, k, Q.a), coB = cloudOff(lay, k, Q.b), tb = coA >= 0 && coB >= 0 && Q.a !== Q.b;
  const C = co2 >= 0 ? new Uint8Array(w * h) : null, CF = C ? new Float32Array(w * h) : null, cl = U.cloud, wA = Math.round(255 * (1 - Q.w)), wB = 255 - wA;
  const J0 = jetPlane(lay, minute, k), J = J0 ? new Uint8Array(w * h) : null, jl = U.jet;
  if (J) for (let rr = 0; rr < h; rr++) J.set(J0.subarray((ny - 1 - r0 - rr) * nx + c0, (ny - 1 - r0 - rr) * nx + c1), rr * w);
  const SI = stormInk(lay, Q, minute), SPw = SI ? new Uint8Array(w * h) : null, sl = U.storm;
  if (SPw) for (let rr = 0; rr < h; rr++) { const o = (ny - 1 - r0 - rr) * nx; for (let cc = c0; cc < c1; cc++) SPw[rr * w + cc - c0] = SI(o + cc); }
  for (let rr = 0; rr < h; rr++) {          // each cell: its value, whether less sure, and (for "maybe") the worst nearby
    const yy = ny - 1 - r0 - rr, rb = ro[yy], out = rr * w;
    for (let cc = 0; cc < w; cc++) {
      layPlace(lay, Q, c0 + cc, yy, m); const i = rb + co[c0 + cc], ia = layNear(m, 0), ib = layNear(m, 6), q = pv >= 0 ? Tn[pv + (Q.first ? ia : ib)] : 0;
      if (C) { const cw = Tn[co2 + i]; if (cw < 3) C[out + cc] = cw;
        if (tb) { const x1 = Q.a[coA + i], x2 = Q.b[coB + i]; CF[out + cc] = (x1 && x1 < 3 ? wA : 0) + (x2 && x2 < 3 ? wB : 0); if (!C[out + cc] && CF[out + cc]) C[out + cc] = x1 && x1 < 3 ? x1 : x2; }
        else CF[out + cc] = C[out + cc] ? 255 : 0; }
      const qc = q ? q - 1 : 0;
      if (M) { const mx = Math.max(A[o0 + ia], A[o1 + ia], B[o0 + ib], B[o1 + ib]), mc = mx >= l2 ? 3 : mx >= l1 ? 2 : mx >= l0 ? 1 : 0; M[out + cc] = mc > qc ? mc : qc; }
      const a = layRead(A, o0, m, 0, calm), b = layRead(A, o1, m, 0, calm), c = layRead(B, o0, m, 6, calm), e = layRead(B, o1, m, 6, calm);
      if (a === calm && b === calm && c === calm && e === calm) continue;
      const v = betweenMaps(a, c, wt) * (1 - wj) + betweenMaps(b, e, wt) * wj;
      V[out + cc] = v; if (xt || q && qc < (v >= l2 ? 3 : v >= l1 ? 2 : v >= l0 ? 1 : 0)) LS[out + cc] = 1;
    }
  }
  if (CF && CF.some(x => x)) cellRound(CF, w, h);
  if (est) estRound(V, w, h, Math.min(1, (D.est_below_fl - k) / 40));
  // how much of each cell is light, moderate and severe or worse, each rounded by itself, so a patch stays as large as on the map (within 8%)
  // whatever is next to it; its edge is where that is half. The estimate has its own rounding: there the values themselves
  const over = (T0, on) => { if (est) return [V, T0 - .01]; if (!on) return null; const I = new Float32Array(w * h); let any = false;
    for (let i = 0; i < I.length; i++) { const v = V[i] - T0 + .75; if (v > 0) { I[i] = v < 1 ? v : 1; any = true; } } return any ? [patchRound(I, w, h), .5] : null; };
  const E1 = over(l0, true), E2 = E1 && over(l1, true), E3 = E2 && over(l2, true), I1 = E1 && E1[0], tol = est ? calm : 0, SV = E1 && !est ? cellRound(V.slice(), w, h) : V;   // SV: the values for the colours inside
  const Z = M ? spread2(M, w, h, 2) : null, W2 = w * sub, H2 = h * sub;
  const cv = F.cv || document.createElement("canvas"); if (cv.width !== W2 || cv.height !== H2) { cv.width = W2; cv.height = H2; }
  const cx = cv.getContext("2d"), im = cx.createImageData(W2, H2), d = new Uint32Array(im.data.buffer), sure = U.sure, less = est ? U.est : U.less, pale = xt || est, halo = U.halo; let N = null;
  const xa = new Int32Array(W2), xb = new Int32Array(W2), tx = new Float32Array(W2);
  for (let px = 0; px < W2; px++) { const f = (px + 0.5) / sub - 0.5, x0 = Math.floor(f); tx[px] = f - x0; xa[px] = Math.max(0, x0); xb[px] = Math.min(w - 1, x0 + 1); }
  const part = (E, px, t, ty, ya, yb) => { const I = E[0], a = I[ya + xa[px]], b = I[ya + xb[px]], c = I[yb + xa[px]], e = I[yb + xb[px]], gx = (b - a) * (1 - ty) + (e - c) * ty, gy = (c - a) * (1 - t) + (e - b) * t;
    const q = .5 + (a + (b - a) * t + gy * ty - E[1]) * sub / Math.max(1e-4, Math.sqrt(gx * gx + gy * gy)); return q > 1 ? 1 : q > 0 ? q : 0; };   // the share of a point past the edge
  const under = (px, t, ty, ya, yb, yn) => {   // cloud, storms, the jet stream or "maybe": what is there without the turbulence
    const n = yn + (t < 0.5 ? xa[px] : xb[px]);
    if (C) {                             // cloud, its edge blended so it is round
      const ca = CF[ya + xa[px]], cb = CF[ya + xb[px]], cc2 = CF[yb + xa[px]], ce = CF[yb + xb[px]];   // edges blended in place and time
      if ((ca | cb | cc2 | ce) && (ca + (cb - ca) * t) * (1 - ty) + (cc2 + (ce - cc2) * t) * ty >= 127.5) {
        return cl[C[n] || Math.max(C[ya + xa[px]], C[ya + xb[px]], C[yb + xa[px]], C[yb + xb[px]], 1)]; }
    }
    if (SPw) {                           // storms, blended between the cells
      const sa = SPw[ya + xa[px]], sb = SPw[ya + xb[px]], sc = SPw[yb + xa[px]], se = SPw[yb + xb[px]];
      if (sa | sb | sc | se) { const sv = (sa + (sb - sa) * t) * (1 - ty) + (sc + (se - sc) * t) * ty; if (sv > 28) return sl[sv | 0]; }
    }
    if (J) {                             // the jet stream, its speed blended
      const v = (J[ya + xa[px]] + (J[ya + xb[px]] - J[ya + xa[px]]) * t) * (1 - ty) + (J[yb + xa[px]] + (J[yb + xb[px]] - J[yb + xa[px]]) * t) * ty;
      if (v >= JET_KT) return jl[v | 0];
    }
    if (Z) {                             // the "maybe" zone's edge blended too, so it is round rather than in steps
      const za = Z[ya + xa[px]], zb = Z[ya + xb[px]], zc = Z[yb + xa[px]], ze = Z[yb + xb[px]];
      if ((za | zb | zc | ze) && ((za ? 1 : 0) + ((zb ? 1 : 0) - (za ? 1 : 0)) * t) * (1 - ty) + ((zc ? 1 : 0) + ((ze ? 1 : 0) - (zc ? 1 : 0)) * t) * ty >= 0.5)
        return halo[Math.max(za, zb, zc, ze)];
    }
    return 0;
  };
  for (let py = 0; py < H2; py++) {
    const f = (py + 0.5) / sub - 0.5, y0 = Math.floor(f), ty = f - y0, ya = Math.max(0, y0) * w, yb = Math.min(h - 1, y0 + 1) * w, yn = ty < 0.5 ? ya : yb, out = py * W2;
    for (let px = 0; px < W2; px++) {
      const t = tx[px], a = SV[ya + xa[px]], b = SV[ya + xb[px]], c = SV[yb + xa[px]], e = SV[yb + xb[px]];
      let top = 0, share = 0;                // the turbulence here, and how much of the point its patch covers: less than all along an edge
      if (I1 && (I1[ya + xa[px]] > tol || I1[ya + xb[px]] > tol || I1[yb + xa[px]] > tol || I1[yb + xb[px]] > tol)) {
        share = part(E1, px, t, ty, ya, yb);
        if (share) {
          const v = (a + (b - a) * t) * (1 - ty) + (c + (e - c) * t) * ty, pal = pale ? less : sure, m = E2 ? part(E2, px, t, ty, ya, yb) : 0, z = m && E3 ? part(E3, px, t, ty, ya, yb) : 0, low = pal[Math.max(l0, Math.min(l1 - 1, v)) | 0];
          top = m ? mixPx(low, pal[Math.max(l1, Math.min(l2 - 1, v)) | 0], m) : low; if (z) top = mixPx(top, pal[Math.max(l2, v) | 0], z);
          if (!pale && share >= .5) { const la = LS[ya + xa[px]], lb = LS[ya + xb[px]], lc = LS[yb + xa[px]], le = LS[yb + xb[px]];   // the edge of the stripes blended, so it is round
            if ((la | lb | lc | le) && (la + (lb - la) * t) * (1 - ty) + (lc + (le - lc) * t) * ty >= 0.5) (N || (N = new Uint32Array(W2 * H2)))[out + px] = 0xffffffff; }
          if (share === 1) { d[out + px] = top; continue; }
        }
      }
      d[out + px] = share ? mixPx(under(px, t, ty, ya, yb, yn), top, share) : under(px, t, ty, ya, yb, yn);
    }
  }
  cx.putImageData(im, 0, 0);
  return (LFINE = { key, cv, un: sureMask(F.un, N, W2, H2), c0, c1, r0, r1, w, h });
}
// ---------- borders, regions (states, provinces, prefectures) and cities, from Natural Earth via
// tools/geo.py: lines as [lon0, lat0, dlon, dlat, ...] in hundredths of a degree, cities as
// [name, lon, lat, rank 1-5]. Each file is fetched the first time it is shown, then kept.
const GEO = {}, GEOP = {}, GEOV = {};
function geoGet(name) {
  if (name in GEO) return GEO[name];
  GEO[name] = null;
  fetch("geo/" + name + ".json").then(r => r.ok ? r.json() : null).then(j => { if (j) { GEO[name] = j; if (name === "water") landArrived(); else mapSoon(); } }).catch(() => {});
  return null;
}
function geoPath(name) {                  // one shape in degrees, drawn scaled, as the land
  if (GEOP[name]) return GEOP[name];
  const j = GEO[name]; if (!j || !j.lines) return null;
  const p = new Path2D(), q = j.q || 100;
  for (const ln of j.lines) { let x = ln[0], y = ln[1]; p.moveTo(x / q, y / q); for (let i = 2; i < ln.length; i += 2) { x += ln[i]; y += ln[i + 1]; p.lineTo(x / q, y / q); } }
  return (GEOP[name] = p);
}
function geoVecs(name) {                  // for the globe: cos and sin of every point's latitude and longitude, worked out once
  if (GEOV[name]) return GEOV[name];
  const j = GEO[name]; if (!j || !j.lines) return null;
  const q = j.q || 100;
  return (GEOV[name] = j.lines.map(ln => { const a = new Float32Array(ln.length * 2); let x = ln[0], y = ln[1];
    for (let i = 0; i < ln.length; i += 2) { if (i) { x += ln[i]; y += ln[i + 1]; } const la = y / q * rad, lo = x / q * rad, k = i * 2;
      a[k] = Math.cos(la); a[k + 1] = Math.sin(la); a[k + 2] = Math.cos(lo); a[k + 3] = Math.sin(lo); }
    return a; }));
}
// An airport's code by its dot, on the side away from the route (dx, dy: which way the route leaves it on screen), so it
// doesn't lie over the route or its approach; kept on the map while the airport is.
function apLabel(g, x, y, dx, dy, name, W, H) {
  const n = Math.hypot(dx, dy) || 1, ux = -dx / n, uy = -dy / n;
  g.save(); g.font = "600 12px B612,system-ui,sans-serif"; g.textAlign = "center"; g.textBaseline = "middle"; g.lineJoin = "round"; g.lineWidth = 2.5; g.strokeStyle = css("--bg"); g.fillStyle = css("--ink");
  g.beginPath(); g.arc(x, y, 3.5, 0, 7); g.fill();
  const w = g.measureText(name).width / 2, on = x >= 0 && x <= W && y >= 0 && y <= H; let lx = x + ux * (w + 8), ly = y + uy * 14;
  if (on && (lx < w + 2 || lx > W - w - 2)) { lx = Math.max(w + 2, Math.min(W - w - 2, x)); ly = y + (uy < 0 ? -14 : 14); }   // no room beside it: above or below
  if (on && (ly < 8 || ly > H - 8)) ly = y + (ly < 8 ? 14 : -14);
  g.strokeText(name, lx, ly); g.fillText(name, lx, ly); g.restore();
}
// which way a route leaves one of its ends on screen: towards its first point at least 16 px away
const leaves = (P, at, end) => { const n = P.length, a = at(P[end ? n - 1 : 0], end ? n - 1 : 0); for (let i = 1; i < n; i++) { const k = end ? n - 1 - i : i, q = at(P[k], k); if (Math.hypot(q[0] - a[0], q[1] - a[1]) >= 16) return [q[0] - a[0], q[1] - a[1]]; } return [end ? -1 : 1, 0]; };
// City labels: which ones show is worked out for the whole world at the zoom level (largest first, none on top of
// another or of the airports' names), not for what is on screen, so panning slides the same labels along instead of
// swapping them (the user saw "the cities list keep changing when panning", 13 Dec). wx, wy: a place's position in
// screen pixels before panning; the zoom is taken a step below the real one, so labels only move further apart.
let CITYSEL = { key: "" }; const CITYW = new Map(); let CITYM = null;
function citySel(maxRank, wx, wy, key, avoid) {
  const j = geoGet("cities"); if (!j) return null;
  key = [maxRank, key, avoid.map(a => a.map(v => v.toFixed(2)).join()).join(";")].join("|");
  if (CITYSEL.key === key) return CITYSEL.list;
  if (!CITYM) { CITYM = document.createElement("canvas").getContext("2d"); CITYM.font = "10px B612,system-ui,sans-serif"; }
  const q = j.q || 100, G = 64, grid = new Map(), list = [];
  const cells = (b, f) => { for (let gx = Math.floor(b[0] / G); gx <= Math.floor(b[2] / G); gx++) for (let gy = Math.floor(b[1] / G); gy <= Math.floor(b[3] / G); gy++) if (f(gx + ":" + gy)) return true; return false; };
  const hit = b => cells(b, k => (grid.get(k) || []).some(o => b[0] < o[2] && b[2] > o[0] && b[1] < o[3] && b[3] > o[1]));
  const put = b => cells(b, k => { (grid.get(k) || grid.set(k, []).get(k)).push(b); return false; });
  if (!wx) {                                // the globe: each pair is compared by its own distance on the ground, wy pixels a degree
    const seen = new Map(), row = la => Math.floor(la * wy / G), col = (lo, w) => Math.floor(lo * Math.cos((w + 0.5) * G / wy * rad) * wy / 160);
    const add = (la, lo, l, r, h) => { const w = row(la), k = w + ":" + col(lo, w); (seen.get(k) || seen.set(k, []).get(k)).push([la, lo, l, r, h]); };
    const taken = (la, lo, r) => { const w0 = row(la), c = Math.cos(la * rad) * wy;
      for (let w = w0 - 1; w <= w0 + 1; w++) { const k0 = col(lo, w); for (let k = k0 - 1; k <= k0 + 1; k++) for (const o of seen.get(w + ":" + k) || []) {
        const dx = (((lo - o[1] + 540) % 360) - 180) * c; if (dx - 4 < o[3] && dx + r > -o[2] && Math.abs(la - o[0]) * wy < 8 + o[4]) return true; } }
      return false; };
    for (const [la, lo] of avoid) add(la, lo, 44, 44, 20);
    for (const [name, x, y, rk] of j.c) {
      if (rk > maxRank) break;
      let tw = CITYW.get(name); if (tw == null) { tw = CITYM.measureText(name).width; CITYW.set(name, tw); }
      const la = y / q, lo = x / q; if (taken(la, lo, 7 + tw)) continue;
      add(la, lo, 4, 7 + tw, 8); list.push([name, la, lo]);
    }
    CITYSEL = { key, list }; return list;
  }
  for (const [la, lo] of avoid) { const x = wx(la, lo), y = wy(la, lo); put([x - 44, y - 20, x + 44, y + 20]); }
  for (const [name, x, y, rk] of j.c) {
    if (rk > maxRank) break;               // sorted by rank, then population
    const la = y / q, lo = x / q, px = wx(la, lo), py = wy(la, lo);
    let tw = CITYW.get(name); if (tw == null) { tw = CITYM.measureText(name).width; CITYW.set(name, tw); }
    const b = [px - 4, py - 8, px + 7 + tw, py + 8];
    if (hit(b)) continue;
    put(b); list.push([name, la, lo]);
  }
  CITYSEL = { key, list }; return list;
}
// off: [x, y] of icons on screen. A name one would lie on fades out as they meet, so it doesn't swap or flicker as the map turns.
function drawCities(g, W, H, list, place, off = []) {
  if (!list) return;
  const ink = css("--ink"), halo = css("--card");
  g.save(); g.font = "10px B612,system-ui,sans-serif"; g.textBaseline = "middle"; g.lineWidth = 3; g.lineJoin = "round";
  for (const [name, la, lo] of list) {
    const pt = place(la, lo); if (!pt) continue;
    const [px, py] = pt; if (px < -120 || px > W + 4 || py < -8 || py > H + 8) continue;   // partly off the edge is fine: it slides off
    let al = pt[2] < 1 ? pt[2] : 1; const tw = off.length ? CITYW.get(name) || 0 : 0;
    for (const [x, y] of off) { const u = Math.max(px - 3 - x, x - px - 5 - tw, Math.abs(y - py) - 5) - 10; if (u < 6) al *= Math.max(0, u / 6); }
    if (al <= 0) continue; g.globalAlpha = al; g.fillStyle = ink; g.beginPath(); g.arc(px, py, 2, 0, 7); g.fill();
    g.strokeStyle = halo; g.strokeText(name, px + 5, py); g.fillText(name, px + 5, py);
  }
  g.restore();
}
// A warning's kind as a small icon (no words): storm, icing, turbulence, mountain waves, ash, cyclone.
// Where the warning icons go: one per warning at its middle on the sphere (fixed, not the middle of what is on screen),
// skipping one that would sit on an icon of the same kind already placed. All warnings are placed in a fixed order,
// on screen or not, so moving the map never swaps which icon shows (the screen-grid way did: icons flickered, 14 Dec).
function sigCentre(pts) {
  let x = 0, y = 0, z = 0; for (const [la, lo] of pts) { const c = Math.cos(la * rad); x += c * Math.cos(lo * rad); y += c * Math.sin(lo * rad); z += Math.sin(la * rad); }
  return [Math.atan2(z, Math.hypot(x, y)) / rad, Math.atan2(y, x) / rad];
}
// Which warnings get an icon where several of a kind crowd: worked out on the ground at this zoom (px a degree of
// latitude, and the share of it a degree of longitude takes at a latitude), never from what is on screen, so turning
// or moving the map can't swap them. Built up from the whole world inwards, so zooming in only adds icons.
let SIGMK = { key: "" }, sigIds = 0;
function sigMarks(sigs, ky, kx) {
  const top = Math.floor(Math.log2(ky) * 4), key = top + ":" + sigs.map(s => s._i || (s._i = ++sigIds)).join();
  if (SIGMK.key === key) return SIGMK.list;
  const out = new Set(), byAge = sigs.slice().sort((a, b) => (a.from || 0) - (b.from || 0));   // the longest in force first: a new one doesn't push it out
  for (let z = Math.min(-2, top); z <= top; z++) {
    const k = Math.pow(2, z / 4);
    for (const s of byAge) {
      if (out.has(s)) continue;
      const c = s._c || (s._c = sigCentre(s.pts));
      if (![...out].some(o => o.hazard === s.hazard && Math.abs(o._c[0] - c[0]) * k < 26 && Math.abs(((o._c[1] - c[1] + 540) % 360) - 180) * kx((o._c[0] + c[0]) / 2) * k < 60)) out.add(s);
    }
  }
  SIGMK = { key, list: [...out] }; return SIGMK.list;
}
// A warning's edge for the globe, as [cos lat, sin lat, cos lon, sin lon] a point: every degree or two for the fill, and
// the two ends of each dash, fixed to the ground so the dashes don't crawl as the globe turns.
function sigEdge(sg, k) {
  const q = Math.floor(Math.log2(k) * 2); if (sg._e && sg._e.q === q) return sg._e;
  const P = sg.pts, n = P.length, at = [0], d = [];
  P.forEach(([la, lo], i) => { const b = P[(i + 1) % n], dl = ((b[1] - lo + 540) % 360) - 180; d.push([b[0] - la, dl]); at.push(at[i] + Math.hypot(b[0] - la, dl * Math.cos((la + b[0]) / 2 * rad))); });
  const L = at[n], vec = u => { let i = 0; while (i < n - 1 && at[i + 1] < u) i++; const f = Math.min(1, (u - at[i]) / (at[i + 1] - at[i] || 1)), la = (P[i][0] + d[i][0] * f) * rad, lo = (P[i][1] + d[i][1] * f) * rad;
    return [Math.cos(la), Math.sin(la), Math.cos(lo), Math.sin(lo)]; };
  const fill = []; P.forEach((p, i) => { const m = Math.max(1, Math.ceil((at[i + 1] - at[i]) / 1.5)); for (let j = 0; j < m; j++) fill.push(vec(at[i] + (at[i + 1] - at[i]) * j / m)); });
  const nd = Math.max(6, Math.min(600, Math.round(L * Math.pow(2, q / 2 + 0.25) / 8))), dash = []; for (let i = 0; i < nd; i++) dash.push(vec(L * i / nd), vec(L * (i + 0.62) / nd));
  const c = sg._c || (sg._c = sigCentre(sg.pts)), cc = Math.cos(c[0] * rad), sc = Math.sin(c[0] * rad), c0 = Math.cos(c[1] * rad), s0 = Math.sin(c[1] * rad);
  const reach = Math.max(...fill.map(v => Math.acos(Math.max(-1, Math.min(1, v[1] * sc + v[0] * cc * (v[2] * c0 + v[3] * s0))))));
  return sg._e = { q, fill, dash, reach };
}
function hazIcon(g, kind, x, y, col) {
  g.save(); g.setLineDash([]); g.translate(x, y); g.fillStyle = col; g.strokeStyle = css("--card"); g.lineWidth = 1.5;
  g.beginPath(); g.arc(0, 0, 9, 0, 7); g.fill(); g.stroke();
  g.strokeStyle = "#fff"; g.fillStyle = "#fff"; g.lineWidth = 1.6; g.lineCap = "round"; g.lineJoin = "round"; g.beginPath();
  if (kind === "TS") { g.moveTo(1.5, -6); g.lineTo(-3, 1); g.lineTo(0, 1); g.lineTo(-1.5, 6); g.lineTo(3, -1); g.lineTo(0, -1); g.closePath(); g.fill(); }
  else if (kind === "ICE") { for (const a of [0, 1.047, 2.094]) { g.moveTo(-5.5 * Math.cos(a), -5.5 * Math.sin(a)); g.lineTo(5.5 * Math.cos(a), 5.5 * Math.sin(a)); } g.stroke(); }
  else if (kind === "VA") { g.moveTo(-5, 4); g.lineTo(0, -4); g.lineTo(5, 4); g.closePath(); g.fill(); }
  else if (kind === "TC") { g.arc(0, 0, 3, 0, 7); g.moveTo(3, -1); g.quadraticCurveTo(4, -6, -2, -6); g.moveTo(-3, 1); g.quadraticCurveTo(-4, 6, 2, 6); g.stroke(); }
  else { for (const dy of kind === "MTW" ? [0] : [-2.5, 2.5]) { g.moveTo(-5.5, dy); g.bezierCurveTo(-3, dy - 3.5, -1, dy + 3.5, 1.5, dy); g.bezierCurveTo(3, dy - 2, 4.5, dy - 2, 5.5, dy); } g.stroke(); }
  g.restore();
}
// ---------- globe view: the same map on a sphere (orthographic), turned by dragging
// ---------- 3D: the flight and the ground round it, cut out of the globe and seen at an angle without perspective. Places stand on
// the sphere, so the shortest path between the airports is straight from above and only arches with the Earth; turns the flight
// really makes stay. (Until 27 Dec it was a flat map of longitudes and latitudes, on which every long route bowed: Ryan.)
// Only drawn while the card is on screen.
const V3R = 1 / rad;                       // the Earth's radius in degrees, the view's unit of length
const V3 = { az: null, el: 0.62, z: 1, px: 0, py: 0, stale: true, key: "" };   // turn (null: side-on to the route), tilt (radians; 0 side-on), zoom, offset
let V3IMG = { key: "" }, V3FLAT = { key: "" }, v3q = 0;
const v3Soon = () => { if (!v3q) v3q = requestAnimationFrame(t => { v3q = 0; if (D) { draw3D(current(), true); if (viewNow() === "3d") slowWatch(t); } }); };
function v3Region(lay) {                  // the cells round the route, columns [x0, x1) and rows [y0, y1) from the south
  const P = D.points, lonsU = [P[0].lon]; for (let i = 1; i < P.length; i++) lonsU.push(lonsU[i - 1] + ((P[i].lon - lonsU[i - 1] + 540) % 360) - 180);
  // the layer's columns run 360° from lay.lo0: put the route on them (while a flight is turned round, the layer is still the other way's)
  const turn = 360 * Math.round((lay.lo0 + 180 - (Math.min(...lonsU) + Math.max(...lonsU)) / 2) / 360); if (turn) lonsU.forEach((v, i) => { lonsU[i] = v + turn; });
  const m = v3Near() ? 2 : 4.6, lats = P.map(p => p.lat), st = lay.step, up = Math.max(...lats.map(Math.abs)) + m, mx = up < 89 ? Math.min(180, m / Math.cos(up * rad)) : 180;   // up north the same distance is more degrees across
  return { lonsU, x0: Math.max(0, Math.floor((Math.min(...lonsU) - mx - lay.lo0) / st)), x1: Math.min(lay.nx, Math.ceil((Math.max(...lonsU) + mx - lay.lo0) / st)),
           y0: Math.max(0, Math.floor((Math.min(...lats) - m - lay.la0) / st)), y1: Math.min(lay.ny, Math.ceil((Math.max(...lats) + m - lay.la0) / st)) };
}
// The flight's own axes on the sphere: t ahead, s to its left, c up, at the middle of the shortest path between its ends. a and b are
// degrees along and across that path (a0..a1, b0..b1: what the route takes up); g is how much ground to show round it.
let V3FR = { P: null };
function v3Frame() {
  const P = D.points; if (V3FR.P === P) return V3FR;
  const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2], unit = v => { const n = Math.hypot(...v); return v.map(x => x / n); }, A = xyz(P[0]), B = xyz(P[P.length - 1]);
  let c = A.map((v, i) => v + B[i]); c = unit(Math.hypot(...c) > 0.1 ? c : xyz(P[P.length >> 1]));
  let t = B.map((v, i) => v - A[i]); if (Math.hypot(...t) < 1e-6) t = Math.abs(c[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0];
  const d = dot(t, c); t = unit(t.map((v, i) => v - d * c[i]));
  const s = [c[1] * t[2] - c[2] * t[1], c[2] * t[0] - c[0] * t[2], c[0] * t[1] - c[1] * t[0]], n = P.map(p => { const v = xyz(p); return [dot(v, t), dot(v, s), dot(v, c)]; });
  const a = n.map(v => Math.atan2(v[0], v[2]) / rad), b = n.map(v => Math.asin(Math.max(-1, Math.min(1, v[1]))) / rad), lim = (v, x) => Math.max(-x, Math.min(x, v));
  const F = { P, t, s, c, n, a0: Math.min(...a), a1: Math.max(...a), b0: Math.min(...b), b1: Math.max(...b), local: (la, lo) => { const v = xyz({ lat: la, lon: lo }); return [dot(v, t), dot(v, s), dot(v, c)]; } };
  const m = Math.max(4, 0.13 * Math.max(F.a1 - F.a0, F.b1 - F.b0)); F.g = { a0: lim(F.a0 - m, 175), a1: lim(F.a1 + m, 175), b0: lim(F.b0 - m, 80), b1: lim(F.b1 + m, 80) };
  F.geo = (a, b) => { const x = Math.cos(b * rad) * Math.sin(a * rad), y = Math.sin(b * rad), z = Math.cos(b * rad) * Math.cos(a * rad), v = [0, 1, 2].map(i => x * t[i] + y * s[i] + z * c[i]); return [Math.atan2(v[2], Math.hypot(v[0], v[1])) / rad, Math.atan2(v[1], v[0]) / rad]; };
  // the longitudes and latitudes that ground takes up, for its picture; round a pole, all longitudes
  const lonC = Math.atan2(c[1], c[0]) / rad, box = [180, -180, 90, -90], inside = z => { const a = Math.atan2(z * t[2], z * c[2]) / rad, b = Math.asin(z * s[2]) / rad; return a > F.g.a0 - 1 && a < F.g.a1 + 1 && b > F.g.b0 - 1 && b < F.g.b1 + 1; };
  for (let i = 0; i <= 48; i++) for (let j = 0; j <= 24; j++) { const [la, lo] = F.geo(F.g.a0 + (F.g.a1 - F.g.a0) * i / 48, F.g.b0 + (F.g.b1 - F.g.b0) * j / 24), x = ((lo - lonC + 540) % 360) - 180;
    box[0] = Math.min(box[0], x); box[1] = Math.max(box[1], x); box[2] = Math.min(box[2], la); box[3] = Math.max(box[3], la); }
  const np = inside(1), sp = inside(-1); if (np) box[3] = 90; if (sp) box[2] = -90; if (np || sp || box[1] - box[0] > 300) { box[0] = -180; box[1] = 180; }
  F.box = { lon0: lonC + box[0] - 0.2, lon: Math.min(360, box[1] - box[0] + 0.4), lat1: Math.min(90, box[3] + 0.2), lat: Math.min(90, box[3] + 0.2) - Math.max(-90, box[2] - 0.2) };
  V3FR = F; return F;
}
// How much of each 0.5° cell to show, all within V3NEAR[0] km of the route and none past V3NEAR[1] (V3FAR with Near route off; rows
// from the south), so a patch rounds off there instead of ending in a wall.
// Worked out once per route and region; the view then shows only the rough air the flight could meet.
const V3NEAR = [110, 190], V3FAR = [350, 500], v3Near = () => S.v3near !== false, v3TopFl = () => { const LL = D.levels_fl, t = LL[LL.length - 1]; return S.v3top != null ? Math.max(LL[0], Math.min(t, S.v3top)) : t; };
let V3MASK = { key: "" };
function v3Mask(lay, G) {
  const P = D.points, near = v3Near(), [r0, r1] = near ? V3NEAR : V3FAR, key = [near, G.x0, G.x1, G.y0, G.y1, lay.lo0, lay.la0, lay.step, P.length, P[0].lat, P[0].lon, P[P.length - 1].lat, P[P.length - 1].lon].join("|");
  if (V3MASK.key === key && V3MASK.P === P) return V3MASK.m;
  const w = G.x1 - G.x0, h = G.y1 - G.y0, st = lay.step, m = new Float32Array(w * h), F = v3Frame(), N = F.n, KM = 6371, e = r1 / KM, sin = x => Math.sin(Math.max(-90, Math.min(90, x)) * rad);
  const y0 = sin(F.b0) - e, y1 = sin(F.b1) + e, a0 = F.a0 * rad, a1 = F.a1 * rad, Q = Array.from({ length: Math.ceil(N.length / 8) }, (_, i) => N.slice(i * 8, i * 8 + 9)).filter(q => q.length > 1);
  // each run of the route's points with a ball round it, so most of the route is passed over at once
  const B = Q.map(q => { const c = [0, 1, 2].map(i => (q[0][i] + q[q.length - 1][i]) / 2); return { q, c, r: Math.max(...q.map(v => Math.hypot(v[0] - c[0], v[1] - c[1], v[2] - c[2]))) }; });
  for (let yy = 0; yy < h; yy++) for (let xx = 0; xx < w; xx++) {
    const [x, y, z] = F.local(lay.la0 + (G.y0 + yy + 0.5) * st, lay.lo0 + (G.x0 + xx + 0.5) * st); if (y < y0 || y > y1) continue;
    const a = Math.atan2(x, z), c = Math.hypot(x, z); if ((a0 - a) * c > e || (a - a1) * c > e) continue;
    let near2 = e * e;                     // straight through the Earth instead of round it: the same to within a few metres here
    for (const b of B) {
      if (Math.hypot(x - b.c[0], y - b.c[1], z - b.c[2]) - b.r > Math.sqrt(near2)) continue;
      for (let i = 0; i < b.q.length - 1; i++) { const p = b.q[i], q = b.q[i + 1], dx = q[0] - p[0], dy = q[1] - p[1], dz = q[2] - p[2], L = dx * dx + dy * dy + dz * dz, px = x - p[0], py = y - p[1], pz = z - p[2];
        const t = L > 0 ? Math.max(0, Math.min(1, (px * dx + py * dy + pz * dz) / L)) : 0; near2 = Math.min(near2, (px - t * dx) ** 2 + (py - t * dy) ** 2 + (pz - t * dz) ** 2); }
    }
    const f = Math.max(0, Math.min(1, (r1 - Math.sqrt(near2) * KM) / (r1 - r0))); m[yy * w + xx] = f * f * (3 - 2 * f);
  }
  V3MASK = { key, P, m }; return m;
}
// Without WebGL a layer can't be bent, so there the view stays flat: degrees along the flight across, degrees beside it up. Every layer, stacked in one image; every: FL between layers.
function v3Sheet(lay, minute, G, every = 20) {
  const LL = D.levels_fl, colors = [1, 2, 3].map(c => catColor(c));
  const M = v3Mask(lay, G), key = [lay.id, minute, G.x0, G.x1, G.y0, G.y1, colors.join(), layHas(lay), every, v3Near()].join("|");
  if (V3IMG.key === key && V3IMG.P === D.points) return V3IMG;
  const lev = v3Levels(lay, minute, G, M, 0); if (!lev) return null;
  const F = v3Frame(), st = lay.step, m = 6, a0 = F.a0 - m, b1 = F.b1 + m, w = Math.ceil((F.a1 + m - a0) / st), h = Math.ceil((b1 - F.b0 + m) / st), gw = G.x1 - G.x0, gh = G.y1 - G.y0;
  const fls = []; for (let f = LL[0]; f <= LL[LL.length - 1]; f += every) fls.push(f);   // every 2,000 ft: still finer than the 8 forecast levels
  const cell = Int32Array.from({ length: w * h }, (_, i) => { const [la, lo] = F.geo(a0 + (i % w + 0.5) * st, b1 - ((i / w | 0) + 0.5) * st), y = Math.floor((la - lay.la0) / st) - G.y0, x = Math.floor((((lo - lay.lo0) % 360 + 360) % 360) / st) - G.x0; return x >= 0 && x < gw && y >= 0 && y < gh ? y * gw + x : -1; });
  const cv = V3IMG.cv || document.createElement("canvas"); cv.width = w; cv.height = h * fls.length;
  const g = cv.getContext("2d"), im = g.createImageData(w, h * fls.length), d = new Uint32Array(im.data.buffer);
  const T = D.thresholds, calm = CALM * 100, l0 = T.light * 100, l1 = T.moderate * 100, l2 = T.severe * 100;
  const px = colors.map(rgbOf).map(([r, gg, b], k) => ((Math.min(255, Math.round([34, 62, 135][k] * every / 20)) << 24) | (b << 16) | (gg << 8) | r) >>> 0);   // light faint, severe strong
  // each layer drawn between the forecast level below and above it, each blended between the two times once
  fls.forEach((f, s) => {
    let [j0, j1, wj] = bracket(LL, f); if (j0 === j1) wj = 0; const p0 = lev[j0], p1 = lev[j1], u = 1 - wj, out = s * h * w;
    for (let i = 0; i < w * h; i++) {
      const n = cell[i]; if (n < 0) continue; const a = p0[n], b = p1[n]; if (a === 0 && b === 0) continue;
      const v = (a || calm) * u + (b || calm) * wj;
      if (v >= l0) d[out + i] = v >= l2 ? px[2] : v >= l1 ? px[1] : px[0];
    }
  });
  g.putImageData(im, 0, 0); V3IMG = { key, P: D.points, cv, w, h, fls, a0, b1 }; return V3IMG;
}
// ---------- 3D shapes on the phone's graphics chip (WebGL, built into the browser; no library). The turbulence
// becomes surfaces round the light, moderate and severe areas (naive surface nets over a grid of 1° by 2,000 ft,
// the larger of each 2×2 cells kept so peaks survive), lit from the upper left; light and moderate are
// see-through so the severe cores show inside. The grid and shapes are in grid units and placed by the shader, so a
// turn, a zoom or a new height only redraws; a new time rebuilds them. Without WebGL the stacked layers stand in.
const V3GL = { gl: null, failed: false, mesh: null, floor: null };
// Each forecast level between the two maps round a minute for the cells of the region G, rows from the south, moved like the map's.
// M: how much of each cell counts (v3Mask). none: what a cell with nothing on either map gets.
function v3Levels(lay, minute, G, M, none) {
  const LL = D.levels_fl, calm = CALM * 100, w = G.x1 - G.x0, h = G.y1 - G.y0, Q = layPair(lay, minute, LL[LL.length - 1]), { A, B, wt } = Q; if (!A) return null;
  const o = LL.map(() => new Float32Array(w * h).fill(none)), m = new Float64Array(12), sh = LL.map(flowShare), P = lay.plane;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const n = y * w + x, k = M ? M[n] : 1; if (!k) continue; let was = -1;
    for (let j = 0; j < LL.length; j++) {
      if (sh[j] !== was) layPlace(lay, Q, G.x0 + x, G.y0 + y, m, Q.sh * (was = sh[j]));
      const a = layRead(A, j * P, m, 0, calm), c = layRead(B, j * P, m, 6, calm); if (a !== calm || c !== calm) o[j][n] = calm + (betweenMaps(a, c, wt) - calm) * k;
    }
  }
  return o;
}
const V3H = [0.15, 0.3, 0.5, 0.85];      // heights the Height button steps through, as a share of the flight's length on screen
function v3Field(lay, minute, G) {
  const LL = D.levels_fl, calm = CALM * 100, w = G.x1 - G.x0, h = G.y1 - G.y0, M = v3Mask(lay, G), lev = v3Levels(lay, minute, G, M, calm); if (!lev) return null;   // M: corridor mode, cells away from the route stay calm
  const DF = 20, fls = []; for (let f = LL[0]; f <= LL[LL.length - 1]; f += DF) fls.push(f);   // every 2,000 ft
  // nodes every q cells: between the cells on a short route, so its shapes are smooth; every second cell on a long one (the
  // larger of the four kept). About as many nodes, and so as much work, either way.
  const q = w * h * 4 <= 5400 ? 0.5 : w * h <= 4000 ? 1 : 2, nx = Math.ceil(w / q), ny = Math.ceil(h / q), nz = fls.length, NX = nx + 2, NY = ny + 2, NZ = nz + 2, SZ = NX * NY;
  const put = lev.map(p => {
    const o = new Float32Array(SZ).fill(calm), at = (x, y) => p[Math.max(0, Math.min(h - 1, y)) * w + Math.max(0, Math.min(w - 1, x))];
    for (let jj = 0; jj < ny; jj++) for (let ii = 0; ii < nx; ii++) {
      let v; const x = q * (ii + 0.5) - 0.5, y = q * (jj + 0.5) - 0.5, x0 = Math.floor(x), y0 = Math.floor(y), a = x - x0, b = y - y0;
      if (q === 2) v = Math.max(at(x0, y0), at(x0 + 1, y0), at(x0, y0 + 1), at(x0 + 1, y0 + 1));
      else v = q === 1 ? at(x, y) : (at(x0, y0) * (1 - a) + at(x0 + 1, y0) * a) * (1 - b) + (at(x0, y0 + 1) * (1 - a) + at(x0 + 1, y0 + 1) * a) * b;
      o[(jj + 1) * NX + ii + 1] = v;
    }
    return o;
  });
  let f = new Float32Array(SZ * NZ).fill(calm);
  fls.forEach((fl, kk) => { let [j0, j1, wj] = bracket(LL, fl); if (j0 === j1) wj = 0; const a = put[j0], b = put[j1], o = (kk + 1) * SZ; for (let i = 0; i < SZ; i++) f[o + i] = a[i] * (1 - wj) + b[i] * wj; });
  f.copyWithin(0, SZ, 2 * SZ); f.copyWithin((NZ - 1) * SZ, (NZ - 2) * SZ, (NZ - 1) * SZ);   // the ends carry on, so the smoothing doesn't thin the lowest and highest levels
  // Blobs, not slabs (Ryan, 19 Dec: "layers instead of blobs", then 25 Dec: "This looks weird" about jagged slabs): smoothed
  // across and up, so a patch has a round rim. One too small to survive that keeps its own nodes, so no rough air is lost.
  const own = f.slice(), blur = d => { const o = f.slice(), e = f.length - d; for (let i = d; i < e; i++) o[i] = (f[i - d] + 2 * f[i] + f[i + d]) / 4; f = o; };
  for (let n = 0; n < (q === 0.5 ? 3 : q === 1 ? 2 : 1); n++) { blur(1); blur(NX); } blur(SZ);
  const TH = D.thresholds || { light: .14, moderate: .2, severe: .45 }, smooth = f.slice();
  for (const t of [TH.light, TH.moderate, TH.severe].map(x => x * 100)) for (let k = 1; k < NZ - 1; k++) for (let j = 1; j < NY - 1; j++) for (let i = 1; i < NX - 1; i++) {
    const c = k * SZ + j * NX + i; if (own[c] < t || smooth[c] >= t) continue;
    let near = false; for (let z = -SZ; z <= SZ && !near; z += SZ) for (let y = -NX; y <= NX && !near; y += NX) for (let x = -1; x <= 1; x++) if (smooth[c + z + y + x] >= t) { near = true; break; }
    if (!near && f[c] < t + 0.4) f[c] = t + 0.4;
  }
  for (let k = 0; k < NZ; k++) for (let j = 0; j < NY; j++) for (let i = 0; i < NX; i++) if (!i || !j || !k || i === NX - 1 || j === NY - 1 || k === NZ - 1) f[k * SZ + j * NX + i] = 0;   // a border of nothing all round, so shapes close
  return { f, NX, NY, NZ, q, fl0: fls[0] - DF, dfl: DF };   // node (I, J, K): column G.x0 + q (I - 0.5), row G.y0 + q (J - 0.5) (0.5° cells), flight level fl0 + K * dfl
}
// The same grid ending at an altitude: a patch is cut flat there, and one wholly above it goes (squashed onto the cut, as the
// shader's clamp alone left it, it looked like rough air at that height).
function v3Cut(F, fl) {
  const { f, NX, NY, NZ, fl0, dfl } = F, SZ = NX * NY, x = (fl - fl0) / dfl, K = Math.ceil(x - 1e-6); if (K >= NZ - 2) return F;
  const o = f.slice(), w = K - x; for (let i = 0; i < SZ; i++) o[K * SZ + i] = K > 1 ? f[K * SZ + i] * (1 - w) + f[(K - 1) * SZ + i] * w : f[K * SZ + i];
  o.fill(0, (K + 1) * SZ); return Object.assign({}, F, { f: o });
}
const V3EDGES = [[0, 1], [2, 3], [4, 5], [6, 7], [0, 2], [1, 3], [4, 6], [5, 7], [0, 4], [1, 5], [2, 6], [3, 7]];
function v3Nets(F, T) {                   // triangles (grid units) and their normals round where the field reaches T
  const { f, NX, NY, NZ } = F, SY = NX, SZ = NX * NY, cell = new Int32Array(NX * NY * NZ), c = new Float32Array(8);
  let V = new Float32Array(3 * 4096), nv = 0;
  for (let k = 0; k < NZ - 1; k++) for (let j = 0; j < NY - 1; j++) for (let i = 0; i < NX - 1; i++) {
    const b = k * SZ + j * SY + i; let mask = 0;
    c[0] = f[b]; c[1] = f[b + 1]; c[2] = f[b + SY]; c[3] = f[b + SY + 1]; c[4] = f[b + SZ]; c[5] = f[b + SZ + 1]; c[6] = f[b + SZ + SY]; c[7] = f[b + SZ + SY + 1];
    for (let q = 0; q < 8; q++) if (c[q] >= T) mask |= 1 << q;
    if (mask === 0 || mask === 255) { cell[b] = -1; continue; }
    let sx = 0, sy = 0, sz = 0, n = 0;
    for (let e = 0; e < 12; e++) {
      const a = V3EDGES[e][0], d = V3EDGES[e][1]; if (((mask >> a) & 1) === ((mask >> d) & 1)) continue;
      const t = (T - c[a]) / (c[d] - c[a]), ax = a & 1, ay = (a >> 1) & 1, az = a >> 2;
      sx += ax + t * ((d & 1) - ax); sy += ay + t * (((d >> 1) & 1) - ay); sz += az + t * ((d >> 2) - az); n++;
    }
    if (3 * nv + 3 > V.length) { const W2 = new Float32Array(V.length * 2); W2.set(V); V = W2; }
    V[3 * nv] = i + sx / n; V[3 * nv + 1] = j + sy / n; V[3 * nv + 2] = k + sz / n; cell[b] = nv++;
  }
  const N = new Float32Array(3 * nv); let Q = new Int32Array(4 * 4096), nq = 0;
  const quad = (a, b2, c2, d) => {
    if (a < 0 || b2 < 0 || c2 < 0 || d < 0) return;
    const e1x = V[3 * c2] - V[3 * a], e1y = V[3 * c2 + 1] - V[3 * a + 1], e1z = V[3 * c2 + 2] - V[3 * a + 2];
    const e2x = V[3 * d] - V[3 * b2], e2y = V[3 * d + 1] - V[3 * b2 + 1], e2z = V[3 * d + 2] - V[3 * b2 + 2];
    const nx = e1y * e2z - e1z * e2y, ny = e1z * e2x - e1x * e2z, nz = e1x * e2y - e1y * e2x;
    N[3 * a] += nx; N[3 * a + 1] += ny; N[3 * a + 2] += nz; N[3 * b2] += nx; N[3 * b2 + 1] += ny; N[3 * b2 + 2] += nz;
    N[3 * c2] += nx; N[3 * c2 + 1] += ny; N[3 * c2 + 2] += nz; N[3 * d] += nx; N[3 * d + 1] += ny; N[3 * d + 2] += nz;
    if (4 * nq + 4 > Q.length) { const Q2 = new Int32Array(Q.length * 2); Q2.set(Q); Q = Q2; }
    Q[4 * nq] = a; Q[4 * nq + 1] = b2; Q[4 * nq + 2] = c2; Q[4 * nq + 3] = d; nq++;
  };
  for (let k = 1; k < NZ - 1; k++) for (let j = 1; j < NY - 1; j++) for (let i = 1; i < NX - 1; i++) {
    const b = k * SZ + j * SY + i, v = f[b] >= T;
    if ((f[b + 1] >= T) !== v) v ? quad(cell[b - SY - SZ], cell[b - SZ], cell[b], cell[b - SY]) : quad(cell[b - SY], cell[b], cell[b - SZ], cell[b - SY - SZ]);
    if ((f[b + SY] >= T) !== v) v ? quad(cell[b - 1 - SZ], cell[b - 1], cell[b], cell[b - SZ]) : quad(cell[b - SZ], cell[b], cell[b - 1], cell[b - 1 - SZ]);
    if ((f[b + SZ] >= T) !== v) v ? quad(cell[b - 1 - SY], cell[b - SY], cell[b], cell[b - 1]) : quad(cell[b - 1], cell[b], cell[b - SY], cell[b - 1 - SY]);
  }
  const out = new Float32Array(nq * 36);   // two triangles a quad, x, y, z, nx, ny, nz per corner
  let o = 0; const put = q => { out[o++] = V[3 * q]; out[o++] = V[3 * q + 1]; out[o++] = V[3 * q + 2]; out[o++] = N[3 * q]; out[o++] = N[3 * q + 1]; out[o++] = N[3 * q + 2]; };
  for (let m = 0; m < nq; m++) { const a = Q[4 * m], b2 = Q[4 * m + 1], c2 = Q[4 * m + 2], d = Q[4 * m + 3]; put(a); put(b2); put(c2); put(a); put(c2); put(d); }
  return out;
}
function v3glInit() {
  if (V3GL.gl || V3GL.failed) return V3GL.gl;
  try {
    const cv = $("v3gl"), gl = cv.getContext("webgl", { antialias: !(slowNow() && manyPx()), premultipliedAlpha: true, alpha: true });
    if (!gl) throw new Error("no WebGL");
    const comp = (t, src) => { const x = gl.createShader(t); gl.shaderSource(x, src); gl.compileShader(x); if (!gl.getShaderParameter(x, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(x)); return x; };
    const link = (vs, fs) => { const pr = gl.createProgram(); gl.attachShader(pr, comp(gl.VERTEX_SHADER, vs)); gl.attachShader(pr, comp(gl.FRAGMENT_SHADER, fs)); gl.linkProgram(pr); if (!gl.getProgramParameter(pr, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(pr)); return pr; };
    const hp = "#ifdef GL_FRAGMENT_PRECISION_HIGH\nprecision highp float;\n#else\nprecision mediump float;\n#endif\n";
    // a direction from the Earth's middle (n: ahead, left, up) and a height, then the same view as the 2D drawing: turn (rot.xy), tilt (rot.zw), scale and place (scr)
    const place = `uniform vec4 rot; uniform vec3 scr; uniform vec2 size; uniform float dep; uniform float R;
      vec3 view(vec3 w) { float yr = w.x * rot.y + w.y * rot.x; return vec3(w.x * rot.x - w.y * rot.y, yr * rot.w + w.z * rot.z, yr * rot.z - w.z * rot.w); }
      vec4 place(vec3 n, float z) { vec3 v = view(n * R + vec3(0.0, 0.0, z - R));
        return vec4((scr.x + scr.z * v.x) / size.x * 2.0 - 1.0, 1.0 - (scr.y - scr.z * v.y) / size.y * 2.0, v.z / dep, 1.0); }`;
    // the shapes: grid units to longitude, latitude (radians) and height (g0 + p * gd), cut flat at the lowest level and the altitude cut
    const surf = link(`attribute vec3 p; attribute vec3 n; ${place} uniform mat3 M; uniform vec3 g0; uniform vec3 gd; uniform vec2 cut; varying float lit;
      void main() { vec3 a = g0 + p * gd; float cl = cos(a.y), sl = sin(a.y), co = cos(a.x), so = sin(a.x); vec3 u = vec3(cl * co, cl * so, sl);
        gl_Position = place(vec3(dot(M[0], u), dot(M[1], u), dot(M[2], u)), clamp(a.z, cut.x, cut.y));
        vec3 m = vec3(-so, co, 0.0) * n.x / (gd.x * R * max(cl, 0.05)) + vec3(-sl * co, -sl * so, cl) * n.y / (gd.y * R) + u * n.z / gd.z;
        vec3 v = normalize(view(vec3(dot(M[0], m), dot(M[1], m), dot(M[2], m)))) * vec3(1.0, 1.0, -1.0);
        lit = 0.86 + 0.14 * abs(dot(v, normalize(vec3(-0.45, 0.75, 0.5)))); }`   /* barely shaded, so the colours stay the key's */,
      `precision mediump float; uniform vec4 col; varying float lit; void main() { gl_FragColor = vec4(col.rgb * lit * col.a, col.a); }`);
    // the ground: p is where it is along and across the flight (0 to 1) and its height; each point looks up its own place in the picture
    const flat = link(`attribute vec3 p; ${place} uniform mat3 M; uniform vec4 ab; varying vec2 e; varying vec3 q;
      void main() { vec2 a = ab.xy + p.xy * ab.zw; vec3 n = vec3(cos(a.y) * sin(a.x), sin(a.y), cos(a.y) * cos(a.x)); gl_Position = place(n, p.z); e = p.xy; q = n.x * M[0] + n.y * M[1] + n.z * M[2]; }`,
      hp + `uniform sampler2D tex; uniform vec4 box; varying vec2 e; varying vec3 q; void main() { vec2 f = smoothstep(0.0, 0.12, e) * smoothstep(0.0, 0.12, 1.0 - e); float a = f.x * f.y; if (a < 0.02) discard;   // it fades out at its edges
        float x = atan(q.y, q.x) - box.x; x -= floor(x / 6.2831853) * 6.2831853; gl_FragColor = texture2D(tex, vec2(x / box.y, (box.z - atan(q.z, length(q.xy))) / box.w)) * a; }`);
    V3GL.gl = gl; V3GL.surf = surf; V3GL.flat = flat; V3GL.buf = { floor: gl.createBuffer(), s: [gl.createBuffer(), gl.createBuffer(), gl.createBuffer()] };
    // Android drops a page's WebGL now and then (in the background, or short of memory). Start again on a fresh
    // canvas a moment later, rather than falling back to the flat layers for good (up to 8 times a visit).
    cv.addEventListener("webglcontextlost", e => {
      e.preventDefault(); V3GL.gl = null; V3GL.failed = true; V3GL.mesh = V3GL.floor = null; v3Soon();
      if ((V3GL.lost = (V3GL.lost || 0) + 1) > 8) return;
      setTimeout(() => { const n = cv.cloneNode(false); cv.replaceWith(n); V3GL.failed = false; v3Soon(); }, 800);
    });
    return gl;
  } catch (e) { V3GL.failed = true; return null; }
}
// The land and sea round the flight as a picture, by longitude and latitude (v3Frame's box).
const v3GroundDpp = () => { const { g, box } = v3Frame(); return box.lat / Math.round(Math.max(64, Math.min(1024, box.lat * 1100 / (g.a1 - g.a0)))); };
const v3Terr = () => { const { box } = v3Frame(); return terrWant("v3", v3GroundDpp(), box.lon0, box.lon0 + box.lon, box.lat1 - box.lat, box.lat1); };
const v3GroundKey = () => { const tOn = ov("terrain"); return [css("--sea"), css("--land"), !!land, LANDGEN, tOn, tOn && v3Terr().sig, tOn && texag(), darkNow()].join("|"); };
function v3Ground() {
  const { g, box } = v3Frame(), ppd = 1100 / (g.a1 - g.a0), la = Math.max(0, box.lat1 - box.lat, -box.lat1);   // la: its nearest to the equator; as sharp as the screen, within 2,048 across
  const pw = Math.round(Math.max(256, Math.min(2048, box.lon * ppd * Math.cos(la * rad)))), ph = Math.round(Math.max(64, Math.min(1024, box.lat * ppd))), c2 = document.createElement("canvas"); c2.width = pw; c2.height = ph;
  const g2 = c2.getContext("2d"), sx = pw / box.lon, sy = ph / box.lat, tf = shift => g2.setTransform(sx, 0, 0, -sy, (shift - box.lon0) * sx, box.lat1 * sy);
  g2.fillStyle = css("--sea"); g2.fillRect(0, 0, pw, ph);   // the sea shows too: land alone was loose scraps
  g2.fillStyle = css("--land"); landFill(g2, 1 / sy, box.lon0, box.lon0 + box.lon, box.lat1 - box.lat, box.lat1, tf);
  if (ov("terrain")) { g2.setTransform(1, 0, 0, 1, 0, 0); terrFill("v3", g2, 1 / sy, box.lon0, box.lon0 + box.lon, box.lat1 - box.lat, box.lat1, tf); }
  g2.setTransform(1, 0, 0, 1, 0, 0); waterFill(g2, 1 / sy, box.lon0, box.lon0 + box.lon, box.lat1 - box.lat, box.lat1, tf);
  return c2;
}
// Draws the ground and the shapes on the graphics chip.
function v3glDraw(o) {
  const gl = V3GL.gl, { lay, G, minute, W, H, dpr, ca, sa, ce, se, sc, ox, oy, Hs, zOf, dep } = o, cv = $("v3gl"), Fr = v3Frame(), { g: gr, box } = Fr;
  const w = Math.round(W * dpr), h = Math.round(H * dpr); if (cv.width !== w || cv.height !== h) { cv.width = w; cv.height = h; }
  const T = D.thresholds, cols = [1, 2, 3].map(c => rgbOf(catColor(c)).map(x => x / 255));
  const mk = [lay.id, minute, G.x0, G.x1, G.y0, G.y1, layHas(lay), v3Near()].join("|"), top3 = v3TopFl();
  if (!V3GL.mesh || V3GL.mesh.key !== mk || V3GL.mesh.top !== top3) {   // a new time or area: the grid and the three shapes again; a new cut: the shapes
    const F = V3GL.mesh && V3GL.mesh.key === mk ? V3GL.mesh.F : v3Field(lay, minute, G); let m = null;
    if (F) { m = { key: mk, top: top3, F, n: [] }; const FC = v3Cut(F, top3);
      [T.light, T.moderate, T.severe].forEach((th, i) => { const a = v3Nets(FC, th * 100); gl.bindBuffer(gl.ARRAY_BUFFER, V3GL.buf.s[i]); gl.bufferData(gl.ARRAY_BUFFER, a, gl.STATIC_DRAW); m.n[i] = a.length / 6; }); }
    V3GL.mesh = m;
  }
  const tOn = ov("terrain"), fk = v3GroundKey() + "|" + Hs;
  if (!V3GL.floor || V3GL.floor.key !== fk || V3GL.floor.P !== D.points) {
    const tex = (V3GL.floor && V3GL.floor.tex) || gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, v3Ground());
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    // the ground as a mesh: heights stretched so the highest ground reaches about 6,500 ft (at most 4 times, never less than real)
    const sA = gr.a1 - gr.a0, sB = gr.b1 - gr.b0, fit = x => Math.max(24, Math.min(160, Math.round(x / 0.1))), nx = tOn ? fit(sA) : 48, ny = tOn ? fit(sB) : 24;   // enough points to bend with the Earth
    const hg = new Float32Array(nx * ny); let hmax = 0;
    const lvs = tOn && v3Terr().fine ? [2, 1] : [1];   // the heights from the same level as the picture
    if (tOn) for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) { const [la, lo] = Fr.geo(gr.a0 + i / (nx - 1) * sA, gr.b1 - j / (ny - 1) * sB), z = terrAt(la, lo, false, lvs) || 0; hg[j * nx + i] = z; if (z > hmax) hmax = z; }
    for (let n = 0; n < 2; n++) { const o = hg.slice(); for (let j = 1; j < ny - 1; j++) for (let i = 1; i < nx - 1; i++) { const c = j * nx + i; hg[c] = (o[c] * 2 + o[c - 1] + o[c + 1] + o[c - nx] + o[c + nx]) / 6; } }   // hills, not spikes
    const gx = hmax > 0 ? Math.max(1, Math.min(4, 2000 / hmax)) : 1, zm = m => zOf(m * 3.28084 / 100 * gx);
    const vs = new Float32Array((nx - 1) * (ny - 1) * 18); let q = 0;
    const put = (i, j) => { vs[q++] = i / (nx - 1); vs[q++] = 1 - j / (ny - 1); vs[q++] = zm(hg[j * nx + i]); };
    for (let j = 0; j < ny - 1; j++) for (let i = 0; i < nx - 1; i++) { put(i, j + 1); put(i + 1, j + 1); put(i + 1, j); put(i, j + 1); put(i + 1, j); put(i, j); }
    gl.bindBuffer(gl.ARRAY_BUFFER, V3GL.buf.floor); gl.bufferData(gl.ARRAY_BUFFER, vs, gl.STATIC_DRAW);
    V3GL.floor = { key: fk, P: D.points, tex, n: vs.length / 3, gx, hmax };
  }
  gl.viewport(0, 0, w, h); gl.clearColor(0, 0, 0, 0); gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
  gl.enable(gl.DEPTH_TEST); gl.depthFunc(gl.LEQUAL); gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
  const uni = pr => { gl.useProgram(pr); const U = n => gl.getUniformLocation(pr, n);
    gl.uniform4f(U("rot"), ca, sa, ce, se); gl.uniform3f(U("scr"), ox, oy, sc); gl.uniform2f(U("size"), W, H); gl.uniform1f(U("dep"), dep); gl.uniform1f(U("R"), V3R); gl.uniformMatrix3fv(U("M"), false, new Float32Array([...Fr.t, ...Fr.s, ...Fr.c])); return U; };
  let U = uni(V3GL.flat); gl.uniform4f(U("ab"), gr.a0 * rad, gr.b0 * rad, (gr.a1 - gr.a0) * rad, (gr.b1 - gr.b0) * rad); gl.uniform4f(U("box"), box.lon0 * rad, box.lon * rad, box.lat1 * rad, box.lat * rad); gl.uniform1i(U("tex"), 0);
  gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, V3GL.floor.tex);
  const ap = gl.getAttribLocation(V3GL.flat, "p");
  const ground = () => { gl.useProgram(V3GL.flat); gl.bindBuffer(gl.ARRAY_BUFFER, V3GL.buf.floor); gl.enableVertexAttribArray(ap); gl.vertexAttribPointer(ap, 3, gl.FLOAT, false, 0, 0); gl.drawArrays(gl.TRIANGLES, 0, V3GL.floor.n); gl.disableVertexAttribArray(ap); };
  gl.depthMask(true); ground(); if (!V3GL.mesh) return;   // the forecast is still on its way
  // shapes: grid node (I, J, K) sits at column G.x0 + q (I - 0.5) (0.5° cells), row G.y0 + q (J - 0.5), level fl0 + K * dfl
  const F = V3GL.mesh.F, stp = lay.step, z0 = zOf(D.levels_fl[0]);
  U = uni(V3GL.surf);
  gl.uniform3f(U("g0"), (lay.lo0 + (G.x0 - F.q / 2) * stp) * rad, (lay.la0 + (G.y0 - F.q / 2) * stp) * rad, z0 - zOf(F.dfl));
  gl.uniform3f(U("gd"), F.q * stp * rad, F.q * stp * rad, zOf(F.dfl)); gl.uniform2f(U("cut"), z0, zOf(top3));   // the altitude cut: shapes end flat there
  const sp = gl.getAttribLocation(V3GL.surf, "p"), sn = gl.getAttribLocation(V3GL.surf, "n");
  // Light, then moderate, then severe, each over the last and only its nearest face (its depth is laid down first), so each
  // keeps its own colour: seen through a blue shell, front and back faces mixed, moderate came out brown (25 Dec).
  for (const [i, alpha] of [[0, 0.42], [1, 0.85], [2, 1]]) {
    if (!V3GL.mesh.n[i]) continue;
    gl.clear(gl.DEPTH_BUFFER_BIT); gl.colorMask(false, false, false, false); ground();
    gl.useProgram(V3GL.surf); gl.enableVertexAttribArray(sp); gl.enableVertexAttribArray(sn);
    gl.bindBuffer(gl.ARRAY_BUFFER, V3GL.buf.s[i]); gl.vertexAttribPointer(sp, 3, gl.FLOAT, false, 24, 0); gl.vertexAttribPointer(sn, 3, gl.FLOAT, false, 24, 12);
    gl.uniform4f(U("col"), cols[i][0], cols[i][1], cols[i][2], alpha); gl.drawArrays(gl.TRIANGLES, 0, V3GL.mesh.n[i]);
    gl.colorMask(true, true, true, true); gl.drawArrays(gl.TRIANGLES, 0, V3GL.mesh.n[i]); gl.disableVertexAttribArray(sp); gl.disableVertexAttribArray(sn);
  }
}
function v3TopSync() {                     // the altitude cut's slider, for the 3D view and the tilted globe
  const LL = D.levels_fl, top = LL[LL.length - 1], cutFl = v3TopFl(), cut = cutFl < top;
  { const f = $("v3Top"); setProp(f, "min", String(LL[0])); setProp(f, "max", String(top)); setProp(f, "value", String(cutFl));
    { const o = $("v3TopOut"), a = cut ? (cutFl * 100).toLocaleString() : "All"; if (o.dataset.v !== a) { o.dataset.v = a; const x = document.createElement("span"), y = document.createElement("span"); y.className = "sub"; x.textContent = a; y.textContent = cut ? "ft · top" : "heights"; o.replaceChildren(x, y); } }
    setProp($("v3All"), "className", "sb" + (cut ? "" : " idle"));
  }
}
const v3Close = () => Math.min(12, 2.5 * (V3.first ? V3.first[2] : 1));   // how close Me goes
function draw3D(st, own) {
  const card = $("v3Card"), lay = R && R.world && LAYER ? LAYER : null;
  if (viewNow() !== "3d" || !lay || MV.when == null) { V3.stale = true; return; }
  V3.stale = false;
  const minute = Math.round(MV.when / 60000) * 60000;   // always every 2,000 ft: fewer layers while the time moved, then more, made the shapes jump
  const G = v3Region(lay), Fr = v3Frame(), N = Fr.n, stp = lay.step, LL = D.levels_fl, top = LL[LL.length - 1], gl3 = !!v3glInit();
  const L0 = 44, dpr = dprNow(), [g, W, H] = sizeCanvas($("v3"), dpr), R0 = WIDE.matches || H < 330 ? 108 : 64;   // room for the height labels on the left and an airport code and the buttons on the right (both side by side where the buttons take the whole height)
  // a place on the sphere (n: ahead, left and up, from the Earth's middle) at a height, from the ground at the flight's middle. Heights stand
  // upright: straight out from the Earth, stretched this much, they opened a long flight into a fan. Without the graphics chip, flat
  const pos = gl3 ? (n, z) => [n[0] * V3R, n[1] * V3R, n[2] * V3R - V3R + z] : (n, z) => [Math.atan2(n[0], n[2]) * V3R, Math.asin(Math.max(-1, Math.min(1, n[1]))) * V3R, z];
  // the picture is sized to the flight, not to the ground round it: the route's middle and how far its ends are from it (the
  // whole block, margins and all, left most of the screen empty, so one zoomed in and lost an end; Ryan, 25 Dec)
  const size = zs => { const Q = zs.flatMap(z => N.map(n => pos(n, z))), lim = i => [Math.min(...Q.map(q => q[i])), Math.max(...Q.map(q => q[i]))], [x, y, z] = [0, 1, 2].map(lim), cu = (x[0] + x[1]) / 2, cv = (y[0] + y[1]) / 2;
    return { cu, cv, cz: (z[0] + z[1]) / 2, hb: z[1] - z[0], d: 2 * Math.max(2, ...Q.map(q => Math.hypot(q[0] - cu, q[1] - cv))) }; };
  const Hs = V3H[S.v3h != null ? S.v3h : 1] * size([0]).d * Math.min(1, 1.3 * (H - 2 * MTOP) / (W - L0 - R0)), zOf = fl => Math.max(0, fl) / top * Hs, Z = size([0, Hs]);
  if (V3.key !== D.from.code + D.to.code) { Object.assign(V3, { key: D.from.code + D.to.code, az: null, el: 0.62, z: 1, px: 0, py: 0 }); }
  const room = Math.min((W - L0 - R0) / Z.d, (H - 2 * MTOP - 16) / Math.hypot(Z.d, Z.hb));
  if (V3.az == null) {                     // first view: turned so that the flight fills the screen, corner to corner on a tall one, but never so far that its climb and descent hide
    const Q = D.points.flatMap((p, i) => [pos(N[i], 0), pos(N[i], zOf(altFl(p.t)))]), ce = Math.cos(V3.el), se = Math.sin(V3.el); let best = null;
    for (let az = 0.35; az < 1.01; az += 0.05) {
      const c = Math.cos(az), s = Math.sin(az), sunk = q => { const h = q[2] + V3R, b = -(q[0] * s + q[1] * c) * ce + h * se; return b <= 0 && q[0] * q[0] + q[1] * q[1] + h * h - b * b <= V3R * V3R * 1.0001; };
      if (best && gl3 && (sunk(Q[0]) || sunk(Q[Q.length - 2]))) break;   // an airport would be behind the Earth
      const X = Q.map(q => q[0] * c - q[1] * s), Y = Q.map(q => -((q[0] * s + q[1] * c) * se + q[2] * ce)), x = [Math.min(...X), Math.max(...X)], y = [Math.min(...Y), Math.max(...Y)];
      const k = Math.min((W - L0 - R0) / (x[1] - x[0]), (H - 130) / (y[1] - y[0])); if (!best || k > best.k * 1.01) best = { az, k, x: (x[0] + x[1]) / 2, y: (y[0] + y[1]) / 2 };
    }
    const k = Math.max(0.6, Math.min(8, best.k / room)), c = Math.cos(best.az), s = Math.sin(best.az);
    Object.assign(V3, { az: best.az, z: k, px: k * room * (Z.cu * c - Z.cv * s - best.x), py: k * room * (-((Z.cu * s + Z.cv * c) * se + Z.cz * ce) - best.y) }); V3.first = [V3.az, V3.el, V3.z, V3.px, V3.py];
  }
  idle("v3Reset", V3.first && [V3.az, V3.el, V3.z, V3.px, V3.py].every((v, i) => Math.abs(v - V3.first[i]) < 1e-6));
  { const [la, lo] = Fr.geo(0, 0), a = pos(Fr.local(la, lo), 0), b = pos(Fr.local(la + (la > 0 ? -0.5 : 0.5), lo), 0), k = la > 0 ? -1 : 1;   // what a hand needs: the flight's length on screen at zoom 1, the middle, and which way north is
    V3.at = { k: room * Z.d, W, H, cx: L0 + (W - L0 - R0) / 2, cy: H / 2 + 6, n: [k * (b[0] - a[0]), k * (b[1] - a[1])] }; { const n = CAMS.v3.north(); needle("v3North", n); idle("v3North", Math.cos(n) > 0.9999); } }
  const ca = Math.cos(V3.az), sa = Math.sin(V3.az), ce = Math.cos(V3.el), se = Math.sin(V3.el);
  const prj = ([u, v, z]) => [u * ca - v * sa, -((u * sa + v * ca) * se + z * ce)];
  // one scale and centre for every angle, from the flight's size, so turning it only turns it (fitting its outline at
  // each angle made it grow and shrink as it turned, which the user found weird, 12 Dec)
  const [mx, my] = prj([Z.cu, Z.cv, Z.cz]);
  const sc = room * V3.z, ox = L0 + (W - L0 - R0) / 2 - sc * mx + V3.px, oy = H / 2 + 6 - sc * my + V3.py;   // not as low as MTOP: a notice stands at the foot
  // on the screen, and whether it is in sight: not behind the Earth
  const on = (n, z) => { const p = pos(n, z), [x, y] = prj(p), c = p[2] + V3R, b = -(p[0] * sa + p[1] * ca) * ce + c * se; return [ox + sc * x, oy + sc * y, !gl3 || b > 0 || p[0] * p[0] + p[1] * p[1] + c * c - b * b > V3R * V3R]; };
  const at = (lat, lon, fl) => on(Fr.local(lat, lon), zOf(fl)), ab = (a, b, z) => on([Math.cos(b * rad) * Math.sin(a * rad), Math.sin(b * rad), Math.cos(b * rad) * Math.cos(a * rad)], z);
  const line = q => { g.beginPath(); let go = false; for (const [x, y, see] of q) { if (see) go ? g.lineTo(x, y) : g.moveTo(x, y); go = see; } g.stroke(); };
  if (gl3) v3glDraw({ lay, G, minute, W, H, dpr: dprNow(true), ca, sa, ce, se, sc, ox, oy, Hs, zOf, dep: 2 * V3R + Hs });
  const sh = gl3 ? null : v3Sheet(lay, minute, G);   // without the chip, the stacked layers
  // a picture lying flat at height z: its top left corner at a, b, s degrees a pixel
  const lay2 = (cv, sy, w, h, a, b, s, z) => { g.setTransform(dpr * sc * ca * s, -dpr * sc * se * sa * s, dpr * sc * sa * s, dpr * sc * se * ca * s, dpr * (ox + sc * (ca * a - sa * b)), dpr * (oy - sc * (se * (sa * a + ca * b) + z * ce)));
    g.drawImage(cv, 0, sy, w, h, 0, 0, w, h); g.setTransform(dpr, 0, 0, dpr, 0, 0); };
  if (!gl3) {                              // the ground under them
    const k = v3GroundKey(), r = Fr.g, s = (r.a1 - r.a0) / 300;
    if (V3FLAT.key !== k || V3FLAT.P !== D.points) {
      const c = v3Ground(), d = new Uint32Array(c.getContext("2d").getImageData(0, 0, c.width, c.height).data.buffer), x = Fr.box, cv = document.createElement("canvas"); cv.width = 300; cv.height = Math.ceil((r.b1 - r.b0) / s);
      const g2 = cv.getContext("2d"), im = g2.createImageData(cv.width, cv.height), e = new Uint32Array(im.data.buffer);
      for (let i = 0; i < e.length; i++) { const [la, lo] = Fr.geo(r.a0 + (i % 300 + 0.5) * s, r.b1 - ((i / 300 | 0) + 0.5) * s), X = Math.min(c.width - 1, ((lo - x.lon0) % 360 + 360) % 360 / x.lon * c.width | 0), Y = Math.max(0, Math.min(c.height - 1, (x.lat1 - la) / x.lat * c.height | 0)); e[i] = d[Y * c.width + X]; }
      g2.putImageData(im, 0, 0); V3FLAT = { key: k, P: D.points, cv };
    }
    lay2(V3FLAT.cv, 0, 300, V3FLAT.cv.height, r.a0, r.b1, s, 0);
  }
  // no box (the user asked on 14 Dec to remove it): only an altitude scale, up from the airport further left on screen.
  // With the Earth's curve each place has its own ground, so a scale at the block's corner (as before 18 Dec) sat far
  // below the route's ground and the route read thousands of feet too high against it; at an airport it reads true.
  g.strokeStyle = css("--line"); g.lineWidth = 1; g.fillStyle = css("--sub"); g.font = "10px B612,system-ui,sans-serif";
  const ups = [N[0], N[N.length - 1]].map(n => [n, on(n, 0), on(n, Hs)]).filter(u => u[1][2]).sort((a, b) => a[1][0] - b[1][0])[0];
  let every = 0;
  if (ups) {
    const [n, a, b] = ups, gap = Math.abs(b[1] - a[1]) * 100 / top; every = gap >= 11 ? 100 : gap >= 5.5 ? 200 : 0;   // seen from above the heights close up: fewer labels, then none
    g.beginPath(); g.moveTo(a[0], a[1]); g.lineTo(b[0], b[1]); g.stroke(); g.textAlign = "right"; g.textBaseline = "middle";
    if (every) for (let f = every; f <= top; f += every) { const [x, y] = on(n, zOf(f)); g.beginPath(); g.moveTo(x - 3, y); g.lineTo(x, y); g.stroke(); g.fillText(`${f / 10}k`, Math.max(30, x - 5), y); }   // zoomed in, the labels stay on the screen
  }
  // the route: its shadow on the floor, then the layers below it, the line, and the layers above it
  const P = flyPts(), L = P === D.points ? N : P.map(p => Fr.local(p.lat, p.lon)), plan = altFl, cruise = Math.max(...P.map(p => plan(p.t)));
  // faint level lines along the route at the scale's heights: with the Earth's curve the ground (and a level flight)
  // arcs, so the route is read against these, not against the straight scale (Ryan, 18 Dec: the route looked too high mid-flight)
  if (every) { g.save(); g.strokeStyle = css("--sub"); g.globalAlpha = 0.22; g.lineWidth = 1; g.setLineDash([2, 3]);
    for (let f = every; f <= top; f += every) line(L.map(n => on(n, zOf(f))));
    g.restore(); }
  g.strokeStyle = css("--sub"); g.globalAlpha = 0.5; g.lineWidth = 1.5; line(L.map(n => on(n, 0))); g.globalAlpha = 1;
  const cutFl = v3TopFl(), cut = cutFl < top;
  if (cut) {                               // the altitude cut: a dashed outline where the shapes end
    const m = v3Near() ? 2 : 4.6, [a0, a1, b0, b1] = [Fr.a0 - m, Fr.a1 + m, Fr.b0 - m, Fr.b1 + m], go = (p, q) => Array.from({ length: 33 }, (_, i) => ab(p[0] + (q[0] - p[0]) * i / 32, p[1] + (q[1] - p[1]) * i / 32, zOf(cutFl)));
    g.save(); g.setLineDash([5, 4]); g.strokeStyle = css("--ink"); g.globalAlpha = 0.55; line([...go([a0, b0], [a1, b0]), ...go([a1, b0], [a1, b1]), ...go([a1, b1], [a0, b1]), ...go([a0, b1], [a0, b0])]); g.restore();
  }
  const layers = (lo, hi) => { if (sh) sh.fls.forEach((f, s) => { if (f >= lo && f < hi && f <= cutFl) lay2(sh.cv, s * sh.h, sh.w, sh.h, sh.a0, sh.b1, stp, zOf(f)); }); };
  layers(-1, cruise + 5);
  g.strokeStyle = css("--sub"); g.globalAlpha = 0.35; g.lineWidth = 1;
  for (let h = 0; h * 60 <= st.dur; h++) { const t = Math.min(st.dur, h * 60), q = trackAt(t); line([at(q.lat, q.lon, 0), at(q.lat, q.lon, plan(t))]); }
  g.globalAlpha = 1; g.lineCap = "round"; g.lineJoin = "round"; g.lineWidth = 5; g.strokeStyle = css("--card"); const up = L.map((n, i) => on(n, zOf(plan(P[i].t)))); line(up);
  g.lineWidth = 3; const dash = dashOf(P, 111.2 / sc);
  for (let i = 0; i < P.length - 1; i++) {
    const tm = (P[i].t + P[i + 1].t) / 2, a = up[i], b = up[i + 1]; if (!a[2] || !b[2]) continue;
    g.strokeStyle = catColor(Math.max(0, cat(edrAt(tm, plan(tm))))); g.lineCap = guessed(P[i]) ? "butt" : "round";
    g.beginPath(); for (const [x, y] of dash(i)) { g.moveTo(a[0] + (b[0] - a[0]) * x, a[1] + (b[1] - a[1]) * x); g.lineTo(a[0] + (b[0] - a[0]) * y, a[1] + (b[1] - a[1]) * y); } g.stroke();
  }
  layers(cruise + 5, 1e9);
  // airports and you, always on top
  g.fillStyle = css("--ink"); g.font = "600 12px B612,system-ui,sans-serif"; g.textAlign = "left"; g.textBaseline = "alphabetic";
  for (const [i, name] of [[0, D.from.code], [P.length - 1, D.to.code]]) { const [x, y, see] = on(L[i], 0); if (see) apLabel(g, x, y, ...leaves(P, p => at(p.lat, p.lon, 0), i > 0), name, W, H); }
  { const tv = MV.tv != null ? MV.tv : st.tc, q = youAt(st, tv),
      yf = Math.abs(tv - st.tc) < 0.5 && st.t >= 0 && st.t <= st.dur ? st.fl : plan(tv),   // now: your altitude, as the chart and map (GPS when it has one)
      [x, y, see] = at(q.lat, q.lon, yf); V3.me = [x, y]; idle("v3Me", Math.hypot(x - V3.at.cx, y - V3.at.cy) < 3 && V3.z >= v3Close() - 1e-6);
    if (see) { g.fillStyle = css("--you"); g.strokeStyle = "#fff"; g.lineWidth = 2.5; g.beginPath(); g.arc(x, y, 6, 0, 7); g.stroke(); g.fill(); } }
  v3TopSync();
  const fl = V3GL.floor, note = (fl && fl.hmax > 0 && fl.gx > 1.05 ? `Ground ×${Math.round(fl.gx * 10) / 10}` : ""); if ($("v3Note").textContent !== note) $("v3Note").textContent = note;
}
{
  const hold = () => { const a = V3.at; if (!a) return; const x = a.W / 2 + a.k * V3.z / 2, y = a.H / 2 + a.k * V3.z / 2; V3.px = Math.max(-x, Math.min(x, V3.px)); V3.py = Math.max(-y, Math.min(y, V3.py)); };   // the flight can't be lost
  CAMS.v3 = { turns: () => true, north: () => { const n = V3.at ? V3.at.n : [0, 1], c = Math.cos(V3.az), s = Math.sin(V3.az); return Math.atan2(n[0] * c - n[1] * s, n[0] * s + n[1] * c); }, home: () => $("v3Reset").click(),
    move: (dx, dy) => { V3.px += dx; V3.py += dy; hold(); v3Soon(); },
    zoom: (f, x, y) => { const a = V3.at, z = Math.max(0.6, Math.min(12, V3.z * f)), r = z / V3.z; V3.z = z; if (a) { const u = x == null ? 0 : x - a.cx, v = y == null ? 0 : y - a.cy; V3.px = u - (u - V3.px) * r; V3.py = v - (v - V3.py) * r; } hold(); v3Soon(); },
    turn: (db, dp) => {                    // about what is in the middle of the screen, at the middle of the flight's height
      const k = V3.at ? V3.at.k * V3.z : 1, se = Math.sin(V3.el), a = -V3.px / k, b = Math.max(-1, Math.min(1, V3.py / k / se)), c = Math.cos(V3.az), s = Math.sin(V3.az), u = a * c + b * s, v = b * c - a * s;
      V3.az += db; V3.el = Math.max(0.12, Math.min(1.52, V3.el - dp)); const c2 = Math.cos(V3.az), s2 = Math.sin(V3.az); V3.px = -k * (u * c2 - v * s2); V3.py = k * Math.sin(V3.el) * (u * s2 + v * c2); hold(); v3Soon(); } };
  mapHands($("v3"), CAMS.v3); camButtons(() => CAMS.v3, $("v3In"), $("v3Out"), $("v3North"));
  $("v3Reset").addEventListener("click", () => { moStop(); Object.assign(V3, { az: null, el: 0.62, z: 1, px: 0, py: 0 }); v3Soon(); });
  $("v3Top").addEventListener("input", () => { const LL = D && D.levels_fl, v = Number($("v3Top").value); S.v3top = LL && v >= LL[LL.length - 1] ? null : v; xvShow(null, S.v3top); save("wtd:state", S); mapSoon(); });
  $("v3All").addEventListener("click", () => { S.v3top = null; save("wtd:state", S); mapSoon(); });
  $("v3Me").addEventListener("click", () => { const a = V3.at, m = V3.me; if (!a || !m) return;   // the aircraft to the middle, and closer unless it is already
    const z0 = V3.z, z1 = Math.max(z0, v3Close()), x0 = V3.px, y0 = V3.py, x1 = (x0 + a.cx - m[0]) / z0 * z1, y1 = (y0 + a.cy - m[1]) / z0 * z1;
    moFly(CAMS.v3, e => { V3.z = z0 + (z1 - z0) * e; V3.px = x0 + (x1 - x0) * e; V3.py = y0 + (y1 - y0) * e; v3Soon(); }); });
  if ("IntersectionObserver" in window) new IntersectionObserver(es => { if (es.some(x => x.isIntersecting) && V3.stale) v3Soon(); }).observe($("v3Card"));
}
// ---------- the last map shading, kept on the phone so a reopened page shows it in its first frame, while
// the forecast files are unpacked (about a quarter of a second more). Only for the same flight built from
// the same forecast (R.sig), the same altitude and colours, and a time within 90 min of the one kept.
let SNAP = null, snapKey = "";
function snapFits(st, when) {
  const m = SNAP && SNAP.meta; if (!m || !R || R.sig !== m.sig) return false;
  return m.k === layerLevel(st) && m.colors === [1, 2, 3].map(c => catColor(c)).join() && Math.abs(m.minute - Math.round(when / 60000) * 60000) <= 90 * 60000;
}
// The picture is kept in the page's own quick store (the phone's cache store took a fifth of a second to answer)
// and starts decoding in index.html's first lines (window.WTD_SNAP), so it is usually ready for the first draw.
function snapMake(img, meta) {
  const cv = document.createElement("canvas"); cv.width = img.naturalWidth; cv.height = img.naturalHeight;
  const g = cv.getContext("2d"); g.drawImage(img, 0, 0);
  SNAP = { cv, get px() { return this._px || (this._px = new Uint32Array(g.getImageData(0, 0, cv.width, cv.height).data.buffer)); }, meta }; snapKey = [meta.sig, meta.k, meta.minute, meta.colors].join("|");
}
function snapPrep(d) {                    // before the first draw: ready now if it belongs to this flight
  const meta = load("wtd:snap"), img = window.WTD_SNAP;
  if (!meta || !img || !d || !d.sig || meta.sig !== d.sig || !img.complete || !img.naturalWidth) return;
  try { snapMake(img, meta); } catch (e) {}
}
async function snapLoad() {               // not decoded in time for the first draw: as soon as it is
  const meta = load("wtd:snap"); if (SNAP || !meta || !R || !R.world || !R.sig || meta.sig !== R.sig) return;
  try {
    let img = window.WTD_SNAP; if (!img) { const url = localStorage.getItem("wtd:snapimg"); if (!url || LAYER) return; img = new Image(); img.src = url; }
    await img.decode(); if (LAYER || SNAP) return;   // the real one came first
    snapMake(img, meta); if (D) drawMap(current(), true);
  } catch (e) {}
}
function snapSave() {                     // the whole world's shading as it is now, as a small picture
  if (!LAYER || !D || !R || !R.sig || MV.when == null) return;
  const k = layerLevel(current()), minute = Math.round(MV.when / 60000) * 60000, colors = [1, 2, 3].map(c => catColor(c)).join(), key = [R.sig, k, minute, colors].join("|");
  if (key === snapKey || !layerImage(LAYER, k, MV.when)) return;
  snapKey = key; const L = LAYER, meta = { sig: R.sig, k, minute, colors, geo: { la0: L.la0, la1: L.la1, lo0: L.lo0, step: L.step, nx: L.nx, ny: L.ny } };
  LIMG.cv.toBlob(b => {
    if (!b) return; const fr = new FileReader();
    fr.onload = () => { try { localStorage.setItem("wtd:snapimg", fr.result); save("wtd:snap", meta); } catch (e) { try { localStorage.removeItem("wtd:snapimg"); } catch (e2) {} } };   // too big for the store: none kept
    fr.readAsDataURL(b);
  }, "image/png");
}
const snapSoon = () => (window.requestIdleCallback || (f => setTimeout(f, 1200)))(() => snapSave(), { timeout: 3000 });
addEventListener("visibilitychange", () => { if (document.visibilityState === "hidden") snapSave(); });
// The coast points' sines and cosines for the globe, [cos lat, sin lat, cos lon, sin lon] per point, built once.
let LANDV = null;
function landVecs() {
  if (LANDV && LANDV.src === land) return LANDV.v;
  const v = land.map(poly => poly.map(ring => { const a = new Float64Array(ring.length * 4); ring.forEach(([lo, la], i) => { const p = la * rad, l = lo * rad; a[4 * i] = Math.cos(p); a[4 * i + 1] = Math.sin(p); a[4 * i + 2] = Math.cos(l); a[4 * i + 3] = Math.sin(l); }); return a; }));
  v.forEach(landCap); LANDV = { src: land, v }; return v;
}
// Where a polygon is on the sphere (centre and angular radius), so the globe can skip those out of view.
function landCap(poly) {
  const a = poly[0]; let x = 0, y = 0, z = 0;
  for (let i = 0; i < a.length; i += 4) { x += a[i] * a[i + 2]; y += a[i] * a[i + 3]; z += a[i + 1]; }
  const n = Math.hypot(x, y, z) || 1; x /= n; y /= n; z /= n; let mn = 1;
  for (let i = 0; i < a.length; i += 4) { const d = a[i] * a[i + 2] * x + a[i] * a[i + 3] * y + a[i + 1] * z; if (d < mn) mn = d; }
  poly.cx = x; poly.cy = y; poly.cz = z; poly.cr = n < 1e-9 ? Math.PI : Math.acos(Math.max(-1, mn));
  for (const r of poly) {                  // and each run of 32 points, so runs wholly off screen can be cut short
    const m = Math.ceil(r.length / 128), ch = new Float64Array(m * 4);
    for (let c = 0; c < m; c++) {
      const i0 = c * 128, i1 = Math.min(r.length, i0 + 128); let X = 0, Y = 0, Z = 0, lo = 1;
      for (let i = i0; i < i1; i += 4) { X += r[i] * r[i + 2]; Y += r[i] * r[i + 3]; Z += r[i + 1]; }
      const N = Math.hypot(X, Y, Z) || 1; X /= N; Y /= N; Z /= N;
      for (let i = i0; i < i1; i += 4) { const d = r[i] * r[i + 2] * X + r[i] * r[i + 3] * Y + r[i + 1] * Z; if (d < lo) lo = d; }
      ch.set([X, Y, Z, Math.acos(Math.max(-1, lo))], c * 4);
    }
    r.ch = ch;
  }
}
// A coast over the 180th meridian (Siberia, Fiji) runs on past it instead of jumping back across the whole map, which cut a band out of
// the land at 65 to 69 north; one that goes round the world (Antarctica) is closed over its pole. over: past 180 (1) or -180 (-1).
function unwrapRing(ring) {
  const r = [], last = ring[ring.length - 1]; let by = 0, was = ring[0][0], lo0 = 999, lo1 = -999;
  for (const [lo, la] of ring) { by -= 360 * Math.round((lo - was) / 360); was = lo; r.push([lo + by, la]); lo0 = Math.min(lo0, lo + by); lo1 = Math.max(lo1, lo + by); }
  if (Math.abs(r[r.length - 1][0] - r[0][0]) > 180) { const pole = last[1] < 0 ? -90 : 90; r.push([r[r.length - 1][0], pole], [r[0][0], pole]); }
  r.over = lo1 > 180.01 ? 1 : lo0 < -180.01 ? -1 : 0; return r;
}
// The coastlines as one shape in degrees (x = longitude, y = latitude), built once.
let LANDP = null;
function landPath() {
  if (LANDP && LANDP.src === land) return LANDP.p;
  const p = new Path2D();
  const add = (r, by) => { r.forEach(([lo, la], i) => i ? p.lineTo(lo + by, la) : p.moveTo(lo + by, la)); p.closePath(); };
  for (const poly of land) for (const ring of poly) { const r = unwrapRing(ring); add(r, 0); if (r.over > 0) add(r, -360); if (r.over < 0) add(r, 360); }
  LANDP = { src: land, p }; return p;
}
// ---------- finer coastlines when zoomed in: Natural Earth 1:50m and 1:10m cut into tiles (tools/geo.py, geo/land/)
// Level 0 is the world file above (1:110m). Each level is drawn below its degrees per screen point (LDPP) once
// every tile it needs in view is here; until then the finest level already complete is drawn.
const LDPP = [Infinity, 0.25, 0.04, 0.012];
let LIX, LANDGEN = 0;                      // the tile list (undefined: not asked, null: loading, false: none); bumped when tiles arrive
const LT = new Map(), LPATH = new Map();   // "level/lon_lat" -> { polys } once here, { at } while loading or after a failure
const landArrived = () => { LANDGEN++; mapSoon(); v3Soon(); if (SHEET === "air") drawAirportsSoon(); };
function landIx() {
  if (LIX !== undefined) return LIX;
  LIX = null;
  fetch("geo/land/index.json").then(r => r.ok ? r.json() : null).then(j => {
    if (!j || !Array.isArray(j.levels)) throw 0;
    j.by = {}; for (const L of j.levels) { L.set = new Set(L.t); j.by[L.lv] = L; }
    LIX = j; landArrived();
  }).catch(() => { LIX = false; setTimeout(() => { LIX = undefined; }, 30000); });   // asked again later
  return null;
}
function landTile(id, ask) {               // the tile if it is here; with ask, fetched if not
  const t = LT.get(id); if (t && t.polys) return t;
  if (!ask || (t && Date.now() - t.at < 30000)) return null;
  LT.set(id, { at: Date.now() });
  fetch(`geo/land/${id}.json?v=${LIX.id}`).then(r => r.ok ? r.json() : Promise.reject()).then(j => {
    const q = j.q;
    const polys = j.p.map(pr => pr.map(rg => { const a = new Float64Array(rg.length); let x = 0, y = 0; for (let i = 0; i < rg.length; i += 2) { x += rg[i]; y += rg[i + 1]; a[i] = x / q; a[i + 1] = y / q; } return a; }));
    LT.set(id, { polys }); landArrived();
  }).catch(() => {});
  return null;
}
function landIds(L, boxes) {                // the tiles of a level with land in [lon0, lon1, lat0, lat1] boxes (longitudes within ±180)
  const d = L.d, ids = new Set(), nc = Math.round(360 / d), nr = Math.round(180 / d);
  for (const [a, b, c, e] of boxes) {
    const c0 = Math.max(0, Math.floor((a + 180) / d)), c1 = Math.min(nc - 1, Math.floor((b + 180) / d));
    const r0 = Math.max(0, Math.floor((c + 90) / d)), r1 = Math.min(nr - 1, Math.floor((e + 90) / d));
    if ((c1 - c0 + 1) * (r1 - r0 + 1) > 400) return null;   // far too many for this level
    for (let i = c0; i <= c1; i++) for (let j = r0; j <= r1; j++) {
      const lo = i * d - 180, la = j * d - 90, k = lo + "_" + la;
      if (L.set.has(k)) ids.add(L.lv + "/" + k);
    }
  }
  return [...ids];
}
// The tiles to draw for a view at dpp degrees per screen point, or null for the world file.
function landPick(dpp, boxes) {
  const ix = landIx(); if (!ix) return null;
  let want = 0, asked = false; for (let l = 1; l < LDPP.length; l++) if (dpp < LDPP[l]) want = l;
  for (let l = want; l >= 1; l--) {
    const L = ix.by[l]; if (!L) continue;
    const ids = landIds(L, boxes); if (!ids || ids.length > (WIDE.matches ? 160 : 80)) continue;
    let ready = true; for (const id of ids) if (!landTile(id, !asked)) ready = false;   // only the finest level that fits is fetched
    asked = true; if (ready) return ids;
  }
  return null;
}
function landPathOf(ids) {                 // one shape in degrees for a set of tiles (a shared edge has no seam when filled at once)
  const key = ids.join(); let p = LPATH.get(key);
  if (p) { LPATH.delete(key); LPATH.set(key, p); return p; }
  p = new Path2D();
  for (const id of ids) {
    const t = LT.get(id);
    if (!t.path) { t.path = new Path2D(); for (const poly of t.polys) for (const a of poly) { t.path.moveTo(a[0], a[1]); for (let i = 2; i < a.length; i += 2) t.path.lineTo(a[i], a[i + 1]); t.path.closePath(); } }
    p.addPath(t.path);
  }
  LPATH.set(key, p); if (LPATH.size > 8) LPATH.delete(LPATH.keys().next().value);
  return p;
}
let LW;                                     // level 1 uncut (geo/land/world1.json), for the globe: { vecs } once here
function landWorld() {
  const ix = landIx(); if (!ix || !ix.world) return null;
  if (LW && LW.vecs) return LW;
  if (LW && Date.now() - LW.at < 30000) return null;
  LW = { at: Date.now() };
  fetch(`geo/land/${ix.world}?v=${ix.id}`).then(r => r.ok ? r.json() : Promise.reject()).then(j => {
    const q = j.q, vecs = j.p.map(pr => pr.map(rg => { const v = new Float64Array(rg.length * 2); let x = 0, y = 0;
      for (let i = 0, k = 0; i < rg.length; i += 2, k += 4) { x += rg[i]; y += rg[i + 1]; const p = y / q * rad, l = x / q * rad; v[k] = Math.cos(p); v[k + 1] = Math.sin(p); v[k + 2] = Math.cos(l); v[k + 3] = Math.sin(l); }
      return v; }));
    vecs.forEach(landCap); LW = { vecs }; landArrived();
  }).catch(() => {});
  return null;
}
// Fills the land in longitudes lonL..lonR (may run past ±180) and latitudes latB..latT at dpp degrees per screen
// point; tf(shift) sets the canvas transform (degrees to pixels) for the copy of the world shifted by shift degrees.
function landFill(g, dpp, lonL, lonR, latB, latT, tf) {
  const box = [-360, 0, 360].map(sh => [sh, Math.max(-180, lonL - sh), Math.min(180, lonR - sh)]).filter(x => x[2] > x[1]);
  const ids = landPick(dpp, box.map(x => [x[1], x[2], Math.max(-90, latB), Math.min(90, latT)]));   // one level for the whole view, also across the 180th meridian
  const path = ids ? landPathOf(ids) : land ? landPath() : null; if (!path) return;
  for (const [shift] of box) { g.save(); tf(shift); g.fill(path, "evenodd"); g.restore(); }
}
// ---------- lakes and rivers (geo/water.json, tools/geo.py), over the land and its terrain in the sea's colour: the biggest first,
// smaller ones as it zooms in. Same arguments as landFill.
const WATER = { lakes: [[1, 0], [0.4, 1], [0.2, 3], [0.1, 5], [0.05, 7], [0, 99]], rivers: [[0.3, -1], [0.15, 3], [0.08, 4], [0.045, 6], [0.02, 8], [0, 99]] };   // [degrees a point or more, the smallest rank drawn]
const waterRank = (k, dpp) => WATER[k].find(q => dpp >= q[0])[1];
let WTR = null;                            // { l, r: [{ k rank, b [lon0, lat0, lon1, lat1], xy: [ring, ...] }] }, biggest first
const WPATH = new Map();                   // the shapes for an area and size, as they are drawn again and again while it moves
function waterGet() {
  if (WTR) return WTR;
  const j = geoGet("water"); if (!j || !j.l || !j.r) return null;
  const q = j.q, one = (a, from) => { const v = new Float64Array(a.length - from); let x = 0, y = 0; for (let i = from; i < a.length; i += 2) { x += a[i]; y += a[i + 1]; v[i - from] = x / q; v[i - from + 1] = y / q; } return v; };
  const item = (k, xy) => { const b = [999, 999, -999, -999], a = xy[0]; for (let i = 0; i < a.length; i += 2) { b[0] = Math.min(b[0], a[i]); b[2] = Math.max(b[2], a[i]); b[1] = Math.min(b[1], a[i + 1]); b[3] = Math.max(b[3], a[i + 1]); } return { k, b, xy }; };
  GEO.water = {};                          // unpacked now
  return (WTR = { l: j.l.map(a => item(a[0], a.slice(1).map(h => one(h, 0)))), r: j.r.map(a => item(a[0], [one(a, 1)])) });
}
function waterPath(k, rank, box) {         // what is in or near the box [lon0, lat0, lon1, lat1]: the area is widened to whole steps, so moving reuses it
  const st = Math.pow(2, Math.ceil(Math.log2(Math.max(box[2] - box[0], box[3] - box[1], 0.1)))), a = Math.floor(box[0] / st) * st, b = Math.floor(box[1] / st) * st, c = Math.ceil(box[2] / st) * st, d = Math.ceil(box[3] / st) * st;
  const key = [k, rank, a, b, c, d].join(); let p = WPATH.get(key); if (p) return p;
  p = new Path2D();
  for (const w of WTR[k]) {
    if (w.k > rank) break; if (w.b[0] > c || w.b[2] < a || w.b[1] > d || w.b[3] < b) continue;
    for (const v of w.xy) { p.moveTo(v[0], v[1]); for (let i = 2; i < v.length; i += 2) p.lineTo(v[i], v[i + 1]); if (k === "l") p.closePath(); }
  }
  WPATH.set(key, p); if (WPATH.size > 24) WPATH.delete(WPATH.keys().next().value); return p;
}
function waterFill(g, dpp, lonL, lonR, latB, latT, tf) {
  if (!waterGet()) return;
  const lk = waterRank("lakes", dpp), rk = waterRank("rivers", dpp); if (lk < 0) return;
  for (const shift of [-360, 0, 360]) {
    const box = [Math.max(-180, lonL - shift), latB, Math.min(180, lonR - shift), latT]; if (box[2] <= box[0]) continue;
    g.save(); g.fillStyle = g.strokeStyle = css("--sea"); g.lineJoin = g.lineCap = "round"; tf(shift);
    const M = g.getTransform(), px = Math.hypot(M.c, M.d) * dpp; g.fill(waterPath("l", lk, box), "evenodd");
    if (rk >= 0) { const p = new Path2D(); p.addPath(waterPath("r", rk, box), M); g.setTransform(1, 0, 0, 1, 0, 0); g.lineWidth = px * Math.min(2, Math.max(1, 1.2 * Math.pow(0.05 / dpp, 0.25))); g.stroke(p); }   // a line as wide everywhere, however the map is stretched
    g.restore();
  }
}
// ---------- terrain: ground height shaded on the flat map, its heights stretched upwards (tools/terrain.py, geo/terrain/)
// Level 1 is 0.2 degree cells in 90 degree tiles, level 2 is 0.025 degrees in 10 degree tiles, drawn below TDPP
// degrees per screen point once every tile in view is here. Each tile is shaded once per stretch and colour scheme
// into a small picture (a pixel per cell) that is drawn smoothed, so a pan or zoom only draws pictures.
const TDPP = 0.05, TEX = [5, 10, 20, 40];  // stretch steps (S.texag), as at level 2; coarser cells are stretched more to look alike
let TIX;                                   // the tile list (undefined: not asked, null: loading, false: none)
const TT = new Map();                      // "level/lon_lat" -> { h, n, d, lo, la } once here, { at } while loading or after a failure
const TMAX = () => WIDE.matches ? 110 : 40;   // fine tiles in one view: a 4K screen shows over twice as many as a phone just past TDPP
const texag = () => TEX[S.texag != null ? S.texag : 1];
function terrIx() {
  if (TIX !== undefined) return TIX;
  TIX = null;
  fetch("geo/terrain/index.json").then(r => r.ok ? r.json() : null).then(j => {
    if (!j || !Array.isArray(j.levels)) throw 0;
    j.by = {}; for (const L of j.levels) { L.set = new Set(L.t); j.by[L.lv] = L; }
    TIX = j; mapSoon();
  }).catch(() => { TIX = false; setTimeout(() => { TIX = undefined; }, 30000); });
  return null;
}
// Heights in metres, (n + 2) x (n + 2), north row first (tools/terrain.py encode: row differences, zigzag, byte planes).
async function terrDecode(buf, n, q) {
  let b = new Uint8Array(buf);
  if (b[0] === 0x1f && b[1] === 0x8b) b = new Uint8Array(await new Response(new Blob([b]).stream().pipeThrough(new DecompressionStream("gzip"))).arrayBuffer());
  const m = n + 2, N = m * m, h = new Int16Array(N); if (b.length < 2 * N) throw 0;   // whole metres: half the memory of floats
  for (let y = 0; y < m; y++) { let v = 0; for (let x = 0, i = y * m; x < m; x++, i++) { const z = (b[i] << 8) | b[N + i]; v += z & 1 ? -((z + 1) >> 1) : z >> 1; h[i] = Math.round(v * q); } }
  return h;
}
function terrTile(L, key, ask) {
  const id = L.lv + "/" + key, t = TT.get(id); if (t && t.h) { TT.delete(id); TT.set(id, t); return t; }
  if (!ask || (t && Date.now() - t.at < 30000)) return null;
  TT.set(id, { at: Date.now() });
  fetch(`geo/terrain/${id}.bin?v=${TIX.id}`, { signal: AbortSignal.timeout(20000) }).then(r => r.ok ? r.arrayBuffer() : Promise.reject()).then(buf => terrDecode(buf, L.n, L.q)).then(h => {
    const [lo, la] = key.split("_").map(Number);
    TT.set(id, { h, n: L.n, d: L.d, lo, la, lv: L.lv });
    const most = TMAX() * 1.6; if (TT.size > most) for (const [k, v] of TT) { if (TT.size <= most - 8) break; if (v.h) TT.delete(k); }   // always more than one view asks for, or they push each other out and are fetched for ever
    TGEN++; mapSoon(); v3Soon(); xsSoon(); if (SHEET === "air") drawAirportsSoon();
  }).catch(() => { TT.set(id, { at: Date.now(), bad: true }); mapSoon(); v3Soon(); if (!TBAD) TBAD = setTimeout(() => { TBAD = 0; mapSoon(); v3Soon(); if (SHEET === "air") drawAirportsSoon(); }, 31000); });
  return null;
}
// Finer ground round an airport, for the Airports sheet (tools/airport_terrain.py): a square of metres, geo/airports/<code>.bin
let ATX, ATP = null; const AT = new Map();
const apTerrIx = () => ATP || (ATP = fetch("geo/airports/index.json").then(r => r.ok ? r.json() : null).then(j => { if (!j || !Array.isArray(j.t)) return null; j.set = new Set(j.t); ATX = j; drawAirportsSoon(); return j; }).catch(() => { setTimeout(() => { ATP = null; }, 30000); return null; }));
function apTerr(code) {
  apTerrIx(); if (!ATX || !ATX.set.has(code)) return null;
  const t = AT.get(code); if (t) return t.h ? t : null;
  AT.set(code, {});
  fetch(`geo/airports/${code}.bin?v=${ATX.id}`).then(r => r.ok ? r.arrayBuffer() : Promise.reject()).then(b => terrDecode(b, ATX.n, ATX.q)).then(h => {
    for (const k of AT.keys()) if (AT.size > 4 && k !== code) AT.delete(k);
    AT.set(code, { h, n: ATX.n, m: ATX.r, d: 2 * ATX.r / 111320 }); drawAirportsSoon();
  }).catch(() => { setTimeout(() => AT.delete(code), 30000); });
  return null;
}
let TGEN = 0, XSQ = 0, TBAD = 0;                     // TGEN: bumped when a terrain tile arrives
const xsSoon = () => { if (!XSQ && D) XSQ = requestAnimationFrame(() => { XSQ = 0; if (D) sectionIfSeen(current()); }); };
// Ground height (m) from the tiles that are here, the fine level first; null if none is here yet. With ask, the
// fine tile is fetched (and the coarse one, while nothing is here). A place in no listed tile is sea: 0.
function terrAt(lat, lon, ask, lvs = [2, 1]) {
  const ix = terrIx(); if (!ix) return null;
  lon = ((lon + 180) % 360 + 360) % 360 - 180;
  for (const lv of lvs) {
    const L = ix.by[lv]; if (!L) continue;
    const lo = Math.floor((lon + 180) / L.d) * L.d - 180, la = Math.floor((lat + 90) / L.d) * L.d - 90, key = lo + "_" + la;
    if (!L.set.has(key)) return 0;
    const t = terrTile(L, key, ask); if (!t) continue;
    const m = t.n + 2, c = t.d / t.n, x = Math.max(0, Math.min(m - 1.001, 0.5 + (lon - lo) / c)), y = Math.max(0, Math.min(m - 1.001, 0.5 + (la + t.d - lat) / c));
    const x0 = Math.floor(x), y0 = Math.floor(y), fx = x - x0, fy = y - y0, i = y0 * m + x0, h = t.h;
    return (h[i] * (1 - fx) + h[i + 1] * fx) * (1 - fy) + (h[i + m] * (1 - fx) + h[i + m + 1] * fx) * fy;
  }
  return null;
}
function terrKeys(L, a, b, c, e) {         // the tiles of a level with land in longitudes a..b (within ±180), latitudes c..e
  const d = L.d, out = [];
  for (let lo = Math.floor((a + 180) / d) * d - 180; lo < b; lo += d) for (let la = Math.floor((c + 90) / d) * d - 90; la < e; la += d) {
    const k = lo + "_" + la; if (L.set.has(k)) out.push(k);
    if (out.length > TMAX()) return null;
  }
  return out;
}
// The shaded picture of a tile: light from the north-west, shadows and lit slopes on a faint tint that deepens with height.
function terrShade(t) {
  const dark = darkNow(), E = texag() * Math.sqrt(t.d / t.n / 0.025), sig = E + (dark ? "d" : "l");
  if (t.img && t.sig === sig) return t.img;
  const m = t.n + 2, h = t.h, cell = t.d / t.n * 111320, cv = t.img || document.createElement("canvas");
  cv.width = m; cv.height = m;
  const g = cv.getContext("2d"), im = g.createImageData(m, m), px = new Uint32Array(im.data.buffer);
  const az = 315 * rad, alt = 45 * rad, lx = Math.cos(alt) * Math.sin(az), ly = Math.cos(alt) * Math.cos(az), lz = Math.sin(alt);
  const sh = dark ? [0, 0, 0] : [40, 44, 60], hl = dark ? [255, 250, 235] : [255, 255, 255], tn = dark ? [205, 175, 120] : [120, 85, 40];
  const aS = dark ? 0.75 : 0.6, aH = dark ? 0.3 : 0.55, aT = dark ? 0.22 : 0.2;
  for (let y = 0; y < m; y++) {
    const lat = t.m ? 0 : t.la + t.d - (y - 0.5) / t.n * t.d, dx = 2 * cell * Math.max(0.05, Math.cos(lat * rad)), dy = 2 * cell;
    const yu = Math.max(0, y - 1) * m, yd = Math.min(m - 1, y + 1) * m;
    for (let x = 0; x < m; x++) {
      const i = y * m + x, v = h[i];
      const xl = Math.max(0, x - 1), xr = Math.min(m - 1, x + 1);
      if (v <= 0 && h[y * m + xl] <= 0 && h[y * m + xr] <= 0 && h[yu + x] <= 0 && h[yd + x] <= 0) { px[i] = 0; continue; }
      const gx = (h[y * m + xr] - h[y * m + xl]) / dx * E, gy = (h[yu + x] - h[yd + x]) / dy * E;   // east and north slopes
      const s = (-gx * lx - gy * ly + lz) / Math.sqrt(gx * gx + gy * gy + 1) - lz;
      // the tint first, then the shading over it
      let a1 = Math.min(1, v / 5000) * aT, r = tn[0], gg = tn[1], bb = tn[2];
      const a2 = s < 0 ? Math.min(1, -s * 1.6) * aS : Math.min(1, s * 2.2) * aH, c = s < 0 ? sh : hl;
      const a = a2 + a1 * (1 - a2); if (a < 0.004) { px[i] = 0; continue; }
      r = (c[0] * a2 + r * a1 * (1 - a2)) / a; gg = (c[1] * a2 + gg * a1 * (1 - a2)) / a; bb = (c[2] * a2 + bb * a1 * (1 - a2)) / a;
      px[i] = (Math.round(a * 255) << 24) | (Math.round(bb) << 16) | (Math.round(gg) << 8) | Math.round(r);
    }
  }
  g.putImageData(im, 0, 0); t.img = cv; t.sig = sig; t.px = GG.failed ? px : null;   // the pixels too, for the globe without WebGL (it samples them)
  return cv;
}
// Which tiles draw the terrain in longitudes lonL..lonR (may run past ±180) and latitudes latB..latT at dpp degrees per screen point, for
// one of the views (who). The whole view has one level: the fine tiles only once all of them are here, the coarse level until then. Each used
// to be drawn as it came, and either side of the 180th meridian chose for itself, so on a big screen some squares stayed sharp and
// others blurred (Ryan, 30 Dec). Once sharp, a view that is moved stays so, with the coarse level under the tiles still on their way: switching
// the whole view back and forth made the terrain jump while panning. sig: changes when what is drawn does.
const TVIEW = {};
function terrWant(who, dpp, lonL, lonR, latB, latT) {
  const ix = terrIx(); if (!ix) return { sig: "", by: [], fine: false };
  const L1 = ix.by[1], L2 = ix.by[2], c = Math.max(-90, latB), e = Math.min(90, latT), v = TVIEW[who] || (TVIEW[who] = { on: false });
  const box = [-360, 0, 360].map(sh => [sh, Math.max(-180, lonL - sh), Math.min(180, lonR - sh)]).filter(x => x[2] > x[1]);
  let keys = L2 && dpp < TDPP ? box.map(x => terrKeys(L2, x[1], x[2], c, e)) : null, n = 0, got = 0, wait = 0;
  if (keys && (keys.some(k => !k) || (n = keys.reduce((m, k) => m + k.length, 0)) > TMAX())) keys = null;
  if (keys) for (const k of keys.flat()) if (terrTile(L2, k, true)) got++; else if (!(TT.get(L2.lv + "/" + k) || {}).bad) wait++;
  const on = v.on = !!keys && (!wait || (v.on && got * 2 >= n)), ids = [];
  const by = box.map(([shift, a, b], i) => {
    const fine = on ? keys[i].map(k => terrTile(L2, k, true)).filter(Boolean) : [];
    const coarse = L1 && (!on || fine.length < keys[i].length) ? (terrKeys(L1, a, b, c, e) || []).map(k => terrTile(L1, k, true)).filter(Boolean) : [];
    for (const t of fine.concat(coarse)) ids.push(t.lv + "/" + t.lo + "_" + t.la);
    return { shift, a, b, fine, coarse };
  });
  return { sig: ids.join(), by, fine: on };
}
// Draws it; tf(shift) sets the canvas transform (degrees to pixels, y up) for the copy of the world shifted by shift.
function terrFill(who, g, dpp, lonL, lonR, latB, latT, tf) {
  const c = Math.max(-90, latB), e = Math.min(90, latT);
  for (const { shift, a, b, fine, coarse } of terrWant(who, dpp, lonL, lonR, latB, latT).by) {
    if (!fine.length && !coarse.length) continue;
    const put = t => {                     // rows run north first, so the picture is turned the right way up here
      const img = terrShade(t); g.save(); g.translate(t.lo, t.la + t.d); g.scale(1, -1);
      g.drawImage(img, 1, 1, t.n, t.n, 0, 0, t.d, t.d); g.restore();
    };
    g.save(); tf(shift); g.imageSmoothingEnabled = true; g.imageSmoothingQuality = "high";
    if (coarse.length) {
      g.save();
      if (fine.length) { const cl = new Path2D(); cl.rect(a - 1, c - 1, b - a + 2, e - c + 2); for (const t of fine) cl.rect(t.lo, t.la, t.d, t.d); g.clip(cl, "evenodd"); }
      coarse.forEach(put); g.restore();
    }
    fine.forEach(put);
    g.restore();
  }
}
// Land, terrain and water of the flat map on a laptop or a big screen: a picture of the view and a fifth round it, moved with the map and drawn
// again only when the view leaves it, the zoom has gone a third or come to rest, or what is on it changes. Drawing them for each picture
// was two thirds of the time a drag took at 4K. lonW, latN: the place at the top left corner of the screen; s: points a degree.
const FG = { b: null, cv: null, s: 0, at: 0, timer: 0 };
function flatGround(g, W, H, s, k0, lonW, latN, dpr) {
  const now = performance.now(), look = [css("--land"), css("--sea"), darkNow(), ov("terrain") && texag(), !!land, !!waterGet()].join("|");
  const area = B => [1 / B.s, B.lon, B.lon + B.w / (B.k0 * B.s), B.lat - B.h / B.s, B.lat], seen = B => (ov("terrain") ? terrWant("map", ...area(B)).sig : "") + "|" + LANDGEN;
  if (FG.s !== s) { FG.s = s; FG.at = now; }
  let B = FG.b, f = 1, x = 0, y = 0, later = false;
  const put = () => { f = s / B.s; x = (B.lon - lonW + 360 * Math.round((lonW - B.lon) / 360)) * k0 * s; y = (latN - B.lat) * s; };
  if (B) {
    put(); const e = 0.5, sig = seen(B);
    if (B.k0 !== k0 || B.dpr !== dpr || B.look !== look || x > e || y > e || x + B.w * f < W - e || y + B.h * f < H - e || f < 0.75 || f > 1.33) B = null;
    else if (f !== 1 || sig !== B.sig) { if (now - (f !== 1 ? FG.at : B.made) > 160) B = null; else later = true; }
  }
  if (!B) {
    const w = Math.ceil(W * 1.4 * dpr), h = Math.ceil(H * 1.4 * dpr), cv = FG.cv || (FG.cv = document.createElement("canvas")); if (cv.width !== w || cv.height !== h) { cv.width = w; cv.height = h; }
    B = FG.b = { s, k0, dpr, look, w: w / dpr, h: h / dpr, lon: lonW - W * 0.2 / (k0 * s), lat: latN + H * 0.2 / s, made: now };
    const c = cv.getContext("2d"), a = area(B), tf = shift => c.transform(k0 * s, 0, 0, -s, (shift - B.lon) * k0 * s, B.lat * s); c.setTransform(1, 0, 0, 1, 0, 0); c.clearRect(0, 0, w, h); c.setTransform(dpr, 0, 0, dpr, 0, 0);
    c.fillStyle = css("--land"); landFill(c, ...a, tf); if (ov("terrain")) terrFill("map", c, ...a, tf); waterFill(c, ...a, tf);
    B.sig = seen(B); put();
  }
  if (f === 1) { x = Math.round(x * dpr) / dpr; y = Math.round(y * dpr) / dpr; }   // on whole pixels, or it would blur as it moves
  g.imageSmoothingEnabled = true; g.drawImage(FG.cv, x, y, B.w * f, B.h * f);
  if (later && !FG.timer) FG.timer = setTimeout(() => { FG.timer = 0; mapSoon(); }, 180);
}
// The tiles the globe samples terrain from, as a grid by tile (null where there is no land or it isn't here yet):
// the fine level once zoomed in and every tile in view is here, else the coarse one. rho: radians the screen reaches.
function terrGrid(dpp, glat, glon, rho) {
  const ix = terrIx(); if (!ix) return null;
  const L1 = ix.by[1], L2 = ix.by[2], rd = rho / rad, c = Math.max(-90, glat - rd), e = Math.min(90, glat + rd);
  const wide = c <= -89 || e >= 89 || rd > 60, dl = wide ? 180 : Math.min(180, rd / Math.max(0.05, Math.cos(Math.max(Math.abs(c), Math.abs(e)) * rad)));
  const pick = (L, keys) => { const nx = 360 / L.d, g = new Array(nx * (180 / L.d)).fill(null); let any = false;
    const T = keys.map(k => terrTile(L, k, true)); if (T.includes(null)) return null;   // asked for all at once
    for (const t of T) { const { lo, la } = t; g[((la + 90) / L.d) * nx + (lo + 180) / L.d] = t; any = true; }
    return { L, nx, g, any }; };
  const keysIn = L => { if (dl >= 180) return terrKeys(L, -180, 180, c, e); const a = glon - dl, b = glon + dl, out = [];
    for (const [x, y] of [[a, b], [a + 360, b + 360], [a - 360, b - 360]]) { const lo = Math.max(-180, x), hi = Math.min(180, y); if (hi <= lo) continue; const k = terrKeys(L, lo, hi, c, e); if (!k) return null; out.push(...k); if (out.length > TMAX()) return null; }
    return out; };
  if (L2 && dpp < TDPP) { const k = keysIn(L2); if (k) { const G = pick(L2, k); if (G) return G; } }
  if (!L1) return null;
  const nx = 360 / L1.d, g = new Array(nx * (180 / L1.d)).fill(null);   // the coarse level: whatever is here
  for (const k of L1.t) { const t = terrTile(L1, k, true); if (!t) continue; const [lo, la] = k.split("_").map(Number); g[((la + 90) / L1.d) * nx + (lo + 180) / L1.d] = t; }
  return { L: L1, nx, g };
}
// ---------- tap the map: what is going on at that spot, at the slider's altitude and time
let PICK = null;                           // { lat, lon } tapped, or null
const pickMark = (g, x, y) => { if (PICK.sig) { g.save(); g.beginPath(); g.arc(x, y, 13, 0, 7); g.lineWidth = 4.5; g.strokeStyle = css("--card"); g.stroke(); g.lineWidth = 2.5; g.strokeStyle = css("--ink"); g.stroke(); g.restore(); return; } g.save(); g.lineWidth = 4; g.strokeStyle = "#fff"; g.beginPath(); g.arc(x, y, 9, 0, 7); g.stroke(); g.lineWidth = 2; g.strokeStyle = css("--ink"); g.stroke(); g.beginPath(); g.arc(x, y, 2, 0, 7); g.fillStyle = css("--ink"); g.fill(); g.restore(); };
// Position > On map: the next tap on the map is where you are. It holds as long as its notice stands.
const hereAsking = () => !$("updMsg").hidden && !!$("updMsg").querySelector(".ask");
function hereAsk() {
  if (!D || D.none) return; PICK = null; openSheet(""); if (!$("ovMenu").hidden) $("ovBtn").click(); if (viewNow() === "3d") document.querySelector('[data-view="flat"]').click();
  updSay("Tap where you are"); clearTimeout(updHide); const m = $("updMsg"); m.querySelector("use").setAttribute("href", "#i-pin"); m.firstChild.classList.add("ask"); mapSoon();
}
function pickAt(cx0, cy0) {
  const b = $("map").getBoundingClientRect(), x = cx0 - b.left, y = cy0 - b.top; let la, lo;
  const ask = hereAsking();
  if (!ask) { let best = null, bd = 16; for (const [hx, hy, e] of MV.hxy || []) { const d = Math.hypot(hx - x, hy - y); if (d < bd) { bd = d; best = e; } }
    if (best) { PICK = { lat: best.lat, lon: best.lon, here: best.ts }; mapSoon(); return; }   // an entered position: its card
    bd = 24; for (const [hx, hy, sg] of MV.sxy || []) { const d = Math.hypot(hx - x, hy - y); if (d < bd) { bd = d; best = sg; } }
    if (best) { PICK = { lat: best._c[0], lon: best._c[1], sig: sigKey(best) }; mapSoon(); return; } }   // a warning's icon: what it says
  if (S.globe) {
    const G = MV.ginv; if (!G) return;
    const X = (x - G.cx) / G.r, Y = -(y - G.cy) / G.r, q = X * X + Y * Y;
    if (q > 1) { if (!ask) { PICK = null; mapSoon(); } return; }   // off the globe: close the card
    [la, lo] = gPlace(G.A, X, Y, Math.sqrt(1 - q));
  } else { const M = MV.inv; if (!M) return; lo = M.lo0 + (x - M.ox) / (M.k0 * M.s); la = M.la1 - (y - M.oy) / M.s; }
  const p = { lat: Math.max(-89.9, Math.min(89.9, la)), lon: ((lo % 360) + 540) % 360 - 180 };
  if (ask) { const back = hereBack(); $("updMsg").hidden = true; setHere(p.lat, p.lon, "map tap"); updUndo("Position set.", back); return; }
  PICK = p; if (!S.globe) p.x = lo; mapSoon();   // x: which of the map's copies of the world was tapped
}
// On a phone the card stands at the foot of the map with the notices, always the same place and width (1 Jan 2027, Ryan: beside the
// spot it was somewhere else each time); a spot it would cover is moved up clear of it.
// On a laptop it stands beside its spot and goes with it: over it where there is room, else under it or to a side, clear of the
// map's buttons and notices. With the spot off the screen or behind the globe it is away until the spot is back.
function pickPlace(box, W, H) {
  const wide = WIDE.matches, home = $(wide ? "stage" : "pops"); if (box.parentNode !== home) { home.append(box); box._p = box._t = null; box.style.cssText = ""; }
  if (!wide) {
    setProp(box, "hidden", false); const first = box._p !== PICK; if (first) { box._p = PICK; box._h = 0; box.style.minHeight = ""; }
    const h = box.offsetHeight; if (h > box._h) { box._h = h; box.style.minHeight = h + "px"; }   // as the sliders change its words it may grow, or its edge would twitch
    const p = MV.pxy; if (!first || !p) return;
    const s = $("stage").getBoundingClientRect(), q = box.getBoundingClientRect(), up = p[1] + 24 - (q.top - s.top); if (up <= 0 || p[0] > q.right - s.left + 14) return;
    requestAnimationFrame(() => { if (PICK !== box._p) return; if (S.globe) { const a = MV.glat, b = gLift(PICK, up); MV.follow = false; moFly(CAMS.map, e => { MV.glat = a + (b - a) * e; mapSoon(); }); return; }
      let was = 0; moFly(CAMS.map, e => { CAMS.map.move(0, (was - e) * up); was = e; }); }); return;
  }
  const p = MV.pxy; if (!p || p[0] < 0 || p[0] > W || p[1] < 0 || p[1] > H) { setProp(box, "hidden", true); return; }
  setProp(box, "hidden", false); if (box._p !== PICK) { box._p = PICK; box._w = 0; box.style.minWidth = ""; }
  const w = box.offsetWidth, h = box.offsetHeight, o = $("stage").getBoundingClientRect(), G = 20, [x, y] = p;
  if (w > box._w) { box._w = w; box.style.minWidth = w + "px"; }   // as the sliders change its words it may grow, or its edges would twitch
  const B = [[x - 15, y - 15, x + 15, y + 15, 9e3]], xs = [x - w / 2, x + G, x - G - w], ys = [y - G - h, y + G, y - h / 2];
  for (const e of document.querySelectorAll("#stage>.ctl,#ovMenu,#pops>*")) { const q = e.getBoundingClientRect(); if (!q.width) continue;
    const b = [q.left - o.left - 6, q.top - o.top - 6, q.right - o.left + 6, q.bottom - o.top + 6, 1e3]; B.push(b); xs.push(b[0] - w, b[2]); ys.push(b[1] - h, b[3]); }
  let best = 1e9, bx = 0, by = 0;
  for (const X0 of xs) for (const Y0 of ys) {
    const X = Math.max(12, Math.min(W - 12 - w, X0)), Y = Math.max(8, Math.min(H - 8 - h, Y0));
    let c = Math.hypot(Math.max(0, X - x, x - X - w), Math.max(0, Y - y, y - Y - h)) + 0.2 * Math.abs(X + w / 2 - x) + (Y + h <= y ? 0 : Y >= y ? 24 : 30);
    for (const b of B) if (X < b[2] && X + w > b[0] && Y < b[3] && Y + h > b[1]) c += b[4];
    if (c < best) { best = c; bx = X; by = Y; }
  }
  const t = `translate(${Math.round(bx)}px,${Math.round(by)}px)`; if (box._t !== t) box.style.transform = box._t = t;
}
function showPick(st, when, W, H) {
  const box = $("pickBox"), body = $("pickBody"); if (!PICK || !D) { box.hidden = true; return; }
  setProp($("pickDel"), "hidden", PICK.here == null);
  const put = (col, head, lines) => {      // a line in bold with its colour, and at most two under it (31 Dec, Ryan: less verbose)
    const k = [col, head, ...lines].join("\n");
    if (body.dataset.k !== k) {             // written only when it says something else: this runs on every picture
      body.dataset.k = k; const h = document.createElement("b"), sw = document.createElement("i"); body.textContent = "";
      if (col) { sw.style.background = col; h.append(sw); } h.append(head); body.append(h); body.className = col ? "sw" : "";
      for (const t of lines) { const e = document.createElement("div"); e.textContent = t; body.append(e); }
    }
    body.dataset.at = [PICK.lat.toFixed(1), PICK.lon.toFixed(1)]; pickPlace(box, W, H);
  };
  if (PICK.here != null && !D.none) {      // an entered position: when, how far into the flight, how
    const e = hereList().find(z => z.ts === PICK.here); if (!e) { PICK = null; box.hidden = true; return; }
    put("", clock(e.ts) + " · " + fromNow(e.ts), [`+${span(e.t)} · ${HERE_HOW[e.how] || e.how}`]); return;
  }
  const kft = (a, b) => (a ? Math.round(a / 10) + "\u2013" : "up to ") + Math.round(b / 10) + "k ft";   // heights in hundreds of feet
  if (PICK.sig) {                          // a warning's icon: its kind, heights, how long, where it goes and when you are in it
    const s = sigLive(when).find(z => sigKey(z) === PICK.sig); if (!s || !ov("warn")) { PICK = null; box.hidden = true; return; }
    const t = [s.top == null ? "" : kft((s.base || 0) / 100, s.top / 100), (s.from * 1000 > when ? clock(s.from * 1000) + "\u2013" : "until ") + clock(s.to * 1000)].filter(Boolean).join(", "), w = D.none ? null : warnsAhead(st).find(h => sigKey(h.s) === PICK.sig);
    const go = Number(s.spd) > 0 && /^[NESW]{1,3}$/.test(s.dir || "") ? `Moving ${s.dir}, ${Number(s.spd)} kt` : "", on = !w ? "" : st.t >= 0 && w.t0 <= st.tc ? "You are in it" : "On your route " + rel(st, w.t0);
    put(HAZ[s.hazard][1], sigKind(s), [t[0].toUpperCase() + t.slice(1), [on, on && go ? go.toLowerCase() : go].filter(Boolean).join(", ")].filter(Boolean)); return;
  }
  const { lat, lon } = PICK, lay = R && R.world && LAYER ? LAYER : null, k = layerLevel(st), minute = Math.round(when / 60000) * 60000, LL = D.levels_fl;
  const uf = lay && usualOn() && when > Date.parse(lastMap().utc) && UCH.get(WX.times[WX.times.length - 1].file);
  if (uf) {                                // too far off for a forecast: how often it is bumpy there
    const c = usualAt(uf, lat, lon), n = USUAL.fl.length, [a, b, w] = bracket(USUAL.fl, k), [l, m] = [0, n].map(o => c[o + a] * (1 - w) + c[o + b] * w), hc = Math.abs(lat) > USUAL.la || k < USUAL.fl[0] ? -1 : m >= USUAL.moderate ? 2 : l >= USUAL.light ? 1 : 0;
    const often = x => x >= 10 ? `${Math.round(x / 10)} day${Math.round(x / 10) === 1 ? "" : "s"} in 10` : x >= 1 ? `1 day in ${Math.round(100 / x)}` : "hardly ever";
    put(hc >= 0 ? catColor(hc) : css("--na"), hc < 0 ? "No data here" : ["Usually smooth", "Light at times", "Moderate at times"][hc], hc < 0 ? [] : ["Moderate " + often(m), "Light " + often(Math.max(0, l - m))]); return;
  }
  let head = "No forecast here", hc = -1; const lines = [];   // by how much they matter: warning, storm, rough heights, cloud, ground, pilots, jet
  if (lay) {
    const y = Math.floor((lat - lay.la0) / lay.step), x = Math.min(lay.nx - 1, Math.floor((((lon - lay.lo0) % 360) + 360) % 360 / lay.step));
    const [t0, t1, wt] = bracket(lay.T, minute), A = lay.tl[t0], B = lay.tl[t1], calm = CALM * 100, Q = layPair(lay, minute, LL[LL.length - 1]), m = new Float64Array(12);
    if ((A || B) && y >= 0 && y < lay.ny) {
      const i = lay.rowOff[y] + lay.cols[x], px = (T, j) => { if (!T) return 0; const v = T[j * lay.plane + i]; return v === lay.nd ? 0 : v; };
      const at = j => { layPlace(lay, Q, x, y, m, Q.sh * flowShare(LL[j])); return betweenMaps(layRead(Q.A, j * lay.plane, m, 0, calm), layRead(Q.B, j * lay.plane, m, 6, calm), Q.wt) / 100; }, [j0, j1, wj] = bracket(LL, k);
      hc = cat(at(j0) * (1 - wj) + at(j1) * wj); head = SAYS[hc];
      const rough = LL.map((fl, j) => [fl, cat(at(j))]).filter(z => z[1] > 0), worst = Math.max(0, ...rough.map(z => z[1]));
      if (rough.length) lines[2] = (worst > 1 ? "Up to " + CATS[worst].toLowerCase() : "Light") + ", " + (rough.length === 1 ? feet(rough[0][0]) : `${Math.round(rough[0][0] / 10)}\u2013${Math.round(rough[rough.length - 1][0] / 10)}k ft`);
      // how sure: the forecast before this one (NOAA's run 6 h older), and anything rough close by
      const kn = wt < 0.5 ? t0 : t1, Tn = wt < 0.5 ? A : B, jn = wj < 0.5 ? j0 : j1, T3 = D.thresholds;
      const prevOk = Tn && lay.pp && lay.prev[kn] && Tn.length >= (lay.pp + LL.length) * lay.plane;
      if (prevOk) layPlace(lay, Q, x, y, m, Q.sh * flowShare(LL[jn]));
      const q = prevOk ? Tn[(lay.pp + jn) * lay.plane + layNear(m, wt < 0.5 ? 0 : 6)] : 0, qc = q ? q - 1 : hc;
      const rc = v => v >= T3.severe * 100 ? 3 : v >= T3.moderate * 100 ? 2 : v >= T3.light * 100 ? 1 : 0;
      let near = 0;
      for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) {
        const yy = y + dy, xx = (x + dx + lay.nx) % lay.nx; if (yy < 0 || yy >= lay.ny) continue;
        const n = lay.rowOff[yy] + lay.cols[xx];
        for (const Tt of [Q.A, Q.B]) if (Tt) for (const j of [j0, j1]) { const v = Tt[j * lay.plane + n]; if (v !== lay.nd) near = Math.max(near, rc(v)); }
      }
      const est = D.est_below_fl && LL[jn] < D.est_below_fl;   // below the official maps: WTD's estimate from GFS
      // said beside the category in two words; a smooth spot with rough air close by or in the forecast before is "maybe" that
      const maybe = hc === 0 ? Math.max(near, prevOk ? qc : 0) : 0;
      if (hc > 0) head += minute > lay.T[lay.T.length - 1] || est || (prevOk && qc < hc) ? ", less sure" : prevOk && hc !== 2 ? ", likely" : "";
      else if (maybe) head += `, maybe ${CATS[maybe].toLowerCase()}`;
      else if (hc === 0 && !rough.length) head += " at every height";
      const S2 = wt < 0.5 ? A : B; if (S2 && S2.length >= (LL.length + 1) * lay.plane && px(S2, LL.length) > 0 && !(satShare(when) >= .5 && satSees(lat, lon))) lines[1] = "Storm cloud";
      const WL = WX && WX.wx_planes && WX.wx_levels_fl;   // cloud and icing at the nearest wx level, the weather at the ground
      if (WL && S2 && S2.length >= (WX.wx_planes + WL.length + 1) * lay.plane) {
        let jw = 0; for (let n = 1; n < WL.length; n++) if (Math.abs(WL[n] - k) < Math.abs(WL[jw] - k)) jw = n;
        const c = k <= WL[WL.length - 1] + 20 ? px(S2, WX.wx_planes + jw) : 0, gd = px(S2, WX.wx_planes + WL.length);
        if (c) lines[3] = c === 2 ? "In cloud, icing" : "In cloud";
        if (gd > 0 && GND[gd]) lines[4] = `${GND[gd][0]} at the ground`;
      }
    }
  }
  { let best = null, bd = 80; for (const r of repLive(when)) { const d = gcKm({ lat: r[0], lon: r[1] }, PICK); if (d < bd) { bd = d; best = r; } }
    if (best) lines[5] = `Pilot: ${best[4] ? CATS[best[4]].toLowerCase() : "smooth"}${best[2] != null ? " at " + Math.round(best[2] / 10) + "k ft" : ""}, ${fromNow(best[3] * 1000)}`; }
  if (satOn(when)) {
    let tk = 0, nf = 0; for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) { const i = satIx(lat + dy * SAT.step, lon + dx * SAT.step); if (dx === 0 && dy === 0) tk = SAT.top[i]; }
    for (let k2 = 0; k2 < SAT.fl.length; k2 += 2) { const i = SAT.fl[k2], la = 90 - (Math.floor(i / SAT.w) + 0.5) * SAT.step, lo = -180 + (i % SAT.w + 0.5) * SAT.step; if (gcKm({ lat: la, lon: lo }, PICK) < 50) nf += SAT.fl[k2 + 1]; }
    if (tk || nf) lines[1] = tk ? `Storm top ${Math.round(tk + 150 - 273.15)} °C` + (nf ? ", lightning" : "") : "Lightning";
  }
  const jt = lay && ov("jet") && k >= JET_FL ? jetAt(lay, minute, k, lat, lon) : null;
  if (jt && jt.kt >= JET_KT) lines[6] = `Jet ${Math.round(jt.kt / 5) * 5} kt from ${["N", "NE", "E", "SE", "S", "SW", "W", "NW"][Math.round(jt.from / 45) % 8]}`;
  const ws = [...new Set(sigLive(when).filter(s => inRing(s.pts, lat, lon)).map(s => HAZ[s.hazard][0]))]; if (ws.length) lines[0] = "Warning: " + ws.join(", ").toLowerCase();   // more on its icon
  put(hc >= 0 ? catColor(hc) : css("--na"), head, lines.filter(Boolean).slice(0, 2));
}
// The place on the ground seen at X, Y, Z (shares of the radius along the screen's axes): [lat, lon].
const gPlace = (A, X, Y, Z) => { const q = [0, 1, 2].map(i => A.R[i] * X + A.U[i] * Y + A.V[i] * Z); return [Math.asin(Math.max(-1, Math.min(1, q[2]))) / rad, Math.atan2(q[1], q[0]) / rad]; };
function drawGlobe(g, W, H, st, o) {
  const P = D.none ? [] : flyPts(), live = !allTab() && ((st.t >= 0 && st.t <= st.dur) || o.ring);
  const tilt = g3(); MV.gR1 = Math.min(W - 16, H - 2 * MTOP - 12) / 2; MV.gW = W; MV.gH = H;
  if (tilt && (MV.glon == null || MV.gp == null)) { gShow(gFit3()); MV.gAll = true; }   // the whole flight, in flight too: round the aircraft, one end was off the screen
  if (MV.glon == null) { const c = live ? o.then : trackAt(st.dur / 2); MV.glon = c.lon; MV.glat = c.lat; }
  else if (MV.follow && live && tilt && o.ring) gKeep(o.then, MV.gR1 * (MV.gz || 1), W, H);
  else if (MV.follow && live && !(tilt && MV.gAll)) { MV.glon = o.then.lon; MV.glat = o.then.lat; }
  MV.lastMe = o.me;
  const r = MV.gR1 * (MV.gz || 1), A = gAxes(MV.glat, MV.glon, tilt ? MV.gp : 0), [AR, AU, AV] = [A.R, A.U, A.V];
  const cx = W / 2, cy = tilt ? gMid(r, MV.gp, H) + r * Math.sin(MV.gp) : H / 2 + MTOP, l0 = MV.glon * rad, sp0 = Math.sin(MV.glat * rad), cp0 = Math.cos(MV.glat * rad);
  MV.gR = r; MV.ginv = { cx, cy, r, l0, sp0, cp0, A };
  const pj = (la, lo) => {                 // [x, y, z]; z > 0 on the near side
    const p = la * rad, d = lo * rad, cp = Math.cos(p), z = Math.sin(p), x = cp * Math.cos(d), y = cp * Math.sin(d);
    return [cx + r * (AR[0] * x + AR[1] * y + AR[2] * z), cy - r * (AU[0] * x + AU[1] * y + AU[2] * z), AV[0] * x + AV[1] * y + AV[2] * z];
  };
  const line = pts => {                    // [lat, lon] points, lifted where they go round the back
    g.beginPath(); let on = false;
    for (const [la, lo] of pts) { const q = pj(la, lo); if (q[2] > 0) { on ? g.lineTo(q[0], q[1]) : g.moveTo(q[0], q[1]); on = true; } else on = false; }
    g.stroke();
  };
  g.clearRect(0, 0, W, H);
  const gReach = Math.hypot(W, H + 2 * MTOP) / 2 / r, see = tilt ? globeView(W, H, { cx, cy, r, A, tilt }) : null;
  g.save(); g.beginPath(); if (!tilt && gReach < 1) g.rect(0, 0, W, H); else g.arc(cx, cy, r, 0, 2 * Math.PI); g.fillStyle = css("--sea"); g.fill();
  if (!tilt) g.clip();                     // seen at an angle, what stands on the globe reaches past its edge
  const gRho = tilt ? see[4] : gReach >= 1 ? Math.PI / 2 : Math.asin(gReach);   // how far from the centre the screen reaches (radians)
  const layG = R && R.world && LAYER ? LAYER : null, lay = tilt ? null : layG, kL = layerLevel(st), snap = !tilt && !lay && snapFits(st, o.when) ? SNAP : null;
  // terrain and the layer as pictures: each screen pixel looked up through the projection
  // zoomed in on the graphics chip, only the cells in view (and a margin) are worked out when the time or level moves
  const gwin = lay && !GG.failed && gRho < 1.2 ? (() => { const rd = gRho / rad + 1, half = Math.abs(MV.glat) + rd >= 89 ? 180 : Math.asin(Math.min(1, Math.sin(rd * rad) / cp0)) / rad;
    let c0 = Math.floor((MV.glon - half - lay.lo0) / lay.step), c1 = Math.ceil((MV.glon + half - lay.lo0) / lay.step); const sh = Math.floor(c0 / lay.nx) * lay.nx; c0 -= sh; c1 -= sh;
    if (c1 - c0 >= lay.nx) { c0 = 0; c1 = lay.nx; } if (c1 > lay.nx) return null; return [c0, c1, Math.max(0, Math.floor((lay.la1 - MV.glat - rd) / lay.step)), Math.min(lay.ny, Math.ceil((lay.la1 - MV.glat + rd) / lay.step))]; })() : null;
  // zoomed in, the values are blended before they are coloured, finer than the cells, as on the flat map: sharp outlines
  const cw = lay ? lay.step * r * rad : 0, fine = gwin && cw >= FINE ? (() => {
    const [a, b, c, d] = gwin, fit = Math.sqrt(4e5 / ((b - a) * 1.5 * (d - c) * 1.5 + 60)), sub = Math.max(1, Math.pow(2, Math.floor(Math.log2(Math.max(1, Math.min(Math.max(2, cw / 2), fit)))))), F = LFINE;
    if (F.key === layerKey(lay, kL, o.when) + "|" + sub && a >= F.c0 && b <= F.c1 && c >= F.r0 && d <= F.r1) return F;
    const ew = (b - a) >> 2, eh = (d - c) >> 2; return layerFine(lay, kL, o.when, [a - ew, b + ew, c - eh, d + eh], sub); })() : null;
  const geo = lay || (snap && snap.meta.geo), src = fine ? fine.cv : lay ? (gwin ? layerImage(lay, kL, o.when, gwin) : layerImage(lay, kL, o.when) && LIMG.px) : snap ? snap.px : null;
  // on the graphics chip when it can: every screen pixel blends the four nearest cells, as the flat map does (the
  // first version took the nearest cell, so the globe looked blocky next to the flat map, 14 Dec), and turning only redraws
  const tall = tilt ? gTall(MV.gz || 1) : 0, LL = D.levels_fl, top = LL[LL.length - 1], hOf = fl => Math.max(0, fl) / top * tall;
  const glImg = globeGL(W, H, { cx, cy, r, A, tilt, geo, src, fine, un: fine ? fine.un.cv : lay ? LIMG.un.cv : null, gz: MV.gz || 1, key: fine ? "fine" + [fine.key, fine.c0, fine.c1, fine.r0, fine.r1] : lay ? LIMG.key + LIMG.win : snap ? "snap" + snapKey : "" });
  if (tilt && GG.failed) { g.restore(); renderSoon(); return drawGlobe(g, W, H, st, o); }   // no graphics chip: straight down
  const gW = !glImg && 1 / (r * rad) < LDPP[1] ? landWorld() : null;   // finer coastlines once zoomed in (whole polygons: see tools/geo.py)
  if (!glImg && (land || gW)) {            // without the graphics chip: land, cut where it goes round the back and closed along the rim
    g.fillStyle = css("--land"); g.beginPath();   // all of it as one shape: tiles meet without a seam
    const cl0 = Math.cos(l0), sl0 = Math.sin(l0), LV = gW ? gW.vecs : landVecs();   // sines and cosines of every coast point, worked out once
    const v3 = (a, i) => { const cp = a[i], sp = a[i + 1], cd = a[i + 2] * cl0 + a[i + 3] * sl0, sd = a[i + 3] * cl0 - a[i + 2] * sl0;
      return [cp * sd, cp0 * sp - sp0 * cp * cd, sp0 * sp + cp0 * cp * cd]; };
    const at = v => [cx + r * v[0], cy - r * v[1]], ang = v => Math.atan2(-v[1], v[0]), TAU = 2 * Math.PI;
    const edge = (a, b) => { if (a[2] > b[2]) { const c = a; a = b; b = c; }   // the same either way round, to the last bit: a coast that
      const t = a[2] / (a[2] - b[2]), x = a[0] + t * (b[0] - a[0]), y = a[1] + t * (b[1] - a[1]), n = Math.hypot(x, y) || 1; return [x / n, y / n, 0]; };   // goes out and back along a tile's edge must meet itself
    const vx = cp0 * cl0, vy = cp0 * sl0, vz = sp0;   // the view's centre on the sphere
    for (const poly of LV) {
      if (poly.cr != null && poly.cx * vx + poly.cy * vy + poly.cz * vz < Math.cos(Math.min(Math.PI, gRho + poly.cr))) continue;   // wholly off screen
      const whole = [], frags = [];        // rings wholly in view; pieces that enter and leave over the rim
      for (const ra of poly) {
        const V = [], np = ra.length >> 2, ch = ra.ch;
        for (let c = 0, q0 = 0; q0 < np; c++, q0 += 32) {
          const q1 = Math.min(np, q0 + 32);
          if (ch && gRho < 1.5) {              // zoomed in: a run in front of the rim but off screen needs only its ends (it stays off screen)
            const ang = Math.acos(Math.max(-1, Math.min(1, ch[4 * c] * vx + ch[4 * c + 1] * vy + ch[4 * c + 2] * vz))), cr = ch[4 * c + 3];
            if (ang + cr < Math.PI / 2 - 0.01 && ang - cr > gRho + 0.01) { V.push(v3(ra, q0 << 2)); if (q1 - 1 > q0) V.push(v3(ra, (q1 - 1) << 2)); continue; }
          }
          for (let q = q0; q < q1; q++) V.push(v3(ra, q << 2));
        }
        const n = V.length, s = V.findIndex(v => v[2] <= 0);
        if (s < 0) { whole.push(V); continue; }
        let cur = null;
        for (let k = 0; k < n; k++) {
          const a = V[(s + k) % n], b = V[(s + k + 1) % n];
          if (a[2] <= 0 && b[2] > 0) { const e = edge(a, b); cur = { pts: [e, b], ain: ang(e) }; }
          else if (a[2] > 0 && b[2] > 0) cur.pts.push(b);
          else if (a[2] > 0) { const x = edge(a, b); cur.pts.push(x); cur.aout = ang(x); frags.push(cur); cur = null; }
        }
      }
      if (!whole.length && !frags.length) continue;
      for (const V of whole) { V.forEach((v, i) => { const [x, y] = at(v); i ? g.lineTo(x, y) : g.moveTo(x, y); }); g.closePath(); }
      // Natural Earth rings run clockwise with the land on their right, so from where a
      // coast leaves the view, the land runs clockwise round the rim to the next coast coming in.
      const used = frags.map(() => false);
      for (let i0 = 0; i0 < frags.length; i0++) {
        if (used[i0]) continue;
        let f = i0, first = true;
        while (!used[f]) {
          used[f] = true;
          for (const v of frags[f].pts) { const [x, y] = at(v); first ? g.moveTo(x, y) : g.lineTo(x, y); first = false; }
          const e = frags[f].aout; let next = i0, gap = TAU;
          frags.forEach((h, j) => { if (used[j] && j !== i0) return; let d = ((h.ain - e) % TAU + TAU) % TAU; if (d > TAU - 1e-9) d = 0; if (d < gap) { gap = d; next = j; } });
          g.arc(cx, cy, r, e, e + gap); f = next;
        }
        g.closePath();
      }
    }
    g.fill("evenodd");
  }
  const TG = !glImg && ov("terrain") ? terrGrid(1 / (r * rad), MV.glat, MV.glon, gRho) : null;
  if (TG) for (const t of TG.g) if (t) terrShade(t);   // shaded once per stretch and colour scheme (kept on the tile)
  let laid = false;
  if (!glImg && ((geo && src && !src.getContext) || TG)) {
    // whole pixels: the map is often a fraction of a pixel wide (a 1080-pixel phone is 411.43 wide), and a
    // fractional row length put every pixel at a fractional place in the buffer, where it was dropped
    const x0 = Math.max(0, Math.floor(cx - r)), x1 = Math.min(Math.ceil(W), Math.ceil(cx + r)), y0 = Math.max(0, Math.floor(cy - r)), y1 = Math.min(Math.ceil(H), Math.ceil(cy + r));
    const nw = x1 - x0, nh = y1 - y0;
    if (nw > 0 && nh > 0) {
      const tw = Math.ceil(nw / 2), th = Math.ceil(nh / 2);   // the same moving or not: a coarser picture only while turning made the shading jump (the user saw "pixel shifts", 12 Dec)
      const mk = (B, bw, bh) => { if (B && B.w === bw && B.h === bh) return B; const c = document.createElement("canvas"); c.width = bw; c.height = bh; const x = c.getContext("2d"), im = x.createImageData(bw, bh); return { w: bw, h: bh, c, x, im, d: new Uint32Array(im.data.buffer) }; };
      const doL = !!(geo && src && !src.getContext), doT = !!TG;
      if (doL) { GBUF = mk(GBUF, tw, th); GBUF.d.fill(0); }
      if (doT) { TBUF = mk(TBUF, tw, th); TBUF.d.fill(0); }
      const d = doL ? GBUF.d : null, td = doT ? TBUF.d : null;
      const nx = doL ? geo.nx : 0, ny = doL ? geo.ny : 0, stp = doL ? geo.step : 1, la0 = doL ? geo.la0 : 0, lo0 = doL ? geo.lo0 : 0;
      const tg = doT ? TG.g : null, tnx = doT ? TG.nx : 0, tdd = doT ? TG.L.d : 1;
      const ux = lay && src === LIMG.px ? LIMG.ux : null;
      // one sample per two points each way, blended between the four nearest cells, as the chip does it: with the nearest cell alone it
      // was all blocks on a big screen, and four times the work (30 Dec)
      if (doL) for (let j = 0; j < th; j++) {
        const Y = -(y0 + 2 * j + 1 - cy) / r, Y2 = Y * Y; if (Y2 >= 1) continue;
        const a1 = cp0 * Y, a2 = sp0 * Y, la1 = la0 + ny * stp;
        for (let i = 0; i < tw; i++) {
          const X = (x0 + 2 * i + 1 - cx) / r, q = X * X + Y2; if (q >= 1) continue;
          const Z = Math.sqrt(1 - q), lat = Math.asin(a1 + sp0 * Z) / rad, fy = (la1 - lat) / stp - 0.5; if (fy < -0.5 || fy > ny - 0.5) continue;
          const lon = (l0 + Math.atan2(X, cp0 * Z - a2)) / rad; let fx = lon - lo0; fx = (fx - 360 * Math.floor(fx / 360)) / stp - 0.5;
          const ya = Math.floor(fy), xa = Math.floor(fx), ty = fy - ya, tx = fx - xa, ra = Math.max(0, ya) * nx, rb = Math.min(ny - 1, ya + 1) * nx, ca = xa < 0 ? nx - 1 : Math.min(nx - 1, xa), cb = xa + 1 >= nx ? 0 : xa + 1;
          const p00 = src[ra + ca], p01 = src[ra + cb], p10 = src[rb + ca], p11 = src[rb + cb]; if (!(p00 | p01 | p10 | p11)) continue;
          let v = p00;
          if (p00 !== p01 || p00 !== p10 || p00 !== p11) {
            const A00 = (p00 >>> 24) * (1 - tx) * (1 - ty), A01 = (p01 >>> 24) * tx * (1 - ty), A10 = (p10 >>> 24) * (1 - tx) * ty, A11 = (p11 >>> 24) * tx * ty, A = A00 + A01 + A10 + A11; if (A < 1) continue;
            v = ((A + 0.5) << 24) | (((p00 >>> 16 & 255) * A00 + (p01 >>> 16 & 255) * A01 + (p10 >>> 16 & 255) * A10 + (p11 >>> 16 & 255) * A11) / A) << 16 | (((p00 >>> 8 & 255) * A00 + (p01 >>> 8 & 255) * A01 + (p10 >>> 8 & 255) * A10 + (p11 >>> 8 & 255) * A11) / A) << 8 | ((p00 & 255) * A00 + (p01 & 255) * A01 + (p10 & 255) * A10 + (p11 & 255) * A11) / A;
          }
          if (ux && ux[(ty < 0.5 ? ra : rb) + (tx < 0.5 ? ca : cb)]) {   // less sure: the stripes, as the chip draws them, twice as far apart
            const w = 2 * Math.PI * r * Math.cos(lat * rad) / Math.SQRT2, m = Math.pow(2, Math.floor(Math.log2(Math.max(1, w / 11.4)))), z = (lon * rad - Math.atanh(Math.sin(lat * rad))) / (2 * Math.PI) * m;
            if (Math.abs(z - Math.floor(z) - .5) > .5 - STRIPE.w / 2) v = stripeOn(v); }
          d[j * tw + i] = v;
        }
      }
      if (doT) {                             // terrain at one sample per two screen points each way: soft shading, a quarter of the work
        for (let j = 0; j < th; j++) {
          const Y = -(y0 + 2 * j + 1 - cy) / r, Y2 = Y * Y; if (Y2 >= 1) continue;
          const a1 = cp0 * Y, a2 = sp0 * Y;
          for (let i = 0; i < tw; i++) {
            const X = (x0 + 2 * i + 1 - cx) / r, q = X * X + Y2; if (q >= 1) continue;
            const Z = Math.sqrt(1 - q), lat = Math.asin(a1 + sp0 * Z) / rad;
            let lon = (l0 + Math.atan2(X, cp0 * Z - a2)) / rad; lon -= 360 * Math.floor((lon + 180) / 360);
            {                                    // the tile's shaded picture, blended between its four nearest cells
              const t = tg[Math.min(180 / tdd - 1, Math.floor((lat + 90) / tdd)) * tnx + Math.min(tnx - 1, Math.floor((lon + 180) / tdd))];
              if (t && !t.px && t.img) { t.sig = null; terrShade(t); }
              if (t && t.px) {
                const m = t.n + 2, c = t.d / t.n, fxx = Math.max(0, Math.min(m - 1.001, 0.5 + (lon - t.lo) / c)), fyy = Math.max(0, Math.min(m - 1.001, 0.5 + (t.la + t.d - lat) / c));
                const xa = fxx | 0, ya = fyy | 0, fx = fxx - xa, fy = fyy - ya, k = ya * m + xa, px = t.px;
                const p00 = px[k], p01 = px[k + 1], p10 = px[k + m], p11 = px[k + m + 1];
                if (p00 | p01 | p10 | p11) {
                  const w00 = (1 - fx) * (1 - fy), w01 = fx * (1 - fy), w10 = (1 - fx) * fy, w11 = fx * fy;
                  const A00 = (p00 >>> 24) * w00, A01 = (p01 >>> 24) * w01, A10 = (p10 >>> 24) * w10, A11 = (p11 >>> 24) * w11, A = A00 + A01 + A10 + A11;
                  if (A >= 1) {
                    const cb = ((p00 >>> 16 & 255) * A00 + (p01 >>> 16 & 255) * A01 + (p10 >>> 16 & 255) * A10 + (p11 >>> 16 & 255) * A11) / A;
                    const cg = ((p00 >>> 8 & 255) * A00 + (p01 >>> 8 & 255) * A01 + (p10 >>> 8 & 255) * A10 + (p11 >>> 8 & 255) * A11) / A;
                    const cr = ((p00 & 255) * A00 + (p01 & 255) * A01 + (p10 & 255) * A10 + (p11 & 255) * A11) / A;
                    td[j * tw + i] = ((A + 0.5) << 24) | (cb << 16) | (cg << 8) | cr;
                  }
                }
              }
            }
          }
        }
      }
      if (doT) { TBUF.x.putImageData(TBUF.im, 0, 0); g.imageSmoothingEnabled = true; g.drawImage(TBUF.c, x0, y0, tw * 2, th * 2); }
      if (doL) { GBUF.x.putImageData(GBUF.im, 0, 0); laid = [x0, y0, tw * 2, th * 2]; }
    }
  }
  if (glImg) g.drawImage(glImg, 0, 0, W, H);   // land, terrain and shading, worked out on the graphics chip
  g.strokeStyle = css("--line"); g.lineWidth = 1;
  if (gRho > 0.6) {
    for (let lo = -180; lo < 180; lo += 30) line(Array.from({ length: 41 }, (_, i) => [-80 + i * 4, lo]));
    for (let la = -60; la <= 60; la += 30) line(Array.from({ length: 91 }, (_, i) => [la, -180 + i * 4]));
  } else {                                 // zoomed in: every 10 degrees, only what is on screen, in steps small enough to look round
    const rd = gRho / rad, a = Math.max(-80, MV.glat - rd), b = Math.min(80, MV.glat + rd), hf = Math.abs(MV.glat) + rd >= 89 ? 180 : Math.asin(Math.min(1, Math.sin(gRho) / cp0)) / rad;
    for (let lo = Math.ceil((MV.glon - hf) / 10) * 10; lo <= MV.glon + hf; lo += 10) if (b > a) line(Array.from({ length: 25 }, (_, i) => [a + (b - a) * i / 24, lo]));
    for (let la = Math.ceil(a / 10) * 10; la <= b; la += 10) line(Array.from({ length: 61 }, (_, i) => [la, MV.glon - hf + hf * i / 30]));
  }
  { const m = $("map"), v = glImg ? "1" : "0"; if (m.dataset.gl !== v) m.dataset.gl = v; }   // which way it was drawn (for checks)
  if (!glImg && waterGet()) {              // without the graphics chip: the lakes and rivers wholly on the near side
    const dpp = 1 / (r * rad), lk = waterRank("lakes", dpp), rk = waterRank("rivers", dpp); g.save(); g.fillStyle = g.strokeStyle = css("--sea"); g.lineWidth = 1.2;
    for (const [k, most] of [["l", lk], ["r", rk]]) { g.beginPath();
      for (const w of WTR[k]) { if (w.k > most) break; const a = pj(w.b[1], w.b[0]), b = pj(w.b[3], w.b[2]); if (a[2] < 0.05 || b[2] < 0.05 || Math.max(a[0], b[0]) < -99 || Math.min(a[0], b[0]) > W + 99 || a[1] < -99 || b[1] > H + 99) continue;
        for (const v of w.xy) for (let i = 0; i < v.length; i += 2) { const q = pj(v[i + 1], v[i]); i ? g.lineTo(q[0], q[1]) : g.moveTo(q[0], q[1]); } }
      if (k === "l") g.fill("evenodd"); else g.stroke(); }
    g.restore();
  }
  if (laid) { g.imageSmoothingEnabled = true; g.drawImage(GBUF.c, ...laid); }    // smoothed up to the screen's finer pixels, so edges glide as it turns rather than step
  { // borders, and regions once zoomed in, cut where they go round the back (on the graphics chip they are in its picture)
    const c0 = Math.cos(l0), s0 = Math.sin(l0), gz = MV.gz || 1;
    for (const [name, on, alpha, width] of glImg ? [] : [["regions", ov("regions") && gz >= 3, 0.4, 0.7], ["borders", ov("borders"), 0.75, 1]]) {
      if (!on) continue; geoGet(name); const LV = geoVecs(name); if (!LV) continue;
      g.save(); g.strokeStyle = css("--sub"); g.globalAlpha = alpha; g.lineWidth = width; g.beginPath();
      for (const a of LV) { let on2 = false;
        for (let i = 0; i < a.length; i += 4) {
          const cp = a[i], sp = a[i + 1], cd = a[i + 2] * c0 + a[i + 3] * s0, sd = a[i + 3] * c0 - a[i + 2] * s0, z = sp0 * sp + cp0 * cp * cd;
          if (z > 0) { const x = cx + r * cp * sd, y = cy - r * (cp0 * sp - sp0 * cp * cd); on2 ? g.lineTo(x, y) : g.moveTo(x, y); on2 = true; } else on2 = false;
        } }
      g.stroke(); g.restore();
    }
    MV.sxy = [];
    for (const sg of sigMarks(R && R.world && ov("warn") ? sigLive(o.when) : [], r * rad, la => Math.cos(la * rad))) {   // where the warnings' icons are: to tap, and for the cities' names to keep off
      const [x, y, z] = pj(sg._c[0], sg._c[1]); if (z > 0.05 && x > -20 && x < W + 20 && y > -20 && y < H + 20) MV.sxy.push([x, y, sg, z]); }
    if (ov("cities")) {                     // chosen on a flat stand-in for the sphere at this zoom, so turning it doesn't swap them
      const rb = Math.pow(2, Math.floor(Math.log2(r) * 4) / 4), kr = rb * rad;
      drawCities(g, W, H, citySel(gz < 1.5 ? 1 : gz < 3 ? 2 : gz < 6 ? 3 : gz < 11 ? 4 : 5, null, kr, "g" + rb, D.none ? [] : [[P[0].lat, P[0].lon], [P[P.length - 1].lat, P[P.length - 1].lon]]),
        (la, lo) => { const q = pj(la, lo); return q[2] > 0.1 ? [q[0], q[1], (q[2] - 0.1) / 0.25] : null; }, MV.sxy);   // fading towards the rim, where they crowd
    }
  }
  const wd0 = lay && R.wind_levels_fl && S.windOn ? windGrid(lay, o.when) : null;
  if (wd0) {    // wind arrows at the slider's level and moment, along the sphere
    const wd = wd0, WL = R.wind_levels_fl, fl = Math.max(WL[0], Math.min(WL[WL.length - 1], kL)), [j0, j1, wj] = bracket(WL, fl);
    const ppd = r * rad, stride = Math.max(1, Math.ceil(30 / (wd.ws * ppd))), cell = wd.ws * ppd * stride, rd = gRho / rad;
    g.save(); g.strokeStyle = css("--sub"); g.fillStyle = css("--sub"); g.globalAlpha = 0.65; g.lineWidth = 1.2;
    for (let y = 0; y < wd.wy; y += stride) {
      const la = wd.la0 + (y + 0.5) * wd.ws; if (Math.abs(la - MV.glat) > rd + wd.ws * stride) continue;
      for (let x = 0; x < wd.wx; x += stride) {
        const lo = wd.lo0 + (x + 0.5) * wd.ws, q = pj(la, lo); if (q[2] < 0.12 || q[0] < -20 || q[0] > W + 20 || q[1] < -20 || q[1] > H + 20) continue;
        const i = y * wd.wx + x, u = wd.u[j0][i] * (1 - wj) + wd.u[j1][i] * wj, v = wd.v[j0][i] * (1 - wj) + wd.v[j1][i] * wj, sp = Math.hypot(u, v);
        if (sp < 30) continue;
        const e = 0.5, b = pj(la + v / sp * e, lo + u / sp * e / Math.max(0.1, Math.cos(la * rad))), dx = b[0] - q[0], dy = b[1] - q[1], dn = Math.hypot(dx, dy) || 1;
        const ux = dx / dn, uy = dy / dn, len = Math.min(cell * 0.95, cell * 0.95 * sp / 150 + 5) * Math.min(1, dn / (e * ppd)), ex = q[0] + ux * len / 2, ey = q[1] + uy * len / 2;
        g.beginPath(); g.moveTo(q[0] - ux * len / 2, q[1] - uy * len / 2); g.lineTo(ex, ey); g.stroke();
        g.beginPath(); g.moveTo(ex, ey); g.lineTo(ex - ux * 5 - uy * 2.5, ey - uy * 5 + ux * 2.5); g.lineTo(ex - ux * 5 + uy * 2.5, ey - uy * 5 - ux * 2.5); g.closePath(); g.fill();
      }
    }
    g.restore();
  }
  { const sigs = R && R.world && ov("warn") ? sigLive(o.when) : [];   // warnings in force now: outlines, a faint fill and an icon, as on the flat map
    const pv = v => { const x = v[0] * v[2], y = v[0] * v[3], z = v[1]; return [AR[0] * x + AR[1] * y + AR[2] * z, AU[0] * x + AU[1] * y + AU[2] * z, AV[0] * x + AV[1] * y + AV[2] * z]; };
    const away = c => { const cp = Math.cos(c[0] * rad); return Math.acos(Math.max(-1, Math.min(1, A.u[0] * cp * Math.cos(c[1] * rad) + A.u[1] * cp * Math.sin(c[1] * rad) + A.u[2] * Math.sin(c[0] * rad)))); };   // from the place looked at
    for (const sg of sigs) {
      const E = sigEdge(sg, r * rad), c = sg._c; if (away(c) > gRho + E.reach + 0.02) continue;   // round the back or off screen
      g.save(); g.strokeStyle = g.fillStyle = HAZ[sg.hazard][1]; g.lineWidth = 1.5; g.beginPath();
      for (let i = 0; i < E.dash.length; i += 2) { const a = pv(E.dash[i]), b = pv(E.dash[i + 1]); if (a[2] > 0 && b[2] > 0) { g.moveTo(cx + r * a[0], cy - r * a[1]); g.lineTo(cx + r * b[0], cy - r * b[1]); } }
      g.stroke(); g.beginPath(); let seen = false;
      E.fill.forEach((v, i) => { const q = pv(v), n = q[2] > 0 ? 1 : Math.hypot(q[0], q[1]) || 1; if (q[2] > 0) seen = true;   // what is round the back is folded onto the rim, so the area slides out of view
        const x = cx + r * q[0] / n, y = cy - r * q[1] / n; i ? g.lineTo(x, y) : g.moveTo(x, y); });
      if (seen) { g.closePath(); g.globalAlpha = 0.08; g.fill(); }
      g.restore();
    }
    for (const [x, y, sg, z] of MV.sxy) {
      g.save(); g.globalAlpha = Math.min(1, (z - 0.05) / 0.2); hazIcon(g, sg.hazard, x, y, HAZ[sg.hazard][1]); g.restore();   // fades towards the rim
    }
    drawBolts(g, o.when, r * rad, (la, lo) => { const q = pj(la, lo); return [q[0], q[1], (q[2] - 0.05) / 0.2]; }, W, H);   // fading towards the rim
    if (!tilt) for (const r of repLive(o.when)) { const q = pj(r[0], r[1]); if (q[2] > 0.05) repMark(g, q[0], q[1], r, kL); } }
  { const thin = (pts, dash) => { g.save(); g.strokeStyle = css("--sub"); g.lineWidth = 1.5; g.globalAlpha = 0.7; g.setLineDash(dash); line(pts); g.restore(); };
    const flown = o.flown || [];
    flown.forEach(t => thin(t.pts, []));     // recent paths and the shortest path
    for (const a of ov("paths") ? D.alts || [] : []) {          // the other flown routes, coloured where they would be rough
      g.lineWidth = 2; g.lineCap = "round";
      for (let i = 0; i < a.points.length - 1; i++) {
        const p = a.points[i], q = a.points[i + 1], c = cat(edrAt2(a.points, i, altHand() ? altFl((p.t + q.t) / 2) : (p.fl + q.fl) / 2)); if (c < 1) continue;
        const u = pj(p.lat, p.lon), w = pj(q.lat, q.lon); if (u[2] <= 0 || w[2] <= 0) continue;
        g.strokeStyle = catColor(c); g.beginPath(); g.moveTo(u[0], u[1]); g.lineTo(w[0], w[1]); g.stroke();
      }
    }
    if (flown.length) thin(Array.from({ length: 41 }, (_, i) => { const p = gcPoint(D.from, D.to, i / 40); return [p.lat, p.lon]; }), [4, 5]); }
  const plan = altFl;
  // seen at an angle: a place at a height, [x, y, in sight]: past the edge of the globe it shows even from round the back
  const pu = (la, lo, fl) => { const q = pj(la, lo), k = 1 + hOf(fl), x = cx + (q[0] - cx) * k, y = cy + (q[1] - cy) * k; return [x, y, q[2] > 0 || Math.hypot(x - cx, y - cy) > r ? 1 : -1]; };
  const on = tilt ? pu : (la, lo) => pj(la, lo);
  if (tilt) {                              // the globe's edge, then the turbulence over the land and its names
    g.beginPath(); g.arc(cx, cy, r, 0, 2 * Math.PI); g.strokeStyle = css("--line"); g.lineWidth = 1; g.stroke();
    if (layG) try { const q = { cx, cy, r, A, W, H, lay3: layG, minute: Math.round(o.when / 60000) * 60000, hOf }; if (D.none) { if (!globeWorld(g, q) && GG.wd === null) renderSoon(); } else if (S.g3near || !globeWorld(g, q)) if (globeShapes(q)) g.drawImage(GG.cv, 0, 0, W, H); } catch (e) { GG.failed = true; mapSoon(); }
  }
  if (tilt && !D.none) {                   // its track on the ground, a faint wall up to it, and a line down each hour
    const Q = P.map(p => [pj(p.lat, p.lon), pu(p.lat, p.lon, plan(p.t))]); g.save(); g.fillStyle = css("--sub"); g.globalAlpha = 0.13;
    for (let i = 0; i < P.length;) { if (Q[i][0][2] <= 0) { i++; continue; } let j = i; while (j + 1 < P.length && Q[j + 1][0][2] > 0) j++;
      g.beginPath(); for (let k = i; k <= j; k++) g.lineTo(Q[k][0][0], Q[k][0][1]); for (let k = j; k >= i; k--) g.lineTo(Q[k][1][0], Q[k][1][1]); g.closePath(); g.fill(); i = j + 1; }
    g.strokeStyle = css("--sub"); g.globalAlpha = 0.6; g.lineWidth = 1.5; line(P.map(p => [p.lat, p.lon])); g.globalAlpha = 0.4; g.lineWidth = 1; g.beginPath();
    for (let h = 1; h * 60 < st.dur; h++) { const t = trackAt(h * 60), a = pj(t.lat, t.lon), b = pu(t.lat, t.lon, plan(h * 60)); if (a[2] > 0) { g.moveTo(a[0], a[1]); g.lineTo(b[0], b[1]); } }
    g.stroke(); g.globalAlpha = 1;
    // heights, up from the airport further left
    const e = [P[0], P[P.length - 1]].map(p => [p, pj(p.lat, p.lon)]).filter(x => x[1][2] > 0 && x[1][0] > 0 && x[1][0] < W && x[1][1] > 0 && x[1][1] < H + 40).sort((a, b) => a[1][0] - b[1][0])[0];
    if (e) { const at = f => pu(e[0].lat, e[0].lon, f), a = at(0), b = at(top), n = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1, gap = n / top * 100, ev = gap >= 13 ? 100 : gap >= 6.5 ? 200 : 0, sx = (b[1] - a[1]) / n, sy = -(b[0] - a[0]) / n;
      if (ev) { g.strokeStyle = g.fillStyle = css("--sub"); g.font = "10px B612,system-ui,sans-serif"; g.textAlign = "right"; g.textBaseline = "middle"; g.beginPath(); g.moveTo(a[0], a[1]); g.lineTo(b[0], b[1]);
        for (let f = ev; f <= top; f += ev) { const q = at(f); g.moveTo(q[0], q[1]); g.lineTo(q[0] + sx * 4, q[1] + sy * 4); g.fillText(`${f / 10}k`, Math.max(24, q[0] + sx * 7), q[1] + sy * 7); } g.stroke(); } }
    g.restore();
  }
  if (!D.none) {                           // the flight
  const lineUp = () => { g.beginPath(); let go = false; for (const p of P) { const q = pu(p.lat, p.lon, plan(p.t)); if (q[2] > 0) { go ? g.lineTo(q[0], q[1]) : g.moveTo(q[0], q[1]); go = true; } else go = false; } g.stroke(); };
  g.lineCap = "round"; g.lineJoin = "round"; g.lineWidth = 6; g.strokeStyle = css("--card"); if (tilt) lineUp(); else line(P.map(p => [p.lat, p.lon]));
  g.lineWidth = 3.5;
  const dash = dashOf(P, 6371 / r);
  for (let i = 0; i < P.length - 1; i++) {
    const a = on(P[i].lat, P[i].lon, plan(P[i].t)), b = on(P[i + 1].lat, P[i + 1].lon, plan(P[i + 1].t)); if (a[2] <= 0 || b[2] <= 0) continue;
    const tm = (P[i].t + P[i + 1].t) / 2; g.strokeStyle = catColor(Math.max(0, cat(edrAt(tm, plan(tm))))); g.lineCap = guessed(P[i]) ? "butt" : "round";
    g.beginPath(); for (const [x, y] of dash(i)) { g.moveTo(a[0] + (b[0] - a[0]) * x, a[1] + (b[1] - a[1]) * x); g.lineTo(a[0] + (b[0] - a[0]) * y, a[1] + (b[1] - a[1]) * y); } g.stroke();
  }
  g.fillStyle = css("--ink");
  { // a dot each hour, labelled +Nh where there is room on the ground at this zoom, so turning the globe swaps none; seen so much
    // from the side that it would run into the next one, or into an airport's name, a label fades
    const ends = [P[0], P[P.length - 1]].map(p => pj(p.lat, p.lon)), far = (a, b) => gcKm(trackAt(a), trackAt(b)) / 6371 * r;
    const clear = (a, b, w, h) => Math.min(1, Math.max(0, (Math.max(Math.abs(a[0] - b[0]) / w, Math.abs(a[1] - b[1]) / h) - .4) / .6, -5 * b[2]));   // one gone round the back counts less and less
    g.save(); g.font = "10px B612,system-ui,sans-serif"; g.textBaseline = "middle";
    const Hs = []; for (let h = 1; h * 60 < st.dur; h++) { const t = trackAt(h * 60), q = on(t.lat, t.lon, plan(h * 60)), z = pj(t.lat, t.lon)[2]; Hs.push({ h, k: h & -h, q, fits: hourFits(h, st.dur, 28, far),
      z: z < 0 && q[2] > 0 ? Math.max(z, Math.min(0, ((Math.hypot(q[0] - cx, q[1] - cy) - r) / 12 - 1) / 5)) : z }); }   // over the rim but high enough to be seen: it counts until it sinks behind the globe
    for (const a of Hs) {
      const { h, k, q } = a; if (q[2] <= 0) continue;
      g.beginPath(); g.arc(q[0], q[1], 2.5, 0, 7); g.fill();
      if (!a.fits) continue;
      const near = Hs.filter(b => b !== a && b.fits && b.k >= k).map(b => clear(q, [b.q[0], b.q[1], b.z], 28, 12));   // any hour, not only the next: seen along it the route folds over itself
      g.globalAlpha = Math.min(...near, ...ends.map(e => clear(q, e, 40, 24)));
      if (g.globalAlpha > 0) { g.lineWidth = 3; g.lineJoin = "round"; g.strokeStyle = css("--card"); g.strokeText(`+${h}h`, q[0] + 7, q[1] - 7); g.fillText(`+${h}h`, q[0] + 7, q[1] - 7); } g.globalAlpha = 1;
    }
    g.restore(); }
  for (const [i, name] of [[0, D.from.code], [P.length - 1, D.to.code]]) { const on = p => pj(p.lat, p.lon), q = on(P[i]); if (q[2] <= 0) continue;
    let v = leaves(P, on, i > 0); const n = Math.hypot(v[0], v[1]) || 1; if (Math.hypot(q[0] - v[0] / n * 34 - cx, q[1] - v[1] / n * 24 - cy) > r) v = [q[0] - cx, q[1] - cy];   // at the rim: inwards, not cut off by it
    apLabel(g, q[0], q[1], ...v, name, W, H); }
  }
  if (o.ring) { const q = on(o.then.lat, o.then.lon, plan(o.tv)); if (q[2] > 0) { g.save(); g.strokeStyle = css("--ink"); g.lineWidth = 2; g.setLineDash([3, 3]); g.beginPath(); g.arc(q[0], q[1], 8, 0, 7); g.stroke(); g.restore(); } }
  if (!D.none) hereDraw(g, (la, lo) => { const q = pj(la, lo); return q[2] > 0 ? [q[0], q[1]] : null; });
  MV.pxy = null; if (PICK) { const q = pj(PICK.lat, PICK.lon); if (q[2] > 0) { MV.pxy = [q[0], q[1]]; pickMark(g, q[0], q[1]); } }
  if (!D.none) { const q = on(o.me.lat, o.me.lon, st.fl);   // you, with a pointer the way the flight is heading
    if (q[2] > 0) {
      g.fillStyle = css("--you"); g.strokeStyle = "#fff"; g.lineWidth = 3; g.lineJoin = "round";
      const [a, b] = [Math.max(0, st.tc - 3), Math.min(st.dur, st.tc + 3)].map(t => Object.assign({}, trackAt(t), { tm: t })), qa = on(a.lat, a.lon, plan(a.tm)), qb = on(b.lat, b.lon, plan(b.tm)), hx = qb[0] - qa[0], hy = qb[1] - qa[1], hn = Math.hypot(hx, hy);
      if (hn > 0.01 && st.t >= 0 && st.t <= st.dur) { const ux = hx / hn, uy = hy / hn, x = q[0], y = q[1];
        g.beginPath(); g.moveTo(x + ux * 17, y + uy * 17); g.lineTo(x - uy * 7 + ux * 5, y + ux * 7 + uy * 5); g.lineTo(x + uy * 7 + ux * 5, y - ux * 7 + uy * 5); g.closePath(); g.stroke(); g.fill(); }
      g.beginPath(); g.arc(q[0], q[1], 8, 0, 7); g.stroke(); g.fill();
    } }
  g.restore();
  if (!tilt && gReach >= 1) { g.beginPath(); g.arc(cx, cy, r, 0, 2 * Math.PI); g.strokeStyle = css("--line"); g.lineWidth = 1; g.stroke(); }
  const fit = tilt ? gFit3() : gFit(), z = MV.gz || 1; idle("zFit", (!tilt || Math.abs(MV.gp - fit.p) < 0.01) && Math.abs(z / fit.z - 1) < 0.01 && Math.abs(MV.glon - fit.lon) < 0.01 && Math.abs(MV.glat - fit.lat) < 0.01);
  const gw = tilt && gWhole(); idle("zWorld", tilt ? Math.abs(z / gw.z - 1) < 0.02 && MV.gp < gw.p + 0.02 : z <= 1); if (tilt) v3TopSync(); idle("zMe", MV.follow && !(tilt && MV.gAll && MV.lastMe && st.t >= 0 && st.t <= st.dur));
}
// ---------- the globe's terrain and shading on the graphics chip (WebGL1): one quad, each pixel projected back to a
// place and looked up, with linear blending, in the world's shading picture and a terrain picture of the area in view.
const GG = { gl: null, failed: false };
// What the screen shows of the globe: lowest and highest latitude, and how far east and west of the middle (degrees; 180 = all round).
function globeView(W, H, o) {               // also how far east of the middle its own middle is, and how far from the middle it reaches (radians)
  const all = [-90, 90, 180, 0, Math.PI / 2], A = o.A, n = 16; let a = 90, b = -90, w = 0, e = 0, far = 0;
  const add = (X, Y, Z) => { const [la, lo] = gPlace(A, X, Y, Z), d = ((lo - MV.glon + 540) % 360 + 360) % 360 - 180; a = Math.min(a, la); b = Math.max(b, la); w = Math.min(w, d); e = Math.max(e, d);
    far = Math.max(far, Math.acos(Math.max(-1, Math.min(1, X * (A.R[0] * A.u[0] + A.R[1] * A.u[1] + A.R[2] * A.u[2]) + Y * (A.U[0] * A.u[0] + A.U[1] * A.u[1] + A.U[2] * A.u[2]) + Z * (A.V[0] * A.u[0] + A.V[1] * A.u[1] + A.V[2] * A.u[2]))))); };
  for (let i = 0; i <= n; i++) for (const [x, y] of [[W * i / n, 0], [W * i / n, H], [0, H * i / n], [W, H * i / n]]) {
    const X = (x - o.cx) / o.r, Y = (o.cy - y) / o.r, q = X * X + Y * Y; if (!o.tilt && q >= 0.98) return all;   // the rim is in view
    if (q < 1) add(X, Y, Math.sqrt(1 - q));
  }
  if (o.tilt) for (let i = 0; i < 180; i++) { const t = i * Math.PI / 90, X = Math.cos(t), Y = Math.sin(t), x = o.cx + X * o.r, y = o.cy - Y * o.r; if (x > -9 && x < W + 9 && y > -9 && y < H + 9) add(X, Y, 0); }   // the horizon, where it is in view
  for (const s of [1, -1]) if (s * A.V[2] > 0 && Math.abs(o.cx + s * A.R[2] * o.r - W / 2) < W / 2 && Math.abs(o.cy - s * A.U[2] * o.r - H / 2) < H / 2) { w = -180; e = 180; if (s > 0) b = 90; else a = -90; }   // a pole is in view
  return [a, b, (e - w) / 2, (e + w) / 2, far];
}
function globeGL(W, H, o) {
  if (GG.failed) return null;
  let gl = GG.gl;
  if (!gl) try {
    const cv = document.createElement("canvas"); gl = cv.getContext("webgl", { premultipliedAlpha: true, alpha: true, antialias: !manyPx() });
    if (!gl) throw 0;
    const comp = (t, src) => { const x = gl.createShader(t); gl.shaderSource(x, src); gl.compileShader(x); if (!gl.getShaderParameter(x, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(x)); return x; };
    const pr = gl.createProgram();
    gl.attachShader(pr, comp(gl.VERTEX_SHADER, "attribute vec2 p; void main() { gl_Position = vec4(p, 0.0, 1.0); }"));
    gl.attachShader(pr, comp(gl.FRAGMENT_SHADER, `#ifdef GL_FRAGMENT_PRECISION_HIGH
precision highp float;
#else
precision mediump float;
#endif
      uniform vec3 C; uniform mat3 A; uniform float Hh; uniform vec4 L; uniform vec3 LS; uniform vec4 T; uniform vec2 on;
      uniform sampler2D lay; uniform sampler2D ter; uniform sampler2D uns; uniform float un;
      const float D = 57.29577951;
      // the stripes: lines at 45 degrees on the ground, fixed to it (see drawStripes); every other one ends where they would get too close
      float stripe(vec3 P, float lon) {
        float px = C.z * sqrt(max(1e-6, 1.0 - P.z * P.z)) * 6.2831853 / 1.41421356, n = exp2(floor(log2(max(1.0, px / (5.7 * un))))), w = px / n;   // n of them round the world, w pixels apart
        float d = abs(fract((lon / D - 0.5 * log((1.0 + P.z) / max(1e-6, 1.0 - P.z))) / 6.2831853 * n) - 0.5) * w;
        return clamp(d - (0.5 - 0.5 * STRIPE_W) * w + 0.5, 0.0, 1.0);
      }
      void main() {
        vec2 f = vec2(gl_FragCoord.x, Hh - gl_FragCoord.y);
        float X = (f.x - C.x) / C.z, Y = -(f.y - C.y) / C.z, q = X * X + Y * Y;
        if (q >= 1.0) discard;
        float Z = sqrt(1.0 - q), lat, lon; vec3 P = A * vec3(X, Y, Z); lat = asin(clamp(P.z, -1.0, 1.0)) * D; lon = atan(P.y, P.x) * D;
        vec4 c = vec4(0.0); float m = 0.0;
        if (on.x > 0.5) {               // L: lo0, la1, step, rows; LS: columns, rows, 1 when it goes all the way round. Across the picture's edge the two edge columns are blended by hand
          float x = mod(lon - L.x, 360.0) / L.z, v = (L.y - lat) / (L.z * L.w), n = LS.x;
          if (v >= 0.0 && v <= 1.0 && (LS.z > 0.5 || x <= n)) {
            if (un > 0.0) m = texture2D(uns, vec2(x / n, v)).a;
            if (LS.z < 0.5) c = texture2D(lay, vec2(x / n, v));
            else if (x < 0.5 || x > n - 0.5) { float t = x < 0.5 ? x + 0.5 : x - n + 0.5; c = mix(texture2D(lay, vec2((n - 0.5) / n, v)), texture2D(lay, vec2(0.5 / n, v)), t); }
            else c = texture2D(lay, vec2(x / n, v));
          }
        }
        if (m > 0.0) c = mix(c, vec4(1.0), clamp(2.0 * m - 0.5, 0.0, 1.0) * stripe(P, lon) * STRIPE_A * min(1.0, c.a * 2.0));
        if (on.y > 0.5) {               // T: west edge, north edge, degrees across, degrees down of the land and terrain picture
          float u = mod(lon - T.x, 360.0) / T.z, v = (T.y - lat) / T.w;
          if (u >= 0.0 && u <= 1.0 && v >= 0.0 && v <= 1.0) c = c + texture2D(ter, vec2(u, v)) * (1.0 - c.a);
        }
        if (c.a < 0.004) discard;
        gl_FragColor = c;
      }`.replace("STRIPE_W", STRIPE.w.toFixed(2)).replace("STRIPE_A", STRIPE.a.toFixed(2))));
    gl.linkProgram(pr); if (!gl.getProgramParameter(pr, gl.LINK_STATUS)) throw 0;
    gl.useProgram(pr);
    const b = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, b); gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, -1, 1, 1, -1, 1, 1]), gl.STATIC_DRAW);
    const ap = gl.getAttribLocation(pr, "p"); gl.enableVertexAttribArray(ap); gl.vertexAttribPointer(ap, 2, gl.FLOAT, false, 0, 0);
    const tex = () => { const t = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D, t); for (const [k, v] of [[gl.TEXTURE_MIN_FILTER, gl.LINEAR], [gl.TEXTURE_MAG_FILTER, gl.LINEAR], [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]]) gl.texParameteri(gl.TEXTURE_2D, k, v); return t; };
    const U = n => gl.getUniformLocation(pr, n);
    GG.gl = gl; GG.cv = cv; GG.pr = pr; GG.b = b; GG.ap = ap; GG.tl = tex(); GG.tt = tex(); GG.tu = tex(); GG.U = { uns: U("uns"), un: U("un"), C: U("C"), A: U("A"), Hh: U("Hh"), L: U("L"), LS: U("LS"), T: U("T"), on: U("on"), lay: U("lay"), ter: U("ter") };
    gl.uniform1i(GG.U.lay, 0); gl.uniform1i(GG.U.ter, 1); gl.uniform1i(GG.U.uns, 6);
    cv.addEventListener("webglcontextlost", e => {   // as the 3D view: a fresh canvas a moment later
      e.preventDefault(); const lost = (GG.lost || 0) + 1;
      for (const k of Object.keys(GG)) delete GG[k];
      Object.assign(GG, { gl: null, failed: true, lost }); mapSoon();
      if (lost <= 8) setTimeout(() => { GG.failed = false; mapSoon(); }, 800);
    });
  } catch (e) { GG.failed = true; return null; }
  const dpr = Math.min(2, dprNow(true)), w = Math.max(1, Math.round(W * dpr)), h = Math.max(1, Math.round(H * dpr)), cv = GG.cv, Uf = GG.U;
  if (cv.width !== w || cv.height !== h) { cv.width = w; cv.height = h; }
  // the shading: uploaded only when its picture changes (a new time, level or colours), premultiplied, padded for the wrap
  const doL = !!(o.geo && o.src);
  if (doL && GG.lk !== o.key + "|" + o.geo.nx) {   // the browser premultiplies it on the way in
    const F = o.fine, sub = F ? F.cv.width / F.w : 1, nx = F ? F.cv.width : o.geo.nx, ny = F ? F.cv.height : o.geo.ny;
    gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, GG.tl); gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
    if (o.src.getContext) gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, o.src);   // the picture itself (only part of it worked out)
    else gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, nx, ny, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(o.src.buffer, o.src.byteOffset, nx * ny * 4));
    if (o.un) { gl.activeTexture(gl.TEXTURE6); gl.bindTexture(gl.TEXTURE_2D, GG.tu); gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, o.un); }
    GG.lk = o.key + "|" + o.geo.nx; GG.ls = [nx, ny, F ? 0 : 1]; GG.lq = F ? [o.geo.lo0 + F.c0 * o.geo.step, o.geo.la1 - F.r0 * o.geo.step, o.geo.step / sub, ny] : [o.geo.lo0, o.geo.la1, o.geo.step, ny];
  }
  // the land and terrain: a picture of the area in view and a fifth round it, at the screen's own detail. Drawn again
  // only when the view leaves it or has zoomed a step, a tile arrives, or the stretch or colours change
  const tOn = !!(ov("terrain") && terrIx()), lOn = !!land || !!LIX;
  let T = null;
  if (tOn || lOn) {
    const ppd = o.r * rad * dpr, B = GG.tb, [n0, n1, nh, nc] = globeView(W, H, o), glon = MV.glon + nc;   // device pixels a degree; what the screen shows
    let box = B, off = B ? Math.abs(((glon - B[0] - B[2] / 2) % 360 + 540) % 360 - 180) : 0;
    if (!B || n0 < B[1] - B[3] - 1e-6 || n1 > B[1] + 1e-6 || (B[2] < 360 && off + nh > B[2] / 2 + 1e-6) || ppd > B[6] * (slowNow() ? 1.6 : 1.2) || ppd < B[6] * 0.6 || B[7] !== dpr) {
      const pd = (n1 - n0) * 0.2, la0 = Math.max(-90, n0 - pd), la1 = Math.min(90, n1 + pd), h = nh * 1.4 >= 180 ? 180 : nh * 1.4;
      const kx = Math.cos(la0 < 0 && la1 > 0 ? 0 : Math.min(Math.abs(la0), Math.abs(la1)) * rad), pw = 2 * h * ppd * kx, ph = (la1 - la0) * ppd, mx = Math.min(4096, gl.getParameter(gl.MAX_TEXTURE_SIZE));
      const q = Math.min(1, Math.sqrt((slowNow() ? 2.5e6 : 6e6) / (pw * ph)), mx / pw, mx / ph);
      box = [h === 180 ? -180 : glon - h, la1, 2 * h, la1 - la0, Math.max(16, Math.round(pw * q)), Math.max(16, Math.round(ph * q)), ppd, dpr];
    }
    const lines = [["regions", ov("regions") && o.gz >= 3, 0.4, 0.7], ["borders", ov("borders"), 0.75, 1]].filter(x => x[1] && (geoGet(x[0]), geoPath(x[0])));
    const dp = dpr / (box[5] / box[3]), area = [box[0], box[0] + box[2], box[1] - box[3], box[1]];
    const tk = box.join() + "|" + (tOn && [terrWant("globe", dp, ...area).sig, texag()]) + "|" + darkNow() + "|" + LANDGEN + "|" + !!land + "|" + css("--land") + css("--sea") + "|" + lines.map(x => x[0]) + css("--sub");
    if (GG.tk !== tk) {
      const c2 = GG.tc || (GG.tc = document.createElement("canvas")); c2.width = box[4]; c2.height = box[5];
      const g2 = c2.getContext("2d"); g2.clearRect(0, 0, box[4], box[5]);
      const sx = box[4] / box[2], sy = box[5] / box[3];
      g2.fillStyle = css("--land");      // the land, as the flat map draws it (finer tiles as the area shrinks), then the terrain over it
      landFill(g2, Math.min(0.24, dpr / sy), box[0], box[0] + box[2], box[1] - box[3], box[1], shift => g2.setTransform(sx, 0, 0, -sy, (shift - box[0]) * sx, box[1] * sy));
      g2.setTransform(1, 0, 0, 1, 0, 0);
      if (tOn) terrFill("globe", g2, dpr / sy, box[0], box[0] + box[2], box[1] - box[3], box[1], shift => g2.setTransform(sx, 0, 0, -sy, (shift - box[0]) * sx, box[1] * sy));
      g2.setTransform(1, 0, 0, 1, 0, 0);
      waterFill(g2, dpr / sy, box[0], box[0] + box[2], box[1] - box[3], box[1], shift => g2.setTransform(sx, 0, 0, -sy, (shift - box[0]) * sx, box[1] * sy));
      for (const [name, , alpha, width] of lines) {   // borders, and regions once zoomed in, as lines in the same picture
        g2.save(); g2.strokeStyle = css("--sub"); g2.globalAlpha = alpha;
        for (const sh of [-360, 0, 360]) { if (box[0] > 180 + sh || box[0] + box[2] < -180 + sh) continue;
          const p = new Path2D(); p.addPath(geoPath(name), new DOMMatrix([sx, 0, 0, -sy, (sh - box[0]) * sx, box[1] * sy])); g2.lineWidth = width * dpr * Math.min(1, sy / ppd); g2.stroke(p); }
        g2.restore();
      }
      gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, GG.tt); gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, c2);
      GG.tk = tk; GG.tb = box;
    }
    T = GG.tb;
  }
  if (!doL && !T && !o.tilt) return null;
  // seen at an angle the ground is the same whatever the time or the heights: kept as a picture while a slider moves
  const gk = o.tilt && !doL && [w, h, o.cx, o.cy, o.r, MV.glat, MV.glon, MV.gp, GG.tk].join("|"), again = gk && gk === GG.gk;
  if (again && GG.kk === gk) return GG.kc; GG.gk = gk;
  gl.viewport(0, 0, w, h); gl.clearColor(0, 0, 0, 0); gl.clear(gl.COLOR_BUFFER_BIT);
  gl.useProgram(GG.pr); gl.disable(gl.DEPTH_TEST); gl.disable(gl.BLEND); gl.bindBuffer(gl.ARRAY_BUFFER, GG.b); gl.enableVertexAttribArray(GG.ap); gl.vertexAttribPointer(GG.ap, 2, gl.FLOAT, false, 0, 0);
  gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, GG.tl); gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, GG.tt); gl.activeTexture(gl.TEXTURE6); gl.bindTexture(gl.TEXTURE_2D, GG.tu); gl.uniform1f(Uf.un, doL && o.un ? dpr : 0);
  gl.uniform3f(Uf.C, o.cx * dpr, o.cy * dpr, o.r * dpr); gl.uniformMatrix3fv(Uf.A, false, new Float32Array([...o.A.R, ...o.A.U, ...o.A.V])); gl.uniform1f(Uf.Hh, h);
  if (doL) { gl.uniform4f(Uf.L, ...GG.lq); gl.uniform3f(Uf.LS, ...GG.ls); }
  if (T) gl.uniform4f(Uf.T, T[0], T[1], T[2], T[3]);
  gl.uniform2f(Uf.on, doL ? 1 : 0, T ? 1 : 0);
  gl.drawArrays(gl.TRIANGLES, 0, 6);
  if (again) { const k = GG.kc || (GG.kc = document.createElement("canvas")); if (k.width !== w || k.height !== h) { k.width = w; k.height = h; } const c = k.getContext("2d"); c.globalCompositeOperation = "copy"; c.drawImage(cv, 0, 0); GG.kk = gk; }
  return cv;
}
// ---------- turbulence round the whole world, standing on the tilted globe. For each point of the screen the graphics chip follows the
// line of sight down through the air and stops where it meets light, moderate and severe. The forecast stays on the chip, a picture a
// map (gBake), and the time, the altitude cut and the view are only numbers handed to it: every step of a slider costs the same.
// One forecast map as that picture: the levels in fours (red to alpha), the last of one tile again the first of the next, so the two levels
// round any height are always in one tile; two tiles a row, half a degree a cell from the south, a column of the other side at each edge. It fades out over
// the last 4 degrees north and south, where the forecast ends, instead of standing there as a wall.
// EDR x 400, calm as CALM, smoothed over a cell or two; a patch too small to survive that keeps its cells. Runs on a background thread.
function gBake({ px, rowOff, cols, L, plane, nd, calm, T }) {
  const nx = cols.length, ny = rowOff.length, nt = Math.max(1, Math.ceil((L - 1) / 3)), tw = nx + 2, w = 2 * tw, h = ny * Math.ceil(nt / 2), out = new Uint8Array(w * h * 4).fill(calm * 4);
  const n = nx * ny, raw = new Float32Array(n), a = new Float32Array(n), b = new Float32Array(n), cat = v => v >= T[2] ? 3 : v >= T[1] ? 2 : v >= T[0] ? 1 : 0;
  const blur = (s, t) => {                 // 1 2 1 across, then up; round the world
    for (let y = 0; y < ny; y++) { const o = y * nx; for (let x = 0; x < nx; x++) t[o + x] = (s[o + (x ? x - 1 : nx - 1)] + 2 * s[o + x] + s[o + (x + 1 < nx ? x + 1 : 0)]) / 4; }
    for (let y = 0; y < ny; y++) { const o = y * nx, u = y ? o - nx : o, d = y + 1 < ny ? o + nx : o; for (let x = 0; x < nx; x++) s[o + x] = (t[u + x] + 2 * t[o + x] + t[d + x]) / 4; }
  };
  for (let j = 0; j < L; j++) {
    for (let y = 0, i = 0; y < ny; y++) { const rb = j * plane + rowOff[y], edge = Math.min(1, Math.min(y, ny - 1 - y) / 8); for (let x = 0; x < nx; x++, i++) { const v = px[rb + cols[x]]; raw[i] = !v || v === nd ? calm : calm + (v - calm) * edge; } }
    a.set(raw); blur(a, b); blur(a, b);
    for (let y = 2; y < ny - 2; y++) for (let x = 0; x < nx; x++) {
      const i = y * nx + x, c = cat(raw[i]); if (c <= cat(a[i])) continue;
      let lost = true; for (let dy = -2; dy <= 2 && lost; dy++) for (let dx = -2; dx <= 2; dx++) if (cat(a[(y + dy) * nx + (x + dx + nx) % nx]) >= c) { lost = false; break; }
      if (lost) b[i] = T[c - 1] + 0.5; else b[i] = 0;
    }
    for (let y = 2; y < ny - 2; y++) for (let x = 0; x < nx; x++) { const i = y * nx + x; if (cat(raw[i]) > cat(a[i]) && b[i] > a[i] && b[i] === T[cat(raw[i]) - 1] + 0.5) a[i] = b[i]; }
    for (let t = Math.max(0, Math.ceil(j / 3) - 1); t <= Math.floor(j / 3) && t < nt; t++) {
      const x0 = (t % 2) * tw, y0 = (t >> 1) * ny, ch = j - 3 * t;
      for (let y = 0; y < ny; y++) { let o = ((y0 + y) * w + x0) * 4 + ch; for (let x = -1; x <= nx; x++, o += 4) out[o] = Math.min(255, Math.round(a[y * nx + (x + nx) % nx] * 4)); }
    }
  }
  return { out, w, h };
}
// The way the rough air moves to the next map (flowGrid) as a picture, a column of the other side at each edge.
function gFlowTex(F) {
  const w = FLOWW + 2, out = new Uint8Array(w * F.h * 4);
  for (let j = 0; j < F.h; j++) for (let i = 0; i < w; i++) for (const c of [0, 1]) { const o = (j * w + i) * 4; out[o + c] = F.b.charCodeAt(2 * (j * FLOWW + (i - 1 + FLOWW) % FLOWW) + c); out[o + 3] = 255; }
  return { out, w, h: F.h };
}
let gbWk = null, gbBusy = false;           // the thread; false once it has failed: then on the page itself
const gBakeOff = (m, give) => new Promise(res => {
  const here = () => res(gBake(m));
  if (gbWk == null) try { gbWk = new Worker(URL.createObjectURL(new Blob([gBake.toString() + "\nonmessage = e => { const r = gBake(e.data); postMessage(r, [r.out.buffer]); };"], { type: "text/javascript" }))); } catch (e) { gbWk = false; }
  if (!gbWk) return here();
  gbWk.onmessage = e => res(e.data); gbWk.onerror = () => { gbWk = false; gbBusy = false; mapSoon(); }; gbWk.postMessage(m, give || []);
});
const gTex = (r, filter) => {
  const gl = GG.gl, t = gl.createTexture(); gl.activeTexture(gl.TEXTURE2); gl.bindTexture(gl.TEXTURE_2D, t); for (const [p, v] of [[gl.TEXTURE_MIN_FILTER, filter || gl.LINEAR], [gl.TEXTURE_MAG_FILTER, filter || gl.LINEAR], [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]]) gl.texParameteri(gl.TEXTURE_2D, p, v);
  gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false); gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, r.w, r.h, 0, gl.RGBA, gl.UNSIGNED_BYTE, r.out); return t;
};
// The pictures a moment needs, one at a time, the nearest first; then the rest of the flight's, or in 2 days
// every map there is, so a drag never meets one that isn't made.
const GBMAX = 20, GBMID = 6, gbFar = (lay, k, ms) => Math.abs((lay.T[k] + lay.T[k + 1]) / 2 - ms);
function gbWant(WD, lay, ms) {
  if (WD.id !== lay.id) { for (const x of WD.tex.values()) GG.gl.deleteTexture(x.t); for (const t of WD.flow.values()) GG.gl.deleteTexture(t); WD.tex.clear(); WD.flow.clear(); WD.id = lay.id; }
  if (gbBusy) return;
  const [a, b] = bracket(lay.T, ms), far = k => k === a || k === b ? 0 : Math.abs(lay.T[k] - ms), all = allTab(), job = [];
  const own = [...WD.tex.keys()].filter(k => k % 1 === 0).length;   // a map half way from map k to the next is k + 0.5: the nearest GBMID of them
  if (own < GBMAX) lay.files.forEach((f, k) => { if (!WD.tex.has(k) && (lay.tl[k] || (all && !WD.bad.has(f)))) job.push([far(k), k]); });
  const hs = lay.th ? lay.th.map((t, k) => k).filter(k => lay.th[k]).sort((x, y) => gbFar(lay, x, ms) - gbFar(lay, y, ms)).slice(0, GBMID) : [];
  for (const k of [...WD.tex.keys()]) if (k % 1 && !hs.includes(k - .5) && WD.tex.size > GBMID) { GG.gl.deleteTexture(WD.tex.get(k).t); WD.tex.delete(k); }
  for (const k of hs) if (!WD.tex.has(k + .5)) job.push([k === a && b > a ? 1 : gbFar(lay, k, ms) + 2, k + .5]);
  if (!job.length) return; const [, k] = job.sort((x, y) => x[0] - y[0])[0], T = D.thresholds, ok = () => GG.wd === WD && WD.id === lay.id;
  gbBusy = true;
  const done = () => { gbBusy = false; if (!ok()) return mapSoon(); const now = MV.when != null ? MV.when : ms, [i, j] = bracket(lay.T, now); if (k === i || k === j || k === i + .5 || WD.tex.size === 1) mapSoon(); gbWant(WD, lay, now); };
  Promise.resolve(k % 1 ? lay.th[k - .5] : lay.tl[k] || loadTile(lay.files[k])).then(tl => { const px = tl.slice(0, lay.L * lay.plane);
    return gBakeOff({ px, rowOff: lay.rowOff, cols: lay.cols, L: lay.L, plane: lay.plane, nd: lay.nd, calm: CALM * 100, T: [T.light, T.moderate, T.severe].map(x => x * 100) }, [px.buffer]); })
    .then(r => { if (ok()) WD.tex.set(k, { t: gTex(r), w: r.w, h: r.h }); }, () => WD.bad.add(lay.files[k])).then(done);
}
function globeWorld(g, o) {                // false: this chip can't (the shapes near the route stand in)
  const gl = GG.gl, lay = o.lay3, LL = D.levels_fl, T = D.thresholds;
  if (GG.wd === undefined) try {
    const hp = gl.getShaderPrecisionFormat(gl.FRAGMENT_SHADER, gl.HIGH_FLOAT); if (!hp || hp.precision < 23 || !gl.getExtension("OES_standard_derivatives")) throw 0;
    const comp = (t, src) => { const x = gl.createShader(t); gl.shaderSource(x, src); gl.compileShader(x); if (!gl.getShaderParameter(x, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(x)); return x; }, pr = gl.createProgram();
    gl.attachShader(pr, comp(gl.VERTEX_SHADER, "attribute vec2 p; uniform vec4 V; varying vec2 q; void main() { q = V.xy + p * V.zw; gl_Position = vec4(p, 0.0, 1.0); }"));
    gl.attachShader(pr, comp(gl.FRAGMENT_SHADER, `#extension GL_OES_standard_derivatives : enable
      precision highp float;
      varying vec2 q; uniform mat3 A; uniform vec4 H; uniform vec4 G; uniform vec3 S; uniform vec4 M; uniform vec2 O;
      uniform sampler2D ta; uniform sampler2D tb; uniform sampler2D tl; uniform sampler2D tm; uniform float fr; uniform vec3 T; uniform vec3 c1; uniform vec3 c2; uniform vec3 c3; vec2 mv;
      // EDR x 400 at a place. H: FL a radius, lowest and highest FL, the share of the later map. G: west edge, south edge (radians), cells a radian, rows. S: the
      // picture's size, highest FL there is. tl: the tile a height is in and how far up it. mv: how far the rough air here moves to the next map (tm, M its size, O from the grid's corner to its), in cells; less and less from FL140 down to FL100 (flowShare)
      vec2 cell(vec3 P, float R) { return vec2(mod(atan(P.y, P.x) - G.x, 6.28318531), asin(clamp(P.z / R, -1.0, 1.0)) - G.y) * G.z; }
      float F(vec3 P) {
        float R = length(P); vec2 l = texture2D(tl, vec2(clamp((R - 1.0) * H.x, H.y, H.z) / S.z, 0.5)).xy * vec2(255.0, 3.0), c = cell(P, R); l.x = floor(l.x + 0.5);   // whole again: a phone's chip can give 1.9999 for tile 2, which would read past the picture's edge
        vec2 o = vec2(mod(l.x, 2.0) * S.x * 0.5, floor(l.x * 0.5) * G.w);
        vec2 my = mv * clamp(((R - 1.0) * H.x - 100.0) / 40.0, 0.0, 1.0), a = c - my * H.w, b = a + my; a = vec2(mod(a.x, 720.0) + 1.0, clamp(a.y, 0.5, G.w - 0.5)); b = vec2(mod(b.x, 720.0) + 1.0, clamp(b.y, 0.5, G.w - 0.5));
        vec4 w = clamp(1.0 - abs(l.y - vec4(0.0, 1.0, 2.0, 3.0)), 0.0, 1.0); float u = dot(texture2D(ta, (a + o) / S.xy), w), v = dot(texture2D(tb, (b + o) / S.xy), w);
        return (mix(u, v, H.w) + ${MORE} * H.w * (1.0 - H.w) * abs(u - v)) * 255.0;   // betweenMaps
      }
      vec3 at(float z) { return A * vec3(q, z); }
      float lit(float z) {                 // the tops in the key's colour, the sides darker
        vec3 P = at(z), u = normalize(P), e = normalize(cross(u, vec3(0.31, 0.2, 0.93))), n = cross(u, e); float a = 0.016, b = 22.0 / H.x;
        vec3 d = vec3((F(P + e * a) - F(P - e * a)) / a, (F(P + n * a) - F(P - n * a)) / a, (F(P + u * b) - F(P - u * b)) / b); return 0.7 + 0.3 * abs(d.z) / max(length(d), 1e-3);
      }
      void main() {
        float d = dot(q, q), Ro = 1.0 + H.z / H.x; if (d >= Ro * Ro) discard;
        float z0 = sqrt(max(Ro * Ro - d, 0.0)), z1 = d < 1.0 ? sqrt(1.0 - d) : -z0, z = z0, pz, n = floor(clamp((z0 - z1) * 90.0 * M.z, 20.0 * M.z, 56.0)), dz = (z0 - z1) / n;
        vec3 P = at((z0 + z1) * 0.5); vec2 c = cell(P, length(P)) + O; c = vec2(mod(c.x, 720.0), c.y) / 12.0; mv = (texture2D(tm, vec2(c.x + 1.0, c.y) / M.xy).xy * 255.0 - 128.0) / 8.0 * fr;
        float v = F(at(z0)), pv, vm = v, zm = z0; vec3 hit = vec3(z0), done = step(T, vec3(v)); vec2 deep = vec2(0.0);
        for (int i = 1; i <= 224; i++) {   // more looks along a line that grazes the edge of the globe, and up to four times as close (M.w, by the zoom) in air nearly moderate or severe: a small patch between two looks was missed on every other line and came out as a stack of slices
          if (done.z > 0.5 || !(z > z1)) break;
          pz = z; pv = v; z = max(z1, z - (v > mix(T.y - 14.0, T.z - 20.0, done.y) ? dz / M.w : dz)); v = F(at(z)); if (v > vm) { vm = v; zm = z; }
          vec3 now = step(T, vec3(v)) * (1.0 - done); hit = mix(hit, mix(vec3(pz), vec3(z), clamp((T - pv) / max(v - pv, 1e-3), 0.0, 1.0)), now); done += now; deep += clamp(((v + pv) * 0.5 - T.xy) / 6.0 + 0.5, 0.0, 1.0) * (pz - z);
        }
        vec3 on = max(done, clamp((vm - T) / clamp(fwidth(vm), 0.5, 4.0) + 0.5, 0.0, 1.0));   // soft edges a point wide, not steps; whole where it was met, or lines that looked at other depths than their neighbours show as pale hairlines
        if (on.x <= 0.0) discard; hit = mix(vec3(zm), hit, done);
        vec2 o = mix(vec2(0.1, 0.4), vec2(0.42, 0.88), 1.0 - exp(-deep * H.x * vec2(0.006, 0.012))) * on.xy;   // thin rough air is fainter than deep, so the land shows and what is deep stands out
        float h = done.z > 0.5 ? hit.z : done.y > 0.5 ? hit.y : hit.x, s = h >= z0 ? 1.0 : lit(h), a = o.x; vec3 col = c1 * o.x;   // lit once, for the worst there: the rest is behind or see-through
        col = mix(col, c2, o.y); a = mix(a, 1.0, o.y); col = mix(col, c3, on.z) * s; a = mix(a, 1.0, on.z);
        gl_FragColor = vec4(col, a);
      }`));
    gl.linkProgram(pr); if (!gl.getProgramParameter(pr, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(pr));
    const U = {}; for (const k of ["V", "A", "H", "G", "S", "M", "O", "ta", "tb", "tl", "tm", "fr", "T", "c1", "c2", "c3"]) U[k] = gl.getUniformLocation(pr, k);
    GG.wd = { pr, U, ap: gl.getAttribLocation(pr, "p"), tex: new Map(), flow: new Map(), bad: new Set(), id: null, px: 2.5e5, n: 0, ms: 1e9, gap: [], look: 1 };
    const lv = new Uint8Array(1024 * 4), top = LL[LL.length - 1], nt = Math.max(1, Math.ceil((LL.length - 1) / 3));   // height to tile and level: uneven levels in one look
    for (let i = 0; i < 1024; i++) { const [j0, j1, w] = bracket(LL, (i + 0.5) / 1024 * top), v = j0 + (j1 === j0 ? 0 : w), t = Math.min(nt - 1, Math.floor(v / 3)); lv[4 * i] = t; lv[4 * i + 1] = Math.round((v - 3 * t) * 85); lv[4 * i + 3] = 255; }
    GG.wd.tl = gTex({ out: lv, w: 1024, h: 1 }, gl.NEAREST); GG.wd.still = gTex({ out: new Uint8Array([128, 128, 0, 255]), w: 1, h: 1 });
  } catch (e) { GG.wd = null; }
  const WD = GG.wd; if (!WD) return false;
  gbWant(WD, lay, o.minute); if (!WD.tex.size) return true;
  let [t0, t1, wt] = bracket(lay.T, o.minute); const near = () => WD.tex.get([...WD.tex.keys()].filter(k => k % 1 === 0).sort((x, y) => Math.abs(lay.T[x] - o.minute) - Math.abs(lay.T[y] - o.minute))[0]);   // the nearest stands in while one is made
  let a = WD.tex.get(t0) || WD.tex.get(t1) || near(), b = WD.tex.get(t1) || a, far = 1; const F = a !== b && a === WD.tex.get(t0) && lay.flow && lay.flow[t0], U = WD.U, W = o.W, H = o.H;
  if (F && !WD.flow.has(t0)) WD.flow.set(t0, gTex(gFlowTex(F)));
  const mv = F && WD.flow.get(t0), half = t1 === t0 + 1 && a !== b && a === WD.tex.get(t0) && wt > 0 && WD.tex.get(t0 + .5);
  if (half) { far = .5; if (wt < .5) { b = half; wt *= 2; } else { a = half; wt = 2 * wt - 1; } }   // between a map and the one half way there is half the way
  const sc = Math.min(2, dprNow(true), Math.sqrt(WD.px / (W * H))), w = Math.min(GG.cv.width, Math.round(W * sc)), h = Math.min(GG.cv.height, Math.round(H * sc));   // as many lines of sight whether it moves or not
  gl.useProgram(WD.pr); gl.viewport(0, 0, w, h); gl.clearColor(0, 0, 0, 0); gl.clear(gl.COLOR_BUFFER_BIT); gl.disable(gl.DEPTH_TEST); gl.disable(gl.BLEND);
  gl.bindBuffer(gl.ARRAY_BUFFER, GG.b); gl.enableVertexAttribArray(WD.ap); gl.vertexAttribPointer(WD.ap, 2, gl.FLOAT, false, 0, 0);
  gl.activeTexture(gl.TEXTURE2); gl.bindTexture(gl.TEXTURE_2D, a.t); gl.activeTexture(gl.TEXTURE3); gl.bindTexture(gl.TEXTURE_2D, b.t); gl.activeTexture(gl.TEXTURE4); gl.bindTexture(gl.TEXTURE_2D, WD.tl); gl.activeTexture(gl.TEXTURE5); gl.bindTexture(gl.TEXTURE_2D, mv || WD.still); gl.uniform1i(U.ta, 2); gl.uniform1i(U.tb, 3); gl.uniform1i(U.tl, 4); gl.uniform1i(U.tm, 5); gl.uniform1f(U.fr, far); gl.uniform4f(U.M, FLOWW + 2, mv ? F.h : 1, WD.look, Math.max(1, Math.min(4, o.r / W * 1.4))); gl.uniform2f(U.O, (lay.lo0 + 180) / lay.step, (lay.la0 + FLOWLA) / lay.step);
  gl.uniform4f(U.V, (W / 2 - o.cx) / o.r, (o.cy - H / 2) / o.r, W / 2 / o.r, H / 2 / o.r); gl.uniformMatrix3fv(U.A, false, new Float32Array([...o.A.R, ...o.A.U, ...o.A.V]));
  gl.uniform4f(U.H, 100 / o.hOf(100), LL[0], v3TopFl(), a === b ? 0 : wt); gl.uniform4f(U.G, lay.lo0 * rad, lay.la0 * rad, 1 / (lay.step * rad), lay.ny); gl.uniform3f(U.S, a.w, a.h, LL[LL.length - 1]);
  for (let i = 0; i < 3; i++) { gl.uniform3fv(U["c" + (i + 1)], rgbOf(catColor(i + 1)).map(x => x / 255)); }
  gl.uniform3fv(U.T, [T.light, T.moderate, T.severe].map(x => x * 400 - 2)); const go = performance.now(); gl.drawArrays(gl.TRIANGLES, 0, 6);
  if (WD.n < 5) {                          // timed on the first pictures (the very first includes getting ready): as many points as it does in about a hundredth of a second
    gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(4)); if (WD.n) WD.ms = Math.min(WD.ms, performance.now() - go);
    if (++WD.n === 5) WD.px = Math.max(1e5, Math.min(4e5, 2.5e5 * 10 / WD.ms)); else mapSoon();
  } else {                                 // and fewer if pictures still come late one after another (a warm phone)
    const gap = go - WD.last; if (gap < 250) WD.gap.push(gap); if (WD.gap.length >= 12) { if (WD.gap.sort((x, y) => x - y)[6] > 34) { const lo = WIDE.matches && QL.n > 1 ? 6e4 : 1e5; if (WD.px <= lo) WD.look = 0.7; WD.px = Math.max(lo, WD.px * 0.7); } WD.gap = []; }
  }
  WD.last = go;
  g.drawImage(GG.cv, 0, GG.cv.height - h, w, h, 0, 0, W, H); return true;
}
// The 3D view's shapes (v3Field, v3Nets) standing on the globe: the same grid of places and heights, bent round the sphere by the
// shader, so turning, tilting, zooming and a new height only redraw; a new minute works them out again.
function globeShapes(o) {
  const gl = GG.gl, w = GG.cv.width, h = GG.cv.height, dpr = Math.min(2, dprNow(true));
  if (!GG.sf) {
    const comp = (t, src) => { const x = gl.createShader(t); gl.shaderSource(x, src); gl.compileShader(x); if (!gl.getShaderParameter(x, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(x)); return x; }, hp = "#ifdef GL_FRAGMENT_PRECISION_HIGH\nprecision highp float;\n#else\nprecision mediump float;\n#endif\n";
    const pr = gl.createProgram();
    gl.attachShader(pr, comp(gl.VERTEX_SHADER, `attribute vec3 p; attribute vec3 n; uniform mat3 A; uniform vec3 C; uniform vec2 S; uniform vec3 g0; uniform vec3 gd; uniform vec2 cut; varying vec3 q; varying float lit;
      void main() { vec3 a = g0 + p * gd; float h = clamp(a.z, cut.x, cut.y), cl = cos(a.y), sl = sin(a.y), co = cos(a.x), so = sin(a.x);   // a: longitude, latitude (radians), height
        vec3 u = vec3(cl * co, cl * so, sl), P = u * (1.0 + h), m = vec3(-so, co, 0.0) * n.x / (gd.x * max(cl, 0.05)) + vec3(-sl * co, -sl * so, cl) * n.y / gd.y + u * n.z / gd.z;
        q = vec3(dot(A[0], P), dot(A[1], P), dot(A[2], P)); m = normalize(m);
        lit = 0.72 + 0.28 * abs(dot(m, u));   // the tops in the key's colour, the sides darker
        gl_Position = vec4((C.x + C.z * q.x) / S.x * 2.0 - 1.0, 1.0 - (C.y - C.z * q.y) / S.y * 2.0, -q.z * 0.4, 1.0); }`));
    gl.attachShader(pr, comp(gl.FRAGMENT_SHADER, hp + `uniform vec4 col; varying vec3 q; varying float lit;
      void main() { float d = dot(q.xy, q.xy); if (d < 1.0 && q.z < sqrt(1.0 - d) - 0.0005) discard;   // round the back of the globe
        gl_FragColor = vec4(col.rgb * lit * col.a, col.a); }`));
    gl.linkProgram(pr); if (!gl.getProgramParameter(pr, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(pr));
    const U = {}; for (const k of ["A", "C", "S", "g0", "gd", "cut", "col"]) U[k] = gl.getUniformLocation(pr, k);
    GG.sf = { pr, U, p: gl.getAttribLocation(pr, "p"), n: gl.getAttribLocation(pr, "n"), b: [0, 1, 2].map(() => gl.createBuffer()) };
  }
  const lay = o.lay3, G = v3Region(lay), T = D.thresholds, SF = GG.sf, LL = D.levels_fl, key = [lay.id, o.minute, G.x0, G.x1, G.y0, G.y1, layHas(lay), v3Near()].join("|");
  if (!SF.mesh || SF.mesh.key !== key || SF.mesh.top !== v3TopFl()) {
    const F = SF.mesh && SF.mesh.key === key ? SF.mesh.F : v3Field(lay, o.minute, G); if (!F) return false; const m = { key, top: v3TopFl(), F, n: [] }, FC = v3Cut(F, m.top);
    [T.light, T.moderate, T.severe].forEach((t, i) => { const a = v3Nets(FC, t * 100); gl.bindBuffer(gl.ARRAY_BUFFER, SF.b[i]); gl.bufferData(gl.ARRAY_BUFFER, a, gl.STATIC_DRAW); m.n[i] = a.length / 6; }); SF.mesh = m;
  }
  const F = SF.mesh.F, U = SF.U, stp = lay.step, h0 = o.hOf(LL[0]);
  gl.useProgram(SF.pr); gl.uniformMatrix3fv(U.A, false, new Float32Array([...o.A.R, ...o.A.U, ...o.A.V])); gl.uniform3f(U.C, o.cx * dpr, o.cy * dpr, o.r * dpr); gl.uniform2f(U.S, w, h);
  gl.uniform3f(U.g0, (lay.lo0 + (G.x0 - F.q / 2) * stp) * rad, (lay.la0 + (G.y0 - F.q / 2) * stp) * rad, h0 - o.hOf(F.dfl)); gl.uniform3f(U.gd, F.q * stp * rad, F.q * stp * rad, o.hOf(F.dfl)); gl.uniform2f(U.cut, h0, o.hOf(v3TopFl()));
  gl.viewport(0, 0, w, h); gl.clearColor(0, 0, 0, 0); gl.clear(gl.COLOR_BUFFER_BIT); gl.enable(gl.DEPTH_TEST); gl.depthFunc(gl.LEQUAL); gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA); gl.disableVertexAttribArray(GG.ap); gl.enableVertexAttribArray(SF.p); gl.enableVertexAttribArray(SF.n);
  for (const [i, alpha] of [[0, 0.42], [1, 0.85], [2, 1]]) {   // each over the last and only its nearest face, as in the 3D view, so each keeps its colour
    if (!SF.mesh.n[i]) continue; const c = rgbOf(catColor(i + 1)).map(x => x / 255);
    gl.clear(gl.DEPTH_BUFFER_BIT); gl.bindBuffer(gl.ARRAY_BUFFER, SF.b[i]); gl.vertexAttribPointer(SF.p, 3, gl.FLOAT, false, 24, 0); gl.vertexAttribPointer(SF.n, 3, gl.FLOAT, false, 24, 12); gl.uniform4f(U.col, c[0], c[1], c[2], alpha);
    gl.colorMask(false, false, false, false); gl.drawArrays(gl.TRIANGLES, 0, SF.mesh.n[i]); gl.colorMask(true, true, true, true); gl.drawArrays(gl.TRIANGLES, 0, SF.mesh.n[i]);
  }
  gl.disableVertexAttribArray(SF.p); gl.disableVertexAttribArray(SF.n); return true;
}
// Your altitude (flight level) at the map's moment: through the climb and descent too, not only the cruise.
// Before takeoff or after landing, with the map at now, the cruise in the middle of the flight.
const layerYou = st => {
  const mm = mapMoment(st);
  if (mm.all) return altFl(st.dur / 2);    // 2 days: the cruise, whatever the time shown
  if (mm.set && mm.ring) return altFl(mm.tv);
  if (st.t >= 0 && st.t <= st.dur) return st.fl;
  return altFl(st.dur / 2);
};
const layerLevel = st => {                 // which flight level the layer shows: the slider's, else the one nearest your altitude
  const L = D.levels_fl, clip = v => Math.max(L[0], Math.min(L[L.length - 1], Math.round(v / 2) * 2));   // 200 ft steps, read between the levels
  return clip(S.layerFl != null ? S.layerFl : layerYou(st));
};
// Paths a followed flight flew, kept by the site's workflow (tools/tracks.py) from adsb.lol's archive. The site and its repository are public, so the files don't say which flights
// they are: the name and the key are both worked out from the flight number typed here (tools/vault.py does the same).
// A pair of airports ("LHR-JFK") has a file too, with the number of the flight followed on it.
const flightNo = n => String(n || "").replace(/\s+/g, "").toUpperCase();
const TKEY = load("wtd:trkey") || {};      // worked out once per flight: about a tenth of a second
async function trackKey(id) {              // its file name (the first 24 digits) and key
  if (!TKEY[id]) {
    const enc = t => new TextEncoder().encode(t), base = await crypto.subtle.importKey("raw", enc(id), "PBKDF2", false, ["deriveBits"]);
    const b = new Uint8Array(await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-512", salt: enc("wtd-tracks-1"), iterations: 200000 }, base, 384));
    TKEY[id] = [...b].map(x => x.toString(16).padStart(2, "0")).join(""); save("wtd:trkey", TKEY);
  }
  return TKEY[id];
}
// Android stops the page while another app is in front and cuts its connections, often without a word: what was being waited
// for then never answers. On coming back, requests and pauses made with live() and nap() end at once, so their loops look again.
const AWAY = { ac: new AbortController(), at: 0 };
const live = ms => { const c = new AbortController(), end = () => c.abort(new Error("no answer")); setTimeout(end, ms); AWAY.ac.signal.addEventListener("abort", end, { once: true }); return c.signal; };
const nap = ms => new Promise(r => { setTimeout(r, ms); AWAY.ac.signal.addEventListener("abort", r, { once: true }); });
addEventListener("visibilitychange", () => {
  if (document.visibilityState === "hidden") { AWAY.at = Date.now(); return; }
  if (!AWAY.at || Date.now() - AWAY.at < 3000) return;
  const old = AWAY.ac; AWAY.ac = new AbortController(); AWAY.at = 0; old.abort();
  if (starting) return void setTimeout(startWorld, 300);
  if (worldBusy || worldBad) setTimeout(() => { if ((worldBusy || worldBad) && WX && WF) buildWorld(); }, 300);   // a flight that was loading, or failed to
});
const trackUrl = k => `data/tracks/${k.slice(0, 24)}.bin`;
async function unseal(k, r) {              // a sealed file as fetched -> what is in it
  const d = new Uint8Array(await r.arrayBuffer()), key = await crypto.subtle.importKey("raw", Uint8Array.from(k.slice(32).match(/../g), x => parseInt(x, 16)), "AES-GCM", false, ["decrypt"]);
  const zip = await crypto.subtle.decrypt({ name: "AES-GCM", iv: d.subarray(0, 12) }, key, d.subarray(12));
  return JSON.parse(await new Response(new Blob([zip]).stream().pipeThrough(new DecompressionStream("gzip"))).text());
}
async function sealed(id) {                // what the site keeps under a flight number or a pair of airports; null when nothing
  const k = await trackKey(id), r = await fetch(trackUrl(k), { cache: "no-store", signal: live(8000) });
  if (r.status === 404) return null;
  if (!r.ok) throw new Error("HTTP " + r.status);
  return unseal(k, r);
}
// The same file straight from the branch the collecting run saves to, there minutes before the site is built again. It is put
// with the phone's saved data as if it came from the site, so the flight still has it offline. null when nothing.
async function stateFile(id) {
  const k = await trackKey(id), url = `https://api.github.com/repos/${REPO}/contents/tracks/${k.slice(0, 24)}.bin?ref=state`, t = ghTok();
  for (const auth of t ? [{ Authorization: "Bearer " + t }, {}] : [{}]) {
    const r = await fetch(url, { cache: "no-store", signal: live(5000), headers: { Accept: "application/vnd.github.raw+json", ...auth } }).catch(() => null);
    if (!r) continue;
    if (r.status === 404) return null;
    if (!r.ok) continue;
    const copy = r.clone(), j = await unseal(k, r);
    try { await (await caches.open("wtd-data")).put(new URL(trackUrl(k), location.href).href, new Response(await copy.arrayBuffer())); } catch (e) {}
    return j;
  }
  throw new Error("no answer from GitHub");
}
const trackSet = j => j && j.from && j.to && Array.isArray(j.tracks) ? j : null;
const TRKF = new Map();                   // files just collected (askTracks), before the site has them
const hasTracks = f => !!(f && (f.fetched || f.tracks.length));
async function trackFile(name, ready) {    // null if this flight isn't collected; ready: a promise of readyTracks, enough when it has this number's own paths
  const id = flightNo(name); if (TRKF.has(id)) return TRKF.get(id);
  const j = trackSet(await sealed(id)); if (hasTracks(j)) return j;
  const w = ready && await ready; if (w && !w.pair) return w;
  try { const n = trackSet(await stateFile(id)); if (n) return n; }   // collected since the site was last built?
  catch (e) { try { const c = await caches.match(new URL(trackUrl(await trackKey(id)), location.href).href); if (c) return trackSet(await unseal(await trackKey(id), c)) || j; } catch (e) {} }
  return j;
}
async function recentTracks(name, from, to) {
  const j = await trackFile(name);
  return j && j.from === from && j.to === to ? j : null;
}
// Every airline's flights of the last week, collected ahead (tools/all_routes.py), so most flights have their past routes at
// once: a small file per group of airport pairs. The answer has the shape of a followed flight's file; null when the pair isn't in it.
const WAYS = new Map();
function waysUrl(from, to) { let h = 0; for (const c of from + to) h = (h * 31 + c.charCodeAt(0)) % 1000003; return `data/ways/${h % 2048}.json`; }
function waysGet(from, to) {
  const u = waysUrl(from, to);
  if (!WAYS.has(u)) { const p = fetch(u, { signal: live(8000) }).then(r => { if (r.status === 404) return {}; if (!r.ok) throw new Error("HTTP " + r.status); return r.json(); }); WAYS.set(u, p); p.catch(() => WAYS.delete(u)); setTimeout(() => WAYS.delete(u), 3600e3); }
  return WAYS.get(u);
}
function unline(s) {                       // pairs of whole numbers from their text (Google's encoded polyline)
  const out = []; let i = 0, x = 0, y = 0;
  const next = () => { let b, k = 0, v = 0; do { b = s.charCodeAt(i++) - 63; v += (b & 31) * 2 ** k; k += 5; } while (b >= 32); return v & 1 ? -(v + 1) / 2 : v / 2; };
  while (i < s.length) { x += next(); y += next(); out.push([x, y]); }
  return out;
}
function waysOf(j, nm, from, to) {
  const P = (j || {})[from + to]; if (!P) return null;
  const rows = nm && P[nm] || [], tk = (r, other) => ({ day: Math.abs(r[0]) * 1000, src: "adsb.lol", ac: r[2], pts: unline(r[3]).map(([a, b]) => [a / 100, b / 100]), prof: unline(r[4]).map(([f, l]) => [f / 1000, l * 10]), ...(other ? { other: true } : {}) });
  const own = rows.filter(r => r[3]).map(r => tk(r)), at = t => t.pts.map(([lat, lon]) => ({ lat, lon })), good = t => trackOk(at(t)), rank = t => t.rk ?? (t.rk = (good(t) ? 20 : 0) + Math.round(trackCover(at(t)) * 10)), first = (a, b) => rank(b) - rank(a) || b.day - a.day;
  // the others: of each number the path heard best, the newest of equals; those that can be followed first
  const rest = Object.keys(P).filter(n => n !== nm).flatMap(n => P[n].filter(r => r[3]).map(r => tk(r, true)).sort(first).slice(0, n ? 1 : 4)).sort(first).slice(0, own.some(good) ? 4 : 8);
  if (!own.length && !rest.length) return null;
  return { flight: nm, from, to, fetched: 1, tracks: [...own, ...rest], levels: [], flown: rows.filter(r => r[0] > 0).map(r => [r[0], r[1] || null]), planes: rows.filter(r => r[2]).map(r => [Math.abs(r[0]) * 1000, r[2]]), pair: !own.length };
}
// Every path heard between two airports in those files, for borrow.
async function heardWays(from, to) { try { return Object.values((await waysGet(from, to))[from + to] || {}).flat().filter(r => r[3]).map(r => ({ day: Math.abs(r[0]) * 1000, pts: unline(r[3]).map(([a, b]) => [a / 100, b / 100]) })); } catch (e) { return []; } }
async function readyTracks(nm, from, to) { try { return waysOf(await waysGet(from, to), nm, from, to); } catch (e) { return null; } }
// Nobody was heard between two airports (none flies it nonstop, or no receiver heard both ends): what flights between airports near
// them flew (Hong Kong to New York JFK for Newark), without the parts by those airports. Tried on 5,900 pairs with a path of
// their own (23-29 Dec 2026): over 4,000 km, where such a path left the shortest one by over 500, it lay a median 150 km from the
// real one with the ends up to 600 km away, the shortest path 579. Under 4,000 km only airports within 100 km helped, from 300 km up.
// data/ways/pairs.json: "HKGJFK5…", every pair with a path to follow and how much of it was heard, in tenths (tools/all_routes.py).
let PAIRS = null;
async function nearTracks(from, to, max = 3) {
  const way = gcKm(from, to), far = way < 4000 ? 100 : 600; if (way < 300) return [];
  try {
    PAIRS = PAIRS || fetch("data/ways/pairs.json", { signal: live(8000) }).then(r => { if (!r.ok) throw new Error("HTTP " + r.status); return r.json(); });
    const all = await PAIRS, ap = await airports(), km = new Map(), hit = [];
    const off = (code, end) => { const k = code + end.code; if (!km.has(k)) { const a = ap.get(code); km.set(k, a ? gcKm(a, end) : 1e9); } return km.get(k); };
    for (let i = 0; i < all.length; i += 7) {
      const a = all.slice(i, i + 3), d = off(a, from); if (d > far) continue;
      const b = all.slice(i + 3, i + 6), e = off(b, to); if (e <= far && d + e > 0 && d + e < way / 4) hit.push({ a, b, d, e, s: d + e - 20 * all[i + 6] });
    }
    const got = await Promise.all(hit.sort((x, y) => x.s - y.s).slice(0, max).map(async h => {
      const w = await readyTracks("", h.a, h.b), A = ap.get(h.a), B = ap.get(h.b), keep = (p, X, x) => !x || gcKm({ lat: p[0], lon: p[1] }, X) > Math.max(60, 2 * x);
      return (w ? w.tracks : []).filter(t => fitsEnds(t, A, B)).slice(0, 2).map(t => ({ ...t, prof: null, pts: t.pts.filter(p => keep(p, A, h.d) && keep(p, B, h.e)), via: h.a + " \u2192 " + h.b, off: Math.round(h.d + h.e) }));
    }));
    return got.flat().filter(t => t.pts.length > 3);
  } catch (e) { PAIRS = null; return []; }
}
// A flight with no path of its pair to follow: GitHub adds it to the sealed list and asks OpenSky as well (tools/opensky.py,
// .github/workflows/track.yml, about 30 s), and the page reads the file from the branch the run saves to (stateFile). Meanwhile
// it shows the best guess. Needs the token from Setup; asked at most once in 6 h per flight. OPENSKY: the page's half of the switch.
const OPENSKY = true, TRK = load("wtd:trkask") || {}, TRKW = new Set(), TRKE = new Set();
function askTracks(nm, from, to, file) {    // true while an answer may still come
  const k = (nm || "") + " " + from + " " + to;
  if (!OPENSKY || !nm || TRKE.has(k) || (file && Date.now() / 1000 - (file.sky || 0) < 20 * 3600)) return false;
  if (!(TRK[k] && Date.now() - TRK[k] < 6 * 3600e3)) {
    if (!ghTok() || !navigator.onLine) return false;
    TRK[k] = Date.now();
    gh("/workflows/track.yml/dispatches", { method: "POST", body: JSON.stringify({ ref: "main", inputs: { flight: nm, from, to } }) })
      .then(() => save("wtd:trkask", TRK)).catch(() => { delete TRK[k]; TRKE.add(k); trkShow(null); });
  }
  if (!TRKW.has(k)) { TRKW.add(k); trkPoll(k, nm, from, to).finally(() => TRKW.delete(k)); }
  return true;
}
// The bar over the map while past routes are fetched: the GitHub run's progress, then the file. p: 0..1, null hides it; bad: the run failed.
let trkShut = false;                     // closed with its ×: stays closed until this fetch ends
function trkShow(p, bad) {
  const e = $("trkProg"); if (p == null) trkShut = false; e.hidden = p == null || (trkShut && !bad); if (p == null) return;
  if (!e.querySelector(".nx")) closeX(e, () => { trkShut = true; });
  e.querySelector("b").textContent = bad ? "Past routes: fetch failed" : `Fetching past routes ${Math.round(p * 100)}%`;
  e.classList.toggle("bad", !!bad); e.querySelector("i").style.width = Math.round(p * 100) + "%"; e.setAttribute("aria-valuenow", Math.round(p * 100));
}
async function trkPoll(k, nm, from, to) {
  const t0 = TRK[k], mine = () => WF && flightNo(WF.name) === nm && WF.from.code === from && WF.to.code === to && !TRKE.has(k);
  let bad = false, done = false;
  for (let i = 0; mine(); i++) {
    const age = Date.now() - t0;
    if (i % 3 === 2 && !done) try {        // how the run is doing, now and then
      const j = await gh(`/runs?per_page=10&created=${encodeURIComponent(">=" + new Date(t0 - 60000).toISOString())}`);
      const tr = (j.workflow_runs || []).find(r => /track\.yml$/.test(r.path || "") && r.event !== "schedule");
      if (tr && tr.status === "completed") { done = tr.conclusion === "success"; bad = !done; }
    } catch (e) {}
    trkShow(done ? 0.97 : 0.05 + 0.9 * (1 - Math.exp(-age / 20000)), bad); if (bad) { TRKE.add(k); break; }
    let f; const was = done; try { f = trackSet(await stateFile(nm)); } catch (e) {}
    if (f && f.from === from && f.to === to && f.sky * 1000 > t0 - 60000 || (was && f !== undefined)) {
      if (f) TRKF.set(nm, f); TRKE.add(k); trkShow(1); await new Promise(r => setTimeout(r, 300)); if (WF && flightNo(WF.name) === nm && WF.from.code === from && WF.to.code === to) buildWorld(); break;
    }
    if (age > 15 * 60000) { TRKE.add(k); break; }
    await nap(age < 120000 ? 2000 : 15000);
  }
  if (!bad) trkShow(null);
}
// Which airports a flight number means. One number can be listed for several routes (the
// list can be out of date), so a flight whose flown paths the site keeps wins over the list.
// listed: the site's track file or null; looked: the list's {from, to} or null (codes).
function chooseEnds(listed, looked) {
  if (listed && listed.from && listed.to) return { from: listed.from, to: listed.to, src: "listed", other: looked && (looked.from !== listed.from || looked.to !== listed.to) ? looked : null };
  return looked ? { from: looked.from, to: looked.to, src: "public", other: null } : null;
}
// A flown path that starts and ends at the right airports (within km), so a day the number
// flew somewhere else is never followed.
function fitsEnds(t, from, to, km = 150) {
  const p = t && t.pts; if (!Array.isArray(p) || !p.length || t.hand || t.via) return !!(p && p.length);
  const a = { lat: p[0][0], lon: p[0][1] }, b = { lat: p[p.length - 1][0], lon: p[p.length - 1][1] };
  return gcKm(a, from) <= km && gcKm(b, to) <= km;
}
// How much of a flown path receivers actually saw: legs shorter than 400 km, as a share of the whole.
// Can a flown path be followed? Receivers miss long stretches (over China and Central Asia nothing may be seen for
// 6,000 km), but the points either side still place the corridor far better than the shortest path, so a path is
// followed, joined across its gaps, unless one gap is most of the way. The oceans where the winds place it well don't count (windOcean).
function trackGap(path) {
  let big = 0, all = 0;
  for (let i = 1; i < path.length; i++) { const d = gcKm(path[i - 1], path[i]); all += d; if (d >= UNHEARD && !windOcean(path[i - 1], path[i])) big = Math.max(big, d); }
  return all ? big / all : 1;
}
const trackOk = path => trackGap(path) <= 0.75;
function trackCover(path) {
  let seen = 0, all = 0;
  for (let i = 1; i < path.length; i++) { const d = gcKm(path[i - 1], path[i]); all += d; if (d < UNHEARD) seen += d; }
  return all ? seen / all : 0;
}
// Recent flights (wtd:flights): one per flight number (or pair without one), newest first, none that landed
// over 12 h ago, at most 6. The chips leave out the flight on screen and show the number and day.
const wfKey = f => flightNo(f.name) || f.from.code + "-" + f.to.code;
function savedList() {
  const seen = new Set(), now = Date.now();
  return (load("wtd:flights") || []).filter(f => f && f.from && f.to && !(f.depMs + (f.dur || 0) * 60000 < now - 12 * 3600e3) && !seen.has(wfKey(f)) && seen.add(wfKey(f))).slice(0, 6);
}
const saveWF = () => {
  save("wtd:wf", WF);
  save("wtd:flights", [JSON.parse(JSON.stringify(WF)), ...savedList().filter(f => wfKey(f) !== wfKey(WF))].slice(0, 6)); showSaved();
};
const wfDay = f => new Date(f.depMs).toLocaleDateString([], { weekday: "short", day: "numeric" });
function showSaved() {
  const box = $("qSaved"), all = savedList(); box.textContent = ""; save("wtd:flights", all);
  for (const f of all) {
    const on = !!WF && wfKey(f) === wfKey(WF), pair = f.from.code + " → " + f.to.code, row = document.createElement("div"); row.className = "qr";
    const b = qRow({ icon: on ? "check" : "time", main: f.name ? flightNo(f.name) : pair, sub: f.name ? pair : "", side: wfDay(f), on }); b.classList.add("rf");
    b.addEventListener("click", () => { if (on) return openSheet(""); PICKN++; jumpTop = true; WF = f; save("wtd:wf", WF); fillFind(true); showSaved(); buildWorld(); });
    const x = document.createElement("button"); x.type = "button"; x.className = "ib del"; ico(x, "x", "", "Forget " + (f.name ? flightNo(f.name) : pair));
    x.addEventListener("click", () => { save("wtd:flights", savedList().filter(o => wfKey(o) !== wfKey(f))); if (on) { WF = null; save("wtd:wf", null); fillFind(true); qSay(""); } showSaved(); });
    row.append(b, x); box.append(row);
  }
  $("qRec").hidden = !all.length;
}
function fillFind(force) { $("qTrack").checked = WF ? WF.follow !== false : true; qSync(force); }
let jumpTop = false;                       // after a tap on a flight found or a recent one: close the sheet once the flight is up
const qSay = (t, bad) => { const m = $("qMsg"); m.textContent = t; m.classList.toggle("err", !!bad); m.setAttribute("role", bad ? "alert" : "status"); };
const guessDur = (a, b) => Math.round((35 + gcKm(a, b) / 840 * 60) / 5) * 5;
const soon = () => Math.ceil(Date.now() / 3e5) * 3e5;
// The departure a forecast list is read for: the flight's own; when it leaves after the last forecast time, as if
// it took off then (the rest is extrapolated, see extrapolator); a flight long past or unset leaves now.
function fcDep(T, depMs, dur) {
  const t1 = T[T.length - 1];
  if (depMs + dur * 60000 > Math.max(T[0], Date.now() - 864e5) && depMs < t1) return depMs;
  return depMs >= t1 ? t1 - TAXI_OUT * 60000 : soon();
}
let PICKN = 0;                             // the flight asked for last wins: an earlier look-up that answers late changes nothing
const within = (p, ms) => Promise.race([p, new Promise(r => setTimeout(r, ms, null))]);
async function lookUp(text) {
  const no = flightNo(text);
  if (!/^[A-Z0-9]{3,8}$/.test(no)) { qSay("Type a flight number such as BA117.", true); return; }
  qSay("Looking up " + no + "…"); const my = ++PICKN;
  try {
    const [listed, hits] = await Promise.all([within(trackFile(no).catch(() => null), 10000), within(numHits(no).catch(() => []), 10000)]), pub = (hits || []).find(h => h.exact);
    const ch = chooseEnds(listed, pub && { from: pub.a.code, to: pub.b.code });
    if (!ch) throw new Error(navigator.onLine ? `I couldn't find ${no}. Pick its two airports instead.` : "You're offline, so I can't look that up.");
    const from = await place(ch.from), to = await place(ch.to);
    if (my !== PICKN) return;
    const name = no, same = WF && WF.name === name && WF.from.code === from.code && WF.to.code === to.code;
    WF = { name, callsign: (pub && pub.f.cs) || null, from, to, depMs: same ? WF.depMs : soon(), dur: same ? WF.dur : guessDur(from, to),
           cruise: same ? WF.cruise : 370, follow: $("qTrack").checked, guess: same ? !!WF.guess : true, src: ch.src };
    jumpTop = true; fillFind(true); saveWF();
    await buildWorld(`${name}: ${from.code} → ${to.code}` + (ch.other ? ` (as flown; also listed ${ch.other.from} → ${ch.other.to}). ` : ". "));
  } catch (e) { if (my !== PICKN) return; jumpTop = false; qSay(e.message, true); }
}
// A flight between two airports. no: its number, if known; cs: its radio callsign, when it came from the list of flights.
async function showPair(from, to, no = "", cs = null) {
  PICKN++;
  const pair = WF && WF.from.code === from.code && WF.to.code === to.code, same = pair && (flightNo(WF.name) === no || !WF.guess);   // a time typed for this pair stays
  WF = { name: no, callsign: cs || (pair && flightNo(WF.name) === no ? WF.callsign : null), from, to, depMs: same ? WF.depMs : soon(),
         dur: pair ? WF.dur : guessDur(from, to), cruise: WF ? WF.cruise : 370, follow: $("qTrack").checked, guess: same ? !!WF.guess : true };
  if (no) WF.src = "pair";                 // these airports are the ones meant, whatever else the number flies
  jumpTop = true; fillFind(true); saveWF(); await buildWorld();
}
// When a flight usually leaves, from its takeoffs on recent days ([[takeoff, landing] in seconds]): the middle time of day,
// less the taxi, to 5 minutes; the first such time whose flight (dur minutes) hasn't landed yet at ms.
function usualDep(flown, dur, ms) {
  const d = 86400e3, t0 = flown[0][0] * 1000, mid = median(flown.map(f => ((f[0] * 1000 - t0) % d + 1.5 * d) % d - d / 2));
  const dep = Math.round((t0 + mid - TAXI_OUT * 60000) / 3e5) * 3e5;
  return dep + Math.ceil((ms - dur * 60000 - dep) / d) * d;
}
let worldBusy = false, worldBad = false;    // a flight is being loaded; the last one didn't load
async function buildWorld(lead = "") {
  if (!WX || !WF) return;
  WX = usualList(WX, WF); flightClock();
  worldBusy = true; worldBad = false;
  const run = ++worldRun, say = (t, bad) => { if (run === worldRun) qSay(lead + t, bad); };
  try {
    const T = WX.times.map(x => Date.parse(x.utc)), t1 = T[T.length - 1];
    const dep = fcDep(T, WF.depMs, WF.dur), arr = dep + WF.dur * 60000, inside = WF.depMs >= t1 || dep === WF.depMs;   // as pickFlight decides
    const want = i => !(T[i] < dep - 3 * 3600e3 || T[i] > arr + 3 * 3600e3);
    WX.times.forEach((x, i) => { if (want(i)) { loadTile(x.file).catch(() => {}); if (x.mid && i + 1 < T.length && want(i + 1)) loadTile(x.mid).catch(() => {}); } });   // all at once, while the paths are looked up
    let path = [WF.from, WF.to], tracks = [], flown = [], file = null, kind = "direct", how = "Shortest path.";
    const whole = t => { const p = t.pts.map(([lat, lon]) => ({ lat, lon })); if (t.via) p[p.length - 1].gs = 1; return [t.via ? { ...WF.from, gs: 1 } : WF.from, ...p, WF.to]; };   // gs: a guess, how flights between airports nearby would join this one's
    // only the airports typed: follow the listed flight that flies this pair, if there is one (tools/tracks.py's index)
    // (also when the number typed has no paths on this pair: a typo, or a number the public list knows another way)
    const follow = WF.follow !== false;
    let byPair = null, pairFile = null;
    const ready = follow ? readyTracks(flightNo(WF.name), WF.from.code, WF.to.code) : null;
    const named = follow && WF.name ? trackFile(WF.name, ready) : null; if (named) named.catch(() => {});   // all files at once
    if (follow) try { byPair = ((await sealed(WF.from.code + "-" + WF.to.code)) || {}).flight || null; } catch (e) {}
    let nm = flightNo(WF.name) || byPair;
    // a flight looked up before the site's own list won (WF.src unset): if the site flies this number on
    // another route from the same airport, that is the flight meant
    if (named && !WF.src) try {
      const f = await named; if (run !== worldRun) return;   // another flight was picked meanwhile: this one must not touch it
      if (f && f.from === WF.from.code && f.to !== WF.to.code) { const g = WF.dur === guessDur(WF.from, WF.to); WF.to = await place(f.to); WF.src = "listed"; if (g) WF.dur = guessDur(WF.from, WF.to); fillFind(); saveWF(); }
    } catch (e) {}
    if (nm) try { file = await (named || trackFile(nm)); if (file && (file.from !== WF.from.code || file.to !== WF.to.code)) file = null; } catch (e) { file = undefined; }
    const near = await ready; if (near && !near.pair && !(file && file.tracks.length)) file = near;
    if (file === null && byPair && byPair !== nm) try { pairFile = await recentTracks(byPair, WF.from.code, WF.to.code); if (pairFile) { file = pairFile; nm = byPair; } } catch (e) {}
    const good = t => t.hand || fitsEnds(t, WF.from, WF.to) && trackOk(whole(t));
    if (near && file !== near && near.tracks.some(good) && !(file && file.tracks.some(t => !t.other && good(t)))) {   // no path of its own to follow in the file kept for it: the best of what others on the route flew
      const f = file && file.tracks.length ? { ...file, tracks: [...file.tracks, ...near.tracks.filter(t => !file.tracks.some(o => o.day === t.day))] } : near;
      if (file && file === pairFile && f !== near) pairFile = f;
      file = f;
    }
    const none = follow && file !== undefined && !(file && file.tracks.some(good)), waitTr = none && askTracks(flightNo(WF.name), WF.from.code, WF.to.code, file);
    if (none) {                            // nobody to follow between these two airports: between others near them
      const more = await nearTracks(WF.from, WF.to);
      if (more.length) { const own = file && file !== pairFile; file = own ? { ...file, tracks: [...file.tracks, ...more] } : { flight: nm, from: WF.from.code, to: WF.to.code, fetched: 1, tracks: more, levels: [], flown: [], planes: [], pair: true }; if (!own) pairFile = null; }
    }
    if (run !== worldRun) return;
    if (file && file !== pairFile && Array.isArray(file.flown)) flown = file.flown;   // another number's paths, never its times
    const planes = file && file !== pairFile ? planesOf(file) : [];
    if (WF.guess && !WF.usual && flown.length) {   // no time given: the time it usually leaves, today's flight if it is still to land, else the next
      WF.depMs = usualDep(flown, WF.dur, Date.now()); WF.usual = true; saveWF(); return buildWorld(lead);
    }
    if (follow && !nm && !file) how = "No flight number: shortest path.";
    if (follow && (nm || file)) {
      say("Looking for this flight's recent paths…");
      try {
        if (file === undefined) throw new Error("no answer");
        const got = file;
        tracks = got ? got.tracks.filter(t => t && Array.isArray(t.pts) && t.pts.length && fitsEnds(t, WF.from, WF.to)) : [];
        tracks = [...tracks.filter(t => t.hand), ...tracks.filter(t => !t.hand).map(t => [(trackOk(whole(t)) ? 40 : 0) + (t.other ? 0 : 20) + Math.round(trackCover(whole(t)) * 10 - (t.off || 0) / 20), t]).sort((a, b) => b[0] - a[0] || b[1].day - a[1].day).map(x => x[1])];   // those that can be followed first (another flight's too, when this one's can't), then its own, the fullest, the newest
        if (tracks.length) {
          const flown = whole(tracks[0]), cover = trackCover(flown);
          if (tracks[0].hand) { path = flown; kind = "track"; throw { sparse: "Route: entered by hand.", done: true }; }
          if (!trackOk(flown)) throw { sparse: `Receivers on the ground saw only ${Math.round(cover * 100)}% of this flight's latest path, mostly near the airports, which is too little to follow. ` };
          path = flown; kind = "track";
          how = `Route: as ${tracks[0].via ? "flights " + tracks[0].via : file && file.pair || tracks[0].other ? "others on this route" : nm} flew on ${new Date(tracks[0].day).toLocaleDateString([], { weekday: "short", day: "numeric", month: "short" })}.`;
        } else {
          how = "No recent path seen. " + how;
        }
      } catch (e) { how = e.done ? e.sparse : (e.sparse || `Couldn't load flown paths (${e.message || "no answer"}). `) + how; }
    }
    const prof = !follow ? null : file && Array.isArray(file.levels) && file.levels.length ? file.levels
      : ((tracks.find(t => Array.isArray(t.prof) && t.prof.length > 3 && trackCover(whole(t)) >= 0.6) || {}).prof || null);
    // over the North Pacific and North Atlantic what no receiver heard goes by the winds
    const byHand = !!(tracks[0] && tracks[0].hand), later = tracks.filter(t => t.hand || trackOk(whole(t))).slice(0, 10), ocean = P => P.some((p, i) => i && gcKm(P[i - 1], p) >= UNHEARD && windOcean(P[i - 1], p));
    const windy = !byHand && ocean(path) || later.some(t => !t.hand && ocean(whole(t))), wd = windy ? await windsFor(dep, arr) : null, cr = prof && !WF.own ? median(prof.filter(q => q[0] > 0.25 && q[0] < 0.75).map(q => q[1])) || WF.cruise : WF.cruise;
    if (run !== worldRun) return;
    const heard = !follow || byHand ? [] : (await heardWays(WF.from.code, WF.to.code)).filter(t => t.pts.length > 3 && fitsEnds(t, WF.from, WF.to));
    const others = [...heard, ...(byHand ? [] : tracks.filter(t => !t.hand && !heard.some(o => Math.abs(o.day - t.day) < 6e5)))].map(whole);   // a flight in both counts once
    if (run !== worldRun) return;
    const sets = new Map(), fill = P => { const b = P.length > 2 ? borrow(P, others, sets) : { path: P }; return { ...windFill(b.path, wd, dep + TAXI_OUT * 60000, arr - TAXI_IN * 60000, cr), others: b.used }; };
    if (!byHand) { const w = fill(path); path = w.path; if (w.others) how += " Gaps: as others flew."; if (w.used) { if (kind === "track") how += " Dashed: a guess from the winds."; else { kind = "wind"; how = how.replace(/(No flight number: s|S)hortest path\.$/, "A guess from the winds."); } } }
    let route = densify(path), base = null, bent = null;
    const mv = {}; let was = null, lost = false;         // was: the map before, if wanted
    const L = WX.levels_fl, edr = [], cb = [], hi = [], pc = [], wxs = [], WL = WX.wx_planes ? WX.wx_levels_fl : null;
    if (bend && (bend.key !== WF.from.code + WF.to.code || Date.now() - bend.ts > 30 * 60000)) bend = null;
    const went = hereBend(route, herePlaces()), here = hereSig(); let hand = null;
    if (went.at.length) { route = went.route; hand = { d: went.at[went.at.length - 1].d }; how += " Through the positions you entered."; }
    if (bend) {                            // through where you really are
      base = route; bent = { d: bend.d, f: bend.f };
      route = bendBy(route, bend, Math.max(0, ...went.at.filter(a => a.f < bend.f - 0.002).map(a => a.f)));
      how += ` Your position is ${Math.round(bend.d)} km from that, so the forecast is read along a path through where you are.`;
    }
    // every route this flight is known to have flown, for the spread between them
    const alts = later.map(t => ({ day: t.day, hand: !!t.hand, route: densify(t.hand ? whole(t) : fill(whole(t)).path), edr: [] }));
    say("Loading the forecast…");
    for (let i = 0; i < T.length; i++) {
      const out = !want(i), t = out ? null : await loadTile(WX.times[i].file), hf = t && was && WX.times[i - 1].mid, th = hf ? await loadTile(hf).catch(() => null) : null;
      if (hf && !th) lost = true;
      edr.push(route.map(p => L.map((_, k) => out ? null : tileBumps(t, k, p.lat, p.lon))));
      cb.push(route.map(p => out ? null : tileValue(t, L.length, p.lat, p.lon, true)));
      hi.push(out ? null : route.map(p => L.map((_, k) => tileNear(t, k, p.lat, p.lon, 3))));
      pc.push(out || !WX.times[i].prev_run ? null : route.map(p => L.map((_, k) => tilePrev(t, k, p.lat, p.lon))));
      // below the official maps: cloud and icing at each wx level, then the weather at the ground (the worst in the 3x3 pixels)
      wxs.push(out || !WL ? null : route.map(p => [...WL, 0].map((_, k) => Math.round((tileValue(t, WX.wx_planes + k, p.lat, p.lon) || 0) * 100))));
      for (const a of alts) a.edr.push(a.route.map(p => L.map((_, k) => out ? null : tileBumps(t, k, p.lat, p.lon))));
      if (t && was && T[i] - T[i - 1] <= 3 * 3600e3) mv[i - 1] = stepsBetween(was, t, WX.times[i - 1].flow, route, L, th);
      was = t;
    }
    if (run !== worldRun) return;
    const uf = WX.times[WX.times.length - 1], uc = uf.usual && UCH.get(uf.file);
    const r3 = pts => pts.map(p => ({ lat: +p.lat.toFixed(3), lon: +p.lon.toFixed(3), ...(p.gs ? { gs: 1 } : {}) }));
    const d = {
      version: 2, world: true, from: WF.from, to: WF.to,
      default_flight: { flight: WF.name, from: WF.from.code, dep_utc: new Date(WF.depMs).toISOString(), duration_min: WF.dur, cruise_fl: WF.cruise, guess: !!WF.guess },
      corridor_km: 60, thresholds: WX.thresholds, levels_fl: L, times_utc: WX.times.map(x => x.utc), runs: uc ? null : WX.times.map(x => x.run),
      route: r3(route), edr, mv, cb, hi, pc, wx: WL ? wxs : null, wx_levels_fl: WL, est_below_fl: WX.est_below_fl || null, wind: null, sky: [], wind_levels_fl: null, wind_run: null, usual: uc ? route.map(p => usualAt(uc, p.lat, p.lon)) : null, tracks, flown, planes, route_kind: kind, base: base && r3(base), bend: bent || hand, here,
      alts: alts.map(a => ({ day: a.day, hand: a.hand, route: r3(a.route), edr: a.edr })), profile: WF.own ? null : prof,
      source: { kind: "wafs-maps", note: WX.note + " " + how, official_from_utc: WX.times[0].utc, official_to_utc: lastMap().utc,
                wafs_runs: [...new Set(WX.times.map(x => x.run))], run_utc: lastMap().run },
      generated_utc: WX.generated_utc, how, win: [dep, arr], sig: inside && !bent && file !== undefined && !waitTr && !lost && !(windy && !wd) ? worldSig() : null   // paths that failed to load: build again next time
    };
    try { localStorage.removeItem("wtd:flight:" + [d.from.code, d.to.code].sort().join("-")); } catch (e) {}
    setData(d); say(how); worldBusy = false;
    if (jumpTop) { jumpTop = false; qClear(); openSheet(SHEET === "fly" ? "" : SHEET); }   // only the search closes, not a page opened meanwhile
    makeLayer(run).then(() => { if (run === worldRun) mapSoon(); afterLoad(); snapSoon(); });
    addWinds(d, run);                      // the winds follow when they arrive, without reading the turbulence again
    const sw = "serviceWorker" in navigator && navigator.serviceWorker.controller, need = flightFiles(WX), wx = WX;
    $("dataMsg").textContent = `Forecast to ${day(Date.parse(lastMap().utc))}.`;
    if (sw) setTimeout(async () => {       // "saved" only once this flight's files are really in the store
      const ok = need.length > 0 && await allInStore("data/wafs/", need); if (run !== worldRun || wx !== WX) return;
      $("dataMsg").textContent = `Forecast to ${day(Date.parse(lastMap().utc))}. ` + (ok ? "Saved offline." : "Not saved offline yet.");
      if (ok) prunePost();
    }, 800);
  } catch (e) { if (run !== worldRun) return; worldBusy = false; worldBad = true; jumpTop = false; say(e.message || "Something went wrong.", true); afterLoad(); }
}
// A change in the "Your flight" card, when the flight came from the maps.
function worldEdited(id) {
  if (id === "fDep") { delete WF.guess; delete WF.usual; }
  if (id === "fDir" && F.rev) { [WF.from, WF.to] = [WF.to, WF.from]; WF.name = ""; WF.callsign = null; WF.depMs = F.depMs; }
  else if (id === "fDep") WF.depMs = F.depMs;
  else if (id === "fDur") WF.dur = F.dur;
  else if (id === "fCruise") { WF.cruise = F.cruise; WF.own = true; }
  else if (id === "fName") WF.name = F.name;
  fillFind(); saveWF(); buildWorld();
}
// What a built flight depends on: the forecast files and the flight. The same again means
// the saved flight is still right and only the map layer needs reading.
const BUILD = 23;                          // bump when buildWorld changes what it makes, so saved flights are built again
const worldSig = () => JSON.stringify([BUILD, WX && WX.generated_utc, WX && WX.times.map(x => x.file + (x.mid || "")).join(), WF, hereSig()]);
let layerFor = null, loaded = false;
function layerNow() {                      // the map layer for the saved flight, without building it again
  const run = ++worldRun; worldBusy = worldBad = false; layerFor = WX.generated_utc;
  makeLayer(run).then(() => { if (run === worldRun) mapSoon(); afterLoad(); snapSoon(); });   // only the map (and 3D) show the layer
  if (WN && !R.wind) addWinds(R, run);
}
function afterLoad() {                     // lists not needed to show a flight: fetched once it is up
  if (loaded) return; loaded = true; airports().catch(() => {}); loadAirportWx(); cityGet(); loadSigmets(); loadReports(); loadSat();
}
// Start from what the phone kept: when the saved flight was built from the saved list of
// forecast files, the map layer is drawn straight away, before the network answers.
function quickStart() {
  const wx = load("wtd:wx"); if (!wx || !R || !R.world || !R.sig || !WF) return;
  try { if (pool === null) warmPool(); } catch (e) { pool = false; }
  WX = usualList(wx, WF); if (R.sig !== worldSig()) { WX = null; return; }
  $("findCard").hidden = false; fillFind(); showSaved(); if (R.how) qSay(R.how);
  layerNow();
}
// The forecast files a flight needs (from a list of forecast or wind files): every time from 3 h before
// takeoff to 3 h after landing, as buildWorld reads them, and `late` hours more for a delay.
function flightFiles(list, late = 0) {
  if (!list || !Array.isArray(list.times) || !WF) return [];
  const T = list.times.map(x => Date.parse(x.utc)), t1 = T[T.length - 1];
  const dep = fcDep(T, WF.depMs, WF.dur), arr = dep + WF.dur * 60000;
  const has = i => i < T.length && !(T[i] < dep - 3 * 3600e3 || T[i] > arr + (3 + late) * 3600e3);
  return list.times.flatMap((x, i) => !has(i) ? [] : x.mid && has(i + 1) ? [x.file, x.mid] : [x.file]);
}
const inStore = async (dir, f) => { try { return !!(window.caches && await caches.match(new URL(dir + f, location.href).href)); } catch (e) { return false; } };
const allInStore = async (dir, fs) => (await Promise.all(fs.map(f => inStore(dir, f)))).every(Boolean);
// A new forecast list replaces the saved one only once the files the flight needs are here, unpack and are in the
// phone's store: fetched to the side first, so a refresh cut off part way leaves the last complete forecast in use.
async function stageRun(j) {
  const need = flightFiles(j, LATE);
  for (let i = 0; i < need.length; i += 2) await Promise.all(need.slice(i, i + 2).map(async f => {
    const r = await fetch("data/wafs/" + f, { signal: live(120000) }); if (!r.ok) throw new Error("HTTP " + r.status);
    const b = new Uint8Array(await r.arrayBuffer()), size = tileSize(f, j); if (/\.png$|usual\//.test(f)) return;
    let out; try { if (pool === false) throw 0; out = await unpackOff(b.slice(0).buffer, size); } catch (e) { out = await unpackRuns(b, size); }   // damaged or cut short: throws
    if (tiles.size >= 12) tiles.delete(tiles.keys().next().value);
    tiles.set(f, Promise.resolve(out));      // buildWorld reads it from here
  }));
  if ("serviceWorker" in navigator && navigator.serviceWorker.controller) for (let k = 0; ; k++) {   // the store is written just after each answer
    if (await allInStore("data/wafs/", need)) break;
    if (k >= 20) throw new Error("not saved"); await new Promise(r => setTimeout(r, 150));
  }
}
// Tells the offline helper which forecast and wind files are in use, so it can drop the rest; it drops
// nothing unless every file the flight needs is in the store.
function prunePost() {
  const c = "serviceWorker" in navigator && navigator.serviceWorker.controller; if (!c || !WX) return;
  c.postMessage({ prune: "data/wafs/", keep: WX.times.flatMap(x => x.mid ? [x.file, x.mid] : [x.file]), need: flightFiles(WX, LATE).filter(f => !/usual\//.test(f)) });
  if (WN) c.postMessage({ prune: "data/wind/", keep: WN.times.map(x => x.file), need: flightFiles(WN) });
}
let stageFailed = false; const LATE = 6;   // hours of delay a saved forecast covers
let starting = false;                       // the list of forecasts, or a newer forecast, is on its way
// With no flight yet: the world's turbulence for the two days NOAA's maps cover, over your part of the world (told by the phone's
// time zone). D and R stand in for a flight and are marked none, so the map, globe, sliders and layers work as they do with one.
function worldShow() {
  if (D && !D.none || WX.times.length < 2) return;
  const lon = Math.max(-170, Math.min(170, -new Date().getTimezoneOffset() / 4)), now = new Date().toISOString(), pt = d => ({ t: d < 0 ? 0 : 60, lat: 5 + d, lon: lon + d, fl: 360, edr: WX.levels_fl.map(() => null) }), end = { code: "", name: "", lat: 5, lon }, last = WX.times[WX.times.length - 1];
  const both = { none: true, from: end, to: end, thresholds: WX.thresholds, levels_fl: WX.levels_fl, est_below_fl: WX.est_below_fl || null, corridor_km: 60, generated_utc: WX.generated_utc, source: { note: WX.note, run_utc: last.run } };
  if (!D && !$("sh-fly").hidden) SHEET = "fly";   // the search stood in and may be in use: the map waits behind it
  D = { ...both, version: 1, flight: "", dep_utc: now, duration_min: 60, cruise_fl: 360, points: [pt(-1), pt(1)], home: { lat: 25, lon } };
  R = { ...both, world: true, wind_levels_fl: WN && WN.levels_fl };
  const run = ++worldRun; layerFor = WX.generated_utc; render();
  makeLayer(run).then(() => { if (run === worldRun) mapSoon(); afterLoad(); });
}
async function startWorld() {
  starting = true;
  try {
    const r = await fetch("data/wafs/index.json", { cache: "no-store", signal: live(30000) }); if (!r.ok) return false;
    const j = await r.json(); if (!j || !Array.isArray(j.times) || !j.times.length) return false;
    const old = WX || load("wtd:wx"), was = old && WF ? flightFiles(old) : [];
    stageFailed = false;
    if (old && Array.isArray(old.times) && j.generated_utc !== old.generated_utc && was.length && await allInStore("data/wafs/", was)) {
      try { await stageRun(usualList(j, WF)); } catch (e) { stageFailed = true; }   // offline (the cached list) or cut off: keep the saved one
    }
    if (stageFailed) { WX = usualList(old, WF); tiles.clear(); } else { WX = usualList(j, WF); save("wtd:wx", j); }
  } catch (e) { return !!WX; } finally { starting = false; }
  $("findCard").hidden = false; fillFind(); showSaved(); windsIn = loadWinds(); if (loaded) { loadAirportWx(); loadSigmets(); loadReports(); loadSat(); }   // a check for a new forecast: the small lists again too
  $("dataMsg").textContent = `Forecast to ${day(Date.parse(lastMap().utc))}.` +
    (stageFailed ? ` A newer forecast didn't finish downloading; using the saved one, copied ${fromNow(Date.parse(WX.generated_utc))}.` : "");
  if (WF && WF.from && WF.to) {
    if (R && R.world && R.sig && R.sig === worldSig()) { if (R.how) qSay(R.how); if (layerFor !== WX.generated_utc) layerNow(); }   // nothing new: keep the flight
    else buildWorld();
  } else { airports().catch(() => {}); qSay(""); worldShow(); }   // for the suggestions; runways once a flight is up
  return true;
}
[1, 2, 3].forEach(k => autoComplete("ifeP" + k, a => `${a.name} (${a.code})`, () => {
  const P = D && D.points ? D.points.filter((_, i) => i % 4 === 0) : null;
  return P && P.length ? a => Math.min(...P.map(p => gcKm(p, a))) : null;
}));
// Once two airports are chosen, start fetching the forecast files that flight would
// need, so a tap has less to wait for. They are the same files it asks for, fetched once.
function prefetchPair(a, b) {
  waysGet(a.code, b.code).catch(() => {});
  if (!WX) return;
  const T = WX.times.map(x => Date.parse(x.utc)), same = WF && WF.from.code === a.code && WF.to.code === b.code;
  const dur = same ? WF.dur : guessDur(a, b), dep = fcDep(T, same ? WF.depMs : 0, dur), arr = dep + dur * 60000;
  const want = i => T[i] >= dep - 3 * 3600e3 && T[i] <= arr + 3 * 3600e3;
  WX.times.forEach((x, i) => { if (want(i)) { loadTile(x.file).catch(() => {}); if (x.mid && want(i + 1)) loadTile(x.mid).catch(() => {}); } });
}
// The flight search, route first (24 Dec, Ryan picked B of three drawings): the two airports as big buttons with a swap, then
// every flight between them as buttons by airline, and Any flight for the route alone. While the airports are those of the
// flight on screen only its number shows, with Other flights beside it. A number box at the foot finds a flight by its number
// or the start of one. The numbers come from the site's lists (tools/flight_numbers.py; public, without a schedule, so some no
// longer fly); the flight the site keeps past routes for comes first. Without the lists, Any flight still works.
const FNO = new Map(), Q_MAX = 60, Q_CAP = 9, QE = { qFrom: null, qTo: null }, QALL = new Set();
let QN = 0, QHIT = [], QGO = null, QP = Promise.resolve(), QPICK = false, QMODE = "", QFN = 0;
function numFile(name, dir = "flights") {
  const u = `data/${dir}/${name}.json`;
  if (!FNO.has(u)) {
    const p = fetch(u, { signal: live(15000) }).then(r => { if (!r.ok) throw new Error("HTTP " + r.status); return r.json(); });
    p.catch(() => FNO.delete(u)); FNO.set(u, p);
  }
  return FNO.get(u);
}
// The flights between two airports in a letter's file, by airline: [{name, list: [{no: "BA117", cs: "BAW117"}]}], the one with
// most first, four-figure numbers (mostly freight and extra flights) after the rest.
function numParse(j, from, to) {
  const s = ((j.from || {})[from] || {})[to]; if (!s) return [];
  return s.split("|").map(p => {
    const [al, name] = j.airlines[p.slice(0, 3)], n = p.slice(3).split(",").map(Number).sort((a, b) => (a > 999) - (b > 999) || a - b);
    return { usual: n.filter(x => x < 1000).length, name, list: n.map(x => ({ no: al + x, cs: p.slice(0, 3) + x })) };
  }).sort((a, b) => b.usual - a.usual);
}
// Cities with more than one airport, to search all of them at once (28 Dec): {code, name, all: [airports]}. The code is the one
// airlines use for the city; where that is also one of its airports', or hardly known, it is the main airport's with a +.
const AREA_LIST = "LON London LHR LGW STN LTN LCY SEN|PAR Paris CDG ORY BVA|TYO Tokyo HND NRT|OSA Osaka KIX ITM UKB|SPK Sapporo CTS OKD|NYC New York JFK EWR LGA|CHI Chicago ORD MDW|WAS Washington IAD DCA BWI|MIL Milan MXP LIN BGY|ROM Rome FCO CIA|SEL Seoul ICN GMP|BJS Beijing PEK PKX|MOW Moscow SVO DME VKO ZIA|STO Stockholm ARN BMA NYO VST|BUE Buenos Aires EZE AEP|RIO Rio de Janeiro GIG SDU|SAO Sao Paulo GRU CGH VCP|JKT Jakarta CGK HLP|YTO Toronto YYZ YTZ YHM|YMQ Montreal YUL YHU|REK Reykjavik KEF RKV|TCI Tenerife TFS TFN|BUH Bucharest OTP BBU|BHZ Belo Horizonte CNF PLU|SHA+ Shanghai PVG SHA|BKK+ Bangkok BKK DMK|KUL+ Kuala Lumpur KUL SZB|IST+ Istanbul IST SAW|TPE+ Taipei TPE TSA|MEX+ Mexico City MEX NLU TLC|DXB+ Dubai DXB DWC|IAH+ Houston IAH HOU|DFW+ Dallas DFW DAL|MIA+ Miami MIA FLL|LAX+ Los Angeles LAX BUR SNA ONT LGB|SFO+ San Francisco SFO OAK SJC|CTU+ Chengdu CTU TFU|MEL+ Melbourne MEL AVV|OSL+ Oslo OSL TRF|BFS+ Belfast BFS BHD|BRU+ Brussels BRU CRL|WAW+ Warsaw WAW WMI|THR+ Tehran IKA THR|NBO+ Nairobi NBO WIL|JNB+ Johannesburg JNB HLA|DEL+ Delhi DEL DXN|BOM+ Mumbai BOM NMI|GOI+ Goa GOI GOX|MNL+ Manila MNL CRK|MCO+ Orlando MCO SFB|SEA+ Seattle SEA PAE|PHX+ Phoenix PHX AZA|GLA+ Glasgow GLA PIK|VCE+ Venice VCE TSF|NGO+ Nagoya NGO NKM";
let AREAS = null;
function areas(ap) {
  return AREAS = AREAS || new Map(AREA_LIST.split("|").map(t => { const [, code, name, m] = /^(\S+) (.+?)((?: [A-Z]{3})+)$/.exec(t); return [code, { code, name, all: m.trim().split(" ").map(c => ap.get(c)).filter(Boolean) }]; }));
}
const members = e => e.all || [e];
const fold = t => String(t || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
const NICK = { okinawa: "OKA", bali: "DPS", hokkaido: "CTS", hawaii: "HNL", saigon: "SGN", dakar: "DSS" };   // places known by a name their main airport's town doesn't have
const LANDS = { uk: "united kingdom", england: "united kingdom", britain: "united kingdom", usa: "united states", us: "united states", america: "united states", uae: "united arab emirates", korea: "south korea" };
const pairTxt = (a, b) => a.code + " → " + b.code;
async function keptNo(no) {                 // the past routes the site keeps under a number: its airports, and when it usually leaves
  try { const f = await trackFile(no), ap = await airports(), a = f && ap.get(f.from), b = f && ap.get(f.to); if (!a || !b) return null;
    return { no, a, b, side: Array.isArray(f.flown) && f.flown.length ? "usually " + clock(usualDep(f.flown, guessDur(a, b), Date.now())) : "" }; } catch (e) { return null; }
}
const settled = () => !!WF && !QPICK && !!QE.qFrom && !!QE.qTo;
// the airports back to those of the flight on screen; not while others are being chosen, unless told to
function qSync(force) {
  if (QPICK && !force) return;
  QPICK = false; QE.qFrom = WF ? WF.from : null; QE.qTo = WF ? WF.to : null; QALL.clear(); endsDraw(); flyDraw();
}
function endsDraw() {
  for (const id of ["qFrom", "qTo"]) { const a = QE[id], el = $(id); if (document.activeElement !== el || !QMODE) el.value = a ? a.code : ""; if (document.activeElement !== el || !QMODE) $(id + "N").textContent = a ? (a.all ? "All " : "") + a.name : ""; }
}
function qMode(m) {                         // "ends" while an airport is typed, "no" while a number is: only what it finds shows
  QMODE = m; $("sh-fly").dataset.mode = m; if (!m) { QN++; QHIT = []; QGO = null; $("qOut").textContent = ""; }
}
function endSet(id, a) {
  if (QE[id] !== a && !(QE[id] && a && QE[id].code === a.code)) { QE[id] = a; QPICK = true; QALL.clear(); }
  qMode(""); endsDraw(); flyDraw();
}
async function flyDraw() {                  // the flights between the two airports
  const my = ++QFN, box = $("qFly"), a = QE.qFrom, b = QE.qTo; $("sh-fly").classList.toggle("picking", !settled());
  if (!a || !b || a.code === b.code) { box.textContent = ""; if (a && b) qSay("Those are the same airport.", true); return; }
  if ($("qMsg").classList.contains("err")) qSay(QPICK ? "" : R && R.how || "");
  const btn = (text, cls, icon, title, go) => { const x = document.createElement("button"); x.type = "button"; x.className = "fb " + cls; x.title = title; x.setAttribute("aria-label", title);
    if (icon) x.innerHTML = `<svg class="i" aria-hidden="true"><use href="#i-${icon}"/></svg>`; const s = document.createElement("span"); s.textContent = text; x.append(s); x.addEventListener("click", go); return x; };
  const grid = (label, items) => { const g = document.createElement("div"); g.className = "fg"; g.append(...items); if (!label) return [g]; const h = document.createElement("div"); h.className = "sub"; h.textContent = label; return [h, g]; };
  const more = (key, n, name) => btn("+" + n, "more", "", `All ${n + Q_CAP - 1} of ${name}`, () => { QALL.add(key); flyDraw(); });
  if (a.all || b.all) return areaDraw(my, box, a, b, btn, grid, more);
  const any = btn("Any flight", "", "", "Any flight, " + pairTxt(a, b), () => showPair(a, b)); any.id = "qAny";
  if (settled()) {
    box.replaceChildren(...grid("", [btn(flightNo(WF.name) || "Any flight", "on", "check", "This flight", () => openSheet("")), btn("Other flights", "two", "", "Other flights between these airports", () => { QPICK = true; flyDraw(); })])); return;
  }
  if (box.dataset.k !== pairTxt(a, b) || !box.querySelector("#qAny")) box.replaceChildren(any);
  box.dataset.k = pairTxt(a, b); prefetchPair(a, b);
  const [als, k] = await Promise.all([numFile(a.code[0]).then(j => numParse(j, a.code, b.code)).catch(() => []), sealed(a.code + "-" + b.code).then(p => p && flightNo(p.flight)).catch(() => null)]);
  if (my !== QFN) return;
  if (k) {                                  // past routes: first in its airline, and that airline first
    const i = als.findIndex(g => g.list.some(f => f.no === k)), g = i < 0 ? { name: "", list: [{ no: k }] } : als.splice(i, 1)[0];
    g.list.sort((x, y) => (y.no === k) - (x.no === k)); als.unshift(g);
  }
  const now = WF && WF.from.code === a.code && WF.to.code === b.code ? flightNo(WF.name) : "", out = [];
  for (const g of als) {
    const all = QALL.has(g.name) || g.list.length <= Q_CAP, L = all ? g.list : g.list.slice(0, Q_CAP - 1), it = L.map(f => btn(f.no, f.no === now ? "on" : "", f.no === k ? "track" : "", (g.name + " " + f.no).trim() + (f.no === k ? ", with past routes" : ""), () => showPair(a, b, f.no, f.cs || f.no)));
    if (!all) it.push(more(g.name, g.list.length - L.length, g.name));
    out.push(...grid(g.name, it));
  }
  box.replaceChildren(...out, any);
}
// The same with a whole city at one end or both: a part for each pair of airports with flights, most flights first.
async function areaDraw(my, box, a, b, btn, grid, more) {
  const key = pairTxt(a, b), P = [], any = (x, y) => btn("Any flight", "any", "", "Any flight, " + pairTxt(x, y), () => showPair(x, y));
  if (box.dataset.k !== key) box.textContent = "";
  box.dataset.k = key;
  for (const x of members(a)) for (const y of members(b)) if (x !== y) P.push({ x, y });
  await Promise.all(P.map(async p => { const als = await numFile(p.x.code[0]).then(j => numParse(j, p.x.code, p.y.code)).catch(() => []); p.list = als.flatMap(g => g.list.map(f => ({ ...f, name: g.name }))); }));
  if (my !== QFN) return;
  const L = P.filter(p => p.list.length).sort((p, q) => q.list.length - p.list.length), out = [];
  for (const { x, y, list } of L.length ? L : P.slice(0, 1)) {
    const t = pairTxt(x, y), all = QALL.has(t) || list.length <= Q_CAP, now = WF && WF.from.code === x.code && WF.to.code === y.code ? flightNo(WF.name) : "";
    const it = (all ? list : list.slice(0, Q_CAP - 1)).map(f => btn(f.no, f.no === now ? "on" : "", "", f.name + " " + f.no + ", " + t, () => showPair(x, y, f.no, f.cs)));
    if (!all) it.push(more(t, list.length - Q_CAP + 1, t));
    out.push(...grid(t, [...it, any(x, y)]));
  }
  box.replaceChildren(...out);
}
const flyRow = (a, b, f) => ({ icon: f.kept ? "track" : "takeoff", on: f.kept, main: f.no, sub: [pairTxt(a, b), f.name].filter(Boolean).join(" · "), side: f.side, go: () => showPair(a, b, f.no, f.cs) });
// What a place box finds: whole cities, airports by code or name, then by town or country, those with the most flights to or
// from the other end first; with nothing typed yet, where one can fly from there. n: flights by airport; info: site/apinfo.json.
function endRows(id, ap, text, n, info) {
  const num = a => members(a).reduce((s, x) => s + (n.get(x.code) || 0), 0), by = (x, y) => num(y) - num(x), code = text.toUpperCase(), q = fold(text), at = t => (" " + fold(t).replace(/[^a-z0-9]+/g, " ")).includes(" " + q);
  const row = (a, sub) => { const k = num(a); return { icon: "pin", main: a.name, sub: a.all ? a.code + " · " + a.all.map(x => x.code).join(" ") : a.code + (sub ? " · " + sub : ""), side: k ? k + (k > 1 ? " flights" : " flight") : "", go: () => endPick(id, a) }; };
  if (!text) return { rows: [...n.keys()].map(c => ap.get(c)).sort(by).slice(0, Q_MAX).map(a => row(a)), enter: null };
  const L = suggest(ap, text, 60).filter(a => !a.quiet || num(a) || a.code === code || a.icao === code).sort((x, y) => (y.code === code) - (x.code === code) || by(x, y)).slice(0, 12), exact = L[0] && (L[0].code === code || L[0].icao === code) ? [L.shift()] : [];
  const city = q.length < 2 ? [] : [...areas(ap).values()].filter(c => c.all.length > 1 && (c.code === code || at(c.name)));
  const town = [], land = [], want = LANDS[q] || q; let whole = false;
  if (info && (q.length > 2 || LANDS[q])) for (const c in info) {
    const a = ap.get(c), [, t, l, z] = info[c]; if (!a || (a.quiet && !num(a))) continue;
    if (q.length > 2 && at(t)) town.push(a);
    if (z !== "S" && fold(l).startsWith(want)) { land.push(a); if (fold(l) === want) whole = true; }
  }
  const hubs = [...HUBS].reverse(), big = a => 2 * hubs.indexOf(a.code) + (info[a.code][3] === "L" ? 1 : 0), order = (x, y) => by(x, y) || big(y) - big(x) || (x.name < y.name ? -1 : 1);
  town.sort(order); land.sort(order);
  const nick = q.length > 3 && Object.keys(NICK).find(k => k.startsWith(q)), known = nick && ap.get(NICK[nick]);
  const near = [...(known ? [[known]] : []), ...[...new Set([...city.flatMap(c => c.all), ...L])].sort(by).map(a => [a]), ...town.slice(0, 12).map(a => [a, info[a.code][1]])], far = land.slice(0, Q_MAX).map(a => [a]), seen = new Set();
  const rows = [...exact.map(a => [a]), ...city.map(a => [a]), ...(whole ? [...far, ...near] : [...near, ...far])].filter(([a]) => !seen.has(a.code) && seen.add(a.code) && (!a.quiet || a === exact[0] || num(a))).map(([a, sub]) => row(a, sub));
  return { rows, enter: whole && !exact.length && !city.length ? null : rows[0] };   // a country is too wide for Enter to choose from
}
async function endFind(id, text, put) {
  const ap = await airports(), o = QE[id === "qFrom" ? "qTo" : "qFrom"], n = new Map();
  if (text && put) put(endRows(id, ap, text, n, API));   // local airport matches at once while the lists load
  const add = async x => { const f = ((await numFile(x.code[0]).catch(() => ({}))).from || {})[x.code]; for (const c in f || {}) if (ap.has(c)) n.set(c, (n.get(c) || 0) + f[c].split(/[|,]/).length); };
  const [info] = await Promise.all([text ? apInfoLoad() : API, ...(o ? members(o).map(add) : [])]);
  return endRows(id, ap, text, n, info);
}
// The flights whose number starts as typed (BA11, or BAW11): the ones really flown in the last week (data/ways/no<character>.json,
// tools/all_routes.py), then the others on the list, which has some that no longer fly. exact: that very number.
async function numHits(text) {
  const m = /^([A-Z0-9]{2}|[A-Z]{3})(\d{0,4})$/.exec(flightNo(text)); if (!m) return [];
  const two = m[1].length < 3 ? m[1] : ((await numFile("index").catch(() => ({}))).codes || {})[m[1]] || m[1];
  const [ap, lists, flown] = await Promise.all([airports(), numFile("no" + two[0]).catch(() => ({})), numFile("no" + two[0], "ways").catch(() => ({}))]), q = m[2].replace(/^0+/, ""), hit = new Map();
  const add = (al, icao, name, s, was) => { for (const x of s ? s.split(",") : []) {
    const n = x.slice(0, -6), a = ap.get(x.slice(-6, -3)), b = ap.get(x.slice(-3)), k = al + x; if (!n.startsWith(q) || !a || !b) continue;
    const h = hit.get(k); if (h) h.flown = h.flown || was; else hit.set(k, { a, b, n: +n, exact: n === q, flown: was, f: { no: al + n, cs: icao ? icao + n : null, name } }); } };
  const mine = Object.entries(lists).filter(([icao, [al]]) => m[1] === (m[1].length > 2 ? icao : al));
  for (const [icao, [al, name, s]] of mine) add(al, icao, name, s, false);
  add(two, mine.length === 1 ? mine[0][0] : "", mine.length === 1 ? mine[0][1][1] : "", flown[two], true);
  return [...hit.values()].sort((x, y) => y.exact - x.exact || (x.n > 999) - (y.n > 999) || x.n - y.n || y.flown - x.flown);
}
async function numFind(text) {              // those, after the one the site keeps past routes of
  const no = flightNo(text), full = /^(?=.*\d)[A-Z0-9]{3,8}$/.test(no);
  const [all, kept] = await Promise.all([numHits(no), full ? keptNo(no) : null]), hit = all.filter(h => !(kept && h.exact && kept.a === h.a && kept.b === h.b));
  const rows = hit.slice(0, Q_MAX).map(h => flyRow(h.a, h.b, h.f)), exact = hit.some(h => h.exact);
  if (kept) rows.unshift({ ...flyRow(kept.a, kept.b, { ...kept, kept: true }), go: () => lookUp(no) });
  return { rows, enter: kept || exact ? rows[0] : null };
}
function qRow({ icon, main, sub, side, on }) {
  const b = document.createElement("button"), t = document.createElement("span"), m = document.createElement("b"); b.type = "button"; b.className = "q1" + (on ? " cur" : "");
  b.innerHTML = `<svg class="i" aria-hidden="true"><use href="#i-${icon}"/></svg>`; m.textContent = main; t.append(m); b.append(t);
  if (sub) { const s = document.createElement("small"); s.textContent = sub; t.append(s); }
  if (side) { const e = document.createElement("em"); e.textContent = side; b.append(e); }
  return b;
}
function qRun(el, fresh) {              // fresh: the box was only tapped, so what it holds is not a search
  const my = ++QN, id = el.id, text = fresh ? "" : el.value.trim(); qMode(id === "qNo" ? "no" : "ends"); $("qX").hidden = !$("qNo").value; QHIT = []; QGO = null; if ($("qMsg").classList.contains("err")) qSay("");
  if (!text && id === "qNo") { $("qOut").textContent = ""; QP = Promise.resolve(); return; }
  const put = got => {
    if (my !== QN || !got) return;
    QHIT = got.rows; QGO = got.enter; const box = $("qOut"); box.textContent = "";
    for (const h of QHIT) { const b = qRow(h); b.addEventListener("click", () => qPick(h)); box.append(b); }
    if (!QHIT.length && text) box.innerHTML = `<div class="sub">Nothing found.${id === "qNo" ? " Try its two airports." : ""}</div>`;
  };
  QP = new Promise(r => setTimeout(r, id === "qNo" ? 120 : 0)).then(() => my === QN ? (id === "qNo" ? numFind(text) : endFind(id, text, put)) : null).catch(() => ({ rows: [] })).then(put);
}
function qPick(h) { document.activeElement.blur(); h.go(); }
function endPick(id, a) { endSet(id, a); const o = id === "qFrom" ? "qTo" : "qFrom"; if (!QE[o]) $(o).focus(); }
const qClear = () => { $("qNo").value = ""; $("qX").hidden = true; qMode(""); };
for (const id of ["qFrom", "qTo", "qNo"]) {
  const el = $(id);
  el.addEventListener("input", () => { if (id !== "qNo") $(id + "N").textContent = "\u00a0"; qRun(el); });   // the old airport's name isn't what is being typed; its line stays, so the box doesn't move
  el.addEventListener("keydown", async e => { if (e.key !== "Enter") return; e.preventDefault(); const my = QN; await QP; if (my === QN && QGO) qPick(QGO); });
  el.addEventListener("focus", () => { if (id !== "qNo") { el.select(); $("qOut").textContent = ""; qRun(el, true); } else if (el.value) qRun(el); else qMode("no"); });
  el.addEventListener("blur", async () => {   // left without a choice: a full code counts, anything else goes back
    const v = el.value.trim().toUpperCase(); if (id === "qNo") { if (!v) setTimeout(() => { if (document.activeElement !== el && QMODE === "no") qMode(""); }, 0); return; }
    const ap = await airports().catch(() => null), a = v && ap && (areas(ap).get(v) || ap.get(v)); if (document.activeElement === el) return;
    if (a) { if (QMODE && document.activeElement.id !== "qFrom" && document.activeElement.id !== "qTo") return endSet(id, a); if (!QE[id] || QE[id].code !== a.code) { QE[id] = a; QPICK = true; flyDraw(); } }
    else if (document.activeElement.tagName !== "INPUT") qMode("");
    endsDraw();
  });
}
$("qOut").addEventListener("mousedown", e => e.preventDefault());   // a tap on a row doesn't leave the box first
$("qX").addEventListener("click", () => { qClear(); $("qNo").focus(); });
$("qSwap").addEventListener("click", () => { [QE.qFrom, QE.qTo] = [QE.qTo, QE.qFrom]; QPICK = true; QALL.clear(); endsDraw(); flyDraw(); });
$("qTrack").addEventListener("change", () => { if (WF) { WF.follow = $("qTrack").checked; saveWF(); buildWorld(); } });

// ---------- position from the seat-back map's distances to cities
// One distance: the place on the route that far from the city (the one nearest where
// the clock says you are, if two fit). Two or more: the place on the map that fits
// them all best, which may be off the route. The clock is then set to match, so the
// position keeps moving after the fix.
const ptKm = (lat, lon, p) => gcKm({ lat, lon }, p);
async function ifePlace(text) {
  const q = String(text || "").trim(); if (!q) return null;
  const ap = await airports(), tag = /\(([A-Za-z0-9]{3,4})\)\s*$/.exec(q), up = (tag ? tag[1] : q).toUpperCase();
  if (ap.has(up)) return ap.get(up);
  const low = q.toLowerCase(), seen = new Set(), hits = [];
  for (const a of ap.values()) { if (seen.has(a.code)) continue; seen.add(a.code); const n = a.name.toLowerCase(); if (n === low || n.startsWith(low)) hits.push(a); }
  if (!hits.length) throw new Error(`I don't know "${q}". Try the airport code, or another city on the map.`);
  const P = D.points, near = a => Math.min(...P.filter((_, i) => i % 4 === 0).map(p => gcKm(p, a)));   // of same-named places, the one nearest the route
  return hits.sort((a, b) => (a.name.toLowerCase() === low ? 0 : 1) - (b.name.toLowerCase() === low ? 0 : 1) || near(a) - near(b))[0];
}
// The minute of the plan with `left` minutes to go. When takeoff is known, by the share of the flight done: one running
// ahead of the plan has more of the plan left than the screen's time says.
function leftAt(left) {
  const el = S.takeoff ? (Date.now() - S.takeoff) / 60000 : 0, dur = D.duration_min;
  return Math.max(0, el >= 15 && left > 0 && Math.abs(el + left - dur) <= Math.max(90, dur * 0.25) ? dur * el / (el + left) : dur - left);
}
// Too far from where GPS had you within the last hour to have flown since (km from there), else 0.
function tooFar(lat, lon) {
  const e = S.gpsLast, min = e ? (Date.now() - e.ts) / 60000 : Infinity; if (min > 60) return 0;
  const d = gcKm(e, { lat, lon }); return d > 100 + 16 * min ? d : 0;
}
const IFE_RMS = 120;                       // km the distances may disagree by: the screens round to 10 km or so
function ifeSolve(obs, tGuess) {
  const P = D.points, cost = (lat, lon) => obs.reduce((s, o) => s + (ptKm(lat, lon, o.p) - o.km) ** 2, 0);
  // along the route, in fine steps; keep every dip in the misfit
  const cand = []; let prev = null, prev2 = null;
  for (let i = 0; i < P.length - 1; i++) for (let k = 0; k < 10; k++) {
    const f = k / 10, dl = ((P[i + 1].lon - P[i].lon + 540) % 360) - 180;
    const q = { lat: P[i].lat + (P[i + 1].lat - P[i].lat) * f, lon: P[i].lon + dl * f, t: P[i].t + (P[i + 1].t - P[i].t) * f };
    q.c = cost(q.lat, q.lon);
    if (prev && prev2 && prev.c <= prev2.c && prev.c <= q.c) cand.push(prev);
    prev2 = prev; prev = q;
  }
  if (prev && prev2 && prev.c < prev2.c) cand.push(prev);
  if (prev && !cand.length) cand.push(prev);
  const good = cand.filter(c => c.c <= Math.max(Math.min(...cand.map(x => x.c)) * 4, obs.length * 60 * 60));
  let best = good.sort((a, b) => Math.abs(a.t - tGuess) - Math.abs(b.t - tGuess))[0] || cand.sort((a, b) => a.c - b.c)[0];
  let { lat, lon } = best, c = best.c;
  // cities that all lie on the route's line (the two airports, say) can't tell which side of it you are: the two
  // answers mirror each other, so stay on the route then
  const side = obs.some(o => nearestOn(P, o.p.lat, o.p.lon).d > 150);
  if (obs.length > 1 && side) for (let step = 2; step > 0.005; step /= 2) {      // let it leave the route
    for (let moved = true, n = 0; moved && n < 60; n++) {
      moved = false;
      for (const [a, b] of [[step, 0], [-step, 0], [0, step], [0, -step]]) {
        const la = Math.max(-89, Math.min(89, lat + a)), lo = lon + b, v = cost(la, lo);
        if (v < c - 1e-9) { lat = la; lon = lo; c = v; moved = true; }
      }
    }
  }
  return { lat, lon: ((lon + 540) % 360) - 180, rms: Math.sqrt(c / obs.length) };
}
// Coordinates as typed: "22.3, 114.2", "22.3N 114.2E", "22°18'N 114°10'E", "N22 18 E114 10". null if not understood.
function parseCoords(text) {
  const s = String(text || "").toUpperCase().replace(/[°º'′"″]/g, " ").trim(); if (!s) return null;
  let parts = s.split(/[,;\/]/);
  if (parts.length !== 2) {
    const m = /^[NS]/.test(s) ? /^([NS].*?)\s*([EW].*)$/.exec(s) : /^(.*?[NS])\s*(.*)$/.exec(s);
    parts = m ? [m[1], m[2]] : s.split(/\s+/);
  }
  if (parts.length !== 2) return null;
  const one = (p, plus, minus) => {
    const n = (p.match(/-?\d+(?:\.\d+)?/g) || []).map(Number); if (!n.length || n.length > 3) return null;
    const v = Math.abs(n[0]) + (n[1] || 0) / 60 + (n[2] || 0) / 3600;
    return n[0] < 0 || p.includes(minus) ? -v : v;
  };
  const lat = one(parts[0], "N", "S"), lon = one(parts[1], "E", "W");
  return lat == null || lon == null || Math.abs(lat) > 90 || Math.abs(lon) > 180 ? null : { lat, lon };
}
// "I'm here": a place from a map tap or typed coordinates becomes the position, and the clock follows it.
function setHere(lat, lon, how) {
  if (S.mode === "manual") { S.mode = "auto"; $("mode").value = "auto"; }
  const L = locate(lat, lon); hereAdd({ lat, lon, t: L.t, how });
  MV.follow = true; $("ifeMsg").textContent = ""; hereUse();
  $("gpsMsg").textContent = `Set: ${span(L.t)} into the flight` + (L.d > 40 ? `, ${Math.round(L.d)} km off the plan` : "") + ".";
  return L;
}
// ---------- positions you entered, kept per flight with the time of entry
// Each entry is where you said you were and when you said it. The newest sets the clock (takeoff worked back from
// its minute on the route); two or more entries 20 min or more apart give the flight's pace through the plan.
// They stay on the map (flat and globe) until deleted: tap one, or use the list in the Seat-back card.
const HERE_HOW = { "map tap": "map", coordinates: "coords", "seat-back map distances": "distances", "seat-back time to destination": "time left" };
function hereAll() { return load("wtd:here") || {}; }
function hereList() { const k = D ? offKey() : ""; return k ? (hereAll()[k] || []).slice().sort((a, b) => a.ts - b.ts) : []; }
// the places among them, for the flight searched for (WF): the route goes through these (hereBend), and is built again when they change
function herePlaces() { return WF && WF.from && WF.to && isFinite(WF.depMs) ? (hereAll()[`${WF.from.code}-${WF.to.code}-${new Date(WF.depMs).toISOString()}`] || []).filter(e => e.how !== "seat-back time to destination").sort((a, b) => a.ts - b.ts) : []; }
const hereSig = () => herePlaces().map(e => e.ts).join();
function hereSave(list) {
  const all = hereAll(), k = offKey(); if (list.length) all[k] = list; else delete all[k];
  const keys = Object.keys(all).sort((a, b) => Math.max(...all[b].map(e => e.ts)) - Math.max(...all[a].map(e => e.ts)));
  for (const x of keys.slice(8)) delete all[x];   // the 8 flights entered most recently
  save("wtd:here", all);
}
function hereAdd(e) { const L = hereList(); L.push({ lat: +e.lat.toFixed(4), lon: +e.lon.toFixed(4), t: Math.round(e.t * 10) / 10, how: e.how, ts: e.ts || Date.now(), ...(e.left > 0 ? { left: e.left } : {}) }); hereSave(L.slice(-60)); }
function hereDel(ts) { hereSave(ts == null ? [] : hereList().filter(e => e.ts !== ts)); if (PICK && PICK.here) PICK = null; $("ifeMsg").textContent = ""; hereUse(true); }
// Undo for a position about to be entered: the clock, the position and the mode as they were, not the schedule.
function hereBack() {
  const k = offKey(), list = hereList(), keep = ["takeoff", "takeoffHow", "hereTk", "pace"].map(q => [q, S[q]]), was = pos, mode = S.mode;
  return () => {
    if (offKey() !== k) return;            // another flight by now
    const n = hereList().slice(-1)[0], ours = n && S.hereTk && S.hereTk === S.takeoff;
    hereSave(list); if (!ours) { hereDone(); return; }   // GPS or a tap on Took off has set the clock since
    for (const [q, v] of keep) S[q] = v; S.mode = mode; $("mode").value = mode; if (!pos || pos.ife) pos = was;
    hereDone();
  };
}
// The pace: minutes of the plan flown per minute, a straight-line fit through the entries of the last 4 h
// that are in the air. Only kept while the clock is still the one the entries set.
function herePace() { const p = S.pace; return p && S.takeoff && p.tk === S.takeoff ? p : null; }
function hereFit(E) {
  const last = E[E.length - 1], A = E.filter(e => last.ts - e.ts <= 4 * 3600e3 && e.t > 0.5 && e.t < D.duration_min - 0.5);
  if (A.length < 2 || A[A.length - 1].ts - A[0].ts < 20 * 60000) return 1;
  const mx = A.reduce((s, e) => s + e.ts, 0) / A.length / 60000, my = A.reduce((s, e) => s + e.t, 0) / A.length;
  let sxy = 0, sxx = 0; for (const e of A) { const x = e.ts / 60000 - mx; sxy += x * (e.t - my); sxx += x * x; }
  const k = Math.max(0.8, Math.min(1.25, sxy / sxx));
  return Math.abs(k - 1) < 0.03 ? 1 : k;
}
// Set the clock and position from the entries. After a delete, only when the clock still came from them.
function hereUse(deleted) {
  const E = hereList(), ours = S.hereTk && S.hereTk === S.takeoff;
  if (deleted && !ours) { render(); return; }
  if (!E.length) {
    if (ours) { S.takeoff = null; S.takeoffHow = null; }
    S.pace = null; S.hereTk = null; if (pos && pos.ife) pos = null;
  } else {
    const e = E[E.length - 1], k = e.left > 0 ? (D.duration_min - e.t) / e.left : hereFit(E);   // time left: the pace that lands when the screen says
    S.takeoff = e.ts - e.t * 60000; S.takeoffHow = e.how; S.hereTk = S.takeoff;
    S.pace = k !== 1 ? { tk: S.takeoff, at: e.ts, k } : null;
    if (e.how !== "seat-back time to destination" && Date.now() - e.ts < FRESH) pos = { lat: e.lat, lon: e.lon, alt: null, ts: e.ts, ife: true, how: e.how };
    else if (pos && pos.ife) pos = null;
  }
  hereDone();
}
function hereDone() {                       // the entries changed: the route goes through them
  save("wtd:state", S);
  if (R && R.world && WX && F && !F.rev && (R.here || "") !== hereSig()) { bend = null; buildWorld(); }
  render();
}
// After a reload: a position entered in the last 10 min is still the position, from the time it was entered.
let HERE_K = null;
function hereSync() {
  const k = offKey(); if (HERE_K === k) return; HERE_K = k;
  const E = hereList(), e = E[E.length - 1];
  if (e && !pos && S.takeoff && S.hereTk === S.takeoff && e.how !== "seat-back time to destination" && Date.now() - e.ts < FRESH) pos = { lat: e.lat, lon: e.lon, alt: null, ts: e.ts, ife: true, how: e.how };
}
// The entries on a map: a ring each (joined by a dotted line only when the route can't go through them), the clock time where there is room.
// pt(lat, lon) gives [x, y] or null when not in view. Their places are kept for taps (MV.hxy).
function hereDraw(g, pt) {
  MV.hxy = []; const E = hereList(); if (!E.length) return;
  const Q = E.map(e => [pt(e.lat, e.lon), e]), you = css("--you");
  g.save(); g.strokeStyle = you; g.globalAlpha = 0.7; g.lineWidth = 1.5; g.setLineDash([2, 4]); g.beginPath();
  let on = false; if (!(R && R.here && !F.rev)) for (const [q] of Q) { if (!q) { on = false; continue; } on ? g.lineTo(q[0], q[1]) : g.moveTo(q[0], q[1]); on = true; } g.stroke();
  g.globalAlpha = 1; g.setLineDash([]); g.font = "600 10px B612,system-ui,sans-serif"; g.textBaseline = "middle"; g.lineJoin = "round";
  const lab = [];
  for (let i = Q.length - 1; i >= 0; i--) {   // newest first, so its label wins the room
    const [q, e] = Q[i]; if (!q) continue; MV.hxy.push([q[0], q[1], e]);
    g.lineWidth = 3; g.strokeStyle = "#fff"; g.beginPath(); g.arc(q[0], q[1], 5, 0, 7); g.stroke();
    g.lineWidth = 2; g.strokeStyle = you; g.fillStyle = i === Q.length - 1 ? you : css("--card"); g.fill(); g.stroke();
    const tx = clock(e.ts), w = g.measureText(tx).width, x = q[0] + 8, y = q[1] + 9;
    if (lab.some(b => x < b[0] + b[2] + 4 && b[0] < x + w + 4 && Math.abs(b[1] - y) < 12)) continue; lab.push([x, y, w]);
    g.lineWidth = 3; g.strokeStyle = css("--card"); g.strokeText(tx, x, y); g.fillStyle = you; g.fillText(tx, x, y);
  }
  g.restore();
}
// The list in the Seat-back card: time entered, minute of the flight, how; × deletes one, the last button all.
function hereListDraw() {
  const box = $("hereList"), E = hereList(), sig = E.map(e => e.ts).join();
  if (box.dataset.s === sig) return; box.dataset.s = sig; box.textContent = ""; box.hidden = !E.length;
  const btn = (lbl, ts, word) => { const b = document.createElement("button"); b.type = "button"; b.className = "ib"; b.style.cssText = "min-height:44px;min-width:44px;padding:0 10px"; ico(b, "x", word, lbl); b.addEventListener("click", () => hereDel(ts)); return b; };
  for (const e of E.slice().reverse()) {
    const r = document.createElement("div"); r.className = "row"; r.style.cssText = "align-items:center;gap:6px;margin-top:4px";
    const t = document.createElement("span"); t.style.flex = "1"; t.innerHTML = `<svg class="i" aria-hidden="true"><use href="#i-pin"/></svg> `;
    const b = document.createElement("b"); b.textContent = clock(e.ts); const s = document.createElement("span"); s.className = "sub"; s.textContent = ` +${span(e.t)} · ${HERE_HOW[e.how] || e.how}`;
    t.append(b, s); r.append(t, btn(`Delete the position entered at ${clock(e.ts)}`, e.ts, "")); box.appendChild(r);
  }
  if (E.length > 1) { const r = document.createElement("div"); r.className = "row"; r.style.cssText = "justify-content:flex-end;margin-top:4px"; r.appendChild(btn("Delete every entered position", null, "All")); box.appendChild(r); }
}
async function ifeFix() {
  const msg = t => { $("ifeMsg").textContent = t; };
  if (!D) { msg("Pick a flight first."); return; }
  try {
    const unit = Number($("ifeUnit").value) || 1, obs = [], said = [];
    for (const k of [1, 2, 3]) {              // a row counts when it has a distance; a city left without one is skipped
      const txt = $("ifeP" + k).value, raw = $("ifeD" + k).value, d = Number(raw);
      if (raw === "") continue;
      if (!txt.trim()) throw new Error(`Row ${k} has a distance but no city.`);
      if (!(d >= 0)) throw new Error(`Row ${k}: that distance isn't a number.`);
      obs.push({ p: await ifePlace(txt), km: d * unit });
    }
    const leftTxt = $("ifeLeft").value.trim(), xyTxt = $("ifeXY").value.trim();
    const xy = xyTxt ? parseCoords(xyTxt) : null; if (xyTxt && !xy) throw new Error("Coordinates should look like 22.3, 114.2 or 22°18'N 114°10'E.");
    if (!obs.length && !leftTxt && !xy) throw new Error("Type the time left, or open Distances to cities.");
    S.ife = { p: [1, 2, 3].map(k => $("ifeP" + k).value), unit: $("ifeUnit").value, altUnit: $("ifeAltUnit").value, auto: (S.ife || {}).auto };
    if (xy) {
      const L = setHere(xy.lat, xy.lon, "coordinates");
      $("ifeXY").value = "";
      said.push(`${span(L.t)} into the flight, ${span(Math.max(0, D.duration_min - L.t))} to go` + (L.d > 40 ? `, ${Math.round(L.d)} km off the planned route` : ""));
    } else if (obs.length) {
      const st = current(), fix = ifeSolve(obs, st.tc), L = locate(fix.lat, fix.lon);
      if (fix.rms > IFE_RMS) throw new Error(`Those distances don't fit together (off by about ${Math.round(fix.rms)} km). Check the cities, the numbers and the unit.`);
      if (tooFar(fix.lat, fix.lon)) throw new Error(`That is ${Math.round(tooFar(fix.lat, fix.lon) / 10) * 10} km from where GPS last had you. Check the cities, the numbers and the unit.`);
      if (S.mode === "manual") { S.mode = "auto"; $("mode").value = "auto"; }
      hereAdd({ lat: fix.lat, lon: fix.lon, t: L.t, how: "seat-back map distances" }); MV.follow = true;
      said.push(`${span(L.t)} into the flight, ${span(Math.max(0, D.duration_min - L.t))} to go` + (obs.length > 1 ? `, ${Math.round(L.d)} km off the planned route (distances agree within ${Math.round(fix.rms)} km)` : ""));
    } else if (leftTxt) {
      const left = parseDur(/^\d+$/.test(leftTxt) ? leftTxt + "m" : leftTxt);   // a bare number is minutes here
      if (!(left >= 0) || left > D.duration_min + 120) throw new Error("Time to destination should look like 5:40 or 45.");
      const t = leftAt(left), q = trackAt(t);
      if (S.mode === "manual") { S.mode = "auto"; $("mode").value = "auto"; }
      hereAdd({ lat: q.lat, lon: q.lon, t, left, how: "seat-back time to destination" });
      $("ifeLeft").value = "";
      said.push(`${span(t)} into the flight, ${span(left)} to go`);
    }
    if (obs.length || leftTxt) hereUse();
    else if (!xy) { save("wtd:state", S); render(); }
    msg("Set: " + said.join("; ") + ".");
    if (document.activeElement) document.activeElement.blur(); openSheet(""); $("gpsMsg").textContent = "";
  } catch (e) { msg(e.message || "Couldn't work that out."); }
}
$("ifeGo").addEventListener("click", ifeFix);
$("ifeClear").addEventListener("click", () => {
  [1, 2, 3].forEach(k => { $("ifeD" + k).value = ""; }); $("ifeLeft").value = ""; $("ifeXY").value = "";
  if (pos && pos.ife) pos = null;
  if (S.takeoffHow) clockReset();
  save("wtd:state", S);
  $("ifeMsg").textContent = "Cleared."; $("gpsMsg").textContent = ""; render();
});
if (S.ife) { [1, 2, 3].forEach(k => { $("ifeP" + k).value = (S.ife.p || [])[k - 1] || ""; }); $("ifeUnit").value = S.ife.unit || "1"; $("ifeAltUnit").value = S.ife.altUnit || "ft"; }
// The first two cities start as the flight's own airports (destination first: seat-back screens show the distance to go).
// They change with the flight unless you have typed your own.
function ifeDefaults() {
  if (!D) return;
  const want = [`${D.to.name} (${D.to.code})`, `${D.from.name} (${D.from.code})`], was = (S.ife && S.ife.auto) || [];
  [1, 2].forEach((k, i) => { const el = $("ifeP" + k); if (!el.value.trim() || el.value === was[i]) el.value = want[i]; });
  if (was[0] !== want[0] || was[1] !== want[1]) { S.ife = { ...(S.ife || {}), auto: want }; save("wtd:state", S); }
}
["ifeD1", "ifeD2", "ifeD3", "ifeLeft"].forEach(id => $(id).addEventListener("keydown", e => { if (e.key === "Enter") { e.preventDefault(); ifeFix(); } }));

// ---------- data loading
async function fetchSite(manual) {
  try {
    const r = await fetch("data/latest.json", { cache: "no-store" });
    if (!r.ok) throw new Error(r.status === 404 ? "No forecast on the site yet. Run the workflow." : "HTTP " + r.status);
    const d = await r.json();
    const have = D && D.none ? null : R || D;
    if (!have || !have.generated_utc || d.generated_utc > have.generated_utc || manual) setData(d, "the site");
    else $("dataMsg").textContent = "You already have the newest forecast.";
  } catch (e) {
    $("dataMsg").textContent = (D ? "Using the saved forecast. " : "") + (navigator.onLine ? e.message : "Offline.");
  }
}
async function readZipJson(buf) {
  const dv = new DataView(buf); let e = -1;
  for (let i = buf.byteLength - 22; i >= Math.max(0, buf.byteLength - 65557); i--) if (dv.getUint32(i, true) === 0x06054b50) { e = i; break; }
  if (e < 0) throw new Error("That file isn't a zip.");
  let p = dv.getUint32(e + 16, true);
  for (let k = 0, n = dv.getUint16(e + 10, true); k < n; k++) {
    if (dv.getUint32(p, true) !== 0x02014b50) break;
    const method = dv.getUint16(p + 10, true), size = dv.getUint32(p + 20, true), nl = dv.getUint16(p + 28, true);
    const xl = dv.getUint16(p + 30, true), cl = dv.getUint16(p + 32, true), lho = dv.getUint32(p + 42, true);
    const name = new TextDecoder().decode(new Uint8Array(buf, p + 46, nl));
    p += 46 + nl + xl + cl;
    if (!/\.json$/i.test(name)) continue;
    const start = lho + 30 + dv.getUint16(lho + 26, true) + dv.getUint16(lho + 28, true), raw = new Uint8Array(buf, start, size);
    if (method === 0) return JSON.parse(new TextDecoder().decode(raw));
    if (method === 8) return JSON.parse(await new Response(new Blob([raw]).stream().pipeThrough(new DecompressionStream("deflate-raw"))).text());
    throw new Error("Unsupported zip compression.");
  }
  throw new Error("No .json file inside the zip.");
}
$("file").addEventListener("change", async ev => {
  const f = ev.target.files[0]; if (!f) return;
  try {
    const buf = await f.arrayBuffer();
    const d = /\.zip$/i.test(f.name) || new Uint8Array(buf, 0, 2).join() === "80,75" ? await readZipJson(buf) : JSON.parse(new TextDecoder().decode(buf));
    setData(d, f.name);
  } catch (e) { $("dataMsg").textContent = e.message; }
  ev.target.value = "";
});

// ---------- settings
const bind = (id, key, num) => { const el = $(id); el.value = S[key]; el.addEventListener("input", () => { S[key] = num ? Number(el.value) : el.value; save("wtd:state", S); render(); }); };
// A button drawn as an icon from the sprite in index.html, with an optional short word; aria-label carries the meaning
function ico(b, name, text, aria) { const k = name + "|" + (text || ""); if (b.dataset.ico !== k) { b.dataset.ico = k; b.innerHTML = `<svg class="i" aria-hidden="true"><use href="#i-${name}"/></svg>` + (text ? `<span>${text}</span>` : ""); }
  if (aria && b.getAttribute("aria-label") !== aria) { b.setAttribute("aria-label", aria); b.title = aria; } }
// Light or dark: the phone's choice unless one is picked here (S.theme; the head applies it before anything is drawn)
function darkNow() { return S.theme === "dark" || (S.theme !== "light" && matchMedia("(prefers-color-scheme: dark)").matches); }   // hoisted: the colours need it before this line runs
function applyTheme() {
  const t = S.theme === "light" || S.theme === "dark" ? S.theme : null, dark = darkNow();
  if (t) document.documentElement.dataset.theme = t; else delete document.documentElement.dataset.theme;
  document.querySelectorAll("#themes button").forEach(x => x.setAttribute("aria-pressed", String(x.dataset.t === (t || "auto"))));
  const m = document.querySelector('meta[name="theme-color"]'); if (m) m.content = dark ? "#101113" : "#f4f3ef";
}
const setTheme = t => { S.theme = t; save("wtd:state", S); applyTheme(); render(); };   // render reads the colours again
document.querySelectorAll("#themes button").forEach(b => b.addEventListener("click", () => setTheme(b.dataset.t)));
matchMedia("(prefers-color-scheme: dark)").addEventListener("change", () => { applyTheme(); render(); });
applyTheme();
$("layerFl").addEventListener("input", () => { S.layerFl = Number($("layerFl").value); xvShow(null, S.layerFl); save("wtd:state", S); mapSoon(); });
// ---------- Update forecast: asks GitHub to run the site's workflow now, waits for it, then reloads.
// With a token saved on this phone it's one tap; without one it opens the workflow on GitHub.
const REPO = (() => { const h = location.hostname, p = location.pathname.split("/").filter(Boolean)[0]; return h.endsWith(".github.io") && p ? `${h.split(".")[0]}/${p}` : "ryanlleung/WTD"; })();
const WF_FILE = "forecast.yml", GH_API = `https://api.github.com/repos/${REPO}/actions`, GH_PAGE = `https://github.com/${REPO}/actions/workflows/${WF_FILE}`;
const ghTok = () => { try { return localStorage.getItem("wtd:ghtoken") || ""; } catch (e) { return ""; } };
let updHide = 0;
// A small × on a notice that floats over the page: it closes until something new is said.
function closeX(el, done) {
  const x = document.createElement("button"); x.type = "button"; x.className = "ib nx"; x.setAttribute("aria-label", "Close"); x.title = "Close";
  x.innerHTML = '<svg class="i" aria-hidden="true"><use href="#i-x"/></svg>';
  x.addEventListener("click", e => { e.stopPropagation(); el.hidden = true; if (done) done(); }); el.appendChild(x);
}
function updSay(text, link) {
  const m = $("updMsg"); m.textContent = text || ""; if (text) m.insertAdjacentHTML("afterbegin", '<svg class="i" aria-hidden="true"><use href="#i-refresh"/></svg>'); m.hidden = !text; clearTimeout(updHide);
  if (text && !updating) updHide = setTimeout(() => { m.hidden = true; }, link ? 30000 : 10000);   // an answer goes by itself, so it doesn't keep a line of the screen
  if (text && link) { const a = document.createElement("a"); a.href = GH_PAGE; a.target = "_blank"; a.rel = "noopener"; a.textContent = " Open on GitHub"; m.appendChild(a); }
  if (text) closeX(m, () => clearTimeout(updHide));
}
function updUndo(text, fn) {
  const m = $("updMsg"); m.textContent = text; m.hidden = false; clearTimeout(updHide);
  const b = document.createElement("button"); b.type = "button"; b.className = "ib primary"; b.textContent = "Undo";
  b.addEventListener("click", e => { e.stopPropagation(); clearTimeout(updHide); m.hidden = true; fn(); });
  m.append(b); closeX(m, () => clearTimeout(updHide));
  updHide = setTimeout(() => { m.hidden = true; }, 8000);
}
async function gh(path, opt = {}) {
  const r = await fetch(GH_API + path, { ...opt, cache: "no-store", signal: opt.body ? AbortSignal.timeout(20000) : live(10000), headers: { Accept: "application/vnd.github+json", Authorization: "Bearer " + ghTok(), "X-GitHub-Api-Version": "2022-11-28", ...(opt.body ? { "Content-Type": "application/json" } : {}) } });
  if (r.status === 401 || r.status === 403 || r.status === 404) throw new Error("GitHub didn't accept the token for this repository.");
  if (!r.ok) throw new Error(`GitHub answered HTTP ${r.status}.`);
  return r.status === 204 ? null : r.json();
}
// On the old address, once there is a new one and it answers: a notice whose button goes there with the flights saved here.
// Not from half a day before takeoff until landing, because what is kept for offline stays behind.
async function moveAsk() {
  if (location.origin !== OLD || !HOME.startsWith("http") || !navigator.onLine || WF && Date.now() > WF.depMs - 12 * 3600e3 && Date.now() < WF.depMs + (WF.dur + 180) * 60000) return;
  try { if (!(await fetch(HOME + "/manifest.webmanifest", { cache: "no-store", signal: AbortSignal.timeout(10000) })).ok) return; } catch (e) { return; }
  const m = $("updMsg"), b = document.createElement("button"); b.type = "button"; b.className = "ib primary"; b.textContent = "Move"; b.title = "Open the new address with your flights";
  b.addEventListener("click", () => { location.href = HOME + "/#moved=" + encodeURIComponent(JSON.stringify(Object.fromEntries(MOVES.map(k => [k, load("wtd:" + k)])))); });
  clearTimeout(updHide); m.innerHTML = '<svg class="i" aria-hidden="true"><use href="#i-go"/></svg>WTD has moved'; m.append(b); closeX(m); m.hidden = false;
}
setTimeout(moveAsk, 5000);
let updating = false, lastCheck = 0;
// A newer forecast on the site? The site refreshes as soon as NOAA's run is out (watch.yml); the page looks every 10 minutes while open, and on coming back.
async function checkNew() {
  if (updating || !navigator.onLine) return false;
  lastCheck = Date.now();
  try {
    const r = await fetch("data/wafs/index.json?check=" + Date.now(), { cache: "no-store", signal: AbortSignal.timeout(10000) }); if (!r.ok) return null;
    const j = await r.json(); if (!j || !j.generated_utc) return null;
    if (WX && j.generated_utc === WX.generated_utc) return false;
  } catch (e) { return null; }   // null: couldn't check, never "up to date"
  return startWorld();
}
// The newest NOAA run in the copy, as "00Z".
function runTag() { const r = WX && WX.times && WX.times.map(x => x.run).filter(Boolean).sort().pop(), m = r && /T(\d\d)/.exec(r); return m ? m[1] + "Z" : ""; }
function haveSay(got, made) {
  const what = got === null ? "Couldn't check." : stageFailed ? "Newer forecast didn't download; using saved." : got ? "New forecast." : "Up to date with site.";
  return what + (runTag() ? ` ${runTag()} run` : "") + (made ? `, copied ${fromNow(made)}.` : ".");
}
setInterval(() => { if (document.visibilityState === "visible") checkNew(); }, 10 * 60000);
addEventListener("visibilitychange", () => { if (document.visibilityState === "visible" && Date.now() - lastCheck > 5 * 60000) checkNew().then(askFresh); });
// The site gathers its data when asked to. With the token saved, opening the page asks for a new copy when the warnings and
// reports on the site are over half an hour old and the flight is near (from two days before it leaves until it lands).
function askFresh() {
  const now = Date.now(); if (!ghTok() || !navigator.onLine || updating || !D || D.none || !WF || document.visibilityState !== "visible") return;
  if (sigAge() < 1800 || now - (load("wtd:asked") || 0) < 20 * 60000 || WF.depMs - now > 48 * 3600e3 || now > WF.depMs + WF.dur * 60000) return;
  save("wtd:asked", now);
  gh(`/workflows/${WF_FILE}/dispatches`, { method: "POST", body: JSON.stringify({ ref: "main" }) })
    .then(() => { for (const min of [3, 4, 6, 10]) setTimeout(checkNew, min * 60000); }).catch(() => {});
}
setTimeout(askFresh, 8000);
async function updateNow() {
  if (updating) return;
  if (!ghTok()) {                          // no token: just fetch what the site has (it updates itself)
    if (!navigator.onLine) { updSay("You're offline."); return; }
    updSay("Checking…"); const got = WX ? await checkNew() : (tiles.clear(), await startWorld() || await fetchSite(true)), made = WX && Date.parse(WX.generated_utc);
    updSay(haveSay(got, made));
    return;
  }
  if (!navigator.onLine) { updSay("You're offline."); return; }
  updating = true; $("updNow").disabled = true; const asked = Date.now();
  try {
    updSay("Asking GitHub for a new forecast…");
    await gh(`/workflows/${WF_FILE}/dispatches`, { method: "POST", body: JSON.stringify({ ref: "main" }) });
    let run = null, lost = 0;
    for (let i = 0; (i < 2 || Date.now() - asked < 30 * 60000) && !(run && run.status === "completed"); i++) {
      await nap(i < 4 ? 5000 : 20000);
      let j; try { j = await gh(`/workflows/${WF_FILE}/runs?event=workflow_dispatch&per_page=5`); lost = 0; } catch (e) { if (++lost > 5) throw e; continue; }   // cut off while the page was away: look again
      run = (j.workflow_runs || []).find(x => Date.parse(x.created_at) >= asked - 60000) || null;
      updSay(!run ? "Waiting for GitHub to start…" : run.status === "completed" ? "" : `Updating · ${span((Date.now() - Date.parse(run.created_at)) / 60000)} so far (usually about 3 min)`);
    }
    if (!run || run.status !== "completed") throw new Error("Still running. Try Update again later.");
    if (run.conclusion !== "success") { updSay("The update didn't finish.", true); return; }
    updSay("Done. Loading the new forecast…");
    await nap(Math.max(0, Date.parse(run.updated_at) + 20000 - Date.now()));   // the site takes a moment to go live
    tiles.clear(); if (!await startWorld()) await fetchSite(true);
    updSay("Forecast updated.");
  } catch (e) { updSay(e.message, true); }
  finally { updating = false; $("updNow").disabled = false; updHide = setTimeout(() => { $("updMsg").hidden = true; }, 15000); }
}
$("updNow").addEventListener("click", updateNow);
// The refresh button in the header: a newer version of the page if there is one, else a newer forecast from the site; when the
// site has nothing newer and its copy is over 20 minutes old, a new copy from NOAA (with the token saved). It turns while busy.
let refreshing = false;
async function refreshNow() {
  if (refreshing || updating) return;
  if (!navigator.onLine) { updSay("You're offline."); return; }
  const f = $("fresh"); refreshing = true; f.dataset.busy = "1";
  try {
    const t = await fetch("sw.js", { cache: "no-store", signal: AbortSignal.timeout(8000) }).then(r => r.ok ? r.text() : "").catch(() => ""), v = /const V = "(\w+)"/.exec(t);   // sw.js: the page itself would come from the phone's copy
    if (v && !$("appjs").getAttribute("src").endsWith("?v=" + v[1])) { await hardReload(); return; }
    if (ghTok() && WX) {
      const got = await checkNew(), made = Date.parse(WX.generated_utc);
      if (got === null) { updSay(haveSay(null, made)); return; }
      if (got || Date.now() - made < 20 * 60000) { updSay(haveSay(got, made)); return; }
    }
    await updateNow();
  } finally { refreshing = false; delete f.dataset.busy; }
}
$("fresh").addEventListener("click", refreshNow);
// Force reload: drop the page's saved copy and its offline helper, then load the newest page from the site.
// Saved forecasts (wtd-data) stay. Only when the site answers, so it can't strand the page offline.
async function hardReload() {
  const b = $("hardReload"); b.disabled = true;
  try { const r = await fetch("sw.js?r=" + Date.now(), { cache: "no-store", signal: AbortSignal.timeout(8000) }); if (!r.ok) throw 0; }
  catch (e) { updSay("You're offline."); b.disabled = false; return; }
  try { for (const g of await navigator.serviceWorker.getRegistrations()) await g.unregister(); } catch (e) {}
  try { for (const k of await caches.keys()) if (/^wtd-app-/.test(k)) await caches.delete(k); } catch (e) {}
  location.replace(location.pathname + "?r=" + Date.now() + location.hash);
}
$("hardReload").addEventListener("click", hardReload);
if (/[?&]r=\d/.test(location.search)) history.replaceState(null, "", location.pathname + location.hash);
$("tokSave").addEventListener("click", async () => {
  const v = $("tok").value.trim();
  if (!/^(github_pat_|ghp_)\w{20,}$/.test(v)) { $("tokMsg").textContent = "That doesn't look like a GitHub token."; return; }
  try { localStorage.setItem("wtd:ghtoken", v); } catch (e) { $("tokMsg").textContent = "This browser won't store it."; return; }
  $("tok").value = ""; $("tokMsg").textContent = "Checking…";
  try { await gh(`/workflows/${WF_FILE}`); $("tokMsg").textContent = "Saved. Update now runs in one tap."; }
  catch (e) { $("tokMsg").textContent = e.message; }
});
$("tokForget").addEventListener("click", () => { try { localStorage.removeItem("wtd:ghtoken"); } catch (e) {} $("tokMsg").textContent = "Forgotten."; });
bind("mode", "mode"); bind("manualT", "manualT", true);
$("tookOff").addEventListener("click", () => { clockReset(); S.takeoff = Date.now(); $("ifeMsg").textContent = ""; save("wtd:state", S); render(); });
// Altitude: a stepper (±1,000 ft) and the usual levels; each tap applies at once, from now on: the ones set before stay in the
// flight (altSteps). Auto goes back to GPS, else the plan. Descending: down from here to the runway, without touching the cruise.
function altSync(alt) {                    // S.alt and S.fl follow the last one set
  const e = S.alts && S.alts[S.alts.length - 1]; S.alt = e && e.fl != null ? "fixed" : alt || "auto"; if (e && e.fl != null) S.fl = e.fl;
  $("alt").value = S.alt; save("wtd:state", S); render();
}
function altPut(e, alt) {
  const A = S.alts && S.alts.length ? S.alts : S.alt === "fixed" ? [{ ts: 0, fl: S.fl }] : [];
  S.alts = altPush(A, S.mode === "manual" ? { ...e, m: S.manualT } : e, Date.now()); altSync(alt);
}
const altDown = () => { const e = S.alt === "fixed" && S.alts && S.alts[S.alts.length - 1]; return !!(e && e.dn); };
function altSet(fl) { $("altMsg").textContent = ""; altPut(fl == null ? { fl: null } : { fl: Math.max(10, Math.min(450, Math.round(fl / 10) * 10)), ...(altDown() ? { dn: 1 } : {}) }); }
$("alt").value = S.alt; $("alt").addEventListener("input", () => { const v = $("alt").value; if (v === "fixed") altSet(altNow()); else altPut({ fl: null }, v); });
$("altDesc").addEventListener("click", () => { const dn = altDown(), fl = Math.max(10, Math.round(current().fl / 10) * 10); altPut({ fl, ...(dn ? {} : { dn: 1 }) }); });
// Altitude from a cabin pressure typed in from a barometer app (22 Dec). A phone feels the cabin, not the air outside, so the
// outside pressure is the reading less the difference the aircraft holds in cruise, and the altitude follows from the standard
// atmosphere. [difference, give or take] in psi. Only some have a figure behind them: 737 NG (its controller: 7.80 to FL370, 8.35
// above), A321 (8.06 at FL390), 767 (7,000 ft cabin at FL370), 777 (5,200 ft at FL340, one reading). The rest are assumed, a little
// under the type's most. A reading typed while GPS gives an altitude sets this aircraft's own difference, used from then on.
const CABIN = [[/^B73|^B3[789]M/, 7.8, 0.3], [/^A(318|319|32\d|19N|20N|21N)/, 8.05, 0.3], [/^B7[56]/, 8.2, 0.4], [/^B77/, 8.5, 0.4], [/^B74/, 8.6, 0.4],
  [/^A3[34]/, 8.3, 0.4], [/^A38/, 8.7, 0.4], [/^(B78|A35)/, 9.0, 0.4], [/^/, 8.4, 0.6]];
const PSI = 68.948, stdHpa = fl => fl < 360.89 ? 1013.25 * (1 - 6.8756e-4 * fl) ** 5.2559 : 226.32 * Math.exp((360.89 - fl) / 208.06);
const stdFl = p => p > 226.32 ? (1 - (p / 1013.25) ** (1 / 5.2559)) / 6.8756e-4 : 360.89 - 208.06 * Math.log(p / 226.32);
function cabinDp(ac, cruise, cal) {
  if (cal) return [cal, 0.15];
  const [, dp, e] = CABIN.find(c => c[0].test(ac || ""));
  return [/^B73|^B3[789]M/.test(ac || "") && cruise > 370 ? 8.35 : dp, e];
}
// the level for a cabin pressure in hPa, and how far off it could be (FL); null when no cruise level fits it
function cabinFl(hpa, dp, e) {
  const out = hpa - dp * PSI; if (out - e * PSI < 60) return null;
  const fl = stdFl(out);
  return fl >= 270 && fl <= 440 ? { fl, err: (stdFl(out - e * PSI) - stdFl(out + e * PSI)) / 2 } : null;
}
// the aircraft's type, as the Aircraft card gives it ("" if none is known)
const acType = () => (usualPlane(R && R.world && !F.rev && R.planes || []) || [""])[0];
const baroOn = () => S.alt === "fixed" && S.baro && S.baro.fl === S.fl;
function baroGo() {
  const say = t => { $("baroMsg").textContent = t; }, v = Number($("baro").value.trim().replace(",", ".")), hpa = v > 18 && v < 32 ? v * 33.8639 : v;   // hPa, or inHg
  if (!D) return;
  if (!(hpa >= 700 && hpa <= 1060)) return say("Check the reading");
  const st = current(), up = (R && R.climb_min) || 25, down = (R && R.descent_min) || 30;
  if (st.gpsFl != null && Date.now() - pos.ts < 120000) {   // GPS has the altitude: learn this aircraft's difference from it
    const cal = (hpa - stdHpa(st.gpsFl)) / PSI;
    if (st.gpsFl < 270 || cal < 7 || cal > 9.7) return say("Doesn't fit the GPS altitude");
    const est = baroOn(); S.baro = { cal: Math.round(cal * 100) / 100 };
    if (est) altSet(null); else save("wtd:state", S);
    $("baro").value = ""; document.activeElement.blur(); return say("Calibrated to GPS");
  }
  if (st.t < up || st.t > st.dur - down) return say("Cruise only");
  const ac = acType(), cal = S.baro && S.baro.cal, g = cabinFl(hpa, ...cabinDp(ac, F.cruise, cal));
  if (!g) return say("Doesn't fit a cruise altitude");
  altSet(Math.min(430, g.fl)); S.baro = { cal: cal || null, fl: S.fl }; save("wtd:state", S); altPopDraw();
  $("baro").value = ""; document.activeElement.blur();
  say(`±${(Math.max(1, Math.round(g.err / 10)) * 1000).toLocaleString()} ft${cal ? " · GPS calibrated" : ac ? " · " + ac : ""}`);
}
const altNow = () => { if (S.alt === "fixed") return S.fl; if (!D) return S.fl; const st = current(); return st.t < 0 ? (D.cruise_fl || (F && F.cruise) || 370) : Math.round(st.fl / 10) * 10; };
function altPopDraw() {
  const fixed = S.alt === "fixed", est = baroOn();
  $("altVal").textContent = (est ? "≈ " : "") + feet(altNow()); $("altVal").style.opacity = fixed ? "1" : "0.55";
  $("altVal").title = est ? "From cabin pressure" : fixed ? "Set by you" : "GPS or plan";
  if (!est && /^±/.test($("baroMsg").textContent)) $("baroMsg").textContent = "";
  const st = D && current(), dn = altDown(), climb = (R && R.climb_min) || 25, low = dn || !!st && st.t < st.dur && st.t > altSteps().tod;   // past the cruise: lower levels to choose from
  setProp($("altDesc"), "hidden", !st || !(st.t >= climb && st.t < st.dur)); $("altDesc").setAttribute("aria-pressed", String(dn)); altListDraw();
  const q = $("altQuick"), sig = [fixed, S.fl, low].join("|");
  if (q.dataset.s === sig) return; q.dataset.s = sig; q.textContent = "";
  const chip = (txt, on, f, lbl) => { const b = document.createElement("button"); b.type = "button"; b.textContent = txt; b.setAttribute("aria-label", lbl); b.title = lbl;
    b.style.cssText = "flex:1 1 0;min-width:0;min-height:44px;padding:0 2px;font-size:13px"; if (on) b.className = "primary"; b.addEventListener("click", f); q.appendChild(b); };
  chip("Auto", !fixed, () => altSet(null), "Back to GPS, else the plan");
  for (const k of low ? [35, 30, 25, 20, 15, 10, 5] : [30, 32, 34, 36, 38, 40, 41]) chip(String(k), fixed && S.fl === k * 10, () => altSet(k * 10), feet(k * 10));
}
// The altitudes set so far, each with its time; a tap on one deletes it
function altListDraw() {
  const box = $("altList"), A = S.alts || [], sig = JSON.stringify(A); if (box.dataset.s === sig) return; box.dataset.s = sig; box.textContent = ""; setProp(box, "hidden", !A.length);
  for (const e of A) {
    const b = document.createElement("button"), at = e.ts ? clock(e.ts) : "", what = e.fl == null ? "Plan" : (e.dn ? "↓ " : "") + e.fl / 10 + "k"; b.type = "button"; b.className = "ib"; b.style.cssText = "min-height:44px;padding:0 10px;font-size:13px";
    ico(b, "x", (at ? at + " " : "") + what, `Delete ${e.fl == null ? "the plan" : feet(e.fl)}${at ? " set at " + at : ""}`);
    b.addEventListener("click", () => { S.alts = S.alts.filter(o => o !== e); altSync(); }); box.appendChild(b);
  }
}
{ // an altitude read off the seat-back screen, in feet or metres
  const el = $("ifeAlt"), go = () => {
    const t = el.value.trim(); if (!t) return; const ft = Number(t) * ($("ifeAltUnit").value === "m" ? 3.28084 : 1);
    if (!(ft >= 1000 && ft <= 50000)) { $("altMsg").textContent = "Check the number and ft or m."; return; }
    $("altMsg").textContent = ""; el.value = ""; altSet(ft / 100);
  };
  el.addEventListener("change", go); el.addEventListener("keydown", e => { if (e.key === "Enter") { e.preventDefault(); el.blur(); } });
  $("ifeAltUnit").addEventListener("change", () => { S.ife = { ...(S.ife || {}), altUnit: $("ifeAltUnit").value }; save("wtd:state", S); go(); });
}
$("altUp").addEventListener("click", () => altSet(altNow() + 10));
$("altDn").addEventListener("click", () => altSet(altNow() - 10));
$("baroForm").addEventListener("submit", e => { e.preventDefault(); baroGo(); });
$("resetTk").addEventListener("click", () => { clockReset(); $("ifeMsg").textContent = ""; save("wtd:state", S); render(); });

["fDir", "fDep", "fDur", "fCruise", "fName"].forEach(id => $(id).addEventListener("change", () => { if (!R) return; try { readFlight(id); } finally { if (WX && WF && R.world) worldEdited(id); } }));   // a drawing that fails mustn't leave the flight half changed

// ---------- coastlines (cached for offline)
function topoLand(topo) {
  const tr = topo.transform, kx = tr ? tr.scale[0] : 1, ky = tr ? tr.scale[1] : 1, dx = tr ? tr.translate[0] : 0, dy = tr ? tr.translate[1] : 0;
  const arcs = topo.arcs.map(a => { let x = 0, y = 0; return a.map(q => tr ? (x += q[0], y += q[1], [x * kx + dx, y * ky + dy]) : q); });
  const ring = ids => { const pts = []; ids.forEach(i => { const a = i < 0 ? arcs[~i].slice().reverse() : arcs[i]; a.forEach((q, k) => { if (k || !pts.length) pts.push([+q[0].toFixed(2), +q[1].toFixed(2)]); }); }); return pts; };
  const polys = [], walk = gm => {
    if (gm.type === "GeometryCollection") gm.geometries.forEach(walk);
    else if (gm.type === "Polygon") polys.push(gm.arcs.map(ring));
    else if (gm.type === "MultiPolygon") gm.arcs.forEach(pa => polys.push(pa.map(ring)));
  };
  walk(topo.objects.land); return polys;
}
async function loadLand() {
  if (land) return;
  try { const r = await fetch(LAND_URL); if (!r.ok) return; land = topoLand(await r.json()); save("wtd:land", land); renderSoon(); } catch (e) {}
}

// ---------- start
const saved = load("wtd:data");
if (valid(saved)) { snapPrep(saved); setData(saved); $("dataMsg").textContent = "Loaded the saved forecast."; }
snapLoad(); quickStart(); startWorld().then(ok => { if (!ok) fetchSite(false); }).finally(() => { if (HOLD) { HOLD = false; render(); } }); if (HOLD) setTimeout(() => { if (HOLD) { HOLD = false; render(); } }, 2500); loadLand();
if (S.gps) {                               // GPS was left on: start it again only round the flight
  const dep = D ? Date.parse(D.dep_utc) + (D.shift_min || 0) * 60000 : NaN;
  if (Date.now() > dep - 3 * 3600e3 && Date.now() < dep + (D.duration_min + 180) * 60000) gpsStart(); else { S.gps = false; save("wtd:state", S); }
}
setInterval(render, 15000);
addEventListener("online", renderSoon); addEventListener("offline", renderSoon);
let rz; addEventListener("resize", () => { clearTimeout(rz); rz = setTimeout(render, 150); });
// ---------- download for offline: fetch everything the page can use, then check it is really in the phone's store
const FONTS = ["b612.woff2", "b612-bold.woff2", "b612-mono-bold.woff2"];
async function keepOffline() {
  const say = t => { $("keepMsg").textContent = t; };
  if (!("serviceWorker" in navigator) || !window.caches) return say("This browser can't keep pages for offline use.");
  if (!navigator.onLine) return say("You're offline now. Do this while you have a connection.");
  try { await navigator.serviceWorker.ready; } catch (e) {}
  if (!navigator.serviceWorker.controller) return say("The offline helper isn't running yet. Reload the page once and press this again.");
  $("keep").disabled = true;
  try {
    const want = new Set(["./", "index.html", $("appjs").getAttribute("src"), "manifest.webmanifest", "icon.svg", ...FONTS, "airports.json", "apinfo.json", "rwgeo.json", "data/wx/airports.json", "data/sigmet/latest.json", "data/pirep/latest.json", "data/sat/index.json", LAND_URL, "geo/borders.json", "geo/water.json", "geo/regions.json", "geo/cities.json"]);
    if (SAT) want.add("data/sat/now.png?" + encodeURIComponent(SAT.meta.made));
    if (D && !D.none) for (const e of [D.from, D.to]) if (FLW[e.code.slice(0, 2)]) want.add("flown/" + e.code.slice(0, 2) + ".json");
    if (D && !D.none) for (const e of [D.from, D.to]) if ((PLC.get(e.code) || {}).paths) { want.add(`places/${e.code}.gz`); want.add(`ground/${e.code}.gz`); }
    if (D && !D.none) for (const e of [D.from, D.to]) if ((LAY.get(e.code) || {}).paths) { want.add(`layout/${e.code.slice(0, 2)}.gz`); want.add(`streets/${e.code}.gz`); }
    if (D && !D.none && await apTerrIx()) for (const e of [D.from, D.to]) { want.add("geo/airports/index.json"); if (ATX.set.has(e.code)) want.add(`geo/airports/${e.code}.bin?v=${ATX.id}`); }
    if (D && !D.none) for (const e of [D.from, D.to]) if (CITY[e.code[0]]) want.add("data/city/" + e.code[0] + ".json");
    if (D && !D.none && AP) for (const e of [D.from, D.to]) { const ap = AP.get(e.code); if (ap && ap.icao && WXR.has(ap.icao[0])) want.add("data/wx/r/" + ap.icao[0] + ".json"); }   // airport weather beyond the main list
    for (const [dir, list] of [["data/wafs/", WX], ["data/wind/", WN]]) if (list) { want.add(dir + "index.json"); list.times.forEach(t => { want.add(dir + t.file); if (t.mid) want.add(dir + t.mid); }); }
    for (const r of performance.getEntriesByType("resource")) if (r.name.startsWith(location.origin) && /\/data\/(tracks|ways)\//.test(r.name)) want.add(r.name.split("?")[0]);
    try {   // finer coastlines: all of the 1:50m level, and the 1:10m tiles along the route and next to it
      const ix = await (await fetch("geo/land/index.json")).json(); want.add("geo/land/index.json");
      for (const L of ix.levels) {
        const has = new Set(L.t), d = L.d, pick = new Set();
        if (L.lv === 1) L.t.forEach(k => pick.add(k));
        else if (D && !D.none) for (const p of D.points) for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) {
          const lo = (Math.floor((p.lon + 180) / d) + i) * d - 180, la = (Math.floor((p.lat + 90) / d) + j) * d - 90;
          const k = (((lo + 180) % 360 + 360) % 360 - 180) + "_" + la; if (has.has(k)) pick.add(k);
        }
        pick.forEach(k => want.add(`geo/land/${L.lv}/${k}.json?v=${ix.id}`));
      }
      if (ix.world) want.add(`geo/land/${ix.world}?v=${ix.id}`);
    } catch (e) {}
    try {   // terrain: all of level 1 (about 0.3 MB), and the fine tiles along the route
      const ix = await (await fetch("geo/terrain/index.json")).json(); want.add("geo/terrain/index.json");
      for (const L of ix.levels) {
        const has = new Set(L.t), d = L.d, pick = new Set();
        if (L.lv === 1) L.t.forEach(k => pick.add(k));
        else if (D && !D.none) for (const p of D.points) {
          const k = (Math.floor((((p.lon + 180) % 360 + 360) % 360) / d) * d - 180) + "_" + (Math.floor((p.lat + 90) / d) * d - 90);
          if (has.has(k)) pick.add(k);
        }
        pick.forEach(k => want.add(`geo/terrain/${L.lv}/${k}.bin?v=${ix.id}`));
      }
    } catch (e) {}
    const need = new Set(["./", "index.html", $("appjs").getAttribute("src"), "manifest.webmanifest", "icon.svg", ...FONTS, "airports.json", "data/wafs/index.json", ...flightFiles(WX, LATE).map(f => "data/wafs/" + f)]);
    const urls = [...want]; let done = 0, bytes = 0; const missing = [];
    const one = async u => {
      try { const r = await fetch(u); if (r.ok) bytes += (await r.blob()).size; } catch (e) {}
      say(`Downloading… ${++done} of ${urls.length}`);
    };
    for (let i = 0; i < urls.length; i += 6) await Promise.all(urls.slice(i, i + 6).map(one));
    await new Promise(r => setTimeout(r, 800));          // the store is written just after each answer arrives
    for (const u of urls) if (!await caches.match(new URL(u, location.href).href, { ignoreSearch: true })) missing.push(u);
    let kept = false; try { kept = !!(navigator.storage && navigator.storage.persist && await navigator.storage.persist()); } catch (e) {}
    const flight = D && !D.none ? `${D.flight || D.from.code + "–" + D.to.code}` : "";
    const bad = missing.filter(u => need.has(u)), opt = [...new Set(missing.filter(u => !need.has(u)).map(u =>   // optional layers: the flight opens without them
      /\/wafs\//.test(u) ? "other forecast times" : /\/wind\//.test(u) ? "winds" : /\/wx\//.test(u) ? "airport weather" : /sigmet/.test(u) ? "warnings" : /\/(tracks|ways)\//.test(u) ? "past routes" : /runways/.test(u) ? "runways" : /terrain/.test(u) ? "terrain" : "map outlines"))];
    let used = ""; try { const e = navigator.storage && navigator.storage.estimate && await navigator.storage.estimate(); if (e && e.usage) used = ` WTD uses ${(e.usage / 1e6).toFixed(1)} MB on this phone.`; } catch (e) {}
    if (bad.length || !need.size) say(`Not ready: ${bad.length} needed file${bad.length === 1 ? "" : "s"} didn't save (${bad.slice(0, 3).join(", ")}${bad.length > 3 ? "…" : ""}). Press again on a better connection.`);
    else { say(`Saved offline at ${clock(Date.now())}: ${(bytes / 1e6).toFixed(1)} MB` + (WX ? `, forecast to ${day(Date.parse(lastMap().utc))}` : "") + "." +
      (opt.length ? ` Not saved: ${opt.join(", ")}.` : "") + used +
      (kept ? "" : " Test it once in airplane mode before you board."));
      prunePost(); save("wtd:offok", offKey()); render(); }
  } finally { $("keep").disabled = false; }
}
$("keep").addEventListener("click", keepOffline);
// The green tick is only true while the flight's files are still in the store (the phone may clear it): looked at again on opening.
async function offCheck() {
  if (!D || !WX || !WF || load("wtd:offok") !== offKey() || !("serviceWorker" in navigator && navigator.serviceWorker.controller)) return;
  const need = flightFiles(WX); if (need.length && !await allInStore("data/wafs/", need)) { save("wtd:offok", null); renderSoon(); }
}
setTimeout(offCheck, 6000);
function offKey() { return D && !D.none ? `${D.from.code}-${D.to.code}-${D.sched_utc || D.dep_utc}` : ""; }
{ // the whole page full screen (Android Chrome), where the browser can and it isn't already an app
  const b = $("full"), root = document.documentElement;
  if (document.fullscreenEnabled && !matchMedia("(display-mode: standalone)").matches) { b.hidden = false;
    b.addEventListener("click", () => document.fullscreenElement ? document.exitFullscreen().catch(() => {}) : root.requestFullscreen({ navigationUI: "hide" }).then(() => openSheet("")).catch(() => {})); }
  document.addEventListener("fullscreenchange", () => { const on = !!document.fullscreenElement; ico(b, on ? "unfull" : "full", on ? "Leave full screen" : "Full screen"); });
}
if (document.fonts && document.fonts.ready) document.fonts.ready.then(() => { CITYM = null; renderSoon(); });   // the canvases' labels again, once the page's own font is in
{ // Chrome on Android offers to add the page to the home screen; the button shows only when it does
  let ask = null;
  window.addEventListener("beforeinstallprompt", e => { e.preventDefault(); ask = e; $("install").hidden = false; });
  $("install").addEventListener("click", async () => { if (!ask) return; ask.prompt(); try { await ask.userChoice; } catch (e) {} ask = null; $("install").hidden = true; });
  window.addEventListener("appinstalled", () => { $("install").hidden = true; });
}
if ("serviceWorker" in navigator) {
  // The page opens from the phone's copy. When a new version's helper takes over, the page reloads into it if
  // nothing has been touched yet (just opened); otherwise it offers to.
  const updating = !!navigator.serviceWorker.controller; let touched = false;
  for (const ev of ["pointerdown", "keydown"]) addEventListener(ev, () => { touched = true; }, { capture: true, once: true });
  navigator.serviceWorker.addEventListener("controllerchange", () => {
    if (!updating) return;
    if (!touched && performance.now() < 15000) { location.reload(); return; }
    addEventListener("visibilitychange", () => { if (document.visibilityState === "hidden") location.reload(); });   // or quietly the next time it's put away
    const m = $("updMsg"), b = document.createElement("button"); b.type = "button"; b.className = "ib primary"; b.innerHTML = '<svg class="i" aria-hidden="true"><use href="#i-reload"/></svg><span>New version</span>'; b.title = "New version: reload";
    b.addEventListener("click", () => location.reload()); clearTimeout(updHide); m.textContent = ""; m.appendChild(b); closeX(m); m.hidden = false;
  });
  // Whatever the page fetched before the offline helper took charge is fetched once more, so it is saved too.
  // Without this, the first visit (and the first after an update) left the lists of forecast images unsaved.
  navigator.serviceWorker.addEventListener("controllerchange", () => {
    const since = performance.now();       // a little later, so that fetches still under way at this moment are listed
    setTimeout(() => {
      const seen = new Set();
      for (const r of performance.getEntriesByType("resource")) {
        if (r.startTime > since || !r.name.startsWith(location.origin) || seen.has(r.name) || /sw\.js/.test(r.name)) continue;
        seen.add(r.name); fetch(r.name).catch(() => {});
      }
    }, 4000);
  });
  navigator.serviceWorker.register("sw.js").then(g => {   // look for a new version each time the page comes back, not only on a fresh open
    addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") g.update().catch(() => {}); });
  }).catch(() => {});
}
}
