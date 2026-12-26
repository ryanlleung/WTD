"""Maps for scoring the interpolation (score.mjs): NOAA's official maps of a few recent runs at six forecast hours, 3 h apart,
and WTD's estimate from the same GFS run and hours. Writes <out>/<run>_<hour>_{off,est}.npy: FL240 to FL450 on the maps' own
pixels, EDR x 200 (official: 0 where the map is blank).

    python tools/interpolation/fetch.py <out folder> [runs]
"""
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
                for f in HOURS:
                    for name, a in (("off", off[f]), ("est", G.rescale_values(est[f], fit))):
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
