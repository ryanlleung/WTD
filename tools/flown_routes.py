"""The ways aircraft really fly into and out of each airport, by runway, for the Airports sheet: site/flown/<first two letters>.json.

    python tools/flown_routes.py read DAY WORK/DAY.pkl      (DAY like 2026.12.22; about 2 min and 2.5 GB of download)
    python tools/flown_routes.py write WORK site/flown      (all days read so far, together)
    python tools/flown_routes.py fill site/flown OLD        (what a copy of the files before has and these don't)

Routes change a few times a year, so nothing here runs by the clock. .github/workflows/flown.yml reads DAYS on many machines at
once (10 minutes) when a pull request changes this file and CODE or DAYS with it, and keeps them in the release "flown"; then
    gh release download flown -p "CODE-*.pkl" -D WORK      and write, by hand.
DAYS are from all seasons, so that both runway directions are seen. Source: adsb.lol's daily archive of every aircraft its receivers saw (ODbL 1.0; so is
the result). Nothing in it says who flew: no flight numbers, aircraft or dates are kept.

Only airlines' passenger flights count (kind): private, freight and military aircraft fly other ways. An airport with
fewer than FEW of them in all the days read uses its private and freight flights as well, never military ones.

Each leg that got above 10,000 ft and ends (or starts) on a runway of site/rwgeo.json is cut 83 km (45 nm) out. Legs
at one runway end are grouped by how far apart they lie, and each group is given by the real leg most like the rest.
A file is {"HKG": {"in": {"07L": [[flights, [[x, y, ft, gap], ...], sectors], ...]}, "out": {...}}}: metres east and north
of the airport's middle (rwgeo's origin), feet above the field, from the runway outwards; gap 1 where nothing was heard
between this point and the one before, so the line there is only a guess. sectors: of those flights, how many were
going to (or came from) each 15 degrees of the compass, from north. Needs numpy; orjson makes it quicker.
"""
import collections
import functools
import glob
import gzip
import io
import itertools
import json
import math
import os
import pickle
import random
import re
import sys
import tarfile
import tempfile
import time
from multiprocessing import Pool

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import flight_numbers as fn  # noqa: E402
import tracks as tr  # noqa: E402

try:
    from orjson import loads
except ImportError:
    loads = json.loads

SITE = os.path.join(HERE, "..", "site")
CODE = 1                # raise it when what is read from a day changes
DAYS = """2026.01.07 2026.01.24 2026.02.05 2026.02.21 2026.03.15 2026.03.29 2026.04.03 2026.04.20 2026.05.02 2026.05.19 2026.06.08 2026.06.23 2026.07.12
2026.07.29 2026.08.09 2026.08.27 2026.09.04 2026.09.19 2026.10.05 2026.10.14 2026.10.24 2026.11.13 2026.11.26 2026.12.02 2026.12.16 2026.12.20 2026.12.24
2026.12.28 2026.12.30"""
RADIUS = 83000          # metres from the airport's middle where a leg is cut
KEEP = 300              # legs kept per runway end, direction and day
GAP_S, GAP_M = 90, 15000   # silent for longer, or further, than this: a gap
WAYS = 12               # groups kept per runway end and direction
LEAST = 3               # flights a group needs
FEW = 40                # with fewer airline flights than this an airport uses its other flights too
AIRLINE, OTHER = 1, 0
# types that fly freight, all or nearly all of them (B77L is also the 777 freighter)
FREIGHT_TYPES = set("A124 A306 A30B A3ST AN12 AN26 B741 B742 B744 B77L BLCF DC10 IL76 MD11".split())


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


def airlines():
    """The ICAO codes of airlines that carry passengers: those with a ticket code and at least 10 numbers on the list."""
    names, routes = fn.read_tar(fn.g.http_get(fn.SOURCE))
    n = collections.Counter(q["AirlineCode"] for q in routes)
    return {a["Code"] for a in names if a.get("IATA") and n[a["Code"]] >= 10 and not fn.freight_airline(a["Code"], a["Name"])}


