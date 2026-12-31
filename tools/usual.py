#!/usr/bin/env python3
"""How bumpy a place usually is at a height and time of year, for flights no forecast reaches yet.

    python tools/usual.py teach MAPS        the model, from zips of official maps in MAPS (tools/save_maps.py) -> tools/usual_model.txt.gz (commit it; about 10 min)
    python tools/usual.py jobs              the groups for .github/workflows/usual.yml, which reads all 25 years in about 15 min
    python tools/usual.py read GROUP OUT    that group's moments -> OUT/<CODE>-<GROUP>.npz
    python tools/usual.py score DIR DAYS    the test against the flights and pilots of 2023, whose year is left out (DIR: the release "usual", DAYS: "backtest")
    python tools/usual.py write DIR         site/usual/ (commit it)

The weather: ERA5, the European weather centre's record of the whole world by the hour since 1940 (CC BY 4.0), from Google's public copy,
0.25 degrees, on pressure levels 25 to 50 hPa apart. One moment every STEP_H hours from 2001 to 2025, at 00, 06, 12 and 18 UTC in turn.
The model says what WTD would have shown there: how likely light and moderate (or worse) are on its maps, as a flight reads them
(reading in tools/accuracy.py). It learned that from December 2026, when both the maps and ERA5 are there, from the weather alone; it is never told
the place or the date. On 2023's flights and pilots' reports it does as well as a forecast made the day before.
Averages over 25 years need no single day to be right. What the page makes of them: usual in site/app.js.
"""
import glob
import gzip
import json
import os
import sys
import time
import urllib.request
import zipfile
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone
from multiprocessing import Pool

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path[:0] = [HERE, os.path.join(HERE, "..")]
import numpy as np  # noqa: E402

import gtg_route as g  # noqa: E402

CODE = 2                # raise it when what is read changes
MODEL = os.path.join(HERE, "usual_model.txt.gz")
YEARS, STEP_H, GROUPS = (2001, 2025), 78, 16
ERA5 = "https://storage.googleapis.com/gcp-public-data-arco-era5/ar/full_37-1h-0p25deg-chunk-1.zarr-v3"
HPA = (1, 2, 3, 5, 7, 10, 20, 30, 50, 70, 100, 125, 150, 175, 200, 225, 250, 300, 350, 400, 450, 500, 550, 600, 650, 700, 750, 775, 800, 825, 850, 875, 900, 925, 950, 975, 1000)
WANT = (100, 125, 150, 175, 200, 225, 250, 300, 350, 400, 450, 500, 550, 700)
FLS = {180: 500, 240: 400, 270: 350, 300: 300, 340: 250, 363: 225, 390: 200, 414: 175, 450: 150}       # flight level -> hPa
KEEP = (180, 240, 270, 300, 340, 390, 450)                   # kept of each moment
LAT, LON = 90 - np.arange(721) * .25, np.arange(1440) * .25
ROWS, COLS = np.arange(75, -76, -1), np.arange(-180, 180)               # what is kept: whole degrees
PARTS_YEAR, STEP_DEG, SMOOTH_DEG = 24, 1.5, 1.         # the files of site/usual/: one for each half month, a value every 1.5 degrees
LIMITS = (("light", .139), ("moderate", .199))
PARTS = ("ellrod1", "brown2", "frontRi", "shear", "deformation", "stability", "speed", "theta_gradient", "divergence", "vorticity")
NAMES = ("est", "est mean 5", "est mean 13", "est below", "est above", "est max 3", *PARTS, "ri", "mountain_wave", "cold", "cape", "rain", "rain mean 9",
         *("mean " + n for n in ("ellrod1", "brown2", "frontRi", "deformation", "mountain_wave", "speed", "vorticity")), "worst", "level")


# ---- the weather ----

