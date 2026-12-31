"""Builds a local copy of the deployed site under <out>/WTD/ with SYNTHETIC forecast files.

Nothing here is a real forecast, itinerary or position. Two made-up NOAA runs are written:
run A (copied 2030-01-15 00Z) and run B (copied 06Z the same day, every file named differently),
each with smooth made-up patches of light and moderate air that move between the runs.
The page is served from <out>/WTD/ so the service worker's scope and relative URLs match
GitHub Pages (https://<user>.github.io/WTD/). serve.py switches which run is live.

    python tests/offline/make_fixture.py /tmp/wtd-offline
"""
import gzip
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


def low(shift):
    """Made-up air below the official maps, as low_tiles gives it: calm, a bank of cloud with ice in its upper half."""
    h, w = g.WAFS_SIZE[1], g.WAFS_SIZE[0]
    xx = np.mgrid[0:h, 0:w][1]
    bank = (xx > 100 + shift) & (xx < 190 + shift)
    return ({fl: np.zeros((h, w)) for fl in g.LOW_LEVELS}, {fl: np.where(bank & (fl >= 60), 2 if fl >= 100 else 1, 0) for fl in g.WX_LEVELS}, np.zeros((h, w)))


def write_winds(dst, made):
    """Made-up winds: 60 kt from the west, 130 kt in a band at 38-48N; storm tops over the mid-Pacific; tropopause FL360-420."""
    from PIL import Image
    os.makedirs(dst, exist_ok=True)
    la, lo = np.mgrid[90:-91:-1, 0:360]
    u = np.where((la > 38) & (la < 48), 130, 60) / 1.943844
    big = lambda a: np.repeat(np.repeat(a, 4, 0), 4, 1)[:721]
    fields = {hpa: (big(u), big(u * 0)) for hpa in g.WIND_MIRROR_HPA.values()}
    top = np.where((abs(lo - 175) < 6) & (la > 30) & (la < 52), 19000.0, np.where(abs(lo - 200) < 5, 30000.0, np.nan))
    fields["sky"] = (big(np.where(la > 45, 11000.0, 12800.0)), big(top))
    cloud = np.where((abs(lo - 215) < 12) | (abs(lo - 160) < 10), 90.0, np.where(abs(lo - 190) < 8, 50.0, 0.0))
    fields["air"] = ({h: big(np.full(la.shape, 273.15 - t) - (lo - 180) / 20) for h, t in zip(g.WIND_MIRROR_HPA.values(), (42, 52, 57))}, {h: big(np.where(abs(lo - 160) < 4, 100.0, 0.0)) for h in g.WIND_MIRROR_HPA.values()}, big(cloud))
    img, times = Image.fromarray(g.wind_tile(fields), "RGB"), []
    for k in range(17):
        t = made + timedelta(hours=3 * k)
        img.save(os.path.join(dst, t.strftime("%Y%m%d%H") + ".png"))
        times.append({"utc": t.strftime("%Y-%m-%dT%H:%M:%SZ"), "file": t.strftime("%Y%m%d%H") + ".png", "sky": True, "air": True})
    with open(os.path.join(dst, "index.json"), "w") as f:
        json.dump({"version": 1, "run": made.strftime("%Y-%m-%dT%HZ"), "times": times, "levels_fl": list(g.WIND_MIRROR_HPA), "size": [360, 181],
                   "knots_per_step": 2, "zero": 128, "sky_fl_per_step": 3, "note": "SYNTHETIC test winds, not a real forecast."}, f)


