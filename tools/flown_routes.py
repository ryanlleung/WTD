"""The ways aircraft really fly into and out of each airport, by runway, for the Airports sheet: site/flown/<letter>.json.

    python tools/flown_routes.py read DAY WORK/DAY.pkl      (DAY like 2026.12.22; about 2 min and 2.5 GB of download)
    python tools/flown_routes.py write WORK site/flown      (all days read so far, together)

Read by hand, not by a workflow: routes change a few times a year. Read days from different seasons, so that both
runway directions are seen. Source: adsb.lol's daily archive of every aircraft its receivers saw (ODbL 1.0; so is
the result). Nothing in it says who flew: no flight numbers, aircraft or dates are kept.

Each leg that got above 10,000 ft and ends (or starts) on a runway of site/rwgeo.json is cut 83 km (45 nm) out. Legs
at one runway end are grouped by how far apart they lie, and each group is given by the real leg most like the rest.
A file is {"HKG": {"in": {"07L": [[flights, [[x, y, ft, gap], ...], sectors], ...]}, "out": {...}}}: metres east and north
of the airport's middle (rwgeo's origin), feet above the field, from the runway outwards; gap 1 where nothing was heard
between this point and the one before, so the line there is only a guess. sectors: of those flights, how many were
going to (or came from) each 15 degrees of the compass, from north. Needs numpy; orjson makes it quicker.
"""
import collections
import glob
import gzip
import io
import itertools
import json
import math
import os
import pickle
import random
import sys
import tarfile
import time
from multiprocessing import Pool

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import tracks as tr  # noqa: E402

try:
    from orjson import loads
except ImportError:
    loads = json.loads

SITE = os.path.join(HERE, "..", "site")
RADIUS = 83000          # metres from the airport's middle where a leg is cut
KEEP = 300              # legs kept per runway end, direction and day
GAP_S, GAP_M = 90, 15000   # silent for longer, or further, than this: a gap
WAYS = 8                # groups kept per runway end and direction
LEAST = 3               # flights a group needs


def load_airports():
    with open(os.path.join(SITE, "rwgeo.json")) as f:
        geo = json.load(f)
    with open(os.path.join(SITE, "apinfo.json")) as f:
        return geo["runways"], geo["origin"], json.load(f)["airports"]


RUNWAYS, ORIGIN, INFO = load_airports()
GRID = collections.defaultdict(list)
for _c, _o in ORIGIN.items():
    GRID[math.floor(_o[0]), math.floor(_o[1])].append(_c)


def metres(c, lat, lon):
    o = ORIGIN[c]
    return (lon - o[1]) * math.cos(math.radians(o[0])) * 111320, (lat - o[0]) * 110574


def airports_near(lat, lon, reach=9000):
    cells = itertools.product((-1, 0, 1), (-1, 0, 1))
    out = [(math.hypot(*metres(c, lat, lon)), c) for a, b in cells for c in GRID.get((math.floor(lat) + a, math.floor(lon) + b), ())]
    return [c for d, c in sorted(out) if d < reach]


def ends(c):
    """Each runway end: (name, threshold x, y, unit vector along the runway, length)."""
    for r in RUNWAYS[c]:
        for e, ax, ay, bx, by in ((r[0], r[2], r[3], r[4], r[5]), (r[1], r[4], r[5], r[2], r[3])):
            n = math.hypot(bx - ax, by - ay) or 1
            yield e, ax, ay, (bx - ax) / n, (by - ay) / n, n


def match(c, pts, land):
    """The runway end a leg used, from its points nearest the runway ([x, y, ...], runway first), or None."""
    best = None
    for e, ax, ay, ux, uy, n in ends(c):
        k, tx, ty = (-1, ax, ay) if land else (1, ax + ux * n, ay + uy * n)
        off = []
        for p in pts:
            if -n < ((p[0] - tx) * ux + (p[1] - ty) * uy) * k < (9000 if land else 3500):
                off.append(abs((p[0] - tx) * uy - (p[1] - ty) * ux))
                if len(off) == 8:
                    break
        if len(off) < 3:
            continue
        q = pts[min(len(pts) - 1, len(off))]
        if ((q[0] - pts[0][0]) * ux + (q[1] - pts[0][1]) * uy) * k <= 0:
            continue                       # the other way along it
        m = sum(off) / len(off)
        if m < (150 if land else 220) and (best is None or m < best[0]):
            best = (m, e)
    return best and best[1]