def kind(plane, leg, carriers):
    """AIRLINE for an airline's passenger flight, OTHER for private and freight, None for military. plane: the day of one
    aircraft, whose points now and then carry the callsign in use."""
    if (plane.get("dbFlags") or 0) & 1:
        return None
    said = collections.Counter(q[8]["flight"].strip() for q in plane["trace"]
                               if leg[0][0] <= q[0] <= leg[-1][0] and len(q) > 8 and q[8] and q[8].get("flight"))
    sign = said.most_common(1)[0][0] if said else ""
    return AIRLINE if re.fullmatch(r"[A-Z]{3}\d[0-9A-Z]{0,4}", sign) and sign[:3] in carriers and plane.get("t") not in FREIGHT_TYPES else OTHER


def match(c, pts, land):
    """The runway end a leg used, from its points nearest the runway ([time, x, y, ft], runway first), or None. Only
    while moving at over 30 m/s along the runway, so taxiing back or crossing another runway doesn't count."""
    best, near = None, pts[:80]
    for e, ax, ay, ux, uy, n in ends(c):
        k, tx, ty = (-1, ax, ay) if land else (1, ax + ux * n, ay + uy * n)
        off, pairs = [], 0
        for p, q in zip(near, near[1:]):
            dx, dy, dt = (q[1] - p[1]) * k, (q[2] - p[2]) * k, abs(q[0] - p[0])
            d = math.hypot(dx, dy)
            if not 0 < dt < 90 or d / dt < 30 or dx * ux + dy * uy < 0.95 * d:
                continue
            both = [(((z[1] - tx) * ux + (z[2] - ty) * uy) * k, abs((z[1] - tx) * uy - (z[2] - ty) * ux)) for z in (p, q)]
            if all(-n < a < (9000 if land else 3500) and b < 700 for a, b in both):
                off += [b for _, b in both]
                pairs += 1
                if pairs == 5:
                    break
        if pairs < (1 if land else 2):
            continue
        m = sum(off) / len(off)
        if m < (150 if land else 220) and (best is None or m < best[0]):
            best = (m, e)
    return best and best[1]


def simplify(pts, tol=120):
    """Douglas-Peucker on x, y and height (150 ft counts as much as 120 m)."""
    keep, todo = {0, len(pts) - 1}, [(0, len(pts) - 1)]
    p3 = [(p[0], p[1], (p[2] or 0) * 0.8) for p in pts]
    while todo:
        a, b = todo.pop()
        (ax, ay, az), (bx, by, bz) = p3[a], p3[b]
        dx, dy, dz = bx - ax, by - ay, bz - az
        sq, far, k = dx * dx + dy * dy or 1, 0, 0
        for i in range(a + 1, b):
            x, y, z = p3[i]
            t = max(0, min(1, ((x - ax) * dx + (y - ay) * dy) / sq))
            d = math.hypot(x - ax - t * dx, y - ay - t * dy, z - az - t * dz)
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
        pts, times, cuts, last = [], [], [0], None
        for t, lat, lon, alt in s:
            x, y = metres(c, lat, lon)
            if pts:
                d, dt = math.hypot(x - pts[-1][0], y - pts[-1][1]), abs(t - last)
                if d / max(1, dt) > 450:   # faster than any airliner: a bad position
                    break
                if dt > GAP_S or d > GAP_M:
                    cuts.append(len(pts))
            far = math.hypot(x, y)
            if alt is None and pts and pts[-1][2] is not None:
                continue                   # called on the ground in mid-air
            if far > RADIUS and pts:       # end on the circle, not past it
                (a, b, h), dx, dy = pts[-1], x - pts[-1][0], y - pts[-1][1]
                q, m = dx * dx + dy * dy, a * dx + b * dy
                w = (-m + math.sqrt(max(0, m * m - q * (a * a + b * b - RADIUS ** 2)))) / q
                x, y = a + dx * w, b + dy * w
                if alt is not None and h is not None:
                    alt = h + elev + (alt - h - elev) * w
            pts.append((round(x), round(y), None if alt is None else round(alt - elev)))
            times.append(t)
            last = t
            if far > RADIUS:
                end = match(c, [(q, *p) for q, p in zip(times[:80], pts)], land) if len(pts) >= 12 else None
                if end is None:
                    break
                out = []
                for a, b in zip(cuts, cuts[1:] + [len(pts)]):
                    out += [[*p, int(i == 0 and a > 0)] for i, p in enumerate(simplify(pts[a:b]))]
                return c, end, int(land), out, bearing(c, *far_end[1:3])
    return None


