"""Streets, railways and larger buildings round each airport, for the Airports sheet's map zoomed in, so that the detail doesn't stop at
the airport's fence. Run by hand, as it reads some 100 GB and streets rarely change:

    python tools/airport_streets.py read WORK      (needs numpy, pyarrow and shapely; a new WORK folder each time)
    python tools/airport_streets.py write WORK site/streets [HKG,NRT]

Source: OpenStreetMap (ODbL 1.0, and so is the result; the map shows the credit), from Overture Maps' monthly release; buildings that
Overture has from anyone else are left out, so OpenStreetMap is the only credit needed. Airports as in tools/airport_terrain.py.

site/streets/<code>.gz is gzipped JSON, REACH metres each way. Places are in steps of q metres east and north of the airport's middle
(rwgeo's origin); a line is its first place, then steps from one place to the next:
  s [[class, x, y, dx, dy, ...]]        streets: 0 motorway and trunk, 1 primary and secondary, 2 tertiary, 3 the rest
  l [[x, y, dx, dy, ...]]               railways
  b [[x, y, dx, dy, ...]]               outlines of buildings of BIG square metres or more
Left out: service roads, footpaths, stubs of small streets and whatever runs in a tunnel. An airport without any streets has no file.
"""
import glob
import gzip
import json
import math
import os
import pickle
import sys
import time
from multiprocessing import Pool

import numpy as np

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import airport_layout as layout  # noqa: E402
import airport_places as places  # noqa: E402
import airport_terrain  # noqa: E402

REACH, Q, BIG = 7500, 4, 800               # metres each way from the airport; the step places are rounded to; square metres
KIND = {"motorway": 0, "trunk": 0, "primary": 1, "secondary": 1, "tertiary": 2, "residential": 3, "living_street": 3, "unclassified": 3}
RAILS = {"standard_gauge", "narrow_gauge", "broad_gauge", "light_rail", "monorail", "unknown"}
SPOTS, WORK = {}, ""


def start(work, only=()):
    global SPOTS, WORK
    WORK, n = work, 110574
    SPOTS = {c: (la, lo, math.cos(math.radians(la)) * 111320, n) for c, (la, lo) in airport_terrain.airports().items() if not only or c in only}
    layout.AT = np.array([(la, lo, REACH / kx, REACH / ky) for la, lo, kx, ky in SPOTS.values()])


def above(g, flags):
    """A line without its parts in a tunnel. flags: [{values, between}]"""
    from shapely.ops import substring
    under = sorted((f["between"] or [0, 1]) for f in flags or [] if "is_tunnel" in (f["values"] or []))
    out, at = [], 0
    for a, b in under + [[1, 1]]:
        if a > at:
            out.append(substring(g, at, a, normalized=True) if under else g)
        at = max(at, b)
    return out


def read_file(a):
    """One file's streets or buildings, kept in WORK as an airport's own pieces in metres."""
    import pyarrow as pa
    import pyarrow.parquet as pq
    import shapely
    roads, key, size = a
    f, kept = pq.ParquetFile(layout.Remote(key, size), pre_buffer=True), {}
    for g in layout.groups(f):
        t = f.read_row_group(g, columns=["bbox"] + (["subtype", "class"] if roads else ["sources.list.element.dataset"]))
        b = t["bbox"].combine_chunks()
        x0, y0, x1, y1 = (b.field(k).to_numpy(zero_copy_only=False).astype("f8") for k in ("xmin", "ymin", "xmax", "ymax"))
        if roads:
            sub, cls = (np.array(t[k].cast(pa.string()).to_pylist(), object) for k in ("subtype", "class"))
            good = ((sub == "road") & np.isin(cls.astype(str), list(KIND))) | ((sub == "rail") & np.isin(cls.astype(str), list(RAILS)))
        else:
            s = t["sources"].combine_chunks()
            good = (x1 - x0) * np.cos(np.radians(y0)) * 111320 * (y1 - y0) * 110574 > BIG
            good &= np.array(s.values.field("dataset").take(s.offsets[:-1]).to_pylist(), object) == "OpenStreetMap"      # the first source is the shape's
        near = {c: n for c, (la, lo, kx, ky) in SPOTS.items()
                if len(n := np.nonzero(good & (x0 < lo + REACH / kx) & (x1 > lo - REACH / kx) & (y0 < la + REACH / ky) & (y1 > la - REACH / ky))[0])}
        if not near:
            continue
        ix = np.unique(np.concatenate(list(near.values())))
        t = f.read_row_group(g, columns=["geometry"] + (["road_flags", "rail_flags"] if roads else [])).take(pa.array(ix))
        geo = shapely.from_wkb(t["geometry"].to_numpy(zero_copy_only=False))
        flags = [x or y for x, y in zip(t["road_flags"].to_pylist(), t["rail_flags"].to_pylist())] if roads else None
        for c, n in near.items():
            la, lo, kx, ky = SPOTS[c]
            at = np.searchsorted(ix, n)
            m = shapely.transform(geo[at], lambda p: (p - [lo, la]) * [kx, ky])
            if roads:
                kept.setdefault(c, []).extend((KIND.get(cls[i], 3) if sub[i] == "road" else 4, shapely.to_wkb(p)) for i, j, q in zip(n, at, m) for p in above(q, flags[j]))
            else:
                m = shapely.simplify(m[shapely.area(m) >= BIG], Q)
                kept.setdefault(c, []).extend((5, w) for w in shapely.to_wkb(m))
    for c, rows in kept.items():
        with open(os.path.join(WORK, f"{c}.{os.getpid()}.pkl"), "ab") as out:
            pickle.dump(rows, out)
    return sum(map(len, kept.values()))


