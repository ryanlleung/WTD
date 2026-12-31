#!/usr/bin/env python3
"""Teaches the forecast where airliners really were shaken (--mirror in gtg_route.py uses it from FL240 up).

    python tools/learn_bumps.py read WORK          (days not read yet, newest first, for up to MINUTES; then tests the model on all of them)
    python tools/learn_bumps.py publish OUT        (model.txt.gz and index.json, from the branch "bumps")
    python tools/learn_bumps.py score WORK         the model against NOAA's maps on the days in WORK

A bump here is how much the vertical rate and the ground speed wobble over ten minutes of level cruise (stretches), from adsb.lol's daily archive of
every aircraft its receivers saw (ODbL 1.0), ranked among aircraft of its type. On 22, 27 and 28 Dec 2026 it rose step by step
with what 1,938 pilots nearby reported (US only: there are hardly any reports elsewhere). For each stretch near a forecast map's
time and height the model sees NOAA's official maps and WTD's own GFS estimate there (bump_inputs in gtg_route.py), never the
place itself, or it would learn where the receivers are. The model itself comes from the old days of 2023 (tools/learn_old.py);
the days read here test it. Its answers are mixed with the official maps (BumpMix in gtg_route.py), then spread over the official maps' own steps, so that
over the air really flown as much is light, moderate and severe as on NOAA's maps: it moves the rough air, it doesn't add any.
The learned maps are only used while they beat NOAA's own on days the model never saw, at finding shaken flights and by pilots' reports (better); without them the site shows NOAA's as
before. WORK holds numbers only (no aircraft, no flight, places to a degree) and is the branch "bumps", so WTD keeps what it learned from
even if the archive stops one day: don't delete it. Run once a day by .github/workflows/routes.yml.
"""
import glob
import gzip
import json
import os
import sys
import time
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone
from multiprocessing import Pool

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path[:0] = [HERE, os.path.join(HERE, "..")]
import numpy as np  # noqa: E402

import gtg_route as g  # noqa: E402

try:
    from orjson import loads
except ImportError:
    loads = json.loads

MODEL = os.path.join(HERE, "bumps_model.txt.gz")        # written by tools/learn_old.py
CODE = 2                # raise it when what is kept changes: every day NOAA still has is read again
DAYS, MINUTES = 27, 60  # NOAA keeps its maps about four weeks; the days that don't fit in a run wait for the next
KEEP, PLACES = 45, 40000        # days it is tested on, the newest; stretches kept of each
LEAST = 8               # days before it is tested
MIN_FT = 24000
HOURS = range(6, 25, 3) # of the 00Z run
NEAR_S = 45 * 60        # a stretch counts for a map this close in time
ROLL = 7                # degrees: a turn makes the vertical rate jump too (Kopec et al. 2016 leave these out)
BUMPY = 0.95            # the model learns to tell the bumpiest 5% of stretches
JETS = set("A319 A320 A321 A19N A20N A21N A332 A333 A338 A339 A343 A346 A359 A35K A388 B737 B738 B739 B38M B39M B744 B748 B752 B753 B762 B763 B764 "
           "B772 B773 B77L B77W B788 B789 B78X E170 E75L E75S E190 E195 E290 E295 CRJ7 CRJ9 BCS1 BCS3".split())
TYPES = sorted(JETS)
ROW = [("t", "i4"), ("lat", "f4"), ("lon", "f4"), ("fl", "f4"), ("type", "u1"), ("rms", "f4")]


# ---- the bumps ----