def simplify(pts, tol=120):
    """Douglas-Peucker on x and y, metres."""
    keep, todo = {0, len(pts) - 1}, [(0, len(pts) - 1)]
    while todo:
        a, b = todo.pop()
        ax, ay = pts[a][:2]
        dx, dy = pts[b][0] - ax, pts[b][1] - ay
        sq, far, k = dx * dx + dy * dy or 1, 0, 0
        for i in range(a + 1, b):
            t = max(0, min(1, ((pts[i][0] - ax) * dx + (pts[i][1] - ay) * dy) / sq))
            d = math.hypot(pts[i][0] - ax - t * dx, pts[i][1] - ay - t * dy)
            if d > far:
                far, k = d, i
        if far > tol:
            keep.add(k)
            todo += [(a, k), (k, b)]
    return [pts[i] for i in sorted(keep)]


def split_legs(trace):
    """One aircraft's day cut into flights: lists of (time, lat, lon, altitude ft, or None on the ground)."""
    legs, cur, ground = [], [], 0

    def close():
        nonlocal cur, ground
        if len(cur) > 20:
            legs.append(cur)
        cur, ground = [], 0
    for r in trace:
        if r[1] is None:
            continue
        if r[3] == "ground":               # a few points of the landing roll, for telling the runway
            if len(cur) > 20 and ground < 12 and r[0] - cur[-1][0] < 1200:
                cur.append((r[0], r[1], r[2], None))
                ground += 1
            else:
                close()
        elif isinstance(r[3], (int, float)):
            if ground or (cur and r[0] - cur[-1][0] > 1200):
                close()
            cur.append((r[0], r[1], r[2], r[3]))
    close()
    return legs


def bearing(c, lat, lon):
    """Great-circle bearing from the airport to a place, or None when it is too near to say."""
    a, b, d = math.radians(ORIGIN[c][0]), math.radians(lat), math.radians(lon - ORIGIN[c][1])
    if math.hypot(*metres(c, lat, lon)) < 150000:
        return None
    return round(math.degrees(math.atan2(math.sin(d) * math.cos(b), math.cos(a) * math.sin(b) - math.sin(a) * math.cos(b) * math.cos(d)))) % 360


def cut_leg(leg, land, far_end):
    """(airport, runway end, land, [[x, y, ft, gap], ...] from the runway outwards, bearing of far_end, a point)
    or None."""
    s = leg[::-1] if land else leg
    if (s[0][3] or 0) > 14500:
        return None
    for c in airports_near(s[0][1], s[0][2]):
        elev = (INFO.get(c) or [0])[0] or 0
        if s[0][3] is not None and s[0][3] - elev > 1800:
            continue
        pts, cuts, last = [], [0], None
        for t, lat, lon, alt in s:
            x, y = metres(c, lat, lon)
            if pts:
                d, dt = math.hypot(x - pts[-1][0], y - pts[-1][1]), abs(t - last)
                if d / max(1, dt) > 450:   # faster than any airliner: a bad position
                    break
                if dt > GAP_S or d > GAP_M:
                    cuts.append(len(pts))
            far = math.hypot(x, y)
            if far > RADIUS and pts:       # end on the circle, not past it
                w = (RADIUS - math.hypot(*pts[-1][:2])) / max(1, far - math.hypot(*pts[-1][:2]))
                x, y = pts[-1][0] + (x - pts[-1][0]) * w, pts[-1][1] + (y - pts[-1][1]) * w
                if alt is not None:
                    alt = pts[-1][2] + elev + (alt - pts[-1][2] - elev) * w
            pts.append((round(x), round(y), 0 if alt is None else round(alt - elev)))
            last = t
            if far > RADIUS:
                end = match(c, pts, land) if len(pts) >= 12 else None
                if end is None:
                    break
                out = []
                for a, b in zip(cuts, cuts[1:] + [len(pts)]):
                    out += [[*p, int(i == 0 and a > 0)] for i, p in enumerate(simplify(pts[a:b]))]
                return c, end, int(land), out, bearing(c, *far_end[1:3])
    return None


