"""How each airport is laid out, for the Airports sheet's map zoomed in: terminals, taxiways, aprons and gates. Run by hand, as it
reads about 60 GB (some 10 minutes) and airports rarely change:

    python tools/airport_layout.py read WORK      (needs numpy, pyarrow and shapely)
    python tools/airport_layout.py write WORK site/layout [HKG,NRT]

Source: OpenStreetMap (ODbL 1.0, and so is the result; the map shows the credit). Which buildings are terminals comes from its own
planet file on AWS, because Overture Maps leaves that tag out; the shapes, taxiways, aprons and gates from Overture's monthly
release, which is much quicker to search by place. Airports as in tools/airport_terrain.py.

site/layout/<first two letters>.gz is gzipped JSON, {code: layout} (a file per airport would bring the site near the 20,000 files
Cloudflare's free plan takes). Places are in steps of q metres east and north of the airport's middle (rwgeo's origin);
a line is its first place, then steps from one place to the next:
  b [[ring, hole, ...]]                 the airport's ground (coastlines elsewhere miss new islands such as Hong Kong's)
  a [[ring, hole, ...]]                 aprons, and taxiways drawn as areas
  x [[x, y, dx, dy, ...]]               taxiways, along their middle
  t [[name, x, y, ring, hole, ...]]     terminals, largest first, with where the name goes
  g [[number, x, y]]                    gates
Left out: what is closed, being built or only planned, and cargo terminals. Names are in English where the map has one, else as in
tools/airport_places.py. An airport without any of these is in no file.
"""
import concurrent.futures as cf
import gzip
import io
import json
import math
import os
import pickle
import re
import struct
import sys
import time
from multiprocessing import Pool

import numpy as np

try:
    from isal import isal_zlib as zlib     # unpacks about twice as fast
except ImportError:
    import zlib

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import airport_places as places  # noqa: E402
import airport_terrain  # noqa: E402

PLANET = "https://osm-pds.s3.amazonaws.com/planet-latest.osm.pbf"
REACH, Q, CHUNK = 7000, 2, 48 << 20     # metres each way from the airport; the step places are rounded to; bytes read at a time
MARK = b"\x0a\x07OSMData"
FIELDS = {"airport", "international_airport", "regional_airport", "municipal_airport", "private_airport", "military_airport"}
GONE = re.compile(r"^(disused|abandoned|demolished|razed|construction|proposed|planned|removed)(:|$)")


# ---------- the planet file: the ids and tags of every way and relation tagged aeroway=terminal

def varint(b, i):
    r = s = 0
    while True:
        c = b[i]
        i += 1
        r |= (c & 127) << s
        s += 7
        if c < 128:
            return r, i


def fields(b):
    """A protocol buffer message's fields: (number, value)."""
    i = 0
    while i < len(b):
        t, i = varint(b, i)
        if t & 7 == 0:
            v, i = varint(b, i)
        else:
            n, i = varint(b, i) if t & 7 == 2 else (4 if t & 7 == 5 else 8, i)
            v = b[i:i + n]
            i += n
        yield t >> 3, v


def numbers(b):
    out, i = [], 0
    while i < len(b):
        v, i = varint(b, i)
        out.append(v)
    return out


def blocks(at, end):
    """The file's blocks that start in the CHUNK bytes from at."""
    d = places.ask(PLANET, at, min(end, at + CHUNK + 64))
    i = d.find(MARK)
    while 4 <= i < min(CHUNK + 4, len(d)):         # a block belongs to the chunk its length field starts in
        head = struct.unpack(">I", d[i - 4:i])[0]
        if head > 64:
            i = d.find(MARK, i + 1)
            continue
        size = dict(fields(d[i:i + head]))[3]
        b = d[i + head:i + head + size]
        if len(b) < size:
            b += places.ask(PLANET, at + i + head + len(b), at + i + head + size)
        yield zlib.decompress(dict(fields(b))[3])
        i += head + size + 4


