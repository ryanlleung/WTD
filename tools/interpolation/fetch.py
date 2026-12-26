"""Maps for scoring the interpolation (score.mjs): NOAA's official maps of a few recent runs at six forecast hours, 3 h apart,
and WTD's estimate from the same GFS run and hours. Writes <out>/<run>_<hour>_{off,est,mid}.npy: FL240 to FL450 on the maps' own
pixels, EDR x 200 (official: 0 where the map is blank). mid holds FL300, 340 and 390 worked out from the levels either side as the
site does (between in gtg_route.py), then the same with other gains and with the estimate smoothed first (VARIANTS). Also
<run>_flow.json: the way from one map to another (flow) by "from-to" hours.

    python tools/interpolation/fetch.py <out folder> [runs]
"""
import json
import os
import sys
import tempfile
from concurrent.futures import ProcessPoolExecutor, ThreadPoolExecutor
from datetime import datetime, timedelta, timezone

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", ".."))
import numpy as np  # noqa: E402

import gtg_route as G  # noqa: E402

LEVELS = {240: 400, 270: 350, 300: 300, 340: 250, 390: 200, 450: 150}   # flight level -> GFS pressure level
HOURS = (12, 15, 18, 24, 27, 30)
VARIANTS = ((G.BETWEEN_GAIN, G.BETWEEN_SMOOTH), (0.5, 1), (0.5, 3), (1.0, 3), (0.75, 5))   # gain, cells the estimate is averaged over
G.WIND_HPA = list(range(125, 451, 25))


def official(run):
    with ThreadPoolExecutor(2) as ex:
        got = list(ex.map(lambda f: G.fetch_wafs_levels(run, f), HOURS))
    return None if any(g is None for g in got) else {f: np.stack([g[fl] for fl in LEVELS]) for f, g in zip(HOURS, got)}


def estimate(run, fhr):
    base = G.GFS_MIRRORS[0].format(ymd=run.strftime("%Y%m%d"), hh=run.strftime("%H"))
    with tempfile.TemporaryDirectory() as tmp:
        pairs = []
        for t in G.GFS_FILES:
            pairs += G.fetch_gfs_file(base + t.format(hh=run.strftime("%H"), fhr=fhr), G.Window(-90, 90, 0, 359.75), tmp)
    edr, _ = G.gfs_hour_fields(pairs)
    out = []
    for p in LEVELS.values():
        g = np.nan_to_num(edr[p].data)
        out.append(G.gfs_on_wafs((g if edr[p].lats[0] > edr[p].lats[-1] else g[::-1])[:, :1440]))
    return np.stack(out)


def held_back(off, est):
    """The three inner levels from their neighbours, for each of VARIANTS."""
    fls, res = list(LEVELS), []
    for gain, k in VARIANTS:
        G.BETWEEN_GAIN = gain
        e = est if k == 1 else np.stack([G.smooth(x, k) for x in est])
        for i in (2, 3, 4):
            w = (fls[i] - fls[i - 1]) / (fls[i + 1] - fls[i - 1])
            res.append(G.between(off[i - 1], off[i + 1], w, (e[i - 1], e[i], e[i + 1])))
    return np.stack(res)


def main(out, want=5):
    os.makedirs(out, exist_ok=True)
    now = datetime.now(timezone.utc).replace(minute=0, second=0, microsecond=0)
    run, done = now - timedelta(hours=now.hour % 6 + 6), 0
    with ProcessPoolExecutor(3) as ex:
        for _ in range(9):
            off = official(run)
            if off is not None:
                est = dict(zip(HOURS, ex.map(estimate, [run] * len(HOURS), HOURS)))
                fit = G.fit_to_official(np.stack([est[f] for f in HOURS])[..., ::3, ::3].ravel(), np.stack([off[f] for f in HOURS])[..., ::3, ::3].ravel())
                tile = lambda f: np.clip(np.rint(off[f] * 100), 0, 200).astype("uint8")
                sums = {f: G.flow_sum(tile(f), range(len(LEVELS))) for f in HOURS}
                with open(f"{out}/{run:%Y%m%d%H}_flow.json", "w") as fh:
                    json.dump({f"{a}-{b}": G.flow_text(G.flow(sums[a], sums[b])) for a, b in ((12, 18), (24, 30))}, fh)
                for f in HOURS:
                    e = G.rescale_values(est[f], fit)
                    for name, a in (("off", off[f]), ("est", e), ("mid", held_back(off[f], e))):
                        np.save(f"{out}/{run:%Y%m%d%H}_{f}_{name}.npy", np.clip(np.round(a * 200), 0, 254).astype("uint8"))
                print(f"run {run:%d %b %HZ}: estimate fitted with {fit[0]:.3f}, {fit[1]:.3f}", flush=True)
                done += 1
            else:
                print(f"run {run:%d %b %HZ}: official maps not all there", flush=True)
            if done == want:
                break
            run -= timedelta(hours=30)
    if not done:
        raise SystemExit("no official maps")


if __name__ == "__main__":
    main(sys.argv[1], *map(int, sys.argv[2:3]))
