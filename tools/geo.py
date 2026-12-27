"""Borders, regions (states, provinces, prefectures), water, cities and finer coastlines for the page's map,
from Natural Earth (public domain), packed small. Run by the workflow; the result is kept
between runs (actions/cache keyed on this file), as the sources only change with Natural
Earth releases. Claude's sessions can't reach the sources, so this only runs on GitHub.

    python tools/geo.py OUT_DIR [CACHE_DIR]

Lines are simplified (Douglas-Peucker), put on a 0.01 degree grid and written as
[lon0, lat0, dlon1, dlat1, ...] in hundredths of a degree. Cities are
[name, lon, lat, rank] with rank 1 (5 million people or more) to 5 (50,000 or more), so the page
can show the big ones when zoomed out and more as it zooms in.

Regions are evened out between countries: the source has each country's own divisions, from 51 US states to
119 Latvian municipalities. A country of many small ones gets the larger regions they belong to, where the source
says which (REGION_KM2), and one whose divisions are still tiny gets none (SMALL_KM2).

Water is {"q": grid, "l": [[rank, ring, hole, ...], ...], "r": [[rank, x, y, dx, dy, ...], ...]}: lakes and rivers,
rank 0 the biggest (Natural Earth's scalerank), biggest first.

Coastlines (land/): the page draws Natural Earth's 1:110 million land when the whole world is in view,
and these finer levels as it zooms in, cut into square tiles so only the tiles on screen are loaded
(LAND below: 1:50 million, then 1:10 million twice, simplified less each time). Each polygon is cut
to the tile (Sutherland-Hodgman, halving the world until the tiles are reached), and the cut edges get
a point every degree so the globe draws the shared edge of two tiles the same from both sides.
land/index.json lists the tiles that have land; a tile is {"q": grid, "p": [[ring, ...], ...]} with
each ring [x0, y0, dx1, dy1, ...] on the grid, clockwise with the land on its right. land/world1.json
is level 1 uncut, for the globe: where a coast goes over the horizon the globe closes the land along the
rim, which needs whole polygons (a cut tile's edges can double back on themselves).

NE_DIR=folder reads the .geojson files from a folder instead (for testing without the network).
"""
import collections
import hashlib
import json
import math
import os
import shutil
import sys
import urllib.request

SRC = "https://raw.githubusercontent.com/nvkelso/natural-earth-vector/{ref}/geojson/{name}.geojson"
REFS = ["v5.1.2", "master"]
LINES = {"borders": ("ne_50m_admin_0_boundary_lines_land", 0.02)}
REGIONS, REGION_TOL = "ne_10m_admin_1_states_provinces", 0.03
REGION_KM2, REGION_MANY, SMALL_KM2 = 7000, 25, 1500      # a country's average division: below the first, with this many or more, grouped; below the last, left out
LAKES, RIVERS, WATER_TOL, WATER_Q = "ne_10m_lakes", "ne_10m_rivers_lake_centerlines", 0.008, 500
CITIES = "ne_10m_populated_places_simple"
LAND = [  # level, source, simplify tolerance (degrees), grid (points per degree), tile size (degrees)
    (1, "ne_50m_land", 0.012, 100, 30),
    (2, "ne_10m_land", 0.006, 1000, 10),
    (3, "ne_10m_land", 0.0015, 1000, 5),
]
RANKS = [(5e6, 1), (1e6, 2), (3e5, 3), (1e5, 4), (5e4, 5)]


def log(*a):
    print(*a, file=sys.stderr, flush=True)


def fetch(name):
    if os.environ.get("NE_DIR"):
        with open(os.path.join(os.environ["NE_DIR"], name + ".geojson")) as f:
            return json.load(f)
    last = None
    for ref in REFS:
        url = SRC.format(ref=ref, name=name)
        try:
            with urllib.request.urlopen(urllib.request.Request(url, headers={"User-Agent": "wtd-geo"}), timeout=120) as r:
                return json.loads(r.read())
        except Exception as e:        # try the next ref
            last = e
    raise RuntimeError(f"{name}: {last}")