def members(g, a, b):
    """The ways and relations in a group whose bytes hold both a and b: fields(), but quick at stepping over the rest."""
    i, n = 0, len(g)
    while i < n:
        t, size = g[i], g[i + 1]
        i += 2
        if size > 127:
            size, i = varint(g, i - 1)
        e = g[i:i + size]
        i += size
        if t in (0x1a, 0x22) and a in e and b in e:
            yield t >> 3, dict(fields(e))


def as_varint(n):
    return bytes([n]) if n < 128 else bytes([n & 127 | 128]) + as_varint(n >> 7)


def terminals_in(part):
    out = []
    for raw in blocks(*part):
        if b"\x0a\x08terminal" not in raw or b"\x0a\x07aeroway" not in raw:
            continue
        parts = list(fields(raw))
        words = [v for _, v in fields(next(v for k, v in parts if k == 1))]
        if b"aeroway" not in words or b"terminal" not in words:
            continue
        key, val = words.index(b"aeroway"), words.index(b"terminal")
        a, b = as_varint(key), as_varint(val)
        for kind, e in (m for k, g in parts if k == 2 for m in members(g, a, b)):
            ks, vs = numbers(e.get(2, b"")), numbers(e.get(3, b""))
            if key in ks and vs[ks.index(key)] == val:
                out.append(("w" if kind == 3 else "r") + str(e[1]))
                out.append({words[x].decode(): words[y].decode() for x, y in zip(ks, vs)})
    return out


def planet_size():
    import urllib.request
    with urllib.request.urlopen(urllib.request.Request(PLANET, method="HEAD"), timeout=60) as r:
        return int(r.headers["Content-Length"])


def read_terminals(work):
    end = planet_size()
    lo, hi = 0, end                        # nodes come first: skip them
    while hi - lo > 4 * CHUNK:
        mid = (lo + hi) // 2
        first = next(blocks(mid, end))
        lo, hi = (mid, hi) if any(k in (1, 2) for n, g in fields(first) if n == 2 for k, _ in fields(g)) else (lo, mid)
    out, n = [], 0
    with Pool(8) as pool:
        for r in pool.imap_unordered(terminals_in, [(at, end) for at in range(lo, end, CHUNK)]):
            out += r
            n += 1
            if n % 60 == 0:
                print(f"{n * CHUNK / 1e9:.0f} of {(end - lo) / 1e9:.0f} GB, {len(out) // 2} terminals", flush=True)
    return dict(zip(out[::2], out[1::2]))


# ---------- shapes Overture lacks (Heathrow's Terminal 5), looked up by number: the file runs from nodes to ways to relations, each by id

def signed(v):
    return (v >> 1) ^ -(v & 1)


def things(g, ids):
    """A group's dense nodes, and those of its ways and relations that are asked for, with the last one."""
    i, n, e, t = 0, len(g), b"", 0
    while i < n:
        t, size = g[i], g[i + 1]
        i += 2
        if size > 127:
            size, i = varint(g, i - 1)
        e = g[i:i + size]
        i += size
        if t == 0x12 or varint(e, 1)[0] in ids:
            yield t >> 3, dict(fields(e))
    if t in (0x1a, 0x22):
        yield t >> 3, dict(fields(e))


def running(b):
    return np.cumsum([signed(v) for v in numbers(b)]).tolist()


def first_in(raw):
    """(kind, id) of a block's first thing: 1 node, 2 way, 3 relation. The header comes before them all."""
    for k, g in fields(raw):
        if k == 2:
            kind, e = next(fields(g))
            return (1, signed(varint(next(fields(e))[1], 0)[0])) if kind == 2 else (kind - 1, dict(fields(e))[1])
    return 0, 0


NEXT = 2 << 20                             # bytes in which a block nearly always starts


