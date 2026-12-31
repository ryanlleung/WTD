"""The ground round each airport for the Airports sheet's map, at the detail of a view about 5 to 50 km wide: sea, lakes, rivers, roads,
railways, built-up areas and the names of districts. It stands between tools/airport_places.py (90 km each way, coarser) and
tools/airport_streets.py (small streets and buildings, 7.5 km). Run by hand, as it reads some 250 GB and the ground rarely changes:

    python tools/airport_ground.py read WORK      (needs numpy, pyarrow and shapely; a new WORK folder each time)
    python tools/airport_ground.py write WORK site [HKG,NRT]

site/ground/<code>.gz is gzipped JSON, REACH metres each way. Places are in steps of q metres east and north of the airport's middle
(rwgeo's origin); a line or ring is its first place, then steps from one place to the next:
  s [[ring, hole, ...]]                 sea              w [[ring, hole, ...]]      lakes and wide rivers
  v [[x, y, dx, dy, ...]]               rivers           u [[ring, hole, ...]]      built-up areas
  r [[class, x, y, dx, dy, ...]]        roads: 0 motorway and trunk, 1 primary, 2 secondary, 3 tertiary, 4 the ramps between them; 3 and 4 as far as SMALL
  l [[x, y, dx, dy, ...]]               railways
  n [[name, rank, x, y]]                towns, villages and districts, the most important first
site/places/<code>.gz gets the sea (s) and the built-up areas (u) in its own steps, so that nothing changes its shape where this file ends.

Source: OpenStreetMap (ODbL 1.0, and so is the result; the map shows the credit) and ESA WorldCover for the built-up areas (CC BY 4.0),
both from Overture Maps' monthly release. Airports as in tools/airport_terrain.py.
"""
import glob
import gzip
import json
import math
import os
import pickle
import re
import sys
import time
from multiprocessing import Pool

import numpy as np

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import airport_layout as layout  # noqa: E402
import airport_places as places  # noqa: E402
import airport_terrain  # noqa: E402

REACH, FAR, Q = 25000, places.REACH, 5     # metres each way: this file's, and the sea's in the coarser file; the step places are rounded to
ROADS = {"motorway": 0, "trunk": 0, "primary": 1, "secondary": 2, "tertiary": 3}
LINK, RAIL, SEA, SEAFAR, LAKE, RIVER, TOWN, NAME, TOWNFAR = 4, 5, 6, 7, 8, 9, 10, 11, 12       # kinds of rows; 0 to 3 are roads
SPOTS, WORK = {}, ""


def start(work):
    global SPOTS, WORK
    WORK = work
    SPOTS = {c: (la, lo, math.cos(math.radians(la)) * 111320, 110574) for c, (la, lo) in airport_terrain.airports().items()}


def above(g, flags, short=350):
    """A line without its long stretches in a tunnel; an underpass stays, or the road would be in pieces."""
    from shapely.ops import substring
    under = sorted(((f["between"] or [0, 1]) for f in flags or [] if "is_tunnel" in (f["values"] or [])))
    under, m = [u for u in under if (u[1] - u[0]) * g.length * 1e5 > short], 0
    out = []
    for a, b in under + [[1, 1]]:
        if a > m:
            out.append(substring(g, m, a, normalized=True) if under else g)
        m = max(m, b)
    return out


