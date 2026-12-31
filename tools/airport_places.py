"""What is on the ground round each airport, for the Airports sheet's map: motorways and main roads, rivers, lakes,
built-up areas, towns, peaks and islands. Run by hand, as it reads about 250 GB (20 minutes) and the ground rarely changes:

    python tools/airport_places.py read WORK      (needs numpy, pyarrow and shapely; about 2 GB of disk at the end)
    python tools/airport_places.py write WORK site/places [HKG,NRT]

Source: Overture Maps' monthly release on AWS, which for all of this is OpenStreetMap (ODbL 1.0, and so is the result;
the map shows the credit), and ESA WorldCover for the built-up areas (CC BY 4.0). Airports as in tools/airport_terrain.py.

site/places/<code>.gz is gzipped JSON. Places are in steps of q metres east and north of the airport's middle (rwgeo's
origin); a line is its first place, then steps from one place to the next:
  r [[class, x, y, dx, dy, ...]]            roads: 0 motorway, 1 trunk, 2 primary (only where the others are few)
  w [[name, x, y, ring, hole, ...]]         lakes, reservoirs and wide rivers, with where the name goes
  v [[name, x, y, dx, dy, ...]]             the longest rivers; the name once
  u [[ring, hole, ...]]                     built-up areas
  t [[name, people, x, y]]   p [[name, feet, x, y]]   i [[name, km2, x, y]]        towns, peaks, islands
Names are in English where the map has one, else the local name if it is in Latin letters, else left out.
"""
import collections
import concurrent.futures as cf
import gc
import gzip
import http.client
import json
import math
import os
import pickle
import re
import sys
import time
import urllib.parse
import urllib.request
from multiprocessing import Pool

import numpy as np

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import airport_terrain  # noqa: E402

BUCKET = "https://overturemaps-us-west-2.s3.amazonaws.com/"
REACH, Q = 90000, 40      # metres each way from the airport; the step places are rounded to
KINDS = {"towns": "theme=divisions/type=division/", "land": "theme=base/type=land/", "water": "theme=base/type=water/",
         "roads": "theme=transportation/type=segment/", "urban": "theme=base/type=land_cover/"}
COLUMNS = ["subtype", "class", "subclass", "names", "elevation", "population", "geometry"]
SIMPLER = {"roads": 0.0005, "urban": 0.0012, "land": 0.0004, "water": 0.0004}      # degrees


# ---------- read: the world's files, keeping only what an airport's map could show

def ask(url, start=None, end=None):
    head = {} if start is None else {"Range": f"bytes={start}-{end - 1}"}
    for i in range(5):
        try:
            with urllib.request.urlopen(urllib.request.Request(url, headers=head), timeout=120) as r:
                b = r.read()
            if start is None or len(b) == end - start:
                return b
        except (OSError, http.client.HTTPException):     # refused, or cut off part way
            if i == 4:
                raise
        time.sleep(1 + i)
    raise OSError("cut off: " + url)


def newest():
    return sorted(re.findall(r"<Prefix>release/(\d[^/]+)/</Prefix>", ask(BUCKET + "?list-type=2&prefix=release/&delimiter=/").decode()))[-1]


def files(release, kind):
    out, more = [], ""
    while True:
        t = ask(BUCKET + "?list-type=2&prefix=" + urllib.parse.quote(f"release/{release}/{KINDS[kind]}") + more).decode()
        out += [(k, int(n)) for k, n in re.findall(r"<Key>(.*?)</Key>.*?<Size>(\d+)</Size>", t) if k.endswith(".parquet")]
        nxt = re.search(r"<NextContinuationToken>(.*?)<", t)
        if not nxt:
            return out
        more = "&continuation-token=" + urllib.parse.quote(nxt[1], safe="")


def near_airports():
    """A function: which boxes (xmin, ymin, xmax, ymax in degrees) touch a quarter-degree square near an airport."""
    grid = np.zeros((720, 1440), bool)
    for lat, lon in airport_terrain.airports().values():
        dy, dx = 92000 / 110574, min(179, 92000 / (math.cos(math.radians(lat)) * 111320))
        for i in range(int((lat - dy + 90) * 4), int((lat + dy + 90) * 4) + 1):
            for j in range(math.floor((lon - dx + 180) * 4), math.floor((lon + dx + 180) * 4) + 1):
                grid[min(719, max(0, i)), j % 1440] = True
    c = np.pad(np.cumsum(np.cumsum(grid, 0), 1), ((1, 0), (1, 0)))

    def near(b):
        y0, y1, x0, x1 = (np.clip(((b[k] + o) * 4).astype(int), 0, n) for k, o, n in ((1, 90, 719), (3, 90, 719), (0, 180, 1439), (2, 180, 1439)))
        return c[y1 + 1, x1 + 1] - c[y0, x1 + 1] - c[y1 + 1, x0] + c[y0, x0] > 0
    return near