def one_aircraft(raw):
    try:
        trace = loads(gzip.decompress(raw) if raw[:2] == b"\x1f\x8b" else raw).get("trace", [])
    except Exception:
        return []
    legs, out = [g for g in split_legs(trace) if max(p[3] or 0 for p in g) >= 10000], []
    for i, g in enumerate(legs):
        for land in (True, False):
            # the other end of the flight: over a silent sea or desert one flight is several legs, joined where both are high up
            j, k = i, -1 if land else 1
            while 0 <= j + k < len(legs):
                a, b = (legs[j + k], legs[j]) if land else (legs[j], legs[j + k])
                if (a[-1][3] or 0) < 15000 or (b[0][3] or 0) < 15000 or b[0][0] - a[-1][0] > 6 * 3600:
                    break
                j += k
            x = cut_leg(g, land, legs[j][0 if land else -1])
            if x:
                out.append(x)
    return out


def read_day(day, out):
    def files():
        src = tr.Chain(tr.archive_parts(day), time.time() + 1500)
        with tarfile.open(fileobj=io.BufferedReader(src, 1 << 22), mode="r|*") as tar:
            for m in tar:
                if m.isfile() and "trace_full" in m.name:
                    yield tar.extractfile(m).read()
    got, it = [], files()
    with Pool() as pool:                   # in batches: the download is quicker than the reading
        while batch := list(itertools.islice(it, 4000)):
            for r in pool.imap_unordered(one_aircraft, batch, chunksize=40):
                got += r
    random.Random(1).shuffle(got)
    n, kept = collections.Counter(), []
    for leg in got:
        n[leg[:3]] += 1
        if n[leg[:3]] <= KEEP:
            kept.append(leg)
    with open(out, "wb") as f:
        pickle.dump((dict(n), kept), f)
    print(f"{day}: {len(got)} takeoffs and landings at {len({k[0] for k in n})} airports")


def finish(c, end, land, pts):
    """Start the leg on the runway itself, and where the last approach went unheard, bring it in on the centreline."""
    _, ax, ay, ux, uy, n = next(e for e in ends(c) if e[0] == end)
    k = -1 if land else 1
    tx, ty = (ax, ay) if land else (ax + ux * n, ay + uy * n)

    def place(p):                          # metres out along the centreline, and right of the runway's direction
        x, y = p[0] - tx, p[1] - ty
        return (x * ux + y * uy) * k, x * uy - y * ux

    def back(a, side):
        return round(tx + k * a * ux + side * uy), round(ty + k * a * uy - side * ux)
    i = next((i for i, p in enumerate(pts) if place(p)[0] > 300), None)
    if i is None:
        return None
    rest = [list(p) for p in pts[i:]]
    rest[0][3] = int(any(p[3] for p in pts[1:i + 1]))
    head = [[round(ax), round(ay), 0, 0]] + ([] if land else [[round(tx), round(ty), 100, 0]])
    if not land:
        return head + rest
    while rest and place(rest[0])[0] > 0 and abs(place(rest[0])[1]) < 500:
        head.append(rest.pop(0))
    if rest and rest[0][3]:                # nothing heard from here to the centreline: a usual way in, marked as a guess
        a, side = place(rest[0])
        on = max(0, place(head[-1])[0])
        way = []
        if a < 11000 or abs(side) > 1.5 * (a - 7000):    # from abeam or behind: round by a base leg
            way = [(max(on, 12000), 0), (17000, math.copysign(min(9000, abs(side)), side))]
        elif abs(side) > 500:
            way = [(max(on, 6000, a - abs(side) / math.tan(math.radians(35))), 0)]
        for a, side in way:
            x, y = back(a, side)
            ft = min(rest[0][2], round((a + abs(side)) / 1852 * 318))
            if math.dist((x, y), head[-1][:2]) > 500:
                head.append([x, y, max(ft, head[-1][2]), 1])
    return head + rest


