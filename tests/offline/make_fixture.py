"""Builds a local copy of the deployed site under <out>/WTD/ with SYNTHETIC forecast files.

Nothing here is a real forecast, itinerary or position. Two made-up NOAA runs are written:
run A (copied 2030-01-15 00Z) and run B (copied 06Z the same day, every file named differently),
each with smooth made-up patches of light and moderate air that move between the runs.
The page is served from <out>/WTD/ so the service worker's scope and relative URLs match
GitHub Pages (https://<user>.github.io/WTD/). serve.py switches which run is live.

    python tests/offline/make_fixture.py /tmp/wtd-offline
"""
import json, os, shutil, sys
from datetime import datetime, timedelta, timezone

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(HERE, "..", ".."))
import numpy as np
import gtg_route as g
sys.path.insert(0, os.path.join(HERE, "..", "..", "tools"))
from stamp import stamp

T0 = datetime(2030, 1, 15, 0, tzinfo=timezone.utc)   # the fixed clock the tests use (synthetic)


def field(shift):
    """Made-up EDR at the 8 levels: round patches, moved east by `shift` pixels."""
    h, w = g.WAFS_SIZE[1], g.WAFS_SIZE[0]
    yy, xx = np.mgrid[0:h, 0:w]
    out = {}
    for k, fl in enumerate(g.WAFS_LEVELS):
        e = np.zeros((h, w), "float32")
        for cy, cx, r, peak in ((170, 460 + shift, 40, 0.26), (200, 520 + shift, 25, 0.18),    # over Europe in pixel terms
                                (190, 60 + shift, 70, 0.24), (200, 840 + shift, 60, 0.2)):     # and the North Pacific
            d = np.hypot(yy - cy, xx - cx) / r
            e = np.maximum(e, np.where(d < 1, peak * (1 - 0.4 * d) * (0.6 + 0.08 * k), 0))
        out[fl] = np.round(np.where(e >= g.WAFS_MIN, e, 0) / 0.02) * 0.02
    return out


def write_run(dst, made, run, shift):
    os.makedirs(dst, exist_ok=True)
    times, t = [], made
    while t <= made + timedelta(hours=48):
        name = g.save_mirror_tile(dst, t, run, field(shift + (t - made).total_seconds() / 3600), np.zeros(g.WAFS_SIZE[::-1], "float32"))
        times.append({"utc": t.strftime("%Y-%m-%dT%H:%M:%SZ"), "file": name, "run": run.strftime("%Y-%m-%dT%HZ"), "storms": True, "prev_run": None})
        t += timedelta(hours=3)
    index = {"version": 2, "generated_utc": made.strftime("%Y-%m-%dT%H:%M:%SZ"), "times": times, "coding": "runs",
             "planes": 2 * len(g.WAFS_LEVELS) + 1, "prev_planes": len(g.WAFS_LEVELS) + 1,
             "levels_fl": list(g.WAFS_LEVELS), "size": list(g.WAFS_SIZE), "lat": g.WAFS_LAT, "lon": g.WAFS_LON,
             "min_edr": g.WAFS_MIN, "no_data": g.MIRROR_NO_DATA, "thresholds": g.DEFAULT_THRESHOLDS,
             "note": "SYNTHETIC test forecast (tests/offline/make_fixture.py), not a real forecast."}
    with open(os.path.join(dst, "index.json"), "w") as f:
        json.dump(index, f, separators=(",", ":"))
    return index


def main(out):
    root = os.path.join(out, "WTD")
    shutil.rmtree(out, ignore_errors=True)
    shutil.copytree(os.path.join(HERE, "..", "..", "site"), root)
    stamp(root, "2030-01-14T00:00:00+00:00")
    runs = {"A": write_run(os.path.join(out, "runs", "A"), T0, T0 - timedelta(hours=6), 0),
            "B": write_run(os.path.join(out, "runs", "B"), T0 + timedelta(hours=6), T0, 12)}
    size = sum(os.path.getsize(os.path.join(out, "runs", k, x["file"])) for k, j in runs.items() for x in j["times"])
    print(f"Synthetic site in {root}; runs A and B, {sum(len(j['times']) for j in runs.values())} files, {size / 1e3:.0f} KB")


if __name__ == "__main__":
    main(sys.argv[1] if len(sys.argv) > 1 else "/tmp/wtd-offline")