def simplify(pts, tol):
    """Douglas-Peucker on [(lon, lat)], keeping the ends."""
    n = len(pts)
    if n < 3:
        return pts
    keep = [False] * n
    keep[0] = keep[-1] = True
    stack = [(0, n - 1)]
    while stack:
        a, b = stack.pop()
        (x0, y0), (x1, y1) = pts[a], pts[b]
        dx, dy = x1 - x0, y1 - y0
        L = (dx * dx + dy * dy) ** 0.5
        best, at = -1.0, -1
        for i in range(a + 1, b):
            x, y = pts[i]
            d = abs(dy * (x - x0) - dx * (y - y0)) / L if L else ((x - x0) ** 2 + (y - y0) ** 2) ** 0.5
            if d > best:
                best, at = d, i
        if at > 0 and best > tol:
            keep[at] = True
            stack += [(a, at), (at, b)]
    return [p for p, k in zip(pts, keep) if k]


def pack_line(pts, q=100):
    out, px, py = [], None, None
    for lon, lat in pts:
        x, y = round(lon * q), round(lat * q)
        if px is None:
            out += [x, y]
        elif (x, y) != (px, py):
            out += [x - px, y - py]
        px, py = x, y
    return out if len(out) >= 4 else None


def lines_of(gj):
    for f in gj["features"]:
        g = f.get("geometry") or {}
        if g.get("type") == "LineString":
            yield g["coordinates"]
        elif g.get("type") == "MultiLineString":
            yield from g["coordinates"]


def build_lines(name, tol):
    gj = fetch(name)
    out, n_in, n_out = [], 0, 0
    for ln in lines_of(gj):
        pts = [(float(p[0]), float(p[1])) for p in ln]
        n_in += len(pts)
        s = simplify(pts, tol)
        p = pack_line(s)
        if p:
            out.append(p)
            n_out += len(p) // 2
    return {"v": 1, "q": 100, "lines": out}, f"{len(out)} lines, {n_in} -> {n_out} points"


def units_to_draw(units, touch):
    """{unit: group}: which divisions to draw a line round, those of one group as one. units: {id: (country, region,
    km2)}; touch(id): [(neighbour, length of the shared border)]."""
    by, out = collections.defaultdict(list), {}
    for i, u in units.items():
        by[u[0]].append(i)
    for ids in by.values():
        km2, group = sum(units[i][2] for i in ids), {i: i for i in ids}
        named = [i for i in ids if units[i][1]]
        if km2 / len(ids) < REGION_KM2 and len(ids) >= REGION_MANY and len(named) >= 0.8 * len(ids) and len({units[i][1] for i in named}) > 1:
            group = {i: units[i][1] for i in named}
            for i in ids:                    # the few without a region join the neighbour they share most border with
                near = [(length, units[j][1]) for j, length in touch(i) if j in group and units[j][1]] if i not in group else None
                if near is not None:
                    group[i] = max(near)[1] if near else i
        if km2 / len(set(group.values())) >= SMALL_KM2:
            out.update(group)
    return out


def chains(edges):
    """Lines from loose edges, broken only where three or more meet, so each is simplified as a whole."""
    at = collections.defaultdict(list)
    for a, b in edges:
        at[a].append(b)
        at[b].append(a)
    left = {frozenset(e) for e in edges}
    for start in [p for p in at if len(at[p]) != 2] + list(at):      # the ends first, then closed rings
        for nxt in at[start]:
            if frozenset((start, nxt)) not in left:
                continue
            left.discard(frozenset((start, nxt)))
            line = [start, nxt]
            while len(at[line[-1]]) == 2:
                go = next((p for p in at[line[-1]] if frozenset((line[-1], p)) in left), None)
                if go is None:
                    break
                left.discard(frozenset((line[-1], go)))
                line.append(go)
            yield line


