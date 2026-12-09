#!/usr/bin/env python3
"""Fit and score the WTD estimate against NOAA's real GTG forecast.

NOAA still publishes GTG for the contiguous US (3 km grids in the DAFS directory on
NOMADS, two days kept). This downloads those grids and the GFS fields for the same
valid times, then:

  1. fits CAT_FIT, MWT_FIT and MWT_MIN in gtg_route.py so the estimate has the same
     distribution of values as GTG, and
  2. scores the estimate against GTG, fitting on the first half of the times and
     scoring on the second half.

Run:  python tools/fit_to_gtg.py [cache_dir]     (about 2 minutes, 70 MB of cache)
Needs numpy and eccodes. Update INDEX_STATS first (python gtg_route.py --calibrate).
"""
import os
import sys
import tempfile
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone

import numpy as np

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), ".."))
import gtg_route as g  # noqa: E402

DAFS = "https://nomads.ncep.noaa.gov/pub/data/nccf/com/dafs/prod/dafs.{ymd}/dafs.t{hh}z.gtg.3km.conus.f{fhr:03d}.grib2"
# GFS pressure level -> the GTG flight level nearest to it, as metres above sea level
GTG_M = {400: 7315, 350: 8229, 300: 9144, 250: 10363, 225: 10972, 200: 11887, 175: 12496, 150: 13411}
WIN = g.Window(22, 52, 232, 296)                       # GFS box, wider than the scoring box
LATS, LONS = np.arange(24, 50.01, 0.25), np.arange(235, 293.01, 0.25)
THR = (0.10, 0.20, 0.45)


def gtg_case(cyc, fhr, metres=None, names=("EDPARM", "CATEDR", "MWTURB")):
    """GTG fields averaged onto the 0.25-degree grid: {(var, key): 2-D array}.
    metres: {GTG level in metres: key}; by default the levels that match GFS pressure levels."""
    import eccodes
    url = DAFS.format(ymd=cyc.strftime("%Y%m%d"), hh=cyc.strftime("%H"), fhr=fhr)
    want = {f"{m} m above mean sea level": p for m, p in (metres or {m: p for p, m in GTG_M.items()}).items()}
    recs = [r for r in g.parse_idx(g.http_get(url + ".idx").decode()) if r.var in names and r.level in want]
    with ThreadPoolExecutor(5) as ex:
        parts = list(ex.map(lambda se: g.http_get(url, rng=se, timeout=300), g.merged_ranges(recs)))
    out, cell, n_all, size = {}, None, None, len(LATS) * len(LONS)
    with tempfile.TemporaryFile() as f:
        f.write(b"".join(parts))
        f.seek(0)
        for r in recs:
            gid = eccodes.codes_grib_new_from_file(f)
            if cell is None:
                j = np.rint((eccodes.codes_get_array(gid, "latitudes") - LATS[0]) / 0.25).astype(int)
                i = np.rint((eccodes.codes_get_array(gid, "longitudes") % 360 - LONS[0]) / 0.25).astype(int)
                inside = (j >= 0) & (j < len(LATS)) & (i >= 0) & (i < len(LONS))
                cell = (j * len(LONS) + i)[inside]
                n_all = np.bincount(cell, minlength=size)
            v = eccodes.codes_get_values(gid).astype(float)
            if eccodes.codes_get(gid, "bitmapPresent"):
                v[v == eccodes.codes_get(gid, "missingValue")] = np.nan
            eccodes.codes_release(gid)
            v = v[inside]
            good = ~np.isnan(v)
            n = np.bincount(cell[good], minlength=size)
            mean = np.bincount(cell[good], weights=v[good], minlength=size) / np.maximum(n, 1)
            mean[(n < 0.9 * n_all) | (n_all < 20)] = np.nan
            out[(r.var, want[r.level])] = mean.reshape(len(LATS), len(LONS)).astype("float32")
    return out


def gfs_case(cyc, fhr):
    """The estimate's two inputs on the same grid: {("score", hpa): ..., ("mwt_x", 0): ...}."""
    hh, pairs = cyc.strftime("%H"), []
    base = g.GFS_MIRRORS[0].format(ymd=cyc.strftime("%Y%m%d"), hh=hh)
    with tempfile.TemporaryDirectory() as tmp:
        for tmpl in g.GFS_FILES:
            pairs += g.fetch_gfs_file(base + tmpl.format(hh=hh, fhr=fhr), WIN, tmp)
    lev, single, ref = g.sort_gfs(pairs)
    jj = [int(np.argmin(np.abs(ref.lats - x))) for x in LATS]
    ii = [int(np.argmin(np.abs(ref.lons - x))) for x in LONS]
    cut = lambda a: a[np.ix_(jj, ii)].astype("float32")
    u, v, t = lev["UGRD"], lev["VGRD"], lev["TMP"]
    out = {("mwt_x", 0): cut(g.terrain_roughness(single["HGT"].data) * np.hypot(u[g.LOW_HPA], v[g.LOW_HPA]))}
    for p in GTG_M:
        out[("score", p)] = cut(g.index_score(g.cat_indices(u, v, t, p, ref.lats, ref.lons)))
    return out