def read_file(a):
    import pyarrow as pa
    import pyarrow.parquet as pq
    import shapely
    kind, key, size = a
    reach = FAR if kind in ("water", "urban") else REACH
    layout.AT = np.array([(la, lo, reach / kx, reach / ky) for la, lo, kx, ky in SPOTS.values()])
    f, kept = pq.ParquetFile(layout.Remote(key, size), pre_buffer=True), {}
    have = f.schema_arrow.names
    for g in layout.groups(f):
        t = f.read_row_group(g, columns=["bbox"] + [c for c in ("subtype", "class", "subclass", "cartography") if c in have and (c != "cartography" or kind == "urban")])
        b = t["bbox"].combine_chunks()
        x0, y0, x1, y1 = (b.field(k).to_numpy(zero_copy_only=False).astype("f8") for k in ("xmin", "ymin", "xmax", "ymax"))
        sub, cls, low = (np.array(t[k].cast(pa.string()).to_pylist() if k in have else [""] * len(t), object).astype(str) for k in ("subtype", "class", "subclass"))
        km2 = (x1 - x0) * np.cos(np.radians(y0)) * 111 * (y1 - y0) * 111
        if kind == "roads":
            what = np.select([(sub == "road") & np.isin(cls, list(ROADS)), (sub == "rail") & np.isin(cls, ["standard_gauge", "narrow_gauge", "broad_gauge"])], [np.array([ROADS.get(c, 0) for c in cls]), RAIL], -1)
            what[(what >= 0) & (what < 4) & (low == "link")] = LINK
        elif kind == "water":
            what = np.select([sub == "ocean", (cls == "river") | ((cls == "canal") & (km2 > 0.05)), np.isin(sub, ("lake", "reservoir", "river", "water", "canal", "pond")) & (km2 > 0.02)], [SEA, RIVER, LAKE], -1)
        elif kind == "urban":
            what = np.where((sub == "urban") & np.array([(x or {}).get("min_zoom") == 8 for x in t["cartography"].to_pylist()], bool), TOWN, -1)
        else:
            what = np.where(np.isin(sub, ("locality", "macrohood", "neighborhood", "borough")), NAME, -1)
        near = {}
        for c, (la, lo, kx, ky) in SPOTS.items():
            for r in ((REACH, FAR) if kind in ("water", "urban") else (REACH,)):
                n = np.nonzero((what >= 0) & ((r == REACH) | (what == SEA) | ((what == TOWN) & (km2 > 0.1))) & (x0 < lo + r / kx) & (x1 > lo - r / kx) & (y0 < la + r / ky) & (y1 > la - r / ky))[0]
                if len(n):
                    near[c, r] = n
        if not near:
            continue
        ix = np.unique(np.concatenate(list(near.values())))
        t = f.read_row_group(g, columns=["geometry"] + (["road_flags", "rail_flags"] if kind == "roads" else ["names", "population"] if kind == "towns" else [])).take(pa.array(ix))
        geo = shapely.from_wkb(t["geometry"].to_numpy(zero_copy_only=False))
        flags = [x or y for x, y in zip(t["road_flags"].to_pylist(), t["rail_flags"].to_pylist())] if kind == "roads" else None
        names = [places.label(n) for n in t["names"].to_pylist()] if kind == "towns" else None
        people = t["population"].to_pylist() if kind == "towns" else None
        for (c, r), n in near.items():
            la, lo, kx, ky = SPOTS[c]
            at = np.searchsorted(ix, n)
            rows = kept.setdefault(c, [])
            if kind == "towns":
                rows += [(NAME, names[j], sub[i], cls[i], people[j], (geo[j].x - lo) * kx, (geo[j].y - la) * ky) for i, j in zip(n, at) if names[j]]
                continue
            pick, w = geo[at], what[n]
            if kind == "roads":
                far = np.maximum(np.maximum(lo - r / kx - x1[n], x0[n] - lo - r / kx), 0) == 0
                m = [(int(k), p) for k, q, j, ok in zip(w, pick, at, far) if ok for p in above(q, flags[j])]
                w, pick = np.array([k for k, _ in m]), np.array([p for _, p in m], object)
            m = shapely.clip_by_rect(pick, lo - r / kx, la - r / ky, lo + r / kx, la + r / ky)
            m = shapely.transform(m, lambda p: (p - [lo, la]) * [kx, ky])
            m = shapely.simplify(m, 60 if r == FAR else 20 if kind == "urban" else 5, preserve_topology=True)
            rows += [((SEAFAR if k == SEA else TOWNFAR) if r == FAR else int(k), shapely.to_wkb(q)) for k, q in zip(w, m) if not q.is_empty]
    for c, rows in kept.items():
        if rows:
            with open(os.path.join(WORK, f"{c}.{os.getpid()}.pkl"), "ab") as out:
                pickle.dump(rows, out)
    return sum(map(len, kept.values()))