def build_regions():
    units, owners, shared = {}, collections.defaultdict(set), collections.defaultdict(lambda: collections.defaultdict(float))
    for i, f in enumerate(fetch(REGIONS)["features"]):
        pr, km2 = f.get("properties") or {}, 0
        for poly in polygons_of({"features": [f]}):
            km2 += abs(ring_area(poly[0])) * math.cos(math.radians(poly[0][0][1])) * 12364
            for ring in poly:
                q = [(round(p[0], 5), round(p[1], 5)) for p in ring]
                for a, b in zip(q, q[1:]):
                    if a != b:
                        owners[min(a, b), max(a, b)].add(i)
        units[i] = pr.get("adm0_a3"), pr.get("region"), km2
    inner = [(e, *v) for e, v in owners.items() if len(v) == 2 and len({units[i][0] for i in v}) == 1]
    for (a, b), i, j in inner:
        d = math.dist(a, b)
        shared[i][j] += d
        shared[j][i] += d
    group = units_to_draw(units, lambda i: shared[i].items())
    edges = [e for e, i, j in inner if i in group and group[i] != group[j]]
    lines = [p for p in (pack_line(simplify(c, REGION_TOL)) for c in chains(edges)) if p]
    return {"v": 2, "q": 100, "lines": lines}, f"{len(units)} divisions, {len(lines)} lines, {len(edges)} -> {sum(map(len, lines)) // 2} points"


def build_water():
    lakes, rivers = [], []
    for f in fetch(LAKES)["features"]:
        for poly in polygons_of({"features": [f]}):
            rings = [pack_ring(simplify([(float(p[0]), float(p[1])) for p in r], WATER_TOL)[:-1], WATER_Q) for r in poly]
            if rings[0]:
                lakes.append([round(f["properties"].get("scalerank") or 0), *[r for r in rings if r]])
    for f in fetch(RIVERS)["features"]:
        for ln in lines_of({"features": [f]}):
            p = pack_line(simplify([(float(x[0]), float(x[1])) for x in ln], WATER_TOL), WATER_Q)
            if p:
                rivers.append([round(f["properties"].get("scalerank") or 0), *p])
    lakes.sort(key=lambda a: a[0])
    rivers.sort(key=lambda a: a[0])
    return {"v": 1, "q": WATER_Q, "l": lakes, "r": rivers}, f"{len(lakes)} lakes, {len(rivers)} rivers"


def build_cities():
    gj = fetch(CITIES)
    rows = []
    for f in gj["features"]:
        pr = f.get("properties") or {}
        pop = pr.get("pop_max") or 0
        rank = next((r for lim, r in RANKS if pop >= lim), None)
        if rank is None:
            continue
        if pr.get("adm0cap") and rank > 2:
            rank -= 1                    # capitals a step earlier
        lon, lat = pr.get("longitude"), pr.get("latitude")
        if lon is None or lat is None:
            lon, lat = (f.get("geometry") or {}).get("coordinates", [None, None])[:2]
        name = pr.get("name") or pr.get("nameascii")
        if name is None or lon is None:
            continue
        rows.append((rank, -pop, name, round(float(lon) * 100), round(float(lat) * 100)))
    rows.sort()
    return {"v": 1, "q": 100, "c": [[n, x, y, r] for r, _, n, x, y in rows]}, f"{len(rows)} cities"


def polygons_of(gj):
    for f in gj["features"]:
        g = f.get("geometry") or {}
        if g.get("type") == "Polygon":
            yield g["coordinates"]
        elif g.get("type") == "MultiPolygon":
            yield from g["coordinates"]


def ring_area(r):
    return sum(r[i][0] * r[i + 1][1] - r[i + 1][0] * r[i][1] for i in range(-1, len(r) - 1)) / 2