def one_aircraft(raw, carriers):
    try:
        plane = loads(gzip.decompress(raw) if raw[:2] == b"\x1f\x8b" else raw)
        trace = plane["trace"]
    except Exception:
        return []
    legs, out = [g for g in split_legs(trace) if max(p[3] or 0 for p in g) >= 10000], []
    for i, g in enumerate(legs):
        who = kind(plane, g, carriers)
        if who is None:
            continue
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
                out.append((*x[:3], who, *x[3:]))
    return out


def read_day(day, out):
    def files():
        src = tr.Chain(tr.archive_parts(day), time.time() + 1500)
        with tarfile.open(fileobj=io.BufferedReader(src, 1 << 22), mode="r|*") as tar:
            for m in tar:
                if m.isfile() and "trace_full" in m.name:
                    yield tar.extractfile(m).read()
    got, it, one = [], files(), functools.partial(one_aircraft, carriers=airlines())
    with Pool() as pool:                   # in batches: the download is quicker than the reading
        while batch := list(itertools.islice(it, 4000)):
            for r in pool.imap_unordered(one, batch, chunksize=40):
                got += r
    random.Random(1).shuffle(got)
    n, kept = collections.Counter(), []
    for leg in got:
        n[leg[:4]] += 1
        if n[leg[:4]] <= KEEP:
            kept.append(leg)
    with open(out, "wb") as f:
        pickle.dump((dict(n), kept), f)
    print(f"{day}: {len(got)} takeoffs and landings at {len({k[0] for k in n})} airports, {sum(k[3] for k in got)} by airlines")


def odd(a, p, b):
    """A height far off the line between its neighbours, further than anyone climbs or descends: a bad reading."""
    if a[2] is None or b[2] is None:
        return False
    d, e = math.dist(a[:2], p[:2]) / 1852, math.dist(p[:2], b[:2]) / 1852
    off = p[2] - a[2] - (b[2] - a[2]) * d / ((d + e) or 1)
    return abs(off) > 1500 and abs(off) > 1500 * min(d, e)


def unhold(pts):
    """A landing without its holds: rounds flown above 4,500 ft, cut out where the track crosses itself. The join is a
    guess, with room for a curve on both sides of it."""
    i = 0
    while i < len(pts) - 3:
        a, b = pts[i], pts[i + 1]
        for j in range(min(len(pts) - 2, i + 40), i + 1, -1):
            c, d = pts[j], pts[j + 1]
            den = (b[0] - a[0]) * (d[1] - c[1]) - (b[1] - a[1]) * (d[0] - c[0])
            if not den or min(p[2] or 0 for p in pts[i:j + 2]) < 4500:
                continue
            t = ((c[0] - a[0]) * (d[1] - c[1]) - (c[1] - a[1]) * (d[0] - c[0])) / den
            u = ((c[0] - a[0]) * (b[1] - a[1]) - (c[1] - a[1]) * (b[0] - a[0])) / den
            if 0 < t < 1 and 0 < u < 1 and sum(math.dist(p[:2], q[:2]) for p, q in zip(pts[i:j + 1], pts[i + 1:j + 2])) < 120000:
                x, near, far = (a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t), pts[:i + 1], pts[j + 1:]
                while len(near) > 2 and math.dist(near[-1][:2], x) < 3000:
                    near.pop()
                while len(far) > 1 and math.dist(far[0][:2], x) < 3000:
                    far.pop(0)
                pts = near + [[*far[0][:3], 1]] + far[1:]
                break
        i += 1
    return pts


def heading(pts, i, step):
    """The way the track runs at point i, from the first point over 500 m away on the side of step, as a unit vector."""
    j = i + step
    while 0 < j < len(pts) - 1 and math.dist(pts[i][:2], pts[j][:2]) < 500:
        j += step
    if not 0 <= j < len(pts) or not math.dist(pts[i][:2], pts[j][:2]):
        return None
    d = math.dist(pts[i][:2], pts[j][:2]) * step
    return (pts[j][0] - pts[i][0]) / d, (pts[j][1] - pts[i][1]) / d


