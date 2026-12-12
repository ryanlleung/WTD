"""What the copied official forecast says along a flight in flights.txt, as text.

The page's forecast files only exist on GitHub's runner (Claude's sessions can't reach the
published site or the run's logs), so the workflow runs this after the copy and prints the
result as a notice, which the session can read from the job's annotations. Used to check
the page against other sites by hand, for example Turbli.

    python tools/route_report.py _site/data/wafs CX138

The flight's takeoff is the next time of day given by its FLOWN word (from two hours
before the copy was made), its duration that of the FLOWN flight. The route is the VIA path
flown at an even speed; cruise levels from LEVELS (climb and descent left out).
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


def load(dir_, index):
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
    levels = list(G.WAFS_LEVELS)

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


def main():
    dir_, flight = sys.argv[1], sys.argv[2].upper()
    index = json.load(open(os.path.join(dir_, "index.json")))
    here = os.path.join(os.path.dirname(__file__), "..", "flights.txt")
    rows = [r for r in parse_list(open(here).read()) if r[0] == flight]
    if not rows or not rows[0][6]:
        raise SystemExit(f"{flight}: no FLOWN time in flights.txt")
    _, a, b, _, via, levels, when = rows[0]
    made = datetime.strptime(index["generated_utc"], "%Y-%m-%dT%H:%M:%SZ").replace(tzinfo=timezone.utc)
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


if __name__ == "__main__":
    main()