def resample(pts, n=24):
    import numpy as np
    p = np.array([q[:2] for q in pts], float)
    s = np.r_[0, np.cumsum(np.hypot(*np.diff(p, axis=0).T))]
    t = np.linspace(0, s[-1], n)
    return np.c_[np.interp(t, s, p[:, 0]), np.interp(t, s, p[:, 1])]


def unheard(pts):
    d = [math.dist(a[:2], b[:2]) for a, b in zip(pts, pts[1:])]
    return sum(x for x, b in zip(d, pts[1:]) if b[3]) / (sum(d) or 1)


def group(legs):
    """[[flights, leg, sectors]]: the ways flown, the busiest first, each by the leg nearest to the most others.
    legs: [(leg, bearing of its other end or None)]."""
    import numpy as np
    legs = [g for g in legs if g[0]]
    if len(legs) > 900:
        legs = random.Random(2).sample(legs, 900)
    if len(legs) < LEAST:
        return []
    legs, brg = [g[0] for g in legs], [g[1] for g in legs]
    r = np.array([resample(g) for g in legs], "float32")
    dist = np.stack([np.hypot(*(r - q).transpose(2, 0, 1)).mean(1) for q in r])
    heard, left, out = np.array([1 - unheard(g) for g in legs]), np.ones(len(legs), bool), []
    while len(out) < WAYS and left.sum() >= LEAST:
        near = ((dist < 3500) & left).sum(1)
        i = int(np.argmax(np.where(left, near * (0.15 + heard) ** 2, -1)))
        mine = (dist[i] < 6000) & left
        if mine.sum() < max(LEAST, 0.015 * len(legs)):
            left[i] = False
            continue
        sectors = [0] * 24
        for j in np.flatnonzero(mine):
            x, y = legs[j][-1][:2]         # lost before it got far: the direction it left in has to do
            b = brg[j] if brg[j] is not None else math.degrees(math.atan2(x, y)) % 360
            sectors[int((b + 7.5) // 15) % 24] += 1
        # drawn by a leg heard nearly all the way, if one lies in the middle of the group too
        inner = np.where(mine, (dist < 3500)[:, mine].sum(1), 0)
        j = int(np.argmax(np.where(mine & (dist[i] < 3500) & (inner >= 0.5 * inner.max()), heard + 0.1 * inner / max(1, inner.max()), -1)))
        out.append([int(mine.sum()), legs[j], sectors])
        left &= ~mine
    return sorted(out, key=lambda w: -w[0])


def job(a):
    (c, end, land), legs, total = a
    ways = group([(finish(c, end, land, p), b) for p, b in legs])
    n = sum(w[0] for w in ways) or 1
    return c, end, land, [[max(1, round(w[0] / n * total)), w[1], w[2]] for w in ways]


def write(work, out):
    total, legs = collections.Counter(), collections.defaultdict(list)
    for f in sorted(glob.glob(os.path.join(work, "20*.pkl"))):
        with open(f, "rb") as h:
            n, kept = pickle.load(h)
        total.update(n)
        for c, end, land, pts, brg in kept:
            legs[c, end, land].append((pts, brg))
    jobs = [(k, legs[k], total[k]) for k in sorted(legs) if len(legs[k]) >= LEAST]
    files = collections.defaultdict(dict)
    with Pool() as pool:
        for c, end, land, ways in pool.imap(job, jobs, chunksize=8):
            if ways:
                files[c[0]].setdefault(c, {"in": {}, "out": {}})["in" if land else "out"][end] = ways
    os.makedirs(out, exist_ok=True)
    for old in glob.glob(os.path.join(out, "*.json")):
        os.remove(old)
    for letter, a in files.items():
        with open(os.path.join(out, letter + ".json"), "w") as h:
            json.dump(a, h, separators=(",", ":"))
    print(f"{sum(len(a) for a in files.values())} airports, {sum(os.path.getsize(f) for f in glob.glob(os.path.join(out, '*.json'))) / 1e6:.1f} MB")


if __name__ == "__main__":
    if sys.argv[1] == "read":
        read_day(sys.argv[2], sys.argv[3])
    else:
        write(sys.argv[2], sys.argv[3])
