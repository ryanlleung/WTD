"""What the copied official forecast holds, as notices on the workflow run: how many times from which NOAA runs, the
size of the files, and how much of the map the page colours. The site itself can't be read from Claude's sessions,
but a run's notices can (check-runs/<job id>/annotations).

    python tools/copy_report.py _site/data/wafs
"""
import collections
import gzip
import json
import os
import sys
from datetime import datetime, timedelta, timezone

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), ".."))
import gtg_route as G  # noqa: E402

CALM = 12                                       # a level the maps leave blank, as the page counts it (EDR 0.12)


def load(dir_, index, name):
    w, h = G.WAFS_SIZE
    with open(os.path.join(dir_, name), "rb") as f:
        return G.decode_runs(gzip.decompress(f.read()), w * h * index["planes"]).reshape(index["planes"] * h, w)


def area_report(index, tiles):
    """How much of the map (60S-60N, by area) the page colours at FL340 and FL370, about 3 h after
    the copy: rough air (and the less-sure part of it), and what the faint "could be bumpy" zone adds
    (rough within 2 pixels, about 80 km, at either time or level, or in the run before)."""
    import numpy as np
    w, h = G.WAFS_SIZE
    levels, pp = index["levels_fl"], index.get("prev_planes")
    made = datetime.strptime(index["generated_utc"], "%Y-%m-%dT%H:%M:%SZ").replace(tzinfo=timezone.utc)
    k = min(range(len(tiles) - 1), key=lambda n: abs((tiles[n][0] - made - timedelta(hours=3)).total_seconds()))
    ta, A, B = tiles[k][0], tiles[k][1](), tiles[k + 1][1]()
    lat = np.degrees(np.arctan(np.sinh(np.log(np.tan(np.pi / 4 + np.radians(G.WAFS_LAT) / 2)) * (1 - 2 * (np.arange(h) + 0.5) / h))))
    wt = (np.cos(np.radians(lat)) ** 2 * (np.abs(lat) <= 60))[:, None] * np.ones((1, w))   # a Mercator pixel's area
    lev = lambda T, j: T[j * h:(j + 1) * h].astype("float32")
    out = []
    for fl in (340, 370):
        j0 = max(i for i, L in enumerate(levels) if L <= fl); j1 = min(j0 + 1, len(levels) - 1)
        f = 0 if j1 == j0 else (fl - levels[j0]) / (levels[j1] - levels[j0])
        a0, a1 = lev(A, j0), lev(A, j1)
        v = np.where(a0 > 0, a0, CALM) * (1 - f) + np.where(a1 > 0, a1, CALM) * f
        rough = v >= 14
        c = np.digitize(v, [14, 20, 45])
        q = lev(A, pp + (j0 if f < 0.5 else j1)) if pp and A.shape[0] >= (pp + len(levels)) * h else np.zeros((h, w))
        less = rough & (q > 0) & (q - 1 < c)
        src = np.zeros((h, w), "uint8")
        for T in (A, B):
            for j in (j0, j1):
                src |= (lev(T, j) >= 14)
        src |= (q > 1)
        halo = (G.grow(src, 2) > 0) & ~rough
        tot = wt.sum()
        share = lambda m: 100 * (wt * m).sum() / tot
        out.append(f"FL{fl}: rough {share(rough):.0f}% (less sure {share(less):.0f}%), moderate+ {share(c >= 2):.0f}%, "
                   f"could-be zone adds {share(halo):.0f}%")
    return f"{ta:%d %b %H:%MZ}, share of the map 60S-60N by area: " + "; ".join(out)


def main():
    dir_ = sys.argv[1]
    index = json.load(open(os.path.join(dir_, "index.json")))
    times = index["times"]
    runs = collections.Counter(t["run"] for t in times)
    kb = sum(os.path.getsize(os.path.join(dir_, t["file"])) for t in times) / 1024
    mids = [t["mid"] for t in times if t.get("mid")]
    print("::notice title=Forecast copied::%d times, %s to %s; runs %s; storm cover on %d; compared with the run before on %d; below FL140 from GFS %s; levels in between: %s; learned from flights on %d; %.0f KB, and %d maps half way between them, %.0f KB" % (
        len(times), times[0]["utc"][5:16], times[-1]["utc"][5:16], ", ".join("%s x%d" % rn for rn in sorted(runs.items(), reverse=True)),
        sum(t["storms"] for t in times), sum(bool(t.get("prev_run")) for t in times), index.get("low_run", "missing"),
        ", ".join("%s x%d" % (k or "plain lines", n) for k, n in collections.Counter(t.get("between") for t in times).items()), sum(bool(t.get("bumps")) for t in times), kb, len(mids), sum(os.path.getsize(os.path.join(dir_, f)) for f in mids) / 1024))
    tiles = [(datetime.strptime(t["utc"], "%Y-%m-%dT%H:%M:%SZ").replace(tzinfo=timezone.utc), lambda t=t: load(dir_, index, t["file"])) for t in times]
    print("::notice title=How much is coloured::" + area_report(index, tiles))


if __name__ == "__main__":
    main()