def era5(name, when, tries=5):
    """One field at one hour: [level,] 721 x 1440."""
    from numcodecs import Blosc
    deep, h = name in ("u_component_of_wind", "v_component_of_wind", "temperature"), int((when - datetime(1900, 1, 1, tzinfo=timezone.utc)).total_seconds() // 3600)
    for k in range(tries):
        try:
            with urllib.request.urlopen(f"{ERA5}/{name}/{h}.0.0{'.0' if deep else ''}", timeout=120) as r:
                return np.frombuffer(Blosc().decode(r.read()), "<f4").reshape((37, 721, 1440) if deep else (721, 1440))
        except Exception:
            if k == tries - 1:
                raise
            time.sleep(2 * 2 ** k)


ROUGH = []


def rough():
    if not ROUGH:
        ROUGH.append(g.terrain_roughness(era5("geopotential_at_surface", datetime(2020, 1, 1, tzinfo=timezone.utc)) / 9.80665).astype("float32"))
    return ROUGH[0]


def weather(when):
    with ThreadPoolExecutor(3) as ex:
        got = list(ex.map(lambda n: era5(n, when), ("u_component_of_wind", "v_component_of_wind", "temperature", "top_net_thermal_radiation", "convective_available_potential_energy", "convective_precipitation")))
    pick = lambda a: {p: a[HPA.index(p)].copy() for p in WANT}
    return pick(got[0]), pick(got[1]), pick(got[2]), -got[3] / 3600, got[4], got[5] * 1000


def box(a, k):
    """The mean of k x k cells round each, across 0 degrees too."""
    r = k // 2
    c = np.cumsum(np.pad(a, ((r + 1, r), (0, 0)), mode="edge"), 0, dtype="float64")
    c = np.cumsum(np.pad((c[k:] - c[:-k]) / k, ((0, 0), (r + 1, r)), mode="wrap"), 1)
    return ((c[:, k:] - c[:, :-k]) / k).astype("float32")


def seen(X):
    """What the model sees, a height at a time: (flight level, [721, 1440, NAMES])."""
    U, V, T, cold, cape, rain = X
    low = np.hypot(U[700], V[700])
    wave, mw, P, E = rough() * low, g.mwt_edr(rough(), low), {}, {}
    for fl, p in FLS.items():
        q = g.cat_parts(U, V, T, p, LAT, LON)
        P[fl], E[fl] = {k: v.astype("float32") for k, v in q.items()}, np.maximum(g.cat_edr({n: q[n] for n in g.INDEX_STATS}), mw).astype("float32")
    fls, ln = sorted(FLS), lambda a: np.log(np.maximum(a, 1e-30))
    worst, wave = np.max([E[f] for f in fls if f >= 240], 0), np.log(np.maximum(wave, 1)).astype("float32")
    waves, rains = box(wave, 13), box(rain, 9)
    for k, fl in enumerate(fls):
        q, e = P[fl], E[fl]
        own = {"est": e, "est mean 5": box(e, 5), "est mean 13": box(e, 13), "est below": E[fls[max(k - 1, 0)]], "est above": E[fls[min(k + 1, len(fls) - 1)]],
               "est max 3": np.max([np.roll(e, (i, j), (0, 1)) for i in (-1, 0, 1) for j in (-1, 0, 1)], 0),
               "ri": np.minimum(q["stability"] / np.maximum(q["shear"] ** 2, 1e-9), 100), "mountain_wave": wave, "cold": cold, "cape": cape, "rain": rain, "rain mean 9": rains,
               **{"mean " + n: box(ln(q[n]), 13) for n in ("ellrod1", "brown2", "frontRi")}, **{"mean " + n: box(q[n], 13) for n in ("deformation", "speed", "vorticity")},
               "mean mountain_wave": waves, "worst": worst, "level": np.full(e.shape, fl, "float32"), **q}
        yield fl, np.stack([own[n] for n in NAMES], -1).astype("float32")


# ---- the model ----

def december(job, n=6000):
    """One moment of December 2026: what WTD would have shown (NOAA's maps with the model from flights) at n random pixels of each height, and the weather there."""
    import accuracy as ac
    folder, when = job
    run = when - timedelta(hours=6)
    run = run.replace(hour=run.hour // 6 * 6)
    fhr, own = int((when - run).total_seconds() // 3600), g.http_get

    def kept(url, *a, **k):                 # the pictures from the zips, everything else as ever
        name = url.rsplit("/", 1)[1]
        if "_wafs_" not in name:
            return own(url, *a, **k)
        with zipfile.ZipFile(os.path.join(folder, name[:8] + ".zip")) as z:
            return z.read(name)
    g.http_get = kept
    try:
        model = g.bump_model(os.environ.get("WTD_SITE", "https://ryanlleung.github.io/WTD"))
        if not model:
            raise RuntimeError("no model from flights on the site")
        edr = g.fetch_wafs_levels(run, fhr)
        maps = {180: edr[180], **g.bump_levels(edr, *g.fetch_between(run, fhr, g.LEVEL_HPA), model)}
    finally:
        g.http_get = own
    la, lo, rng = g.wafs_lats(), -g.WAFS_LON + (np.arange(900) + .5) / 450 * g.WAFS_LON, np.random.default_rng(int(when.timestamp()))
    r0, c0 = np.clip(np.round((90 - la) * 4), 0, 720).astype(int), np.round(np.mod(lo, 360) * 4).astype(int) % 1440
    w = np.cos(np.radians(la)) ** 2 * (np.abs(la) < 72)     # even over the ground
    out = []
    for fl, f in seen(weather(when)):
        r, c = rng.choice(600, n, p=w / w.sum()), rng.integers(0, 900, n)
        out.append((f[r0[r], c0[c]], ac.reading(maps[fl])[r, c]))
    print(f"  {when:%d %b %HZ}", flush=True)
    return tuple(np.concatenate(x) for x in zip(*out))


def learn(X, y):
    import lightgbm as lgb
    opt = dict(objective="binary", learning_rate=.08, num_leaves=31, min_data_in_leaf=2000, feature_fraction=.6, bagging_fraction=.7, bagging_freq=1, lambda_l2=10, max_bin=127, verbose=-1, seed=1)
    return {n: lgb.train(opt, lgb.Dataset(X, y >= lim), 250) for n, lim in LIMITS}


def teach(folder):
    days = sorted(os.path.basename(f)[:8] for f in glob.glob(os.path.join(folder, "*.zip")))
    first = datetime.strptime(days[0], "%Y%m%d").replace(tzinfo=timezone.utc) + timedelta(hours=6)
    want = [first + timedelta(hours=9 * k) for k in range(int((len(days) * 24 - 6) / 9))]
    want = [t for t in want if t < datetime.now(timezone.utc) - timedelta(days=6)]              # ERA5 is five to six days behind
    with Pool(3) as pool:
        got = pool.map(december, [(folder, t) for t in want], chunksize=1)
    X, y = (np.concatenate(x) for x in zip(*got))
    m = learn(X, y)
    with open(MODEL, "wb") as f:
        f.write(gzip.compress(json.dumps({"names": NAMES, **{k: v.model_to_string() for k, v in m.items()}}).encode(), mtime=0))
    print(f"learned from {len(want)} moments, {len(y)} places; {os.path.getsize(MODEL) / 1e3:.0f} KB")


def model():
    import lightgbm as lgb
    with open(MODEL, "rb") as f:
        doc = json.loads(gzip.decompress(f.read()))
    if tuple(doc["names"]) != NAMES:
        raise ValueError("the model was learned with other inputs")
    return [lgb.Booster(model_str=doc[n]) for n, _ in LIMITS]


# ---- 25 years ----

def moments(group=None):
    t, out = datetime(YEARS[0], 1, 1, tzinfo=timezone.utc), []
    while t.year <= YEARS[1]:
        out.append(t)
        t += timedelta(hours=STEP_H)
    return out if group is None else out[group::GROUPS]


OWN = []


def chances(when):
    """[light, moderate] x KEEP x ROWS x COLS in whole per cent."""
    if not OWN:
        OWN.append(model())
    at, out = np.ix_((90 - ROWS) * 4, np.mod(COLS, 360) * 4), np.zeros((2, len(KEEP), len(ROWS), len(COLS)), "u1")
    for fl, f in seen(weather(when)):
        if fl in KEEP:
            x = f[at].reshape(-1, len(NAMES))
            for q, m in enumerate(OWN[0]):
                out[q, KEEP.index(fl)] = np.round(100 * m.predict(x, num_threads=1)).reshape(len(ROWS), len(COLS))
    return out


def read(group, out):
    want, t0 = moments(group), time.time()
    with Pool() as pool:
        got = pool.map(chances, want, chunksize=1)
    os.makedirs(out, exist_ok=True)
    path = os.path.join(out, f"{CODE}-{group:02d}.npz")
    np.savez_compressed(path, t=np.array([t.timestamp() for t in want], "i8"), p=np.stack(got))
    print(f"::notice title=Usual, group {group}::{len(want)} moments in {time.time() - t0:.0f} s, {os.path.getsize(path) / 1e6:.0f} MB")


# ---- what is usual ----

def archive(folder):
    got = [np.load(f) for f in sorted(glob.glob(os.path.join(folder, f"{CODE}-*.npz")))]
    t = np.concatenate([z["t"] for z in got])
    if len(t) != len(moments()):
        raise SystemExit(f"{len(t)} of {len(moments())} moments are there")
    k = np.argsort(t)
    return t[k], np.concatenate([z["p"] for z in got])[k]


def year_share(t):
    """How far into its year each moment is, 0 to 1."""
    a = np.asarray(t, "i8").astype("datetime64[s]")
    y = a.astype("datetime64[Y]")
    return (a - y.astype("datetime64[s]")).astype(float) / ((y + np.timedelta64(1, "Y")).astype("datetime64[s]") - y.astype("datetime64[s]")).astype(float)


def usual(t, p, keep=None, parts=PARTS_YEAR, days=20):
    """[parts of the year, light and moderate, KEEP, ROWS, COLS]: the mean chance in per cent round the middle of each part, the days near it counting most."""
    at, out = year_share(t), []
    for k in range(parts):
        d = np.abs(at - (k + .5) / parts)
        w = np.exp(-.5 * (np.minimum(d, 1 - d) * 365.25 / days) ** 2) * (1 if keep is None else keep)
        j = np.flatnonzero(w > .01)
        out.append(np.tensordot((w[j] / w[j].sum()).astype("float32"), p[j].astype("float32"), 1))
    return np.stack(out)


def place(C, t, lat, lon, fl, parts=PARTS_YEAR):
    """The chance of moderate at places (the part of the year each is in; place and height read between)."""
    n, F = np.minimum(parts - 1, (year_share(t) * parts).astype(int)), np.array(KEEP)
    y, x = np.clip(75 - lat, 0, 149.999), np.mod(lon + 180, 360)
    r, c, k = y.astype(int), x.astype(int) % 360, np.clip(np.searchsorted(F, fl, side="right") - 1, 0, len(F) - 2)
    a, b, w = y - r, x - np.floor(x), np.clip((fl - F[k]) / (F[k + 1] - F[k]), 0, 1)
    at = lambda i, j, q: C[n, 1, k + i, r + j, (c + q) % 360]
    return sum((w if i else 1 - w) * (a if j else 1 - a) * (b if q else 1 - b) * at(i, j, q) for i in (0, 1) for j in (0, 1) for q in (0, 1))


def score(folder, days):
    import learn_bumps as lb
    t, p = archive(folder)
    a, b = (datetime(*d, tzinfo=timezone.utc).timestamp() for d in ((2023, 1, 15), (2024, 2, 15)))
    C = {"usual, this place and time of year": usual(t, p, (t < a) | (t > b))}
    own = C["usual, this place and time of year"]
    C["usual, height, latitude and time of year only"] = np.broadcast_to(own.mean(-1, keepdims=True), own.shape)
    C["usual, this place, whole year"] = np.broadcast_to(own.mean(0, keepdims=True), own.shape)
    F, S = [], []
    for f in sorted(glob.glob(os.path.join(days, "*.npz"))):
        z = np.load(f)
        d = datetime.strptime(f[-12:-4], "%Y%m%d").replace(tzinfo=timezone.utc).timestamp()
        F.append([z[k][::5].astype(float) for k in ("type", "rms", "lat", "lon", "fl")] + [z["t"][::5] + d, z["noaa"][1][::5].astype(float)])        # every fifth is plenty
    ty, rms, la, lo, fl, when, noaa = (np.concatenate(x) for x in zip(*F))
    hit, ok = lb.bumpiness(ty, rms) >= .97, (np.abs(la) < 74) & (fl >= 240) & np.isfinite(noaa)
    rows = {**{n: place(c, when, la, lo, fl) for n, c in C.items()}, "NOAA's forecast of the day before": noaa}
    print(f"{ok.sum()} stretches of cruise in 2023: how often one of the 3% that shook most stood in worse air than one that didn't (0.5: chance)")
    for n, v in rows.items():
        print(f"  {n:48}", {k: round(lb.agrees(hit[m & ok].astype(int), v[m & ok], 1), 3) for k, r in lb.REGIONS.items() for m in [r(la, lo)]}, flush=True)
    v = rows["usual, this place and time of year"][ok]
    q = np.quantile(v, np.linspace(0, 1, 11))
    g_ = np.clip(np.searchsorted(q, v, side="right") - 1, 0, 9)
    print("  tenths of the air flown, by the usual chance of moderate: chance %, share that shook %", [(round(v[g_ == k].mean(), 1), round(100 * hit[ok][g_ == k].mean(), 1)) for k in range(10)])


def write(folder):
    """site/usual/<part of the year>.gz: whole per cent, [light, moderate] x KEEP x rows from 75 N x columns from 180 W, every STEP_DEG degrees."""
    C, out = usual(*archive(folder)), os.path.join(HERE, "..", "site", "usual")
    ker = np.exp(-.5 * (np.arange(-3, 4) / SMOOTH_DEG) ** 2)
    ker /= ker.sum()
    C = sum(k * np.roll(C, i - 3, -1) for i, k in enumerate(ker))
    e = np.pad(C, [(0, 0)] * 3 + [(3, 3), (0, 0)], mode="edge")
    C = sum(k * e[..., i:i + len(ROWS), :] for i, k in enumerate(ker))
    os.makedirs(out, exist_ok=True)
    y, x = np.arange(0, 150 + 1e-6, STEP_DEG), np.arange(0, 360, STEP_DEG)
    r, c = np.minimum(y.astype(int), 149), x.astype(int)
    a, b = (y - r)[:, None], x - c
    n = 0
    for k, m in enumerate(C):
        g_ = lambda i, j: m[..., r + i, :][..., (c + j) % 360]
        v = np.round((g_(0, 0) * (1 - b) + g_(0, 1) * b) * (1 - a) + (g_(1, 0) * (1 - b) + g_(1, 1) * b) * a).astype("u1")
        with open(os.path.join(out, f"{k:02d}.gz"), "wb") as f:
            n += f.write(gzip.compress(v.tobytes(), 9, mtime=0))
    print(f"{len(C)} files, {n / 1e6:.1f} MB; each {v.shape}")


if __name__ == "__main__":
    a = sys.argv[1:]
    if a[:1] == ["teach"] and len(a) == 2:
        teach(a[1])
    elif a[:1] == ["jobs"]:
        print(json.dumps(list(range(GROUPS))))
    elif a[:1] == ["read"] and len(a) == 3:
        read(int(a[1]), a[2])
    elif a[:1] == ["score"] and len(a) == 3:
        score(a[1], a[2])
    elif a[:1] == ["write"] and len(a) == 2:
        write(a[1])
    else:
        raise SystemExit(__doc__)
