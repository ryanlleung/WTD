#!/usr/bin/env python3
"""The back tester: WTD's forecasts on old days, read along the routes airliners really flew, against the bumps they really met.

    python tools/back_test.py day YYYYMMDD OUT      one day -> OUT/<CODE>-<YYYYMMDD>.npz (about 5 min, 2 GB downloaded, 2 MB kept)
    python tools/back_test.py jobs                  the days, in groups, for .github/workflows/backtest.yml, which reads them all in about 80 min
    python tools/back_test.py score DIR [--final]   the table; --final only for the locked days, once, when a change is finished

Days: all those with both real flights (adsb.lol's archive, from 3 March 2023) and NOAA's own worldwide turbulence forecast (its public
bucket has it from 30 Nov 2022 to 23 Jan 2024). LOCKED ones are read but never scored without --final, so that nothing is tuned on them;
they come five in a row, because one day's weather is much like the next.

Two forecasts, both from the same run of NOAA's model and read alike (reading, shown in tools/accuracy.py):
  "noaa"  NOAA's turbulence forecast (EDPARM, 0.25 degrees). Its half of today's official maps, without the UK Met Office's.
  "wtd"   WTD's own estimate from NOAA's winds and temperatures (fetch_between in gtg_route.py): change that, run this again.
Nothing is read that wasn't out yet: a run counts from OUT_H hours after its time, and must be out when the flight took off. Where the
takeoff wasn't heard, it is taken to be UNSEEN_H before the aircraft was first heard.

Two judges:
  tracks  how much the vertical rate and the ground speed wobbled in each ten minutes of level cruise (stretches in tools/learn_bumps.py). "Shaken": the
          worst 3% for its type on the open days. Worldwide, but a rough sign.
  pilots  their reports, from Iowa State University's archive (public domain): moderate or worse against smooth or light. Nearly all
          from North America. The maps are those out LEAD_H before the report, as the flight isn't known.
To try a change: make it on a branch, raise CODE and open a pull request; the workflow reads the days with the changed code and prints
the table. A day's file has numbers only: no call signs or registrations. The files are in the release "backtest". tools/accuracy.py scores today's maps, day by day.
"""
import collections
import csv
import io
import json
import os
import re
import sys
import time
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone
from multiprocessing import Pool

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path[:0] = [HERE, os.path.join(HERE, "..")]
import numpy as np  # noqa: E402

import accuracy as ac  # noqa: E402
import all_routes as ar  # noqa: E402
import gtg_route as g  # noqa: E402
import learn_bumps as lb  # noqa: E402