def read(work):
    os.makedirs(work, exist_ok=True)
    release, t, n = places.newest(), time.time(), 0
    todo = [(k, *f) for k in ("towns", "water", "roads", "urban") for f in places.files(release, k)]
    with Pool(28, start, (work,)) as pool:                 # many small pieces, mostly waiting
        for i, m in enumerate(pool.imap_unordered(read_file, todo), 1):
            n += m
            if i % 20 == 0 or i == len(todo):
                print(f"{i} of {len(todo)} files, {n} kept, {time.time() - t:.0f} s", flush=True)


# ---------- write

SMALL, INNER = 14000, 9000                 # small roads up to here; everything finer within INNER
RANK = {"megacity": 6, "city": 5, "town": 4, "borough": 3.5, "macrohood": 3, "village": 2.5, "neighborhood": 2, "hamlet": 1}

NOT = re.compile(r"\d|airport|chome", re.I)            # numbered blocks say little


def pack(points, q):
    a = np.round(np.asarray(points) / q).astype(int)
    a = a[np.r_[True, (np.diff(a, axis=0) != 0).any(1)]]
    return np.r_[a[:1], np.diff(a, axis=0)].ravel().tolist() if len(a) > 1 else None


def areas(shapes, tol, least, q):
    """Shapes made one, simplified, without specks: [[ring, hole, ...]]"""
    import shapely
    out = []
    if not len(shapes):
        return out
    whole = shapely.simplify(shapely.union_all(shapely.make_valid(shapes)), tol)
    for p in sorted((p for p in shapely.get_parts(whole) if p.geom_type == "Polygon" and p.area > least), key=lambda p: -p.area):
        rings = [pack(p.exterior.coords[:-1], q)] + [pack(h.coords[:-1], q) for h in p.interiors if shapely.Polygon(h).area > least]
        if rings[0] and len(rings[0]) > 5:
            out.append([r for r in rings if r and len(r) > 5])
    return out


def lines(shapes, reach, least, fine=7, coarse=18):
    """Lines joined end to end, finer near the airport"""
    import shapely
    out = []
    if not len(shapes):
        return out
    inner, box = shapely.box(-INNER, -INNER, INNER, INNER), shapely.box(-reach, -reach, reach, reach)
    whole = shapely.union_all(shapes)
    for area, tol in ((inner, fine), (box.difference(inner), coarse)):
        for p in shapely.get_parts(shapely.line_merge(shapely.intersection(whole, area))):
            if p.geom_type == "LineString" and p.length > least and (z := pack(shapely.simplify(p, tol, preserve_topology=False).coords, Q)):
                out.append(z)
    return out


def towns(shapes, near, tol, least, q):
    """Built-up areas, joined up where they nearly touch, and rounded"""
    import shapely
    if not len(shapes):
        return []
    whole = shapely.union_all(shapely.buffer(shapely.make_valid(shapely.simplify(shapes, near / 4)), near, quad_segs=1))
    for by in (-1.67 * near, 0.67 * near):
        whole = shapely.simplify(whole, near / 4).buffer(by, quad_segs=2)
    return areas(shapely.get_parts(whole), tol, least, q)


def far(to, code, sea, town):
    """The sea and the built-up areas in the coarser file, so that nothing changes its shape where this one ends"""
    at = os.path.join(to, "places", code + ".gz")
    if not os.path.exists(at):
        return
    with gzip.open(at) as f:
        j = json.loads(f.read())
    j["s"], j["u"] = areas(sea, 110, 3e5, j["q"]), towns(town, 150, 60, 1e6, j["q"])
    with open(at, "wb") as f:
        f.write(gzip.compress(json.dumps(j, ensure_ascii=False, separators=(",", ":")).encode(), 9, mtime=0))