def block_at(at, whole):
    """The first block that starts at or after a place in the file: (where, its first thing, the block if whole). None at the end."""
    d, i = places.ask(PLANET, at, min(SIZE[0], at + NEXT)), -1
    while True:
        i = d.find(MARK, i + 1)
        if i < 0:
            if at + len(d) >= SIZE[0]:
                return None
            i = max(0, len(d) - 20)
            d += places.ask(PLANET, at + len(d), min(SIZE[0], at + len(d) + NEXT))
            i -= 1
            continue
        if i >= 4 and struct.unpack(">I", d[i - 4:i])[0] <= 64 and len(d) > i + 64:
            break
    head = struct.unpack(">I", d[i - 4:i])[0]
    size, start = dict(fields(d[i:i + head]))[3], i + head
    need = start + (size if whole else min(size, 400 << 10))
    if len(d) < need:
        d += places.ask(PLANET, at + len(d), at + need)
    if whole:
        raw = zlib.decompress(dict(fields(d[start:start + size]))[3])
        return at + i - 4, first_in(raw), raw, at + start + size
    return at + i - 4, first_in(zlib.decompressobj().decompress(dict(fields(d[start:need]))[3])), None, 0


SIZE, INDEX = [0], []                      # INDEX: [((kind, id) a block starts with, where it starts)], some 2,000 over the file


def landmark(at):
    b = block_at(at, False)
    if b and b[1] == (0, 0) and b[0]:      # its list of words is longer than the piece looked at
        b = block_at(at, True)
    return b and (b[1], b[0])


def find_block(q, marks):
    """The block that would hold (kind, id) q."""
    import bisect
    halve = False
    while True:
        i = bisect.bisect_right(marks, (q, 1 << 60)) - 1
        (a, lo), (z, hi) = marks[i], marks[i + 1] if i + 1 < len(marks) else ((9, 0), SIZE[0])
        if hi - lo > 3 * NEXT:             # guess how far along it is, a little short of it
            f = (q[1] - a[1]) / (z[1] - a[1]) if a[0] == z[0] == q[0] and z[1] > a[1] and not halve else 0.5
            halve = not halve
            at = int(lo + 64 + (hi - lo - 64) * min(0.97, max(0.03, f - 0.01)))
            b = landmark(at)
            if b and b[1] < hi:
                bisect.insort(marks, b)
                continue
        at, best = lo, None
        while at < hi:
            b = block_at(at, True)
            if not b or b[1] > q:
                break
            best, at = b[2], b[3]
        return best


def look_up(want):
    """What the planet file says of [(kind, id)], sorted: nodes as (lon, lat), ways as their nodes, relations as [(role, way)]."""
    out, marks, left = {}, list(INDEX), list(want)
    while left:
        raw = find_block(left[0], marks)
        parts = list(fields(raw))
        ids, last = {i for _, i in left}, left[0]
        for g in (v for k, v in parts if k == 2):
            for kind, e in things(g, ids):
                if kind == 2:
                    n, lat, lon = running(e[1]), running(e[8]), running(e[9])
                    last = max(last, (1, n[-1]))
                    out.update(((1, i), (x / 1e7, y / 1e7)) for i, y, x in zip(n, lat, lon) if i in ids)
                elif kind in (3, 4):
                    last = max(last, (kind - 1, e[1]))
                    if e[1] in ids and kind == 3:
                        out[2, e[1]] = running(e[8])
                    elif e[1] in ids:
                        words = [v for _, v in fields(next(v for k, v in parts if k == 1))]
                        out[3, e[1]] = [(words[r], w) for r, w, t in zip(numbers(e[8]), running(e[9]), numbers(e[10])) if t == 1]
        left = [q for q in left if q > last]
    return {q: out[q] for q in want if q in out}


def start_looking(size, marks):
    SIZE[0], INDEX[:] = size, marks


def look_all(pool, want):
    want, out = sorted(set(want)), {}
    todo = [want[i:i + 25] for i in range(0, len(want), 25)]
    for n, r in enumerate(pool.imap_unordered(look_up, todo), 1):
        out.update(r)
        if n % 20 == 0 or n == len(todo):
            print(f"looked up {n} of {len(todo)} lots", flush=True)
    return out