def wanted(kind, t, near):
    import pyarrow as pa
    import pyarrow.compute as pc

    def words(k):
        return pc.fill_null(t[k].cast(pa.string()), "").to_numpy(zero_copy_only=False) if k in t.column_names else np.full(len(t), "")
    sub, cls, box = words("subtype"), words("class"), t["bbox"].combine_chunks()
    b = [box.field(k).to_numpy(zero_copy_only=False).astype("f8") for k in ("xmin", "ymin", "xmax", "ymax")]
    km2 = (b[2] - b[0]) * np.cos(np.radians(b[1])) * 111 * (b[3] - b[1]) * 111       # of the box round it
    if kind == "roads":
        k = (sub == "road") & np.isin(cls, ("motorway", "trunk", "primary"))
    elif kind == "water":
        k = np.where(cls == "river", km2 > 0.02, np.isin(sub, ("lake", "reservoir", "river", "water", "canal")) & (km2 > 0.6))
    elif kind == "land":
        k = np.isin(cls, ("peak", "volcano")) | ((cls == "island") & (km2 > 25))
    elif kind == "urban":                 # the finer of its two sets
        k = (sub == "urban") & (km2 > 0.3) & np.array([(x or {}).get("min_zoom") == 8 for x in t["cartography"].to_pylist()], bool)
    else:
        k = (sub == "locality") & np.isin(cls, ("city", "town"))
    return k & near(b)


def label(n):
    common = dict((n or {}).get("common") or [])
    for x in (common.get("en"), (n or {}).get("primary"), common.get("ja-Latn"), common.get("zh-Latn-pinyin")):
        if x and all(ord(c) < 0x250 or c in "’‘–" for c in x):
            return re.sub(r" \(.*?\)$", "", x)
    return ""


NEAR = None


def read_file(a):
    global NEAR
    import pyarrow as pa
    import pyarrow.parquet as pq
    import shapely
    kind, key, size, tmp = a
    NEAR = NEAR or near_airports()
    path, out = os.path.join(tmp, os.path.basename(key)), []
    fd = os.open(path, os.O_RDWR | os.O_CREAT | os.O_TRUNC)
    try:
        with cf.ThreadPoolExecutor(6) as ex:
            list(ex.map(lambda o: os.pwrite(fd, ask(BUCKET + key, o, min(size, o + (32 << 20))), o), range(0, size, 32 << 20)))
        f = pq.ParquetFile(path, memory_map=True)
        have = f.schema_arrow.names
        for i in range(f.metadata.num_row_groups):
            ix = np.nonzero(wanted(kind, f.read_row_group(i, columns=[c for c in ("subtype", "class", "bbox", "cartography") if c in have]), NEAR))[0]
            if not len(ix):
                continue
            t = f.read_row_group(i, columns=[c for c in COLUMNS if c in have]).take(pa.array(ix))
            col = {c: t[c].to_pylist() if c in have else [None] * len(t) for c in COLUMNS[:-1]}
            g = shapely.from_wkb(t["geometry"].to_numpy(zero_copy_only=False))
            if kind in SIMPLER:
                g = shapely.simplify(g, SIMPLER[kind], preserve_topology=False)
            out += [(col["subtype"][j], col["class"][j], label(col["names"][j]), col["elevation"][j] or col["population"][j], shapely.to_wkb(g[j]))
                    for j in range(len(g)) if col["subclass"][j] != "link" and not g[j].is_empty]
    finally:
        os.close(fd)
        os.remove(path)
    return out


def read(work):
    os.makedirs(work, exist_ok=True)
    release = newest()
    print("release", release, flush=True)
    for kind in KINDS:
        rows, t = [], time.time()
        with Pool(6) as pool:
            for r in pool.imap_unordered(read_file, [(kind, k, n, work) for k, n in files(release, kind)]):
                rows += r
        with open(os.path.join(work, kind + ".pkl"), "wb") as f:
            pickle.dump(rows, f)
        print(f"{kind}: {len(rows)} kept, {time.time() - t:.0f} s", flush=True)


# ---------- write: a square cut out round each airport