def write_one(a):
    import shapely
    work, to, code = a
    rows = []
    for p in glob.glob(os.path.join(glob.escape(work), code + ".*.pkl")):
        with open(p, "rb") as f:
            while True:
                try:
                    rows += pickle.load(f)
                except EOFError:
                    break
    names, rows = [r for r in rows if r[0] == NAME], [r for r in rows if r[0] != NAME]
    kind, geo = np.array([r[0] for r in rows]), shapely.from_wkb([r[1] for r in rows])
    solid = np.isin(shapely.get_type_id(geo), (3, 6))
    out = {"q": Q, "s": areas(geo[(kind == SEA) & solid], 10, 5e3, Q), "w": areas(geo[(kind == LAKE) & solid | (kind == RIVER) & solid], 10, 1.5e4, Q)}
    out["v"] = lines(geo[(kind == RIVER) & ~solid], REACH, 1500)
    out["r"] = [[k, *z] for k in range(5) for z in lines(geo[kind == k], REACH if k < 3 else SMALL, 120 if k < 4 else 60)]
    out["l"] = lines(geo[kind == RAIL], REACH, 400)
    out["u"] = towns(geo[(kind == TOWN) & solid], 90, 18, 1.2e5, Q)
    path, j = os.path.join(to, "layout", code[:2] + ".gz"), None      # the airport's own ground, which isn't a district
    if os.path.exists(path):
        with gzip.open(path) as f:
            j = json.loads(f.read()).get(code)
    if j:
        own = shapely.union_all(shapely.make_valid([shapely.Polygon(np.cumsum(np.reshape(r[0], (-1, 2)), 0) * j["q"]) for r in j["b"] if len(r[0]) > 5]))
    else:
        own = shapely.Point(0, 0).buffer(800)
    out["n"] = []
    for name, rank, x, y in sorted(((n[1], RANK.get(n[3], RANK.get(n[2], 1.5)), n[5], n[6]) for n in names), key=lambda n: (-n[1], n[2] ** 2 + n[3] ** 2)):
        if max(abs(x), abs(y)) < REACH and all((x - o[2] * Q) ** 2 + (y - o[3] * Q) ** 2 > (4e6 if name == o[0] else 6.4e5) for o in out["n"]) and len(out["n"]) < 160:
            if rank >= 4 or not (NOT.search(name) or shapely.contains_xy(own, x, y)):
                out["n"].append([name, rank, round(x / Q), round(y / Q)])
    if not (out["r"] or out["s"] or out["u"]):
        return code, 0
    b = gzip.compress(json.dumps(out, ensure_ascii=False, separators=(",", ":")).encode(), 9, mtime=0)
    os.makedirs(os.path.join(to, "ground"), exist_ok=True)
    with open(os.path.join(to, "ground", code + ".gz"), "wb") as f:
        f.write(b)
    far(to, code, geo[(kind == SEAFAR) & solid], geo[(kind == TOWNFAR) & solid])
    return code, len(b)


def write(work, to, only=()):
    codes = sorted({os.path.basename(p).split(".")[0] for p in glob.glob(os.path.join(glob.escape(work), "*.pkl"))})
    with Pool(4) as pool:
        size = dict(pool.imap_unordered(write_one, [(work, to, c) for c in codes if not only or c in only]))
    top = sorted(size.items(), key=lambda q: -q[1])[:6]
    print(f"{sum(map(bool, size.values()))} airports, {sum(size.values()) / 1e6:.1f} MB, largest {top}")


if __name__ == "__main__":
    if sys.argv[1] == "read":
        read(sys.argv[2])
    else:
        write(sys.argv[2], sys.argv[3], set(sys.argv[4].split(",")) if len(sys.argv) > 4 else ())