def clip_ring(ring, axis, v, low):
    """The part of an open ring on one side of the line x (axis 0) or y (axis 1) = v."""
    out = []
    if not ring:
        return out
    prev = ring[-1]
    pin = prev[axis] <= v if low else prev[axis] >= v
    for cur in ring:
        cin = cur[axis] <= v if low else cur[axis] >= v
        if cin != pin:
            t = (v - prev[axis]) / (cur[axis] - prev[axis])
            out.append((v, prev[1] + t * (cur[1] - prev[1])) if axis == 0 else (prev[0] + t * (cur[0] - prev[0]), v))
        if cin:
            out.append(cur)
        prev, pin = cur, cin
    return out


def cut_tiles(polys, d):
    """{(column, row): [polygon, ...]} for d-degree tiles, polygons as lists of open rings."""
    tiles = {}

    def bbox(ring, axis):
        vals = [p[axis] for p in ring]
        return min(vals), max(vals)

    def go(polys, c0, c1, r0, r1):
        if not polys:
            return
        if c1 - c0 == 1 and r1 - r0 == 1:
            tiles[(c0, r0)] = polys
            return
        if c1 - c0 >= r1 - r0:
            m, axis = (c0 + c1) // 2, 0
            v = -180 + m * d
            parts = ((c0, m, r0, r1), (m, c1, r0, r1))
        else:
            m, axis = (r0 + r1) // 2, 1
            v = -90 + m * d
            parts = ((c0, c1, r0, m), (c0, c1, m, r1))
        lo, hi = [], []
        for poly in polys:
            a, b = bbox(poly[0], axis)
            if b <= v:
                lo.append(poly)
                continue
            if a >= v:
                hi.append(poly)
                continue
            for side, low in ((lo, True), (hi, False)):
                ext = clip_ring(poly[0], axis, v, low)
                if len(ext) < 3:
                    continue
                side.append([ext] + [h for h in (clip_ring(r, axis, v, low) for r in poly[1:]) if len(h) >= 3])
        go(lo, *parts[0])
        go(hi, *parts[1])

    go(polys, 0, round(360 / d), 0, round(180 / d))
    return tiles


def densify(ring, box, step=1.0):
    """A point every step degrees along the parts of a ring that run along the tile's edge."""
    x0, x1, y0, y1 = box
    out, n = [], len(ring)
    for i in range(n):
        p, q = ring[i], ring[(i + 1) % n]
        out.append(p)
        for axis, edges in ((0, (x0, x1)), (1, (y0, y1))):
            if p[axis] == q[axis] and p[axis] in edges:
                o = 1 - axis
                a, b = p[o], q[o]
                ks = range(math.floor(a / step) + 1, math.ceil(b / step)) if b > a else range(math.ceil(a / step) - 1, math.floor(b / step), -1)
                out += [(p[0], k * step) if axis == 0 else (k * step, p[1]) for k in ks]
                break
    return out


def pack_ring(ring, q):
    out, px, py = [], None, None
    for lon, lat in ring:
        x, y = round(lon * q), round(lat * q)
        if (x, y) == (px, py):
            continue
        out += [x, y] if px is None else [x - px, y - py]
        px, py = x, y
    if len(out) >= 4 and out[-2:] == [0, 0]:
        out = out[:-2]
    return out if len(out) >= 6 else None