def parts(g, kind):
    import shapely
    return [p for p in shapely.get_parts(g) if p.geom_type == kind]


def pack(points):
    """A line in steps of Q metres: the first place, then the way to each next one. None if it is too short to see."""
    a = np.round(np.asarray(points) / Q).astype(int)
    a = a[np.r_[True, (np.diff(a, axis=0) != 0).any(1)]]
    return np.r_[a[:1], np.diff(a, axis=0)].ravel().tolist() if len(a) > 1 else None


def one_line(lines, gap=130, step=200):
    """Roads as one line instead of one for each side: pieces beside a line already kept are left out. lines: [(line, class)], best first."""
    import shapely
    from shapely.ops import substring
    seen, out = collections.defaultdict(list), []
    for n, (line, cls) in enumerate(lines):
        m = max(2, int(line.length / step) + 1)
        d = np.linspace(0, line.length, m)
        at = shapely.get_coordinates(shapely.line_interpolate_point(line, d))
        keep = []
        for x, y in at:
            i, j = int(x // gap), int(y // gap)
            keep.append(not any(q[2] != n and (q[0] - x) ** 2 + (q[1] - y) ** 2 < gap * gap
                                for a in (-1, 0, 1) for b in (-1, 0, 1) for q in seen.get((i + a, j + b), ())))
        keep = [keep[k] or (0 < k < m - 1 and keep[k - 1] and keep[k + 1]) for k in range(m)]
        start = None
        for k in range(m + 1):
            if k < m and keep[k]:
                start = max(0, k - 1) if start is None else start
                seen[int(at[k][0] // gap), int(at[k][1] // gap)].append((*at[k], n))
            elif start is not None:
                if d[min(k, m - 1)] - d[start] > 300:
                    out.append((substring(line, d[start], d[min(k, m - 1)]), cls))
                start = None
    return out


def merged(shapes):
    from shapely.ops import linemerge
    lines = [p for g in shapes for p in parts(g, "LineString")]
    return sorted(parts(linemerge(lines), "LineString"), key=lambda q: -q.length) if lines else []


def spread_out(places, apart, most):
    """The highest-ranked places, none within apart metres of a better one or of the same name. [(rank, name, x, y)]"""
    out = []
    for r, name, x, y in sorted(places, key=lambda q: -q[0]):
        if max(abs(x), abs(y)) < REACH and all((x - q[2]) ** 2 + (y - q[3]) ** 2 > apart * apart and name != q[1] for q in out):
            out.append((r, name, x, y))
            if len(out) == most:
                break
    return out


def number(x):
    try:
        return float(x)
    except (TypeError, ValueError):
        return None


def build(o, world):
    import shapely
    kx, ky = math.cos(math.radians(o[0])) * 111320, 110574
    area = shapely.box(o[1] - REACH / kx, o[0] - REACH / ky, o[1] + REACH / kx, o[0] + REACH / ky)
    def step(v):
        return round(v / Q)

    def here(kind):
        rows, shapes, tree = world[kind]
        for i in tree.query(area, predicate="intersects"):
            g = shapes[i] if shapes[i].geom_type == "Point" else shapely.clip_by_rect(shapes[i], *area.bounds)
            yield rows[i], shapely.transform(g, lambda c: (c - [o[1], o[0]]) * [kx, ky])

    def rings(p, holes):
        q = [pack(p.exterior.coords)] + [pack(h.coords) for h in p.interiors if shapely.Polygon(h).area > holes]
        return [r for r in q if r] if q[0] else None
    out = {"q": Q}

    by = collections.defaultdict(list)
    for r, g in here("roads"):
        by[r[1]].append(g)
    roads = [(line, i) for i, c in enumerate(("motorway", "trunk")) for line in merged(by[c])]
    if sum(line.length for line, _ in roads) < 500e3:
        roads += [(line, 2) for line in merged(by["primary"])]
    lines = [(c, pack(shapely.get_coordinates(shapely.simplify(line, 100)))) for line, c in one_line(roads)]
    out["r"] = [[c, *p] for c, p in lines if p]

    lakes, rivers = [], collections.defaultdict(list)
    for r, g in here("water"):
        if g.geom_type in ("Polygon", "MultiPolygon"):
            lakes += [(p.area, r[2] if r[0] in ("lake", "reservoir", "water") else "", p) for p in parts(g, "Polygon") if p.area > 4e5]
        elif r[1] == "river" and r[2]:
            rivers[r[2]] += parts(g, "LineString")
    out["w"] = []
    for size, name, p in sorted(lakes, key=lambda w: -w[0])[:90]:
        p = shapely.simplify(p, 90)
        q = rings(p, 4e5) if p.geom_type == "Polygon" and not p.is_empty else None
        if q:
            c = p.representative_point()
            out["w"].append([name if size > 8e6 else "", step(c.x), step(c.y), *q])
    out["v"] = []
    for length, name in sorted(((sum(line.length for line in v), n) for n, v in rivers.items()), reverse=True)[:14]:
        for i, line in enumerate(merged(rivers[name]) if length > 35e3 else []):
            p = pack(shapely.get_coordinates(shapely.simplify(line, 120))) if line.length > 1500 else None
            if p:
                out["v"].append([name if i == 0 else "", *p])

    town = [p for _, g in here("urban") for p in parts(g, "Polygon") if p.area > 1.5e5]
    out["u"] = []
    if town:                               # joined up where they nearly touch
        whole = shapely.union_all(shapely.buffer(shapely.simplify(town, 60), 180, quad_segs=1)).buffer(-180, quad_segs=1)
        big = sorted((p for p in parts(shapely.simplify(whole, 260), "Polygon") if p.area > 4e6), key=lambda p: -p.area)
        out["u"] = [q for q in (rings(p, 1e7) for p in big[:80]) if q]

    people = [(number(r[3]) or (3e4 if r[1] == "city" else 3e3), r[2], g.x, g.y) for r, g in here("towns") if r[2]]
    out["t"] = [[n, round(v), step(x), step(y)] for v, n, x, y in spread_out(people, 3500, 70)]
    land = list(here("land"))
    peaks = [(number(r[3]), r[2], g.x, g.y) for r, g in land if g.geom_type == "Point" and r[2] and 250 < (number(r[3]) or 0) < 8900]
    out["p"] = [[n, round(v * 3.28084), step(x), step(y)] for v, n, x, y in spread_out(peaks, 9000, 24)]
    isles = sorted(((g.area, r[2], g.representative_point()) for r, g in land if r[1] == "island" and r[2] and 1.5e7 < g.area < 8e9), key=lambda q: -q[0])
    out["i"] = [[n, round(a / 1e6), step(c.x), step(c.y)] for a, n, c in isles[:14]]
    return out


WORLD, AIRPORTS = {}, {}


def write_one(a):
    code, folder = a
    b = gzip.compress(json.dumps(build(AIRPORTS[code], WORLD), ensure_ascii=False, separators=(",", ":")).encode(), 9, mtime=0)
    with open(os.path.join(folder, code + ".gz"), "wb") as f:
        f.write(b)
    return len(b)


def write(work, folder, only=None):
    import numpy as np
    import shapely
    os.makedirs(folder, exist_ok=True)
    AIRPORTS.update({c: o for c, o in airport_terrain.airports().items() if not only or c in only})
    for kind in KINDS:
        with open(os.path.join(work, kind + ".pkl"), "rb") as f:
            rows = pickle.load(f)
        rows.reverse()
        kept, shapes = [], []              # only what is near these airports, a part at a time: all of it takes 7 GB
        while rows:
            some = [rows.pop() for _ in range(min(200000, len(rows)))]
            g = shapely.from_wkb([r[4] for r in some])
            b = shapely.bounds(g)
            on = np.zeros(len(some), bool)
            for lat, lon in AIRPORTS.values():
                dy, dx = 92000 / 110574, min(179, 92000 / (math.cos(math.radians(lat)) * 111320))
                on |= (b[:, 1] < lat + dy) & (b[:, 3] > lat - dy) & ((b[:, 0] < lon + dx) & (b[:, 2] > lon - dx) | (abs(lon) + dx > 180) & (np.minimum(abs(b[:, 0]), abs(b[:, 2])) > 360 - abs(lon) - dx))
            kept += [r[:4] for r, k in zip(some, on) if k]
            shapes.append(g[on])
        shapes = np.concatenate(shapes)
        WORLD[kind] = kept, shapes, shapely.STRtree(shapes)
    gc.disable()                           # the workers share all this: don't touch it
    gc.freeze()
    with Pool(4) as pool:
        sizes = pool.map(write_one, [(c, folder) for c in AIRPORTS], chunksize=2)
    print(f"{len(sizes)} airports, {sum(sizes) / 1e6:.1f} MB")


if __name__ == "__main__":
    if sys.argv[1] == "read":
        read(sys.argv[2])
    else:
        write(sys.argv[2], sys.argv[3], sys.argv[4].split(",") if len(sys.argv) > 4 else None)
