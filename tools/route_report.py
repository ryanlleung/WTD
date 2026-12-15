"""What the copied official forecast says along a flight in flights.txt, as text.

The page's forecast files only exist on GitHub's runner (Claude's sessions can't reach the
published site or the run's logs), so the workflow runs this after the copy and prints the
result as a notice, which the session can read from the job's annotations. Used to check
the page against other sites by hand, for example Turbli.

    python tools/route_report.py _site/data/wafs UO814 [--area]

The flight's takeoff and landing come from its NEXT word in flights.txt (a flight still to
come), else from the next time of day given by its FLOWN word (from two hours before the copy
was made) with the FLOWN flight's duration. The route is the VIA path, or the great circle,
flown at an even speed; cruise levels from LEVELS (climb and descent left out). --area adds
how much of the map is coloured.
"""
import gzip
import json
import math
import os
import sys
from datetime import datetime, timedelta, timezone

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
sys.path.insert(0, os.path.dirname(__file__))
import gtg_route as G  # noqa: E402
from tracks import parse_list  # noqa: E402

CALM = 10                                       # a level the maps leave blank, as the page counts it (EDR 0.10)
COMPARE_FL = [250, 300, 330, 360, 390]          # the levels Turbli's map offers
CAT = [(45, "SEVERE"), (20, "moderate"), (14, "light"), (0, "smooth")]


def cat(v):
    return next(name for lim, name in CAT if v >= lim)


LEVELS = list(G.WAFS_LEVELS)     # the file's levels (index levels_fl): since 15 Dec the estimate below FL140 comes first


def load(dir_, index):
    global LEVELS
    LEVELS = list(index.get("levels_fl", G.WAFS_LEVELS))
    w, h = G.WAFS_SIZE
    n = index.get("planes", len(G.WAFS_LEVELS) + 1)
    tiles = []
    for t in index["times"]:
        with open(os.path.join(dir_, t["file"]), "rb") as f:
            a = G.decode_runs(gzip.decompress(f.read()), w * h * n).reshape(n * h, w)
        valid = datetime.strptime(t["utc"], "%Y-%m-%dT%H:%M:%SZ").replace(tzinfo=timezone.utc)
        tiles.append((valid, a))
    return tiles


def value(tiles, when, lat, lon, fl):
    """EDR x 100 at a point and flight level, straight lines between levels and times."""
    import numpy as np
    w, h = G.WAFS_SIZE
    row, col = G.wafs_pixels(np.array([lat]), np.array([lon]))
    if row[0] < 0:
        return None, None
    levels = LEVELS

    def at(a):
        col_vals = [float(a[i * h + row[0], col[0]]) or CALM for i in range(len(levels))]
        if fl <= levels[0]:
            v = col_vals[0]
        elif fl >= levels[-1]:
            v = col_vals[-1]
        else:
            j = max(i for i, L in enumerate(levels) if L <= fl)
            f = (fl - levels[j]) / (levels[j + 1] - levels[j])
            v = col_vals[j] * (1 - f) + col_vals[j + 1] * f
        cb = int(a[len(levels) * h + row[0], col[0]])
        return v, (None if cb == G.MIRROR_NO_DATA else cb)
    before = [t for t in tiles if t[0] <= when]
    after = [t for t in tiles if t[0] >= when]
    if not before or not after:
        return None, None
    (t0, a0), (t1, a1) = before[-1], after[0]
    v0, c0 = at(a0)
    if t1 == t0:
        return v0, c0
    v1, c1 = at(a1)
    f = (when - t0).total_seconds() / (t1 - t0).total_seconds()
    return v0 * (1 - f) + v1 * f, (c0 if f < 0.5 else c1)