def gather(cache, want=10):
    """Matched cases for the newest valid times that both sources still hold."""
    now = datetime.now(timezone.utc).replace(minute=0, second=0, microsecond=0)
    cyc = now - timedelta(hours=now.hour % 6)
    names = []
    while len(names) < want and cyc > now - timedelta(hours=54):
        for fhr in (6, 3):
            name = os.path.join(cache, f"case_{cyc:%Y%m%d%H}_f{fhr:02d}.npz")
            if not os.path.exists(name):
                try:
                    d = {**gtg_case(cyc, fhr), **gfs_case(cyc, fhr)}
                    np.savez_compressed(name, **{f"{k[0]}|{k[1]}": a for k, a in d.items()})
                    g.log(f"  got {os.path.basename(name)}")
                except Exception as e:
                    g.log(f"  skipped {cyc:%d %HZ} f{fhr:02d}: {str(e)[:80]}")
                    continue
            names.append(name)
        cyc -= timedelta(hours=6)
    return sorted(names)


def table(names):
    """Flat arrays over all cases and levels: score, mwt_x, and GTG's cat, mwt and edr."""
    cols = {k: [] for k in ("score", "mwt_x", "cat", "mwt", "edr")}
    for name in names:
        d = np.load(name)
        for p in GTG_M:
            ok = ~np.isnan(d[f"CATEDR|{p}"])
            cols["score"].append(d[f"score|{p}"][ok])
            cols["mwt_x"].append(d["mwt_x|0"][ok])
            for k, var in (("cat", "CATEDR"), ("mwt", "MWTURB"), ("edr", "EDPARM")):
                cols[k].append(d[f"{var}|{p}"][ok])
    return {k: np.concatenate(v).astype(float) for k, v in cols.items()}


def fit(T):
    """Match quantiles: a straight line between the quantiles of x and of ln(GTG)."""
    q = [50, 70, 84, 90, 95, 97.7, 99, 99.5, 99.9]
    cat_b, cat_a = np.polyfit(np.percentile(T["score"], q), np.log(np.percentile(T["cat"], q)), 1)
    qm = [q_ for q_ in (90, 93, 95, 97.7, 99, 99.5, 99.9) if np.percentile(T["mwt"], q_) > 0.02]
    lx = np.log(np.maximum(T["mwt_x"], 1e-9))
    mwt_b, mwt_a = np.polyfit(np.percentile(lx, qm), np.log(np.percentile(T["mwt"], qm)), 1)
    mwt_min = float(np.exp((np.log(0.05) - mwt_a) / mwt_b))       # below EDR 0.05 the term is dropped
    return (float(cat_a), float(cat_b)), (float(mwt_a), float(mwt_b)), mwt_min


def estimate(T, cat_fit, mwt_fit, mwt_min, with_mwt=True):
    cat = np.minimum(1.0, np.exp(cat_fit[0] + cat_fit[1] * T["score"]))
    if not with_mwt:
        return cat
    mwt = np.where(T["mwt_x"] >= mwt_min, np.exp(mwt_fit[0] + mwt_fit[1] * np.log(np.maximum(T["mwt_x"], 1e-9))), 0.0)
    return np.maximum(cat, np.minimum(1.0, mwt))


def rank(a):
    return np.argsort(np.argsort(a)).astype(float)


def auc(score, truth):
    r, n1 = rank(score), truth.sum()
    n0 = truth.size - n1
    return float((r[truth].sum() - n1 * (n1 - 1) / 2) / (n1 * n0)) if n1 and n0 else float("nan")


def score(est, T, label):
    y = T["edr"]
    cat = lambda a: np.digitize(a, THR)
    print(f"\n{label}  ({y.size:,} grid points)")
    print(f"  rank correlation with GTG           {np.corrcoef(rank(est), rank(y))[0, 1]:.2f}")
    print(f"  typical difference in EDR           {np.median(np.abs(est - y)):.3f} (median), {np.percentile(np.abs(est - y), 90):.3f} (90th percentile)")
    print(f"  same category as GTG                {np.mean(cat(est) == cat(y)):.0%}")
    for thr, name in ((0.10, "light or worse"), (0.15, "EDR 0.15 or more"), (0.20, "moderate or worse")):
        a, b = est >= thr, y >= thr
        hit = (a & b).sum()
        print(f"  {name:18s} GTG {b.mean():6.2%}  estimate {a.mean():6.2%}  finds {hit / max(1, b.sum()):4.0%} of GTG's"
              f"  right {hit / max(1, a.sum()):4.0%} of the time  AUC {auc(est, b):.2f}")


def main():
    cache = sys.argv[1] if len(sys.argv) > 1 else os.path.join(tempfile.gettempdir(), "wtd-gtg-fit")
    os.makedirs(cache, exist_ok=True)
    g.log("Gathering matched GTG and GFS cases:")
    names = gather(cache)
    if len(names) < 4:
        raise SystemExit("Not enough matched cases.")
    half = len(names) // 2
    first, second, everything = table(names[:half]), table(names[half:]), table(names)
    score(estimate(second, *fit(first)), second, f"Fitted on {half} times, scored on the other {len(names) - half}")
    score(estimate(second, *fit(first), with_mwt=False), second, "The same without the mountain-wave term")
    cat_fit, mwt_fit, mwt_min = fit(everything)
    print(f"\n# fitted on {len(names)} times, {os.path.basename(names[0])[5:15]} to {os.path.basename(names[-1])[5:15]}")
    print(f"CAT_FIT = ({cat_fit[0]:.3f}, {cat_fit[1]:.4f})")
    print(f"MWT_FIT = ({mwt_fit[0]:.3f}, {mwt_fit[1]:.4f})")
    print(f"MWT_MIN = {mwt_min:.0f}")


if __name__ == "__main__":
    main()