def read(work, only=()):
    os.makedirs(work, exist_ok=True)
    places.KINDS.update(buildings="theme=buildings/type=building/")
    release, t = places.newest(), time.time()
    todo = [(k == "roads", *f) for k in ("roads", "buildings") for f in places.files(release, k)]
    n = 0
    with Pool(32, start, (work, only)) as pool:            # many small pieces, mostly waiting
        for i, m in enumerate(pool.imap_unordered(read_file, todo), 1):
            n += m
            if i % 50 == 0 or i == len(todo):
                print(f"{i} of {len(todo)} files, {n} kept, {time.time() - t:.0f} s", flush=True)


def steps(points):
    a = np.round(np.asarray(points) / Q).astype(int)
    a = a[np.r_[True, (np.diff(a, axis=0) != 0).any(1)]]
    return np.r_[a[:1], np.diff(a, axis=0)].ravel().tolist() if len(a) > 1 else None


def write_one(a):
    import shapely
    work, to, code = a
    rows, box = [], shapely.box(-REACH, -REACH, REACH, REACH)
    for p in glob.glob(os.path.join(glob.escape(work), code + ".*.pkl")):
        with open(p, "rb") as f:
            while True:
                try:
                    rows += pickle.load(f)
                except EOFError:
                    break
    kind, geo = np.array([r[0] for r in rows]), shapely.from_wkb([r[1] for r in rows])
    out = {"q": Q, "s": [], "l": [], "b": []}
    for k in range(5):
        g = geo[kind == k]
        if not len(g):
            continue
        m = shapely.simplify(shapely.line_merge(shapely.union_all(shapely.intersection(g, box))), 6, preserve_topology=False)
        for p in shapely.get_parts(m):
            if p.geom_type == "LineString" and p.length > (40, 40, 40, 90, 200)[k] and (z := steps(p.coords)):
                (out["l"] if k == 4 else out["s"]).append(z if k == 4 else [k, *z])
    g = geo[kind == 5]
    g = g[shapely.area(g) >= BIG]
    for p in shapely.get_parts(g[shapely.intersects(g, box)]):
        z = steps(p.exterior.coords[:-1]) if p.geom_type == "Polygon" and not p.is_empty else None
        if z and len(z) > 5 and max(map(abs, p.bounds)) < REACH + 3000:        # not one drawn right across the country
            out["b"].append(z)
    if not out["s"]:
        return code, 0
    b = gzip.compress(json.dumps(out, separators=(",", ":")).encode(), 9, mtime=0)
    with open(os.path.join(to, code + ".gz"), "wb") as f:
        f.write(b)
    return code, len(b)


def write(work, to, only=()):
    os.makedirs(to, exist_ok=True)
    codes = sorted({os.path.basename(p).split(".")[0] for p in glob.glob(os.path.join(glob.escape(work), "*.pkl"))})
    with Pool(4) as pool:
        size = dict(pool.imap_unordered(write_one, [(work, to, c) for c in codes if not only or c in only]))
    top = sorted(size.items(), key=lambda q: -q[1])[:5]
    print(f"{sum(map(bool, size.values()))} airports, {sum(size.values()) / 1e6:.1f} MB, largest {top}")


if __name__ == "__main__":
    pick = set(sys.argv[-1].split(",")) if len(sys.argv) > (3 if sys.argv[1] == "read" else 4) else ()
    read(sys.argv[2], pick) if sys.argv[1] == "read" else write(sys.argv[2], sys.argv[3], pick)