def turns(a, u, b, v, r):
    """The shortest way from a heading u to b heading v with turns of radius r and a straight line between them (a
    Dubins path): (length, points)."""
    best = None
    for s in (1, -1):                      # first turn: left, right
        for e in (1, -1):                  # last turn
            c = a[0] - s * u[1] * r, a[1] + s * u[0] * r
            q = b[0] - e * v[1] * r, b[1] + e * v[0] * r
            d, way = math.dist(c, q), math.atan2(q[1] - c[1], q[0] - c[0])
            if s != e:
                if d < 2 * r:
                    continue
                way += s * math.asin(2 * r / d)
            t0, t1 = math.atan2(u[1], u[0]), math.atan2(v[1], v[0])
            one, two = (way - t0) * s % (2 * math.pi), (t1 - way) * e % (2 * math.pi)
            one, two = (0 if x > 6.27 else x for x in (one, two))
            n = r * (one + two) + math.sqrt(max(0, d * d - (0 if s == e else 4 * r * r)))
            if best is None or n < best[0]:
                arc = [(c[0] + s * r * math.sin(t0 + s * x), c[1] - s * r * math.cos(t0 + s * x)) for x in steps(one)]
                best = n, arc + [(q[0] + e * r * math.sin(way + e * x), q[1] - e * r * math.cos(way + e * x)) for x in steps(two)]
    return best


def steps(angle):
    n = math.ceil(angle / 0.35)
    return [angle * k / n for k in range(n + 1)] if n else []


def curve(pts):
    """Where nothing was heard, a way an airliner could fly instead of a line with a corner at each end."""
    out = pts[:1]
    for i in range(1, len(pts)):
        a, b = pts[i - 1], pts[i]
        d = math.dist(a[:2], b[:2])
        if b[3] and d > 1000:
            line = (b[0] - a[0]) / d, (b[1] - a[1]) / d
            u, v = heading(pts, i - 1, -1) or line, heading(pts, i, 1) or line
            if i + 1 < len(pts) and pts[i + 1][3]:    # nothing heard after it either: straight on, and turn from there
                v = line
            if min(u[0] * line[0] + u[1] * line[1], v[0] * line[0] + v[1] * line[1]) < 0.94:
                found = [turns(a, u, b, v, r) + (r,) for r in (6000, 4000, 2500, 1500)]
                way, at = min(found, key=lambda f: f[0] + 6e6 / f[2])[1], a[:2]
                full = [math.dist(p, q) for p, q in zip([a[:2], *way], [*way, b[:2]])]
                for q, gone in zip(way, itertools.accumulate(full)):
                    if math.dist(q, at) > 250 and math.dist(q, b[:2]) > 250:
                        out.append([round(q[0]), round(q[1]), round(a[2] + (b[2] - a[2]) * gone / sum(full)), 1])
                        at = q
        out.append(b)
    return out


