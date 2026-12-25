"""Finer ground heights round airports for the Airports sheet's drawing from above, ten times finer than the map's
(tools/terrain.py). Run by the workflow; the result is kept between runs (actions/cache keyed on this file and the
list of airports), as the ground doesn't change.

    python tools/airport_terrain.py OUT_DIR [CACHE_DIR]

Each airport has a square of 2 * REACH metres round its middle (site/rwgeo.json's origin), a height every CELL metres
east and north, as tools/terrain.py's encode() packs it, with a border of one cell: OUT_DIR/<code>.bin, listed in
index.json. The airports are those with flown routes (site/flown/) and the large ones in the page's HUBS. Heights
from the AWS open terrain tiles, zoom 9 (about 300 m a pixel at the equator).
AIRPORTS=HKG,NRT limits it, for testing.
"""
import concurrent.futures as cf
import glob
import hashlib
import json
import math
import os
import re
import shutil
import sys

import numpy as np

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import terrain as T  # noqa: E402

REACH, CELL, STEP, ZOOM = 90000, 300, 5, 9
N = 2 * REACH // CELL


def airports():
    with open(os.path.join(HERE, "..", "site", "rwgeo.json")) as f:
        origin = json.load(f)["origin"]
    with open(os.path.join(HERE, "..", "site", "app.js"), encoding="utf-8") as f:
        want = set(re.search(r'const HUBS = new Set\("([A-Z ]+)"', f.read())[1].split())
    for p in glob.glob(os.path.join(HERE, "..", "site", "flown", "*.json")):
        with open(p) as f:
            want |= set(json.load(f))
    if os.environ.get("AIRPORTS"):
        want = set(os.environ["AIRPORTS"].split(","))
    return {c: origin[c] for c in sorted(want) if c in origin}


def lattice(o):
    """Pixel rows and columns (zoom ZOOM) of an airport's cell middles, border included, rows north first."""
    at = (np.arange(N + 2) - 0.5) * CELL - REACH
    lats = np.clip(o[0] - at / 110574, -85, 85)
    lons = o[1] + at / (math.cos(math.radians(o[0])) * 111320)
    return T.merc_y(lats, ZOOM) - 0.5, (lons + 180) / 360 * 256 * 2 ** ZOOM - 0.5


def sample(tiles, py, px):
    w = 256 * 2 ** ZOOM
    y0, x0 = np.floor(py).astype(int), np.floor(px).astype(int)
    fy, fx = (py - y0)[:, None], (px - x0)[None, :]
    rows, cols = np.arange(y0[0], y0[-1] + 2), np.arange(x0[0], x0[-1] + 2)
    big = np.zeros((len(rows), len(cols)), np.float32)
    ty, tx = rows // 256, (cols % w) // 256
    for a in np.unique(ty):
        for b in np.unique(tx):
            t = tiles.get((int(b), int(a)))
            if t is not None:
                ri, ci = np.where(ty == a)[0], np.where(tx == b)[0]
                big[np.ix_(ri, ci)] = t[np.ix_(rows[ri] % 256, cols[ci] % w % 256)]
    r, c = y0 - y0[0], x0 - x0[0]
    return (big[np.ix_(r, c)] * (1 - fx) + big[np.ix_(r, c + 1)] * fx) * (1 - fy) + \
        (big[np.ix_(r + 1, c)] * (1 - fx) + big[np.ix_(r + 1, c + 1)] * fx) * fy


def needs(py, px):
    w = 2 ** ZOOM
    return {(x % w, y) for y in range(int(py[0] // 256), int((py[-1] + 1) // 256) + 1) for x in range(int(px[0] // 256), int((px[-1] + 1) // 256) + 1) if 0 <= y < w}


def build(out, todo):
    # airport by airport in strips of longitude, so only a few hundred tiles are held at once
    grids = {c: lattice(o) for c, o in todo.items()}
    order = sorted(todo, key=lambda c: (todo[c][1] // 10, todo[c][0]))
    tiles, done, size = {}, [], 0
    with cf.ThreadPoolExecutor(32) as ex:
        for i in range(0, len(order), 40):
            some = order[i:i + 40]
            want = set().union(*(needs(*grids[c]) for c in some))
            tiles = {k: v for k, v in tiles.items() if k in want}
            fresh = [k for k in want if k not in tiles]

            def get(k):
                try:
                    return k, T.fetch(ZOOM, *k)
                except Exception as e:
                    T.log(f"z{ZOOM} {k}: {e}")
                    return k, None
            got = dict(ex.map(get, fresh))
            tiles.update({k: v for k, v in got.items() if v is not None})
            for c in some:
                if needs(*grids[c]) - set(tiles):
                    continue               # a tile is missing: the page uses the map's own terrain there
                b = T.encode(sample(tiles, *grids[c]), STEP)
                with open(os.path.join(out, c + ".bin"), "wb") as f:
                    f.write(b)
                size += len(b)
                done.append(c)
    return sorted(done), size


def main():
    out, cache = sys.argv[1], sys.argv[2] if len(sys.argv) > 2 else None
    todo = airports()
    key = hashlib.sha1((",".join(todo) + open(__file__).read()).encode()).hexdigest()[:10]
    old = os.path.join(cache, "index.json") if cache else ""
    if old and os.path.exists(old) and json.load(open(old)).get("id") == key:
        shutil.copytree(cache, out, dirs_exist_ok=True)
        note = "from the cache"
    else:
        os.makedirs(out, exist_ok=True)
        done, size = build(out, todo)
        with open(os.path.join(out, "index.json"), "w") as f:
            json.dump({"id": key, "r": REACH, "n": N, "q": STEP, "t": done}, f, separators=(",", ":"))
        if cache and len(done) == len(todo):
            shutil.rmtree(cache, ignore_errors=True)
            shutil.copytree(out, cache)
        note = f"{len(done)} of {len(todo)} airports, {size / 1e6:.1f} MB"
    print(f"::notice title=Airport terrain::{note}")


if __name__ == "__main__":
    main()