def write_run(dst, made, run, shift, low_levels=False):
    os.makedirs(dst, exist_ok=True)
    times, t = [], made
    while t <= made + timedelta(hours=48):
        name = g.save_mirror_tile(dst, t, run, g.add_between(field(shift + (t - made).total_seconds() / 3600)), np.zeros(g.WAFS_SIZE[::-1], "float32"), low=low(shift) if low_levels else None)
        times.append({"utc": t.strftime("%Y-%m-%dT%H:%M:%SZ"), "file": name, "run": run.strftime("%Y-%m-%dT%HZ"), "storms": True, "prev_run": None})
        t += timedelta(hours=3)
    lv = sorted([*g.WAFS_LEVELS, *g.BETWEEN])
    g.add_flow(times, dst, [k + (len(g.LOW_LEVELS) if low_levels else 0) for k, fl in enumerate(lv) if fl in g.WAFS_LEVELS])
    planes = len(lv) + (len(g.LOW_LEVELS) if low_levels else 0)      # and a map half way between every two, as the page would fill it itself
    for a, b in zip(times, times[1:]):
        x, y = (g.decode_runs(gzip.decompress(open(os.path.join(dst, e["file"]), "rb").read()), planes * 540000)[:planes * 540000].astype("float32") for e in (a, b))
        mid = np.where((x > 0) | (y > 0), g.middle_rule(np.where(x > 0, x, 12), np.where(y > 0, y, 12)), 0)
        a["mid"] = f"{a['file'][:-3]}-{b['file'][:-3]}h.gz"
        with open(os.path.join(dst, a["mid"]), "wb") as f:
            f.write(gzip.compress(g.encode_runs(np.rint(mid).astype("uint8")), 9, mtime=0))
    index = {"version": 2, "generated_utc": made.strftime("%Y-%m-%dT%H:%M:%SZ"), "times": times, "coding": "runs",
             "planes": 2 * len(lv) + 1, "prev_planes": len(lv) + 1,
             "levels_fl": lv, "mid_planes": planes, "size": list(g.WAFS_SIZE), "lat": g.WAFS_LAT, "lon": g.WAFS_LON,
             "min_edr": g.WAFS_MIN, "no_data": g.MIRROR_NO_DATA, "thresholds": g.DEFAULT_THRESHOLDS,
             "note": "SYNTHETIC test forecast (tests/offline/make_fixture.py), not a real forecast."}
    if low_levels:
        lv = list(g.LOW_LEVELS) + lv
        index.update({"planes": 2 * len(lv) + 1 + len(g.WX_LEVELS) + 1, "prev_planes": len(lv) + 1, "levels_fl": lv, "est_below_fl": min(g.WAFS_LEVELS), "wx_planes": 2 * len(lv) + 1, "wx_levels_fl": list(g.WX_LEVELS)})
    with open(os.path.join(dst, "index.json"), "w") as f:
        json.dump(index, f, separators=(",", ":"))
    return index


def few(folder, names):
    """Of the ground and streets round airports (many files, copied for every check) only those of the airports looked at close up."""
    return [n for n in names if os.path.basename(folder) in ("streets", "ground") and n not in ("NRT.gz", "LAX.gz")]


def main(out):
    root = os.path.join(out, "WTD")
    shutil.rmtree(out, ignore_errors=True)
    shutil.copytree(os.path.join(HERE, "..", "..", "site"), root, ignore=few)
    stamp(root, "2030-01-14T00:00:00+00:00")
    runs = {"A": write_run(os.path.join(out, "runs", "A"), T0, T0 - timedelta(hours=6), 0),
            "B": write_run(os.path.join(out, "runs", "B"), T0 + timedelta(hours=6), T0, 12)}
    write_run(os.path.join(out, "extra", "wafs"), T0, T0 - timedelta(hours=6), 0, low_levels=True)   # for weather_sheet.js only
    write_winds(os.path.join(out, "extra", "wind"), T0)
    size = sum(os.path.getsize(os.path.join(out, "runs", k, x["file"])) for k, j in runs.items() for x in j["times"])
    print(f"Synthetic site in {root}; runs A and B, {sum(len(j['times']) for j in runs.values())} files, {size / 1e3:.0f} KB")


if __name__ == "__main__":
    if sys.argv[1:] and sys.argv[1].startswith("-"):        # --help once became a folder of 2,061 files
        sys.exit("python make_fixture.py [folder]        (default /tmp/wtd-offline)")
    main(sys.argv[1] if len(sys.argv) > 1 else "/tmp/wtd-offline")