def finish(c, end, land, pts):
    """Start the leg on the runway itself, and where the last approach went unheard, bring it in on the centreline."""
    _, ax, ay, ux, uy, n = next(e for e in ends(c) if e[0] == end)
    keep, gap = [], 0
    for i, p in enumerate(pts):
        gap |= p[3]
        if not (0 < i < len(pts) - 1 and p[2] is not None and odd(pts[i - 1], p, pts[i + 1])):
            keep.append([*p[:3], gap])
            gap = 0
    pts = keep
    k = -1 if land else 1
    tx, ty = (ax, ay) if land else (ax + ux * n, ay + uy * n)

    def place(p):                          # metres out along the centreline, and right of the runway's direction
        x, y = p[0] - tx, p[1] - ty
        return (x * ux + y * uy) * k, x * uy - y * ux

    def back(a, side):
        return round(tx + k * a * ux + side * uy), round(ty + k * a * uy - side * ux)

    def starts(p):                         # clear of the runway, or turning off it before its end
        a, side = place(p)
        return p[2] is not None and (a > 300 or not land and a > -0.7 * n and abs(side) > 250 and p[2] > 100)
    if not land and pts[0][2] and abs(place(pts[0])[1]) > 400:
        return None                        # first heard in the air off to one side: any runway's
    i = next((i for i, p in enumerate(pts) if starts(p)), None)
    if i is None:
        return None
    rest = [list(p) for p in pts[i:]]
    rest[0][3] = int(any(p[3] for p in pts[1:i + 1]))
    head = [[round(ax), round(ay), 0, 0]]
    if not land:                           # off the ground about halfway along the runway, out over its end or turning before it
        a, side = place(rest[0])
        on = max(-0.6 * n, min(0, a - abs(side) / math.tan(math.radians(30))))
        up = max(0, round(min(1200, rest[0][2] * (n / 2 + on) / max(1, n / 2 + a))))
        pts = head + [[*back(on, 0), up, 0]] + rest
    else:
        a, side = place(rest[0])           # heights are for standard pressure: set right by where the glide path is, less so higher up
        if a < 6000 and abs(side) < 500:
            off = max(-1200, min(1200, rest[0][2] - 50 - a / 1852 * 318))
            for p in rest:
                p[2] = round(p[2] - off * max(0, min(1, (18000 - p[2]) / 15000)))
        while rest and place(rest[0])[0] > 0 and abs(place(rest[0])[1]) < 500:
            head.append(rest.pop(0))
        if rest and rest[0][3]:            # nothing heard from here to the centreline: a usual way in, marked as a guess
            a, side = place(rest[0])
            on = max(0, place(head[-1])[0])
            to = 12000 if a < 11000 or abs(side) > 1.5 * (a - 7000) else max(6000, a - abs(side) / math.tan(math.radians(35)))
            if abs(side) > 500 and to > on + 500:
                head.append([*back(to, 0), max(head[-1][2], min(rest[0][2], round(to / 1852 * 318))), 1])
        pts = unhold(head + rest)
    out = pts[:2]                          # points on top of each other turn the track round for nothing
    for p in pts[2:]:
        if math.dist(p[:2], out[-1][:2]) > 250:
            out.append(p)
        else:
            out[-1][3] |= p[3]
    out = curve(out)
    for a, b in zip(out, out[1:]):         # no jumps in height
        b[2] = min(b[2], round(a[2] + 300 + (900 if land else 1200) * math.dist(a[:2], b[:2]) / 1852))
    if land:                               # in line with the runway close in, or it was another one
        a, side = next((q for q in map(place, out[1:]) if math.hypot(*q) > 2500), (1, 0))
        if a < 0.3 * abs(side):
            return None
    return out


def resample(pts, n=24):
    import numpy as np
    p = np.array([q[:2] for q in pts], float)
    s = np.r_[0, np.cumsum(np.hypot(*np.diff(p, axis=0).T))]
    t = np.linspace(0, s[-1], n)
    return np.c_[np.interp(t, s, p[:, 0]), np.interp(t, s, p[:, 1])]


def unheard(pts):
    d = [math.dist(a[:2], b[:2]) for a, b in zip(pts, pts[1:])]
    return sum(x for x, b in zip(d, pts[1:]) if b[3]) / (sum(d) or 1)


def corners(pts):
    """How many corners no airliner flies are in the part that was heard."""
    n, last = 0, None
    for a, b in zip(pts, pts[1:]):
        if math.dist(a[:2], b[:2]) > 600:
            h = math.atan2(b[0] - a[0], b[1] - a[1])
            n += last is not None and not b[3] and math.cos(h - last) < 0.4
            last = h
    return n


def turning(pts):
    """Degrees turned in all, and round and round (a hold is 360)."""
    h = [math.atan2(b[0] - a[0], b[1] - a[1]) for a, b in zip(pts, pts[1:]) if math.dist(a[:2], b[:2]) > 200]
    t = [math.degrees(math.atan2(math.sin(b - a), math.cos(b - a))) for a, b in zip(h, h[1:])]
    s = [0, *itertools.accumulate(t)]
    return sum(map(abs, t)), max(s) - min(s)