def build_land(out_dir):
    """land/<level>/<lon>_<lat>.json tiles and land/index.json; returns the notice text."""
    src, levels, notes, h = {}, [], [], hashlib.sha1()
    for lv, name, tol, q, d in LAND:
        if name not in src:
            src[name] = list(polygons_of(fetch(name)))
        polys, n_in, n_out = [], 0, 0
        for poly in src[name]:
            rings = []
            for i, r in enumerate(poly):
                pts = [(float(p[0]), float(p[1])) for p in r]
                n_in += len(pts)
                s = simplify(pts, tol)[:-1]          # open ring
                if len(s) < 3 or abs(ring_area(s)) < tol * tol:
                    if i == 0:
                        break
                    continue
                if (ring_area(s) < 0) != (i == 0):   # outer rings clockwise, holes the other way
                    s.reverse()
                rings.append(s)
            if rings:
                polys.append(rings)
        if lv == 1:                                  # uncut, for the globe
            packed = [pr for pr in ([pk for pk in (pack_ring(ring, q) for ring in poly) if pk] for poly in polys) if pr]
            body = json.dumps({"q": q, "p": packed}, separators=(",", ":"))
            h.update(b"world1:" + body.encode())
            os.makedirs(out_dir, exist_ok=True)
            with open(os.path.join(out_dir, "world1.json"), "w") as f:
                f.write(body)
            notes.append(f"globe file {len(body) / 1024:.0f} KB")
        tiles, names, size = cut_tiles(polys, d), [], 0
        os.makedirs(os.path.join(out_dir, str(lv)), exist_ok=True)
        for (c, r), tp in sorted(tiles.items()):
            lon, lat = -180 + c * d, -90 + r * d
            box = (lon, lon + d, lat, lat + d)
            packed = [pr for pr in ([pk for pk in (pack_ring(densify(ring, box), q) for ring in poly) if pk] for poly in tp) if pr]
            if not packed:
                continue
            n_out += sum(len(rg) // 2 for pr in packed for rg in pr)
            key = f"{lon}_{lat}"
            body = json.dumps({"q": q, "p": packed}, separators=(",", ":"))
            h.update(f"{lv}/{key}:".encode() + body.encode())
            with open(os.path.join(out_dir, str(lv), key + ".json"), "w") as f:
                f.write(body)
            names.append(key)
            size += len(body)
        levels.append({"lv": lv, "d": d, "tol": tol, "t": names})
        notes.append(f"level {lv}: {len(names)} tiles, {size / 1024:.0f} KB, {n_in} -> {n_out} points")
    with open(os.path.join(out_dir, "index.json"), "w") as f:
        json.dump({"v": 1, "id": h.hexdigest()[:10], "levels": levels, "world": "world1.json"}, f, separators=(",", ":"))
    return "land " + "; ".join(notes)


def main():
    out, cache = sys.argv[1], sys.argv[2] if len(sys.argv) > 2 else None
    os.makedirs(out, exist_ok=True)
    names = list(LINES) + ["regions", "water", "cities"]
    if cache and all(os.path.exists(os.path.join(cache, n + ".json")) for n in names) and os.path.exists(os.path.join(cache, "land", "index.json")):
        for n in names:
            shutil.copy(os.path.join(cache, n + ".json"), os.path.join(out, n + ".json"))
        shutil.copytree(os.path.join(cache, "land"), os.path.join(out, "land"), dirs_exist_ok=True)
        note = "from the cache"
    else:
        notes = []
        for n in names:
            try:
                d, what = build_lines(*LINES[n]) if n in LINES else {"regions": build_regions, "water": build_water, "cities": build_cities}[n]()
            except Exception as e:
                log(f"{n}: failed: {e}")
                notes.append(f"{n} failed")
                continue
            for dst in [out] + ([cache] if cache else []):
                os.makedirs(dst, exist_ok=True)
                with open(os.path.join(dst, n + ".json"), "w") as f:
                    json.dump(d, f, separators=(",", ":"), ensure_ascii=False)
            notes.append(f"{n}: {what}")
        try:
            notes.append(build_land(os.path.join(out, "land")))
            if cache:
                shutil.copytree(os.path.join(out, "land"), os.path.join(cache, "land"), dirs_exist_ok=True)
        except Exception as e:
            log(f"land: failed: {e}")
            notes.append("land failed")
        note = "; ".join(notes)
    sizes = ", ".join(f"{n} {os.path.getsize(os.path.join(out, n + '.json')) / 1024:.0f} KB"
                      for n in names if os.path.exists(os.path.join(out, n + ".json")))
    print(f"::notice title=Map overlays::{sizes} ({note})")


if __name__ == "__main__":
    main()