def stretches(raw):
    """One aircraft's day: [(second of the day, lat, lon, FL, type, wobble)], one per ten minutes of level cruise. The wobble is that of the
    vertical rate (ft/min) times that of the ground speed (kt), as a logarithm: only for telling which of two aircraft of a type was shaken more.
    Left out: vertical rates in steps of 32 ft/min instead of 64 or more. They are another instrument's (Mode S, not ADS-B), which jumps about in
    smooth air too; until 31 Dec 2026 they were counted, and made up most of what was called shaken over Australia, India and South East Asia."""
    try:
        raw = gzip.decompress(raw) if raw[:2] == b"\x1f\x8b" else raw
        at = raw.find(b'"t":"', 0, 400)
        if at >= 0 and raw[at + 5:at + 9].decode().rstrip('"') not in JETS:
            return []
        j = loads(raw)
    except Exception:
        return []
    if j.get("t") not in JETS:
        return []
    t0, kind, by, out = j["timestamp"] % 86400, TYPES.index(j["t"]), {}, []
    rows = [(t0 + p[0], p[1], p[2], p[3], p[7], p[13] if len(p) > 13 and isinstance(p[13], (int, float)) else 0, p[4] if isinstance(p[4], (int, float)) else np.nan) for p in j.get("trace", []) if isinstance(p[3], (int, float)) and p[3] >= MIN_FT and p[9] in ("adsb_icao", "adsb_icao_nt", "adsr_icao")]
    for r in rows:
        by.setdefault(int(r[0] // 600), []).append(r)
    all_t, all_ft = np.array([r[0] for r in rows]), np.array([r[3] for r in rows], float)
    for r in by.values():
        if len(r) < 12 or r[-1][0] - r[0][0] < 400 or any(not isinstance(x[4], (int, float)) for x in r):
            continue
        t, ft = np.array([x[0] for x in r]), np.array([x[3] for x in r], float)
        mid = np.median(ft)
        near = (all_t >= t[0] - 240) & (all_t <= t[-1] + 240)          # no climb or descent just before or after
        if np.abs(all_ft[near] - mid).max() > 400 or all_t[near][0] > t[0] - 120 or all_t[near][-1] < t[-1] + 120:
            continue
        if max(abs(x[5]) for x in r) > ROLL:                            # turning
            continue
        v, gs, w = np.array([x[4] for x in r], float), np.array([x[6] for x in r], float), np.clip(np.gradient(t), 0, 20)[1:-1]
        if np.gcd.reduce(np.abs(v).astype(int)) % 64:
            continue
        gap = t[2:] - t[:-2]                                            # against the line between the points either side: a smooth wave or a slow drift is no bump
        w = w * (gap < 60)

        def wobble(v, most):
            off = np.minimum(np.abs(v[1:-1] - (v[:-2] * (t[2:] - t[1:-1]) + v[2:] * (t[1:-1] - t[:-2])) / np.maximum(gap, 1e-3)), most)
            ok = np.isfinite(off)
            return float(np.sqrt((w[ok] * off[ok] ** 2).sum() / max(w[ok].sum(), 1e-6)))
        m = r[len(r) // 2]
        out.append((int(m[0]), m[1], m[2], mid / 100, kind, float(np.log(wobble(v, 400) + 5) + np.log(wobble(gs, 20) + .05))))
    return out


def flown(day, files=None, workers=None):
    """Every stretch of one UTC day (datetime)."""
    import all_routes as ar
    out = []
    with Pool(workers) as pool:
        for got in pool.imap_unordered(stretches, (raw for _, raw in (files or ar.files_of)(f"{day:%Y.%m.%d}")), chunksize=32):
            out += got
    return np.array(out, dtype=ROW)


# ---- what the forecast had there ----

def places(rows, hour, near=NEAR_S):
    """The stretches near a map's time: (their rows, map row, map column, level) for the closest level."""
    lv = np.array(g.BUMP_LEVELS)
    k = np.flatnonzero((np.abs(rows["t"] - hour * 3600) <= near) & (np.abs(rows["lat"]) < 75) & (rows["fl"] <= lv[-1] + 15) & (rows["fl"] >= lv[0] - 15))
    r, c = g.wafs_pixels(rows["lat"][k], rows["lon"][k])
    return k, r, c, lv[np.abs(rows["fl"][k][:, None] - lv).argmin(1)]


def seen(job, near=NEAR_S):
    """What the model sees for the stretches near one map, and what the official map says there: (row numbers, inputs, EDR)."""
    rows, run, fhr = job
    k, r, c, lv = places(rows, (run + timedelta(hours=fhr) - DAY0(rows, run, fhr)).total_seconds() / 3600, near)
    if not len(k):
        return None
    edr = g.fetch_wafs_levels(run, fhr)
    if edr is None:
        raise LookupError(f"no maps from {run:%d %b %HZ} +{fhr}")
    est, parts = g.fetch_between(run, fhr, g.LEVEL_HPA)
    X, off = np.zeros((len(k), len(g.BUMP_ALL)), "float32"), np.zeros(len(k), "float32")
    for fl in g.BUMP_LEVELS:
        m = lv == fl
        if m.any():
            f = g.bump_inputs(edr, est, parts, fl, g.BUMP_ALL)
            at = r[m] * g.WAFS_SIZE[0] + c[m]
            X[m], off[m] = f[at], g.official_at(edr, fl).ravel()[at]
    return k, X, off


def DAY0(rows, run, fhr):
    """Midnight of the day the stretches are from: the 00Z run itself for +6 to +24 h, a day later for the longer ones."""
    return run if fhr <= 24 else run + timedelta(hours=24)


def told(day, workers=3, reports=None):
    """What pilots said that day (tools/accuracy.py), with the same inputs: said (0 smooth to 3 severe), said_X, said_off. The judge that
    wasn't learned from: nearly all of them are over North America."""
    if reports is None:
        import accuracy
        reports = accuracy.reports(day)
    rows = np.zeros(len(reports), ROW)
    for i, name in ((0, "lat"), (1, "lon"), (2, "fl")):
        rows[name] = [r[i] for r in reports]
    rows["t"] = [r[3] - day.timestamp() for r in reports]
    with ThreadPoolExecutor(workers) as ex:
        got = [x for x in ex.map(lambda j: seen(j, 5400), [(rows, day, h) for h in HOURS]) if x]
    k, X, off = (np.concatenate([x[i] for x in got]) for i in range(3))
    return {"said": np.array([r[4] for r in reports], "i1")[k], "said_X": X.astype("float16"), "said_off": off,
            **{f"said_{n}": rows[n][k].astype("f4") for n in ("lat", "lon", "fl", "t")}}


def day_table(day, workers=3, late=False, rows=None, reports=None):
    """One day as arrays: type, wobble, lat, lon, level, inputs, official EDR. late: from the run 24 h earlier."""
    rows = flown(day) if rows is None else rows
    run = day - timedelta(hours=24 if late else 0)
    with ThreadPoolExecutor(workers) as ex:
        got = [x for x in ex.map(seen, [(rows, run, h + (24 if late else 0)) for h in HOURS]) if x]
    k, X, off = (np.concatenate([x[i] for x in got]) for i in range(3))
    some = np.sort(np.random.default_rng(1).permutation(len(k))[:PLACES])
    whole = lambda a: np.round(a[k][some]).astype("i2")
    return {**({} if late else told(day, workers, reports)), "type": rows["type"][k][some], "rms": rows["rms"][k][some], "lat": whole(rows["lat"]), "lon": whole(rows["lon"]), "fl": rows["fl"][k][some].astype("f2"),
            "t": rows["t"][k][some], "X": X[some].astype("float16"), "off": off[some]}


# ---- learning ----

def bumpiness(kind, rms):
    """Each stretch's rank among aircraft of its type, 0 to 1."""
    out = np.zeros(len(rms))
    for t in np.unique(kind):
        m = kind == t
        out[m] = (np.argsort(np.argsort(rms[m], kind="stable"), kind="stable") + .5) / m.sum()
    return out


def odds(x):
    """[values, how high each stands among all of x, as log odds]: at most 400 values."""
    v, n = np.unique(np.round(np.asarray(x, "float64"), 4), return_counts=True)
    p = (np.cumsum(n) - n / 2) / n.sum()
    if len(v) > 400:
        k = np.unique(np.searchsorted(p, np.linspace(p[0], p[-1], 400)).clip(0, len(v) - 1)); v, p = v[k], p[k]
    return [v.round(4).tolist(), np.log((p + .002) / (1.002 - p)).round(4).tolist()]


def fit(p, off):
    """What turns the model's answers p into a map: (mix for BumpMix, cuts). cuts are [EDR step of the official maps, the answer from which it is shown]."""
    mix = {"official": odds(off), "learned": odds(p)}
    v = g.BumpMix(None, mix).of(off, p)
    steps = [x for x in np.arange(g.WAFS_MIN + .01, off.max() + .01, .02) if np.sum(off >= x - .011) >= 30]     # the maps' own; finer ones only make the files larger
    return mix, [[round(float(x), 2), float(np.quantile(v, 1 - np.mean(off >= x - .011)))] for x in steps]


def model():
    import lightgbm as lgb
    with open(MODEL, "rb") as f:
        return lgb.Booster(model_str=gzip.decompress(f.read()).decode())


def tables(work):
    out = {}
    for f in sorted(glob.glob(os.path.join(work, f"day-{CODE}-*.npz"))):
        with np.load(f) as z:
            d = out[os.path.basename(f)[6:14]] = dict(z)
    return out


# ---- is it better than the official maps? ----

REGIONS = {"everywhere": lambda la, lo: la == la, "North America": lambda la, lo: (la > 15) & (la < 60) & (lo > -140) & (lo < -55),
           "Europe": lambda la, lo: (la > 35) & (la < 72) & (lo > -12) & (lo < 45), "East Asia": lambda la, lo: (la > -10) & (la < 50) & (lo > 95) & (lo < 150),
           "elsewhere": lambda la, lo: ~(((la > 15) & (la < 60) & (lo > -140) & (lo < -55)) | ((la > 35) & (la < 72) & (lo > -12) & (lo < 45)) | ((la > -10) & (la < 50) & (lo > 95) & (lo < 150)))}
WORST = 0.97            # what the forecast should find: the bumpiest 3% of stretches


def tally(edr, rank, la, lo):
    """{region: [stretches, bumpy ones, then for light and moderate: shown rough, bumpy ones among them]}."""
    out = {}
    for name, inside in REGIONS.items():
        m = inside(la, lo); b = rank[m] >= WORST
        out[name] = [int(m.sum()), int(b.sum())]
        for v in (.14, .20):
            s = edr[m] >= v - 1e-6
            out[name] += [int(s.sum()), int((s & b).sum())]
    return out


def add(a, b):
    return {k: [x + y for x, y in zip(a.get(k, [0] * len(v)), v)] for k, v in b.items()}


def line(t):
    n, b, s1, f1, s2, f2 = t
    return f"light+ covers {100 * s1 / n:4.1f}%, finds {100 * f1 / max(b, 1):4.1f}% ({f1 / max(b, 1) / max(s1 / n, 1e-9):.2f}x luck) | moderate+ covers {100 * s2 / n:4.1f}%, finds {100 * f2 / max(b, 1):4.1f}% ({f2 / max(b, 1) / max(s2 / n, 1e-9):.2f}x)"


def compare(days, m=None, folds=3):
    """The learned maps against the official ones on DAYS, none of which the model saw: ({region: official}, {region: learned}, what pilots say of both).
    How its answers become a map (fit) is worked out on the other days, never on the ones scored or those next to them."""
    names, a, b, said, m = sorted(days), {}, {}, [], m or model()
    rank = dict(zip(names, np.split(bumpiness(np.concatenate([days[d]["type"] for d in names]), np.concatenate([days[d]["rms"] for d in names])),
                                    np.cumsum([len(days[d]["rms"]) for d in names])[:-1])))
    ask = lambda x: m.predict(x.astype("float32"), raw_score=True) if len(x) else np.zeros(0)
    ans = {d: (ask(z["X"]), ask(z["said_X"]) if "said" in z else None) for d, z in days.items()}
    for block in np.array_split(names, folds):
        ts = [datetime.strptime(d, "%Y%m%d") for d in block]
        old = [d for d in names if not ts[0] - timedelta(days=2) < datetime.strptime(d, "%Y%m%d") < ts[-1] + timedelta(days=2)]
        mix, cuts = fit(np.concatenate([ans[d][0] for d in old]), np.concatenate([days[d]["off"] for d in old]))
        shown = lambda off, p: g.between_values(g.BumpMix(None, mix).of(off, p), cuts)
        for d in block:
            z = days[d]
            a = add(a, tally(z["off"], rank[d], z["lat"], z["lon"]))
            b = add(b, tally(shown(z["off"], ans[d][0]), rank[d], z["lat"], z["lon"]))
            if "said" in z:
                said.append((z["said"], z["said_off"], shown(z["said_off"], ans[d][1])))
    if not said:
        return a, b, None
    s, n, l = (np.concatenate([x[i] for x in said]) for i in range(3))
    return a, b, {"reports": len(s), "noaa": [agrees(s, n, k) for k in (1, 2)], "learned": [agrees(s, l, k) for k in (1, 2)]}


def word(p):
    return "No pilots' reports" if not p else (f"{p['reports']} pilots' reports put in order (light or worse, moderate or worse; 0.5 is chance): "
                                               f"NOAA {p['noaa'][0]:.3f}, {p['noaa'][1]:.3f}; learned {p['learned'][0]:.3f}, {p['learned'][1]:.3f}")


def agrees(said, shown, least):
    """How often a report of `least` or worse stood in rougher forecast air than one of less (0.5: no better than chance)."""
    r = np.unique(shown, return_inverse=True, return_counts=True)
    rank = (np.cumsum(r[2]) - (r[2] - 1) / 2)[r[1]]
    hit = said >= least
    n, m = hit.sum(), (~hit).sum()
    return float((rank[hit].sum() - n * (n + 1) / 2) / max(n * m, 1))


def better(a, b, pilots=None):
    """May the learned maps stand in for the official ones? They must find more of the bumpy air without showing more rough air, everywhere
    together, be no worse than a hair in any part of the world, and agree better with what pilots said (pilots: {"noaa", "learned": [light, moderate]})."""
    gain = lambda x, k: x[k + 1] / max(x[1], 1) - x[k] / max(x[0], 1)        # found, less what luck would find
    return (all(gain(b["everywhere"], k) > gain(a["everywhere"], k) + .02 for k in (2, 4)) and all(gain(b[r], k) > gain(a[r], k) - .02 for r in a for k in (2, 4))
            and bool(pilots) and all(y > x for x, y in zip(pilots["noaa"], pilots["learned"])))


# ---- once a day ----

def read(work, now=None, day=day_table, minutes=MINUTES):
    """Read the days not in WORK yet, newest first. How many were read."""
    now, t0, n = now or datetime.now(timezone.utc), time.time(), 0
    os.makedirs(work, exist_ok=True)
    today = now.replace(hour=0, minute=0, second=0, microsecond=0)
    for k in range(1, DAYS + 1):
        d = today - timedelta(days=k)
        path = os.path.join(work, f"day-{CODE}-{d:%Y%m%d}.npz")
        if os.path.exists(path):
            continue
        if time.time() - t0 > minutes * 60:
            print("  the days before that are left for the next run")
            break
        t1 = time.time()
        try:
            z = day(d)
        except Exception as e:             # not out yet, or the download broke off: a later run reads it
            print(f"  {d:%d %b}: {type(e).__name__} {e}", flush=True)
            continue
        np.savez_compressed(path + ".tmp.npz", **z)
        os.replace(path + ".tmp.npz", path)
        n += 1
        print(f"::notice title=Bumps {d:%d %b}::{len(z['rms'])} stretches in {time.time() - t1:.0f} s", flush=True)
    old = sorted(glob.glob(os.path.join(work, "day-*.npz")))
    for f in [f for f in old if not os.path.basename(f).startswith(f"day-{CODE}-")] + [f for f in old if os.path.basename(f).startswith(f"day-{CODE}-")][:-KEEP]:
        os.remove(f)
    return n


def learn(work):
    """Whether the model (tools/learn_old.py, from days of 2023) beats the official maps on every day in WORK, and what turns its answers into maps."""
    days = tables(work)
    if len(days) < LEAST:
        return print(f"  {len(days)} days so far; {LEAST} are needed")
    m = model()
    a, b, p = compare(days, m)
    for r in a:
        print(f"{r:14} NOAA    {line(a[r])}\n{'':14} learned {line(b[r])}", flush=True)
    mix, cuts = fit(np.concatenate([m.predict(d["X"].astype("float32"), raw_score=True) for d in days.values()]), np.concatenate([d["off"] for d in days.values()]))
    with open(MODEL, "rb") as f, open(os.path.join(work, "model.txt.gz"), "wb") as out:
        out.write(f.read())
    doc = {"code": CODE, "made": int(time.time()), "better": better(a, b, p), "inputs": list(g.BUMP_ALL), "map": g.BUMP_MAP, "mix": mix, "cuts": cuts, "days": sorted(days),
           "score": {"noaa": a, "learned": b, "pilots": p}, "source": "flights: adsb.lol daily archive (ODbL 1.0); pilots' reports: Iowa Environmental Mesonet and NOAA; forecasts: NOAA"}
    try:                                   # the first day it was shown, for the public score (tools/accuracy.py)
        with open(os.path.join(work, "index.json")) as f:
            was = json.load(f)
    except (OSError, ValueError):
        was = {}
    if doc["better"]:
        doc["since"] = was.get("since") if was.get("better") and was.get("since") else f"{datetime.now(timezone.utc):%Y-%m-%d}"
    with open(os.path.join(work, "index.json"), "w") as f:
        json.dump(doc, f, separators=(",", ":"))
    print(f"::notice title=Learned from flights::{len(days)} days to {max(days)}; {'better than' if doc['better'] else 'NOT better than, so not used instead of'} NOAA's maps. "
          f"NOAA: {line(a['everywhere'])}. Learned: {line(b['everywhere'])}. {word(p)}")
    return doc


def stale(work):
    """Is what WORK holds from another model, or from none?"""
    try:
        with open(MODEL, "rb") as f, open(os.path.join(work, "model.txt.gz"), "rb") as had, open(os.path.join(work, "index.json")) as ix:
            return f.read() != had.read() or json.load(ix).get("map") != g.BUMP_MAP
    except OSError:
        return True


def publish(out, get=None):
    repo = os.environ.get("GITHUB_REPOSITORY", "ryanlleung/WTD")
    get = get or (lambda name: g.http_get(f"https://raw.githubusercontent.com/{repo}/bumps/{name}", timeout=60))
    ix, model = get("index.json"), get("model.txt.gz")
    json.loads(ix), gzip.decompress(model)
    os.makedirs(out, exist_ok=True)
    for name, body in (("model.txt.gz", model), ("index.json", ix)):
        with open(os.path.join(out, name), "wb") as f:
            f.write(body)


if __name__ == "__main__":
    if sys.argv[1:2] == ["read"]:
        if read(sys.argv[2]) or stale(sys.argv[2]):
            learn(sys.argv[2])
    elif sys.argv[1:2] == ["score"]:
        x, y, p = compare(tables(sys.argv[2]))
        for r in x:
            print(f"{r:14} NOAA    {line(x[r])}\n{'':14} learned {line(y[r])}")
        print(word(p))
        print("better" if better(x, y, p) else "not better")
    elif sys.argv[1:2] == ["publish"]:
        publish(sys.argv[2])
    else:
        raise SystemExit(__doc__)
