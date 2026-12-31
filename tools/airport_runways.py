"""Runways that OurAirports doesn't place (Recife, Salvador, Durban: some 500 airports with airline flights), from
OpenStreetMap, added to site/rwgeo.json. Run by hand after tools/airport_info.py, which writes the rest of that file:

    python tools/airport_runways.py read WORK      (about 1 min, 14 GB; needs numpy, pyarrow and shapely)
    python tools/airport_runways.py write WORK

Source: Overture Maps' monthly release on AWS, which for runways is OpenStreetMap (ODbL 1.0, and so are these runways:
"osm" in the file lists their airports). Their numbers come from OpenStreetMap, else from OurAirports, else from the
direction they lie in.
"""
import concurrent.futures as cf
import io
import json
import math
import os
import pickle
import re
import sys
from multiprocessing import Pool

import numpy as np

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import airport_info  # noqa: E402
import airport_places as places  # noqa: E402

SITE = os.path.join(HERE, "..", "site")
NEAR_M, OWN_M, LEAST_M, WIDE_FT = 6000, 2500, 900, 150       # how far from the airport's place; as in airport_info: 3,000 ft
REF = re.compile(r"^(0?[1-9]|[12]\d|3[0-6])([LRC]?)\s*[/\-]\s*(0?[1-9]|[12]\d|3[0-6])([LRC]?)$")
SHUT = {"disused", "abandoned", "disused:aeroway", "abandoned:aeroway", "razed", "demolished", "construction", "proposed"}


def read_file(a):
    import pyarrow as pa
    import pyarrow.compute as pc
    import pyarrow.parquet as pq
    key, size = a
    with cf.ThreadPoolExecutor(8) as ex:
        f = pq.ParquetFile(io.BytesIO(b"".join(ex.map(lambda o: places.ask(places.BUCKET + key, o, min(size, o + (32 << 20))), range(0, size, 32 << 20)))))
    out = []
    for g in range(f.metadata.num_row_groups):
        kind = f.read_row_group(g, columns=["class"])["class"].cast(pa.string())
        hit = np.nonzero(pc.fill_null(pc.equal(kind, "runway"), False).to_numpy(zero_copy_only=False))[0]
        if len(hit):
            out += [(dict(r["source_tags"] or []), r["geometry"]) for r in f.read_row_group(g, columns=["source_tags", "geometry"]).take(pa.array(hit)).to_pylist()]
    return out


def read(work):
    os.makedirs(work, exist_ok=True)
    places.KINDS.update(ground="theme=base/type=infrastructure/")
    rows = []
    with Pool(4) as pool:
        for r in pool.imap_unordered(read_file, places.files(places.newest(), "ground")):
            rows += r
    with open(os.path.join(work, "runways.pkl"), "wb") as f:
        pickle.dump(rows, f)
    print(len(rows), "runways")


def one_line(g):
    """A runway's shape as its two ends, a drawn area as the line down its middle."""
    import shapely
    if g.geom_type == "LineString":
        p = shapely.get_coordinates(g)
        return p[0], p[-1]
    q = shapely.get_coordinates(g.minimum_rotated_rectangle)
    if len(q) < 5:
        return None
    a, b = math.dist(q[0], q[1]), math.dist(q[1], q[2])
    i = 0 if a < b else 1                  # the short sides' middles
    return (q[i] + q[i + 1]) / 2, (q[(i + 2) % 4] + q[(i + 3) % 4]) / 2


def joined(lines):
    """[(a, b, tags)] with pieces of one runway put together: in line with each other, and touching or nearly so."""
    lines = sorted(lines, key=lambda x: -math.dist(x[0], x[1]))
    out = []
    for a, b, tags in lines:
        for k in out:
            (p, q), n = k[:2], math.dist(k[0], k[1])
            ux, uy = (q[0] - p[0]) / n, (q[1] - p[1]) / n
            at = [((z[0] - p[0]) * ux + (z[1] - p[1]) * uy, abs((z[0] - p[0]) * uy - (z[1] - p[1]) * ux)) for z in (a, b)]
            if all(s < 40 for _, s in at) and min(x for x, _ in at) < n + 150 and max(x for x, _ in at) > -150:
                lo, hi = min(0, *(x for x, _ in at)), max(n, *(x for x, _ in at))
                k[0], k[1] = (p[0] + ux * lo, p[1] + uy * lo), (p[0] + ux * hi, p[1] + uy * hi)
                k[2] = {**tags, **k[2]}
                break
        else:
            if math.dist(a, b) > 50:
                out.append([tuple(a), tuple(b), tags])
    return out