def group(legs):
    """[[flights, leg, sectors]]: the ways flown, the busiest first, each by the leg nearest to the most others.
    legs: [(leg, bearing of its other end or None)]."""
    import numpy as np
    legs = [g for g in legs if g[0] and turning(g[0])[1] < 500]     # not rounds of the field
    if len(legs) > 900:
        legs = random.Random(2).sample(legs, 900)
    if len(legs) < LEAST:
        return []
    legs, brg = [g[0] for g in legs], [g[1] for g in legs]
    r = np.array([resample(g) for g in legs], "float32")
    dist = np.stack([np.hypot(*(r - q).transpose(2, 0, 1)).mean(1) for q in r])
    heard, left, out = np.array([1 - unheard(g) for g in legs]), np.ones(len(legs), bool), []
    turn = np.array([turning(g) for g in legs])
    calm = 1 / (1 + np.maximum(0, turn[:, 0] - 270) / 180) * np.where(turn[:, 1] > 330, 0.3, 1)   # no holds, no jitter from poor positions
    calm *= 0.4 ** np.array([min(3, corners(g)) + (max(p[2] for p in g) - g[-1][2] > 2500) for g in legs])   # nor hops to the next field
    while len(out) < WAYS and left.sum() >= LEAST:
        near = ((dist < 3500) & left).sum(1)
        i = int(np.argmax(np.where(left, near * (0.15 + heard) ** 2 * calm, -1)))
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
        j = int(np.argmax(np.where(mine & (dist[i] < 3500) & (inner >= 0.5 * inner.max()), heard + 0.1 * inner / max(1, inner.max()) + calm, -1)))
        out.append([int(mine.sum()), legs[j], sectors])
        left &= ~mine
    return sorted(out, key=lambda w: -w[0])


def job(a):
    (c, end, land), legs, total = a
    ways = group([(finish(c, end, land, p), b) for p, b in legs])
    n = sum(w[0] for w in ways) or 1
    return c, end, land, [[max(1, round(w[0] / n * total)), w[1], w[2]] for w in ways]


def fill(out, old):
    """Add from another folder of files the airports and directions out has nothing for (heard on other days only)."""
    n = 0
    for p in glob.glob(os.path.join(old, "*.json")):
        path = os.path.join(out, os.path.basename(p))
        with open(p) as f:
            was = json.load(f)
        now = {}
        if os.path.exists(path):
            with open(path) as f:
                now = json.load(f)
        for c, ways in was.items():
            here = now.setdefault(c, {"in": {}, "out": {}})
            for side in ("in", "out"):
                if ways[side] and not here[side]:
                    here[side], n = ways[side], n + 1
        with open(path, "w") as f:
            json.dump(dict(sorted(now.items())), f, separators=(",", ":"))
    print(f"{n} filled from {old}")


def write(work, out):
    os.makedirs(out, exist_ok=True)
    for old in glob.glob(os.path.join(out, "*.json")):
        os.remove(old)
    count = size = 0
    flights, count_of, tmp = collections.Counter(), collections.Counter(), tempfile.TemporaryDirectory()
    for f in sorted(glob.glob(os.path.join(work, "*.pkl"))):       # one letter at a time, or it takes more memory than there is
        with open(f, "rb") as h:
            n, kept = pickle.load(h)
        count_of.update(n)
        for (c, _, _, who), v in n.items():
            flights[c] += v * (who == AIRLINE)
        by = collections.defaultdict(list)
        for leg in kept:
            by[leg[0][0]].append(leg)
        for letter, some in by.items():
            with open(os.path.join(tmp.name, letter), "ab") as h:
                pickle.dump(some, h)
        del n, kept, by, some
    for letter in sorted(os.listdir(tmp.name)):
        total, legs = collections.Counter(), collections.defaultdict(list)
        for (c, end, land, who), v in count_of.items():
            if c[0] == letter and (who == AIRLINE or flights[c] < FEW):
                total[c, end, land] += v
        with open(os.path.join(tmp.name, letter), "rb") as h:
            while h.peek(1):
                for c, end, land, who, pts, brg in pickle.load(h):
                    if who == AIRLINE or flights[c] < FEW:
                        legs[c, end, land].append((pts, brg))
        jobs = ((k, legs.pop(k), total[k]) for k in sorted(legs) if len(legs[k]) >= LEAST)
        files = collections.defaultdict(dict)
        with Pool() as pool:
            for c, end, land, ways in pool.imap(job, jobs, chunksize=4):
                if ways:
                    files[c[:2]].setdefault(c, {"in": {}, "out": {}})["in" if land else "out"][end] = ways
        for name, a in files.items():
            with open(os.path.join(out, name + ".json"), "w") as h:
                size += h.write(json.dumps(a, separators=(",", ":")))
            count += len(a)
    print(f"{count} airports, {size / 1e6:.1f} MB")


if __name__ == "__main__":
    if sys.argv[1] == "read":
        read_day(sys.argv[2], sys.argv[3])
    elif sys.argv[1] == "fill":
        fill(sys.argv[2], sys.argv[3])
    else:
        write(sys.argv[2], sys.argv[3])