CODE = 2                # raise it when a day's file changes: every day is read again
FIRST, N = datetime(2023, 3, 3, tzinfo=timezone.utc), 326             # to 22 Jan 2024
LOCKED = {k for k in range(N) if k // 5 % 13 in (1, 4, 7, 10)}         # 100 of them, spread over the year
SHORT = {"20230309", "20230331", "20230403"}                            # the archive holds only part of these days (150 to 290 MB, else 700 or more): not read
OUT_H, UNSEEN_H, LEAD_H = ac.OUT_H, 6, 3
HOURS = range(6, 37, 3)                                                 # what the old files hold of a run
LEVELS = g.LEVEL_HPA                                                    # flight level -> hPa, the same for both forecasts
FLS = sorted(LEVELS)
SOURCES = ("noaa", "wtd")
BUCKET = "https://noaa-gfs-bdp-pds.s3.amazonaws.com/gfs.{:%Y%m%d}/{:%H}/atmos/gfs.t{:%H}z.awf_0p25.f{:03d}.grib2"
PILOTS = "https://mesonet.agron.iastate.edu/cgi-bin/request/gis/pireps.py?sts={:%Y-%m-%dT%H:%MZ}&ets={:%Y-%m-%dT%H:%MZ}&fmt=csv"
SHAKEN, MODERATE = 0.97, ac.LIMITS[1]
FEW = 30                # no figures on fewer bumpy ones than this
WORDS = (("EXTM", 3), ("EXTREME", 3), ("SEV", 3), ("MOD", 2), ("LGT", 1), ("LIGHT", 1), ("SMOOTH", 0), ("SMTH", 0), ("NEG", 0))
REGIONS = ("everywhere", "North America", "elsewhere")


def days():
    return [FIRST + timedelta(days=k) for k in range(N)]


# ---- the flights ----

def legs(raw):
    """One aircraft's day: [(flight 0.., earliest it can have taken off, stretch)], times in epoch seconds."""
    found = lb.stretches(raw)
    if not found:
        return []
    j = ar.loads(ar.gzip.decompress(raw) if raw[:2] == b"\x1f\x8b" else raw)
    at, out = float(j["timestamp"]), []
    flown = [(rows[0], rows[-1][0]) for _, rows in ar.split(j.get("trace", []), at)]
    for s in found:
        t = at - at % 86400 + s[0]
        for k, (a, end) in enumerate(flown):
            if a[0] <= t <= end:
                seen = ar.near(*a[1:]) is not None
                out.append((k, a[0] if seen else a[0] - UNSEEN_H * 3600, seen, (t, *s[1:])))
                break
    return out


ROW = [("flight", "i4"), ("off", "f8"), ("seen", "?"), ("t", "f8"), ("lat", "f4"), ("lon", "f4"), ("fl", "f4"), ("type", "u1"), ("rms", "f4")]


def flights(day, files=None, workers=None):
    """Every stretch of level cruise of one UTC day, by flight."""
    if not ar.AIRPORTS:
        ar.load(numbers={})
    rows, n = [], 0
    with Pool(workers, initializer=ar.share, initargs=(ar.AIRPORTS, ar.GRID, ar.NAMES, ar.LISTED, ar.FLIES, ar.QUIET)) as pool:
        for got in pool.imap_unordered(legs, (raw for _, raw in (files or ar.files_of)(f"{day:%Y.%m.%d}")), chunksize=32):
            for k, off, seen, s in got:
                rows.append((n + k, off, seen, *s))
            n += 1 + max((x[0] for x in got), default=-1)
    return np.array(rows, dtype=ROW)


# ---- the pilots ----

def said(text):
    """0 smooth .. 3 severe from "LGT-MOD CHOP" and the like; a range counts as its lower end, the worst of several layers counts. None: not said."""
    best = None
    for layer in re.split(r"[/;,]| AND ", (text or "").upper()):
        got = [c for part in layer.split("-") if (c := next((c for w, c in WORDS if w in part), None)) is not None]
        if got:
            best = max(min(got), -1 if best is None else best)
    return best


def pilots(day, text=None):
    """One UTC day's reports: rows [t, lat, lon, FL, said]."""
    if text is None:
        text = g.http_get(PILOTS.format(day, day + timedelta(days=1)), timeout=120).decode("utf-8", "replace")
    out = {}
    for r in csv.DictReader(io.StringIO(text)):
        try:
            t = datetime.strptime(r["VALID"], "%Y%m%d%H%M").replace(tzinfo=timezone.utc).timestamp()
            row = [t, float(r["LAT"]), float(r["LON"]), float(r["FL"]) / 100]
        except (KeyError, TypeError, ValueError):
            continue
        c = said(r.get("TURBULENCE"))
        if c is not None and lb.MIN_FT / 100 - 5 <= row[3] <= FLS[-1] + 15 and day.timestamp() <= t < day.timestamp() + 86400:
            out[r["REPORT"]] = row + [c]
    return np.array(list(out.values()), float).reshape(-1, 5)


# ---- the forecasts ----

def run_for(valid, off):
    """The newest run with a map for `valid` that was out at `off` (epoch s), as accuracy.Maps picks it."""
    run = min(valid - timedelta(hours=6), datetime.fromtimestamp(off, timezone.utc) - timedelta(hours=OUT_H))
    return run.replace(hour=run.hour // 6 * 6, minute=0, second=0, microsecond=0)


def noaa(run, h):
    """{flight level: EDR on the maps' pixels} from NOAA's own old file, only the records needed."""
    import eccodes as ec
    url = BUCKET.format(run, run, run, h)
    idx = [x.split(":") for x in g.http_get(url + ".idx", timeout=60).decode().splitlines()]
    at = {x[4]: i for i, x in enumerate(idx) if x[3] == "EDPARM"}

    def one(p):
        i = at[f"{p} mb"]
        m = ec.codes_new_from_message(g.http_get(url, (int(idx[i][1]), int(idx[i + 1][1]) - 1), timeout=120))
        try:
            if (ec.codes_get(m, "Ni"), ec.codes_get(m, "Nj"), ec.codes_get(m, "latitudeOfFirstGridPointInDegrees")) != (1440, 721, 90):
                raise ValueError(f"another grid in {url}")
            v = ec.codes_get_values(m).reshape(721, 1440)
        finally:
            ec.codes_release(m)
        return g.gfs_on_wafs(np.where(v > 5, 0, v).astype("float32"))    # 9999: under the ground
    with ThreadPoolExecutor(5) as ex:
        return dict(zip(LEVELS, ex.map(one, LEVELS.values())))


def wtd(run, h):
    """On the official maps' scale, as WTD shows it where there are none."""
    return {fl: g.rescale_values(e, g.EST_TO_WAFS) for fl, e in g.fetch_between(run, h, LEVELS, parts=False)[0].items()}


FETCH = {"noaa": noaa, "wtd": wtd}


def both(job):
    """A map of each forecast: {source: (as the page shows it, plain)}, each levels x 600 x 900."""
    run, h = job
    out = {}
    for name in SOURCES:
        got = FETCH[name](run, h)
        a = np.stack([got[fl] for fl in FLS])
        out[name] = (np.stack([ac.reading(np.where(x >= ac.LIMITS[0] - 1e-6, x, 0)) for x in a]).astype("float16"), a.astype("float16"))
    return out


def between(a, b, w):
    """Two maps blended (betweenMaps in site/app.js), calm as CALM."""
    a, b = np.where(a > 0, a, ac.CALM), np.where(b > 0, b, ac.CALM)
    return a * (1 - w) + b * w + ac.MORE * w * (1 - w) * np.abs(a - b)


def read(t, lat, lon, fl, off, maps=both, workers=3):
    """Each forecast at each place, height and moment, from the runs out at `off`: {source: [EDR as shown, plain EDR]}, and hours since
    the run of the map before. NaN where there is none. Only as many maps at once as there are workers."""
    n = len(t)
    v0 = np.floor(t / 10800) * 10800
    r, c = g.wafs_pixels(lat, lon)
    up = np.clip(np.searchsorted(FLS, fl, side="right") - 1, 0, len(FLS) - 2)
    lo, hi = np.array(FLS)[up], np.array(FLS)[up + 1]
    s = np.clip((fl - lo) / (hi - lo), 0, 1)
    need, age = collections.defaultdict(list), np.full(n, np.nan)
    kept = {k: np.full((2, 2, 2, n), np.nan, "float32") for k in SOURCES}       # shown or plain, map before or after, level below or above
    where = {}
    for i in np.flatnonzero((np.abs(np.asarray(lat)) < 75) & (r >= 0)):
        for side in (0, 1):
            key = v0[i] + side * 10800, np.floor((off[i] - OUT_H * 3600) / 21600)
            if key not in where:
                valid = datetime.fromtimestamp(key[0], timezone.utc)
                run = run_for(valid, off[i])
                where[key] = run, round((valid - run).total_seconds() / 3600)
            need[where[key]].append((i, side))
            if not side:
                age[i] = where[key][1]
    jobs = sorted(k for k in need if k[1] in HOURS)

    def one(job):
        got = maps(job)
        for side in (0, 1):
            i = np.array([x for x, y in need[job] if y == side], int)
            for name in SOURCES:
                for kind in (0, 1):
                    for level in (0, 1):
                        kept[name][kind, side, level, i] = got[name][kind][up[i] + level, r[i], c[i]]
    with ThreadPoolExecutor(workers) as ex:
        list(ex.map(one, jobs))
    w, out = (t - v0) / 10800, {}
    for name, k in kept.items():
        shown = [between(k[0, 0, q], k[0, 1, q], w) for q in (0, 1)]
        plain = [k[1, 0, q] * (1 - w) + k[1, 1, q] * w for q in (0, 1)]
        gone = np.isnan(k).any(axis=(0, 1, 2))
        out[name] = np.where(gone, np.nan, [x[0] * (1 - s) + x[1] * s for x in (shown, plain)]).astype("float32")
    return out, age


# ---- a day ----

def one_day(day, out, rows=None, reports=None, maps=both):
    t0 = time.time()
    rows, reports = flights(day) if rows is None else rows, pilots(day) if reports is None else reports
    if len(rows) < 20000 and maps is both:
        raise RuntimeError(f"only {len(rows)} stretches: the archive wasn't read whole")
    t1 = time.time()
    join = lambda a, b: np.concatenate([a, b]).astype(float)
    got, age = read(join(rows["t"], reports[:, 0]), join(rows["lat"], reports[:, 1]), join(rows["lon"], reports[:, 2]), join(rows["fl"], reports[:, 3]),
                    join(rows["off"], reports[:, 0] - LEAD_H * 3600), maps)
    n, doc = len(rows), {}
    for name, v in got.items():
        doc[name], doc["said_" + name] = v[:, :n].astype("float16"), v[:, n:].astype("float16")
    doc.update({k: rows[k].astype(d) for k, d in (("flight", "i4"), ("seen", "?"), ("lat", "f2"), ("lon", "f2"), ("fl", "f2"), ("type", "u1"), ("rms", "f4"))},
               t=(rows["t"] - day.timestamp()).astype("i4"), age=age[:n].astype("f2"), said=reports[:, 4].astype("i1"), said_lat=reports[:, 1].astype("f2"),
               said_lon=reports[:, 2].astype("f2"))
    os.makedirs(out, exist_ok=True)
    path = os.path.join(out, f"{CODE}-{day:%Y%m%d}.npz")
    np.savez_compressed(path, **doc)
    ok = ~np.isnan(doc["noaa"][0])
    print(f"::notice title=Back test {day:%Y-%m-%d}::{n} stretches of {len(np.unique(rows['flight']))} flights, {ok.mean():.0%} with forecasts, takeoff heard for "
          f"{rows['seen'].mean():.0%}; {len(reports)} reports; {t1 - t0:.0f} + {time.time() - t1:.0f} s, {os.path.getsize(path) / 1e6:.1f} MB", flush=True)
    return path


# ---- the score ----

def part(lat, lon):
    us = (lat > 15) & (lat < 72) & (lon > -170) & (lon < -50)
    return {"everywhere": us | True, "North America": us, "elsewhere": ~us}


def order(v, hit):
    """How often a bumpy one stood in rougher forecast air than one that wasn't (0.5: chance)."""
    return lb.agrees(hit.astype(int), v, 1) if hit.any() and not hit.all() else float("nan")


def table(show, hit):
    """[bumpy and shown, bumpy and not shown, not bumpy but shown, neither]"""
    return [int((a & b).sum()) for a, b in ((show, hit), (~show, hit), (show, ~hit), (~show, ~hit))]


def score(folder, final=False):
    """The open days' (or, with final, the locked days') tables as a dict."""
    all_days = {}
    for k, d in enumerate(days()):
        path = os.path.join(folder, f"{CODE}-{d:%Y%m%d}.npz")
        if os.path.exists(path):
            all_days[k] = path
    opened = [k for k in all_days if k not in LOCKED]
    load = lambda ks: [dict(np.load(all_days[k])) for k in ks]
    D = load(opened)
    if not D:
        raise SystemExit("no days read yet")
    kind, rms = (np.concatenate([d[k] for d in D]) for k in ("type", "rms"))
    limit = np.array([np.quantile(rms[kind == k], SHAKEN) if (kind == k).sum() >= 1000 else np.inf for k in range(256)])        # frozen on the open days
    same = {}                                                           # the estimate's limit that shows as much rough air as NOAA's, on the open days too
    for judge, a in (("tracks", ""), ("pilots", "said_")):
        x, y = (np.concatenate([d[a + n][0] for d in D]) for n in SOURCES)
        ok = ~np.isnan(x) & ~np.isnan(y)
        same[judge] = float(np.quantile(y[ok].astype(float), 1 - (x[ok] >= MODERATE - 1e-3).mean()))
    if final:
        D = load([k for k in all_days if k in LOCKED])
        if not D:
            raise SystemExit("no locked days read yet")
    out = {"days": len(D), "final": final, "tracks": {}, "pilots": {}, "by": {}}
    for judge, a in (("tracks", ""), ("pilots", "said_")):
        X = []
        for i, d in enumerate(D):
            hit = d["rms"] > limit[d["type"]] if judge == "tracks" else d["said"] >= 2
            ok = ~np.isnan(d[a + "noaa"][0]) & ~np.isnan(d[a + "wtd"][0]) & (np.isfinite(limit[d["type"]]) if judge == "tracks" else True)
            X.append((np.full(ok.sum(), i), hit[ok], d[a + "lat"][ok], d[a + "lon"][ok], *(d[a + n][q][ok].astype(float) for n in SOURCES for q in (0, 1))))
        day, hit, lat, lon, ns, np_, ws, wp = (np.concatenate(z) for z in zip(*X))
        for region, m in part(lat, lon).items():
            r = {"all": int(m.sum()), "bumpy": int(hit[m].sum())}
            if r["bumpy"] < FEW:
                continue
            for name, s, p, lim in (("noaa", ns, np_, MODERATE - 1e-3), ("wtd", ws, wp, MODERATE - 1e-3), ("wtd, as much shown", ws, wp, same[judge])):
                r[name] = {"table": table(s[m] >= lim, hit[m]), "order": order(p[m], hit[m])}
            rng, diff, per = np.random.default_rng(1), [], [np.flatnonzero(m & (day == i)) for i in range(len(D))]
            for _ in range(200):                                        # days drawn again and again: how much hangs on which days were read
                q = np.concatenate([per[i] for i in rng.integers(0, len(D), len(D))])
                if len(q) > 200000:
                    q = rng.choice(q, 200000)
                diff.append(order(np_[q], hit[q]) - order(wp[q], hit[q]))
            r["noaa less wtd"] = [round(float(x), 4) for x in np.nanpercentile(diff, (5, 95))]
            out[judge][region] = r
    # whole flights: an hour or more of cruise heard
    F = []
    for i, d in enumerate(D):
        ok = ~np.isnan(d["noaa"][0]) & ~np.isnan(d["wtd"][0])
        f, at, n = np.unique(d["flight"][ok], return_inverse=True, return_counts=True)
        worst = lambda v: np.maximum.reduceat(v[ok][np.argsort(at, kind="stable")], np.r_[0, np.cumsum(n)[:-1]]) if len(f) else v[:0]
        F.append(np.c_[n >= 6, worst((d["rms"] > limit[d["type"]]).astype(float)), worst(d["noaa"][0].astype(float)), worst(d["wtd"][0].astype(float))])
    F = np.concatenate(F)
    F = F[F[:, 0] > 0]
    out["flights"] = {"all": len(F), **{n: table(F[:, 2 + k] >= MODERATE - 1e-3, F[:, 1] > 0) for k, n in enumerate(SOURCES)}}
    # hours since the run, and the time of year
    age, month, hit, a, b = (np.concatenate(z) for z in zip(*[(d["age"][ok], np.full(ok.sum(), m), (d["rms"] > limit[d["type"]])[ok], d["noaa"][1][ok].astype(float), d["wtd"][1][ok].astype(float))
                                                             for d, m in zip(D, [days()[k].month for k in all_days if (k in LOCKED) == final])
                                                             for ok in [~np.isnan(d["noaa"][0]) & ~np.isnan(d["wtd"][0])]]))
    for name, m in (*((f"{lo} to {hi} h old", (age >= lo) & (age <= hi)) for lo, hi in ((6, 9), (12, 15), (18, 24), (27, 36))),
                    *((s, np.isin(month, q)) for s, q in (("Mar-May", (3, 4, 5)), ("Jun-Aug", (6, 7, 8)), ("Sep-Nov", (9, 10, 11)), ("Dec-Feb", (12, 1, 2))))):
        if hit[m].sum() >= FEW:
            out["by"][name] = [int(m.sum()), order(a[m], hit[m]), order(b[m], hit[m])]
    return out


def words(s):
    say = lambda t: f"found {t[0] / max(1, t[0] + t[1]):4.0%} of the bumpy, wrongly showed {t[2] / max(1, t[2] + t[3]):4.0%} of the rest; right {t[0] / max(1, t[0] + t[2]):4.0%} of the times it showed bumps"
    out = [f"{s['days']} {'locked' if s['final'] else 'open'} days"]
    for judge in ("tracks", "pilots"):
        for region, r in s[judge].items():
            out.append(f"\n{judge}, {region}: {r['all']} {'stretches' if judge == 'tracks' else 'reports'}, {r['bumpy']} bumpy")
            for n in ("noaa", "wtd", "wtd, as much shown"):
                out.append(f"  {n:20s} {say(r[n]['table'])}; order {r[n]['order']:.3f}")
            out.append(f"  order, noaa less wtd: 90% between {r['noaa less wtd'][0]:+.3f} and {r['noaa less wtd'][1]:+.3f}")
    out.append(f"\nwhole flights: {s['flights']['all']}")
    out += [f"  {n:20s} {say(s['flights'][n])}" for n in SOURCES]
    out.append("\ntracks, order (noaa, wtd)")
    out += [f"  {k:16s} {n:8d}  {a:.3f}  {b:.3f}" for k, (n, a, b) in s["by"].items()]
    return "\n".join(out)


def jobs(groups=16):
    names = sorted(({f"{d:%Y%m%d}" for d in days()} - SHORT), key=lambda x: (int(x[-1]) % 5, x))      # if it stops half way, what is there is spread over the year
    return [" ".join(names[k::groups]) for k in range(groups)]


if __name__ == "__main__":
    if sys.argv[1:2] == ["day"] and len(sys.argv) == 4:
        one_day(datetime.strptime(sys.argv[2], "%Y%m%d").replace(tzinfo=timezone.utc), sys.argv[3])
    elif sys.argv[1:2] == ["jobs"]:
        print(json.dumps(jobs()))
    elif sys.argv[1:2] == ["score"] and len(sys.argv) > 2:
        got = score(sys.argv[2], "--final" in sys.argv)
        print(words(got))
    else:
        raise SystemExit(__doc__)