def named(a, b, ref, idents):
    """The runway as [low end, high end, x1, y1, x2, y2], its numbers put to the right ends."""
    true = math.degrees(math.atan2(b[0] - a[0], b[1] - a[1])) % 360

    def off(n, way):                       # degrees between a runway number and a direction
        return abs((n * 10 - way + 180) % 360 - 180)
    m = REF.match(ref or "")
    if not m:                              # OurAirports' numbers for the runway that lies most like this one
        near = sorted((min(off(int(i[1][1]), true), off(int(i[1][1]), true + 180)), i[0]) for i in ((r, REF.match(r)) for r in idents) if i[1])
        m = REF.match(near[0][1]) if near and near[0][0] < 45 else None
    if m and abs(abs(int(m[1]) - int(m[3])) - 18) < 2:
        ends = [(int(m[1]), m[2]), (int(m[3]), m[4])]
    else:
        n = round(true / 10) % 36 or 36
        ends = [(n, ""), ((n + 17) % 36 + 1, "")]
    if off(ends[0][0], true) > 90:         # the first number belongs to the direction from b to a
        a, b = b, a
    if ends[0][0] > ends[1][0]:
        ends, a, b = ends[::-1], b, a
    return [f"{n:02d}{s}" for n, s in ends] + [a[0], a[1], b[0], b[1]]


def runways(at, found, idents):
    """[[low end, high end, x1, y1, x2, y2, width ft]] in metres from at, [lat, lon], longest first."""
    import shapely
    k, lines = math.cos(math.radians(at[0])) * 111320, []
    for tags, g in found:
        if SHUT & {t for t, v in tags.items() if v != "no"} or tags.get("runway") in ("displaced_threshold", "blast_pad", "stopway", "overrun"):
            continue
        g = shapely.transform(shapely.from_wkb(g), lambda p: np.stack([((p[:, 0] - at[1] + 180) % 360 - 180) * k, (p[:, 1] - at[0]) * 110574], 1))
        ends = one_line(g)
        if ends and min(math.hypot(*p) for p in ends) < NEAR_M:
            lines.append((*ends, tags))
    lines = joined(lines)
    far = [shapely.LineString([a, b]).distance(shapely.Point(0, 0)) for a, b, _ in lines]
    lines = [x for x, d in zip(lines, far) if d < max(OWN_M, min(far) + 500)]         # not another airfield's
    out, used = [], set()
    for a, b, tags in lines:
        if math.dist(a, b) < LEAST_M or re.search(r"grass|dirt|water|ground|earth|sand|snow", tags.get("surface", "")) and any(math.dist(x[0], x[1]) >= LEAST_M and x[2].get("surface") in ("asphalt", "concrete", "paved") for x in lines):
            continue
        r = named(a, b, tags.get("ref"), [i for i in idents if i not in used])
        used.add("/".join(r[:2]))
        w = re.match(r"\d+(\.\d+)?", tags.get("width", ""))
        out.append(r + [round(float(w[0]) / 0.3048) if w and 8 < float(w[0]) < 90 else WIDE_FT])
    return sorted(out, key=lambda r: -math.dist(r[2:4], r[4:6]))


def write(work):
    import shapely
    with open(os.path.join(work, "runways.pkl"), "rb") as f:
        rows = pickle.load(f)
    with open(os.path.join(SITE, "rwgeo.json"), encoding="utf-8") as f:
        geo = json.load(f)
    for c in geo.pop("osm", []):
        del geo["runways"][c], geo["origin"][c]
    with open(os.path.join(SITE, "airports.json"), encoding="utf-8") as f:
        doc = json.load(f)
    quiet = set(doc["quiet"].split())
    todo = {a[0]: a for a in doc["airports"] if a[0] not in geo["origin"] and a[0] not in quiet}
    idents = {}
    for r in airport_info.rows("runways.csv", None):
        if r.get("closed") != "1":
            idents.setdefault(r["airport_ident"], []).append(f"{r['le_ident']}/{r['he_ident']}")
    tree = shapely.STRtree(shapely.from_wkb([g for _, g in rows]))
    got = []
    for c, a in sorted(todo.items()):
        dy = NEAR_M / 110574
        dx = dy / math.cos(math.radians(a[3]))
        rs = runways((a[3], a[4]), [rows[i] for i in tree.query(shapely.box(a[4] - dx, a[3] - dy, a[4] + dx, a[3] + dy))], idents.get(a[1], []))
        if not rs:
            continue
        mx, my = (sum(r[i] + r[i + 2] for r in rs) / (2 * len(rs)) for i in (2, 3))        # the middle of all ends, as in airport_info
        geo["runways"][c] = [[r[0], r[1], *(round(v - (mx if i % 2 == 0 else my)) for i, v in enumerate(r[2:6])), r[6]] for r in rs]
        geo["origin"][c] = [round(a[3] + my / 110574, 4), round(a[4] + mx / (math.cos(math.radians(a[3])) * 111320), 4)]
        got.append(c)
    geo["source"] = geo["source"].split("; ")[0] + "; airports in osm: OpenStreetMap by way of Overture Maps (ODbL 1.0)"
    geo = {"source": geo["source"], "note": geo["note"], "osm": got, "runways": dict(sorted(geo["runways"].items())), "origin": dict(sorted(geo["origin"].items()))}
    with open(os.path.join(SITE, "rwgeo.json"), "w", encoding="utf-8") as f:
        json.dump(geo, f, ensure_ascii=False, separators=(",", ":"))
    print(f"{len(got)} of {len(todo)} airports without runways have them now")


if __name__ == "__main__":
    if sys.argv[1:2] == ["read"]:
        read(sys.argv[2])
    elif sys.argv[1:2] == ["write"]:
        write(sys.argv[2])
    else:
        raise SystemExit(__doc__)
