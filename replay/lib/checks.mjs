// What T3 asks of the position code, as checks over a replay's rows. Each check gives
// pass (true), fail (false) or needs a hook (null: the page doesn't report that yet).
import { at } from "./fixture.mjs";

const M = 60e3;
export function runChecks(res) {
  const { m, rows, log } = res, out = [];
  for (const c of m.fx.expect || []) {
    const [a, b] = (c.window || ["sched-1d", "land+1d"]).map(x => (at(x, m.marks) - m.sched) / M);
    const win = rows.filter(r => !r.asleep && r.rel >= a && r.rel <= b && r.phase);
    const worst = (f, k) => win.reduce((w, r) => { const v = Math.abs(f(r)); return v > w.v ? { v, rel: r.rel, tk: r.tk } : w; }, { v: -1 });
    const at_ = w => w.v < 0 ? "no rows in the window" : `worst ${w.v} at takeoff${w.tk >= 0 ? "+" : ""}${w.tk} min`;
    let pass, detail;
    switch (c.check) {
      case "max_err": { const w = worst(r => r.err_min); pass = w.v <= c.min; detail = `${at_(w)} (limit ${c.min} min)`; break; }
      case "max_err_km": { const w = worst(r => r.err_km); pass = w.v <= c.km; detail = `${at_(w)} km (limit ${c.km})`; break; }
      case "max_err_fl": { const w = worst(r => r.err_fl); pass = w.v <= c.fl; detail = `${at_(w)} FL (limit ${c.fl})`; break; }
      case "how_not": { const bad = win.filter(r => r.app.how.includes(c.contains)); pass = !bad.length; detail = bad.length ? `"${bad[0].app.how}" at takeoff+${bad[0].tk}, ${bad.length} min in all` : `never "${c.contains}"`; break; }
      case "fl_how": { const bad = win.filter(r => r.app.flHow !== c.is); pass = !bad.length; detail = bad.length ? `${bad[0].app.flHow} at takeoff+${bad[0].tk}` : `always ${c.is}`; break; }
      case "bent": { const n = win.filter(r => r.app.bent).length; pass = c.is === "any" ? n > 0 : c.is ? n === win.length : n === 0; detail = `bent ${n} of ${win.length} min`; break; }
      case "rebuilds_at_most": { const n = log.filter(l => l.rel >= a && l.rel <= b && /route rebuilt/.test(l.what)).length; pass = n <= c.n; detail = `${n} rebuilds (limit ${c.n})`; break; }
      case "bend_switches_at_most": {                 // route bent through the aircraft, then back: each change counts
        let n = 0; for (let i = 1; i < win.length; i++) if (win[i].app.bent !== win[i - 1].app.bent) n++;
        pass = n <= c.n; detail = `${n} switches (limit ${c.n}); route rebuilt ${win.length ? win[win.length - 1].bends - win[0].bends : 0} times`; break;
      }
      case "coverage_reported": {                    // T2: the page's own word on where the saved forecast ends
        if (win.some(r => r.app.coverage === undefined)) { pass = null; detail = "needs hook: no coverage report from the page"; break; }
        const gap = win.filter(r => r.forecast.cat_truth === null), bad = gap.filter(r => r.app.coverage !== "gap");
        pass = !bad.length; detail = `${gap.length} min without a map, ${bad.length} not reported as a gap`; break;
      }
      case "reports_uncertainty": {
        if (win.some(r => r.app.unc === undefined)) { pass = null; detail = "needs hook: current() returns no unc"; break; }
        const bad = win.filter(r => !(r.app.unc > 0) || (c.covers && r.app.unc < Math.abs(r.err_min)));
        pass = !bad.length; detail = bad.length ? `unc ${bad[0].app.unc} vs error ${bad[0].err_min} at takeoff+${bad[0].tk}` : "uncertainty shown and covers the error"; break;
      }
      case "source_is": {
        if (win.some(r => r.app.source === undefined)) { pass = null; detail = "needs hook: current() returns no source"; break; }
        const bad = win.filter(r => r.app.source !== c.is); pass = !bad.length; detail = bad.length ? `${bad[0].app.source} at takeoff+${bad[0].tk}` : `always ${c.is}`; break;
      }
      default: throw new Error("unknown check " + c.check);
    }
    if (!win.length && c.check !== "rebuilds_at_most") { pass = false; detail = "no rows in the window: fix the fixture"; }
    out.push({ id: c.id, check: c.check, why: c.why || "", pass, detail });
  }
  return out;
}