def area_report(index, tiles):
    """How much of the map (60S-60N, by area) the page colours at FL340 and FL370, about 3 h after
    the copy: rough air (and the less-sure part of it), and what the faint "could be bumpy" zone adds
    (rough within 2 pixels, about 80 km, at either time or level, or in the run before)."""
    import numpy as np
    w, h = G.WAFS_SIZE
    levels, pp = LEVELS, index.get("prev_planes")
    made = datetime.strptime(index["generated_utc"], "%Y-%m-%dT%H:%M:%SZ").replace(tzinfo=timezone.utc)
    k = min(range(len(tiles) - 1), key=lambda n: abs((tiles[n][0] - made - timedelta(hours=3)).total_seconds()))
    (ta, A), (tb, B) = tiles[k], tiles[k + 1]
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
    dir_, flight = sys.argv[1], sys.argv[2].upper()
    index = json.load(open(os.path.join(dir_, "index.json")))
    here = os.path.join(os.path.dirname(__file__), "..", "flights.txt")
    text = open(here).read()
    rows = [r for r in parse_list(text) if r[0] == flight]
    nxt = next((ln.split()[ln.split().index("NEXT") + 1] for ln in text.upper().splitlines()
                if ln.split()[:1] == [flight] and "NEXT" in ln.split()), None)
    if not rows or not (rows[0][6] or nxt):
        raise SystemExit(f"{flight}: no NEXT or FLOWN time in flights.txt")
    _, a, b, _, via, levels, when = rows[0]
    made = datetime.strptime(index["generated_utc"], "%Y-%m-%dT%H:%M:%SZ").replace(tzinfo=timezone.utc)
    if nxt:
        s0, s1 = nxt.split("/")
        take = datetime.strptime(s0, "%Y-%m-%dT%H:%M").replace(tzinfo=timezone.utc)
        land = datetime.strptime(s0[:11] + s1, "%Y-%m-%dT%H:%M").replace(tzinfo=timezone.utc)
        dur = (land if land > take else land + timedelta(days=1)) - take
    else:
        t0 = datetime.fromtimestamp(when[0], timezone.utc)
        dur = timedelta(seconds=when[1] - when[0])
        off = made - timedelta(hours=2)
        take = off.replace(hour=t0.hour, minute=t0.minute, second=0, microsecond=0)
        if take < off:
            take += timedelta(days=1)
    pts = [G.AIRPORTS[a][:2]] + [tuple(p) for p in via] + [G.AIRPORTS[b][:2]]
    legs = [G.gc_km(p, q) for p, q in zip(pts, pts[1:])]
    total = sum(legs)

    def where(share):
        d = share * total
        for p, q, L in zip(pts, pts[1:], legs):
            if d <= L or q == pts[-1]:
                return G.gc_interp(p, q, min(1.0, d / L if L else 0))
            d -= L

    def cruise(share):
        fl = 340
        for at, f in levels:
            if share >= at:
                fl = f
        return fl

    tiles = load(dir_, index)
    runs = sorted({t["run"] for t in index["times"]})
    last = tiles[-1][0]
    if take > last:
        msg = f"{flight} {a}-{b}, takeoff {take:%d %b %H:%MZ}: not in the forecast yet (it reaches {last:%d %b %H:%MZ})"
        print(msg); print("::notice title=Along " + flight + "::" + msg)
        return
    lines = [f"{flight} {a}-{b}, takeoff {take:%d %b %H:%MZ}, {dur.seconds // 3600} h {dur.seconds % 3600 // 60:02d} min; "
             f"WAFS runs {', '.join(runs)}. EDRx100 (14 light, 20 moderate, 45 severe; {CALM} = blank)",
             "UTC   +h:mm  lat   lon    | plan FL: cat (edr) | " + " ".join(f"FL{f}" for f in COMPARE_FL) + " | storm%"]
    t = take
    while t <= take + dur:
        share = (t - take) / dur
        lat, lon = where(share)
        fl = cruise(share)
        v, cb = value(tiles, t, lat, lon, fl)
        if v is None:
            t += timedelta(minutes=30)
            continue
        cmp_ = [value(tiles, t, lat, lon, f)[0] for f in COMPARE_FL]
        m = int((t - take).total_seconds() // 60)
        lines.append(f"{t:%H:%M} +{m // 60}:{m % 60:02d} {lat:5.1f} {lon:6.1f} | FL{fl}: {cat(v)} ({v:.0f}) | "
                     + " ".join(f"{c:5.0f}" for c in cmp_) + f" | {'-' if cb is None else cb}")
        t += timedelta(minutes=30)
    print("\n".join(lines))
    print("::notice title=Along " + flight + "::" + "%0A".join(lines))
    if "--area" not in sys.argv:
        return
    try:
        a = area_report(index, tiles)
        print(a)
        print("::notice title=How much is coloured::" + a)
    except Exception as e:                # a report only: never block the run
        print("area report failed:", e)


if __name__ == "__main__":
    main()