def planet_shapes(ids):
    """{id: shape} of the ways and relations near an airport."""
    import shapely
    from shapely.ops import polygonize
    out = {}
    size = planet_size()
    with Pool(32, start_looking, (size, [])) as pool:
        marks = sorted(set(m for m in pool.imap_unordered(landmark, range(0, size, size // 2000)) if m))
    with Pool(32, start_looking, (size, marks)) as pool:
        rel = look_all(pool, [(3, int(k[1:])) for k in ids if k[0] == "r"])
        lines = {k: [(b"outer", int(k[1:]))] for k in ids if k[0] == "w"} | {f"r{i}": m for (_, i), m in rel.items()}
        way = look_all(pool, [(2, w) for m in lines.values() for _, w in m])
        spot = look_all(pool, [(1, n[0]) for n in way.values()])
        near = {w for (_, w), n in way.items() if (1, n[0]) in spot and close_to(spot[1, n[0]] * 2)}
        lines = {k: m for k, m in lines.items() if m and all(w in near for _, w in m)}
        spot = look_all(pool, [(1, n) for m in lines.values() for _, w in m for n in way[2, w]])
    for k, m in lines.items():
        side = {r: shapely.union_all(list(polygonize([[spot[1, n] for n in way[2, w] if (1, n) in spot] for q, w in m if (q == b"inner") == r]))) for r in (False, True)}
        g = shapely.difference(side[False], side[True])
        if not g.is_empty:
            out[k] = shapely.to_wkb(g)
    return out


# ---------- Overture: the shapes

class Remote(io.RawIOBase):
    """A file on Overture's bucket, read in pieces."""
    def __init__(self, key, size):
        self.key, self.n, self.at = key, size, 0

    def seekable(self):
        return True

    readable = seekable

    def tell(self):
        return self.at

    def seek(self, to, whence=0):
        self.at = to + (0, self.at, self.n)[whence]
        return self.at

    def read(self, n=-1):
        n = self.n - self.at if n < 0 else min(n, self.n - self.at)
        b = places.ask(places.BUCKET + self.key, self.at, self.at + n) if n > 0 else b""
        self.at += n
        return b

    def readinto(self, b):
        d = self.read(len(b))
        b[:len(d)] = d
        return len(d)


def close_to(b):
    """Does a box in degrees touch the square round any airport?"""
    o = AT
    return bool(((b[0] < o[:, 1] + o[:, 2]) & (b[2] > o[:, 1] - o[:, 2]) & (b[1] < o[:, 0] + o[:, 3]) & (b[3] > o[:, 0] - o[:, 3])).any())


def squares():
    return np.array([(la, lo, REACH / (math.cos(math.radians(la)) * 111320), REACH / 110574) for la, lo in airport_terrain.airports().values()])


AT, WANT, GATES = np.zeros((0, 4)), {}, set()
STEP = 0.0005                              # degrees: the squares gates are looked up by, about 50 m


def at_gate(b):
    """Which boxes (rows of xmin, ymin, xmax, ymax) of 1,000 m² or more have a gate in them or next to them."""
    big = (b[:, 2] - b[:, 0]) * np.cos(np.radians(b[:, 1])) * (b[:, 3] - b[:, 1]) * 111320 * 110574 > 1000
    c = np.floor(b / STEP).astype(int)
    return [i for i in np.nonzero(big)[0] if (c[i, 2] - c[i, 0] + 3) * (c[i, 3] - c[i, 1] + 3) < 4000 and
            any((x, y) in GATES for x in range(c[i, 0] - 1, c[i, 2] + 2) for y in range(c[i, 1] - 1, c[i, 3] + 2))]


def groups(f):
    """The parts of a file that touch an airport."""
    names = [f.metadata.schema.column(i).path for i in range(f.metadata.num_columns)]
    ix = [names.index("bbox." + k) for k in ("xmin", "ymin", "xmax", "ymax")]
    for g in range(f.metadata.num_row_groups):
        s = [f.metadata.row_group(g).column(i).statistics for i in ix]
        if close_to((s[0].min, s[1].min, s[2].max, s[3].max)):
            yield g


def buildings_in(files):
    import pyarrow as pa
    import pyarrow.compute as pc
    import pyarrow.parquet as pq
    out, want = [], pa.array(list(WANT))
    for key, size in files:
        f = pq.ParquetFile(Remote(key, size), pre_buffer=True)
        for g in groups(f):
            col = f.read_row_group(g, columns=["sources.list.element.record_id"])["sources"].combine_chunks()       # the first source is the shape's
            ids = pc.replace_substring_regex(col.values.field("record_id").take(col.offsets[:-1]), "@.*", "")
            hit = set(pc.indices_nonzero(pc.fill_null(pc.is_in(ids, want), False)).to_pylist())
            box = f.read_row_group(g, columns=["bbox"])["bbox"].combine_chunks()
            hit = pa.array(sorted(hit | set(at_gate(np.stack([box.field(k).to_numpy(zero_copy_only=False) for k in ("xmin", "ymin", "xmax", "ymax")], 1)))), pa.int64())
            if len(hit):
                for i, r in zip(ids.take(hit).to_pylist(), f.read_row_group(g, columns=["geometry", "names", "class"]).take(hit).to_pylist()):
                    n = r["names"] or {}
                    out.append((i or str(len(out)) + key, (r["geometry"], {"name": n.get("primary") or "", "name:en": dict(n.get("common") or []).get("en") or "", "class": r["class"] or ""})))
    return out


def ground_in(a):
    import pyarrow as pa
    import pyarrow.compute as pc
    import pyarrow.parquet as pq
    key, size = a                          # most of these files is near some airport: quicker whole
    with cf.ThreadPoolExecutor(8) as ex:
        f = pq.ParquetFile(io.BytesIO(b"".join(ex.map(lambda o: places.ask(places.BUCKET + key, o, min(size, o + CHUNK)), range(0, size, CHUNK)))))
    out = []
    for g in groups(f):
        kind = f.read_row_group(g, columns=["class"])["class"].cast(pa.string())
        hit = np.nonzero(pc.is_in(kind, pa.array(["taxiway", "taxilane", "apron", "airport_gate", *FIELDS])).to_numpy(zero_copy_only=False))[0]
        if len(hit):
            out += [(r["class"], dict(r["source_tags"] or []), r["geometry"]) for r in
                    f.read_row_group(g, columns=["class", "source_tags", "bbox", "geometry"]).take(pa.array(hit)).to_pylist()
                    if close_to([r["bbox"][k] for k in ("xmin", "ymin", "xmax", "ymax")])]
    return out


def read(work):
    import shapely
    global AT
    os.makedirs(work, exist_ok=True)
    AT, t = squares(), time.time()

    def keep(name, x):
        with open(os.path.join(work, name + ".pkl"), "wb") as f:
            pickle.dump(x, f)
        print(f"{name}: {len(x)}, {time.time() - t:.0f} s", flush=True)
    path = os.path.join(work, "terminals.pkl")
    if os.path.exists(path):               # read before
        with open(path, "rb") as f:
            WANT.update(pickle.load(f))
    else:
        WANT.update(read_terminals(work))
        keep("terminals", WANT)
    release = places.newest()
    places.KINDS.update(ground="theme=base/type=infrastructure/", buildings="theme=buildings/type=building/")
    path = os.path.join(work, "ground.pkl")
    if not os.path.exists(path):
        with Pool(4) as pool:              # each holds a whole file
            keep("ground", sum(pool.imap_unordered(ground_in, places.files(release, "ground")), []))
    with open(path, "rb") as f:
        c = [shapely.from_wkb(g).centroid for kind, _, g in pickle.load(f) if kind == "airport_gate"]
    GATES.update((math.floor(p.x / STEP), math.floor(p.y / STEP)) for p in c)
    with Pool(32) as pool:                 # many small pieces, mostly waiting
        found = []
        for i, r in enumerate(pool.imap_unordered(buildings_in, [[f] for f in places.files(release, "buildings")])):
            found += r
            if i % 100 == 99:
                print(f"{i + 1} files of buildings, {len(found)} kept", flush=True)
        found = dict(found)
    more = planet_shapes([k for k, t in WANT.items() if k not in found and not gone(t)])
    print(f"{len(more)} shapes from the planet file", flush=True)
    keep("buildings", found | {k: (g, {}) for k, g in more.items()})
    print("run write next")


# ---------- write: one file an airport

def gone(tags):
    return any(GONE.match(k) and v != "no" for k, v in tags.items()) or tags.get("building") in ("construction", "proposed")


HALL = re.compile(r"terminal|terminál|concourse|\bpier\b|satellite|flugsteig|ターミナル|サテライト|航站|航廈|客运|客運|터미널|탑승|терминал", re.I)
OTHER = re.compile(r"\bbus|ferry|parking|car park|parkhaus|hotel|former|hangar|fire station", re.I)
NOT = {"parking", "hotel", "warehouse", "train_station", "roof", "bridge_structure", "industrial", "hangar", "service", "garage", "office"}


def a_hall(tags, g, gates):
    """Is a building nobody tagged as a terminal one all the same: named like one with a gate at it, or with three gates at it?"""
    if tags["class"] in NOT or (FREIGHT.search(tags["name"] + tags["name:en"]) or OTHER.search(tags["name"] + tags["name:en"])) or g.area < 1000:
        return False
    n = sum(g.distance(p) < 35 for p in gates)
    return n > 2 or (n > 0 and bool(HALL.search(tags["name"] + tags["name:en"])))


FREIGHT = re.compile(r"cargo|carga|kargo|freight|fracht|\bfr[eê]t\b|\bmerci\b|\bteca\b|fedex|\bfdx\b|\bups\b|\bdhl\b|atlas air|货|貨", re.I)      # not drawn at all
# A name shows only when it says where passengers go ...
PLACE = re.compile(r"terminal|terminál|concourse|\bpier\b|-pier|\bpir\b|\bpíer\b|satellit|flugsteig|a[ée]rogare|\bgates?\b|^airside|boarding area|preembarque|"
                   r"\bhall [a-z0-9]\b|^t-?\d|^orly \d|espigón|mòdul|^modul|^domestic|^international|schengen|^arriv|^depart|embarque", re.I)
# ... and isn't one of these: private jets, helicopters, governments and air forces, the ways between terminals, desks and halls inside them, what is gone
OTHERS = re.compile(r"\bvv?ip\b|business|general aviation|aviation général|aviac|aviaç|aviazione|d.affaires?|aviation|corporat|private|\bfbo\b|\bgat?\b|gat-|jetex|"
                    r"\bjets?\b|royal|executive|aero ?club|signature|hangar|tower|remote|helic|helik|heliport|bristow|\bchc\b|\bnhv\b|petrobras|aramco|ongc|hydro-qu|intel corp|"
                    r"government|temrinal|presid|regierung|emiri|militar|\bamc\b|usaf|norfolk|squadron|autoridades|quân|tango|janet|cruise|contrôle|"
                    r"bridge|\blink\b|liaison|connect|starwalk|flags|greeters|customs|ticket|baggage|luggage|check-in|rental|parking|\bbus|conexi|pasarela|passerelle|"
                    r"\bold\b|former|original|vecchio|velho|moderni|extension|extention|\bterminal \d{3}|\bb420\b|airail|operations|^t3ib$|"
                    r"\bcip\b|havacılık|\bun terminal|freeport|rampa|^gate \w$|\bancien\b|\beski\b|\blama\b", re.I)


WORDS = ("schengen", "non-schengen", "north", "south", "east", "west")


def name_of(tags):
    """A terminal's short name: "Changi Airport Terminal 2" is "Terminal 2". Empty when it isn't where passengers board."""
    n = next((x for x in (tags.get("name:en"), tags.get("name")) if x), "")
    n = " ".join(re.sub(r"\(\s*\)", " ", re.sub(r"[^\u0000-\u024f’‘–]+", " ", n)).split()).strip(" -–/")       # "一號客運大樓 Terminal 1" is "Terminal 1"
    n = re.sub(r"\b(Terminl|Termnial)\b", "Terminal", n)
    n = re.sub(r"\b(Ariport|Aerpuerto|Settellite)\b", lambda m: {"Ariport": "Airport", "Aerpuerto": "Aeropuerto"}.get(m[0], "Satellite"), n)
    n = re.sub(r"\bAiport\b", "Airport", re.sub(r"\bİnt", "Int", re.sub(r"\bTerminal ?(?:- ?|#|No\. ?)(?=\d)", "Terminal ", n)))
    n = re.sub(r"^\([A-Z]{3}\)[ -]*| \(check-in\)$", "", n, flags=re.I)
    whole = n
    n = re.sub(r"^(Terminal(?: \d)?) (?:del? |de l'|do )?(?:Aeropuerto|Aeroporto|Aeroport|Flughafen|Portu Lotniczego)\b.*", r"\1", n)
    n = re.sub(r"^(Terminal \w{1,2}) .*Airport$", r"\1", n)
    n = re.sub(r"^.* – (T\d[A-Z]?)$", r"\1", n)
    m = re.search(r"\b(Terminal|Concourse|Pier|Satellite|Aérogare) [A-Z0-9]", n)
    n = n[m.start():] if m else re.sub(r"^.*\bAirport (?=\S)", "", n)
    n = re.sub(r" ?\(.*?\)$", "", n).strip(" -–/")
    if re.search(r"\bAirport$|^(Aéroport|Aeropuerto|Aeroporto|Flughafen|Flugplatz|Aerodrom)", n) or not PLACE.search(n) or OTHERS.search(whole):
        n = ""
    if not n and not OTHERS.search(whole) and (re.fullmatch(r"[A-Za-z]?\d?[A-Za-z]?", tags.get("ref") or "-") or (tags.get("ref") or "").lower() in WORDS):
        n = "Terminal " + tags["ref"]
    n = re.sub(r"^(Terminal \w)\)$", r"\1", n)
    n = re.sub(r"\b(De|Do|Da|Del)\b", lambda m: m[0].lower(), n.title()) if n.isupper() and len(n) > 12 else n
    n = "Terminal" if n in ("TERMINAL", "Terminal de") else n
    n = n[:1].upper() + n[1:]
    return n if 1 < len(n) <= 40 else ""


def pack(points):
    a = np.round(np.asarray(points) / Q).astype(int)
    a = a[np.r_[True, (np.diff(a, axis=0) != 0).any(1)]]
    return np.r_[a[:1], np.diff(a, axis=0)].ravel().tolist() if len(a) > 1 else None


def rings(p, holes):
    import shapely
    q = [pack(p.exterior.coords)] + [pack(h.coords) for h in p.interiors if shapely.Polygon(h).area > holes]
    return [r for r in q if r] if q[0] else None


def build(o, ground, buildings):
    import shapely
    kx, ky = math.cos(math.radians(o[0])) * 111320, 110574
    area = shapely.box(-REACH, -REACH, REACH, REACH)

    def here(world):
        rows, shapes, tree = world
        for i in tree.query(shapely.box(o[1] - REACH / kx, o[0] - REACH / ky, o[1] + REACH / kx, o[0] + REACH / ky)):
            g = shapely.transform(shapes[i], lambda c: (c - [o[1], o[0]]) * [kx, ky])
            yield rows[i], shapely.make_valid(g) if g.geom_type.endswith("Polygon") else g
    aprons, ways, gates, grounds, out = [], [], {}, [], {"q": Q, "b": [], "a": [], "x": [], "t": [], "g": []}
    for (kind, tags), g in here(ground):
        if gone(tags):
            continue
        if kind == "airport_gate":
            c = g.centroid
            if tags.get("ref") and len(tags["ref"]) <= 7 and area.contains(c):
                gates.setdefault(tags["ref"].strip(), []).append((c.x, c.y))
        elif g.geom_type.endswith("Polygon"):
            (grounds if kind in FIELDS else aprons).append(g)
        elif kind in ("taxiway", "taxilane") and g.geom_type.endswith("LineString"):
            ways.append(shapely.intersection(g, area))
    if grounds:
        whole = shapely.union_all(grounds).intersection(area)
        out["b"] = [q for q in (rings(p, 1e5) for p in places.parts(shapely.simplify(whole, 15), "Polygon") if p.area > 1e5) if q]
    if aprons:
        whole = shapely.union_all(shapely.buffer(aprons, 4, quad_segs=1)).buffer(-4, quad_segs=1).intersection(area)
        out["a"] = [q for q in (rings(p, 2000) for p in places.parts(shapely.simplify(whole, 5), "Polygon") if p.area > 2000) if q]
    out["x"] = [q for q in (pack(shapely.get_coordinates(shapely.simplify(w, 3))) for w in places.merged(ways) if w.length > 30) if q]
    halls, maybe, doors = [], [], [shapely.Point(p) for at in gates.values() for p in at]
    for (tags, seen), g in here(buildings):
        if g.area > 300 and area.contains(g.centroid) and not gone(tags or {}):
            if not tags:
                maybe.append((name_of(seen) if HALL.search(seen["name"] + seen["name:en"]) else "", seen, g))
            elif not FREIGHT.search(f'{tags.get("name:en")} {tags.get("name")}'):
                halls.append((g.area, name_of(tags), g))
    known = shapely.union_all([g for _, _, g in halls]) if halls else None
    for name, seen, g in maybe:
        if (known is None or shapely.intersection(g, known).area < 0.3 * g.area) and a_hall(seen, g, doors):
            halls.append((g.area, name, g))
    halls.sort(key=lambda q: -q[0])
    for size, name, g in halls:
        for i, p in enumerate(sorted(places.parts(shapely.simplify(g, 3), "Polygon"), key=lambda p: -p.area)):
            q = rings(p, 400) if p.area > 200 else None
            if q:
                c = p.representative_point()
                out["t"].append([name if i == 0 and all(t[0] != name for t in out["t"]) else "", round(c.x / Q), round(c.y / Q), *q])
    for ref, at in sorted(gates.items()):
        kept = []                          # one gate drawn as several doors is one gate
        for x, y in at:
            if all((x - a) ** 2 + (y - b) ** 2 > 150 ** 2 for a, b in kept):
                kept.append((x, y))
                out["g"].append([ref, round(x / Q), round(y / Q)])
    return out if out["a"] or out["x"] or out["t"] else None


WORLD, AIRPORTS = {}, {}
SHUT = {("LHR", "Terminal 1")}             # closed to passengers, still named on the map


def write_one(code):
    j = build(AIRPORTS[code], WORLD["ground"], WORLD["buildings"])
    for t in j["t"] if j else ():
        t[0] = "" if (code, t[0]) in SHUT else t[0]
    return code, j


def save(folder, new):
    """Put airports' layouts (None: it has none) into the files, each with those of the same first two letters."""
    files = {}
    for code, j in new:
        files.setdefault(code[:2], {})[code] = j
    sizes = []
    for two, some in files.items():
        path, doc = os.path.join(folder, two + ".gz"), {}
        if os.path.exists(path):
            with gzip.open(path, "rt", encoding="utf-8") as f:
                doc = json.load(f)
        doc = {c: j for c, j in sorted({**doc, **some}.items()) if j}
        if doc:
            with open(path, "wb") as f:
                f.write(gzip.compress(json.dumps(doc, ensure_ascii=False, separators=(",", ":")).encode(), 9, mtime=0))
            sizes.append(os.path.getsize(path))
        elif os.path.exists(path):
            os.remove(path)
    print(f"{sum(j is not None for _, j in new)} of {len(new)} airports, {sum(sizes) / 1e6:.1f} MB in {len(sizes)} files, largest {max(sizes, default=0) / 1000:.0f} KB")


def write(work, folder, only=None):
    import shapely

    def load(name):
        with open(os.path.join(work, name + ".pkl"), "rb") as f:
            return pickle.load(f)
    os.makedirs(folder, exist_ok=True)
    tags, shape, ground = load("terminals"), load("buildings"), load("ground")
    for name, rows, wkb in (("ground", [r[:2] for r in ground], [r[2] for r in ground]), ("buildings", [(tags.get(k), seen) for k, (_, seen) in shape.items()], [g for g, _ in shape.values()])):
        g = shapely.from_wkb(wkb)
        WORLD[name] = rows, g, shapely.STRtree(g)
    AIRPORTS.update({c: o for c, o in airport_terrain.airports().items() if not only or c in only})
    with Pool(4) as pool:
        save(folder, pool.map(write_one, list(AIRPORTS), chunksize=4))


if __name__ == "__main__":
    if sys.argv[1] == "read":
        read(sys.argv[2])
    else:
        write(sys.argv[2], sys.argv[3], sys.argv[4].split(",") if len(sys.argv) > 4 else None)
